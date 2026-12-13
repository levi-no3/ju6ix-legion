import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import {
  OfficeError,
  OfficeService,
  createDocumentTool,
  createDocx,
  extractOoxml,
  readZip,
  writeZip,
} from "../src/legion/office/index.js";
import {
  OFFICE_SKILL,
  SkillService,
  createSkillTool,
} from "../src/legion/skills/index.js";
import {
  ShellEnvRegistry,
  SubprocessError,
  SubprocessService,
  scrubbedParentEnv,
} from "../src/legion/subprocess/index.js";
import { PtcRuntime, PtcRuntimeError, createRunCodeTool } from "../src/legion/ptc/index.js";
import {
  SharedTextureError,
  SharedTextureService,
} from "../src/legion/shared-texture/index.js";
import {
  SpillPolicyService,
  SpillService,
  formatSpillNotice,
  hasSpillNotice,
  retainText,
} from "../src/legion/spill/index.js";
import { TeamError, TeamService } from "../src/legion/team/index.js";
import {
  CONNECTOR_PRESETS,
  ConnectorError,
  ConnectorService,
  createConnectorTool,
} from "../src/legion/connector/index.js";
import {
  DirectoryPickerService,
  HostWebServer,
  OpenInAppService,
  StaticFileService,
  TelemetryService,
} from "../src/legion/host/index.js";
import { ToolRegistry } from "../src/legion/tools/index.js";

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test("office reads and creates DOCX, XLSX, PPTX, and plain documents", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-office-");
  const ctx = new Context();
  const service = new OfficeService(ctx);

  const docx = path.join(directory, "notes.docx");
  const created = await service.create(docx, {
    format: "docx",
    content: "Hello office\nSecond line & <tag>",
  });
  assert.equal(created.format, "docx");
  assert.ok(created.bytes > 0);
  const docxRead = await service.read(docx);
  assert.match(docxRead.text ?? "", /Hello office/);
  assert.match(docxRead.text ?? "", /Second line & <tag>/);
  assert.equal(docxRead.truncated, false);

  const xlsx = path.join(directory, "book.xlsx");
  await service.create(xlsx, {
    format: "xlsx",
    sheets: [
      { name: "Data", rows: [["name", "count"], ["alpha", "2"]] },
      { name: "Other", rows: [["x"]] },
    ],
  });
  const all = await service.read(xlsx);
  assert.equal(all.sheets?.length, 2);
  assert.match(all.text ?? "", /## Data\nname,count/);
  const one = await service.read(xlsx, { sheet: "Other" });
  assert.equal(one.sheets?.length, 1);
  assert.match(one.text ?? "", /## Other\nx/);
  await assert.rejects(
    () => service.read(xlsx, { sheet: "Missing" }),
    (error: unknown) => error instanceof OfficeError && error.code === "OFFICE_INVALID_DOCUMENT",
  );

  const pptx = path.join(directory, "deck.pptx");
  await fs.writeFile(
    pptx,
    writeZip([
      {
        name: "ppt/slides/slide1.xml",
        data: Buffer.from("<a:p><a:t>Intro slide</a:t></a:p>"),
      },
      {
        name: "ppt/slides/slide2.xml",
        data: Buffer.from("<a:p><a:t>Second</a:t></a:p><a:p><a:t>Slide</a:t></a:p>"),
      },
    ]),
  );
  const slides = await service.read(pptx);
  assert.deepEqual(slides.slides, ["Intro slide", "Second\nSlide"]);
  assert.equal(slides.units, 2);

  const txt = path.join(directory, "plain.txt");
  await fs.writeFile(txt, "plain text\n");
  assert.equal((await service.read(txt)).text, "plain text\n");

  assert.throws(() => readZip(Buffer.from("not a zip")), /ZIP/);
  const zipped = readZip(
    writeZip([{ name: "a.txt", data: Buffer.from("a".repeat(500)) }]),
  );
  assert.equal(zipped.get("a.txt")?.toString("utf8"), "a".repeat(500));
  assert.throws(
    () => extractOoxml(Buffer.from("bad"), "docx"),
    /ZIP/,
  );
  assert.equal(createDocx("").length > 0, true);

  await assert.rejects(
    () => service.info(path.join(directory, "missing.docx")),
    (error: unknown) => error instanceof OfficeError && error.code === "OFFICE_NOT_FOUND",
  );
  await assert.rejects(
    () => service.info(path.join(directory, "file.pdf")),
    (error: unknown) => error instanceof OfficeError && error.code === "OFFICE_UNSUPPORTED_FORMAT",
  );

  const tool = createDocumentTool(service);
  const toolContext = { cwd: directory, allowOutsideRoots: [] } as never;
  const info = await tool.execute({ action: "info", path: "notes.docx" }, toolContext);
  assert.match(info.content, /Format: docx/);
  const read = await tool.execute({ action: "read", path: "notes.docx" }, toolContext);
  assert.match(read.content, /Hello office/);
  const written = await tool.execute(
    {
      action: "create",
      path: "created.xlsx",
      format: "xlsx",
      sheets: [{ name: "Sheet1", rows: [["a", "b"]] }],
    },
    toolContext,
  );
  assert.match(written.content, /Created/);
  await assert.rejects(
    () => tool.execute({ action: "read", path: "../escape.docx" }, toolContext),
    /outside the allowed workspace boundary|protected/,
  );
});

test("skill tool lists, loads, and creates progressive SKILL.md files", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-skills-");
  const skillsDirectory = path.join(directory, "skills");
  const service = new SkillService(new Context(), { directories: [skillsDirectory] });
  const tool = createSkillTool(service);

  const empty = await tool.execute({ action: "list" }, { cwd: directory } as never);
  assert.match(empty.content, /No skills installed/);

  const created = await tool.execute(
    {
      action: "create",
      name: "writer",
      description: "Use for prose",
      body: "Write clearly and cite sources.",
    },
    { cwd: directory } as never,
  );
  assert.match(created.content, /Created skill "writer"/);

  const listed = await tool.execute({ action: "list" }, { cwd: directory } as never);
  assert.match(listed.content, /writer: Use for prose/);
  const shown = await tool.execute({ action: "show", name: "writer" }, { cwd: directory } as never);
  assert.match(shown.content, /# writer\nUse for prose/);
  assert.match(shown.content, /Write clearly/);
  const loaded = await tool.execute({ action: "load", name: "writer" }, { cwd: directory } as never);
  assert.match(loaded.content, /Write clearly/);
  await assert.rejects(
    () => tool.execute({ action: "load", name: "missing" }, { cwd: directory } as never),
    /Unknown skill "missing"/,
  );
  assert.match(OFFICE_SKILL.body, /document/);
});

test("shell environment scrubs credentials and subprocesses bound output and time", async (t) => {
  const savedToken = process.env.JU6IX_TEST_AMBIENT_TOKEN;
  process.env.JU6IX_TEST_AMBIENT_TOKEN = "secret";
  try {
    const env = scrubbedParentEnv({ KEEP: "yes", DROP: undefined });
    assert.equal(env.JU6IX_TEST_AMBIENT_TOKEN, undefined);
    assert.equal(env.KEEP, "yes");
    assert.equal("DROP" in env, false);
  } finally {
    if (savedToken === undefined) delete process.env.JU6IX_TEST_AMBIENT_TOKEN;
    else process.env.JU6IX_TEST_AMBIENT_TOKEN = savedToken;
  }

  const ctx = new Context();
  const registry = new ShellEnvRegistry(ctx, { home: path.resolve(os.tmpdir(), "ju6ix-home") });
  const dispose = registry.register({
    name: "project",
    variables: { JU6IX_PROJECT: { description: "Project name" } },
    resolve: () => ({ JU6IX_PROJECT: "legion" }),
  });
  const shellEnv = registry.collect({ sessionId: "ses-1" });
  assert.equal(shellEnv.JU6IX_PROJECT, "legion");
  assert.equal(shellEnv.JU6IX_SESSION_ID, "ses-1");
  assert.equal(registry.list()[0]?.key, "JU6IX_PROJECT");
  assert.throws(
    () =>
      registry.register({
        name: "duplicate",
        variables: { JU6IX_PROJECT: { description: "again" } },
        resolve: () => ({}),
      }),
    /already owned/,
  );
  dispose();
  assert.equal(registry.list().length, 0);

  const subprocess = new SubprocessService(ctx, { timeoutMs: 5_000 });
  const echo = await subprocess.run({
    argv: [process.execPath, "-e", "console.log('out'); console.error('err')"],
  });
  assert.equal(echo.exitCode, 0);
  assert.equal(echo.stdout.trim(), "out");
  assert.equal(echo.stderr.trim(), "err");
  assert.equal(echo.timedOut, false);

  const stdin = await subprocess.run({
    argv: [process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
    stdin: "hello stdin",
  });
  assert.equal(stdin.stdout, "hello stdin");

  const capped = await subprocess.run({
    argv: [process.execPath, "-e", "process.stdout.write('x'.repeat(10000))"],
    maxOutputBytes: 100,
  });
  assert.equal(capped.stdoutTruncated, true);
  assert.equal(capped.stdout.length, 100);

  const timed = await subprocess.run({
    argv: [process.execPath, "-e", "setTimeout(() => {}, 60000)"],
    timeoutMs: 300,
    graceMs: 100,
  });
  assert.equal(timed.timedOut, true);

  const missing = await subprocess.run({
    argv: [path.join(os.tmpdir(), "ju6ix-does-not-exist-binary")],
  }).catch((error: unknown) => error);
  assert.ok(missing instanceof SubprocessError);
  assert.equal((missing as SubprocessError).code, "SUBPROCESS_SPAWN_FAILED");
  await subprocess.dispose();
});

test("PTC runs programs, calls bindings, and classifies failures", async () => {
  const ctx = new Context();
  const runtime = new PtcRuntime(ctx);
  const result = await runtime.run({
    program: "console.log('hello'); return { sum: 2 + 3 };",
    bindings: [],
  });
  assert.deepEqual(result.value, { sum: 5 });
  assert.equal(result.output.map((part) => part.text).join(""), "hello\n");
  assert.equal(result.error, undefined);

  const withBinding = await runtime.run({
    program: "const value = await math.add({ a: 2, b: 4 }); return value;",
    bindings: [
      {
        global: "math",
        functions: {
          add: async (args) => {
            const record = args as { a: number; b: number };
            return record.a + record.b;
          },
        },
        errorClass: { name: "MathError", memberNameProperty: "operation" },
      },
    ],
  });
  assert.equal(withBinding.value, 6);

  const noValue = await runtime.run({ program: "console.log('only');", bindings: [] });
  assert.equal(noValue.value, undefined);
  assert.equal(noValue.error, undefined);

  const invalid = await runtime.run({ program: "return undefined;", bindings: [] });
  assert.equal(invalid.value, undefined);
  const fn = await runtime.run({ program: "return () => 1;", bindings: [] });
  assert.equal(fn.error?.kind, "invalid-output");

  const loop = await runtime.run({ program: "while (true) {}", bindings: [], timeoutMs: 50 });
  assert.equal(loop.error?.kind, "timeout");

  await assert.rejects(
    () => runtime.run({ program: "return 1;", bindings: [{ global: "class", functions: {} }] }),
    (error: unknown) => error instanceof PtcRuntimeError && error.code === "PTC_INVALID_REQUEST",
  );

  const registry = new ToolRegistry(ctx);
  registry.register({
    name: "echo",
    description: "Echo input.",
    parameters: { type: "object", properties: { text: { type: "string" } } },
    async execute(input) {
      return { content: JSON.stringify(input) };
    },
  });
  const tool = createRunCodeTool(runtime, registry);
  const codeContext = {
    cwd: os.tmpdir(),
    signal: new AbortController().signal,
    session: { id: "ses-code" },
  } as never;
  const called = await tool.execute(
    {
      program:
        "const echoed = await tools.echo({ text: 'hi' }); console.log(echoed.text); return echoed;",
    },
    codeContext,
  );
  assert.match(called.content, /hi/);
  assert.match(called.content, /=> \{"text":"hi"\}/);
});

test("shared texture reports unsupported hosts and enforces one claim", async () => {
  const ctx = new Context();
  const service = new SharedTextureService(ctx);
  const claim = service.claim();
  const capabilities = await claim.capabilities(100);
  assert.equal(capabilities.supported, false);
  assert.match(capabilities.reason ?? "", /does not present/);
  await assert.rejects(
    () => claim.nativeSink(100),
    (error: unknown) => error instanceof SharedTextureError && error.code === "SHARED_TEXTURE_UNAVAILABLE",
  );
  assert.equal(await claim.adapterLuid(100), null);
  assert.throws(
    () => service.claim(),
    (error: unknown) => error instanceof SharedTextureError && error.code === "SHARED_TEXTURE_CLAIMED",
  );
  claim.release();
  const again = service.claim();
  again.release();
  await assert.rejects(
    () => claim.capabilities(100),
    /released/,
  );

  const sink = { __sharedTextureNativeSink: Symbol("sink") } as never;
  const supported = new SharedTextureService(new Context(), {
    capabilities: async () => ({ supported: true }),
    nativeSink: async () => sink,
    adapterLuid: async () => "0:1234",
  });
  const supportedClaim = supported.claim();
  assert.equal((await supportedClaim.capabilities(10)).supported, true);
  assert.equal(await supportedClaim.nativeSink(10), sink);
  assert.equal(await supportedClaim.adapterLuid(10), "0:1234");
  supportedClaim.release();
});

test("spill policy retains a bounded preview with a recoverable notice", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-spill-policy-");
  const ctx = new Context();
  const spill = new SpillService(ctx, {
    directory,
    inlineLimit: 100,
    maxBytes: 1024 * 1024,
  });
  const policy = new SpillPolicyService(ctx, { maxInlineTokens: 40, spill });
  const long = "paragraph ".repeat(200);
  const bounded = await policy.bound(long, { toolName: "read" });
  assert.equal(bounded.spilled, true);
  assert.ok(bounded.path);
  assert.equal(await spill.read(bounded.path!), long);
  assert.equal(hasSpillNotice(bounded.text), true);
  assert.match(bounded.text, /Truncated \d+ bytes/);
  assert.ok(bounded.text.length < long.length);
  const short = await policy.bound("short result", { toolName: "read" });
  assert.equal(short.spilled, false);
  assert.equal(short.text, "short result");

  const retained = retainText("abcdefghij", 4);
  assert.equal(retained.head, "abc");
  assert.equal(retained.tail, "j");
  assert.ok(retained.omittedBytes > 0);
  const notice = formatSpillNotice(12, { locator: "C:\\tmp\\file.txt" });
  assert.equal(hasSpillNotice(`preview\n\n${notice}`), true);
  assert.equal(hasSpillNotice("no notice"), false);
});

test("team roster additions are durable, unique, and removable", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-team-roster-");
  const file = path.join(directory, "team.json");
  const state: unknown[] = [];
  const storage = {
    async read<T>(_key: string): Promise<T | undefined> {
      return state[0] as T | undefined;
    },
    async write(_key: string, value: unknown): Promise<void> {
      state[0] = structuredClone(value);
    },
  };
  const ctx = new Context();
  const service = new TeamService(ctx, { now: () => 1234, storage });
  await service.enable("team-a");
  const member = await service.addMember("team-a", {
    id: "ses-member" as never,
    name: "Researcher",
    description: "Finds sources",
    role: "teammate",
  });
  assert.deepEqual(member, {
    id: "ses-member",
    name: "Researcher",
    description: "Finds sources",
    role: "teammate",
    joinedAt: 1234,
  });
  assert.equal((await service.members("team-a")).length, 1);
  await assert.rejects(
    () =>
      service.addMember("team-a", {
        id: "ses-member" as never,
        name: "Again",
      }),
    (error: unknown) => error instanceof TeamError && error.code === "TEAM_INVALID_ARGUMENT",
  );
  assert.equal(await service.removeMember("team-a", "ses-member"), true);
  assert.equal(await service.removeMember("team-a", "ses-member"), false);

  await service.addMember("team-a", { id: "ses-lead" as never, name: "Lead", role: "lead" });
  const reloaded = new TeamService(new Context(), {
    storage: {
      async read<T>(key: string): Promise<T | undefined> {
        return storage.read<T>(key);
      },
      async write(key: string, value: unknown): Promise<void> {
        return storage.write(key, value);
      },
    },
  });
  assert.equal((await reloaded.members("team-a"))[0]?.role, "lead");
});

test("connector calls resolve paths, inject credentials, cap bodies, and redact URLs", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const service = new ConnectorService(new Context(), {
    fetch: fakeFetch,
    env: { DEMO_TOKEN: "secret-token" },
  });
  service.register({
    id: "demo",
    name: "Demo",
    description: "Demo connector",
    baseUrl: "https://api.example.com/v1/",
    auth: { kind: "bearer", env: "DEMO_TOKEN" },
    headers: { "x-static": "yes" },
    operations: {
      item: {
        method: "GET",
        path: "/items/{id}",
        description: "One item",
        query: ["q"],
      },
      send: { method: "POST", path: "/send", description: "Send", body: true },
    },
  });
  const result = await service.call("demo", "item", {
    path: { id: "a b" },
    query: { q: "hello world", skip: undefined },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.match(result.url, /items\/a%20b/);
  assert.match(result.url, /q=hello\+world/);
  const first = calls[0];
  assert.equal(first.url.startsWith("https://api.example.com/v1/items/a%20b"), true);
  assert.equal((first.init.headers as Record<string, string>).authorization, "Bearer secret-token");
  assert.equal((first.init.headers as Record<string, string>)["x-static"], "yes");

  const posted = await service.call("demo", "send", { body: { hello: "world" } });
  assert.equal(posted.status, 200);
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.body, JSON.stringify({ hello: "world" }));

  await assert.rejects(
    () => service.call("missing", "item"),
    (error: unknown) => error instanceof ConnectorError && error.code === "CONNECTOR_NOT_FOUND",
  );
  await assert.rejects(
    () => service.call("demo", "missing"),
    (error: unknown) => error instanceof ConnectorError && error.code === "CONNECTOR_OPERATION_NOT_FOUND",
  );
  await assert.rejects(
    () => service.call("demo", "item"),
    (error: unknown) => error instanceof ConnectorError && error.code === "CONNECTOR_MISSING_PATH",
  );

  const noAuth = new ConnectorService(new Context(), { fetch: fakeFetch, env: {} });
  noAuth.register({
    id: "demo",
    name: "Demo",
    description: "Demo",
    baseUrl: "https://api.example.com/",
    auth: { kind: "bearer", env: "ABSENT_TOKEN" },
    operations: { ping: { method: "GET", path: "/ping", description: "Ping" } },
  });
  await assert.rejects(
    () => noAuth.call("demo", "ping"),
    (error: unknown) => error instanceof ConnectorError && error.code === "CONNECTOR_AUTH_MISSING",
  );

  const capped = new ConnectorService(new Context(), {
    fetch: (async () =>
      new Response("x".repeat(100), { status: 200, headers: { "content-type": "text/plain" } })) as typeof fetch,
    maxBytes: 10,
  });
  capped.register({
    id: "plain",
    name: "Plain",
    description: "Plain",
    baseUrl: "https://api.example.com/",
    auth: { kind: "none" },
    operations: { get: { method: "GET", path: "/text", description: "Text" } },
  });
  const truncated = await capped.call("plain", "get");
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.text.length, 10);

  assert.equal(CONNECTOR_PRESETS.length >= 7, true);
  assert.equal(service.list()[0]?.id, "demo");
  const tool = createConnectorTool(service);
  const listed = await tool.execute({ action: "list" }, { cwd: os.tmpdir() } as never);
  assert.match(listed.content, /demo/);
  const called = await tool.execute(
    { action: "call", connector: "demo", operation: "item", path: { id: "42" }, query: { q: "x" } },
    { cwd: os.tmpdir() } as never,
  );
  assert.match(called.content, /demo.item -> 200/);
});

test("host pickers, static files, opener, telemetry, and HTTP server work", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-host-");
  await fs.mkdir(path.join(directory, "alpha"));
  await fs.mkdir(path.join(directory, ".hidden"));
  await fs.writeFile(path.join(directory, "index.html"), "<h1>home</h1>");
  await fs.writeFile(path.join(directory, "app.js"), "console.log(1)");

  const picker = new DirectoryPickerService(new Context(), { maxEntries: 10 });
  const listing = await picker.browse(directory);
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    [".hidden", "alpha"],
  );
  assert.deepEqual(await picker.pick({ path: directory, strategy: "browse" }), {
    path: path.resolve(directory),
    strategy: "browse",
  });
  assert.equal(await picker.pick({ strategy: "auto" }), null);
  const native = new DirectoryPickerService(new Context(), {
    nativePicker: async () => directory,
  });
  assert.equal((await native.pick({ strategy: "native" }))?.strategy, "native");
  assert.equal(native.nativeAvailable(), true);

  const staticFiles = new StaticFileService(new Context(), {
    root: directory,
    spaFallback: true,
  });
  const index = await staticFiles.read("/");
  assert.equal(index.contentType, "text/html; charset=utf-8");
  assert.match(index.bytes.toString("utf8"), /home/);
  assert.equal((await staticFiles.read("/app.js")).contentType, "text/javascript; charset=utf-8");
  assert.match((await staticFiles.read("/unknown/route")).bytes.toString("utf8"), /home/);
  assert.throws(() => staticFiles.resolvePath("/../secret"), /escapes/);
  assert.throws(() => staticFiles.resolvePath("/%00bad"), /NUL|encoding/);

  const opened: string[][] = [];
  const opener = new OpenInAppService(new Context(), {
    platform: "win32",
    runner: async (command, args) => {
      opened.push([command, ...args]);
    },
  });
  const urlPlan = await opener.open("https://example.com/docs");
  assert.equal(urlPlan.command, "rundll32.exe");
  assert.deepEqual(opened[0], ["rundll32.exe", "url.dll,FileProtocolHandler", "https://example.com/docs"]);
  const filePlan = await opener.open(path.join(directory, "app.js"));
  assert.equal(filePlan.command, "explorer.exe");
  await assert.rejects(() => opener.open("javascript:alert(1)"), /Refusing/);

  const telemetryFile = path.join(directory, "telemetry.jsonl");
  const telemetry = new TelemetryService(new Context(), {
    maxEvents: 2,
    file: telemetryFile,
    now: () => 99,
  });
  telemetry.record("one", { a: 1 });
  telemetry.record("two");
  telemetry.record("three");
  assert.deepEqual(telemetry.recent().map((event) => event.name), ["two", "three"]);
  assert.deepEqual(telemetry.stats(), { total: 3, retained: 2, capacity: 2 });
  assert.equal(await telemetry.flush(), 3);
  const lines = (await fs.readFile(telemetryFile, "utf8")).trim().split("\n");
  assert.equal(lines.length, 3);
  assert.equal((JSON.parse(lines[0]) as { name: string }).name, "one");
  assert.equal(await telemetry.flush(), 0);

  const server = new HostWebServer(new Context());
  server.route("GET", "/hello/:name", ({ params }) => ({
    body: { hello: params.name },
  }));
  server.route("POST", "/echo", ({ body }) => ({
    body: { length: body.length, text: body.toString("utf8") },
  }));
  server.useStatic(staticFiles);
  const address = await server.listen({ port: 0 });
  try {
    const hello = await fetch(`${address.url}/hello/world`);
    assert.equal(hello.status, 200);
    assert.match(hello.headers.get("content-type") ?? "", /application\/json/);
    assert.deepEqual(await hello.json(), { hello: "world" });
    const echo = await fetch(`${address.url}/echo`, { method: "POST", body: "payload" });
    assert.deepEqual(await echo.json(), { length: 7, text: "payload" });
    const page = await fetch(`${address.url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /home/);
    const missing = await fetch(`${address.url}/nope.txt`);
    assert.equal(missing.status, 404);
  } finally {
    await server.stop();
  }
});
