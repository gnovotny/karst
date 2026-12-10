// Shared fixtures for the relaxed crossing mode:
// a hand-linked TSX record view, fresh entry frames, and a recording JSX host.
// Tests reach the relaxed interpreter entry directly; in production only
// `@karst/nf-interpreter`'s program instantiation imports it.

import type { LinkedBinding, NfRecordView, NormNode } from "@karst/nf-core";
import {
  decode,
  declarationLocalNames,
  encode,
  isHoistedDeclaration,
  RELAXED_PROFILE_ID,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { expect } from "vitest";

import { normalizeProjectModules } from "../../../nf-transform/src/index";
import {
  FuelMeter,
  instantiateInterpreter,
  relaxedAmbientTable,
  type Closure,
  type InterpreterInstance,
  type InvocationFrame,
  type InstanceEnvironment,
  type RelaxedAmbientTable,
  type RelaxedAmbientOptions,
  type RelaxedInterpreterInstance,
  type RelaxedJsxCondition,
  type RelaxedJsxConditionBranch,
  type RelaxedJsxHost,
  type RelaxedJsxProp,
  type RelaxedJsxValue,
  type RelaxedProfileOptions,
} from "../../src/evaluator/index";
import type { AllocHook } from "../../src/evaluator/meter";
import { instantiateRelaxedInterpreter } from "../../src/evaluator/relaxed-entry";

const relaxedEntry = instantiateRelaxedInterpreter;

/** The current client and server tables. */
export const CLIENT_TABLE: RelaxedAmbientTable = relaxedAmbientTable(RELAXED_PROFILE_ID, "client")!;
export const SERVER_TABLE: RelaxedAmbientTable = relaxedAmbientTable(RELAXED_PROFILE_ID, "server")!;

const STANDARD_ROWS = new Set(
  SERVER_TABLE.rows.filter((row) => row.source === "host").map((row) => row.name),
);

/**
 * Every host and frozen-data activation row, with `overrides` replacing some.
 * Standard rows (the server table's host rows: `Math`, `Date`, `URL`, ...) are
 * this realm's own values, as an adapter supplies them; browser rows are named
 * stubs, so tests observe exactly what crosses. Frozen data defaults to an
 * empty environment.
 */
export function stubAmbientValues(
  overrides: Readonly<Record<string, unknown>> = {},
  table: RelaxedAmbientTable = CLIENT_TABLE,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const row of table.rows) {
    if (row.source === "frozen-data") {
      values[row.name] = Object.hasOwn(overrides, row.name)
        ? overrides[row.name]
        : row.name === "process"
          ? Object.freeze({ env: Object.freeze({}) })
          : Object.freeze({});
      continue;
    }
    if (row.source !== "host") continue;
    values[row.name] = Object.hasOwn(overrides, row.name)
      ? overrides[row.name]
      : STANDARD_ROWS.has(row.name)
        ? (globalThis as Record<string, unknown>)[row.name]
        : { stub: row.name };
  }
  return values;
}

const PATH = "app.tsx";

/** A callable entry: a function, a component, or a `const` holding the arrow it declares. */
const isCallable = (node: NormNode): boolean =>
  ["FuncDecl", "InlineServerCallableDecl", "ComponentDecl"].includes(node.kind) ||
  (node.kind === "VarDecl" && ["Arrow", "FunctionExpr"].includes(node.children[2]?.kind ?? ""));

/**
 * `wire` round-trips the module through the NF wire codec, as a client receives it: equal
 * subtrees are then one shared object.
 */
export async function relaxedView(source: string, wire = false): Promise<NfRecordView> {
  const project = await normalizeProjectModules([{ path: PATH, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const file = project.files[0]!;
  const root = wire ? decode(encode(file.nf)) : file.nf;
  const body = root.children;
  const names = (node: NormNode): readonly string[] =>
    node.kind === "ImportDecl" ? [] : declarationLocalNames(node);
  const callable = body.filter(isCallable);
  const bindings: LinkedBinding[] = file.imports.map((binding) => ({
    kind: "external-export",
    from: { modulePath: PATH, localName: binding.local },
    target: {
      kind: "same-image",
      partitionId: "esm-test",
    },
    // Hand-linked: the module is the specifier the import names.
    targetModulePath: binding.specifier,
    exportName: binding.imported,
    callAbi: "linked-call/1",
  }));
  const entries = callable
    .flatMap((node) => names(node))
    .map((localName) => ({
      entryId: localName,
      target: { modulePath: PATH, localName },
      callAbi: "linked-call/1" as const,
    }));
  // Only the fields instantiation reads; the partition manifest is not consulted.
  return {
    project: { files: [{ path: PATH, module: root, imports: file.imports }], exports: [] },
    modules: [{ path: PATH, body, exports: [] }],
    bindings,
    entries,
    initialization: [
      { kind: "allocate", modulePath: PATH },
      ...body.flatMap((node) =>
        // Hoisted like the linker does: functions and `function` components.
        isHoistedDeclaration(node)
          ? names(node).map((localName) => ({
              kind: "hoist" as const,
              modulePath: PATH,
              localName,
            }))
          : [],
      ),
      ...bindings.map((binding) => ({ kind: "alias" as const, binding })),
      { kind: "evaluate", modulePath: PATH },
    ],
  } as unknown as NfRecordView;
}

export function frameFixture(budget = 1_000_000): InvocationFrame {
  return {
    instanceId: "instance:relaxed",
    requestId: "request:relaxed",
    capabilities: {},
    meter: new FuelMeter(budget),
    cancelled: () => false,
  };
}

export interface Rendered {
  readonly tag: string;
  readonly props: readonly RelaxedJsxProp[];
  readonly children: readonly RelaxedJsxValue[];
  readonly root: boolean;
}

export interface ComponentCall {
  readonly component: unknown;
  readonly props: readonly RelaxedJsxProp[];
  readonly children: readonly RelaxedJsxValue[];
  /** What the component returned when the fake host rendered it. */
  readonly rendered: unknown;
}

/** Solid-shaped props: static values plain, dynamic values as getters. */
function hostProps(props: readonly RelaxedJsxProp[], children: readonly RelaxedJsxValue[]): object {
  const out: Record<string, unknown> = {};
  const define = (name: string, value: RelaxedJsxValue): void => {
    if (value.kind === "static") out[name] = value.value;
    else Object.defineProperty(out, name, { get: value.read, enumerable: true });
  };
  for (const prop of props) if (prop.kind === "attr") define(prop.name, prop.value);
  if (children.length === 1) define("children", children[0]!);
  return out;
}

/** Records every JSX call; renders a component through `hostProps` when asked. */
export function fakeJsx(
  renderComponents: (component: unknown) => boolean = () => false,
): RelaxedJsxHost {
  return {
    element(tag, props, children, root): Rendered {
      return { tag, props, children, root };
    },
    component(component, props, children): ComponentCall {
      const rendered =
        renderComponents(component) && typeof component === "function"
          ? component(hostProps(props, children))
          : undefined;
      return { component, props, children, rendered };
    },
    fragment(children) {
      return { fragment: children };
    },
  };
}

/** Equal JSX occurrences in one module: siblings, both condition branches, `For` rows and a passed child. */
export const EQUAL_OCCURRENCES = `
  import { For } from "solid-js";
  export function Siblings() { return <ul><li>Item</li><li>Item</li></ul>; }
  export function Branch(props: { on: boolean }) { return props.on ? <li>Item</li> : <li>Item</li>; }
  export function Rows(props: { rows: number[] }) {
    return <ul><For each={props.rows}>{(row) => <li>Item</li>}</For><li>Item</li></ul>;
  }
  export function Card(props: { children?: unknown }) { return <div>{props.children}</div>; }
  export function Passed() { return <section><Card><li>Item</li></Card><li>Item</li></section>; }
`;

/** A host `For` that maps its rows eagerly. */
export const EAGER_FOR = {
  For: function For(props: { each: readonly unknown[]; children: (row: unknown) => unknown }) {
    return props.each.map((row) => props.children(row));
  },
};

export interface EagerJsxCall {
  readonly kind: "element" | "component";
  /** The intrinsic tag, or the component's function name. */
  readonly tag: string;
  /** Every argument after the JSX parts: `[occurrence]` with tracking on, `[]` off. */
  readonly trailing: readonly unknown[];
}

/**
 * Renders eagerly into plain data: dynamic children are read once, and components render only
 * at `drain`, after the entry that created them returns, so row callbacks and passed children
 * are evaluated outside the declaration evaluation that produced them.
 */
export function eagerJsx(): {
  readonly host: RelaxedJsxHost;
  readonly calls: EagerJsxCall[];
  readonly drain: () => void;
} {
  const calls: EagerJsxCall[] = [];
  const later: (() => void)[] = [];
  const materialize = (value: RelaxedJsxValue): unknown => {
    if (value.kind === "static") return value.value;
    if (value.condition !== undefined) return selectCondition(value.condition);
    return value.read();
  };
  const host: RelaxedJsxHost = {
    element(tag, _props, children, ...trailing) {
      calls.push({ kind: "element", tag, trailing: trailing.slice(1) });
      return { tag, children: children.map(materialize) };
    },
    component(component, props, children, ...trailing) {
      calls.push({
        kind: "component",
        tag: typeof component === "function" ? component.name : "?",
        trailing,
      });
      const slot: { rendered?: unknown } = {};
      if (typeof component === "function")
        later.push(() => {
          slot.rendered = component(hostProps(props, children));
        });
      return slot;
    },
    fragment(children) {
      return children.map(materialize);
    },
  };
  return {
    host,
    calls,
    drain: () => {
      while (later.length > 0) later.shift()!();
    },
  };
}

export interface Harness {
  readonly view: NfRecordView;
  readonly instance: InterpreterInstance;
  readonly entries: { count: number };
  readonly frames: InvocationFrame[];
  /** The `resumeFrame` each `enter` received, in entry order (undefined for a non-continuation). */
  readonly resumeFrames: (InvocationFrame | undefined)[];
  readonly invoke: (entry: string, ...args: unknown[]) => unknown;
}

export async function relaxedHarness(
  source: string,
  values: Readonly<Record<string, unknown>>,
  options: {
    readonly jsx?: RelaxedJsxHost;
    readonly controls?: RelaxedProfileOptions["controls"];
    readonly maxEntryDepth?: number;
    readonly relaxed?: boolean;
    /** Default: the v2 client table with stub browser values. */
    readonly ambient?: RelaxedAmbientOptions;
    /** The activation meter module initialization charges. */
    readonly activationMeter?: FuelMeter;
    /** The activation allocation hook module initialization reports to. */
    readonly activationAlloc?: AllocHook;
    readonly invokeHost?: RelaxedProfileOptions["invokeHost"];
    readonly occurrences?: boolean;
    /** Decode the module from NF wire bytes (`relaxedView`). */
    readonly wire?: boolean;
    /** Every entry frame, in place of `frameFixture()`. */
    readonly frame?: () => InvocationFrame;
  } = {},
): Promise<Harness> {
  const view = await relaxedView(source, options.wire);
  const entries = { count: 0 };
  const frames: InvocationFrame[] = [];
  const resumeFrames: (InvocationFrame | undefined)[] = [];
  let instance!: InterpreterInstance;
  const baseFrame = options.frame ?? frameFixture;
  const entryFrame = baseFrame;
  const enter = <T>(run: (frame: InvocationFrame) => T, resumeFrame?: InvocationFrame): T => {
    entries.count += 1;
    const frame = entryFrame();
    frames.push(frame);
    resumeFrames.push(resumeFrame);
    return run(frame);
  };
  const handles = new WeakMap<Closure, (...args: unknown[]) => unknown>();
  const adapters = new WeakMap<Function, (...args: unknown[]) => unknown>();
  const environment: InstanceEnvironment = {
    resolveEnvironment(slot): never {
      throw new Error(`unexpected environment slot ${slot}`);
    },
    resolveExternal(slot) {
      if (!Object.hasOwn(values, slot.from.localName)) {
        throw new Error(`unexpected external ${slot.from.localName}`);
      }
      return values[slot.from.localName];
    },
    exposeClosure(closure, _frame, form) {
      const existing = handles.get(closure);
      if (existing !== undefined) return existing;
      const call = (args: unknown[], receiver: unknown, newTarget?: unknown): unknown =>
        enter(
          (frame) =>
            (instance as RelaxedInterpreterInstance).invokeCallable(
              closure,
              args,
              frame,
              "host",
              undefined,
              receiver,
              newTarget,
            ).value,
        );
      // As the program adapters do: the handle forwards its caller's receiver, and a class
      // constructor's also its `new.target`. The receiver form enters directly: re-entry depth
      // tests measure host stack per nested entry.
      const handle =
        form === "constructor"
          ? function (this: unknown, ...args: unknown[]): unknown {
              return call(args, this, new.target);
            }
          : {
              handle(this: unknown, ...args: unknown[]): unknown {
                return enter(
                  (frame) =>
                    (instance as RelaxedInterpreterInstance).invokeCallable(
                      closure,
                      args,
                      frame,
                      "host",
                      undefined,
                      this,
                    ).value,
                );
              },
            }.handle;
      handles.set(closure, handle);
      return handle;
    },
    // As in production: application linked NF (`@karst/nf-interpreter` instance)
    // hands the instance a cached adapter per imported function; the program
    // client and server adapters hand the function itself.
    importCallable:
      options.relaxed === false
        ? (callable) => {
            let adapter = adapters.get(callable);
            if (adapter === undefined) {
              adapter = (...args: unknown[]): unknown => callable(...args);
              adapters.set(callable, adapter);
            }
            return adapter;
          }
        : (callable) => callable,
  };
  const relaxed: RelaxedProfileOptions = {
    crossing: "relaxed",
    enter,
    // Callbacks the host makes during module initialization reach the instance being built.
    initialize: (run, early) => {
      instance = early;
      return run(entryFrame());
    },
    jsx: options.jsx ?? fakeJsx(),
    ...(options.controls === undefined ? {} : { controls: options.controls }),
    ...(options.maxEntryDepth === undefined ? {} : { maxEntryDepth: options.maxEntryDepth }),
    ambient: options.ambient ?? { table: CLIENT_TABLE, values: stubAmbientValues() },
    ...(options.invokeHost === undefined ? {} : { invokeHost: options.invokeHost }),
    ...(options.occurrences === undefined ? {} : { occurrences: options.occurrences }),
  };
  const activation = {
    meter: options.activationMeter ?? new FuelMeter(1_000_000),
    ...(options.activationAlloc === undefined ? {} : { alloc: options.activationAlloc }),
    cancelled: () => false,
  };
  instance =
    options.relaxed === false
      ? instantiateInterpreter(view, environment, activation)
      : relaxedEntry(view, environment, activation, relaxed);
  return {
    view,
    instance,
    entries,
    frames,
    resumeFrames,
    invoke: (entry, ...args) => instance.invoke(entry, args, entryFrame()).value,
  };
}

export function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

export function attr(
  element: { readonly props: readonly RelaxedJsxProp[] },
  name: string,
): RelaxedJsxValue {
  const prop = element.props.find(
    (candidate) => candidate.kind === "attr" && candidate.name === name,
  );
  if (prop === undefined) throw new Error(`no attr ${name}`);
  return prop.value;
}

export function dynamic(
  value: RelaxedJsxValue | undefined,
): Extract<RelaxedJsxValue, { kind: "dynamic" }> {
  expect(value?.kind).toBe("dynamic");
  return value as Extract<RelaxedJsxValue, { kind: "dynamic" }>;
}

/** A condition's value as the host selects it, nested conditions inline (no memo). */
export function selectCondition(condition: RelaxedJsxCondition): unknown {
  return condition.test() ? readBranch(condition.whenTrue) : readBranch(condition.whenFalse);
}

/** A condition branch's value: its read, or its nested condition selected. */
export function readBranch(branch: RelaxedJsxConditionBranch): unknown {
  return typeof branch === "function" ? branch() : selectCondition(branch);
}

export function staticValue(value: RelaxedJsxValue | undefined): unknown {
  expect(value?.kind).toBe("static");
  return (value as Extract<RelaxedJsxValue, { kind: "static" }>).value;
}
