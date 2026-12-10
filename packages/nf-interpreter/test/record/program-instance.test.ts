// Relaxed instantiation of program-shaped NF records: only a
// host-composed shared execution selects relaxed crossings; the negative controls are reachable
// from tests only.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  FuelMeter,
  isInterpError,
  isInterpreterHostAbort,
  relaxedAmbientTable,
  mintInterpreterHostAbort,
  readRelaxedAmbientHostValues,
  type InterpreterInstance,
  type InvocationFrame,
  type InstanceEnvironment,
  type RelaxedJsxHost,
} from "@karst/nf-interpreter/evaluator";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  assemblyMarkerBodyV1,
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  type CatalogRecordResolverV1,
  declarationLocalNames,
  isProjectSpecifier,
  RELAXED_PROFILE_ID,
  moduleStatements,
  type NfProjectEnvelope,
  type PartitionManifest,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { describe, expect, it } from "vitest";

import {
  createSharedHostBindingRegistry,
  deriveNfProjectionsCold,
  instantiateSharedInterpreter,
  programInlineServerView,
  type NfProjections,
  type QualifiedSharedNfExecution,
} from "../../src/record/index";
import { partitionStatementIndices } from "../../src/record/link-support";
import type { InterpreterActivation } from "../../src/record/shared-instance";
import { instantiateSharedInterpreterWithControls } from "../../src/record/shared-test-controls";
import { coldAdmit, coldAdmitted, hostCompose, issuerQualify } from "./cold-link";

const PROGRAM_PATH = "program.tsx";
const APP_SOURCE = `export const store = { count: 0 };
export function boom(): number { throw new Error("boom"); }
export function double(value: number): number { return value * 2; }
`;
const PROGRAM_SOURCE = `import { boom, store } from "./app";
export function read() { return store.count; }
export function same(value: unknown) { return value === store; }
export function title() { document.title = "set"; return document.title; }
export function caught() { try { return boom(); } catch (error) { return error; } }
`;

const PROGRAM_LINK = { jsxTagReferences: true, declarationOwnership: true } as const;

/** The issuer's checks, then a host's composition: the execution a host instantiates. */
function composedExecution(
  project: NfProjectEnvelope,
  manifest: PartitionManifest,
  paths: readonly string[],
  projections?: NfProjections,
): QualifiedSharedNfExecution {
  const admitted = coldAdmitted(project, manifest, PROGRAM_LINK);
  const issued = issuerQualify(admitted, paths, projections);
  if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
  const composed = hostCompose(admitted);
  if (!composed.ok) throw new Error(JSON.stringify(composed.diagnostics));
  return composed.execution;
}

/** A shared instance with no host bindings. */
function instantiate(execution: QualifiedSharedNfExecution, activation: InterpreterActivation) {
  return instantiateSharedInterpreter(execution, {
    ...activation,
    hostRegistry: createSharedHostBindingRegistry([]),
  });
}

const APP_IMAGE = {
  kind: "external-image" as const,
  releaseImageId: `b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as ReleaseImageId,
  partitionId: "app",
};

async function qualified(
  source = PROGRAM_SOURCE,
  projection: "client" | "server" = "client",
  catalogRecords: CatalogRecordResolverV1 = NO_CATALOG_RECORDS_V1,
): Promise<QualifiedSharedNfExecution> {
  const normalized = await normalizeProjectModules(
    [
      { path: PROGRAM_PATH, source },
      { path: "app.ts", source: APP_SOURCE },
    ],
    {
      catalogRecords,
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map(),
    },
  );
  const project: NfProjectEnvelope = {
    files: normalized.files.map((file) => ({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    })),
    exports: projectExportRowsV1(normalized.files),
  };
  const file = project.files.find((candidate) => candidate.path === PROGRAM_PATH)!;
  const imports = file.imports.filter((binding) => isProjectSpecifier(binding.specifier));
  const manifest: PartitionManifest = {
    partitionId: "program",
    projection,
    ownedModules: [{ modulePath: PROGRAM_PATH, moduleId: file.module.id }],
    owned: file.module.children.flatMap((node) =>
      declarationLocalNames(node).map((localName) => ({
        modulePath: PROGRAM_PATH,
        localName,
        nodeId: node.id,
        cellKind: node.kind === "VarDecl" ? ("state" as const) : ("definition" as const),
      })),
    ),
    entries: file.module.children
      .filter((node) => node.exported === true)
      .flatMap(declarationLocalNames)
      .map((name) => ({
        entryId: name,
        modulePath: PROGRAM_PATH,
        exportName: name,
        callAbi: "linked-call/1" as const,
      })),
    externalPartitions: imports.map((binding) => ({
      localSlot: `external:${binding.local}`,
      importingModulePath: PROGRAM_PATH,
      localName: binding.local,
      target: APP_IMAGE,
      exportName: binding.imported,
      callAbi:
        binding.imported === "store" ? ("live-value/1" as const) : ("linked-call/1" as const),
    })),
    partitionDependencyEdges:
      imports.length === 0 ? [] : [{ fromPartitionId: "program", toPartitionId: "app" }],
    environment: [],
  };
  return composedExecution(project, manifest, [PROGRAM_PATH]);
}

function frame(): InvocationFrame {
  return {
    instanceId: "program",
    requestId: "request",
    capabilities: {},
    meter: new FuelMeter(1_000_000),
    cancelled: () => false,
  };
}

const NO_JSX: RelaxedJsxHost = {
  element: () => {
    throw new Error("unexpected JSX");
  },
  component: () => {
    throw new Error("unexpected JSX");
  },
  fragment: () => {
    throw new Error("unexpected JSX");
  },
};

/** Standard rows (both projections) bind this realm's values; browser-only rows are stubs. */
const STANDARD_ROWS = new Set(
  relaxedAmbientTable(RELAXED_PROFILE_ID, "server")!
    .rows.filter((row) => row.source === "host")
    .map((row) => row.name),
);

function activation(
  app: Record<string, unknown>,
  document: object,
  projection: "client" | "server" = "client",
): InterpreterActivation {
  const table = relaxedAmbientTable(RELAXED_PROFILE_ID, projection)!;
  const realm = globalThis as unknown as Record<string, unknown>;
  const ambient = Object.fromEntries(
    table.rows
      .filter((row) => row.source === "host")
      .map((row) => [
        row.name,
        row.name === "document"
          ? document
          : STANDARD_ROWS.has(row.name) || row.name === "globalThis"
            ? realm[row.name]
            : { stub: row.name },
      ])
      .concat(
        table.rows
          .filter((row) => row.source === "frozen-data")
          .map((row) => [row.name, readRelaxedAmbientHostValues(table, realm)[row.name]]),
      ),
  );
  // The instance being initialized; set by `initialize` so a host callback
  // during initialization (and every later one) reaches `invokeCallable`.
  let instance: InterpreterInstance | undefined;
  const environment: InstanceEnvironment = {
    resolveEnvironment: (slot) => {
      throw new Error(`unexpected environment ${slot}`);
    },
    resolveExternal: (slot) => app[slot.exportName],
    exposeClosure:
      (closure) =>
      (...args: unknown[]) =>
        instance!.invokeCallable(closure, args, frame(), "host").value,
    importCallable: (callable) => callable,
  };
  return {
    environment,
    meter: new FuelMeter(1_000_000),
    cancelled: () => false,
    enter: (run) => run(frame()),
    initialize: (run, early) => {
      instance = early;
      return run(frame());
    },
    jsx: NO_JSX,
    ambient,
  };
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return isInterpError(error) ? error.code : `uncoded: ${String(error)}`;
  }
  return undefined;
}

describe("relaxed shared instantiation", () => {
  it("runs a qualified execution with live crossings and the ambient table", async () => {
    const store = { count: 1 };
    const error = new Error("boom");
    const document = { title: "start" };
    const instance = instantiate(
      await qualified(),
      activation(
        {
          store,
          boom: () => {
            throw error;
          },
        },
        document,
      ),
    );
    expect(instance.invoke("read", [], frame()).value).toBe(1);
    store.count = 2;
    expect(instance.invoke("read", [], frame()).value).toBe(2);
    expect(instance.invoke("same", [store], frame()).value).toBe(true);
    expect(instance.invoke("title", [], frame()).value).toBe("set");
    expect(document.title).toBe("set");
    expect(instance.invoke("caught", [], frame()).value).toBe(error);
    instance.dispose();
    expect(codeOf(() => instance.invoke("read", [], frame()))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
  });

  it("omits a module's assembly record from the unit body and runs the module as without it", async () => {
    const fields = {
      id: "a:program",
      blueprint: { name: "CRUD", version: `v:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` },
      params: {},
      parts: { main: { state: "present" as const, instance: "i:program" } },
      borrowed: {},
    };
    const record = { ...fields, seal: assemblyRecordSealV1(fields) };
    const digest = catalogRecordDigestV1(record);
    const catalogRecords: CatalogRecordResolverV1 = (d) => (d === digest ? record : undefined);
    const source = `/** ${assemblyMarkerBodyV1(record.id, digest)} */\n${PROGRAM_SOURCE}`;
    const normalized = await normalizeProjectModules(
      [
        { path: PROGRAM_PATH, source },
        { path: "app.ts", source: APP_SOURCE },
      ],
      {
        catalogRecords,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map(),
      },
    );
    const file = normalized.files.find((candidate) => candidate.path === PROGRAM_PATH)!;
    const statements = moduleStatements(file.nf);
    expect(statements.at(-1)!.kind).toBe("Assembly");
    // No partition evaluates the record, under either ownership grain.
    for (const declarationOwnership of [true, false]) {
      const body = partitionStatementIndices(
        { path: file.path, module: file.nf },
        "client",
        () => true,
        declarationOwnership,
      ).map((index) => statements[index]!.kind);
      expect(body).toEqual(["FuncDecl", "FuncDecl", "FuncDecl", "FuncDecl"]);
    }
    const store = { count: 1 };
    const document = { title: "start" };
    const instance = instantiate(
      await qualified(source, "client", catalogRecords),
      activation(
        {
          store,
          boom: () => {
            throw new Error("boom");
          },
        },
        document,
      ),
    );
    expect(instance.invoke("read", [], frame()).value).toBe(1);
    expect(instance.invoke("same", [store], frame()).value).toBe(true);
    expect(instance.invoke("title", [], frame()).value).toBe("set");
    instance.dispose();
  });

  it("refuses a handle that host composition did not mint", async () => {
    const execution = await qualified();
    const forged = { ...execution } as QualifiedSharedNfExecution;
    expect(codeOf(() => instantiate(forged, activation({}, {})))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
  });

  it("refuses ambient values that are not exactly the table's host rows", async () => {
    const execution = await qualified();
    const incomplete = activation({ store: {} }, {});
    const { document: _document, ...ambient } = incomplete.ambient;
    expect(codeOf(() => instantiate(execution, { ...incomplete, ambient }))).toBe(
      "KST_INTERPRETER_EVALUATION_INVALID",
    );
  });

  it("runs the negative controls only through the test-controls subpath", async () => {
    const error = new Error("boom");
    const instance = instantiateSharedInterpreterWithControls(
      await qualified(),
      {
        ...activation(
          {
            store: {},
            boom: () => {
              throw error;
            },
          },
          {},
        ),
        hostRegistry: createSharedHostBindingRegistry([]),
      },
      { recodeHostThrows: true },
    );
    const recoded = instance.invoke("caught", [], frame()).value as { message: string };
    expect(recoded).not.toBe(error);
    expect(recoded.message).toBe("boom");
  });
});

describe("Program v2 parity with native execution", () => {
  async function run(
    source: string,
    app: Record<string, unknown> = {},
    projection: "client" | "server" = "client",
  ) {
    const instance = instantiate(
      await qualified(source, projection),
      activation(app, {}, projection),
    );
    return (entry: string, ...args: unknown[]) => instance.invoke(entry, args, frame()).value;
  }

  it("erases type declarations and `as` expressions (#982)", async () => {
    const invoke = await run(`type Pair = { a: number; b: number };
interface Named { name: string }
export function sum(pair: Pair, named: Named): string { return named.name + ((pair as Pair).a + pair.b); }
export function first<T>(items: readonly T[]): T | undefined { return items[0]; }
`);
    const native = {
      sum: (pair: { a: number; b: number }, named: { name: string }) =>
        named.name + (pair.a + pair.b),
      first: <T>(items: readonly T[]) => items[0],
    };
    expect(invoke("sum", { a: 1, b: 2 }, { name: "n" })).toBe(
      native.sum({ a: 1, b: 2 }, { name: "n" }),
    );
    const items = [{ id: 1 }];
    expect(invoke("first", items)).toBe(native.first(items));
  });

  it("calls and constructs host rows with native semantics", async () => {
    const source = `export function hosts(value: unknown) {
  return [
    String(value),
    String(null),
    new URL("https://a.test/p?q=1").searchParams.get("q"),
    new URLSearchParams("a=1&b=2").get("b"),
    new AbortController().signal.aborted,
    new Intl.NumberFormat("en-US").format(1234.5),
    new Intl.DateTimeFormat("en-US", { timeZone: "UTC" }).format(new Date(0)),
    encodeURIComponent("a b&c"),
    decodeURIComponent("a%20b"),
    typeof Symbol("s"),
    new globalThis.Promise(() => {}) instanceof Promise,
    Error("e") instanceof Error,
    \`\${new Date(0).getTime()}\`,
  ];
}
export function uncallable() { try { return Symbol.keyFor(1 as never); } catch (error) { return error instanceof TypeError; } }
export function notConstructor() { try { return new Math.max(); } catch (error) { return error instanceof TypeError; } }
`;
    const nativeHosts = (value: unknown) => [
      String(value),
      String(null),
      new URL("https://a.test/p?q=1").searchParams.get("q"),
      new URLSearchParams("a=1&b=2").get("b"),
      new AbortController().signal.aborted,
      new Intl.NumberFormat("en-US").format(1234.5),
      new Intl.DateTimeFormat("en-US", { timeZone: "UTC" }).format(new Date(0)),
      encodeURIComponent("a b&c"),
      decodeURIComponent("a%20b"),
      typeof Symbol("s"),
      new globalThis.Promise(() => {}) instanceof Promise,
      Error("e") instanceof Error,
      `${new Date(0).getTime()}`,
    ];
    const invoke = await run(source);
    const described = { toString: () => "described" };
    expect(invoke("hosts", described)).toEqual(nativeHosts(described));
    expect(invoke("hosts", 42)).toEqual(nativeHosts(42));
    expect(invoke("uncallable")).toBe(true);
    expect(invoke("notConstructor")).toBe(true);
    // The server projection binds the same standard rows.
    const server = await run(
      `export function host() { "use server"; return new URL("https://s.test/x").host; }`,
      {},
      "server",
    );
    expect(server("host")).toBe("s.test");
  });

  it("initializes a module in an activation frame: imports, callbacks, and the host clock", async () => {
    const before = Date.now();
    const store = { count: 3 };
    const invoke = await run(
      `import { double, store } from "./app";
const initial = store.count;
const twice = double(initial);
const mapped = Array.from([1, 2], (n) => n + initial);
const started = Date.now();
export function state() { return [initial, twice, mapped, started]; }
`,
      { store, double: (value: number) => value * 2 },
    );
    const [initial, twice, mapped, started] = invoke("state") as [number, number, number[], number];
    expect([initial, twice, mapped]).toEqual([3, 6, [4, 5]]);
    expect(started).toBeGreaterThanOrEqual(before);
    expect(started).toBeLessThanOrEqual(Date.now());
  });

  it("crosses interpreted containers out by identity and binding errors as host errors", async () => {
    const invoke = await run(`export function box() { return { n: 1, items: [1, 2] }; }
export function bump(target: { n: number }) { target.n = target.n + 1; return target; }
const early = (() => { try { return late; } catch (error) { return error; } })();
export function tdz() { return early; }
const late = 1;
`);
    const box = invoke("box") as { n: number; items: number[] };
    expect(Object.isFrozen(box)).toBe(false);
    box.items.push(3);
    expect(box).toEqual({ n: 1, items: [1, 2, 3] });
    const target = { n: 1 };
    expect(invoke("bump", target)).toBe(target);
    expect(target.n).toBe(2);
    expect(invoke("tdz")).toBeInstanceOf(ReferenceError);
  });
});

/**
 * A client projection with one cross-host row: `save` is a server root of the
 * same program module, so the client partition owns everything else and names
 * `save` only through its row (`cross-host:program.tsx#save`).
 */
const CROSS_HOST_SOURCE = `export async function save(value: number, item: { n: number }) { "use server"; return value + item.n; }
export function submit(value: number, item: { n: number }) { return save(value, item); }
export function held() { return save; }
export function guarded() { try { return save(0, { n: 0 }); } catch (error) { return "caught"; } }
`;

/** A second program module importing the same server function. */
const OTHER_PATH = "sibling.tsx";
const OTHER_SOURCE = `import { save } from "./program";
export function heldOther() { return save; }
`;

async function crossHostView(
  projection: "client" | "server",
  withOther = false,
  source = CROSS_HOST_SOURCE,
) {
  const sources = [{ path: PROGRAM_PATH, source }];
  if (withOther) sources.push({ path: OTHER_PATH, source: OTHER_SOURCE });
  const normalized = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
    authorImportableMembership: new Map(),
  });
  const paths = sources.map((row) => row.path);
  // Program linking reads the linked view; without inline sites it is the identity.
  const view = programInlineServerView(
    normalized.files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
    paths,
  );
  if (!view.ok) throw new Error(JSON.stringify(view.diagnostics));
  const project: NfProjectEnvelope = {
    files: view.files,
    exports: projectExportRowsV1(normalized.files),
  };
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: paths,
    serverPartitionId: "program-server",
  });
  if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
  const owned = derived.projections.owners.filter((owner) => owner.projection === projection);
  const manifest: PartitionManifest = {
    partitionId: projection === "client" ? "program" : "program-server",
    projection,
    ownedModules: project.files.map((file) => ({
      modulePath: file.path,
      moduleId: file.module.id,
    })),
    owned: owned.map(({ modulePath, localName, nodeId, cellKind }) => ({
      modulePath,
      localName,
      nodeId,
      cellKind,
    })),
    entries: owned.map((owner) => ({
      entryId: owner.localName,
      modulePath: owner.modulePath,
      exportName: owner.localName,
      callAbi: "linked-call/1" as const,
    })),
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
    // The client's rows; a server partition carrying them is refused.
    crossHostLinks: derived.projections.crossHostLinks,
  };
  const [link] = derived.projections.crossHostLinks;
  return {
    project,
    manifest,
    paths,
    links: derived.projections.crossHostLinks,
    link: { localSlot: link!.localSlot, entryId: link!.entryId },
    serverEntries: derived.projections.serverEntries,
    projections: derived.projections,
  };
}

async function crossHostQualified(
  withOther = false,
  source = CROSS_HOST_SOURCE,
  projection: "client" | "server" = "client",
): Promise<{
  readonly execution: QualifiedSharedNfExecution;
  readonly link: { readonly localSlot: string; readonly entryId: string };
  readonly slots: readonly string[];
  readonly serverEntries: readonly { readonly entryId: string; readonly localName: string }[];
}> {
  const { project, manifest, link, paths, links, serverEntries, projections } = await crossHostView(
    projection,
    withOther,
    source,
  );
  const partition = projection === "client" ? manifest : { ...manifest, crossHostLinks: [] };
  const execution = composedExecution(project, partition, paths, projections);
  return { execution, link, slots: links.map((row) => row.localSlot), serverEntries };
}

/** Inline `"use server"` sites: one immediately called, one held as a value; identical bodies. */
const INLINE_SOURCE = `const BASE = 10;
export function submit(value: number, item: { n: number }) {
  return (async (v: number, i: { n: number }) => { "use server"; return v + i.n + BASE; })(value, item);
}
export function held() {
  const run = async (v: number, i: { n: number }) => { "use server"; return v + i.n + BASE; };
  return run;
}
`;

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

describe("Program cross-host links", () => {
  it("binds each row to the environment's cell by exact slot and passes live arguments", async () => {
    const { execution, link } = await crossHostQualified();
    expect(link).toEqual({
      localSlot: `cross-host:${PROGRAM_PATH}#save`,
      entryId: expect.stringMatching(new RegExp(`^server:${PROGRAM_PATH}#save@b3:[0-9a-f]+$`)),
    });
    const resolved: string[] = [];
    const calls: unknown[][] = [];
    const pending = Promise.resolve("saved");
    const cell = (...args: unknown[]): Promise<unknown> => {
      calls.push(args);
      return pending;
    };
    const base = activation({}, {});
    const instance = instantiate(execution, {
      ...base,
      environment: {
        ...base.environment,
        resolveCrossHost: (localSlot) => {
          resolved.push(localSlot);
          return cell;
        },
      },
    });
    const item = { n: 1 };
    expect(instance.invoke("submit", [2, item], frame()).value).toBe(pending);
    expect(calls).toEqual([[2, item]]);
    expect(calls[0]![1]).toBe(item);
    // One stable function per cell; every reference resolves the exact slot again.
    const held = instance.invoke("held", [], frame()).value as (...args: unknown[]) => unknown;
    expect(instance.invoke("held", [], frame()).value).toBe(held);
    expect(resolved).toEqual([link.localSlot, link.localSlot, link.localSlot]);
    expect(held(5, item)).toBe(pending);
    // A disposed instance's cell refuses instead of dispatching.
    instance.dispose();
    expect(codeOf(() => held(6, item))).toBe("KST_INTERPRETER_EVALUATION_INVALID");
    expect(calls).toHaveLength(2);
  });

  it("rows of one server entry in two modules share one function, as the compiled reference does", async () => {
    const { execution, link, slots } = await crossHostQualified(true);
    expect(slots).toEqual([`cross-host:${PROGRAM_PATH}#save`, `cross-host:${OTHER_PATH}#save`]);
    const cell = (): Promise<unknown> => Promise.resolve();
    const base = activation({}, {});
    const shared = instantiate(execution, {
      ...base,
      environment: { ...base.environment, resolveCrossHost: () => cell },
    });
    const held = shared.invoke("held", [], frame()).value;
    expect(shared.invoke("heldOther", [], frame()).value).toBe(held);
    // Rows of one entry may bind distinct cells (each caller unit's stubs): the entry keeps one
    // function, which dispatches through the cell its latest read resolved.
    const dispatched: string[] = [];
    const split = instantiate(execution, {
      ...base,
      environment: {
        ...base.environment,
        resolveCrossHost: (localSlot) =>
          localSlot === link.localSlot
            ? () => {
                dispatched.push("held");
                return Promise.resolve();
              }
            : () => {
                dispatched.push("heldOther");
                return Promise.resolve();
              },
      },
    });
    const splitHeld = split.invoke("held", [], frame()).value as () => unknown;
    expect(split.invoke("heldOther", [], frame()).value).toBe(splitHeld);
    await splitHeld();
    expect(dispatched).toEqual(["heldOther"]);
  });

  it("a cell's host abort passes through interpreted catch", async () => {
    const { execution } = await crossHostQualified();
    const abort = mintInterpreterHostAbort({
      code: "KST_PROGRAM_CROSS_HOST_PORT_UNBOUND",
      fault: "system",
      detail: "no port",
    });
    const base = activation({}, {});
    const instance = instantiate(execution, {
      ...base,
      environment: {
        ...base.environment,
        resolveCrossHost: () => () => {
          throw abort;
        },
      },
    });
    expect(thrownBy(() => instance.invoke("guarded", [], frame()))).toBe(abort);
  });

  it("cross-host rows never reach a server projection: linking refuses them before instantiation", async () => {
    // Server entries are dispatched by the host, so a server partition has no rows.
    const { project, manifest } = await crossHostView("server");
    const admitted = coldAdmit(project, manifest, PROGRAM_LINK);
    expect(admitted.ok).toBe(false);
    expect(admitted.ok ? [] : admitted.diagnostics).toContainEqual(
      expect.objectContaining({
        reason: "ownership-overlap",
        localName: "save",
      }),
    );
  });

  it("an inline site calls its reserved entry's cell by exact slot with live arguments", async () => {
    const { execution, link, serverEntries } = await crossHostQualified(false, INLINE_SOURCE);
    // Identical sites share one function: one entry, one row.
    expect(serverEntries).toHaveLength(1);
    const name = serverEntries[0]!.localName;
    expect(name).toMatch(/^\$karstInline_[0-9a-f]{32}$/u);
    expect(link).toEqual({
      localSlot: `cross-host:${PROGRAM_PATH}#${name}`,
      entryId: serverEntries[0]!.entryId,
    });
    const resolved: string[] = [];
    const calls: unknown[][] = [];
    const pending = Promise.resolve("saved");
    const cell = (...args: unknown[]): Promise<unknown> => {
      calls.push(args);
      return pending;
    };
    const base = activation({}, {});
    const instance = instantiate(execution, {
      ...base,
      environment: {
        ...base.environment,
        resolveCrossHost: (localSlot) => {
          resolved.push(localSlot);
          return cell;
        },
      },
    });
    const item = { n: 1 };
    expect(instance.invoke("submit", [2, item], frame()).value).toBe(pending);
    expect(calls).toEqual([[2, item]]);
    expect(calls[0]![1]).toBe(item);
    expect(resolved.every((slot) => slot === link.localSlot)).toBe(true);
    // Each evaluation of a site yields the one function of its cell.
    const held = instance.invoke("held", [], frame()).value as (...args: unknown[]) => unknown;
    expect(instance.invoke("held", [], frame()).value).toBe(held);
    expect(held(5, item)).toBe(pending);
    expect(calls).toHaveLength(2);
    instance.dispose();
  });

  it("the server projection runs an inline site's entry against module-level bindings", async () => {
    const { execution, serverEntries } = await crossHostQualified(false, INLINE_SOURCE, "server");
    const instance = instantiate(execution, activation({}, {}, "server"));
    const result = instance.invoke(serverEntries[0]!.localName, [2, { n: 1 }], frame()).value;
    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toBe(13);
    instance.dispose();
  });

  it("refuses rows without a cross-host resolver at instantiation (KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING)", async () => {
    const { execution, link } = await crossHostQualified();
    const refused = thrownBy(() => instantiate(execution, activation({}, {})));
    expect(isInterpreterHostAbort(refused)).toBe(true);
    expect(refused).toMatchObject({
      code: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "resolver-missing", ...link } },
    });
  });
});

describe("relaxed selection roster", () => {
  const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sourceFiles(path));
      else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) out.push(path);
    }
    return out;
  }

  it("only shared instantiation imports the relaxed entry, and only tests import the negative controls", () => {
    const entryImporters: string[] = [];
    const internalUsers: string[] = [];
    const controls: string[] = [];
    for (const path of sourceFiles(join(REPO_ROOT, "packages"))) {
      const rel = relative(REPO_ROOT, path);
      if (rel.split("/").includes("test")) continue;
      const source = readFileSync(path, "utf8");
      // An import specifier naming the subpath or the module file.
      if (/["'][^"'\s]*relaxed-entry(?:\.ts)?["']/.test(source)) entryImporters.push(rel);
      if (/\b(?:instantiateView|createRelaxedInterpreter)\b/.test(source)) internalUsers.push(rel);
      if (/["'][^"'\s]*shared-test-controls(?:\.ts)?["']/.test(source)) controls.push(rel);
    }
    expect(entryImporters).toEqual(["packages/nf-interpreter/src/record/shared-runtime.ts"]);
    // The relaxed interpreter constructor stays behind the entry.
    expect(internalUsers.sort()).toEqual([
      "packages/nf-interpreter/src/evaluator/instance-runtime.ts",
      "packages/nf-interpreter/src/evaluator/interp.ts",
      "packages/nf-interpreter/src/evaluator/relaxed-entry.ts",
    ]);
    expect(controls).toEqual([]);
  });
});
