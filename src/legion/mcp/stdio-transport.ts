import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { JsonRpcMessage, McpTransport } from "./types.js";

export interface StdioMcpTransportOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export class StdioMcpTransport implements McpTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly messageListeners = new Set<(message: JsonRpcMessage) => void>();
  private readonly closeListeners = new Set<(error?: Error) => void>();
  private readonly lines: readline.Interface;
  private closed = false;
  private stderr = "";

  constructor(command: string, args: readonly string[] = [], options: StdioMcpTransportOptions = {}) {
    this.child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.lines = readline.createInterface({ input: this.child.stdout });
    this.lines.on("line", (line) => this.receive(line));
    this.child.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-20_000);
    });
    this.child.on("error", (error) => this.emitClose(error));
    this.child.on("exit", (code, signal) => {
      const detail = this.stderr.trim();
      this.emitClose(
        code === 0
          ? undefined
          : new Error(`MCP server exited with ${signal ? `signal ${signal}` : `code ${code}`}${detail ? `: ${detail}` : ""}`),
      );
    });
  }

  send(message: JsonRpcMessage): void {
    if (this.closed) throw new Error("MCP stdio transport is closed.");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  onMessage(listener: (message: JsonRpcMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onClose(listener: (error?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    this.child.stdin.end();
    this.child.kill();
    this.messageListeners.clear();
    this.closeListeners.clear();
  }

  private receive(line: string): void {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    for (const listener of [...this.messageListeners]) {
      listener(message);
    }
  }

  private emitClose(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    for (const listener of [...this.closeListeners]) listener(error);
    this.messageListeners.clear();
    this.closeListeners.clear();
  }
}
