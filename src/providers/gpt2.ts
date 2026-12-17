import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import type { ChatRequest, Message, Provider, ProviderResult, StreamHandlers } from "../types.js";

const CONTEXT_LIMIT = 1024;

interface WorkerRequest {
  id: number;
  prompt: string;
  max_new_tokens: number;
  temperature: number;
}

interface WorkerDone {
  input_tokens?: number;
  output_tokens?: number;
  finish_reason?: string;
}

function workerScriptPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/src/providers/gpt2.js -> repo root is ../../.. ; src/providers/gpt2.ts -> ../..
  const candidates = [
    path.join(here, "..", "..", "..", "gpt2", "worker.py"),
    path.join(here, "..", "..", "gpt2", "worker.py"),
    path.join(process.cwd(), "gpt2", "worker.py"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

function isLocalModelDir(candidate: string): boolean {
  return existsSync(path.join(candidate, "config.json"));
}

/** Bare Hub repo id: "gpt2" or "org/name" — no drive colon, backslash, or ./ ../ prefix. */
function isRepoId(value: string): boolean {
  return /^(?:[\w.-]+\/)?[\w.-]+$/.test(value) && !value.startsWith("./") && !value.startsWith("../");
}

/**
 * Resolve what to pass to the Python worker as GPT2_MODEL_DIR.
 *
 * Only an existing directory containing config.json is passed through.
 * If the bundled model folder is missing (the installed app ships only
 * worker.py, not the ~550 MB weights), return the bare repo id "gpt2"
 * so transformers downloads/caches it from the Hub instead of treating
 * a non-existent absolute path as a repo id — which fails with
 * "Repo id must use alphanumeric chars, '-', '_' or '.'".
 * An explicit GPT2_MODEL_DIR / baseUrl that is a bare repo id
 * ("gpt2" or "org/name") is honoured as-is.
 */
export function modelDirFor(baseUrl: string): string {
  const fromEnv = process.env.GPT2_MODEL_DIR?.trim();
  if (fromEnv) {
    if (isLocalModelDir(fromEnv)) return fromEnv;
    if (isRepoId(fromEnv)) return fromEnv;
    // Path-like but missing/incomplete: fall through to the bundled
    // model dir / Hub fallback rather than passing a bogus path.
  }
  const trimmed = (baseUrl || "").trim();
  if (trimmed && !/^https?:\/\//i.test(trimmed)) {
    if (isLocalModelDir(trimmed)) return trimmed;
    if (isRepoId(trimmed)) return trimmed;
  }
  const script = workerScriptPath();
  const bundled = path.join(path.dirname(script), "model");
  if (isLocalModelDir(bundled)) return bundled;
  return "gpt2";
}

function pythonCommand(): string {
  return process.env.GPT2_PYTHON?.trim() || (process.platform === "win32" ? "python" : "python3");
}

export function toGpt2Prompt(system: string, messages: Message[]): string {
  const parts: string[] = [];
  if (system.trim()) parts.push(system.trim());
  for (const message of messages) {
    if (message.role === "user") {
      const notes = (message.images ?? []).map(
        (image) => `[Image omitted${image.name ? `: ${image.name}` : ""} (${image.mimeType}). GPT-2 does not accept image input.]`,
      );
      parts.push([message.content, ...notes].filter(Boolean).join("\n\n"));
    } else if (message.role === "assistant") {
      if (message.content) parts.push(message.content);
    }
    // Tool results are ignored: GPT-2 cannot call tools.
  }
  return parts.join("\n\n");
}

class Gpt2Worker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<
    number,
    {
      handlers: StreamHandlers;
      content: string;
      resolve: (result: ProviderResult) => void;
      reject: (error: Error) => void;
      settled: boolean;
    }
  >();

  constructor(private readonly modelDir: string) {}

  private ensureStarted(): Promise<void> {
    if (this.child && this.readyPromise) return this.readyPromise;
    const script = workerScriptPath();
    const child = spawn(pythonCommand(), ["-u", script], {
      cwd: path.dirname(script),
      env: { ...process.env, GPT2_MODEL_DIR: this.modelDir, PYTHONUNBUFFERED: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => this.onLine(line));

    child.stderr.on("data", () => {
      // Python warnings (torch deprecations etc.) are noise for the UI.
    });
    child.on("error", (error) => {
      this.failAll(new Error(`GPT-2 worker failed to start: ${error.message}`));
    });
    child.on("exit", (code) => {
      if (this.child === child) {
        this.child = null;
        this.readyPromise = null;
      }
      if (code !== 0 && code !== null) {
        this.failAll(new Error(`GPT-2 worker exited with code ${code}. Is Python with transformers/torch installed?`));
      }
    });

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("GPT-2 worker timed out loading the model (30s)."));
      }, 30_000);
      timer.unref?.();
      this.onReady = () => {
        clearTimeout(timer);
        resolve();
      };
      this.onReadyError = (error) => {
        clearTimeout(timer);
        reject(error);
      };
    });
    return this.readyPromise;
  }

  private onReady: (() => void) | null = null;
  private onReadyError: ((error: Error) => void) | null = null;

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    if (payload.type === "ready") {
      this.onReady?.();
      this.onReady = null;
      return;
    }
    if (payload.type === "error" && payload.id === undefined) {
      const message = typeof payload.error === "string" ? payload.error : "GPT-2 worker error.";
      this.onReadyError?.(new Error(message));
      this.onReadyError = null;
      this.failAll(new Error(message));
      return;
    }
    const id = typeof payload.id === "number" ? payload.id : NaN;
    const entry = this.pending.get(id);
    if (!entry || entry.settled) return;
    if (payload.type === "token" && typeof payload.text === "string" && payload.text) {
      entry.content += payload.text;
      entry.handlers.onText(payload.text);
    } else if (payload.type === "done") {
      entry.settled = true;
      this.pending.delete(id);
      const done = payload as unknown as WorkerDone;
      entry.resolve({
        content: entry.content,
        toolCalls: [],
        usage: {
          inputTokens: typeof done.input_tokens === "number" ? done.input_tokens : undefined,
          outputTokens: typeof done.output_tokens === "number" ? done.output_tokens : undefined,
        },
        finishReason: typeof done.finish_reason === "string" ? done.finish_reason : "stop",
      });
    } else if (payload.type === "error") {
      entry.settled = true;
      this.pending.delete(id);
      entry.reject(new Error(typeof payload.error === "string" ? payload.error : "GPT-2 generation failed."));
    }
  }

  private failAll(error: Error): void {
    this.onReadyError?.(error);
    this.onReadyError = null;
    for (const entry of this.pending.values()) {
      if (!entry.settled) {
        entry.settled = true;
        entry.reject(error);
      }
    }
    this.pending.clear();
  }

  async generate(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    await this.ensureStarted();
    const child = this.child;
    if (!child) throw new Error("GPT-2 worker is not running.");

    const prompt = toGpt2Prompt(request.system, request.messages);
    const maxNew = Math.max(1, Math.min(request.maxTokens || 256, CONTEXT_LIMIT));
    const id = this.nextId++;

    return new Promise<ProviderResult>((resolve, reject) => {
      const entry = { handlers, content: "", resolve, reject, settled: false };
      this.pending.set(id, entry);
      const onAbort = () => {
        if (entry.settled) return;
        entry.settled = true;
        this.pending.delete(id);
        try {
          child.kill();
        } catch {
          // ignore
        }
        if (this.child === child) {
          this.child = null;
          this.readyPromise = null;
        }
        reject(new Error("Aborted."));
      };
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const payload: WorkerRequest = {
        id,
        prompt,
        max_new_tokens: maxNew,
        temperature: request.temperature,
      };
      child.stdin.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error && !entry.settled) {
          entry.settled = true;
          this.pending.delete(id);
          reject(new Error(`Could not send prompt to GPT-2 worker: ${error.message}`));
        }
      });
    });
  }
}

let sharedWorker: Gpt2Worker | null = null;
let sharedModelDir = "";

export class Gpt2Provider implements Provider {
  readonly name = "gpt2" as const;
  private readonly worker: Gpt2Worker;

  constructor(options: { baseUrl: string; apiKey: string }) {
    const modelDir = modelDirFor(options.baseUrl);
    if (!sharedWorker || sharedModelDir !== modelDir) {
      sharedWorker = new Gpt2Worker(modelDir);
      sharedModelDir = modelDir;
    }
    this.worker = sharedWorker;
  }

  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ProviderResult> {
    if (request.messages.some((m) => m.role === "user" && (m.images?.length ?? 0) > 0)) {
      handlers.onNotice?.("GPT-2 is text-only. Attached images were omitted.");
    }
    return this.worker.generate(request, handlers);
  }
}
