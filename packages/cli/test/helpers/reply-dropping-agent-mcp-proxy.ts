/**
 * Test-only agent MCP proxy entry that loses one reply. It runs the real proxy in process and
 * watches the newline-delimited JSON-RPC it relays: the first `tools/call` of `bash` whose script
 * contains the marker (argv[2]) is forwarded unchanged, and the service's reply to it reaches the
 * Pi bridge as a JSON-RPC error instead. The service has run the call by then, so the bridge sees
 * what a reply lost after a save looks like while the stdio connection stays open.
 *
 * Launch: `node --import tsx reply-dropping-agent-mcp-proxy.ts <marker> <mcp-client.json>`.
 */
import { PassThrough, Writable } from "node:stream";

import { runAgentMcpProxy } from "../../src/project/agent-mcp-proxy.js";

const [marker, configPath] = process.argv.slice(2);
if (marker === undefined || marker.length === 0 || configPath === undefined) {
  throw new Error("usage: reply-dropping-agent-mcp-proxy <marker> <mcp-client.json>");
}

type Message = {
  id?: unknown;
  method?: unknown;
  params?: { name?: unknown; arguments?: { script?: unknown } };
};
const dropping = new Set<string>();
let armed = true;

/** Splits a byte stream into lines and calls `line` for each complete one. */
function lines(line: (text: string) => void): (chunk: Buffer) => void {
  let pending = "";
  return (chunk) => {
    pending += chunk.toString("utf8");
    for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
      line(pending.slice(0, at));
      pending = pending.slice(at + 1);
    }
  };
}
const parse = (text: string): Message | undefined => {
  try {
    return JSON.parse(text) as Message;
  } catch {
    return undefined;
  }
};

const stdin = new PassThrough();
const watchRequests = lines((text) => {
  const message = parse(text);
  if (!armed || message?.method !== "tools/call" || message.params?.name !== "bash") return;
  const script = message.params.arguments?.script;
  if (typeof script === "string" && script.includes(marker)) {
    armed = false;
    dropping.add(JSON.stringify(message.id));
  }
});
process.stdin.on("data", (chunk: Buffer) => {
  watchRequests(chunk);
  stdin.write(chunk);
});
process.stdin.on("end", () => stdin.end());
process.stdin.on("error", (error) => stdin.destroy(error));

const relayReplies = lines((text) => {
  const message = parse(text);
  const id = message === undefined ? undefined : JSON.stringify(message.id);
  if (id !== undefined && message?.method === undefined && dropping.delete(id)) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: message!.id,
        error: { code: -32603, message: "test relay dropped this reply" },
      })}\n`,
    );
    return;
  }
  process.stdout.write(`${text}\n`);
});
const stdout = new Writable({
  write(chunk: Buffer, _encoding, done) {
    relayReplies(chunk);
    done();
  },
});

await runAgentMcpProxy({ configPath, stdin, stdout, stderr: process.stderr });
