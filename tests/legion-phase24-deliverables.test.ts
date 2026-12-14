import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Context } from "../src/legion/kernel/index.js";
import { createDefaultPromptComposer } from "../src/legion/prompt/index.js";
import {
  DELIVERABLE_FILE_REFERENCES_SECTION_KEY,
  WorkspaceChangesError,
  WorkspaceChangesService,
  createDeliverableFileReferencesSection,
  parseWorkspaceDiffHunks,
  parseWorkspaceNumstat,
  workspaceDisplayPath,
  workspaceGitEnvironment,
  type WorkspaceGitResult,
  type WorkspaceGitRunner,
} from "../src/legion/deliverables/index.js";

const execFileAsync = promisify(execFile);

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, {
    cwd,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return result.stdout;
}

function ok(stdout: string): WorkspaceGitResult {
  return { stdout, stderr: "", exitCode: 0 };
}

function isChangesError(code: string) {
  return (error: unknown) =>
    error instanceof WorkspaceChangesError && error.code === code;
}

test("workspace parsing, display paths, and prompt guidance are exact", () => {
  const entries = parseWorkspaceNumstat(
    "3\t1\tsrc/a file.txt\0-\t-\tassets/logo.png\0",
  );
  assert.deepEqual(entries, [
    { path: "src/a file.txt", added: 3, deleted: 1, binary: false },
    { path: "assets/logo.png", added: 0, deleted: 0, binary: true },
  ]);
  assert.deepEqual(parseWorkspaceNumstat(""), []);
  assert.equal(
    workspaceDisplayPath("C:\\repo\\src", "C:\\repo", "src/a file.txt"),
    "a file.txt",
  );
  assert.equal(
    workspaceDisplayPath("C:\\repo\\src", "C:\\repo", "assets/logo.png"),
    "../assets/logo.png",
  );

  const hunks = parseWorkspaceDiffHunks(
    [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1,3 +1,4 @@",
      " one",
      "-two",
      "+TWO",
      " three",
      "+four",
      "\\ No newline at end of file",
      "@@ -9,0 +10,1 @@",
      "+later",
    ].join("\n"),
  );
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0], {
    oldStart: 1,
    oldLines: 3,
    newStart: 1,
    newLines: 4,
    lines: [" one", "-two", "+TWO", " three", "+four", "\\ No newline at end of file"],
  });
  assert.deepEqual(hunks[1], {
    oldStart: 9,
    oldLines: 0,
    newStart: 10,
    newLines: 1,
    lines: ["+later"],
  });

  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = "C:\\leak";
  try {
    const env = workspaceGitEnvironment({ GIT_INDEX_FILE: "C:\\private\\index" });
    assert.equal(env.GIT_DIR, undefined);
    assert.equal(env.GIT_INDEX_FILE, "C:\\private\\index");
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }

  const section = createDeliverableFileReferencesSection();
  assert.equal(section.key, DELIVERABLE_FILE_REFERENCES_SECTION_KEY);
  const composer = createDefaultPromptComposer();
  const dispose = composer.register(section);
  const rendered = composer.render({
    cwd: "C:\\work",
    provider: "test",
    model: "test",
    tools: [],
    approvalMode: "ask",
    allowDestructive: false,
    subagents: false,
  });
  assert.match(rendered, /link every mention of an existing file/);
  assert.match(rendered, /Use present to publish complete deliverables/);
  dispose();
  assert.equal(composer.keys().includes(DELIVERABLE_FILE_REFERENCES_SECTION_KEY), false);
});

test("workspace change service composes git commands and compares snapshots", async (t) => {
  const root = path.resolve(os.tmpdir(), "ju6ix-fake-repo");
  const cwd = path.join(root, "src");
  const trees = ["a", "b", "c", "d"].map((char) => char.repeat(40));
  let treeIndex = 0;
  const calls: Array<{
    args: readonly string[];
    cwd: string;
    env: NodeJS.ProcessEnv | undefined;
  }> = [];
  const indexParents: string[] = [];
  let diffText = [
    "diff --git a/src/a file.txt b/src/a file.txt",
    "--- a/src/a file.txt",
    "+++ b/src/a file.txt",
    "@@ -1,2 +1,2 @@",
    " one",
    "-two",
    "+TWO",
  ].join("\n");
  const runner: WorkspaceGitRunner = async (args, runCwd, options) => {
    calls.push({ args: [...args], cwd: runCwd, env: options?.env });
    switch (args[0]) {
      case "rev-parse":
        return ok(`${root}\n`);
      case "add": {
        const index = options?.env?.GIT_INDEX_FILE;
        assert.ok(index);
        indexParents.push(path.dirname(index));
        assert.equal(existsSync(path.dirname(index)), true);
        return ok("");
      }
      case "write-tree":
        return ok(`${trees[treeIndex++]}\n`);
      case "diff":
        if (args.includes("--numstat")) {
          return ok(
            "3\t1\tsrc/a file.txt\0-\t-\tassets/logo.png\0",
          );
        }
        return ok(diffText);
      case "cat-file": {
        const [tree, filePath] = String(args[2]).split(":");
        if (filePath === "old.txt") {
          return { stdout: "", stderr: "", exitCode: tree === trees[0] ? 0 : 1 };
        }
        return ok("");
      }
      default:
        throw new Error(`unexpected git command: ${args.join(" ")}`);
    }
  };

  const ctx = new Context();
  const events: unknown[] = [];
  ctx.on("deliverables/workspace-changes", (event) => events.push(event));
  const service = new WorkspaceChangesService(ctx, { runner, now: () => 1234 });

  const before = await service.snapshot(root);
  assert.deepEqual(before, {
    cwd: root,
    root,
    tree: trees[0],
    createdAt: 1234,
  });
  assert.ok(calls.some((call) => call.args[0] === "add"));
  const addCall = calls.find((call) => call.args[0] === "add");
  assert.deepEqual(addCall?.args, ["add", "-A", "--", "."]);

  const after = await service.snapshot(root);
  assert.equal(after.tree, trees[1]);
  for (const parent of indexParents) assert.equal(existsSync(parent), false);

  const summary = await service.compare(
    { ...before, cwd },
    { ...after, cwd },
  );
  assert.equal(summary.total, 2);
  assert.equal(summary.added, 3);
  assert.equal(summary.deleted, 1);
  assert.deepEqual(summary.files, [
    {
      path: "assets/logo.png",
      display: "../assets/logo.png",
      added: 0,
      deleted: 0,
      binary: true,
    },
    {
      path: "src/a file.txt",
      display: "a file.txt",
      added: 3,
      deleted: 1,
    },
  ]);
  assert.deepEqual(summary.snapshot, { before: trees[0], after: trees[1] });

  const file = await service.fileDiff(
    { ...before, cwd },
    { ...after, cwd },
    "src/a file.txt",
  );
  assert.equal(file.kind, "text");
  if (file.kind === "text") {
    assert.equal(file.display, "a file.txt");
    assert.equal(file.before, true);
    assert.equal(file.after, true);
    assert.equal(file.hunks.length, 1);
    assert.deepEqual(file.hunks[0].lines, [" one", "-two", "+TWO"]);
  }

  const removed = await service.fileDiff(
    { ...before, cwd },
    { ...after, cwd },
    "old.txt",
  );
  assert.equal(removed.kind, "text");
  if (removed.kind === "text") {
    assert.equal(removed.before, true);
    assert.equal(removed.after, false);
  }

  diffText = "Binary files a/assets/logo.png and b/assets/logo.png differ";
  const binary = await service.fileDiff(
    { ...before, cwd },
    { ...after, cwd },
    "assets/logo.png",
  );
  assert.deepEqual(binary, {
    kind: "binary",
    path: "assets/logo.png",
    display: "../assets/logo.png",
  });

  const changed = await service.changesSince({ ...before, cwd }, cwd);
  assert.equal(changed.after.tree, trees[2]);
  assert.equal(changed.summary.snapshot.before, trees[0]);
  assert.equal(changed.summary.snapshot.after, trees[2]);
  assert.equal(events.length, 1);

  await assert.rejects(
    () =>
      service.compare(
        { ...before, root },
        { ...after, root: path.resolve(os.tmpdir(), "different-repo") },
      ),
    isChangesError("CHANGES_SNAPSHOT_MISMATCH"),
  );

  const bounded = new WorkspaceChangesService(new Context(), {
    runner,
    maxPatchBytes: 8,
  });
  const patch = await bounded.patch(
    { ...before, cwd },
    { ...after, cwd },
    "src/a file.txt",
  );
  assert.ok(patch.endsWith("... [diff truncated]"));
  assert.ok(patch.length <= 8 + "\n... [diff truncated]".length);
});

test("real git snapshots capture edits, additions, deletions, and binaries", async (t) => {
  const repo = await tempDirectory(t, "ju6ix-changes-");
  try {
    await git(repo, "--version");
  } catch {
    t.skip("git is not installed");
    return;
  }
  await git(repo, "init", "-q");
  await git(repo, "config", "user.email", "test@example.com");
  await git(repo, "config", "user.name", "Test");
  await git(repo, "config", "commit.gpgsign", "false");
  await fs.mkdir(path.join(repo, "src"), { recursive: true });
  await fs.writeFile(path.join(repo, "src", "a.txt"), "one\ntwo\nthree\n");
  await fs.writeFile(path.join(repo, "old.txt"), "remove me\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "initial");

  const ctx = new Context();
  const service = new WorkspaceChangesService(ctx, { now: () => 42 });
  const before = await service.snapshot(repo);
  assert.equal(before.cwd, await fs.realpath(repo));
  assert.equal(before.createdAt, 42);
  assert.match(before.tree, /^[0-9a-f]{40,64}$/);

  assert.equal(
    await git(repo, "status", "--porcelain"),
    "",
    "snapshot must not change the real index or working tree",
  );

  await fs.writeFile(path.join(repo, "src", "a.txt"), "one\nTWO\nthree\nfour\n");
  await fs.writeFile(path.join(repo, "src", "new.txt"), "hello\n");
  await fs.rm(path.join(repo, "old.txt"));
  const after = await service.snapshot(repo);
  assert.notEqual(after.tree, before.tree);

  const summary = await service.compare(before, after);
  assert.equal(summary.total, 3);
  assert.equal(summary.added, 3);
  assert.equal(summary.deleted, 2);
  assert.deepEqual(
    summary.files.map((file) => file.display),
    ["old.txt", "src/a.txt", "src/new.txt"],
  );
  const a = summary.files.find((file) => file.display === "src/a.txt");
  assert.deepEqual(a, {
    path: "src/a.txt",
    display: "src/a.txt",
    added: 2,
    deleted: 1,
  });

  const diff = await service.fileDiff(before, after, "src/a.txt");
  assert.equal(diff.kind, "text");
  if (diff.kind === "text") {
    assert.equal(diff.before, true);
    assert.equal(diff.after, true);
    assert.equal(diff.hunks.length, 1);
    assert.equal(diff.hunks[0].oldStart, 1);
    assert.equal(diff.hunks[0].oldLines, 3);
    assert.equal(diff.hunks[0].newLines, 4);
    assert.deepEqual(diff.hunks[0].lines, [
      " one",
      "-two",
      "+TWO",
      " three",
      "+four",
    ]);
  }

  const added = await service.fileDiff(before, after, "src/new.txt");
  assert.equal(added.kind, "text");
  if (added.kind === "text") {
    assert.equal(added.before, false);
    assert.equal(added.after, true);
    assert.deepEqual(added.hunks[0].lines, ["+hello"]);
  }

  const removed = await service.fileDiff(before, after, "old.txt");
  assert.equal(removed.kind, "text");
  if (removed.kind === "text") {
    assert.equal(removed.before, true);
    assert.equal(removed.after, false);
    assert.equal(removed.hunks[0].lines.includes("-remove me"), true);
  }

  const patch = await service.patch(before, after);
  assert.match(patch, /\+hello/);
  assert.match(patch, /-remove me/);
  assert.match(patch, /\+TWO/);

  const bounded = new WorkspaceChangesService(new Context(), { maxPatchBytes: 40 });
  const truncated = await bounded.patch(before, after);
  assert.match(truncated, /\[diff truncated\]$/);

  const changed = await service.changesSince(before, repo);
  assert.equal(changed.summary.total, 3);
  assert.equal(changed.after.tree, after.tree);

  const capped = new WorkspaceChangesService(new Context(), { maxFiles: 2 });
  const cappedSummary = await capped.compare(before, after);
  assert.equal(cappedSummary.files.length, 2);
  assert.equal(cappedSummary.total, 3);

  const binaryBefore = await service.snapshot(repo);
  await fs.writeFile(
    path.join(repo, "logo.bin"),
    Buffer.from([0, 1, 2, 3, 4]),
  );
  const binaryAfter = await service.snapshot(repo);
  const binarySummary = await service.compare(binaryBefore, binaryAfter);
  const binaryFile = binarySummary.files.find((file) => file.path === "logo.bin");
  assert.equal(binaryFile?.binary, true);
  assert.equal(binaryFile?.added, 0);
  assert.equal(binaryFile?.deleted, 0);
  const binaryDiff = await service.fileDiff(
    binaryBefore,
    binaryAfter,
    "logo.bin",
  );
  assert.equal(binaryDiff.kind, "binary");

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => service.snapshot(repo, controller.signal),
    isChangesError("CHANGES_ABORTED"),
  );
});

test("snapshots canonicalize aliased repository paths", async (t) => {
  const repo = await tempDirectory(t, "ju6ix-changes-alias-");
  try {
    await git(repo, "--version");
  } catch {
    t.skip("git is not installed");
    return;
  }
  await git(repo, "init", "-q");
  await fs.writeFile(path.join(repo, "a.txt"), "one\n");

  const linkParent = await tempDirectory(t, "ju6ix-changes-alias-link-");
  const alias = path.join(linkParent, "repo");
  try {
    await fs.symlink(repo, alias, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip("symlink creation is not permitted on this machine");
      return;
    }
    throw error;
  }

  const service = new WorkspaceChangesService(new Context());
  const snapshot = await service.snapshot(alias);
  const canonical = await fs.realpath(repo);
  assert.equal(snapshot.cwd, canonical);
  assert.equal(snapshot.root, canonical);
});

test("non-repositories and runner failures surface stable errors", async (t) => {
  const plain = await tempDirectory(t, "ju6ix-not-a-repo-");
  let gitAvailable = true;
  try {
    await git(plain, "--version");
  } catch {
    gitAvailable = false;
  }
  if (gitAvailable) {
    const service = new WorkspaceChangesService(new Context());
    await assert.rejects(
      () => service.snapshot(plain),
      isChangesError("CHANGES_NOT_A_REPOSITORY"),
    );
  }

  const failing: WorkspaceGitRunner = async () => ({
    stdout: "",
    stderr: "boom",
    exitCode: 1,
  });
  const service = new WorkspaceChangesService(new Context(), { runner: failing });
  await assert.rejects(
    () => service.snapshot(plain),
    isChangesError("CHANGES_NOT_A_REPOSITORY"),
  );

  const root = path.resolve(os.tmpdir(), "ju6ix-failure-repo");
  const tree = "e".repeat(40);
  const broken: WorkspaceGitRunner = async (args) => {
    if (args[0] === "rev-parse") return ok(`${root}\n`);
    if (args[0] === "add") return { stdout: "", stderr: "denied", exitCode: 128 };
    return ok("");
  };
  const brokenService = new WorkspaceChangesService(new Context(), {
    runner: broken,
  });
  await assert.rejects(
    () => brokenService.snapshot(root),
    isChangesError("CHANGES_GIT_FAILED"),
  );

  const noTree: WorkspaceGitRunner = async (args) => {
    if (args[0] === "rev-parse") return ok(`${root}\n`);
    if (args[0] === "add") return ok("");
    return ok("not-a-tree\n");
  };
  const noTreeService = new WorkspaceChangesService(new Context(), {
    runner: noTree,
  });
  await assert.rejects(
    () => noTreeService.snapshot(root),
    isChangesError("CHANGES_GIT_FAILED"),
  );

  assert.throws(
    () => new WorkspaceChangesService(new Context(), { maxFiles: 0 }),
    /maxFiles/,
  );
  assert.throws(
    () => new WorkspaceChangesService(new Context(), { maxPatchBytes: 0 }),
    /maxPatchBytes/,
  );
});
