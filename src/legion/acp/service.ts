/**
 * ACP over a byte stream pair (stdio by default).
 *
 * The service owns framing and turn-taking; all agent behavior is injected as
 * an {@link AcpSessionHandler}, which keeps the transport testable with
 * in-memory streams.
 *
 * @module legion/acp/service
 */

import type { Context } from "../kernel/context.js";
import { Service } from "../kernel/service.js";
import { AcpBridge } from "./bridge.js";
import { AcpMessageDecoder, encodeAcpMessage } from "./codec.js";
import type { AcpBridgeOptions } from "./types.js";

export interface AcpServiceOptions extends AcpBridgeOptions {
  /** Input stream used when `autoAttach` is true. */
  input?: NodeJS.ReadableStream;
  /** Output stream; defaults to `process.stdout`. */
  output?: NodeJS.WritableStream;
  /** Attach to `input` during construction; defaults to false. */
  autoAttach?: boolean;
}

/**
 * The `acp` service.
 */
export class AcpService extends Service {
  static provide = "acp";

  readonly bridge: AcpBridge;
  private readonly defaultOutput: NodeJS.WritableStream;
  private readonly maxMessageBytes: number | undefined;
  private detachInput: (() => void) | undefined;

  constructor(ctx: Context, options: AcpServiceOptions) {
    super(ctx);
    const { input, output, autoAttach, ...bridgeOptions } = options;
    this.defaultOutput = output ?? process.stdout;
    this.maxMessageBytes = options.maxMessageBytes;
    this.bridge = new AcpBridge({
      ...bridgeOptions,
      emit: (message) => this.write(message),
    });
    if (autoAttach === true) {
      if (input === undefined) {
        throw new TypeError("AcpService autoAttach requires an input stream.");
      }
      this.attach(input, output);
    }
    this.ctx.effect(() => () => {
      void this.close();
    });
  }

  /** True while an input stream is attached. */
  get attached(): boolean {
    return this.detachInput !== undefined;
  }

  /**
   * Read NDJSON requests from `input` and write responses to `output`.
   * Returns a disposer that stops reading without closing the bridge.
   */
  attach(input: NodeJS.ReadableStream, output: NodeJS.WritableStream = this.defaultOutput): () => void {
    if (this.detachInput !== undefined) {
      throw new Error("The ACP service is already attached.");
    }
    const decoder = new AcpMessageDecoder(
      this.maxMessageBytes === undefined ? {} : { maxMessageBytes: this.maxMessageBytes },
    );
    const onData = (chunk: Buffer | string): void => {
      let messages: unknown[];
      try {
        messages = decoder.push(chunk);
      } catch (error) {
        this.ctx.emit("acp/error", { error });
        return;
      }
      for (const message of messages) {
        void this.bridge.dispatch(message).then(
          (response) => {
            if (response !== undefined) this.write(response, output);
          },
          (error: unknown) => {
            this.ctx.emit("acp/error", { error });
          },
        );
      }
    };
    const onEnd = (): void => {
      this.detach();
    };
    const onError = (error: unknown): void => {
      this.ctx.emit("acp/error", { error });
    };
    input.on("data", onData);
    input.on("end", onEnd);
    input.on("error", onError);
    const detach = (): void => {
      if (this.detachInput !== detach) return;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      this.detachInput = undefined;
    };
    this.detachInput = detach;
    return detach;
  }

  /** Attach to the process's stdio pair. */
  connect(): () => void {
    return this.attach(process.stdin, this.defaultOutput);
  }

  /** Stop reading and abort any prompt still running. */
  detach(): void {
    this.detachInput?.();
  }

  /** Detach and release handler sessions. */
  async close(): Promise<void> {
    this.detach();
    await this.bridge.close();
  }

  private write(message: unknown, output: NodeJS.WritableStream = this.defaultOutput): void {
    output.write(encodeAcpMessage(message));
  }
}
