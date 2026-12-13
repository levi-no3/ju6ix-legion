/**
 * Shared-texture capability seam.
 *
 * Legion ships no GPU presentation host, so the default backend reports
 * unsupported. A desktop host can inject a backend; the service still owns the
 * exclusive-claim rule and claim lifetime.
 *
 * @module legion/shared-texture/service
 */

import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";

export interface SharedTextureCapabilities {
  supported: boolean;
  reason?: string;
}

/** Opaque native submission object supplied by a presentation host. */
export interface SharedTextureNativeSink {
  readonly __sharedTextureNativeSink: unique symbol;
}

/** Operations granted by one claim. */
export interface SharedTextureClaim {
  capabilities(timeoutMs: number): Promise<SharedTextureCapabilities>;
  nativeSink(timeoutMs: number): Promise<SharedTextureNativeSink>;
  adapterLuid(timeoutMs: number): Promise<string | null>;
  release(): void;
}

/** Host-injected texture backend. */
export interface SharedTextureBackend {
  capabilities(timeoutMs: number): Promise<SharedTextureCapabilities>;
  nativeSink(timeoutMs: number): Promise<SharedTextureNativeSink>;
  adapterLuid(timeoutMs: number): Promise<string | null>;
}

export type SharedTextureErrorCode =
  | "SHARED_TEXTURE_UNAVAILABLE"
  | "SHARED_TEXTURE_CLAIMED";

export class SharedTextureError extends HarnessError<SharedTextureErrorCode> {
  constructor(code: SharedTextureErrorCode, message: string, options: { cause?: unknown } = {}) {
    super(code, message, options);
    this.name = "SharedTextureError";
  }
}

const UNSUPPORTED: SharedTextureBackend = {
  async capabilities() {
    return {
      supported: false,
      reason: "This host does not present GPU shared textures.",
    };
  },
  async nativeSink() {
    throw new SharedTextureError(
      "SHARED_TEXTURE_UNAVAILABLE",
      "This host does not present GPU shared textures.",
    );
  },
  async adapterLuid() {
    return null;
  },
};

export class SharedTextureService extends Service {
  static provide = "sharedTexture";

  private readonly backend: SharedTextureBackend;
  private claimed = false;

  constructor(ctx: Context, backend: SharedTextureBackend = UNSUPPORTED) {
    super(ctx);
    this.backend = backend;
  }

  /** Take the only claim; release it or dispose the service to free it. */
  claim(): SharedTextureClaim {
    if (this.claimed) {
      throw new SharedTextureError(
        "SHARED_TEXTURE_CLAIMED",
        "Another consumer already holds the shared-texture claim.",
      );
    }
    this.claimed = true;
    let released = false;
    const assertLive = (): void => {
      if (released) {
        throw new SharedTextureError(
          "SHARED_TEXTURE_UNAVAILABLE",
          "The shared-texture claim was released.",
        );
      }
    };
    const claim: SharedTextureClaim = {
      capabilities: async (timeoutMs) => {
        assertLive();
        validateTimeout(timeoutMs);
        return this.backend.capabilities(timeoutMs);
      },
      nativeSink: async (timeoutMs) => {
        assertLive();
        validateTimeout(timeoutMs);
        return this.backend.nativeSink(timeoutMs);
      },
      adapterLuid: async (timeoutMs) => {
        assertLive();
        validateTimeout(timeoutMs);
        return this.backend.adapterLuid(timeoutMs);
      },
      release: () => {
        if (released) return;
        released = true;
        this.claimed = false;
      },
    };
    this.ctx.effect(() => () => claim.release());
    return claim;
  }

  async dispose(): Promise<void> {
    this.claimed = false;
  }
}

function validateTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new SharedTextureError(
      "SHARED_TEXTURE_UNAVAILABLE",
      "timeoutMs must be a positive number.",
    );
  }
}
