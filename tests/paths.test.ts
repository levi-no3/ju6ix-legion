import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSession } from "../src/sessions.js";
import { readFileTool, writeFileTool } from "../src/tools/fs.js";
import { displayPath, isProtectedPath, resolveAccessPath } from "../src/tools/paths.js";

test("workspace paths reject escapes and allow explicit outside roots", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-root-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-outside-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });
  const outsideFile = path.join(outside, "secret.txt");
  await fs.writeFile(outsideFile, "outside", "utf8");

  await assert.rejects(
    () => resolveAccessPath(root, "..\\..\\..\\Windows\\win.ini"),
    /outside the allowed workspace boundary/,
  );
  await assert.rejects(
    () => resolveAccessPath(root, outsideFile),
    (error: Error) => {
      assert.match(error.message, /outside the allowed workspace boundary/);
      assert.match(error.message, /Settings > Allowed folders/);
      return true;
    },
  );

  const allowed = await resolveAccessPath(root, outsideFile, { allowOutsideRoots: [outside] });
  assert.equal(allowed.realPath, await fs.realpath(outsideFile));
  assert.equal(allowed.outsideWorkspace, true);
  assert.match(displayPath(root, outsideFile), /^\[outside\] /);

  const ctx = {
    cwd: root,
    session: createSession("ollama", "test", root),
    signal: new AbortController().signal,
  };
  await assert.rejects(
    () => readFileTool.execute({ path: path.relative(root, outsideFile) }, ctx),
    /outside the allowed workspace boundary/,
  );
});

test("entire PC access bypasses the workspace boundary but keeps credential guards", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-entire-root-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-entire-outside-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });
  const outsideFile = path.join(outside, "note.txt");
  await fs.writeFile(outsideFile, "outside", "utf8");

  const access = await resolveAccessPath(root, outsideFile, { allowEntirePc: true });
  assert.equal(access.realPath, await fs.realpath(outsideFile));
  assert.equal(access.outsideWorkspace, true);

  const secret = path.join(os.homedir(), ".ssh", "id_rsa");
  const guarded = await resolveAccessPath(root, secret, { allowEntirePc: true });
  assert.equal(guarded.protected, true);

  const ctx = {
    cwd: root,
    session: createSession("ollama", "test", root),
    signal: new AbortController().signal,
    allowEntirePc: true,
  };
  const result = await readFileTool.execute({ path: outsideFile }, ctx);
  assert.match(result.content, /outside/);
});

test("display paths canonicalize aliased workspace roots", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-display-"));
  const linkParent = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-display-link-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(linkParent, { recursive: true, force: true });
  });
  const alias = path.join(linkParent, "workspace");
  try {
    await fs.symlink(root, alias, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip("symlink creation is not permitted on this machine");
      return;
    }
    throw error;
  }
  const file = path.join(root, "nested", "a.txt");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "x", "utf8");

  assert.equal(displayPath(alias, file), "nested/a.txt");
  assert.equal(displayPath(alias, path.join(root, "nested", "new.txt")), "nested/new.txt");
  assert.match(displayPath(alias, path.join(linkParent, "elsewhere.txt")), /^\[outside\] /);
});

test("a workspace symlink cannot escape the boundary", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-link-root-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-link-outside-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });
  const link = path.join(root, "linked");
  try {
    await fs.symlink(outside, link, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip("symlink creation is not permitted on this machine");
      return;
    }
    throw error;
  }

  await assert.rejects(() => resolveAccessPath(root, link), /outside the allowed workspace boundary/);
});

test("credential paths are marked protected inside the workspace", async (t) => {
  assert.equal(isProtectedPath(path.join(os.homedir(), ".ssh", "id_rsa")), true);
  assert.equal(isProtectedPath(path.join(os.homedir(), ".aws", "credentials")), true);
  assert.equal(isProtectedPath(path.join(os.homedir(), "project", ".env")), true);
  assert.equal(isProtectedPath(path.join(os.homedir(), "project", "notes.txt")), false);

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-paths-approval-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(root, ".env"), "SECRET=1", "utf8");
  const ctx = {
    cwd: root,
    session: createSession("ollama", "test", root),
    signal: new AbortController().signal,
  };
  const readApproval = await readFileTool.approval?.({ path: ".env" }, ctx);
  assert.equal(readApproval?.required, true);
  assert.equal(readApproval?.force, true);
  const writeApproval = await writeFileTool.approval?.({ path: "notes.txt", content: "x" }, ctx);
  assert.equal(writeApproval?.required, true);
  assert.equal(writeApproval?.force, false);

  const homeApproval = await readFileTool.approval?.(
    { path: ".ssh/id_rsa" },
    {
      cwd: os.homedir(),
      session: createSession("ollama", "test", os.homedir()),
      signal: new AbortController().signal,
    },
  );
  assert.equal(homeApproval?.required, true);
  assert.equal(homeApproval?.force, true);
});
