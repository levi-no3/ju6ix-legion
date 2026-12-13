import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { InputError } from "../../tools/input.js";
import type { SkillIndex, SkillRecord } from "./types.js";

function defaultDirectories(cwd?: string): string[] {
  const dirs: string[] = [];
  if (cwd) dirs.push(path.join(cwd, ".ju6ix-legion", "skills"), path.join(cwd, ".legion", "skills"));
  dirs.push(path.join(os.homedir(), ".ju6ix-legion", "skills"));
  return dirs;
}

export function parseSkillFile(text: string, fallbackName: string): { name: string; description: string; body: string; metadata: Record<string, string> } {
  const metadata: Record<string, string> = {};
  let name = fallbackName;
  let description = "";
  let body = text;
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (frontmatter) {
    body = text.slice(frontmatter[0].length);
    for (const line of frontmatter[1].split(/\r?\n/)) {
      const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!match) continue;
      const key = match[1];
      const value = match[2].trim().replace(/^["']|["']$/g, "");
      metadata[key] = value;
      if (key === "name") name = value || name;
      if (key === "description") description = value;
    }
  }
  if (!description) {
    const heading = body.match(/^#\s+(.+)$/m);
    description = heading ? heading[1].trim() : body.trim().split(/\n/).find((l) => l.trim())?.trim() ?? "";
  }
  return { name, description, body: body.trim(), metadata };
}

export class SkillService extends Service {
  static provide = "skills";

  private directories: string[];

  constructor(ctx: Context, options: { directories?: string[] } = {}) {
    super(ctx);
    this.directories = options.directories ?? defaultDirectories();
  }

  setDirectories(directories: string[]): void {
    this.directories = directories.map((d) => path.resolve(d));
  }

  directoriesList(): string[] {
    return [...this.directories];
  }

  async load(cwd?: string): Promise<SkillIndex> {
    const dirs = cwd ? [...defaultDirectories(cwd), ...this.directories] : [...this.directories];
    const unique = [...new Set(dirs.map((d) => path.resolve(d)))];
    const skills: SkillRecord[] = [];
    const seen = new Set<string>();
    for (const directory of unique) {
      let entries: string[];
      try { entries = await fs.readdir(directory); } catch { continue; }
      for (const entry of entries.sort()) {
        const full = path.join(directory, entry);
        try {
          const stat = await fs.stat(full);
          let file: string | undefined;
          if (stat.isDirectory()) {
            const candidate = path.join(full, "SKILL.md");
            try { await fs.access(candidate); file = candidate; } catch { continue; }
          } else if (entry.toLowerCase().endsWith(".md")) {
            file = full;
          } else continue;
          const text = await fs.readFile(file, "utf8");
          const parsed = parseSkillFile(text, entry.replace(/\.[^.]+$/, ""));
          if (seen.has(parsed.name)) continue;
          seen.add(parsed.name);
          skills.push({ name: parsed.name, description: parsed.description, path: file, body: parsed.body, metadata: parsed.metadata });
        } catch { continue; }
      }
    }
    return { skills, directories: unique };
  }

  async get(name: string, cwd?: string): Promise<SkillRecord | undefined> {
    const index = await this.load(cwd);
    return index.skills.find((skill) => skill.name === name);
  }

  catalog(index: SkillIndex): string {
    if (index.skills.length === 0) return "(no skills installed)";
    return index.skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n");
  }

  async save(name: string, description: string, body: string, directory?: string): Promise<SkillRecord> {
    const safe = name.replace(/[^a-zA-Z0-9._-]/g, "-").trim();
    if (!safe) throw new InputError("Skill name is required.");
    const base = directory ? path.resolve(directory) : this.directories[0] ?? defaultDirectories()[0];
    const skillDir = path.join(base, safe);
    await fs.mkdir(skillDir, { recursive: true });
    const file = path.join(skillDir, "SKILL.md");
    const content = `---\nname: ${safe}\ndescription: ${description}\n---\n\n${body.trim()}\n`;
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, content, "utf8");
    await fs.rename(temporary, file);
    return { name: safe, description, path: file, body: body.trim(), metadata: { name: safe, description } };
  }
}

