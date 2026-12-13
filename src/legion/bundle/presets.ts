/**
 * Built-in Legion bundle catalog.
 *
 * The catalog mirrors the six reference composition layers (`base`,
 * `headless`, `acp-app`, `sdk-app`, `sdk-minimal`, `web-app`) plus the three
 * web presets. Rows name Legion services rather than reference packages.
 *
 * @module legion/bundle/presets
 */

import type { BundlePreset } from "./types.js";

function row(
  id: string,
  service: string,
  config?: Record<string, unknown>,
  note?: string,
): { id: string; service: string; config?: Record<string, unknown>; note?: string } {
  return {
    id,
    service,
    ...(config === undefined ? {} : { config }),
    ...(note === undefined ? {} : { note }),
  };
}

const BASE_ENTRIES = [
  row("kernel", "kernel", undefined, "Context, event bus, service registry"),
  row("logger", "logger"),
  row("brand", "brand"),
  row("llm", "llm"),
  row("session", "session"),
  row("session-query", "sessionQuery"),
  row("attachments", "attachments"),
  row("sandbox", "sandbox"),
  row("auth", "credentials"),
  row("mcp", "mcp"),
  row("tools", "tools"),
  row("prompt", "prompt"),
  row("context", "context", undefined, "Prompt context builder"),
  row("agent", "agent", { maxSteps: 64 }),
  row("compaction", "compaction", { keepRecentTurns: 3, maxSummaryChars: 8000 }),
  row("skills", "skills"),
  row("spill", "spill"),
  row("guard", "guard"),
  row("goals", "goals"),
  row("jobs", "jobs"),
  row("settings", "settings"),
  row("storage", "storage"),
  row("interaction", "interaction"),
  row("workspace", "workspace"),
  row("worktree", "worktree"),
  row("webhook", "webhook"),
  row("team", "team"),
  row("identity", "identity"),
  row("feedback", "feedback"),
  row("plan", "plan"),
  row("reminder", "reminder"),
  row("deliverables", "deliverables"),
  row("office", "office"),
  row("subprocess", "subprocess"),
  row("shared-texture", "sharedTexture"),
  row("connector", "connector"),
  row("host", "host", undefined, "Picker, opener, telemetry primitives"),
];

/** Shared core mounted by every base-backed profile. */
export const BASE_BUNDLE: BundlePreset = {
  id: "base",
  name: "Base",
  description: "Shared core services for every interactive Legion profile.",
  entries: BASE_ENTRIES,
};

/** One-shot task mode without Host, HTTP, or browser plugins. */
export const HEADLESS_BUNDLE: BundlePreset = {
  id: "headless",
  name: "Headless",
  description: "Run one task and print its result without a Host or browser.",
  extends: "base",
  entries: [
    row("headless-runner", "headless", { output: "text" }, "Reads a task and prints the durable result"),
  ],
  patch: {
    disable: ["credentials", "settings", "interaction", "goals", "team", "connector"],
  },
};

/** Automation-only ACP stdio application. */
export const ACP_APP_BUNDLE: BundlePreset = {
  id: "acp-app",
  name: "ACP app",
  description: "JSON-RPC over stdio for Agent Client Protocol clients.",
  extends: "base",
  entries: [
    row("acp-bridge", "acp", { protocol: "ndjson" }, "ACP session/prompt bridge"),
  ],
  patch: {
    disable: ["interaction", "host"],
  },
};

/** SDK application with a typed local API and no static frontend. */
export const SDK_APP_BUNDLE: BundlePreset = {
  id: "sdk-app",
  name: "SDK app",
  description: "Programmatic SDK host with the HTTP API and no static frontend.",
  extends: "base",
  entries: [
    row("api-gateway", "api", { auth: "token" }, "Typed remote gateway"),
    row("sdk-startup", "sdk", undefined, "SDK invocation and output"),
  ],
};

/** Complete standalone minimal SDK tree; deliberately not layered over base. */
export const SDK_MINIMAL_BUNDLE: BundlePreset = {
  id: "sdk-minimal",
  name: "SDK minimal",
  description: "Standalone minimal agent kernel for embedded SDK use.",
  entries: [
    row("kernel", "kernel"),
    row("logger", "logger"),
    row("llm", "llm"),
    row("session", "session"),
    row("attachments", "attachments"),
    row("sandbox", "sandbox"),
    row("auth", "credentials"),
    row("tools", "tools"),
    row("prompt", "prompt", { includeHarnessIdentity: false, includeRuntimeContext: false }),
    row("context", "context"),
    row("compaction", "compaction", { keepRecentTurns: 2 }),
    row("subprocess", "subprocess"),
    row("spill", "spill"),
    row("guard", "guard"),
    row("agent", "agent", { maxSteps: 48 }),
    row("sdk-server", "sdk", { profile: "sdk-minimal" }),
  ],
};

/** Interactive web application. */
export const WEB_APP_BUNDLE: BundlePreset = {
  id: "web-app",
  name: "Web app",
  description: "Desktop/web application with the Host HTTP server and remote controllers.",
  extends: "base",
  entries: [
    row("host-web-server", "hostWebServer", { maxBodyBytes: 1048576 }),
    row("static-files", "staticFiles", { root: "dist/web", spaFallback: true }),
    row("open-in-app", "openInApp"),
    row("directory-picker", "directoryPicker"),
    row("telemetry", "telemetry"),
    row("api-gateway", "api", { auth: "token" }, "Session, settings, workspace, job controllers"),
    row("workspace-files", "workspaceFiles"),
    row("terminal", "terminal", { maxOutputBytes: 1048576 }),
    row("ptc", "ptc", { timeoutMs: 30000 }, "Opt-in programmatic tool calling"),
  ],
  patch: {
    disable: ["ptc"],
  },
};

/** Web preset that omits optional producers for a fast, tiny frontend. */
export const WEB_APP_MINIMAL_PRESET: BundlePreset = {
  id: "web-app/minimal",
  name: "Web app (minimal)",
  description: "Web profile without connectors, office, teams, or PTC.",
  extends: "web-app",
  patch: {
    disable: ["connector", "office", "team", "ptc", "webhook", "worktree"],
  },
};

/** Web preset enabling the standard interactive feature set. */
export const WEB_APP_STANDARD_PRESET: BundlePreset = {
  id: "web-app/standard",
  name: "Web app (standard)",
  description: "Web profile with connectors and office documents enabled.",
  extends: "web-app",
  patch: {
    disable: [],
  },
};

/** Web preset that additionally opts into programmatic tool calling. */
export const WEB_APP_PTC_PRESET: BundlePreset = {
  id: "web-app/ptc",
  name: "Web app (PTC)",
  description: "Standard web profile with the sandboxed run_code tool.",
  extends: "web-app/standard",
  entries: [
    row("ptc", "ptc", { timeoutMs: 30000, maxOutputBytes: 65536 }),
  ],
};

/** Required preset identities from the upgrade checklist. */
export const BUNDLE_PRESET_IDS = [
  "base",
  "headless",
  "acp-app",
  "sdk-app",
  "sdk-minimal",
  "web-app",
] as const;

/** Every built-in preset, in catalog order. */
export const BUNDLE_PRESETS: readonly BundlePreset[] = [
  BASE_BUNDLE,
  HEADLESS_BUNDLE,
  ACP_APP_BUNDLE,
  SDK_APP_BUNDLE,
  SDK_MINIMAL_BUNDLE,
  WEB_APP_BUNDLE,
  WEB_APP_MINIMAL_PRESET,
  WEB_APP_STANDARD_PRESET,
  WEB_APP_PTC_PRESET,
];
