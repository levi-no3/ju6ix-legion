import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isProviderName,
  loadConfig,
  MAX_ALLOWED_ROOTS,
  normalizeModelList,
  normalizeRootList,
  resolveApiKey,
} from "../src/config.js";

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

test("entire PC access defaults off and can be enabled in config", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-config-entire-pc-"));
  const previousHome = process.env.JU6IX_HOME;
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.JU6IX_HOME;
    else process.env.JU6IX_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  await writeFile(path.join(home, "config.json"), JSON.stringify({ provider: "openai" }), "utf8");
  let loaded = await loadConfig();
  assert.equal(loaded.config.allowEntirePc, false);

  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({ provider: "openai", allowEntirePc: true }),
    "utf8",
  );
  loaded = await loadConfig();
  assert.equal(loaded.config.allowEntirePc, true);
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

test("OpenRouter ships a free-model roster and resolves its environment key", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-config-openrouter-"));
  const previousHome = process.env.JU6IX_HOME;
  const previousKey = process.env.OPENROUTER_API_KEY;
  process.env.JU6IX_HOME = home;
  delete process.env.OPENROUTER_API_KEY;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.JU6IX_HOME;
    else process.env.JU6IX_HOME = previousHome;
    if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousKey;
    await rm(home, { recursive: true, force: true });
  });

  const loaded = await loadConfig();
  const profile = loaded.config.providers.openrouter;
  assert.equal(profile.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(profile.model, "openrouter/free");
  assert.ok(profile.models.includes("openrouter/free"));
  assert.ok(profile.models.includes("nvidia/nemotron-3.5-lightning:free"));
  assert.equal(profile.contextWindow, 200000);
  assert.equal(isProviderName("openrouter"), true);

  process.env.OPENROUTER_API_KEY = "test-openrouter-key";
  assert.equal(resolveApiKey("openrouter", profile), "test-openrouter-key");
});

test("GPT-2 ships as a local provider with a 2048-token profile window", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "ju6ix-config-gpt2-"));
  const previousHome = process.env.JU6IX_HOME;
  process.env.JU6IX_HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.JU6IX_HOME;
    else process.env.JU6IX_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });

  const loaded = await loadConfig();
  const profile = loaded.config.providers.gpt2;
  assert.equal(profile.model, "gpt2");
  assert.deepEqual(profile.models, ["gpt2"]);
  assert.equal(profile.contextWindow, 2048);
  assert.equal(isProviderName("gpt2"), true);
  assert.equal(resolveApiKey("gpt2", profile), "");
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
