import type { Config } from "../config.js";
import type { SubagentManager } from "../subagents.js";
import type { WebUi } from "../webui.js";

export interface ActiveRun {
  sessionId: string;
  controller: AbortController;
  ui: WebUi;
  startedAt: number;
}

export interface WebContext {
  config: Config;
  cwd: string;
  activeRuns: Map<string, ActiveRun>;
  subagentManagers: Map<string, SubagentManager>;
  broadcast(event: Record<string, unknown> & { type: string }): void;
}
