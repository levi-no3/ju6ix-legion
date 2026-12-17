import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { clampMaxTokens } from "../src/config.js";
import { toAnthropicMessages } from "../src/providers/anthropic.js";
import { parseModelImageSupport } from "../src/providers/capabilities.js";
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

  const textOnly = toOpenAIMessages("system", messages, { imageSupport: false }) as Array<
    Record<string, any>
  >;
  assert.equal(typeof textOnly[1].content, "string");
  assert.match(textOnly[1].content, /Image omitted: shot\.png/);
  assert.match(textOnly[1].content, /does not accept image input/);
  assert.doesNotMatch(JSON.stringify(textOnly), /aGVsbG8=/);

  const anthropic = toAnthropicMessages(messages) as Array<Record<string, any>>;
  assert.equal(anthropic[0].role, "user");
  assert.equal(anthropic[0].content[1].type, "image");
  assert.equal(anthropic[0].content[1].source.media_type, "image/png");
  assert.equal(anthropic[0].content[1].source.data, "aGVsbG8=");

  const ollama = toOllamaMessages("system", messages) as Array<Record<string, any>>;
  assert.deepEqual(ollama[1].images, ["aGVsbG8="]);
  assert.equal(ollama[1].content, "look");
});

test("GPT-2 prompt flattens chat history and omits images", async () => {
  const { toGpt2Prompt } = await import("../src/providers/gpt2.js");
  const prompt = toGpt2Prompt("You are helpful.", [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi there" },
    {
      role: "user",
      content: "Look at this",
      images: [{ mimeType: "image/png", data: "aGVsbG8=", name: "shot.png" }],
    },
    { role: "tool", toolCallId: "call_1", name: "read_file", content: "file contents" },
  ]);
  assert.match(prompt, /^You are helpful\./);
  assert.match(prompt, /Hello/);
  assert.match(prompt, /Hi there/);
  assert.match(prompt, /Look at this/);
  assert.match(prompt, /Image omitted: shot\.png/);
  assert.doesNotMatch(prompt, /aGVsbG8=/);
  assert.doesNotMatch(prompt, /file contents/);
});

test("GPT-2 model dir resolution falls back to the repo id when the local path is missing", async () => {
  const { modelDirFor } = await import("../src/providers/gpt2.js");
  const original = process.env.GPT2_MODEL_DIR;
  try {
    // Installed app ships worker.py without the model weights: the
    // absolute path does not exist, so it must not be passed through
    // (transformers would reject it as an invalid repo id).
    const bogus = "C:\\Users\\someone\\AppData\\Local\\Programs\\Ju6ix Legion 1.0\\app\\gpt2\\model";
    process.env.GPT2_MODEL_DIR = bogus;
    const fallback = modelDirFor("");
    assert.notEqual(fallback, bogus);
    // Either the bundled repo model (when present) or the Hub repo id.
    assert.ok(fallback === "gpt2" || existsSync(path.join(fallback, "config.json")));

    // An explicit bare repo id is honoured.
    process.env.GPT2_MODEL_DIR = "openai-community/gpt2";
    assert.equal(modelDirFor(""), "openai-community/gpt2");

    // An existing local model dir (with config.json) is honoured.
    const repoModel = path.join(process.cwd(), "gpt2", "model");
    if (existsSync(path.join(repoModel, "config.json"))) {
      process.env.GPT2_MODEL_DIR = repoModel;
      assert.equal(modelDirFor(""), repoModel);
    }
  } finally {
    if (original === undefined) delete process.env.GPT2_MODEL_DIR;
    else process.env.GPT2_MODEL_DIR = original;
  }
});

test("model image support is parsed from OpenAI-compatible metadata", () => {
  const parsed = parseModelImageSupport({
    data: [
      { id: "text-only", input_modalities: ["text"] },
      { id: "vision", input_modalities: ["text", "image"] },
      { id: "openrouter-vision", architecture: { input_modalities: ["image"] } },
      { id: "legacy-vision", modalities: ["text", "image"] },
      { id: "capability-vision", capabilities: { vision: true } },
      { id: "unknown" },
    ],
  });
  assert.equal(parsed.get("text-only"), false);
  assert.equal(parsed.get("vision"), true);
  assert.equal(parsed.get("openrouter-vision"), true);
  assert.equal(parsed.get("legacy-vision"), true);
  assert.equal(parsed.get("capability-vision"), true);
  assert.equal(parsed.has("unknown"), false);
});

test("OpenAI provider omits images for a model advertised as text-only", async () => {
  const bodies: Array<Record<string, any>> = [];
  const notices: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(
        JSON.stringify({ data: [{ id: "text-only", input_modalities: ["text"] }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, any>);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const provider = new OpenAIProvider({ baseUrl: "https://capabilities-text-only.test", apiKey: "k" });
    const result = await provider.stream(
      {
        model: "text-only",
        system: "system",
        messages: [
          {
            role: "user",
            content: "look",
            images: [{ mimeType: "image/png", data: "aGVsbG8=", name: "shot.png" }],
          },
        ],
        tools: [],
        temperature: 0,
        maxTokens: 100,
        contextWindow: 8192,
        signal: new AbortController().signal,
      },
      { onText: () => {}, onNotice: (message) => notices.push(message) },
    );
    assert.equal(result.content, "ok");
    assert.equal(bodies.length, 1);
    assert.equal(typeof bodies[0].messages[1].content, "string");
    assert.match(bodies[0].messages[1].content, /Image omitted: shot\.png/);
    assert.doesNotMatch(JSON.stringify(bodies[0]), /aGVsbG8=/);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /does not accept image input/);
  } finally {
    globalThis.fetch = original;
  }
});

test("OpenAI provider retries without images and remembers the rejection", async () => {
  const bodies: Array<Record<string, any>> = [];
  const notices: string[] = [];
  let chatCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response("unavailable", { status: 503 });
    }
    chatCalls++;
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, any>);
    if (chatCalls === 1) {
      return new Response(
        JSON.stringify({ error: { message: "messages[1].content must be a string" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const provider = new OpenAIProvider({ baseUrl: "https://capabilities-fallback.test", apiKey: "k" });
    const request = {
      model: "text-only",
      system: "system",
      messages: [
        {
          role: "user" as const,
          content: "look",
          images: [{ mimeType: "image/png", data: "aGVsbG8=", name: "shot.png" }],
        },
      ],
      tools: [],
      temperature: 0,
      maxTokens: 100,
      contextWindow: 8192,
      signal: new AbortController().signal,
    };
    const first = await provider.stream(request, {
      onText: () => {},
      onNotice: (message) => notices.push(message),
    });
    assert.equal(first.content, "ok");
    assert.equal(bodies.length, 2);
    assert.equal(Array.isArray(bodies[0].messages[1].content), true);
    assert.equal(typeof bodies[1].messages[1].content, "string");
    assert.doesNotMatch(JSON.stringify(bodies[1]), /aGVsbG8=/);
    assert.match(notices[0], /Retrying without the attached images/);

    const second = await provider.stream(request, { onText: () => {} });
    assert.equal(second.content, "ok");
    assert.equal(bodies.length, 3);
    assert.equal(typeof bodies[2].messages[1].content, "string");
  } finally {
    globalThis.fetch = original;
  }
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
