import test from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, prepareContext } from "../src/context.js";
import type { Message } from "../src/types.js";

const bigText = "word ".repeat(2000);

test("old turns are dropped to fit the context window", () => {
  const messages: Message[] = [
    { role: "user", content: "old question" },
    {
      role: "assistant",
      content: bigText,
      toolCalls: [{ id: "call_1", name: "read_file", arguments: "{}" }],
    },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: bigText },
    { role: "assistant", content: "old answer" },
    { role: "user", content: "new question" },
    { role: "assistant", content: "new answer" },
  ];

  const result = prepareContext(messages, {
    system: "system prompt",
    tools: [],
    contextWindow: 3000,
    maxTokens: 500,
  });

  assert.equal(result[result.length - 1].content, "new answer");
  assert.equal(result[0].content, "new question");
  assert.equal(result.some((message) => message.content.includes("old question")), false);
  assert.equal(messages.length, 6);
});

test("a huge single prompt is trimmed but preserved", () => {
  const messages: Message[] = [{ role: "user", content: "a".repeat(20_000) }];
  const result = prepareContext(messages, {
    system: "system",
    tools: [],
    contextWindow: 2000,
    maxTokens: 500,
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].role, "user");
  assert.ok(result[0].content.length < 20_000);
  assert.match(result[0].content, /trimmed to fit context/);
});

test("large tool output is trimmed before dropping turns", () => {
  const messages: Message[] = [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "shell", arguments: '{"command":"x"}' }],
    },
    { role: "tool", toolCallId: "call_1", name: "shell", content: "x".repeat(30_000) },
  ];
  const result = prepareContext(messages, {
    system: "system",
    tools: [],
    contextWindow: 4000,
    maxTokens: 500,
  });
  const toolMessage = result.find((message) => message.role === "tool");
  assert.ok(toolMessage);
  assert.ok(toolMessage.content.length < 30_000);
  assert.equal(result[0].role, "user");
});

test("token estimation counts non-ascii text", () => {
  assert.ok(estimateTokens("hello world") > 0);
  assert.ok(estimateTokens("你好世界") >= 3);
});

test("an oversized context fails explicitly instead of dispatching", () => {
  assert.throws(
    () =>
      prepareContext([{ role: "user", content: "hi" }], {
        system: "x".repeat(10_000),
        tools: [],
        contextWindow: 2000,
        maxTokens: 500,
      }),
    /context_window_exceeded/,
  );
});
test("CJK text is not under-counted", () => {
  assert.ok(estimateTokens(String.fromCharCode(0x65e5, 0x672c, 0x8a9e, 0x306e, 0x9577, 0x3044, 0x6587, 0x7ae0)) >= 8);
});
