export interface GuardOptions {
  maxIdenticalRepeats?: number;
  maxConsecutiveErrors?: number;
  defaultTimeoutMs?: number;
}

export interface GuardVerdict {
  allowed: boolean;
  kind: "allow" | "warn" | "block";
  reason?: string;
  repeatCount: number;
}

export interface ToolCallRecord {
  name: string;
  arguments: string;
  at: number;
  failed?: boolean;
}
