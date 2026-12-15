import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { configFile } from "../src/config.js";
import { startWebServer, type WebServerHandle } from "../src/server.js";
import { resolveAccessPath } from "../src/tools/paths.js";

test("settings API persists allowed folders and clears them", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-settings-home-"));
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-settings-workspace-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-settings-outside-"));
  const previousHome = process.env.JU6IX_HOME;
  process.env.JU6IX_HOME = home;
  let handle: WebServerHandle | null = null;

  t.after(async () => {
    if (handle?.reused === false) await handle.close();
    if (previousHome === undefined) delete process.env.JU6IX_HOME;
    else process.env.JU6IX_HOME = previousHome;
    await Promise.all(
      [home, workspace, outside].map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  await fs.writeFile(
    configFile(),
    JSON.stringify({
      provider: "openai",
      providers: {
        openai: {
          baseUrl: "https://example.test/v1",
          apiKey: "test-key",
          model: "test-model",
          models: ["test-model"],
          contextWindow: 8192,
        },
      },
      allowOutsideRoots: [],
    }),
    "utf8",
  );

  handle = await startWebServer({ port: 4499, open: false, cwd: workspace });
  assert.equal(handle.reused, false, "expected a dedicated test server");

  const html = await (await fetch(handle.url)).text();
  const token = html.match(/name="harness-token" content="([^"]+)"/)?.[1];
  assert.ok(token, "index.html should expose the session token");

  const update = await fetch(`${handle.url}api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-harness-token": token },
    body: JSON.stringify({ allowOutsideRoots: [` ${outside} `, outside, ""] }),
  });
  assert.equal(update.status, 200);
  const payload = (await update.json()) as { state: { allowOutsideRoots: string[] } };
  assert.deepEqual(payload.state.allowOutsideRoots, [outside]);

  const saved = JSON.parse(await fs.readFile(configFile(), "utf8")) as { allowOutsideRoots: string[] };
  assert.deepEqual(saved.allowOutsideRoots, [outside]);

  const access = await resolveAccessPath(workspace, path.join(outside, "note.txt"), {
    allowOutsideRoots: payload.state.allowOutsideRoots,
  });
  assert.equal(access.outsideWorkspace, true);

  const entirePc = await fetch(`${handle.url}api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-harness-token": token },
    body: JSON.stringify({ allowEntirePc: true }),
  });
  assert.equal(entirePc.status, 200);
  const entirePcPayload = (await entirePc.json()) as {
    state: { allowEntirePc: boolean; allowOutsideRoots: string[] };
  };
  assert.equal(entirePcPayload.state.allowEntirePc, true);
  const savedEntirePc = JSON.parse(await fs.readFile(configFile(), "utf8")) as {
    allowEntirePc: boolean;
  };
  assert.equal(savedEntirePc.allowEntirePc, true);
  const unrestricted = await resolveAccessPath(workspace, path.join(outside, "note.txt"), {
    allowEntirePc: entirePcPayload.state.allowEntirePc,
  });
  assert.equal(unrestricted.outsideWorkspace, true);

  const clear = await fetch(`${handle.url}api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-harness-token": token },
    body: JSON.stringify({ allowOutsideRoots: [], allowEntirePc: false }),
  });
  assert.equal(clear.status, 200);
  const cleared = (await clear.json()) as {
    state: { allowOutsideRoots: string[]; allowEntirePc: boolean };
  };
  assert.deepEqual(cleared.state.allowOutsideRoots, []);
  assert.equal(cleared.state.allowEntirePc, false);

  const workspaceUpdate = await fetch(`${handle.url}api/workspace`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-harness-token": token },
    body: JSON.stringify({ path: outside }),
  });
  assert.equal(workspaceUpdate.status, 200);
  const workspacePayload = (await workspaceUpdate.json()) as { cwd: string };
  assert.equal(workspacePayload.cwd, outside);
  const savedWorkspace = (await fs.readFile(path.join(home, "workspace.txt"), "utf8")).trim();
  assert.equal(savedWorkspace, outside);
});

test("image messages are rejected before a text-only session is mutated", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-image-home-"));
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-image-workspace-"));
  const previousHome = process.env.JU6IX_HOME;
  process.env.JU6IX_HOME = home;
  let handle: WebServerHandle | null = null;
  let chatCalls = 0;

  const upstream = http.createServer((request, response) => {
    if (request.url?.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ data: [{ id: "text-only", input_modalities: ["text"] }] }),
      );
      return;
    }
    chatCalls++;
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "chat should not be called" }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  const upstreamPort = typeof address === "object" && address ? address.port : 0;

  t.after(async () => {
    if (handle?.reused === false) await handle.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    if (previousHome === undefined) delete process.env.JU6IX_HOME;
    else process.env.JU6IX_HOME = previousHome;
    await Promise.all(
      [home, workspace].map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  await fs.writeFile(
    configFile(),
    JSON.stringify({
      provider: "openai",
      providers: {
        openai: {
          baseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
          apiKey: "test-key",
          model: "text-only",
          models: ["text-only"],
          contextWindow: 8192,
        },
      },
      allowOutsideRoots: [],
    }),
    "utf8",
  );

  handle = await startWebServer({ port: 4517, open: false, cwd: workspace });
  assert.equal(handle.reused, false, "expected a dedicated test server");

  const html = await (await fetch(handle.url)).text();
  const token = html.match(/name="harness-token" content="([^"]+)"/)?.[1];
  assert.ok(token, "index.html should expose the session token");
  const headers = { "content-type": "application/json", "x-harness-token": token };

  const created = await fetch(`${handle.url}api/sessions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ cwd: workspace }),
  });
  assert.equal(created.status, 201);
  const { session } = (await created.json()) as { session: { id: string } };

  const sent = await fetch(
    `${handle.url}api/sessions/${encodeURIComponent(session.id)}/messages`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "look",
        images: [{ mimeType: "image/png", data: "iVBORw0KGgo=", name: "shot.png" }],
      }),
    },
  );
  assert.equal(sent.status, 400);
  const error = (await sent.json()) as { error: string };
  assert.match(error.error, /does not accept image input/);
  assert.equal(chatCalls, 0, "text-only rejection should happen before the provider call");

  const loaded = await fetch(`${handle.url}api/sessions/${encodeURIComponent(session.id)}`, {
    headers: { "x-harness-token": token },
  });
  assert.equal(loaded.status, 200);
  const payload = (await loaded.json()) as { session: { messages: unknown[] } };
  assert.equal(payload.session.messages.length, 0, "rejected image must not poison the session");
});
