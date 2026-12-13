import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import {
  WorktreeService,
  generatedWorktreeName,
  parseWorktreeList,
  validateWorktreeName,
  type GitCommandResult,
  type GitRunner,
} from "../src/legion/worktree/index.js";
import {
  WebhookBodyError,
  WebhookService,
  computeWebhookSignature,
  readBoundedWebhookBody,
  verifyWebhookSignature,
} from "../src/legion/webhook/index.js";
import {
  SessionQueryService,
  createSessionQueryTool,
  eventText,
} from "../src/legion/session-query/index.js";
import { SessionStore } from "../src/legion/session/index.js";

const PORCELAIN = [
  "worktree C:/repo",
  "HEAD 1111111",
  "branch refs/heads/main",
  "",
  "worktree C:/repo/.worktrees/feature",
  "HEAD 2222222",
  "branch refs/heads/feature",
  "locked maintenance",
  "",
  "worktree C:/repo/.worktrees/detached",
  "HEAD 3333333",
  "detached",
  "",
].join("\n");

test("worktree porcelain parses branches, locks, and detached heads", () => {
  const records = parseWorktreeList(PORCELAIN);
  assert.equal(records.length, 3);
  assert.deepEqual(records[0], {
    path: "C:/repo",
    head: "1111111",
    branch: "main",
    detached: false,
    bare: false,
  });
  assert.equal(records[1].branch, "feature");
  assert.equal(records[1].locked, "maintenance");
  assert.equal(records[2].detached, true);
  assert.equal(records[2].branch, undefined);

  assert.equal(validateWorktreeName("feature-1"), "feature-1");
  assert.throws(() => validateWorktreeName("../escape"), /Invalid worktree name/);
  assert.throws(() => validateWorktreeName("C:\\absolute"), /Invalid worktree name/);
  assert.throws(() => validateWorktreeName(""), /Invalid worktree name/);
  assert.match(
    generatedWorktreeName("wt-", "ses_01234567-89ab-cdef-0123-456789abcdef"),
    /^wt-01234567-[0-9a-f]{4}$/,
  );
  assert.match(generatedWorktreeName("wt-"), /^wt-[0-9a-f]{8}$/);
});

test("worktree service drives git without a shell and refuses the main checkout", async () => {
  const calls: Array<{ args: readonly string[]; cwd: string }> = [];
  const runner: GitRunner = async (args, cwd): Promise<GitCommandResult> => {
    calls.push({ args: [...args], cwd });
    if (args[0] === "rev-parse") return { stdout: "C:/repo\n", stderr: "", exitCode: 0 };
    if (args[1] === "list") {
      return {
        stdout: PORCELAIN.replace(
          "worktree C:/repo/.worktrees/detached",
          "worktree C:/repo/.worktrees/feature",
        ),
        stderr: "",
        exitCode: 0,
      };
    }
    return { stdout: "", stderr: "", exitCode: 0 };
  };

  const service = new WorktreeService(new Context(), { runner });
  const listed = await service.list("C:/repo");
  assert.equal(listed.length, 3);

  const added = await service.add("C:/repo", { name: "feature" });
  assert.equal(added.branch, "feature");
  const addCall = calls.find((call) => call.args[1] === "add");
  assert.ok(addCall);
  assert.deepEqual(addCall?.args.slice(0, 3), ["worktree", "add", "-b"]);
  assert.equal(addCall?.args[3], "feature");
  assert.equal(addCall?.args[4], "C:\\repo\\.worktrees\\feature");

  await service.remove("C:/repo", "C:/repo/.worktrees/feature", { force: true });
  const removeCall = calls.find((call) => call.args[1] === "remove");
  assert.deepEqual(removeCall?.args.slice(0, 4), [
    "worktree",
    "remove",
    "--force",
    "C:\\repo\\.worktrees\\feature",
  ]);

  await service.prune("C:/repo");
  assert.ok(calls.some((call) => call.args[1] === "prune"));

  await assert.rejects(
    () => service.remove("C:/repo", "C:/repo"),
    /Refusing to remove the main worktree/,
  );
});

test("webhook signatures are constant-time verified and bodies are bounded", async () => {
  const secret = "top-secret";
  const body = JSON.stringify({ action: "opened" });
  const signature = computeWebhookSignature(secret, body);
  assert.match(signature, /^sha256=[0-9a-f]{64}$/);
  assert.equal(verifyWebhookSignature(secret, body, signature), true);
  assert.equal(verifyWebhookSignature(secret, body, signature.toUpperCase()), false);
  assert.equal(verifyWebhookSignature(secret, `${body} `, signature), false);
  assert.equal(verifyWebhookSignature(secret, body, "sha256=abc"), false);
  assert.equal(verifyWebhookSignature(secret, body, undefined), false);

  async function* chunks(): AsyncIterable<unknown> {
    yield Buffer.from("hello ");
    yield "world";
  }
  assert.equal((await readBoundedWebhookBody(chunks(), 100)).toString("utf8"), "hello world");
  await assert.rejects(
    () => readBoundedWebhookBody(chunks(), 4),
    (error: unknown) => error instanceof WebhookBodyError && error.status === 413,
  );
});

test("webhook service dispatches matching rules, isolates failures, and aborts on disposal", async () => {
  const ctx = new Context();
  const service = new WebhookService(ctx);
  const seen: string[] = [];
  const stop = service.register({
    id: "primary-github",
    kind: "github",
    run: (delivery) => {
      seen.push(delivery.deliveryId);
    },
  });
  let gitlabRan = false;
  service.register({
    id: "gitlab",
    kind: "gitlab",
    run: () => {
      gitlabRan = true;
    },
  });

  const started = service.dispatch({
    kind: "github",
    source: "primary",
    deliveryId: "delivery-1",
    event: { action: "opened" },
    receivedAt: Date.now(),
  });
  assert.equal(started, 1);
  await service.settled();
  assert.deepEqual(seen, ["delivery-1"]);
  assert.equal(gitlabRan, false);

  const errors: unknown[] = [];
  ctx.on("webhook/error", (event) => {
    errors.push(event);
  });
  service.register({
    id: "broken",
    kind: "github",
    run: () => {
      throw new Error("boom");
    },
  });
  service.dispatch({
    kind: "github",
    source: "primary",
    deliveryId: "delivery-2",
    event: { action: "closed" },
    receivedAt: Date.now(),
  });
  await service.settled();
  assert.equal(errors.length, 1);
  assert.match(JSON.stringify(errors[0]), /delivery-2/);

  assert.throws(
    () =>
      service.dispatch({
        kind: "",
        source: "primary",
        deliveryId: "bad",
        event: {},
        receivedAt: 0,
      }),
    /kind/,
  );
  assert.throws(
    () => service.register({ id: "primary-github", kind: "github", run: () => {} }),
    /already registered/,
  );
  stop();
  assert.equal(
    service.dispatch({
      kind: "github",
      source: "primary",
      deliveryId: "delivery-3",
      event: {},
      receivedAt: Date.now(),
    }),
    1,
  );
  await service.settled();

  let aborted = false;
  const slowStop = service.register({
    id: "slow",
    kind: "github",
    run: (_delivery, signal) =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(signal.reason);
        });
      }),
  });
  service.dispatch({
    kind: "github",
    source: "primary",
    deliveryId: "delivery-4",
    event: {},
    receivedAt: Date.now(),
  });
  await Promise.resolve();
  slowStop();
  await service.settled();
  assert.equal(aborted, true);
});

test("session query extracts text, searches logs, and exports transcripts", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-session-query-"));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const store = new SessionStore({ directory });
  const first = await store.create({ title: "Alpha work", cwd: "C:/work/a" });
  const second = await store.create({ title: "Beta notes" });
  const message = (id: string, role: "user" | "assistant", text: string) => ({
    id,
    role,
    content: [{ type: "text" as const, text }],
  });

  await store.append(first, "user/message", {
    message: message("m1", "user", "Please fix the login bug"),
  });
  await store.append(first, "assistant/message", {
    message: message("m2", "assistant", "I will patch auth.ts"),
  });
  await store.append(second, "user/message", {
    message: message("m3", "user", "Unrelated discussion about billing"),
  });

  assert.match(
    eventText({
      seq: 0,
      time: 0,
      type: "tool/result",
      data: { message: message("t1", "assistant", "command output") },
    }),
    /command output/,
  );

  const service = new SessionQueryService(new Context(), { store });
  const summaries = await service.summaries();
  assert.equal(summaries.length, 2);
  const alpha = summaries.find((summary) => summary.id === first.id);
  assert.ok(alpha);
  assert.equal(alpha?.title, "Alpha work");
  assert.equal(alpha?.eventCount, 2);
  assert.ok((alpha?.updatedAt ?? 0) >= (alpha?.createdAt ?? 0));

  const hits = await service.search({ text: "login" });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].sessionId, first.id);
  assert.match(hits[0].snippet, /login/);
  assert.equal((await service.search({ text: "LOGIN", caseSensitive: true })).length, 0);
  assert.equal((await service.search({ text: "LOGIN" })).length, 1);
  assert.equal((await service.search({ text: "login", sessionId: second.id })).length, 0);
  assert.equal((await service.search({ text: "a", limit: 1 })).length, 1);

  const markdown = await service.export({ sessionId: first.id });
  assert.match(markdown, /# Alpha work/);
  assert.match(markdown, /Please fix the login bug/);
  assert.match(markdown, /I will patch auth\.ts/);

  const jsonl = await service.export({ sessionId: first.id, format: "jsonl" });
  const lines = jsonl.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).type, "user/message");

  const json = JSON.parse(await service.export({ sessionId: first.id, format: "json" }));
  assert.equal(json.header.id, first.id);
  assert.equal(json.events.length, 2);
  await assert.rejects(
    () => service.export({ sessionId: "missing-session" }),
    /could not be loaded/,
  );

  const tool = createSessionQueryTool(service);
  const toolContext = { sessions: store } as never;
  const listed = await tool.execute({ action: "list" }, toolContext);
  assert.match(listed.content, /Alpha work/);
  const found = await tool.execute({ action: "search", text: "billing" }, toolContext);
  assert.match(found.content, /Unrelated discussion about billing/);
  const exported = await tool.execute(
    { action: "export", session_id: second.id },
    toolContext,
  );
  assert.match(exported.content, /# Beta notes/);
  await assert.rejects(() => tool.execute({ action: "search" }, toolContext), /text/);
  await assert.rejects(() => tool.execute({ action: "nope" }, toolContext), /Unknown session_query action/);
});
