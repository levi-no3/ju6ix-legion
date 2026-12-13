import type { Context } from "../kernel/context.js";
import type { AnonymousUserId } from "../kernel/brand.js";
import { Service } from "../kernel/service.js";
import { anonymousUserIdFile, getOrCreateAnonymousIdentity } from "./anonymous.js";
import type { AnonymousUserIdOptions } from "./types.js";

/**
 * Identity service: exposes the harness-home-scoped anonymous user id as
 * `ctx.identity`.
 */
export class IdentityService extends Service {
  static provide = "identity";

  private readonly options: AnonymousUserIdOptions;

  constructor(ctx: Context, options: AnonymousUserIdOptions = {}) {
    super(ctx);
    this.options = { ...options };
  }

  /** The stable anonymous user id, minted on first access. */
  get userId(): AnonymousUserId {
    return getOrCreateAnonymousIdentity(this.options).id;
  }

  /** Absolute file backing {@link userId}. */
  get userIdFile(): string {
    return anonymousUserIdFile(this.options);
  }
}
