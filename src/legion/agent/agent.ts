import type { AgentId } from "../kernel/brand.js";
import {
  BlockAssembler,
  createToolResultMessage,
  createUserMessage,
  LlmError,
  type GenerateOptions,
  type LlmMessage,
  type ToolCallBlock,
} from "../llm/index.js";
import type { LlmRuntime } from "../llm/runtime.js";
import type { Session } from "../session/session.js";
import type { SessionStore } from "../session/store.js";
import type { PromptComposer } from "../prompt/composer.js";
import type { ContextBuilder } from "../context/builder.js";
import type {
  AgentInfo,
  AgentOptions,
  AgentRunResult,
  AgentStatus,
  AgentToolExecutor,
} from "./types.js";

export interface LegionAgentOptions {
  id: AgentId;
  session: Session;
  sessions: SessionStore;
  llm: LlmRuntime;
  options: AgentOptions;
  executor?: AgentToolExecutor;
  prompt?: PromptComposer;
  contextBuilder?: ContextBuilder;
}

export class LegionAgent {
  readonly id: AgentId;
  readonly session: Session;
  private readonly sessions: SessionStore;
  private readonly llm: LlmRuntime;
  private readonly options: AgentOptions;
  private readonly executor: AgentToolExecutor | undefined;
  private readonly prompt: PromptComposer | undefined;
  private readonly contextBuilder: ContextBuilder | undefined;
  private readonly abortController = new AbortController();
  private _status: AgentStatus = "idle";

  constructor(input: LegionAgentOptions) {
    this.id = input.id;
    this.session = input.session;
    this.sessions = input.sessions;
    this.llm = input.llm;
    this.options = input.options;
    this.executor = input.executor;
    this.prompt = input.prompt;
    this.contextBuilder = input.contextBuilder;
  }

  get status(): AgentStatus {
    return this._status;
  }

  info(): AgentInfo {
    return { id: this.id, session: this.session, status: this._status };
  }

  async run(input: string | LlmMessage, signal?: AbortSignal): Promise<AgentRunResult> {
    if (this._status === "disposed") throw new Error("Agent is disposed.");
    if (this._status === "running") throw new Error("Agent is already running.");
    const message = typeof input === "string" ? createUserMessage(input) : input;
    await this.sessions.append(this.session, "user/message", { message });
    const runSignal = signal
      ? AbortSignal.any([signal, this.abortController.signal])
      : this.abortController.signal;
    this._status = "running";
    try {
      return await this.runLoop(runSignal);
    } finally {
      this._status = this.abortController.signal.aborted ? "disposed" : "idle";
    }
  }

  private async runLoop(signal: AbortSignal): Promise<AgentRunResult> {
    const maxSteps = Math.max(1, this.options.maxSteps ?? 20);
    const modelInfo = await this.llm.resolveModelInfo(
      this.options.provider,
      this.options.model,
      signal,
    );
    const baseSystem =
      this.options.system ??
      this.prompt?.render({
        cwd: this.session.header.cwd ?? process.cwd(),
        provider: this.options.provider,
        model: this.options.model,
        tools: this.options.tools ?? [],
        approvalMode: this.options.approvalMode ?? "ask",
        allowDestructive: this.options.allowDestructive ?? false,
        subagents: this.options.subagents ?? Boolean(this.executor),
      }) ??
      "";
    let last: LlmMessage | undefined;
    for (let step = 1; step <= maxSteps; step++) {
      if (signal.aborted) return { ok: false, reason: "aborted", stepsUsed: step - 1 };
      const built = this.contextBuilder?.build({
        system: baseSystem,
        messages: this.session.messages(),
        tools: this.options.tools ?? [],
        contextWindow: modelInfo.contextWindow,
        maxTokens: this.options.maxTokens ?? modelInfo.maxOutputTokens,
      });
      const request: GenerateOptions = {
        provider: this.options.provider,
        model: this.options.model,
        system: built?.system ?? baseSystem,
        messages: built?.messages ?? this.session.messages(),
        tools: built?.tools ?? this.options.tools ?? [],
        ...(this.options.temperature === undefined ? {} : { temperature: this.options.temperature }),
        ...(this.options.maxTokens === undefined ? {} : { maxTokens: this.options.maxTokens }),
        signal,
      };
      const prepared = await this.llm.prepareCall(request, signal);
      const assembler = new BlockAssembler();
      for await (const chunk of prepared.stream({ signal })) {
        if (chunk.type === "error") throw LlmError.fromFailure(chunk.failure);
        assembler.push(chunk);
      }
      if (assembler.failure) throw LlmError.fromFailure(assembler.failure);
      last = assembler.message({
        kind: "model",
        provider: this.options.provider,
        model: this.options.model,
      });
      await this.sessions.append(this.session, "assistant/message", { message: last });
      const calls = last.content.filter(
        (block): block is ToolCallBlock => block.type === "tool-call",
      );
      if (calls.length === 0) {
        if (assembler.finish === "max-tokens" || assembler.finish === "length") {
          return { ok: false, reason: "token_exhausted", stepsUsed: step, message: last };
        }
        if (assembler.blocks().length === 0) {
          return { ok: false, reason: "no_final_answer", stepsUsed: step, message: last };
        }
        return { ok: true, reason: "completed", stepsUsed: step, message: last };
      }
      for (const call of calls) {
        if (signal.aborted) return { ok: false, reason: "aborted", stepsUsed: step, message: last };
        const result = this.executor
          ? await this.executor(call, { session: this.session, signal })
          : {
              content: `No tool executor is configured for "${call.name}".`,
              isError: true,
            };
        const toolMessage = createToolResultMessage(
          call.id,
          call.name,
          result.content,
          { isError: result.isError },
        );
        await this.sessions.append(this.session, "tool/result", { message: toolMessage });
      }
    }
    return { ok: false, reason: "steps_exhausted", stepsUsed: maxSteps, message: last };
  }

  async dispose(): Promise<void> {
    if (this._status === "disposed") return;
    this.abortController.abort(new Error("Agent disposed."));
    this._status = "disposed";
  }
}
