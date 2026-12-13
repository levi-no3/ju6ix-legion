import { brand, type Branded } from "../kernel/brand.js";
import type { Provider } from "../../types.js";
import type { LlmMessage, LlmModelInfo, LlmResolvedModelInfo } from "./types.js";
import { ProviderAdapter, type ProviderAdapterOptions } from "./provider-adapter.js";

const PATCH_SIZE = 14;
const DOWNSAMPLE_RATIO = 3;
const MAX_IMAGE_TOKENS = 1024;
const MIN_PIXELS = 544 * 544;
const CELL_SIZE = PATCH_SIZE * DOWNSAMPLE_RATIO;
const OFFICIAL_CONTEXT_WINDOW = 1_048_576;

const intDiv = (value: number, divisor: number): number => Math.floor(value / divisor);
const ceilDiv = (value: number, divisor: number): number => Math.floor((value + divisor - 1) / divisor);

interface GridResize {
  gridHeight: number;
  gridWidth: number;
  bestHeight: number;
  bestWidth: number;
  numTokens: number;
}

function gridTokens(height: number, width: number): number {
  return height * (width + 1) + 2;
}

function gridCells(paddedLength: number): number {
  return ceilDiv(intDiv(paddedLength, PATCH_SIZE), DOWNSAMPLE_RATIO);
}

function solveResizeRatio(height: number, width: number, budget: number): GridResize {
  const aspect = height / width;
  const idealGridWidth = Math.sqrt((budget - 2) / aspect + 0.25) - 0.5;
  const idealGridHeight = idealGridWidth * aspect;
  let bestHeight: number;
  let bestWidth: number;
  if (idealGridWidth < 1) {
    const solvedGridWidth = 1;
    const solvedGridHeight = intDiv(budget - 2, solvedGridWidth + 1);
    bestWidth = solvedGridWidth * CELL_SIZE;
    bestHeight = solvedGridHeight * CELL_SIZE;
  } else if (idealGridHeight < 1) {
    const solvedGridHeight = 1;
    const solvedGridWidth = intDiv(budget - 2, solvedGridHeight) - 1;
    bestWidth = solvedGridWidth * CELL_SIZE;
    bestHeight = solvedGridHeight * CELL_SIZE;
  } else {
    const solvedGridWidth = Math.trunc(idealGridWidth);
    const solvedGridHeight = Math.trunc(idealGridHeight);
    const scale = Math.min(solvedGridWidth * CELL_SIZE / width, solvedGridHeight * CELL_SIZE / height);
    bestWidth = Math.trunc(width * scale / PATCH_SIZE) * PATCH_SIZE;
    bestHeight = Math.trunc(height * scale / PATCH_SIZE) * PATCH_SIZE;
  }
  const gridHeight = gridCells(bestHeight);
  const gridWidth = gridCells(bestWidth);
  return { gridHeight, gridWidth, bestHeight, bestWidth, numTokens: gridTokens(gridHeight, gridWidth) };
}

function safeResize(height: number, width: number, paddedHeight: number, paddedWidth: number): GridResize {
  const direct: GridResize = {
    gridHeight: gridCells(paddedHeight),
    gridWidth: gridCells(paddedWidth),
    bestHeight: paddedHeight,
    bestWidth: paddedWidth,
    numTokens: gridTokens(gridCells(paddedHeight), gridCells(paddedWidth)),
  };
  return direct.numTokens <= MAX_IMAGE_TOKENS
    ? direct
    : solveResizeRatio(height, width, MAX_IMAGE_TOKENS);
}

function resizeOnce(width: number, height: number): GridResize {
  let scaledWidth = width;
  let scaledHeight = height;
  const pixels = scaledWidth * scaledHeight;
  if (pixels < MIN_PIXELS && pixels > 0) {
    const scale = Math.sqrt(MIN_PIXELS / pixels);
    scaledWidth = Math.trunc(scaledWidth * scale);
    scaledHeight = Math.trunc(scaledHeight * scale);
  }
  return safeResize(
    scaledHeight,
    scaledWidth,
    ceilDiv(scaledHeight, PATCH_SIZE) * PATCH_SIZE,
    ceilDiv(scaledWidth, PATCH_SIZE) * PATCH_SIZE,
  );
}

function sameResize(a: GridResize, b: GridResize): boolean {
  return (
    a.gridHeight === b.gridHeight &&
    a.gridWidth === b.gridWidth &&
    a.bestHeight === b.bestHeight &&
    a.bestWidth === b.bestWidth &&
    a.numTokens === b.numTokens
  );
}

export function deepSeekImageTokens(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("image dimensions must be positive finite numbers");
  }
  let result = resizeOnce(width, height);
  for (let iteration = 1; iteration < 10; iteration++) {
    const next = resizeOnce(result.bestWidth, result.bestHeight);
    if (sameResize(next, result)) return result.numTokens;
    result = next;
  }
  throw new Error(`deepseek image tokens did not converge for ${width}x${height}`);
}

export function deepSeekRequestImageDimensions(
  width: number,
  height: number,
): { width: number; height: number } {
  const paddedWidth = ceilDiv(width, PATCH_SIZE) * PATCH_SIZE;
  const paddedHeight = ceilDiv(height, PATCH_SIZE) * PATCH_SIZE;
  if (gridTokens(gridCells(paddedHeight), gridCells(paddedWidth)) <= MAX_IMAGE_TOKENS) {
    return { width, height };
  }
  const solved = solveResizeRatio(height, width, MAX_IMAGE_TOKENS);
  if (width >= height) {
    return { width: solved.bestWidth, height: Math.max(1, Math.round((height * solved.bestWidth) / width)) };
  }
  return { width: Math.max(1, Math.round((width * solved.bestHeight) / height)), height: solved.bestHeight };
}

export const DEEPSEEK_MODELS = [
  { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash", contextWindow: OFFICIAL_CONTEXT_WINDOW },
  { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", contextWindow: OFFICIAL_CONTEXT_WINDOW },
] as const;

export class DeepSeekAdapter extends ProviderAdapter {
  override async listModels(provider: string): Promise<LlmModelInfo[]> {
    return DEEPSEEK_MODELS.map((model) => ({
      id: model.id,
      provider,
      name: model.name,
      contextWindow: model.contextWindow,
      maxOutputTokens: 8_192,
      inputModalities: ["text", "image"] as const,
    }));
  }

  override async resolveModelInfo(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const listed = await this.listModels(provider);
    const found = listed.find((entry) => entry.id === model);
    return {
      id: model,
      provider,
      contextWindow: found?.contextWindow ?? OFFICIAL_CONTEXT_WINDOW,
      maxOutputTokens: found?.maxOutputTokens ?? 8_192,
      inputModalities: found?.inputModalities ?? ["text", "image"],
    };
  }
}

export type DeepSeekFileId = Branded<string, "DeepSeekFileId">;

export function asDeepSeekFileId(value: string): DeepSeekFileId {
  return brand(value);
}

export interface DeepSeekReplayBlock {
  type: "text" | "reasoning" | "tool-call";
  signature?: string;
}

export function deepSeekReplayState(model: string, blocks: DeepSeekReplayBlock[]): unknown {
  return {
    response: { kind: "deepseek-messages", version: 1, model },
    blocks: blocks.map((block) => ({ ...block })),
  };
}

export function readDeepSeekReplay(
  message: LlmMessage,
  targetModel: string,
): DeepSeekReplayBlock[] | undefined {
  if (message.source?.kind !== "model" || message.source.replayState === undefined) return undefined;
  const envelope = message.source.replayState;
  if (!envelope || typeof envelope !== "object") return undefined;
  const record = envelope as Record<string, unknown>;
  const response = record.response;
  if (!response || typeof response !== "object") return undefined;
  const responseRecord = response as Record<string, unknown>;
  if (responseRecord.kind !== "deepseek-messages" || responseRecord.version !== 1) return undefined;
  if (responseRecord.model !== message.source.model) return undefined;
  const blocks = record.blocks;
  if (!Array.isArray(blocks) || blocks.length !== message.content.length) return undefined;
  const output: DeepSeekReplayBlock[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const content = message.content[index];
    if (!block || typeof block !== "object") return undefined;
    const value = block as Record<string, unknown>;
    if (value.type !== content.type) return undefined;
    if (value.type !== "text" && value.type !== "reasoning" && value.type !== "tool-call") return undefined;
    if (value.signature !== undefined && (value.type !== "reasoning" || typeof value.signature !== "string")) {
      return undefined;
    }
    output.push({
      type: value.type,
      ...(typeof value.signature === "string" ? { signature: value.signature } : {}),
    });
  }
  return responseRecord.model === targetModel ? output : undefined;
}
