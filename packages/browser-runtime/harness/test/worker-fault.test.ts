import { createContext, runInContext } from "node:vm";

import { expect, it } from "vitest";

import {
  PI_WORKER_SELECTOR,
  STRADA_PROCESS_SELECTOR,
  agentProxyReplyDropExpression,
  stradaCandidateFailureExpression,
} from "../src/worker-fault.js";

it("selects only the Strada server process", () => {
  const select = (argv: readonly string[] | undefined) =>
    runInContext(
      STRADA_PROCESS_SELECTOR,
      createContext(argv === undefined ? {} : { process: { argv } }),
    );
  expect(
    select([
      "/runtime/node",
      "/workspace/node_modules/karst/dist/strada-lsp-server.js",
      "--compiler-directory",
      "/workspace/node_modules/typescript",
    ]),
  ).toBe(true);
  expect(select(["/runtime/node", "/runtime/karst/dist/bin.js", "start"])).toBe(false);
  expect(select(undefined)).toBe(false);
});

it("fails only the selected candidate's diagnostic request, leaving other traffic healthy", () => {
  const receipts: string[] = [];
  const files = new Map<string, string>();
  const context = createContext({
    URL,
    report: (payload: string) => receipts.push(payload),
    process: {
      getBuiltinModule: (name: string) => {
        expect(name).toBe("fs");
        return {
          readFileSync: (path: string) => {
            const text = files.get(path);
            if (text === undefined) throw new Error(`ENOENT ${path}`);
            return text;
          },
        };
      },
    },
  });
  runInContext(
    stradaCandidateFailureExpression("src/routes/index.tsx", "checker-failure", "report"),
    context,
  );
  const parse = (message: unknown): unknown => {
    context.input = JSON.stringify(message);
    return runInContext("JSON.parse(input)", context);
  };
  const diagnostic = (path: string): unknown => ({
    jsonrpc: "2.0",
    id: 42,
    method: "textDocument/diagnostic",
    params: { textDocument: { uri: `file://${path}` } },
  });
  const app = "/tmp/strada-scratch/src/routes/index.tsx";
  const other = "/tmp/strada-scratch/src/Other.tsx";

  files.set(app, 'data-revision="other-candidate"');
  files.set(other, 'data-revision="checker-failure"');
  expect(
    parse({ jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles", params: { changes: [] } }),
  ).toMatchObject({ method: "workspace/didChangeWatchedFiles" });
  expect(() => parse(diagnostic(app))).not.toThrow();
  expect(() => parse(diagnostic(other))).not.toThrow();
  files.set(app, 'data-revision="checker-failure"');
  expect(() => parse({ jsonrpc: "2.0", id: 41, method: "initialize", params: {} })).not.toThrow();
  expect(() => parse(diagnostic(app))).toThrow("injected Strada failure (D2)");
  expect(receipts.map((row) => JSON.parse(row))).toEqual([
    { path: app, method: "textDocument/diagnostic", requestId: 42 },
  ]);
  // One fault: the original parser is restored.
  expect(() => parse(diagnostic(app))).not.toThrow();
  expect(receipts).toHaveLength(1);
});

it("selects only the Pi Worker", () => {
  const select = (argv: readonly string[]) =>
    runInContext(PI_WORKER_SELECTOR, createContext({ process: { argv } }));
  expect(select(["node", "/runtime/karst/dist/pi-worker.js"])).toBe(true);
  expect(select(["node", "/runtime/karst/dist/bin.js", "start", "--port", "3000"])).toBe(false);
  expect(select(["node", "/runtime/karst/dist/strada-lsp-server.js", "--stdio"])).toBe(false);
});

it("turns only the marked bash call's reply into a JSON-RPC error, once", () => {
  const receipts: string[] = [];
  const context = createContext({ report: (payload: string) => receipts.push(payload) });
  runInContext(agentProxyReplyDropExpression("drop-me", "report"), context);
  // The in-process proxy parses each client line and serializes each reply line.
  const request = (id: number, script: string) => {
    context.input = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "bash", arguments: { script } },
    });
    runInContext("JSON.parse(input)", context);
  };
  const written: string[] = [];
  const reply = (id: number) => {
    context.message = { jsonrpc: "2.0", id, result: { content: [] } };
    written.push(runInContext("JSON.stringify(message)", context) as string);
  };
  request(1, "ls");
  reply(1);
  request(2, "echo x # drop-me");
  request(3, "echo y # drop-me");
  reply(3);
  // Another serialization of the same id that is not a JSON-RPC reply passes unchanged.
  context.other = { id: 2, result: {} };
  expect(runInContext("JSON.stringify(other)", context)).toBe('{"id":2,"result":{}}');
  reply(2);
  reply(2);
  expect(written.map((line) => JSON.parse(line))).toEqual([
    { jsonrpc: "2.0", id: 1, result: { content: [] } },
    { jsonrpc: "2.0", id: 3, result: { content: [] } },
    { jsonrpc: "2.0", id: 2, error: { code: -32603, message: "test fault dropped this reply" } },
    { jsonrpc: "2.0", id: 2, result: { content: [] } },
  ]);
  expect(receipts.map((row) => JSON.parse(row))).toEqual([
    { jsonrpc: "2.0", id: 2, result: { content: [] } },
  ]);
});
