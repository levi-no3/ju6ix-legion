import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const EDGE_CANDIDATES = [
  path.join(process.env["PROGRAMFILES(X86)"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
  path.join(process.env.PROGRAMFILES ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
  path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Edge", "Application", "msedge.exe"),
];

const CHROME_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
  path.join(process.env.PROGRAMFILES ?? "", "Google", "Chrome", "Application", "chrome.exe"),
  path.join(process.env["PROGRAMFILES(X86)"] ?? "", "Google", "Chrome", "Application", "chrome.exe"),
];

export async function findRunningHarness(startPort: number, attempts = 6): Promise<number | null> {
  for (let port = startPort; port < startPort + attempts; port++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/ping`, {
        signal: AbortSignal.timeout(500),
      });
      if (!response.ok) continue;
      const data = (await response.json()) as { app?: unknown };
      if (data.app === "harness") return port;
    } catch {
      // Port is not serving our app.
    }
  }
  return null;
}

function browserExecutable(): string | null {
  for (const candidate of EDGE_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

export function openAppWindow(url: string): void {
  const executable = browserExecutable();
  if (executable) {
    try {
      const child = spawn(
        executable,
        [`--app=${url}`, "--window-size=1440,940", "--window-position=120,60"],
        { detached: true, stdio: "ignore", windowsHide: false },
      );
      child.unref();
      return;
    } catch {
      // Fall through to the default browser.
    }
  }

  try {
    let child;
    if (process.platform === "win32") {
      child = spawn("cmd", ["/c", "start", "", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    } else if (process.platform === "darwin") {
      child = spawn("open", [url], { detached: true, stdio: "ignore" });
    } else {
      child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
    }
    child.unref();
  } catch {
    // The caller prints the URL so it can still be opened manually.
  }
}
