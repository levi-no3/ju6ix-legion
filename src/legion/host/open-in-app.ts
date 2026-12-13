/**
 * Open a URL or file in the platform application.
 *
 * @module legion/host/open-in-app
 */

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";

export interface OpenCommand {
  command: string;
  args: string[];
}

export interface OpenInAppOptions {
  /** Injectable command runner; tests capture instead of launching. */
  runner?: (command: string, args: readonly string[]) => Promise<void>;
  /** Override detection; tests only. */
  platform?: NodeJS.Platform;
  /** Permit opening local files; defaults to true. */
  allowFiles?: boolean;
}

const URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const WINDOWS_DRIVE_PATH = /^[a-zA-Z]:[\\/]/;

/** A URL has a scheme but is not a Windows drive path like `C:\file`. */
function isUrlTarget(target: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) && !WINDOWS_DRIVE_PATH.test(target);
}

/** Plan the platform command without running it. */
export function openCommandFor(target: string, platform: NodeJS.Platform = process.platform): OpenCommand {
  if (platform === "win32") {
    if (isUrlTarget(target)) {
      return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", target] };
    }
    return { command: "explorer.exe", args: [target] };
  }
  if (platform === "darwin") return { command: "open", args: [target] };
  return { command: "xdg-open", args: [target] };
}

export class OpenInAppService extends Service {
  static provide = "openInApp";

  private readonly runner: (command: string, args: readonly string[]) => Promise<void>;
  private readonly platform: NodeJS.Platform;
  private readonly allowFiles: boolean;

  constructor(ctx: Context, options: OpenInAppOptions = {}) {
    super(ctx);
    this.runner =
      options.runner ??
      ((command, args) =>
        new Promise((resolve, reject) => {
          execFile(command, [...args], { windowsHide: true }, (error) => {
            if (error) reject(error);
            else resolve();
          });
        }));
    this.platform = options.platform ?? process.platform;
    this.allowFiles = options.allowFiles ?? true;
  }

  /** Validate one target and open it with the platform helper. */
  async open(target: string): Promise<OpenCommand> {
    if (typeof target !== "string" || target.trim().length === 0) {
      throw new Error("An open target is required.");
    }
    const trimmed = target.trim();
    const isUrl = isUrlTarget(trimmed);
    if (isUrl) {
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new Error("The URL is invalid.");
      }
      if (!URL_PROTOCOLS.has(parsed.protocol)) {
        throw new Error(`Refusing to open URL scheme "${parsed.protocol}".`);
      }
    } else {
      if (!this.allowFiles) throw new Error("Opening local files is disabled.");
      const resolved = path.resolve(trimmed);
      const stat = await fs.stat(resolved);
      if (!stat.isFile() && !stat.isDirectory()) {
        throw new Error(`Not a file or directory: ${resolved}`);
      }
    }
    const plan = openCommandFor(trimmed, this.platform);
    await this.runner(plan.command, plan.args);
    this.ctx.emit("host/opened", { target: trimmed, command: plan.command });
    return plan;
  }
}
