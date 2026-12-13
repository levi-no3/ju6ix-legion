import test from "node:test";
import assert from "node:assert/strict";
import { clampMaxTokens } from "../src/config.js";
import { toAnthropicMessages } from "../src/providers/anthropic.js";
import { OpenAIProvider } from "../src/providers/openai.js";
import { toOpenAIMessages } from "../src/providers/openai.js";
import { toOllamaMessages } from "../src/providers/ollama.js";
import { parseNDJSON, parseSSE } from "../src/providers/sse.js";
import type { Message } from "../src/types.js";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

test("SSE parser handles events, comments, multiline data, and CRLF", async () => {
  const events = [];
  const body = streamFrom([
    "event: message\r\ndata: first\r\n\r\n",
    ": comment\ndata: line one\ndata: line two\n\n",
    "data: tail",
  ]);
  for await (const event of parseSSE(body)) events.push(event);
  assert.deepEqual(events, [
    { event: "message", data: "first" },
    { data: "line one\nline two" },
    { data: "tail" },
  ]);
});

test("NDJSON parser emits complete lines", async () => {
  const lines = [];
  for await (const line of parseNDJSON(streamFrom(['{"a":1}\n', '{"b":', "2}\n"]))) {
    lines.push(line);
  }
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
});

test("OpenAI messages preserve tool calls and tool results", () => {
  const messages: Message[] = [
    { role: "user", content: "read it" },
    {
      role: "assistant",
      content: "ok",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: '{"path":"a.ts"}' }],
    },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: "contents" },
  ];
  const converted = toOpenAIMessages("system", messages) as Array<Record<string, any>>;
  assert.equal(converted.length, 4);
  assert.equal(converted[0].role, "system");
  assert.equal(converted[2].tool_calls[0].id, "call_1");
  assert.equal(converted[2].tool_calls[0].function.name, "read_file");
  assert.equal(converted[3].tool_call_id, "call_1");
  assert.equal(converted[3].content, "contents");
});

test("Anthropic messages group consecutive tool results", () => {
  const messages: Message[] = [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      toolCalls: [
        { id: "call_1", name: "read_file", arguments: '{"path":"a"}' },
        { id: "call_2", name: "read_file", arguments: '{"path":"b"}' },
      ],
    },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: "A" },
    { role: "tool", toolCallId: "call_2", name: "read_file", content: "B", isError: true },
  ];
  const converted = toAnthropicMessages(messages) as Array<Record<string, any>>;
  assert.equal(converted.length, 3);
  assert.equal(converted[1].role, "assistant");
  assert.equal(converted[1].content[0].type, "tool_use");
  assert.equal(converted[1].content[0].input.path, "a");
  assert.equal(converted[2].role, "user");
  assert.equal(converted[2].content.length, 2);
  assert.equal(converted[2].content[0].tool_use_id, "call_1");
  assert.equal(converted[2].content[1].is_error, true);
});

test("Ollama messages include parsed tool arguments and tool names", () => {
  const messages: Message[] = [
    { role: "user", content: "go" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_1", name: "read_file", arguments: '{"path":"a.ts"}' }],
    },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: "contents" },
  ];
  const converted = toOllamaMessages("system", messages) as Array<Record<string, any>>;
  assert.equal(converted.length, 4);
  assert.deepEqual(converted[2].tool_calls[0].function.arguments, { path: "a.ts" });
  assert.equal(converted[3].role, "tool");
  assert.equal(converted[3].tool_name, "read_file");
});

test("image attachments are encoded for each provider", () => {
  const image = { mimeType: "image/png", data: "aGVsbG8=", name: "shot.png" };
  const messages: Message[] = [{ role: "user", content: "look", images: [image] }];

  const openai = toOpenAIMessages("system", messages) as Array<Record<string, any>>;
  assert.equal(openai[1].role, "user");
  assert.equal(Array.isArray(openai[1].content), true);
  assert.equal(openai[1].content[1].type, "image_url");
  assert.match(openai[1].content[1].image_url.url, /^data:image\/png;base64,/);

  const anthropic = toAnthropicMessages(messages) as Array<Record<string, any>>;
  assert.equal(anthropic[0].role, "user");
  assert.equal(anthropic[0].content[1].type, "image");
  assert.equal(anthropic[0].content[1].source.media_type, "image/png");
  assert.equal(anthropic[0].content[1].source.data, "aGVsbG8=");

  const ollama = toOllamaMessages("system", messages) as Array<Record<string, any>>;
  assert.deepEqual(ollama[1].images, ["aGVsbG8="]);
  assert.equal(ollama[1].content, "look");
});

test("output tokens are clamped and max_completion_tokens is retried", async () => {
  assert.equal(clampMaxTokens(128_000, "deepseek/deepseek-v4.1-flash:free"), 8192);
  assert.equal(clampMaxTokens(128_000, "gpt-4o-mini"), 16384);
  const bodies: string[] = [];
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: "unsupported parameter: max_tokens" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const provider = new OpenAIProvider({ baseUrl: "https://example.test", apiKey: "" });
    const result = await provider.stream(
      {
        model: "gpt-4o-mini",
        system: "",
        messages: [{ role: "user", content: "hi" }],
        tools: [],
        temperature: 0,
        maxTokens: 128_000,
        contextWindow: 128_000,
        signal: new AbortController().signal,
      },
      { onText: () => {}, onReasoning: () => {} },
    );
    assert.equal(result.content, "ok");
    assert.match(bodies[0], /"max_tokens":16384/);
    assert.match(bodies[1], /"max_completion_tokens":16384/);
    assert.doesNotMatch(bodies[1], /"max_tokens":/);
  } finally {
    globalThis.fetch = original;
  }
});
