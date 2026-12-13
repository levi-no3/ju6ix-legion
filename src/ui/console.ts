import { makeColors, stripAnsi, type Colors } from "./ansi.js";
import type { ApprovalDecision, ApprovalRequest, ToolResult, Ui } from "../types.js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function oneLine(value: string, max = 160): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export class ConsoleUi implements Ui {
  private readonly status: NodeJS.WriteStream;
  private readonly textOut: NodeJS.WriteStream;
  private readonly colors: Colors;
  private readonly interactive: boolean;
  private readonly ask: (prompt: string) => Promise<string>;

  private spinnerTimer?: NodeJS.Timeout;
  private spinnerFrame = 0;
  private spinnerVisible = false;
  private spinnerLabel = "";
  private inText = false;
  private codeFence = false;
  private reasoningOpen = false;
  private awaitingApproval = false;

  constructor(options: {
    interactive: boolean;
    ask: (prompt: string) => Promise<string>;
    status?: NodeJS.WriteStream;
    textOut?: NodeJS.WriteStream;
  }) {
    this.status = options.status ?? process.stdout;
    this.textOut = options.textOut ?? process.stdout;
    this.interactive = options.interactive;
    this.ask = options.ask;
    const colorEnabled =
      this.interactive &&
      Boolean(this.status.isTTY) &&
      process.env.NO_COLOR === undefined &&
      process.env.TERM !== "dumb";
    this.colors = makeColors(colorEnabled);
  }

  isAwaitingApproval(): boolean {
    return this.awaitingApproval;
  }

  thinking(label: string): void {
    this.stopThinking();
    if (!this.interactive) {
      if (this.status === process.stderr) this.status.write(`${label}...\n`);
      return;
    }
    if (!this.status.isTTY) return;
    this.spinnerLabel = label;
    this.spinnerVisible = true;
    this.spinnerFrame = 0;
    const render = (): void => {
      const frame = SPINNER_FRAMES[this.spinnerFrame % SPINNER_FRAMES.length];
      this.spinnerFrame++;
      this.status.write(`\r\x1b[2K${this.colors.dim(`${frame} ${this.spinnerLabel}`)}`);
    };
    render();
    this.spinnerTimer = setInterval(render, 80);
    this.spinnerTimer.unref?.();
  }

  stopThinking(): void {
    if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = undefined;
    }
    if (this.spinnerVisible) {
      this.status.write("\r\x1b[2K");
      this.spinnerVisible = false;
    }
  }

  private closeReasoning(): void {
    if (!this.reasoningOpen) return;
    this.status.write("\n");
    this.reasoningOpen = false;
  }

  text(chunk: string): void {
    this.stopThinking();
    if (!chunk) return;
    this.closeReasoning();
    if (!this.inText) {
      chunk = chunk.replace(/^\n+/, "");
      if (!chunk) return;
      this.inText = true;
    }

    const parts = chunk.split("```");
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      if (part) this.textOut.write(this.codeFence ? this.colors.dim(part) : part);
      if (index < parts.length - 1) {
        this.textOut.write(this.colors.dim("```"));
        this.codeFence = !this.codeFence;
      }
    }
  }

  reasoning(chunk: string): void {
    this.stopThinking();
    if (!chunk) return;
    if (!this.reasoningOpen) {
      this.status.write(`\n${this.colors.dim("[reasoning] ")}`);
      this.reasoningOpen = true;
    }
    this.status.write(this.colors.dim(chunk));
  }

  endAssistant(): void {
    this.stopThinking();
    this.closeReasoning();
    if (this.inText) {
      this.textOut.write("\n");
      this.inText = false;
      this.codeFence = false;
    }
  }

  toolStart(name: string, preview: string): void {
    this.stopThinking();
    this.status.write(`\n${this.colors.cyan("●")} ${this.colors.bold(name)} ${this.colors.dim(oneLine(preview))}\n`);
  }

  toolResult(_name: string, result: ToolResult, durationMs: number): void {
    this.stopThinking();
    const icon = result.isError ? this.colors.red("✗") : this.colors.green("✓");
    const summary = oneLine(result.summary ?? (result.isError ? "failed" : "done"), 120);
    const duration = formatDuration(durationMs);
    this.status.write(
      `  ${icon} ${result.isError ? this.colors.red(summary) : summary}${duration ? this.colors.dim(` (${duration})`) : ""}\n`,
    );

    let display = result.display;
    if (!display && result.isError) display = result.content;
    if (!display) return;

    const cleaned = stripAnsi(display).replace(/\r\n/g, "\n");
    const lines = cleaned.split("\n");
    const shown = lines.slice(0, 24);
    for (const line of shown) {
      const text = line.length > 500 ? `${line.slice(0, 500)}...` : line;
      this.status.write(`  ${this.colors.dim("│")} ${result.isError ? this.colors.red(text) : this.colors.dim(text)}\n`);
    }
    if (lines.length > shown.length) {
      this.status.write(`  ${this.colors.dim(`│ ... ${lines.length - shown.length} more lines`)}\n`);
    }
  }

  notice(message: string): void {
    this.stopThinking();
    this.status.write(`${this.colors.dim(message)}\n`);
  }

  error(message: string): void {
    this.stopThinking();
    this.status.write(`${this.colors.red("Error:")} ${message}\n`);
  }

  async approve(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (!this.interactive) {
      this.notice("This action needs approval. Re-run interactively; --yolo only skips non-destructive prompts.");
      return "deny";
    }
    this.stopThinking();
    this.awaitingApproval = true;
    if (request.reason) {
      this.status.write(`\n${this.colors.red("Safety:")} ${request.reason}\n`);
    }
    if (request.details && request.details !== request.preview) {
      const details = stripAnsi(request.details).replace(/\r\n/g, "\n").split("\n").slice(0, 40);
      this.status.write(`\n${details.map((line) => `  ${this.colors.dim(line.slice(0, 500))}`).join("\n")}\n`);
    }
    const scope = oneLine(request.scopeLabel || request.scope || request.tool);
    const always = request.allowAlways !== false ? `[a]lways allow ${scope} / ` : "";
    const prompt = request.destructive
      ? `\n${this.colors.yellow("Allow destructive")} ${this.colors.bold(request.tool)} ${this.colors.dim(oneLine(request.preview))} ${this.colors.dim('Type "yes" to confirm / [N]o ')}`
      : `\n${this.colors.yellow("Allow")} ${this.colors.bold(request.tool)} ${this.colors.dim(oneLine(request.preview))} ${this.colors.dim(`[y]es / ${always}[N]o `)}`;
    try {
      const answer = (await this.ask(prompt)).trim().toLowerCase();
      if (request.destructive) return answer === "yes" ? "once" : "deny";
      if (answer === "y" || answer === "yes") return "once";
      if ((answer === "a" || answer === "always") && request.allowAlways !== false) return "always";
      return "deny";
    } catch {
      return "deny";
    } finally {
      this.awaitingApproval = false;
    }
  }
}
