// The Pi Worker's stop contract: a handle's `close` fires only once its session can no longer
// write. Real Pi sessions in a real Worker, with a stand-in for Karst's extension whose
// `session_shutdown` hook hangs (asynchronously, or by blocking the thread) and, when async, tries
// to append to the session file after the handle closed. The service's own Pi calls share the
// Worker: one that ended fails them, and the idle stop waits for them, and for a hold, which warms
// the Worker (Pi's library and the extension imported, no session). The host's platform seam
// (`pi-worker-platform.ts`, which the browser image swaps) passes through to the Node platform
// unless a case installs a fake. One case checks the replies Karst's RPC loop trims (image bytes
// left out of `get_entries`, `get_tree` and `get_messages`) against the next model request.

import { spawn } from "node:child_process";
import { once } from "node:events";
import type { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import type { ProviderCommand } from "../src/agent-provider-command.js";
import { helmConfigurationPaths } from "../src/helm-configuration.js";
import { PiWorkerEndedError, PiWorkerHost } from "../src/pi-worker-host.js";
import type { PiWorkerPlatform } from "../src/pi-worker-platform.js";
import {
  SCRIPTED_PI_RESPONSES_VISION_MODEL_REF,
  createScriptedPiResponsesProvider,
  type ScriptedPiResponsesProvider,
} from "../../cli/test/helpers/scripted-pi-responses-provider.js";

/** The scripted provider's second model, which offers thinking levels. */
const SCRIPTED_REASONING_MODEL = "karst-t5-scripted/reasoning-function";

/** A case's fake platform members; the rest are the Node platform's. */
const platform = vi.hoisted(() => ({ fake: {} as Partial<PiWorkerPlatform> }));
vi.mock("../src/pi-worker-platform.js", async (importOriginal) => {
  const { piWorkerPlatform: node } =
    await importOriginal<typeof import("../src/pi-worker-platform.js")>();
  return {
    piWorkerPlatform: {
      install: () => (platform.fake.install ?? node.install)(),
      check: () => (platform.fake.check ?? node.check)(),
      environment: (env: Readonly<Record<string, string>>) =>
        (platform.fake.environment ?? node.environment)(env),
      serviceAmbient: () => (platform.fake.serviceAmbient ?? node.serviceAmbient)(),
    } satisfies PiWorkerPlatform,
  };
});

/** Karst's extension stand-in; the MCP config path names how its shutdown hook behaves. */
const EXTENSION = `export function createAgentPiMcpExtension(ports) {
  const mode = ports.configPath();
  return (pi) => {
    pi.on("session_shutdown", async () => {
      if (mode === "sync-hang") for (;;) {}
      if (mode === "async-hang") {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        pi.appendEntry("late-write", { after: "close" });
        await new Promise(() => {});
      }
    });
  };
}
`;

type Mode = "async-hang" | "sync-hang" | "none";

let root = "";
let provider: ScriptedPiResponsesProvider;
let env: Record<string, string>;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-pi-worker-host-"));
  provider = await createScriptedPiResponsesProvider({ baseUrl: "http://127.0.0.1:1/v1" });
  await writeFile(join(root, "extension.mjs"), EXTENSION);
  await writeFile(join(root, "system.md"), "You are a test.\n");
  env = Object.fromEntries(
    Object.entries({ ...process.env, ...provider.environmentOverlay }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  if (provider !== undefined) await rm(provider.root, { recursive: true, force: true });
});

/**
 * A stored conversation with an assistant message, so a later append writes at once. Its recorded
 * model is the assistant's (`test/test`, which Pi does not have) unless `record` appends another.
 */
function storedSession(id: string, record?: (manager: SessionManager) => void): string {
  const manager = SessionManager.create(root, join(root, "sessions"), { id });
  manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "hi" }],
    api: "openai-responses",
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  });
  record?.(manager);
  return manager.getSessionFile()!;
}

function command(
  mode: Mode,
  sessionId: string,
  model: string = provider.modelRef,
): ProviderCommand {
  return {
    harness: "pi",
    argv: [],
    cwd: root,
    environmentOverlay: {},
    piRpcSession: {
      model,
      thinking: "off",
      systemPromptPath: join(root, "system.md"),
      tools: [],
      extensionPath: join(root, "extension.mjs"),
      mcpConfigPath: mode,
      sessionId,
      sessionDirectory: join(root, "sessions"),
    },
  };
}

/** Launches a conversation and waits until its RPC loop answers. */
async function launch(host: PiWorkerHost, mode: Mode, sessionId: string, model?: string) {
  const child = host.spawn(command(mode, sessionId, model), env);
  let text = "";
  child.stdout.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  let closed: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const close = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      closed = { code, signal };
      resolve(closed);
    }),
  );
  const answered = async (id: string): Promise<void> => {
    child.stdin.write(`${JSON.stringify({ id, type: "get_state" })}\n`);
    const deadline = Date.now() + 60_000;
    while (!text.includes(`"id":"${id}"`)) {
      if (closed !== undefined) throw new Error(`session closed: ${JSON.stringify(closed)}`);
      if (Date.now() > deadline) throw new Error(`no answer to ${id}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await answered("ready");
  /** The data of the answer to `id`. */
  const reply = (id: string): unknown =>
    text
      .split("\n")
      .filter((line) => line.includes(`"id":"${id}"`))
      .map((line) => (JSON.parse(line) as { data?: unknown }).data)[0];
  return { child, close, answered, reply, closed: () => closed };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The thread new work joins: the host's own state, read for the lifecycle assertions. */
const currentWorker = (host: PiWorkerHost): Worker | undefined =>
  (host as unknown as { current?: { worker: Worker } }).current?.worker;

/** An API-key login whose prompt answers `key()`: a call that waits on its caller. */
function login(host: PiWorkerHost, key: () => Promise<string>, prompted?: () => void) {
  const paths = helmConfigurationPaths(root, { HOME: join(root, "home") });
  return host.call(
    "configuration.login",
    { root, paths, provider: "openai", type: "api_key" },
    {
      callbacks: {
        notify: () => undefined,
        prompt: () => {
          prompted?.();
          return key();
        },
      },
    },
  );
}

it("closes a killed session whose shutdown hangs once the Worker stopped its writes, and keeps the others", async () => {
  const host = new PiWorkerHost(10_000);
  const file = storedSession("hang-async");
  const hung = await launch(host, "async-hang", "hang-async");
  const other = await launch(host, "none", "other-async");
  hung.child.stdin.end();
  // Its shutdown hook hangs: no close, and a SIGTERM during shutdown is not needed for this case.
  await sleep(300);
  expect(hung.closed()).toBeUndefined();
  const killedAt = Date.now();
  hung.child.kill("SIGKILL");
  expect(await hung.close).toEqual({ code: null, signal: "SIGKILL" });
  // Confirmed by the Worker, well before the 10 s bound that would terminate it.
  expect(Date.now() - killedAt).toBeLessThan(5_000);
  const size = (await stat(file)).size;
  // The hook's append comes 1.5 s into its shutdown, after the close: it writes nothing.
  await sleep(2_000);
  expect((await stat(file)).size).toBe(size);
  await other.answered("still-live");
  other.child.stdin.end();
  expect(await other.close).toEqual({ code: 0, signal: null });
}, 120_000);

it("reopens a conversation on the model and level its file records while Pi has that model signed in, else on the launch selection", async () => {
  const host = new PiWorkerHost(10_000);
  const [provider, model] = SCRIPTED_REASONING_MODEL.split("/") as [string, string];
  storedSession("restores", (manager) => {
    manager.appendModelChange(provider, model);
    manager.appendThinkingLevelChange("high");
  });
  storedSession("falls-back");
  const restores = await launch(host, "none", "restores");
  const fallsBack = await launch(host, "none", "falls-back");
  expect(restores.reply("ready")).toMatchObject({
    model: { provider, id: model },
    thinkingLevel: "high",
  });
  // The launch selection (`command`): the scripted model at `off`.
  expect(fallsBack.reply("ready")).toMatchObject({
    model: { provider, id: "replace-function" },
    thinkingLevel: "off",
  });
  restores.child.stdin.end();
  fallsBack.child.stdin.end();
  expect(await restores.close).toEqual({ code: 0, signal: null });
  expect(await fallsBack.close).toEqual({ code: 0, signal: null });
}, 120_000);

it("registers karst on each conversation's model runtime, so a launch can select a Karst model", async () => {
  // The extension stand-in registers no provider: `karst` is the Worker's own.
  const host = new PiWorkerHost(10_000);
  const session = await launch(host, "none", "karst-model", "karst/openai/gpt-6.1-terra");
  expect(session.reply("ready")).toMatchObject({
    model: {
      provider: "karst",
      id: "openai/gpt-6.1-terra",
      api: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
    },
  });
  session.child.stdin.end();
  expect(await session.close).toEqual({ code: 0, signal: null });
}, 120_000);

it("ends a session at once with 143 on SIGTERM during its hanging shutdown", async () => {
  const host = new PiWorkerHost(10_000);
  storedSession("hang-term");
  const hung = await launch(host, "async-hang", "hang-term");
  hung.child.stdin.end();
  await sleep(300);
  expect(hung.closed()).toBeUndefined();
  hung.child.kill("SIGTERM");
  expect(await hung.close).toEqual({ code: 143, signal: null });
}, 120_000);

it("terminates a Worker that cannot confirm a kill, ending its other conversations", async () => {
  const host = new PiWorkerHost(1_000);
  const blocked = await launch(host, "sync-hang", "hang-sync");
  const other = await launch(host, "none", "other-sync");
  const otherExit = once(other.child, "exit");
  // A call waiting on its caller when the thread ends.
  let prompted!: () => void;
  const asked = new Promise<void>((resolve) => (prompted = resolve));
  const waiting = login(host, () => new Promise<never>(() => {}), prompted).catch(
    (error: unknown) => error,
  );
  await asked;
  blocked.child.stdin.end();
  await sleep(300);
  const killedAt = Date.now();
  blocked.child.kill("SIGKILL");
  // The blocked thread never answers: close waits for the bound and the thread's end.
  expect(await blocked.close).toEqual({ code: null, signal: "SIGKILL" });
  expect(Date.now() - killedAt).toBeGreaterThanOrEqual(1_000);
  expect(await otherExit).toEqual([1, null]);
  // Failed with the coded end, not left pending and not answered.
  const failure = await waiting;
  expect(failure).toBeInstanceOf(PiWorkerEndedError);
  expect(failure).toMatchObject({ code: "pi-worker-ended" });
}, 120_000);

// `karst agent --continue` lists conversations through the Worker and returns: the idle Worker
// (5 minutes) must not keep that process alive.
it("lets a process that made one Pi call exit at once, before the idle stop", async () => {
  const host = new URL("../src/pi-worker-host.ts", import.meta.url).href;
  const script = `
    import { piWorkerCall } from ${JSON.stringify(host)};
    await piWorkerCall("settings.read", {
      agentDir: ${JSON.stringify(join(root, "exit-home", ".pi", "agent"))},
      projectRoot: ${JSON.stringify(root)},
    });
    console.log("called");
  `;
  const child = spawn(
    process.execPath,
    ["--import", fileURLToPath(import.meta.resolve("tsx")), "--input-type=module", "-e", script],
    { env: { ...process.env, HOME: join(root, "exit-home") }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  let calledAt = 0;
  child.stdout.on("data", () => {
    if (calledAt === 0 && output.includes("called")) calledAt = Date.now();
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const [code, signal] = (await once(child, "exit")) as [number | null, string | null];
  clearTimeout(timer);
  expect({ code, signal, output: output.trim() }).toEqual({
    code: 0,
    signal: null,
    output: "called",
  });
  expect(Date.now() - calledAt).toBeLessThan(5_000);
}, 90_000);

it("stops the Worker the idle period after its last call settled, never while one waits", async () => {
  const host = new PiWorkerHost(3_000, 400);
  // A call waiting on its caller for longer than the idle period keeps the Worker.
  const answered = login(host, async () => {
    await sleep(1_000);
    return "sk-idle-1427";
  });
  await sleep(100);
  const worker = currentWorker(host)!;
  let exitedAt: number | undefined;
  worker.once("exit", () => (exitedAt = Date.now()));
  expect(await answered).toMatchObject({ ok: true });
  const settledAt = Date.now();
  expect(exitedAt).toBeUndefined();
  await sleep(1_000);
  expect(exitedAt).toBeDefined();
  expect(exitedAt! - settledAt).toBeGreaterThanOrEqual(350);
  expect(currentWorker(host)).toBeUndefined();
  // The next call starts a new Worker.
  await host.call("settings.read", {
    agentDir: join(root, "home", ".pi", "agent"),
    projectRoot: root,
  });
  expect(currentWorker(host)).not.toBe(worker);
}, 120_000);

/** The current thread's environment key, as the host compares it. */
const currentEnvironment = (host: PiWorkerHost): string | undefined =>
  (host as unknown as { current?: { environment: string } }).current?.environment;

it("starts the Worker with the platform's environment for a call and for a launch, so both share it", async () => {
  const host = new PiWorkerHost(10_000, 60_000);
  // The platform maps any environment to one: the launch's own plus a marker.
  const seen: Record<string, string>[] = [];
  const transformed = { ...env, KARST_TEST_PLATFORM: "transformed" };
  platform.fake = {
    environment: (input) => {
      seen.push({ ...input });
      return transformed;
    },
  };
  try {
    await host.call("settings.read", {
      agentDir: join(root, "home", ".pi", "agent"),
      projectRoot: root,
    });
    const worker = currentWorker(host)!;
    expect(currentEnvironment(host)).toContain('"KARST_TEST_PLATFORM","transformed"');
    // The launch's raw environment differs; through the platform it joins the same Worker.
    const live = await launch(host, "none", "platform-env");
    expect(currentWorker(host)).toBe(worker);
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toHaveProperty("KARST_TEST_PLATFORM");
    expect(seen[1]).toEqual(env);
    live.child.stdin.end();
    expect(await live.close).toEqual({ code: 0, signal: null });
  } finally {
    platform.fake = {};
    await currentWorker(host)?.terminate();
  }
}, 120_000);

it("installs Pi before a call starts the Worker, and rejects the call when the install fails", async () => {
  const host = new PiWorkerHost(10_000, 60_000);
  const read = () =>
    host.call("settings.read", { agentDir: join(root, "home", ".pi", "agent"), projectRoot: root });
  let installed!: () => void;
  let installs = 0;
  platform.fake = {
    install: () => {
      installs += 1;
      return new Promise<void>((resolve) => (installed = resolve));
    },
  };
  try {
    const first = read();
    await sleep(200);
    expect(installs).toBe(1);
    expect(currentWorker(host)).toBeUndefined();
    installed();
    await first;
    expect(currentWorker(host)).toBeDefined();
    // A running Worker needs no install.
    await read();
    expect(installs).toBe(1);
    await currentWorker(host)!.terminate();
    await sleep(50);
    expect(currentWorker(host)).toBeUndefined();
    // A failed install fails the call and starts nothing.
    const failure = new Error("agent group install failed");
    platform.fake = { install: () => Promise.reject(failure) };
    await expect(read()).rejects.toBe(failure);
    expect(currentWorker(host)).toBeUndefined();
  } finally {
    platform.fake = {};
    await currentWorker(host)?.terminate();
  }
}, 120_000);

/** An extension stand-in that records its import (a warm or a session) in `marker`. */
async function markingExtension(name: string): Promise<{ path: string; marker: string }> {
  const path = join(root, `${name}.mjs`);
  const marker = join(root, `${name}.imported`);
  await writeFile(
    path,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "imported");\n${EXTENSION}`,
  );
  return { path, marker };
}

it("a hold starts the Worker and imports the extension without a session, keeps it past the idle period, and the idle stop follows its release", async () => {
  const host = new PiWorkerHost(3_000, 300);
  const extension = await markingExtension("warm");
  const release = host.hold(extension.path);
  // A second hold (another Helm client) warms nothing more and holds the same Worker.
  const second = host.hold(extension.path);
  await vi.waitFor(() => expect(existsSync(extension.marker)).toBe(true), {
    timeout: 60_000,
    interval: 50,
  });
  const worker = currentWorker(host)!;
  expect(worker).toBeDefined();
  let exitedAt: number | undefined;
  worker.once("exit", () => (exitedAt = Date.now()));
  // A call joins it and settles; the held Worker outlives the idle period after it.
  await host.call("settings.read", {
    agentDir: join(root, "home", ".pi", "agent"),
    projectRoot: root,
  });
  expect(currentWorker(host)).toBe(worker);
  await sleep(800);
  expect(exitedAt).toBeUndefined();
  release();
  release();
  await sleep(800);
  expect(exitedAt).toBeUndefined();
  second();
  const releasedAt = Date.now();
  await vi.waitFor(() => expect(exitedAt).toBeDefined(), { timeout: 5_000, interval: 20 });
  expect(exitedAt! - releasedAt).toBeGreaterThanOrEqual(250);
  expect(currentWorker(host)).toBeUndefined();
}, 120_000);

it("a failed warm leaves the first launch to start the Worker, or to run in the warmed one", async () => {
  const host = new PiWorkerHost(10_000, 60_000);
  try {
    // An install that fails: no Worker starts, and the launch starts one as without the hold.
    platform.fake = { install: () => Promise.reject(new Error("agent group install failed")) };
    const failedInstall = host.hold(join(root, "extension.mjs"));
    await sleep(100);
    expect(currentWorker(host)).toBeUndefined();
    platform.fake = {};
    const first = await launch(host, "none", "after-failed-install");
    first.child.stdin.end();
    expect(await first.close).toEqual({ code: 0, signal: null });
    failedInstall();
    await currentWorker(host)?.terminate();
    await sleep(50);

    // An extension that cannot be imported: the warmed Worker stays and runs the launch. The
    // platform maps the service's environment and the launch's to one, so both share the Worker.
    platform.fake = { environment: () => ({ ...env, KARST_TEST_PLATFORM: "one" }) };
    const missing = await markingExtension("never-written");
    await rm(missing.path);
    const failedImport = host.hold(missing.path);
    await vi.waitFor(() => expect(currentWorker(host)).toBeDefined(), { timeout: 10_000 });
    const warmed = currentWorker(host)!;
    const second = await launch(host, "none", "after-failed-import");
    expect(currentWorker(host)).toBe(warmed);
    second.child.stdin.end();
    expect(await second.close).toEqual({ code: 0, signal: null });
    expect(currentWorker(host)).toBe(warmed);
    failedImport();
  } finally {
    platform.fake = {};
    await currentWorker(host)?.terminate();
  }
}, 120_000);

/** Every image block (`type: "image"` with `data`) in a value, in serialization order. */
function imageBlocks(value: unknown, found: Record<string, unknown>[] = []) {
  if (Array.isArray(value)) for (const item of value) imageBlocks(item, found);
  else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "image" && "data" in record) found.push(record);
    else for (const item of Object.values(record)) imageBlocks(item, found);
  }
  return found;
}

it("trims a tool result's and a custom message's image bytes from the bulk replies, and the next model request still carries them", async () => {
  const toolImage = randomBytes(3_000).toString("base64");
  const customImage = randomBytes(4_500).toString("base64");
  storedSession("trimmed", (manager) => {
    manager.appendMessage({ role: "user", content: "show me", timestamp: Date.now() });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "toolCall", id: "call_shot|fc_shot", name: "screenshot", arguments: {} }],
      api: "openai-responses",
      provider: "test",
      model: "test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: Date.now(),
    });
    manager.appendMessage({
      role: "toolResult",
      toolCallId: "call_shot|fc_shot",
      toolName: "screenshot",
      content: [{ type: "image", mimeType: "image/png", data: toolImage }],
      isError: false,
      timestamp: Date.now(),
    });
    manager.appendCustomMessageEntry(
      "karst-test",
      [
        { type: "text", text: "a picture" },
        { type: "image", mimeType: "image/png", data: customImage },
      ],
      true,
    );
  });
  // A model endpoint that keeps each request body and refuses it, ending the run.
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: "captured", type: "invalid_request_error" } }),
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const modelsPath = join(provider.agentDir, "models.json");
  const models = await readFile(modelsPath, "utf8");
  await writeFile(
    modelsPath,
    models.replace("http://127.0.0.1:1/v1", `http://127.0.0.1:${String(port)}/v1`),
  );
  const host = new PiWorkerHost(10_000, 60_000);
  try {
    const base = command("none", "trimmed");
    const child = host.spawn(
      {
        ...base,
        piRpcSession: { ...base.piRpcSession!, model: SCRIPTED_PI_RESPONSES_VISION_MODEL_REF },
      },
      env,
    );
    let text = "";
    child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    const close = once(child, "close");
    const line = async (marker: string): Promise<string> => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const found = text.split("\n").find((candidate) => candidate.includes(marker));
        if (found !== undefined) return found;
        if (Date.now() > deadline) throw new Error(`no line with ${marker}`);
        await sleep(20);
      }
    };
    const ask = (id: string, type: string, extra: Record<string, unknown> = {}) => {
      child.stdin.write(`${JSON.stringify({ id, type, ...extra })}\n`);
      return line(`"id":"${id}"`);
    };
    for (const type of ["get_entries", "get_tree", "get_messages"]) {
      const blocks = imageBlocks(JSON.parse(await ask(type, type)));
      expect(blocks, type).toEqual([
        { type: "image", mimeType: "image/png", data: "", dataLength: toolImage.length },
        { type: "image", mimeType: "image/png", data: "", dataLength: customImage.length },
      ]);
    }
    // Pi's live messages kept the bytes: the next request sends both images.
    expect(JSON.parse(await ask("next", "prompt", { message: "and now?" }))).toMatchObject({
      success: true,
    });
    await line(`"type":"agent_end"`);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(toolImage);
    expect(bodies[0]).toContain(customImage);
    child.stdin.end();
    await close;
  } finally {
    await writeFile(modelsPath, models);
    server.close();
    await currentWorker(host)?.terminate();
  }
}, 120_000);
