import { PassThrough } from "node:stream";

import type { LaunchInput, LaunchedProcess, ProcessExitState, ProcessLauncher } from "@karst/os";
import { describe, expect, it } from "vitest";

import { LspTransportError, createLspTransport, liveLspServers } from "../src/lsp-transport";

interface FakeLsp {
  readonly launcher: ProcessLauncher;
  readonly launches: LaunchInput[];
  readonly methods: string[];
  readonly messages: Array<{
    readonly id?: number;
    readonly method: string;
    readonly params?: unknown;
  }>;
  readonly signals: string[];
  exitWith(state: ProcessExitState): void;
  writeStderr(text: string): void;
}

/**
 * An in-process checker endpoint: the launched process's stdio are in-memory streams, and a minimal
 * JSON-RPC responder answers `initialize` and `shutdown` and exits on the `exit` notification.
 */
function fakeLsp(options: { readonly startError?: Error } = {}): FakeLsp {
  const launches: LaunchInput[] = [];
  const methods: string[] = [];
  const messages: Array<{
    readonly id?: number;
    readonly method: string;
    readonly params?: unknown;
  }> = [];
  const signals: string[] = [];
  let finish: (state: ProcessExitState) => void = () => undefined;
  let stderrStream: PassThrough | undefined;
  const launcher: ProcessLauncher = {
    launch(input) {
      launches.push(input);
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stderrStream = stderr;
      let state: ProcessExitState | undefined;
      const exit = new Promise<ProcessExitState>((resolve) => {
        finish = (next) => {
          if (state !== undefined) return;
          state = next;
          resolve(next);
        };
      });
      const send = (message: unknown): void => {
        const body = JSON.stringify(message);
        stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      };
      let buffer = Buffer.alloc(0);
      // A process that failed to start answers nothing.
      if (options.startError === undefined)
        stdin.on("data", (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk]);
          for (;;) {
            const headerEnd = buffer.indexOf("\r\n\r\n");
            if (headerEnd < 0) return;
            const length = Number(
              /Content-Length: (\d+)/u.exec(buffer.subarray(0, headerEnd).toString("ascii"))![1],
            );
            if (buffer.length < headerEnd + 4 + length) return;
            const message = JSON.parse(
              buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8"),
            ) as {
              readonly id?: number;
              readonly method: string;
              readonly params?: unknown;
            };
            buffer = buffer.subarray(headerEnd + 4 + length);
            methods.push(message.method);
            messages.push(message);
            if (message.method === "initialize") {
              send({
                jsonrpc: "2.0",
                method: "window/logMessage",
                params: { type: 3, message: "fake installedChecker ready" },
              });
              send({
                jsonrpc: "2.0",
                id: message.id,
                result: { capabilities: { diagnosticProvider: {} } },
              });
            } else if (message.method === "shutdown") {
              send({ jsonrpc: "2.0", id: message.id, result: null });
            } else if (message.method === "exit") {
              setImmediate(() => finish({ code: 0, signal: null }));
            }
          }
        });
      if (options.startError !== undefined) {
        queueMicrotask(() => finish({ code: null, signal: null, error: options.startError }));
      }
      const launched: LaunchedProcess = {
        processId: options.startError === undefined ? 4242 : undefined,
        stdin,
        stdout,
        stderr,
        writable: () => {
          throw new TypeError("no layout channels");
        },
        readable: () => {
          throw new TypeError("no layout channels");
        },
        exitState: () => state,
        exit,
        kill(signal) {
          if (state !== undefined || launched.processId === undefined) return false;
          signals.push(signal);
          return true;
        },
        async terminate() {
          return state;
        },
      };
      return launched;
    },
    signal: () => false,
  };
  return {
    launcher,
    launches,
    methods,
    messages,
    signals,
    exitWith: (state) => finish(state),
    writeStderr: (text) => stderrStream?.write(text),
  };
}

function installedChecker(path: string) {
  return {
    program: { kind: "executable", path } as const,
    args: ["--lsp", "--stdio"],
    label: "checker LSP",
  };
}

describe("checker LSP transport over an injected launcher", () => {
  it("completes initialize and shutdown over in-process stdio", async () => {
    const lsp = fakeLsp();
    const transport = createLspTransport(
      installedChecker("/opt/installedChecker/bin/tsc"),
      "/work",
      lsp.launcher,
    );
    expect(lsp.launches).toEqual([
      {
        program: { kind: "executable", path: "/opt/installedChecker/bin/tsc" },
        args: ["--lsp", "--stdio"],
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        cwd: "/work",
      },
    ]);
    await expect(transport.request("initialize", { processId: 1 })).resolves.toEqual({
      capabilities: { diagnosticProvider: {} },
    });
    expect(transport.drainLogMessages()).toEqual(["fake installedChecker ready"]);
    await transport.close();
    expect(transport.closed).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(lsp.methods).toEqual(["initialize", "shutdown", "exit"]);
    expect(lsp.messages.find((message) => message.method === "shutdown")?.params).toBeUndefined();
    // As with `ChildProcess.kill()`, close terminates the process it started once.
    expect(lsp.signals).toEqual(["SIGTERM"]);
    await expect(transport.request("shutdown", null)).rejects.toThrow(
      "checker LSP transport is closed",
    );
  });

  it("lists each live server with its launch and process id until its process exits", async () => {
    const lsp = fakeLsp();
    const before = liveLspServers().length;
    createLspTransport(installedChecker("/opt/installedChecker/bin/tsc"), "/work", lsp.launcher);
    const listed = liveLspServers();
    expect(listed).toHaveLength(before + 1);
    expect(listed.at(-1)).toEqual({
      launch: expect.any(Number),
      processId: 4242,
      label: "checker LSP",
    });
    const other = createLspTransport(installedChecker("/opt/b"), "/work", fakeLsp().launcher);
    expect(liveLspServers().at(-1)!.launch).toBeGreaterThan(listed.at(-1)!.launch);
    lsp.exitWith({ code: 0, signal: null });
    await new Promise((resolve) => setImmediate(resolve));
    expect(liveLspServers()).toHaveLength(before + 1);
    expect(liveLspServers().some((server) => server.launch === listed.at(-1)!.launch)).toBe(false);
    await other.close();
  });

  it("lists no server whose start failed", async () => {
    const before = liveLspServers().length;
    createLspTransport(
      installedChecker("/missing/tsc"),
      "/work",
      fakeLsp({ startError: new Error("spawn ENOENT") }).launcher,
    );
    expect(liveLspServers()).toHaveLength(before);
  });

  it("maps a failed start to the process failure", async () => {
    const lsp = fakeLsp({
      startError: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
    });
    const transport = createLspTransport(installedChecker("/missing/tsc"), "/work", lsp.launcher);
    const refused = await transport.request("initialize", {}).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(LspTransportError);
    expect((refused as Error).message).toBe("checker LSP process failed");
    expect((refused as Error).cause).toMatchObject({ code: "ENOENT" });
    expect(transport.closed).toBe(true);
  });

  it("rejects pending requests with the exit status and stderr on an unexpected exit", async () => {
    const lsp = fakeLsp();
    const transport = createLspTransport(
      installedChecker("/opt/installedChecker/bin/tsc"),
      "/work",
      lsp.launcher,
    );
    const pending = transport.request("textDocument/diagnostic", {});
    lsp.writeStderr("fatal: out of memory\n");
    await new Promise((resolve) => setImmediate(resolve));
    lsp.exitWith({ code: 3, signal: null });
    await expect(pending).rejects.toThrow(
      "checker LSP exited unexpectedly (3): fatal: out of memory",
    );
    await transport.close();
    expect(lsp.signals).toEqual([]);
  });
});
