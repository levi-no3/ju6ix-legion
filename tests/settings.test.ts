import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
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

  const clear = await fetch(`${handle.url}api/settings`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-harness-token": token },
    body: JSON.stringify({ allowOutsideRoots: [] }),
  });
  assert.equal(clear.status, 200);
  const cleared = (await clear.json()) as { state: { allowOutsideRoots: string[] } };
  assert.deepEqual(cleared.state.allowOutsideRoots, []);
});
