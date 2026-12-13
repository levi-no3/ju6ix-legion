import test from "node:test";
import assert from "node:assert/strict";
import {
  createDefaultPromptComposer,
  PromptComposer,
} from "../src/legion/prompt/index.js";
import { ContextBuilder } from "../src/legion/context/index.js";
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
} from "../src/legion/llm/index.js";

const context = {
  cwd: "C:\\project",
  provider: "openai",
  model: "test-model",
  tools: [
    { name: "read_file", description: "Read a file", parameters: { type: "object" } },
  ],
  approvalMode: "ask" as const,
  allowDestructive: false,
  subagents: true,
};

test("default prompt sections disclose environment, tools, and approval mode", () => {
  const composer = createDefaultPromptComposer();
  const ask = composer.render(context);
  assert.match(ask, /Ju6ix Legion/);
  assert.match(ask, /read_file/);
  assert.match(ask, /Approval mode: ask/);
  assert.match(ask, /require approval/);
  assert.match(ask, /read-only subagents/);

  const yolo = composer.render({
    ...context,
    approvalMode: "yolo",
    allowDestructive: false,
  });
  assert.match(yolo, /Approval mode: yolo/);
  assert.match(yolo, /No human approval|Destructive commands still require/);
  assert.doesNotMatch(yolo, /File writes and shell commands require approval/);
});

test("prompt sections register with duplicate protection and dispose", () => {
  const composer = new PromptComposer();
  const dispose = composer.register({ key: "one", render: () => "one" });
  assert.throws(() => composer.register({ key: "one", render: () => "two" }), /already registered/);
  assert.equal(composer.render(context), "one");
  dispose();
  assert.equal(composer.keys().length, 0);
});

test("context builder trims tool output and drops oldest turns", () => {
  const builder = new ContextBuilder({ safetyMultiplier: 1 });
  const tool = createToolResultMessage("call_1", "read_file", "x".repeat(20_000));
  const messages = [
    createUserMessage("old request " + "a".repeat(10_000)),
    createAssistantMessage("old answer " + "b".repeat(10_000)),
    createUserMessage("new request " + "c".repeat(10_000)),
    createAssistantMessage([{ type: "tool-call", id: "call_1", name: "read_file", arguments: "{}" }]),
    tool,
  ];
  const built = builder.build({
    system: "system",
    messages,
    tools: [],
    contextWindow: 6_000,
    maxTokens: 1_000,
  });
  assert.ok(built.estimatedTokens <= built.budget);
  assert.equal(built.droppedMessages, 2);
  assert.equal(built.truncated, true);
  const toolMessage = built.messages.find((message) => message.role === "tool");
  assert.ok(toolMessage);
  assert.match(
    toolMessage.content.filter((block) => block.type === "text").map((block) => block.text).join(""),
    /truncated to fit context/,
  );
});

test("context builder fails explicitly when the system prompt cannot fit", () => {
  const builder = new ContextBuilder({ safetyMultiplier: 1 });
  assert.throws(
    () =>
      builder.build({
        system: "x".repeat(20_000),
        messages: [createUserMessage("hi")],
        tools: [],
        contextWindow: 2_000,
        maxTokens: 500,
      }),
    /context_window_exceeded/,
  );
});
