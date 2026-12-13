import type { Branded } from "../kernel/brand.js";

export type GoalId = Branded<string, "GoalId">;
export type GoalStatus = "active" | "paused" | "completed" | "failed" | "cancelled";

export interface GoalRecord {
  id: GoalId;
  sessionId: string;
  title: string;
  objective: string;
  status: GoalStatus;
  progress: number;
  notes: string[];
  createdAt: number;
  updatedAt: number;
}

export interface GoalInput {
  title: string;
  objective: string;
}
