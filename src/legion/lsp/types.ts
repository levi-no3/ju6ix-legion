/**
 * LSP vocabulary.
 *
 * Legion models the protocol in terms of the few operations a coding agent
 * needs: definitions, hover text, diagnostics, and document synchronization.
 * Positions are zero-based on the wire; the model-facing tool converts.
 *
 * @module legion/lsp/types
 */

export type LspServerStatus = "stopped" | "starting" | "running" | "failed";

/** Zero-based line/character position (UTF-16 code units). */
export interface LspPosition {
  line: number;
  character: number;
}

/** Half-open range on the wire. */
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** One resolved location. */
export interface LspLocation {
  uri: string;
  range: LspRange;
}

/** Severity mirrors the protocol: 1 error, 2 warning, 3 information, 4 hint. */
export type LspSeverity = 1 | 2 | 3 | 4;

export interface LspDiagnostic {
  uri: string;
  range: LspRange;
  severity: LspSeverity;
  message: string;
  source?: string;
  code?: string | number;
}

export interface LspHover {
  contents: string;
  range?: LspRange;
}

/** One configured language server. */
export interface LspServerConfig {
  /** Executable and arguments; never interpreted by a shell. */
  command: readonly string[];
  /** Working directory used for spawn and relative document paths. */
  cwd?: string;
  /** Extra environment entries merged after credential scrubbing. */
  env?: NodeJS.ProcessEnv;
  /** Workspace root URI sent during initialization. */
  rootUri?: string | null;
  /** Default language id for opened documents. */
  languageId?: string;
  /** Opaque `initializationOptions` payload. */
  initializationOptions?: unknown;
  /** Per-server request timeout override. */
  requestTimeoutMs?: number;
}

/** Construction options for {@link LspService}. */
export interface LspServiceOptions {
  /** Servers registered at construction time. */
  servers?: Readonly<Record<string, LspServerConfig>>;
  /** Default request timeout; defaults to 10 seconds. */
  requestTimeoutMs?: number;
  /** Largest decoded message; defaults to 16 MiB. */
  maxMessageBytes?: number;
  /** Extra environment entries for every spawned server. */
  env?: NodeJS.ProcessEnv;
  /** How long the tool waits for pushed diagnostics; defaults to 1 second. */
  diagnosticsWaitMs?: number;
}

/** A synchronized open document. */
export interface LspDocument {
  uri: string;
  languageId: string;
  version: number;
  text: string;
}

/** Public snapshot of one server instance. */
export interface LspInstanceInfo {
  id: string;
  status: LspServerStatus;
  capabilities: Record<string, unknown>;
  openDocuments: number;
  diagnosticFiles: number;
  error?: string;
}

export type LspErrorCode =
  | "LSP_INVALID_PROVIDER"
  | "LSP_CONFLICT"
  | "LSP_UNAVAILABLE"
  | "LSP_DISPOSED"
  | "LSP_UNSUPPORTED_OPERATION"
  | "LSP_MALFORMED_RESPONSE"
  | "LSP_PROTOCOL_ERROR"
  | "LSP_MESSAGE_TOO_LARGE"
  | "LSP_SERVER_EXITED"
  | "LSP_SPAWN_FAILED"
  | "LSP_SERVER_ERROR"
  | "LSP_UNSUPPORTED_ENCODING";
