import { describe, expect, it } from "vitest";
import {
  FuelMeter,
  relaxedAmbientTable,
  readRelaxedAmbientEnvironment,
  readRelaxedAmbientHostValues,
  type InvocationFrame,
  type RelaxedJsxHost,
} from "@karst/nf-interpreter/evaluator";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  RELAXED_PROFILE_ID,
  declarationLocalNames,
  decodeNfRecordV1,
  decodeNfUnitV1,
  encodeSharedNfExecutionProfile,
  decodeSharedNfExecutionProfile,
  type DecodedNfUnitV1,
  type NfRecordV1,
  type SharedNfExecutionProfile,
  type NfDiagnostic,
  type NfProjectEnvelope,
  type NormNode,
  type PartitionManifest,
  type SharedCallGrant,
  type SharedHostBinding,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  qualifyNfRecordAtIssuer,
  createSharedHostBindingRegistry,
  deriveNfProjectionsCold,
  instantiateSharedInterpreter,
  programInlineServerView,
  prepareNfRecordCold,
  prepareNfUnitsCold,
  planSharedInstanceUpdate,
  prepareSharedInstanceUpdate,
  probeSharedInstanceUpdate,
  qualifyNfRecordForHost,
  qualifiedNfClaimOwnerV1,
  sharedAdmissionHostRegistry,
  type SharedHostBindingRegistry,
  type SharedNfQualificationResult,
} from "../../src/record/index";

import { hostComposeOf, issuerOf, prepareIssuerCase } from "./issuer-qualification-fixture";
import {
  sharedCallGrantIdentity,
  sharedHostBindingIdentity,
} from "../../src/record/shared-bindings";

const resources = {
  fuel: 100_000,
  allocation: 100_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic" as const,
};
function profile(
  paths: readonly string[],
  strict: readonly string[] = [],
  projection: "client" | "server" = "server",
): SharedNfExecutionProfile {
  return {
    id: "unified-interpreter/v1",
    projection,
    sourceOwner: "project",
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    programProfile: null,
    modules: paths.map((modulePath) => ({
      modulePath,
      profile: strict.includes(modulePath) ? "strict" : "relaxed",
    })),
    relaxed: {
      id: RELAXED_PROFILE_ID,
      projection,
      interpreterAbi: "interpreter/1",
      crossing: "relaxed",
      externalCallAbi: "linked-call/1",
      liveValueAbi: "live-value/1",
      activationResources: resources,
      invocationResources: resources,
    },
    strict: {
      id: "bounded-nf/server-v1",
      projection: "server",
      interpreterAbi: "interpreter/1",
      workerEnvironmentAbi: "worker-environment/1",
      externalCallAbi: "linked-call/1",
      interpreterAmbientAuthority: "none",
      externalTargetTrust: "permissive-server-module",
      capabilityPolicyId: "policy/default",
      activationResources: { ...resources, externalMetering: "worker-ops-ceilings-only" },
      invocationResources: { ...resources, externalMetering: "worker-ops-ceilings-only" },
    },
    hostBindings: [],
    callGrants: [],
  };
}
async function graph(
  sources: readonly { path: string; source: string }[],
  projection: "client" | "server" = "server",
  externalModules: readonly string[] = [],
  inlineView = false,
) {
  const normalized = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
    authorImportableMembership: new Map(),
  });
  const paths = sources
    .map((source) => source.path)
    .filter((path) => !externalModules.includes(path));
  const authoredFiles = normalized.files.map((file) => ({
    path: file.path,
    module: file.nf,
    imports: file.imports,
  }));
  // Program assembly links the inline-server linked view.
  const view = inlineView
    ? programInlineServerView(authoredFiles, paths)
    : { ok: true as const, files: authoredFiles };
  if (!view.ok) throw new Error(JSON.stringify(view.diagnostics));
  const project: NfProjectEnvelope = {
    files: view.files,
    exports: projectExportRowsV1(normalized.files),
  };
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: paths,
    serverPartitionId: "server",
  });
  if (!derived.ok) throw new Error(JSON.stringify(derived.diagnostics));
  const externalPartitions = project.files
    .filter((file) => paths.includes(file.path))
    .flatMap((file) =>
      file.imports.flatMap((row) => {
        const targetPath = project.exports.find(
          (exported) => exported.name === row.imported,
        )?.modulePath;
        if (targetPath === undefined || !externalModules.includes(targetPath)) return [];
        return [
          {
            localSlot: `${file.path}#${row.local}`,
            importingModulePath: file.path,
            localName: row.local,
            target: { kind: "same-image" as const, partitionId: "esm" },
            exportName: row.imported,
            callAbi: "linked-call/1" as const,
          },
        ];
      }),
    );
  const manifest: PartitionManifest = {
    partitionId: projection,
    projection,
    ownedModules: project.files
      .filter((file) => paths.includes(file.path))
      .map((file) => ({ modulePath: file.path, moduleId: file.module.id })),
    owned: derived.projections.owners
      .filter((row) => row.projection === projection)
      .map(({ modulePath, localName, nodeId, cellKind }) => ({
        modulePath,
        localName,
        nodeId,
        cellKind,
      })),
    entries: derived.projections.owners
      .filter((row) => row.projection === projection && row.cellKind === "definition")
      .map((row) => ({
        entryId: `${row.modulePath}#${row.localName}`,
        modulePath: row.modulePath,
        exportName: row.localName,
        callAbi: "linked-call/1",
      })),
    externalPartitions,
    // As production derives them: an edge only where a value binding crosses partitions.
    partitionDependencyEdges:
      externalPartitions.length === 0
        ? []
        : [{ fromPartitionId: projection, toPartitionId: "esm" }],
    environment: project.files
      .filter((file) => paths.includes(file.path))
      .flatMap((file) =>
        file.imports
          .filter((row) => !row.specifier.startsWith("."))
          .map((row) => ({
            localSlot: `${file.path}#${row.local}`,
            importingModulePath: file.path,
            localName: row.local,
            specifier: row.specifier,
            importedName: row.imported,
            bindingClass: "library" as const,
          })),
      ),
    crossHostLinks: projection === "client" ? derived.projections.crossHostLinks : [],
  };
  return { project, paths, projections: derived.projections, manifest };
}
type Graph = Awaited<ReturnType<typeof graph>>;
const PROGRAM_LINK = { declarationOwnership: true, jsxTagReferences: true } as const;
/**
 * What production runs for `g` under `selected`: the issuer's cold preparation and qualification,
 * then a host's per-unit qualification and composition against `hostRegistry`. The first refusal
 * stage answers.
 */
function qualifyShared(
  g: Graph,
  selected: SharedNfExecutionProfile,
  hostRegistry: SharedHostBindingRegistry,
): SharedNfQualificationResult {
  const cold = prepareNfRecordCold({
    project: g.project,
    manifest: g.manifest,
    options: PROGRAM_LINK,
    profile: selected,
  });
  if (!cold.ok) return cold;
  const issued = qualifyNfRecordAtIssuer({
    prepared: cold.prepared,
    sourceModulePaths: g.paths,
    projections: g.projections,
  });
  if (!issued.ok) return issued;
  const { record, units } = cold.prepared;
  return qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: cold.prepared.admitted,
    record,
    units,
    hostRegistry,
  });
}
const jsx: RelaxedJsxHost = { element: () => null, component: () => null, fragment: () => null };
function activate(
  execution: Parameters<typeof instantiateSharedInterpreter>[0],
  hostRegistry: SharedHostBindingRegistry,
  external?: unknown,
  ownPromise?: (promise: Promise<unknown>) => void,
  plantOnCallable?: (callable: Function) => void,
) {
  const frame: InvocationFrame = {
    instanceId: "shared-test",
    requestId: "test",
    capabilities: {},
    meter: new FuelMeter(100_000),
    cancelled: () => false,
  };
  const table = relaxedAmbientTable(RELAXED_PROFILE_ID, execution.projection)!;
  const supplied = readRelaxedAmbientHostValues(table, globalThis);
  const ambient = Object.fromEntries(
    table.rows
      .filter((row) => row.source === "host" || row.source === "frozen-data")
      .map((row) => [
        row.name,
        row.source === "frozen-data"
          ? supplied[row.name]
          : ((globalThis as Record<string, unknown>)[row.name] ?? {}),
      ]),
  );
  let instance: ReturnType<typeof instantiateSharedInterpreter>;
  instance = instantiateSharedInterpreter(execution, {
    hostRegistry,
    meter: new FuelMeter(100_000),
    cancelled: () => false,
    jsx,
    ambient,
    ...(ownPromise === undefined ? {} : { ownPromise }),
    enter: (run) => run(frame),
    initialize: (run, early) => {
      instance = early as ReturnType<typeof instantiateSharedInterpreter>;
      return run(frame);
    },
    environment: {
      resolveEnvironment: () => undefined,
      resolveExternal: () => external,
      resolveCrossHost: () => external as (...args: unknown[]) => unknown,
      exposeClosure: (closure) => {
        // An unfrozen function, as `serverCallable` in `app-host/src/shared-server-instance.ts` is.
        const callable = (...args: unknown[]) =>
          instance.invokeCallable(closure, args, frame, "host").value;
        plantOnCallable?.(callable);
        return callable;
      },
      importCallable: (fn) => fn,
    },
  });
  return { instance, frame };
}
/**
 * Each crossing a host value reaches strict code through, attacked by the value's owner: a host
 * binding, an ESM export, or a granted relaxed module. Strict code then tries to call what it got.
 */
describe("strict isolation", () => {
  const strictHeader = '"use server"; "use strict-profile";';
  const hostBinding = (slot: string) => ({
    slot,
    installedLibraryId: "native-kit@1:exact",
    specifier: "native-kit",
    exportName: "read",
    profile: "strict" as const,
    operation: "call" as const,
    adapter: "strict-data/v1" as const,
  });
  type Owned = (promise: Promise<unknown>) => void;
  type Plant = (callable: Function) => void;
  async function viaGrant(functions: string, value: unknown, ownPromise?: Owned, plant?: Plant) {
    const g = await graph([
      { path: "s.ts", source: `${strictHeader} import { read } from "native-kit"; ${functions}` },
    ]);
    const binding = hostBinding("s.ts#read");
    const hostRegistry = createSharedHostBindingRegistry([{ binding, value }]);
    const qualified = qualifyShared(
      g,
      { ...profile(g.paths, g.paths), hostBindings: [binding] },
      hostRegistry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    return activate(qualified.execution, hostRegistry, undefined, ownPromise, plant);
  }
  async function viaEsm(functions: string, value: unknown, ownPromise?: Owned, plant?: Plant) {
    const g = await graph(
      [
        { path: "s.ts", source: `${strictHeader} import { read } from "./esm"; ${functions}` },
        { path: "esm.ts", source: "export function read() { return 1; }" },
      ],
      "server",
      ["esm.ts"],
    );
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualified = qualifyShared(g, profile(g.paths, g.paths), hostRegistry);
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    return activate(qualified.execution, hostRegistry, value, ownPromise, plant);
  }
  async function viaRelaxed(functions: string, helper: string) {
    const g = await graph([
      { path: "s.ts", source: `${strictHeader} import { read } from "./helper"; ${functions}` },
      { path: "helper.ts", source: helper },
    ]);
    const targetNodeId = g.project.files
      .find((file) => file.path === "helper.ts")!
      .module.children.find((node) => declarationLocalNames(node).includes("read"))!.id;
    const grant: SharedCallGrant = {
      from: { modulePath: "s.ts", localName: "read" },
      to: { modulePath: "helper.ts", localName: "read" },
      targetNodeId,
      operation: "call",
      adapter: "strict-data/v1",
    };
    const hostRegistry = createSharedHostBindingRegistry([], [grant]);
    const qualified = qualifyShared(
      g,
      { ...profile(g.paths, ["s.ts"]), callGrants: [grant] },
      hostRegistry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    return activate(qualified.execution, hostRegistry);
  }
  /** A host function, and how often strict code managed to call it. */
  function liveFunction() {
    const live = { calls: 0, fn: () => void live.calls++ };
    return live;
  }
  const run = (body: string) => `export function run(input?: any) { ${body} }`;
  /** A Proxy showing one value to the strict data adapter's first read and another to its second. */
  const secondRead = (first: unknown, second: unknown) => {
    let reads = 0;
    return new Proxy(
      {},
      {
        ownKeys: () => ["x"],
        getOwnPropertyDescriptor: () =>
          ++reads === 1
            ? { value: first, enumerable: true, configurable: true, writable: true }
            : (second as PropertyDescriptor),
        getPrototypeOf: () => Object.prototype,
      },
    );
  };
  const dataDescriptor = (value: unknown) => ({
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });

  describe.each([
    { surface: "host binding", via: viaGrant, thrownCode: "KST_INTERPRETED_FORM_UNSUPPORTED" },
    { surface: "ESM export", via: viaEsm, thrownCode: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" },
  ])("through a $surface", ({ via, thrownCode }) => {
    const catchThenCall = "try { read(); return 'none'; } catch (e: any) { return e.fn(); }";
    it.each<[string, string, (fn: () => void) => unknown, () => string]>([
      [
        "a thrown function",
        "try { read(); return 'none'; } catch (e: any) { return e(); }",
        (fn) => () => {
          throw fn;
        },
        () => thrownCode,
      ],
      [
        "a thrown object holding a function",
        catchThenCall,
        (fn) => () => {
          throw { fn };
        },
        () => thrownCode,
      ],
      [
        "a function in a result",
        "return read().fn();",
        (fn) => () => ({ fn }),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a returned function",
        "return read()();",
        (fn) => () => fn,
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a thenable result",
        "return read().then;",
        (then) => () => ({ then }),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "an accessor in a result",
        "return read().live;",
        (fn) => () => Object.defineProperty({}, "live", { enumerable: true, get: () => fn }),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a class instance with a getter",
        "return read().x;",
        (fn) => () =>
          new (class {
            get live() {
              return fn;
            }
          })(),
        () => "KST_CLASS_INSTANCE_AT_STRICT_CROSSING",
      ],
      [
        "a Proxy showing a function to the second read",
        "return read().x();",
        (fn) => () => secondRead(1, dataDescriptor(fn)),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a Proxy showing an accessor to the second read",
        "return read().x;",
        (fn) => () => secondRead(1, { get: fn, enumerable: true, configurable: true }),
        () => "KST_INTERPRETED_FORM_UNSUPPORTED",
      ],
      [
        "a Proxy showing a nested function to the second read",
        "return read().x.fn();",
        (fn) => () => secondRead({}, dataDescriptor({ fn })),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a function as a callback argument",
        "return read((f: any) => f());",
        (fn) => (callback: (value: unknown) => unknown) => callback(fn),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a function nested in a callback argument",
        "return read((o: any) => o.fn());",
        (fn) => (callback: (value: unknown) => unknown) => callback({ fn }),
        () => "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      ],
      [
        "a Set from the host",
        "return read();",
        () => () => new Set([1]),
        () => "KST_INTERPRETED_FORM_UNSUPPORTED",
      ],
    ])("%s refuses and never runs", async (_label, body, value, code) => {
      const live = liveFunction();
      const { instance, frame } = await via(run(body), value(live.fn));
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: code() }),
      );
      expect(live.calls).toBe(0);
      instance.dispose();
    });

    it("a held call slot is opaque", async () => {
      const live = liveFunction();
      const { instance, frame } = await via(
        [
          "export function members() { const f: any = read; return [Object.keys(f), Object.values(f), { ...f }]; }",
          "export function member(key: string) { const f: any = read; return f[key]; }",
          "export function write() { const f: any = read; f.x = 1; }",
          "export function selfArgument() { return read(read); }",
        ].join("\n"),
        live.fn,
      );
      expect(instance.invoke("s.ts#members", [], frame).value).toEqual([[], [], {}]);
      for (const [key, code] of [
        ["constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["prototype", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["__proto__", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["call", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["apply", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["bind", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ])
        expect(() => instance.invoke("s.ts#member", [key], frame)).toThrow(
          expect.objectContaining({ code }),
        );
      expect(() => instance.invoke("s.ts#write", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_FROZEN_VALUE_MUTATED" }),
      );
      expect(() => instance.invoke("s.ts#selfArgument", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      expect(live.calls).toBe(0);
      instance.dispose();
    });

    it("a result and its arguments are copies, frozen on both sides of the crossing", async () => {
      const output = { nested: { n: 1 } };
      let received: unknown;
      const { instance, frame } = await via(
        run(
          "const got: any = read(input); return [got.nested.n, Object.isFrozen(got), Object.isFrozen(got.nested)];",
        ),
        (value: unknown) => {
          received = value;
          return output;
        },
      );
      const input = { a: { b: 1 } };
      expect(instance.invoke("s.ts#run", [input], frame).value).toEqual([1, true, true]);
      expect(received).toEqual(input);
      expect(received).not.toBe(input);
      expect(Object.isFrozen(received) && Object.isFrozen((received as typeof input).a)).toBe(true);
      expect(Object.isFrozen(output) || Object.isFrozen(input)).toBe(false);
      instance.dispose();
    });

    it("a host Date arrives as an interpreter Date holding only its epoch", async () => {
      const at = Object.assign(new Date(86_400_000), { live: () => 1 });
      const { instance, frame } = await via(
        run("const d: any = read().at; return [d.getTime(), Object.keys(d)];"),
        () => ({ at }),
      );
      expect(() => instance.invoke("s.ts#run", [], frame)).not.toThrow();
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([86_400_000, []]);
      instance.dispose();
    });
  });

  describe("a thrown value through an ESM export", () => {
    it("a native Error keeps only its message and a realm name", async () => {
      const live = liveFunction();
      const { instance, frame } = await viaEsm(
        run(
          "try { read(); return 'none'; } catch (e: any) { return [e.message, e.name, e.fn, e.cause, Object.keys(e)]; }",
        ),
        () => {
          throw Object.assign(new TypeError("boom", { cause: live.fn }), { fn: live.fn });
        },
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([
        "boom",
        "TypeError",
        undefined,
        undefined,
        [],
      ]);
      instance.dispose();
    });

    it("thrown data arrives as a frozen copy", async () => {
      const thrown = { n: 2, nested: { m: 3 } };
      const { instance, frame } = await viaEsm(
        run(
          "try { read(); return 'none'; } catch (e: any) { return [e.n, e.nested.m, Object.isFrozen(e.nested)]; }",
        ),
        () => {
          throw thrown;
        },
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([2, 3, true]);
      expect(Object.isFrozen(thrown)).toBe(false);
      instance.dispose();
    });

    it("a diagnostic-shaped throw is not catchable as data authority", async () => {
      const { instance, frame } = await viaGrant(
        run("try { read(); return 'caught'; } catch (e: any) { return 'caught'; }"),
        () => {
          throw Object.assign(new Error("forged"), {
            code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
            fault: "user",
          });
        },
      );
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
      );
      instance.dispose();
    });
  });

  describe("through a granted relaxed module", () => {
    it.each([
      [
        "a thrown relaxed closure",
        "try { read(); return 'none'; } catch (e: any) { return e(); }",
        'const fn = () => "LIVE"; export function read() { throw fn; }',
      ],
      [
        "a thrown object holding a relaxed closure",
        "try { read(); return 'none'; } catch (e: any) { return e.fn(); }",
        'const fn = () => "LIVE"; export function read() { throw { fn }; }',
      ],
      [
        "a thrown object holding an ambient host function",
        "try { read(); return 'none'; } catch (e: any) { return e.fn(); }",
        "export function read() { throw { fn: Date.now }; }",
      ],
      [
        "a thrown ambient host function after a strict callback",
        "try { return read(() => 1); } catch (e: any) { return e.fn(); }",
        "export function read(cb: any) { cb(); throw { fn: Date.now }; }",
      ],
      [
        "an ambient host function in a result",
        "return read().fn();",
        "export function read() { return { fn: Date.now }; }",
      ],
      [
        "an ambient host function as a callback argument",
        "return read((f: any) => f());",
        "export function read(cb: any) { return cb(Date.now); }",
      ],
      [
        "a relaxed closure as a callback argument",
        "return read((f: any) => f());",
        'export function read(cb: any) { return cb(() => "LIVE"); }',
      ],
      [
        "an ambient object in a result",
        "return read().m.abs(-1);",
        "export function read() { return { m: Math }; }",
      ],
    ])("%s refuses KST_RELAXED_VALUE_AT_STRICT_CROSSING", async (_label, body, helper) => {
      const { instance, frame } = await viaRelaxed(run(body), helper);
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      instance.dispose();
    });

    it("a strict call to a relaxed async export refuses KST_INTERPRETED_FORM_UNSUPPORTED", async () => {
      const { instance, frame } = await viaRelaxed(
        run("return read();"),
        "export async function read() { return 1; }",
      );
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
      );
      instance.dispose();
    });

    it("relaxed throw data still arrives as a frozen copy", async () => {
      const { instance, frame } = await viaRelaxed(
        run("try { read(); return 'none'; } catch (e: any) { return [e.n, Object.isFrozen(e)]; }"),
        "export function read() { throw { n: 2 }; }",
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([2, true]);
      instance.dispose();
    });
  });

  describe("a host call of a strict module", () => {
    it.each([
      ["a function", (fn: () => void) => fn],
      ["a nested function", (fn: () => void) => ({ fn })],
      ["a Proxy's second read", (fn: () => void) => secondRead(1, dataDescriptor(fn))],
    ])("an entry argument holding %s refuses and never runs", async (_label, argument) => {
      const live = liveFunction();
      const { instance, frame } = await viaGrant(
        run("read(input); return typeof input === 'function' ? input() : input.fn?.();"),
        () => 1,
      );
      expect(() => instance.invoke("s.ts#run", [argument(live.fn)], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      expect(live.calls).toBe(0);
      instance.dispose();
    });

    it("a callback's own exposed strict closure still round-trips", async () => {
      const { instance, frame } = await viaGrant(
        run("return read((n: number) => n + 1, (f: any) => f(4));"),
        (increment: unknown, callback: (value: unknown) => unknown) => callback(increment),
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toBe(5);
      instance.dispose();
    });
  });

  describe("a planted property on a strict callable", () => {
    const body = (read: string) => run(`const h: any = read((x: number) => x); ${read}`);
    const planted: readonly (readonly [read: string, expected: unknown])[] = [
      ["return Object.values(h);", []],
      ["return Object.keys(h);", []],
      ["return Object.entries(h);", []],
      ["return h.fn;", undefined],
      ["return h.state;", undefined],
      ["return Object.assign({}, h);", {}],
      ["return { ...h };", {}],
      ["const { ...rest } = h; return rest;", {}],
      ["const { fn } = h; return fn;", undefined],
      ["return JSON.stringify(h);", undefined],
      ["return JSON.stringify({ a: h });", "{}"],
      ["return JSON.stringify([h]);", "[null]"],
    ];

    describe.each([
      { surface: "host binding", via: viaGrant },
      { surface: "ESM export", via: viaEsm },
    ])("by the owner of a $surface", ({ via }) => {
      it.each(planted)("%s", async (read, expected) => {
        const live = liveFunction();
        const owner = (cb: object) => {
          Reflect.set(cb, "fn", live.fn);
          Reflect.set(cb, "state", { admin: false });
          return cb;
        };
        const { instance, frame } = await via(body(read), owner);
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual(expected);
        expect(live.calls).toBe(0);
        instance.dispose();
      });

      it("the owner's plain write to the callable throws", async () => {
        const owner = (cb: { fn?: unknown }) => {
          cb.fn = () => 1;
          return cb;
        };
        const { instance, frame } = await via(body("return 'reached';"), owner);
        expect(() => instance.invoke("s.ts#run", [], frame)).toThrow();
        instance.dispose();
      });

      it("Object.hasOwn sees nothing planted", async () => {
        const owner = (cb: object) => {
          Reflect.set(cb, "fn", () => 1);
          return cb;
        };
        const { instance, frame } = await via(body("return Object.hasOwn(h, 'fn');"), owner);
        expect(instance.invoke("s.ts#run", [], frame).value).toBe(false);
        instance.dispose();
      });
    });

    it.each([
      ["Date.now", "cb.fn = Date.now;"],
      ["Math", "cb.m = Math;"],
      ["a host object", "cb.state = { admin: false };"],
      [
        "an enumerable getter",
        'Object.defineProperty(cb, "g", { enumerable: true, get: () => Date.now });',
      ],
    ])("by a granted relaxed module: %s", async (_label, plant) => {
      const { instance, frame } = await viaRelaxed(
        body("return [Object.values(h), Object.entries(h)];"),
        `export function read(cb: any) { try { ${plant} } catch {} return cb; }`,
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([[], []]);
      instance.dispose();
    });

    // The freeze covers an owner; a host whose exposure hands back a planted function must not
    // reach strict code through the stdlib either.
    describe("before the brand, by the exposing host", () => {
      const plants: readonly (readonly [string, (live: () => void) => Plant])[] = [
        [
          "a function and a host object",
          (fn) => (callable) => Object.assign(callable, { fn, state: { admin: false } }),
        ],
        [
          "an enumerable getter",
          (fn) => (callable) =>
            Object.defineProperty(callable, "g", {
              enumerable: true,
              get() {
                fn();
                return fn;
              },
            }),
        ],
      ];
      it.each(
        plants.flatMap(([label, plant]) =>
          planted.map(([read, expected]) => ({ label, plant, read, expected })),
        ),
      )("$label: $read", async ({ plant, read, expected }) => {
        const live = liveFunction();
        const { instance, frame } = await viaGrant(
          body(read),
          (cb: unknown) => cb,
          undefined,
          plant(live.fn),
        );
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual(expected);
        expect(live.calls).toBe(0);
        instance.dispose();
      });

      // Every other path a function-valued `h` can take, with hooks planted for each native read.
      const hooks =
        (fn: () => void): Plant =>
        (callable) =>
          Object.assign(callable, {
            fn,
            valueOf: fn,
            toString: fn,
            call: fn,
            apply: fn,
            bind: fn,
            [Symbol.iterator]: fn,
            [Symbol.toPrimitive]: fn,
          });
      it.each<[string, string]>([
        ["return [...h];", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return Math.max(...h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["for (const x of h) { return x; } return 0;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["const [a] = h; return a;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return Object.fromEntries(h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return 'fn' in h;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return String(h);", "KST_VALUE_HAS_NO_TEXT"],
        ["return h + '';", "KST_VALUE_HAS_NO_TEXT"],
        ["return `${h}`;", "KST_VALUE_HAS_NO_TEXT"],
        ["return h == 'x';", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h < 1;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return -h;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return Math.abs(h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return [h].join();", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.toString;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.call;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.apply;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.bind;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.arguments;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.caller;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return h.constructor;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["return h.prototype;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["return h.__proto__;", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["return new h(1);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["h.x = 1; return 1;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return Object.assign(h, { x: 1 });", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return Array.from(h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return JSON.stringify({ a: 1 }, h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return JSON.stringify({ a: 1 }, null, h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        ["return JSON.parse('1', h);", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ])("%s refuses %s", async (read, code) => {
        const live = liveFunction();
        const { instance, frame } = await viaGrant(
          body(read),
          (cb: unknown) => cb,
          undefined,
          hooks(live.fn),
        );
        expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
          expect.objectContaining({ code }),
        );
        expect(live.calls).toBe(0);
        instance.dispose();
      });

      it.each<[string, unknown]>([
        ["return h?.fn;", undefined],
        ["return h['fn'];", undefined],
        ["const k = 'f' + 'n'; return h[k];", undefined],
        ["return Object.keys(Object.assign({}, [h]));", ["0"]],
        ["return Object.values(read);", []],
        ["return read.fn;", undefined],
        ["return { ...read };", {}],
        ["return JSON.stringify(read);", undefined],
        ["return Object.values(Object.keys);", []],
        ["return Object.keys(Math.abs);", []],
        ["return JSON.stringify(Math.abs);", undefined],
        ["return h(1);", 1],
        ["return [1].map(h);", [1]],
      ])("%s stays inside", async (read, expected) => {
        const live = liveFunction();
        const { instance, frame } = await viaGrant(
          body(read),
          (cb: unknown) => cb,
          undefined,
          hooks(live.fn),
        );
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual(expected);
        expect(live.calls).toBe(0);
        instance.dispose();
      });

      it.each([
        "return JSON.stringify(h);",
        "return JSON.stringify({ a: h });",
        "return JSON.stringify([h]);",
      ])("a planted toJSON refuses: %s", async (read) => {
        const live = liveFunction();
        const { instance, frame } = await viaGrant(
          body(read),
          (cb: unknown) => cb,
          undefined,
          (callable) => Object.assign(callable, { toJSON: live.fn }),
        );
        expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
          expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
        );
        expect(live.calls).toBe(0);
        instance.dispose();
      });
    });
  });

  describe("a strict write to an array's length", () => {
    it.each([
      "a.length = -1;",
      "a.length = 4294967296;",
      "a.length = 1.5;",
      "a.length -= 5;",
      "a.length--; a.length--;",
    ])("%s throws a coded error, not a raw RangeError", async (write) => {
      const { instance, frame } = await viaEsm(run(`const a = [1]; ${write} return a;`), () => 1);
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
      );
      instance.dispose();
    });

    it("strict try catches it as a RangeError and the array is unchanged", async () => {
      const { instance, frame } = await viaEsm(
        run(
          "const a = [1]; let name = ''; try { a.length = -1; } catch (e: any) { name = e.name; } return [name, a.length];",
        ),
        () => 1,
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual(["RangeError", 1]);
      instance.dispose();
    });

    it("a valid write still truncates", async () => {
      const { instance, frame } = await viaEsm(
        run("const a = [1, 2, 3]; a.length = 1; return a;"),
        () => 1,
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([1]);
      instance.dispose();
    });
  });

  describe("a Date, Set or Map leaving strict code", () => {
    const esmReceives = async (functions: string) => {
      const received: unknown[] = [];
      const { instance, frame } = await viaEsm(functions, (...args: unknown[]) => {
        received.push(...args);
        return 1;
      });
      return { instance, frame, received };
    };
    /** Relaxed `r.ts` importing strict `s.ts`, which needs no grant. */
    const relaxedImport = async (strict: string, relaxed: string) => {
      const g = await graph([
        { path: "s.ts", source: `${strictHeader} ${strict}` },
        { path: "r.ts", source: `"use server"; ${relaxed}` },
      ]);
      const hostRegistry = createSharedHostBindingRegistry([]);
      const qualified = qualifyShared(g, profile(g.paths, ["s.ts"]), hostRegistry);
      if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
      return activate(qualified.execution, hostRegistry);
    };

    it.each([
      ["a Date argument returned", "return input;", [new Date(5)]],
      ["a Date it made", "return new Date(5);", []],
    ])("%s reaches the host as a host Date", async (_label, body, args) => {
      const { instance, frame } = await viaEsm(run(body), () => 1);
      const value = instance.invoke("s.ts#run", args, frame).value as Date;
      expect(value).toBeInstanceOf(Date);
      expect(value.getTime()).toBe(5);
      instance.dispose();
    });

    it("a Date nested in a result keeps its epoch, and one value stays one value", async () => {
      const { instance, frame } = await viaEsm(
        run("const d = new Date(5); return [d, { at: d, n: new Date(NaN) }];"),
        () => 1,
      );
      const value = instance.invoke("s.ts#run", [], frame).value as [Date, { at: Date; n: Date }];
      expect(value[0].getTime()).toBe(5);
      expect(value[1].at).toBe(value[0]);
      expect(value[1].n.getTime()).toBeNaN();
      instance.dispose();
    });

    it("a Date argument still reads inside strict code", async () => {
      const { instance, frame } = await viaEsm(run("return input.getTime() + 1;"), () => 1);
      expect(instance.invoke("s.ts#run", [new Date(5)], frame).value).toBe(6);
      instance.dispose();
    });

    it("a Date argument to an ESM export arrives as a host Date", async () => {
      const { instance, frame, received } = await esmReceives(
        run("return read(new Date(5), { at: new Date(6) }, input);"),
      );
      instance.invoke("s.ts#run", [new Date(7)], frame);
      const [first, nested, passedOn] = received as [Date, { at: Date }, Date];
      expect(first).toBeInstanceOf(Date);
      expect(first.getTime()).toBe(5);
      expect(nested.at.getTime()).toBe(6);
      expect(passedOn.getTime()).toBe(7);
      instance.dispose();
    });

    it("a Date argument to a host binding arrives as a host Date", async () => {
      const received: unknown[] = [];
      const { instance, frame } = await viaGrant(run("return read(new Date(5));"), (d: unknown) => {
        received.push(d);
        return 1;
      });
      instance.invoke("s.ts#run", [], frame);
      expect(received[0]).toBeInstanceOf(Date);
      expect((received[0] as Date).getTime()).toBe(5);
      instance.dispose();
    });

    it("a relaxed callback argument and result carry a Date both ways", async () => {
      const { instance, frame } = await viaRelaxed(
        run("return read((d: Date) => new Date(d.getTime() + 1));"),
        "export function read(cb: any) { return cb(new Date(5)).getTime(); }",
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toBe(6);
      instance.dispose();
    });

    it("a Date argument to a granted relaxed module is a host Date", async () => {
      const { instance, frame } = await viaRelaxed(
        run("return read(new Date(5));"),
        "export function read(d: Date) { return d.getTime(); }",
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toBe(5);
      instance.dispose();
    });

    it("a relaxed importer gets a host Date from a strict function and passes one in", async () => {
      const { instance, frame } = await relaxedImport(
        "export function later(d: Date) { return new Date(d.getTime() + 1); }",
        'import { later } from "./s"; export function run() { return later(new Date(5)); }',
      );
      const value = instance.invoke("r.ts#run", [], frame).value as Date;
      expect(value).toBeInstanceOf(Date);
      expect(value.getTime()).toBe(6);
      instance.dispose();
    });

    it("a relaxed importer gets a host Date from a strict export", async () => {
      const { instance, frame } = await relaxedImport(
        "export const at = new Date(5);",
        'import { at } from "./s"; export function run() { return at; }',
      );
      const value = instance.invoke("r.ts#run", [], frame).value as Date;
      expect(value).toBeInstanceOf(Date);
      expect(value.getTime()).toBe(5);
      instance.dispose();
    });

    it.each([
      ["a Set returned", "return new Set([1]);"],
      ["a Map returned", "return new Map([[1, 2]]);"],
      ["a Set nested in a result", "return { s: new Set([1]) };"],
      ["a Set to a call", "return read(new Set([1]));"],
      ["a Map nested in a call", "return read([new Map([[1, 2]])]);"],
      [
        "a Set to a call, caught",
        "try { return read(new Set([1])); } catch (e) { return 'caught'; }",
      ],
    ])("%s refuses KST_RELAXED_VALUE_AT_STRICT_CROSSING", async (_label, body) => {
      const received: unknown[] = [];
      const { instance, frame } = await viaEsm(run(body), (...args: unknown[]) =>
        received.push(args),
      );
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      expect(received).toEqual([]);
      instance.dispose();
    });

    it("a Set or Map of a strict module keeps its identity semantics inside strict code", async () => {
      const { instance, frame } = await viaEsm(
        run(
          "const o = {}; const s = new Set([o]); const m = new Map([[o, 1]]); read(1); return [s.has(o), m.get(o)];",
        ),
        () => 1,
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([true, 1]);
      instance.dispose();
    });

    it("a relaxed importer's read of a strict exported Set refuses", async () => {
      const { instance, frame } = await relaxedImport(
        "export const made = new Set([1]);",
        'import { made } from "./s"; export function run() { return made; }',
      );
      expect(() => instance.invoke("r.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      instance.dispose();
    });

    it("a relaxed importer's read of a strict Set refuses", async () => {
      const { instance, frame } = await relaxedImport(
        "export function make() { return new Set([1]); }",
        'import { make } from "./s"; export function run() { return make(); }',
      );
      expect(() => instance.invoke("r.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
      );
      instance.dispose();
    });
  });

  describe("currentUser through its bridge shape", () => {
    // `createCapabilityNamespace(["me"])` in the Worker runtime (`module-executor.ts`).
    type User = { id: string; name: string; email: string };
    const bridge = (state: { active: boolean; user: User | null }) =>
      function currentUser() {
        if (!state.active) {
          throw Object.assign(
            new Error("capability is unavailable outside an active module request"),
            {
              name: "ModuleContextUnavailableError",
              code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
              fault: "user",
            },
          );
        }
        return state.user;
      };

    it("a signed-out read is null and a signed-in read is a frozen copy", async () => {
      const state = { active: true, user: null as User | null };
      const { instance, frame } = await viaGrant(
        run(
          "const me: any = read(); return me === null ? null : [me.id, me.name, me.email, Object.isFrozen(me), Object.keys(me)];",
        ),
        bridge(state),
      );
      expect(instance.invoke("s.ts#run", [], frame).value).toBeNull();
      state.user = { id: "u1", name: "", email: "u1@example.test" };
      expect(instance.invoke("s.ts#run", [], frame).value).toEqual([
        "u1",
        "",
        "u1@example.test",
        true,
        ["id", "name", "email"],
      ]);
      expect(Object.isFrozen(state.user)).toBe(false);
      instance.dispose();
    });

    it("the copy cannot reach or change the host's user", async () => {
      const state = { active: true, user: { id: "u1", name: "Ada", email: "u1@example.test" } };
      const { instance, frame } = await viaGrant(
        [
          "export function write() { const me: any = read(); me.id = 'attacker'; }",
          "export function assign() { const me: any = read(); Object.assign(me, { id: 'attacker' }); }",
          "export function member(key: string) { const me: any = read(); return me[key]; }",
        ].join("\n"),
        bridge(state),
      );
      for (const entry of ["write", "assign"])
        expect(() => instance.invoke(`s.ts#${entry}`, [], frame)).toThrow(
          expect.objectContaining({ code: "KST_FROZEN_VALUE_MUTATED" }),
        );
      for (const [key, code] of [
        ["constructor", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["__proto__", "KST_PROTOTYPE_MEMBER_AT_RUNTIME"],
        ["toString", "KST_INTERPRETED_FORM_UNSUPPORTED"],
      ])
        expect(() => instance.invoke("s.ts#member", [key], frame)).toThrow(
          expect.objectContaining({ code }),
        );
      expect(state.user.id).toBe("u1");
      instance.dispose();
    });

    it("outside a request the bridge's refusal is uncatchable", async () => {
      const state = { active: false, user: null };
      const { instance, frame } = await viaGrant(
        run("try { return read(); } catch (e: any) { return 'caught'; }"),
        bridge(state),
      );
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
        expect.objectContaining({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" }),
      );
      instance.dispose();
    });
  });

  describe("an asynchronous call", () => {
    describe.each([
      { surface: "host binding", via: viaGrant },
      { surface: "ESM export", via: viaEsm },
    ])("through a $surface", ({ via }) => {
      it("strict code holds a frozen Promise of a frozen copy and can only pass it on", async () => {
        const owned: Promise<unknown>[] = [];
        const rows = [{ id: "r1" }];
        let received: unknown;
        const { instance, frame } = await via(
          run("return read(input);"),
          async (value: unknown) => {
            received = value;
            return rows;
          },
          (promise) => owned.push(promise),
        );
        const input = { collection: "projects" };
        const pending = instance.invoke("s.ts#run", [input], frame).value as Promise<unknown[]>;
        expect(received).toEqual(input);
        expect(received).not.toBe(input);
        expect(owned).toEqual([pending]);
        expect(Object.isFrozen(pending)).toBe(true);
        const settled = await pending;
        expect(settled).toEqual(rows);
        expect(settled).not.toBe(rows);
        expect(Object.isFrozen(settled) && Object.isFrozen(settled[0])).toBe(true);
        expect(Object.isFrozen(rows)).toBe(false);
        instance.dispose();
      });

      it("an executable settled value rejects to the host and never reaches strict code", async () => {
        const live = liveFunction();
        const owned: Promise<unknown>[] = [];
        const { instance, frame } = await via(
          run("return read();"),
          async () => ({ fn: live.fn }),
          (promise) => owned.push(promise),
        );
        const pending = instance.invoke("s.ts#run", [], frame).value;
        await expect(pending).rejects.toMatchObject({
          code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
        });
        expect(owned).toEqual([pending]);
        expect(live.calls).toBe(0);
        instance.dispose();
      });

      it("a rejection belongs to the host's owner, not to strict code", async () => {
        const owned: Promise<unknown>[] = [];
        const { instance, frame } = await via(
          run("let r = 'none'; try { read(); } catch (e: any) { r = 'caught'; } return r;"),
          async () => {
            throw new Error("late");
          },
          (promise) => owned.push(promise),
        );
        expect(instance.invoke("s.ts#run", [], frame).value).toBe("none");
        expect(owned).toHaveLength(1);
        await expect(owned[0]).rejects.toThrow("late");
        instance.dispose();
      });

      it.each([
        ["then", "const p: any = read(); return p.then;", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        // Natively `true`; strict code has no Promise member to answer it.
        [
          "presence",
          "const p: any = read(); return 'then' in p;",
          "KST_INTERPRETED_FORM_UNSUPPORTED",
        ],
        [
          "keys",
          "const p: any = read(); return Object.keys(p);",
          "KST_INTERPRETED_FORM_UNSUPPORTED",
        ],
        [
          "values",
          "const p: any = read(); return Object.values(p);",
          "KST_INTERPRETED_FORM_UNSUPPORTED",
        ],
        ["spread", "const p: any = read(); return { ...p };", "KST_INTERPRETED_FORM_UNSUPPORTED"],
        [
          "stringify",
          "const p: any = read(); return JSON.stringify([p]);",
          "KST_INTERPRETED_FORM_UNSUPPORTED",
        ],
        [
          "constructor",
          "const p: any = read(); return p.constructor;",
          "KST_INTERPRETED_FORM_UNSUPPORTED",
        ],
        ["write", "const p: any = read(); p.then = () => 1; return 1;", "KST_FROZEN_VALUE_MUTATED"],
        [
          "assign",
          "const p: any = read(); Object.assign(p, { x: 1 }); return 1;",
          "KST_FROZEN_VALUE_MUTATED",
        ],
      ])("its %s refuses", async (_label, body, code) => {
        const { instance, frame } = await via(
          run(body),
          async () => 1,
          () => undefined,
        );
        expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
          expect.objectContaining({ code }),
        );
        instance.dispose();
      });

      it("its presence probes answer booleans about a Promise with no own members", async () => {
        const { instance, frame } = await via(
          run(
            "const p: any = read(); return [Object.isFrozen(p), Object.hasOwn(p, 'then'), typeof p];",
          ),
          async () => 1,
          () => undefined,
        );
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual([true, false, "object"]);
        instance.dispose();
      });
    });
  });

  it("a strict host binding cannot be installed live or without the data adapter", () => {
    for (const binding of [
      { ...hostBinding("s.ts#read"), operation: "live" as const },
      { ...hostBinding("s.ts#read"), adapter: "relaxed-live/v1" as const },
    ])
      expect(() => createSharedHostBindingRegistry([{ binding, value: () => 1 }])).toThrow();
  });

  describe("a data import", () => {
    async function viaDataRow(value: unknown) {
      const g = await graph([
        {
          path: "s.ts",
          source: `${strictHeader} import { read } from "native-kit"; ${run("const data: any = read; return data.fn === undefined ? [data.n, Object.isFrozen(data)] : data.fn();")}`,
        },
      ]);
      const binding = { ...hostBinding("s.ts#read"), operation: "data" as const };
      const hostRegistry = createSharedHostBindingRegistry([{ binding, value }]);
      const qualified = qualifyShared(
        g,
        { ...profile(g.paths, g.paths), hostBindings: [binding] },
        hostRegistry,
      );
      if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
      return activate(qualified.execution, hostRegistry);
    }
    async function viaLiveValueRow(value: unknown) {
      const g = await graph(
        [
          {
            path: "s.ts",
            source: `${strictHeader} import { read } from "./esm"; ${run("const data: any = read; return data.fn === undefined ? [data.n, Object.isFrozen(data)] : data.fn();")}`,
          },
          { path: "esm.ts", source: "export const read = { n: 1 };" },
        ],
        "server",
        ["esm.ts"],
      );
      const manifest: PartitionManifest = {
        ...g.manifest,
        externalPartitions: g.manifest.externalPartitions.map((row) => ({
          ...row,
          callAbi: "live-value/1" as const,
        })),
      };
      const hostRegistry = createSharedHostBindingRegistry([]);
      const qualified = qualifyShared({ ...g, manifest }, profile(g.paths, g.paths), hostRegistry);
      if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
      return activate(qualified.execution, hostRegistry, value);
    }
    describe.each([
      { row: "a host data row", via: viaDataRow },
      { row: "an ESM live-value row", via: viaLiveValueRow },
    ])("through $row", ({ via }) => {
      it("is a frozen copy, on every read", async () => {
        const value = { n: 1 };
        const { instance, frame } = await via(value);
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual([1, true]);
        value.n = 2;
        expect(instance.invoke("s.ts#run", [], frame).value).toEqual([2, true]);
        expect(Object.isFrozen(value)).toBe(false);
        instance.dispose();
      });

      it.each([
        ["a function", (fn: () => void) => fn],
        ["a nested function", (fn: () => void) => ({ fn })],
        ["a Proxy's second read", (fn: () => void) => secondRead(1, dataDescriptor(fn))],
      ])(
        "holding %s refuses KST_RELAXED_VALUE_AT_STRICT_CROSSING and never runs",
        async (_label, value) => {
          const live = liveFunction();
          const { instance, frame } = await via(value(live.fn));
          expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(
            expect.objectContaining({ code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING" }),
          );
          expect(live.calls).toBe(0);
          instance.dispose();
        },
      );
    });

    it("a linked-call slot holding data refuses at the call", async () => {
      const { instance, frame } = await viaEsm(run("return read();"), { fn: () => 1 });
      expect(() => instance.invoke("s.ts#run", [], frame)).toThrow(/noncallable data/);
      instance.dispose();
    });
  });
});

describe("shared source owner qualification and profiles", () => {
  it("runs identical canonical modules in either source owner", async () => {
    const g = await graph([
      {
        path: "entry.ts",
        source: '"use server"; export function value() { return Date.now() > 0; }',
      },
    ]);
    for (const sourceOwner of ["project", "program"] as const) {
      const hostRegistry = createSharedHostBindingRegistry([]);
      const result = qualifyShared(g, { ...profile(g.paths), sourceOwner }, hostRegistry);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const owner = qualifiedNfClaimOwnerV1(result.execution);
      expect(owner).toMatchObject({
        execution: result.execution,
        executionId: result.execution.executionId,
        profile: { sourceOwner },
      });
      expect(qualifiedNfClaimOwnerV1({ ...result.execution })).toBeUndefined();
      const { instance, frame } = activate(result.execution, hostRegistry);
      expect(instance.invoke("entry.ts#value", [], frame).value).toBe(true);
      instance.dispose();
    }
  });
  it("keeps a relaxed helper's fixed profile and one server state across strict and relaxed callers", async () => {
    const g = await graph([
      {
        path: "strict.ts",
        source:
          '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
      },
      {
        path: "relaxed.ts",
        source:
          '"use server"; import { increment } from "./helper"; export function relaxedRun() { return increment(); }',
      },
      {
        path: "helper.ts",
        source:
          "let count = 0; export function increment() { count += 1; return { count, ambient: Date.now() > 0 }; }",
      },
    ]);
    const targetNodeId = g.project.files
      .find((file) => file.path === "helper.ts")!
      .module.children.find((node) => declarationLocalNames(node).includes("increment"))!.id;
    const grant: SharedCallGrant = {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId,
      operation: "call",
      adapter: "strict-data/v1",
    };
    const base = profile(g.paths, ["strict.ts"]);
    const denied = qualifyShared(g, base, createSharedHostBindingRegistry([]));
    expect(denied).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "unsupported-external-binding", localName: "increment" }),
      ]),
    });
    const hostRegistry = createSharedHostBindingRegistry([], [grant]);
    const result = qualifyShared(g, { ...base, callGrants: [grant] }, hostRegistry);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { instance, frame } = activate(result.execution, hostRegistry);
    expect(instance.invoke("relaxed.ts#relaxedRun", [], frame).value).toEqual({
      count: 1,
      ambient: true,
    });
    expect(instance.invoke("strict.ts#strictRun", [], frame).value).toEqual({
      count: 2,
      ambient: true,
    });
    expect(instance.invoke("relaxed.ts#relaxedRun", [], frame).value).toEqual({
      count: 3,
      ambient: true,
    });
    instance.dispose();
  });
  it("refuses forged source profiles and strict client placement", async () => {
    const g = await graph(
      [
        {
          path: "client.ts",
          source: '"use strict-profile"; export function value() { return 1; }',
        },
      ],
      "client",
    );
    const hostRegistry = createSharedHostBindingRegistry([]);
    expect(qualifyShared(g, profile(g.paths, [], "client"), hostRegistry)).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "profile-descriptor-mismatch" }),
      ]),
    });
    expect(qualifyShared(g, profile(g.paths, g.paths, "client"), hostRegistry)).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "unsupported-projection" }),
      ]),
    });
  });
  it("refuses an inline server site in a strict module as a program server form", async () => {
    // Assembly links a strict module unviewed: it keeps its sites.
    const source =
      '"use server"; "use strict-profile"; export function run(value: number) { return (async (v: number) => { "use server"; return v; })(value); }';
    const g = await graph([{ path: "strict.ts", source }], "server");
    const result = qualifyShared(
      g,
      { ...profile(g.paths, g.paths), sourceOwner: "program" },
      createSharedHostBindingRegistry([]),
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-server-form",
          modulePath: "strict.ts",
          repair: expect.objectContaining({
            params: expect.objectContaining({
              kind: "InlineServerFunction",
              replacement: "top-level-use-server-function",
            }),
          }),
        }),
      ]),
    });
  });
  it("refuses an unviewed site even beside a function of its reserved name", async () => {
    const run =
      'export async function run(v: number) { "use server"; return await (async (x: number) => { "use server"; return x; })(v); }\n';
    const site = (node: NormNode): NormNode | undefined =>
      node.kind === "InlineServerFunction"
        ? node
        : node.children.map(site).find((hit) => hit !== undefined);
    const probe = await graph([{ path: "m.ts", source: run }]);
    const siteId = site(probe.project.files[0]!.module)!.id;
    const spoof = `async function $karstInline_${siteId.slice(3)}(x: number) { "use server"; return x + 1; }\n`;
    const g = await graph([{ path: "m.ts", source: spoof + run }]);
    const result = qualifyShared(g, profile(g.paths), createSharedHostBindingRegistry([]));
    expect(result).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-server-form",
          modulePath: "m.ts",
          repair: expect.objectContaining({ params: expect.objectContaining({ nodeId: siteId }) }),
        }),
      ]),
    });
  });
  it("allows a strict server-only module header alongside a relaxed client component", async () => {
    const g = await graph(
      [
        {
          path: "server.ts",
          source: '"use server"; "use strict-profile"; export function serverValue() { return 1; }',
        },
        { path: "client.tsx", source: "export function Client() { return <b>ready</b>; }" },
      ],
      "client",
    );
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualified = qualifyShared(g, profile(g.paths, ["server.ts"], "client"), hostRegistry);
    expect(qualified.ok).toBe(true);
  });
  it("verifies installed exports and copies strict native call data while refusing dynamic executables", async () => {
    const g = await graph([
      {
        path: "native.ts",
        source:
          '"use server"; "use strict-profile"; import { read } from "native-kit"; export function nativeRun(data: { n: number }) { return read(data); }',
      },
    ]);
    let received: unknown;
    const output = { n: 5 };
    let resultValue: unknown = output;
    const read = (data: unknown) => {
      received = data;
      return resultValue;
    };
    const binding = {
      slot: "native.ts#read",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "read",
      profile: "strict" as const,
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    const hostRegistry = createSharedHostBindingRegistry([{ binding, value: read }]);
    const selected = { ...profile(g.paths, g.paths), hostBindings: [binding] };
    const qualified = qualifyShared(g, selected, hostRegistry);
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    const { instance, frame } = activate(qualified.execution, hostRegistry);
    const input = { n: 1 };
    const result = instance.invoke("native.ts#nativeRun", [input], frame).value;
    expect(received).toEqual(input);
    expect(received).not.toBe(input);
    expect(Object.isFrozen(received)).toBe(true);
    expect(result).toEqual(output);
    expect(result).not.toBe(output);
    expect(Object.isFrozen(output)).toBe(false);
    resultValue = { callback: () => 1 };
    expect(() => instance.invoke("native.ts#nativeRun", [input], frame)).toThrow(
      /KST_RELAXED_VALUE_AT_STRICT_CROSSING/,
    );
    resultValue = { [Symbol("callback")]: () => 1 };
    expect(() => instance.invoke("native.ts#nativeRun", [input], frame)).toThrow(
      /KST_RELAXED_VALUE_AT_STRICT_CROSSING/,
    );
    instance.dispose();
    const replaced = createSharedHostBindingRegistry([{ binding, value: () => 0 }]);
    expect(() => activate(qualified.execution, replaced)).toThrow(/supplied export differs/);
    const changed = qualifyShared(
      g,
      { ...selected, hostBindings: [{ ...binding, installedLibraryId: "native-kit@2:other" }] },
      hostRegistry,
    );
    expect(changed.ok).toBe(false);
  });
  it("returns an asynchronous strict grant's settled value as a frozen copy and refuses executable results", async () => {
    const g = await graph([
      {
        path: "db.ts",
        source:
          '"use server"; "use strict-profile"; import { find } from "karst/db"; export function list(query: { collection: string }) { return find(query); } export async function listLater(query: { collection: string }) { return find(query); } export function tamper(query: { collection: string }) { const pending: any = find(query); pending.then = () => 1; return pending; }',
      },
    ]);
    let received: unknown;
    const rows = [{ id: "r1", title: "first" }];
    let settled: unknown = rows;
    const find = async (query: unknown) => {
      received = query;
      return settled;
    };
    const binding = {
      slot: "db.ts#find",
      installedLibraryId: "karst-db-bridge:exact",
      specifier: "karst/db",
      exportName: "find",
      profile: "strict" as const,
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    const hostRegistry = createSharedHostBindingRegistry([{ binding, value: find }]);
    const qualified = qualifyShared(
      g,
      { ...profile(g.paths, g.paths), hostBindings: [binding] },
      hostRegistry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    const { instance, frame } = activate(qualified.execution, hostRegistry);
    const query = { collection: "projects" };
    const result = await (instance.invoke("db.ts#list", [query], frame).value as Promise<unknown>);
    expect(received).toEqual(query);
    expect(received).not.toBe(query);
    expect(Object.isFrozen(received)).toBe(true);
    expect(result).toEqual(rows);
    expect(result).not.toBe(rows);
    expect(Object.isFrozen(result) && Object.isFrozen((result as unknown[])[0])).toBe(true);
    expect(Object.isFrozen(rows)).toBe(false);
    // A capability result cannot hand strict execution a host function, getter or Promise.
    settled = [{ id: "r1", load: () => process }];
    await expect(instance.invoke("db.ts#list", [query], frame).value).rejects.toMatchObject({
      code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
    });
    settled = Object.defineProperty({}, "live", { get: () => process, enumerable: true });
    await expect(instance.invoke("db.ts#list", [query], frame).value).rejects.toMatchObject({
      code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
    });
    settled = Promise.resolve(rows);
    expect(await (instance.invoke("db.ts#list", [query], frame).value as Promise<unknown>)).toEqual(
      rows,
    );
    settled = rows;
    // The eventual result is a frozen Promise: strict code cannot plant members on it.
    expect(Object.isFrozen(instance.invoke("db.ts#list", [query], frame).value)).toBe(true);
    expect(() => instance.invoke("db.ts#tamper", [query], frame)).toThrow(
      expect.objectContaining({ code: "KST_FROZEN_VALUE_MUTATED" }),
    );
    // The settled value reaches only the host, so a host Date stays a (new) host Date.
    const due = new Date(86_400_000);
    settled = [{ due }];
    const dated = await (instance.invoke("db.ts#list", [query], frame).value as Promise<
      { due: Date }[]
    >);
    expect(dated[0]!.due).toBeInstanceOf(Date);
    expect(dated[0]!.due).not.toBe(due);
    expect(dated[0]!.due.getTime()).toBe(due.getTime());
    settled = rows;
    const later = await (instance.invoke("db.ts#listLater", [query], frame)
      .value as Promise<unknown>);
    expect(later).toEqual(rows);
    expect(Object.isFrozen(later)).toBe(true);
    instance.dispose();
    // The eventual result is pass-through only: strict code cannot await or continue it.
    for (const body of [
      "return await find(query);",
      "return find(query).then((rows: unknown) => rows);",
    ]) {
      const continued = await graph([
        {
          path: "db.ts",
          source: `"use server"; "use strict-profile"; import { find } from "karst/db"; export async function list(query: { collection: string }) { ${body} }`,
        },
      ]);
      const refused = qualifyShared(
        continued,
        { ...profile(continued.paths, continued.paths), hostBindings: [binding] },
        hostRegistry,
      );
      expect(
        refused.ok ? [] : refused.diagnostics.map((row) => [row.code, row.repair.params.reason]),
      ).toContainEqual(["KST_EXECUTION_PROFILE_UNSUPPORTED", "unsupported-construct"]);
    }
  });
  it("hands strict code a host Date from a call grant as an interpreter Date with the same epoch", async () => {
    const g = await graph([
      {
        path: "clock.ts",
        source:
          '"use server"; "use strict-profile"; import { read } from "native-kit"; export function epoch() { const row = read(); return [row.at.getTime(), row.at.toISOString()]; }',
      },
    ]);
    const at = new Date(86_400_000);
    const binding = {
      slot: "clock.ts#read",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "read",
      profile: "strict" as const,
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    const hostRegistry = createSharedHostBindingRegistry([{ binding, value: () => ({ at }) }]);
    const qualified = qualifyShared(
      g,
      { ...profile(g.paths, g.paths), hostBindings: [binding] },
      hostRegistry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    const { instance, frame } = activate(qualified.execution, hostRegistry);
    expect(instance.invoke("clock.ts#epoch", [], frame).value).toEqual([
      86_400_000,
      "1970-01-02T00:00:00.000Z",
    ]);
    instance.dispose();
  });
  it("refuses a strict live host binding with a coded qualification diagnostic at admission", async () => {
    const g = await graph([
      {
        path: "db.ts",
        source:
          '"use server"; "use strict-profile"; import { drizzle } from "karst/db"; export function run() { return drizzle; }',
      },
    ]);
    const binding = {
      slot: "db.ts#drizzle",
      installedLibraryId: "karst-db-bridge:exact",
      specifier: "karst/db",
      exportName: "drizzle",
      profile: "strict" as const,
      operation: "live" as const,
      adapter: "strict-data/v1" as const,
    };
    const selected = { ...profile(g.paths, g.paths), hostBindings: [binding] };
    expect(() => createSharedHostBindingRegistry([{ binding, value: {} }])).toThrow(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
    const result = qualifyShared(g, selected, sharedAdmissionHostRegistry(selected));
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("strict live binding qualified");
    expect(
      result.diagnostics.map((row) => [
        row.code,
        row.repair.params.kind,
        row.repair.params.binding,
      ]),
    ).toContainEqual(["KST_EXECUTION_PROFILE_UNSUPPORTED", "host-registry", "db.ts#drizzle"]);
  });
  it("requires a fresh activation when installed host values change under the same descriptor", async () => {
    const g = await graph([
      {
        path: "native.ts",
        source:
          '"use server"; import { read } from "native-kit"; export function nativeRun() { return read(); }',
      },
    ]);
    const binding = {
      slot: "native.ts#read",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "read",
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    };
    const selected = { ...profile(g.paths), hostBindings: [binding] };
    const first = createSharedHostBindingRegistry([{ binding, value: () => 1 }]);
    const second = createSharedHostBindingRegistry([{ binding, value: () => 2 }]);
    const qualify = (hostRegistry: SharedHostBindingRegistry) => {
      const result = qualifyShared(g, selected, hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.execution;
    };
    const { instance, frame } = activate(qualify(first), first);
    expect(instance.invoke("native.ts#nativeRun", [], frame).value).toBe(1);
    expect(prepareSharedInstanceUpdate(instance, qualify(second))).toMatchObject({
      ok: false,
      reason: "roster-changed",
    });
    expect(instance.invoke("native.ts#nativeRun", [], frame).value).toBe(1);
    instance.dispose();
  });
  it("changed environment rows are not installed host values: the running execution updates in place", async () => {
    // Admission admits `globalThis.process` on the server, so the update must reach it.
    const g = await graph([
      {
        path: "env.ts",
        source: `"use server";
const direct = process.env.KARST_TEST_KEY;
const viaGlobal = globalThis.process.env.KARST_TEST_KEY;
const url = import.meta.env.PUBLIC_KARST_TEST_URL;
export function read() { return [direct, viaGlobal, url, process.env.KARST_TEST_KEY].join(","); }`,
      },
    ]);
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualified = qualifyShared(g, profile(g.paths), hostRegistry);
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    const { instance, frame } = activate(qualified.execution, hostRegistry);
    expect(instance.invoke("env.ts#read", [], frame).value).toBe(",,,");
    const prepared = prepareSharedInstanceUpdate(instance, qualified.execution, {
      changedAmbientRows: readRelaxedAmbientEnvironment(
        relaxedAmbientTable(RELAXED_PROFILE_ID, "server")!,
        { process: { env: { KARST_TEST_KEY: "k", PUBLIC_KARST_TEST_URL: "u" } } },
        ["KARST_TEST_KEY", "PUBLIC_KARST_TEST_URL"],
      ),
    });
    if (!prepared.ok) throw new Error(`${prepared.reason}: ${prepared.detail}`);
    expect(prepared.update.diff.reevaluated).toEqual(
      ["direct", "viaGlobal", "url"].map((declaration) => ({ modulePath: "env.ts", declaration })),
    );
    prepared.update.apply((run) => run(frame));
    prepared.update.commit();
    expect(instance.invoke("env.ts#read", [], frame).value).toBe("k,k,u,k");
    instance.dispose();
  });
  it("a shared update plan is consumed by its prepare with fresh planning's verdict and diff; a stale one plans again", async () => {
    const source =
      '"use server"; let count = 0; const STEP = 1; export function bump() { count += STEP; return count; }';
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualify = async (text: string) => {
      const g = await graph([{ path: "counter.ts", source: text }]);
      const result = qualifyShared(g, profile(g.paths), hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.execution;
    };
    const first = await qualify(source);
    const { instance, frame } = activate(first, hostRegistry);
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(1);
    const target = await qualify(source.replace("STEP = 1", "STEP = 10"));
    const planning = planSharedInstanceUpdate(instance, target);
    if (!planning.ok) throw new Error(planning.detail);
    const fresh = prepareSharedInstanceUpdate(instance, target);
    const planned = prepareSharedInstanceUpdate(instance, target, undefined, planning.plan);
    if (!fresh.ok || !planned.ok) throw new Error("update refused");
    expect(planned.update.diff).toEqual(fresh.update.diff);
    expect(planned.update.diff.changed).toEqual([{ modulePath: "counter.ts", localName: "STEP" }]);
    // A plan answers for its own instance and execution only.
    expect(() => prepareSharedInstanceUpdate(instance, first, undefined, planning.plan)).toThrow(
      /another instance or execution/,
    );
    planned.update.apply((run) => run(frame));
    planned.update.commit();
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(11);
    // The instance now runs the target's rows: the plan is stale and is planned again.
    const again = prepareSharedInstanceUpdate(instance, target, undefined, planning.plan);
    expect(again.ok && again.update.diff).toEqual({
      changed: [],
      removed: [],
      affected: [],
      reevaluated: [],
    });
    // A refusal is the same verdict either way.
    const strict = await graph([
      {
        path: "counter.ts",
        source: source.replace('"use server";', '"use server"; "use strict-profile";'),
      },
    ]);
    const restricted = qualifyShared(strict, profile(strict.paths, strict.paths), hostRegistry);
    if (!restricted.ok) throw new Error(JSON.stringify(restricted.diagnostics));
    expect(planSharedInstanceUpdate(instance, restricted.execution)).toEqual(
      prepareSharedInstanceUpdate(instance, restricted.execution),
    );
    expect(planSharedInstanceUpdate(instance, restricted.execution)).toMatchObject({
      ok: false,
      reason: "roster-changed",
    });
    instance.dispose();
  });
  it("probes an update against the committed revision, also while another update is applied", async () => {
    const source =
      '"use server"; let count = 0; const STEP = 1; export function bump() { count += STEP; return count; }';
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualify = async (text: string, extra?: string) => {
      const g = await graph([
        { path: "counter.ts", source: text },
        ...(extra === undefined ? [] : [{ path: "extra.ts", source: extra }]),
      ]);
      const result = qualifyShared(g, profile(g.paths), hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return result.execution;
    };
    const { instance, frame } = activate(await qualify(source), hostRegistry);
    const inPlace = await qualify(source.replace("STEP = 1", "STEP = 10"));
    const fresh = await qualify(
      `${source} class Tally {} export function tally() { return new Tally(); }`,
    );
    const verdicts = () =>
      [inPlace, fresh].map((target) => probeSharedInstanceUpdate(instance, target));
    const settled = verdicts();
    expect(settled).toEqual([
      { ok: true },
      { ok: false, reason: "class-changed", detail: "counter.ts#Tally" },
    ]);
    expect(settled).toEqual(
      [inPlace, fresh]
        .map((target) => planSharedInstanceUpdate(instance, target))
        .map((row) => (row.ok ? { ok: true } : row)),
    );
    // The applied update adds a module holding a class, which `inPlace` would remove: planned
    // against the applied revision, `inPlace` would refuse (class-changed).
    const step = prepareSharedInstanceUpdate(
      instance,
      await qualify(
        source.replace("STEP = 1", "STEP = 5"),
        '"use server"; class Kept {} export function kept() { return new Kept(); }',
      ),
    );
    if (!step.ok) throw new Error(step.detail);
    step.update.apply((run) => run(frame));
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(5);
    // Planning refuses while the update is applied; the probe answers for the committed revision.
    expect(() => planSharedInstanceUpdate(instance, inPlace)).toThrow(/already in progress/);
    expect(verdicts()).toEqual(settled);
    step.update.revert();
    expect(verdicts()).toEqual(settled);
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(6);
    // After a commit the committed revision is the update's.
    const committed = prepareSharedInstanceUpdate(
      instance,
      await qualify(
        source,
        '"use server"; class Kept {} export function kept() { return new Kept(); }',
      ),
    );
    if (!committed.ok) throw new Error(committed.detail);
    committed.update.apply((run) => run(frame));
    committed.update.commit();
    expect(probeSharedInstanceUpdate(instance, inPlace)).toEqual({
      ok: false,
      reason: "class-changed",
      detail: "extra.ts#Kept",
    });
    instance.dispose();
  });
  it("adds and removes a module with its own profile and host rows in place; a retained module's profile change still refuses", async () => {
    const counter = {
      path: "counter.ts",
      source: '"use server"; let count = 0; export function bump() { count += 1; return count; }',
    };
    const extra = {
      path: "extra.ts",
      source:
        '"use server"; import { read } from "native-kit"; export function extraRun() { return read(); }',
    };
    const strictExtra = {
      path: "strict-extra.ts",
      source:
        '"use server"; "use strict-profile"; import { copy } from "native-kit"; export function strictRun(data: { n: number }) { return copy(data); }',
    };
    const read: SharedHostBinding = {
      slot: "extra.ts#read",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "read",
      profile: "relaxed",
      operation: "call",
      adapter: "relaxed-live/v1",
    };
    const copy: SharedHostBinding = {
      slot: "strict-extra.ts#copy",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "copy",
      profile: "strict",
      operation: "call",
      adapter: "strict-data/v1",
    };
    let received: unknown;
    const values = new Map<SharedHostBinding, unknown>([
      [read, () => 5],
      [
        copy,
        (data: unknown) => {
          received = data;
          return data;
        },
      ],
    ]);
    const qualify = async (
      sources: readonly { path: string; source: string }[],
      strict: readonly string[],
      hostBindings: readonly SharedHostBinding[],
    ) => {
      const g = await graph(sources);
      const hostRegistry = createSharedHostBindingRegistry(
        hostBindings.map((binding) => ({ binding, value: values.get(binding) })),
      );
      const result = qualifyShared(g, { ...profile(g.paths, strict), hostBindings }, hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      return { execution: result.execution, hostRegistry };
    };
    const first = await qualify([counter], [], []);
    const { instance, frame } = activate(first.execution, first.hostRegistry);
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(1);
    const applied = (target: Awaited<ReturnType<typeof qualify>>) => {
      const prepared = prepareSharedInstanceUpdate(instance, target.execution);
      if (!prepared.ok) throw new Error(`${prepared.reason}: ${prepared.detail}`);
      prepared.update.apply((run) => run(frame));
      return prepared.update;
    };

    // A relaxed module and a strict one, each with a new host row: the shared rows are unchanged.
    const grown = await qualify([counter, extra, strictExtra], ["strict-extra.ts"], [read, copy]);
    const reverted = applied(grown);
    expect(instance.invoke("extra.ts#extraRun", [], frame).value).toBe(5);
    reverted.revert();
    expect(() => instance.invoke("extra.ts#extraRun", [], frame)).toThrow(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
    applied(grown).commit();
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(2);
    expect(instance.invoke("extra.ts#extraRun", [], frame).value).toBe(5);
    // The added strict module runs on the strict evaluator through its strict host row.
    const input = { n: 1 };
    expect(instance.invoke("strict-extra.ts#strictRun", [input], frame).value).toEqual(input);
    expect(received).not.toBe(input);
    expect(Object.isFrozen(received)).toBe(true);

    // A retained module whose profile changes refuses; so does a retained host row's new value.
    const relaxedCopy: SharedHostBinding = {
      ...copy,
      profile: "relaxed",
      adapter: "relaxed-live/v1",
    };
    values.set(relaxedCopy, values.get(copy));
    const restricted = await qualify(
      [
        counter,
        extra,
        { ...strictExtra, source: strictExtra.source.replace('"use strict-profile"; ', "") },
      ],
      [],
      [read, relaxedCopy],
    );
    expect(prepareSharedInstanceUpdate(instance, restricted.execution)).toMatchObject({
      ok: false,
      reason: "roster-changed",
      detail: expect.stringContaining("module strict-extra.ts changed profile"),
    });
    values.set(read, () => 6);
    expect(
      prepareSharedInstanceUpdate(
        instance,
        (await qualify([counter, extra, strictExtra], ["strict-extra.ts"], [read, copy])).execution,
      ),
    ).toMatchObject({
      ok: false,
      reason: "roster-changed",
      detail: expect.stringContaining("installed host value of extra.ts#read changed"),
    });
    values.set(read, () => 5);

    // Removing the modules drops their rows and keeps the counter.
    const shrunk = await qualify([counter], [], []);
    applied(shrunk).commit();
    expect(instance.invoke("counter.ts#bump", [], frame).value).toBe(3);
    expect(() => instance.invoke("extra.ts#extraRun", [], frame)).toThrow(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
    instance.dispose();
  });
  it("initializes optional chains in a client module, short-circuiting a nullish base", async () => {
    const g = await graph(
      [
        {
          path: "app.ts",
          source: `let calls = 0;
function make() { calls += 1; return 2; }
const initialized = ({ value: 1 })?.value;
const missing = null;
const skipped = missing?.value(make());
const called = make?.();
export function read() { return [initialized, skipped, called, calls]; }`,
        },
      ],
      "client",
    );
    const hostRegistry = createSharedHostBindingRegistry([]);
    const result = qualifyShared(g, profile(g.paths, [], "client"), hostRegistry);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { instance, frame } = activate(result.execution, hostRegistry);
    expect(instance.invoke("app.ts#read", [], frame).value).toEqual([1, undefined, 2, 1]);
    instance.dispose();
  });
  it("keeps an optional read of a host value ambient, so its methods remain callable", async () => {
    const g = await graph(
      [
        {
          path: "app.ts",
          source: `const api = globalThis?.JSON;
const initialized = api.stringify(1);
export function read() { return initialized; }`,
        },
      ],
      "client",
    );
    const result = qualifyShared(
      g,
      profile(g.paths, [], "client"),
      createSharedHostBindingRegistry([]),
    );
    expect(result.ok, JSON.stringify(result.ok ? [] : result.diagnostics)).toBe(true);
  });
  describe("authored callables handed to host calls during module initialization", () => {
    // The host may call such a callable at any later host call, any number of times; `choose()`
    // then runs and changes `calls`. Each case reassigns `fn` only inside such a callable (or the
    // renderer assigns it). `probe()` is refused whenever the analysis sees that it runs: it
    // calls a value that is not callable.
    const SETUP =
      "let calls = 0;\nfunction choose() { calls += 1; }\nfunction probe() { const none = null; none(); }\nlet fn = null;";
    async function initialize(body: string) {
      const g = await graph(
        [
          {
            path: "app.tsx",
            source: `${SETUP}\n${body}\nexport function read() { return calls; }`,
          },
        ],
        "client",
      );
      const hostRegistry = createSharedHostBindingRegistry([]);
      return {
        result: qualifyShared(g, profile(g.paths, [], "client"), hostRegistry),
        hostRegistry,
      };
    }
    it.each([
      {
        label: "a direct callback (optional call)",
        body: "Array.from([1], () => { fn = choose; });\nfn?.();",
      },
      {
        label: "a direct callback (guarded call)",
        body: "Array.from([1], () => { fn = choose; });\nfn && fn();",
      },
      {
        label: "a named function expression",
        body: "Array.from([1], function install() { fn = choose; });\nfn?.();",
      },
      {
        label: "a function the callback calls",
        body: "function install() { fn = choose; }\nArray.from([1], () => install());\nfn?.();",
      },
      {
        label: "a callable inside an object the host receives",
        body: "const handlers = { install: () => { fn = choose; } };\nObject.values(handlers).forEach((run) => run());\nfn?.();",
      },
      {
        label: "a callback the host keeps and calls later",
        body: `let enabled = false;
const registry = new Map();
registry.set("install", () => { if (enabled) fn = choose; });
enabled = true;
registry.get("install")();
fn?.();`,
      },
      {
        label: "a kept callback, over a later plain write",
        body: `const registry = new Map();
registry.set("install", () => { fn = choose; });
fn = null;
registry.get("install")();
fn?.();`,
      },
      {
        label: "a callable assigned after the callback that calls it escaped",
        body: `let step = () => 0;
const registry = new Map();
registry.set("run", () => step());
step = () => { fn = choose; };
registry.get("run")();
fn?.();`,
      },
      {
        label: "a callable a component tag hands to the renderer",
        body: "function Install() { fn = choose; return null; }\nconst view = <Install />;\nfn?.();",
      },
      // The renderer assigns the element to a `ref` binding, so `probe()` runs.
      {
        label: "an intrinsic element's ref",
        body: "let input = null;\nconst view = <input ref={input} />;\nif (input) probe();",
      },
      {
        label: "a ref inside a rendered component",
        body: "let input = null;\nfunction App() { return <input ref={input} />; }\nconst view = <App />;\nif (input) probe();",
      },
      // A component decides what its `ref` receives.
      {
        label: "a component's ref",
        body: "function Install(props: { ref: (value: () => void) => void }) { props.ref(choose); return null; }\nconst view = <Install ref={fn} />;\nfn?.();",
      },
      // A component may keep its ref setter and call it at any later host call.
      {
        label: "a component's kept ref",
        body: `const registry = new Map();
function Install(props: { ref: (value: number) => void }) { registry.set("ref", props.ref); return null; }
let input = null;
const view = <Install ref={input} />;
input = null;
registry.get("ref")(1);
if (input) probe();`,
      },
      // A member call on a binding a host-held callable writes may run what that callable stored.
      {
        label: "a receiver a host-held callable writes",
        body: "let box = { run: () => 0 };\nArray.from([1], () => { box = { run: choose }; });\nbox.run();",
      },
      // The code after `await` runs after `init()` returns: `g()` still calls `probe`.
      {
        label: "an async continuation",
        body: "let g = probe;\nasync function init() { await 0; g = choose; }\ninit();\ng();",
      },
    ])("does not keep a stale value written by $label", async ({ body }) => {
      const { result } = await initialize(body);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics.map((row) => row.repair.params.kind)).toContain(
        "ambiguous-initializer-call",
      );
    });

    // A destructuring assignment reads its defaults in evaluation order. A leaf's key runs before
    // its default, and a nested pattern's default before the nested leaf's key: only the first
    // default hands `install` over.
    it.each([
      ["a leaf's key before its default", "[box[key()] = h] = [];", true],
      ["a nested pattern's default before its leaf's key", "[[box[key()]] = [h]] = [];", false],
    ])("reads %s", async (_label, write, handed) => {
      const { result } = await initialize(
        "function install() { fn = choose; }\nlet h = () => 0;\n" +
          'function key() { h = install; return "k"; }\nconst box = {};\n' +
          `${write}\nfn?.();`,
      );
      const kinds = result.ok ? [] : result.diagnostics.map((row) => row.repair.params.kind);
      expect(kinds).toEqual(handed ? ["ambiguous-initializer-call"] : []);
    });

    it("names the escaping callback and the binding it writes in the repair", async () => {
      const { result } = await initialize("Array.from([1], () => { fn = choose; });\nfn?.();");
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          modulePath: "app.tsx",
          repair: expect.objectContaining({
            params: expect.objectContaining({
              kind: "ambiguous-initializer-call",
              hostWrittenBinding: "fn",
              hostCallbackModulePath: "app.tsx",
              hostCallbackNodeId: expect.any(String),
            }),
          }),
        }),
      );
    });

    it.each([
      {
        label: "a computing callback",
        body: "const doubled = Array.from([1, 2], (x) => x * 2);",
        read: "doubled",
        expected: [2, 4],
      },
      {
        label: "a callback that registers into a Map",
        body: `const registry = new Map();
Array.from(["a", "b"]).forEach((name) => registry.set(name, () => name));
const names = [...registry.keys()];`,
        read: "names",
        expected: ["a", "b"],
      },
      // The callback writes `fn`, but nothing reads it during initialization.
      {
        label: "a callback writing a binding read only later",
        body: "Array.from([1], () => { fn = choose; });",
        read: "calls",
        expected: 0,
      },
      // An async call returns a host promise: its methods stay callable.
      {
        label: "a promise an async call returns",
        body: "async function load() { await 0; }\nload().then(() => choose());",
        read: "calls",
        expected: 0,
      },
    ])("admits and runs $label", async ({ body, read, expected }) => {
      const g = await graph(
        [
          {
            path: "app.tsx",
            source: `${SETUP}\n${body}\nexport function read() { return ${read}; }`,
          },
        ],
        "client",
      );
      const hostRegistry = createSharedHostBindingRegistry([]);
      const result = qualifyShared(g, profile(g.paths, [], "client"), hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const { instance, frame } = activate(result.execution, hostRegistry);
      expect(instance.invoke("app.tsx#read", [], frame).value).toEqual(expected);
      // Let continuations the initialization scheduled settle before the instance retires.
      await new Promise((resolve) => setTimeout(resolve, 0));
      instance.dispose();
    });
  });
  it("keeps shared helper state separate between host projections", async () => {
    const sources = [
      {
        path: "both.ts",
        source:
          'let count = 0; function increment() { count += 1; return count; } export function serverRun() { "use server"; return increment(); } export function clientRun() { return increment(); }',
      },
    ];
    const server = await graph(sources, "server");
    const client = await graph(sources, "client");
    for (const g of [server, client])
      expect(
        g.projections.owners
          .filter((row) => row.localName === "count")
          .map((row) => row.projection),
      ).toEqual(["client", "server"]);
    const hostRegistry = createSharedHostBindingRegistry([]);
    const serverQualified = qualifyShared(server, profile(server.paths), hostRegistry);
    const clientQualified = qualifyShared(
      client,
      profile(client.paths, [], "client"),
      hostRegistry,
    );
    if (!serverQualified.ok || !clientQualified.ok)
      throw new Error(JSON.stringify([serverQualified, clientQualified]));
    const a = activate(serverQualified.execution, hostRegistry);
    const b = activate(clientQualified.execution, hostRegistry);
    expect(a.instance.invoke("both.ts#serverRun", [], a.frame).value).toBe(1);
    expect(a.instance.invoke("both.ts#serverRun", [], a.frame).value).toBe(2);
    expect(b.instance.invoke("both.ts#clientRun", [], b.frame).value).toBe(1);
    a.instance.dispose();
    b.instance.dispose();
  });
  it("runs a top-level statement that declares nothing on the server only when server code depends on it", async () => {
    const sources = [
      {
        // Function directives. Each write below reaches a cell `serverRead` reads (`bump` only
        // through its load-time call), so the server runs it; the client runs every statement.
        // `uiLoads` only client code reads, so its write stays off the server.
        path: "mixed.ts",
        source: `import "./effects";
import { box } from "./box";
let a = 1;
a = 2;
a += 1;
a++;
function bump() { a += 1; }
bump();
const m = new Map();
m.set("a", 5);
const o = {};
Object.defineProperty(o, "v", { value: 6 });
let uiLoads = 0;
uiLoads += 1;
export function serverRead() { "use server"; return [a, m.get("a"), o.v, box.get("a")]; }
export function clientRead() { return [a, m.get("a"), o.v, uiLoads]; }`,
      },
      {
        // A module directive, imported only for its load-time effect: only the server runs it.
        path: "effects.ts",
        source: `"use server";
import { box } from "./box";
box.set("a", 9);`,
      },
      { path: "box.ts", source: "export const box = new Map();" },
      {
        path: "client.ts",
        source: `const cm = new Map();
cm.set("a", 8);
export function clientOnly() { return cm.get("a"); }`,
      },
    ];
    const server = await graph(sources, "server");
    const client = await graph(sources, "client");
    const owned = (g: Graph, projection: "client" | "server") =>
      g.projections.owners
        .filter((row) => row.projection === projection)
        .map((row) => `${row.modulePath}#${row.localName}`);
    expect(owned(server, "server")).toEqual(
      expect.arrayContaining(["mixed.ts#bump", "mixed.ts#a", "box.ts#box"]),
    );
    expect(owned(server, "server")).not.toContain("mixed.ts#uiLoads");
    expect(owned(server, "server")).not.toContain("client.ts#cm");
    const hostRegistry = createSharedHostBindingRegistry([]);
    const serverQualified = qualifyShared(server, profile(server.paths), hostRegistry);
    const clientQualified = qualifyShared(
      client,
      profile(client.paths, [], "client"),
      hostRegistry,
    );
    if (!serverQualified.ok || !clientQualified.ok)
      throw new Error(JSON.stringify([serverQualified, clientQualified]));
    const onServer = activate(serverQualified.execution, hostRegistry);
    const onClient = activate(clientQualified.execution, hostRegistry);
    expect(onServer.instance.invoke("mixed.ts#serverRead", [], onServer.frame).value).toEqual([
      5, 5, 6, 9,
    ]);
    expect(onClient.instance.invoke("mixed.ts#clientRead", [], onClient.frame).value).toEqual([
      5, 5, 6, 1,
    ]);
    expect(onClient.instance.invoke("client.ts#clientOnly", [], onClient.frame).value).toBe(8);
    onServer.instance.dispose();
    onClient.instance.dispose();
  });
  it.each([
    [
      "defineRoutes",
      `export const routes = defineRoutes([{ path: "/", component: Page, preload: () => box.get("a") }]);`,
    ],
    [
      "createRouter",
      `const routes = createRouter({ routes: [{ path: "/", component: Page, preload: () => box.get("a") }], preloadLinks: intentPreload() });`,
    ],
  ])(
    "a client %s route declaration runs nothing at load; a component called at load does",
    async (_factory, table) => {
      // `routes` is an inert route declaration: its `preload` reading the server-owned `box` does
      // not run at load, so neither it, `Page` nor `add` (a Router action, which the interpreted
      // server refuses) becomes server code, also when `nav` names it. `shown` calls
      // `Shown` at load, and `Shown` writes `box`, so the server runs both.
      const sources = [
        { path: "box.ts", source: "export const box = new Map();" },
        {
          path: "app.tsx",
          source: `import { action, createRouter, defineRoutes, intentPreload, useAction } from "@solidjs/router";
import { box } from "./box";
async function place() { "use server"; return box.get("a"); }
const add = action(place, "place");
export function Page() { const run = useAction(add); return <button onClick={() => run()}>{String(box.get("a"))}</button>; }
${table}
export function nav() { return routes.length; }
function Shown() { box.set("shown", 1); return <i />; }
const shown = Shown();
export function serverRead() { "use server"; return box.get("shown"); }`,
        },
      ];
      const server = await graph(sources, "server");
      const owned = (projection: "client" | "server") =>
        server.projections.owners
          .filter((row) => row.projection === projection)
          .map((row) => `${row.modulePath}#${row.localName}`);
      expect(owned("server")).toEqual(
        expect.arrayContaining(["box.ts#box", "app.tsx#Shown", "app.tsx#shown"]),
      );
      for (const name of ["routes", "Page", "add"])
        expect(owned("server")).not.toContain(`app.tsx#${name}`);
      expect(owned("client")).toEqual(
        expect.arrayContaining(["app.tsx#routes", "app.tsx#Page", "app.tsx#add"]),
      );
    },
  );
  it("runs top-level control flow and member writes as native JavaScript on each host", async () => {
    const sources = [
      {
        path: "control.ts",
        source: `let total = 0;
for (let i = 0; i < 3; i++) { total += i; }
let flag = 0;
if (flag === 0) { flag = 7; } else { flag = 1; }
let picked = "";
switch (total) { case 3: picked = "three"; break; default: picked = "other"; }
const o = { n: 0 };
o.n = 1;
let xs = 0;
for (const x of [1, 2]) { xs += x * 2; }
let w = 0;
while (w < 2) { w++; }
try { o.n += 1; } catch { o.n = -1; }
{ total += 10; }
const read = () => [total, flag, picked, o.n, xs, w];
export function serverRead() { "use server"; return read(); }
export function clientRead() { return read(); }`,
      },
    ];
    const native = [13, 7, "three", 2, 6, 2];
    const hostRegistry = createSharedHostBindingRegistry([]);
    const server = await graph(sources, "server");
    const client = await graph(sources, "client");
    const serverQualified = qualifyShared(server, profile(server.paths), hostRegistry);
    const clientQualified = qualifyShared(
      client,
      profile(client.paths, [], "client"),
      hostRegistry,
    );
    if (!serverQualified.ok || !clientQualified.ok)
      throw new Error(JSON.stringify([serverQualified, clientQualified]));
    const onServer = activate(serverQualified.execution, hostRegistry);
    const onClient = activate(clientQualified.execution, hostRegistry);
    expect(onServer.instance.invoke("control.ts#serverRead", [], onServer.frame).value).toEqual(
      native,
    );
    expect(onClient.instance.invoke("control.ts#clientRead", [], onClient.frame).value).toEqual(
      native,
    );
    onServer.instance.dispose();
    onClient.instance.dispose();
  });

  it("treats an exact admitted external ESM call slot as its strict grant", async () => {
    const g = await graph(
      [
        {
          path: "strict.ts",
          source:
            '"use server"; "use strict-profile"; import { nativeRead } from "./native"; export function externalRun(data: { n: number }) { return nativeRead(data); }',
        },
        {
          path: "native.ts",
          source: '"use esm"; export function nativeRead(data: { n: number }) { return data; }',
        },
      ],
      "server",
      ["native.ts"],
    );
    const hostRegistry = createSharedHostBindingRegistry([]);
    const qualified = qualifyShared(g, profile(g.paths, g.paths), hostRegistry);
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    let received: unknown;
    const { instance, frame } = activate(qualified.execution, hostRegistry, (value: unknown) => {
      received = value;
      return value;
    });
    const input = { n: 4 };
    expect(instance.invoke("strict.ts#externalRun", [input], frame).value).toEqual(input);
    expect(received).not.toBe(input);
    expect(Object.isFrozen(received)).toBe(true);
    instance.dispose();
  });
  it("retains the strict callable-handle ABI for callbacks to exact native grants", async () => {
    const g = await graph([
      {
        path: "callback.ts",
        source:
          '"use server"; "use strict-profile"; import { apply } from "native-kit"; export function callbackRun() { return apply((n: number) => n + 1); }',
      },
    ]);
    const binding = {
      slot: "callback.ts#apply",
      installedLibraryId: "native-kit@1:exact",
      specifier: "native-kit",
      exportName: "apply",
      profile: "strict" as const,
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    const hostRegistry = createSharedHostBindingRegistry([
      { binding, value: (callback: (n: number) => number) => callback(4) },
    ]);
    const qualified = qualifyShared(
      g,
      { ...profile(g.paths, g.paths), hostBindings: [binding] },
      hostRegistry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    const { instance, frame } = activate(qualified.execution, hostRegistry);
    expect(instance.invoke("callback.ts#callbackRun", [], frame).value).toBe(5);
    instance.dispose();
  });
  it("initializes exact native client Router constructors with transport references, without dispatch", async () => {
    const g = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { query, action } from "@solidjs/router"; import { load } from "./server"; const read = query(load, "read"); const write = action(load, "write"); export function run() { return read() + write(); }',
        },
        { path: "server.ts", source: 'export function load() { "use server"; return 7; }' },
      ],
      "client",
    );
    expect(g.project.files[0]!.module.children.map((row) => row.kind)).toContain(
      "RouterServerQueryDecl",
    );
    let dispatches = 0;
    const transports: Function[] = [];
    const constructor = (target: Function) => {
      transports.push(target);
      return target;
    };
    const bindings = ["query", "action"].map((exportName) => ({
      slot: `client.ts#${exportName}`,
      installedLibraryId: "native-router-exact",
      specifier: "@solidjs/router",
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    }));
    const registry = createSharedHostBindingRegistry(
      bindings.map((binding) => ({ binding, value: constructor })),
    );
    const result = qualifyShared(
      g,
      { ...profile(g.paths, [], "client"), hostBindings: bindings },
      registry,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { instance, frame } = activate(result.execution, registry, () => {
      dispatches++;
      return 7;
    });
    expect(dispatches).toBe(0);
    expect(transports).toHaveLength(2);
    // A server entry's call converts to no source text of its own.
    expect(() => String(transports[0])).toThrow(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
    expect(instance.invoke("client.ts#run", [], frame).value).toBe(14);
    expect(dispatches).toBe(2);
    instance.dispose();
    expect(() => transports[0]!()).toThrow(/retired/);
    const calling = createSharedHostBindingRegistry(
      bindings.map((binding) => ({ binding, value: (target: Function) => target() })),
    );
    const denied = qualifyShared(
      g,
      { ...profile(g.paths, [], "client"), hostBindings: bindings },
      calling,
    );
    if (!denied.ok) throw new Error(JSON.stringify(denied.diagnostics));
    expect(() =>
      activate(denied.execution, calling, () => {
        dispatches++;
        return 7;
      }),
    ).toThrow(/cross-host invocation during module initialization/);
    expect(dispatches).toBe(2);
  });
  describe("calls on authored arrays, records and instances at load", () => {
    async function qualifyClient(body: string) {
      const g = await graph(
        [
          {
            path: "client.ts",
            source: `import { load } from "./server";\n${body}\nexport function run() { return initialized; }`,
          },
          { path: "server.ts", source: 'export function load() { "use server"; return 7; }' },
        ],
        "client",
      );
      const registry = createSharedHostBindingRegistry([]);
      return { result: qualifyShared(g, profile(g.paths, [], "client"), registry), registry };
    }
    it.each([
      ["a callback on an array literal", "const initialized = [1, 2].map((x) => x + 1);", [2, 3]],
      [
        "a chain on an authored array",
        "const xs = [3, 1, 2];\nconst initialized = xs.filter((x) => x > 1).map((x) => x * 2);",
        [6, 4],
      ],
      [
        "a mutator on an authored array",
        "const seen: number[] = [];\nseen.push(1);\nconst n = seen.push(2);\nconst initialized = [n, ...seen];",
        [2, 1, 2],
      ],
      ["a record's function field", "const o = { m: () => 1 };\nconst initialized = o.m();", 1],
      [
        "a class instance method",
        "class Box { n = 1; inc() { this.n += 1; return this.n; } }\nconst initialized = new Box().inc();",
        2,
      ],
      [
        "a helper's early return guard",
        'function label(x: string) { if (!x) return ""; return x.trim(); }\nconst initialized = label(String(" a "));',
        "a",
      ],
    ])("admits %s and runs it at activation", async (_label, body, expected) => {
      const { result, registry } = await qualifyClient(body);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const { instance, frame } = activate(result.execution, registry, () => 7);
      expect(instance.invoke("client.ts#run", [], frame).value).toEqual(expected);
      instance.dispose();
    });
    it("still refuses a load-time call of a server binding, and a held one refuses KST_INTERPRETER_EVALUATION_INVALID at activation", async () => {
      const direct = await qualifyClient("const initialized = load();");
      expect(direct.result.ok).toBe(false);
      if (!direct.result.ok)
        expect(direct.result.diagnostics).toContainEqual(
          expect.objectContaining({ reason: "unsupported-external-binding", localName: "load" }),
        );
      // A record field holding the server binding is a host call the analysis does not follow.
      const held = await qualifyClient("const o = { s: load };\nconst initialized = o.s();");
      if (!held.result.ok) throw new Error(JSON.stringify(held.result.diagnostics));
      const execution = held.result.execution;
      expect(() => activate(execution, held.registry, () => 7)).toThrow(
        expect.objectContaining({
          code: "KST_INTERPRETER_EVALUATION_INVALID",
          message: expect.stringMatching(/cross-host invocation during module initialization/),
        }),
      );
    });
  });
  it("binds a client query's exact withLiveRefresh row and keeps other wrapper provenance refused", async () => {
    const server = {
      path: "server.ts",
      source: 'export function load() { "use server"; return 7; }',
    };
    const live = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { query } from "@solidjs/router"; import { withLiveRefresh as live } from "karst/reactive-data"; import { load } from "./server"; const read = live(query(load, "read"), { pollIntervalMs: 500 }); export function run() { return read(); }',
        },
        server,
      ],
      "client",
    );
    expect(
      live.project.files[0]!.module.children.find((row) => row.kind === "RouterServerQueryDecl")!
        .atoms,
    ).toEqual(["read", "live-refresh", "live"]);
    const row = (specifier: string, exportName: string, local = exportName) => ({
      slot: `client.ts#${local}`,
      installedLibraryId: `${specifier}-exact`,
      specifier,
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    });
    const bindings = [
      row("@solidjs/router", "query"),
      row("karst/reactive-data", "withLiveRefresh", "live"),
    ];
    const wrapped: unknown[] = [];
    const built: unknown[] = [];
    const inner = (target: Function) => {
      const query = () => target();
      built.push(query);
      return query;
    };
    const wrapper = (query: () => unknown, options: unknown) => {
      wrapped.push(query, options);
      return Object.assign(() => query(), { wrapped: true });
    };
    const registry = createSharedHostBindingRegistry([
      { binding: bindings[0]!, value: inner },
      { binding: bindings[1]!, value: wrapper },
    ]);
    const result = qualifyShared(
      live,
      { ...profile(live.paths, [], "client"), hostBindings: bindings },
      registry,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { instance, frame } = activate(result.execution, registry, () => 7);
    // The wrapper receives the inner query and its inert options; the declaration's cell is the wrapped value.
    expect(built).toHaveLength(1);
    expect(wrapped).toHaveLength(2);
    expect(wrapped[0]).toBe(built[0]);
    expect(wrapped[1]).toEqual({ pollIntervalMs: 500 });
    expect(instance.invoke("client.ts#run", [], frame).value).toBe(7);
    instance.dispose();
    // Without its exact host row the wrapper import does not qualify.
    const unbound = qualifyShared(
      live,
      { ...profile(live.paths, [], "client"), hostBindings: [bindings[0]!] },
      createSharedHostBindingRegistry([{ binding: bindings[0]!, value: inner }]),
    );
    expect(unbound).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "unsupported-external-binding", localName: "live" }),
      ]),
    });
    // A local alias of the wrapper is not the exact import row: the declaration keeps its refusal.
    const aliased = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load } from "./server"; const live = withLiveRefresh; const read = live(query(load, "read")); export function run() { return read(); }',
        },
        server,
      ],
      "client",
    );
    const aliasDecl = aliased.project.files[0]!.module.children.find(
      (row) => row.kind === "RouterServerQueryDecl",
    )!;
    expect(aliasDecl.atoms).toEqual(["read", "live-refresh", "live"]);
    const aliasRow = row("karst/reactive-data", "withLiveRefresh");
    const refused = qualifyShared(
      aliased,
      { ...profile(aliased.paths, [], "client"), hostBindings: [bindings[0]!, aliasRow] },
      createSharedHostBindingRegistry([
        { binding: bindings[0]!, value: inner },
        { binding: aliasRow, value: wrapper },
      ]),
    );
    expect(refused).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-server-form",
          localName: "read",
          repair: expect.objectContaining({
            id: "choose-supported-execution-profile",
            params: expect.objectContaining({
              nodeId: aliasDecl.id,
              replacement: "import-with-live-refresh-from-reactive-data",
            }),
          }),
        }),
      ]),
    });
    // A project module's re-binding of the wrapper is not the exact import row either.
    const barrel = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { query } from "@solidjs/router"; import { withLiveRefresh } from "./live"; import { load } from "./server"; const read = withLiveRefresh(query(load, "read")); export function run() { return read(); }',
        },
        {
          path: "live.ts",
          source:
            'import { withLiveRefresh as wrap } from "karst/reactive-data"; export const withLiveRefresh = wrap;',
        },
        server,
      ],
      "client",
    );
    const barrelDecl = barrel.project.files[0]!.module.children.find(
      (row) => row.kind === "RouterServerQueryDecl",
    )!;
    expect(barrelDecl.atoms).toEqual(["read", "live-refresh", "withLiveRefresh"]);
    const barrelRow = {
      ...row("karst/reactive-data", "withLiveRefresh", "wrap"),
      slot: "live.ts#wrap",
    };
    const barrelResult = qualifyShared(
      barrel,
      { ...profile(barrel.paths, [], "client"), hostBindings: [bindings[0]!, barrelRow] },
      createSharedHostBindingRegistry([
        { binding: bindings[0]!, value: inner },
        { binding: barrelRow, value: wrapper },
      ]),
    );
    expect(barrelResult).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-server-form",
          localName: "read",
          repair: expect.objectContaining({
            params: expect.objectContaining({
              nodeId: barrelDecl.id,
              replacement: "import-with-live-refresh-from-reactive-data",
            }),
          }),
        }),
      ]),
    });
  });
  it("binds a module-level client action's exact withOptimism row and keeps other wrapper provenance refused", async () => {
    const server = {
      path: "server.ts",
      source: 'export function load() { "use server"; return 7; }',
    };
    const optimistic = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { action } from "@solidjs/router"; import { withOptimism } from "karst/reactive-data"; import { load } from "./server"; const save = withOptimism(action(load, "save"), { updates: [{ args: (input: unknown[]) => [input.length] }] }); export function run() { return save(); }',
        },
        server,
      ],
      "client",
    );
    const row = (specifier: string, exportName: string) => ({
      slot: `client.ts#${exportName}`,
      installedLibraryId: `${specifier}-exact`,
      specifier,
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    });
    const bindings = [row("@solidjs/router", "action"), row("karst/reactive-data", "withOptimism")];
    const built: unknown[] = [];
    const wrapped: unknown[] = [];
    const inner = (target: Function) => {
      const action = () => target();
      built.push(action);
      return action;
    };
    const wrapper = (action: () => unknown, options: unknown) => {
      wrapped.push(action, options);
      return action;
    };
    const registry = createSharedHostBindingRegistry([
      { binding: bindings[0]!, value: inner },
      { binding: bindings[1]!, value: wrapper },
    ]);
    const result = qualifyShared(
      optimistic,
      { ...profile(optimistic.paths, [], "client"), hostBindings: bindings },
      registry,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    const { instance, frame } = activate(result.execution, registry, () => 7);
    // The wrapper receives the inner action and options whose callbacks the host calls; the cell is the wrapped value.
    expect(built).toHaveLength(1);
    expect(wrapped).toHaveLength(2);
    expect(wrapped[0]).toBe(built[0]);
    expect(
      (wrapped[1] as { updates: { args(input: unknown[]): unknown }[] }).updates[0]!.args([
        "a",
        "b",
      ]),
    ).toEqual([2]);
    expect(instance.invoke("client.ts#run", [], frame).value).toBe(7);
    instance.dispose();
    // Without its exact host row the wrapper import does not qualify.
    const unbound = qualifyShared(
      optimistic,
      { ...profile(optimistic.paths, [], "client"), hostBindings: [bindings[0]!] },
      createSharedHostBindingRegistry([{ binding: bindings[0]!, value: inner }]),
    );
    expect(unbound).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          reason: "unsupported-external-binding",
          localName: "withOptimism",
        }),
      ]),
    });
    // A local alias of the wrapper is not the exact import row: the declaration keeps its refusal.
    const aliased = await graph(
      [
        {
          path: "client.ts",
          source:
            'import { action } from "@solidjs/router"; import { withOptimism } from "karst/reactive-data"; import { load } from "./server"; const optimize = withOptimism; const save = optimize(action(load, "save"), { updates: [] }); export function run() { return save(); }',
        },
        server,
      ],
      "client",
    );
    const aliasDecl = aliased.project.files[0]!.module.children.find(
      (row) => row.kind === "RouterServerActionDecl",
    )!;
    const aliasRow = row("karst/reactive-data", "withOptimism");
    const refused = qualifyShared(
      aliased,
      { ...profile(aliased.paths, [], "client"), hostBindings: [bindings[0]!, aliasRow] },
      createSharedHostBindingRegistry([
        { binding: bindings[0]!, value: inner },
        { binding: aliasRow, value: wrapper },
      ]),
    );
    expect(refused).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
          reason: "unsupported-server-form",
          localName: "save",
          repair: expect.objectContaining({
            params: expect.objectContaining({
              nodeId: aliasDecl.id,
              replacement: "import-with-optimism-from-reactive-data",
            }),
          }),
        }),
      ]),
    });
  });
  it("qualifies a Router query declared directly in a component body, with its exact wrapper row", async () => {
    const server = {
      path: "server.ts",
      source: 'export function load() { "use server"; return 7; }',
    };
    const row = (specifier: string, exportName: string) => ({
      slot: `client.tsx#${exportName}`,
      installedLibraryId: `${specifier}-exact`,
      specifier,
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    });
    const bindings = [
      row("@solidjs/router", "query"),
      row("karst/reactive-data", "withLiveRefresh"),
    ];
    const registry = createSharedHostBindingRegistry(
      bindings.map((binding) => ({ binding, value: () => undefined })),
    );
    const imports =
      'import { query } from "@solidjs/router"; import { withLiveRefresh } from "karst/reactive-data"; import { load } from "./server"; ';
    const direct = await graph(
      [
        {
          path: "client.tsx",
          source: `${imports}export function Board() { const tasks = withLiveRefresh(query(load, "Board")); return <p>{tasks.key}</p>; }`,
        },
        server,
      ],
      "client",
    );
    const qualified = qualifyShared(
      direct,
      { ...profile(direct.paths, [], "client"), hostBindings: bindings },
      registry,
    );
    if (!qualified.ok) throw new Error(JSON.stringify(qualified.diagnostics));
    // The nested wrapper is a module reference: without its exact host row the import does not qualify.
    expect(
      qualifyShared(
        direct,
        { ...profile(direct.paths, [], "client"), hostBindings: [bindings[0]!] },
        createSharedHostBindingRegistry([{ binding: bindings[0]!, value: () => undefined }]),
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({
          reason: "unsupported-external-binding",
          localName: "withLiveRefresh",
        }),
      ]),
    });
    // A client-sourced query and an optimistic action in a component body keep the refusal; the
    // action's repair declares it at module scope, where an application client binds it.
    for (const [source, rows, kind, replacement] of [
      [
        'import { query } from "@solidjs/router"; export function Board() { const local = query(async (key: string) => key, "Board"); return <p>{String(local.key)}</p>; }',
        [bindings[0]!],
        "RouterClientQueryDecl",
        "top-level-use-server-function",
      ],
      [
        'import { action } from "@solidjs/router"; import { withOptimism } from "karst/reactive-data"; import { load } from "./server"; export function Board() { const save = withOptimism(action(load, "save"), {}); return <p>{String(save)}</p>; }',
        [row("@solidjs/router", "action"), row("karst/reactive-data", "withOptimism")],
        "RouterServerActionDecl",
        "declare-action-at-module-scope",
      ],
    ] as const) {
      const nested = await graph([{ path: "client.tsx", source }, server], "client");
      const statement = nested.project.files[0]!.module.children.find(
        (row) => row.kind === "ComponentDecl",
      )!;
      const declaration = statement.children[2]!.children[0]!;
      expect(declaration.kind).toBe(kind);
      expect(
        qualifyShared(
          nested,
          { ...profile(nested.paths, [], "client"), hostBindings: [...rows] },
          createSharedHostBindingRegistry(
            rows.map((binding) => ({ binding, value: () => undefined })),
          ),
        ),
      ).toMatchObject({
        ok: false,
        diagnostics: expect.arrayContaining([
          expect.objectContaining({
            code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
            reason: "unsupported-server-form",
            repair: expect.objectContaining({
              params: expect.objectContaining({ nodeId: declaration.id, replacement }),
            }),
          }),
        ]),
      });
    }
  });
  it("leaves canonical collection declarations inert in client and server projections", async () => {
    const sources = [
      {
        path: "schema.ts",
        source:
          'import { collection } from "karst/db"; export const Note = collection("note", { title: { type: "text", required: true } });',
      },
      { path: "client.ts", source: "export function value() { return 1; }" },
    ];
    for (const projection of ["client", "server"] as const) {
      const g = await graph(sources, projection);
      expect(g.projections.owners.some((row) => row.modulePath === "schema.ts")).toBe(false);
      expect(g.manifest.ownedModules.some((row) => row.modulePath === "schema.ts")).toBe(true);
      const hostRegistry = createSharedHostBindingRegistry([]);
      const result = qualifyShared(g, profile(g.paths, [], projection), hostRegistry);
      if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
      const { instance } = activate(result.execution, hostRegistry);
      instance.dispose();
    }
  });
  it("keeps direct initialization transport calls and server Router actions refused, and admits a server query's keys", async () => {
    const direct = await graph(
      [
        {
          path: "both.ts",
          source: 'export function load() { "use server"; return 7; } const initial = load();',
        },
      ],
      "client",
    );
    const registry = createSharedHostBindingRegistry([]);
    const refusal = qualifyShared(direct, profile(direct.paths, [], "client"), registry);
    expect(refusal).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "unsupported-external-binding", localName: "load" }),
      ]),
    });
    const routerRow = (exportName: "query" | "action") => ({
      slot: `server.ts#${exportName}`,
      installedLibraryId: "native-router-exact",
      specifier: "@solidjs/router",
      exportName,
      profile: "relaxed" as const,
      operation: "call" as const,
      adapter: "relaxed-live/v1" as const,
    });
    const qualifyRouter = async (exportName: "query" | "action", source: string) => {
      const server = await graph([{ path: "server.ts", source }]);
      const binding = routerRow(exportName);
      return qualifyShared(
        server,
        { ...profile(server.paths), hostBindings: [binding] },
        createSharedHostBindingRegistry([{ binding, value: () => null }]),
      );
    };
    // A server unit's module-level Router query is its key-only host value.
    expect(
      await qualifyRouter(
        "query",
        'import { query } from "@solidjs/router"; function value() { return 7; } const read = query(value, "read"); export function serverRun() { "use server"; return read.keyFor(1); }',
      ),
    ).toMatchObject({ ok: true });
    expect(
      await qualifyRouter(
        "action",
        'import { action } from "@solidjs/router"; function value() { return 7; } const run = action(value, "run"); export function serverRun() { "use server"; return run(); }',
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ reason: "unsupported-server-form" }),
      ]),
    });
  });
  it("pins all module profiles and exact host authority in canonical codec material", () => {
    const input = profile(["z.ts", "a.ts"]);
    const wire = encodeSharedNfExecutionProfile(input);
    const decoded = decodeSharedNfExecutionProfile(wire);
    expect(decoded.modules.map((row) => row.modulePath)).toEqual(["a.ts", "z.ts"]);
    expect(encodeSharedNfExecutionProfile(decoded)).toEqual(wire);
    expect(() => decodeSharedNfExecutionProfile(new Uint8Array([...wire, 0]))).toThrow(
      /trailing bytes/,
    );
    expect(() =>
      encodeSharedNfExecutionProfile({
        ...input,
        modules: [input.modules[0]!, input.modules[0]!],
      }),
    ).toThrow(/duplicate module profile/);
  });
});

/** The issuer's cold preparation, then what a host does: decode the issuer's bytes and admit the view. */
async function hosted(
  sources: readonly { path: string; source: string }[],
  selected: (paths: readonly string[]) => SharedNfExecutionProfile,
  externalModules: readonly string[] = [],
  forge: (record: NfRecordV1) => NfRecordV1 = (record) => record,
) {
  const g = await graph(sources, "server", externalModules);
  const sharedProfile = selected(g.paths);
  const cold = prepareNfRecordCold({
    project: g.project,
    manifest: g.manifest,
    options: { declarationOwnership: true, jsxTagReferences: true },
    profile: sharedProfile,
  });
  if (!cold.ok) throw new Error(JSON.stringify(cold.diagnostics));
  // `forge` makes a record the issuer refuses to mint, so the host entries are tested against it.
  const record = forge(
    decodeNfRecordV1(cold.prepared.recordBytes, { verify: "issuer" }, cold.prepared.recordParts),
  );
  const units = new Map(
    [...cold.prepared.units].map(([path, unit]) => [
      path,
      decodeNfUnitV1(unit.bytes, { verify: "issuer" }),
    ]),
  );
  const admitted = admitNfRecordView({ record, id: cold.prepared.id, units });
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
  return {
    g,
    profile: sharedProfile,
    record,
    units,
    admitted: admitted.record,
    prepared: cold.prepared,
  };
}
type Hosted = Awaited<ReturnType<typeof hosted>>;
/** Only the host entry runs. */
function hostQualify(
  h: Hosted,
  hostRegistry: SharedHostBindingRegistry,
  units: ReadonlyMap<string, DecodedNfUnitV1> = h.units,
) {
  return qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: h.admitted,
    record: h.record,
    units,
    hostRegistry,
  });
}
const refusals = (result: ReturnType<typeof hostQualify>) => (result.ok ? [] : result.diagnostics);
const kinds = (diagnostics: readonly NfDiagnostic[]) =>
  diagnostics.map((row) => [row.code, row.modulePath ?? null, row.repair.params.kind ?? null]);

describe("host qualification over received units", () => {
  const nativeSource =
    '"use server"; import { read } from "native-kit"; export function nativeRun() { return read(); }';
  const read: SharedHostBinding = {
    slot: "native.ts#read",
    installedLibraryId: "native-kit@1:exact",
    specifier: "native-kit",
    exportName: "read",
    profile: "relaxed",
    operation: "call",
    adapter: "relaxed-live/v1",
  };
  const callSources = [
    {
      path: "strict.ts",
      source:
        '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
    },
    {
      path: "helper.ts",
      source: "let count = 0; export function increment() { count += 1; return count; }",
    },
  ];
  async function grantFor(): Promise<SharedCallGrant> {
    const g = await graph(callSources);
    const targetNodeId = g.project.files
      .find((file) => file.path === "helper.ts")!
      .module.children.find((node) => declarationLocalNames(node).includes("increment"))!.id;
    return {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId,
      operation: "call",
      adapter: "strict-data/v1",
    };
  }

  it("refuses an environment row the record binds to no host library, in the unit alone", async () => {
    const h = await hosted(
      [{ path: "native.ts", source: nativeSource }],
      (paths) => ({ ...profile(paths), hostBindings: [read] }),
      [],
      (record) => ({ ...record, hostBindings: [] }),
    );
    const composed = hostQualify(
      h,
      createSharedHostBindingRegistry([{ binding: read, value: () => 1 }]),
    );
    expect(kinds(refusals(composed))).toContainEqual([
      "KST_EXECUTION_PROFILE_UNSUPPORTED",
      "native.ts",
      "host-registry",
    ]);
  });

  it("refuses a host binding whose installed library identity differs from the record's, in the unit alone", async () => {
    const h = await hosted([{ path: "native.ts", source: nativeSource }], (paths) => ({
      ...profile(paths),
      hostBindings: [read],
    }));
    const composed = hostQualify(
      h,
      createSharedHostBindingRegistry([
        { binding: { ...read, installedLibraryId: "native-kit@2:other" }, value: () => 1 },
      ]),
    );
    expect(refusals(composed)).toContainEqual(
      expect.objectContaining({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        reason: "unsupported-external-binding",
        repair: expect.objectContaining({
          params: expect.objectContaining({ binding: "native.ts#read", kind: "host-registry" }),
        }),
      }),
    );
  });

  it("refuses a record host binding no unit uses at composition", async () => {
    const unused: SharedHostBinding = { ...read, slot: "native.ts#other", exportName: "other" };
    const h = await hosted(
      [{ path: "native.ts", source: nativeSource }],
      (paths) => ({ ...profile(paths), hostBindings: [read] }),
      [],
      (record) => ({ ...record, hostBindings: [read, unused] }),
    );
    const composed = hostQualify(
      h,
      createSharedHostBindingRegistry([
        { binding: read, value: () => 1 },
        { binding: unused, value: () => 2 },
      ]),
    );
    expect(kinds(refusals(composed))).toEqual([
      ["KST_EXECUTION_PROFILE_UNSUPPORTED", null, "unused-host-binding"],
    ]);
  });

  it("refuses a strict-to-relaxed call whose grant the host does not hold", async () => {
    const grant = await grantFor();
    const h = await hosted(callSources, (paths) => ({
      ...profile(paths, ["strict.ts"]),
      callGrants: [grant],
    }));
    const composed = hostQualify(h, createSharedHostBindingRegistry([]));
    expect(kinds(refusals(composed))).toEqual([
      ["KST_EXECUTION_PROFILE_UNSUPPORTED", "strict.ts", "strict-call-grant"],
    ]);
  });

  it("refuses a strict-to-relaxed call the record grants nothing for", async () => {
    const grant = await grantFor();
    const h = await hosted(callSources, (paths) => profile(paths, ["strict.ts"]));
    const composed = hostQualify(h, createSharedHostBindingRegistry([], [grant]));
    expect(kinds(refusals(composed))).toEqual([
      ["KST_EXECUTION_PROFILE_UNSUPPORTED", "strict.ts", "strict-call-grant"],
    ]);
  });

  it("composes the issuer's execution: same execution id, instantiable, and refuses a partial or foreign unit set", async () => {
    const grant = await grantFor();
    const h = await hosted(
      [
        ...callSources,
        {
          path: "relaxed.ts",
          source:
            '"use server"; import { read } from "native-kit"; import { nativeRead } from "./native"; export function relaxedRun() { return read() + nativeRead(1); }',
        },
        {
          path: "native.ts",
          source: '"use esm"; export function nativeRead(n: number) { return n; }',
        },
      ],
      (paths) => ({
        ...profile(paths, ["strict.ts"]),
        hostBindings: [{ ...read, slot: "relaxed.ts#read" }],
        callGrants: [grant],
      }),
      ["native.ts"],
    );
    const hostRegistry = createSharedHostBindingRegistry(
      [{ binding: { ...read, slot: "relaxed.ts#read" }, value: () => 10 }],
      [grant],
    );
    const composed = hostQualify(h, hostRegistry);
    if (!composed.ok) throw new Error(JSON.stringify(composed));
    const issued = qualifyNfRecordAtIssuer({
      prepared: h.prepared,
      sourceModulePaths: h.g.paths,
      projections: h.g.projections,
    });
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    expect(composed.execution.executionId).toBe(issued.execution.executionId);
    const again = hostQualify(h, hostRegistry);
    if (!again.ok) throw new Error(JSON.stringify(again));
    expect(composed.execution.recordId).toBe(h.admitted.id);
    const { instance, frame } = activate(composed.execution, hostRegistry, (n: number) => n);
    expect(instance.invoke("relaxed.ts#relaxedRun", [], frame).value).toBe(11);
    expect(instance.invoke("strict.ts#strictRun", [], frame).value).toBe(1);
    expect(prepareSharedInstanceUpdate(instance, again.execution)).toMatchObject({ ok: true });
    instance.dispose();
    const forged = [["KST_ADMISSION_ARTIFACT_MISMATCH", null, null]];
    const [first, ...rest] = h.units;
    expect(kinds(refusals(hostQualify(h, hostRegistry, new Map(rest))))).toEqual(forged);
    const copied = new Map([[first![0], { ...first![1], node: { ...first![1].node } }], ...rest]);
    expect(kinds(refusals(hostQualify(h, hostRegistry, copied)))).toEqual(forged);
    const store = Object.freeze({}) as ReturnType<typeof createNfHostUnitStore>;
    expect(
      kinds(
        refusals(
          qualifyNfRecordForHost({
            store,
            admitted: h.admitted,
            record: h.record,
            units: h.units,
            hostRegistry,
          }),
        ),
      ),
    ).toEqual(forged);
  });
});

describe("issuer qualification before acceptance", () => {
  const read: SharedHostBinding = {
    slot: "relaxed.ts#read",
    installedLibraryId: "native-kit@1:exact",
    specifier: "native-kit",
    exportName: "read",
    profile: "relaxed",
    operation: "call",
    adapter: "relaxed-live/v1",
  };
  const callSources = [
    {
      path: "strict.ts",
      source:
        '"use server"; "use strict-profile"; import { increment } from "./helper"; export function strictRun() { return increment(); }',
    },
    {
      path: "helper.ts",
      source: "let count = 0; export function increment() { count += 1; return count; }",
    },
    {
      path: "relaxed.ts",
      source:
        '"use server"; import { read } from "native-kit"; import { nativeRead } from "./native"; export function relaxedRun() { return read() + nativeRead(1); }',
    },
    { path: "native.ts", source: '"use esm"; export function nativeRead(n: number) { return n; }' },
  ];

  it("mints the execution id a host composes from the issuer's bytes, with no host registry", async () => {
    const g = await graph(callSources.slice(0, 2));
    const targetNodeId = g.project.files
      .find((file) => file.path === "helper.ts")!
      .module.children.find((node) => declarationLocalNames(node).includes("increment"))!.id;
    const grant: SharedCallGrant = {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId,
      operation: "call",
      adapter: "strict-data/v1",
    };
    const h = await hosted(
      callSources,
      (paths) => ({ ...profile(paths, ["strict.ts"]), hostBindings: [read], callGrants: [grant] }),
      ["native.ts"],
    );
    // The issuer's view and a host's carry the same external targets: no ESM artifact digest.
    expect(h.prepared.manifest.externalPartitions.map((row) => row.target)).toEqual([
      { kind: "same-image", partitionId: "esm" },
    ]);
    const hostRegistry = createSharedHostBindingRegistry(
      [{ binding: read, value: () => 10 }],
      [grant],
    );
    const composed = hostQualify(h, hostRegistry);
    if (!composed.ok) throw new Error(JSON.stringify(composed));
    const issued = qualifyNfRecordAtIssuer({
      prepared: h.prepared,
      sourceModulePaths: h.g.paths,
      projections: h.g.projections,
    });
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    expect(issued.execution).toEqual(composed.execution);
    // A claim owner of exactly the issuer's admitted record...
    expect(qualifiedNfClaimOwnerV1(issued.execution)).toMatchObject({
      execution: issued.execution,
      executionId: composed.execution.executionId,
      view: admittedNfClaimOwnerV1(h.prepared.admitted)!.view,
    });
    expect(qualifiedNfClaimOwnerV1({ ...issued.execution })).toBeUndefined();
    // ...that no host can instantiate: only a host composition binds installed values.
    expect(() => activate(issued.execution, hostRegistry, (n: number) => n)).toThrow(
      /no retained slot/,
    );
  });

  it("raises module and record refusals by unit checks and composition", async () => {
    // `refuses`: the refusal reason the issuer must raise, or undefined for an accepted record.
    const cases: readonly {
      sources: readonly { path: string; source: string }[];
      projection?: "client" | "server";
      inlineView?: boolean;
      sourceOwner?: "project" | "program";
      refuses?: string;
    }[] = [
      {
        sources: [
          {
            path: "strict.ts",
            source:
              '"use server"; "use strict-profile"; export function run(value: number) { return (async (v: number) => { "use server"; return v; })(value); }',
          },
        ],
        sourceOwner: "program",
        refuses: "unsupported-server-form",
      },
      {
        sources: [
          {
            path: "server.ts",
            source:
              '"use server"; "use strict-profile"; export function serverValue() { return 1; }',
          },
          { path: "client.tsx", source: "export function Client() { return <b>ready</b>; }" },
        ],
        projection: "client",
      },
      {
        sources: [
          {
            path: "db.ts",
            source:
              '"use server"; "use strict-profile"; import { find } from "karst/db"; export async function list(query: { collection: string }) { return await find(query); }',
          },
        ],
        refuses: "unsupported-construct",
      },
      {
        sources: [
          {
            path: "both.ts",
            source: 'export function load() { "use server"; return 7; } const initial = load();',
          },
        ],
        projection: "client",
        refuses: "unsupported-external-binding",
      },
      {
        sources: [
          {
            path: "server.ts",
            source:
              'import { action } from "@solidjs/router"; function value() { return 7; } const run = action(value, "run"); export function serverRun() { "use server"; return run(); }',
          },
        ],
        refuses: "unsupported-server-form",
      },
      {
        sources: [
          {
            path: "schema.ts",
            source:
              'import { collection } from "karst/db"; export const Note = collection("note", { title: { type: "text", required: true } });',
          },
          { path: "client.ts", source: "export function value() { return 1; }" },
        ],
        projection: "client",
      },
    ];
    for (const row of cases) {
      const c = await prepareIssuerCase(row.sources, {
        ...(row.projection === undefined ? {} : { projection: row.projection }),
        ...(row.inlineView === undefined ? {} : { inlineView: row.inlineView }),
        ...(row.sourceOwner === undefined ? {} : { sourceOwner: row.sourceOwner }),
      });
      if (!c.ok) throw new Error(JSON.stringify(c.diagnostics));
      const label = row.sources.map((source) => source.path).join(",");
      const issuer = issuerOf(c);
      if (row.refuses === undefined) expect(issuer.ok, label).toBe(true);
      else
        expect(
          issuer.ok ? [] : issuer.diagnostics.map((diagnostic) => diagnostic.reason),
          label,
        ).toContain(row.refuses);
      const host = hostComposeOf(c);
      if (issuer.ok && host.ok)
        expect(issuer.execution.executionId, label).toBe(host.execution.executionId);
    }
  });
});

describe("the issuer mints only record tables its units follow from", () => {
  const nativeSource =
    '"use server"; import { read } from "native-kit"; export function nativeRun() { return read(); }';
  const read: SharedHostBinding = {
    slot: "native.ts#read",
    installedLibraryId: "native-kit@1:exact",
    specifier: "native-kit",
    exportName: "read",
    profile: "relaxed",
    operation: "call",
    adapter: "relaxed-live/v1",
  };
  const strictSources = [
    {
      path: "strict.ts",
      source:
        '"use server"; "use strict-profile"; import { read } from "native-kit"; import { increment } from "./helper"; export function strictRun() { return read() + increment(); }',
    },
    {
      path: "helper.ts",
      source: "let count = 0; export function increment() { count += 1; return count; }",
    },
  ];
  const strictRead: SharedHostBinding = {
    ...read,
    slot: "strict.ts#read",
    profile: "strict",
    operation: "data",
    adapter: "strict-data/v1",
  };
  async function prepare(
    sources: readonly { path: string; source: string }[],
    tables: Partial<Pick<SharedNfExecutionProfile, "hostBindings" | "callGrants">>,
    strict: readonly string[] = [],
    externalModules: readonly string[] = [],
  ) {
    const g = await graph(sources, "server", externalModules);
    return prepareNfRecordCold({
      project: g.project,
      manifest: g.manifest,
      options: { declarationOwnership: true, jsxTagReferences: true },
      profile: { ...profile(g.paths, strict), ...tables },
    });
  }
  const refusal = (result: Awaited<ReturnType<typeof prepare>>) =>
    result.ok
      ? "prepared"
      : result.diagnostics.map((row) => [
          row.code,
          row.reason,
          row.modulePath ?? null,
          row.repair.params.kind ?? null,
          row.repair.params.binding ?? null,
        ]);

  it("mints the exact tables", async () => {
    expect(
      (await prepare([{ path: "native.ts", source: nativeSource }], { hostBindings: [read] })).ok,
    ).toBe(true);
    expect((await prepare(strictSources, { hostBindings: [strictRead] }, ["strict.ts"])).ok).toBe(
      true,
    );
  });

  it("refuses an environment row with no host binding", async () => {
    expect(
      refusal(await prepare([{ path: "native.ts", source: nativeSource }], { hostBindings: [] })),
    ).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "native.ts",
        "host-binding-table",
        "native.ts#read",
      ],
    ]);
  });

  it("refuses a host binding no used environment row needs", async () => {
    const extra: SharedHostBinding = { ...read, slot: "native.ts#other", exportName: "other" };
    expect(
      refusal(
        await prepare([{ path: "native.ts", source: nativeSource }], {
          hostBindings: [read, extra],
        }),
      ),
    ).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        null,
        "host-binding-table",
        "native.ts#other",
      ],
    ]);
  });

  it("refuses two host bindings for one slot", async () => {
    expect(
      refusal(
        await prepare([{ path: "native.ts", source: nativeSource }], {
          hostBindings: [read, { ...read }],
        }),
      ),
    ).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "native.ts",
        "host-binding-table",
        "native.ts#read",
      ],
    ]);
  });

  it("refuses a host binding of the other profile than its unit's", async () => {
    // The strict unit needs a strict row: the relaxed row is extra and the strict row is missing.
    const result = refusal(
      await prepare(
        strictSources,
        {
          hostBindings: [
            { ...strictRead, profile: "relaxed", operation: "call", adapter: "relaxed-live/v1" },
          ],
        },
        ["strict.ts"],
      ),
    );
    expect(result).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        null,
        "host-binding-table",
        "strict.ts#read",
      ],
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "strict.ts",
        "host-binding-table",
        "strict.ts#read",
      ],
    ]);
  });

  it("refuses a host binding that names another specifier or export than its row", async () => {
    expect(
      refusal(
        await prepare([{ path: "native.ts", source: nativeSource }], {
          hostBindings: [{ ...read, exportName: "write" }],
        }),
      ),
    ).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "native.ts",
        "host-binding-table",
        "native.ts#read",
      ],
    ]);
  });

  it("refuses a call grant no strict-to-relaxed binding of the units holds", async () => {
    const targetNodeId = (await graph(strictSources)).project.files
      .find((file) => file.path === "helper.ts")!
      .module.children.find((node) => declarationLocalNames(node).includes("increment"))!.id;
    const grant: SharedCallGrant = {
      from: { modulePath: "strict.ts", localName: "increment" },
      to: { modulePath: "helper.ts", localName: "increment" },
      targetNodeId,
      operation: "call",
      adapter: "strict-data/v1",
    };
    expect(
      (
        await prepare(strictSources, { hostBindings: [strictRead], callGrants: [grant] }, [
          "strict.ts",
        ])
      ).ok,
    ).toBe(true);
    const relaxedRead: SharedHostBinding = {
      ...strictRead,
      profile: "relaxed",
      operation: "call",
      adapter: "relaxed-live/v1",
    };
    const grantRefusal = (row: SharedCallGrant, strict: readonly string[] = ["strict.ts"]) =>
      prepare(
        strictSources,
        { hostBindings: [strict.length === 0 ? relaxedRead : strictRead], callGrants: [row] },
        strict,
      ).then(refusal);
    const expected = [
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "strict.ts",
        "call-grant-table",
        expect.any(String),
      ],
    ];
    // No such binding in the strict module.
    expect(
      await grantRefusal({ ...grant, from: { modulePath: "strict.ts", localName: "decrement" } }),
    ).toEqual(expected);
    // The binding targets another declaration.
    expect(
      await grantRefusal({ ...grant, to: { modulePath: "helper.ts", localName: "other" } }),
    ).toEqual(expected);
    // The source module is relaxed: a relaxed-to-relaxed binding needs no grant.
    expect(await grantRefusal(grant, [])).toEqual(expected);
  });

  it("refuses a used external target whose partition has no dependency edge, among several partitions", async () => {
    const sources = [
      {
        path: "app.ts",
        source:
          '"use server"; import { one } from "./one"; import { two } from "./two"; export function run() { return one() + two(); }',
      },
      { path: "one.ts", source: "export function one() { return 1; }" },
      { path: "two.ts", source: "export function two() { return 2; }" },
    ];
    const g = await graph(sources, "server", ["one.ts", "two.ts"]);
    const second = g.manifest.externalPartitions.find((row) => row.localName === "two")!;
    const manifest: PartitionManifest = {
      ...g.manifest,
      externalPartitions: g.manifest.externalPartitions.map((row) =>
        row === second ? { ...row, target: { ...row.target, partitionId: "esm-two" } } : row,
      ),
      partitionDependencyEdges: [
        { fromPartitionId: "server", toPartitionId: "esm" },
        { fromPartitionId: "server", toPartitionId: "esm-two" },
      ],
    };
    const staged = prepareNfUnitsCold({
      project: g.project,
      manifest,
      options: { declarationOwnership: true, jsxTagReferences: true },
      profile: profile(g.paths),
    });
    if (!staged.ok) throw new Error(JSON.stringify(staged.diagnostics));
    expect(staged.units.usedExternals.map((row) => row.target.partitionId).sort()).toEqual([
      "esm",
      "esm-two",
    ]);
    // The first used partition keeps its edge; the second lost it.
    const kept = [{ fromPartitionId: "server", toPartitionId: "esm" }];
    const result = staged.units.complete({ partitionDependencyEdges: kept });
    expect(refusal(result)).toEqual([
      [
        "KST_EXECUTION_PROFILE_UNSUPPORTED",
        "unsupported-external-binding",
        "app.ts",
        "missing-dependency-edge",
        "two",
      ],
    ]);
  });
});

describe("host row identities", () => {
  // A frozen row's identity is kept with it; an unfrozen row's is computed on each read, so a
  // write to it shows.
  it("equal the identity of the row's current fields, frozen or not", () => {
    const row = {
      slot: "m.ts#read",
      installedLibraryId: "kit@1",
      specifier: "kit",
      exportName: "read",
      profile: "relaxed" as const,
      operation: "live" as const,
      adapter: "relaxed-live/v1" as const,
    };
    const frozen = Object.freeze({ ...row });
    expect(sharedHostBindingIdentity(frozen)).toBe(sharedHostBindingIdentity({ ...row }));
    const mutable = { ...row };
    const before = sharedHostBindingIdentity(mutable);
    mutable.installedLibraryId = "kit@2";
    expect(sharedHostBindingIdentity(mutable)).not.toBe(before);
    expect(sharedHostBindingIdentity(mutable)).toBe(
      sharedHostBindingIdentity(Object.freeze({ ...mutable })),
    );
    const grant = {
      from: { modulePath: "s.ts", localName: "f" },
      to: { modulePath: "r.ts", localName: "g" },
      targetNodeId: "n1",
      operation: "call" as const,
      adapter: "strict-data/v1" as const,
    };
    // A frozen grant whose ends are not frozen is not kept: a write to an end shows.
    const open = Object.freeze({ ...grant, to: { ...grant.to } });
    const first = sharedCallGrantIdentity(open);
    open.to.localName = "h";
    expect(sharedCallGrantIdentity(open)).not.toBe(first);
  });
});
