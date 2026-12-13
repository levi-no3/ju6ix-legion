import type { Context } from "../kernel/context.js";
import { HarnessError } from "../kernel/errors.js";
import { Service } from "../kernel/service.js";
import type { CredentialKey, CredentialRecord } from "./types.js";
import type { CredentialStore } from "./credentials.js";

export class AuthorizationError extends HarnessError<string> {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(code, message, options);
    this.name = "AuthorizationError";
  }
}

export class AuthorizationDeclinedError extends AuthorizationError {
  constructor(message = "The authorization prompt was declined.") {
    super(message, "DECLINED");
    this.name = "AuthorizationDeclinedError";
  }
}

export class AuthorizationCancelledError extends AuthorizationError {
  constructor(message = "Authorization was cancelled.") {
    super(message, "CANCELLED");
    this.name = "AuthorizationCancelledError";
  }
}

export interface AuthorizationMethod {
  id: string;
  label: string;
}

export interface AuthorizationNotice {
  message: string;
  url?: string;
  code?: string;
}

export interface AuthorizationPrompt {
  message: string;
  options?: Array<{ id: string; label: string }>;
  secret?: boolean;
}

export interface AuthorizationInteraction {
  notify(notice: AuthorizationNotice): void;
  prompt(prompt: AuthorizationPrompt): Promise<string>;
}

export interface AuthorizationSession {
  method: string;
  signal: AbortSignal;
  commit(record: CredentialRecord): Promise<void>;
  notify(notice: AuthorizationNotice): void;
  prompt(prompt: AuthorizationPrompt): Promise<string>;
}

export interface AuthorizationFlow {
  key: CredentialKey;
  label: string;
  methods: readonly [AuthorizationMethod, ...AuthorizationMethod[]];
  run(session: AuthorizationSession): Promise<void>;
}

export interface AuthorizationRequest {
  key: CredentialKey;
  method?: string;
  interaction: AuthorizationInteraction;
  signal?: AbortSignal;
}

export type AuthorizationStatus = "authorized" | "cancelled" | "failed";

export interface AuthorizationOutcome {
  key: CredentialKey;
  status: AuthorizationStatus;
  error?: string;
}

export interface AuthorizationEntry {
  key: CredentialKey;
  label: string;
  methods: readonly AuthorizationMethod[];
}

interface RegisteredFlow {
  flow: AuthorizationFlow;
  disposed: boolean;
}

export class AuthorizationService extends Service {
  static provide = "authorization";

  private readonly flows = new Map<string, RegisteredFlow>();

  constructor(ctx: Context, private readonly store?: CredentialStore) {
    super(ctx);
  }

  registerFlow(flow: AuthorizationFlow): () => void {
    if (this.flows.has(flow.key)) {
      throw new Error(`Authorization flow "${flow.key}" is already registered.`);
    }
    if (!flow.label.trim()) throw new Error("Authorization flow label must not be blank.");
    if (flow.methods.length === 0) throw new Error("Authorization flow must offer at least one method.");
    const registered: RegisteredFlow = { flow, disposed: false };
    this.flows.set(flow.key, registered);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      registered.disposed = true;
      if (this.flows.get(flow.key) === registered) this.flows.delete(flow.key);
    };
  }

  list(): AuthorizationEntry[] {
    return [...this.flows.values()]
      .filter((entry) => !entry.disposed)
      .map((entry) => ({
        key: entry.flow.key,
        label: entry.flow.label,
        methods: [...entry.flow.methods],
      }));
  }

  async authorize(request: AuthorizationRequest): Promise<AuthorizationOutcome> {
    const registered = this.flows.get(request.key);
    if (!registered || registered.disposed) {
      return { key: request.key, status: "failed", error: `No authorization flow for "${request.key}".` };
    }
    const flow = registered.flow;
    const method = request.method ?? flow.methods[0].id;
    if (!flow.methods.some((entry) => entry.id === method)) {
      return { key: request.key, status: "failed", error: `Unknown authorization method "${method}".` };
    }
    const credentials = this.store ?? this.ctx.get<CredentialStore>("credentials");
    if (!credentials) return { key: request.key, status: "failed", error: "No credential store is mounted." };
    const controller = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;
    let committed = false;
    const session: AuthorizationSession = {
      method,
      signal,
      notify: (notice) => {
        try {
          request.interaction.notify(notice);
        } catch {
          // A surface failure must not fail the flow.
        }
      },
      prompt: (prompt) => request.interaction.prompt(prompt),
      commit: async (record) => {
        if (signal.aborted) throw new AuthorizationCancelledError();
        await credentials.setRecord(request.key, record);
        committed = true;
      },
    };
    try {
      await flow.run(session);
      if (!committed) {
        const info = await credentials.describeRecord(request.key);
        if (!info.configured) throw new Error("The flow completed without committing a credential.");
      }
      const outcome: AuthorizationOutcome = { key: request.key, status: "authorized" };
      this.ctx.emit("authorization/settled", request.key, outcome);
      return outcome;
    } catch (error) {
      const status: AuthorizationStatus =
        signal.aborted || error instanceof AuthorizationDeclinedError ? "cancelled" : "failed";
      const outcome: AuthorizationOutcome = {
        key: request.key,
        status,
        error: error instanceof Error ? error.message : String(error),
      };
      this.ctx.emit("authorization/settled", request.key, outcome);
      return outcome;
    }
  }
}
