import { promises as fs } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  clampMaxTokens,
  configFile,
  EFFORT_LEVELS,
  harnessHome,
  isEffortLevel,
  isProviderName,
  MAX_ALLOWED_ROOTS,
  MAX_MODELS_PER_PROVIDER,
  normalizeApprovalPolicy,
  normalizeModelList,
  normalizeRootList,
  PROVIDERS,
  resolveApiKey,
  saveConfig,
  workspaceFile,
} from "../../config.js";
import { loadSession, saveSession } from "../../sessions.js";
import { VERSION } from "../../version.js";
import type { WebContext } from "../context.js";
import { pickFolder } from "../folder.js";
import { HttpError, numberInRange, readJsonBody, sendJson } from "../http.js";
import { getModelOptions } from "../models.js";

function statePayload(context: WebContext): Record<string, unknown> {
  const config = context.config;
  const providers = Object.fromEntries(
    PROVIDERS.map((name) => {
      const profile = config.providers[name];
      return [
        name,
        {
          baseUrl: profile.baseUrl,
          model: profile.model,
          models: profile.models,
          contextWindow: profile.contextWindow,
          apiKeySet: resolveApiKey(name, profile).length > 0,
        },
      ];
    }),
  );
  return {
    app: "harness",
    version: VERSION,
    configPath: configFile(),
    cwd: context.cwd,
    provider: config.provider,
    model: config.providers[config.provider].model,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    maxSteps: config.maxSteps,
    maxSubagents: config.maxSubagents,
    subagentMaxSteps: config.subagentMaxSteps,
    effort: config.effort,
    efforts: EFFORT_LEVELS,
    approval: config.approval,
    autoApprove: config.approval.mode === "yolo",
    allowOutsideRoots: config.allowOutsideRoots,
    allowEntirePc: config.allowEntirePc,
    allowLocalFetch: config.allowLocalFetch,
    providers,
  };
}

async function updateSettings(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const body = await readJsonBody(request);
  const config = context.config;

  if (typeof body.provider === "string") {
    if (!isProviderName(body.provider)) throw new HttpError(400, "Unknown provider.");
    config.provider = body.provider;
  }
  const provider = config.provider;
  const profile = config.providers[provider];
  if (!Array.isArray(profile.models) || profile.models.length === 0) {
    profile.models = normalizeModelList([], profile.model);
  }

  if (body.models !== undefined) {
    if (!Array.isArray(body.models)) throw new HttpError(400, "models must be an array.");
    if (body.models.length > MAX_MODELS_PER_PROVIDER) {
      throw new HttpError(400, `At most ${MAX_MODELS_PER_PROVIDER} models can be saved per provider.`);
    }
    const models = normalizeModelList(body.models);
    if (models.length === 0) throw new HttpError(400, "At least one model is required.");
    profile.models = models;
  }
  if (typeof body.model === "string" && body.model.trim()) {
    const model = body.model.trim();
    if (model.length > 200) throw new HttpError(400, "Model name is too long.");
    if (!profile.models.includes(model)) {
      if (profile.models.length >= MAX_MODELS_PER_PROVIDER) {
        throw new HttpError(400, `At most ${MAX_MODELS_PER_PROVIDER} models can be saved per provider.`);
      }
      profile.models.push(model);
    }
    profile.model = model;
  }
  if (!profile.model || !profile.models.includes(profile.model)) {
    profile.model = profile.models[0];
  }
  if (typeof body.baseUrl === "string" && body.baseUrl.trim()) profile.baseUrl = body.baseUrl.trim();
  if (typeof body.apiKey === "string") profile.apiKey = body.apiKey.trim();
  if (body.effort !== undefined) {
    if (!isEffortLevel(body.effort)) throw new HttpError(400, "Invalid effort level.");
    config.effort = body.effort;
  }
  if (body.approval !== undefined) {
    const approval = normalizeApprovalPolicy(body.approval);
    if (!approval) throw new HttpError(400, "Invalid approval policy.");
    config.approval = approval;
  } else if (typeof body.autoApprove === "boolean") {
    config.approval = {
      mode: body.autoApprove ? "yolo" : "ask",
      allow: [...config.approval.allow],
      allowDestructive: config.approval.allowDestructive,
    };
  }
  if (typeof body.allowLocalFetch === "boolean") config.allowLocalFetch = body.allowLocalFetch;
  if (typeof body.allowEntirePc === "boolean") config.allowEntirePc = body.allowEntirePc;
  if (body.allowOutsideRoots !== undefined) {
    if (!Array.isArray(body.allowOutsideRoots)) throw new HttpError(400, "allowOutsideRoots must be an array.");
    if (body.allowOutsideRoots.length > MAX_ALLOWED_ROOTS) {
      throw new HttpError(400, `At most ${MAX_ALLOWED_ROOTS} outside roots can be saved.`);
    }
    config.allowOutsideRoots = normalizeRootList(body.allowOutsideRoots);
  }
  if (body.contextWindow !== undefined) {
    const value = numberInRange(body.contextWindow, 2048, 2_000_000);
    if (value === null) throw new HttpError(400, "Invalid context window.");
    profile.contextWindow = Math.round(value);
  }
  if (body.maxTokens !== undefined) {
    const value = numberInRange(body.maxTokens, 256, 128_000);
    if (value === null) throw new HttpError(400, "Invalid max output tokens.");
    config.maxTokens = clampMaxTokens(Math.round(value), profile.model);
  }
  if (body.temperature !== undefined) {
    const value = numberInRange(body.temperature, 0, 2);
    if (value === null) throw new HttpError(400, "Invalid temperature.");
    config.temperature = value;
  }

  await saveConfig(config);
  context.broadcast({ type: "config_updated" });
  sendJson(response, 200, { ok: true, state: statePayload(context) });
}

async function updateWorkspace(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const body = await readJsonBody(request);
  if (typeof body.path !== "string" || !body.path.trim()) {
    throw new HttpError(400, "A workspace path is required.");
  }
  const resolved = path.resolve(body.path.trim());
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat?.isDirectory()) throw new HttpError(400, `Not a directory: ${resolved}`);
  context.cwd = resolved;
  await fs.mkdir(harnessHome(), { recursive: true });
  await fs.writeFile(workspaceFile(), `${resolved}\n`, "utf8");

  let session = null;
  if (typeof body.sessionId === "string" && body.sessionId) {
    session = await loadSession(body.sessionId);
    if (!context.activeRuns.has(session.id) && session.messages.length === 0) {
      session.cwd = resolved;
      await saveSession(session);
      context.broadcast({ type: "session_meta", sessionId: session.id, title: session.title });
    }
  }

  context.broadcast({ type: "workspace_updated", cwd: resolved });
  sendJson(response, 200, { ok: true, cwd: resolved, session });
}

export async function handleSettingsApi(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  if (pathname === "/api/state" && request.method === "GET") {
    sendJson(response, 200, statePayload(context));
    return true;
  }

  if (pathname === "/api/models" && request.method === "GET") {
    sendJson(response, 200, { models: await getModelOptions(context.config) });
    return true;
  }

  if (pathname === "/api/settings" && request.method === "PUT") {
    await updateSettings(context, request, response);
    return true;
  }

  if (pathname === "/api/workspace" && request.method === "PUT") {
    await updateWorkspace(context, request, response);
    return true;
  }

  if (pathname === "/api/folder-dialog" && request.method === "POST") {
    const selected = await pickFolder();
    sendJson(response, 200, { path: selected });
    return true;
  }

  return false;
}
