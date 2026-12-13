import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { asSessionId, asTeamTaskId } from "../src/legion/kernel/brand.js";
import { JsonStorageService } from "../src/legion/storage/index.js";
import { SessionStore } from "../src/legion/session/index.js";
import {
  WorkspaceService,
  defaultWorkspaceTitle,
  fullyQualifiedWorkspacePath,
  realpathNormalize,
} from "../src/legion/workspace/index.js";
import {
  TEAM_ERROR_CODES,
  TeamError,
  TeamService,
  createTeamTool,
  requiredText,
  scopesOverlap,
  taskReady,
  writeScope,
  type TeamActor,
  type TeamTaskSnapshot,
} from "../src/legion/team/index.js";

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

function teamError(code: string) {
  return (error: unknown): boolean => error instanceof TeamError && error.code === code;
}

test("workspace paths canonicalize, default titles derive, and relative paths reject", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-workspace-paths-");
  const canonical = await fs.realpath(directory);

  assert.equal(fullyQualifiedWorkspacePath(canonical), true);
  assert.equal(fullyQualifiedWorkspacePath("relative/dir"), false);
  if (process.platform === "win32") {
    assert.equal(fullyQualifiedWorkspacePath("\\rooted"), false);
  }
  assert.equal(defaultWorkspaceTitle(canonical), path.basename(canonical));
  assert.equal(await realpathNormalize(directory), canonical);
  await assert.rejects(() => realpathNormalize("relative/dir"), /not fully qualified/);
  await assert.rejects(() => realpathNormalize(path.join(directory, "missing")));
});

test("workspace service registers, validates membership, reorders, and persists", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-workspace-home-");
  const otherDirectory = await tempDirectory(t, "ju6ix-workspace-other-");
  const sessionsDirectory = await tempDirectory(t, "ju6ix-workspace-sessions-");
  const storageDirectory = await tempDirectory(t, "ju6ix-workspace-storage-");
  const file = path.join(directory, "notes.txt");
  await fs.writeFile(file, "hello", "utf8");

  const storage = new JsonStorageService(new Context(), { directory: storageDirectory });
  const sessions = new SessionStore({ directory: sessionsDirectory });
  const service = new WorkspaceService(new Context(), { storage, sessions });
  const canonical = await fs.realpath(directory);

  const workspace = await service.create(directory);
  assert.equal(workspace.path, canonical);
  assert.equal(workspace.title, path.basename(canonical));
  assert.deepEqual(workspace.sessionIds, []);
  assert.ok((await service.defaultWorkspace())?.id === workspace.id);
  assert.equal(await service.status(workspace.id), "ok");

  await assert.rejects(() => service.create(directory), /already points at/);
  await assert.rejects(() => service.create("relative/path"), /not fully qualified/);
  await assert.rejects(() => service.create(file), /not a directory/);
  await assert.rejects(() => service.get("missing-workspace"), /was not found/);
  await assert.rejects(() => service.remove("missing-workspace"), /was not found/);

  const first = await sessions.create({ cwd: directory, title: "First" });
  const second = await sessions.create({ cwd: directory, title: "Second" });
  const third = await sessions.create({ cwd: directory, title: "Third" });
  const outside = await sessions.create({ cwd: otherDirectory, title: "Outside" });

  await assert.rejects(
    () => service.attachSession(workspace.id, outside.id),
    /not in workspace/,
  );

  await service.attachSession(workspace.id, first.id);
  await service.attachSession(workspace.id, second.id);
  const attached = await service.attachSession(workspace.id, third.id);
  assert.deepEqual(attached.sessionIds, [third.id, second.id, first.id]);
  assert.deepEqual(await service.attachSession(workspace.id, first.id), attached);

  const moved = await service.insertSessionBefore(workspace.id, first.id, third.id);
  assert.deepEqual(moved.sessionIds, [first.id, third.id, second.id]);
  const appended = await service.insertSessionBefore(workspace.id, first.id);
  assert.deepEqual(appended.sessionIds, [third.id, second.id, first.id]);
  const noop = await service.insertSessionBefore(workspace.id, first.id, first.id);
  assert.deepEqual(noop.sessionIds, appended.sessionIds);
  await assert.rejects(
    () => service.insertSessionBefore(workspace.id, first.id, outside.id),
    /not attached/,
  );
  await assert.rejects(
    () => service.insertSessionBefore(workspace.id, outside.id),
    /not attached/,
  );

  const headers = await service.sessionHeaders(workspace.id);
  assert.deepEqual(
    headers.map((header) => header.title),
    ["Third", "Second", "First"],
  );

  await service.setTitle(workspace.id, "Legion Project");
  await service.detachSession(workspace.id, second.id);
  await service.detachSession(workspace.id, second.id);

  const reopened = new WorkspaceService(new Context(), { storage, sessions });
  const persisted = await reopened.get(workspace.id);
  assert.equal(persisted.title, "Legion Project");
  assert.deepEqual(persisted.sessionIds, [third.id, first.id]);

  const removable = await reopened.create(otherDirectory, "Other");
  const missingDirectory = await tempDirectory(t, "ju6ix-workspace-gone-");
  const gone = await reopened.create(missingDirectory, "Gone");
  await fs.rm(missingDirectory, { recursive: true, force: true });
  assert.equal(await reopened.status(gone.id), "missing-dir");
  assert.equal(await reopened.status(removable.id), "ok");

  await reopened.remove(removable.id);
  await assert.rejects(() => reopened.get(removable.id), /was not found/);
});

test("team validation normalizes text and write scopes", () => {
  assert.equal(requiredText("  Write docs  ", "subject", 200), "Write docs");
  assert.throws(() => requiredText("   ", "subject", 200), /non-empty/);
  assert.throws(() => requiredText(42, "subject", 200), /must be a string/);
  assert.throws(() => requiredText("abcdef", "subject", 3), /exceeds 3 characters/);

  assert.equal(writeScope("src\\legion/"), "src/legion");
  assert.equal(writeScope("./docs"), "docs");
  assert.throws(() => writeScope("../escape"), /invalid workspace-relative/);
  assert.throws(() => writeScope("/absolute"), /invalid workspace-relative/);
  assert.throws(() => writeScope("C:\\absolute"), /invalid workspace-relative/);
  assert.throws(() => writeScope("a//b"), /invalid workspace-relative/);
  assert.throws(() => writeScope(""), /invalid workspace-relative/);

  assert.equal(scopesOverlap("src/a", "src/a/b"), true);
  assert.equal(scopesOverlap("src/a", "src/ab"), false);
});

test("team task board enforces transitions, dependencies, revisions, and ownership", async (t) => {
  const ctx = new Context();
  const service = new TeamService(ctx, { maxTasks: 5 });
  const teamId = "ses-team-root";
  const lead: TeamActor = { id: asSessionId(teamId), name: "lead", lead: true };
  const alice: TeamActor = { id: asSessionId("ses-alice"), name: "alice" };

  const request = {
    subject: "Design the API",
    description: "Sketch endpoints and shapes.",
  };

  await assert.rejects(
    () => service.create(teamId, request),
    teamError(TEAM_ERROR_CODES.disabled),
  );

  const events: unknown[] = [];
  ctx.on("team/task-updated", (event) => events.push(event));
  await service.enable(teamId);
  assert.equal(await service.isEnabled(teamId), true);
  await service.enable(teamId);

  const design = await service.create(teamId, {
    ...request,
    writeScopes: ["src/api"],
  });
  assert.equal(design.id, "task-1");
  assert.equal(design.revision, 1);
  assert.equal(design.status, "pending");
  assert.equal(design.ready, true);
  assert.deepEqual(design.writeScopes, ["src/api"]);

  const build = await service.create(teamId, {
    subject: "Build the client",
    description: "Consume the API.",
    blockedBy: [design.id],
    writeScopes: ["src/api/client"],
  });
  assert.equal(build.ready, false);

  const docs = await service.create(teamId, {
    subject: "Write docs",
    description: "Document the API.",
    writeScopes: ["src/api"],
  });
  assert.equal(docs.writeScopeWarnings.length, 0);

  await assert.rejects(
    () => service.create(teamId, { ...request, blockedBy: [asTeamTaskId("task-99")] }),
    teamError(TEAM_ERROR_CODES.taskNotFound),
  );
  await assert.rejects(
    () => service.create(teamId, { ...request, writeScopes: ["../escape"] }),
    teamError(TEAM_ERROR_CODES.invalidWriteScope),
  );

  await assert.rejects(
    () => service.update(teamId, { taskId: build.id, expectedRevision: 1, action: "claim" }, alice),
    teamError(TEAM_ERROR_CODES.blocked),
  );
  await assert.rejects(
    () => service.update(teamId, { taskId: design.id, expectedRevision: 2, action: "claim" }, alice),
    teamError(TEAM_ERROR_CODES.staleRevision),
  );

  const claimed = await service.update(
    teamId,
    { taskId: design.id, expectedRevision: 1, action: "claim" },
    alice,
  );
  assert.equal(claimed.status, "in_progress");
  assert.equal(claimed.ownerId, alice.id);
  assert.equal(claimed.ownerName, "alice");
  assert.equal(claimed.revision, 2);
  assert.equal(events.length, 1);

  await assert.rejects(
    () => service.update(teamId, { taskId: design.id, expectedRevision: 2, action: "claim" }, lead),
    teamError(TEAM_ERROR_CODES.alreadyClaimed),
  );
  await assert.rejects(
    () =>
      service.update(
        teamId,
        { taskId: design.id, expectedRevision: 2, action: "complete" },
        { id: asSessionId("ses-mallory") },
      ),
    teamError(TEAM_ERROR_CODES.unauthorized),
  );
  await assert.rejects(
    () => service.update(teamId, { taskId: docs.id, expectedRevision: 1, action: "complete" }, lead),
    teamError(TEAM_ERROR_CODES.invalidTransition),
  );

  const edited = await service.update(
    teamId,
    { taskId: design.id, expectedRevision: 2, action: "edit", subject: "Design the API v2" },
    alice,
  );
  assert.equal(edited.subject, "Design the API v2");
  assert.equal(edited.revision, 3);
  const listed = await service.list(teamId);
  assert.deepEqual(
    listed.map((task) => task.id),
    ["task-1", "task-2", "task-3"],
  );
  assert.match(JSON.stringify(listed[2]), /write scopes overlap with task-1/);

  const completed = await service.update(
    teamId,
    { taskId: design.id, expectedRevision: 3, action: "complete" },
    alice,
  );
  assert.equal(completed.status, "completed");
  assert.equal((await service.get(teamId, build.id)).ready, true);

  const buildClaimed = await service.update(
    teamId,
    { taskId: build.id, expectedRevision: 1, action: "claim" },
    alice,
  );
  assert.equal(buildClaimed.status, "in_progress");
  const buildDone = await service.update(
    teamId,
    { taskId: build.id, expectedRevision: 2, action: "complete" },
    alice,
  );
  assert.equal(buildDone.status, "completed");
  const reopened = await service.update(
    teamId,
    { taskId: build.id, expectedRevision: 3, action: "reopen" },
    alice,
  );
  assert.equal(reopened.status, "pending");
  assert.equal(reopened.ownerId, undefined);

  await assert.rejects(
    () =>
      service.update(
        teamId,
        { taskId: docs.id, expectedRevision: 1, action: "reassign", owner: alice.id },
        alice,
      ),
    teamError(TEAM_ERROR_CODES.leadRequired),
  );
  const reassigned = await service.update(
    teamId,
    { taskId: docs.id, expectedRevision: 1, action: "reassign", owner: alice.id, ownerName: "alice" },
    lead,
  );
  assert.equal(reassigned.status, "in_progress");
  assert.equal(reassigned.ownerId, alice.id);

  await assert.rejects(
    () =>
      service.update(
        teamId,
        { taskId: design.id, expectedRevision: 4, action: "delete" },
        lead,
      ),
    teamError(TEAM_ERROR_CODES.hasDependents),
  );
  const deleted = await service.update(
    teamId,
    { taskId: build.id, expectedRevision: 4, action: "delete" },
    lead,
  );
  assert.equal(deleted.status, "deleted");
  assert.equal((await service.list(teamId)).length, 2);
  const designDeleted = await service.update(
    teamId,
    { taskId: design.id, expectedRevision: 4, action: "delete" },
    alice,
  );
  assert.equal(designDeleted.status, "deleted");

  const dependent = await service.create(teamId, {
    subject: "Follow-up",
    description: "Depends on docs.",
    blockedBy: [docs.id],
  });
  await assert.rejects(
    () =>
      service.update(
        teamId,
        {
          taskId: docs.id,
          expectedRevision: 2,
          action: "set_dependencies",
          blockedBy: [dependent.id],
        },
        alice,
      ),
    teamError(TEAM_ERROR_CODES.dependencyCycle),
  );
  await assert.rejects(
    () =>
      service.update(
        teamId,
        {
          taskId: dependent.id,
          expectedRevision: 1,
          action: "set_dependencies",
          blockedBy: [docs.id, docs.id],
        },
        lead,
      ),
    teamError(TEAM_ERROR_CODES.invalidArgument),
  );
  await assert.rejects(
    () =>
      service.update(
        teamId,
        {
          taskId: dependent.id,
          expectedRevision: 1,
          action: "set_dependencies",
          blockedBy: [dependent.id],
        },
        lead,
      ),
    teamError(TEAM_ERROR_CODES.dependencyCycle),
  );
  await assert.rejects(
    () =>
      service.update(
        teamId,
        {
          taskId: dependent.id,
          expectedRevision: 1,
          action: "set_dependencies",
          blockedBy: [asTeamTaskId("task-404")],
        },
        lead,
      ),
    teamError(TEAM_ERROR_CODES.taskNotFound),
  );

  const unassigned = await service.update(
    teamId,
    { taskId: docs.id, expectedRevision: 2, action: "reassign" },
    lead,
  );
  assert.equal(unassigned.status, "pending");
  assert.equal(unassigned.ownerId, undefined);
  await assert.rejects(
    () => service.update(teamId, { taskId: dependent.id, expectedRevision: 1, action: "claim" }, alice),
    teamError(TEAM_ERROR_CODES.blocked),
  );
});

test("team task board caps tasks and persists boards across services", async (t) => {
  const storageDirectory = await tempDirectory(t, "ju6ix-team-storage-");
  const storage = new JsonStorageService(new Context(), { directory: storageDirectory });
  const teamId = "ses-persisted-team";
  const service = new TeamService(new Context(), { storage, maxTasks: 2 });
  await service.enable(teamId);
  const first = await service.create(teamId, { subject: "One", description: "First." });
  await service.create(teamId, { subject: "Two", description: "Second." });
  await assert.rejects(
    () => service.create(teamId, { subject: "Three", description: "Third." }),
    teamError(TEAM_ERROR_CODES.limit),
  );

  await service.update(
    teamId,
    { taskId: first.id, expectedRevision: 1, action: "claim" },
    { id: asSessionId("ses-owner"), name: "owner" },
  );

  const reopened = new TeamService(new Context(), { storage, maxTasks: 2 });
  assert.equal(await reopened.isEnabled(teamId), true);
  const tasks = await reopened.list(teamId);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].status, "in_progress");
  assert.equal(tasks[0].revision, 2);
  assert.equal(tasks[0].ownerName, "owner");

  const direct: TeamTaskSnapshot = {
    id: asTeamTaskId("task-x"),
    revision: 1,
    subject: "Direct",
    description: "Direct snapshot.",
    status: "pending",
    blockedBy: [],
    writeScopes: [],
  };
  assert.equal(
    taskReady(
      { enabled: true, nextTaskNumber: 9, tasks: [direct], members: [] },
      direct,
    ),
    true,
  );
});

test("team tool enables, creates, lists, and updates tasks for the calling session", async (t) => {
  const service = new TeamService(new Context());
  const teamId = "ses-tool-team";
  const tool = createTeamTool(service);
  const toolContext = { session: { id: teamId } } as never;

  const enabled = await tool.execute({ action: "enable" }, toolContext);
  assert.match(enabled.content, /enabled/);

  const created = await tool.execute(
    {
      action: "create",
      subject: "Wire the scheduler",
      description: "Connect jobs to the loop.",
      write_scopes: ["src/legion/jobs"],
    },
    toolContext,
  );
  assert.match(created.content, /task-1/);
  const task = JSON.parse(created.content);
  assert.equal(task.revision, 1);

  const claimed = await tool.execute(
    {
      action: "update",
      task_id: "task-1",
      expected_revision: 1,
      task_action: "claim",
    },
    toolContext,
  );
  const claimedTask = JSON.parse(claimed.content);
  assert.equal(claimedTask.status, "in_progress");
  assert.equal(claimedTask.ownerId, teamId);
  assert.equal(claimedTask.ownerName, "lead");

  const listed = await tool.execute({ action: "list" }, toolContext);
  assert.match(listed.content, /Wire the scheduler/);
  const fetched = await tool.execute({ action: "get", task_id: "task-1" }, toolContext);
  assert.match(fetched.content, /task-1/);

  await assert.rejects(
    () => tool.execute({ action: "update", task_id: "task-1", task_action: "claim" }, toolContext),
    /expected_revision/,
  );
  await assert.rejects(
    () =>
      tool.execute(
        { action: "update", task_id: "task-1", expected_revision: 2, task_action: "nope" },
        toolContext,
      ),
    /task_action/,
  );
  await assert.rejects(() => tool.execute({ action: "bogus" }, toolContext), /Unknown team action/);
});
