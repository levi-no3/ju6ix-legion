import test from "node:test";
import assert from "node:assert/strict";
import { classifyDestructiveCommand, shellApprovalScope } from "../src/tools/shell-safety.js";
import {
  buildPowerShellCommand,
  buildShellScript,
  POWERSHELL_PROLOGUE,
  shellTool,
} from "../src/tools/shell.js";
import { createSession } from "../src/sessions.js";
import { ConsoleUi } from "../src/ui/console.js";

function fakeStream(): NodeJS.WriteStream {
  return { isTTY: false, write: () => true } as unknown as NodeJS.WriteStream;
}

test("destructive classifier covers bash and PowerShell patterns", () => {
  for (const command of [
    "rm -rf /",
    "Remove-Item -Recurse -Force C:\\Users",
    "ri -Recurse -Force .\\dist",
    "gci -r | ri -f",
    "spps -Force -Name node",
    "del /f /s C:\\temp",
    "format C:",
    "Format-Volume -DriveLetter C -Confirm:$false",
    "git push --force origin main",
    "git reset --hard HEAD~3",
    "DROP DATABASE production",
    "reg delete HKLM\\Software\\Test /f",
    "sudo apt update",
    "taskkill /f /im explorer.exe",
  ]) {
    assert.equal(classifyDestructiveCommand(command).destructive, true, command);
  }
  assert.equal(classifyDestructiveCommand("git push origin main").destructive, false);
  assert.equal(classifyDestructiveCommand("echo hello").destructive, false);
});

test("shell scopes use the executable basename", () => {
  assert.equal(shellApprovalScope("git status"), "git");
  assert.equal(shellApprovalScope('"C:\\Program Files\\Git\\bin\\git.exe" status'), "git");
  assert.equal(shellApprovalScope("  npm --version"), "npm");
});

test("shell approval marks destructive commands as forced", async (t) => {
  const cwd = process.cwd();
  const ctx = {
    cwd,
    session: createSession("ollama", "test", cwd),
    signal: new AbortController().signal,
  };
  const approval = await shellTool.approval?.(
    { command: "Remove-Item -Recurse -Force C:\\Users" },
    ctx,
  );
  assert.equal(approval?.required, true);
  assert.equal(approval?.force, true);
  assert.equal(approval?.destructive, true);
  assert.match(approval?.reason || "", /Destructive/);
  t.diagnostic("approval scope " + (approval?.scopeLabel || ""));
});

test("destructive approval rejects a single-key y and accepts typed yes", async () => {
  const makeUi = (answer: string): ConsoleUi =>
    new ConsoleUi({
      interactive: true,
      ask: async () => answer,
      status: fakeStream(),
      textOut: fakeStream(),
    });
  const request = {
    tool: "shell",
    preview: "Remove-Item -Recurse -Force C:\\Users",
    destructive: true,
    force: true,
    allowAlways: false,
    reason: "Destructive command: recursive or forced delete",
  };
  assert.equal(await makeUi("y").approve(request), "deny");
  assert.equal(await makeUi("yes").approve(request), "once");
});

test("always approval prompt shows the actual scope", async () => {
  let promptText = "";
  const ui = new ConsoleUi({
    interactive: true,
    ask: async (prompt) => {
      promptText = prompt;
      return "always";
    },
    status: fakeStream(),
    textOut: fakeStream(),
  });
  const decision = await ui.approve({
    tool: "shell",
    preview: "git status",
    scope: "shell:git",
    scopeLabel: "'git *'",
    allowAlways: true,
  });
  assert.equal(decision, "always");
  assert.match(promptText, /\[a\]lways allow 'git \*'/i);
});

test("PowerShell prologue is present once and does not affect Unix commands", () => {
  const script = buildPowerShellCommand("Write-Output hi");
  assert.equal(script.split(POWERSHELL_PROLOGUE).length - 1, 1);
  assert.match(script, /\[Console\]::OutputEncoding/);
  assert.match(script, /\$OutputEncoding/);
  assert.match(script, /\$LASTEXITCODE/);
  assert.equal(buildShellScript("echo hi", "linux"), "echo hi");
});
