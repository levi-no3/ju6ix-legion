#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import * as readline from "node:readline";
import { runTurn, type AgentRuntime, type TurnResult } from "./agent.js";
import {
  configFile,
  credentialWarning,
  isProviderName,
  loadConfig,
  maskKey,
  normalizeModelList,
  PROVIDERS,
  saveConfig,
  settingsFromConfig,
  settingsForProvider,
  type Config,
  type Settings,
} from "./config.js";
import { createProvider } from "./providers/index.js";
import { describeError } from "./providers/http.js";
import { startWebServer } from "./server.js";
import { createSession, listSessions, loadSession, latestSession, saveSession } from "./sessions.js";
import type { Provider, ProviderName, SessionData } from "./types.js";
import { ConsoleUi } from "./ui/console.js";
import { VERSION } from "./version.js";

class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

interface CliArgs {
  prompt?: string;
  print: boolean;
  continue: boolean;
  session?: string;
  model?: string;
  provider?: ProviderName;
  dir?: string;
  yolo: boolean;
  allowDestructive: boolean;
  help: boolean;
  version: boolean;
  listSessions: boolean;
  web: boolean;
  port?: number;
  noOpen: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    print: false,
    continue: false,
    yolo: false,
    allowDestructive: false,
    help: false,
    version: false,
    listSessions: false,
    web: false,
    noOpen: false,
  };
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index++) {
    let flag = argv[index];
    let inline: string | undefined;
    if (flag.startsWith("--") && flag.includes("=")) {
      const equals = flag.indexOf("=");
      inline = flag.slice(equals + 1);
      flag = flag.slice(0, equals);
    }

    if (index === 0 && (flag === "web" || flag === "serve") && inline === undefined) {
      args.web = true;
      continue;
    }

    const takeValue = (name: string): string => {
      if (inline !== undefined) return inline;
      const next = argv[++index];
      if (next === undefined) throw new CliError(`Missing value for ${name}`);
      return next;
    };

    switch (flag) {
      case "-h":
      case "--help":
        args.help = true;
        break;
      case "-v":
      case "--version":
        args.version = true;
        break;
      case "-p":
      case "--print":
        args.prompt = takeValue(flag);
        args.print = true;
        break;
      case "-m":
      case "--model":
        args.model = takeValue(flag);
        break;
      case "--provider": {
        const provider = takeValue(flag);
        if (!isProviderName(provider)) {
          throw new CliError(`Unknown provider "${provider}". Use ollama, openai, or anthropic.`);
        }
        args.provider = provider;
        break;
      }
      case "-d":
      case "--dir":
        args.dir = takeValue(flag);
        break;
      case "-c":
      case "--continue":
        args.continue = true;
        break;
      case "--session":
        args.session = takeValue(flag);
        break;
      case "--list-sessions":
        args.listSessions = true;
        break;
      case "-y":
      case "--yolo":
        args.yolo = true;
        break;
      case "--allow-destructive":
        args.allowDestructive = true;
        break;
      case "--port": {
        const value = Number(takeValue(flag));
        if (!Number.isInteger(value) || value < 1024 || value > 65_535) {
          throw new CliError("--port must be an integer between 1024 and 65535.");
        }
        args.port = value;
        break;
      }
      case "--no-open":
        args.noOpen = true;
        break;
      default:
        if (flag.startsWith("-")) throw new CliError(`Unknown option: ${flag}`);
        positional.push(flag);
    }
  }

  if (args.session && args.continue) {
    throw new CliError("Use either --session or --continue, not both.");
  }
  if (args.web && positional.length > 0) {
    throw new CliError("The web command does not take positional arguments.");
  }
  if (positional.length > 0) {
    const text = positional.join(" ");
    args.prompt = args.prompt ? `${args.prompt} ${text}` : text;
  }
  return args;
}

function printHelp(): void {
  process.stdout.write(`Ju6ix Legion 1.0 - a terminal AI coding agent

Usage:
  harness                     Start an interactive session
  harness web                 Open the desktop web interface
  harness "message"           Start interactive and send a first message
  harness -p "message"        Run one prompt and exit
  harness --continue          Resume the latest session for this directory
  harness --session <id>      Resume a session by id or id prefix

Options:
      --port <number>         Web UI port (default: 4317)
      --no-open               Do not open the web UI automatically
  -p, --print <text>          One-shot mode
  -m, --model <name>          Override the model for this run
      --provider <name>       ollama, openai, or anthropic
  -d, --dir <path>            Workspace directory (default: current directory)
  -c, --continue              Resume the latest session for this directory
      --session <id>          Resume a specific session
      --list-sessions         List recent sessions and exit
  -y, --yolo                  Auto-approve non-destructive file writes and shell commands
      --allow-destructive    Opt into destructive commands without the forced guard
  -h, --help                  Show this help
  -v, --version               Show the version

Interactive commands:
  /help                       Show commands
  /model [name]               Show or change the model
  /provider [name]            Show or switch provider
  /new                        Start a new session
  /sessions                   List recent sessions
  /resume <id>                Resume a session
  /clear                      Clear conversation context
  /todos                      Show the current plan
  /config                     Show configuration
  /yolo [on|off]              Toggle auto-approval
  /exit                       Quit

Config: ${configFile()}
Environment overrides: HARNESS_PROVIDER, HARNESS_MODEL, HARNESS_BASE_URL,
HARNESS_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY.

If Ollama is running locally, first run configures it automatically.
`);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace("T", " ");
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatSessionList(
  sessions: Array<{
    id: string;
    title: string;
    updatedAt: string;
    provider: string;
    model: string;
    cwd: string;
    messageCount: number;
  }>,
): string {
  if (sessions.length === 0) return "No sessions yet.";
  const lines = ["Recent sessions:"];
  for (const session of sessions) {
    const title = session.title.length > 56 ? `${session.title.slice(0, 53)}...` : session.title;
    lines.push(
      `${session.id.slice(0, 8)}  ${formatDate(session.updatedAt)}  ${session.provider}/${session.model}  ${title}  ${session.cwd}`,
    );
  }
  return lines.join("\n");
}

function makeAsker(rl: readline.Interface): (prompt: string) => Promise<string> {
  let closed = false;
  rl.on("close", () => {
    closed = true;
  });
  return (prompt: string): Promise<string> => {
    if (closed) return Promise.reject(new Error("Input closed."));
    return new Promise<string>((resolve, reject) => {
      const onClose = (): void => reject(new Error("Input closed."));
      rl.once("close", onClose);
      rl.question(prompt, (answer) => {
        rl.off("close", onClose);
        resolve(answer);
      });
    });
  };
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function resolveDirectory(input?: string): Promise<string> {
  const target = path.resolve(input ?? process.cwd());
  if (!(await isDirectory(target))) throw new CliError(`Not a directory: ${target}`);
  return target;
}

interface AppState {
  config: Config;
  settings: Settings;
  session: SessionData;
  provider: Provider;
  cwd: string;
  approvedTools: Set<string>;
}

function runtimeFor(app: AppState, ui: ConsoleUi, signal: AbortSignal): AgentRuntime {
  return {
    settings: app.settings,
    provider: app.provider,
    ui,
    cwd: app.cwd,
    signal,
    approvedTools: app.approvedTools,
    saveSession: () => saveSession(app.session),
  };
}

function formatConfig(app: AppState): string {
  return [
    `Config: ${configFile()}`,
    `Provider: ${app.settings.provider}`,
    `Model: ${app.settings.model}`,
    `Base URL: ${app.settings.baseUrl}`,
    `API key: ${maskKey(app.settings.apiKey)}`,
    `Context window: ${app.settings.contextWindow} tokens`,
    `Temperature: ${app.settings.temperature}`,
    `Max output tokens: ${app.settings.maxTokens}`,
    `Effort: ${app.settings.effort}`,
    `Max steps per turn: ${app.settings.maxSteps}`,
    `Approval mode: ${app.settings.approval.mode}`,
    `Session: ${app.session.id} (${app.session.title})`,
  ].join("\n");
}

function formatTodos(session: SessionData): string {
  if (session.todos.length === 0) return "No tasks.";
  return session.todos
    .map((todo) => {
      const box = todo.status === "completed" ? "[x]" : todo.status === "in_progress" ? "[~]" : "[ ]";
      return `${box} ${todo.content}`;
    })
    .join("\n");
}

async function handleCommand(line: string, app: AppState, ui: ConsoleUi): Promise<boolean> {
  const trimmed = line.trim();
  const space = trimmed.indexOf(" ");
  const command = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
  const rest = space === -1 ? "" : trimmed.slice(space + 1).trim();

  switch (command) {
    case "/exit":
    case "/quit":
      return false;
    case "/help":
      printHelp();
      return true;
    case "/model": {
      if (!rest) {
        ui.notice(`${app.settings.model} (${app.settings.provider}), context window ${app.settings.contextWindow}`);
        return true;
      }
      const profile = app.config.providers[app.settings.provider];
      if (!Array.isArray(profile.models) || profile.models.length === 0) {
        profile.models = normalizeModelList([], profile.model);
      }
      if (!profile.models.includes(rest)) profile.models.push(rest);
      profile.model = rest;
      await saveConfig(app.config);
      app.settings = { ...app.settings, model: rest };
      app.provider = createProvider(app.settings);
      app.session.provider = app.settings.provider;
      app.session.model = rest;
      await saveSession(app.session);
      ui.notice(`Model set to ${rest}.`);
      return true;
    }
    case "/provider": {
      if (!rest) {
        const lines = ["Providers:"];
        for (const name of PROVIDERS) {
          const profile = app.config.providers[name];
          const key =
            profile.apiKey ||
            (name === "openai"
              ? process.env.OPENAI_API_KEY
              : name === "anthropic"
                ? process.env.ANTHROPIC_API_KEY
                : "") ||
            "";
          const marker = name === app.settings.provider ? "*" : " ";
          const status = name === "ollama" ? "local" : key ? "key set" : "no key";
          lines.push(`${marker} ${name}  ${profile.model}  ${status}`);
        }
        ui.notice(lines.join("\n"));
        return true;
      }
      if (!isProviderName(rest)) {
        ui.error(`Unknown provider "${rest}". Use ollama, openai, or anthropic.`);
        return true;
      }
      app.config.provider = rest;
      await saveConfig(app.config);
      app.settings = settingsForProvider(app.settings, app.config, rest);
      app.provider = createProvider(app.settings);
      app.session.provider = app.settings.provider;
      app.session.model = app.settings.model;
      await saveSession(app.session);
      const warning = credentialWarning(app.settings);
      if (warning) ui.notice(`Warning: ${warning}`);
      ui.notice(`Provider set to ${rest} (${app.settings.model}).`);
      return true;
    }
    case "/new": {
      await saveSession(app.session);
      app.session = createSession(app.settings.provider, app.settings.model, app.cwd);
      app.approvedTools.clear();
      await saveSession(app.session);
      ui.notice(`New session ${app.session.id.slice(0, 8)}.`);
      return true;
    }
    case "/sessions": {
      const sessions = await listSessions(20);
      ui.notice(formatSessionList(sessions));
      return true;
    }
    case "/resume": {
      if (!rest) {
        ui.notice("Usage: /resume <session id or prefix>");
        return true;
      }
      await saveSession(app.session);
      const session = await loadSession(rest);
      let cwd = session.cwd;
      if (!(await isDirectory(cwd))) {
        ui.notice(`Session directory ${cwd} is missing; using ${app.cwd}.`);
        cwd = app.cwd;
      }
      session.cwd = cwd;
      app.session = session;
      app.cwd = cwd;
      app.settings = settingsForProvider(app.settings, app.config, session.provider, session.model);
      app.provider = createProvider(app.settings);
      app.session.provider = app.settings.provider;
      app.session.model = app.settings.model;
      app.approvedTools.clear();
      ui.notice(`Resumed ${session.id.slice(0, 8)}: ${session.title} (${session.messages.length} messages, ${app.settings.provider}/${app.settings.model}).`);
      return true;
    }
    case "/clear": {
      app.session.messages = [];
      app.session.todos = [];
      app.approvedTools.clear();
      await saveSession(app.session);
      ui.notice("Context cleared.");
      return true;
    }
    case "/todos":
      ui.notice(formatTodos(app.session));
      return true;
    case "/config":
      ui.notice(formatConfig(app));
      return true;
    case "/yolo": {
      let enabled: boolean;
      if (!rest) enabled = app.settings.approval.mode !== "yolo";
      else if (["on", "true", "yes", "1"].includes(rest.toLowerCase())) enabled = true;
      else if (["off", "false", "no", "0"].includes(rest.toLowerCase())) enabled = false;
      else {
        ui.notice("Usage: /yolo [on|off]");
        return true;
      }
      const approval = { mode: enabled ? ("yolo" as const) : ("ask" as const), allow: [...app.settings.approval.allow], allowDestructive: app.settings.approval.allowDestructive };
      app.settings = { ...app.settings, approval };
      app.config.approval = approval;
      await saveConfig(app.config);
      ui.notice(
        enabled
          ? "Approval mode is yolo: non-destructive tool calls will run without asking. Destructive commands still require confirmation."
          : "Approval mode is ask: writes and shell commands require approval.",
      );
      return true;
    }
    default:
      ui.notice(`Unknown command ${command}. Use /help to see available commands.`);
      return true;
  }
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Error: ${describeError(error)}\nRun harness --help for usage.\n`);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    printHelp();
    return;
  }
  if (args.version) {
    process.stdout.write(`Ju6ix Legion 1.0 (${VERSION})\n`);
    return;
  }
  if (args.listSessions) {
    process.stdout.write(`${formatSessionList(await listSessions(25))}\n`);
    return;
  }

  if (args.web) {
    const cwd = await resolveDirectory(args.dir);
    const handle = await startWebServer({ port: args.port, open: !args.noOpen, cwd });
    process.stdout.write(
      `${handle.reused ? "Ju6ix Legion 1.0 is already running" : "Ju6ix Legion 1.0 web running"} at ${handle.url}\n`,
    );
    if (args.noOpen) process.stdout.write("Open that URL in a browser to use it.\n");
    if (!handle.reused) {
      let closing = false;
      const shutdown = async (): Promise<void> => {
        if (closing) return;
        closing = true;
        await handle.close();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
    }
    return;
  }

  const stdinTTY = Boolean(process.stdin.isTTY);
  let prompt = args.prompt;
  if (!prompt && !stdinTTY) {
    prompt = (await readAllStdin()).trim();
  }
  const interactiveMode = !args.print && stdinTTY && Boolean(process.stdout.isTTY);
  if (!interactiveMode && !prompt?.trim()) {
    process.stderr.write('No prompt provided. Use -p "..." or pipe text into harness.\n');
    process.exitCode = 2;
    return;
  }

  const loadedConfig = await loadConfig();
  const config = loadedConfig.config;
  const baseCwd = await resolveDirectory(args.dir);

  let session: SessionData | null = null;
  if (args.session) {
    session = await loadSession(args.session);
  } else if (args.continue) {
    session = await latestSession(baseCwd);
  }

  let cwd = baseCwd;
  if (session) {
    if (args.dir) {
      session.cwd = cwd;
    } else if (await isDirectory(session.cwd)) {
      cwd = session.cwd;
    } else {
      session.cwd = cwd;
    }
  }

  let settings = settingsFromConfig(config);
  if (session) settings = settingsForProvider(settings, config, session.provider, session.model);
  if (args.provider) settings = settingsForProvider(settings, config, args.provider);
  if (args.model) settings = { ...settings, model: args.model.trim() };
  if (args.yolo) settings = { ...settings, approval: { mode: "yolo", allow: [...settings.approval.allow], allowDestructive: settings.approval.allowDestructive } };
  if (args.allowDestructive) settings = { ...settings, approval: { ...settings.approval, allowDestructive: true } };

  if (!session) session = createSession(settings.provider, settings.model, cwd);
  session.provider = settings.provider;
  session.model = settings.model;

  const rlOutput = interactiveMode ? process.stdout : process.stderr;
  let rl: readline.Interface | null = null;
  if (stdinTTY) {
    rl = readline.createInterface({
      input: process.stdin,
      output: rlOutput,
      terminal: Boolean(rlOutput.isTTY),
      historySize: 200,
    });
  }
  const ask = rl
    ? makeAsker(rl)
    : async (): Promise<string> => {
        throw new Error("Input is not interactive.");
      };
  const ui = new ConsoleUi({
    interactive: stdinTTY,
    ask,
    status: interactiveMode ? process.stdout : process.stderr,
    textOut: process.stdout,
  });

  const info = (message: string): void => {
    if (interactiveMode) process.stdout.write(`${message}\n`);
    else process.stderr.write(`${message}\n`);
  };

  if (loadedConfig.created) {
    info(`Created config at ${configFile()}`);
    if (loadedConfig.detectedModel) {
      info(`Detected Ollama using ${loadedConfig.detectedModel}.`);
    }
  }
  for (const warning of loadedConfig.warnings) info(`Warning: ${warning}`);
  const missingCredentials = credentialWarning(settings);
  if (missingCredentials) info(`Warning: ${missingCredentials}`);

  const app: AppState = {
    config,
    settings,
    session,
    provider: createProvider(settings),
    cwd,
    approvedTools: new Set<string>(settings.approval.allow),
  };

  if (!interactiveMode) {
    const controller = new AbortController();
    const onSigint = (): void => {
      controller.abort();
      if (ui.isAwaitingApproval() && rl) rl.write("n\n");
    };
    if (rl) rl.on("SIGINT", onSigint);
    else process.once("SIGINT", onSigint);

    let result: TurnResult = { ok: false, aborted: false };
    try {
      result = await runTurn(session, prompt ?? "", runtimeFor(app, ui, controller.signal));
    } finally {
      if (rl) rl.off("SIGINT", onSigint);
      else process.off("SIGINT", onSigint);
      try {
        await saveSession(session);
      } catch (error) {
        ui.error(`Could not save session: ${describeError(error)}`);
      }
      rl?.close();
    }
    if (!result.ok) process.exitCode = result.aborted ? 130 : 1;
    return;
  }

  info(`Ju6ix Legion 1.0  Ã‚Â·  ${settings.model} (${settings.provider})`);
  info(`cwd ${cwd}`);
  if (args.continue && !args.session && session.messages.length === 0) {
    info("No previous session for this directory; starting a new one.");
  } else if (args.session || args.continue) {
    info(`Resumed ${session.id.slice(0, 8)}: ${session.title} (${session.messages.length} messages)`);
  }
  info("/help for commands, /exit to quit\n");

  let busy = false;
  let activeAbort: AbortController | null = null;
  let lastSigint = 0;
  let alive = true;

  const execute = async (text: string): Promise<void> => {
    busy = true;
    const controller = new AbortController();
    activeAbort = controller;
    try {
      await runTurn(app.session, text, runtimeFor(app, ui, controller.signal));
    } catch (error) {
      ui.error(describeError(error));
    } finally {
      busy = false;
      activeAbort = null;
    }
  };

  rl?.on("SIGINT", () => {
    if (busy) {
      process.stdout.write("\n");
      activeAbort?.abort();
      if (ui.isAwaitingApproval() && rl) rl.write("n\n");
      return;
    }
    const now = Date.now();
    if (now - lastSigint < 1500) {
      rl?.close();
      return;
    }
    lastSigint = now;
    process.stdout.write("\n(Use /exit or Ctrl+D to quit)\n");
    rl?.prompt();
  });

  if (prompt?.trim()) {
    process.stdout.write(`Ã¢ÂÂ¯ ${prompt.trim()}\n`);
    await execute(prompt);
  }

  while (alive) {
    let line: string | null;
    try {
      line = await ask("Ã¢ÂÂ¯ ");
    } catch {
      line = null;
    }
    if (line === null) break;
    const text = line.trim();
    if (!text) continue;

    if (text.startsWith("/")) {
      try {
        alive = await handleCommand(text, app, ui);
      } catch (error) {
        ui.error(describeError(error));
      }
      continue;
    }

    await execute(text);
  }

  try {
    await saveSession(app.session);
  } catch (error) {
    ui.error(`Could not save session: ${describeError(error)}`);
  }
  ui.notice(`Session ${app.session.id.slice(0, 8)} saved.`);
  rl?.close();
}

main().catch((error) => {
  process.stderr.write(`Error: ${describeError(error)}\n`);
  process.exitCode = 1;
});
