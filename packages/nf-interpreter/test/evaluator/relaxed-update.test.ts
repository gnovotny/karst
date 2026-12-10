/**
 * Program in-place update, interpreter half:
 * `prepareInstanceUpdate` over hand-linked relaxed record views. Declarations are
 * diffed by name and node id and rebound in their existing cells; replaced
 * declaration closures redirect to their successors; run lifetimes retire
 * the closures a superseded component run created; a revert restores the
 * running revision exactly.
 */
import type {
  CrossHostLinkRequirement,
  LinkedBinding,
  NfRecordView,
  NormNode,
} from "@karst/nf-core";
import {
  declarationLocalNames,
  forEachChild,
  isHoistedDeclaration,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { DynamicImport, StrLit } from "@karst/nf-core/nodes";
import { describe, expect, it } from "vitest";

import { normalizeProjectModules } from "../../../nf-transform/src/index";
import {
  FuelMeter,
  isClosure,
  isContinuationRefusal,
  isUpdateGuardAbort,
  readRelaxedAmbientEnvironment,
  type Closure,
  type InvocationFrame,
  type InstanceEnvironment,
  type RegistrationJournal,
  type RegistrationLedger,
  type RelaxedAmbientOptions,
  type RelaxedAmbientTable,
} from "../../src/evaluator/index";
import type {
  RelaxedInterpreterInstance,
  RelaxedInstanceUpdate,
  RelaxedInstanceUpdateOptions,
} from "../../src/evaluator/instance-runtime";
import {
  instantiateRelaxedInterpreter,
  planRelaxedInstanceUpdate,
  preparePlannedRelaxedInstanceUpdate,
  prepareRelaxedInstanceUpdate,
} from "../../src/evaluator/relaxed-entry";
import {
  caught,
  CLIENT_TABLE,
  fakeJsx,
  frameFixture,
  SERVER_TABLE,
  stubAmbientValues,
} from "./relaxed-harness";

/** Entry candidates: functions and components, however spelled (an arrow component is a `const`). */
const CALLABLE = new Set(["FuncDecl", "InlineServerCallableDecl", "ComponentDecl"]);

/** The application image external rows target; absent, a same-image partition. */
interface ImageTarget {
  readonly releaseImageId: string;
  readonly callAbi?: "linked-call/1" | "live-value/1";
  /** The module that declares each external export. Default: the specifier the import names. */
  readonly targetModulePath?: string;
}

/** The `./`-specifier `import()` rows of `module`, as preparation links them. */
function dynamicImportsOf(module: NormNode): { specifier: string; modulePath: string }[] {
  const rows = new Map<string, string>();
  const walk = (node: NormNode): void => {
    if (DynamicImport.is(node)) {
      const specifier = DynamicImport.specifier(node);
      if (StrLit.is(specifier)) rows.set(StrLit.value(specifier), StrLit.value(specifier).slice(2));
    }
    forEachChild(node, walk);
  };
  walk(module);
  return [...rows].sort().map(([specifier, modulePath]) => ({ specifier, modulePath }));
}

/**
 * Hand-link project modules: relative imports alias cells, `environment` specifiers library
 * environment rows (slot `path#local`), the rest externals; `order` evaluates.
 */
async function linked(
  files: Readonly<Record<string, string>>,
  order: readonly string[],
  image?: ImageTarget,
  environment: ReadonlySet<string> = new Set(),
): Promise<NfRecordView> {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      // The catalog's valibot namespace (`the catalog's v builders`).
      authorImportableMembership: new Map([["karst/catalog", new Set(["v"])]]),
    },
  );
  const names = (node: NormNode): readonly string[] =>
    node.kind === "ImportDecl" ? [] : declarationLocalNames(node);
  const bindings: LinkedBinding[] = [];
  const entries: {
    entryId: string;
    target: { modulePath: string; localName: string };
    callAbi: "linked-call/1";
  }[] = [];
  const hoists: { kind: "hoist"; modulePath: string; localName: string }[] = [];
  for (const file of project.files) {
    for (const binding of file.imports) {
      const from = { modulePath: file.path, localName: binding.local };
      bindings.push(
        environment.has(binding.specifier)
          ? {
              kind: "environment",
              from,
              slot: `${file.path}#${binding.local}`,
              bindingClass: "library",
            }
          : binding.specifier.startsWith("./")
            ? {
                kind: "internal-cell",
                from: { modulePath: file.path, localName: binding.local },
                // The routed manifest spells a project target with its exact extension (`./b.tsx`).
                to: { modulePath: binding.specifier.slice(2), localName: binding.imported },
              }
            : ({
                kind: "external-export",
                from: { modulePath: file.path, localName: binding.local },
                target:
                  image === undefined
                    ? { kind: "same-image", partitionId: "esm-test" }
                    : {
                        kind: "external-image",
                        releaseImageId: image.releaseImageId,
                        partitionId: "esm-test",
                      },
                targetModulePath: image?.targetModulePath ?? binding.specifier,
                exportName: binding.imported,
                callAbi: image?.callAbi ?? "linked-call/1",
              } as LinkedBinding),
      );
    }
    for (const node of file.nf.children) {
      if (!CALLABLE.has(node.kind)) continue;
      for (const localName of names(node)) {
        // Hoisted like the linker does: an arrow component initializes when its statement runs.
        if (isHoistedDeclaration(node))
          hoists.push({ kind: "hoist", modulePath: file.path, localName });
        entries.push({
          entryId: `${file.path}#${localName}`,
          target: { modulePath: file.path, localName },
          callAbi: "linked-call/1",
        });
      }
    }
  }
  return {
    project: {
      files: project.files.map((file) => ({
        path: file.path,
        module: file.nf,
        imports: file.imports,
      })),
      exports: [],
    },
    modules: project.files.map((file) => ({
      path: file.path,
      body: file.nf.children,
      exports: file.nf.children
        .filter((node) => node.exported === true)
        .flatMap(names)
        .sort()
        .map((name) => ({ exportName: name, localName: name })),
      dynamicImports: dynamicImportsOf(file.nf),
    })),
    bindings,
    entries,
    initialization: [
      ...project.files.map((file) => ({ kind: "allocate" as const, modulePath: file.path })),
      ...hoists,
      ...bindings.map((binding) => ({ kind: "alias" as const, binding })),
      ...order.map((modulePath) => ({ kind: "evaluate" as const, modulePath })),
    ],
  } as unknown as NfRecordView;
}

/** Work counts `run` reports (`@karst/crypto/work`). */
function counted<T>(run: () => T): {
  readonly value: T;
  readonly counts: ReadonlyMap<string, number>;
} {
  const counts = new Map<string, number>();
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  holder.__karstWorkSinkV1 = {
    count: (name: string, amount = 1) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: run(), counts };
  } finally {
    delete holder.__karstWorkSinkV1;
  }
}

/**
 * `target` as a host that keeps its decoded units delivers it: each module whose statements
 * are the running revision's, node id for node id, is the running module object.
 */
function retaining(running: NfRecordView, target: NfRecordView): NfRecordView {
  const kept = new Map(running.modules.map((module) => [module.path, module]));
  const keptFiles = new Map(running.project.files.map((file) => [file.path, file]));
  const same = (module: NfRecordView["modules"][number]): boolean => {
    const previous = kept.get(module.path)?.body;
    return (
      previous !== undefined &&
      previous.length === module.body.length &&
      previous.every((node, index) => node.id === module.body[index]!.id)
    );
  };
  const retained = new Set(target.modules.filter(same).map((module) => module.path));
  return {
    ...target,
    project: {
      ...target.project,
      files: target.project.files.map((file) =>
        retained.has(file.path) ? keptFiles.get(file.path)! : file,
      ),
    },
    modules: target.modules.map((module) =>
      retained.has(module.path) ? kept.get(module.path)! : module,
    ),
  };
}

interface Running {
  readonly view: NfRecordView;
  readonly instance: RelaxedInterpreterInstance;
  /** `path#name` entry, called with fresh frames. */
  readonly call: (entry: string, ...args: unknown[]) => unknown;
  /** Host handles of closures the instance handed out, by identity. */
  readonly handles: WeakMap<Closure, (...args: unknown[]) => unknown>;
  readonly exposed: Closure[];
  readonly prepare: (target: NfRecordView) => RelaxedInstanceUpdate;
  readonly apply: (update: RelaxedInstanceUpdate) => void;
}

async function start(
  files: Readonly<Record<string, string>>,
  order: readonly string[],
  values: Readonly<Record<string, unknown>> = {},
  early: {
    instance?: RelaxedInterpreterInstance;
    continuationRefused?: (refusal: Error, promise: Promise<unknown>) => void;
    /** Cross-host rows of the running view, and the host's cell for each slot. */
    crossHost?: {
      readonly links: readonly CrossHostLinkRequirement[];
      readonly resolve: (localSlot: string) => unknown;
    };
    registrations?: RegistrationJournal;
    /** Specifiers linked as library environment rows; `values` resolves them by local name. */
    environment?: ReadonlySet<string>;
    /** The ambient table and activation values. Default: the client table with stub values. */
    ambient?: RelaxedAmbientOptions;
  } = {},
  image?: ImageTarget,
): Promise<Running> {
  const linkedView = await linked(files, order, image, early.environment);
  const view =
    early.crossHost === undefined ? linkedView : withCrossHost(linkedView, early.crossHost.links);
  let instance!: RelaxedInterpreterInstance;
  const handles = new WeakMap<Closure, (...args: unknown[]) => unknown>();
  const exposed: Closure[] = [];
  const environment: InstanceEnvironment = {
    resolveEnvironment(slot) {
      const local = slot.slice(slot.indexOf("#") + 1);
      if (early.environment === undefined || !Object.hasOwn(values, local))
        throw new Error(`unexpected environment slot ${slot}`);
      return values[local];
    },
    resolveExternal(slot) {
      if (!Object.hasOwn(values, slot.from.localName))
        throw new Error(`unexpected external ${slot.from.localName}`);
      return values[slot.from.localName];
    },
    exposeClosure(closure, _frame, form) {
      const existing = handles.get(closure);
      if (existing !== undefined) return existing;
      // As the program adapters do: the handle forwards its caller's receiver, and a class
      // constructor's also its `new.target`.
      const call = (args: unknown[], receiver: unknown, newTarget?: unknown): unknown =>
        instance.invokeCallable(
          closure,
          args,
          frameFixture(),
          "host",
          undefined,
          receiver,
          newTarget,
        ).value;
      const handle =
        form === "constructor"
          ? function (this: unknown, ...args: unknown[]): unknown {
              return call(args, this, new.target);
            }
          : {
              handle(this: unknown, ...args: unknown[]): unknown {
                return call(args, this);
              },
            }.handle;
      handles.set(closure, handle);
      exposed.push(closure);
      return handle;
    },
    importCallable: (callable) => callable,
    ...(early.crossHost === undefined ? {} : { resolveCrossHost: early.crossHost.resolve }),
    ...(early.registrations === undefined ? {} : { registrations: early.registrations }),
  };
  instance = instantiateRelaxedInterpreter(
    view,
    environment,
    { meter: new FuelMeter(1_000_000), cancelled: () => false },
    {
      crossing: "relaxed",
      enter: <T>(run: (frame: InvocationFrame) => T): T => run(frameFixture()),
      initialize: (run, building) => {
        instance = building;
        early.instance = instance;
        return run(frameFixture());
      },
      jsx: fakeJsx(),
      ambient: early.ambient ?? { table: CLIENT_TABLE, values: stubAmbientValues() },
      ...(early.continuationRefused === undefined
        ? {}
        : { continuationRefused: early.continuationRefused }),
    },
  );
  return {
    view,
    instance,
    handles,
    exposed,
    call: (entry, ...args) => instance.invoke(entry, args, frameFixture()).value,
    prepare(target) {
      const prepared = prepareRelaxedInstanceUpdate(instance, target);
      if (!prepared.ok) throw new Error(`refused: ${prepared.reason} ${prepared.detail}`);
      return prepared.update;
    },
    apply(update) {
      update.apply((run) => run(frameFixture()));
    },
  };
}

const A = "a.tsx";

/**
 * `view` with the client cross-host rows `links` (only the rows instantiation reads). Each row's
 * local replaces the hand-linked import of the same name, as the linker binds no import for it.
 */
function withCrossHost(
  view: NfRecordView,
  links: readonly CrossHostLinkRequirement[],
): NfRecordView {
  const crossHost = (binding: LinkedBinding): boolean =>
    links.some(
      (link) =>
        link.importingModulePath === binding.from.modulePath &&
        link.localName === binding.from.localName,
    );
  return {
    ...view,
    bindings: view.bindings.filter((binding) => !crossHost(binding)),
    initialization: view.initialization.filter(
      (step) => step.kind !== "alias" || !crossHost(step.binding),
    ),
    partition: { crossHostLinks: links },
  } as unknown as NfRecordView;
}

/**
 * An update to `target` prepared and applied, as a host does: a refusal at preparation, or the
 * update guard's abort while it re-runs (`module-state-written`), or `{ ok: true }` committed.
 */
function applyInPlace(
  instance: RelaxedInterpreterInstance,
  target: NfRecordView,
  options?: RelaxedInstanceUpdateOptions,
):
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly detail: string } {
  const prepared = prepareRelaxedInstanceUpdate(instance, target, options);
  if (!prepared.ok) return prepared;
  try {
    prepared.update.apply((run) => run(frameFixture()));
  } catch (error) {
    if (!isUpdateGuardAbort(error)) throw error;
    return { ok: false, reason: "module-state-written", detail: error.detail };
  }
  prepared.update.commit();
  return { ok: true };
}

describe("Program in-place update: interpreter", () => {
  it("rebinds a changed function in its cell; a held closure of it runs the successor; unchanged declarations keep their values", async () => {
    const running = `let hits = 0;
export function greet(): string { hits += 1; return "hello " + hits; }
export function handler(): () => string { return greet; }
export function count(): number { return hits; }
`;
    const app = await start({ [A]: running }, [A]);
    const held = app.call(`${A}#handler`) as () => string;
    expect(held()).toBe("hello 1");
    const update = app.prepare(await linked({ [A]: running.replace(`"hello "`, `"hi "`) }, [A]));
    expect(update.diff).toEqual({
      changed: [{ modulePath: A, localName: "greet" }],
      removed: [],
      affected: [],
      reevaluated: [],
    });
    app.apply(update);
    update.commit();
    // The handle the host kept for the old closure runs the new body; `hits` kept its value.
    expect(held()).toBe("hi 2");
    expect(app.call(`${A}#count`)).toBe(2);
  });

  it("a held handle passes the host's receiver to a successor that uses this", async () => {
    const running = `export function greet(): unknown { return "plain"; }
export function handler(): () => unknown { return greet; }
`;
    const app = await start({ [A]: running }, [A]);
    const held = app.call(`${A}#handler`) as () => unknown;
    expect(held()).toBe("plain");
    const update = app.prepare(await linked({ [A]: running.replace(`"plain"`, "this") }, [A]));
    app.apply(update);
    update.commit();
    const receiver = { tag: "r" };
    expect(Reflect.apply(held, receiver, [])).toBe(receiver);
    expect(held()).toBeUndefined();
  });

  it("adds and removes declarations; a revert restores entries, bodies and redirects exactly", async () => {
    const running = `export function keep(): string { return "keep R"; }
export function gone(): string { return "gone"; }
export function handler(): () => string { return keep; }
`;
    const target = `export function keep(): string { return "keep T " + added(); }
export function added(): string { return "added"; }
export function handler(): () => string { return keep; }
`;
    const app = await start({ [A]: running }, [A]);
    const held = app.call(`${A}#handler`) as () => string;
    const update = app.prepare(await linked({ [A]: target }, [A]));
    expect(update.diff.changed).toEqual([
      { modulePath: A, localName: "keep" },
      { modulePath: A, localName: "added" },
    ]);
    expect(update.diff.removed).toEqual([{ modulePath: A, localName: "gone" }]);
    app.apply(update);
    expect(held()).toBe("keep T added");
    expect(app.call(`${A}#added`)).toBe("added");
    expect(caught(() => app.call(`${A}#gone`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });

    update.revert();
    expect(held()).toBe("keep R");
    expect(app.call(`${A}#keep`)).toBe("keep R");
    expect(app.call(`${A}#gone`)).toBe("gone");
    expect(caught(() => app.call(`${A}#added`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    // The reverted revision is the running one: a new update prepares against it.
    const again = app.prepare(await linked({ [A]: target }, [A]));
    app.apply(again);
    again.commit();
    expect(held()).toBe("keep T added");
  });

  it("a namespace import an update adds or removes switches its JSX member reads; a revert restores them", async () => {
    // The compiler keeps `ns.title` static on a namespace import and in an effect on a local.
    const local = `const ns = { title: "L" };
export function View() { return <p title={ns.title} />; }
`;
    const imported = `import * as ns from "kit";
export function View() { return <p title={ns.title} />; }
`;
    const environment = new Set(["kit"]);
    const titleKind = (app: Running): string =>
      (app.call(`${A}#View`) as { props: readonly { value: { kind: string } }[] }).props[0]!.value
        .kind;
    for (const [running, target, before, after] of [
      [local, imported, "dynamic", "static"],
      [imported, local, "static", "dynamic"],
    ] as const) {
      const app = await start({ [A]: running }, [A], { ns: { title: "K" } }, { environment });
      expect(titleKind(app)).toBe(before);
      const update = app.prepare(await linked({ [A]: target }, [A], undefined, environment));
      app.apply(update);
      expect(titleKind(app)).toBe(after);
      update.revert();
      expect(titleKind(app)).toBe(before);
    }
  });

  it("retargets an import to another module's cell", async () => {
    const files = {
      "b.tsx": `export const word = "b";\n`,
      "c.tsx": `export const other = "c";\n`,
      [A]: `import { word } from "./b";\nexport function read(): string { return word; }\n`,
    };
    const app = await start(files, ["b.tsx", "c.tsx", A]);
    expect(app.call(`${A}#read`)).toBe("b");
    const update = app.prepare(
      await linked(
        { ...files, [A]: files[A].replace(`{ word } from "./b"`, `{ other as word } from "./c"`) },
        ["b.tsx", "c.tsx", A],
      ),
    );
    app.apply(update);
    update.commit();
    expect(app.call(`${A}#read`)).toBe("c");
  });

  it("an import retargeted to another module's same-named export re-evaluates its readers; state stays", async () => {
    const files = {
      "b.tsx": `export function title(): string { return "b"; }\nexport const KIND = "kind b";\n`,
      "c.tsx": `export function title(): string { return "c"; }\nexport const KIND = "kind c";\n`,
      "d.tsx": `import { title } from "./b";\nexport const viaB = title();\n`,
      [A]: `import { KIND, title } from "./b";
const first = title();
let calls = 0;
export function read(): string { calls += 1; return [title(), KIND, first, calls].join(", "); }
export function View() { return <p>{title()}</p>; }
`,
    };
    const order = ["b.tsx", "c.tsx", "d.tsx", A];
    const app = await start(files, order);
    expect(app.call(`${A}#read`)).toBe("b, kind b, b, 1");
    // No declaration's content changes: only the module the two imports name.
    const update = app.prepare(
      await linked({ ...files, [A]: files[A].replace(`"./b"`, `"./c"`) }, order),
    );
    expect(update.diff).toEqual({
      changed: [],
      removed: [],
      // `d.tsx` still imports `b.tsx#title`: its reader is not affected.
      affected: [
        { modulePath: A, localName: "first" },
        { modulePath: A, localName: "View" },
      ],
      reevaluated: [{ modulePath: A, declaration: "first" }],
    });
    app.apply(update);
    update.commit();
    expect(app.call(`${A}#read`)).toBe("c, kind c, c, 2");
  });

  it("a retargeted import read only as a JSX tag re-runs the declarations that render it", async () => {
    const files = {
      "b.tsx": `export function Title() { return <b>b</b>; }\n`,
      "c.tsx": `export function Title() { return <b>c</b>; }\n`,
      [A]: `import { Title } from "./b";
export const el = <Title />;
export function View() { return <section><Title /></section>; }
export function Other() { return <p>other</p>; }
`,
    };
    const order = ["b.tsx", "c.tsx", A];
    const app = await start(files, order);
    // A tag is not an expression read of `Title`; the import's key is still what the tag binds.
    const update = app.prepare(
      await linked({ ...files, [A]: files[A].replace(`"./b"`, `"./c"`) }, order),
    );
    expect(update.diff).toEqual({
      changed: [],
      removed: [],
      affected: [
        { modulePath: A, localName: "el" },
        { modulePath: A, localName: "View" },
      ],
      reevaluated: [{ modulePath: A, declaration: "el" }],
    });
  });

  it("re-evaluates a const that reads a changed value, and reports it and a component reading it as affected", async () => {
    const running = `const BASE = 2;
const DOUBLE = BASE * 2;
let seen = DOUBLE;
export function read(): string { return DOUBLE + "/" + seen; }
export function View() { return <p>{DOUBLE}</p>; }
`;
    const app = await start({ [A]: running }, [A]);
    expect(app.call(`${A}#read`)).toBe("4/4");
    const update = app.prepare(await linked({ [A]: running.replace("BASE = 2", "BASE = 3") }, [A]));
    expect(update.diff).toEqual({
      changed: [{ modulePath: A, localName: "BASE" }],
      removed: [],
      // `seen` is a `let`: state, kept.
      affected: [
        { modulePath: A, localName: "DOUBLE" },
        { modulePath: A, localName: "View" },
      ],
      reevaluated: [
        { modulePath: A, declaration: "BASE" },
        { modulePath: A, declaration: "DOUBLE" },
      ],
    });
    app.apply(update);
    expect(update.replaced.map(({ localName, value }) => [localName, value])).toEqual([
      ["BASE", 2],
      ["DOUBLE", 4],
    ]);
    update.commit();
    expect(app.call(`${A}#read`)).toBe("6/4");
  });

  it("re-runs JSX consumers when a factory creates a new component value", async () => {
    const files = {
      // A host factory call would not re-evaluate in place: only a proven-inert one does.
      "router.tsx": `function factory(label: string) { return () => label; }
const config = "before";
export const Router = factory(config);
function label() { return "stable"; }
export function Stable() { return <p>{label()}</p>; }
`,
      [A]: `import { Router, Stable } from "./router";
export function View() { return <section><Router /><Stable /></section>; }
export function Shadowed() { const Router = Stable; return <Router />; }
`,
    };
    const order = ["router.tsx", A];
    const app = await start(files, order);
    const update = app.prepare(
      await linked(
        { ...files, "router.tsx": files["router.tsx"].replace('"before"', '"after"') },
        order,
      ),
    );
    expect(update.diff.affected).toEqual([
      { modulePath: A, localName: "View" },
      { modulePath: "router.tsx", localName: "Router" },
    ]);
    app.apply(update);
    update.revert();
    const body = app.prepare(
      await linked(
        {
          ...files,
          "router.tsx": files["router.tsx"].replace("<p>{label()}</p>", '<p>{label() + "!"}</p>'),
        },
        order,
      ),
    );
    // A declared component updates its own live instances; its callers need no extra render.
    expect(body.diff.affected).toEqual([]);
    body.revert();
    // Also when it is affected: it re-runs for the changed helper; `View`, which renders it, does not.
    // `Shadowed` reads it as a value (`const Router = Stable`), but an affected component keeps its
    // closure and did not run at load, so the value `Shadowed` reads is unchanged: it does not re-run.
    const helper = app.prepare(
      await linked(
        {
          ...files,
          "router.tsx": files["router.tsx"].replace('return "stable"', 'return "edited"'),
        },
        order,
      ),
    );
    expect(helper.diff.affected).toEqual([{ modulePath: "router.tsx", localName: "Stable" }]);
  });

  it("an alias const neither hijacks nor strips the closure it holds, and toggling it back terminates", async () => {
    const running = `export const f = () => "f";
export const g = f;
export const Card = () => <p>card</p>;
export const Alias = Card;
export function pair(): string { return f() + g(); }
export function cards(): readonly unknown[] { return [Card, Alias]; }
`;
    const app = await start({ [A]: running }, [A]);
    const [card, alias] = app.call(`${A}#cards`) as readonly unknown[];
    expect(card).toBe(alias);
    // The closure keeps the declaration that created it: `Alias` does not own it.
    const closure = app.exposed.find((candidate) => app.handles.get(candidate) === card);
    expect(app.instance.declarationOf(closure)).toEqual({
      modulePath: A,
      localName: "Card",
      component: true,
    });

    const own = await linked(
      { [A]: running.replace(`export const g = f;`, `export const g = () => "g";`) },
      [A],
    );
    const first = app.prepare(own);
    app.apply(first);
    first.commit();
    expect(app.call(`${A}#pair`)).toBe("fg");
    const back = app.prepare(await linked({ [A]: running }, [A]));
    app.apply(back);
    back.commit();
    expect(app.call(`${A}#pair`)).toBe("ff");
    const again = app.prepare(own);
    app.apply(again);
    again.commit();
    expect(app.call(`${A}#pair`)).toBe("fg");
  });

  it("a closure no declaration creates has no declaration, whichever const holds it", async () => {
    const app = await start(
      {
        [A]: `const make = () => () => 1;
export const Made = make();
export function made(): unknown { return Made; }
`,
      },
      [A],
    );
    const handle = app.call(`${A}#made`);
    const closure = app.exposed.find((candidate) => app.handles.get(candidate) === handle);
    expect(isClosure(closure)).toBe(true);
    expect(app.instance.declarationOf(closure)).toBeUndefined();
  });

  it("host call sites name the declaration a call initializes, through `as`, and not a nested call", async () => {
    const sites: unknown[] = [];
    const early: { instance?: RelaxedInterpreterInstance } = {};
    const host = (value: unknown): unknown => {
      sites.push(early.instance!.hostCallSite());
      return value;
    };
    const app = await start(
      {
        [A]: `import { host } from "vendor";
const [a, b] = host([host(1), 2]);
const c = host(3) as number;
export function run(): number { const d = host(4); return a + b + c + d; }
`,
      },
      [A],
      { host },
      early,
    );
    expect(sites).toMatchObject([
      {
        binding: null,
        modulePath: A,
        callNode: { kind: "Call" },
        module: { modulePath: A, declaration: "a,b" },
      },
      {
        binding: "a,b",
        modulePath: A,
        callNode: { kind: "Call" },
        module: { modulePath: A, declaration: "a,b" },
      },
      {
        binding: "c",
        modulePath: A,
        callNode: { kind: "Call" },
        module: { modulePath: A, declaration: "c" },
      },
    ]);
    sites.length = 0;
    expect(app.call(`${A}#run`)).toBe(10);
    expect(sites).toMatchObject([
      { binding: "d", modulePath: A, callNode: { kind: "Call" }, module: null },
    ]);
  });

  it("a run lifetime binds the closures a call creates; once retired they refuse wherever they were kept", async () => {
    const app = await start(
      {
        [A]: `let kept: (() => string) | undefined;
export function Panel(): () => string { const cb = () => "cb"; kept = cb; return cb; }
export function callKept(): string { return (kept as () => string)(); }
`,
      },
      [A],
    );
    const run = app.instance.runLifetime();
    const panel = app.instance.invoke(`${A}#Panel`, [], frameFixture(), run).value as () => string;
    expect(panel()).toBe("cb");
    expect(app.call(`${A}#callKept`)).toBe("cb");
    run.retire();
    expect(run.active).toBe(false);
    const refusal = {
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    };
    expect(caught(() => panel())).toMatchObject(refusal);
    // Reached as a value from another run, too.
    expect(caught(() => app.call(`${A}#callKept`))).toMatchObject(refusal);
    // A lifetime of another instance is refused.
    const other = await start({ [A]: `export function f(): number { return 1; }\n` }, [A]);
    expect(
      caught(() =>
        app.instance.invoke(`${A}#Panel`, [], frameFixture(), other.instance.runLifetime()),
      ),
    ).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
  });

  it("an update applies only to the revision it was prepared from", async () => {
    const running = `export function f(): string { return "R"; }\n`;
    const app = await start({ [A]: running }, [A]);
    const target = await linked({ [A]: running.replace(`"R"`, `"T"`) }, [A]);
    const first = app.prepare(target);
    const stale = app.prepare(target);
    app.apply(first);
    expect(caught(() => app.apply(stale))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    first.commit();
    expect(caught(() => app.apply(stale))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(app.call(`${A}#f`)).toBe("T");
  });

  it("a changed function re-evaluates the unchanged consts initialized by calling it and re-runs components calling it", async () => {
    const running = `function makeHandler(): () => string { return () => "R"; }
function compute(n: number): number { return n + 1; }
const handler = makeHandler();
const total = compute(5);
export function get(): string { return handler() + ":" + total; }
export function View() { return <p>{compute(1)}</p>; }
export function Plain() { return <p>plain</p>; }
`;
    const target = running.replace(`() => "R"`, `() => "T"`).replace("n + 1", "n + 100");
    const app = await start({ [A]: running }, [A]);
    expect(app.call(`${A}#get`)).toBe("R:6");
    const update = app.prepare(await linked({ [A]: target }, [A]));
    expect(update.diff).toEqual({
      changed: [
        { modulePath: A, localName: "makeHandler" },
        { modulePath: A, localName: "compute" },
      ],
      removed: [],
      // `get` calls them too, but reads live on each call: it is not re-evaluated.
      affected: [
        { modulePath: A, localName: "handler" },
        { modulePath: A, localName: "total" },
        { modulePath: A, localName: "View" },
      ],
      reevaluated: [
        { modulePath: A, declaration: "handler" },
        { modulePath: A, declaration: "total" },
      ],
    });
    app.apply(update);
    update.commit();
    // What a fresh instance of the target computes.
    expect(app.call(`${A}#get`)).toBe("T:105");
    expect((await start({ [A]: target }, [A])).call(`${A}#get`)).toBe("T:105");
  });

  it("a closure a re-evaluated declaration's initializer created refuses once the update commits; the declaration's own closure follows its redirect", async () => {
    // The annotated arrow stays a `const` declaration (an unannotated one normalizes to a function).
    const running = `const api = { load: (): number => { return 1; } };
const handler: () => string = () => "R";
export function method(): () => number { return api.load; }
export function own(): () => string { return handler; }
export function read(): number { return api.load(); }
`;
    const target = running.replace("return 1;", "return 2;").replace(`() => "R"`, `() => "T"`);
    const app = await start({ [A]: running }, [A]);
    const heldMethod = app.call(`${A}#method`) as () => number;
    const heldOwn = app.call(`${A}#own`) as () => string;
    expect(heldMethod()).toBe(1);
    const reverted = app.prepare(await linked({ [A]: target }, [A]));
    app.apply(reverted);
    reverted.revert();
    // A revert keeps the running declarations' lifetimes.
    expect(heldMethod()).toBe(1);
    expect(heldOwn()).toBe("R");
    const update = app.prepare(await linked({ [A]: target }, [A]));
    app.apply(update);
    update.commit();
    // `api.load` of the superseded `api` would run revision R's body: it refuses.
    expect(caught(() => heldMethod())).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    });
    // `handler`'s old closure was created under the retired lifetime too, but it is the
    // declaration's own: it redirects to its successor, which runs.
    const oldOwn = app.exposed.find((candidate) => app.handles.get(candidate) === heldOwn);
    expect(app.instance.supersededRefusal(oldOwn)).toBeUndefined();
    expect(heldOwn()).toBe("T");
    expect(app.call(`${A}#read`)).toBe(2);
  });

  it("a closure of no module this instance holds or recorded as departed is a fault, not a refusal", async () => {
    const source = `export function own(): () => string { return () => "x"; }\n`;
    const app = await start({ [A]: source }, [A]);
    const other = await start({ [A]: source }, [A]);
    const held = other.call(`${A}#own`) as () => string;
    const foreign = other.exposed.find((candidate) => other.handles.get(candidate) === held);
    expect(foreign).toBeDefined();
    expect(caught(() => app.instance.supersededRefusal(foreign))).toMatchObject({
      message: expect.stringContaining("closure has no module evaluator"),
    });
  });

  it("an async body a committed update replaced refuses to resume; an unchanged one resumes", async () => {
    const running = `export async function run(p: Promise<string>): Promise<string> { const v = await p; return "R" + v; }
export async function keep(p: Promise<string>): Promise<string> { const v = await p; return "K" + v; }
`;
    const app = await start({ [A]: running }, [A]);
    let resolve!: (value: string) => void;
    const gate = new Promise<string>((done) => {
      resolve = done;
    });
    const replaced = app.call(`${A}#run`, gate) as Promise<string>;
    const unchanged = app.call(`${A}#keep`, gate) as Promise<string>;
    const update = app.prepare(await linked({ [A]: running.replace(`"R" + v`, `"T" + v`) }, [A]));
    app.apply(update);
    update.commit();
    resolve("!");
    await expect(replaced).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    });
    await expect(unchanged).resolves.toBe("K!");
    await expect(app.call(`${A}#run`, Promise.resolve("?")) as Promise<string>).resolves.toBe("T?");
  });

  it("a generator kept across a body edit of its function refuses to resume; one created after the edit runs the new body", async () => {
    const running = `export function* items(): Generator<string> { yield "R1"; yield "R2"; }
export function make(): Generator<string> { return items(); }
`;
    const app = await start({ [A]: running }, [A]);
    const kept = app.call(`${A}#make`) as Generator<string>;
    expect(kept.next()).toEqual({ value: "R1", done: false });
    const update = app.prepare(await linked({ [A]: running.replace(/"R/g, `"T`) }, [A]));
    app.apply(update);
    update.commit();
    const refusal = caught(() => kept.next());
    expect(refusal).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    });
    expect(isContinuationRefusal(refusal)).toBe(true);
    expect([...(app.call(`${A}#make`) as Generator<string>)]).toEqual(["T1", "T2"]);
  });

  it("hands a retired continuation's refusal and its call's promise to the profile's hook", async () => {
    const running = `export async function run(p: Promise<string>): Promise<string> { const v = await p; return "R" + v; }
export function make(): () => string { return () => "cb"; }
`;
    const seen: { refusal: Error; promise: Promise<unknown> }[] = [];
    const app = await start(
      { [A]: running },
      [A],
      {},
      {
        continuationRefused: (refusal, promise) => {
          seen.push({ refusal, promise });
        },
      },
    );
    let resolve!: (value: string) => void;
    const replaced = app.call(
      `${A}#run`,
      new Promise<string>((done) => {
        resolve = done;
      }),
    ) as Promise<string>;
    const run = app.instance.runLifetime();
    const callback = app.instance.invoke(`${A}#make`, [], frameFixture(), run)
      .value as () => string;
    const update = app.prepare(await linked({ [A]: running.replace(`"R" + v`, `"T" + v`) }, [A]));
    app.apply(update);
    update.commit();
    resolve("!");
    await expect(replaced).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.promise).toBe(replaced);
    expect(isContinuationRefusal(seen[0]!.refusal)).toBe(true);
    expect(await replaced.catch((error: unknown) => error)).toBe(seen[0]!.refusal);
    // A retired run's callback refuses as before: not a continuation, and not handed to the hook.
    run.retire();
    const retired = caught(() => callback());
    expect(retired).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
    expect(isContinuationRefusal(retired)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("a let or var a function initializes passes a changed callee on to the consts calling it", async () => {
    const running = `function helper(): string { return "R"; }
let handler = () => helper();
const got = handler();
export function read(): string { return got; }
`;
    const app = await start({ [A]: running }, [A]);
    const update = app.prepare(
      await linked({ [A]: running.replace(`return "R"`, `return "T"`) }, [A]),
    );
    expect(update.diff.affected).toEqual([{ modulePath: A, localName: "got" }]);
    app.apply(update);
    update.commit();
    expect(app.call(`${A}#read`)).toBe("T");
  });

  it("closures an update creates are bound to its revision lifetime: a revert retires them, a commit keeps them", async () => {
    const running = `function makeHandler(): () => string { return () => "R"; }
const handler = makeHandler();
export function current(): () => string { return handler; }
`;
    const target = running.replace(`"R"`, `"T"`);
    const app = await start({ [A]: running }, [A]);
    const reverted = app.prepare(await linked({ [A]: target }, [A]));
    reverted.apply((run) => run(frameFixture()), app.instance.runLifetime());
    // A host kept the target's closure while the attempt was applied.
    const kept = app.call(`${A}#current`) as () => string;
    expect(kept()).toBe("T");
    reverted.revert();
    // It cannot run target code against the running revision's bindings.
    expect(caught(() => kept())).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
    expect((app.call(`${A}#current`) as () => string)()).toBe("R");

    const committed = app.prepare(await linked({ [A]: target }, [A]));
    committed.apply((run) => run(frameFixture()), app.instance.runLifetime());
    const live = app.call(`${A}#current`) as () => string;
    committed.commit();
    expect(live()).toBe("T");
  });

  it("an application image change alone is no roster change: the update applies and externals keep resolving; a changed row still refuses", async () => {
    const running = `import { tick } from "app";
export function read(): string { return "r " + tick(); }
`;
    const I1 = { releaseImageId: `b3:${"1".repeat(64)}` };
    // An accepted source edit outside the record: a new image id.
    const I2 = { releaseImageId: `b3:${"2".repeat(64)}` };
    const app = await start({ [A]: running }, [A], { tick: () => 1 }, {}, I1);
    expect(app.call(`${A}#read`)).toBe("r 1");
    const update = app.prepare(await linked({ [A]: running.replace(`"r "`, `"t "`) }, [A], I2));
    expect(update.diff.changed).toEqual([{ modulePath: A, localName: "read" }]);
    app.apply(update);
    update.commit();
    expect(app.call(`${A}#read`)).toBe("t 1");

    const refused = async (source: string, image: ImageTarget) =>
      prepareRelaxedInstanceUpdate(app.instance, await linked({ [A]: source }, [A], image));
    // Another call ABI for the same import, and a new import, are roster changes.
    expect(await refused(running, { ...I2, callAbi: "live-value/1" })).toMatchObject({
      ok: false,
      reason: "roster-changed",
    });
    expect(
      await refused(
        running
          .replace("import { tick }", "import { tick, label }")
          .replace("tick();", "tick() + String(label);"),
        I2,
      ),
    ).toMatchObject({ ok: false, reason: "roster-changed" });
    // The same import, export name and ABI declared by another module of the partition;
    // without that one difference the update prepares.
    expect(await refused(running, { ...I2, targetModulePath: "other.ts" })).toMatchObject({
      ok: false,
      reason: "roster-changed",
    });
    expect(await refused(running, I2)).toMatchObject({ ok: true });
  });

  it("adds a module in place: an unrelated module keeps its state, the new one initializes in the target's order; a revert restores", async () => {
    const running = `let count = 0;
export function bump(): number { count += 1; return count; }
export function peek(): number { return count; }
`;
    // Load-time code that reads retained state and writes only its own.
    const added = `import { peek } from "./a";
let seen = 0;
const initial = peek();
export function extra(): string { seen += 1; return initial + "/" + peek() + "/" + seen; }
`;
    const B = "b.tsx";
    const app = await start({ [A]: running }, [A]);
    expect(app.call(`${A}#bump`)).toBe(1);
    const target = await linked({ [A]: running, [B]: added }, [A, B]);

    const reverted = app.prepare(target);
    expect(reverted.diff).toEqual({
      changed: ["seen", "initial", "extra"].map((localName) => ({ modulePath: B, localName })),
      removed: [],
      affected: [],
      reevaluated: [
        { modulePath: B, declaration: "seen" },
        { modulePath: B, declaration: "initial" },
      ],
    });
    app.apply(reverted);
    expect(app.call(`${B}#extra`)).toBe("1/1/1");
    reverted.revert();
    expect(caught(() => app.call(`${B}#extra`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(app.call(`${A}#bump`)).toBe(2);

    const update = app.prepare(target);
    app.apply(update);
    update.commit();
    // `count` survived; `initial` read it during the new module's initialization.
    expect(app.call(`${B}#extra`)).toBe("2/2/1");
    expect(app.call(`${A}#bump`)).toBe(3);
    expect(app.call(`${B}#extra`)).toBe("2/3/2");
  });

  // Kept code may already have read the retained state an added module writes at load; a fresh
  // start runs the added module first. The update guard stops the added module's write.
  it("falls back when an added module writes a retained module's state at load", async () => {
    const running = `let kept: (() => number) | undefined;
export const seen: string[] = [];
export const snap = seen.length;
export function keep(callback: () => number): void { kept = callback; }
`;
    const app = await start({ [A]: running }, [A]);
    for (const [added, write] of [
      ["keep(() => 1);", `${A}#kept`],
      ['seen.push("b");', `${A}#seen`],
    ] as const) {
      const target = await linked(
        { [A]: running, "b.tsx": `import { keep, seen } from "./a";\n${added}\n` },
        [A, "b.tsx"],
      );
      expect(applyInPlace(app.instance, target)).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `b.tsx@0 writes ${write}`,
      });
    }
  });

  it("removes a module in place: its declarations are removed and its cells retire at commit, not before", async () => {
    const running = `let count = 0;
export function bump(): number { count += 1; return count; }
export function call(callback: () => number): number { return callback(); }
`;
    const B = "b.tsx";
    const files = {
      [A]: running,
      // Load-time code that writes only its own module's state retires with the module.
      [B]: `import { bump } from "./a";\nlet seen = 7;\nconst log: number[] = [];\nlog.push(seen);\nexport function reader(): () => number { return () => seen + log.length - 1; }\nexport function counted(): number { return bump(); }\n`,
    };
    const app = await start(files, [A, B]);
    expect(app.call(`${A}#bump`)).toBe(1);
    const held = app.call(`${B}#reader`) as () => number;
    expect(held()).toBe(7);
    const target = await linked({ [A]: running }, [A]);

    const reverted = app.prepare(target);
    expect(reverted.diff.removed).toEqual(
      ["seen", "log", "reader", "counted"].map((localName) => ({ modulePath: B, localName })),
    );
    app.apply(reverted);
    expect(caught(() => app.call(`${B}#reader`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    reverted.revert();
    expect(held()).toBe(7);
    expect(app.call(`${A}#call`, held)).toBe(7);

    const update = app.prepare(target);
    app.apply(update);
    update.commit();
    expect(app.call(`${A}#bump`)).toBe(2);
    expect(caught(() => app.call(`${B}#reader`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    // No cell of the removed module stays readable, wherever its closures were kept.
    expect(caught(() => held())).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
  });

  it("a JSON.parse reviver at load is handed every argument, its context included", async () => {
    const app = await start(
      {
        [A]: `const s = JSON.parse('{"a":12}', (k: string, v: unknown, ctx?: { source?: string }) => (k === "a" ? ctx?.source ?? "none" : v)).a;\nexport function state(): unknown { return s; }\n`,
      },
      [A],
    );
    expect(app.call(`${A}#state`)).toBe("12");
  });

  // A fresh start of the target never runs the removed module, so state it wrote at load in a
  // retained module would survive only in place.
  it.each([
    ["a statement", "keep(() => 7);", "removed module b.tsx: b.tsx@0 writes a.tsx#kept"],
    [
      "an initializer",
      "const done = keep(() => 7);",
      "removed module b.tsx: b.tsx#done writes a.tsx#kept",
    ],
    [
      "a statement through a helper",
      "function register() { keep(() => 7); }\nregister();",
      "removed module b.tsx: b.tsx@0 writes a.tsx#kept",
    ],
    [
      "a push into a retained array",
      'registry.push("b");',
      "removed module b.tsx: b.tsx@0 writes a.tsx#registry",
    ],
  ])(
    "falls back when a removed module's %s wrote a retained module's state",
    async (_label, statement, detail) => {
      const running = `let kept: (() => number) | undefined;
export const registry: string[] = [];
export function keep(callback: () => number): void { kept = callback; }
export function callKept(): number | undefined { return kept?.(); }
`;
      const B = "b.tsx";
      const app = await start(
        { [A]: running, [B]: `import { keep, registry } from "./a";\n${statement}\n` },
        [A, B],
      );
      const before = app.call(`${A}#callKept`);
      const refused = prepareRelaxedInstanceUpdate(
        app.instance,
        await linked({ [A]: running }, [A]),
      );
      expect(refused).toEqual({ ok: false, reason: "module-state-written", detail });
      expect(app.call(`${A}#callKept`)).toBe(before);
    },
  );

  it("an added module whose initialization throws rolls the whole update back", async () => {
    const running = `let count = 0;\nexport function bump(): number { count += 1; return count; }\n`;
    const B = "b.tsx";
    const app = await start({ [A]: running }, [A]);
    expect(app.call(`${A}#bump`)).toBe(1);
    const update = app.prepare(
      await linked(
        {
          [A]: running.replace("count += 1", "count += 10"),
          [B]: `const broken = (null as unknown as { x: number }).x;\nexport function extra(): number { return broken; }\n`,
        },
        [A, B],
      ),
    );
    expect(() => app.apply(update)).toThrow();
    expect(caught(() => app.call(`${B}#extra`))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(app.call(`${A}#bump`)).toBe(2);
  });

  it("refreshes a recreated external against the running revision: its readers re-evaluate or re-run, through functions too", async () => {
    const running = `import { tick } from "app";
const held = tick;
let kept = tick;
function readTick(): number { return tick(); }
const viaFunction = () => readTick();
export function read(): string { return held() + "/" + kept() + "/" + readTick(); }
export function View() { return <p>{held()}</p>; }
export function Indirect() { return <p>{viaFunction()}</p>; }
export function Other() { return <p>other</p>; }
`;
    const values: Record<string, unknown> = { tick: () => 1 };
    const app = await start({ [A]: running }, [A], values);
    expect(app.call(`${A}#read`)).toBe("1/1/1");
    // The application re-ran the module that owns `tick`: the binding now holds a new value.
    values.tick = () => 2;
    const target = await linked({ [A]: running }, [A]);
    const prepared = prepareRelaxedInstanceUpdate(app.instance, target, {
      changedExternals: [{ modulePath: A, localName: "tick" }],
    });
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff).toEqual({
      changed: [],
      removed: [],
      // `kept` is a `let`: state, kept. Functions read live and are not re-evaluated, but a
      // component calling one re-runs.
      affected: [
        { modulePath: A, localName: "held" },
        { modulePath: A, localName: "View" },
        { modulePath: A, localName: "Indirect" },
      ],
      reevaluated: [{ modulePath: A, declaration: "held" }],
    });
    app.apply(prepared.update);
    prepared.update.commit();
    expect(app.call(`${A}#read`)).toBe("2/1/2");
    // Only an external import can be refreshed.
    expect(
      caught(() =>
        prepareRelaxedInstanceUpdate(app.instance, target, {
          changedExternals: [{ modulePath: A, localName: "held" }],
        }),
      ),
    ).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
  });

  describe("classes", () => {
    const STORE = `const RATE = 2;
function unit(): string { return "x"; }
export class Store {
  static rate = 1;
  n = 0;
  add(): string { this.n += 1; return this.n + unit(); }
}
export const store = new Store();
export function add(): string { return store.add(); }
export function rate(): number { return RATE; }
`;

    const STATIC = STORE.replace("static rate = 1", "static rate = RATE");
    it.each([
      {
        label: "an edited method",
        running: STORE,
        target: STORE.replace("+= 1", "+= 10"),
        name: "Store",
      },
      {
        label: "an added class",
        running: STORE,
        target: `${STORE}export class Extra {}\n`,
        name: "Extra",
      },
      {
        label: "a removed class",
        running: `${STORE}class Extra {}\n`,
        target: STORE,
        name: "Extra",
      },
      // The class is unchanged; a value its static initializer read when minted changed.
      {
        label: "a static initializer reading a changed value",
        running: STATIC,
        target: STATIC.replace("RATE = 2", "RATE = 3"),
        name: "Store",
      },
    ])(
      "$label refuses an in-place update with class-changed",
      async ({ running, target, name }) => {
        const app = await start({ [A]: running }, [A]);
        expect(
          prepareRelaxedInstanceUpdate(app.instance, await linked({ [A]: target }, [A])),
        ).toEqual({ ok: false, reason: "class-changed", detail: `${A}#${name}` });
      },
    );

    it("a reset class refuses class-changed; a class in an added module initializes in place", async () => {
      const app = await start({ [A]: STORE }, [A]);
      const unchanged = await linked({ [A]: STORE }, [A]);
      expect(
        prepareRelaxedInstanceUpdate(app.instance, unchanged, {
          resetDeclarations: [{ modulePath: A, localName: "Store" }],
        }),
      ).toEqual({ ok: false, reason: "class-changed", detail: `${A}#Store` });
      const update = app.prepare(
        await linked(
          {
            [A]: STORE,
            "b.tsx": `export class Other { tag = "other"; }\nexport function other(): string { return new Other().tag; }\n`,
          },
          [A, "b.tsx"],
        ),
      );
      app.apply(update);
      update.commit();
      expect(app.call("b.tsx#other")).toBe("other");
    });

    it("a class in a removed module refuses class-changed, though it moves to an added module", async () => {
      const app = await start({ [A]: STORE, "b.tsx": "export class Moved {}\n" }, [A, "b.tsx"]);
      const target = await linked({ [A]: STORE, "c.tsx": "export class Moved {}\n" }, [A, "c.tsx"]);
      expect(prepareRelaxedInstanceUpdate(app.instance, target)).toEqual({
        ok: false,
        reason: "class-changed",
        detail: "b.tsx#Moved",
      });
    });

    it.each([
      {
        label: "a function a field initializer calls",
        running: "function initial(): number { return 1; }\n",
        target: "function initial(): number { return 2; }\n",
        field: "initial()",
        changed: "initial",
      },
      {
        label: "a const a field initializer reads",
        running: "const initial = 1;\n",
        target: "const initial = 2;\n",
        field: "initial",
        changed: "initial",
      },
    ])(
      "$label re-evaluates the instances module code constructed; a subclass stays in place",
      async ({ running, target, field, changed }) => {
        const module = (head: string) => `${head}export class Store { n = ${field}; }
export class Sub extends Store {}
export const store = new Store();
export const sub = new Sub();
export function read(): number { return store.n * 10 + sub.n; }
`;
        const app = await start({ [A]: module(running) }, [A]);
        expect(app.call(`${A}#read`)).toBe(11);
        const update = app.prepare(await linked({ [A]: module(target) }, [A]));
        expect(update.diff.changed).toEqual([{ modulePath: A, localName: changed }]);
        expect(update.diff.affected).toEqual([
          { modulePath: A, localName: "store" },
          { modulePath: A, localName: "sub" },
        ]);
        app.apply(update);
        update.commit();
        expect(app.call(`${A}#read`)).toBe(22);
      },
    );

    it("an edit elsewhere stays in place: the instance keeps its class and state", async () => {
      const app = await start({ [A]: STORE }, [A]);
      expect(app.call(`${A}#add`)).toBe("1x");
      const update = app.prepare(await linked({ [A]: STORE.replace("RATE = 2", "RATE = 3") }, [A]));
      expect(update.diff).toMatchObject({
        changed: [{ modulePath: A, localName: "RATE" }],
        affected: [],
      });
      app.apply(update);
      update.commit();
      expect(app.call(`${A}#add`)).toBe("2x");
      expect(app.call(`${A}#rate`)).toBe(3);
    });

    it("a function a method calls re-evaluates the instance module code constructed, as a reader that called it", async () => {
      const app = await start({ [A]: STORE }, [A]);
      expect(app.call(`${A}#add`)).toBe("1x");
      const update = app.prepare(await linked({ [A]: STORE.replace(`"x"`, `"y"`) }, [A]));
      expect(update.diff).toMatchObject({
        changed: [{ modulePath: A, localName: "unit" }],
        affected: [{ modulePath: A, localName: "store" }],
      });
      app.apply(update);
      update.commit();
      expect(app.call(`${A}#add`)).toBe("1y");
    });
  });
  describe("enums", () => {
    const FLAGS = `export enum Color { Red, Green = 4, Blue, Mixed = Blue * 2 + Color["Red"] }
export const enum Mode { On = "on", Off = "off" }
`;
    const MAIN = `import { Color, Mode } from "./b.tsx";
const label = "n";
export function read(): unknown[] {
  return [Color.Blue, Color[4], Color.Mixed, Mode.Off, Object.keys(Mode), label];
}
`;

    it("an imported enum is the object TypeScript emits; an edit elsewhere stays in place", async () => {
      const app = await start({ "b.tsx": FLAGS, [A]: MAIN }, ["b.tsx", A]);
      const expected = [5, "Green", 10, "off", ["On", "Off"]];
      expect(app.call(`${A}#read`)).toEqual([...expected, "n"]);
      const update = app.prepare(
        await linked({ "b.tsx": FLAGS, [A]: MAIN.replace('"n"', '"m"') }, ["b.tsx", A]),
      );
      app.apply(update);
      update.commit();
      expect(app.call(`${A}#read`)).toEqual([...expected, "m"]);
    });

    it.each([
      { label: "an edited enum", target: FLAGS.replace("Green = 4", "Green = 6"), name: "Color" },
      {
        label: "a removed enum",
        target: FLAGS.replace(/export const enum Mode.*\n/u, ""),
        name: "Mode",
      },
      { label: "an added enum", target: `${FLAGS}export enum Extra { A }\n`, name: "Extra" },
    ])("$label refuses an in-place update with class-changed", async ({ target, name }) => {
      const app = await start({ "b.tsx": FLAGS }, ["b.tsx"]);
      expect(
        prepareRelaxedInstanceUpdate(app.instance, await linked({ "b.tsx": target }, ["b.tsx"])),
      ).toEqual({ ok: false, reason: "class-changed", detail: `b.tsx#${name}` });
    });
  });
  describe("declare global", () => {
    // A module statement initialization runs, keyed by its ordinal among such statements.
    const BASE = `const seen: string[] = ["a"];
seen.push("init");
export function read(): string { return seen.join(); }
`;
    const GLOBAL = "declare global {\n  interface Window { tally: number }\n}\n";

    it("adding, editing or removing a declare global block updates in place; state stays", async () => {
      const app = await start({ [A]: BASE }, [A]);
      expect(app.call(`${A}#read`)).toBe("a,init");
      for (const source of [
        `${GLOBAL}${BASE}`,
        `${GLOBAL.replace("tally: number", "tally: string")}${BASE}`,
        BASE,
      ]) {
        expect(applyInPlace(app.instance, await linked({ [A]: source }, [A]))).toEqual({
          ok: true,
        });
        expect(app.call(`${A}#read`)).toBe("a,init");
      }
    });
  });
});

/**
 * An in-place update re-runs only the initializers it re-evaluates and never replays a module
 * statement that declares nothing, so a load-time write to kept module state must either come
 * out as a fresh start of the target leaves it, or the update falls back to a fresh instance.
 */
describe("Program in-place update: load-time state writes", () => {
  const READ = `export function read(): string { return JSON.stringify(state()); }\n`;
  /** `running` with `const k = 1;` and the target with `const k = 2;`. */
  const edited = (
    label: string,
    source: string,
    detail: string,
    values?: () => Readonly<Record<string, unknown>>,
  ) => ({
    label,
    running: `${source}\n${READ}`,
    target: `${source.replace("const k = 1;", "const k = 2;")}\n${READ}`,
    detail,
    ...(values === undefined ? {} : { values }),
  });
  const signal = (value: unknown) => {
    let current = value;
    return [() => current, (next: unknown) => (current = next)];
  };
  const fallsBack: readonly {
    readonly label: string;
    readonly running: string;
    readonly target: string;
    readonly detail: string;
    readonly values?: () => Readonly<Record<string, unknown>>;
  }[] = [
    {
      label: "a member write statement on a re-evaluated const",
      running: `const seen: string[] = ["a"];\nseen[1] = "init";\nfunction state() { return seen; }\n${READ}`,
      target: `const seen: string[] = ["b"];\nseen[1] = "init";\nfunction state() { return seen; }\n${READ}`,
      detail: `a module statement of ${A} reads ${A}#seen`,
    },
    {
      label: "a mutating call statement on a re-evaluated const",
      running: `const seen: string[] = ["a"];\nseen.push("init");\nfunction state() { return seen; }\n${READ}`,
      target: `const seen: string[] = ["b"];\nseen.push("init");\nfunction state() { return seen; }\n${READ}`,
      detail: `a module statement of ${A} reads ${A}#seen`,
    },
    {
      label: "a host Map mutator statement on a re-evaluated const",
      running: `const m = new Map([["x", 0]]);\nm.set("a", 1);\nfunction state() { return [...m]; }\n${READ}`,
      target: `const m = new Map([["y", 0]]);\nm.set("a", 1);\nfunction state() { return [...m]; }\n${READ}`,
      detail: `a module statement of ${A} reads ${A}#m`,
    },
    edited(
      "a re-evaluated initializer resuming a kept generator",
      `function* count() { yield 1; yield 2; }\nconst it = count();\nconst k = 1;\nconst n = [...it].length + k;\nfunction state() { return n; }`,
      `${A}#n initializer writes ${A}#it at load`,
    ),
    {
      label: "a statement calling a changed function",
      running: `let count = 0;\nfunction init() { count += 1; }\ninit();\nfunction state() { return count; }\n${READ}`,
      target: `let count = 0;\nfunction init() { count += 2; }\ninit();\nfunction state() { return count; }\n${READ}`,
      detail: `a module statement of ${A} reads ${A}#init`,
    },
    {
      label: "a re-evaluated initializer whose helper bumps a kept let",
      running: `let count = 0;\nfunction bump() { count += 1; return count; }\nconst n = bump() + 0;\nfunction state() { return [count, n]; }\n${READ}`,
      target: `let count = 0;\nfunction bump() { count += 1; return count; }\nconst n = bump() + 100;\nfunction state() { return [count, n]; }\n${READ}`,
      detail: `${A}#n initializer writes ${A}#count at load`,
    },
    {
      label: "a re-evaluated initializer whose helper writes a kept array",
      running: `const seen: string[] = [];\nfunction add(v: string) { seen[0] = v; return v; }\nconst n = add("a");\nfunction state() { return seen; }\n${READ}`,
      target: `const seen: string[] = [];\nfunction add(v: string) { seen[0] = v; return v; }\nconst n = add("b");\nfunction state() { return seen; }\n${READ}`,
      detail: `${A}#n initializer writes ${A}#seen.0 at load`,
    },
    {
      label: "a re-evaluated initializer calling a mutator on a kept array",
      running: `const seen: string[] = [];\nconst n = seen.push("a");\nfunction state() { return seen; }\n${READ}`,
      target: `const seen: string[] = [];\nconst n = seen.push("b");\nfunction state() { return seen; }\n${READ}`,
      detail: `${A}#n initializer writes ${A}#seen at load`,
    },
    {
      label: "an initializer that starts writing kept state",
      running: `let count = 0;\nfunction bump() { count += 1; return count; }\nconst n = 1;\nconst later = count;\nfunction state() { return [count, n, later]; }\n${READ}`,
      target: `let count = 0;\nfunction bump() { count += 1; return count; }\nconst n = bump();\nconst later = count;\nfunction state() { return [count, n, later]; }\n${READ}`,
      detail: `${A}#n writes ${A}#count`,
    },
    {
      label: "a re-evaluated call of a function a re-evaluated record holds",
      running: `let count = 0;\nconst k = 1;\nconst store = { k, inc: () => { count += 1; return count; } };\nconst r = store.inc();\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nconst k = 2;\nconst store = { k, inc: () => { count += 1; return count; } };\nconst r = store.inc();\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a re-evaluated call of a method a re-evaluated record holds, through this",
      running: `let count = 0;\nconst k = 1;\nconst store = { k, inc() { return this.bump(); }, bump() { count += 1; return count; } };\nconst r = store.inc();\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nconst k = 2;\nconst store = { k, inc() { return this.bump(); }, bump() { count += 1; return count; } };\nconst r = store.inc();\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a re-evaluated call of a function a re-evaluated array holds",
      running: `let count = 0;\nconst k = 1;\nconst fns = [() => { count += 1; return count; }, k];\nconst r = (fns[0] as any)();\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nconst k = 2;\nconst fns = [() => { count += 1; return count; }, k];\nconst r = (fns[0] as any)();\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a member read of an object a call made, which may run a getter",
      running: `let count = 0;\nconst o: any = Object.defineProperty({}, "v", { get: () => { count += 1; return 1; } });\nconst k = 1;\nconst r = o.v + k;\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nconst o: any = Object.defineProperty({}, "v", { get: () => { count += 1; return 1; } });\nconst k = 2;\nconst r = o.v + k;\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a converted member read of an object a statement wrote, which may run valueOf",
      running: `let count = 0;\nconst seen: any[] = [];\nseen[0] = { valueOf: () => { count += 1; return 1; } };\nconst k = 1;\nconst r = seen[0] + k;\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nconst seen: any[] = [];\nseen[0] = { valueOf: () => { count += 1; return 1; } };\nconst k = 2;\nconst r = seen[0] + k;\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a call of a let a load-time statement reassigned",
      running: `let count = 0;\nlet cb = () => 0;\ncb = () => { count += 1; return count; };\nconst r = cb() + 1;\nfunction state() { return [count, r]; }\n${READ}`,
      target: `let count = 0;\nlet cb = () => 0;\ncb = () => { count += 1; return count; };\nconst r = cb() + 2;\nfunction state() { return [count, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#count at load`,
    },
    {
      label: "a static method of a class, which may write the class",
      running: `class C { static inc() { (this as any).n = ((this as any).n ?? 0) + 1; return (this as any).n; } }\nconst r = C.inc() + 1;\nfunction state() { return [(C as any).n, r]; }\n${READ}`,
      target: `class C { static inc() { (this as any).n = ((this as any).n ?? 0) + 1; return (this as any).n; } }\nconst r = C.inc() + 2;\nfunction state() { return [(C as any).n, r]; }\n${READ}`,
      detail: `${A}#r initializer writes ${A}#C.n at load`,
    },
    {
      label: "a kept let whose initializer called a function writing a re-evaluated const",
      running: `const k = 1;\nconst seen: any[] = [k];\nfunction add() { seen[seen.length] = "x"; return 1; }\nlet n = add();\nfunction state() { return [seen, n]; }\n${READ}`,
      target: `const k = 2;\nconst seen: any[] = [k];\nfunction add() { seen[seen.length] = "x"; return 1; }\nlet n = add();\nfunction state() { return [seen, n]; }\n${READ}`,
      detail: `kept ${A}#n initializer reads ${A}#add`,
    },
    {
      label: "a kept let whose initializer wrote a re-evaluated const",
      running: `const k = 1;\nconst seen: any[] = [k];\nlet n = (seen[seen.length] = "x");\nfunction state() { return [seen, n]; }\n${READ}`,
      target: `const k = 2;\nconst seen: any[] = [k];\nlet n = (seen[seen.length] = "x");\nfunction state() { return [seen, n]; }\n${READ}`,
      detail: `kept ${A}#n initializer reads ${A}#seen`,
    },
    edited(
      "a converted member of a literal holding an object with an authored toString",
      `let count = 0;\nconst other = { toString() { count += 1; return "o"; } };\nconst config = { o: other };\nconst k = 1;\nconst r = \`\${config.o}\${k}\`;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer writes ${A}#count at load`,
    ),
    edited(
      "a conversion through ??",
      `let count = 0;\nconst other = { toString() { count += 1; return "o"; } };\nconst config = { o: other };\nconst k = 1;\nconst r = String(config.o ?? "") + k;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer writes ${A}#count at load`,
    ),
    edited(
      "a constructor of a class with statics writing kept state",
      `let count = 0;\nclass C { static tag = "c"; constructor() { count += 1; } }\nconst k = 1;\nconst r = new C() && k;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer writes ${A}#count at load`,
    ),
    edited(
      "a method of an object a let was reassigned to",
      `let count = 0;\nlet api: any = null;\napi = { inc() { count += 1; return count; } };\nconst k = 1;\nconst r = api.inc() + k;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer writes ${A}#count at load`,
    ),
    edited(
      "a host call that may run a callback registered at load",
      `import { on, emit } from "bus";\nlet count = 0;\non(() => { count += 1; });\nconst k = 1;\nconst r = emit(k) + k;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer calls host function emit at load`,
      () => {
        const handlers: (() => void)[] = [];
        return {
          on: (f: () => void) => handlers.push(f),
          emit: () => handlers.map((f) => f()).length,
        };
      },
    ),
    edited(
      "a method call through a comma alias",
      `let count = 0;\nconst store = { inc() { count += 1; return count; } };\nconst s = (0, store);\nconst k = 1;\nconst r = s.inc() + k;\nfunction state() { return [count, r]; }`,
      `${A}#r initializer writes ${A}#count at load`,
    ),
    edited(
      "a component a module-level element renders",
      `let count = 0;\nfunction Bump(props: { v: number }) { count += 1; return <i>{props.v}</i>; }\nconst k = 1;\nconst el = <Bump v={k} />;\nfunction state() { return [count, typeof el]; }`,
      `${A}#el renders JSX`,
    ),
    edited(
      "a reassigned signal getter",
      `import { createSignal } from "solid-js";\nlet count = 0;\nlet [get, set] = createSignal(1);\nget = () => { count += 1; return 1; };\nconst k = 1;\nconst r = get() + k;\nfunction state() { return [count, r, typeof set]; }`,
      `${A}#r initializer writes ${A}#count at load`,
      () => ({ createSignal: signal }),
    ),
    edited(
      "a member of a kept object a later statement writes",
      `const st = { ready: false };\nconst k = 1;\nconst snap = st.ready ? 0 : k;\nst.ready = true;\nfunction state() { return [st, snap]; }`,
      `${A}#snap reads ${A}#st.ready before a later load-time statement wrote it`,
    ),
    edited(
      "a signal setter call",
      `import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst k = 1;\nconst r = (setCount(count() + 1), k);\nfunction state() { return [count(), r]; }`,
      `${A}#r initializer calls host function (anonymous) at load`,
      () => ({ createSignal: signal }),
    ),
    edited(
      "a package function call",
      `import { register } from "pkg";\nconst k = 1;\nconst r = register(k);\nfunction state() { return r; }`,
      `${A}#r initializer calls host function register at load`,
      () => ({
        register: function register(v: unknown) {
          return v;
        },
      }),
    ),
    {
      label: "a re-evaluated initializer that starts calling a signal setter",
      running: `import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst r = 1;\nfunction state() { return [count(), r]; }\n${READ}`,
      target: `import { createSignal } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst r = (setCount(5), 1);\nfunction state() { return [count(), r]; }\n${READ}`,
      detail: `${A}#r calls host function (anonymous)`,
      values: () => ({ createSignal: signal }),
    },
    edited(
      "a read of an object a later package call fills",
      `import { fill } from "pkg";\nconst m = new Map<string, number>();\nconst k = 1;\nconst r = (m.get("a") ?? 0) + k;\nfill(m);\nfunction state() { return r; }`,
      `${A}#r reads ${A}#m.get before a later load-time statement wrote it`,
      () => ({ fill: (m: Map<string, number>) => m.set("a", 5) }),
    ),
    edited(
      "a read of a host object a later statement writes through its method",
      `const d = new Date(0);\nconst k = 1;\nconst r = +d + k;\nd.setTime(5000);\nfunction state() { return r; }`,
      `${A}#r reads ${A}#d before a later load-time statement wrote it`,
    ),
    edited(
      "a kept iterator a re-evaluated initializer consumes",
      `const it = [1, 2, 3].values();\nconst k = 1;\nconst r = [...it].length + k;\nfunction state() { return r; }`,
      `${A}#r initializer writes ${A}#it at load`,
    ),
    edited(
      "a kept package iterator a re-evaluated initializer consumes",
      `import { tickets } from "pkg";\nconst it = tickets();\nconst k = 1;\nconst r = [...it].length + k;\nfunction state() { return r; }`,
      `${A}#r initializer writes ${A}#it at load`,
      () => ({
        tickets: () => {
          let n = 0;
          return {
            next: () => (n < 3 ? { done: false, value: n++ } : { done: true, value: undefined }),
            [Symbol.iterator]() {
              return this;
            },
          };
        },
      }),
    ),
    edited(
      "a conversion of an array a later statement pushes to",
      "const xs: number[] = [1];\nconst k = 1;\nconst r = `${xs}` + k;\nxs.push(5);\nfunction state() { return r; }",
      `${A}#r reads ${A}#xs before a later load-time statement wrote it`,
    ),
    edited(
      "a kept object a JSON.parse reviver returns",
      `const kept = { n: 0 };\nconst k = 1;\nconst r = (() => { const p = JSON.parse('{"a":1}', (key: string, v: unknown) => (key === "a" ? kept : v)); p.a.n++; return k; })();\nfunction state() { return [kept.n, r]; }`,
      `${A}#r initializer writes ${A}#kept.n at load`,
    ),
    edited(
      "a kept RegExp a string method advances",
      `const re = new RegExp("a", "g");\nconst k = 1;\nconst r = "aa".replace(re, "b") + k;\nfunction state() { return r; }`,
      `${A}#r initializer writes ${A}#re at load`,
    ),
    edited(
      "a host function handed to a reactive factory",
      `import { createSignal, createMemo } from "solid-js";\nconst [count, setCount] = createSignal(1);\nconst k = 1;\nconst m = createMemo(setCount as never, k);\nfunction state() { return [count(), typeof m]; }`,
      `${A}#m initializer hands host function (anonymous) to a reactive factory at load`,
      () => ({
        createSignal: signal,
        createMemo: (f: (v: unknown) => unknown, init: unknown) => {
          const v = f(init);
          return () => v;
        },
      }),
    ),
    edited(
      // With a registration journal it updates in place ("a registration journal" below).
      "a Router action declaration without a registration journal, which registers with the router",
      `import { action } from "@solidjs/router";\nconst k = 1;\nconst save = action(async (n: number) => n + k, "save");\nfunction state() { return typeof save; }`,
      `${A}#save initializer calls host function action at load`,
      () => ({
        action: function action(f: unknown) {
          return f;
        },
      }),
    ),
    // A host object is not walked, so a kept one that holds authored records falls back when read whole.
    edited(
      "a host array holding a record a later statement writes",
      `const o = { n: 1 };\nconst xs = Array.of(o);\nconst k = 1;\nconst r = JSON.stringify(xs) + k;\no.n = 2;\nfunction state() { return r; }`,
      `${A}#r reads ${A}#xs whole, which host code holds`,
    ),
    edited(
      "a record a host iterator yielded, its nested record written later",
      `const o = { inner: { n: 1 } };\nconst [p] = Array.of(o);\nconst k = 1;\nconst r = JSON.stringify(p) + k;\no.inner.n = 2;\nfunction state() { return r; }`,
      `${A}#r reads ${A}#o whole, which host code holds`,
    ),
    // A write to a host object runs its semantics: here it writes the buffer another view reads.
    edited(
      "a typed array read before a later write through another view of its buffer",
      `const buf = new ArrayBuffer(4);\nconst v = new Uint8Array(buf);\nconst w = new Float32Array(buf);\nconst k = 1;\nconst r = w[0] + k;\nv[3] = 64;\nfunction state() { return r; }`,
      `${A}#r reads ${A}#w.0 before a later load-time statement wrote it`,
    ),
    // A class is a function: a static read is a member read of it.
    edited(
      "a static field read before a later statement writes it",
      `class C { static n = 0; static get() { return C.n; } static set(v: number) { C.n = v; } }\nconst k = 1;\nconst r = C.get() + k;\nC.set(5);\nfunction state() { return r; }`,
      `${A}#r reads ${A}#C.n before a later load-time statement wrote it`,
    ),
    edited(
      "a private static field read before a later statement writes it",
      `class C { static #n = 0; static get() { return C.#n; } static set(v: number) { C.#n = v; } }\nconst k = 1;\nconst r = C.get() + k;\nC.set(5);\nfunction state() { return r; }`,
      `${A}#r reads ${A}#C.#n before a later load-time statement wrote it`,
    ),
    // A field defined on a kept object a constructor returned to \`super()\` is a write of it.
    edited(
      "a field a super() return override defines on a kept object",
      `class Thru { constructor(o: object) { return o; } }\nclass Stamp extends Thru { x = 0; static read(o: any) { return o.x; } }\nconst kept = {};\nconst k = 1;\nconst r = (new Stamp(kept), k);\nfunction state() { return [r, Stamp.read(kept)]; }`,
      `${A}#r initializer writes ${A}#kept.x at load`,
    ),
    edited(
      "a private field a super() return override defines on a kept object",
      `class Thru { constructor(o: object) { return o; } }\nclass Stamp extends Thru { #x = 0; static read(o: any) { return o.#x; } }\nconst kept = {};\nconst k = 1;\nconst r = (new Stamp(kept), k);\nfunction state() { return [r, Stamp.read(kept)]; }`,
      `${A}#r initializer writes ${A}#kept.#x at load`,
    ),
    {
      label: "a removed declaration whose initializer wrote kept state",
      running: `const seen: string[] = [];\nconst n = seen.push("a");\nfunction state() { return seen; }\n${READ}`,
      target: `const seen: string[] = [];\nfunction state() { return seen; }\n${READ}`,
      detail: `removed ${A}#n initializer writes ${A}#seen`,
    },
  ];

  // A private field is state of its object as a public field is: the guard reports both alike.
  it.each([
    ["a public field", "this.n"],
    ["a private field", "this.#n"],
  ])("a re-run that writes %s of a kept instance falls back", async (_label, member) => {
    const source = `class C { n = 0; #n = 0; inc() { ${member} += 1; return ${member}; } }
const kept = new C();
const k = 1;
const r = kept.inc() + k;
function state() { return r; }`;
    const { running, target } = edited(_label, source, "");
    const app = await start({ [A]: running }, [A]);
    const before = app.call(`${A}#read`);
    expect(applyInPlace(app.instance, await linked({ [A]: target }, [A]))).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#r initializer writes ${A}#kept.${member.slice("this.".length)} at load`,
    });
    // Nothing applied: the instance keeps running its revision.
    expect(app.call(`${A}#read`)).toBe(before);
  });

  it.each(fallsBack)(
    "$label falls back to a fresh instance",
    async ({ running, target, detail, values }) => {
      const app = await start({ [A]: running }, [A], values?.());
      const before = app.call(`${A}#read`);
      const view = await linked({ [A]: target }, [A]);
      expect(applyInPlace(app.instance, view)).toEqual({
        ok: false,
        reason: "module-state-written",
        detail,
      });
      // Nothing applied: the instance keeps running its revision.
      expect(app.call(`${A}#read`)).toBe(before);
    },
  );

  /**
   * A Router `action` re-runs only under the instance's registration journal
   * (`InstanceEnvironment.registrations`), which snapshots the registry, restores it on a revert
   * and drops what the update discards at its commit. Here a stand-in Router: `action` registers
   * its result by url; the journal's verdict is `conflict`'s.
   */
  describe("a registration journal", () => {
    const router = (
      conflict: (ledger: RegistrationLedger) => string | undefined = () => undefined,
    ) => {
      const registry = new Map<string, unknown>();
      const begun: string[] = [];
      /** What each load-time `action` call made, as the journal heard it after the call. */
      const loaded: unknown[] = [];
      const registrations: RegistrationJournal = {
        registered(made) {
          loaded.push([made, registry.get((made as { url: string }).url) === made]);
        },
        begin() {
          begun.push("begin");
          const saved = new Map(registry);
          return {
            restore() {
              registry.clear();
              for (const [key, value] of saved) registry.set(key, value);
            },
            verify: conflict,
            commit(superseded) {
              for (const [key, value] of registry) if (superseded.has(value)) registry.delete(key);
            },
          };
        },
      };
      const values = {
        action: (fn: (...args: unknown[]) => unknown, name: string) => {
          const made = Object.assign((...args: unknown[]) => fn(...args), {
            url: `https://action/${name}`,
          });
          registry.set(made.url, made);
          return made;
        },
        withOptimism: (made: object) => made,
      };
      return {
        registry,
        begun,
        loaded,
        registrations,
        values: { ...values, formAction: values.action },
      };
    };
    const ACTIONS = (k: number, extra = "") =>
      `import { action } from "@solidjs/router";\nimport { withOptimism } from "karst/reactive-data";\nconst k = ${k};\nexport const save = withOptimism(action(async (n: number) => n + k, "save"), { updates: [] });\n${extra}function state() { return [typeof save, save.url]; }\n${READ}`;
    const read = (app: Running, name: string) =>
      app.instance.readBinding(A, name, frameFixture()).value;

    it("a re-evaluated action updates in place as a fresh start, and only its new action stays registered", async () => {
      const running = router();
      const app = await start({ [A]: ACTIONS(1) }, [A], running.values, running);
      const saved = read(app, "save");
      expect(applyInPlace(app.instance, await linked({ [A]: ACTIONS(2) }, [A]))).toEqual({
        ok: true,
      });
      expect(running.begun).toEqual(["begin"]);
      const fresh = router();
      const freshApp = await start({ [A]: ACTIONS(2) }, [A], fresh.values, fresh);
      expect(app.call(`${A}#read`)).toBe(freshApp.call(`${A}#read`));
      const updated = read(app, "save");
      expect(updated).not.toBe(saved);
      expect([...running.registry]).toEqual([["https://action/save", updated]]);
    });

    it("a re-evaluated formAction, the Router's current name for action, updates in place under the journal", async () => {
      const source = (k: number) =>
        `import { formAction } from "@solidjs/router";\nexport const save = formAction(async (n: number) => n + ${k}, "save");\nfunction state() { return save.url; }\n${READ}`;
      const running = router();
      const app = await start({ [A]: source(1) }, [A], running.values, running);
      expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
        ok: true,
      });
      expect(running.begun).toEqual(["begin"]);
      expect([...running.registry]).toEqual([["https://action/save", read(app, "save")]]);
      // Without a journal it falls back, as `action` does.
      const bare = router();
      const unjournaled = await start({ [A]: source(1) }, [A], bare.values);
      expect(
        applyInPlace(unjournaled.instance, await linked({ [A]: source(2) }, [A])),
      ).toMatchObject({ ok: false, reason: "module-state-written" });
    });

    it("the journal hears each load-time action after its call, and no re-run's", async () => {
      const running = router();
      const extra = `export const gone = action(async () => 0, "gone");\n`;
      const app = await start({ [A]: ACTIONS(1, extra) }, [A], running.values, running);
      // Each after its call, registered.
      expect(running.loaded).toEqual([
        [read(app, "save"), true],
        [read(app, "gone"), true],
      ]);
      expect(applyInPlace(app.instance, await linked({ [A]: ACTIONS(2, extra) }, [A]))).toEqual({
        ok: true,
      });
      expect(running.loaded).toHaveLength(2);
    });

    it("a revert restores the registry and the saved action", async () => {
      const running = router();
      const app = await start({ [A]: ACTIONS(1) }, [A], running.values, running);
      const saved = read(app, "save");
      const update = app.prepare(await linked({ [A]: ACTIONS(2) }, [A]));
      app.apply(update);
      expect(running.registry.get("https://action/save")).toBe(read(app, "save"));
      update.revert();
      expect(read(app, "save")).toBe(saved);
      expect([...running.registry]).toEqual([["https://action/save", saved]]);
    });

    it("a removed action's registration goes at the commit", async () => {
      const running = router();
      const extra = `export const gone = action(async () => 0, "gone");\n`;
      const app = await start({ [A]: ACTIONS(1, extra) }, [A], running.values, running);
      expect([...running.registry.keys()]).toEqual(["https://action/save", "https://action/gone"]);
      expect(applyInPlace(app.instance, await linked({ [A]: ACTIONS(1) }, [A]))).toEqual({
        ok: true,
      });
      expect([...running.registry]).toEqual([["https://action/save", read(app, "save")]]);
    });

    it("the journal's conflict falls back with its detail, and the registry is restored", async () => {
      const kept = `export const other = action(async () => 0, "other");\n`;
      let ledger: RegistrationLedger | undefined;
      const running = router((seen) => {
        ledger = seen;
        return "action https://action/save is also registered by kept code";
      });
      const app = await start({ [A]: ACTIONS(1, kept) }, [A], running.values, running);
      const before = [...running.registry];
      expect(applyInPlace(app.instance, await linked({ [A]: ACTIONS(2, kept) }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: "action https://action/save is also registered by kept code",
      });
      expect([...ledger!.superseded]).toEqual([before[0]![1]]);
      expect(ledger!.kept).toEqual([before[1]![1]]);
      // The re-run's own action, which the journal checks it registered.
      expect(ledger!.made).toHaveLength(1);
      expect((ledger!.made[0] as { url?: unknown }).url).toBe("https://action/save");
      expect(ledger!.made[0]).not.toBe(before[0]![1]);
      expect([...running.registry]).toEqual(before);
    });

    it("withOptimism over an action another statement made falls back", async () => {
      const source = (k: number) =>
        `import { action } from "@solidjs/router";\nimport { withOptimism } from "karst/reactive-data";\nexport const save = action(async (n: number) => n, "save");\nconst k = ${k};\nexport const opt = withOptimism(save, { updates: [k] });\nexport function optimize(made: typeof save) { return withOptimism(made, { updates: [] }); }\nfunction state() { return typeof opt; }\n${READ}`;
      const running = router();
      const app = await start({ [A]: source(1) }, [A], running.values, running);
      // At load it wrote `save`, which the update keeps.
      expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#opt initializer calls host function withOptimism at load`,
      });
      // In a re-run (an added module's) it would write it.
      const B = "b.tsx";
      const added = `import { save, optimize } from "./${A}";\nexport const late = optimize(save);\n`;
      expect(
        applyInPlace(app.instance, await linked({ [A]: source(1), [B]: added }, [A, B])),
      ).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${B}#late calls host function withOptimism`,
      });
    });
  });

  // solid-js `action` stores its generator function and runs nothing until called, so a module-level
  // core action re-evaluates in place like a `const`, and its next call runs the new body. Router's
  // `action` of the same name keeps its registering row.
  describe("a module-level core action", () => {
    const values = () => ({
      // Drives the generator synchronously, sending each yielded value back in.
      action:
        (fn: (...args: unknown[]) => Generator) =>
        (...args: unknown[]) => {
          const steps = fn(...args);
          let step = steps.next();
          while (step.done !== true) step = steps.next(step.value);
          return step.value;
        },
    });
    const source = (k: number, helper = 0) =>
      `import { action } from "solid-js";\nfunction fmt(n: number): number { return n + ${helper}; }\nconst add = action(function* (n: number) { const first = yield fmt(n); return yield first + ${k}; });\nexport function run(n: number) { return add(n); }\n`;

    it.each([
      ["its generator body", source(1), source(2), 12],
      ["a helper only its generator calls", source(1), source(1, 10), 21],
    ])(
      "updates in place after an edit of %s; the next call runs the new body",
      async (_label, running, target, answer) => {
        const app = await start({ [A]: running }, [A], values());
        expect(app.call(`${A}#run`, 10)).toBe(11);
        expect(applyInPlace(app.instance, await linked({ [A]: target }, [A]))).toEqual({
          ok: true,
        });
        expect(app.call(`${A}#run`, 10)).toBe(answer);
      },
    );

    // A call suspended at a `yield` belongs to the running revision's run: its next resumption
    // after the update refuses, and a fresh call runs the new body.
    it("refuses superseded-run for a call suspended across the update; a fresh call runs the new body", async () => {
      // Hands the caller the generator object, so the test resumes it itself.
      const stepped = {
        action:
          (fn: (...args: unknown[]) => Generator) =>
          (...args: unknown[]) =>
            fn(...args),
      };
      const app = await start({ [A]: source(1) }, [A], stepped);
      const suspended = app.call(`${A}#run`, 10) as Generator;
      expect(suspended.next()).toEqual({ value: 10, done: false });
      expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
        ok: true,
      });
      expect(caught(() => suspended.next(5))).toMatchObject({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringContaining("superseded-run"),
      });
      const fresh = app.call(`${A}#run`, 10) as Generator;
      expect(fresh.next()).toEqual({ value: 10, done: false });
      expect(fresh.next(5)).toEqual({ value: 7, done: false });
      expect(fresh.next(7)).toEqual({ value: 7, done: true });
    });

    // solid-js `action` under an alias beside Router's `action` in one module: each keeps its own
    // guard row, so the core action's edit updates in place and the Router action's still falls
    // back without a registration journal.
    it("keeps Router's action registering beside an aliased solid-js action", async () => {
      const both = (core: number, router: number) =>
        `import { action as coreAction } from "solid-js";\nimport { action } from "@solidjs/router";\nconst add = coreAction(function* (n: number) { return yield n + ${core}; });\nconst save = action(async (n: number) => n + ${router}, "save");\nexport function run(n: number) { return [add(n), typeof save]; }\n`;
      const mixed = {
        coreAction: values().action,
        action: function action(f: unknown) {
          return f;
        },
      };
      const app = await start({ [A]: both(1, 1) }, [A], mixed);
      expect(applyInPlace(app.instance, await linked({ [A]: both(2, 1) }, [A]))).toEqual({
        ok: true,
      });
      expect(app.call(`${A}#run`, 10)).toEqual([12, "function"]);
      expect(applyInPlace(app.instance, await linked({ [A]: both(2, 2) }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#save initializer calls host function action at load`,
      });
    });
  });

  const inPlace: readonly {
    readonly label: string;
    readonly running: string;
    readonly target: string;
  }[] = [
    {
      label: "a pure call on a literal, its input changed",
      running: `const k = 1;\nconst xs = [1, 2].map((x) => x + k);\nfunction state() { return xs; }\n${READ}`,
      target: `const k = 2;\nconst xs = [1, 2].map((x) => x + k);\nfunction state() { return xs; }\n${READ}`,
    },
    {
      label: "a pure call on a literal, its own callback changed",
      running: `const xs = [1, 2].map((x) => x + 1);\nfunction state() { return xs; }\n${READ}`,
      target: `const xs = [1, 2].map((x) => x + 10);\nfunction state() { return xs; }\n${READ}`,
    },
    {
      label: "a module object holding a local arrow",
      running: `const o = { m: () => 1 };\nfunction state() { return o.m(); }\n${READ}`,
      target: `const o = { m: () => 2 };\nfunction state() { return o.m(); }\n${READ}`,
    },
    {
      label: "a loop statement writing a let that no change reaches",
      running: `let total = 0;\nfor (let i = 0; i < 3; i++) { total += i; }\nconst tag = "r";\nfunction state() { return [total, tag]; }\n${READ}`,
      target: `let total = 0;\nfor (let i = 0; i < 3; i++) { total += i; }\nconst tag = "t";\nfunction state() { return [total, tag]; }\n${READ}`,
    },
    {
      label: "a mutating call on a const that is itself re-evaluated",
      running: `const seen: string[] = ["a"];\nconst n = seen.push("x");\nfunction state() { return [seen, n]; }\n${READ}`,
      target: `const seen: string[] = ["b", "c"];\nconst n = seen.push("x");\nfunction state() { return [seen, n]; }\n${READ}`,
    },
    {
      label: "a join over a member read of a kept literal record",
      running: `const config = { base: "/a" };\nconst url = [config.base, "x"].join("/");\nfunction state() { return url; }\n${READ}`,
      target: `const config = { base: "/a" };\nconst url = [config.base, "y"].join("/");\nfunction state() { return url; }\n${READ}`,
    },
    {
      label: "a read of a let a top-level loop wrote, no change reaching the loop",
      running: `let total = 0;\nfor (let i = 0; i < 3; i++) total += i;\nconst k = 1;\nconst r = total + k;\nfunction state() { return [total, r]; }\n${READ}`,
      target: `let total = 0;\nfor (let i = 0; i < 3; i++) total += i;\nconst k = 2;\nconst r = total + k;\nfunction state() { return [total, r]; }\n${READ}`,
    },
    {
      label: "console output and a new array a built-in fills",
      running: `const k = 1;\nconst xs = (console.debug("xs"), new Array(3).fill(k));\nfunction state() { return xs; }\n${READ}`,
      target: `const k = 2;\nconst xs = (console.debug("xs"), new Array(3).fill(k));\nfunction state() { return xs; }\n${READ}`,
    },
    {
      label: "a helper that reads, and does not assign, a kept primitive let",
      running: `let base = 1;\nfunction plus(n: number) { return n + base; }\nconst n = plus(1);\nfunction state() { return n; }\n${READ}`,
      target: `let base = 1;\nfunction plus(n: number) { return n + base; }\nconst n = plus(5);\nfunction state() { return n; }\n${READ}`,
    },
    {
      label: "a host object read before a later statement writes a class static",
      running: `class C { static tag = ""; }\nconst u = new URL("http://a.test/");\nconst k = 1;\nconst n = u.host + k;\nC.tag = "t";\nfunction state() { return [n, C.tag]; }\n${READ}`,
      target: `class C { static tag = ""; }\nconst u = new URL("http://a.test/");\nconst k = 2;\nconst n = u.host + k;\nC.tag = "t";\nfunction state() { return [n, C.tag]; }\n${READ}`,
    },
  ];

  it.each(inPlace)("$label updates in place as a fresh start", async ({ running, target }) => {
    const app = await start({ [A]: running }, [A]);
    const update = app.prepare(await linked({ [A]: target }, [A]));
    app.apply(update);
    update.commit();
    const fresh = await start({ [A]: target }, [A]);
    expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
  });

  // A page replaces console methods after this module loaded: the shell's page-event reporter
  // wraps `error` and `warn` while a chat is subscribed, and an error reporter keeps breadcrumbs.
  it.each(["error", "warn"] as const)(
    "console.%s replaced after load is output still: a re-run that calls it updates in place",
    async (level) => {
      const original = console[level];
      const printed: unknown[][] = [];
      console[level] = function (...args: unknown[]): void {
        printed.push(args);
      };
      try {
        const source = (k: number) =>
          `const k = ${String(k)};\nconst xs = (console.${level}("xs", k), [k]);\nfunction state() { return xs; }\n${READ}`;
        const app = await start({ [A]: source(1) }, [A]);
        expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
          ok: true,
        });
        expect(app.call(`${A}#read`)).toBe("[2]");
        expect(printed).toEqual([
          ["xs", 1],
          ["xs", 2],
        ]);
      } finally {
        console[level] = original;
      }
    },
  );

  it("an edited memo over a kept signal updates in place as a fresh start", async () => {
    const solid = `import { createSignal, createMemo } from "solid-js";\nconst [count, setCount] = createSignal(1);\n`;
    const running = `${solid}const doubled = createMemo(() => count() * 2);\nfunction state() { return [doubled(), typeof setCount]; }\n${READ}`;
    const target = running.replace("count() * 2", "count() * 3");
    const values = { createSignal: signal, createMemo: (f: () => unknown) => () => f() };
    const app = await start({ [A]: running }, [A], values);
    const update = app.prepare(await linked({ [A]: target }, [A]));
    app.apply(update);
    update.commit();
    const fresh = await start({ [A]: target }, [A], values);
    expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
    expect(app.call(`${A}#read`)).toBe('[3,"function"]');
  });

  it("a memo that reads a kept signal while it is created updates in place as a fresh start", async () => {
    const solid = `import { createSignal, createMemo } from "solid-js";\nconst [count, setCount] = createSignal(2);\n`;
    const running = `${solid}const k = 1;\nconst doubled = createMemo(() => count() * (k + 1));\nfunction state() { return [doubled(), typeof setCount]; }\n${READ}`;
    const target = running.replace("const k = 1;", "const k = 2;");
    // As Solid's: the memo computes once while it is created.
    const values = () => ({
      createSignal: signal,
      createMemo: (f: () => unknown) => {
        f();
        return () => f();
      },
    });
    const app = await start({ [A]: running }, [A], values());
    expect(applyInPlace(app.instance, await linked({ [A]: target }, [A]))).toEqual({ ok: true });
    const fresh = await start({ [A]: target }, [A], values());
    expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
    expect(app.call(`${A}#read`)).toBe('[6,"function"]');
  });

  describe("a file-routes Router", () => {
    type Route = { info: object };
    /**
     * Router's builders as they behave when called: values from their arguments, nothing
     * registered. The `lib` functions are other host code that writes a route config it reaches:
     * handed it, returned it by a callback or a memo, through an edge added after it was handed
     * the holder, or as a host base class.
     */
    const router = () => {
      let kept: { child?: Route } = {};
      return {
        createRouter: (config: { routes: unknown }) =>
          Object.assign(() => null, { routes: config.routes }),
        intentPreload: () => () => undefined,
        fileRoutes: (entries: { path: string; $$route: { require: () => { route: object } } }[]) =>
          entries.map((entry) => ({ ...entry.$$route.require().route, path: entry.path })),
        createMemo: (fn: () => unknown) => {
          const value = fn();
          return () => value;
        },
        grab: (read: () => Route) => {
          read().info = { title: "host" };
        },
        mutate: (holder: { r: Route }) => {
          holder.r.info = { title: "host" };
        },
        keep: (holder: { child?: Route }) => {
          kept = holder;
        },
        touch: () => {
          kept.child!.info = { title: "host" };
        },
        Base: class {
          constructor(route: Route) {
            route.info = { title: "host" };
          }
        },
      };
    };
    const ROUTE = `const route = { info: { title: "t" } };`;
    /**
     * The authored root over a generated manifest of `paths`, then `rest`. `config` is what each
     * manifest entry's `require` returns as its route config.
     */
    const source = (paths: readonly string[], rest = "", route = ROUTE, config = "route") =>
      [
        `import { createRouter, intentPreload } from "@solidjs/router";`,
        `import { fileRoutes } from "@solidjs/router/fs";`,
        `import { createMemo } from "solid-js";`,
        `import { grab, mutate, keep, touch, Base } from "lib";`,
        route,
        `const pageRoutes = [${paths.map((path) => `{ path: "${path}", $$route: { require: () => ({ route: ${config} }) } }`).join(", ")}];`,
        `const Router = createRouter({ routes: fileRoutes(pageRoutes), preloadLinks: intentPreload() });`,
        rest,
        `function state() { return [Router.routes, typeof Router]; }`,
        READ,
      ].join("\n");

    it("adding a page updates in place as a fresh start", async () => {
      const app = await start({ [A]: source(["/a"]) }, [A], router());
      const target = source(["/a", "/b"]);
      expect(applyInPlace(app.instance, await linked({ [A]: target }, [A]))).toEqual({ ok: true });
      const fresh = await start({ [A]: target }, [A], router());
      expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
      expect(app.call(`${A}#read`)).toBe(
        '[[{"info":{"title":"t"},"path":"/a"},{"info":{"title":"t"},"path":"/b"}],"function"]',
      );
    });

    it("updates in place over a later unrelated load-time write and a later module's context", async () => {
      // As `app.tsx` importing `./router` then `./theme`: `createContext` builds a value, and the
      // write reaches nothing fileRoutes reads.
      const T = "theme.ts";
      const theme = `import { createContext } from "solid-js";\nexport const Theme = createContext({ dark: false });\n`;
      const later = `const seen: string[] = [];\nseen.push("x");`;
      const values = () => ({ ...router(), createContext: (value: unknown) => ({ value }) });
      const app = await start({ [A]: source(["/a"], later), [T]: theme }, [A, T], values());
      const target = { [A]: source(["/a", "/b"], later), [T]: theme };
      expect(applyInPlace(app.instance, await linked(target, [A, T]))).toEqual({ ok: true });
      const fresh = await start(target, [A, T], values());
      expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
      expect(app.call(`${A}#read`)).toBe(
        '[[{"info":{"title":"t"},"path":"/a"},{"info":{"title":"t"},"path":"/b"}],"function"]',
      );
    });

    /**
     * A later module (a page, which loads after the router) whose load-time statement calls host
     * code outside the guard's list. As the generated manifest does, each entry's config is built
     * by its `require`, so the router's re-run reads no kept config.
     */
    const B = "b.tsx";
    const pages = (paths: readonly string[]) => source(paths, "", "", `{ info: { title: "t" } }`);
    const laterModules: readonly {
      readonly label: string;
      readonly page: string;
      readonly values: Readonly<Record<string, unknown>>;
    }[] = [
      {
        label: "a Router action wrapped in withOptimism",
        page: `import { action } from "@solidjs/router";
import { withOptimism } from "karst/reactive-data";
export const save = withOptimism(action(async (n: number) => n, "save"), { updates: [] });
`,
        values: {
          action: (fn: unknown, url: string) => ({ fn, url }),
          withOptimism: (made: object) => made,
        },
      },
      {
        label: "an unlisted host constructor",
        page: `import { Formatter } from "lib";
export const fmt = new Formatter("en");
`,
        values: {
          Formatter: class Formatter {
            constructor(readonly locale: string) {}
          },
        },
      },
      {
        label: "a third-party builder call",
        page: `import { z } from "zod";
export const Schema = z.object({ name: z.string() });
`,
        values: {
          z: { object: (shape: object) => ({ shape }), string: () => ({ type: "string" }) },
        },
      },
      {
        label: "a Router query declaration",
        page: `import { query } from "@solidjs/router";
export const q = query(async (k: string) => k, "q");
`,
        values: {
          query: (fn: unknown, key: string) => ({ fn, key }),
        },
      },
    ];
    for (const { label, page, values } of laterModules)
      it(`adding a page updates in place as a fresh start over a later module with ${label}`, async () => {
        const all = () => ({ ...router(), ...values });
        const app = await start({ [A]: pages(["/a"]), [B]: page }, [A, B], all());
        const target = { [A]: pages(["/a", "/b"]), [B]: page };
        expect(applyInPlace(app.instance, await linked(target, [A, B]))).toEqual({ ok: true });
        const fresh = await start(target, [A, B], all());
        expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
        expect(app.call(`${A}#read`)).toBe(
          '[[{"info":{"title":"t"},"path":"/a"},{"info":{"title":"t"},"path":"/b"}],"function"]',
        );
      });

    const late = (what: string) =>
      `${A}#Router calls fileRoutes, which reads ${what} before a later load-time statement wrote it`;
    /**
     * In each, a fresh start's `fileRoutes` reads state that a later load-time statement changes.
     * Host code can reach the route config (the Router keeps what `fileRoutes` is given, and the
     * `lib` call is handed a way to it), so a later unlisted host call counts as writing it.
     */
    const fallsBack: readonly {
      readonly label: string;
      readonly source: (paths: readonly string[]) => string;
      readonly detail: string;
    }[] = [
      {
        label: "a later statement wrote a route config fileRoutes copies",
        source: (paths) => source(paths, `route.info = { title: "u" };`),
        detail: late(`${A}#route`),
      },
      {
        label: "a later host call was handed the route config",
        source: (paths) => source(paths, `mutate({ r: route });`),
        detail: late(`${A}#route`),
      },
      {
        label: "a callback returned the route config to a later host call",
        source: (paths) => source(paths, `grab(() => route);`),
        detail: late(`${A}#route`),
      },
      {
        label: "a later host call reads the route config through a memo",
        source: (paths) => source(paths, `const m = createMemo(() => route);\ngrab(m);`),
        detail: late(`${A}#route`),
      },
      {
        label:
          "a later host call reaches the route config through an edge added after it was handed the holder",
        source: (paths) =>
          source(
            paths,
            `const box: { child?: object } = {};\nkeep(box);\nbox.child = route;\ntouch();`,
          ),
        detail: late(`${A}#route`),
      },
      {
        label: "a later statement constructs a class whose host base is handed the route config",
        source: (paths) =>
          source(paths, `class C extends Base { constructor() { super(route); } }\nnew C();`),
        detail: late(`${A}#route`),
      },
      {
        label: "fileRoutes reaches an object host code holds and a later statement wrote an object",
        source: (paths) =>
          source(
            paths,
            `const seen: string[] = [];\nseen.push("x");`,
            `const route = { info: { title: "t" }, m: new Map() };`,
          ),
        detail: `${A}#Router calls fileRoutes, which reads ${A}#route.m, which host code holds, after a later load-time statement wrote an object`,
      },
      {
        label: "a fileRoutes callback writes an object fileRoutes read",
        // The written entry could now reach `late`, whose title a later statement sets.
        source: (paths) =>
          [
            `import { createRouter } from "@solidjs/router";`,
            `import { fileRoutes } from "@solidjs/router/fs";`,
            `import { createMemo } from "solid-js";`,
            `import { grab, mutate, keep, touch, Base } from "lib";`,
            `const late = { info: { title: "t" } };`,
            `const Router = (() => { const h: { n?: number; require: () => object } = { require: () => { h.n = 1; return { route: late }; } }; return createRouter({ routes: fileRoutes([${paths.map((path) => `{ path: "${path}", $$route: h }`).join(", ")}]) }); })();`,
            `late.info.title = "u";`,
            `function state() { return [Router.routes, typeof Router]; }`,
            READ,
          ].join("\n"),
        detail: `${A}#Router calls fileRoutes, whose callback writes member n of an object fileRoutes read, after a later load-time statement wrote an object`,
      },
    ];
    /**
     * The added page's config is `extra`, which the running revision's `fileRoutes` never read: a
     * fresh start's `fileRoutes` copies it before a later statement hands host code a way to it.
     */
    const reached = (rest: string) => (paths: readonly string[]) =>
      [
        `import { createRouter } from "@solidjs/router";`,
        `import { fileRoutes } from "@solidjs/router/fs";`,
        `import { hostFn, fireFn, keep, fireStatic, grabThrow } from "lib";`,
        `const extra = { info: { title: "t" } };`,
        `const pageRoutes = [${paths.map((path) => `{ path: "${path}", $$route: { require: () => ({ route: ${path === "/b" ? "extra" : `{ info: { title: "a" } }`} }) } }`).join(", ")}];`,
        `const Router = createRouter({ routes: fileRoutes(pageRoutes) });`,
        rest,
        `function state() { return [Router.routes, typeof Router]; }`,
        READ,
      ].join("\n");
    const reachedLib = () => {
      let kept: { route?: Route } = {};
      const hostFn: (() => void) & { cfg?: Route } = function hostFn() {};
      return {
        ...router(),
        hostFn,
        fireFn: () => {
          hostFn.cfg!.info = { title: "host" };
        },
        keep: (holder: typeof kept) => {
          kept = holder;
        },
        fireStatic: () => {
          kept.route!.info = { title: "host" };
        },
        grabThrow: (run: () => void) => {
          try {
            run();
          } catch (error) {
            (error as Route).info = { title: "host" };
          }
        },
      };
    };
    const reachedFallsBack: readonly { readonly label: string; readonly rest: string }[] = [
      {
        label: "a host function's property holds it",
        rest: `(hostFn as { cfg?: object }).cfg = extra;\nfireFn();`,
      },
      {
        label: "a class handed to host code holds it as a static",
        rest: `class Holder { static route = extra; }\nkeep(Holder);\nfireStatic();`,
      },
      { label: "a callback throws it to host code", rest: `grabThrow(() => { throw extra; });` },
      {
        label: "a JSON.parse reviver puts it into a result handed to host code",
        rest: `const o = JSON.parse('{"route":1}', (key: string, v: unknown) => (key === "route" ? extra : v));\nkeep(o);\nfireStatic();`,
      },
    ];
    for (const { label, rest } of reachedFallsBack)
      it(`adding a page whose config ${label} falls back`, async () => {
        const of = reached(rest);
        const app = await start({ [A]: of(["/a"]) }, [A], reachedLib());
        expect(applyInPlace(app.instance, await linked({ [A]: of(["/a", "/b"]) }, [A]))).toEqual({
          ok: false,
          reason: "module-state-written",
          detail: late(`${A}#extra`),
        });
      });
    for (const { label, source: of, detail } of fallsBack)
      it(`adding a page falls back when ${label}`, async () => {
        const app = await start({ [A]: of(["/a"]) }, [A], router());
        expect(applyInPlace(app.instance, await linked({ [A]: of(["/a", "/b"]) }, [A]))).toEqual({
          ok: false,
          reason: "module-state-written",
          detail,
        });
      });
  });

  it("a re-run read of an object a callback returned to a later host call falls back", async () => {
    const source = (n: number) =>
      [
        `import { grab } from "lib";`,
        `const route = { info: { title: "t" } };`,
        `const snap = [route.info.title, ${n}];`,
        `grab(() => route);`,
        `function state() { return snap; }`,
        READ,
      ].join("\n");
    // Host code writes what the callback returns: a fresh start's `snap` reads "t".
    const grab = (read: () => { info: { title: string } }) => {
      read().info.title = "host";
    };
    const app = await start({ [A]: source(1) }, [A], { grab });
    expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#snap reads ${A}#route.info before a later load-time statement wrote it`,
    });
  });

  it("a callback's object returned again to host code is walked again", async () => {
    // The first return reaches `box` alone; `route` hangs from it only by the second.
    const source = (n: number) =>
      [
        `import { give, give2 } from "lib";`,
        `const route = { info: { title: "t" } };`,
        `const snap = [route.info.title, ${n}];`,
        `const box: { child?: object } = {};`,
        `give(() => box);`,
        `box.child = route;`,
        `give2(() => box);`,
        `function state() { return snap; }`,
        READ,
      ].join("\n");
    const values = {
      give: (read: () => object) => {
        read();
      },
      give2: (read: () => { child: { info: { title: string } } }) => {
        read().child.info.title = "host";
      },
    };
    const app = await start({ [A]: source(1) }, [A], values);
    expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#snap reads ${A}#route.info before a later load-time statement wrote it`,
    });
  });

  it("a re-run createContext marks the components rendering or reading it affected", async () => {
    // A fresh provider identity is consistent only when every site that reads the binding re-runs:
    // `Shell` renders the provider tag (a read, the binding is no component), `Label` reads it.
    const source = (fallback: string) =>
      [
        `import { createContext, useContext } from "solid-js";`,
        `export const Theme = createContext("${fallback}");`,
        `export function Shell(props: { children?: unknown }) { return <Theme value="dark">{props.children}</Theme>; }`,
        `export function Label() { return <span>{useContext(Theme)}</span>; }`,
      ].join("\n");
    const values = () => ({
      createContext: (fallback: unknown) => Object.assign(() => null, { defaultValue: fallback }),
      useContext: (context: { defaultValue: unknown }) => context.defaultValue,
    });
    const app = await start({ [A]: source("light") }, [A], values());
    const update = app.prepare(await linked({ [A]: source("dim") }, [A]));
    expect(update.diff.changed).toEqual([{ modulePath: A, localName: "Theme" }]);
    expect(update.diff.affected).toEqual([
      { modulePath: A, localName: "Shell" },
      { modulePath: A, localName: "Label" },
    ]);
    app.apply(update);
    update.commit();
  });

  it("a class extending a realm collection owns its instance in a re-run", async () => {
    const source = (n: number) =>
      [
        `class Bag extends Map<number, number> { tag = "bag"; }`,
        `const made = [new Bag([[1, 2]]).size, ${n}];`,
        `function state() { return made; }`,
        READ,
      ].join("\n");
    const app = await start({ [A]: source(1) }, [A]);
    expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({ ok: true });
    expect(app.call(`${A}#read`)).toBe("[1,2]");
  });

  it("a class with a host base constructs through host code, at load and in a re-run", async () => {
    const source = (made: string) =>
      [
        `import { Base } from "lib";`,
        `const kept = { n: 0 };`,
        `class C extends Base { constructor() { super(kept); } }`,
        `const made = ${made};`,
        `function state() { return [kept.n, made[1]]; }`,
        READ,
      ].join("\n");
    // The base constructor is host code: it writes the kept object it is given.
    const Base = class {
      constructor(kept: { n: number }) {
        kept.n += 1;
      }
    };
    const loaded = await start({ [A]: source("[new C(), 1]") }, [A], { Base });
    expect(
      applyInPlace(loaded.instance, await linked({ [A]: source("[new C(), 2]") }, [A])),
    ).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#made initializer constructs host class Base at load`,
    });
    const app = await start({ [A]: source("[null, 1]") }, [A], { Base });
    expect(applyInPlace(app.instance, await linked({ [A]: source("[new C(), 2]") }, [A]))).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#made constructs host class Base`,
    });
    expect(app.call(`${A}#read`)).toBe("[0,1]");
  });

  it("an added module writing retained state a kept importer read at load falls back", async () => {
    const C = "c.tsx";
    const B = "b.tsx";
    const app = await start(
      {
        [C]: `export const seen: string[] = [];\n`,
        [A]: `import { seen } from "./c.tsx";\nconst snap = seen.length;\nfunction state() { return snap; }\n${READ}`,
      },
      [C, A],
    );
    const target = await linked(
      {
        [C]: `export const seen: string[] = [];\n`,
        [B]: `import { seen } from "./c.tsx";\nseen.push("b");\nexport const tag = 1;\n`,
        [A]: `import { seen } from "./c.tsx";\nimport { tag } from "./b.tsx";\nconst snap = seen.length;\nfunction state() { return [snap, tag]; }\n${READ}`,
      },
      [C, B, A],
    );
    expect(applyInPlace(app.instance, target)).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${B}@0 writes ${C}#seen`,
    });
  });

  it("a statement in an importing module that reads a changed import falls back", async () => {
    const B = "b.tsx";
    const files = {
      [A]: `export const registry: string[] = ["a"];\n`,
      [B]: `import { registry } from "./a";\nregistry.push("b");\nexport function read(): string { return registry.join(); }\n`,
    };
    const app = await start(files, [A, B]);
    expect(app.call(`${B}#read`)).toBe("a,b");
    const view = await linked({ ...files, [A]: `export const registry: string[] = ["z"];\n` }, [
      A,
      B,
    ]);
    expect(prepareRelaxedInstanceUpdate(app.instance, view)).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `a module statement of ${B} reads ${A}#registry`,
    });
  });

  describe("Intl in a re-run", () => {
    const F = "fmt.ts";
    // An `Intl` constructor copies its options, and its methods read: the instance and what they
    // return are the statement's own, at load and in a re-run.
    it("an added module that formats with a new Intl.NumberFormat updates in place as a fresh start", async () => {
      const running = { [A]: `export function tag(): string { return "a"; }\n` };
      const target = {
        ...running,
        [F]: `const fmt = new Intl.NumberFormat("en", { style: "percent" });\nconst label = fmt.format(0.5);\nexport function read(): string { return label; }\n`,
      };
      const app = await start(running, [A]);
      expect(applyInPlace(app.instance, await linked(target, [A, F]))).toEqual({ ok: true });
      const fresh = await start(target, [A, F]);
      expect(app.call(`${F}#read`)).toBe(fresh.call(`${F}#read`));
      expect(app.call(`${F}#read`)).toBe("50%");
    });

    it("an edited const that constructs an Intl.DateTimeFormat and calls formatToParts updates in place as a fresh start", async () => {
      const source = (sep: string) =>
        [
          `const parts = new Intl.DateTimeFormat("en", { timeZone: "UTC", year: "numeric" }).formatToParts(new Date(0)).map((part) => part.type).join("${sep}");`,
          `function state() { return parts; }`,
          READ,
        ].join("\n");
      const app = await start({ [A]: source(",") }, [A]);
      expect(applyInPlace(app.instance, await linked({ [A]: source("/") }, [A]))).toEqual({
        ok: true,
      });
      const fresh = await start({ [A]: source("/") }, [A]);
      expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
      expect(app.call(`${A}#read`)).toBe('"year"');
    });

    // Controls: they fall back today and after the Intl rows.
    it("an edited const calling a third-party builder falls back", async () => {
      // F1: a third-party builder may keep or write what a revert cannot undo.
      const source = (field: string) =>
        [
          `import { z } from "zod";`,
          `const Schema = z.object({ ${field}: 1 });`,
          `function state() { return typeof Schema; }`,
          READ,
        ].join("\n");
      const values = () => ({ z: { object: (shape: object) => ({ shape }) } });
      const app = await start({ [A]: source("a") }, [A], values());
      expect(applyInPlace(app.instance, await linked({ [A]: source("b") }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#Schema initializer calls host function object at load`,
      });
    });

    it("an Intl constructor reading an options object a later load-time statement writes falls back", async () => {
      const source = (k: number) =>
        [
          `const opts: { style: string } = { style: "percent" };`,
          `const label = new Intl.NumberFormat("en", opts as Intl.NumberFormatOptions).format(0.5) + ${k};`,
          `opts.style = "decimal";`,
          `function state() { return label; }`,
          READ,
        ].join("\n");
      const app = await start({ [A]: source(1) }, [A]);
      expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#label reads ${A}#opts before a later load-time statement wrote it`,
      });
    });

    // A constructor reads an options bag by `[[Get]]`, through its prototype chain.
    it.each([
      {
        name: "an Intl constructor reading an option from a class prototype",
        init: `const label = new Intl.NumberFormat("en", opts as Intl.NumberFormatOptions).format(0.5) + k;`,
        option: ["style", '"percent"', '"decimal"'],
      },
      {
        name: "an Error constructor reading its cause from a class prototype",
        init: `const label = String(new Error("m", opts as ErrorOptions).cause) + k;`,
        option: ["cause", '"a"', '"b"'],
      },
    ])("$name a later load-time statement writes falls back", async ({ init, option }) => {
      const [key, before, after] = option as [string, string, string];
      const source = (k: number) =>
        [
          `class O {}`,
          `(O.prototype as any).${key} = ${before};`,
          `const opts = new O();`,
          `const k = ${k};`,
          init,
          `(O.prototype as any).${key} = ${after};`,
          `function state() { return label; }`,
          READ,
        ].join("\n");
      const app = await start({ [A]: source(1) }, [A]);
      expect(applyInPlace(app.instance, await linked({ [A]: source(2) }, [A]))).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#label reads an object it did not create before a later load-time statement wrote it`,
      });
    });
  });

  /**
   * The catalog's `v` (`karst/catalog`), shaped as valibot 1.4.2 builds (the catalog's roster test
   * pins its members): each builder returns a fresh object holding `reference` to itself, a `~run`
   * method and a `~standard` getter memoized per schema; `pipe` spreads its first item. The message
   * store and the runner that reads it are denied members.
   */
  describe("the catalog's v builders", () => {
    const valibot = () => {
      const standard = new WeakMap<object, object>();
      let globalMessage = "";
      const built = (reference: Function, fields: object) => ({
        ...fields,
        reference,
        get "~standard"(): object {
          let cached = standard.get(this);
          if (cached === undefined) standard.set(this, (cached = { vendor: "valibot" }));
          return cached;
        },
        "~run"(value: unknown) {
          return value;
        },
      });
      const v = {
        string: function string(message?: string) {
          return built(string, { kind: "schema", type: "string", message });
        },
        trim: function trim() {
          return built(trim, { kind: "transformation", type: "trim" });
        },
        nonEmpty: function nonEmpty(message?: string) {
          return built(nonEmpty, { kind: "validation", type: "non_empty", message });
        },
        maxLength: function maxLength(requirement: number) {
          return built(maxLength, { kind: "validation", type: "max_length", requirement });
        },
        check: function check(requirement: (input: string) => boolean, message?: string) {
          return built(check, { kind: "validation", type: "check", requirement, message });
        },
        object: function object(entries: object) {
          return built(object, { kind: "schema", type: "object", entries });
        },
        pipe: (...items: object[]) => ({ ...items[0], pipe: items }),
        setGlobalMessage: (message: string) => {
          globalMessage = message;
        },
        parse: (_schema: object, input: string) => `${input}${globalMessage}`,
      };
      return { v };
    };
    const IMPORT = `import { v } from "karst/catalog";`;
    /** The client links the catalog as a library: an environment row, which an added module may add. */
    const CATALOG: ReadonlySet<string> = new Set(["karst/catalog"]);
    const LIBRARY = { environment: CATALOG };
    /** What a fresh start's `Schema` holds: its entries' pipe item types and a check's answer. */
    const STATE = `function state() {
  const name = (Schema as any).entries.name;
  return [Object.keys((Schema as any).entries), name.pipe.map((item: any) => item.type), name.pipe.at(-1).requirement?.("abc") ?? null];
}`;
    const schema = (limit: number) =>
      `const Schema = v.object({ name: v.pipe(v.string(), v.trim(), v.check((s: string) => s.length > ${limit}, "too short")) });`;

    it("an added module with v.pipe, v.object and v.check updates in place as a fresh start", async () => {
      const F = "form.ts";
      const running = { [A]: `export function tag(): string { return "a"; }\n` };
      const target = { ...running, [F]: [IMPORT, schema(2), STATE, READ].join("\n") };
      const app = await start(running, [A], valibot(), LIBRARY);
      expect(applyInPlace(app.instance, await linked(target, [A, F], undefined, CATALOG))).toEqual({
        ok: true,
      });
      const fresh = await start(target, [A, F], valibot(), LIBRARY);
      expect(app.call(`${F}#read`)).toBe(fresh.call(`${F}#read`));
      expect(app.call(`${F}#read`)).toBe('[["name"],["string","trim","check"],true]');
    });

    // A later unlisted host call: a fresh start's re-run reads `v` and what its builders return,
    // none of which that call can write.
    const LATER = `const fmt = new Formatter("en");`;
    const formatter = () => ({
      ...valibot(),
      Formatter: class Formatter {
        constructor(readonly locale: string) {}
      },
    });
    it.each([
      { name: "", later: "" },
      { name: " before a later unlisted host call", later: LATER },
    ])(
      "an edited const with v.pipe, v.object and v.check$name updates in place as a fresh start",
      async ({ later }) => {
        const source = (limit: number) =>
          [IMPORT, `import { Formatter } from "lib";`, schema(limit), later, STATE, READ].join(
            "\n",
          );
        const app = await start({ [A]: source(2) }, [A], formatter(), LIBRARY);
        expect(
          applyInPlace(app.instance, await linked({ [A]: source(3) }, [A], undefined, CATALOG)),
        ).toEqual({
          ok: true,
        });
        const fresh = await start({ [A]: source(3) }, [A], formatter(), LIBRARY);
        expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
        expect(app.call(`${A}#read`)).toBe('[["name"],["string","trim","check"],false]');
      },
    );

    /** A kept `requiredText`, and an edited `Schema` that reads it. */
    const keptSchema = (limit: number, later = "") =>
      [
        IMPORT,
        `import { Formatter } from "lib";`,
        `const requiredText = v.pipe(v.string(), v.trim(), v.nonEmpty("required"));`,
        `const Schema = v.object({ name: requiredText, code: v.pipe(v.string(), v.maxLength(${limit})) });`,
        later,
        `function state() {
  const { name, code } = (Schema as any).entries;
  return [name.pipe.map((item: any) => item.type), code.pipe[1].requirement];
}`,
        READ,
      ].join("\n");

    it("an edited const reading a kept schema updates in place as a fresh start", async () => {
      const app = await start({ [A]: keptSchema(1) }, [A], formatter(), LIBRARY);
      expect(
        applyInPlace(app.instance, await linked({ [A]: keptSchema(2) }, [A], undefined, CATALOG)),
      ).toEqual({
        ok: true,
      });
      const fresh = await start({ [A]: keptSchema(2) }, [A], formatter(), LIBRARY);
      expect(app.call(`${A}#read`)).toBe(fresh.call(`${A}#read`));
      expect(app.call(`${A}#read`)).toBe('[["string","trim","non_empty"],2]');
    });

    // Controls: a kept schema host code could have written, and the denied members.
    it("an edited const reading a kept schema after a later unlisted host call falls back", async () => {
      const app = await start({ [A]: keptSchema(1, LATER) }, [A], formatter(), LIBRARY);
      const target = await linked({ [A]: keptSchema(2, LATER) }, [A], undefined, CATALOG);
      expect(applyInPlace(app.instance, target)).toEqual({
        ok: false,
        reason: "module-state-written",
        detail: `${A}#Schema calls v.object, which reads ${A}#requiredText, which host code holds, after a later load-time statement wrote an object`,
      });
    });

    it.each([
      {
        name: "v.parse",
        statement: (k: number) => `const parsed = v.parse(v.string(), "${k}");`,
        detail: `${A}#parsed initializer calls host function parse at load`,
      },
      {
        name: "v.setGlobalMessage",
        statement: (k: number) => `const set = v.setGlobalMessage("${k}");`,
        detail: `${A}#set initializer calls host function setGlobalMessage at load`,
      },
    ])("an edited const calling $name falls back", async ({ statement, detail }) => {
      const source = (k: number) =>
        [IMPORT, statement(k), `function state() { return ${k}; }`, READ].join("\n");
      const app = await start({ [A]: source(1) }, [A], valibot(), LIBRARY);
      expect(
        applyInPlace(app.instance, await linked({ [A]: source(2) }, [A], undefined, CATALOG)),
      ).toEqual({
        ok: false,
        reason: "module-state-written",
        detail,
      });
    });

    it("an added module calling v.setGlobalMessage falls back", async () => {
      const F = "form.ts";
      const running = { [A]: `export function tag(): string { return "a"; }\n` };
      const target = {
        ...running,
        [F]: [IMPORT, `v.setGlobalMessage("m");`, `export const n = 1;`].join("\n"),
      };
      const app = await start(running, [A], valibot(), LIBRARY);
      expect(
        applyInPlace(app.instance, await linked(target, [A, F], undefined, CATALOG)),
      ).toMatchObject({
        ok: false,
        reason: "module-state-written",
        detail: expect.stringContaining("calls host function setGlobalMessage"),
      });
    });
  });

  /**
   * Host code may write any object it can reach at any later unlisted host call (`update-guard.ts`,
   * `hostReach`). In each, `snap` is the re-run statement, a later statement hands host code a way
   * to `route`, and host code writes it, so a fresh start's `snap` reads "t".
   */
  describe("host reach", () => {
    const write = (route: { info: { title: string } }) => {
      route.info = { title: "host" };
    };
    type Route = { info: { title: string } };
    const lib = () => {
      let kept: { child?: Route; route?: Route; cfg?: Route } | (() => void) = {};
      const hostFn: (() => void) & { cfg?: Route } = function hostFn() {};
      const caught = (run: () => void) => {
        try {
          run();
        } catch (error) {
          write(error as Route);
        }
      };
      return {
        keep: (box: typeof kept) => {
          kept = box;
        },
        touch: () => write((kept as { child: Route }).child),
        hostFn,
        fireFn: () => write(hostFn.cfg!),
        fireStatic: () => write((kept as { route: Route }).route),
        grabThrow: (run: () => void) => caught(run),
        callKept: () => caught(kept as () => void),
        pokeMap: (m: Map<string, { info: { title: string } }>) => write(m.get("k")!),
        pokeProto: (o: object) => write(Object.getPrototypeOf(o) as { info: { title: string } }),
        pokeShared: (o: { route: { info: { title: string } } }) => write(o.route),
        grab: (read: () => { info: { title: string } }) => write(read()),
        pokeWeak: (wm: WeakMap<object, { info: { title: string } }>, key: object) =>
          write(wm.get(key)!),
        createMemo: (fn: () => unknown) => {
          const value = fn();
          return () => value;
        },
      };
    };
    const source = (later: string, k: number) =>
      [
        `import { createMemo } from "solid-js";`,
        `import { keep, touch, pokeMap, pokeProto, pokeShared, grab, pokeWeak, hostFn, fireFn, fireStatic, grabThrow, callKept } from "lib";`,
        `const route = { info: { title: "t" } };`,
        `const snap = route.info.title + ${k};`,
        later,
        `function state() { return snap; }`,
        READ,
      ].join("\n");
    const cases: readonly { readonly label: string; readonly later: string }[] = [
      {
        label: "G1: an edge added after the holder was handed to host code",
        later: `const box: { child?: object } = {};\nkeep(box);\nbox.child = route;\ntouch();`,
      },
      {
        label: "G2: a realm Map's entry set before it is handed to host code",
        later: `const m = new Map();\nm.set("k", route);\npokeMap(m);`,
      },
      {
        label: "G2: a realm Map's constructor entry",
        later: `const m = new Map([["k", route]]);\npokeMap(m);`,
      },
      {
        label: "G3: a prototype",
        later: `pokeProto(Object.create(route));`,
      },
      {
        label: "G3: a class instance's prototype",
        later: `class Holder {}\n(Holder.prototype as { route?: object }).route = route;\npokeShared(new Holder());`,
      },
      {
        label: "G4: a value a memo's callback returned",
        later: `const m = createMemo(() => route);\ngrab(m);`,
      },
      {
        label: "G5: a weak collection's value",
        later: `const key = {};\nconst wm = new WeakMap();\nwm.set(key, route);\npokeWeak(wm, key);`,
      },
      {
        label: "a property written on a host function",
        later: `(hostFn as { cfg?: object }).cfg = route;\nfireFn();`,
      },
      {
        label: "a class's static field",
        later: `class Holder { static route = route; }\nkeep(Holder);\nfireStatic();`,
      },
      {
        label: "a class's static written after the class was handed to host code",
        later: `class Holder {}\nkeep(Holder);\n(Holder as { route?: object }).route = route;\nfireStatic();`,
      },
      {
        label: "a value an interpreted callback throws to host code",
        later: `grabThrow(() => { throw route; });`,
      },
      {
        label: "a value a kept closure throws to a later host call",
        later: `keep(() => { throw route; });\ncallKept();`,
      },
      {
        label: "a kept object a JSON.parse reviver put into a result handed to host code",
        later: `const o = JSON.parse('{"child":1}', (key: string, v: unknown) => (key === "child" ? route : v));\nkeep(o);\ntouch();`,
      },
    ];
    for (const { label, later } of cases)
      it(`${label} falls back`, async () => {
        const app = await start({ [A]: source(later, 1) }, [A], lib());
        const target = await linked({ [A]: source(later, 2) }, [A]);
        expect(applyInPlace(app.instance, target)).toEqual({
          ok: false,
          reason: "module-state-written",
          detail: `${A}#snap reads ${A}#route.info before a later load-time statement wrote it`,
        });
      });

    /**
     * A proxy forwards natively to its target, outside the guard: a write through one reaches the
     * other. Here `a` is the re-run statement and a later statement writes through the other side,
     * so a fresh start's `a` reads the value before that write.
     */
    const forwarded = (k: number, lines: readonly string[]) =>
      [...lines.map((line) => line.replace("$k", String(k))), READ].join("\n");
    const forwarding: readonly {
      readonly label: string;
      readonly lines: readonly string[];
      readonly fresh: string;
    }[] = [
      {
        label: "a write through a Proxy's target read through the proxy",
        lines: [
          `const target = { x: 0 };`,
          `const p = new Proxy(target, {});`,
          `const a = p.x + $k;`,
          `target.x = 5;`,
          `function state() { return a; }`,
        ],
        fresh: "2",
      },
      {
        label: "a write through a reactive factory's proxy read through its object",
        lines: [
          `import { createMutable } from "solid-js/store";`,
          `const raw = { n: 1 };`,
          `const m = createMutable(raw);`,
          `const a = raw.n + $k;`,
          `m.n = 7;`,
          `function state() { return a; }`,
        ],
        fresh: "3",
      },
      {
        label: "a write to a reactive factory's object read through its proxy",
        lines: [
          `import { createMutable } from "solid-js/store";`,
          `const raw = { n: 1 };`,
          `const m = createMutable(raw);`,
          `const a = m.n + $k;`,
          `raw.n = 7;`,
          `function state() { return a; }`,
        ],
        fresh: "3",
      },
      {
        label: "a signal read whose setter a later statement calls",
        lines: [
          `import { createSignal } from "solid-js";`,
          `const [c, setC] = createSignal(0);`,
          `const a = c() + $k;`,
          `setC(5);`,
          `function state() { return a; }`,
        ],
        fresh: "2",
      },
      {
        label: "a signal a built-in calls, whose setter a later statement calls",
        lines: [
          `import { createSignal } from "solid-js";`,
          `const [c, setC] = createSignal(0);`,
          `const a = Array.from([0], c)[0] + $k;`,
          `setC(5);`,
          `function state() { return a; }`,
        ],
        fresh: "2",
      },
      {
        label: "a signal a reactive factory calls, whose setter a later statement calls",
        lines: [
          `import { createSignal, createMemo } from "solid-js";`,
          `const [c, setC] = createSignal(0);`,
          `const a = createMemo(c)() + $k;`,
          `setC(5);`,
          `function state() { return a; }`,
        ],
        fresh: "2",
      },
      {
        label: "a store read whose setter a later statement calls",
        lines: [
          `import { createStore } from "solid-js/store";`,
          `const [s, setS] = createStore({ n: 1 });`,
          `const a = s.n + $k;`,
          `setS("n", 7);`,
          `function state() { return a; }`,
        ],
        fresh: "3",
      },
    ];
    // Stand-ins: a signal's getter and setter, and a store whose setter writes its object.
    const signal = (value: unknown) => {
      let current = value;
      return [() => current, (next: unknown) => (current = next)];
    };
    const store = (raw: Record<string, unknown>) => [
      new Proxy(raw, {}),
      (key: string, value: unknown) => (raw[key] = value),
    ];
    // A stand-in `createMutable`: a host proxy that writes through to its object. The open client
    // admits `Proxy`.
    const run = (k: number, lines: readonly string[]) =>
      start(
        { [A]: forwarded(k, lines) },
        [A],
        {
          createMutable: (raw: object) => new Proxy(raw, {}),
          createSignal: signal,
          createStore: store,
          createMemo: (fn: () => unknown) => {
            const value = fn();
            return () => value;
          },
        },
        { ambient: { table: CLIENT_TABLE, values: stubAmbientValues({ Proxy }) } },
      );
    for (const { label, lines, fresh } of forwarding)
      it(`${label} falls back`, async () => {
        const app = await run(1, lines);
        const target = await linked({ [A]: forwarded(2, lines) }, [A]);
        expect(applyInPlace(app.instance, target)).toMatchObject({
          ok: false,
          reason: "module-state-written",
        });
        expect((await run(2, lines)).call(`${A}#read`)).toBe(fresh);
      });
  });
});

/** A change in `a` reaches `b` through an import and `c` through `b`; `d` imports an unchanged function of `a`; `e` imports nothing. */
const CHAIN = {
  [A]: `export const BASE = 2;\nexport function label(): string { return "a"; }\n`,
  "b.tsx": `import { BASE } from "./a";\nexport const NEXT = BASE + 1;\nexport function View() { return <p>{NEXT}</p>; }\n`,
  "c.tsx": `import { NEXT } from "./b";\nexport const LAST = NEXT * 10;\nexport function last(): number { return LAST; }\n`,
  "d.tsx": `import { label } from "./a";\nexport const NAME = label();\nexport function name(): string { return NAME; }\n`,
  "e.tsx": `export const ALONE = 1;\nexport function alone(): number { return ALONE; }\n`,
};
const CHAIN_ORDER = [A, "b.tsx", "c.tsx", "d.tsx", "e.tsx"];
const COMPARED = "interp.update-plan.modules-compared";
const WALKED = "interp.update-plan.modules-walked";

describe("Program in-place update: planning work", () => {
  it("compares only modules whose body changed and walks only modules a change reaches; the diff is fresh planning's", async () => {
    const app = await start(CHAIN, CHAIN_ORDER);
    expect(app.call("c.tsx#last")).toBe(30);
    const edited = { ...CHAIN, [A]: CHAIN[A].replace("BASE = 2", "BASE = 3") };
    const fresh = await linked(edited, CHAIN_ORDER);
    const target = retaining(app.view, fresh);
    expect(
      target.modules
        .filter((module) => app.view.modules.includes(module))
        .map((module) => module.path),
    ).toEqual(["b.tsx", "c.tsx", "d.tsx", "e.tsx"]);

    // Every body re-decoded: each is compared by node id, and still only a, b and c are walked.
    const full = counted(() => app.prepare(fresh));
    expect(full.counts.get(COMPARED)).toBe(5);
    expect(full.counts.get(WALKED)).toBe(3);
    // Retained units are not compared at all.
    const kept = counted(() => app.prepare(target));
    expect(kept.counts.get(COMPARED)).toBe(1);
    expect(kept.counts.get(WALKED)).toBe(3);
    expect(kept.value.diff).toEqual(full.value.diff);
    expect(kept.value.diff).toEqual({
      changed: [{ modulePath: A, localName: "BASE" }],
      removed: [],
      affected: [
        { modulePath: "b.tsx", localName: "NEXT" },
        { modulePath: "b.tsx", localName: "View" },
        { modulePath: "c.tsx", localName: "LAST" },
      ],
      reevaluated: [
        { modulePath: A, declaration: "BASE" },
        { modulePath: "b.tsx", declaration: "NEXT" },
        { modulePath: "c.tsx", declaration: "LAST" },
      ],
    });
    app.apply(kept.value);
    kept.value.commit();
    expect(app.call("c.tsx#last")).toBe(40);
    expect(app.call("d.tsx#name")).toBe("a");
    expect((await start(edited, CHAIN_ORDER)).call("c.tsx#last")).toBe(40);

    // The next edit, in a module nothing imports: only that module is compared and walked.
    const next = retaining(
      target,
      await linked(
        { ...edited, "e.tsx": edited["e.tsx"].replace("ALONE = 1", "ALONE = 5") },
        CHAIN_ORDER,
      ),
    );
    const lone = counted(() => app.prepare(next));
    expect(lone.counts.get(COMPARED)).toBe(1);
    expect(lone.counts.get(WALKED)).toBe(1);
    expect(lone.value.diff).toEqual({
      changed: [{ modulePath: "e.tsx", localName: "ALONE" }],
      removed: [],
      affected: [],
      reevaluated: [{ modulePath: "e.tsx", declaration: "ALONE" }],
    });
    app.apply(lone.value);
    lone.value.commit();
    expect(app.call("e.tsx#alone")).toBe(5);
    expect(app.call("c.tsx#last")).toBe(40);
  });

  it("a plan the probe made is the update the apply prepares: one planning, fresh planning's verdict and diff; a stale plan plans again", async () => {
    const app = await start(CHAIN, CHAIN_ORDER);
    const target = await linked(
      { ...CHAIN, [A]: CHAIN[A].replace("BASE = 2", "BASE = 3") },
      CHAIN_ORDER,
    );
    const fresh = app.prepare(target);

    const probe = counted(() => planRelaxedInstanceUpdate(app.instance, target));
    if (!probe.value.ok) throw new Error(probe.value.detail);
    // Planning compares; it walks no reader.
    expect(probe.counts.get(COMPARED)).toBe(5);
    expect(probe.counts.get(WALKED)).toBeUndefined();
    const plan = probe.value.plan;
    const prepared = counted(() => preparePlannedRelaxedInstanceUpdate(app.instance, plan));
    if (!prepared.value.ok) throw new Error(prepared.value.detail);
    expect(prepared.counts.get(COMPARED)).toBeUndefined();
    expect(prepared.counts.get(WALKED)).toBe(3);
    expect(prepared.value.update.diff).toEqual(fresh.diff);

    // Options apply to a plan as to fresh planning.
    const reset = [{ modulePath: "e.tsx", localName: "ALONE" }];
    const withReset = preparePlannedRelaxedInstanceUpdate(app.instance, plan, {
      resetDeclarations: reset,
    });
    const freshReset = prepareRelaxedInstanceUpdate(app.instance, target, {
      resetDeclarations: reset,
    });
    expect(withReset.ok && freshReset.ok && withReset.update.diff).toEqual(
      freshReset.ok && freshReset.update.diff,
    );
    expect(withReset.ok && withReset.update.diff.changed).toContainEqual({
      modulePath: "e.tsx",
      localName: "ALONE",
    });

    // A refusal is the same verdict either way.
    const statement = await linked(
      { ...CHAIN, "d.tsx": `${CHAIN["d.tsx"]}label();\n` },
      CHAIN_ORDER,
    );
    expect(planRelaxedInstanceUpdate(app.instance, statement)).toEqual(
      prepareRelaxedInstanceUpdate(app.instance, statement),
    );
    expect(planRelaxedInstanceUpdate(app.instance, statement)).toMatchObject({
      ok: false,
      reason: "module-statement-changed",
      detail: "d.tsx",
    });

    app.apply(prepared.value.update);
    prepared.value.update.commit();
    expect(app.call("c.tsx#last")).toBe(40);
    // The plan described the superseded revision: preparing it plans again against the running
    // one, which is the target itself, so no body is compared and nothing changed (the stale
    // analysis would report BASE changed).
    const stale = counted(() => preparePlannedRelaxedInstanceUpdate(app.instance, plan));
    expect(stale.counts.get(COMPARED)).toBeUndefined();
    const now = prepareRelaxedInstanceUpdate(app.instance, target);
    expect(stale.value.ok && stale.value.update.diff).toEqual(now.ok && now.update.diff);
    expect(stale.value.ok && stale.value.update.diff).toEqual({
      changed: [],
      removed: [],
      affected: [],
      reevaluated: [],
    });

    // A plan belongs to its instance.
    const other = await start(CHAIN, CHAIN_ORDER);
    expect(caught(() => preparePlannedRelaxedInstanceUpdate(other.instance, plan))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
  });
});

describe("Program in-place update: cross-host rows", () => {
  // `save` is a cross-host local: the server function `ops.ts#save`, reached through its slot.
  const SOURCE = `import { register } from "pkg";
import { save } from "srv";
export const act = register(save);
export function viaAct(v: number): unknown { return act(v); }
export function direct(v: number): unknown { return save(v); }
`;
  const SLOT = `cross-host:${A}#save`;
  const link = (
    entryId: string,
    call: CrossHostLinkRequirement["call"],
  ): CrossHostLinkRequirement => ({
    localSlot: SLOT,
    importingModulePath: A,
    localName: "save",
    serverPartitionId: "nf",
    serverModulePath: "ops.ts",
    serverLocalName: "save",
    entryId,
    ...(call === undefined ? {} : { call }),
  });
  const operation = (serverReferenceId: string) =>
    ({ kind: "operation", serverReferenceId }) as const;
  const refused = {
    ok: false,
    reason: "module-state-written",
    detail: `${A}#act initializer calls host function register at load`,
  };

  /**
   * A running instance whose host hands out one cell per revision for the slot, labelled
   * `host.cell` when resolved; a cell sends `host.reference` when called, as an application cell
   * reads the release's identity table at dispatch. An update's host sets both before the update
   * re-evaluates, as the application client swaps in the target's cross-host rows.
   */
  async function running(call: CrossHostLinkRequirement["call"]) {
    const host = {
      cell: "running",
      reference: call?.kind === "operation" ? call.serverReferenceId : "program",
    };
    const app = await start(
      { [A]: SOURCE },
      [A],
      { register: (f: (v: unknown) => unknown) => (v: unknown) => f(v) },
      {
        crossHost: {
          links: [link("server:ops.ts#save@b3:01", call)],
          resolve: (slot) => {
            expect(slot).toBe(SLOT);
            const cell = host.cell;
            return (v: unknown) => `${cell} ${host.reference} ${String(v)}`;
          },
        },
      },
    );
    return { app, host };
  }
  const target = async (entryId: string, call: CrossHostLinkRequirement["call"]) =>
    withCrossHost(await linked({ [A]: SOURCE }, [A]), [link(entryId, call)]);

  it("a server body edit keeps an operation row's call: its readers do not re-run and it moves to the target's cell", async () => {
    const { app, host } = await running(operation("ref:1"));
    expect(app.call(`${A}#viaAct`, 1)).toBe("running ref:1 1");
    const edited = await target("server:ops.ts#save@b3:02", operation("ref:2"));
    expect(app.prepare(edited).diff.affected).toEqual([]);
    // A revert leaves the running call on the running cell.
    host.cell = "target";
    const reverted = app.prepare(edited);
    app.apply(reverted);
    reverted.revert();
    host.cell = "running";
    expect(app.call(`${A}#viaAct`, 2)).toBe("running ref:1 2");
    host.cell = "target";
    host.reference = "ref:2";
    expect(applyInPlace(app.instance, edited)).toEqual({ ok: true });
    // `act` kept the call it wrapped at load; it and a fresh read go through the target's cell.
    expect(app.call(`${A}#viaAct`, 3)).toBe("target ref:2 3");
    expect(app.call(`${A}#direct`, 4)).toBe("target ref:2 4");
    // An entry id change alone (the same reference) retargets too.
    host.cell = "third";
    expect(
      applyInPlace(app.instance, await target("server:ops.ts#save@b3:03", operation("ref:2"))),
    ).toEqual({ ok: true });
    expect(app.call(`${A}#viaAct`, 5)).toBe("third ref:2 5");
  });

  it("a row the attempt adds moves the entry's shared call to its cell; the revert returns the call to the running cell", async () => {
    const B = "b.tsx";
    const OTHER = `import { save } from "srv";
export function viaB(v: number): unknown { return save(v); }
`;
    const entry = "server:ops.ts#save@b3:01";
    const otherLink: CrossHostLinkRequirement = {
      ...link(entry, operation("ref:1")),
      localSlot: `cross-host:${B}#save`,
      importingModulePath: B,
    };
    const app = await start(
      { [A]: SOURCE },
      [A],
      { register: (f: (v: unknown) => unknown) => f },
      {
        crossHost: {
          links: [link(entry, operation("ref:1"))],
          // One cell per importing module, as an application client binds each caller unit's stubs.
          resolve: (slot) => (v: unknown) => `${slot === SLOT ? "A" : "B"} ${String(v)}`,
        },
      },
    );
    expect(app.call(`${A}#viaAct`, 1)).toBe("A 1");
    const attempt = app.prepare(
      withCrossHost(await linked({ [A]: SOURCE, [B]: OTHER }, [A, B]), [
        link(entry, operation("ref:1")),
        otherLink,
      ]),
    );
    app.apply(attempt);
    // B's row reads the entry's one call: it now dispatches through B's cell, A's caller too.
    expect(app.call(`${B}#viaB`, 2)).toBe("B 2");
    expect(app.call(`${A}#viaAct`, 3)).toBe("B 3");
    attempt.revert();
    expect(app.call(`${A}#viaAct`, 4)).toBe("A 4");
  });

  it("another server function, a program row's new entry, or a row without its call rebinds the local and re-runs its readers", async () => {
    const moved = await running(operation("ref:1"));
    expect(
      applyInPlace(
        moved.app.instance,
        withCrossHost(await linked({ [A]: SOURCE }, [A]), [
          {
            ...link("server:other.ts#save@b3:02", operation("ref:2")),
            serverModulePath: "other.ts",
          },
        ]),
      ),
    ).toEqual(refused);
    const program = await running({ kind: "program" });
    expect(
      applyInPlace(
        program.app.instance,
        await target("server:ops.ts#save@b3:02", { kind: "program" }),
      ),
    ).toEqual(refused);
    // A hand-built view's row without `call` resolves by entry id.
    const bare = await running(undefined);
    expect(
      applyInPlace(bare.app.instance, await target("server:ops.ts#save@b3:02", undefined)),
    ).toEqual(refused);
  });
});

describe("Program in-place update: affected components", () => {
  // `Page` is affected through `label`, which re-evaluates because `suffix` changed; `routes` holds
  // `Page` as a value through a host call at load.
  const SOURCE = `import { register, render } from "pkg";
function suffix(): string { return "R"; }
const label = "page " + suffix();
export function Page() { return <p>{label}</p>; }
const routes = register([{ component: Page }]);
export function table(): unknown { return routes; }
export function page(): unknown { return Page; }
`;
  const values = () => ({
    register: (rows: unknown) => rows,
    render: (component: (props: object) => unknown) => component({}),
  });
  const edited = (source: string) => source.replace(`return "R";`, `return "T";`);

  it("a value holding an affected component that did not run at load keeps it: its reader does not re-run", async () => {
    const app = await start({ [A]: SOURCE }, [A], values());
    const table = app.call(`${A}#table`);
    const page = app.call(`${A}#page`);
    const update = app.prepare(await linked({ [A]: edited(SOURCE) }, [A]));
    expect(update.diff.affected).toEqual([
      { modulePath: A, localName: "label" },
      { modulePath: A, localName: "Page" },
    ]);
    expect(update.diff.reevaluated).toEqual([{ modulePath: A, declaration: "label" }]);
    expect(applyInPlace(app.instance, await linked({ [A]: edited(SOURCE) }, [A]))).toEqual({
      ok: true,
    });
    // `routes` kept its value and the component it holds is the same one.
    expect(app.call(`${A}#table`)).toBe(table);
    expect(app.call(`${A}#page`)).toBe(page);
  });

  it("a component that rendered at load still re-runs the values holding it", async () => {
    const source = `${SOURCE}const shown = render(Page);\nexport function view(): unknown { return shown; }\n`;
    const app = await start({ [A]: source }, [A], values());
    // `routes` re-runs again, and its load-time host call refuses the update before it applies.
    expect(applyInPlace(app.instance, await linked({ [A]: edited(source) }, [A]))).toEqual({
      ok: false,
      reason: "module-state-written",
      detail: `${A}#routes initializer calls host function register at load`,
    });
  });
});

describe("Program in-place update: components run by an update's re-run", () => {
  // `Page` returns `label` itself when asked, so a module value can hold its non-JSX output.
  const BASE = `function suffix(): string { return "R"; }
const label = "page " + suffix();
export function Page(props: { raw?: boolean }) { if (props.raw) return label; return <p>{label}</p>; }
export function value(): unknown { return shown; }
`;
  const holding = `${BASE}const shown = Page({ raw: true });\n`;
  const suffixEdited = (source: string) => source.replace(`return "R";`, `return "T";`);
  const update = async (app: Running, source: string) =>
    expect(applyInPlace(app.instance, await linked({ [A]: source }, [A]))).toEqual({ ok: true });

  it("a component whose replaced closure an update's re-run called still re-runs the value holding its output", async () => {
    const app = await start({ [A]: holding }, [A]);
    expect(app.call(`${A}#value`)).toBe("page R");
    // A body edit replaces `Page`'s closure; `shown` re-runs and calls the new one.
    const pageEdited = holding.replace("<p>{label}</p>", "<b>{label}</b>");
    await update(app, pageEdited);
    await update(app, suffixEdited(pageEdited));
    expect(app.call(`${A}#value`)).toBe("page T");
  });

  it("a component and the value calling it edited together still re-run that value on a later edit", async () => {
    const app = await start({ [A]: holding }, [A]);
    const both = holding
      .replace("<p>{label}</p>", "<b>{label}</b>")
      .replace("Page({ raw: true })", "Page({ raw: !false })");
    await update(app, both);
    await update(app, suffixEdited(both));
    expect(app.call(`${A}#value`)).toBe("page T");
  });

  it("a value an update made call the component re-runs on a later edit", async () => {
    const app = await start({ [A]: `${BASE}const shown: unknown = null;\n` }, [A]);
    await update(app, holding);
    expect(app.call(`${A}#value`)).toBe("page R");
    await update(app, suffixEdited(holding));
    expect(app.call(`${A}#value`)).toBe("page T");
  });
});

describe("import() of a partition module", () => {
  const B = "b.tsx";
  const TARGET = `export let count = 0;
export function bump(): void { count += 1; }
export function greet(): string { return "old"; }
export default function Heavy(): string { return "heavy"; }
`;
  const IMPORTER = `export let held: any;
export function load(): Promise<unknown> { return import("./b.tsx").then((ns) => { held = ns; return ns; }); }
export function both(): Promise<unknown> { return Promise.all([import("./b.tsx"), import("./b.tsx")]); }
export function greetVia(): string { return held.greet(); }
export function countVia(): number { return held.count; }
`;
  type Namespace = Record<string | symbol, unknown>;

  it("fulfils with one namespace per target whose descriptors are a native namespace's", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    const [first, second] = (await app.call(`${A}#both`)) as [Namespace, Namespace];
    expect(first).toBe(second);
    expect(await app.call(`${A}#load`)).toBe(first);
    expect(Object.getPrototypeOf(first)).toBeNull();
    expect(Object.isExtensible(first)).toBe(false);
    expect(Reflect.ownKeys(first)).toEqual([
      "bump",
      "count",
      "default",
      "greet",
      Symbol.toStringTag,
    ]);
    expect(first[Symbol.toStringTag]).toBe("Module");
    expect(Object.getOwnPropertyDescriptor(first, "count")).toEqual({
      value: 0,
      writable: true,
      enumerable: true,
      configurable: false,
    });
    expect(Reflect.set(first, "count", 5)).toBe(false);
    expect(Reflect.deleteProperty(first, "count")).toBe(false);
    expect(Reflect.defineProperty(first, "extra", { value: 1 })).toBe(false);
    expect((first.default as () => string)()).toBe("heavy");
  });

  it("import() runs in an async function across an await and in a generator body", async () => {
    const resumable = `export async function viaAwait(): Promise<string> {
  await Promise.resolve();
  const ns = await import("./b.tsx");
  return ns.greet();
}
export function* viaGenerator(): Generator<unknown> { yield 1; yield import("./b.tsx"); }
export function drain(): unknown[] { return [...viaGenerator()]; }
`;
    const app = await start({ [A]: resumable, [B]: TARGET }, [B, A]);
    expect(await app.call(`${A}#viaAwait`)).toBe("old");
    const [first, promise] = app.call(`${A}#drain`) as [number, Promise<Namespace>];
    expect(first).toBe(1);
    expect(((await promise).greet as () => string)()).toBe("old");
  });

  it("reads each export's cell on access: a later export let write shows through", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    const ns = (await app.call(`${A}#load`)) as Namespace;
    expect(ns.count).toBe(0);
    app.call(`${B}#bump`);
    expect(ns.count).toBe(1);
    // Interpreted code reads through the same namespace.
    expect(app.call(`${A}#countVia`)).toBe(1);
  });

  it("an import() evaluated during module initialization fulfils after the target initialized", async () => {
    const early = `export let seen: unknown = "pending";
import("./b.tsx").then((ns) => { seen = ns.ready; });
export function read(): unknown { return seen; }
`;
    // The importer initializes before its target: a reaction run before the target initialized
    // would read `ready` in its temporal dead zone and leave `seen` pending.
    const app = await start({ [A]: early, [B]: 'export const ready = "ready";\n' }, [A, B]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(app.call(`${A}#read`)).toBe("ready");
  });

  it("a body edit in the target updates in place; a namespace taken before returns the new function", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    const ns = (await app.call(`${A}#load`)) as Namespace;
    const greet = ns.greet as () => string;
    expect(greet()).toBe("old");
    expect(
      applyInPlace(
        app.instance,
        retaining(
          app.view,
          await linked({ [A]: IMPORTER, [B]: TARGET.replace('"old"', '"new"') }, [B, A]),
        ),
      ),
    ).toEqual({ ok: true });
    expect((ns.greet as () => string)()).toBe("new");
    expect(greet()).toBe("new");
    expect(app.call(`${A}#greetVia`)).toBe("new");
  });

  it("an export added to an import() target falls back with its reason", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    await app.call(`${A}#load`);
    const added = `${TARGET}export function extra(): number { return 1; }\n`;
    expect(
      applyInPlace(
        app.instance,
        retaining(app.view, await linked({ [A]: IMPORTER, [B]: added }, [B, A])),
      ),
    ).toEqual({ ok: false, reason: "roster-changed", detail: `namespace exports of ${B} differ` });
  });

  /** The importer without its `import()` calls, and without the target. */
  const withoutTarget = async () =>
    linked(
      {
        [A]: "export let held: any;\nexport function greetVia(): string { return held.greet(); }\n",
      },
      [A],
    );

  it("removing a target whose namespace exists falls back", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    await app.call(`${A}#load`);
    expect(applyInPlace(app.instance, retaining(app.view, await withoutTarget()))).toEqual({
      ok: false,
      reason: "roster-changed",
      detail: `namespace exports of ${B} differ`,
    });
  });

  it("removing a target no import() reached, with its import() calls, updates in place", async () => {
    const app = await start({ [A]: IMPORTER, [B]: TARGET }, [B, A]);
    expect(applyInPlace(app.instance, retaining(app.view, await withoutTarget()))).toEqual({
      ok: true,
    });
  });
});

/**
 * A changed environment row (`RelaxedInstanceUpdateOptions.changedAmbientRows`): the host replaced
 * `process` or `import.meta.env`, and the instance updates against its own unchanged record. A
 * variable is a constant the code reads, so each case states what the equal `const` edit does.
 */
describe("a changed environment row", () => {
  const PUBLIC_GLOBAL = Symbol.for("karst.public-env.v1");
  /** The frozen-data rows of `table` for the `.env` variables `env`, as an adapter reads them. */
  const rowsOf = (
    table: RelaxedAmbientTable,
    env: Readonly<Record<string, string>>,
  ): Readonly<Record<string, unknown>> =>
    table.projection === "server"
      ? readRelaxedAmbientEnvironment(table, { process: { env } }, Object.keys(env))
      : readRelaxedAmbientEnvironment(table, {
          [PUBLIC_GLOBAL]: Object.freeze(
            Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("PUBLIC_"))),
          ),
        });
  const startWith = (
    table: RelaxedAmbientTable,
    files: Readonly<Record<string, string>>,
    order: readonly string[],
    env: Readonly<Record<string, string>>,
    values: Readonly<Record<string, unknown>> = {},
  ): Promise<Running> =>
    start(files, order, values, {
      ambient: { table, values: stubAmbientValues(rowsOf(table, env), table) },
    });
  /** Prepare an update of `app` against its own record with every row of `env` named as changed. */
  const prepareRows = (
    app: Running,
    table: RelaxedAmbientTable,
    env: Readonly<Record<string, string>>,
  ) =>
    prepareRelaxedInstanceUpdate(app.instance, app.view, {
      changedAmbientRows: rowsOf(table, env),
    });
  const applyRows = (
    app: Running,
    table: RelaxedAmbientTable,
    env: Readonly<Record<string, string>>,
  ) => applyInPlace(app.instance, app.view, { changedAmbientRows: rowsOf(table, env) });
  const NOTHING = { changed: [], removed: [], affected: [], reevaluated: [] };
  const refs = (...names: string[]) => names.map((localName) => ({ modulePath: A, localName }));

  it("a function reads the new row on its next call and is not re-run; unrelated cells keep value and identity", async () => {
    const source = `let calls = 0;
const unrelated = { n: 1 };
let state = { hits: 0 };
export function key(): string | undefined { calls += 1; state.hits += 1; return process.env.KEY; }
export function viaGlobal(): string | undefined { return globalThis.process.env.KEY; }
export function sameRecord(): boolean { return globalThis.process === process && globalThis.globalThis === globalThis; }
export function url(): string | undefined { return import.meta.env.PUBLIC_URL; }
export function cells(): unknown[] { return [calls, unrelated, state]; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: source }, [A], { KEY: "a", PUBLIC_URL: "u1" });
    expect([app.call(`${A}#key`), app.call(`${A}#viaGlobal`), app.call(`${A}#url`)]).toEqual([
      "a",
      "a",
      "u1",
    ]);
    const before = app.call(`${A}#cells`) as unknown[];
    const prepared = prepareRows(app, SERVER_TABLE, { KEY: "b", PUBLIC_URL: "u2" });
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff).toEqual(NOTHING);
    app.apply(prepared.update);
    prepared.update.commit();
    // Nothing ran: the call count and both objects are the ones the instance held.
    const after = app.call(`${A}#cells`) as unknown[];
    expect(after[0]).toBe(1);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    expect([app.call(`${A}#key`), app.call(`${A}#viaGlobal`), app.call(`${A}#url`)]).toEqual([
      "b",
      "b",
      "u2",
    ]);
    expect(app.call(`${A}#sameRecord`)).toBe(true);
  });

  /** Every reader shape an environment change re-evaluates, and cells it must leave alone. */
  const READERS = `import { make } from "app";
export function viaFunction(): string { return "f:" + process.env.KEY; }
const NAME = "KEY";
export const direct = process.env.KEY;
export const through = viaFunction();
export const computed = process.env[NAME];
export const { KEY: picked } = process.env;
export const viaGlobal = globalThis.process.env.KEY;
export const names = Object.keys(process.env);
export const publicUrl = import.meta.env.PUBLIC_URL;
export const unrelated = { n: 1 };
export const made = make("x");
export function values(): unknown[] { return [direct, through, computed, picked, viaGlobal, names, publicUrl]; }
export function kept(): unknown[] { return [unrelated, made, NAME]; }
`;
  const PROCESS_READERS = ["direct", "through", "computed", "picked", "viaGlobal", "names"];
  // Host code runs at load after the readers: a frozen row is not state it could have written.
  const HOST = { make: (x: string) => ({ x }) };
  const ENV_A = { KEY: "a", PUBLIC_URL: "u1" };
  const ENV_B = { KEY: "b", SECOND: "s", PUBLIC_URL: "u2" };

  it("server: re-evaluates each load-time reader; the values equal a fresh instance's (warm = cold)", async () => {
    const app = await startWith(SERVER_TABLE, { [A]: READERS }, [A], ENV_A, HOST);
    const kept = app.call(`${A}#kept`) as unknown[];
    const prepared = prepareRows(app, SERVER_TABLE, ENV_B);
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff).toEqual({
      changed: [],
      removed: [],
      affected: refs(...PROCESS_READERS, "publicUrl"),
      reevaluated: [...PROCESS_READERS, "publicUrl"].map((declaration) => ({
        modulePath: A,
        declaration,
      })),
    });
    app.apply(prepared.update);
    prepared.update.commit();
    const cold = await startWith(SERVER_TABLE, { [A]: READERS }, [A], ENV_B, HOST);
    const warm = app.call(`${A}#values`);
    expect(warm).toEqual(cold.call(`${A}#values`));
    expect(warm).toEqual(["b", "f:b", "b", "b", "b", ["KEY", "SECOND", "PUBLIC_URL"], "u2"]);
    // Cells that read no row keep their values by identity.
    const after = app.call(`${A}#kept`) as unknown[];
    expect(after[0]).toBe(kept[0]);
    expect(after[1]).toBe(kept[1]);
    expect(after[2]).toBe("KEY");
  });

  it("only the named row is a changed value", async () => {
    const rows = rowsOf(SERVER_TABLE, ENV_B);
    const affectedBy = async (changedAmbientRows: Readonly<Record<string, unknown>>) => {
      const app = await startWith(SERVER_TABLE, { [A]: READERS }, [A], ENV_A, HOST);
      const prepared = prepareRelaxedInstanceUpdate(app.instance, app.view, { changedAmbientRows });
      if (!prepared.ok) throw new Error(prepared.detail);
      app.apply(prepared.update);
      prepared.update.commit();
      return [prepared.update.diff.affected, app.call(`${A}#values`)];
    };
    expect(await affectedBy({ process: rows.process })).toEqual([
      refs(...PROCESS_READERS),
      ["b", "f:b", "b", "b", "b", ["KEY", "SECOND", "PUBLIC_URL"], "u1"],
    ]);
    expect(await affectedBy({ "import.meta.env": rows["import.meta.env"] })).toEqual([
      refs("publicUrl"),
      ["a", "f:a", "a", "a", "a", ["KEY", "PUBLIC_URL"], "u2"],
    ]);
    expect(await affectedBy({})).toEqual([
      [],
      ["a", "f:a", "a", "a", "a", ["KEY", "PUBLIC_URL"], "u1"],
    ]);
  });

  it("client: import.meta.env readers re-evaluate, a reading component re-runs, a function reads live (warm = cold)", async () => {
    const source = `function label(): string { return "at " + import.meta.env.PUBLIC_URL; }
const NAME = "PUBLIC_URL";
let calls = 0;
export const url = import.meta.env.PUBLIC_URL;
export const through = label();
export const computed = import.meta.env[NAME];
export const unrelated = { n: 1 };
export function read(): string | undefined { calls += 1; return import.meta.env.PUBLIC_URL; }
export function View() { return <p>{import.meta.env.PUBLIC_URL}</p>; }
export function Other() { return <p>other</p>; }
export function values(): unknown[] { return [url, through, computed]; }
export function kept(): unknown[] { return [unrelated, calls]; }
`;
    const app = await startWith(CLIENT_TABLE, { [A]: source }, [A], ENV_A);
    expect(app.call(`${A}#read`)).toBe("u1");
    const kept = app.call(`${A}#kept`) as unknown[];
    const prepared = prepareRows(app, CLIENT_TABLE, ENV_B);
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff).toEqual({
      changed: [],
      removed: [],
      // `View` keeps its closure; the host re-runs its live instances. `read` runs on its next call.
      affected: refs("url", "through", "computed", "View"),
      reevaluated: ["url", "through", "computed"].map((declaration) => ({
        modulePath: A,
        declaration,
      })),
    });
    app.apply(prepared.update);
    prepared.update.commit();
    const cold = await startWith(CLIENT_TABLE, { [A]: source }, [A], ENV_B);
    expect(app.call(`${A}#values`)).toEqual(cold.call(`${A}#values`));
    expect(app.call(`${A}#values`)).toEqual(["u2", "at u2", "u2"]);
    const after = app.call(`${A}#kept`) as unknown[];
    expect(after[0]).toBe(kept[0]);
    expect(after[1]).toBe(1);
    expect(app.call(`${A}#read`)).toBe("u2");
  });

  it("a reader in another module, through an imported function, re-evaluates; a module's own process is not the row", async () => {
    const files = {
      "b.tsx": `export function key(): string | undefined { return process.env.KEY; }\nexport const local = "b";\n`,
      "c.tsx": `const process = { env: { KEY: "own" } };\nexport const shadowed = process.env.KEY;\n`,
      [A]: `import { key, local } from "./b";
import { shadowed } from "./c";
export const held = key();
export const other = local;
export function values(): unknown[] { return [held, other, shadowed]; }
`,
    };
    const order = ["b.tsx", "c.tsx", A];
    const app = await startWith(SERVER_TABLE, files, order, ENV_A);
    const prepared = prepareRows(app, SERVER_TABLE, ENV_B);
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff.affected).toEqual(refs("held"));
    app.apply(prepared.update);
    prepared.update.commit();
    expect(app.call(`${A}#values`)).toEqual(["b", "b", "own"]);
    expect(app.call(`${A}#values`)).toEqual(
      (await startWith(SERVER_TABLE, files, order, ENV_B)).call(`${A}#values`),
    );
  });

  it("refuses as the equal edit refuses: a class static read, a bare statement, a let whose initializer calls or constructs", async () => {
    const live = `export function key(): string | undefined { return process.env.KEY; }\n`;
    const cases: readonly (readonly [string, RelaxedAmbientTable, string, string])[] = [
      [
        `export class Config { static key = process.env.KEY; }\n`,
        SERVER_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      [
        `export class Config { static url = import.meta.env.PUBLIC_URL; }\n`,
        CLIENT_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      // `this` and `super` name the class and its base by no free name: the static initializer
      // read what the members it may have run read.
      [
        `export class Config { static read() { return process.env.KEY; } static key = this.read(); }\n`,
        SERVER_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      [
        `export class Config { v = process.env.KEY; static key = new this().v; }\n`,
        SERVER_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      [
        `class Base { static read() { return process.env.KEY; } }\nexport class Config extends Base { static key = super.read(); }\n`,
        SERVER_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      [
        `export class Config { static read() { return import.meta.env.PUBLIC_URL; } static url = this.read(); }\n`,
        CLIENT_TABLE,
        "class-changed",
        `${A}#Config`,
      ],
      // The table's record read by a computed key, or tested whole, may read `process`.
      [
        `const NAME = "crypto";\nexport class Caps { static has = typeof globalThis[NAME]; }\n`,
        SERVER_TABLE,
        "class-changed",
        `${A}#Caps`,
      ],
      [
        `"crypto" in globalThis;\n`,
        SERVER_TABLE,
        "module-state-written",
        `a module statement of ${A} reads ambient:process`,
      ],
      [
        `const seen: unknown[] = [];\nseen.push(process.env.KEY);\n`,
        SERVER_TABLE,
        "module-state-written",
        `a module statement of ${A} reads ambient:process`,
      ],
      [
        `const seen: unknown[] = [];\nseen.push(import.meta.env.PUBLIC_URL);\n`,
        CLIENT_TABLE,
        "module-state-written",
        `a module statement of ${A} reads ambient:import.meta.env`,
      ],
      [
        `function client(key: string | undefined) { return { key }; }\nlet held = client(process.env.KEY);\n`,
        SERVER_TABLE,
        "module-state-written",
        `kept ${A}#held initializer reads ambient:process`,
      ],
      [
        `let base = new URL(process.env.BASE ?? "https://x.test");\n`,
        SERVER_TABLE,
        "module-state-written",
        `kept ${A}#base initializer reads ambient:process`,
      ],
      [
        `function client() { return { key: globalThis.process.env.KEY }; }\nlet held = client();\n`,
        SERVER_TABLE,
        "module-state-written",
        `kept ${A}#held initializer reads ${A}#client`,
      ],
    ];
    for (const [source, table, reason, detail] of cases) {
      const server = table === SERVER_TABLE;
      const app = await startWith(table, { [A]: source + (server ? live : "") }, [A], ENV_A);
      expect(applyRows(app, table, ENV_B)).toEqual({ ok: false, reason, detail });
      // Nothing applied: the instance still reads the rows it had.
      if (server) expect(app.call(`${A}#key`)).toBe("a");
    }
  });

  it("a static initializer reading a changed const through this or super refuses the source edit too", async () => {
    const sources = [
      `const KEY = "a";\nexport class Config { static read() { return KEY; } static key = this.read(); }\n`,
      `const KEY = "a";\nexport class Config { v = KEY; static key = new this().v; }\n`,
      `const KEY = "a";\nclass Base { static read() { return KEY; } }\nexport class Config extends Base { static key = super.read(); }\n`,
    ];
    for (const source of sources) {
      const app = await start({ [A]: source }, [A]);
      const target = await linked({ [A]: source.replace(`"a"`, `"b"`) }, [A]);
      expect(applyInPlace(app.instance, target)).toEqual({
        ok: false,
        reason: "class-changed",
        detail: `${A}#Config`,
      });
    }
    // A static initializer whose class's members read no changed value keeps the class.
    const kept = `const KEY = "a";
export const key = KEY;
export class Counter { static make() { return 1; } static one = this.make(); }
`;
    const app = await start({ [A]: kept }, [A]);
    expect(
      applyInPlace(app.instance, await linked({ [A]: kept.replace(`"a"`, `"b"`) }, [A])),
    ).toEqual({ ok: true });
  });

  it("globalThis read by a literal key of another row is not a read of process", async () => {
    const source = `export class Caps { static has = typeof globalThis.crypto; }
typeof globalThis.crypto;
export const other = typeof globalThis.fetch;
export const viaGlobal = globalThis.process.env.KEY;
export const indexed = globalThis["process"].env.KEY;
const g = globalThis;
export const aliased = g.process.env.KEY;
export function values(): unknown[] { return [viaGlobal, indexed, aliased, g === globalThis, Caps.has, other]; }
export function caps(): unknown { return Caps; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_A);
    const caps = app.call(`${A}#caps`);
    const prepared = prepareRows(app, SERVER_TABLE, ENV_B);
    if (!prepared.ok) throw new Error(`${prepared.reason}: ${prepared.detail}`);
    // `other` reads the fetch row, which the replaced record holds unchanged.
    expect(prepared.update.diff.affected).toEqual(refs("viaGlobal", "indexed", "g", "aliased"));
    app.apply(prepared.update);
    prepared.update.commit();
    const cold = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_B);
    expect(app.call(`${A}#values`)).toEqual(cold.call(`${A}#values`));
    expect((app.call(`${A}#values`) as unknown[]).slice(0, 4)).toEqual(["b", "b", "b", true]);
    expect(app.call(`${A}#caps`)).toBe(caps);
  });

  it("a prepared row update applies only to the revision it was prepared from", async () => {
    const source = `export const key = process.env.KEY;
export function live(): unknown[] { return [key, process.env.KEY]; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_A);
    // Both updates keep the running view as their target: only the commit count tells them apart.
    const first = prepareRows(app, SERVER_TABLE, { KEY: "b" });
    const second = prepareRows(app, SERVER_TABLE, { KEY: "c" });
    if (!first.ok || !second.ok) throw new Error("prepare refused");
    app.apply(second.update);
    second.update.commit();
    expect(caught(() => app.apply(first.update))).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(app.call(`${A}#live`)).toEqual(["c", "c"]);
    // A reverted update commits nothing: one prepared beside it still applies.
    const third = prepareRows(app, SERVER_TABLE, { KEY: "d" });
    const fourth = prepareRows(app, SERVER_TABLE, { KEY: "e" });
    if (!third.ok || !fourth.ok) throw new Error("prepare refused");
    app.apply(third.update);
    third.update.revert();
    app.apply(fourth.update);
    fourth.update.commit();
    expect(app.call(`${A}#live`)).toEqual(["e", "e"]);
  });

  it("a plain-read let and call-written state keep their values, as the equal source edit leaves them", async () => {
    const state = (read: string): string => `let plain = ${read};
let cached: { key: unknown } | undefined;
export function client(): { key: unknown } {
  if (cached === undefined) cached = { key: ${read} };
  return cached;
}
export function values(): unknown[] { return [plain, client().key, ${read}]; }
`;
    // The variable as the code reads it, and as a constant an edit changes.
    const byRow = state("process.env.KEY");
    const byConst = (key: string): string => `const KEY = ${JSON.stringify(key)};\n${state("KEY")}`;
    const viaRow = await startWith(SERVER_TABLE, { [A]: byRow }, [A], ENV_A);
    const viaEdit = await startWith(SERVER_TABLE, { [A]: byConst("a") }, [A], ENV_A);
    for (const app of [viaRow, viaEdit]) expect(app.call(`${A}#values`)).toEqual(["a", "a", "a"]);
    expect(applyRows(viaRow, SERVER_TABLE, ENV_B)).toEqual({ ok: true });
    expect(applyInPlace(viaEdit.instance, await linked({ [A]: byConst("b") }, [A]))).toEqual({
      ok: true,
    });
    // State is kept, not reset: only the live read has the new value. A fresh start has it thrice.
    expect(viaRow.call(`${A}#values`)).toEqual(["a", "a", "b"]);
    expect(viaRow.call(`${A}#values`)).toEqual(viaEdit.call(`${A}#values`));
    const cold = await startWith(SERVER_TABLE, { [A]: byRow }, [A], ENV_B);
    expect(cold.call(`${A}#values`)).toEqual(["b", "b", "b"]);
  });

  it("a revert binds the replaced rows and values again; a later update applies", async () => {
    const source = `export const direct = process.env.KEY;
export function live(): unknown[] { return [process.env.KEY, globalThis.process.env.KEY, import.meta.env.PUBLIC_URL, direct]; }
export function rows(): unknown[] { return [process, globalThis, import.meta.env]; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_A);
    const rows = app.call(`${A}#rows`) as unknown[];
    const prepared = prepareRows(app, SERVER_TABLE, ENV_B);
    if (!prepared.ok) throw new Error(prepared.detail);
    app.apply(prepared.update);
    expect(app.call(`${A}#live`)).toEqual(["b", "b", "u2", "b"]);
    expect(prepared.update.replaced).toEqual([{ modulePath: A, localName: "direct", value: "a" }]);
    prepared.update.revert();
    expect(app.call(`${A}#live`)).toEqual(["a", "a", "u1", "a"]);
    const restored = app.call(`${A}#rows`) as unknown[];
    for (const [index, row] of rows.entries()) expect(restored[index]).toBe(row);
    expect(applyRows(app, SERVER_TABLE, ENV_B)).toEqual({ ok: true });
    expect(app.call(`${A}#live`)).toEqual(["b", "b", "u2", "b"]);
  });

  it("an apply that throws binds the replaced rows and values again", async () => {
    const source = `export const size = (process.env.KEY as string).length;
export function live(): unknown[] { return [process.env.KEY, globalThis.process.env.KEY, import.meta.env.PUBLIC_URL, size]; }
export function rows(): unknown[] { return [process, globalThis, import.meta.env]; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_A);
    const rows = app.call(`${A}#rows`) as unknown[];
    // The new environment drops KEY: the re-evaluated initializer throws.
    const prepared = prepareRows(app, SERVER_TABLE, { PUBLIC_URL: "u2" });
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(() => app.apply(prepared.update)).toThrow();
    expect(app.call(`${A}#live`)).toEqual(["a", "a", "u1", 1]);
    const restored = app.call(`${A}#rows`) as unknown[];
    for (const [index, row] of rows.entries()) expect(restored[index]).toBe(row);
    expect(applyRows(app, SERVER_TABLE, { KEY: "bcd", PUBLIC_URL: "u2" })).toEqual({ ok: true });
    expect(app.call(`${A}#live`)).toEqual(["bcd", "bcd", "u2", 3]);
  });

  it("applies with a changed target too: the edit and the row are one update", async () => {
    const running = `export const key = process.env.KEY;
export function greet(): string { return "hello " + key; }
`;
    const app = await startWith(SERVER_TABLE, { [A]: running }, [A], ENV_A);
    const target = await linked({ [A]: running.replace(`"hello "`, `"hi "`) }, [A]);
    const prepared = prepareRelaxedInstanceUpdate(app.instance, target, {
      changedAmbientRows: rowsOf(SERVER_TABLE, ENV_B),
    });
    if (!prepared.ok) throw new Error(prepared.detail);
    expect(prepared.update.diff).toEqual({
      changed: refs("greet"),
      removed: [],
      affected: refs("key"),
      reevaluated: [{ modulePath: A, declaration: "key" }],
    });
    app.apply(prepared.update);
    prepared.update.commit();
    expect(app.call(`${A}#greet`)).toBe("hi b");
  });

  it("refuses a row the table does not hold as frozen data, and a value that is not deeply frozen", async () => {
    const source = `export function url(): string | undefined { return import.meta.env.PUBLIC_URL; }\n`;
    const client = await startWith(CLIENT_TABLE, { [A]: source }, [A], ENV_A);
    const server = await startWith(SERVER_TABLE, { [A]: source }, [A], ENV_A);
    const rows = rowsOf(SERVER_TABLE, ENV_B);
    const refused = (app: Running, changedAmbientRows: Readonly<Record<string, unknown>>) =>
      caught(() => prepareRelaxedInstanceUpdate(app.instance, app.view, { changedAmbientRows }));
    // The client table has no `process` row; a host row is not replaceable.
    expect(refused(client, { process: rows.process })).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(refused(server, { Math: Object.freeze({}) })).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(refused(server, { process: { env: Object.freeze({}) } })).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(refused(server, { process: Object.freeze({ env: { KEY: "b" } }) })).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(refused(server, { "import.meta.env": null })).toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(server.call(`${A}#url`)).toBe("u1");
  });
});
