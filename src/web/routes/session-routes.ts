import { promises as fs } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { runTurn, type TurnResult } from "../../agent.js";
import {
  credentialWarning,
  isProviderName,
  normalizeModelList,
  saveConfig,
  settingsFromConfig,
  settingsForProvider,
} from "../../config.js";
import { modelSupportsImages } from "../../providers/capabilities.js";
import { describeError } from "../../providers/http.js";
import { createProvider } from "../../providers/index.js";
import { createSession, deleteSession, listSessions, loadSession, saveSession } from "../../sessions.js";
import { SubagentManager } from "../../subagents.js";
import type { ApprovalDecision, ImageAttachment, ProviderName } from "../../types.js";
import { WebUi } from "../../webui.js";
import type { ActiveRun, WebContext } from "../context.js";
import { HttpError, readJsonBody, sendJson } from "../http.js";

function decisionFrom(value: unknown): ApprovalDecision | null {
  return value === "once" || value === "always" || value === "deny" ? value : null;
}

export function needsDestructiveConfirmation(
  approval: { destructive?: boolean } | undefined,
  decision: ApprovalDecision,
  confirmation: unknown,
): boolean {
  return Boolean(approval?.destructive) && decision !== "deny" && confirmation !== "yes";
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function parseImages(value: unknown): ImageAttachment[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, "images must be an array.");
  if (value.length > 4) throw new HttpError(400, "At most 4 images can be attached to one message.");
  const images: ImageAttachment[] = [];
  let totalBytes = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new HttpError(400, "Each image must be an object.");
    }
    const entry = raw as Record<string, unknown>;
    const mimeType = typeof entry.mimeType === "string" ? entry.mimeType.toLowerCase() : "";
    if (!IMAGE_TYPES.has(mimeType)) throw new HttpError(400, "Unsupported image type.");
    let data = typeof entry.data === "string" ? entry.data.trim() : "";
    if (!data) throw new HttpError(400, "Image data is required.");
    const comma = data.indexOf(",");
    if (comma >= 0 && data.slice(0, comma).startsWith("data:")) data = data.slice(comma + 1);
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) throw new HttpError(400, "Invalid image data.");
    const bytes = Math.floor((data.length * 3) / 4);
    totalBytes += bytes;
    if (bytes > 6_000_000) throw new HttpError(400, "Each image must be under 6 MB.");
    if (totalBytes > 20_000_000) throw new HttpError(400, "Attached images are too large.");
    images.push({
      mimeType,
      data,
      ...(typeof entry.name === "string" && entry.name ? { name: entry.name.slice(0, 120) } : {}),
    });
  }
  return images;
}

async function createNewSession(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const body = await readJsonBody(request);
  const provider: ProviderName = isProviderName(body.provider) ? body.provider : context.config.provider;
  const profile = context.config.providers[provider];
  const model =
    typeof body.model === "string" && body.model.trim() ? body.model.trim() : profile.model;
  let cwd = context.cwd;
  if (typeof body.cwd === "string" && body.cwd.trim()) {
    cwd = path.resolve(body.cwd.trim());
    const stat = await fs.stat(cwd).catch(() => null);
    if (!stat?.isDirectory()) throw new HttpError(400, `Not a directory: ${cwd}`);
  }
  const session = createSession(provider, model, cwd);
  await saveSession(session);
  context.broadcast({ type: "sessions_changed" });
  sendJson(response, 201, { session });
}

async function sendMessage(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<void> {
  const body = await readJsonBody(request, 40_000_000);
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length > 100_000) throw new HttpError(400, "Message is too long.");
  const images = parseImages(body.images);
  if (!text && images.length === 0) throw new HttpError(400, "Message text or an image is required.");

  const session = await loadSession(id);
  if (context.activeRuns.has(session.id)) {
    throw new HttpError(409, "This session is already generating a response.");
  }

  if (!(await fs.stat(session.cwd).then((stat) => stat.isDirectory()).catch(() => false))) {
    session.cwd = context.cwd;
  }
  const settings = settingsForProvider(
    settingsFromConfig(context.config),
    context.config,
    session.provider,
    session.model,
  );
  const warning = credentialWarning(settings);
  if (warning) {
    throw new HttpError(400, `${warning} Configure it in Settings.`);
  }
  if (
    images.length > 0 &&
    (settings.provider === "openai" ||
      settings.provider === "openrouter" ||
      settings.provider === "sandbase")
  ) {
    const supportsImages = await modelSupportsImages(settings.baseUrl, settings.apiKey, settings.model);
    if (supportsImages === false) {
      throw new HttpError(
        400,
        `The model ${settings.model} does not accept image input. Choose a vision-capable model or remove the attachment.`,
      );
    }
  }

  session.provider = settings.provider;
  session.model = settings.model;
  await saveSession(session);

  let subagents = context.subagentManagers.get(session.id);
  if (!subagents) {
    subagents = new SubagentManager({
      settings,
      cwd: session.cwd,
      emit: (agents) =>
        context.broadcast({
          type: "subagents_updated",
          sessionId: session.id,
          subagents: agents,
          activeCount: agents.filter((agent) => agent.status === "running").length,
        }),
    });
    context.subagentManagers.set(session.id, subagents);
  } else {
    subagents.updateContext(settings, session.cwd);
  }

  const controller = new AbortController();
  const ui = new WebUi(session.id, (event) => context.broadcast(event));
  const active: ActiveRun = {
    sessionId: session.id,
    controller,
    ui,
    startedAt: Date.now(),
  };
  context.activeRuns.set(session.id, active);

  const provider = createProvider(settings);
  context.broadcast({
    type: "run_started",
    sessionId: session.id,
    text,
    title: session.title,
    startedAt: active.startedAt,
  });

  const finish = (result: TurnResult | null, unexpected?: unknown): void => {
    context.activeRuns.delete(session.id);
    if (unexpected) {
      context.broadcast({
        type: "error",
        sessionId: session.id,
        message: describeError(unexpected),
      });
    }
    context.broadcast({
      type: "run_finished",
      sessionId: session.id,
      ok: result?.ok ?? false,
      aborted: result?.aborted ?? false,
    });
    context.broadcast({
      type: "session_meta",
      sessionId: session.id,
      title: session.title,
      todos: session.todos,
    });
    context.broadcast({ type: "sessions_changed" });
  };

  void runTurn(session, text, {
    settings,
    provider,
    ui,
    cwd: session.cwd,
    signal: controller.signal,
    approvedTools: new Set<string>(settings.approval.allow),
    saveSession: () => saveSession(session),
    subagents,
  }, images)
    .then((result) => finish(result))
    .catch((error) => finish(null, error));

  sendJson(response, 202, { ok: true, sessionId: session.id });
}

async function abortSession(
  context: WebContext,
  response: ServerResponse,
  id: string,
): Promise<void> {
  let active = context.activeRuns.get(id);
  if (!active) {
    const session = await loadSession(id);
    active = context.activeRuns.get(session.id);
  }
  if (!active) {
    sendJson(response, 200, { ok: false });
    return;
  }
  active.ui.abortPending();
  active.controller.abort();
  context.subagentManagers.get(active.sessionId)?.abortAll();
  context.broadcast({ type: "notice", sessionId: active.sessionId, message: "Stopping..." });
  sendJson(response, 200, { ok: true });
}

async function decideApproval(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<void> {
  const body = await readJsonBody(request);
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  const decision = decisionFrom(body.decision);
  if (!requestId || !decision) {
    throw new HttpError(400, "requestId and a valid decision are required.");
  }
  const active =
    context.activeRuns.get(id) ??
    [...context.activeRuns.values()].find((run) => run.sessionId.startsWith(id));
  const pending = active?.ui.snapshot().approvals.find((approval) => approval.requestId === requestId);
  if (needsDestructiveConfirmation(pending, decision, body.confirmation)) {
    throw new HttpError(403, 'Destructive approvals require typed confirmation: confirmation: "yes".');
  }
  if (active?.ui.resolveApproval(requestId, decision)) {
    sendJson(response, 200, { ok: true });
    return;
  }
  throw new HttpError(404, "That approval request is no longer active.");
}

async function updateSessionModel(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<void> {
  const body = await readJsonBody(request);
  if (!isProviderName(body.provider)) throw new HttpError(400, "Unknown provider.");
  if (typeof body.model !== "string" || !body.model.trim()) {
    throw new HttpError(400, "A model name is required.");
  }
  const session = await loadSession(id);
  if (context.activeRuns.has(session.id)) {
    throw new HttpError(409, "Wait for the current response before changing models.");
  }
  const provider = body.provider;
  const model = body.model.trim();
  session.provider = provider;
  session.model = model;
  await saveSession(session);
  const profile = context.config.providers[provider];
  if (!Array.isArray(profile.models) || profile.models.length === 0) {
    profile.models = normalizeModelList([], profile.model);
  }
  if (!profile.models.includes(model)) profile.models.push(model);
  profile.model = model;
  context.config.provider = provider;
  await saveConfig(context.config);
  context.broadcast({ type: "config_updated" });
  context.broadcast({
    type: "session_meta",
    sessionId: session.id,
    title: session.title,
    todos: session.todos,
  });
  sendJson(response, 200, { ok: true, session });
}

export async function handleSessionsApi(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] !== "api" || segments[1] !== "sessions") return false;

  const id = segments[2];
  if (!id) {
    if (request.method === "GET") {
      const sessions = await listSessions(100);
      sendJson(response, 200, {
        sessions: sessions.map((session) => ({
          ...session,
          active: context.activeRuns.has(session.id),
        })),
        cwd: context.cwd,
      });
      return true;
    }
    if (request.method === "POST") {
      await createNewSession(context, request, response);
      return true;
    }
    return false;
  }

  if (segments.length === 3 && request.method === "GET") {
    const session = await loadSession(id);
    const active = context.activeRuns.get(session.id);
    const manager = context.subagentManagers.get(session.id);
    sendJson(response, 200, {
      session,
      subagents: manager ? manager.list() : [],
      active: active
        ? { running: true, startedAt: active.startedAt, snapshot: active.ui.snapshot() }
        : { running: false },
    });
    return true;
  }

  if (segments.length === 3 && request.method === "DELETE") {
    const session = await loadSession(id);
    if (context.activeRuns.has(session.id)) {
      throw new HttpError(409, "Wait for this chat to finish before deleting it.");
    }
    context.subagentManagers.get(session.id)?.abortAll();
    context.subagentManagers.delete(session.id);
    await deleteSession(session.id);
    context.broadcast({ type: "session_deleted", sessionId: session.id });
    context.broadcast({ type: "sessions_changed" });
    sendJson(response, 200, { ok: true, deletedId: session.id });
    return true;
  }

  if (segments[3] === "messages" && request.method === "POST") {
    await sendMessage(context, request, response, id);
    return true;
  }

  if (segments[3] === "abort" && request.method === "POST") {
    await abortSession(context, response, id);
    return true;
  }

  if (segments[3] === "approvals" && request.method === "POST") {
    await decideApproval(context, request, response, id);
    return true;
  }

  if (segments[3] === "model" && request.method === "PUT") {
    await updateSessionModel(context, request, response, id);
    return true;
  }

  return false;
}
