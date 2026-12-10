// Fault injection into one browser runtime process Worker over Chrome's debugger. Every process
// Worker loads the same browser-node `node.js`, so a `select` expression evaluated in each picks
// the target. Process Workers return to their event loop between messages, so evaluation runs
// without pausing them. The injected code reports through a Runtime binding: a process's `console`
// is its Node stdout, which for a checker is the LSP stream.
// Needs the browser started with `--remote-debugging-port=<port>`.

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly sessionId?: string;
  readonly params?: { readonly name?: string; readonly payload?: string };
  readonly result?: unknown;
  readonly error?: { readonly message: string };
}

/** Selects the Strada checker's process Worker. */
export const STRADA_PROCESS_SELECTOR =
  'globalThis.process?.argv?.some((arg) => String(arg).endsWith("/strada-lsp-server.js")) === true';

/**
 * Fails the Strada server's diagnostic request for the candidate whose `modulePath` (project-relative,
 * e.g. `src/routes/index.tsx`) contains `sourceMarker`: the server's JSON parse throws, which it
 * treats as a protocol error and exits. Other requests and other documents are untouched. Calls
 * `receiptBinding` once with the request.
 */
export function stradaCandidateFailureExpression(
  modulePath: string,
  sourceMarker: string,
  receiptBinding: string,
): string {
  return `(() => {
    const parse = JSON.parse;
    const fs = process.getBuiltinModule("fs");
    JSON.parse = function (text, reviver) {
      const message = parse(text, reviver);
      const uri = message?.method === "textDocument/diagnostic" ? message.params?.textDocument?.uri : undefined;
      if (typeof uri === "string") {
        const path = decodeURIComponent(new URL(uri).pathname);
        if (path.endsWith(${JSON.stringify(`/${modulePath}`)}) && fs.readFileSync(path, "utf8").includes(${JSON.stringify(sourceMarker)})) {
          JSON.parse = parse;
          globalThis[${JSON.stringify(receiptBinding)}](JSON.stringify({ path, method: message.method,
            requestId: message.id }));
          throw new Error("injected Strada failure (D2)");
        }
      }
      return message;
    };
  })();`;
}

/**
 * Selects the Pi Worker: the service's guest thread running the release's `pi-worker.js`, where
 * every conversation's Karst extension runs the agent MCP proxy.
 */
export const PI_WORKER_SELECTOR =
  'globalThis.process?.argv?.some((arg) => String(arg).endsWith("/karst/dist/pi-worker.js")) === true';

/**
 * Selects the authoring thread of `worker` boundary mode: the service's guest thread running the
 * release's `authoring-worker.js`.
 */
export const AUTHORING_THREAD_SELECTOR =
  'globalThis.process?.argv?.some((arg) => String(arg).endsWith("/karst/dist/authoring-worker.js")) === true';

/**
 * Ends the selected thread at once with `process.exit(70)`, after it reports to `receiptBinding`;
 * the exit runs from a timer, outside any code the evaluation interrupted.
 */
export function threadExitExpression(receiptBinding: string): string {
  return `(() => {
    globalThis[${JSON.stringify(receiptBinding)}]("exiting");
    setTimeout(() => process.exit(70), 0);
  })();`;
}

/**
 * Ends the authoring thread with `process.exit(70)` while it prepares a candidate: when it sends
 * the checker's diagnostic request for `modulePath` (project-relative) whose file contains
 * `sourceMarker`, as `stradaCandidateFailureExpression` matches it on the server's side. The
 * request is sent and the exit runs from a timer, while the thread waits for the answer. Calls
 * `receiptBinding` once with the request.
 */
export function preparationExitExpression(
  modulePath: string,
  sourceMarker: string,
  receiptBinding: string,
): string {
  return `(() => {
    const stringify = JSON.stringify;
    const fs = process.getBuiltinModule("fs");
    JSON.stringify = function (value, ...rest) {
      const uri = value?.method === "textDocument/diagnostic" ? value.params?.textDocument?.uri : undefined;
      if (typeof uri === "string") {
        const path = decodeURIComponent(new URL(uri).pathname);
        if (path.endsWith(${JSON.stringify(`/${modulePath}`)}) && fs.readFileSync(path, "utf8").includes(${JSON.stringify(sourceMarker)})) {
          JSON.stringify = stringify;
          globalThis[${JSON.stringify(receiptBinding)}](stringify({ path, requestId: value.id }));
          setTimeout(() => process.exit(70), 0);
        }
      }
      return stringify.call(this, value, ...rest);
    };
  })();`;
}

/**
 * Loses one reply in the agent MCP proxy that Karst's Pi extension runs in the Pi Worker, as
 * `reply-dropping-agent-mcp-proxy.ts` does to `karst agent`'s proxy process: the first
 * `tools/call` of `bash` whose script contains `scriptMarker` is forwarded unchanged (the proxy
 * parses each client line with `JSON.parse`), and the service's reply to it reaches the bridge as a
 * JSON-RPC error (the proxy serializes each reply line with `JSON.stringify`). Calls
 * `receiptBinding` once with the lost reply.
 */
export function agentProxyReplyDropExpression(
  scriptMarker: string,
  receiptBinding: string,
): string {
  return `(() => {
    const parse = JSON.parse;
    const stringify = JSON.stringify;
    let dropping;
    JSON.parse = function (text, reviver) {
      const message = parse(text, reviver);
      const script = message?.jsonrpc === "2.0" && message.method === "tools/call" &&
        message.params?.name === "bash" ? message.params.arguments?.script : undefined;
      if (typeof script === "string" && script.includes(${JSON.stringify(scriptMarker)})) {
        JSON.parse = parse;
        dropping = stringify(message.id);
      }
      return message;
    };
    JSON.stringify = function (value, ...rest) {
      if (dropping !== undefined && value?.jsonrpc === "2.0" && value.method === undefined &&
        stringify(value.id) === dropping) {
        dropping = undefined;
        JSON.stringify = stringify;
        globalThis[${JSON.stringify(receiptBinding)}](stringify(value));
        return stringify({ jsonrpc: "2.0", id: value.id,
          error: { code: -32603, message: "test fault dropped this reply" } });
      }
      return stringify(value, ...rest);
    };
  })();`;
}

export interface WorkerFault {
  /** The first payload the selected Worker passed to the binding; closes the debugger connection. */
  receipt(timeoutMs: number): Promise<string>;
}

export async function injectWorkerFault(
  input: Readonly<{
    port: number;
    /** Candidate Workers: those whose URL contains this text. */
    urlIncludes: string;
    /** Evaluated in each candidate; exactly one must yield `true`. */
    select: string;
    expression: string;
    /** A Runtime binding installed in the selected Worker before `expression` runs. */
    binding: string;
    timeoutMs?: number;
    /** How long to wait for exactly one matching Worker to appear; default 30 000 ms. */
    targetWaitMs?: number;
  }>,
): Promise<WorkerFault> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  const version = (await (await fetch(`http://127.0.0.1:${input.port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let next = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let selectedSession: string | undefined;
  let received: ((payload: string) => void) | undefined;
  const receipt = new Promise<string>((resolve) => {
    received = resolve;
  });
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (
      message.method === "Runtime.bindingCalled" &&
      message.sessionId === selectedSession &&
      message.params?.name === input.binding &&
      typeof message.params.payload === "string"
    ) {
      received?.(message.params.payload);
      received = undefined;
    }
    if (message.id === undefined) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter?.reject(new Error(message.error.message));
    else waiter?.resolve(message.result);
  };
  const bounded = <T>(promise: Promise<T>, label: string, milliseconds = timeoutMs): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${milliseconds} ms`)),
          milliseconds,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };
  const send = <T>(
    method: string,
    params: object = {},
    sessionId?: string,
    milliseconds?: number,
  ): Promise<T> => {
    const id = ++next;
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return bounded(
      new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: (value) => resolve(value as T), reject });
      }),
      method,
      milliseconds,
    );
  };
  type Evaluated = { result?: { value?: unknown }; exceptionDetails?: { text: string } };
  try {
    // The caller cannot know the target is listed yet: a Worker may not have started, may be between
    // relaunches, or Chrome may not list it yet under load. Look again until the deadline; zero or
    // two-or-more selected at the deadline is still a refusal.
    const deadline = Date.now() + (input.targetWaitMs ?? 30_000);
    let selected: string[] = [];
    let seen: string[] = [];
    for (;;) {
      const { targetInfos } = await send<{
        targetInfos: { targetId: string; type: string; url: string }[];
      }>("Target.getTargets");
      const candidates = targetInfos.filter(
        (target) => target.type === "worker" && target.url.includes(input.urlIncludes),
      );
      seen = targetInfos.map((target) => `${target.type} ${target.url}`);
      selected = [];
      // A listed Worker can end before it is attached or detached (an old service's threads after
      // a restart): Chrome then refuses its target or session, and the search skips it.
      const detach = (sessionId: string) =>
        send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      for (const target of candidates) {
        const attached = await send<{ sessionId: string }>("Target.attachToTarget", {
          targetId: target.targetId,
          flatten: true,
        }).catch(() => undefined);
        if (attached === undefined) continue;
        const { sessionId } = attached;
        // A Worker that does not answer within the bound is busy, so it is not an idle checker.
        const evaluated = await send<Evaluated>(
          "Runtime.evaluate",
          { expression: input.select, returnByValue: true },
          sessionId,
          3_000,
        ).catch(() => undefined);
        if (evaluated?.result?.value === true) selected.push(sessionId);
        else await detach(sessionId);
      }
      if (selected.length === 1) break;
      for (const sessionId of selected) await detach(sessionId);
      if (Date.now() >= deadline) {
        throw new Error(
          `expected one Worker matching ${input.select}, found ${selected.length} of ${candidates.length}; targets: ${JSON.stringify(seen)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    selectedSession = selected[0]!;
    // Binding calls are reported only while the Runtime domain is enabled.
    await send("Runtime.enable", {}, selectedSession);
    await send("Runtime.addBinding", { name: input.binding }, selectedSession);
    const evaluated = await send<Evaluated>(
      "Runtime.evaluate",
      { expression: input.expression },
      selectedSession,
    );
    if (evaluated.exceptionDetails !== undefined) {
      throw new Error(`Worker evaluation threw: ${evaluated.exceptionDetails.text}`);
    }
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    async receipt(milliseconds: number): Promise<string> {
      try {
        return await bounded(receipt, `${input.binding} receipt`, milliseconds);
      } finally {
        socket.close();
      }
    },
  };
}
