import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../src/legion/kernel/index.js";
import {
  BlockAssembler,
  createAssistantMessage,
  createUserMessage,
  DeepSeekAdapter,
  LlmApiExtensionRegistry,
  deepSeekImageTokens,
  deepSeekRequestImageDimensions,
  deepSeekReplayState,
  LlmAdapter,
  LlmRuntime,
  readDeepSeekReplay,
  streamWithRetry,
  TokenUsageLedger,
  type GenerateOptions,
  type LlmModelInfo,
  type StreamChunk,
} from "../src/legion/llm/index.js";
import type { Provider } from "../src/types.js";

test("LLM API extension registry prepares fields, headers, and acceptance", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(LlmApiExtensionRegistry);
  const registry = fiber.ctx.get<LlmApiExtensionRegistry>("llmApiExtensions");
  assert.ok(registry);
  let accepted = 0;

  assert.throws(
    () => registry.registerHeader("x-legacy-trace", { value: () => "legacy" }),
    /x-ju6ix-legion/,
  );
  registry.register("trace", {
    prepare: () => ({ value: { enabled: true }, accept: () => { accepted++; } }),
  });
  registry.registerHeader("x-ju6ix-legion-trace", {
    value: (request) => (request.sessionId ? request.sessionId : undefined),
  });

  const controller = new AbortController();
  const prepared = await registry.prepare({
    body: { model: "deepseek-flash" },
    signal: controller.signal,
  });
  assert.deepEqual({ ...prepared.fields }, { trace: { enabled: true } });
  assert.deepEqual(registry.headers({ sessionId: "session-1" }), {
    "x-ju6ix-legion-trace": "session-1",
  });
  await prepared.accept();
  await prepared.accept();
  assert.equal(accepted, 1);
  await fiber.dispose();
  await ctx.dispose();
});

test("DeepSeek adapter, image accounting, and replay metadata work", async () => {
  const provider: Provider = {
    name: "openai",
    async stream(_request, handlers) {
      handlers.onText("ok");
      return { content: "ok", toolCalls: [], finishReason: "stop" };
    },
  };
  const adapter = new DeepSeekAdapter(provider, "DeepSeek");
  const info = await adapter.resolveModelInfo("openai", "deepseek-flash");
  assert.equal(info.provider, "openai");
  assert.equal(info.contextWindow, 1_048_576);
  assert.equal(deepSeekImageTokens(544, 544) <= 1024, true);
  assert.deepEqual(deepSeekRequestImageDimensions(100, 50), { width: 100, height: 50 });

  const blocks = [
    { type: "text" as const, text: "answer" },
    { type: "reasoning" as const, text: "thought" },
    { type: "tool-call" as const, id: "call_1", name: "echo", arguments: "{}" },
  ];
  const message = createAssistantMessage(blocks, {
    kind: "model",
    provider: "openai",
    model: "deepseek-flash",
    replayState: deepSeekReplayState("deepseek-flash", [
      { type: "text" },
      { type: "reasoning", signature: "sig" },
      { type: "tool-call" },
    ]),
  });
  assert.deepEqual(readDeepSeekReplay(message, "deepseek-flash"), [
    { type: "text" },
    { type: "reasoning", signature: "sig" },
    { type: "tool-call" },
  ]);
  assert.equal(readDeepSeekReplay(message, "other"), undefined);
});

test("retryable stream retries only before emitting a chunk", async () => {
  let attempts = 0;
  class FlakyAdapter extends LlmAdapter {
    async listModels(provider: string): Promise<LlmModelInfo[]> {
      return [{ id: "flaky", provider }];
    }

    async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      attempts++;
      if (attempts === 1) throw Object.assign(new Error("temporary transport"), { code: "TRANSPORT" });
      yield { type: "text-delta", text: "recovered" };
      yield { type: "finish", reason: "stop" };
    }
  }

  const ctx = new Context();
  const fiber = ctx.plugin(LlmRuntime);
  const llm = fiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  llm.registerAdapter("flaky", new FlakyAdapter(), {
    retryPolicy: { mode: "normal", maxRetries: 1, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  });
  const assembler = new BlockAssembler();
  for await (const chunk of streamWithRetry(llm, {
    provider: "flaky",
    model: "flaky",
    messages: [createUserMessage("hi")],
  })) {
    assembler.push(chunk);
  }
  assert.equal(attempts, 2);
  assert.equal(assembler.blocks().find((block) => block.type === "text")?.type, "text");
  await fiber.dispose();
  await ctx.dispose();
});

test("token usage ledger accumulates disjoint buckets", () => {
  const ledger = new TokenUsageLedger();
  ledger.add({ inputTokens: 10, outputTokens: 4, cacheReadTokens: 2, reasoningTokens: 1 });
  ledger.add({ inputTokens: 5, outputTokens: 3 });
  assert.equal(ledger.totalTokens, 24);
  assert.equal(ledger.snapshot().reasoningTokens, 1);
  ledger.reset();
  assert.equal(ledger.totalTokens, 0);
});
