import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { CompactionService, pruneToolResults, extractiveSummary } from "../src/legion/compaction/index.js";
import type { LlmMessage } from "../src/legion/llm/index.js";
import { SpillService } from "../src/legion/spill/index.js";
import { GuardService } from "../src/legion/guard/index.js";
import { GoalService, createGoalTool } from "../src/legion/goals/index.js";
import { JobService, cronMatches, nextCronRun } from "../src/legion/jobs/index.js";
import { SkillService, parseSkillFile, createSkillTool } from "../src/legion/skills/index.js";
import { SettingsService } from "../src/legion/settings/index.js";
import { JsonStorageService } from "../src/legion/storage/index.js";
import { InteractionService, createAskUserTool, createPresentTool } from "../src/legion/interaction/index.js";

function msg(role: LlmMessage["role"], text: string, id?: string): LlmMessage {
  return { id: id ?? `${role}-${Math.random()}` , role, content: [{ type: "text", text }] };
}

test("compaction keeps recent turns and summarizes older history", async () => {
  const service = new CompactionService(new Context(), { keepRecentTurns: 2, summarizer: (ms) => `SUMMARY(${ms.length})` });
  const messages: LlmMessage[] = [];
  for (let i = 0; i < 5; i++) {
    messages.push(msg("user", `question ${i}`, `u${i}`));
    messages.push(msg("assistant", `answer ${i}`, `a${i}`));
  }
  const result = await service.compact(messages);
  assert.equal(result.compacted, true);
  assert.equal(result.summary, "SUMMARY(6)");
  assert.equal(result.messages[0].role, "system");
  assert.match((result.messages[0].content[0] as { text: string }).text, /Compacted history/);
  assert.equal(result.messages.at(-1)?.id, "a4");
  const small = await service.compact([msg("user", "hi"), msg("assistant", "hello")]);
  assert.equal(small.compacted, false);
  assert.equal(service.shouldCompact(messages, 10), true);
  assert.equal(service.shouldCompact(messages, 1_000_000), false);
  const pruned = pruneToolResults([msg("tool", "x".repeat(5000), "t0"), msg("tool", "y".repeat(5000), "t1"), msg("tool", "z".repeat(5000), "t2")], { maxToolChars: 100, keepRecentToolResults: 1 });
  assert.match((pruned[0].content[0] as { text: string }).text, /pruned/);
  assert.equal((pruned[2].content[0] as { text: string }).text.length, 5000);
  assert.match(extractiveSummary(messages, 100), /question 0/);
});

test("spill writes large output to disk and keeps inline preview", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-spill-"));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const spill = new SpillService(new Context(), { directory, inlineLimit: 1000 });
  const small = await spill.spill("tiny");
  assert.equal(small.spilled, false);
  const big = await spill.spill("a".repeat(5000) + "END", "big-output");
  assert.equal(big.spilled, true);
  assert.ok(big.path);
  assert.match(big.text, /spilled 5003 chars/);
  assert.equal((await spill.read(big.path!)).endsWith("END"), true);
  assert.equal((await spill.readRange(big.path!, 0, 3)), "aaa");
  assert.equal((await spill.list()).length, 1);
  await spill.delete(big.path!);
  assert.equal((await spill.list()).length, 0);
});

test("guard blocks repeated identical calls and error streaks, enforces timeouts", async () => {
  const guard = new GuardService(new Context(), { maxIdenticalRepeats: 3, maxConsecutiveErrors: 2, defaultTimeoutMs: 50 });
  guard.record("s1", "read_file", { path: "a.txt" });
  guard.record("s1", "read_file", { path: "a.txt" });
  assert.equal(guard.check("s1", "read_file", { path: "a.txt" }).allowed, true);
  guard.record("s1", "read_file", { path: "a.txt" });
  const verdict = guard.check("s1", "read_file", { path: "a.txt" });
  assert.equal(verdict.allowed, false);
  assert.equal(verdict.kind, "block");
  guard.reset("s1");
  guard.record("s1", "bash", { command: "x" }, true);
  guard.record("s1", "bash", { command: "y" }, true);
  assert.equal(guard.check("s1", "bash", { command: "z" }).allowed, false);
  await assert.rejects(() => guard.withTimeout(new Promise((r) => setTimeout(r, 200)), 20), /timed out/);
  assert.equal(await guard.withTimeout(Promise.resolve(42), 1000), 42);
});

test("goals service and tool track progress", async () => {
  const service = new GoalService(new Context());
  const goal = service.create("sess-1", { title: "Ship v2", objective: "Release the new build" });
  assert.equal(goal.status, "active");
  service.update(goal.id, { progress: 40, note: "halfway" });
  assert.equal(service.get(goal.id)?.progress, 40);
  service.complete(goal.id);
  assert.equal(service.get(goal.id)?.status, "completed");
  assert.equal(service.get(goal.id)?.progress, 100);
  assert.equal(service.activeForSession("sess-1").length, 0);
  const tool = createGoalTool(service);
  const listed = await tool.execute({ action: "list" }, {} as never);
  assert.match(listed.content, /Ship v2/);
  await assert.rejects(() => tool.execute({ action: "create", title: "", objective: "x" }, {} as never), /title|objective/);
});

test("jobs run handlers, cron matching works, schedules fire", async () => {
  const service = new JobService(new Context());
  service.registerHandler("echo", async (_job, signal) => {
    if (signal.aborted) throw new Error("aborted");
    return "done";
  });
  const ran = await service.run("echo");
  assert.equal(ran.status, "completed");
  assert.equal(ran.result, "done");
  service.registerHandler("boom", async () => { throw new Error("kaboom"); });
  const failed = await service.run("boom");
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /kaboom/);
  assert.equal(cronMatches("0 9 * * 1", new Date(2024, 0, 1, 9, 0)), true); // Monday
  assert.equal(cronMatches("*/30 * * * *", new Date(2024, 0, 1, 9, 30)), true);
  assert.equal(cronMatches("0 9 * * 1", new Date(2024, 0, 1, 10, 0)), false);
  const next = nextCronRun("0 9 * * *", new Date(2024, 0, 1, 8, 0));
  assert.equal(next.getHours(), 9);
  let fired = 0;
  service.schedule({ name: "ticker", kind: "interval", intervalMs: 30, handler: async () => { fired++; } });
  const deadline = Date.now() + 2000;
  while (fired === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fired >= 1);
  service.dispose();
});

test("skills load frontmatter, save, and expose via tool", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-skills-"));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const parsed = parseSkillFile("---\nname: demo\ndescription: Demo skill\n---\n\n# Demo\nDo things.\n", "fallback");
  assert.equal(parsed.name, "demo");
  assert.equal(parsed.description, "Demo skill");
  assert.match(parsed.body, /Do things/);
  const service = new SkillService(new Context(), { directories: [directory] });
  await service.save("writer", "Helps write", "Write clearly.");
  const index = await service.load();
  assert.equal(index.skills.length, 1);
  const tool = createSkillTool(service);
  const listed = await tool.execute({ action: "list" }, { cwd: directory } as never);
  assert.match(listed.content, /writer/);
  const shown = await tool.execute({ action: "show", name: "writer" }, { cwd: directory } as never);
  assert.match(shown.content, /Write clearly/);
});

test("settings service merges, persists, and storage round-trips", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-settings-"));
  t.after(async () => { await fs.rm(base, { recursive: true, force: true }); });
  const settingsDir = path.join(base, "settings");
  const storageDir = path.join(base, "storage");
  const settings = new SettingsService(new Context(), { directory: settingsDir, defaults: { app: { theme: "dark", nested: { a: 1 } } } });
  await settings.load();
  assert.equal(settings.get("app", "theme"), "dark");
  await settings.merge("app", { nested: { b: 2 } });
  assert.equal(settings.get("app", "nested.a"), 1);
  assert.equal(settings.get("app", "nested.b"), 2);
  const reloaded = new SettingsService(new Context(), { directory: settingsDir });
  await reloaded.load();
  assert.equal(reloaded.get("app", "nested.b"), 2);
  await settings.set("app", "font.size", 14);
  assert.equal(settings.get("app", "font.size"), 14);
  await settings.delete("app", "font.size");
  assert.equal(settings.get("app", "font.size"), undefined);

  const storage = new JsonStorageService(new Context(), { directory: storageDir });
  await storage.write("profile", { name: "Ada", tags: ["a"] });
  assert.deepEqual(await storage.read("profile"), { name: "Ada", tags: ["a"] });
  const updated = await storage.update<{ count: number }>("counter", (cur) => ({ count: (cur?.count ?? 0) + 1 }));
  assert.equal(updated.count, 1);
  assert.deepEqual(await storage.keys(), ["counter", "profile"].sort());
  await storage.delete("profile");
  assert.equal(await storage.read("profile"), undefined);
});

test("interaction ask_user and present tools work through handlers", async () => {
  const service = new InteractionService(new Context());
  const ask = createAskUserTool(service);
  await assert.rejects(() => ask.execute({ questions: [{ question: "Color?" }] }, {} as never), /No user interaction handler/);
  service.setHandler(async (question) => (question === "Color?" ? "blue" : "yes"));
  const answered = await ask.execute({ questions: [{ question: "Color?", options: ["red", "blue"] }, { question: "Proceed?" }] }, {} as never);
  assert.match(answered.content, /A: blue/);
  assert.match(answered.content, /A: yes/);
  const present = createPresentTool(service);
  const shown = await present.execute({ title: "Report", path: "out/report.md" }, {} as never);
  assert.match(shown.content, /Report/);
  assert.equal(service.listDeliverables()[0].title, "Report");
});
