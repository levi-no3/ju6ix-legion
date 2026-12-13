import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import {
  validateWebhookDelivery,
  type WebhookDelivery,
  type WebhookRule,
} from "./types.js";

interface AnyWebhookRule {
  readonly id: string;
  readonly kind: string;
  run(
    delivery: Readonly<WebhookDelivery>,
    signal: AbortSignal,
  ): unknown | Promise<unknown>;
}

interface RuleRegistration {
  readonly rule: AnyWebhookRule;
  readonly controller: AbortController;
  readonly active: Set<Promise<void>>;
  closing: boolean;
}

/**
 * Fire-and-forget webhook rule runtime.
 *
 * Rules are registered against a provider kind and receive only deliveries
 * that passed authentication. Dispatching never waits for rule completion and
 * never throws into the HTTP handler; failures surface as `webhook/error`
 * events and `settled()` waits for in-flight work in tests or shutdown.
 */
export class WebhookService extends Service {
  static provide = "webhooks";

  private readonly registrations = new Map<string, RuleRegistration>();
  private readonly active = new Set<Promise<void>>();
  private closing = false;

  constructor(ctx: Context) {
    super(ctx);
  }

  /**
   * Register one trusted rule.
   * @returns a disposer that aborts and detaches the rule.
   */
  register<K extends string>(rule: WebhookRule<K>): () => void {
    if (this.closing) throw new Error("webhook service is closing");
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw new TypeError("webhook rule must be an object");
    }
    if (typeof rule.id !== "string" || rule.id.trim() === "") {
      throw new TypeError("webhook rule id must be a non-empty string");
    }
    if (typeof rule.kind !== "string" || rule.kind.trim() === "") {
      throw new TypeError(`webhook rule "${String(rule.id)}" kind must be a non-empty string`);
    }
    if (typeof rule.run !== "function") {
      throw new TypeError(`webhook rule "${rule.id}" requires run()`);
    }
    if (this.registrations.has(rule.id)) {
      throw new Error(`Webhook rule "${rule.id}" is already registered.`);
    }

    const registration: RuleRegistration = {
      rule: rule as AnyWebhookRule,
      controller: new AbortController(),
      active: new Set(),
      closing: false,
    };
    this.registrations.set(rule.id, registration);

    const dispose = (): void => this.disposeRegistration(registration);
    this.ctx.effect(() => dispose);
    return dispose;
  }

  /**
   * Start every currently matching rule and return immediately.
   * @returns the number of matching rules that were started.
   */
  dispatch<K extends string>(delivery: WebhookDelivery<K>): number {
    if (this.closing) throw new Error("webhook service is closing");
    const snapshot = validateWebhookDelivery(delivery);
    let started = 0;
    for (const registration of [...this.registrations.values()]) {
      if (registration.closing || registration.rule.kind !== snapshot.kind) continue;
      this.startInvocation(registration, snapshot);
      started += 1;
    }
    return started;
  }

  private startInvocation(
    registration: RuleRegistration,
    delivery: Readonly<WebhookDelivery>,
  ): void {
    let task: Promise<void> | undefined;
    task = Promise.resolve()
      .then(async () => {
        registration.controller.signal.throwIfAborted();
        await registration.rule.run(delivery, registration.controller.signal);
      })
      .catch((error: unknown) => {
        if (!registration.controller.signal.aborted) {
          this.ctx.emit("webhook/error", {
            ruleId: registration.rule.id,
            deliveryId: delivery.deliveryId,
            kind: delivery.kind,
            error,
          });
        }
      })
      .finally(() => {
        if (task) {
          registration.active.delete(task);
          this.active.delete(task);
        }
      });
    registration.active.add(task);
    this.active.add(task);
  }

  private disposeRegistration(registration: RuleRegistration): void {
    if (registration.closing) return;
    registration.closing = true;
    if (this.registrations.get(registration.rule.id) === registration) {
      this.registrations.delete(registration.rule.id);
    }
    registration.controller.abort(
      new Error(`Webhook rule "${registration.rule.id}" was disposed.`),
    );
  }

  /** Wait until every dispatch started so far has finished or failed. */
  async settled(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active]);
    }
  }

  async dispose(): Promise<void> {
    this.closing = true;
    for (const registration of [...this.registrations.values()]) {
      this.disposeRegistration(registration);
    }
    await this.settled();
  }
}
