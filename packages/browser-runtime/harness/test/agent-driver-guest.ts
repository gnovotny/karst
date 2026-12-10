// Guest-side agent client for the browser journeys and the offline service process check. It runs beside the service process in
// the same sandbox, attaches through the running project's control socket as `karst agent` does,
// and authors through agent.sock MCP, the path Helm uses.
//
// Protocol: after attaching it prints one `DRIVER:{"ready":true,...}` line. Each stdin line
// `{"id":n,"files":[{"path","source"}]}` writes those complete files in one `source_edit` batch
// against this conversation's working draft (update when the draft has the path, else create) and
// prints `DRIVER:{"id":n,"result":<tool payload>}`, or `DRIVER:{"id":n,"error":"..."}`. A line
// `{"id":n,"read":["path"]}` prints `DRIVER:{"id":n,"result":{"path":"<accepted text>"}}`; a line
// `{"id":n,"list":true}` prints the draft's `source_list` payload; `{"id":n,"accept":true}`
// retries admission of the existing draft with `accept_draft`. `{"id":n,"tool":"<name>","arguments":{}}`
// calls one other tool (such as `dependency_add`) and prints its payload; with `"parallel":true` it
// runs at once instead of after the requests before it; with `"invocation":"ati1_b3:…"` it sends that
// invocation id, as a retry of an earlier call does. `{"id":n,"stat":["path"]}`
// prints `{"<path>":{"mtimeMs","size"}|null}` for project-relative paths, read in the runtime's own
// file system; `{"id":n,"file":"path"}` prints that file's `{"text"}` from the same file system.
// `{"id":n,"mutate":"path"}` tries each way to change that file in the same file system and prints
// each one's error code, or null when it succeeded.
// `{"id":n,"stream":{"tool","arguments","intervalMs","chunkBytes"}}` streams one tool call as a model
// does (a preview `start`, the arguments' JSON in `chunkBytes` deltas every `intervalMs`,
// `arguments-end`, the call, `settled`) and prints its wall-clock times and outcome.
// `{"id":n,"connect":"<address>"}` connects to a runtime channel address and closes the connection,
// printing `{"connected":true}`, or its error. `{"id":n,"cleanup":true}` prints the database cleanup status, and
// `{"id":n,"confirm":"<operationId>","renames":{}}` confirms a held operation as `karst confirm` does,
// the person's side, with `renames` answering a working draft's rename questions. At stdin end it
// detaches and exits.
import { randomBytes } from "node:crypto";
import {
  appendFile,
  chmod,
  copyFile,
  open,
  readFile,
  rename,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  ownSourceTargetBasisV1,
  type SourceTargetBasisV1,
} from "../../../authoring-surface/src/source-target-contract.js";
import type { Duplex } from "node:stream";

import {
  attachAgentControl,
  confirmProjectControl,
  detachAgentControl,
  inspectDatabaseCleanupControl,
} from "../../../cli/src/project/control-client.js";
// The bundle aliases this to the runtime's platform (`agent-driver-bundle.mjs`): browser runtime
// channels.
import { nodeDuplexChannel } from "@karst/os/node";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
} from "../../../project-service/src/control-protocol.js";
import {
  ProjectMcpFrameDecoder,
  encodeProjectMcpSocketFrame,
  type ProjectMcpSocketEnvelopeV1,
} from "../../../project-service/src/mcp-framing.js";
import { nodeProjectRootFileSystem } from "../../../project-service/src/node-adapters.js";
import {
  locateProjectRoot,
  type LocatedProjectRoot,
} from "../../../project-service/src/project-root.js";

const PREFIX = "DRIVER:";
/** A revision-3 (drafts) attachment needs a trusted conversation key; this client is not Pi. */
const ATTACHMENT = Object.freeze({ revision: 1, client: "other", key: "browser-journey-driver" });

interface FileWrite {
  readonly path: string;
  readonly source: string;
}
interface McpReply {
  readonly result?: unknown;
  readonly error?: unknown;
}

function print(value: unknown): void {
  process.stdout.write(`${PREFIX}${JSON.stringify(value)}\n`);
}

class McpSession {
  readonly #socket: Duplex;
  #basis: SourceTargetBasisV1;
  readonly #decoder = new ProjectMcpFrameDecoder();
  readonly #waiters = new Map<string | number, (message: McpReply) => void>();
  #handshake: Buffer | undefined = Buffer.alloc(0);
  #onHandshake: { resolve(line: Buffer): void; reject(error: Error): void } | undefined;
  #closed: Error | undefined;
  #nextId = 1;

  constructor(socket: Duplex, basis: SourceTargetBasisV1) {
    this.#socket = socket;
    this.#basis = basis;
    socket.on("data", (chunk: Buffer) => this.#receive(chunk));
    socket.once("close", () => this.#fail(new Error("agent socket closed")));
    socket.once("error", (error) => this.#fail(error));
  }

  #fail(error: Error): void {
    this.#closed ??= error;
    this.#onHandshake?.reject(error);
    for (const waiter of this.#waiters.values()) waiter({ error: { message: error.message } });
    this.#waiters.clear();
  }

  #receive(chunk: Buffer): void {
    if (this.#handshake !== undefined) {
      const bytes = Buffer.concat([this.#handshake, chunk]);
      const newline = bytes.indexOf(0x0a);
      if (newline < 0) {
        this.#handshake = bytes;
        return;
      }
      this.#handshake = undefined;
      this.#onHandshake?.resolve(bytes.subarray(0, newline + 1));
      chunk = bytes.subarray(newline + 1);
      if (chunk.byteLength === 0) return;
    }
    let frames: ProjectMcpSocketEnvelopeV1[];
    try {
      frames = this.#decoder.push(chunk);
    } catch (error) {
      this.#fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const frame of frames) {
      const message = frame.message as { id?: string | number; method?: unknown } & McpReply;
      if (message.id === undefined || message.method !== undefined) continue;
      const waiter = this.#waiters.get(message.id);
      if (waiter === undefined) continue;
      this.#waiters.delete(message.id);
      waiter(message);
    }
  }

  async open(credential: string): Promise<void> {
    const reply = await new Promise<Buffer>((resolve, reject) => {
      this.#onHandshake = { resolve, reject };
      this.#socket.write(Buffer.from(encodeProjectAgentHandshake(credential)));
    });
    const decoded = decodeProjectAgentHandshakeReply(reply);
    if (!decoded.ok) throw new Error(`agent handshake refused: ${JSON.stringify(decoded.error)}`);
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "browser-journey-driver", version: "0.0.0" },
    });
    this.#socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message: { jsonrpc: "2.0", method: "notifications/initialized" },
      }),
    );
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.#closed !== undefined) return Promise.reject(this.#closed);
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#waiters.set(id, (message) => {
        if (message.error !== undefined)
          reject(new Error(`MCP error ${JSON.stringify(message.error)}`));
        else if (message.result === undefined)
          reject(new Error(`MCP reply has no result: ${JSON.stringify(message)}`));
        else resolve(message.result);
      });
      this.#socket.write(
        encodeProjectMcpSocketFrame({
          revision: 1,
          kind: "jsonrpc",
          message: { jsonrpc: "2.0", id, method, params },
        }),
      );
    });
  }

  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.callTool(name, {
      target: { kind: "project" },
      ...(["source_edit", "accept_draft"].includes(name) ? { basis: this.#basis } : {}),
      ...args,
    });
  }

  /** One tool call with exactly `args`, under `invocation` or a fresh invocation id. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    invocation = `ati1_b3:${randomBytes(16).toString("hex")}`,
  ): Promise<Record<string, unknown>> {
    const result = (await this.request("tools/call", {
      name,
      arguments: args,
      _meta: {
        "io.karst/invocation": { revision: 1, id: invocation },
        "io.karst/attachment": ATTACHMENT,
      },
    })) as {
      content?: { text?: unknown }[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
    const text = result.content?.[0]?.text;
    if (typeof text !== "string")
      throw new Error(`${name} returned no text payload: ${JSON.stringify(result)}`);
    // A host fault is an error result whose text is the plain diagnostic message; surface it verbatim.
    if (result.isError === true) throw new Error(`${name} failed: ${text}`);
    // The whole result, bases included; the model's text omits them.
    const payload = result.structuredContent ?? (JSON.parse(text) as Record<string, unknown>);
    // Only a successful mutation or an explicit observation advances the fixture's basis.
    if (payload.savedBasis !== undefined) {
      this.#basis = ownSourceTargetBasisV1(payload.savedBasis, { kind: "project" });
    } else if (!["source_edit", "accept_draft"].includes(name) && payload.basis !== undefined) {
      this.#basis = ownSourceTargetBasisV1(payload.basis, { kind: "project" });
    }
    return payload;
  }

  /** One streamed call (the protocol line's `stream`); wall-clock times, so the page can align them. */
  async stream(spec: StreamSpec): Promise<Record<string, unknown>> {
    const invocation = `ati1_b3:${randomBytes(16).toString("hex")}`;
    const call = {
      "io.karst/invocation": { revision: 1, id: invocation },
      "io.karst/attachment": ATTACHMENT,
    };
    const meta = { ...call, "io.karst/tool-call-id": `driver-${invocation.slice(-12)}` };
    const preview = (event: Record<string, unknown>) =>
      this.#socket.write(
        encodeProjectMcpSocketFrame({
          revision: 1,
          kind: "jsonrpc",
          message: {
            jsonrpc: "2.0",
            method: "notifications/karst/source-preview",
            params: { event, _meta: meta },
          },
        }),
      );
    const wall = () => performance.timeOrigin + performance.now();
    const text = JSON.stringify(spec.arguments);
    const startAt = wall();
    preview({ phase: "start", toolName: spec.tool });
    let due = performance.now();
    for (let at = 0; at < text.length; at += spec.chunkBytes) {
      due += spec.intervalMs;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - performance.now())));
      preview({ phase: "delta", delta: text.slice(at, at + spec.chunkBytes) });
    }
    preview({ phase: "arguments-end" });
    const callAt = wall();
    const result = (await this.request("tools/call", {
      name: spec.tool,
      arguments: spec.arguments,
      _meta: call,
    })) as { structuredContent?: Record<string, unknown>; isError?: boolean };
    const replyAt = wall();
    preview({ phase: "settled" });
    const status = result.structuredContent?.status ?? result.structuredContent?.outcome;
    return {
      startAt,
      callAt,
      replyAt,
      status,
      ...(result.isError === true || status !== "saved"
        ? { failure: JSON.stringify(result).slice(0, 4_000) }
        : {}),
    };
  }

  close(): void {
    this.#socket.destroy();
  }
}

interface StreamSpec {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly intervalMs: number;
  readonly chunkBytes: number;
}

/** The complete text of one path in `view`; a partial read or a continuation is refused. */
async function readWhole(session: McpSession, path: string, view?: "accepted"): Promise<string> {
  const listed = await listWhole(session, view);
  const metadata = (listed.rows as { path: string; lineCount: number; contentHash: string }[]).find(
    (row) => row.path === path,
  );
  if (metadata === undefined || metadata.lineCount > 1_000)
    throw new Error(`source is absent or exceeds the whole-file bound: ${path}`);
  // Compare complete line count and content identity with the observation, rather than trusting a prefix.
  const read = await session.call("source_read", {
    selections: [{ path, lineCount: 1_000 }],
    ...(view === undefined ? {} : { view }),
  });
  const row = (
    read.rows as
      | {
          path?: unknown;
          startLine?: unknown;
          lineCount?: unknown;
          contentHash?: unknown;
          text?: unknown;
        }[]
      | undefined
  )?.[0];
  if (
    read.outcome !== "read" ||
    read.nextCursor !== null ||
    row?.path !== path ||
    row.startLine !== 1 ||
    row.lineCount !== metadata.lineCount ||
    row.contentHash !== metadata.contentHash ||
    typeof row.text !== "string" ||
    row.text.length === 0
  ) {
    throw new Error(`source_read did not return ${path} whole: ${JSON.stringify(read)}`);
  }
  return row.text;
}

async function listWhole(session: McpSession, view?: "accepted"): Promise<Record<string, unknown>> {
  const listed = await session.call("source_list", { ...(view === undefined ? {} : { view }) });
  if (listed.outcome !== "listed" || listed.nextCursor !== null || !Array.isArray(listed.rows)) {
    throw new Error(`source_list did not return one complete listing: ${JSON.stringify(listed)}`);
  }
  return listed;
}

/** Complete draft text of each existing path. */
async function draftTexts(
  session: McpSession,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const listed = await listWhole(session);
  const existing = new Set((listed.rows as { path?: unknown }[]).map((file) => file.path));
  const texts = new Map<string, string>();
  for (const path of paths.filter((candidate) => existing.has(candidate))) {
    texts.set(path, await readWhole(session, path));
  }
  return texts;
}

async function write(
  session: McpSession,
  files: readonly FileWrite[],
): Promise<Record<string, unknown>> {
  const current = await draftTexts(
    session,
    files.map((file) => file.path),
  );
  const result = await session.call("source_edit", {
    files: files.map((file) => {
      const text = current.get(file.path);
      return text === undefined
        ? { kind: "write", path: file.path, source: file.source }
        : {
            kind: "replace",
            path: file.path,
            replacements: [{ oldText: text, newText: file.source }],
          };
    }),
  });
  return savedResult(result);
}

function savedResult(result: Record<string, unknown>): Record<string, unknown> {
  // Unchanged dirty source is still unsaved. Only an explicit saved basis proves acceptance.
  const saved =
    result.status === "saved" || (result.status === "unchanged" && result.savedBasis !== undefined);
  const basis = saved ? ownSourceTargetBasisV1(result.savedBasis, { kind: "project" }) : undefined;
  return {
    ...result,
    outcome: saved ? "accepted" : "refused",
    acceptedSeq: basis?.kind === "project" ? basis.snapshot.head.seq : null,
  };
}

type DriverRequest =
  | { readonly id: number; readonly files: FileWrite[] }
  | { readonly id: number; readonly read: string[] }
  | { readonly id: number; readonly list: true }
  | { readonly id: number; readonly accept: true }
  | {
      readonly id: number;
      readonly tool: string;
      readonly arguments: Record<string, unknown>;
      readonly parallel?: true;
      readonly invocation?: string;
    }
  | { readonly id: number; readonly stat: string[] }
  | { readonly id: number; readonly mutate: string }
  | { readonly id: number; readonly file: string }
  | { readonly id: number; readonly cleanup: true }
  | { readonly id: number; readonly connect: string }
  | { readonly id: number; readonly stream: StreamSpec }
  | {
      readonly id: number;
      readonly confirm: string;
      readonly renames?: Parameters<typeof confirmProjectControl>[4];
    };

function parseRequest(line: string): DriverRequest {
  const value = JSON.parse(line) as {
    id?: unknown;
    files?: unknown;
    read?: unknown;
    list?: unknown;
    accept?: unknown;
    tool?: unknown;
    arguments?: unknown;
    stat?: unknown;
    mutate?: unknown;
    file?: unknown;
    parallel?: unknown;
    invocation?: unknown;
    connect?: unknown;
    stream?: unknown;
    cleanup?: unknown;
    confirm?: unknown;
    renames?: unknown;
  };
  if (
    Number.isSafeInteger(value.id) &&
    typeof value.tool === "string" &&
    value.arguments !== null &&
    typeof value.arguments === "object" &&
    !Array.isArray(value.arguments) &&
    (value.invocation === undefined || typeof value.invocation === "string") &&
    Object.keys(value).length ===
      3 + (value.parallel === true ? 1 : 0) + (value.invocation === undefined ? 0 : 1)
  ) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    typeof value.file === "string" &&
    Object.keys(value).length === 2
  ) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    Array.isArray(value.stat) &&
    value.stat.every((path) => typeof path === "string") &&
    Object.keys(value).length === 2
  ) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    typeof (value.stream as Partial<StreamSpec> | undefined)?.tool === "string" &&
    Object.keys(value).length === 2
  ) {
    return value as DriverRequest;
  }
  if (Number.isSafeInteger(value.id) && value.cleanup === true && Object.keys(value).length === 2) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    typeof value.connect === "string" &&
    Object.keys(value).length === 2
  ) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    typeof value.mutate === "string" &&
    Object.keys(value).length === 2
  ) {
    return value as DriverRequest;
  }
  if (
    Number.isSafeInteger(value.id) &&
    typeof value.confirm === "string" &&
    Object.keys(value).length === (value.renames === undefined ? 2 : 3)
  ) {
    return value as DriverRequest;
  }
  const files =
    Array.isArray(value.files) &&
    value.files.length > 0 &&
    value.read === undefined &&
    value.accept === undefined &&
    value.files.every(
      (file: { path?: unknown; source?: unknown }) =>
        typeof file?.path === "string" && typeof file.source === "string",
    );
  const read =
    Array.isArray(value.read) &&
    value.read.length > 0 &&
    value.files === undefined &&
    value.accept === undefined &&
    value.read.every((path) => typeof path === "string");
  const list =
    value.list === true &&
    value.files === undefined &&
    value.read === undefined &&
    value.accept === undefined;
  const accept =
    value.accept === true &&
    value.files === undefined &&
    value.read === undefined &&
    value.list === undefined;
  if (!Number.isSafeInteger(value.id) || !(files || read || list || accept)) {
    throw new TypeError(`driver request is invalid: ${line.slice(0, 200)}`);
  }
  return value as DriverRequest;
}

/** Each way to change `path`: its error code, or null when the change succeeded. */
async function mutate(path: string): Promise<Record<string, string | null>> {
  const sibling = `${path}.other`;
  const attempts: Record<string, () => Promise<unknown>> = {
    write: () => writeFile(path, "{}\n"),
    append: () => appendFile(path, "\n"),
    update: async () => {
      const handle = await open(path, "r+");
      try {
        await handle.write("{");
      } finally {
        await handle.close();
      }
    },
    renameOver: async () => {
      await writeFile(sibling, "{}\n");
      await rename(sibling, path);
    },
    copyOver: () => copyFile(sibling, path),
    renameAway: () => rename(path, sibling),
    unlink: () => unlink(path),
    chmod: () => chmod(path, 0o600),
    utimes: () => utimes(path, 1, 1),
  };
  const codes: Record<string, string | null> = {};
  for (const [name, attempt] of Object.entries(attempts)) {
    codes[name] = await attempt().then(
      () => null,
      (error: NodeJS.ErrnoException) => error.code ?? String(error),
    );
  }
  await unlink(sibling);
  return codes;
}

async function answer(
  session: McpSession,
  request: DriverRequest,
  project: LocatedProjectRoot,
): Promise<unknown> {
  if ("tool" in request)
    return session.callTool(request.tool, request.arguments, request.invocation);
  if ("stream" in request) return session.stream(request.stream);
  if ("file" in request) return { text: await readFile(join(project.root, request.file), "utf8") };
  if ("cleanup" in request) return inspectDatabaseCleanupControl(project, nodeDuplexChannel);
  if ("connect" in request) {
    (await nodeDuplexChannel.connect(request.connect, { timeoutMs: 5_000 })).destroy();
    return { connected: true };
  }
  if ("confirm" in request) {
    const { outcome } = await confirmProjectControl(
      project,
      nodeDuplexChannel,
      request.confirm,
      undefined,
      request.renames,
    );
    return outcome;
  }
  if ("mutate" in request) return mutate(join(project.root, request.mutate));
  if ("stat" in request) {
    const found: Record<string, { mtimeMs: number; size: number } | null> = {};
    for (const path of request.stat) {
      found[path] = await stat(join(project.root, path)).then(
        ({ mtimeMs, size }) => ({ mtimeMs, size }),
        () => null,
      );
    }
    return found;
  }
  if ("files" in request) return write(session, request.files);
  if ("list" in request) return session.call("source_list", {});
  if ("accept" in request) return savedResult(await session.call("accept_draft", {}));
  const texts: Record<string, string> = {};
  for (const path of request.read) texts[path] = await readWhole(session, path, "accepted");
  return texts;
}

export async function runAgentDriver(cwd = process.cwd()): Promise<void> {
  const keepalive = setInterval(() => {}, 1_000);
  const project = await locateProjectRoot(cwd, nodeProjectRootFileSystem);
  const attached = await attachAgentControl(project, nodeDuplexChannel);
  const grant = {
    attachmentId: attached.attachment.attachmentId,
    credential: attached.attachment.credential,
  };
  let session: McpSession | undefined;
  try {
    // The attach bound, not the 2 s default: the service process may be busy preparing a revision.
    session = new McpSession(
      await nodeDuplexChannel.connect(join(project.socketsDirectory, "agent.sock"), {
        timeoutMs: 60_000,
      }),
      { kind: "project", snapshot: attached.attachment.snapshot },
    );
    await session.open(grant.credential);
    print({
      ready: true,
      attachmentId: grant.attachmentId,
      seq: attached.attachment.snapshot.head.seq,
    });
    let tail = Promise.resolve();
    let buffered = "";
    await new Promise<void>((resolve, reject) => {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk: string) => {
        buffered += chunk;
        for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
          const line = buffered.slice(0, newline).trim();
          buffered = buffered.slice(newline + 1);
          if (line.length === 0) continue;
          // One request at a time: each source_edit reads the draft the previous one left. A
          // parallel tool call runs beside them.
          const respond = async () => {
            let id: number | undefined;
            try {
              const request = parseRequest(line);
              id = request.id;
              print({ id, result: await answer(session!, request, project) });
            } catch (error) {
              print({ id, error: error instanceof Error ? error.message : String(error) });
            }
          };
          let parallel = false;
          try {
            parallel = (JSON.parse(line) as { parallel?: unknown }).parallel === true;
          } catch {
            /* parseRequest reports it */
          }
          if (parallel) {
            const running = respond();
            tail = tail.then(() => running);
          } else tail = tail.then(respond);
        }
      });
      process.stdin.once("end", () => {
        void tail.then(resolve, reject);
      });
      process.stdin.once("error", reject);
    });
  } finally {
    session?.close();
    try {
      await detachAgentControl(project, nodeDuplexChannel, grant);
    } finally {
      clearInterval(keepalive);
    }
  }
}

void runAgentDriver().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
