import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebContext } from "./context.js";
import { HttpError } from "./http.js";
import { handleSessionsApi } from "./routes/session-routes.js";
import { handleSettingsApi } from "./routes/settings-routes.js";

export async function handleApi(
  context: WebContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<void> {
  if (await handleSettingsApi(context, request, response, url)) return;
  if (await handleSessionsApi(context, request, response, url)) return;
  throw new HttpError(404, "API route not found.");
}
