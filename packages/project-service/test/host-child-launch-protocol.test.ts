// The host child's launch protocol (gate admission, synchronous checkpoint challenge and reply,
// readiness, successor activation command and reply) as production code speaks it, over the Node
// launcher's descriptors and over the in-process launcher's shared memory with no descriptor.
import { execFileSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import type { ChildChannels, LaunchedProcess, ProcessLauncher } from "@karst/os";
import { nodeProcessLauncher } from "@karst/os/node";
import { createThreadLauncher } from "@karst/os/testing";
import {
  createChildJsonLineReader,
  endChannelWithLine,
  ownProjectServiceHostChildEnvironmentApply,
  PROJECT_SERVICE_HOST_CHILD_CHANNELS,
  projectServiceHostChildActivationCommands,
  projectServiceHostChildCheckpointChallenge,
  projectServiceHostChildOmittedChannels,
  projectServiceHostChildParentChannels,
  readChildJsonLine,
  serveProjectServiceHostChildCheckpoints,
  writeJsonLine,
  writeProjectServiceHostChildActivationReply,
  writeProjectServiceHostChildDatabaseAttached,
  writeProjectServiceHostChildEnvironmentApplied,
  writeProjectServiceHostChildPreviewEnded,
  writeProjectServiceHostChildPreviewResult,
  writeProjectServiceHostChildResources,
  type ProjectServiceHostChildPreviewLine,
} from "@karst/app-host/project-service-child-channels";
import { describe, expect, it } from "vitest";

const TOKEN = "a".repeat(32);
const TSX_ENV = { ...process.env, NODE_OPTIONS: `--import ${import.meta.resolve("tsx")}` };

function launchNode(launcher: ProcessLauncher): LaunchedProcess {
  return launcher.launch({
    program: {
      kind: "runtime-script",
      path: fileURLToPath(new URL("./host-child-protocol-node-child.ts", import.meta.url)),
    },
    args: [TOKEN],
    layout: PROJECT_SERVICE_HOST_CHILD_CHANNELS,
    omit: projectServiceHostChildOmittedChannels(false),
    stderr: "pipe",
    env: TSX_ENV,
  });
}

function launchThread(launcher: ProcessLauncher): LaunchedProcess {
  return launcher.launch({
    program: {
      kind: "runtime-script",
      path: fileURLToPath(new URL("./host-child-protocol-thread-child.ts", import.meta.url)),
    },
    args: [TOKEN],
    layout: PROJECT_SERVICE_HOST_CHILD_CHANNELS,
    omit: projectServiceHostChildOmittedChannels(false),
  });
}

/** Settles `true` if `promise` settled within `milliseconds`. */
async function settlesWithin(promise: Promise<unknown>, milliseconds: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
  return settled;
}

async function journey(launched: LaunchedProcess): Promise<void> {
  let stderr = "";
  launched.stderr?.setEncoding("utf8");
  launched.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const ends = projectServiceHostChildParentChannels(launched, false);
  expect(ends.databaseCredential).toBeUndefined();
  const reached: Array<{ readonly point: string; readonly generation: number }> = [];
  const held = new Map<string, () => void>();
  const arrivals = new Map<string, () => void>();
  const arrived = (point: string) => new Promise<void>((resolve) => arrivals.set(point, resolve));
  const openFirst = arrived("database-open-before");
  const openSecond = arrived("successor-host-activated");
  const served = serveProjectServiceHostChildCheckpoints(
    ends.progress,
    ends.progressAcknowledgement,
    async (value) => {
      const evidence = value as {
        readonly revision: number;
        readonly point: string;
        readonly token: string;
        readonly generation: number;
        readonly processId: number;
      };
      expect(evidence).toMatchObject({ revision: 1, token: TOKEN, processId: launched.processId });
      reached.push({ point: evidence.point, generation: evidence.generation });
      await new Promise<void>((release) => {
        held.set(evidence.point, release);
        arrivals.get(evidence.point)?.();
      });
      return projectServiceHostChildCheckpointChallenge(TOKEN, evidence.point);
    },
  );
  try {
    await endChannelWithLine(ends.gate, TOKEN);
    await endChannelWithLine(ends.credential, "verification-key");
    const readiness = readChildJsonLine(ends.readiness, 20_000);
    await openFirst;
    // The child is blocked in its synchronous checkpoint: no readiness before the reply.
    expect(await settlesWithin(readiness, 300)).toBe(false);
    held.get("database-open-before")!();
    await expect(readiness).resolves.toEqual({
      token: TOKEN,
      processId: launched.processId,
      generation: 1,
      credential: "verification-key\n",
    });

    const artifactJson = JSON.stringify({ source: `${"a".repeat(100_000)}βλ` });
    await writeJsonLine(ends.activationCommand, { generation: 2, artifactJson });
    const reply = readChildJsonLine(ends.activationReply, 20_000);
    await openSecond;
    // Successor activation cannot reply before its checkpoint is answered.
    expect(await settlesWithin(reply, 300)).toBe(false);
    held.get("successor-host-activated")!();
    await expect(reply).resolves.toEqual({
      ok: true,
      token: TOKEN,
      processId: launched.processId,
      generation: 2,
      artifactLength: artifactJson.length,
      artifactSuffix: artifactJson.slice(-12),
    });

    ends.activationCommand.end();
    ends.lifeline.end();
    expect(await launched.exit).toMatchObject({ code: 0, signal: null });
    await served;
    expect(reached).toEqual([
      { point: "database-open-before", generation: 1 },
      { point: "successor-host-activated", generation: 2 },
    ]);
  } catch (error) {
    launched.kill("SIGKILL");
    throw new Error(`${String(error)}\n${stderr}`, { cause: error });
  }
}

async function refusedAcknowledgement(launched: LaunchedProcess): Promise<void> {
  const ends = projectServiceHostChildParentChannels(launched, false);
  let answered = 0;
  const served = serveProjectServiceHostChildCheckpoints(
    ends.progress,
    ends.progressAcknowledgement,
    async () => {
      answered += 1;
      return projectServiceHostChildCheckpointChallenge(TOKEN, "another-point");
    },
  ).catch(() => undefined);
  const readiness = readChildJsonLine(ends.readiness, 20_000);
  await endChannelWithLine(ends.gate, TOKEN);
  await endChannelWithLine(ends.credential, "verification-key");
  // The lifeline stays open until the refusal is reported: the child fails on the
  // acknowledgement, not on parent loss.
  await expect(readiness).resolves.toEqual({
    failure: "project-service launch checkpoint response is invalid",
  });
  expect(answered).toBe(1);
  ends.lifeline.end();
  expect((await launched.exit).code).toBe(1);
  await served;
}

describe("project-service host child launch protocol", () => {
  it("node: runs over the production layout's inherited descriptors", async () => {
    await journey(launchNode(nodeProcessLauncher));
  }, 60_000);

  it("thread: the same protocol code runs over shared memory with no descriptor", async () => {
    await journey(launchThread(createThreadLauncher()));
  }, 60_000);

  it("node: a wrong checkpoint acknowledgement refuses the child before readiness", async () => {
    const launched = launchNode(nodeProcessLauncher);
    launched.stderr?.resume();
    await refusedAcknowledgement(launched);
  }, 60_000);

  it("thread: a wrong checkpoint acknowledgement refuses the child before readiness", async () => {
    await refusedAcknowledgement(launchThread(createThreadLauncher()));
  }, 60_000);
});

const RENEWED_SERVER_SIDE = "0b7f3a52-6c1e-4d2a-9f8b-3e5c7a1d4b60";

describe("activation reply demux", () => {
  /** The child's reply writers over `stream`, as its `activation-reply` channel. */
  const childOver = (stream: PassThrough) =>
    ({
      writeSync: (name: string, text: string) => {
        expect(name).toBe("activation-reply");
        stream.write(text);
      },
    }) as unknown as ChildChannels;

  it("routes preview lines to their sink in order and every other line to the successor reader", async () => {
    const stream = new PassThrough();
    const previews: ProjectServiceHostChildPreviewLine[] = [];
    const ends: Error[] = [];
    const reader = createChildJsonLineReader(stream, {
      line: (line) => previews.push(line),
      ended: (error) => ends.push(error),
    });
    const child = childOver(stream);
    writeProjectServiceHostChildPreviewResult(child, "e1", "apply");
    // A successor reply and a preview answer coalesced in one chunk, and one split across two.
    stream.write(
      `${JSON.stringify({ revision: 1, ok: true, generation: 2 })}\n${JSON.stringify({ revision: 1, kind: "preview-ended", epoch: "e1", reason: "activation" })}\n{"revision":1,"kind":"activ`,
    );
    stream.write(`ation-row","ok":true}\n`);
    // A hold crosses as its reason; a refusal (the stopped host's fault) as its coded failure.
    writeProjectServiceHostChildPreviewResult(child, "e2", "apply", { held: "basis-moved" });
    writeProjectServiceHostChildPreviewResult(child, "e2", "apply", {
      error: Object.assign(
        new Error("KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: the server host stopped"),
        {
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          fault: "system",
          repair: { id: "report-system-fault", params: { component: "server-host" } },
        },
      ),
      refused: true,
    });
    writeProjectServiceHostChildPreviewEnded(child, "e2", "worker-lost");
    writeProjectServiceHostChildPreviewEnded(child, "e2", "environment");
    writeProjectServiceHostChildPreviewResult(child, "e3", "apply", { unchanged: true });
    writeProjectServiceHostChildPreviewResult(child, "e4", "apply", { reverted: true });
    writeProjectServiceHostChildDatabaseAttached(child);
    writeProjectServiceHostChildDatabaseAttached(child, new TypeError("no attach"));
    writeProjectServiceHostChildEnvironmentApplied(child, { outcome: "generation" });
    // The host's renewed server-side value crosses with a success.
    writeProjectServiceHostChildEnvironmentApplied(child, {
      outcome: "in-place",
      serverSide: RENEWED_SERVER_SIDE,
    });
    // The executor's failure may name a site: only its code and reason token cross.
    const executorFailure = {
      outcome: "failed",
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "initialization-threw",
      site: "src/keys.ts:3",
    } as const;
    writeProjectServiceHostChildEnvironmentApplied(child, executorFailure);
    // A failure that is not a code and a reason token never crosses as written.
    writeProjectServiceHostChildEnvironmentApplied(child, {
      outcome: "failed",
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "Invalid URL: sk_test_value_1",
    });
    await expect(reader.read(1_000)).resolves.toEqual({ revision: 1, ok: true, generation: 2 });
    await expect(reader.read(1_000)).resolves.toEqual({
      revision: 1,
      kind: "activation-row",
      ok: true,
    });
    expect(previews).toEqual([
      { revision: 1, kind: "preview-result", epoch: "e1", op: "apply", ok: true },
      { revision: 1, kind: "preview-ended", epoch: "e1", reason: "activation" },
      {
        revision: 1,
        kind: "preview-result",
        epoch: "e2",
        op: "apply",
        ok: false,
        held: "basis-moved",
      },
      {
        revision: 1,
        kind: "preview-result",
        epoch: "e2",
        op: "apply",
        ok: false,
        refused: true,
        failure: {
          code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
          fault: "system",
          message: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: the server host stopped",
          repair: { id: "report-system-fault", params: { component: "server-host" } },
        },
      },
      { revision: 1, kind: "preview-ended", epoch: "e2", reason: "worker-lost" },
      { revision: 1, kind: "preview-ended", epoch: "e2", reason: "environment" },
      { revision: 1, kind: "preview-result", epoch: "e3", op: "apply", ok: true, unchanged: true },
      { revision: 1, kind: "preview-result", epoch: "e4", op: "apply", ok: true, reverted: true },
      { revision: 1, kind: "database-attached", ok: true },
      {
        revision: 1,
        kind: "database-attached",
        ok: false,
        failure: expect.objectContaining({ message: "no attach" }),
      },
      { revision: 1, kind: "environment-applied", outcome: "generation" },
      {
        revision: 1,
        kind: "environment-applied",
        outcome: "in-place",
        serverSide: RENEWED_SERVER_SIDE,
      },
      {
        revision: 1,
        kind: "environment-applied",
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-threw",
      },
      {
        revision: 1,
        kind: "environment-applied",
        outcome: "failed",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "environment-answer-invalid",
      },
    ]);
    expect(ends).toEqual([]);
    // The channel's end reaches the sink once and the successor reader.
    stream.end();
    await expect(reader.read()).rejects.toThrow("activation channel ended without evidence");
    expect(ends.map((error) => error.message)).toEqual([
      "activation channel ended without evidence",
    ]);
  });

  it("fails the channel on a malformed preview line", async () => {
    const stream = new PassThrough();
    const ends: Error[] = [];
    const reader = createChildJsonLineReader(stream, {
      line: () => undefined,
      ended: (error) => ends.push(error),
    });
    stream.write(
      `${JSON.stringify({ revision: 1, kind: "preview-ended", epoch: "e1", reason: "other" })}\n`,
    );
    await expect(reader.read()).rejects.toThrow("malformed preview line");
    expect(ends).toHaveLength(1);
  });

  it("fails the channel on an environment answer that could carry a message", async () => {
    for (const line of [
      { outcome: "applied" },
      { outcome: "generation", code: "KST_SERVER_MODULE_INIT_FAILED" },
      { outcome: "failed", code: "KST_SERVER_MODULE_INIT_FAILED" },
      { outcome: "failed", code: "E_FAIL", reason: "initialization-threw" },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "Invalid URL: sk_test_value_1",
      },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-threw",
        message: "x",
      },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-threw",
        site: "src/a.ts:3",
      },
      // The server-side value is the host's random UUID, and only a success carries it.
      { outcome: "in-place", serverSide: "sk_test_value_1" },
      { outcome: "in-place", serverSide: "" },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-threw",
        serverSide: RENEWED_SERVER_SIDE,
      },
    ]) {
      const stream = new PassThrough();
      const ends: Error[] = [];
      const reader = createChildJsonLineReader(stream, {
        line: () => undefined,
        ended: (error) => ends.push(error),
      });
      stream.write(`${JSON.stringify({ revision: 1, kind: "environment-applied", ...line })}\n`);
      await expect(reader.read(), JSON.stringify(line)).rejects.toThrow("malformed preview line");
      expect(ends).toHaveLength(1);
    }
  });
});

describe("resources line", () => {
  it("answers a `resources` command with the child's own CPU and memory, routed by its id", async () => {
    const stream = new PassThrough();
    const previews: ProjectServiceHostChildPreviewLine[] = [];
    const reader = createChildJsonLineReader(stream, {
      line: (line) => previews.push(line),
      ended: () => undefined,
    });
    writeProjectServiceHostChildResources(
      {
        writeSync: (_name: string, text: string) => stream.write(text),
      } as unknown as ChildChannels,
      7,
    );
    stream.write(`${JSON.stringify({ revision: 1, ok: true, generation: 2 })}\n`);
    await expect(reader.read(1_000)).resolves.toEqual({ revision: 1, ok: true, generation: 2 });
    expect(previews).toEqual([
      {
        revision: 1,
        kind: "resources",
        id: 7,
        cpuMicros: expect.any(Number),
        rssBytes: expect.any(Number),
      },
    ]);
    const [line] = previews as [Extract<ProjectServiceHostChildPreviewLine, { kind: "resources" }>];
    expect(line.cpuMicros).toBeGreaterThan(0);
    expect(line.rssBytes).toBeGreaterThan(0);
  });

  it("fails the channel on an impossible figure or another key", async () => {
    for (const line of [
      { id: 0, cpuMicros: 1, rssBytes: 1 },
      { id: 1, cpuMicros: -1, rssBytes: 1 },
      { id: 1, cpuMicros: 1, rssBytes: 1.5 },
      { id: 1, cpuMicros: Number.MAX_VALUE * 2, rssBytes: 1 },
      { id: 1, cpuMicros: 1, rssBytes: 1, heap: 2 },
      { id: 1, cpuMicros: 1 },
    ]) {
      const stream = new PassThrough();
      const reader = createChildJsonLineReader(stream, {
        line: () => undefined,
        ended: () => undefined,
      });
      stream.write(`${JSON.stringify({ revision: 1, kind: "resources", ...line })}\n`);
      await expect(reader.read(), JSON.stringify(line)).rejects.toThrow("malformed preview line");
    }
  });
});

describe("environment apply command line", () => {
  const line = (content: Readonly<Record<string, unknown>>) => ({
    revision: 1,
    kind: "environment-apply",
    ...content,
  });

  it("crosses as one line whatever its values hold, in both directions", async () => {
    // JSON leaves U+2028 and U+2029 raw and the child's line reader ends a line at either.
    const value = "sk_test\u2028value\u2029_1\r\n\u0085end";
    const lines = [
      line({ changes: [["STRIPE_KEY", value]], names: ["STRIPE_KEY"] }),
      // A successor and a preview line carry project source through the same reader.
      { revision: 2, successor: { source: `const a = "${value}";` } },
      { revision: 1, kind: "prepare-candidate", artifact: { text: value } },
    ];
    const commands = new PassThrough();
    const received: string[] = [];
    const reading = (async () => {
      for await (const text of projectServiceHostChildActivationCommands({
        readable: (name: string) => {
          expect(name).toBe("activation-command");
          return commands;
        },
      } as unknown as ChildChannels))
        received.push(text);
    })();
    for (const each of lines) await writeJsonLine(commands, each);
    commands.end();
    await reading;
    expect(received.map((text) => JSON.parse(text) as unknown)).toEqual(lines);
    expect(ownProjectServiceHostChildEnvironmentApply(JSON.parse(received[0]!))).toEqual({
      changes: [["STRIPE_KEY", value]],
      names: ["STRIPE_KEY"],
    });
    // The child's replies are escaped the same way, whichever reader takes them.
    let written = "";
    writeProjectServiceHostChildActivationReply(
      { writeSync: (_name: string, text: string) => (written += text) } as unknown as ChildChannels,
      { revision: 1, ok: false, message: value },
    );
    expect(written).not.toMatch(/[\u2028\u2029]/u);
    expect(written.endsWith("\n") && written.indexOf("\n")).toBe(written.length - 1);
    expect(JSON.parse(written)).toEqual({ revision: 1, ok: false, message: value });
  });

  it("owns each changed name with its value or absence, and the .env name list", () => {
    const owned = ownProjectServiceHostChildEnvironmentApply(
      line({
        changes: [
          ["STRIPE_KEY", "sk_test_value_1"],
          ["PUBLIC_SITE", ""],
          ["REMOVED", null],
          // An inherited name is any name a process environment holds.
          ["npm_config.cache-dir", "/tmp/cache"],
        ],
        names: ["STRIPE_KEY", "PUBLIC_SITE", "__proto__"],
      }),
    );
    expect(owned).toEqual({
      changes: [
        ["STRIPE_KEY", "sk_test_value_1"],
        ["PUBLIC_SITE", ""],
        ["REMOVED", null],
        ["npm_config.cache-dir", "/tmp/cache"],
      ],
      names: ["STRIPE_KEY", "PUBLIC_SITE", "__proto__"],
    });
    expect(Object.isFrozen(owned.changes) && Object.isFrozen(owned.names)).toBe(true);
    expect(ownProjectServiceHostChildEnvironmentApply(line({ changes: [], names: [] }))).toEqual({
      changes: [],
      names: [],
    });
  });

  it("refuses a malformed line with an error that names no name and no value", () => {
    const value = "sk_test_value_1";
    for (const content of [
      {},
      { changes: [] },
      { names: [] },
      { changes: [], names: [], extra: 1 },
      { changes: {}, names: [] },
      { changes: [], names: "A" },
      { changes: [["A"]], names: [] },
      { changes: [["A", value, value]], names: [] },
      { changes: [{ name: "A", value }], names: [] },
      { changes: [["A", 1]], names: [] },
      { changes: [["A", undefined]], names: [] },
      { changes: [["", value]], names: [] },
      { changes: [["A=B", value]], names: [] },
      { changes: [["A\0", value]], names: [] },
      { changes: [["A", `${value}\0`]], names: [] },
      // One name twice: the second value would silently win.
      {
        changes: [
          ["A", value],
          ["A", null],
        ],
        names: [],
      },
      // The names the launch sets last are never applied.
      { changes: [["KARST_PROJECT_ENVIRONMENT_NAMES", "[]"]], names: [] },
      { changes: [["KARST_PROJECT_PACKAGE_ROOT", value]], names: [] },
      { changes: [["KARST_RUNTIME_ONLY_PACKAGES", "[]"]], names: [] },
      { changes: [], names: ["A", "A"] },
      { changes: [], names: ["A", 1] },
      { changes: [], names: ["A=B"] },
      { changes: [], names: [""] },
    ]) {
      let thrown: unknown;
      try {
        ownProjectServiceHostChildEnvironmentApply(line(content));
      } catch (error) {
        thrown = error;
      }
      expect(thrown, JSON.stringify(content)).toBeInstanceOf(TypeError);
      expect((thrown as Error).message).toBe("project-service environment apply is invalid");
    }
    for (const other of [null, [], "line", { revision: 2, kind: "environment-apply" }])
      expect(() => ownProjectServiceHostChildEnvironmentApply(other)).toThrow(TypeError);
    expect(() =>
      ownProjectServiceHostChildEnvironmentApply({
        revision: 1,
        kind: "database-attach",
        changes: [],
        names: [],
      }),
    ).toThrow(TypeError);
  });
});

describe("built project-service host child entry", () => {
  it("loads without TypeScript, which a served revision never needs", () => {
    const entry = new URL(
      "../../../.karst/test-fixtures/project-service-runtime/dist/project-service-host-child.js",
      import.meta.url,
    );
    const loaded = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import { createRequire } from "node:module";',
          `await import(${JSON.stringify(entry.href)});`,
          "const cache = Object.keys(createRequire(import.meta.url).cache);",
          'console.log(JSON.stringify(cache.filter((path) => path.includes("typescript"))));',
        ].join("\n"),
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(JSON.parse(loaded)).toEqual([]);
  });
});
