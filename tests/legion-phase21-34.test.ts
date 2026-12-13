import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { asSessionId } from "../src/legion/kernel/brand.js";
import { Session } from "../src/legion/session/index.js";
import {
  ANONYMOUS_USER_ID_FILE_NAME,
  IdentityService,
  anonymousUserIdFile,
  clearAnonymousUserIdCache,
  getOrCreateAnonymousIdentity,
  getOrCreateAnonymousUserId,
  harnessHome,
} from "../src/legion/identity/index.js";
import {
  FeedbackService,
  currentMessageFeedback,
  listSessionFeedback,
  recordSessionFeedback,
} from "../src/legion/feedback/index.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function assistantSession(id = "ses-feedback"): Session {
  const session = new Session({
    header: { version: 1, id: asSessionId(id), createdAt: 1 },
  });
  session.append("assistant/message", {
    message: {
      id: "m1",
      role: "assistant",
      content: [{ type: "text", text: "Done." }],
    },
  });
  return session;
}

test("anonymous identity mints, persists, memoizes, and recovers from corruption", async (t) => {
  const root = await tempDirectory(t, "ju6ix-identity-");
  const firstHome = path.join(root, "first");
  const secondHome = path.join(root, "second");
  t.after(() => clearAnonymousUserIdCache());

  assert.equal(
    anonymousUserIdFile({ home: firstHome }),
    path.join(firstHome, ANONYMOUS_USER_ID_FILE_NAME),
  );
  assert.equal(harnessHome({ JU6IX_HOME: firstHome }), path.resolve(firstHome));
  assert.equal(harnessHome({ HARNESS_HOME: firstHome }), path.resolve(firstHome));

  const first = getOrCreateAnonymousIdentity({ home: firstHome });
  assert.equal(first.created, true);
  assert.match(first.id, UUID_PATTERN);
  assert.equal(first.file, path.join(firstHome, ANONYMOUS_USER_ID_FILE_NAME));
  const persisted = await fs.readFile(first.file, "utf8");
  assert.equal(persisted.trim(), first.id);

  const again = getOrCreateAnonymousIdentity({ home: firstHome });
  assert.equal(again.created, false);
  assert.equal(again.id, first.id);
  assert.equal(getOrCreateAnonymousUserId({ home: firstHome }), first.id);

  const other = getOrCreateAnonymousUserId({ home: secondHome });
  assert.match(other, UUID_PATTERN);
  assert.notEqual(other, first.id);

  await fs.writeFile(path.join(secondHome, ANONYMOUS_USER_ID_FILE_NAME), "not-a-uuid\n", "utf8");
  clearAnonymousUserIdCache(secondHome);
  const repaired = getOrCreateAnonymousIdentity({ home: secondHome });
  assert.equal(repaired.created, true);
  assert.match(repaired.id, UUID_PATTERN);
  assert.equal(
    (await fs.readFile(repaired.file, "utf8")).trim(),
    repaired.id,
  );

  await fs.rm(first.file);
  assert.equal(getOrCreateAnonymousUserId({ home: firstHome }), first.id);
  clearAnonymousUserIdCache(firstHome);
  const reminted = getOrCreateAnonymousUserId({ home: firstHome });
  assert.match(reminted, UUID_PATTERN);
  assert.notEqual(reminted, first.id);

  const thirdHome = path.join(root, "third");
  assert.throws(
    () => getOrCreateAnonymousUserId({ home: thirdHome, randomUUID: () => "not-a-uuid" }),
    /must return a UUID/,
  );

  const service = new IdentityService(new Context(), { home: path.join(root, "service") });
  assert.match(service.userId, UUID_PATTERN);
  assert.equal(
    service.userIdFile,
    path.join(path.join(root, "service"), ANONYMOUS_USER_ID_FILE_NAME),
  );
  assert.equal(service.userId, getOrCreateAnonymousUserId({ home: path.join(root, "service") }));
});

test("message feedback validates notes, targets, and compare-and-set versions", (t) => {
  const ctx = new Context();
  const service = new FeedbackService(ctx, { maxNoteBytes: 16 });
  const session = assistantSession();
  t.after(() => clearAnonymousUserIdCache());
  const emitted: unknown[] = [];
  ctx.on("feedback/message-updated", (event) => emitted.push(event));
  ctx.on("feedback/message-deleted", (event) => emitted.push(event));

  assert.deepEqual(service.listMessages(session), { ok: true, value: { items: [] } });
  assert.deepEqual(currentMessageFeedback(session), []);

  const created = service.putMessage(session, {
    messageId: "m1",
    rating: "positive",
    note: "  good work  ",
    category: "task-result",
    ifVersion: null,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error("unreachable");
  assert.equal(created.value.rating, "positive");
  assert.equal(created.value.note, "  good work  ");
  assert.equal(created.value.category, "task-result");
  assert.match(created.value.version, UUID_PATTERN);
  assert.ok(created.value.updatedAt >= created.value.createdAt);
  assert.equal(
    session.log.all().filter((event) => event.type === "feedback/message-put").length,
    1,
  );

  const noop = service.putMessage(session, {
    messageId: "m1",
    rating: "positive",
    note: "  good work  ",
    category: "task-result",
    ifVersion: created.value.version,
  });
  assert.equal(noop.ok, true);
  if (!noop.ok) throw new Error("unreachable");
  assert.equal(noop.value.version, created.value.version);
  assert.equal(
    session.log.all().filter((event) => event.type === "feedback/message-put").length,
    1,
  );

  const updated = service.putMessage(session, {
    messageId: "m1",
    rating: "negative",
    ifVersion: created.value.version,
  });
  assert.equal(updated.ok, true);
  if (!updated.ok) throw new Error("unreachable");
  assert.equal(updated.value.rating, "negative");
  assert.equal(updated.value.note, undefined);
  assert.equal(updated.value.createdAt, created.value.createdAt);
  assert.notEqual(updated.value.version, created.value.version);

  const conflict = service.putMessage(session, {
    messageId: "m1",
    rating: "positive",
    ifVersion: null,
  });
  assert.equal(conflict.ok, false);
  if (conflict.ok) throw new Error("unreachable");
  assert.equal(conflict.error.code, "version-conflict");
  if (conflict.error.code !== "version-conflict") throw new Error("unreachable");
  assert.equal(conflict.error.current?.version, updated.value.version);

  const blank = service.putMessage(session, {
    messageId: "m1",
    rating: "positive",
    note: "   ",
    ifVersion: null,
  });
  assert.deepEqual(blank, { ok: false, error: { code: "note-blank" } });

  const tooLarge = service.putMessage(session, {
    messageId: "m1",
    rating: "positive",
    note: "x".repeat(17),
    ifVersion: null,
  });
  assert.equal(tooLarge.ok, false);
  if (tooLarge.ok) throw new Error("unreachable");
  assert.deepEqual(tooLarge.error, {
    code: "note-too-large",
    maxBytes: 16,
    actualBytes: 17,
  });

  const missing = service.putMessage(session, {
    messageId: "m-unknown",
    rating: "positive",
    ifVersion: null,
  });
  assert.equal(missing.ok, false);
  if (missing.ok) throw new Error("unreachable");
  assert.equal(missing.error.code, "target-not-found");

  assert.deepEqual(service.listMessages(session), {
    ok: true,
    value: { items: [updated.value] },
  });

  const staleDelete = service.deleteMessage(session, {
    messageId: "m1",
    ifVersion: created.value.version,
  });
  assert.equal(staleDelete.ok, false);
  if (staleDelete.ok) throw new Error("unreachable");
  assert.equal(staleDelete.error.code, "version-conflict");

  const deleted = service.deleteMessage(session, {
    messageId: "m1",
    ifVersion: updated.value.version,
  });
  assert.deepEqual(deleted, { ok: true, value: { absent: true } });
  const deletedAgain = service.deleteMessage(session, {
    messageId: "m1",
    ifVersion: updated.value.version,
  });
  assert.deepEqual(deletedAgain, { ok: true, value: { absent: true } });
  assert.deepEqual(currentMessageFeedback(session), []);
  assert.equal(
    session.log.all().filter((event) => event.type === "feedback/message-delete").length,
    1,
  );
  assert.equal(emitted.length, 3);
});

test("session feedback trims remarks, records empty entries, and folds the log", () => {
  const ctx = new Context();
  const service = new FeedbackService(ctx);
  const session = assistantSession("ses-session-feedback");
  const emitted: unknown[] = [];
  ctx.on("feedback/session-recorded", (event) => emitted.push(event));

  const recorded = service.record(session, {
    text: "  Great result  ",
    category: "task-result",
  });
  assert.deepEqual(recorded, { text: "Great result", category: "task-result" });
  assert.deepEqual(service.record(session, { text: "   " }), {});
  assert.deepEqual(service.record(session, {}), {});
  assert.deepEqual(service.listSession(session), [
    { text: "Great result", category: "task-result" },
    {},
    {},
  ]);
  assert.deepEqual(listSessionFeedback(session), service.listSession(session));
  assert.equal(emitted.length, 3);
  assert.equal(session.log.all().filter((event) => event.type === "feedback/record").length, 3);

  assert.throws(
    () => recordSessionFeedback(session, { category: "bogus" as never }),
    /Invalid feedback category/,
  );
});
