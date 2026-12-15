import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { resolveAccessPath } from "../../tools/paths.js";
import { classifyDestructiveCommand, shellApprovalScope } from "../../tools/shell-safety.js";
import { assertFetchableUrl } from "../../tools/web.js";

export type NetworkPolicy = "allow" | "deny" | "loopback";

export interface SandboxPolicy {
  allowedExecutables?: string[];
  deniedExecutables?: string[];
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
  allowDestructive?: boolean;
  network?: NetworkPolicy;
  environmentAllowlist?: string[];
}

export interface SandboxDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

export class SandboxPolicyService extends Service {
  static provide = "sandbox";

  private current: SandboxPolicy;

  constructor(ctx: Context, policy: SandboxPolicy = {}) {
    super(ctx);
    this.current = { ...policy };
  }

  policy(): SandboxPolicy {
    return { ...this.current };
  }

  setPolicy(policy: SandboxPolicy): void {
    this.current = { ...policy };
  }

  assessCommand(command: string): SandboxDecision {
    const executable = shellApprovalScope(command);
    const denied = new Set(this.current.deniedExecutables ?? []);
    if (denied.has(executable)) {
      return { allowed: false, requiresApproval: true, reason: `executable "${executable}" is denied` };
    }
    const allowed = this.current.allowedExecutables;
    if (allowed && allowed.length > 0 && !allowed.includes(executable)) {
      return { allowed: false, requiresApproval: true, reason: `executable "${executable}" is not allowlisted` };
    }
    const destructive = classifyDestructiveCommand(command);
    if (destructive.destructive && !this.current.allowDestructive) {
      return {
        allowed: false,
        requiresApproval: true,
        reason: `destructive command blocked: ${destructive.reasons.join("; ")}`,
      };
    }
    return {
      allowed: true,
      requiresApproval: destructive.destructive,
      ...(destructive.destructive ? { reason: destructive.reasons.join("; ") } : {}),
    };
  }

  async assessPath(cwd: string, input: string): Promise<SandboxDecision> {
    try {
      const access = await resolveAccessPath(cwd, input, {
        allowOutsideRoots: this.current.allowOutsideRoots,
        allowEntirePc: this.current.allowEntirePc,
      });
      return {
        allowed: true,
        requiresApproval: access.protected,
        ...(access.protected ? { reason: "protected credential path" } : {}),
      };
    } catch (error) {
      return {
        allowed: false,
        requiresApproval: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  assessUrl(input: string | URL): SandboxDecision {
    const network = this.current.network ?? "deny";
    if (network === "deny") {
      return { allowed: false, requiresApproval: false, reason: "network access is disabled" };
    }
    try {
      const url = new URL(input);
      if (network === "allow") {
        assertFetchableUrl(url, true);
      } else {
        const host = url.hostname.toLowerCase();
        if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") {
          return {
            allowed: false,
            requiresApproval: false,
            reason: "only loopback network access is enabled",
          };
        }
        assertFetchableUrl(url, true);
      }
      return { allowed: true, requiresApproval: false };
    } catch (error) {
      return {
        allowed: false,
        requiresApproval: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  filterEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const allowlist = this.current.environmentAllowlist;
    if (!allowlist || allowlist.length === 0) return { ...environment };
    const output: NodeJS.ProcessEnv = {};
    for (const key of allowlist) {
      if (environment[key] !== undefined) output[key] = environment[key];
    }
    return output;
  }
}
