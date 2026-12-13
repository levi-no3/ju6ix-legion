import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { asSessionId } from "../src/legion/kernel/brand.js";
import { Session, SessionStore } from "../src/legion/session/index.js";
import { InteractionService } from "../src/legion/interaction/index.js";
import {
  PlanModeError,
  PlanModeService,
  createExitPlanModeTool,
  foldPlanMode,
  planTitle,
} from "../src/legion/plan/index.js";

async function tempDirectory(t: TestContext, prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test("plan mode folds events and persists mode changes through the session store", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-plan-store-");
  const ctx = new Context();
  const store = new SessionStore({ directory });
  const session = await store.create({ title: "Plan mode" });
  const service = new PlanModeService(ctx, { sessions: store });
  const changes: unknown[] = [];
  ctx.on("plan/changed", (event) => changes.push(event));

  assert.deepEqual(foldPlanMode([]), { active: false, entered: false });
  assert.deepEqual(
    foldPlanMode([
      { seq: 0, time: 0, type: "other", data: {} },
      { seq: 1, time: 0, type: "plan/mode", data: { active: true } },
      { seq: 2, time: 0, type: "plan/mode", data: { active: false } },
      { seq: 3, time: 0, type: "plan/mode", data: { active: "yes" } },
    ]),
    { active: false, entered: true },
  );

  assert.deepEqual(service.status(session), { active: false, entered: false });
  assert.equal(service.active(session), false);
  assert.equal(service.renderGuidance(session), "");

  assert.deepEqual(await service.enter(session), { active: true, entered: true });
  assert.equal(service.active(session), true);
  assert.match(service.renderGuidance(session), /## Plan mode/);
  const afterEnter = session.log.all().length;
  assert.deepEqual(await service.enter(session), { active: true, entered: true });
  assert.equal(session.log.all().length, afterEnter);

  assert.deepEqual(await service.exit(session), { active: false, entered: true });
  await service.exit(session);
  assert.equal(
    session.log.all().filter((event) => event.type === "plan/mode").length,
    2,
  );
  assert.deepEqual(changes, [
    { sessionId: session.id, active: true },
    { sessionId: session.id, active: false },
  ]);

  await service.enter(session);
  await store.flush();
  const reopened = new SessionStore({ directory });
  const loaded = await reopened.load(session.id);
  const loadedService = new PlanModeService(new Context(), { sessions: reopened });
  assert.deepEqual(loadedService.status(loaded), { active: true, entered: true });

  const direct = new Session({
    header: { version: 1, id: asSessionId("ses-direct-plan"), createdAt: 1 },
  });
  const custom = new PlanModeService(new Context(), { section: "Do not edit files." });
  await custom.enter(direct);
  assert.match(custom.renderGuidance(direct), /Do not edit files/);
  assert.throws(
    () => new PlanModeService(new Context(), { section: "   " }),
    /non-empty string/,
  );
  assert.equal(planTitle("# Title\n\nbody"), "Title");
  assert.equal(planTitle("no heading"), undefined);
});

test("exit_plan_mode requires an active plan and human approval", async (t) => {
  const directory = await tempDirectory(t, "ju6ix-plan-tool-");
  const ctx = new Context();
  const store = new SessionStore({ directory });
  const session = await store.create({ title: "Plan review" });
  const interaction = new InteractionService(ctx);
  const service = new PlanModeService(ctx, { sessions: store });
  const tool = createExitPlanModeTool(service, interaction);
  const toolContext = { session } as never;

  await assert.rejects(
    () => tool.execute({ plan: "# Not active" }, toolContext),
    (error: unknown) => error instanceof PlanModeError && error.code === "PLAN_NOT_ACTIVE",
  );

  await service.enter(session);
  await assert.rejects(
    () => tool.execute({ plan: "# No handler" }, toolContext),
    (error: unknown) => error instanceof PlanModeError && error.code === "PLAN_NO_INTERACTION",
  );
  assert.equal(service.active(session), true);
  await assert.rejects(() => tool.execute({}, toolContext), /"plan"/);

  const questions: string[] = [];
  const optionsSeen: Array<string[] | undefined> = [];
  interaction.setHandler(async (question, options) => {
    questions.push(question);
    optionsSeen.push(options);
    return "approve";
  });
  const approved = await tool.execute(
    { plan: "# My plan\n\n- step one\n- step two" },
    toolContext,
  );
  assert.match(approved.content, /Plan approved/);
  assert.match(approved.content, /step one/);
  assert.equal(service.active(session), false);
  assert.match(questions[0], /My plan/);
  assert.match(questions[0], /step one/);
  assert.deepEqual(optionsSeen[0], ["Approve", "Keep planning"]);

  await assert.rejects(
    () => tool.execute({ plan: "# Again" }, toolContext),
    (error: unknown) => error instanceof PlanModeError && error.code === "PLAN_NOT_ACTIVE",
  );

  await service.enter(session);
  interaction.setHandler(async (question) => {
    questions.push(question);
    return "Keep planning: add rollback tests";
  });
  const kept = await tool.execute({ plan: "# Plan v2", title: "Rollout" }, toolContext);
  assert.match(kept.content, /Plan not approved/);
  assert.match(kept.content, /add rollback tests/);
  assert.equal(service.active(session), true);
  assert.match(questions[1], /Rollout/);

  interaction.setHandler(async () => "Approve");
  const approvedAgain = await tool.execute({ plan: "# Plan v3" }, toolContext);
  assert.match(approvedAgain.content, /Plan approved/);
  assert.equal(service.active(session), false);
  assert.equal(
    session.log.all().filter((event) => event.type === "plan/mode").length,
    4,
  );
});
