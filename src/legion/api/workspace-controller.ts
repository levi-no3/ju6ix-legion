/**
 * Workspace controller: navigation mutations and detail reads.
 *
 * @module legion/api/workspace-controller
 */

import { asSessionId } from "../kernel/brand.js";
import type { WorkspaceService } from "../workspace/service.js";
import { bodyObject, requiredString, optionalString } from "./helpers.js";
import type { ApiContribution, ApiRoute } from "./types.js";

export interface WorkspaceControllerOptions {
  workspaces: WorkspaceService;
}

export class WorkspaceController {
  private readonly workspaces: WorkspaceService;

  constructor(options: WorkspaceControllerOptions) {
    this.workspaces = options.workspaces;
  }

  contribution(): ApiContribution {
    return { routes: this.routes() };
  }

  routes(): ApiRoute[] {
    return [
      {
        method: "GET",
        path: "/api/workspaces",
        access: { action: "workspace/list" },
        handler: async () => ({ workspaces: await this.workspaces.list() }),
      },
      {
        method: "POST",
        path: "/api/workspaces",
        access: { action: "workspace/create" },
        handler: async (context) => {
          const body = bodyObject(context.body);
          const directory = requiredString(body, "directory");
          const title = optionalString(body, "title");
          return this.workspaces.create(directory, title);
        },
      },
      {
        method: "GET",
        path: "/api/workspaces/:workspaceId",
        access: {
          action: "workspace/read",
          resources: (context) => [
            { kind: "workspace", id: context.params.workspaceId },
          ],
        },
        handler: async (context) => {
          const workspace = await this.workspaces.get(context.params.workspaceId);
          return {
            workspace,
            status: await this.workspaces.status(context.params.workspaceId),
            sessions: await this.workspaces.sessionHeaders(context.params.workspaceId),
          };
        },
      },
      {
        method: "PATCH",
        path: "/api/workspaces/:workspaceId",
        access: {
          action: "workspace/update",
          resources: (context) => [
            { kind: "workspace", id: context.params.workspaceId },
          ],
        },
        handler: async (context) => {
          const body = bodyObject(context.body);
          return this.workspaces.setTitle(context.params.workspaceId, requiredString(body, "title"));
        },
      },
      {
        method: "DELETE",
        path: "/api/workspaces/:workspaceId",
        access: {
          action: "workspace/remove",
          resources: (context) => [
            { kind: "workspace", id: context.params.workspaceId },
          ],
        },
        handler: async (context) => {
          await this.workspaces.remove(context.params.workspaceId);
          return { removed: true, id: context.params.workspaceId };
        },
      },
      {
        method: "POST",
        path: "/api/workspaces/:workspaceId/sessions",
        access: {
          action: "workspace/update",
          resources: (context) => [
            { kind: "workspace", id: context.params.workspaceId },
          ],
        },
        handler: async (context) => {
          const body = bodyObject(context.body);
          const sessionId = asSessionId(requiredString(body, "sessionId"));
          return this.workspaces.attachSession(context.params.workspaceId, sessionId);
        },
      },
      {
        method: "DELETE",
        path: "/api/workspaces/:workspaceId/sessions/:sessionId",
        access: {
          action: "workspace/update",
          resources: (context) => [
            { kind: "workspace", id: context.params.workspaceId },
            { kind: "session", id: context.params.sessionId },
          ],
        },
        handler: async (context) =>
          this.workspaces.detachSession(
            context.params.workspaceId,
            asSessionId(context.params.sessionId),
          ),
      },
    ];
  }
}
