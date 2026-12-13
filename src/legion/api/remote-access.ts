/**
 * Method-level remote access policy.
 *
 * A policy binds roles to resources for one non-owner principal kind. Each
 * role names a resource kind and the actions it may perform; a runtime
 * condition may narrow one binding. The owner is never checked.
 *
 * @module legion/api/remote-access
 */

import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type { ApiPrincipal, ApiResource } from "./types.js";

/** One action set over one resource kind. */
export interface AccessRole {
  name: string;
  resource: string;
  actions: readonly string[];
}

/** A conditional grant of one role on one resource identity. */
export interface AccessBinding {
  role: string;
  resource: string;
  condition?: (request: RemoteAccessRequest) => boolean;
}

/** What a policy is asked to decide. */
export interface RemoteAccessRequest {
  principal: ApiPrincipal;
  action: string;
  resources: readonly ApiResource[];
  args?: unknown;
}

export type RemoteAccessDecision =
  | { allowed: true }
  | { allowed: false; reason: string };

/** A principal kind's bindings. */
export interface RemoteAccessPolicy {
  roles: readonly AccessRole[];
  bindings(principal: ApiPrincipal): readonly AccessBinding[];
}

export type RemoteAccessErrorCode = "REMOTE_ACCESS_INVALID" | "REMOTE_ACCESS_DUPLICATE";

export class RemoteAccessError extends HarnessError<RemoteAccessErrorCode> {
  constructor(code: RemoteAccessErrorCode, message: string) {
    super(code, message);
    this.name = "RemoteAccessError";
  }
}

/**
 * The access service consumed by {@link ApiGateway}.
 */
export class RemoteAccessService extends Service {
  static provide = "remoteAccess";

  private readonly policies = new Map<string, RemoteAccessPolicy>();

  constructor(ctx: Context) {
    super(ctx);
  }

  /** Register the policy for one non-owner principal kind. */
  registerPolicy(kind: string, policy: RemoteAccessPolicy): () => void {
    if (!kind.trim()) {
      throw new RemoteAccessError("REMOTE_ACCESS_INVALID", "A policy kind must be a non-empty string.");
    }
    if (this.policies.has(kind)) {
      throw new RemoteAccessError(
        "REMOTE_ACCESS_DUPLICATE",
        `A policy for principal kind "${kind}" is already registered.`,
      );
    }
    const roleNames = new Set<string>();
    for (const role of policy.roles) {
      if (!role.name.trim() || !role.resource.trim() || role.actions.length === 0) {
        throw new RemoteAccessError(
          "REMOTE_ACCESS_INVALID",
          `Policy "${kind}" has an incomplete role "${role.name}".`,
        );
      }
      if (roleNames.has(role.name)) {
        throw new RemoteAccessError(
          "REMOTE_ACCESS_INVALID",
          `Policy "${kind}" declares role "${role.name}" twice.`,
        );
      }
      roleNames.add(role.name);
    }
    this.policies.set(kind, policy);
    this.ctx.emit("remote-access/changed", { kind });
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      if (this.policies.get(kind) === policy) this.policies.delete(kind);
      this.ctx.emit("remote-access/changed", { kind });
    };
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /** Decide one call. The owner is always allowed. */
  decide(request: RemoteAccessRequest): RemoteAccessDecision {
    if (request.principal.kind === "owner") return { allowed: true };
    const policy = this.policies.get(request.principal.kind);
    if (policy === undefined) {
      return { allowed: false, reason: `no policy for principal kind "${request.principal.kind}"` };
    }
    const bindings = policy.bindings(request.principal);
    const resources = request.resources.length === 0
      ? [{ kind: "global", id: "global" }]
      : request.resources;
    for (const resource of resources) {
      let allowed = false;
      for (const binding of bindings) {
        if (binding.resource !== resource.id) continue;
        const role = policy.roles.find((candidate) => candidate.name === binding.role);
        if (role === undefined) continue;
        if (role.resource !== resource.kind) continue;
        if (!role.actions.includes(request.action)) continue;
        if (binding.condition !== undefined && !binding.condition(request)) continue;
        allowed = true;
        break;
      }
      if (!allowed) {
        return {
          allowed: false,
          reason: `action "${request.action}" is not granted on ${resource.kind}:${resource.id}`,
        };
      }
    }
    return { allowed: true };
  }

  /** Convenience wrapper for list filtering and snapshots. */
  allows(principal: ApiPrincipal, action: string, resources: readonly ApiResource[]): boolean {
    return this.decide({ principal, action, resources }).allowed;
  }

  /** The per-principal baseline a client can cache. */
  snapshotFor(principal: ApiPrincipal):
    | { type: "baseline"; owner: true }
    | { type: "baseline"; owner: false; kind: string; bindings: readonly AccessBinding[] } {
    if (principal.kind === "owner") return { type: "baseline", owner: true };
    const policy = this.policies.get(principal.kind);
    return {
      type: "baseline",
      owner: false,
      kind: principal.kind,
      bindings: policy?.bindings(principal) ?? [],
    };
  }

  /** Report that a policy's external state may have changed. */
  invalidate(principal?: ApiPrincipal): void {
    this.ctx.emit("remote-access/changed", principal === undefined ? {} : { kind: principal.kind });
  }
}
