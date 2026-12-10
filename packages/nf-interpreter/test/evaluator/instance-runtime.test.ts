import { AsyncLocalStorage } from "node:async_hooks";
import { runInNewContext } from "node:vm";

import type {
  LinkedBinding,
  NfEntry,
  NfRecordView,
  NfProjectEnvelope,
  ModuleInitializationStep,
  NormNode,
  PartitionManifest,
} from "@karst/nf-core";
import { declarationLocalNames, isImportStatement, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import {
  normalizeProjectModules,
  normalizeSource,
  projectExportRowsV1,
} from "../../../nf-transform/src/index";
import { coldAdmit } from "../record/cold-link";
import {
  FuelMeter,
  HostDiagnostic,
  INTERPRETER_ABI,
  Interpreter,
  isCallableHandleDiagnostic,
  isClosure,
  isHostDiagnostic,
  isInterpretedException,
  instantiateInterpreter,
  mintCallableHandleDiagnostic,
  mintHostHandle,
  type Closure,
  type InvocationFrame,
  type InstanceEnvironment,
  type InstanceActivationContext,
} from "../../src/evaluator/index";
import { isInvocationBinding } from "../../src/evaluator/values";
import { relaxedHarness } from "./relaxed-harness";

interface ModuleFixture {
  readonly path: string;
  readonly source: string;
  readonly exports: Readonly<Record<string, string>>;
  readonly omit?: readonly string[];
}

interface ViewFixtureOptions {
  readonly bindings?: readonly LinkedBinding[];
  readonly entries?: readonly NfEntry[];
  readonly initialization?: readonly ModuleInitializationStep[];
}

function declarationName(node: NormNode): string | undefined {
  const names = declarationLocalNames(node);
  return names.length === 1 ? names[0] : undefined;
}

async function linkedView(
  fixtures: readonly ModuleFixture[],
  options: ViewFixtureOptions = {},
): Promise<NfRecordView> {
  const normalizedProject = fixtures.every((fixture) => fixture.path.endsWith(".tsx"))
    ? await normalizeProjectModules(
        fixtures.map(({ path, source }) => ({ path, source })),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      )
    : undefined;
  const roots =
    normalizedProject === undefined
      ? await Promise.all(
          fixtures.map((fixture) =>
            normalizeSource(fixture.source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          ),
        )
      : fixtures.map(
          (fixture) => normalizedProject.files.find((file) => file.path === fixture.path)!.nf,
        );
  const modules = fixtures.map((fixture, index) => {
    const omit = new Set(fixture.omit ?? []);
    // As the linker builds bodies: import statements are link rows, never evaluated.
    const body = roots[index]!.children.filter(
      (node) => !isImportStatement(node) && !omit.has(declarationName(node) ?? ""),
    );
    return {
      path: fixture.path,
      body,
      exports: Object.entries(fixture.exports).map(([exportName, localName]) => ({
        exportName,
        localName,
      })),
    };
  });
  const entries =
    options.entries ??
    fixtures.flatMap((fixture) =>
      Object.entries(fixture.exports).map(([exportName, localName]) => ({
        entryId: exportName,
        target: { modulePath: fixture.path, localName },
        callAbi: "linked-call/1" as const,
      })),
    );
  const bindings = options.bindings ?? [];
  const canonicalModules = [...modules].sort((a, b) =>
    Buffer.from(a.path).compare(Buffer.from(b.path)),
  );
  const initialization = options.initialization ?? [
    ...canonicalModules.map((module) => ({
      kind: "allocate" as const,
      modulePath: module.path,
    })),
    ...canonicalModules.flatMap((module) =>
      module.body.flatMap((node) => {
        return node.kind === "FuncDecl"
          ? declarationLocalNames(node).map((localName) => ({
              kind: "hoist" as const,
              modulePath: module.path,
              localName,
            }))
          : [];
      }),
    ),
    ...bindings.map((binding) => ({ kind: "alias" as const, binding })),
    ...canonicalModules.map((module) => ({
      kind: "evaluate" as const,
      modulePath: module.path,
    })),
  ];

  return {
    abi: "nf-application/2",
    linkerAbi: "nf-linker/2",
    project: {
      files: fixtures.map((fixture, index) => ({
        path: fixture.path,
        module: roots[index]!,
        imports: normalizedProject?.files.find((file) => file.path === fixture.path)?.imports ?? [],
      })),
      exports: fixtures.flatMap((fixture) =>
        Object.keys(fixture.exports).map((name) => ({ name, modulePath: fixture.path })),
      ),
    },
    partition: {
      partitionId: "nf-test",
      projection: "server",
      ownedModules: modules.map((module) => ({
        modulePath: module.path,
        moduleId: roots[fixtures.findIndex((fixture) => fixture.path === module.path)]!.id,
      })),
      owned: modules.flatMap((module) =>
        module.body.flatMap((node) => {
          return declarationLocalNames(node).map((localName) => ({
            modulePath: module.path,
            localName,
            nodeId: node.id,
            cellKind: node.kind === "FuncDecl" ? ("definition" as const) : ("state" as const),
          }));
        }),
      ),
      entries: entries.map((entry) => ({
        entryId: entry.entryId,
        modulePath: entry.target.modulePath,
        exportName: entry.target.localName,
        callAbi: entry.callAbi,
      })),
      externalPartitions: [],
      partitionDependencyEdges: [],
      environment: bindings.flatMap((binding) => {
        if (binding.kind !== "environment") return [];
        const imported = normalizedProject?.files
          .find((file) => file.path === binding.from.modulePath)
          ?.imports.find((candidate) => candidate.local === binding.from.localName);
        if (imported === undefined) return [];
        return [
          {
            localSlot: binding.slot,
            importingModulePath: binding.from.modulePath,
            localName: binding.from.localName,
            specifier: imported.specifier,
            importedName: imported.imported,
            bindingClass: binding.bindingClass,
          },
        ];
      }),
    },
    modules,
    bindings,
    initialization,
    entries,
  };
}

async function realLinkedView(
  path: string,
  source: string,
  entryName: string,
): Promise<NfRecordView> {
  const normalized = await normalizeProjectModules([{ path, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const file = normalized.files[0]!;
  const project: NfProjectEnvelope = {
    files: [{ path: file.path, module: file.nf, imports: file.imports }],
    exports: projectExportRowsV1(normalized.files),
  };
  const declarations = file.nf.children.flatMap((declaration) =>
    declarationLocalNames(declaration).map((localName) => ({ declaration, localName })),
  );
  const manifest: PartitionManifest = {
    partitionId: "nf-test",
    projection: "server",
    ownedModules: [{ modulePath: path, moduleId: file.nf.id }],
    owned: declarations.map(({ declaration, localName }) => ({
      modulePath: path,
      localName,
      nodeId: declaration.id,
      cellKind: declaration.kind === "VarDecl" ? "state" : "definition",
    })),
    entries: [
      {
        entryId: entryName,
        modulePath: path,
        exportName: entryName,
        callAbi: "linked-call/1",
      },
    ],
    externalPartitions: [],
    partitionDependencyEdges: [],
    environment: [],
  };
  const result = coldAdmit(project, manifest);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.view;
}

function activationFixture(alloc?: InstanceActivationContext["alloc"]): InstanceActivationContext {
  return { meter: new FuelMeter(1_000_000), alloc, cancelled: () => false };
}

function frameFixture(overrides: Partial<InvocationFrame> = {}): InvocationFrame {
  return {
    instanceId: "instance:test",
    requestId: "request:test",
    capabilities: {},
    meter: new FuelMeter(1_000_000),
    cancelled: () => false,
    ...overrides,
  };
}

function environmentFixture(overrides: Partial<InstanceEnvironment> = {}): InstanceEnvironment {
  return {
    resolveEnvironment(slot): never {
      throw new Error(`unexpected environment slot ${slot}`);
    },
    resolveExternal(slot): never {
      throw new Error(`unexpected external slot ${slot.exportName}`);
    },
    exposeClosure(closure) {
      return closure;
    },
    importCallable(callable) {
      return callable;
    },
    ...overrides,
  };
}

interface CallbackCarrierStore {
  readonly frame: InvocationFrame;
  active: boolean;
}

function callbackEnvironment(
  overrides: Partial<InstanceEnvironment> = {},
): InstanceEnvironment & { readonly isHandle: (value: unknown) => boolean } {
  const carrier = new AsyncLocalStorage<CallbackCarrierStore>();
  const handles = new WeakMap<Closure, (...args: unknown[]) => unknown>();
  const branded = new WeakSet<object>();
  let environment!: InstanceEnvironment;

  const exposeClosure = (closure: Closure): unknown => {
    const existing = handles.get(closure);
    if (existing !== undefined) return existing;
    const handle = (...args: unknown[]): unknown => {
      const store = carrier.getStore();
      if (store === undefined || !store.active) {
        throw { code: "KST_CALLABLE_HANDLE_INVALID", fault: "user", reason: "retired-instance" };
      }
      const result = new Interpreter().callClosureInFrame(
        closure,
        args,
        store.frame,
        (nested) => environment.exposeClosure(nested, store.frame, "receiver"),
        undefined,
        undefined,
        true,
      );
      return result.value;
    };
    Object.freeze(handle);
    handles.set(closure, handle);
    branded.add(handle);
    return handle;
  };

  environment = {
    ...environmentFixture(),
    exposeClosure,
    importCallable(callable, frame) {
      return (...args: unknown[]): unknown => {
        const store: CallbackCarrierStore = { frame, active: true };
        let result: unknown;
        try {
          result = carrier.run(store, () => Reflect.apply(callable, undefined, args));
        } catch (error) {
          store.active = false;
          throw error;
        }
        if (result instanceof Promise) {
          return result.finally(() => {
            store.active = false;
          });
        }
        store.active = false;
        return result;
      };
    },
    ...overrides,
  };
  return Object.assign(environment, {
    isHandle(value: unknown): boolean {
      return typeof value === "function" && branded.has(value);
    },
  });
}

function environmentBinding(
  modulePath: string,
  localName: string,
  slot = localName,
): LinkedBinding {
  return {
    kind: "environment",
    from: { modulePath, localName },
    slot,
    bindingClass: "capability",
  };
}

function externalBinding(modulePath: string, localName: string): LinkedBinding {
  return {
    kind: "external-export",
    from: { modulePath, localName },
    target: {
      kind: "same-image",
      partitionId: "esm-test",
    },
    targetModulePath: "esm-test.ts",
    exportName: localName,
    callAbi: "linked-call/1",
  };
}

function internalBinding(
  fromModule: string,
  fromName: string,
  toModule: string,
  toName: string,
): LinkedBinding {
  return {
    kind: "internal-cell",
    from: { modulePath: fromModule, localName: fromName },
    to: { modulePath: toModule, localName: toName },
  };
}

describe("interpreter instance module cells and initialization", () => {
  test("function declarations are available before top-level evaluation", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source:
          "const answer = helper(); function helper() { return 7; } function get() { return answer; }",
        exports: { get: "get" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("get", [], frameFixture()).value).toBe(7);
  });

  test("pure intrinsics used by initializers spend the activation meter", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "const answer = Math.max(2, 7); function get() { return answer; }",
        exports: { get: "get" },
      },
    ]);
    const activation = activationFixture();
    const instance = instantiateInterpreter(view, environmentFixture(), activation);
    expect(instance.invoke("get", [], frameFixture()).value).toBe(7);
    expect(activation.meter.used).toBeGreaterThan(0);
  });

  test("a real linked Math initializer instantiates and spends activation fuel", async () => {
    const view = await realLinkedView(
      "app.tsx",
      "const answer = Math.max(2, 7); export function get() { return answer; }",
      "get",
    );
    const activation = activationFixture();

    const instance = instantiateInterpreter(view, environmentFixture(), activation);

    expect(instance.invoke("get", [], frameFixture()).value).toBe(7);
    expect(activation.meter.used).toBeGreaterThan(0);
  });

  test("let forward reads use a catchable authored ReferenceError", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source:
          'let result = "none"; try { result = later; } catch (error) { result = error.name; } let later = 1; function get() { return result; }',
        exports: { get: "get" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("get", [], frameFixture()).value).toBe("ReferenceError");
  });

  test("const forward reads use a catchable authored ReferenceError", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source:
          'let result = "none"; try { result = later; } catch (error) { result = error.name; } const later = 1; function get() { return result; }',
        exports: { get: "get" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("get", [], frameFixture()).value).toBe("ReferenceError");
  });

  test("typeof does not bypass a resolvable module TDZ", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source:
          'let result = "none"; try { result = typeof later; } catch (error) { result = error.name; } let later = 1; function get() { return result; }',
        exports: { get: "get" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("get", [], frameFixture()).value).toBe("ReferenceError");
  });

  test("an internal import alias is read-only and throws a catchable TypeError", async () => {
    const binding = internalBinding("reader.ts", "count", "counter.ts", "count");
    const view = await linkedView(
      [
        {
          path: "counter.ts",
          source: "let count = 1; function readCount() { return count; }",
          exports: { readCount: "readCount", count: "count" },
        },
        {
          path: "reader.ts",
          source:
            'let count = 0; function overwrite() { try { count = 9; } catch (error) { return error.name; } return "none"; }',
          exports: { overwrite: "overwrite" },
          omit: ["count"],
        },
      ],
      { bindings: [binding] },
    );
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("overwrite", [], frameFixture()).value).toBe("TypeError");
    expect(instance.invoke("readCount", [], frameFixture()).value).toBe(1);
  });

  test("internal imports observe later writes to a mutable export", async () => {
    const count = internalBinding("reader.ts", "count", "counter.ts", "count");
    const bump = internalBinding("reader.ts", "bump", "counter.ts", "bump");
    const view = await linkedView(
      [
        {
          path: "counter.ts",
          source: "let count = 0; function bump() { count += 1; }",
          exports: { bump: "bump", count: "count" },
        },
        {
          path: "reader.ts",
          source: "let count = 0; function bump() {} function next() { bump(); return count; }",
          exports: { next: "next" },
          omit: ["count", "bump"],
        },
      ],
      { bindings: [count, bump] },
    );
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("next", [], frameFixture()).value).toBe(1);
    expect(instance.invoke("next", [], frameFixture()).value).toBe(2);
  });

  test("exported functions retain private lexical captures", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source:
          "const secret = 6; function helper(value: number) { return value + secret; } function entry() { return helper(1); }",
        exports: { entry: "entry" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
  });

  test("same-module linker self-bindings retain the allocated private cell", async () => {
    const helper = internalBinding("app.tsx", "privateHelper", "app.tsx", "privateHelper");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source:
            "function privateHelper(value: number) { return value + 1; } export function entry() { return privateHelper(6); }",
          exports: { entry: "entry" },
        },
      ],
      { bindings: [helper] },
    );

    expect(view.bindings).toContainEqual({
      kind: "internal-cell",
      from: { modulePath: "app.tsx", localName: "privateHelper" },
      to: { modulePath: "app.tsx", localName: "privateHelper" },
    });
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
  });

  test("direct entries resolve equal local import names by exact module path", async () => {
    const bindings = [
      environmentBinding("a.tsx", "cap", "slot:a"),
      environmentBinding("b.tsx", "cap", "slot:b"),
    ];
    const view = await linkedView(
      [
        {
          path: "a.tsx",
          source:
            'import { currentUser as cap } from "karst/auth"; export function invokeA() { return cap(); }',
          exports: { invokeA: "invokeA" },
        },
        {
          path: "b.tsx",
          source:
            'import { currentUser as cap } from "karst/auth"; export function invokeB() { return cap(); }',
          exports: { invokeB: "invokeB" },
        },
      ],
      { bindings },
    );
    const baseEnvironment = environmentFixture();
    const environment: InstanceEnvironment = {
      ...baseEnvironment,
      resolveEnvironment(slot) {
        return () => slot;
      },
    };
    const instance = instantiateInterpreter(view, environment, activationFixture());

    expect(instance.invoke("invokeA", [], frameFixture()).value).toBe("slot:a");
    expect(instance.invoke("invokeB", [], frameFixture()).value).toBe("slot:b");
  });

  test("linked pattern declarations initialize one cell per name in authored default order", async () => {
    const view = await linkedView(
      [
        {
          path: "pattern.tsx",
          source:
            "const [x = 2, y = x + 3] = [undefined, undefined]; export function sum() { return x + y; }",
          exports: { sum: "sum" },
        },
      ],
      {
        bindings: [
          internalBinding("pattern.tsx", "x", "pattern.tsx", "x"),
          internalBinding("pattern.tsx", "y", "pattern.tsx", "y"),
        ],
      },
    );
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());

    expect(instance.invoke("sum", [], frameFixture()).value).toBe(7);
  });

  test("top-level initializers run once for one instance", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "let initialized = 0; initialized += 1; function read() { return initialized; }",
        exports: { read: "read" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(instance.invoke("read", [], frameFixture()).value).toBe(1);
    expect(instance.invoke("read", [], frameFixture()).value).toBe(1);
  });

  test("independent modules initialize in the linked plan's canonical path-byte order", async () => {
    const objectUnits: number[] = [];
    const view = await linkedView([
      {
        path: "z.ts",
        source: "const zed = ({ a: 1, b: 2 }); function z() { return zed.b; }",
        exports: { z: "z" },
      },
      {
        path: "a.ts",
        source: "const aye = ({ a: 1 }); function a() { return aye.a; }",
        exports: { a: "a" },
      },
    ]);
    instantiateInterpreter(
      view,
      environmentFixture(),
      activationFixture((label, units) => {
        if (label === "object") objectUnits.push(units);
      }),
    );
    expect(objectUnits).toEqual([1, 2]);
  });

  test("instances execute effectful top-level nodes in authored body order", async () => {
    const forward = await linkedView([
      {
        path: "order.ts",
        source: 'let trace = ""; trace += "a"; trace += "b"; function read() { return trace; }',
        exports: { read: "read" },
      },
    ]);
    const body = forward.modules[0]!.body;
    const reverse: NfRecordView = {
      ...forward,
      modules: [{ ...forward.modules[0]!, body: [body[0]!, body[2]!, body[1]!, body[3]!] }],
    };

    for (const [view, expected] of [
      [forward, "ab"],
      [reverse, "ba"],
    ] as const) {
      const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());
      expect(instance.invoke("read", [], frameFixture()).value).toBe(expected);
    }
  });

  test("a failed initializer discards its candidate without retiring a prior instance", async () => {
    const good = await linkedView([
      {
        path: "good.ts",
        source: "function value() { return 3; }",
        exports: { value: "value" },
      },
    ]);
    const current = instantiateInterpreter(good, environmentFixture(), activationFixture());
    const bad = await linkedView([
      {
        path: "bad.ts",
        source: "let first = second; let second = 2; function value() { return first; }",
        exports: { value: "value" },
      },
    ]);
    expect(() =>
      instantiateInterpreter(bad, environmentFixture(), activationFixture()),
    ).toThrowError(expect.objectContaining({ code: "KST_UNCAUGHT_THROW" }));
    expect(current.invoke("value", [], frameFixture()).value).toBe(3);
  });

  test("two instances of one record never share mutable module state", async () => {
    const view = await linkedView([
      {
        path: "counter.ts",
        source: "let count = 0; function next() { count += 1; return count; }",
        exports: { next: "next" },
      },
    ]);
    const first = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(first.invoke("next", [], frameFixture()).value).toBe(1);
    expect(first.invoke("next", [], frameFixture()).value).toBe(2);

    const second = instantiateInterpreter(view, environmentFixture(), activationFixture());
    expect(second.invoke("next", [], frameFixture()).value).toBe(1);
  });
});

describe("linked invocation frame inheritance", () => {
  test("the linked runtime exposes the interpreter ABI consumed by candidate activation", () => {
    expect(INTERPRETER_ABI).toBe("interpreter/1");
  });

  test("callable re-entry uses the owning interpreter with the exact external-callback frame", async () => {
    const observe = environmentBinding("app.tsx", "observe", "slot:observe");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as observe } from "karst/auth";
        export function entry() {
          return (payload: { nested: () => string }) =>
            observe(payload.nested());
        }
      `,
          exports: { entry: "entry" },
        },
      ],
      { bindings: [observe] },
    );
    let callable: Closure | undefined;
    const seen: InvocationFrame[] = [];
    const environment = environmentFixture({
      resolveEnvironment(slot, activeFrame) {
        expect(slot).toBe("slot:observe");
        return (value: string): string => {
          seen.push(activeFrame);
          return `${activeFrame.requestId}:${activeFrame.nowMs}:${value}`;
        };
      },
      exposeClosure(closure) {
        callable = closure;
        return "callable-handle";
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const frame = frameFixture({
      requestId: "request:callable",
      nowMs: 8123,
      meter: new FuelMeter(1_000_000, true),
    });

    expect(instance.invoke("entry", [], frame).value).toBe("callable-handle");
    expect(callable).toBeDefined();
    const hostFrame = frameFixture({
      requestId: "request:host",
      nowMs: 7001,
      meter: new FuelMeter(1_000_000, true),
    });
    const hostResult = instance.invokeCallable(
      callable!,
      [{ nested: () => "host-data" }],
      hostFrame,
      "host",
    );
    expect(hostResult.value).toBe("request:host:7001:host-data");
    expect(hostResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
    expect(hostResult.trace?.filter(([label]) => label === "Call")).toHaveLength(1);

    const result = instance.invokeCallable(
      callable!,
      [{ nested: () => "external-authority" }],
      frame,
      "external-callback",
    );

    expect(result.value).toBe("request:callable:8123:external-authority");
    expect(seen).toEqual([hostFrame, frame]);
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
    expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(0);

    instance.dispose();
    expect(() => instance.invokeCallable(callable!, [], frame, "host")).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
  });

  test.each(["forged-handle", "foreign-instance", "retired-instance"] as const)(
    "callable-handle diagnostics mint the closed %s outcome",
    (reason) => {
      const diagnostic = mintCallableHandleDiagnostic(reason);

      expect(diagnostic).toMatchObject({
        code: "KST_CALLABLE_HANDLE_INVALID",
        fault: "user",
        reason,
        repair: { id: "reacquire-callable", params: { reason } },
      });
      expect(Object.keys(diagnostic.repair.params)).toEqual(["reason"]);
      expect(isCallableHandleDiagnostic(diagnostic)).toBe(true);
      expect(isHostDiagnostic(diagnostic)).toBe(false);
      expect(isInterpretedException(diagnostic)).toBe(false);
      expect(isCallableHandleDiagnostic(Object.create(diagnostic))).toBe(false);
      expect(isCallableHandleDiagnostic(new Proxy({}, { get: () => diagnostic }))).toBe(false);
    },
  );

  test("callable-handle diagnostic mint refuses reasons outside the closed roster", () => {
    expect(() => mintCallableHandleDiagnostic("unknown" as "forged-handle")).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
  });

  test("an interpreter-minted callable-handle diagnostic crosses ESM unchanged and bypasses authored catch", async () => {
    const external = externalBinding("app.ts", "external");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function entry() {
          try { external(); return "missed"; }
          catch (error) { return "caught"; }
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [external] },
    );
    const diagnostic = mintCallableHandleDiagnostic("retired-instance");
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): never => {
            throw diagnostic;
          };
        },
      }),
      activationFixture(),
    );

    expect(() => instance.invoke("entry", [], frameFixture())).toThrow(diagnostic);
  });

  test("a structural callable-handle lookalike remains authored-catchable", async () => {
    const external = externalBinding("app.ts", "external");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function entry() {
          try { external(); return "missed"; }
          catch (error) { return error.code + ":" + error.reason; }
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [external] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): never => {
            throw {
              code: "KST_CALLABLE_HANDLE_INVALID",
              fault: "user",
              reason: "retired-instance",
              repair: {
                id: "reacquire-callable",
                params: { reason: "retired-instance" },
              },
            };
          };
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(
      "KST_CALLABLE_HANDLE_INVALID:retired-instance",
    );
  });

  test("a legal __proto__ symbolic binding remains exact and capability-priced", async () => {
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source:
            'import { currentUser as __proto__ } from "karst/auth"; export function entry() { return __proto__(); }',
          exports: { entry: "entry" },
        },
      ],
      {
        bindings: [environmentBinding("app.tsx", "__proto__", "slot:proto")],
      },
    );
    const exact = (): string => "exact";
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => exact }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });

    const result = instance.invoke("entry", [], frame);

    expect(result.value).toBe("exact");
    expect(result.trace).toContainEqual(["cap-call", 25]);
  });

  test("an inherited setter cannot substitute a linked symbolic capability", async () => {
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source:
            'import { currentUser as cap } from "karst/auth"; export function entry() { return cap(); }',
          exports: { entry: "entry" },
        },
      ],
      {
        bindings: [environmentBinding("app.tsx", "cap", "slot:cap")],
      },
    );
    const exact = (): string => "exact";
    const substituted = (): string => "substituted";
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => exact }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
    const prior = Object.getOwnPropertyDescriptor(Object.prototype, "cap");
    let setterCalls = 0;

    Object.defineProperty(Object.prototype, "cap", {
      configurable: true,
      set(this: object) {
        setterCalls += 1;
        Object.defineProperty(this, "cap", {
          configurable: true,
          enumerable: true,
          value: substituted,
          writable: true,
        });
      },
    });
    try {
      const result = instance.invoke("entry", [], frame);

      expect(result.value).toBe("exact");
      expect(result.trace).toContainEqual(["cap-call", 25]);
      expect(setterCalls).toBe(0);
    } finally {
      if (prior === undefined) delete (Object.prototype as Record<string, unknown>).cap;
      else Object.defineProperty(Object.prototype, "cap", prior);
    }
  });

  test("a throwing invocation cancellation check is recoded at the public seam", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "function entry() { return 7; }",
        exports: { entry: "entry" },
      },
    ]);
    const instance = instantiateInterpreter(view, environmentFixture(), activationFixture());

    expect(() =>
      instance.invoke(
        "entry",
        [],
        frameFixture({
          cancelled() {
            throw new Error("cancel-boom");
          },
        }),
      ),
    ).toThrowError(expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }));
  });

  test("a synchronous returned closure exposure failure is coded at the public seam", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "function entry() { return () => 7; }",
        exports: { entry: "entry" },
      },
    ]);
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        exposeClosure(): never {
          throw new Error("expose-return-sync");
        },
      }),
      activationFixture(),
    );

    expect(() => instance.invoke("entry", [], frameFixture())).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
  });

  test("an external Promise settlement is not a second returned-closure exposure seam", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source:
            "function external(callback: () => number) {} function entry() { return external(() => 7); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let exposureCount = 0;
    let exposedClosure: Closure | undefined;
    let originalPromise: Promise<Closure> | undefined;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (callback: Closure): Promise<Closure> => {
            originalPromise = Promise.resolve(callback);
            return originalPromise;
          };
        },
        exposeClosure(closure): Closure {
          exposureCount += 1;
          exposedClosure = closure;
          return closure;
        },
      }),
      activationFixture(),
    );

    const invocation = instance.invoke("entry", [], frameFixture());
    expect(invocation).not.toBeInstanceOf(Promise);
    expect(invocation.value).toBe(originalPromise);
    await expect(originalPromise).resolves.toBe(exposedClosure);
    expect(exposureCount).toBe(1);
  });

  test("a hostile returned closure handle crosses by exact identity without inspection", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "function entry() { return () => 7; }",
        exports: { entry: "entry" },
      },
    ]);
    let trapCount = 0;
    const hostileHandle = new Proxy(() => 7, {
      get(): never {
        trapCount += 1;
        throw new Error("returned-handle-get");
      },
      getPrototypeOf(): never {
        trapCount += 1;
        throw new Error("returned-handle-prototype");
      },
      ownKeys(): never {
        trapCount += 1;
        throw new Error("returned-handle-keys");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ exposeClosure: () => hostileHandle }),
      activationFixture(),
    );

    const result = instance.invoke("entry", [], frameFixture());
    expect(result.value).toBe(hostileHandle);
    expect(trapCount).toBe(0);
  });

  test("linked results recursively expose nested closures with stable graph identity", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: `
        function entry() {
          const callback = () => 7;
          const shared = { callback: callback };
          const result = { first: shared, second: shared, nested: [callback], self: null };
          result.self = result;
          return result;
        }
      `,
        exports: { entry: "entry" },
      },
    ]);
    const handles = new WeakMap<Closure, (...args: unknown[]) => unknown>();
    const environment = environmentFixture({
      exposeClosure(closure) {
        const existing = handles.get(closure);
        if (existing !== undefined) return existing;
        const handle = (): number => 7;
        handles.set(closure, handle);
        return handle;
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());

    const result = instance.invoke("entry", [], frameFixture()).value as {
      first: { callback: () => number };
      second: { callback: () => number };
      nested: Array<() => number>;
      self: unknown;
    };

    expect(result.self).toBe(result);
    expect(result.first).toBe(result.second);
    expect(result.first.callback).toBe(result.nested[0]);
    expect(isClosure(result.first.callback)).toBe(false);
    expect(result.first.callback()).toBe(7);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.first)).toBe(true);
    expect(Object.isFrozen(result.nested)).toBe(true);
  });

  test("linked results resolve direct and nested symbols against the exact current frame", async () => {
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as current } from "karst/auth";
        export function direct() { return current; }
        export function nested() { return { first: current, second: [current] }; }
      `,
          exports: { direct: "direct", nested: "nested" },
        },
      ],
      { bindings: [environmentBinding("app.tsx", "current", "slot:current")] },
    );
    const resolved: InvocationFrame[] = [];
    let ordinal = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          ordinal += 1;
          const value = ordinal;
          return (): number => value;
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ requestId: "request:result" });

    const direct = instance.invoke("direct", [], frame).value;
    const nested = instance.invoke("nested", [], frame).value as {
      first: () => number;
      second: Array<() => number>;
    };

    expect(isInvocationBinding(direct)).toBe(false);
    expect((direct as () => number)()).toBe(1);
    expect([nested.first(), nested.second[0]!()]).toEqual([2, 3]);
    expect(resolved).toEqual([frame, frame, frame]);
  });

  test("linked result projection refuses an accessor without invoking it", async () => {
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as hostile } from "karst/auth";
        export function entry() { return { nested: [hostile] }; }
      `,
          exports: { entry: "entry" },
        },
      ],
      { bindings: [environmentBinding("app.tsx", "hostile", "slot:hostile")] },
    );
    let getterReads = 0;
    const hostile = Object.defineProperty({}, "secret", {
      enumerable: true,
      get(): never {
        getterReads += 1;
        throw new Error("result-getter");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => hostile }),
      activationFixture(),
    );

    expect(() => instance.invoke("entry", [], frameFixture())).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
    expect(getterReads).toBe(0);
  });

  test("linked results preserve a nested same-realm Promise without inspection", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function entry() { return { pending: [external()] }; }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const originalPromise = Promise.resolve(12);
    let constructorReads = 0;
    void Object.defineProperty(originalPromise, "constructor", {
      configurable: true,
      get(): never {
        constructorReads += 1;
        throw new Error("nested-promise-constructor");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveExternal: () => () => originalPromise }),
      activationFixture(),
    );

    const result = instance.invoke("entry", [], frameFixture()).value as {
      pending: Promise<number>[];
    };
    expect(result.pending[0]).toBe(originalPromise);
    expect(constructorReads).toBe(0);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.pending)).toBe(true);
    expect(Reflect.deleteProperty(originalPromise, "constructor")).toBe(true);
    await expect(originalPromise).resolves.toBe(12);
  });

  test("linked results preserve a nested cross-realm Promise without inspection", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function entry() { return [external()]; }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const originalPromise = runInNewContext("Promise.resolve(13)") as Promise<number>;
    let constructorReads = 0;
    void Object.defineProperty(originalPromise, "constructor", {
      configurable: true,
      get(): never {
        constructorReads += 1;
        throw new Error("nested-cross-realm-promise-constructor");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveExternal: () => () => originalPromise }),
      activationFixture(),
    );

    const result = instance.invoke("entry", [], frameFixture()).value as Promise<number>[];
    expect(result[0]).toBe(originalPromise);
    expect(constructorReads).toBe(0);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Reflect.deleteProperty(originalPromise, "constructor")).toBe(true);
    await expect(originalPromise).resolves.toBe(13);
  });

  test("an authentic returned closure handle is identity-stable and disposal-aware", async () => {
    const view = await linkedView([
      {
        path: "app.ts",
        source: "const returned = () => 7; function entry() { return returned; }",
        exports: { entry: "entry" },
      },
    ]);
    const handles = new WeakMap<Closure, (...args: unknown[]) => unknown>();
    let environment!: InstanceEnvironment;
    environment = environmentFixture({
      exposeClosure(closure, activeFrame) {
        const existing = handles.get(closure);
        if (existing !== undefined) return existing;
        const handle = (...args: unknown[]): unknown => {
          const result = new Interpreter().callClosureInFrame(
            closure,
            args,
            activeFrame,
            (nested) => environment.exposeClosure(nested, activeFrame, "receiver"),
          );
          return result.value;
        };
        Object.freeze(handle);
        handles.set(closure, handle);
        return handle;
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const frame = frameFixture();

    const first = instance.invoke("entry", [], frame);
    const second = instance.invoke("entry", [], frame);
    expect(second.value).toBe(first.value);
    expect((first.value as () => unknown)()).toBe(7);

    instance.dispose();
    expect(() => (first.value as () => unknown)()).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    );
  });

  test("a same-realm external ESM Promise crosses by exact identity without authored resumption", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: "function external() {} function entry() { return external(); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const settled = Object.freeze({ answer: 7 });
    const originalPromise = Promise.resolve(settled);
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): Promise<unknown> => originalPromise;
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture();

    const invocation = instance.invoke("entry", [], frame);
    expect(invocation).not.toBeInstanceOf(Promise);
    expect(invocation.value).toBe(originalPromise);
    const usedAtReturn = frame.meter.used;
    await expect(originalPromise).resolves.toBe(settled);
    expect(frame.meter.used).toBe(usedAtReturn);
  });

  test("a same-realm external ESM Promise rejection crosses unchanged", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: "function external() {} function entry() { return external(); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const rejection = new Error("esm-reject");
    const originalPromise = Promise.reject(rejection);
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): Promise<never> => originalPromise;
        },
      }),
      activationFixture(),
    );

    const invocation = instance.invoke("entry", [], frameFixture());
    expect(invocation).not.toBeInstanceOf(Promise);
    expect(invocation.value).toBe(originalPromise);
    await expect(originalPromise).rejects.toBe(rejection);
  });

  test.each([
    ["fulfillment", "Promise.resolve({ answer: 8 })"],
    ["rejection", "Promise.reject('cross-realm-reject')"],
  ])(
    "a cross-realm external ESM Promise preserves exact identity and %s",
    async (_case, source) => {
      const view = await linkedView(
        [
          {
            path: "app.ts",
            source: "function external() {} function entry() { return external(); }",
            exports: { entry: "entry" },
            omit: ["external"],
          },
        ],
        { bindings: [externalBinding("app.ts", "external")] },
      );
      const originalPromise = runInNewContext(source) as Promise<unknown>;
      const instance = instantiateInterpreter(
        view,
        environmentFixture({
          resolveExternal() {
            return (): Promise<unknown> => originalPromise;
          },
        }),
        activationFixture(),
      );

      const invocation = instance.invoke("entry", [], frameFixture());
      expect(invocation).not.toBeInstanceOf(Promise);
      expect(invocation.value).toBe(originalPromise);
      if (_case === "fulfillment") {
        await expect(originalPromise).resolves.toMatchObject({ answer: 8 });
      } else {
        await expect(originalPromise).rejects.toBe("cross-realm-reject");
      }
    },
  );

  test.each([
    ["same-realm", (): Promise<unknown> => Promise.resolve(10)],
    [
      "cross-realm",
      (): Promise<unknown> => runInNewContext("Promise.resolve(11)") as Promise<unknown>,
    ],
  ])("%s Promise recognition observes no constructor or species state", async (_realm, create) => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: "function external() {} function entry() { return external(); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const originalPromise = create();
    let constructorReads = 0;
    void Object.defineProperty(originalPromise, "constructor", {
      configurable: true,
      get(): never {
        constructorReads += 1;
        throw new Error("promise-constructor-getter");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveExternal: () => () => originalPromise }),
      activationFixture(),
    );

    const invocation = instance.invoke("entry", [], frameFixture());
    expect(invocation.value).toBe(originalPromise);
    expect(constructorReads).toBe(0);
    expect(Reflect.deleteProperty(originalPromise, "constructor")).toBe(true);
    await expect(originalPromise).resolves.toBe(_realm === "same-realm" ? 10 : 11);
  });

  test("an ESM callback can run while the exact returned Promise is active", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source:
            "function external(callback: () => number) {} function entry() { return external(() => 7); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let settle!: (value: string) => void;
    const originalPromise = new Promise<string>((resolve) => {
      settle = resolve;
    });
    const observations: Array<readonly [number, boolean]> = [];
    let settled = false;
    let environment!: InstanceEnvironment;
    environment = environmentFixture({
      resolveExternal() {
        return (callback: () => number): Promise<string> => {
          queueMicrotask(() => {
            observations.push([callback(), settled]);
            settled = true;
            settle("done");
          });
          return originalPromise;
        };
      },
      exposeClosure(closure, activeFrame) {
        return (): unknown =>
          new Interpreter().callClosureInFrame(closure, [], activeFrame, (nested) =>
            environment.exposeClosure(nested, activeFrame, "receiver"),
          ).value;
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());

    const invocation = instance.invoke("entry", [], frameFixture());
    expect(invocation).not.toBeInstanceOf(Promise);
    expect(invocation.value).toBe(originalPromise);
    await expect(originalPromise).resolves.toBe("done");
    expect(observations).toEqual([[7, false]]);
  });

  test("an external thenable impostor is refused without reading its getter", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: "function external() {} function entry() { return external(); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let getterReads = 0;
    const thenable = Object.defineProperty({}, "then", {
      get(): never {
        getterReads += 1;
        throw new Error("then-getter");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveExternal: () => () => thenable }),
      activationFixture(),
    );

    expect(() => instance.invoke("entry", [], frameFixture())).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
    expect(getterReads).toBe(0);
  });

  test("synchronous external data and errors retain their existing crossings", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function value() { return external(); }
        function caught() {
          try { return external(); }
          catch (error) { return error.name + ":" + error.message; }
        }
      `,
          exports: { value: "value", caught: "caught" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const hostValue = { answer: 9 };
    let shouldThrow = false;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): unknown => {
            if (shouldThrow) throw new Error("sync-boom");
            return hostValue;
          };
        },
      }),
      activationFixture(),
    );

    const value = instance.invoke("value", [], frameFixture());
    expect(value.value).toEqual({ answer: 9 });
    expect(value.value).not.toBe(hostValue);
    expect(Object.isFrozen(value.value)).toBe(true);
    shouldThrow = true;
    const caught = instance.invoke("caught", [], frameFixture());
    expect(caught.value).toBe("Error:sync-boom");
  });

  test("a synchronous external ESM Error is catchable as an authored Error", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external() {}
        function caught() {
          try { return external(); }
          catch (error) { return error.name + ":" + error.message; }
        }
        function uncaught() { return external(); }
      `,
          exports: { caught: "caught", uncaught: "uncaught" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (): never => {
            throw new Error("esm-boom");
          };
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("caught", [], frameFixture()).value).toBe("Error:esm-boom");
    // Uncaught, it leaves as the external error itself: no authored `throw` raised it.
    const escaped = await Promise.resolve()
      .then(() => instance.invoke("uncaught", [], frameFixture()))
      .catch((error: unknown) => error);
    expect(escaped).toMatchObject({ message: "esm-boom" });
    expect(escaped).not.toHaveProperty("code");
  });

  test("recursive outbound conversion exposes multiply nested closures once by identity", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(payload: object) {}
        function entry() {
          const callback = () => 7;
          return external({ nested: [{ callback: callback }], duplicate: callback });
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let sawRawClosure = false;
    let seenHandle: unknown;
    const environment = callbackEnvironment({
      resolveExternal() {
        return (payload: {
          nested: Array<{ callback: () => number }>;
          duplicate: () => number;
        }): number => {
          const nested = payload.nested[0]!.callback;
          sawRawClosure = isClosure(nested) || isClosure(payload.duplicate);
          seenHandle = nested;
          expect(payload.duplicate).toBe(nested);
          return nested();
        };
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
    expect(sawRawClosure).toBe(false);
    expect(environment.isHandle(seenHandle)).toBe(true);
  });

  test("recursive outbound conversion also exposes nested closures to environment capabilities", async () => {
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as capability } from "karst/auth";
        export function entry() { return capability({ nested: [() => 7] }); }
      `,
          exports: { entry: "entry" },
        },
      ],
      { bindings: [environmentBinding("app.tsx", "capability", "slot:capability")] },
    );
    let sawRawClosure = false;
    const environment = callbackEnvironment({
      resolveEnvironment() {
        return (payload: { nested: Array<() => number> }): number => {
          const callback = payload.nested[0]!;
          sawRawClosure = isClosure(callback);
          return typeof callback === "function" ? callback() : -1;
        };
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
    expect(sawRawClosure).toBe(false);
  });

  test("recursive outbound conversion resolves a nested saved symbol in frame B", async () => {
    const bindings = [
      environmentBinding("app.tsx", "current", "slot:current"),
      externalBinding("app.tsx", "external"),
      internalBinding("app.tsx", "saved", "app.tsx", "saved"),
    ];
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as current } from "karst/auth";
        function external(payload: object) {}
        let saved = () => "unset";
        export function capture() { saved = current; return 0; }
        export function send() { return external({ nested: [saved] }); }
      `,
          exports: { capture: "capture", send: "send" },
          omit: ["external"],
        },
      ],
      { bindings },
    );
    const resolved: InvocationFrame[] = [];
    let sawRawBinding = false;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          return (): unknown => activeFrame.capabilities.value;
        },
        resolveExternal() {
          return (payload: { nested: Array<() => unknown> }): unknown => {
            const nested = payload.nested[0];
            sawRawBinding = isInvocationBinding(nested);
            return typeof nested === "function" ? nested() : "raw-binding";
          };
        },
      }),
      activationFixture(),
    );
    const first = frameFixture({
      requestId: "request:first",
      capabilities: { value: "A" },
    });
    const second = frameFixture({
      requestId: "request:second",
      capabilities: { value: "B" },
    });

    expect(instance.invoke("capture", [], first).value).toBe(0);
    expect(instance.invoke("send", [], second).value).toBe("B");
    expect(resolved).toEqual([second]);
    expect(sawRawBinding).toBe(false);
  });

  test("recursive outbound conversion resolves each duplicate symbolic edge", async () => {
    const bindings = [
      environmentBinding("app.tsx", "current", "slot:current"),
      externalBinding("app.tsx", "external"),
      internalBinding("app.tsx", "saved", "app.tsx", "saved"),
    ];
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as current } from "karst/auth";
        function external(payload: object) {}
        let saved = () => 0;
        export function capture() { saved = current; return 0; }
        export function send() { return external({ first: saved, second: saved }); }
      `,
          exports: { capture: "capture", send: "send" },
          omit: ["external"],
        },
      ],
      { bindings },
    );
    const resolved: InvocationFrame[] = [];
    let ordinal = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          ordinal += 1;
          const current = ordinal;
          return (): number => current;
        },
        resolveExternal() {
          return (payload: { first: () => number; second: () => number }): number[] => [
            payload.first(),
            payload.second(),
          ];
        },
      }),
      activationFixture(),
    );
    const first = frameFixture({ requestId: "request:first" });
    const second = frameFixture({ requestId: "request:second" });

    expect(instance.invoke("capture", [], first).value).toBe(0);
    expect(instance.invoke("send", [], second).value).toEqual([1, 2]);
    expect(resolved).toEqual([second, second]);
  });

  test("recursive outbound conversion preserves cycles and shared record identity", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(payload: object) {}
        function entry() {
          const shared = { answer: 7 };
          const payload = { self: null, first: shared, second: shared };
          payload.self = payload;
          return external(payload);
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let seen: Record<string, unknown> | undefined;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (payload: Record<string, unknown>): number => {
            seen = payload;
            return (payload.first as { answer: number }).answer;
          };
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
    expect(seen!.self).toBe(seen);
    expect(seen!.first).toBe(seen!.second);
    expect(Object.isFrozen(seen)).toBe(true);
    expect(Object.isFrozen(seen!.first)).toBe(true);
  });

  test("recursive outbound conversion refuses a nested getter without invoking it", async () => {
    const bindings = [
      environmentBinding("app.tsx", "hostValue", "slot:getter"),
      externalBinding("app.tsx", "external"),
    ];
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as hostValue } from "karst/auth";
        function external(payload: object) {}
        export function entry() { return external({ nested: [hostValue] }); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings },
    );
    let getterReads = 0;
    let externalCalls = 0;
    const hostile = Object.defineProperty({}, "secret", {
      enumerable: true,
      get() {
        getterReads += 1;
        return 7;
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment() {
          return hostile;
        },
        resolveExternal() {
          return (): void => {
            externalCalls += 1;
          };
        },
      }),
      activationFixture(),
    );

    expect(() => instance.invoke("entry", [], frameFixture())).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
    expect(getterReads).toBe(0);
    expect(externalCalls).toBe(0);
  });

  test("recursive outbound conversion preserves a nested opaque proxy callable without traps", async () => {
    const bindings = [
      environmentBinding("app.tsx", "hostCallable", "slot:proxy"),
      externalBinding("app.tsx", "external"),
    ];
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as hostCallable } from "karst/auth";
        function external(payload: object) {}
        export function entry() { return external({ nested: [hostCallable] }); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings },
    );
    let traps = 0;
    let sawRawBinding = false;
    let sawExactCallable = false;
    const callable = new Proxy((): number => 7, {
      get(): never {
        traps += 1;
        throw new Error("proxy-get");
      },
      getPrototypeOf(): never {
        traps += 1;
        throw new Error("proxy-prototype");
      },
      ownKeys(): never {
        traps += 1;
        throw new Error("proxy-keys");
      },
    });
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment() {
          return callable;
        },
        resolveExternal() {
          return (payload: { nested: unknown[] }): number => {
            const nested = payload.nested[0];
            sawRawBinding = isInvocationBinding(nested);
            sawExactCallable = nested === callable;
            return typeof nested === "function"
              ? (Reflect.apply(nested, undefined, []) as number)
              : -1;
          };
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
    expect(sawRawBinding).toBe(false);
    expect(sawExactCallable).toBe(true);
    expect(traps).toBe(0);
  });

  test("recursive outbound conversion keeps ordinary nested data recursively frozen", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(payload: object) {}
        function entry() { return external({ nested: [{ answer: 7 }] }); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let seen: { nested: Array<{ answer: number }> } | undefined;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          return (payload: { nested: Array<{ answer: number }> }): number => {
            seen = payload;
            return payload.nested[0]!.answer;
          };
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("entry", [], frameFixture()).value).toBe(7);
    expect(Object.isFrozen(seen)).toBe(true);
    expect(Object.isFrozen(seen!.nested)).toBe(true);
    expect(Object.isFrozen(seen!.nested[0])).toBe(true);
  });

  test("an external method receives one frozen receiver/argument graph", async () => {
    const external = externalBinding("app.ts", "external");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(value: object) {}
        function entry() {
          const local = { value: 1, method: external };
          const observed = local.method(local);
          return [observed, local.value];
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [external] },
    );
    let resolutions = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          resolutions += 1;
          function invokedFunction(
            this: { value: number; method: unknown },
            argument: { value: number },
          ): readonly unknown[] {
            let mutationBlocked = false;
            try {
              this.value = 9;
            } catch {
              mutationBlocked = true;
            }
            return [
              this === argument,
              this.method === invokedFunction,
              Object.isFrozen(this),
              mutationBlocked,
              this.value,
            ];
          }
          return invokedFunction;
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("entry", [], frameFixture()).value).toEqual([
      [true, true, true, true, 1],
      1,
    ]);
    expect(resolutions).toBe(1);
  });

  test("equal imported local names keep module and frame identity through nested callback re-entry", async () => {
    const bindings = [
      internalBinding("a.tsx", "helper", "a.tsx", "helper"),
      environmentBinding("a.tsx", "cap", "slot:a"),
      externalBinding("a.tsx", "reenter"),
      internalBinding("b.tsx", "helper", "b.tsx", "helper"),
      environmentBinding("b.tsx", "cap", "slot:b"),
      externalBinding("b.tsx", "reenter"),
    ];
    const view = await linkedView(
      [
        {
          path: "a.tsx",
          source: `
          import { currentUser as cap } from "karst/auth";
          function reenter(callback: () => string) {}
          function helper() { return cap(); }
          export function invokeA() {
            return reenter(() => [0].map(() => helper())[0]);
          }
        `,
          exports: { invokeA: "invokeA" },
          omit: ["reenter"],
        },
        {
          path: "b.tsx",
          source: `
          import { currentUser as cap } from "karst/auth";
          function reenter(callback: () => string) {}
          function helper() { return cap(); }
          export function invokeB() {
            return reenter(() => [0].map(() => helper())[0]);
          }
        `,
          exports: { invokeB: "invokeB" },
          omit: ["reenter"],
        },
      ],
      { bindings },
    );
    const resolved: Array<readonly [string, InvocationFrame]> = [];
    const reentered: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveEnvironment(slot, activeFrame) {
          resolved.push([slot, activeFrame]);
          return (): string => `${slot}:${activeFrame.requestId}`;
        },
        resolveExternal(_slot, activeFrame) {
          reentered.push(activeFrame);
          return (callback: () => string): string => callback();
        },
      }),
      activationFixture(),
    );
    const frameA = frameFixture({ requestId: "request:a" });
    const frameB = frameFixture({ requestId: "request:b" });

    expect(instance.invoke("invokeA", [], frameA).value).toBe("slot:a:request:a");
    expect(instance.invoke("invokeB", [], frameB).value).toBe("slot:b:request:b");
    expect(resolved).toEqual([
      ["slot:a", frameA],
      ["slot:b", frameB],
    ]);
    expect(reentered).toEqual([frameA, frameB]);
    expect(frameA.meter).not.toBe(frameB.meter);
  });

  test("an invoked entry reads an initialized pattern cell in its current frame", async () => {
    const view = await linkedView(
      [
        {
          path: "pattern.tsx",
          source: `
        import { currentUser as observe } from "karst/auth";
        const [prefix = "pattern"] = [undefined];
        export function entry() { return observe(prefix); }
      `,
          exports: { entry: "entry" },
        },
      ],
      {
        bindings: [
          internalBinding("pattern.tsx", "prefix", "pattern.tsx", "prefix"),
          environmentBinding("pattern.tsx", "observe", "slot:observe"),
        ],
      },
    );
    const seen: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          expect(slot).toBe("slot:observe");
          return (value: string): string => {
            seen.push(activeFrame);
            return `${value}:${activeFrame.requestId}`;
          };
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ requestId: "request:pattern" });

    expect(instance.invoke("entry", [], frame).value).toBe("pattern:request:pattern");
    expect(seen).toEqual([frame]);
  });

  test("one frame reaches helpers, function values, stdlib callbacks, and ESM callbacks", async () => {
    const observeBinding = environmentBinding("app.ts", "observe");
    const esmBinding = externalBinding("app.ts", "callEsm");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function observe(reading: number) {}
        function callEsm(callback: () => void) {}
        function helper() { observe(Date.now()); }
        function throughValue(callback: (reading: number) => void) { callback(Date.now()); }
        function entry() {
          helper();
          throughValue(observe);
          [1].forEach(() => observe(Date.now()));
          callEsm(() => observe(Date.now()));
        }
      `,
          exports: { entry: "entry" },
          omit: ["observe", "callEsm"],
        },
      ],
      { bindings: [observeBinding, esmBinding] },
    );
    const seen: InvocationFrame[] = [];
    const readings: number[] = [];
    const environment = callbackEnvironment({
      resolveEnvironment(_slot, activeFrame) {
        return (reading: number): void => {
          seen.push(activeFrame);
          readings.push(reading);
        };
      },
      resolveExternal() {
        return (callback: () => void): void => callback();
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const transaction = Object.freeze({ id: "tx:test" });
    const frame = frameFixture({
      requestId: "request:one",
      capabilities: { token: "cap:one" },
      nowMs: 1234,
      transaction,
    });

    instance.invoke("entry", [], frame);

    expect(seen).toEqual([frame, frame, frame, frame]);
    expect(readings).toEqual([1234, 1234, 1234, 1234]);
    for (const activeFrame of seen) {
      expect(activeFrame.requestId).toBe("request:one");
      expect(activeFrame.capabilities).toBe(frame.capabilities);
      expect(activeFrame.meter).toBe(frame.meter);
      expect(activeFrame.transaction).toBe(transaction);
    }
    expect(frame.meter.used).toBeGreaterThan(0);
  });

  test("an asynchronous ESM callback resumes the same frame and meter", async () => {
    const observeBinding = environmentBinding("app.ts", "observe");
    const scheduleBinding = externalBinding("app.ts", "schedule");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function observe(reading: number) {}
        function schedule(callback: () => void) {}
        function entry() { return schedule(() => observe(Date.now())); }
      `,
          exports: { entry: "entry" },
          omit: ["observe", "schedule"],
        },
      ],
      { bindings: [observeBinding, scheduleBinding] },
    );
    const seen: InvocationFrame[] = [];
    const environment = callbackEnvironment({
      resolveEnvironment(_slot, activeFrame) {
        return (reading: number): void => {
          expect(reading).toBe(5678);
          seen.push(activeFrame);
        };
      },
      resolveExternal() {
        return (callback: () => void): Promise<void> => Promise.resolve().then(callback);
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const frame = frameFixture({ requestId: "request:async", nowMs: 5678 });

    const invocation = instance.invoke("entry", [], frame);
    const pending = invocation.value as Promise<void>;
    const usedAtReturn = frame.meter.used;
    await pending;

    expect(seen).toEqual([frame]);
    expect(frame.meter.used).toBeGreaterThan(usedAtReturn);
  });

  test("external callback host functions are capability-priced on every re-entry", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: (host: () => string) => string) {}
        function entry() { return external((host) => host()); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let hostCalls = 0;
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: (host: () => string) => string): string[] => [
            callback(() => {
              hostCalls += 1;
              return "ambient-host-function:1";
            }),
            callback(() => {
              hostCalls += 1;
              return "ambient-host-function:2";
            }),
          ];
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });

    const result = instance.invoke("entry", [], frame);

    expect(result.value).toEqual(["ambient-host-function:1", "ambient-host-function:2"]);
    expect(hostCalls).toBe(2);
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(3);
    expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(0);
  });

  test("nested callback authority survives aliases, container extraction, and stdlib callbacks", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: (payload: { box: Array<() => string> }) => string) {}
        function entry() {
          return external((payload) => {
            const alias = payload;
            const extracted = alias.box[0];
            return [extracted].map((host) => host())[0];
          });
        }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: (payload: { box: Array<() => string> }) => string): string =>
            callback({ box: [() => "nested-host-function"] });
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });

    const result = instance.invoke("entry", [], frame);

    expect(result.value).toBe("nested-host-function");
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
  });

  test("normal callback data stays frozen without acquiring capability pricing", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: (payload: { items: string[] }) => string) {}
        function inspect(payload: { items: string[] }) {}
        function entry() {
          return external((payload) => { inspect(payload); return payload.items.join(","); });
        }
      `,
          exports: { entry: "entry" },
          omit: ["external", "inspect"],
        },
      ],
      {
        bindings: [externalBinding("app.ts", "external"), environmentBinding("app.ts", "inspect")],
      },
    );
    let frozen = false;
    let nestedFrozen = false;
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: (payload: { items: string[] }) => string): string =>
            callback({ items: ["ordinary", "data"] });
        },
        resolveEnvironment() {
          return (payload: { items: string[] }): void => {
            frozen = Object.isFrozen(payload);
            nestedFrozen = Object.isFrozen(payload.items);
          };
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });

    const result = instance.invoke("entry", [], frame);

    expect(result.value).toBe("ordinary,data");
    expect([frozen, nestedFrozen]).toEqual([true, true]);
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
  });

  test("a method supplied on a callback host object is capability-priced", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: (service: { read: () => string }) => string) {}
        function entry() { return external((service) => service.read()); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: (service: { read: () => string }) => string): string =>
            callback({ read: () => "host-method" });
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });

    const result = instance.invoke("entry", [], frame);

    expect(result.value).toBe("host-method");
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
    expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(0);
  });

  test("overlapping external callbacks re-enter B then A with distinct live frames", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: () => string) {}
        const callback = () => Date.now() + "";
        function entry() { return external(callback); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const releases = new Map<string, () => void>();
    const seenHandles: unknown[] = [];
    const environment = callbackEnvironment({
      resolveExternal(_slot, frame) {
        return (callback: () => string): Promise<string> => {
          seenHandles.push(callback);
          return new Promise<void>((resolve) => {
            releases.set(frame.requestId, resolve);
          }).then(callback);
        };
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const frameA = frameFixture({ requestId: "request:a", nowMs: 1001 });
    const frameB = frameFixture({ requestId: "request:b", nowMs: 2002 });

    const pendingA = instance.invoke("entry", [], frameA).value as Promise<string>;
    const pendingB = instance.invoke("entry", [], frameB).value as Promise<string>;
    releases.get("request:b")!();
    await expect(pendingB).resolves.toBe("2002");
    releases.get("request:a")!();
    await expect(pendingA).resolves.toBe("1001");
    expect(seenHandles).toHaveLength(2);
    expect(seenHandles[0]).toBe(seenHandles[1]);
    expect(environment.isHandle(seenHandles[0])).toBe(true);
  });

  test("a retained callback refuses after synchronous external settlement", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source:
            "function external(callback: () => number) {} function entry() { external(() => 7); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let retained!: () => number;
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: () => number): void => {
            retained = callback;
          };
        },
      }),
      activationFixture(),
    );

    instance.invoke("entry", [], frameFixture());
    expect(() => retained()).toThrow();
    try {
      retained();
    } catch (error) {
      expect(error).toMatchObject({ code: "KST_CALLABLE_HANDLE_INVALID" });
    }
  });

  test("a pending branded callback is revoked when its instance is disposed", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source:
            "function external(callback: () => number) {} function entry() { return external(() => 7); }",
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    let release!: () => void;
    const environment = callbackEnvironment({
      resolveExternal() {
        return (callback: () => number): Promise<number> =>
          new Promise<void>((resolve) => {
            release = resolve;
          }).then(callback);
      },
    });
    const instance = instantiateInterpreter(view, environment, activationFixture());
    const pending = instance.invoke("entry", [], frameFixture()).value as Promise<number>;

    instance.dispose();
    release();
    await expect(pending).rejects.toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
  });

  test("an async callback authored throw is coded without leaking InterpretedException", async () => {
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function external(callback: () => void) {}
        function entry() { return external(() => { throw new Error("callback-boom"); }); }
      `,
          exports: { entry: "entry" },
          omit: ["external"],
        },
      ],
      { bindings: [externalBinding("app.ts", "external")] },
    );
    const instance = instantiateInterpreter(
      view,
      callbackEnvironment({
        resolveExternal() {
          return (callback: () => void): Promise<void> => Promise.resolve().then(callback);
        },
      }),
      activationFixture(),
    );

    try {
      await (instance.invoke("entry", [], frameFixture()).value as Promise<void>);
      throw new Error("expected callback throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "KST_UNCAUGHT_THROW", thrown: "Error: callback-boom" });
      expect(error).not.toHaveProperty("value");
    }
  });

  test("a persistent symbolic capability resolves against the current frame", async () => {
    const currentBinding = environmentBinding("app.ts", "current");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function current() { return "placeholder"; }
        let saved = () => "unset";
        function capture() { saved = current; return saved(); }
        function read() { return saved(); }
      `,
          exports: { capture: "capture", read: "read" },
          omit: ["current"],
        },
      ],
      { bindings: [currentBinding] },
    );
    const resolved: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          return (): unknown => activeFrame.capabilities.value;
        },
      }),
      activationFixture(),
    );
    const first = frameFixture({
      requestId: "request:first",
      capabilities: { value: "first" },
    });
    const second = frameFixture({
      requestId: "request:second",
      capabilities: { value: "second" },
    });

    expect(instance.invoke("capture", [], first).value).toBe("first");
    expect(instance.invoke("read", [], second).value).toBe("second");
    expect(resolved).toEqual([first, second]);
    expect(second.meter).not.toBe(first.meter);
  });

  test("optional member access short-circuits a null environment symbol", async () => {
    const maybe = environmentBinding("app.tsx", "maybe", "slot:maybe");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as maybe } from "karst/auth";
        export function read() { return maybe?.value; }
      `,
          exports: { read: "read" },
        },
      ],
      { bindings: [maybe] },
    );
    const resolved: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          expect(slot).toBe("slot:maybe");
          resolved.push(activeFrame);
          return null;
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture();

    expect(instance.invoke("read", [], frame).value).toBeUndefined();
    expect(resolved).toEqual([frame]);
  });

  test("optional member access short-circuits a null external symbol", async () => {
    const maybe = externalBinding("app.ts", "maybe");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: "function maybe() {} function read() { return maybe?.value; }",
          exports: { read: "read" },
          omit: ["maybe"],
        },
      ],
      { bindings: [maybe] },
    );
    const resolved: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal(slot, activeFrame) {
          expect(slot.exportName).toBe("maybe");
          resolved.push(activeFrame);
          return null;
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture();

    expect(instance.invoke("read", [], frame).value).toBeUndefined();
    expect(resolved).toEqual([frame]);
  });

  test("optional computed access suppresses its key for a null environment symbol", async () => {
    const maybe = environmentBinding("app.tsx", "maybe", "slot:maybe");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as maybe } from "karst/auth";
        let evaluated = 0;
        function key() { evaluated += 1; return "value"; }
        export function read() {
          const value = maybe?.[key()];
          return [value, evaluated];
        }
      `,
          exports: { read: "read" },
        },
      ],
      { bindings: [maybe] },
    );
    let resolutions = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment() {
          resolutions += 1;
          return undefined;
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("read", [], frameFixture()).value).toEqual([undefined, 0]);
    expect(resolutions).toBe(1);
  });

  test("optional calls suppress arguments for a null external symbol", async () => {
    const maybe = externalBinding("app.ts", "maybe");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function maybe(value: number) {}
        let evaluated = 0;
        function argument() { evaluated += 1; return evaluated; }
        function read() {
          const value = maybe?.(argument());
          return [value, evaluated];
        }
      `,
          exports: { read: "read" },
          omit: ["maybe"],
        },
      ],
      { bindings: [maybe] },
    );
    let resolutions = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveExternal() {
          resolutions += 1;
          return null;
        },
      }),
      activationFixture(),
    );

    expect(instance.invoke("read", [], frameFixture()).value).toEqual([undefined, 0]);
    expect(resolutions).toBe(1);
  });

  test("an in-frame alias capture stays symbolic across sequential invocations", async () => {
    const requestCapability = environmentBinding(
      "app.tsx",
      "requestCapability",
      "slot:request-capability",
    );
    const savedSelf = internalBinding("app.tsx", "saved", "app.tsx", "saved");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as requestCapability } from "karst/auth";
        let saved = () => "unset";
        export function capture() { saved = requestCapability; return saved(); }
        export function read() { return saved(); }
      `,
          exports: { capture: "capture", read: "read" },
        },
      ],
      { bindings: [requestCapability, savedSelf] },
    );
    const resolved: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          expect(slot).toBe("slot:request-capability");
          resolved.push(activeFrame);
          return (): unknown => activeFrame.capabilities.value;
        },
      }),
      activationFixture(),
    );
    const first = frameFixture({
      requestId: "request:first",
      capabilities: { value: "first" },
    });
    const second = frameFixture({
      requestId: "request:second",
      capabilities: { value: "second" },
    });

    expect(instance.invoke("capture", [], first).value).toBe("first");
    expect(instance.invoke("read", [], second).value).toBe("second");
    expect(resolved).toEqual([first, second]);
  });

  test("a captured symbolic capability resolves on every call within one frame", async () => {
    const requestCapability = environmentBinding("app.tsx", "requestCapability", "slot:per-read");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as requestCapability } from "karst/auth";
        let saved = () => "unset";
        export function readTwice() {
          saved = requestCapability;
          return [saved === requestCapability, saved(), saved()];
        }
      `,
          exports: { readTwice: "readTwice" },
        },
      ],
      { bindings: [requestCapability] },
    );
    const resolved: InvocationFrame[] = [];
    let ordinal = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          expect(slot).toBe("slot:per-read");
          resolved.push(activeFrame);
          ordinal += 1;
          const current = ordinal;
          return (): string => `${activeFrame.requestId}:${current}`;
        },
      }),
      activationFixture(),
    );
    const frame = frameFixture({
      requestId: "request:per-read",
      meter: new FuelMeter(1_000_000, true),
    });

    expect(instance.invoke("readTwice", [], frame).value).toEqual([
      true,
      "request:per-read:1",
      "request:per-read:2",
    ]);
    expect(resolved).toEqual([frame, frame]);
    expect(frame.meter.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
  });

  test("nested ESM re-entry resolves a captured symbol from the re-entered frame", async () => {
    const requestCapability = environmentBinding("app.tsx", "requestCapability", "slot:re-entered");
    const reenter = externalBinding("app.tsx", "reenter");
    const savedSelf = internalBinding("app.tsx", "saved", "app.tsx", "saved");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as requestCapability } from "karst/auth";
        function reenter(callback: () => string) {}
        let saved = () => "unset";
        export function capture() { saved = requestCapability; return saved(); }
        export function nested() { return reenter(saved); }
      `,
          exports: { capture: "capture", nested: "nested" },
          omit: ["reenter"],
        },
      ],
      { bindings: [requestCapability, reenter, savedSelf] },
    );
    const resolved: InvocationFrame[] = [];
    const reentered: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          expect(slot).toBe("slot:re-entered");
          resolved.push(activeFrame);
          return (): unknown => activeFrame.capabilities.value;
        },
        resolveExternal(_slot, activeFrame) {
          reentered.push(activeFrame);
          return (callback: () => string): string => callback();
        },
      }),
      activationFixture(),
    );
    const first = frameFixture({
      requestId: "request:first",
      capabilities: { value: "first" },
    });
    const second = frameFixture({
      requestId: "request:second",
      capabilities: { value: "second" },
    });

    expect(instance.invoke("capture", [], first).value).toBe("first");
    expect(instance.invoke("nested", [], second).value).toBe("second");
    expect(resolved).toEqual([first, second]);
    expect(reentered).toEqual([second]);
  });

  test("a capability-returned callable keeps identity and authority across runs", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return () => "placeholder"; }
        let saved = () => "unset";
        function capture() { saved = make(); return saved; }
        function captureAndCall() { saved = make(); return saved(); }
        function read() { return saved(); }
      `,
          exports: { capture: "capture", captureAndCall: "captureAndCall", read: "read" },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    const resolved: InvocationFrame[] = [];
    const authorityCalls: InvocationFrame[] = [];
    let issued: (() => string) | undefined;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          return (): (() => string) => {
            issued = (): string => {
              authorityCalls.push(activeFrame);
              return `authority:${activeFrame.requestId}`;
            };
            return issued;
          };
        },
      }),
      activationFixture(),
    );
    const frameA = frameFixture({
      requestId: "request:A",
      meter: new FuelMeter(1_000_000, true),
    });

    const captured = instance.invoke("capture", [], frameA);
    expect(captured.value).toBe(issued);
    expect(captured.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);

    const sameRun = instance.invoke("captureAndCall", [], frameA);
    expect(sameRun.value).toBe("authority:request:A");
    expect(sameRun.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);

    const frameB = frameFixture({
      requestId: "request:B",
      meter: new FuelMeter(1_000_000, true),
    });
    const later = instance.invoke("read", [], frameB);
    expect(later.value).toBe("authority:request:A");
    expect(later.trace).toEqual([
      ["Block", 1],
      ["Return", 1],
      ["Ident", 1],
      ["cap-call", 25],
    ]);
    expect(resolved).toEqual([frameA, frameA]);
    expect(authorityCalls).toEqual([frameA, frameA]);
  });

  test("nested callable capability results keep authority when later extracted", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return {}; }
        let saved = {};
        function capture() { saved = make(); return saved; }
        function fromArray() { return saved.list[0](); }
        function fromObject() { return saved.record.call(); }
      `,
          exports: { capture: "capture", fromArray: "fromArray", fromObject: "fromObject" },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    const arrayCallable = (): string => "array:request:A";
    const objectCallable = (): string => "object:request:A";
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment() {
          return () => ({ list: [arrayCallable], record: { call: objectCallable } });
        },
      }),
      activationFixture(),
    );
    const frameA = frameFixture({
      requestId: "request:A",
      meter: new FuelMeter(1_000_000, true),
    });
    const captured = instance.invoke("capture", [], frameA);
    const stored = captured.value as {
      readonly list: readonly unknown[];
      readonly record: { readonly call: unknown };
    };
    expect(stored.list[0]).toBe(arrayCallable);
    expect(stored.record.call).toBe(objectCallable);

    const arrayFrame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
    const arrayResult = instance.invoke("fromArray", [], arrayFrame);
    expect(arrayResult.value).toBe("array:request:A");
    expect(arrayResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);

    const objectFrame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
    const objectResult = instance.invoke("fromObject", [], objectFrame);
    expect(objectResult.value).toBe("object:request:A");
    expect(objectResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
  });

  test("object and array construction retain nested callable authority across runs", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return () => "placeholder"; }
        let objectBox = {};
        let arrayBox = [];
        function capture() {
          objectBox = { call: make() };
          arrayBox = [make()];
        }
        function fromObject() { return objectBox.call(); }
        function fromArray() { return arrayBox[0](); }
      `,
          exports: { capture: "capture", fromObject: "fromObject", fromArray: "fromArray" },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    let issued = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () => {
            const sequence = ++issued;
            return (): string => `authority:${activeFrame.requestId}:${sequence}`;
          };
        },
      }),
      activationFixture(),
    );
    const capture = instance.invoke(
      "capture",
      [],
      frameFixture({ requestId: "request:A", meter: new FuelMeter(1_000_000, true) }),
    );
    expect(capture.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);

    const objectResult = instance.invoke(
      "fromObject",
      [],
      frameFixture({ requestId: "request:B", meter: new FuelMeter(1_000_000, true) }),
    );
    expect(objectResult.value).toBe("authority:request:A:1");
    expect(objectResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);

    const arrayResult = instance.invoke(
      "fromArray",
      [],
      frameFixture({ requestId: "request:C", meter: new FuelMeter(1_000_000, true) }),
    );
    expect(arrayResult.value).toBe("authority:request:A:2");
    expect(arrayResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
  });

  test("member mutation retains nested callable authority across runs", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return () => "placeholder"; }
        const objectBox = { call: () => "unset" };
        const arrayBox = [() => "unset"];
        function capture() {
          objectBox.call = make();
          arrayBox[0] = make();
        }
        function fromObject() { return objectBox.call(); }
        function fromArray() { return arrayBox[0](); }
      `,
          exports: { capture: "capture", fromObject: "fromObject", fromArray: "fromArray" },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    let issued = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () => {
            const sequence = ++issued;
            return (): string => `authority:${activeFrame.requestId}:${sequence}`;
          };
        },
      }),
      activationFixture(),
    );
    instance.invoke("capture", [], frameFixture({ requestId: "request:A" }));

    const objectResult = instance.invoke(
      "fromObject",
      [],
      frameFixture({ requestId: "request:B", meter: new FuelMeter(1_000_000, true) }),
    );
    expect(objectResult.value).toBe("authority:request:A:1");
    expect(objectResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);

    const arrayResult = instance.invoke(
      "fromArray",
      [],
      frameFixture({ requestId: "request:C", meter: new FuelMeter(1_000_000, true) }),
    );
    expect(arrayResult.value).toBe("authority:request:A:2");
    expect(arrayResult.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
  });

  test("spread and destructuring retain callable authority on copied storage edges", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return () => "placeholder"; }
        let objectSpread = {};
        let arraySpread = [];
        let objectBound = () => "unset";
        let arrayBound = () => "unset";
        function capture() {
          const objectSource = { call: make() };
          const arraySource = [make()];
          objectSpread = { ...objectSource };
          arraySpread = [...arraySource];
          const { call } = objectSource;
          const [first] = arraySource;
          objectBound = call;
          arrayBound = first;
        }
        function fromObjectSpread() { return objectSpread.call(); }
        function fromArraySpread() { return arraySpread[0](); }
        function fromObjectBinding() { return objectBound(); }
        function fromArrayBinding() { return arrayBound(); }
      `,
          exports: {
            capture: "capture",
            fromObjectSpread: "fromObjectSpread",
            fromArraySpread: "fromArraySpread",
            fromObjectBinding: "fromObjectBinding",
            fromArrayBinding: "fromArrayBinding",
          },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    let issued = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () => {
            const sequence = ++issued;
            return (): string => `authority:${activeFrame.requestId}:${sequence}`;
          };
        },
      }),
      activationFixture(),
    );
    instance.invoke("capture", [], frameFixture({ requestId: "request:A" }));

    const expected = [
      ["fromObjectSpread", "authority:request:A:1"],
      ["fromArraySpread", "authority:request:A:2"],
      ["fromObjectBinding", "authority:request:A:1"],
      ["fromArrayBinding", "authority:request:A:2"],
    ] as const;
    for (const [entry, value] of expected) {
      const result = instance.invoke(
        entry,
        [],
        frameFixture({ meter: new FuelMeter(1_000_000, true) }),
      );
      expect(result.value).toBe(value);
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
    }
  });

  test("retained authority follows storage edges without poisoning the same neutral identity", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return () => 0; }
        let saved = () => 0;
        const box = { call: () => 0 };
        function capture() { saved = issue(); box.call = saved; }
        function callSaved() { return saved(); }
        function callBox() { return box.call(); }
        function overwriteBox(call: () => number) { box.call = call; }
        function callPlain(call: () => number) { return call(); }
      `,
          exports: {
            capture: "capture",
            callSaved: "callSaved",
            callBox: "callBox",
            overwriteBox: "overwriteBox",
            callPlain: "callPlain",
          },
          omit: ["issue"],
        },
      ],
      { bindings: [issueBinding] },
    );
    const shared = (): number => 7;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => () => shared }),
      activationFixture(),
    );
    instance.invoke("capture", [], frameFixture());

    for (const entry of ["callSaved", "callBox"] as const) {
      const result = instance.invoke(
        entry,
        [],
        frameFixture({ meter: new FuelMeter(1_000_000, true) }),
      );
      expect(result.value).toBe(7);
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
      expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(0);
    }

    const plain = instance.invoke(
      "callPlain",
      [shared],
      frameFixture({ meter: new FuelMeter(1_000_000, true) }),
    );
    expect(plain.value).toBe(7);
    expect(plain.trace?.filter(([label]) => label === "cap-call")).toHaveLength(0);
    expect(plain.trace?.filter(([label]) => label === "Call")).toHaveLength(1);

    instance.invoke("overwriteBox", [shared], frameFixture());
    const overwritten = instance.invoke(
      "callBox",
      [],
      frameFixture({ meter: new FuelMeter(1_000_000, true) }),
    );
    expect(overwritten.value).toBe(7);
    expect(overwritten.trace?.filter(([label]) => label === "cap-call")).toHaveLength(0);
    expect(overwritten.trace?.filter(([label]) => label === "Call")).toHaveLength(1);
  });

  test("array methods preserve retained authority through callback and mutation storage", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return () => 0; }
        const source = [];
        const pushed = [];
        let mapped = [];
        let selected = () => 0;
        function capture() {
          source[0] = issue();
          pushed.push(issue());
        }
        function storeThroughCallbacks() {
          source.forEach((fn) => { selected = fn; });
          mapped = source.map((fn) => fn);
        }
        function callSelected() { return selected(); }
        function callMapped() { return mapped[0](); }
        function callPushed() { return pushed[0](); }
      `,
          exports: {
            capture: "capture",
            storeThroughCallbacks: "storeThroughCallbacks",
            callSelected: "callSelected",
            callMapped: "callMapped",
            callPushed: "callPushed",
          },
          omit: ["issue"],
        },
      ],
      { bindings: [issueBinding] },
    );
    let sequence = 0;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment: () => () => {
          const value = ++sequence;
          return (): number => value;
        },
      }),
      activationFixture(),
    );
    instance.invoke("capture", [], frameFixture());
    instance.invoke("storeThroughCallbacks", [], frameFixture());

    for (const [entry, value] of [
      ["callSelected", 1],
      ["callMapped", 1],
      ["callPushed", 2],
    ] as const) {
      const result = instance.invoke(
        entry,
        [],
        frameFixture({ meter: new FuelMeter(1_000_000, true) }),
      );
      expect(result.value).toBe(value);
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
      expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(0);
    }
  });

  test("Map and Set retain exact authority edges and clear them on replacement", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return () => 0; }
        const map = new Map();
        const set = new Set();
        function captureMap() { map.set("call", issue()); }
        function callMap() { return map.get("call")(); }
        function overwriteMap(call: () => number) { map.set("call", call); }
        function deleteMap(call: () => number) { map.delete("call"); map.set("call", call); }
        function clearMap(call: () => number) { map.clear(); map.set("call", call); }
        function captureSet() { set.add(issue()); }
        function callSet() {
          let call = () => 0;
          for (const value of set) { call = value; }
          return call();
        }
        function deleteSet(call: () => number) { set.delete(call); set.add(call); }
        function clearSet(call: () => number) { set.clear(); set.add(call); }
        function callPlain(call: () => number) { return call(); }
      `,
          exports: {
            captureMap: "captureMap",
            callMap: "callMap",
            overwriteMap: "overwriteMap",
            deleteMap: "deleteMap",
            clearMap: "clearMap",
            captureSet: "captureSet",
            callSet: "callSet",
            deleteSet: "deleteSet",
            clearSet: "clearSet",
            callPlain: "callPlain",
          },
          omit: ["issue"],
        },
      ],
      { bindings: [issueBinding] },
    );
    const shared = (): number => 7;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => () => shared }),
      activationFixture(),
    );
    const invoke = async (entry: string, args: readonly unknown[] = []) =>
      instance.invoke(entry, args, frameFixture({ meter: new FuelMeter(1_000_000, true) }));
    const expectAuthorityCall = async (entry: string, ordinaryCalls: number): Promise<void> => {
      const result = await invoke(entry);
      expect(result.value).toBe(7);
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
      expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(ordinaryCalls);
    };
    const expectOrdinaryCall = async (entry: string, ordinaryCalls: number): Promise<void> => {
      const result = await invoke(entry);
      expect(result.value).toBe(7);
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(0);
      expect(result.trace?.filter(([label]) => label === "Call")).toHaveLength(ordinaryCalls);
    };

    await invoke("captureMap");
    await expectAuthorityCall("callMap", 1);
    const neutral = await invoke("callPlain", [shared]);
    expect(neutral.trace?.filter(([label]) => label === "cap-call")).toHaveLength(0);
    expect(neutral.trace?.filter(([label]) => label === "Call")).toHaveLength(1);

    await invoke("overwriteMap", [shared]);
    await expectOrdinaryCall("callMap", 2);
    await invoke("captureMap");
    await invoke("deleteMap", [shared]);
    await expectOrdinaryCall("callMap", 2);
    await invoke("captureMap");
    await invoke("clearMap", [shared]);
    await expectOrdinaryCall("callMap", 2);

    await invoke("captureSet");
    await expectAuthorityCall("callSet", 0);
    await invoke("deleteSet", [shared]);
    await expectOrdinaryCall("callSet", 1);
    await invoke("captureSet");
    await invoke("clearSet", [shared]);
    await expectOrdinaryCall("callSet", 1);
  });

  test("aliases and interpreted closures retain callable result authority", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return () => "placeholder"; }
        let alias = () => "unset";
        let captured = () => "unset";
        function capture() {
          const local = make();
          alias = local;
          captured = () => local();
          return local();
        }
        function throughAlias() { return alias(); }
        function throughClosure() { return captured(); }
      `,
          exports: {
            capture: "capture",
            throughAlias: "throughAlias",
            throughClosure: "throughClosure",
          },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () => (): string => `authority:${activeFrame.requestId}`;
        },
      }),
      activationFixture(),
    );
    const frameA = frameFixture({
      requestId: "request:A",
      meter: new FuelMeter(1_000_000, true),
    });
    const captured = instance.invoke("capture", [], frameA);
    expect(captured.value).toBe("authority:request:A");
    expect(captured.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);

    for (const entry of ["throughAlias", "throughClosure"] as const) {
      const frameB = frameFixture({
        requestId: `request:B:${entry}`,
        meter: new FuelMeter(1_000_000, true),
      });
      const result = instance.invoke(entry, [], frameB);
      expect(result.value).toBe("authority:request:A");
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
    }
  });

  test("an expired branded callable keeps its original lifetime and fails coded", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return () => true; }
        let saved = () => false;
        function create() { saved = issue(); return saved(); }
        function reuse() { return saved(); }
      `,
          exports: { create: "create", reuse: "reuse" },
          omit: ["issue"],
        },
      ],
      { bindings: [issueBinding] },
    );
    const live = new Set<InvocationFrame>();
    const owners = new WeakMap<Function, InvocationFrame>();
    const resolved: InvocationFrame[] = [];
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          resolved.push(activeFrame);
          return () => {
            const branded = (): boolean => {
              const owner = owners.get(branded);
              if (owner === undefined || !live.has(owner)) {
                throw { code: "KST_UPLOAD_GRANT_INVALID", fault: "user" };
              }
              return true;
            };
            owners.set(branded, activeFrame);
            return branded;
          };
        },
      }),
      activationFixture(),
    );
    const origin = frameFixture({
      requestId: "request:origin",
      meter: new FuelMeter(1_000_000, true),
    });
    live.add(origin);
    const created = instance.invoke("create", [], origin);
    expect(created.value).toBe(true);
    expect(created.trace?.filter(([label]) => label === "cap-call")).toHaveLength(2);
    live.delete(origin);

    const later = frameFixture({
      requestId: "request:later",
      meter: new FuelMeter(1_000_000, true),
    });
    expect(() => instance.invoke("reuse", [], later)).toThrowError(
      expect.objectContaining({ code: "KST_UPLOAD_GRANT_INVALID", fault: "user" }),
    );
    expect(later.meter.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
    expect(resolved).toEqual([origin]);
  });

  test("hostile prototype spellings cannot strip persistent callable authority", async () => {
    const protoBinding = environmentBinding("app.tsx", "__proto__", "slot:proto");
    const view = await linkedView(
      [
        {
          path: "app.tsx",
          source: `
        import { currentUser as __proto__ } from "karst/auth";
        let saved = () => "unset";
        export function capture() { saved = __proto__(); return saved(); }
        export function read() { return saved(); }
      `,
          exports: { capture: "capture", read: "read" },
        },
      ],
      { bindings: [protoBinding] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () =>
            function __proto__(): string {
              return `authority:${activeFrame.requestId}`;
            };
        },
      }),
      activationFixture(),
    );
    const frameA = frameFixture({
      requestId: "request:A",
      meter: new FuelMeter(1_000_000, true),
    });
    expect(instance.invoke("capture", [], frameA).value).toBe("authority:request:A");

    const frameB = frameFixture({ meter: new FuelMeter(1_000_000, true) });
    const result = instance.invoke("read", [], frameB);
    expect(result.value).toBe("authority:request:A");
    expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
  });

  test("a discarded capability result cannot poison a neutral stdlib identity", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return () => 0; }
        function discard() { issue(); }
        function ordinary(value: object) { return Math.max(value, 1); }
      `,
          exports: { discard: "discard", ordinary: "ordinary" },
          omit: ["issue"],
        },
      ],
      { bindings: [issueBinding] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({ resolveEnvironment: () => () => Math.max }),
      activationFixture(),
    );
    instance.invoke("discard", [], frameFixture());

    let coercions = 0;
    const hostile = {
      valueOf() {
        coercions += 1;
        return 7;
      },
    };
    const frame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
    expect(() => instance.invoke("ordinary", [hostile], frame)).toThrowError(
      expect.objectContaining({ code: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
    );
    expect(coercions).toBe(0);
    expect(frame.meter.trace?.filter(([label]) => label === "Call")).toHaveLength(1);
    expect(frame.meter.trace?.filter(([label]) => label === "cap-call")).toHaveLength(0);
  });

  test("stdlib callbacks cannot launder persistent callable authority", async () => {
    const makeBinding = environmentBinding("app.ts", "make");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function make() { return {}; }
        let saved = {};
        let selected = () => "unset";
        function capture() { saved = make(); }
        function storeThroughMap() {
          selected = Object.values(saved).map((fn) => fn)[0];
        }
        function storeThroughForEach() {
          Object.values(saved).forEach((fn) => { selected = fn; });
        }
        function invokeSelected() { return selected(); }
      `,
          exports: {
            capture: "capture",
            storeThroughMap: "storeThroughMap",
            storeThroughForEach: "storeThroughForEach",
            invokeSelected: "invokeSelected",
          },
          omit: ["make"],
        },
      ],
      { bindings: [makeBinding] },
    );
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(_slot, activeFrame) {
          return () => ({ call: (): string => `authority:${activeFrame.requestId}` });
        },
      }),
      activationFixture(),
    );
    instance.invoke("capture", [], frameFixture({ requestId: "request:A" }));

    for (const entry of ["storeThroughForEach", "storeThroughMap"] as const) {
      const storeFrame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
      const stored = instance.invoke(entry, [], storeFrame);
      expect(stored.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);

      const invokeFrame = frameFixture({ meter: new FuelMeter(1_000_000, true) });
      const result = instance.invoke("invokeSelected", [], invokeFrame);
      expect(result.value).toBe("authority:request:A");
      expect(result.trace?.filter(([label]) => label === "cap-call")).toHaveLength(1);
    }
  });

  test("a persistent lifetime-branded result keeps identity and expires with its origin frame", async () => {
    const issueBinding = environmentBinding("app.ts", "issue");
    const useBinding = environmentBinding("app.ts", "use");
    const view = await linkedView(
      [
        {
          path: "app.ts",
          source: `
        function issue() { return {}; }
        function use(value: object) { return false; }
        let saved = {};
        function create() { saved = issue(); return use(saved); }
        function reuse() { return use(saved); }
      `,
          exports: { create: "create", reuse: "reuse" },
          omit: ["issue", "use"],
        },
      ],
      { bindings: [issueBinding, useBinding] },
    );
    const owners = new WeakMap<object, InvocationFrame>();
    const live = new Set<InvocationFrame>();
    let issued: object | undefined;
    const instance = instantiateInterpreter(
      view,
      environmentFixture({
        resolveEnvironment(slot, activeFrame) {
          if (slot === "issue") {
            return (): object => {
              const value = mintHostHandle({
                brand: "request-lifetime",
                epoch: 1,
                key: activeFrame.requestId,
              });
              owners.set(value, activeFrame);
              issued = value;
              return value;
            };
          }
          return (value: object): boolean => {
            expect(value).toBe(issued);
            const owner = owners.get(value);
            if (owner === undefined || !live.has(owner)) {
              throw { code: "KST_UPLOAD_GRANT_INVALID", fault: "user" };
            }
            return true;
          };
        },
      }),
      activationFixture(),
    );
    const origin = frameFixture({ requestId: "request:origin" });
    live.add(origin);
    expect(instance.invoke("create", [], origin).value).toBe(true);
    live.delete(origin);

    const later = frameFixture({ requestId: "request:later" });
    try {
      instance.invoke("reuse", [], later);
      throw new Error("expected the request-lifetime value to expire");
    } catch (error) {
      expect(error).toBeInstanceOf(HostDiagnostic);
      expect(error).toMatchObject({ code: "KST_UPLOAD_GRANT_INVALID", fault: "user" });
    }
  });
});

describe("relaxed receiver-form callables", () => {
  test("invokeCallable passes a receiver, and refuses it once the instance is retired", async () => {
    let held: Function | undefined;
    const harness = await relaxedHarness(
      `import { keep } from "host";
      export function hand() { keep(function () { return this; }); }`,
      { keep: (callable: Function) => void (held = callable) },
    );
    harness.invoke("hand");
    const receiver = { tag: "r" };
    expect(Reflect.apply(held!, receiver, [])).toBe(receiver);
    harness.instance.dispose();
    expect(() => Reflect.apply(held!, receiver, [])).toThrowError(
      expect.objectContaining({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("interpreter instance is retired"),
      }),
    );
  });

  test("a method of a class instance refuses once its instance is retired", async () => {
    const harness = await relaxedHarness(
      `export class Counter { n = 0; increment() { return ++this.n; } }
      export function make() { return new Counter(); }`,
      {},
    );
    const counter = harness.invoke("make") as { increment: () => number };
    expect(counter.increment()).toBe(1);
    harness.instance.dispose();
    expect(() => counter.increment()).toThrowError(
      expect.objectContaining({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("interpreter instance is retired"),
      }),
    );
  });
});
