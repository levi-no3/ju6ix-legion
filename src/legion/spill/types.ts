export interface SpillOptions {
  directory?: string;
  inlineLimit?: number;
  maxBytes?: number;
}

export interface SpillRecord {
  id: string;
  path: string;
  size: number;
  createdAt: number;
}

export interface SpillResult {
  text: string;
  spilled: boolean;
  path?: string;
  originalLength: number;
}
