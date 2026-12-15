import { promises as fs, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { InputError } from "./input.js";

export interface PathAccessOptions {
  allowOutsideRoots?: string[];
  allowEntirePc?: boolean;
}

export interface PathAccess {
  input: string;
  path: string;
  realPath: string;
  workspaceRoot: string;
  allowedRoot: string;
  outsideWorkspace: boolean;
  protected: boolean;
}

const PROTECTED_DIRECTORIES = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".password-store",
  ".docker",
  path.join(".config", "gcloud"),
  path.join(".config", "gh"),
  path.join(".config", "glab-cli"),
  path.join(".config", "hub"),
  path.join("Microsoft", "Credentials"),
  path.join("Microsoft", "Crypto"),
  path.join("Microsoft", "Protect"),
  path.join("Microsoft", "Vault"),
];

const PROTECTED_FILES = new Set([
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".vault-token",
  "credentials",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_rsa",
]);

function expandHome(input: string): string {
  let value = input.trim();
  if (!value) throw new InputError("path is required");
  if (value === "~") value = os.homedir();
  else if (value.startsWith("~/") || value.startsWith("~\\")) {
    value = path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function resolveWorkspacePath(cwd: string, input: string): string {
  return path.resolve(cwd, expandHome(input));
}

function comparisonPath(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function isWithin(target: string, root: string): boolean {
  const relative = path.relative(comparisonPath(path.resolve(root)), comparisonPath(path.resolve(target)));
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

async function canonicalRoot(root: string): Promise<string> {
  try {
    return await fs.realpath(root);
  } catch {
    return path.resolve(root);
  }
}

async function realpathAllowingMissing(target: string): Promise<string> {
  let current = target;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = path.dirname(current);
      if (parent === current) return target;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function realpathAllowingMissingSync(target: string): string {
  let current = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length > 0 ? path.join(real, ...missing.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return path.resolve(target);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

const canonicalDirectoryCache = new Map<string, string>();

function canonicalDirectory(target: string): string {
  const absolute = path.resolve(target);
  const key = comparisonPath(absolute);
  const cached = canonicalDirectoryCache.get(key);
  if (cached !== undefined) return cached;
  let real: string;
  try {
    real = realpathSync.native(absolute);
  } catch {
    return absolute;
  }
  if (canonicalDirectoryCache.size >= 64) canonicalDirectoryCache.clear();
  canonicalDirectoryCache.set(key, real);
  return real;
}

function protectedRoots(): string[] {
  const home = os.homedir();
  const appData = process.env.APPDATA;
  const localAppData = process.env.LOCALAPPDATA;
  const roots = [home, appData, localAppData]
    .filter((value): value is string => Boolean(value))
    .flatMap((base) => PROTECTED_DIRECTORIES.map((directory) => path.join(base, directory)));
  return roots.map((root) => comparisonPath(path.resolve(root)));
}

export function isProtectedPath(target: string): boolean {
  const absolute = comparisonPath(path.resolve(target));
  for (const root of protectedRoots()) {
    if (absolute === root || absolute.startsWith(`${root}${path.sep}`)) return true;
  }
  const basename = path.basename(absolute);
  if (PROTECTED_FILES.has(basename)) return true;
  return basename === ".env" || basename.startsWith(".env.");
}

export async function resolveAccessPath(
  cwd: string,
  input: string,
  options: PathAccessOptions = {},
): Promise<PathAccess> {
  const logical = resolveWorkspacePath(cwd, input);
  const realPath = await realpathAllowingMissing(logical);
  const workspaceRoot = await canonicalRoot(cwd);
  const roots = [workspaceRoot];
  for (const raw of options.allowOutsideRoots ?? []) {
    const root = await canonicalRoot(path.isAbsolute(raw) ? raw : path.resolve(cwd, raw));
    if (!roots.some((existing) => comparisonPath(existing) === comparisonPath(root))) roots.push(root);
  }
  const allowedRoot = options.allowEntirePc
    ? path.parse(realPath).root || workspaceRoot
    : roots.find((root) => isWithin(realPath, root));
  if (!allowedRoot) {
    throw new InputError(
      `Path is outside the allowed workspace boundary: ${input}. Add the folder under Settings > Allowed folders, enable Settings > Entire PC, or add it to allowOutsideRoots in config.json, to permit it.`,
    );
  }
  const outsideWorkspace = !isWithin(realPath, workspaceRoot);
  return {
    input,
    path: logical,
    realPath,
    workspaceRoot,
    allowedRoot,
    outsideWorkspace,
    protected: isProtectedPath(realPath) || isProtectedPath(logical),
  };
}

export function displayPath(cwd: string, target: string): string {
  const root = path.resolve(cwd);
  const absolute = path.resolve(target);
  // Windows can report the same directory as an 8.3 short name or a junction
  // while resolved paths use the long form. Canonicalize the root before
  // deciding a target is outside it.
  const canonicalRoot = isWithin(absolute, root) ? root : canonicalDirectory(root);
  const resolved = isWithin(absolute, canonicalRoot)
    ? absolute
    : realpathAllowingMissingSync(absolute);
  if (!isWithin(resolved, canonicalRoot)) return `[outside] ${target}`;
  const relative = path.relative(canonicalRoot, resolved);
  if (!relative) return ".";
  return relative.split(path.sep).join("/");
}

export function toPosixPath(value: string): string {
  return value.split(path.sep).join("/");
}
