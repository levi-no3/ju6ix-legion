import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../src/legion/kernel/index.js";
import type { Provider } from "../src/types.js";
import {
  backoffDelay,
  BlockAssembler,
  createUserMessage,
  LlmAdapter,
  LlmError,
  LlmRuntime,
  messageText,
  ProviderAdapter,
  resolveRetryPolicy,
  shouldRetry,
  TokenMeter,
  type GenerateOptions,
  type LlmModelInfo,
  type StreamChunk,
} from "../src/legion/llm/index.js";

class FakeAdapter extends LlmAdapter {
  async listModels(provider: string): Promise<LlmModelInfo[]> {
    return [{ id: "fake-1", provider, contextWindow: 32_000, maxOutputTokens: 4_096 }];
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: "reasoning-delta", text: "thinking" };
    yield { type: "text-delta", text: `echo:${messageText(options.messages[0])}` };
    yield { type: "tool-call", id: "call_1", name: "echo", arguments: '{"text":"ok"}' };
    yield { type: "usage", usage: { inputTokens: 10, outputTokens: 4 } };
    yield { type: "finish", reason: "tool-calls" };
  }
}

test("LLM runtime registers adapters, streams, assembles, and disposes", async () => {
  const ctx = new Context();
  const runtimeFiber = ctx.plugin(LlmRuntime);
  const meterFiber = ctx.plugin(TokenMeter);
  const llm = runtimeFiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  const meter = meterFiber.ctx.get<TokenMeter>("tokenMeter");
  assert.ok(meter);

  const registration = llm.registerAdapter("fake", new FakeAdapter());
  assert.deepEqual(llm.listProviders(), [{ id: "fake", name: "fake" }]);
  assert.equal(llm.listConfigurableProviders().length, 0);

  const options: GenerateOptions = {
    provider: "fake",
    model: "fake-1",
    messages: [createUserMessage("hello")],
  };
  const prepared = await llm.prepareCall(options);
  assert.equal(prepared.retryPolicy.mode, "normal");
  assert.equal(prepared.context.contextWindow, 32_000);

  const assembler = new BlockAssembler();
  for await (const chunk of prepared.stream()) assembler.push(chunk);
  assert.equal(assembler.finish, "tool-calls");
  assert.equal(assembler.usage?.outputTokens, 4);
  const message = assembler.message({ kind: "model", provider: "fake", model: "fake-1" });
  assert.equal(messageText(message), "echo:hello");
  assert.equal(message.content.filter((block) => block.type === "tool-call").length, 1);

  assert.ok(meter.measure([message]).totalTokens > 0);
  assert.equal(meter.contextPressure(1000, 4000).ratio, 0.25);

  registration.dispose();
  assert.equal(llm.listProviders().length, 0);
  assert.throws(() => llm.stream(options), /No adapter/);
  await runtimeFiber.dispose();
  await meterFiber.dispose();
  await ctx.dispose();
});

test("llm/stream waterfall listeners can wrap adapter output", async () => {
  const ctx = new Context();
  const fiber = ctx.plugin(LlmRuntime);
  const llm = fiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  llm.registerAdapter("fake", new FakeAdapter());

  fiber.ctx.on(
    "llm/stream",
    ((options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) =>
      (async function* () {
        yield { type: "text-delta", text: "prefix " } as StreamChunk;
        for await (const chunk of next()) yield chunk;
        void options;
      })()) as (...args: unknown[]) => unknown,
  );

  const text: string[] = [];
  for await (const chunk of llm.stream({
    provider: "fake",
    model: "fake-1",
    messages: [createUserMessage("x")],
  })) {
    if (chunk.type === "text-delta") text.push(chunk.text);
  }
  assert.equal(text.join(""), "prefix echo:x");
  await fiber.dispose();
  await ctx.dispose();
});

test("retry policy, backoff, and errors are deterministic", () => {
  const policy = resolveRetryPolicy();
  assert.equal(policy.mode, "normal");
  assert.equal(policy.maxRetries, 5);
  assert.equal(shouldRetry(policy, "TIMEOUT", 0), true);
  assert.equal(shouldRetry(policy, "TIMEOUT", 5), false);
  assert.equal(shouldRetry(policy, "AUTH", 0), false);
  const delay = backoffDelay(policy, 0, () => 0.5);
  assert.equal(delay, policy.initialDelayMs);
  const error = LlmError.fromFailure({ message: "expired", code: "AUTH", status: 401 });
  assert.equal(error.code, "AUTH");
  assert.equal(error.failure.status, 401);
});

test("ProviderAdapter bridges the existing Ju6ix provider interface", async () => {
  const provider: Provider = {
    name: "ollama",
    async stream(_request, handlers) {
      handlers.onText("legacy text");
      return {
        content: "legacy text",
        toolCalls: [{ id: "call_1", name: "echo", arguments: "{}" }],
        usage: { inputTokens: 2, outputTokens: 1 },
        finishReason: "tool-calls",
      };
    },
  };
  const ctx = new Context();
  const fiber = ctx.plugin(LlmRuntime);
  const llm = fiber.ctx.get<LlmRuntime>("llm");
  assert.ok(llm);
  llm.registerAdapter("ollama", new ProviderAdapter(provider, "Legacy", { contextWindow: 16_000, maxOutputTokens: 2_048 }));
  const info = await llm.resolveModelInfo("ollama", "legacy-model");
  assert.equal(info.contextWindow, 16_000);
  const assembler = new BlockAssembler();
  for await (const chunk of llm.stream({ provider: "ollama", model: "legacy-model", messages: [createUserMessage("hi")] })) {
    assembler.push(chunk);
  }
  assert.equal(assembler.finish, "tool-calls");
  assert.equal(assembler.blocks().filter((block) => block.type === "tool-call").length, 1);
  assert.equal(assembler.usage?.inputTokens, 2);
  await fiber.dispose();
  await ctx.dispose();
});
