/** Pi's RPC loop over one session, with its process bindings as parameters; see `pi-rpc-mode.js`. */
import type { AgentSessionRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

export interface PiRpcModeBindings {
  /** The conversation's command bytes: LF-framed JSON, ended when the client closes its input. */
  readonly input: NodeJS.ReadableStream;
  /** One serialized record, LF included. */
  readonly output: (line: string) => void;
  /** The loop ended with this exit code; may be called again with 143 while a shutdown runs. */
  readonly end: (exitCode: number) => void;
  /** Aborting it shuts the loop down as SIGTERM does Pi's CLI (exit code 143). */
  readonly terminate: AbortSignal;
}

/** Never resolves; rejects only when the session's first extension binding fails. */
export function runRpcMode(
  runtimeHost: AgentSessionRuntime,
  bindings: PiRpcModeBindings,
): Promise<never>;

/** The hidden, empty custom message that starts a `karst_retry` run. */
export const KARST_RETRY_CUSTOM_TYPE: "karst-key-retry";

/** The hidden, empty custom message that starts a person's `karst_retry` run (`by: "person"`). */
export const KARST_PERSON_RETRY_CUSTOM_TYPE: "karst-retry";

/**
 * The messages a transcript shows for a session's projection: `context`, plus each failed or
 * stopped reply `karst_retry` took out of it, where it was.
 */
export function shownMessages<Message>(
  projection: ReturnType<SessionManager["buildSessionProjection"]>,
  context: readonly Message[],
): readonly Message[];
