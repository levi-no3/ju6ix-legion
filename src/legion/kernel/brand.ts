/**
 * Branded primitive types.
 *
 * A brand is a compile-time-only intersection that makes structurally
 * identical primitives distinguishable (`SessionId` vs `ToolCallId`).
 * Adapted from MIT-licensed upstream code. See THIRD_PARTY_NOTICES.md for
 * attribution.
 *
 * @module legion/kernel/brand
 */

declare const brandSymbol: unique symbol;

/** A primitive value branded with a compile-time discriminant. */
export type Branded<T, B extends string> = T & { readonly [brandSymbol]: B };

/** Brand a primitive value. Identity at runtime. */
export function brand<T, B extends string>(value: T): Branded<T, B> {
  return value as Branded<T, B>;
}

/** Remove the brand from a value. Identity at runtime. */
export function unbrand<T>(value: T): T extends Branded<infer U, string> ? U : T {
  return value as never;
}

export type SessionId = Branded<string, "SessionId">;
export type AgentId = Branded<string, "AgentId">;
export type ToolCallId = Branded<string, "ToolCallId">;
export type ToolName = Branded<string, "ToolName">;
export type JobId = Branded<string, "JobId">;
export type RequestId = Branded<string, "RequestId">;
export type WorkspaceId = Branded<string, "WorkspaceId">;
export type TeamId = Branded<string, "TeamId">;
export type TeamTaskId = Branded<string, "TeamTaskId">;
export type AnonymousUserId = Branded<string, "AnonymousUserId">;
export type ReminderId = Branded<string, "ReminderId">;

export const asSessionId = (value: string): SessionId => brand(value);
export const asAgentId = (value: string): AgentId => brand(value);
export const asToolCallId = (value: string): ToolCallId => brand(value);
export const asToolName = (value: string): ToolName => brand(value);
export const asJobId = (value: string): JobId => brand(value);
export const asRequestId = (value: string): RequestId => brand(value);
export const asWorkspaceId = (value: string): WorkspaceId => brand(value);
export const asTeamId = (value: string): TeamId => brand(value);
export const asTeamTaskId = (value: string): TeamTaskId => brand(value);
export const asAnonymousUserId = (value: string): AnonymousUserId => brand(value);
export const asReminderId = (value: string): ReminderId => brand(value);
