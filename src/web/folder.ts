import { spawn } from "node:child_process";

export async function pickFolder(): Promise<string | null> {
  if (process.platform !== "win32") return null;

  const script = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
    "$d.Description = 'Choose a workspace folder for Ju6ix Legion 1.0';",
    "$d.ShowNewFolderButton = $true;",
    "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {",
    "  [Console]::Out.WriteLine($d.SelectedPath)",
    "}",
  ].join(" ");

  return new Promise<string | null>((resolve) => {
    const child = spawn("powershell.exe", ["-STA", "-NoLogo", "-NoProfile", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, 120_000);
    timer.unref?.();

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", () => finish(null));
    child.on("close", () => {
      const selected = stdout.trim();
      finish(selected || null);
    });
  });
}
