import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { Context } from "../src/legion/kernel/index.js";
import {
  BUNDLE_PRESET_IDS,
  BundleError,
  BundleRegistry,
  type BundlePreset,
} from "../src/legion/bundle/index.js";
import {
  ApiError,
  ApiGateway,
  JobController,
  RemoteAccessService,
  RemotesService,
  SessionController,
  SettingsController,
  TerminalController,
  WorkspaceController,
  WorkspaceFilesController,
} from "../src/legion/api/index.js";
import { SessionStore } from "../src/legion/session/index.js";
import { SettingsService } from "../src/legion/settings/index.js";
import { WorkspaceService } from "../src/legion/workspace/index.js";
import { JobService } from "../src/legion/jobs/index.js";
import { SubprocessService } from "../src/legion/subprocess/index.js";
import { HostWebServer } from "../src/legion/host/index.js";
import {
  COMPACT_USAGE,
  CompactionService,
  PRUNE_MARKER,
  adjustRegionForToolPairs,
  extractiveSummary,
  offloadImages,
  parseCompactCommand,
  pruneToolResultsByBudget,
  resolvePruneConfig,
  runCompactCommand,
  selectCompactableRegion,
  type ImageOffloadOptions,
} from "../src/legion/compaction/index.js";
import { type LlmMessage } from "../src/legion/llm/index.js";
import {
  LspError,
  LspMessageDecoder,
  LspService,
  createLspTool,
  encodeLspMessage,
  normalizeHover,
  normalizeLocations,
  pathToUri,
  uriToPath,
} from "../src/legion/lsp/index.js";
import {
  AcpBridge,
  AcpError,
  AcpMessageDecoder,
  AcpService,
  AcpToolCallTracker,
  encodeAcpMessage,
  toolCallText,
  type AcpSessionHandler,
  type AcpSessionUpdate,
} from "../src/legion/acp/index.js";
import {
  ACCOUNT_CREDENTIAL_KEY,
  ACCOUNT_TOKEN_HEADER,
  AccountError,
  AccountService,
  DeepSeekAuthError,
  DeepSeekAuthService,
  parseNotificationBatch,
  type AccountFetch,
} from "../src/legion/account/index.js";
import { CredentialStore, credentialRef } from "../src/legion/auth/index.js";

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function asMessage(
  role: LlmMessage["role"],
  text: string,
  options: { toolCall?: boolean; toolCallId?: string; content?: unknown } = {},
): LlmMessage {
  const content = options.content === undefined
    ? options.toolCall === true
      ? [{ type: "tool-call" as const, id: "call-1", name: "read", arguments: "{}" }]
      : [{ type: "text" as const, text }]
    : options.content as LlmMessage["content"];
  return {
    id: `m-${Math.random().toString(36).slice(2)}` as LlmMessage["id"],
    role,
    content,
    ...(options.toolCallId === undefined ? {} : { toolCallId: options.toolCallId }),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function envelope(bizData: unknown): Response {
  return jsonResponse({ code: 0, data: { biz_code: 0, biz_data: bizData } });
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

function apiRequest(
  gateway: ApiGateway,
  pathname: string,
  options: { method?: string; body?: unknown; token?: string; rawBody?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined || options.rawBody !== undefined) {
    headers["content-type"] = "application/json";
  }
  return gateway.handle(
    new Request(`http://api.test${pathname}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.rawBody !== undefined
        ? { body: options.rawBody }
        : options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
    }),
  );
}

function nextLine(stream: PassThrough): Promise<string> {
  return new Promise((resolve) => {
    let buffer = "";
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      stream.off("data", onData);
      resolve(buffer.slice(0, newline));
    };
    stream.on("data", onData);
  });
}

// ---------------------------------------------------------------- Phase 35

test("bundle registry resolves inheritance, patches, and catalog ids", () => {
  const registry = new BundleRegistry(new Context());
  for (const id of BUNDLE_PRESET_IDS) {
    assert.ok(registry.get(id) !== undefined, `missing preset ${id}`);
  }
  const web = registry.resolve("web-app");
  assert.deepEqual(web.lineage, ["base", "web-app"]);
  assert.ok(web.active.some((entry) => entry.id === "host-web-server"));
  assert.ok(web.active.some((entry) => entry.id === "api-gateway"));
  assert.equal(web.entries.find((entry) => entry.id === "ptc")?.enabled, false);
  assert.ok(web.active.some((entry) => entry.id === "subprocess"));

  const minimal = registry.resolve("web-app/minimal");
  assert.deepEqual(minimal.lineage, ["base", "web-app", "web-app/minimal"]);
  assert.equal(minimal.active.some((entry) => entry.id === "connector"), false);
  assert.equal(minimal.active.some((entry) => entry.id === "office"), false);
  assert.ok(minimal.active.some((entry) => entry.id === "api-gateway"));

  const ptc = registry.resolve("web-app/ptc");
  assert.equal(ptc.active.find((entry) => entry.id === "ptc")?.enabled, undefined);
  assert.deepEqual(ptc.active.find((entry) => entry.id === "ptc")?.config, {
    timeoutMs: 30_000,
    maxOutputBytes: 65_536,
  });

  const headless = registry.resolve("headless");
  assert.equal(headless.active.some((entry) => entry.id === "credentials"), false);
  assert.ok(headless.active.some((entry) => entry.id === "headless-runner"));

  const base = registry.resolve("base");
  assert.ok(base.entries.length >= 30);
  assert.equal(base.warnings.length, 0);
});

test("bundle registry rejects duplicates, cycles, and unknown ids", () => {
  const registry = new BundleRegistry(new Context());
  const custom: BundlePreset = {
    id: "custom",
    name: "Custom",
    description: "Test preset.",
    extends: "base",
    patch: { disable: ["missing-entry"] },
  };
  const dispose = registry.register(custom);
  assert.deepEqual(registry.resolve("custom").warnings, ['patch disables unknown entry "missing-entry"']);
  assert.throws(() => registry.register(custom), BundleError);
  dispose();
  assert.equal(registry.get("custom"), undefined);

  registry.register({ id: "cycle-a", name: "A", description: "A", extends: "cycle-b" });
  registry.register({ id: "cycle-b", name: "B", description: "B", extends: "cycle-a" });
  assert.throws(() => registry.resolve("cycle-a"), /cycle/i);
  assert.throws(() => registry.resolve("does-not-exist"), BundleError);
  assert.throws(
    () => registry.register({ id: "Bad Id", name: "Bad", description: "Bad" }),
    BundleError,
  );
});

// ---------------------------------------------------------------- Phase 36

test("api gateway authenticates owners and delegates", async () => {
  const ctx = new Context();
  const sessions = new SessionStore();
  const session = await sessions.create({ title: "API" });
  const other = await sessions.create({ title: "Other" });
  const access = new RemoteAccessService(ctx);
  access.registerPolicy("delegate", {
    roles: [{ name: "reader", resource: "session", actions: ["session/read"] }],
    bindings: () => [{ role: "reader", resource: session.id }],
  });
  const gateway = new ApiGateway(ctx, {
    token: "owner-token",
    delegates: { "guest-token": "guest-1" },
    remoteAccess: { decide: (request) => access.decide(request) },
  });
  gateway.contribute(new SessionController({ sessions }).contribution());

  const unauthorized = await apiRequest(gateway, "/api/sessions");
  assert.equal(unauthorized.status, 401);
  assert.equal((await jsonBody(unauthorized)).error !== undefined, true);

  const owner = await apiRequest(gateway, "/api/sessions", { token: "owner-token" });
  assert.equal(owner.status, 200);

  const guestAllowed = await apiRequest(gateway, `/api/sessions/${session.id}`, {
    token: "guest-token",
  });
  assert.equal(guestAllowed.status, 200);
  const guestDenied = await apiRequest(gateway, `/api/sessions/${other.id}`, {
    token: "guest-token",
  });
  assert.equal(guestDenied.status, 403);

  const wrong = await apiRequest(gateway, "/api/sessions", { token: "nope" });
  assert.equal(wrong.status, 401);

  const direct = access.decide({
    principal: { kind: "delegate", id: "guest-1" },
    action: "session/read",
    resources: [{ kind: "session", id: session.id }],
  });
  assert.deepEqual(direct, { allowed: true });
  const missing = access.decide({
    principal: { kind: "stranger", id: "x" },
    action: "session/read",
    resources: [{ kind: "session", id: session.id }],
  });
  assert.equal(missing.allowed, false);

  const remotes = new RemotesService(ctx);
  const stopNamespace = remotes.registerNamespace("sessions", "Session reads");
  remotes.forwardEvent("session/updated");
  assert.equal(remotes.list().length, 1);
  assert.equal(remotes.forwardedEvents().length, 1);
  stopNamespace();
  assert.equal(remotes.list().length, 0);
});

test("session, settings, workspace, and job controllers serve JSON", async (t) => {
  const ctx = new Context();
  const directory = await tempDirectory(t, "ju6ix-api-");
  const sessions = new SessionStore();
  const settings = new SettingsService(ctx, { directory: path.join(directory, "settings") });
  const workspaces = new WorkspaceService(ctx, { sessions });
  const jobs = new JobService(ctx);
  jobs.registerHandler("echo", (job) => ({ id: job.id, ok: true }));
  const gateway = new ApiGateway(ctx);
  gateway.contribute(new SessionController({ sessions }).contribution());
  gateway.contribute(new SettingsController({ settings }).contribution());
  gateway.contribute(new WorkspaceController({ workspaces }).contribution());
  gateway.contribute(new JobController({ jobs }).contribution());

  const createdResponse = await apiRequest(gateway, "/api/sessions", {
    method: "POST",
    body: { title: "First", cwd: directory },
  });
  assert.equal(createdResponse.status, 200);
  const created = await jsonBody(createdResponse);
  assert.equal((created.header as Record<string, unknown>).title, "First");
  const sessionId = String((created.header as Record<string, unknown>).id);

  const list = await jsonBody(await apiRequest(gateway, "/api/sessions"));
  assert.equal((list.sessions as unknown[]).length, 1);

  const forkResponse = await apiRequest(gateway, `/api/sessions/${sessionId}/fork`, {
    method: "POST",
    body: { title: "Forked" },
  });
  assert.equal(forkResponse.status, 200);
  const forked = await jsonBody(forkResponse);
  assert.notEqual((forked.header as Record<string, unknown>).id, sessionId);

  const messages = await apiRequest(gateway, `/api/sessions/${sessionId}/messages`);
  assert.equal(messages.status, 200);
  assert.deepEqual(await jsonBody(messages), { messages: [] });

  const missing = await apiRequest(gateway, "/api/sessions/not-real");
  assert.equal(missing.status, 404);

  const write = await apiRequest(gateway, "/api/settings/ui", {
    method: "PUT",
    body: { theme: "dark", font: { size: 13 } },
  });
  assert.equal(write.status, 200);
  const snapshot = await jsonBody(write);
  assert.deepEqual(snapshot.values, { theme: "dark", font: { size: 13 } });
  const remove = await apiRequest(gateway, "/api/settings/ui?key=font", { method: "DELETE" });
  assert.equal(remove.status, 200);
  const readBack = await jsonBody(await apiRequest(gateway, "/api/settings/ui"));
  assert.deepEqual(readBack.values, { theme: "dark" });

  const workspaceResponse = await apiRequest(gateway, "/api/workspaces", {
    method: "POST",
    body: { directory, title: "Workspace" },
  });
  assert.equal(workspaceResponse.status, 200);
  const workspace = await jsonBody(workspaceResponse);
  const workspaceId = String((workspace as Record<string, unknown>).id);

  const attach = await apiRequest(gateway, `/api/workspaces/${workspaceId}/sessions`, {
    method: "POST",
    body: { sessionId },
  });
  assert.equal(attach.status, 200);
  const detail = await jsonBody(await apiRequest(gateway, `/api/workspaces/${workspaceId}`));
  assert.equal((detail.sessions as unknown[]).length, 1);
  assert.equal(detail.status, "ok");

  const renamed = await apiRequest(gateway, `/api/workspaces/${workspaceId}`, {
    method: "PATCH",
    body: { title: "Renamed" },
  });
  assert.equal((await jsonBody(renamed)).title, "Renamed");
  const detached = await apiRequest(
    gateway,
    `/api/workspaces/${workspaceId}/sessions/${sessionId}`,
    { method: "DELETE" },
  );
  assert.equal(detached.status, 200);

  const job = await jobs.run("echo");
  const jobsList = await jsonBody(await apiRequest(gateway, "/api/jobs"));
  assert.equal((jobsList.jobs as unknown[]).length, 1);
  const jobDetail = await jsonBody(await apiRequest(gateway, `/api/jobs/${job.id}`));
  assert.equal(jobDetail.name, "echo");
  const unknownJob = await apiRequest(gateway, "/api/jobs/nope");
  assert.equal(unknownJob.status, 404);
  const cancel = await jsonBody(await apiRequest(gateway, `/api/jobs/${job.id}/cancel`, {
    method: "POST",
  }));
  assert.equal(cancel.outcome, "already-finished");
});

test("workspace file controller bounds reads and blocks escapes", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-files-");
  await fs.mkdir(path.join(directory, "src"));
  await fs.writeFile(path.join(directory, "note.txt"), "line1\nline2\nline3\n", "utf8");
  await fs.writeFile(path.join(directory, "src", "main.ts"), "export const x = 1;\n", "utf8");

  const ctx = new Context();
  const workspaces = new WorkspaceService(ctx);
  const workspace = await workspaces.create(directory, "Files");
  const controller = new WorkspaceFilesController({ workspaces });
  const gateway = new ApiGateway(ctx);
  gateway.contribute(controller.contribution());

  const listing = await jsonBody(
    await apiRequest(gateway, `/api/workspaces/${workspace.id}/files?path=.`),
  );
  assert.deepEqual(
    (listing.entries as Array<Record<string, unknown>>).map((entry) => entry.name),
    ["src", "note.txt"],
  );

  const page = await jsonBody(
    await apiRequest(
      gateway,
      `/api/workspaces/${workspace.id}/file?path=note.txt&offset=1&limit=1`,
    ),
  );
  assert.equal(page.text, "line2");
  assert.equal(page.eof, false);

  const stat = await jsonBody(
    await apiRequest(gateway, `/api/workspaces/${workspace.id}/stat?path=note.txt`),
  );
  assert.equal(stat.type, "file");
  assert.equal(stat.size, 18);

  const search = await jsonBody(
    await apiRequest(gateway, `/api/workspaces/${workspace.id}/search?q=main`),
  );
  assert.equal((search.matches as unknown[]).length, 1);

  const escape = await apiRequest(gateway, `/api/workspaces/${workspace.id}/files?path=..`);
  assert.equal(escape.status, 400);
  assert.equal((await jsonBody(escape)).error !== undefined, true);

  const missing = await apiRequest(
    gateway,
    `/api/workspaces/${workspace.id}/file?path=missing.txt`,
  );
  assert.equal(missing.status, 404);
});

test("terminal controller manages argv processes and host mounting", async (t) => {
  const ctx = new Context();
  const subprocess = new SubprocessService(ctx, { timeoutMs: 15_000 });
  const controller = new TerminalController({ subprocess, maxTerminals: 2 });
  const gateway = new ApiGateway(ctx);
  gateway.contribute(controller.contribution());

  const created = await jsonBody(
    await apiRequest(gateway, "/api/terminals", {
      method: "POST",
      body: { argv: [process.execPath, "-e", "setTimeout(() => {}, 5000)"] },
    }),
  );
  const terminalId = String(created.id);
  assert.equal(created.running, true);

  const list = await jsonBody(await apiRequest(gateway, "/api/terminals"));
  assert.equal((list.terminals as unknown[]).length, 1);
  const environment = await jsonBody(await apiRequest(gateway, "/api/terminals/environment"));
  assert.equal(typeof environment.platform, "string");

  const closed = await jsonBody(
    await apiRequest(gateway, `/api/terminals/${terminalId}`, { method: "DELETE" }),
  );
  assert.equal(closed.closed, true);

  const server = new HostWebServer(ctx);
  const detach = gateway.attach(server);
  t.after(async () => {
    detach();
    await server.stop();
  });
  const address = await server.listen({ port: 0 });
  const overHttp = await fetch(`${address.url}/api/terminals`);
  assert.equal(overHttp.status, 200);
  assert.ok(Array.isArray((await overHttp.json() as Record<string, unknown>).terminals));
});

test("api gateway rejects oversized and malformed bodies", async () => {
  const gateway = new ApiGateway(new Context(), { maxBodyBytes: 8 });
  gateway.route({
    method: "POST",
    path: "/echo",
    handler: (context) => ({ body: context.body }),
  });
  const tooLarge = await apiRequest(gateway, "/echo", { method: "POST", rawBody: "123456789" });
  assert.equal(tooLarge.status, 400);
  const badJson = await apiRequest(gateway, "/echo", { method: "POST", rawBody: "{nope" });
  assert.equal(badJson.status, 400);
  const unknown = await apiRequest(gateway, "/missing");
  assert.equal(unknown.status, 404);
  assert.ok(new ApiError("X", "x", 418).status === 418);
});

// ---------------------------------------------------------------- Phase 37

test("compact command parses usage and renders results", async () => {
  assert.deepEqual(parseCompactCommand("/compact"), { kind: "compact" });
  assert.deepEqual(parseCompactCommand("/help"), { kind: "help" });
  assert.equal(parseCompactCommand("/compact now").kind, "error");
  assert.equal(parseCompactCommand("/other").kind, "error");
  assert.match(COMPACT_USAGE, /no arguments/);

  const messages = [
    asMessage("user", "old question"),
    asMessage("assistant", "old answer"),
    asMessage("user", "new question"),
    asMessage("assistant", "new answer"),
  ];
  const fake = {
    compact: async () => ({
      messages,
      summary: "summary",
      compactedCount: 4,
      keptCount: 2,
      compacted: true,
    }),
  };
  const ok = await runCompactCommand(fake, messages);
  assert.equal(ok.kind, "ok");
  assert.match(ok.text, /Compacted 4 earlier messages/);
  const nothing = await runCompactCommand(
    { compact: async () => ({ messages, summary: "", compactedCount: 0, keptCount: messages.length, compacted: false }) },
    messages,
  );
  assert.equal(nothing.kind, "error");
});

test("region selection preserves recent turns and tool pairs", () => {
  const messages = [
    asMessage("user", "question 0"),
    asMessage("assistant", "answer 0"),
    asMessage("user", "question 1"),
    asMessage("assistant", "answer 1", { toolCall: true }),
    asMessage("tool", "result 1", { toolCallId: "call-1" }),
    asMessage("user", "question 2"),
    asMessage("assistant", "answer 2"),
  ];
  const selected = selectCompactableRegion(messages, { keepRecentTurns: 2 });
  assert.deepEqual(selected, { start: 0, end: 1 });
  assert.deepEqual(selectCompactableRegion(messages, { keepRecentTurns: 1 }), { start: 0, end: 4 });
  assert.deepEqual(
    adjustRegionForToolPairs(messages, { start: 0, end: 3 }),
    { start: 0, end: 2 },
  );
  assert.equal(adjustRegionForToolPairs(messages, { start: 3, end: 3 }), null);
  assert.equal(selectCompactableRegion(messages, { keepRecentTurns: 5 }), null);

  const service = new CompactionService(new Context());
  const region = service.selectRegion(messages, { keepRecentTurns: 2 });
  assert.deepEqual(region, { start: 0, end: 1 });

  const none = selectCompactableRegion([asMessage("user", "only")], { keepRecentTurns: 1 });
  assert.equal(none, null);
});

test("region compaction replaces only the chosen slice", async () => {
  const service = new CompactionService(new Context());
  const messages = [
    asMessage("user", "old question"),
    asMessage("assistant", "old answer"),
    asMessage("user", "new question"),
    asMessage("assistant", "new answer"),
  ];
  const result = await service.compactOldestRegion(messages, {
    keepRecentTurns: 1,
    summarizer: () => "the old exchange",
  });
  assert.ok(result !== null);
  assert.equal(result.compacted, true);
  assert.equal(result.messages.length, 3);
  assert.match((result.messages[0].content[0] as { text: string }).text, /the old exchange/);
  assert.equal(result.messages.at(-1)?.content[0].type, "text");

  const whole = await service.compactRegion(messages, { start: 0, end: 1 }, {
    summarizer: () => "first pair",
  });
  assert.equal(whole.compactedCount, 2);
  assert.equal(whole.keptCount, 2);
  assert.deepEqual(whole.messages.slice(1), messages.slice(2));

  await assert.rejects(() => service.compactRegion(messages, { start: 0, end: 99 }), RangeError);
  assert.match(extractiveSummary(messages, 1_000), /old question/);
});

test("image offload and tool-result pruning are deterministic", () => {
  const image = (label: string): unknown => ({ type: "image", mimeType: label });
  const messages: LlmMessage[] = [
    asMessage("user", "", { content: [image("image/png"), { type: "text", text: "look" }] }),
    asMessage("assistant", "", { content: [image("image/jpeg")] }),
    asMessage("tool", "", { content: [image("image/webp")], toolCallId: "call-1" }),
    asMessage("user", "", { content: [image("image/gif")] }),
  ];
  const options: ImageOffloadOptions = { keepRecent: 1 };
  const result = offloadImages(messages, options);
  assert.equal(result.offloaded, 2);
  assert.equal(result.messages[0].content[0].type, "text");
  assert.equal(result.messages[1].content[0].type, "image");
  assert.equal(result.messages.at(-1)?.content[0].type, "image");

  const long = "a".repeat(100);
  const pruned = pruneToolResultsByBudget(
    [asMessage("tool", long, { toolCallId: "call-1" })],
    { thresholdChars: 50, headChars: 5, tailChars: 5 },
  );
  const text = (pruned[0].content[0] as { text: string }).text;
  assert.ok(text.startsWith("aaaaa"));
  assert.ok(text.includes(PRUNE_MARKER));
  assert.ok(text.endsWith("aaaaa"));
  assert.equal(text.length, 5 + PRUNE_MARKER.length + 5);

  assert.throws(
    () => resolvePruneConfig({ thresholdChars: 10, headChars: 8, tailChars: 8 }),
    TypeError,
  );
});

// ---------------------------------------------------------------- Phase 38

test("lsp codec frames messages and rejects bad headers", () => {
  const first = encodeLspMessage({ jsonrpc: "2.0", id: 1, result: { ok: true } });
  const second = encodeLspMessage({ jsonrpc: "2.0", method: "x" });
  const combined = Buffer.concat([first, second]);
  const decoder = new LspMessageDecoder();
  const messages = [
    ...decoder.push(combined.subarray(0, 5)),
    ...decoder.push(combined.subarray(5, 17)),
    ...decoder.push(combined.subarray(17)),
  ];
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], { jsonrpc: "2.0", id: 1, result: { ok: true } });

  assert.throws(
    () => new LspMessageDecoder().push(Buffer.from("Content-Length: 999999999999\r\n\r\n", "ascii")),
    (error: unknown) => error instanceof LspError && error.code === "LSP_MESSAGE_TOO_LARGE",
  );
  assert.throws(
    () => new LspMessageDecoder().push(Buffer.from("Transfer-Encoding: chunked\r\n\r\n", "ascii")),
    (error: unknown) => error instanceof LspError && error.code === "LSP_UNSUPPORTED_ENCODING",
  );
  assert.throws(
    () => new LspMessageDecoder().push(Buffer.from("Content-Length: 1\r\n\r\n{", "ascii")),
    (error: unknown) => error instanceof LspError && error.code === "LSP_MALFORMED_RESPONSE",
  );

  const file = path.join(os.tmpdir(), "legion-lsp-uri.ts");
  assert.equal(uriToPath(pathToUri(file)), file);
  assert.deepEqual(normalizeLocations([{ targetUri: "file:///a.ts", targetSelectionRange: {
    start: { line: 1, character: 2 }, end: { line: 1, character: 3 },
  } }]), [{
    uri: "file:///a.ts",
    range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } },
  }]);
  assert.deepEqual(normalizeHover({ contents: [{ language: "ts", value: "const x" }, "plain"] })?.contents, "```ts\nconst x\n```\n\nplain");
});

test("lsp service runs a stdio server and the lsp tool reads results", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-lsp-");
  const sample = path.join(directory, "sample.ts");
  await fs.writeFile(sample, "const value = 1;\nconsole.log(value);\n", "utf8");

  const serverScript = path.join(directory, "fake-lsp.cjs");
  await fs.writeFile(
    serverScript,
    [
      "let buffer = Buffer.alloc(0);",
      "function send(message) {",
      "  const body = Buffer.from(JSON.stringify(message));",
      "  process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n');",
      "  process.stdout.write(body);",
      "}",
      "function handle(message) {",
      "  if (message.method === 'initialize') {",
      "    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { definitionProvider: true, hoverProvider: true } } });",
      "  } else if (message.method === 'initialized') {",
      "  } else if (message.method === 'textDocument/didOpen') {",
      "    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: message.params.textDocument.uri, diagnostics: [{ range: { start: { line: 1, character: 0 }, end: { line: 1, character: 7 } }, severity: 2, message: 'unused variable', source: 'fake' }] } });",
      "  } else if (message.method === 'textDocument/definition') {",
      "    send({ jsonrpc: '2.0', id: message.id, result: [{ uri: message.params.textDocument.uri, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 7 } } }] });",
      "  } else if (message.method === 'textDocument/hover') {",
      "    send({ jsonrpc: '2.0', id: message.id, result: { contents: { kind: 'markdown', value: '**value**: number' } } });",
      "  } else if (message.method === 'shutdown') {",
      "    send({ jsonrpc: '2.0', id: message.id, result: null });",
      "  } else if (message.method === 'exit') {",
      "    process.exit(0);",
      "  } else if (message.id !== undefined) {",
      "    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not found' } });",
      "  }",
      "}",
      "process.stdin.on('data', (chunk) => {",
      "  buffer = Buffer.concat([buffer, chunk]);",
      "  for (;;) {",
      "    const end = buffer.indexOf('\\r\\n\\r\\n');",
      "    if (end < 0) break;",
      "    const header = buffer.subarray(0, end).toString('ascii');",
      "    const length = Number(/content-length:\\s*(\\d+)/i.exec(header)[1]);",
      "    const start = end + 4;",
      "    if (buffer.length < start + length) break;",
      "    const message = JSON.parse(buffer.subarray(start, start + length).toString('utf8'));",
      "    buffer = buffer.subarray(start + length);",
      "    handle(message);",
      "  }",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );

  const ctx = new Context();
  const service = new LspService(ctx, {
    servers: {
      fake: { command: [process.execPath, serverScript], cwd: directory },
    },
    requestTimeoutMs: 5_000,
    diagnosticsWaitMs: 5_000,
  });
  t.after(async () => {
    await service.stopServer("fake").catch(() => undefined);
  });

  const started = await service.startServer("fake");
  assert.equal(started.status, "running");
  assert.equal(started.capabilities.definitionProvider, true);

  const document = await service.openDocument("fake", { path: "sample.ts" });
  assert.equal(document.languageId, "typescript");
  assert.equal(service.isDocumentOpen("fake", pathToUri(sample)), true);

  const definitions = await service.definition("fake", pathToUri(sample), { line: 1, character: 0 });
  assert.deepEqual(definitions, [{
    uri: pathToUri(sample),
    range: { start: { line: 1, character: 0 }, end: { line: 1, character: 7 } },
  }]);
  assert.equal((await service.hover("fake", pathToUri(sample), { line: 0, character: 0 }))?.contents, "**value**: number");

  const diagnostics = await service.waitForDiagnostics("fake", pathToUri(sample));
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].severity, 2);
  assert.equal(diagnostics[0].message, "unused variable");

  const tool = createLspTool(service);
  const session = await new SessionStore().create();
  const toolContext = { session, cwd: directory, signal: new AbortController().signal };
  assert.match((await tool.execute({ action: "list" }, toolContext)).content, /fake: running/);
  assert.match((await tool.execute({ action: "status", server: "fake" }, toolContext)).content, /status: running/);
  const definitionText = (await tool.execute({
    action: "definition",
    server: "fake",
    path: "sample.ts",
    line: 2,
    character: 1,
  }, toolContext)).content;
  assert.match(definitionText, /sample\.ts:2:1/);
  const hoverText = (await tool.execute({
    action: "hover",
    server: "fake",
    path: "sample.ts",
    line: 1,
    character: 1,
  }, toolContext)).content;
  assert.match(hoverText, /value/);
  const diagnosticsText = (await tool.execute({
    action: "diagnostics",
    server: "fake",
    path: "sample.ts",
    wait_ms: 5_000,
  }, toolContext)).content;
  assert.match(diagnosticsText, /warning: unused variable/);

  const stopped = await service.stopServer("fake");
  assert.equal(stopped.status, "stopped");
  assert.throws(() => service.status("missing"), LspError);
});

// ---------------------------------------------------------------- Phase 39

test("acp codec and bridge implement the session lifecycle", async () => {
  const decoder = new AcpMessageDecoder();
  const first = encodeAcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" });
  const second = encodeAcpMessage({ jsonrpc: "2.0", id: 2, method: "authenticate" });
  const messages = [
    ...decoder.push(first.slice(0, 7)),
    ...decoder.push(`${first.slice(7)}${second}`.replace(/\r?\n/g, "\r\n")),
  ];
  assert.equal(messages.length, 2);
  assert.throws(
    () => new AcpMessageDecoder().push("{nope}\n"),
    (error: unknown) => error instanceof AcpError && error.code === "ACP_MALFORMED_MESSAGE",
  );

  const emitted: Array<Record<string, unknown>> = [];
  const sessions: string[] = [];
  let releasePrompt: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releasePrompt = resolve; });
  const handler: AcpSessionHandler = {
    newSession(input) { sessions.push(input.sessionId); },
    loadSession(sessionId) { sessions.push(`load:${sessionId}`); },
    resumeSession(sessionId) { sessions.push(`resume:${sessionId}`); },
    authenticate(methodId) { sessions.push(`auth:${methodId}`); },
    closeSession(sessionId) { sessions.push(`close:${sessionId}`); },
    async prompt(input) {
      const tracker = new AcpToolCallTracker((update) => input.emit(update), () => "call-1");
      input.emit({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
      input.emit({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } });
      const id = tracker.start({ title: "Read file", kind: "read", rawInput: { path: "a.ts" } });
      tracker.complete(id, { rawOutput: "ok" });
      input.emit({ sessionUpdate: "usage_update", used: 12, size: 100 });
      await gate;
      if (input.signal.aborted) return { stopReason: "cancelled" };
      return { stopReason: "end_turn" };
    },
  };
  const bridge = new AcpBridge({
    handler,
    emit: (message) => emitted.push(message as Record<string, unknown>),
    createSessionId: () => "session-1",
  });

  const initialize = await bridge.dispatch({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) as Record<string, unknown>;
  const initResult = initialize.result as Record<string, unknown>;
  assert.equal(initResult.protocolVersion, 1);
  assert.deepEqual((initResult.agentCapabilities as Record<string, unknown>).sessionCapabilities, { resume: {} });
  assert.deepEqual(initResult.authMethods, []);

  const auth = await bridge.dispatch({ jsonrpc: "2.0", id: 2, method: "authenticate", params: { methodId: "token" } }) as Record<string, unknown>;
  assert.equal(auth.result, null);

  const created = await bridge.dispatch({ jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: "/tmp" } }) as Record<string, unknown>;
  assert.deepEqual(created.result, { sessionId: "session-1" });
  assert.deepEqual(bridge.sessionIds(), ["session-1"]);

  const promptPromise = bridge.dispatch({
    jsonrpc: "2.0",
    id: 4,
    method: "session/prompt",
    params: { sessionId: "session-1", prompt: [{ type: "text", text: "hi" }] },
  });
  const busy = await bridge.dispatch({
    jsonrpc: "2.0",
    id: 5,
    method: "session/prompt",
    params: { sessionId: "session-1", prompt: [{ type: "text", text: "again" }] },
  }) as Record<string, unknown>;
  assert.equal((busy.error as Record<string, unknown>).code, -32002);

  releasePrompt?.();
  const prompt = await promptPromise as Record<string, unknown>;
  assert.deepEqual(prompt.result, { stopReason: "end_turn" });

  const updates = emitted.filter((message) => message.method === "session/update");
  assert.equal(updates.length, 5);
  const updateNames = updates.map((message) => {
    const params = message.params as { update: AcpSessionUpdate };
    return params.update.sessionUpdate;
  });
  assert.deepEqual(updateNames, [
    "agent_thought_chunk",
    "agent_message_chunk",
    "tool_call",
    "tool_call_update",
    "usage_update",
  ]);

  const badPrompt = await bridge.dispatch({
    jsonrpc: "2.0",
    id: 6,
    method: "session/prompt",
    params: { sessionId: "session-1", prompt: [{ type: "text" }] },
  }) as Record<string, unknown>;
  assert.equal((badPrompt.error as Record<string, unknown>).code, -32602);

  const loaded = await bridge.dispatch({
    jsonrpc: "2.0",
    id: 7,
    method: "session/load",
    params: { sessionId: "session-2" },
  }) as Record<string, unknown>;
  assert.deepEqual(loaded.result, {});
  assert.ok(sessions.includes("load:session-2"));

  const resumed = await bridge.dispatch({
    jsonrpc: "2.0",
    id: 8,
    method: "session/resume",
    params: { sessionId: "session-2" },
  }) as Record<string, unknown>;
  assert.deepEqual(resumed.result, {});
  assert.ok(sessions.includes("resume:session-2"));

  const unknown = await bridge.dispatch({ jsonrpc: "2.0", id: 9, method: "session/prompt", params: { sessionId: "none", prompt: [{ type: "text", text: "x" }] } }) as Record<string, unknown>;
  assert.equal((unknown.error as Record<string, unknown>).code, -32001);
  const missingMethod = await bridge.dispatch({ jsonrpc: "2.0", id: 10, method: "nope" }) as Record<string, unknown>;
  assert.equal((missingMethod.error as Record<string, unknown>).code, -32601);

  await bridge.close();
  assert.equal(bridge.disposed, true);
  assert.ok(sessions.some((entry) => entry.startsWith("close:")));
});

test("acp cancel aborts an in-flight prompt and the service parses stdio", async () => {
  let observedSignal: AbortSignal | undefined;
  const handler: AcpSessionHandler = {
    newSession() {},
    prompt(input) {
      observedSignal = input.signal;
      return new Promise((resolve) => {
        input.signal.addEventListener("abort", () => resolve({ stopReason: "cancelled" }), { once: true });
      });
    },
  };
  const bridge = new AcpBridge({ handler, createSessionId: () => "s1" });
  await bridge.dispatch({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} });
  const promptPromise = bridge.dispatch({
    jsonrpc: "2.0",
    id: 2,
    method: "session/prompt",
    params: { sessionId: "s1", prompt: [{ type: "text", text: "work" }] },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const cancel = await bridge.dispatch({
    jsonrpc: "2.0",
    method: "session/cancel",
    params: { sessionId: "s1" },
  });
  assert.equal(cancel, undefined);
  assert.equal(observedSignal?.aborted, true);
  const response = await promptPromise as Record<string, unknown>;
  assert.deepEqual(response.result, { stopReason: "cancelled" });

  const input = new PassThrough();
  const output = new PassThrough();
  const service = new AcpService(new Context(), {
    handler,
    input,
    output,
    autoAttach: true,
    createSessionId: () => "stdio-1",
  });
  const linePromise = nextLine(output);
  input.write(encodeAcpMessage({ jsonrpc: "2.0", id: 11, method: "initialize", params: {} }));
  const line = await linePromise;
  const parsed = JSON.parse(line) as Record<string, unknown>;
  assert.equal(parsed.id, 11);
  assert.equal((parsed.result as Record<string, unknown>).protocolVersion, 1);
  await service.close();
  assert.equal(service.attached, false);
});

test("acp tool call tracker records states", () => {
  const updates: AcpSessionUpdate[] = [];
  const tracker = new AcpToolCallTracker((update) => updates.push(update), () => "call-9");
  const id = tracker.start({ title: "Search", kind: "search", rawInput: { q: "x" } });
  assert.equal(id, "call-9");
  assert.ok(tracker.update(id, { content: [toolCallText("halfway")] }));
  assert.ok(tracker.complete(id, { status: "failed", rawOutput: "boom" }));
  assert.equal(tracker.get(id)?.status, "failed");
  assert.equal(tracker.list().length, 1);
  assert.equal(updates.length, 3);
  assert.equal(updates[1].sessionUpdate, "tool_call_update");
  tracker.clear();
  assert.equal(tracker.list().length, 0);
  assert.equal(tracker.update("unknown", {}), false);
});

// ---------------------------------------------------------------- Phase 40

test("account login stores tokens and details parse independently", async () => {
  const ctx = new Context();
  const credentials = new CredentialStore(ctx);
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  let authorizeUrl = "";
  const fetchStub: AccountFetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    if (url.endsWith("/auth-api/v0/dsh/auth_init")) {
      authorizeUrl = "https://platform.deepseek.com/dsh/authorize?state=abc";
      return envelope({
        authorize_url: authorizeUrl,
        authorize_id: "authorize-1",
        expires_in: 60,
      });
    }
    if (url.endsWith("/auth-api/v0/dsh/auth_exchange")) {
      return envelope({
        token: "tok_abc123",
        authorized_url: "https://platform.deepseek.com/dsh/authorized",
        user: {
          id: "user-1",
          email: "person@example.com",
          id_profile: { name: "Person", picture: "https://img.example/p.png" },
        },
      });
    }
    if (url.endsWith("/auth-api/v0/users/current")) {
      return envelope({
        id: "user-1",
        email: "person@example.com",
        id_profile: { name: "Person", picture: "https://img.example/p.png" },
      });
    }
    if (url.endsWith("/api/v0/users/get_user_summary")) {
      return envelope({
        normal_wallets: [{ currency: "USD", balance: "12.50" }],
        bonus_wallets: [{ currency: "USD", balance: "1" }],
      });
    }
    if (url.endsWith("/api/v0/users/notifications/list")) {
      return envelope({
        next_poll_after: 30,
        notifications: [
          {
            id: "notice-1",
            created_at: "2026-01-01T00:00:00+00:00",
            display_until: null,
            title: "Hello",
            body: "World",
            actions: [{ label: "Open", style: "primary", target: { type: "app_route", name: "account" } }],
          },
          { id: 42, title: "bad" },
        ],
      });
    }
    if (url.includes("/api/v0/users/notifications/content?id=")) {
      return envelope({
        id: "notice-1",
        created_at: "2026-01-01T00:00:00+00:00",
        display_until: "2026-02-01T00:00:00+00:00",
        title: "Hello",
        body: "World",
        actions: [{ label: "Dismiss", style: "secondary", target: { type: "dismiss" } }],
      });
    }
    if (url.endsWith("/api/v0/users/notifications/events")) {
      return envelope({ acked: true });
    }
    if (url.endsWith("/auth-api/v0/users/logout")) {
      return envelope(null);
    }
    return jsonResponse({ error: "unexpected" }, 500);
  };
  const service = new AccountService(ctx, {
    fetch: fetchStub,
    credentials,
    now: () => 1_000,
  });

  assert.deepEqual(await service.state(), {
    status: "signed-out",
    links: {
      usageUrl: "https://platform.deepseek.com/usage",
      topUpUrl: "https://platform.deepseek.com/top_up",
    },
  });
  await assert.rejects(() => service.details(), (error: unknown) =>
    error instanceof AccountError && error.code === "ACCOUNT_SIGNED_OUT");

  const attempt = await service.beginLogin({
    redirectUri: "http://localhost:4317/oauth/callback",
    locale: "en",
  });
  assert.equal(attempt.authorizeUrl, authorizeUrl);
  assert.equal(attempt.authorizeId, "authorize-1");
  assert.equal(attempt.expiresAt, 61_000);
  assert.equal(attempt.state.length > 16, true);
  const initCall = calls[0];
  const initBody = JSON.parse(String(initCall.init?.body)) as Record<string, unknown>;
  assert.equal(initBody.code_challenge_method, "S256");
  assert.equal(initBody.redirect_uri, "http://localhost:4317/oauth/callback");
  assert.equal(typeof initBody.code_challenge, "string");

  const login = await service.completeLogin({ code: "code-1", attempt });
  assert.equal(login.status, "signed-in");
  assert.equal(login.profile?.name, "Person");
  const exchangeCall = calls.find((call) => call.url.endsWith("/auth_exchange"));
  const exchangeBody = JSON.parse(String(exchangeCall?.init?.body)) as Record<string, unknown>;
  assert.equal(exchangeBody.code, "code-1");
  assert.equal(exchangeBody.code_verifier, attempt.codeVerifier);

  const stored = await credentials.getRecord(ACCOUNT_CREDENTIAL_KEY);
  assert.equal(stored?.kind, "oauth");
  assert.equal(stored?.kind === "oauth" ? stored.accessToken : undefined, "tok_abc123");
  assert.deepEqual(await service.authorizationHeaders(), { [ACCOUNT_TOKEN_HEADER]: "tok_abc123" });
  assert.equal((await service.state()).status, "signed-in");

  const details = await service.details();
  assert.equal(details.profile.status, "ready");
  assert.equal(details.balance.status, "ready");
  if (details.profile.status === "ready") assert.equal(details.profile.value.contact, "person@example.com");
  if (details.balance.status === "ready") {
    assert.deepEqual(details.balance.value, [{ currency: "USD", balance: "12.50" }]);
    assert.deepEqual(details.balance.bonusWallets, [{ currency: "USD", balance: "1" }]);
  }

  const batch = await service.notifications();
  assert.equal(batch.nextPollAfterSeconds, 30);
  assert.equal(batch.notifications.length, 1);
  assert.equal(batch.notifications[0].id, "notice-1");
  const content = await service.notificationContent("notice-1");
  assert.equal(content.title, "Hello");
  assert.equal(await service.sendNotificationEvent("notice-1", "cta_clicked"), true);

  const profileCall = calls.find((call) => call.url.endsWith("/users/current"));
  const headers = profileCall?.init?.headers as Record<string, string>;
  assert.equal(headers[ACCOUNT_TOKEN_HEADER], "tok_abc123");
  assert.equal(headers["x-dsh-auth-token"], "tok_abc123");

  const logout = await service.logout();
  assert.deepEqual(logout, { signedOut: true });
  assert.equal((await service.state()).status, "signed-out");
  const logoutCall = calls.find((call) => call.url.endsWith("/users/logout"));
  const logoutHeaders = logoutCall?.init?.headers as Record<string, string>;
  assert.equal(logoutHeaders[ACCOUNT_TOKEN_HEADER], "tok_abc123");
  await assert.rejects(() => service.notifications(), (error: unknown) =>
    error instanceof AccountError && error.code === "ACCOUNT_SIGNED_OUT");
});

test("account expiration clears the token and logout can skip revocation", async () => {
  const ctx = new Context();
  const credentials = new CredentialStore(ctx);
  let unauthorized = false;
  let logoutCalls = 0;
  const fetchStub: AccountFetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/users/logout")) {
      logoutCalls += 1;
      return envelope(null);
    }
    if (unauthorized) return new Response("{}", { status: 401 });
    return envelope({
      id: "user-1",
      email: "a@b.c",
      id_profile: { name: "A" },
      normal_wallets: [],
      bonus_wallets: [],
    });
  };
  const service = new AccountService(ctx, { fetch: fetchStub, credentials });
  await service.signInWithToken("tok_def456");
  const first = await service.details();
  assert.equal(first.profile.status, "ready");

  unauthorized = true;
  await assert.rejects(() => service.details(), (error: unknown) =>
    error instanceof AccountError && error.code === "ACCOUNT_EXPIRED");
  assert.equal(await credentials.getRecord(ACCOUNT_CREDENTIAL_KEY), undefined);

  await service.signInWithToken("tok_ghi789");
  await service.logout({ revoke: false });
  assert.equal(logoutCalls, 0);
  assert.equal((await service.state()).status, "signed-out");
});

test("notification parsing skips malformed entries", () => {
  const batch = parseNotificationBatch({
    next_poll_after: 5,
    notifications: [
      { id: "a", created_at: "x", display_until: null, title: "T", body: "B", actions: [] },
      { id: "b", created_at: "x", display_until: null, title: "T", body: "B", actions: [{ label: "x", style: "wrong", target: { type: "dismiss" } }] },
      { id: "c", created_at: "x", display_until: null, title: "T", body: "B", actions: [], data: { k: 1 } },
    ],
  });
  assert.deepEqual(batch.notifications.map((entry) => entry.id), ["a", "c"]);
});

test("deepseek auth orders api-key and account credentials", async () => {
  const ctx = new Context();
  const env = { DEEPSEEK_API_KEY: "  sk-test-123  " };
  const credentials = new CredentialStore(ctx, { env });
  const account = new AccountService(ctx, {
    credentials,
    fetch: async () => {
      throw new Error("unexpected account request");
    },
  });
  const auth = new DeepSeekAuthService(ctx, { credentials, account, env });
  const request = {
    consumer: "test",
    accepts: ["account", "api-key"] as const,
    destination: { path: "/v1/chat/completions" },
  };

  assert.equal(auth.routeKind("anything"), undefined);
  const candidates = auth.candidates(request);
  assert.deepEqual(
    candidates
      .filter((candidate) => !("unresolved" in candidate))
      .map((candidate) => candidate.kind),
    ["api-key", "account"],
  );

  const key = await auth.authorize(request);
  assert.equal(key?.kind, "api-key");
  assert.equal(key?.endpoint, "https://api.deepseek.com/v1/chat/completions");
  assert.deepEqual(key?.headers, { authorization: "Bearer sk-test-123" });
  assert.equal(key?.reference, credentialRef("DEEPSEEK_API_KEY"));

  const dispose = auth.connect("api-key", "deepseek-official", () => ({
    baseURL: "https://gateway.example.test",
    reference: credentialRef("DEEPSEEK_API_KEY"),
  }));
  assert.equal(auth.routeKind("deepseek-official"), "api-key");
  const routed = await auth.authorize({
    ...request,
    route: "deepseek-official",
    destination: { url: "https://gateway.example.test/v1/chat/completions" },
  });
  assert.equal(routed?.endpoint, "https://gateway.example.test/v1/chat/completions");
  assert.deepEqual(
    auth.candidates({
      ...request,
      destination: { url: "https://other.example.test/v1/chat/completions" },
    }),
    [],
  );
  assert.throws(
    () => auth.connect("api-key", "second", () => ({ baseURL: "https://x.test" })),
    DeepSeekAuthError,
  );
  dispose();

  await account.signInWithToken("account-token");
  const disposeAccount = auth.connect("account", "deepseek-account", () => ({
    baseURL: "https://account.example.test",
  }));
  const accountAuth = await auth.authorize({
    ...request,
    route: "deepseek-account",
    destination: { path: "/v1/messages" },
  });
  assert.equal(accountAuth?.kind, "account");
  assert.equal(accountAuth?.endpoint, "https://account.example.test/v1/messages");
  assert.deepEqual(accountAuth?.headers, { [ACCOUNT_TOKEN_HEADER]: "account-token" });
  disposeAccount();

  const emptyContext = new Context();
  const emptyAuth = new DeepSeekAuthService(emptyContext, {
    credentials: new CredentialStore(emptyContext, { env: {} }),
    env: {},
  });
  assert.equal(await emptyAuth.authorize(request), undefined);
});

test("deepseek auth rejects unusable keys and unresolved deployments", async () => {
  const ctx = new Context();
  const badKeyEnv = { DEEPSEEK_API_KEY: "bad key" };
  const credentials = new CredentialStore(ctx, { env: badKeyEnv });
  const auth = new DeepSeekAuthService(ctx, { credentials, env: badKeyEnv });
  await assert.rejects(
    () => auth.authorize({
      consumer: "test",
      accepts: ["api-key"],
      destination: { path: "/v1/chat/completions" },
    }),
    (error: unknown) => error instanceof DeepSeekAuthError && error.code === "INVALID_CREDENTIAL",
  );

  const badDeploymentEnv = { DEEPSEEK_BASE_URL: "https://user:secret@account.example.test" };
  const badDeployment = new DeepSeekAuthService(ctx, {
    credentials: new CredentialStore(ctx, { env: {} }),
    env: badDeploymentEnv,
  });
  await assert.rejects(
    () => badDeployment.authorize({
      consumer: "test",
      accepts: ["account"],
      destination: { path: "/v1/messages" },
    }),
    (error: unknown) => error instanceof DeepSeekAuthError && error.code === "UNRESOLVED_CONNECTION",
  );
});
