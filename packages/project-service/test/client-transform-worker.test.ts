import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { nodeWorkerFactory } from "@karst/os/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ClientCompileError,
  ClientUnboundTagError,
  clientInputForRevision,
  type EmitRevisionInput,
} from "../../client-compiler/src/index.js";
import {
  inProcessClientTransformPort,
  installClientTransformPort,
  type ClientTransformInput,
  type ClientTransformOp,
  type ClientTransformPort,
} from "../../client-compiler/src/compile/client-transform-port.js";
import type { EmittedModule } from "../../client-compiler/src/compile/contracts.js";
import {
  clientChunkScanSessionV1,
  resetChunkScanCachesForTests,
} from "../../client-compiler/src/compile/import-merge.js";
import {
  clientCompiledOwnerLinkInputsV1,
  compileRevisionChunks,
  emitRevision,
  type CompiledRevisionChunks,
} from "../../client-compiler/src/compile/emit-revision-core.js";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences.js";
import {
  createClientTransformPool,
  type ClientTransformPool,
} from "../src/client-transform-pool.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const LIBRARY: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  url: "/__karst/client-library.js",
  map: new Uint8Array(),
});
const refuseEcosystem = async (): Promise<EmittedModule> => {
  throw new Error("unexpected ecosystem request");
};

type Files = ReadonlyArray<{ readonly path: string; readonly source: string }>;

async function revisionOf(files: Files): Promise<EmitRevisionInput> {
  const project = await normalizeProjectModules([...files], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "client-transform-worker-test",
      walEpoch: "client-transform-worker-test-v1",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  return clientInputForRevision({
    routing: undefined,
    project,
    projectId: "worker",
    authoredSiteRoster,
  });
}

let pool: ClientTransformPool;

beforeAll(() => {
  pool = createClientTransformPool({ workerFactory: nodeWorkerFactory });
});
afterAll(async () => {
  await pool.close();
});

async function on<T>(
  port: ClientTransformPort,
  run: () => Promise<T>,
): Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }
> {
  // Start from empty caches, so this port runs every job instead of reading what another left.
  resetChunkScanCachesForTests();
  const restore = installClientTransformPort(port);
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  } finally {
    restore();
  }
}

/** Every object's path and frozen bit, walked as a tree. */
function frozenShape(value: unknown, path = "$", out: string[] = []): string[] {
  if (value === null || typeof value !== "object") return out;
  out.push(`${path}:${Object.isFrozen(value) ? "frozen" : "open"}`);
  if (value instanceof Map) {
    for (const [key, item] of value) frozenShape(item, `${path}.get(${String(key)})`, out);
  } else if (!ArrayBuffer.isView(value)) {
    for (const [key, item] of Object.entries(value)) frozenShape(item, `${path}.${key}`, out);
  }
  return out;
}

function compiledView(compiled: CompiledRevisionChunks) {
  return {
    chunks: compiled.chunks,
    sites: [...compiled.sites],
    siteObservations: [...compiled.siteObservations],
  };
}

function emittedView(emitted: Awaited<ReturnType<typeof emitRevision>>) {
  return {
    cold: emitted.cold,
    sites: [...emitted.sites],
    authoredSiteBindings: emitted.authoredSiteBindings,
    signalFacts: emitted.signalFacts,
    owners: emitted.linkOwners.map((owner) => ({
      path: owner.path,
      authorityId: owner.authorityId,
      authorityBytes: owner.authorityBytes,
      link: clientCompiledOwnerLinkInputsV1(owner),
    })),
  };
}

function errorView(error: unknown) {
  expect(error).toBeInstanceOf(Error);
  const e = error as Error & Partial<ClientCompileError> & { cause?: unknown };
  return {
    constructor: e.constructor,
    name: e.name,
    message: e.message,
    code: e.code,
    fault: e.fault,
    slot: e.slot,
    phase: e.phase,
    params: e.params,
    repair: e.repair,
    cause: e.cause instanceof Error ? { name: e.cause.name, message: e.cause.message } : e.cause,
  };
}

const compile = (input: EmitRevisionInput) => () =>
  compileRevisionChunks(input, LIBRARY, refuseEcosystem);
const emit = (input: EmitRevisionInput) => () => emitRevision(input, LIBRARY, refuseEcosystem);

const COMPONENT_FILES: Files = [
  {
    path: "app/button.tsx",
    source: `export function Button(props: { label: string }) {
  return <button class="b">{props.label}</button>;
}
`,
  },
  {
    path: "app/panel.tsx",
    source: `import { Button } from "./button";
export function Panel(props: { title: string }) {
  return <section><h2>{props.title}</h2><Button label="go" /></section>;
}
`,
  },
  {
    path: "app/main.tsx",
    source: `import { For, Show, createSignal } from "solid-js";
import { Panel } from "./panel";
const LABEL = "items";
let clicks = 0;
function title(value: string) { return value.toUpperCase(); }
export function App(props: {}) {
  const [items] = createSignal(["a", "b"]);
  return <main>
    <Show when={items().length > 0} fallback={<p>none</p>}>
      <Panel title={title(LABEL)} />
    </Show>
    <For each={items()}>{(item) => <Panel title={item + clicks} />}</For>
  </main>;
}
`,
  },
];

describe("client transform worker pool", () => {
  it("compiles and links a revision identically in process and in the worker", async () => {
    const input = await revisionOf(COMPONENT_FILES);
    const local = await on(inProcessClientTransformPort, compile(input));
    const worker = await on(pool, compile(input));
    if (!local.ok) throw local.error;
    if (!worker.ok) throw worker.error;
    expect(compiledView(worker.value)).toStrictEqual(compiledView(local.value));
    expect(frozenShape(compiledView(worker.value))).toEqual(frozenShape(compiledView(local.value)));

    const localEmit = await on(inProcessClientTransformPort, emit(input));
    const ops = new Set<ClientTransformOp>();
    const counting: ClientTransformPort = Object.freeze({
      run<K extends ClientTransformOp>(op: K, job: ClientTransformInput<K>) {
        ops.add(op);
        return pool.run(op, job);
      },
    });
    const workerEmit = await on(counting, emit(input));
    // The link scans what no idle scan has delivered yet, so `chunkScan` depends on timing.
    expect([...ops].filter((op) => op !== "chunkScan").sort()).toEqual([
      "checkMergedModule",
      "compileDeclaration",
    ]);
    if (!localEmit.ok) throw localEmit.error;
    if (!workerEmit.ok) throw workerEmit.error;
    expect(emittedView(workerEmit.value)).toStrictEqual(emittedView(localEmit.value));
    expect(frozenShape(emittedView(workerEmit.value).owners)).toEqual(
      frozenShape(emittedView(localEmit.value).owners),
    );
    expect(workerEmit.value.linkOwners.length).toBeGreaterThan(1);
  }, 60_000);

  it("delivers the worker's idle scans of its compiled chunks, so the link sends no scan job", async () => {
    const input = await revisionOf(COMPONENT_FILES);
    const local = await on(inProcessClientTransformPort, emit(input));
    if (!local.ok) throw local.error;
    const ops: ClientTransformOp[] = [];
    const counting: ClientTransformPort = Object.freeze({
      run<K extends ClientTransformOp>(op: K, job: ClientTransformInput<K>) {
        ops.push(op);
        return pool.run(op, job);
      },
    });
    // The shared scan caches, read by this test's own chunk texts: a scan another test's compile
    // left in the worker's idle queue counts only if it is of the same bytes.
    const caches = clientChunkScanSessionV1();
    const linked = await on(counting, async () => {
      const compiled = await compileRevisionChunks(input, LIBRARY, refuseEcosystem);
      const codes = new Set(compiled.chunks.map((chunk) => chunk.code));
      const arrived = () =>
        [...codes].every(
          (code) =>
            caches.occupancy.has(code) && caches.parts.has(code) && caches.identifiers.has(code),
        );
      const deadline = Date.now() + 20_000;
      while (!arrived() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(arrived()).toBe(true);
      ops.length = 0;
      // The compile outputs are kept, so this emission compiles nothing and only links.
      return emitRevision(input, LIBRARY, refuseEcosystem);
    });
    if (!linked.ok) throw linked.error;
    expect(ops).not.toContain("compileDeclaration");
    expect(ops).not.toContain("chunkScan");
    expect(emittedView(linked.value)).toStrictEqual(emittedView(local.value));
  }, 60_000);

  it("starts no idle scan while the pool's scans are held, and scans after the release", async () => {
    // Bytes no other test compiles, so no scan another test left queued can be of them.
    const input = await revisionOf(
      COMPONENT_FILES.map((file) =>
        file.path === "app/button.tsx"
          ? { ...file, source: file.source.replace('class="b"', 'class="held"') }
          : file,
      ),
    );
    const caches = clientChunkScanSessionV1();
    // The chunks this test's compile jobs returned; an output the compile store kept is not
    // compiled, so the worker never queues it.
    const fresh = new Set<string>();
    const recording: ClientTransformPort = Object.freeze({
      run<K extends ClientTransformOp>(op: K, job: ClientTransformInput<K>) {
        const reply = pool.run(op, job);
        if (op === "compileDeclaration")
          void reply.then(
            (output) => fresh.add((output as { readonly code: string }).code),
            () => undefined,
          );
        return reply;
      },
    });
    const release = pool.holdIdleScans();
    let released = false;
    try {
      const compiled = await on(recording, () =>
        compileRevisionChunks(input, LIBRARY, refuseEcosystem),
      );
      if (!compiled.ok) throw compiled.error;
      const codes = [...fresh];
      expect(codes.length).toBeGreaterThan(0);
      const scannedCount = () => codes.filter((code) => caches.occupancy.has(code)).length;
      // A gap with nothing to answer, as between two owners of an emission: an unheld worker
      // scans here (the case above). Then a request after it, answered without any scan first.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(scannedCount()).toBe(0);
      const checked = await pool.run("checkMergedModule", {
        code: "export default 1;\n",
        trailer: "",
        census: false,
        slot: "<merge>" as ClientTransformInput<"checkMergedModule">["slot"],
        droppedNames: [],
        foreignNames: [],
      });
      expect(checked.kind).toBe("checked");
      expect(scannedCount()).toBe(0);
      release();
      released = true;
      const deadline = Date.now() + 20_000;
      while (scannedCount() < codes.length && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(scannedCount()).toBe(codes.length);
    } finally {
      if (!released) release();
    }
  }, 60_000);

  it("rebuilds a user-fault unbound tag from the worker with its class and repair", async () => {
    const bound = await revisionOf([
      {
        path: "app/main.tsx",
        source: `function Box(props: {}) { return <i>box</i>; }
export function App(props: {}) { return <div><Box /></div>; }
`,
      },
    ]);
    // Spell the tag as a name nothing binds. The equal length keeps every position, so the
    // element still meets its roster row and fails only at tag resolution.
    const input = {
      ...bound,
      declarations: bound.declarations.map((row) => {
        if (row.def !== "app/main.tsx#App") return row;
        if (!row.source.includes("<Box />")) throw new Error("App has no <Box />");
        return { ...row, source: row.source.replace("<Box />", "<Tag />") };
      }),
    };
    const local = await on(inProcessClientTransformPort, compile(input));
    const worker = await on(pool, compile(input));
    expect(local.ok).toBe(false);
    expect(worker.ok).toBe(false);
    const error = (worker as { error: unknown }).error;
    expect(error).toBeInstanceOf(ClientUnboundTagError);
    expect(error).toMatchObject({
      fault: "user",
      slot: "app/main.tsx#App",
      repair: { id: "bind-or-import-component", params: { tag: "Tag" } },
    });
    expect(errorView(error)).toStrictEqual(errorView((local as { error: unknown }).error));
  }, 60_000);
});
