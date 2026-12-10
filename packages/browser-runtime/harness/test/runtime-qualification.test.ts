// The service process reaches accepted-ready on the browser runtime and reopens the history
// it wrote, on the browser image. The service process launches the host child through the browser process seam
// and the project reaches serving-ready. The page inspects and exports a running service process over its
// control channel, and the archive round-trips. Two service process runs: a first visit, then a
// reopen that also runs the runtime-written module and Node realm probes and the export.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { admitEjectFilesV5 } from "../../../cli/src/admit-v5.js";
import {
  readStarter,
  starterContentHash,
  starterHistoryIdentity,
} from "../../../catalog/src/starters.js";
import { CHECKOUT_STARTERS } from "../../src/starter-bundles.js";
import { openHarness, type Harness } from "../src/harness.js";
import { headerTable } from "../../src/headers.js";
import { ensureImage } from "../../src/image.js";
import { ensureStarterBundle } from "../../src/starter-bundles.js";
import { packedImageFiles } from "./image-pack-fixture.js";

type Exported =
  | {
      readonly ok: true;
      readonly acceptedRevisionId: string;
      readonly acceptedRecordId: string;
      readonly files: Record<string, string>;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

interface Visit {
  readonly acceptedMs: number;
  readonly row: {
    readonly milestone: string;
    readonly state: string;
    readonly work: Record<string, number>;
  };
  readonly stopMs: number;
  /** The service process's measurement lines. */
  readonly marks: readonly {
    readonly kind: string;
    readonly milestone?: string;
    readonly state?: string;
  }[];
  /** Each boot pack's content coding (`packs`). */
  readonly image?: {
    readonly packs: readonly { readonly path: string; readonly contentDecoded: boolean }[];
  };
  /** The supervisor's exit event: the service process's own exit code, or the error that ended its run. */
  readonly exit?: { readonly exitCode?: number; readonly error?: string };
  readonly history: {
    readonly entries: readonly unknown[];
    readonly meta: readonly unknown[];
    readonly sha256: string;
  };
  /** The page broker's launch, thread and HTTP events: only the browser platform reaches the broker. */
  readonly brokerEvents: readonly {
    readonly type: string;
    readonly pid: number;
    readonly [key: string]: unknown;
  }[];
  /** The driver run of the runtime-written module probe (`runtimeModule`). */
  readonly runtimeModule?: {
    readonly exit: { readonly code: number | null; readonly signal: string | null };
    readonly stdout: string;
    readonly stderr: string;
  };
  /** The same driver run, of the Node Worker/spawn probe (`programRealms`). */
  readonly programRealms?: {
    readonly exit: { readonly code: number | null; readonly signal: string | null };
    readonly stdout: string;
    readonly stderr: string;
  };
  /** `inspect` and the export from the running service process (`exportProject`). */
  readonly inspection?: {
    readonly ok: boolean;
    readonly service?: string;
    readonly status?: unknown;
  };
  readonly exported?: Exported;
  /** `karst/` Web Locks held at the readiness line: only the browser platform takes Web Locks. */
  readonly heldLocks: readonly string[];
  /** `karst/` Web Locks still held once `stop()` resolved: none. */
  readonly locksAfterStop: readonly string[];
  /** The karstbox document requested through the gateway (`probe`). */
  readonly served?: {
    readonly status: number;
    readonly contentType: string | null;
    readonly bytes: number;
    readonly head: string;
    readonly ms: number;
    /** Helm's source list and read routes, posted with the document's client. */
    readonly source: {
      readonly list: { readonly status: number; readonly body: unknown };
      readonly read: { readonly status: number; readonly body: unknown };
    };
  };
  readonly stderrTail: string;
}

async function open(): Promise<Harness> {
  let version = "";
  const harness = await openHarness({
    image: true,
    originMode: "separate",
    embedding: false,
    expected: (origins) => headerTable(origins, {}, "separate"),
    webRoots: [
      fileURLToPath(new URL("../runtime", import.meta.url)),
      fileURLToPath(new URL("../../producer", import.meta.url)),
    ],
    // A regular disposable profile, so OPFS behaves as it does for a person's browser.
    karstbox: () => ({ imageVersion: version }),
  });
  version = harness.boot!.version;
  // This document has no launcher script, so nothing else opens the project's storage.
  await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
  return harness;
}

function visit(
  harness: Harness,
  options: {
    readonly until?: "accepted-ready" | "serving-ready";
    readonly probe?: boolean;
    readonly packs?: boolean;
    readonly runtimeModule?: boolean;
    readonly programRealms?: boolean;
    readonly exportProject?: boolean;
  } = {},
): Promise<Visit> {
  return harness.page.evaluate(
    `import('/host/runtime-qualification-page.js').then((page) => page.visit(${JSON.stringify({
      imageVersion: harness.boot!.version,
      previewOrigin: harness.origins.preview,
      ...options,
    })}))`,
  );
}

interface Realm {
  readonly reportedId: number;
  readonly exit: { readonly code: number; readonly signal: string | null };
  readonly identity: {
    readonly pid: number;
    readonly ppid: number;
    readonly threadId: number;
    readonly nestedThread?: Realm;
    readonly nestedSpawn?: Realm;
  };
}

/**
 * A module written at runtime loads the image's one drizzle instance; a second starter instance
 * is refused.
 */
function expectRuntimeModule(run: Visit): void {
  const probe = run.runtimeModule!;
  const line = /^RUNTIME_MODULE_PROBE:(\{.*\})$/mu.exec(probe.stdout)?.[1];
  expect(line, JSON.stringify(probe)).toBeDefined();
  expect(JSON.parse(line!)).toEqual({
    packageImport: "file:///runtime/karst/dist/drizzle/pg-core.js",
    workspace: {
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      reason: "second-module-instance",
    },
    ownSamePgTable: true,
    computedSamePgTable: true,
    ownTableIsImagePgTable: true,
    computedTableIsImagePgTable: true,
  });
  expect(probe.exit, probe.stderr).toEqual({ code: 0, signal: null });
}

/**
 * Native and nested Node realms initialize with shared image identity, tracked launches and
 * runtime fetch.
 */
function expectProgramRealms(run: Visit): void {
  const probe = run.programRealms!;
  const line = /^PROGRAM_REALMS_PROBE:(\{.*\})$/mu.exec(probe.stdout)?.[1];
  expect(line, JSON.stringify(probe)).toBeDefined();
  const realms = JSON.parse(line!) as {
    parent: { pid: number };
    spawned: Realm;
    thread: Realm;
    pageThread: Realm;
  };
  expect(probe.exit, probe.stderr).toEqual({ code: 0, signal: null });
  expect(realms.parent).toEqual({
    pid: expect.any(Number),
    ppid: 0,
    runtimePid: realms.parent.pid,
    runtimeInstalled: true,
    runtimeFrozen: true,
  });
  const parentPid = realms.parent.pid;
  const nestedThread = realms.thread.identity.nestedThread!;
  const nestedSpawn = realms.thread.identity.nestedSpawn!;
  for (const [child, env] of [
    [realms.spawned, "from-current-parent"],
    [nestedSpawn, "from-current-thread"],
  ] as const) {
    expect(child.exit).toEqual({ code: 0, signal: null });
    expect(child.reportedId).toBe(child.identity.pid);
    expect(child.identity).toEqual({
      pid: child.reportedId,
      ppid: parentPid,
      isMainThread: true,
      threadId: 0,
      parentPort: false,
      runtimeInstalled: true,
      runtimePid: child.reportedId,
      runtimeFrozen: true,
      env,
    });
    expect(run.brokerEvents).toContainEqual(
      expect.objectContaining({
        type: "process-launch",
        pid: child.reportedId,
        ppid: parentPid,
      }),
    );
    expect(run.brokerEvents).toContainEqual({
      type: "process-exit",
      pid: child.reportedId,
      code: 0,
      signal: null,
    });
  }
  expect(new Set([1, parentPid, realms.spawned.reportedId, nestedSpawn.reportedId]).size).toBe(4);
  for (const [child, env] of [
    [realms.thread, "from-current-parent"],
    [nestedThread, "from-current-thread"],
    [realms.pageThread, "from-current-parent"],
  ] as const) {
    expect(child.exit).toEqual({ code: 0, signal: null });
    expect(child.reportedId).toBe(child.identity.threadId);
    expect(child.identity).toMatchObject({
      pid: parentPid,
      ppid: 0,
      isMainThread: false,
      threadId: child.reportedId,
      parentPort: true,
      runtimeInstalled: true,
      runtimePid: parentPid,
      runtimeFrozen: true,
      env,
    });
    const events = run.brokerEvents.filter(
      (event) => event.pid === parentPid && event.workerId === child.reportedId,
    );
    expect(events.filter((event) => event.type === "worker-spawn")).toHaveLength(1);
    expect(events.filter((event) => event.type === "worker-exit")).toEqual([
      expect.objectContaining({ code: 0 }),
    ]);
  }
  expect(
    new Set([realms.thread.reportedId, nestedThread.reportedId, realms.pageThread.reportedId]).size,
  ).toBe(3);
  expect(realms.thread.identity).toMatchObject({
    sameImageInstance: true,
    suffixIdentity: true,
    hooked: true,
    hookCalls: 1,
    loopback: { status: 200, html: true },
    relayRefusal: {
      code: "ENETUNREACH",
      message: expect.stringContaining("guest-network-unavailable"),
    },
  });
  // Native Worker stdout belongs to its parent; it is not lost to the page-only log route.
  expect(probe.stdout).toContain("R3_NATIVE_THREAD_OUTPUT\n");
  expect(probe.stdout).not.toContain("control:r3-page-output-spoof");
  expect(run.stderrTail).toContain("control:r3-page-output-spoof");
  const launched = run.brokerEvents
    .filter((event) => event.type === "process-launch")
    .map((event) => event.pid);
  const exited = run.brokerEvents
    .filter((event) => event.type === "process-exit")
    .map((event) => event.pid);
  expect([...exited].sort((a, b) => a - b)).toEqual([...launched].sort((a, b) => a - b));
}

function tree(exported: Exported | undefined): Map<string, Uint8Array> {
  if (exported === undefined || !exported.ok) throw new Error(JSON.stringify(exported));
  return new Map(
    Object.entries(exported.files).map(([path, data]) => [
      path,
      Uint8Array.from(Buffer.from(data, "base64")),
    ]),
  );
}

/**
 * The running export is the accepted head the service process reports, verified byte for byte against its manifest.
 * The starter's default client is interpreted; the native tree keeps its source as an ES module.
 */
async function expectExport(run: Visit): Promise<void> {
  expect(run.inspection, JSON.stringify(run.inspection)).toMatchObject({
    ok: true,
    service: "running",
    status: { project: "ready" },
  });
  const files = tree(run.exported);
  const admitted = await admitEjectFilesV5(files);
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  const exported = run.exported as Extract<Exported, { ok: true }>;
  expect(admitted.manifest.accepted).toMatchObject({
    acceptedRevisionId: exported.acceptedRevisionId,
    acceptedRecordId: exported.acceptedRecordId,
  });
  expect(admitted.manifest.native).toBeDefined();
  expect(admitted.manifest.executionContract.modules).toContainEqual(
    expect.objectContaining({
      modulePath: "src/app.tsx",
      client: "interpreter",
    }),
  );
  // The tree embeds the image release's runtime archive and a lockfile naming it.
  expect(JSON.parse(new TextDecoder().decode(files.get("package.json"))).dependencies.karst).toBe(
    "file:.karst-release/karst-runtime.tgz",
  );
  expect(files.has(".karst-release/karst-runtime.tgz")).toBe(true);
  expect(files.has("package-lock.json")).toBe(true);
}

describe("browser runtime qualification", () => {
  it("ships only browser runtime content in the browser image", async () => {
    const { dir, boot } = await ensureImage();
    const files = await packedImageFiles(dir, boot);
    const paths = [...files.keys()];
    expect(paths).toEqual(
      expect.arrayContaining([
        "browser/lowered.json",
        "karst/dist/bin.js",
        "host/browser-node/index.js",
      ]),
    );
    // `karst/dist` is lowered in place: no twin, and the release path and the starter's copy name
    // one content, the lowered text, which boot loads.
    expect(paths.filter((path) => path.startsWith("browser/karst/dist/"))).toEqual([]);
    const bin = new TextDecoder().decode(files.get("karst/dist/bin.js"));
    expect(new TextDecoder().decode(files.get("starter/node_modules/karst/dist/bin.js"))).toBe(bin);
    expect(bin).toContain('"file:///runtime/karst/dist/bin.js"');
    expect(bin).toContain('from "../../browser/layer/builtin/');
    const late = new Set<string>();
    for (const group of ["agent", "pglite", "host"])
      for (const path of (await packedImageFiles(dir, boot, group)).keys()) late.add(path);
    expect(
      [...late].filter(
        (path) => path.startsWith("karst/dist/") || path.startsWith("starter/node_modules/karst/"),
      ),
    ).toEqual([]);
    expect(
      paths.filter(
        (path) => path.startsWith("webc/") || path.startsWith("node_modules/@wasmer/sdk/"),
      ),
    ).toEqual([]);
    // No starter is in the image; the selected starter bundle supplies one.
    expect(
      paths.filter(
        (path) =>
          path === "admitted-starter.sqlite" ||
          path.endsWith(".karst/opening.json") ||
          /(?:^|\/)karst\/starters\//u.test(path),
      ),
    ).toEqual([]);
    // The browser image's identity names no Wasmer SDK.
    expect(boot.pins.npm).not.toHaveProperty("@wasmer/sdk");
  }, 600_000);

  it("serves and reopens the host application, runs runtime programs and exports", async () => {
    const harness = await open();
    try {
      // The first visit also reports the content coding of every boot pack.
      const first = await visit(harness, { until: "serving-ready", probe: true, packs: true });
      const again = await visit(harness, {
        until: "serving-ready",
        probe: true,
        runtimeModule: true,
        programRealms: true,
        exportProject: true,
      });
      process.stdout.write(
        `serving: ${JSON.stringify(
          [first, again].map((run) => ({
            servingMs: Math.round(run.acceptedMs),
            stopMs: Math.round(run.stopMs),
            exit: run.exit,
            served:
              run.served === undefined
                ? undefined
                : { ...run.served, head: run.served.head.slice(0, 120), source: undefined },
            heldLocks: run.heldLocks,
            brokerEvents: run.brokerEvents,
          })),
        )}\n`,
      );
      for (const run of [first, again]) {
        expect(run.row, `${JSON.stringify(run.row)}\n${run.stderrTail}`).toMatchObject({
          milestone: "serving-ready",
          state: "ready",
        });
        expect(run.marks).toContainEqual(
          expect.objectContaining({ milestone: "accepted-ready", state: "ready" }),
        );
        // The service process runs on the browser platform: its mutation lease is a Web Lock, which only the thin
        // composition takes.
        expect(run.heldLocks).toContain("karst/mutation-lease//workspace");
        // The gateway is served through runtime HTTP: a page broker registration, not node:http.
        expect(run.brokerEvents).toContainEqual(
          expect.objectContaining({ type: "http-serve", pid: 1, port: 3000 }),
        );
        // The service process launched the host child through the browser process seam (a page broker `launch`).
        const host = run.brokerEvents.find(
          (event) => event.type === "process-launch" && event.ppid === 1,
        );
        expect(host?.argv, JSON.stringify(run.brokerEvents)).toContain("--project-service-child");
        // The host application serves through runtime HTTP. Serving-ready needs its readiness and
        // health answers, which the service process requests in-runtime over that serving, never through node:http.
        const serving = run.brokerEvents.find(
          (event) => event.type === "http-serve" && event.pid === host!.pid,
        );
        expect(serving).toBeDefined();
        expect(run.brokerEvents).toContainEqual(
          expect.objectContaining({
            type: "http-connect",
            pid: 1,
            serverPid: host!.pid,
            port: serving!.port,
          }),
        );
        // The page's own request to the gateway (as the preview forwarder sends it) is answered.
        expect(run.served).toMatchObject({
          status: 200,
          contentType: expect.stringContaining("text/html"),
        });
        // Helm's source routes answer from the accepted source in the browser runtime, with no Pi.
        expect(run.served!.source, JSON.stringify(run.served!.source)).toMatchObject({
          list: {
            status: 200,
            body: {
              outcome: "listed",
              files: expect.arrayContaining([expect.objectContaining({ path: "src/app.tsx" })]),
            },
          },
          read: {
            status: 200,
            body: { outcome: "read", rows: [{ path: "src/app.tsx", startLine: 1, endLine: 1 }] },
          },
        });
        // SIGTERM ends the service process, which stops its host child; both exit 0 inside the grace, and teardown
        // leaves no `karst/` Web Lock.
        expect(run.brokerEvents).toContainEqual({
          type: "process-exit",
          pid: host!.pid,
          code: 0,
          signal: null,
        });
        expect(run.exit).toMatchObject({ exitCode: 0 });
        expect(run.stopMs).toBeLessThan(10_000);
        expect(run.locksAfterStop).toEqual([]);
      }
      // Chrome advertises zstd on loopback, so the harness serves every boot pack in that coding.
      expect(first.image!.packs.length).toBeGreaterThan(0);
      expect(first.image!.packs.every((pack) => pack.contentDecoded)).toBe(true);
      // The first visit restored the empty bundle's admitted starter: its fixed lineage, never a
      // new admission.
      expect(first.history.entries).toHaveLength(1);
      const version = harness.boot!.version;
      const lineage = starterHistoryIdentity(
        version,
        starterContentHash(readStarter("empty", CHECKOUT_STARTERS)),
      );
      expect(first.history.entries[0]).toMatchObject({
        sequence: 0,
        head_sequence: 0,
        head_session_id: lineage.sessionId,
        head_wal_epoch: lineage.walEpoch,
      });
      // Its rows are the bundle's own (entry, revision and record ids included).
      const bundle = await ensureStarterBundle(await ensureImage(), "empty");
      const scratch = await mkdtemp(join(tmpdir(), "karst-qualification-history-"));
      try {
        const historyPath = join(scratch, "history.sqlite");
        await writeFile(
          historyPath,
          zstdDecompressSync(await readFile(join(bundle.dir, "history.sqlite.zst"))),
        );
        const shipped = new DatabaseSync(historyPath, { readOnly: true });
        try {
          expect(first.history.entries).toEqual(
            shipped
              .prepare(
                "SELECT sequence, entry_id, accepted_revision_id, " +
                  "accepted_record_id, head_session_id, head_wal_epoch, head_sequence, head_project_id " +
                  "FROM accepted_entries ORDER BY sequence",
              )
              .all(),
          );
        } finally {
          shipped.close();
        }
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
      // The reopen serves the same accepted history, and its probes and export left it unchanged.
      expect(again.history.entries).toEqual(first.history.entries);
      expect(again.history.meta).toEqual(first.history.meta);
      expectRuntimeModule(again);
      expectProgramRealms(again);
      await expectExport(again);
    } finally {
      await harness.close();
    }
  }, 900_000);
});
