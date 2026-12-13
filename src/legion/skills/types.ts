export interface SkillRecord {
  name: string;
  description: string;
  path: string;
  body: string;
  metadata: Record<string, string>;
}

export interface SkillIndex {
  skills: SkillRecord[];
  directories: string[];
}
