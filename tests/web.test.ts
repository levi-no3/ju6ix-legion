import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertFetchableUrl, isPrivateAddress, webFetchTool } from "../src/tools/web.js";
import { createSession } from "../src/sessions.js";
import { needsDestructiveConfirmation } from "../src/web/routes/session-routes.js";
import type { ToolContext } from "../src/types.js";

function context(allowLocalFetch: boolean): ToolContext {
  return {
    cwd: process.cwd(),
    session: createSession("ollama", "test", process.cwd()),
    signal: new AbortController().signal,
    allowLocalFetch,
  };
}

test("private addresses and non-standard ports are rejected by default", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "fe80::1"]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress("8.8.8.8"), false);
  assert.throws(() => assertFetchableUrl(new URL("http://127.0.0.1:8080/"), false), /blocked|Local|Port|non-standard/i);
  assert.throws(() => assertFetchableUrl(new URL("http://169.254.169.254/"), false), /blocked|Local|private/i);
  assert.throws(() => assertFetchableUrl(new URL("https://example.com:8443/"), false), /non-standard/i);
  assert.doesNotThrow(() => assertFetchableUrl(new URL("https://example.com/"), false));
  assert.doesNotThrow(() => assertFetchableUrl(new URL("http://127.0.0.1:8080/"), true));
});

test("webfetch refuses loopback by default and permits it only when opted in", async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("hello from local server");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${port}/`;

  await assert.rejects(
    () => webFetchTool.execute({ url }, context(false)),
    /blocked|Local|non-standard/i,
  );
  const allowed = await webFetchTool.execute({ url }, context(true));
  assert.match(allowed.content, /hello from local server/);
});

test("destructive web approvals require typed confirmation", () => {
  assert.equal(needsDestructiveConfirmation({ destructive: true }, "once", undefined), true);
  assert.equal(needsDestructiveConfirmation({ destructive: true }, "once", "yes"), false);
  assert.equal(needsDestructiveConfirmation({ destructive: true }, "deny", undefined), false);
  assert.equal(needsDestructiveConfirmation({ destructive: false }, "once", undefined), false);
});

test("settings offers the OpenRouter provider", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const html = await fs.readFile(path.join(root, "web", "index.html"), "utf8");
  assert.match(html, /<option value="openrouter">OpenRouter \(free models\)<\/option>/);
});

test("settings offers the local GPT-2 provider", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const html = await fs.readFile(path.join(root, "web", "index.html"), "utf8");
  assert.match(html, /<option value="gpt2">GPT-2 \(local\)<\/option>/);
  const source = await fs.readFile(path.join(root, "web", "app.js"), "utf8");
  assert.match(source, /provider === "gpt2"/);
});

test("settings exposes the entire PC access warning", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const html = await fs.readFile(path.join(root, "web", "index.html"), "utf8");
  assert.match(html, /<strong>Entire PC<\/strong>/);
  assert.match(
    html,
    /This gives the harness unrestricted access to your PC\. Use with caution\./,
  );
});

test("web client restores only sessions in the current workspace", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const source = await fs.readFile(path.join(root, "web", "app.js"), "utf8");
  assert.match(source, /function sameWorkspacePath/);
  assert.match(
    source,
    /session\.id === preferred && sameWorkspacePath\(session\.cwd, info\.cwd\)/,
  );
  assert.match(source, /state\.sessions\.find\(\(session\) => sameWorkspacePath\(session\.cwd, info\.cwd\)\)/);
});

test("web client blocks image attachments for text-only models", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const source = await fs.readFile(path.join(root, "web", "app.js"), "utf8");
  assert.match(source, /function currentModelSupportsImages/);
  assert.match(source, /currentModelSupportsImages\(\) === false/);
  assert.match(source, /accepts text only/);
  assert.match(source, /model-capability-tag">Text only/);
  const styles = await fs.readFile(path.join(root, "web", "styles.css"), "utf8");
  assert.match(styles, /\.model-capability-tag/);
});

test("web client renders typed confirmation for destructive approvals", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const source = await fs.readFile(path.join(root, "web", "app.js"), "utf8");
  assert.match(source, /destructive = Boolean\(block\.destructive\)/);
  assert.match(source, /data-approval-confirm/);
  assert.match(source, /confirmation: "yes"/);
  assert.match(source, /destructive: event\.destructive/);
  const styles = await fs.readFile(path.join(root, "web", "styles.css"), "utf8");
  assert.match(styles, /\.approval-confirm-input/);
});
