/**
 * Settings controller: redacted namespace reads and writes.
 *
 * @module legion/api/settings-controller
 */

import type { SettingsService } from "../settings/service.js";
import { apiBadRequest, apiNotFound } from "./errors.js";
import { bodyObject } from "./helpers.js";
import type { ApiContribution, ApiRoute } from "./types.js";

export interface SettingsControllerOptions {
  settings: SettingsService;
}

export class SettingsController {
  private readonly settings: SettingsService;

  constructor(options: SettingsControllerOptions) {
    this.settings = options.settings;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/settings",
        access: { action: "settings/read" },
        handler: async () => {
          await this.settings.load();
          return {
            namespaces: this.settings.namespaces().map((namespace) => ({
              namespace,
              values: this.settings.all(namespace),
            })),
          };
        },
      },
      {
        method: "GET",
        path: "/api/settings/:namespace",
        access: { action: "settings/read" },
        handler: async (context) => {
          await this.settings.load();
          const namespace = context.params.namespace;
          if (!this.settings.namespaces().includes(namespace)) {
            throw apiNotFound(`Settings namespace "${namespace}" was not found.`, "SETTINGS_NOT_FOUND");
          }
          return this.settings.snapshot(namespace);
        },
      },
      {
        method: "PUT",
        path: "/api/settings/:namespace",
        access: { action: "settings/write" },
        handler: (context) => this.write(context.params.namespace, context.body),
      },
      {
        method: "PATCH",
        path: "/api/settings/:namespace",
        access: { action: "settings/write" },
        handler: (context) => this.write(context.params.namespace, context.body),
      },
      {
        method: "DELETE",
        path: "/api/settings/:namespace",
        access: { action: "settings/write" },
        handler: async (context) => {
          const key = context.searchParams.get("key") ?? undefined;
          await this.settings.delete(context.params.namespace, key);
          return { deleted: true, namespace: context.params.namespace, ...(key === undefined ? {} : { key }) };
        },
      },
    ];
  }

  private async write(namespace: string, raw: unknown): Promise<unknown> {
    const patch = bodyObject(raw);
    if (Object.keys(patch).length === 0) {
      throw apiBadRequest("A settings write needs at least one field.", "SETTINGS_EMPTY_WRITE");
    }
    await this.settings.merge(namespace, patch);
    return this.settings.snapshot(namespace);
  }
}
