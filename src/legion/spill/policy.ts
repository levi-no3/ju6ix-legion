/**
 * Token-budgeted tool-result retention.
 *
 * A result above the inline budget is saved in full through the spill service;
 * the model sees a head/tail preview plus a recoverable location notice. The
 * notice format is stable and detectable after persistence.
 *
 * @module legion/spill/policy
 */

import { Buffer } from "node:buffer";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import type { SpillService } from "./service.js";

const DEFAULT_MAX_INLINE_TOKENS = 8_000;
const GAP = "\n\n[...]\n\n";
const LOCATION = " Full result stored at: ";
const GUIDANCE = " Read it with the read tool using offset and length.";

/** Locator and recovery guidance embedded in a spill notice. */
export interface SpillNoticeRef {
  locator: string;
  retrievalHint?: string;
}

/** Format the recoverable notice appended to a retained preview. */
export function formatSpillNotice(
  omittedBytes: number,
  ref: SpillNoticeRef,
  images = 0,
): string {
  const imageNotice = images > 0 ? ` Omitted ${images} images.` : "";
  return `(Truncated ${omittedBytes} bytes.${imageNotice}${LOCATION}${ref.locator}.${ref.retrievalHint ?? GUIDANCE})`;
}

/** Recognize a complete spill notice at the end of persisted text. */
export function hasSpillNotice(text: string): boolean {
  if (!text.endsWith(")")) return false;
  const start = text.lastIndexOf("\n\n(");
  const candidate = text.slice(start < 0 ? 0 : start + 2);
  return (
    /^\(Truncated \d+ bytes\.(?: Omitted \d+ images\.)? Full result stored at: .+\.(?: .+)?\)$/.test(
      candidate,
    ) && candidate.includes(LOCATION)
  );
}

/** Rough token estimate used only for retention decisions. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/** Split text into a retained head and tail within a character budget. */
export function retainText(
  text: string,
  maxChars: number,
): { head: string; tail: string; omittedBytes: number } {
  if (text.length <= maxChars) return { head: text, tail: "", omittedBytes: 0 };
  const budget = Math.max(0, maxChars);
  const headLength = Math.ceil(budget * 0.6);
  const tailLength = Math.max(0, budget - headLength);
  const head = text.slice(0, headLength);
  const tail = tailLength > 0 ? text.slice(-tailLength) : "";
  const omitted = text.slice(headLength, text.length - tailLength);
  return { head, tail, omittedBytes: Buffer.byteLength(omitted, "utf8") };
}

/** Result of applying the policy to one text. */
export interface SpillBoundText {
  text: string;
  spilled: boolean;
  path?: string;
  originalLength: number;
  omittedBytes?: number;
}

/** Options for {@link SpillPolicyService}. */
export interface SpillPolicyOptions {
  /** Maximum estimated tokens retained inline; defaults to 8,000. */
  maxInlineTokens?: number;
  /** Override the context's spill service, mainly for tests. */
  spill?: SpillService;
}

export class SpillPolicyService extends Service {
  static provide = "spillPolicy";

  private readonly maxInlineTokens: number;
  private readonly spill: SpillService | undefined;

  constructor(ctx: Context, options: SpillPolicyOptions = {}) {
    super(ctx);
    const value = options.maxInlineTokens ?? DEFAULT_MAX_INLINE_TOKENS;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("maxInlineTokens must be a non-negative integer.");
    }
    this.maxInlineTokens = value;
    this.spill = options.spill;
  }

  /** Bound one tool result, saving the complete text when it overflows. */
  async bound(
    text: string,
    options: { key?: string; toolName?: string } = {},
  ): Promise<SpillBoundText> {
    if (estimateTokens(text) <= this.maxInlineTokens) {
      return { text, spilled: false, originalLength: text.length };
    }
    const spill = this.spill ?? (this.ctx.spill as SpillService | undefined);
    if (spill === undefined) {
      throw new Error("No spill service is registered for spill-policy.");
    }
    const record = await spill.save(
      text,
      options.key ?? options.toolName ?? "tool-result",
    );
    const maxChars = Math.max(80, this.maxInlineTokens * 4 - 240);
    const retained = retainText(text, maxChars);
    const notice = formatSpillNotice(
      retained.omittedBytes,
      {
        locator: record.path,
        retrievalHint: " Read it with the read tool using offset and length.",
      },
    );
    if (estimateTokens(notice) > this.maxInlineTokens) {
      return {
        text: notice,
        spilled: true,
        path: record.path,
        originalLength: text.length,
        omittedBytes: Buffer.byteLength(text, "utf8"),
      };
    }
    const preview = retained.tail.length > 0
      ? `${retained.head}${GAP}${retained.tail}\n\n${notice}`
      : `${retained.head}\n\n${notice}`;
    this.ctx.emit("spill/policy-applied", {
      path: record.path,
      originalLength: text.length,
      omittedBytes: retained.omittedBytes,
    });
    return {
      text: preview,
      spilled: true,
      path: record.path,
      originalLength: text.length,
      omittedBytes: retained.omittedBytes,
    };
  }
}
