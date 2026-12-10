import type { LaunchProgram, ProcessLauncher } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";

interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: number | string;
  readonly result?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
}

interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number | string;
  readonly method: string;
  readonly params?: unknown;
}

interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

type JsonRpcMessage = JsonRpcResponse | JsonRpcRequest | JsonRpcNotification;

export class LspTransportError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LspTransportError";
  }
}

export interface LspTransport {
  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  drainLogMessages(): readonly string[];
  close(): Promise<void>;
  readonly closed: boolean;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly cleanup: () => void;
}

function abortError(label: string): Error {
  const error = new Error(`${label} request was cancelled`);
  error.name = "AbortError";
  return error;
}

/** The process serving LSP over stdio, and the name its errors carry. */
export interface LspServerLaunchV1 {
  readonly program: LaunchProgram;
  readonly args: readonly string[];
  /** Error prefix, for example `"tsrs LSP"`. */
  readonly label: string;
}

/** A checker LSP process started on this thread that has not exited. */
export interface LiveLspServerV1 {
  /** This thread's launch count when it started: its key, never its OS pid. */
  readonly launch: number;
  readonly processId: number;
  readonly label: string;
}

let launches = 0;
const LIVE_SERVERS = new Set<LiveLspServerV1>();

/** The checker processes this thread started that have not exited, oldest first (Helm's Resources tab). */
export function liveLspServers(): readonly LiveLspServerV1[] {
  return [...LIVE_SERVERS];
}

/** Minimal stdio JSON-RPC transport for the selected checker's LSP process. */
export function createLspTransport(
  server: LspServerLaunchV1,
  cwd: string,
  launcher: ProcessLauncher = nodeProcessLauncher,
): LspTransport {
  const { label } = server;
  const child = launcher.launch({
    program: server.program,
    args: server.args,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    cwd,
  });
  if (child.processId !== undefined) {
    const live = Object.freeze({ launch: ++launches, processId: child.processId, label });
    LIVE_SERVERS.add(live);
    void child.exit.then(() => LIVE_SERVERS.delete(live));
  }
  const { stdin, stdout, stderr: errors } = child;
  if (stdin === undefined || stdout === undefined || errors === undefined) {
    child.kill("SIGKILL");
    throw new LspTransportError(`${label} stdio was not created`);
  }
  // `ChildProcess.killed`: a termination signal was delivered by this transport.
  let killed = false;
  const kill = (): void => {
    if (child.kill("SIGTERM")) killed = true;
  };
  let buffer = Buffer.alloc(0);
  let nextId = 0;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let stderr = "";
  const logs: string[] = [];
  const pending = new Map<number | string, PendingRequest>();

  const rejectPending = (reason: unknown): void => {
    for (const request of pending.values()) {
      request.cleanup();
      request.reject(reason);
    }
    pending.clear();
  };

  const write = (message: JsonRpcMessage): void => {
    if (closed || stdin.destroyed) {
      throw new LspTransportError(`${label} transport is closed`);
    }
    const body = JSON.stringify(message);
    stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };

  const fail = (message: string, cause?: unknown): void => {
    if (closed) return;
    closed = true;
    const error = new LspTransportError(message, cause === undefined ? undefined : { cause });
    rejectPending(error);
    kill();
  };

  const reply = (id: number | string, result: unknown): void => {
    write({ jsonrpc: "2.0", id, result });
  };

  const handle = (message: JsonRpcMessage): void => {
    if ("method" in message) {
      if ("id" in message) {
        if (message.method === "workspace/configuration") {
          reply(message.id, []);
          return;
        }
        if (
          message.method === "client/registerCapability" ||
          message.method === "client/unregisterCapability"
        ) {
          reply(message.id, null);
          return;
        }
        if (message.method === "workspace/diagnostic/refresh") {
          reply(message.id, null);
          return;
        }
        fail(`${label} requested unsupported method ${JSON.stringify(message.method)}`);
        return;
      }
      if (message.method === "window/logMessage") {
        const params = message.params as { readonly message?: unknown } | undefined;
        if (typeof params?.message !== "string") {
          fail(`${label} log notification changed shape`);
          return;
        }
        logs.push(params.message);
        return;
      }
      fail(`${label} sent unsupported notification ${JSON.stringify(message.method)}`);
      return;
    }
    const request = pending.get(message.id);
    if (request === undefined) {
      fail(`${label} returned an unknown response id`);
      return;
    }
    pending.delete(message.id);
    request.cleanup();
    if (message.error !== undefined) {
      const detail = message.error.message;
      request.reject(
        new LspTransportError(
          `${label} request failed: ${
            typeof detail === "string"
              ? detail
              : detail === undefined
                ? "unknown error"
                : JSON.stringify(detail)
          }`,
        ),
      );
      return;
    }
    request.resolve(message.result);
  };

  stdout.on("data", (chunk: Buffer) => {
    if (closed) return;
    buffer = Buffer.concat([buffer, chunk]);
    try {
      while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString("ascii");
        const match = /(?:^|\r\n)Content-Length: (\d+)(?:\r\n|$)/iu.exec(header);
        if (match === null) throw new Error("missing Content-Length");
        const length = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (!Number.isSafeInteger(length) || length < 0) throw new Error("invalid Content-Length");
        if (buffer.length < bodyStart + length) return;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
        buffer = buffer.subarray(bodyStart + length);
        handle(JSON.parse(body) as JsonRpcMessage);
      }
    } catch (error) {
      fail(`${label} protocol drift`, error);
    }
  });
  errors.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  stdin.on("error", (error) => fail(`${label} input stream failed`, error));
  // A failed start resolves `exit` with its error, as `ChildProcess` emitted `error`.
  void child.exit.then(({ code, signal, error }) => {
    if (error !== undefined) {
      fail(`${label} process failed`, error);
      return;
    }
    if (closed) return;
    closed = true;
    rejectPending(
      new LspTransportError(
        `${label} exited unexpectedly (${code ?? signal ?? "unknown"})${stderr === "" ? "" : `: ${stderr.trim()}`}`,
      ),
    );
  });

  const transport: LspTransport = {
    request(method, params, signal) {
      if (closed) return Promise.reject(new LspTransportError(`${label} transport is closed`));
      if (signal?.aborted === true) return Promise.reject(abortError(label));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const onAbort = (): void => {
          const request = pending.get(id);
          if (request === undefined) return;
          pending.delete(id);
          request.cleanup();
          try {
            write({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } });
          } catch {
            // The caller closes the uncertain backend after this rejection.
          }
          reject(abortError(label));
        };
        const cleanup = (): void => signal?.removeEventListener("abort", onAbort);
        pending.set(id, { resolve, reject, cleanup });
        signal?.addEventListener("abort", onAbort, { once: true });
        try {
          write({ jsonrpc: "2.0", id, method, params });
        } catch (error) {
          pending.delete(id);
          cleanup();
          reject(error);
        }
      });
    },
    notify(method, params) {
      write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
    },
    drainLogMessages() {
      return Object.freeze(logs.splice(0));
    },
    async close() {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        if (!closed) {
          try {
            await transport.request("shutdown", undefined);
            transport.notify("exit");
          } catch {
            // Closing is best-effort after a failed or drifting process.
          }
        }
        closed = true;
        rejectPending(new LspTransportError(`${label} transport is closed`));
        if (!killed) kill();
      })();
      return closePromise;
    },
    get closed() {
      return closed;
    },
  };
  return transport;
}
