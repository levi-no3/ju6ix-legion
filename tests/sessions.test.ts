import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createSession, loadSession, saveSession, spillToolOutput, toolOutputDir } from "../src/sessions.js";
import { readFileTool } from "../src/tools/fs.js";

test("session saves stay valid under concurrent reads and writes", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-sessions-"));
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const session = createSession("openai", "test-model", process.cwd());
  session.messages.push({ role: "user", content: "initial" });
  await saveSession(session);

  let writing = true;
  let reads = 0;
  let readErrors = 0;
  const writer = (async () => {
    for (let index = 0; index < 40; index++) {
      session.messages.push({ role: "user", content: `message ${index} ${"x".repeat(2_000)}` });
      await saveSession(session);
    }
    writing = false;
  })();
  const reader = (async () => {
    while (writing) {
      try {
        await loadSession(session.id);
        reads++;
      } catch {
        readErrors++;
      }
      await delay(1);
    }
  })();
  await Promise.all([writer, reader]);

  assert.ok(reads > 0, "expected at least one concurrent read");
  assert.equal(readErrors, 0, "concurrent reads must never observe a partial session");

  const concurrent = [];
  for (let index = 0; index < 20; index++) {
    session.messages.push({ role: "user", content: `queued ${index}` });
    concurrent.push(saveSession(session));
  }
  await Promise.all(concurrent);

  const loaded = await loadSession(session.id);
  assert.equal(loaded.messages.at(-1)?.content, "queued 19");
  const files = await readdir(path.join(home, "sessions"));
  assert.equal(files.some((name) => name.endsWith(".tmp")), false, "temporary files must be cleaned up");
});

test("large tool output spills to a recoverable file", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-spill-"));
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });
  const session = createSession("openai", "test-model", process.cwd());
  const text = "start\\n" + "x".repeat(50_000) + "\\nend";
  const stored = await spillToolOutput(session, "call_1", text);
  assert.ok(stored.spillPath);
  assert.match(stored.content, /Full output:/);
  assert.equal(await readFile(stored.spillPath!, "utf8"), text);
  const ctx = {
    cwd: process.cwd(),
    session,
    signal: new AbortController().signal,
    allowOutsideRoots: [toolOutputDir(session.id)],
  };
  const recovered = await readFileTool.execute({ path: stored.spillPath!, limit: 1 }, ctx);
  assert.match(recovered.content, /end/);
});
