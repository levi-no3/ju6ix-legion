import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { Tool, ToolApproval, ToolContext, ToolResult } from "../types.js";
import { asObject, capText, optionalInt, optionalString, rawString, requiredString } from "./input.js";
import { displayPath, resolveAccessPath } from "./paths.js";
import { classifyDestructiveCommand, shellApprovalScope } from "./shell-safety.js";

export const POWERSHELL_PROLOGUE =
  "$ErrorActionPreference='Stop';" +
  "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);" +
  "$OutputEncoding=[Console]::OutputEncoding;" +
  "$global:LASTEXITCODE=0;";

export function buildPowerShellCommand(command: string): string {
  return `${POWERSHELL_PROLOGUE} try { ${command}\n} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; if (-not $?) { exit 1 }; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`;
}

export function buildShellScript(command: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? buildPowerShellCommand(command) : command;
}

function killProcessTree(child: ChildProcess): void {
  if (child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.on("error", () => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    });
  } else if (child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }
  }
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
}

async function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CommandResult> {
  if (signal.aborted) {
    return { code: null, stdout: "", stderr: "Command was interrupted.", timedOut: false, aborted: true, durationMs: 0 };
  }

  const started = performance.now();
  const isWindows = process.platform === "win32";
  const executable = isWindows ? "powershell.exe" : "/bin/bash";
  const script = buildShellScript(command);
  const args = isWindows
    ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script]
    : ["-lc", script];
  const child = spawn(executable, args, {
    cwd,
    env: process.env,
    windowsHide: true,
    detached: !isWindows,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const limit = 200_000;
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    if (stdout.length < limit) stdout += chunk.slice(0, limit - stdout.length);
  });
  child.stderr?.on("data", (chunk: string) => {
    if (stderr.length < limit) stderr += chunk.slice(0, limit - stderr.length);
  });

  let timedOut = false;
  let aborted = false;
  let done = false;
  let timer: NodeJS.Timeout | undefined;

  const cleanup = (): void => {
    if (timer) clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  };

  const onAbort = (): void => {
    aborted = true;
    killProcessTree(child);
  };

  const result = await new Promise<CommandResult>((resolve, reject) => {
    const finish = (code: number | null): void => {
      if (done) return;
      done = true;
      cleanup();
      resolve({
        code,
        stdout,
        stderr,
        timedOut,
        aborted,
        durationMs: Math.round(performance.now() - started),
      });
    };

    timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      if (done) return;
      done = true;
      cleanup();
      reject(error);
    });
    child.on("close", (code) => finish(code));
  });

  return result;
}

export const shellTool: Tool = {
  name: "shell",
  description:
    "Run a non-interactive shell command in the working directory. On Windows this is Windows PowerShell 5.1: use its syntax (no &&, ternary, or ??); on other platforms it is bash. Use for builds, tests, git, and other commands.",
  requiresApproval: true,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Command to run." },
      cwd: { type: "string", description: "Optional working directory, relative to the workspace or absolute." },
      timeout_ms: { type: "integer", minimum: 1000, maximum: 600000, default: 120000 },
    },
    required: ["command"],
    additionalProperties: false,
  },
  preview: (input) => rawString(input, "command") || "command",
  approvalDetails: (input) => {
    const command = rawString(input, "command") || "command";
    const verdict = classifyDestructiveCommand(command);
    return verdict.destructive ? `${command}\n\n[destructive: ${verdict.reasons.join("; ")}]` : command;
  },
  async approval(input, ctx): Promise<ToolApproval> {
    const args = asObject(input);
    const command = optionalString(args, "command") || "";
    const verdict = classifyDestructiveCommand(command);
    let force = verdict.destructive;
    let reason = verdict.destructive ? `Destructive command: ${verdict.reasons.join("; ")}` : undefined;
    let scope = shellApprovalScope(command);
    let scopeLabel = `'${scope} *'`;
    const cwdArg = optionalString(args, "cwd");
    if (cwdArg) {
      try {
        const access = await resolveAccessPath(ctx.cwd, cwdArg, {
          allowOutsideRoots: ctx.allowOutsideRoots,
          allowEntirePc: ctx.allowEntirePc,
        });
        if (access.protected) {
          force = true;
          reason = `Protected credential directory: ${displayPath(ctx.cwd, access.realPath)}`;
          scope = path.dirname(access.realPath);
          scopeLabel = `${displayPath(ctx.cwd, path.dirname(access.realPath))}/*`;
        }
      } catch {
        return { required: false, scope: ctx.cwd };
      }
    }
    return {
      required: true,
      force,
      destructive: verdict.destructive,
      reason,
      scope,
      scopeLabel,
    };
  },
  async execute(input, ctx): Promise<ToolResult> {
    const args = asObject(input);
    const command = requiredString(args, "command");
    const safety = classifyDestructiveCommand(command);
    const cwdArg = optionalString(args, "cwd");
    const workdir = cwdArg
      ? (
          await resolveAccessPath(ctx.cwd, cwdArg, {
            allowOutsideRoots: ctx.allowOutsideRoots,
            allowEntirePc: ctx.allowEntirePc,
          })
        ).realPath
      : ctx.cwd;
    const stat = await fs.stat(workdir);
    if (!stat.isDirectory()) throw new Error(`${displayPath(ctx.cwd, workdir)} is not a directory.`);

    const timeoutMs = optionalInt(args, "timeout_ms", 120_000, 1000, 600_000);
    const result = await runCommand(command, workdir, timeoutMs, ctx.signal);

    let combined = "";
    if (result.stdout) combined += result.stdout;
    if (result.stderr) combined += `${combined ? "\n[stderr]\n" : ""}${result.stderr}`;
    if (!combined.trim()) combined = "(no output)";
    combined = capText(combined, 60_000);

    let content = "";
    if (result.timedOut) content += `Command timed out after ${timeoutMs} ms and was stopped.\n`;
    if (result.aborted) content += "Command was interrupted.\n";
    if (result.code !== null && result.code !== 0) content += `Exit code: ${result.code}\n`;
    content += combined;

    const isError = result.timedOut || result.aborted || (result.code !== null && result.code !== 0);
    const baseSummary = result.timedOut
      ? "timed out"
      : result.aborted
        ? "interrupted"
        : result.code === null
          ? "failed"
          : `exit ${result.code}`;
    const summary = safety.destructive
      ? `${baseSummary}; flagged: ${safety.reasons.join("; ")}`
      : baseSummary;

    return {
      content,
      isError,
      summary,
      display: result.stdout || result.stderr ? capText(combined, 6000) : undefined,
    };
  },
};
