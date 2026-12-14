import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig, MAX_ALLOWED_ROOTS, normalizeModelList, normalizeRootList } from "../src/config.js";

test("provider model lists migrate and preserve the selected model", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-config-"));
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const base = {
    provider: "openai",
    temperature: 0.2,
    maxTokens: 2048,
    maxSteps: 40,
    effort: "medium",
    autoApprove: false,
    allowOutsideRoots: [],
  };
  const profile = {
    baseUrl: "https://example.test/v1",
    model: "model-a",
    apiKey: "",
    contextWindow: 128000,
  };

  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({ ...base, providers: { openai: profile } }),
    "utf8",
  );
  let loaded = await loadConfig();
  assert.deepEqual(loaded.config.providers.openai.models, ["model-a"]);
  assert.equal(loaded.config.providers.openai.model, "model-a");

  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      ...base,
      providers: { openai: { ...profile, model: "model-b", models: ["model-a", "model-b", "model-a"] } },
    }),
    "utf8",
  );
  loaded = await loadConfig();
  assert.deepEqual(loaded.config.providers.openai.models, ["model-b", "model-a"]);
  assert.equal(loaded.config.providers.openai.model, "model-b");
});

test("legacy autoApprove=true migrates to yolo with a warning", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-config-legacy-"));
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    await rm(home, { recursive: true, force: true });
  });
  await writeFile(path.join(home, "config.json"), JSON.stringify({ autoApprove: true }), "utf8");

  const loaded = await loadConfig();
  assert.equal(loaded.config.approval.mode, "yolo");
  assert.equal(loaded.warnings.length, 1);
  assert.match(loaded.warnings[0], /autoApprove/);
});

test("model lists are trimmed, deduplicated, and bounded", () => {
  assert.deepEqual(normalizeModelList([" a ", "a", "", "b", "  "], "fallback"), ["fallback", "a", "b"]);
  assert.deepEqual(normalizeModelList("not-an-array", "fallback"), ["fallback"]);
  assert.deepEqual(normalizeModelList(["x".repeat(201), "ok"]), ["ok"]);
  assert.equal(normalizeModelList(Array.from({ length: 80 }, (_, index) => `m${index}`)).length, 64);
});

test("allowed folder lists are trimmed, deduplicated, and bounded", () => {
  assert.deepEqual(normalizeRootList([" C:\\one ", "C:\\one", "", 4, "C:\\two"]), ["C:\\one", "C:\\two"]);
  assert.deepEqual(normalizeRootList("not-an-array"), []);
  assert.equal(
    normalizeRootList(Array.from({ length: MAX_ALLOWED_ROOTS + 5 }, (_, index) => `C:\\folder-${index}`)).length,
    MAX_ALLOWED_ROOTS,
  );
});
