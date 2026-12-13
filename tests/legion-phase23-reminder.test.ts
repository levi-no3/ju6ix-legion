import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { asReminderId, asSessionId } from "../src/legion/kernel/brand.js";
import { cronMatches } from "../src/legion/jobs/index.js";
import { JsonStorageService } from "../src/legion/storage/index.js";
import {
  DEFAULT_MAX_DELIVERIES,
  MIN_EVERY_SECONDS,
  ReminderError,
  ReminderService,
  createScheduleTool,
  type ReminderDelivery,
} from "../src/legion/reminder/index.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE = Date.UTC(2026, 0, 5, 12, 0, 0);

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function clock(start = BASE): { now: () => number; set: (value: number) => void; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    set: (value) => { current = value; },
    advance: (ms) => { current += ms; },
  };
}

function isReminderError(code: string) {
  return (error: unknown) => error instanceof ReminderError && error.code === code;
}

test("reminder creation normalizes titles, prompts, and every timing kind", async () => {
  const ctx = new Context();
  const time = clock();
  const service = new ReminderService(ctx, { now: time.now });
  const events: unknown[] = [];
  ctx.on("reminder/created", (event) => events.push(event));

  const after = await service.create({
    title: "  Stretch  ",
    prompt: "  Stand up and walk.  ",
    timing: { kind: "after", afterSeconds: 90 },
  });
  assert.match(after.id, UUID_PATTERN);
  assert.equal(after.title, "Stretch");
  assert.equal(after.prompt, "Stand up and walk.");
  assert.equal(after.status, "active");
  assert.equal(after.revision, 1);
  assert.equal(after.createdAt, BASE);
  assert.equal(after.updatedAt, BASE);
  assert.equal(after.nextRunAt, BASE + 90_000);
  assert.equal(after.deliveries, 0);
  assert.equal(events.length, 1);

  const at = await service.create({
    title: "Review",
    prompt: "Review the plan.",
    timing: { kind: "at", at: new Date(BASE + 60_000).toISOString() },
  });
  assert.equal(at.nextRunAt, BASE + 60_000);

  const atNumeric = await service.create({
    title: "Numeric",
    prompt: "Numeric target.",
    timing: { kind: "at", at: BASE + 120_000 },
  });
  assert.equal(atNumeric.nextRunAt, BASE + 120_000);

  const every = await service.create({
    title: "Hydrate",
    prompt: "Drink water.",
    timing: { kind: "every", everySeconds: MIN_EVERY_SECONDS },
  });
  assert.equal(every.nextRunAt, BASE + MIN_EVERY_SECONDS * 1000);

  const cron = await service.create({
    title: "Five minutes",
    prompt: "Check the queue.",
    timing: { kind: "cron", expression: "*/5 * * * *" },
    sessionId: asSessionId("ses-target"),
  });
  assert.ok(cron.nextRunAt !== null && cron.nextRunAt > BASE);
  assert.equal(cronMatches("*/5 * * * *", new Date(cron.nextRunAt)), true);
  assert.equal(cron.sessionId, "ses-target");

  await assert.rejects(
    () => service.create({ title: "   ", prompt: "x", timing: { kind: "after", afterSeconds: 1 } }),
    isReminderError("REMINDER_INVALID_TITLE"),
  );
  await assert.rejects(
    () => service.create({ title: "x".repeat(121), prompt: "x", timing: { kind: "after", afterSeconds: 1 } }),
    isReminderError("REMINDER_INVALID_TITLE"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "  ", timing: { kind: "after", afterSeconds: 1 } }),
    isReminderError("REMINDER_INVALID_PROMPT"),
  );
  await assert.rejects(
    () =>
      service.create({
        title: "Valid",
        prompt: "x".repeat(20_001),
        timing: { kind: "after", afterSeconds: 1 },
      }),
    isReminderError("REMINDER_INVALID_PROMPT"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "x", timing: { kind: "after", afterSeconds: 0 } }),
    isReminderError("REMINDER_INVALID_TIMING"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "x", timing: { kind: "every", everySeconds: 59 } }),
    isReminderError("REMINDER_INVALID_TIMING"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "x", timing: { kind: "at", at: BASE } }),
    isReminderError("REMINDER_NOT_FUTURE"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "x", timing: { kind: "at", at: "not a date" } }),
    isReminderError("REMINDER_INVALID_TIMING"),
  );
  await assert.rejects(
    () => service.create({ title: "Valid", prompt: "x", timing: { kind: "cron", expression: "* * *" } }),
    isReminderError("REMINDER_INVALID_TIMING"),
  );

  assert.equal(await service.get(asReminderId("missing")), undefined);
  assert.equal((await service.list()).length, 5);
  assert.equal((await service.list({ sessionId: asSessionId("ses-target") })).length, 1);
  assert.equal((await service.list({ status: "paused" })).length, 0);
  assert.equal((await service.list({ limit: 2 })).length, 2);
});

test("reminder edits are compare-and-set and pause/resume preserves recurrence", async () => {
  const ctx = new Context();
  const time = clock();
  const service = new ReminderService(ctx, { now: time.now });
  const updated: unknown[] = [];
  ctx.on("reminder/updated", (event) => updated.push(event));

  const created = await service.create({
    title: "Standup",
    prompt: "Post an update.",
    timing: { kind: "every", everySeconds: 60 },
  });

  const renamed = await service.update(
    created.id,
    { title: "Daily standup" },
    { expectedRevision: 1 },
  );
  assert.equal(renamed.title, "Daily standup");
  assert.equal(renamed.revision, 2);
  assert.equal(renamed.nextRunAt, created.nextRunAt);

  const noop = await service.update(renamed.id, { title: "Daily standup" });
  assert.equal(noop.revision, 2);
  assert.equal(updated.length, 1);

  await assert.rejects(
    () => service.update(renamed.id, { title: "Racer" }, { expectedRevision: 1 }),
    isReminderError("REMINDER_CONFLICT"),
  );

  const retimed = await service.update(created.id, {
    timing: { kind: "after", afterSeconds: 30 },
  });
  assert.equal(retimed.nextRunAt, BASE + 30_000);
  assert.equal(retimed.revision, 3);

  const paused = await service.pause(created.id);
  assert.equal(paused.status, "paused");
  assert.equal(paused.nextRunAt, BASE + 30_000);
  const pausedAgain = await service.pause(created.id);
  assert.equal(pausedAgain.revision, paused.revision);

  const resumed = await service.resume(created.id);
  assert.equal(resumed.status, "active");
  assert.equal(resumed.nextRunAt, BASE + 30_000);
  assert.deepEqual(updated.at(-1), { id: created.id, revision: 5, status: "active" });

  time.advance(60_000);
  await service.pause(created.id);
  await assert.rejects(
    () => service.resume(created.id),
    isReminderError("REMINDER_NOT_FUTURE"),
  );

  const every = await service.create({
    title: "Recurring",
    prompt: "Recur.",
    timing: { kind: "every", everySeconds: 60 },
  });
  await service.pause(every.id);
  time.advance(3 * 60_000 + 12_000);
  const resumedEvery = await service.resume(every.id);
  assert.equal(resumedEvery.status, "active");
  assert.ok(resumedEvery.nextRunAt !== null && resumedEvery.nextRunAt > time.now());
  assert.equal((resumedEvery.nextRunAt - every.createdAt) % 60_000, 0);

  assert.equal(await service.delete(every.id), true);
  assert.equal(await service.delete(every.id), false);
  await assert.rejects(
    () => service.deliveryHistory(every.id),
    isReminderError("REMINDER_NOT_FOUND"),
  );

  const once = await service.create({
    title: "Once",
    prompt: "Fire once.",
    timing: { kind: "after", afterSeconds: 1 },
  });
  time.advance(1_000);
  await service.tick();
  assert.equal((await service.get(once.id))?.status, "ended");
  const revived = await service.update(once.id, {
    timing: { kind: "after", afterSeconds: 60 },
  });
  assert.equal(revived.status, "active");
  assert.equal(revived.nextRunAt, time.now() + 60_000);
  await assert.rejects(
    () => service.update(once.id, { timing: { kind: "at", at: time.now() } }),
    isReminderError("REMINDER_NOT_FUTURE"),
  );
});

test("ticks deliver due reminders, advance schedules, and persist history", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-reminder-");
  const time = clock();
  const ctx = new Context();
  const storage = new JsonStorageService(ctx, { directory });
  const deliveries: ReminderDelivery[] = [];
  let failNext = false;
  const failed: unknown[] = [];
  ctx.on("reminder/delivery-failed", (event) => failed.push(event));
  const service = new ReminderService(ctx, {
    storage,
    now: time.now,
    maxDeliveries: 3,
    deliver: (delivery) => {
      if (failNext) {
        failNext = false;
        throw new Error("sink offline");
      }
      deliveries.push(delivery);
    },
  });

  const oneShot = await service.create({
    title: "One shot",
    prompt: "Fire once.",
    timing: { kind: "after", afterSeconds: 10 },
    sessionId: asSessionId("ses-one"),
  });
  const recurring = await service.create({
    title: "Recurring",
    prompt: "Fire every minute.",
    timing: { kind: "every", everySeconds: 60 },
  });

  assert.deepEqual(await service.tick(BASE), []);
  assert.equal(deliveries.length, 0);

  time.set(BASE + 10_000);
  const first = await service.tick();
  assert.equal(first.length, 1);
  assert.equal(first[0].reminderId, oneShot.id);
  assert.equal(first[0].scheduledAt, BASE + 10_000);
  assert.equal(first[0].deliveredAt, BASE + 10_000);
  assert.equal(first[0].sessionId, "ses-one");
  assert.equal(deliveries.length, 1);

  const ended = await service.get(oneShot.id);
  assert.equal(ended?.status, "ended");
  assert.equal(ended?.nextRunAt, null);
  assert.equal(ended?.deliveries, 1);
  assert.deepEqual(await service.tick(), []);

  time.set(BASE + 60_000);
  const second = await service.tick();
  assert.equal(second.length, 1);
  assert.equal(second[0].reminderId, recurring.id);
  const advanced = await service.get(recurring.id);
  assert.equal(advanced?.status, "active");
  assert.equal(advanced?.nextRunAt, BASE + 120_000);

  time.set(BASE + 300_000);
  const third = await service.tick();
  assert.equal(third.length, 1);
  assert.equal(third[0].scheduledAt, BASE + 120_000);
  assert.equal((await service.get(recurring.id))?.nextRunAt, BASE + 360_000);

  failNext = true;
  const failing = await service.create({
    title: "Unreliable",
    prompt: "Try later.",
    timing: { kind: "after", afterSeconds: 5 },
  });
  time.advance(5_000);
  assert.deepEqual(await service.tick(), []);
  const stillDue = await service.get(failing.id);
  assert.equal(stillDue?.status, "active");
  assert.equal(stillDue?.nextRunAt, time.now());
  assert.equal(failed.length, 1);
  const recovered = await service.tick();
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].reminderId, failing.id);
  assert.equal((await service.get(failing.id))?.status, "ended");

  const history = await service.deliveryHistory(recurring.id);
  assert.equal(history.length, 2);
  assert.ok(history[0].deliveredAt >= history[1].deliveredAt);

  const manual = await service.create({
    title: "Manual",
    prompt: "Run by hand.",
    timing: { kind: "every", everySeconds: 60 },
  });
  for (let index = 0; index < 5; index++) {
    time.advance(1_000);
    await service.runNow(manual.id);
  }
  const retained = await service.deliveryHistory(manual.id);
  assert.equal(retained.length, 3);
  assert.ok(retained[0].deliveredAt > retained[2].deliveredAt);
  assert.equal((await service.get(manual.id))?.deliveries, 5);
  assert.equal((await service.get(manual.id))?.nextRunAt, manual.nextRunAt);

  await service.flush();
  const reopenedStorage = new JsonStorageService(new Context(), { directory });
  const reopened = new ReminderService(new Context(), {
    storage: reopenedStorage,
    now: time.now,
  });
  const records = await reopened.list();
  assert.equal(records.length, 4);
  assert.equal((await reopened.get(oneShot.id))?.status, "ended");
  assert.equal((await reopened.deliveryHistory(recurring.id)).length, 2);
  assert.equal((await reopened.deliveryHistory(manual.id)).length, 3);

  time.advance(1_000);
  await reopened.delete(manual.id);
  await assert.rejects(
    () => reopened.deliveryHistory(manual.id),
    isReminderError("REMINDER_NOT_FOUND"),
  );

  await reopenedStorage.write("corrupt-reminders", { version: 2 });
  const corrupt = new ReminderService(new Context(), {
    storage: reopenedStorage,
    storageKey: "corrupt-reminders",
  });
  await assert.rejects(
    () => corrupt.list(),
    isReminderError("REMINDER_STATE_INVALID"),
  );
  assert.equal(DEFAULT_MAX_DELIVERIES, 200);
});

test("the schedule tool creates, edits, runs, and inspects reminders", async () => {
  const ctx = new Context();
  const time = clock();
  const delivered: ReminderDelivery[] = [];
  const service = new ReminderService(ctx, {
    now: time.now,
    deliver: (delivery) => { delivered.push(delivery); },
  });
  const tool = createScheduleTool(service);
  const toolContext = {} as never;

  const created = await tool.execute(
    {
      action: "create",
      title: "  Deploy check  ",
      prompt: "Check the deployment.",
      kind: "after",
      after_seconds: "30",
      session_id: "ses-ui",
    },
    toolContext,
  );
  const record = JSON.parse(created.content) as {
    id: string;
    title: string;
    sessionId: string;
    revision: number;
    nextRunAt: number;
  };
  assert.equal(record.title, "Deploy check");
  assert.equal(record.sessionId, "ses-ui");
  assert.equal(record.revision, 1);
  assert.equal(record.nextRunAt, BASE + 30_000);
  assert.equal((created as { summary?: string }).summary, 'Scheduled "Deploy check"');

  const listed = JSON.parse(
    (await tool.execute({ action: "list", status: "active" }, toolContext)).content,
  ) as Array<{ id: string }>;
  assert.equal(listed.length, 1);

  const viewed = JSON.parse(
    (await tool.execute({ action: "view", id: record.id }, toolContext)).content,
  ) as { id: string; prompt: string };
  assert.equal(viewed.prompt, "Check the deployment.");

  const updated = JSON.parse(
    (
      await tool.execute(
        {
          action: "update",
          id: record.id,
          title: "Deploy verified",
          expected_revision: 1,
        },
        toolContext,
      )
    ).content,
  ) as { title: string; revision: number };
  assert.equal(updated.title, "Deploy verified");
  assert.equal(updated.revision, 2);

  const paused = JSON.parse(
    (await tool.execute({ action: "pause", id: record.id }, toolContext)).content,
  ) as { status: string };
  assert.equal(paused.status, "paused");
  const resumed = JSON.parse(
    (await tool.execute({ action: "resume", id: record.id }, toolContext)).content,
  ) as { status: string };
  assert.equal(resumed.status, "active");

  const run = await tool.execute({ action: "run", id: record.id }, toolContext);
  assert.equal((run as { summary?: string }).summary, 'Delivered "Deploy verified"');
  assert.equal(delivered.length, 1);
  const history = JSON.parse(
    (await tool.execute({ action: "history", id: record.id, limit: 1 }, toolContext)).content,
  ) as ReminderDelivery[];
  assert.equal(history.length, 1);
  assert.equal(history[0].title, "Deploy verified");

  const deleted = JSON.parse(
    (await tool.execute({ action: "delete", id: record.id }, toolContext)).content,
  ) as { deleted: boolean };
  assert.equal(deleted.deleted, true);
  assert.match(
    (await tool.execute({ action: "delete", id: record.id }, toolContext)).content,
    /"deleted": false/,
  );
  assert.match(
    (await tool.execute({ action: "view", id: record.id }, toolContext)).content,
    /not found/,
  );

  await assert.rejects(
    () => tool.execute({ action: "explode" }, toolContext),
    /"action" must be one of/,
  );
  await assert.rejects(
    () => tool.execute({ action: "view" }, toolContext),
    /"id"/,
  );
  await assert.rejects(
    () =>
      tool.execute(
        { action: "create", title: "x", prompt: "y", kind: "nope" },
        toolContext,
      ),
    /"kind" must be one of/,
  );
  await assert.rejects(
    () => tool.execute({ action: "update", id: "anything" }, toolContext),
    /at least one changed field/,
  );
  await assert.rejects(
    () => tool.execute({ action: "list", status: "later" }, toolContext),
    /"status" must be one of/,
  );

  const cron = JSON.parse(
    (
      await tool.execute(
        {
          action: "create",
          title: "Cron",
          prompt: "Cron prompt.",
          kind: "cron",
          expression: "0 * * * *",
        },
        toolContext,
      )
    ).content,
  ) as { nextRunAt: number };
  assert.ok(cron.nextRunAt > time.now());
  assert.equal(new Date(cron.nextRunAt).getMinutes(), 0);
});
