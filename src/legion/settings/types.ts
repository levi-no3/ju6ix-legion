export type SettingsNamespace = string;

export interface SettingsSnapshot {
  namespace: string;
  values: Record<string, unknown>;
  updatedAt: number;
}
