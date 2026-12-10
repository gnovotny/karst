/**
 * Native Solid callable identity is resolved provenance, never callee
 * spelling, and factory calls mint the installed rc.5 return shapes.
 */
import type { NormNode } from "@karst/nf-core";
import { Call, ChainCall } from "@karst/nf-core/nodes";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function nf(source: string) {
  return normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
}

const TYPE_ANN: NormNode = {
  kind: "TypeAnn",
  atoms: [],
  id: "synthetic-typeann-T",
  children: [
    { kind: "TypeRef", atoms: ["T"], children: [], id: "synthetic-typeref-T" } as NormNode,
  ],
} as NormNode;

function mapNorm(node: NormNode, fn: (n: NormNode) => NormNode): NormNode {
  const children = node.children.map((child) => mapNorm(child, fn));
  const next = children.every((child, index) => child === node.children[index])
    ? node
    : { ...node, children };
  return fn(next);
}

function insertTypeAnn(node: NormNode, index: number): NormNode {
  const children = [...node.children];
  children.splice(index, 0, TYPE_ANN);
  return { ...node, children };
}

function findNodes(root: NormNode, pred: (node: NormNode) => boolean): NormNode[] {
  const found: NormNode[] = [];
  const walk = (node: NormNode): void => {
    if (pred(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

function effectsOf(
  source: Awaited<ReturnType<typeof nf>>,
  foreignImports: ReadonlyArray<{ local: string; specifier: string; imported: string }>,
) {
  return analyzeModule(source, { foreignImports, grants: [] }).functions.App!.effects.map(
    renderEffect,
  );
}

const SIGNAL = {
  local: "createSignal",
  specifier: "solid-js",
  imported: "createSignal",
} as const;
const RUN = { local: "run", specifier: "pkg", imported: "run" } as const;
const SET_FLAG = { local: "setFlag", specifier: "pkg", imported: "setFlag" } as const;
const FIRST = { local: "first", specifier: "pkg", imported: "first" } as const;
const SECOND = { local: "second", specifier: "pkg", imported: "second" } as const;
const NESTED = { local: "nested", specifier: "pkg", imported: "nested" } as const;
const STORE = { local: "createStore", specifier: "solid-js", imported: "createStore" } as const;
const OPTIMISTIC_STORE = {
  local: "createOptimisticStore",
  specifier: "solid-js",
  imported: "createOptimisticStore",
} as const;
const MEMO = { local: "createMemo", specifier: "solid-js", imported: "createMemo" } as const;
const EFFECT = { local: "createEffect", specifier: "solid-js", imported: "createEffect" } as const;
const RENDER_EFFECT = {
  local: "createRenderEffect",
  specifier: "solid-js",
  imported: "createRenderEffect",
} as const;
const TRACKED_EFFECT = {
  local: "createTrackedEffect",
  specifier: "solid-js",
  imported: "createTrackedEffect",
} as const;
const PROJECTION = {
  local: "createProjection",
  specifier: "solid-js",
  imported: "createProjection",
} as const;
const OPTIMISTIC = {
  local: "createOptimistic",
  specifier: "solid-js",
  imported: "createOptimistic",
} as const;
const BOUNDARY = {
  local: "createErrorBoundary",
  specifier: "solid-js",
  imported: "createErrorBoundary",
} as const;

test("named alias preserves createSignal identity", async () => {
  const root = await nf(`
    import { createSignal as make } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = make(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [{ local: "make", specifier: "solid-js", imported: "createSignal" }, RUN]),
  ).toEqual(["calls foreign:pkg#run (envelope)", "calls foreign:solid-js#createSignal (envelope)"]);
});

test("namespace object destructuring preserves createSignal identity", async () => {
  const root = await nf(`
    import * as Solid from "solid-js";
    import { run } from "pkg";
    export function App() {
      const { createSignal: make } = Solid;
      const [value, setValue] = make(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  expect(effectsOf(root, [{ local: "Solid", specifier: "solid-js", imported: "*" }, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("namespace static member refinement preserves createSignal identity", async () => {
  const source = `
    import * as Solid from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = CALLEE(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `;
  const foreignImports = [{ local: "Solid", specifier: "solid-js", imported: "*" }, RUN];
  const member = await nf(source.replace("CALLEE", "Solid.createSignal"));
  const indexed = await nf(source.replace("CALLEE", `Solid["createSignal"]`));
  expect(effectsOf(member, foreignImports)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
  expect(effectsOf(indexed, foreignImports)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("dynamic namespace member degrades without minting a signal pair", async () => {
  const root = await nf(`
    import * as Solid from "solid-js";
    import { setFlag } from "pkg";
    export function App(props: { name: string }) {
      const [value] = Solid[props.name](0);
      value(() => setFlag());
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [{ local: "Solid", specifier: "solid-js", imported: "*" }, SET_FLAG]),
  ).toEqual(["calls foreign:pkg#setFlag (envelope)", "calls foreign:solid-js#* (envelope)"]);
});

test("direct and sync zero-parameter helper-returned createSignal calls have equivalent sound facts", async () => {
  const body = `
        setValue(() => run);
        value()();
        return <main />;
  `;
  const direct = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      ${body}
    }
  `);
  const helper = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      function factory() { return createSignal; }
      const [value, setValue] = factory()(0);
      ${body}
    }
  `);
  const aliased = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const make = createSignal;
      function factory() { return make; }
      const [value, setValue] = factory()(0);
      ${body}
    }
  `);
  const innerAlias = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      function factory() { const make = createSignal; return make; }
      const [value, setValue] = factory()(0);
      ${body}
    }
  `);
  const expected = [
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ];
  expect(effectsOf(direct, [SIGNAL, RUN])).toEqual(expected);
  expect(effectsOf(helper, [SIGNAL, RUN])).toEqual(expected);
  expect(effectsOf(aliased, [SIGNAL, RUN])).toEqual(expected);
  expect(effectsOf(innerAlias, [SIGNAL, RUN])).toEqual(expected);
});

test("local assignment, object/array field, parameter, capture, and helper return keep factory identity", async () => {
  const cases = [
    `
      const make = createSignal;
      const [value, setValue] = make(0);
    `,
    `
      const api = { make: createSignal };
      const [value, setValue] = api.make(0);
    `,
    `
      const api = [createSignal];
      const [value, setValue] = api[0](0);
    `,
    `
      function wrap(make) { return make(0); }
      const [value, setValue] = wrap(createSignal);
    `,
    `
      const hold = () => createSignal;
      function later() { return hold()(0); }
      const [value, setValue] = later();
    `,
    `
      function factory() { return createSignal; }
      const [value, setValue] = factory()(0);
    `,
  ];
  for (const body of cases) {
    const root = await nf(`
      import { createSignal } from "solid-js";
      import { run } from "pkg";
      export function App() {
        ${body}
        setValue(() => run);
        value()();
        return <main />;
      }
    `);
    expect(effectsOf(root, [SIGNAL, RUN]), body).toEqual([
      "calls foreign:pkg#run (envelope)",
      "calls foreign:solid-js#createSignal (envelope)",
    ]);
  }
});

test("pair indexing matches destructuring for getter and setter", async () => {
  const destructured = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  const indexed = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const pair = createSignal(0);
      pair[1](() => run);
      pair[0]()();
      return <main />;
    }
  `);
  expect(effectsOf(destructured, [SIGNAL, RUN])).toEqual(effectsOf(indexed, [SIGNAL, RUN]));
});

test("generic type arguments do not change createSignal or createMemo facts", async () => {
  const signal = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal<number>(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  const signalPlain = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  expect(effectsOf(signal, [SIGNAL, RUN])).toEqual(effectsOf(signalPlain, [SIGNAL, RUN]));

  const memo = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo<number>(() => { run(); return 1; });
      return <main>{value()}</main>;
    }
  `);
  const memoPlain = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => { run(); return 1; });
      return <main>{value()}</main>;
    }
  `);
  const memoImports = [{ local: "createMemo", specifier: "solid-js", imported: "createMemo" }, RUN];
  expect(effectsOf(memo, memoImports)).toEqual(effectsOf(memoPlain, memoImports));
  expect(effectsOf(memo, memoImports)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);
});

test("local and foreign same-name functions stay ordinary", async () => {
  const local = await nf(`
    import { setFlag } from "pkg";
    function createSignal(cb) { cb(); return 0; }
    export function App() {
      createSignal(() => setFlag());
      return <main />;
    }
  `);
  expect(effectsOf(local, [SET_FLAG])).toEqual(["calls foreign:pkg#setFlag (envelope)"]);

  const foreign = await nf(`
    import { createSignal } from "other";
    import { setFlag } from "pkg";
    export function App() {
      const [value] = createSignal(0);
      value(() => setFlag());
      return <main />;
    }
  `);
  expect(
    effectsOf(foreign, [
      { local: "createSignal", specifier: "other", imported: "createSignal" },
      SET_FLAG,
    ]),
  ).toEqual([
    "calls foreign:other#createSignal (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
  ]);
});

test("createOptimistic mints a signal pair", async () => {
  const root = await nf(`
    import { createOptimistic } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createOptimistic(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createOptimistic", specifier: "solid-js", imported: "createOptimistic" },
      RUN,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimistic (envelope)",
  ]);
});

test("plain createStore mints a store pair whose fields keep seed authority", async () => {
  const root = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store, setStore] = createStore({ handler: run });
      store.handler();
      setStore((draft) => { draft.handler = run; });
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createStore", specifier: "solid-js", imported: "createStore" },
      RUN,
    ]),
  ).toEqual(["calls foreign:pkg#run (envelope)", "calls foreign:solid-js#createStore (envelope)"]);
});

test("store setter draft reads and writes share the proxy snapshot", async () => {
  const fromDraft = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [, setStore] = createStore({ handler: run });
      setStore((draft) => draft.handler());
      return <main />;
    }
  `);
  const afterWrite = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store, setStore] = createStore({});
      setStore((draft) => { draft.handler = run; });
      store.handler();
      return <main />;
    }
  `);
  const optimistic = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store, setStore] = createOptimisticStore({});
      setStore((draft) => { draft.handler = run; });
      store.handler();
      return <main />;
    }
  `);
  const storeImports = [
    { local: "createStore", specifier: "solid-js", imported: "createStore" },
    RUN,
  ];
  expect(effectsOf(fromDraft, storeImports)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);
  expect(effectsOf(afterWrite, storeImports)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);
  expect(
    effectsOf(optimistic, [
      { local: "createOptimisticStore", specifier: "solid-js", imported: "createOptimisticStore" },
      RUN,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);
});

test("derived createStore returns authority assigned into its owned draft", async () => {
  const root = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((draft) => { draft.handler = run; }, {});
      store.handler();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createStore", specifier: "solid-js", imported: "createStore" },
      RUN,
    ]),
  ).toEqual(["calls foreign:pkg#run (envelope)", "calls foreign:solid-js#createStore (envelope)"]);
});

test("derived root-array owned drafts accept nested index writes without KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const projection = {
    local: "createProjection",
    specifier: "solid-js",
    imported: "createProjection",
  } as const;

  const storeRoot = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => { d[0].handler = run; }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(storeRoot, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nested = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => { d[0][0].handler = run; }, [[{}]]);
      store[0][0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(nested, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const replaced = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => [{ handler: run }], []);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(replaced, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const projected = await nf(`
    import { createProjection } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const store = createProjection((d) => { d[0].handler = run; }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(projected, [projection, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createProjection (envelope)",
  ]);

  const optimistic = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createOptimisticStore((d) => { d[0].handler = run; }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(optimistic, [OPTIMISTIC_STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);

  await expect(
    nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createStore((d) => { const f = () => {}; f.handler = run; }, []);
      return <main />;
    }
  `).then((root) => effectsOf(root, [STORE, RUN])),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    message: expect.stringContaining("member assignment"),
  });
});

test("store sequential updaters join draft state and keep nested writes", async () => {
  const overwrite = await nf(`
    import { createStore } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const [s, setS] = createStore({ handler: first });
      setS(d => { d.handler = second });
      setS(d => { d.handler() });
      s.handler();
      return <main />;
    }
  `);
  expect(effectsOf(overwrite, [STORE, FIRST, SECOND])).toEqual([
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const emptySetter = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [s, setS] = createStore({ handler: run });
      setS(d => {});
      s.handler();
      return <main />;
    }
  `);
  expect(effectsOf(emptySetter, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nested = await nf(`
    import { createStore } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const [s, setS] = createStore({ nested: { handler: first } });
      setS(d => { d.nested.handler = second });
      s.nested.handler();
      return <main />;
    }
  `);
  expect(effectsOf(nested, [STORE, FIRST, SECOND])).toEqual([
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nestedArray = await nf(`
    import { createStore } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const [s, setS] = createStore({ items: [{ handler: first }] });
      setS(d => { d.items[0].handler = second });
      s.items[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(nestedArray, [STORE, FIRST, SECOND])).toEqual([
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const optimisticOverwrite = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const [s, setS] = createOptimisticStore({ handler: first });
      setS(d => { d.handler = second });
      setS(d => { d.handler() });
      s.handler();
      return <main />;
    }
  `);
  expect(effectsOf(optimisticOverwrite, [OPTIMISTIC_STORE, FIRST, SECOND])).toEqual([
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);

  const optimisticEmpty = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [s, setS] = createOptimisticStore({ handler: run });
      setS(d => {});
      s.handler();
      return <main />;
    }
  `);
  expect(effectsOf(optimisticEmpty, [OPTIMISTIC_STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);

  const optimisticNested = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const [s, setS] = createOptimisticStore({ nested: { handler: first } });
      setS(d => { d.nested.handler = second });
      s.nested.handler();
      return <main />;
    }
  `);
  expect(effectsOf(optimisticNested, [OPTIMISTIC_STORE, FIRST, SECOND])).toEqual([
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);
});

test("createReaction returns an arming function, not the factory", async () => {
  const root = await nf(`
    import { createReaction } from "solid-js";
    import { run, setFlag } from "pkg";
    export function App() {
      const track = createReaction(() => run());
      track(() => setFlag());
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createReaction", specifier: "solid-js", imported: "createReaction" },
      RUN,
      SET_FLAG,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createReaction (envelope)",
  ]);
});

test("createReaction arm returns undefined so a later call cannot retain nested authority", async () => {
  const root = await nf(`
    import { createReaction } from "solid-js";
    import { run, setFlag, nested } from "pkg";
    export function App() {
      const track = createReaction(() => run());
      track(() => setFlag())(() => nested());
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createReaction", specifier: "solid-js", imported: "createReaction" },
      RUN,
      SET_FLAG,
      NESTED,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createReaction (envelope)",
  ]);
});

test("createReaction tracking callback ignores its return and does not escape that authority", async () => {
  const reaction = {
    local: "createReaction",
    specifier: "solid-js",
    imported: "createReaction",
  } as const;

  const ignoredReturn = await nf(`
    import { createReaction } from "solid-js";
    import { run, nested } from "pkg";
    export function App() {
      const track = createReaction(() => run());
      track(() => nested);
      return <main />;
    }
  `);
  expect(effectsOf(ignoredReturn, [reaction, RUN, NESTED])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createReaction (envelope)",
  ]);

  const bodyEffects = await nf(`
    import { createReaction } from "solid-js";
    import { run, setFlag, nested } from "pkg";
    export function App() {
      const track = createReaction(() => run());
      track(() => { setFlag(); return nested; });
      return <main />;
    }
  `);
  expect(effectsOf(bodyEffects, [reaction, RUN, SET_FLAG, NESTED])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createReaction (envelope)",
  ]);
});

test("createRoot, runWithOwner, and untrack return the callback result", async () => {
  const root = await nf(`
    import { createRoot, runWithOwner, untrack } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const fromRoot = createRoot(() => run);
      const fromOwner = runWithOwner(null, () => run);
      const fromUntrack = untrack(() => run);
      fromRoot();
      fromOwner();
      fromUntrack();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createRoot", specifier: "solid-js", imported: "createRoot" },
      { local: "runWithOwner", specifier: "solid-js", imported: "runWithOwner" },
      { local: "untrack", specifier: "solid-js", imported: "untrack" },
      RUN,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createRoot (envelope)",
    "calls foreign:solid-js#runWithOwner (envelope)",
    "calls foreign:solid-js#untrack (envelope)",
  ]);
});

test("createRevealOrder returns the callback result, not an accessor array", async () => {
  const root = await nf(`
    import { createRevealOrder } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const view = createRevealOrder(() => run);
      view();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createRevealOrder", specifier: "solid-js", imported: "createRevealOrder" },
      RUN,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createRevealOrder (envelope)",
  ]);
});

test("createErrorBoundary fallback models error and reset parameters", async () => {
  const root = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { run, setFlag } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => 1,
        (error, reset) => {
          error();
          reset();
          error(() => setFlag());
          return run();
        },
      );
      return <main>{view()}</main>;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createErrorBoundary", specifier: "solid-js", imported: "createErrorBoundary" },
      RUN,
      SET_FLAG,
    ]),
  ).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);
});

test("createErrorBoundary joins success with possible fallback effects", async () => {
  const root = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { first, second } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => first,
        () => second,
      );
      view()();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createErrorBoundary", specifier: "solid-js", imported: "createErrorBoundary" },
      FIRST,
      SECOND,
    ]),
  ).toEqual([
    "calls foreign:pkg#first (envelope)",
    "calls foreign:pkg#second (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);
});

test("createErrorBoundary reset returns void so calling it cannot retain nested authority", async () => {
  const root = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { first, nested } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => first(),
        (error, reset) => {
          reset()(() => nested());
          return 0;
        },
      );
      view();
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createErrorBoundary", specifier: "solid-js", imported: "createErrorBoundary" },
      FIRST,
      NESTED,
    ]),
  ).toEqual([
    "calls foreign:pkg#first (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);
});

test("an open-client Promise resolver retained for a later handler stays callable", async () => {
  const root = await nf(`
    const control: { resolve: ((value: string) => void) | undefined } = { resolve: undefined };
    export function App() {
      const NativePromise = Promise;
      function take(): Promise<string> {
        return new NativePromise((resolve) => { control.resolve = resolve; });
      }
      take();
      function release() {
        const resolve = control.resolve;
        control.resolve = undefined;
        if (resolve) resolve("ready");
      }
      return <button onClick={() => release()}>Release</button>;
    }
  `);
  expect(effectsOf(root, [])).toEqual([]);
});

test("an open-client Promise rejector retained for a later handler stays callable", async () => {
  const root = await nf(`
    const control: { reject: ((reason: Error) => void) | undefined } = { reject: undefined };
    export function App() {
      const NativePromise = Promise;
      function take(): Promise<string> {
        return new NativePromise((_resolve, reject) => { control.reject = reject; });
      }
      take().catch(() => {});
      function release() {
        const reject = control.reject;
        control.reject = undefined;
        if (reject) reject(new Error("denied"));
      }
      return <button onClick={() => release()}>Release</button>;
    }
  `);
  expect(effectsOf(root, [])).toEqual([]);
});

test("Promise resolution retains possible foreign thenable authority", async () => {
  const root = await nf(`
    import { thenable } from "pkg";
    export function App() {
      new Promise((resolve) => resolve(thenable));
      return <main />;
    }
  `);
  expect(effectsOf(root, [{ local: "thenable", specifier: "pkg", imported: "thenable" }])).toEqual([
    "calls foreign:pkg#thenable (envelope)",
  ]);
});

test("a shadowed Promise constructor does not acquire the ambient executor contract", async () => {
  const root = await nf(`
    import { consume } from "pkg";
    export function App() {
      let retained: ((value: string) => void) | undefined;
      function Promise(executor) {
        consume(executor);
      }
      new Promise((resolve) => { retained = resolve; });
      function release() {
        if (retained) retained("ready");
      }
      return <button onClick={() => release()}>Release</button>;
    }
  `);
  // The executor reaches the package, not the ambient contract: `retained` is what the
  // package passed it, unmodelled data, so calling it is an opaque call.
  expect(effectsOf(root, [{ local: "consume", specifier: "pkg", imported: "consume" }])).toEqual([
    "calls foreign:pkg#consume (envelope)",
  ]);
});

test("createErrorBoundary feeds the caught thrown Abs to error() and does not leak that lane", async () => {
  const boundary = {
    local: "createErrorBoundary",
    specifier: "solid-js",
    imported: "createErrorBoundary",
  } as const;

  const cause = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => { throw run; },
        (error) => error().cause(),
      );
      view();
      return <main />;
    }
  `);
  expect(effectsOf(cause, [boundary, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);

  const unusedThrow = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => { throw run; },
        () => 0,
      );
      view();
      return <main />;
    }
  `);
  expect(effectsOf(unusedThrow, [boundary, RUN])).toEqual([
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);

  const fallbackThrow = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { first, nested } from "pkg";
    export function App() {
      try {
        createErrorBoundary(
          () => first(),
          () => { throw nested; },
        );
      } catch (e) {
        e();
      }
      return <main />;
    }
  `);
  expect(effectsOf(fallbackThrow, [boundary, FIRST, NESTED])).toEqual([
    "calls foreign:pkg#first (envelope)",
    "calls foreign:pkg#nested (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);
});

test("boundary accessors ignore leftover callbacks", async () => {
  const root = await nf(`
    import { createErrorBoundary, createLoadingBoundary } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const errored = createErrorBoundary(() => 1, () => 0);
      const loading = createLoadingBoundary(() => 1, () => 0);
      errored(() => setFlag());
      loading(() => setFlag());
      return <main />;
    }
  `);
  expect(
    effectsOf(root, [
      { local: "createErrorBoundary", specifier: "solid-js", imported: "createErrorBoundary" },
      { local: "createLoadingBoundary", specifier: "solid-js", imported: "createLoadingBoundary" },
      SET_FLAG,
    ]),
  ).toEqual([
    "calls foreign:solid-js#createErrorBoundary (envelope)",
    "calls foreign:solid-js#createLoadingBoundary (envelope)",
  ]);
});

test("lazy memo options defer eager init without dropping later reads", async () => {
  const memo = { local: "createMemo", specifier: "solid-js", imported: "createMemo" } as const;
  const signal = {
    local: "createSignal",
    specifier: "solid-js",
    imported: "createSignal",
  } as const;
  const optimistic = {
    local: "createOptimistic",
    specifier: "solid-js",
    imported: "createOptimistic",
  } as const;

  const unreadLazy = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main />;
    }
  `);
  expect(effectsOf(unreadLazy, [memo, RUN])).toEqual([
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const readLazy = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `);
  expect(effectsOf(readLazy, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler());
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { lazy: false });
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = { lazy: false };
      const value = createMemo(() => later.handler(), options);
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = () => ({ lazy: true });
      const value = createMemo(() => later.handler(), options());
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = { lazy: true };
      const value = createMemo(() => later.handler(), options);
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = () => ({ lazy: true });
      createMemo(() => later.handler(), options());
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    import { options } from "opts";
    export function App() {
      const value = createMemo(() => later.handler(), options);
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  const lazySignal = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value] = createSignal(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `);
  expect(effectsOf(lazySignal, [signal, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const lazyOptimistic = await nf(`
    import { createOptimistic } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value] = createOptimistic(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main>{value()}</main>;
    }
  `);
  expect(effectsOf(lazyOptimistic, [optimistic, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimistic (envelope)",
  ]);

  const referencedEager = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = { lazy: false };
      createMemo(() => run(), options);
      return <main />;
    }
  `);
  expect(effectsOf(referencedEager, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const factoryEager = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const options = () => ({ lazy: false });
      createMemo(() => run(), options());
      return <main />;
    }
  `);
  expect(effectsOf(factoryEager, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const dynamicLazy = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App(props: { lazy: boolean }) {
      createMemo(() => run(), { lazy: props.lazy });
      return <main />;
    }
  `);
  expect(effectsOf(dynamicLazy, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const importedOptions = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    import { options } from "opts";
    export function App() {
      createMemo(() => run(), options);
      return <main />;
    }
  `);
  expect(
    effectsOf(importedOptions, [
      memo,
      RUN,
      { local: "options", specifier: "opts", imported: "options" },
    ]),
  ).toEqual([
    "calls foreign:opts#options (envelope)",
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);
});

test("known computed option keys other than lazy stay definite eager", async () => {
  const memo = { local: "createMemo", specifier: "solid-js", imported: "createMemo" } as const;

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { ["name"]: "x" });
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createMemo(() => later.handler(), { ["lazy"]: true });
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  const knownLazy = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createMemo(() => run(), { ["lazy"]: true });
      return <main />;
    }
  `);
  expect(effectsOf(knownLazy, [memo, RUN])).toEqual([
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const knownNameBody = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createMemo(() => run(), { ["name"]: "x" });
      return <main />;
    }
  `);
  expect(effectsOf(knownNameBody, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App(props: { k: string }) {
      createMemo(() => later.handler(), { [props.k]: true });
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  const unknownKey = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App(props: { k: string }) {
      createMemo(() => run(), { [props.k]: true });
      return <main />;
    }
  `);
  expect(effectsOf(unknownKey, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  await expect(
    nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App(props: { opts: object }) {
      createMemo(() => later.handler(), { ...props.opts });
      const later = { handler: run };
      return <main />;
    }
  `),
  ).rejects.toMatchObject({ code: "KST_COMPONENT_DECLARATION_FORM_INVALID" });

  const spread = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App(props: { opts: object }) {
      createMemo(() => run(), { ...props.opts });
      return <main />;
    }
  `);
  expect(effectsOf(spread, [memo, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);
});

test("malformed Call/ChainCall cannot treat TypeAnn as a memo option or argument", async () => {
  const memo = { local: "createMemo", specifier: "solid-js", imported: "createMemo" } as const;
  const imports = [memo, RUN];
  const unreadLazy = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main />;
    }
  `);
  expect(effectsOf(unreadLazy, imports)).toEqual(["calls foreign:solid-js#createMemo (envelope)"]);

  const malformedCall = mapNorm(unreadLazy, (node) => {
    if (
      node.kind !== "Call" ||
      node.children[0]?.kind !== "Ident" ||
      node.children[0].atoms[0] !== "createMemo"
    ) {
      return node;
    }
    // A bare TypeAnn (outside the TypeArgs field) at the options argument slot.
    return insertTypeAnn(node, 3);
  });
  const memoCall = findNodes(
    malformedCall,
    (node) => node.kind === "Call" && node.children[0]?.atoms[0] === "createMemo",
  )[0]!;
  expect(Call.is(memoCall) && Call.arg(memoCall, 1).kind).toBe("TypeAnn");
  expect(() => effectsOf(malformedCall, imports)).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );

  const unreadLazyOptional = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo?.(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main />;
    }
  `);
  expect(effectsOf(unreadLazyOptional, imports)).toEqual([
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const malformedChain = mapNorm(unreadLazyOptional, (node) =>
    node.kind === "ChainCall" ? insertTypeAnn(node, 2) : node,
  );
  const chainCall = findNodes(malformedChain, (node) => node.kind === "ChainCall")[0]!;
  expect(ChainCall.is(chainCall) && ChainCall.arg(chainCall, 1).kind).toBe("TypeAnn");
  expect(() => effectsOf(malformedChain, imports)).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("callback-held setter authority remains after the factory returns", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    function hold(write) { write(() => run); }
    export function App() {
      const [value, setValue] = createSignal(0);
      hold(setValue);
      value()();
      return <main />;
    }
  `);
  expect(effectsOf(root, [SIGNAL, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createEffect compute result flows into apply and does not use UNKNOWN_ARG", async () => {
  const twoPhase = await nf(`
    import { createEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createEffect(() => run, value => value());
      return <main />;
    }
  `);
  expect(effectsOf(twoPhase, [EFFECT, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createEffect (envelope)",
  ]);

  const generic = await nf(`
    import { createEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createEffect<() => void>(() => run, value => value());
      return <main />;
    }
  `);
  expect(effectsOf(generic, [EFFECT, RUN])).toEqual(effectsOf(twoPhase, [EFFECT, RUN]));
});

test("createEffect bundle runs effect and error, honors cleanup, and returns void", async () => {
  const bundle = await nf(`
    import { createEffect } from "solid-js";
    import { run, setFlag } from "pkg";
    export function App() {
      createEffect(
        () => { throw run; },
        {
          effect: () => setFlag(),
          error: (error) => error(),
        },
      );
      return <main />;
    }
  `);
  expect(effectsOf(bundle, [EFFECT, RUN, SET_FLAG])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createEffect (envelope)",
  ]);

  const cleanup = await nf(`
    import { createEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createEffect(() => 1, () => () => run());
      return <main />;
    }
  `);
  expect(effectsOf(cleanup, [EFFECT, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createEffect (envelope)",
  ]);

  const nativeVoid = await nf(`
    import { createEffect } from "solid-js";
    import { run, nested } from "pkg";
    export function App() {
      createEffect(() => run(), () => 0)(() => nested());
      return <main />;
    }
  `);
  expect(effectsOf(nativeVoid, [EFFECT, RUN, NESTED])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createEffect (envelope)",
  ]);
});

test("deprecated one-argument createEffect is not valid two-phase apply", async () => {
  const stored = await nf(`
    import { createEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createEffect(() => run);
      return <main />;
    }
  `);
  expect(effectsOf(stored, [EFFECT, RUN])).toEqual([
    "calls foreign:solid-js#createEffect (envelope)",
  ]);

  const body = await nf(`
    import { createEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createEffect(() => { run(); });
      return <main />;
    }
  `);
  expect(effectsOf(body, [EFFECT, RUN])).toEqual([
    "calls foreign:solid-js#createEffect (envelope)",
  ]);
});

test("direct and aliased createRenderEffect are equivalent two-phase effects", async () => {
  const direct = await nf(`
    import { createRenderEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createRenderEffect(() => run, value => value());
      return <main />;
    }
  `);
  const aliased = await nf(`
    import { createRenderEffect as paint } from "solid-js";
    import { run } from "pkg";
    export function App() {
      paint(() => run, value => value());
      return <main />;
    }
  `);
  expect(effectsOf(direct, [RENDER_EFFECT, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createRenderEffect (envelope)",
  ]);
  expect(
    effectsOf(aliased, [
      { local: "paint", specifier: "solid-js", imported: "createRenderEffect" },
      RUN,
    ]),
  ).toEqual(effectsOf(direct, [RENDER_EFFECT, RUN]));
});

test("createTrackedEffect runs the callback, honors cleanup, and returns void", async () => {
  const body = await nf(`
    import { createTrackedEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createTrackedEffect(() => { run(); });
      return <main />;
    }
  `);
  expect(effectsOf(body, [TRACKED_EFFECT, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createTrackedEffect (envelope)",
  ]);

  const cleanup = await nf(`
    import { createTrackedEffect } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createTrackedEffect(() => () => run());
      return <main />;
    }
  `);
  expect(effectsOf(cleanup, [TRACKED_EFFECT, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createTrackedEffect (envelope)",
  ]);

  const nativeVoid = await nf(`
    import { createTrackedEffect } from "solid-js";
    import { run, nested } from "pkg";
    export function App() {
      createTrackedEffect(() => run())(() => nested());
      return <main />;
    }
  `);
  expect(effectsOf(nativeVoid, [TRACKED_EFFECT, RUN, NESTED])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createTrackedEffect (envelope)",
  ]);
});

test("direct and imported-alias lifecycle calls retain setup and cleanup effects", async () => {
  const direct = await nf(`
    import { onSettled, onCleanup } from "solid-js";
    import { setup, dispose, release } from "pkg";
    export function App() {
      onSettled(() => { setup(); return () => dispose(); });
      onCleanup(() => release());
      return <main />;
    }
  `);
  const aliased = await nf(`
    import { onSettled as settle, onCleanup as registerCleanup } from "solid-js";
    import { setup, dispose, release } from "pkg";
    export function App() {
      settle(() => { setup(); return () => dispose(); });
      registerCleanup(() => release());
      return <main />;
    }
  `);
  const callbackImports = [
    { local: "setup", specifier: "pkg", imported: "setup" },
    { local: "dispose", specifier: "pkg", imported: "dispose" },
    { local: "release", specifier: "pkg", imported: "release" },
  ] as const;
  const expected = [
    "calls foreign:pkg#dispose (envelope)",
    "calls foreign:pkg#release (envelope)",
    "calls foreign:pkg#setup (envelope)",
    "calls foreign:solid-js#onCleanup (envelope)",
    "calls foreign:solid-js#onSettled (envelope)",
  ];
  expect(
    effectsOf(direct, [
      { local: "onSettled", specifier: "solid-js", imported: "onSettled" },
      { local: "onCleanup", specifier: "solid-js", imported: "onCleanup" },
      ...callbackImports,
    ]),
  ).toEqual(expected);
  expect(
    effectsOf(aliased, [
      { local: "settle", specifier: "solid-js", imported: "onSettled" },
      { local: "registerCleanup", specifier: "solid-js", imported: "onCleanup" },
      ...callbackImports,
    ]),
  ).toEqual(expected);
});

test("eager computed factories store returned callables instead of invoking them", async () => {
  const unreadMemo = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createMemo(() => run);
      return <main />;
    }
  `);
  expect(effectsOf(unreadMemo, [MEMO, RUN])).toEqual([
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const memoBody = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createMemo(() => { run(); return 1; });
      return <main />;
    }
  `);
  expect(effectsOf(memoBody, [MEMO, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const memoLater = await nf(`
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const m = createMemo(() => (x) => x());
      m()(() => run());
      return <main />;
    }
  `);
  expect(effectsOf(memoLater, [MEMO, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
  ]);

  const unreadSignal = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createSignal(() => run);
      return <main />;
    }
  `);
  expect(effectsOf(unreadSignal, [SIGNAL, RUN])).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const readSignal = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value] = createSignal(() => run);
      value()();
      return <main />;
    }
  `);
  expect(effectsOf(readSignal, [SIGNAL, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const unreadOptimistic = await nf(`
    import { createOptimistic } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createOptimistic(() => run);
      return <main />;
    }
  `);
  expect(effectsOf(unreadOptimistic, [OPTIMISTIC, RUN])).toEqual([
    "calls foreign:solid-js#createOptimistic (envelope)",
  ]);

  const unreadStore = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createStore((d) => ({ handler: run }), {});
      return <main />;
    }
  `);
  expect(effectsOf(unreadStore, [STORE, RUN])).toEqual([
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const readStore = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => ({ handler: run }), {});
      store.handler();
      return <main />;
    }
  `);
  expect(effectsOf(readStore, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const unreadProjection = await nf(`
    import { createProjection } from "solid-js";
    import { run } from "pkg";
    export function App() {
      createProjection((d) => ({ handler: run }), {});
      return <main />;
    }
  `);
  expect(effectsOf(unreadProjection, [PROJECTION, RUN])).toEqual([
    "calls foreign:solid-js#createProjection (envelope)",
  ]);

  const readProjection = await nf(`
    import { createProjection } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const store = createProjection((d) => ({ handler: run }), {});
      store.handler();
      return <main />;
    }
  `);
  expect(effectsOf(readProjection, [PROJECTION, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createProjection (envelope)",
  ]);
});

test("a module store's draft takes writes through a computed key and through a const alias (#6624)", async () => {
  // HypeDAQ's market engine: a module-level store whose setter callbacks write one quote by its
  // ticker, directly and through an alias, then push to the alias's history.
  const market = await nf(`
    import { createStore } from "solid-js";
    const SYMBOLS = ["a", "b"];
    const [state, setState] = createStore({ now: 0, quotes: {} as Record<string, { price: number; history: number[] }> });
    export function restore(saved: Record<string, number>) {
      setState((d) => { for (const s of SYMBOLS) { d.quotes[s].price = saved[s]; } });
    }
    export function tick(next: number) {
      setState((d) => {
        d.now = next;
        for (const s of SYMBOLS) {
          const q = d.quotes[s];
          q.price = next;
          q.history.push(next);
          if (q.history.length > 10) q.history.splice(0, 1);
        }
      });
    }
    export function App() { return <p>{state.now}</p>; }
  `);
  const effects = analyzeModule(market, { foreignImports: [STORE], grants: [] }).functions;
  expect(effects.restore!.effects.map(renderEffect)).toEqual([]);
  expect(effects.tick!.effects.map(renderEffect)).toEqual([]);
});

test("a draft write through a computed key or an alias of one keeps the written authority", async () => {
  for (const write of [
    "d[i].handler = run;",
    "const row = d[i]; row.handler = run;",
    "const rows = d; const row = rows[i]; row.handler = run;",
  ]) {
    const root = await nf(`
      import { createStore } from "solid-js";
      import { run } from "pkg";
      export function App(props: { i: number }) {
        const i = props.i;
        const [store, setStore] = createStore([{}, {}]);
        setStore((d) => { ${write} });
        store[1].handler();
        return <main />;
      }
    `);
    expect(effectsOf(root, [STORE, RUN]), write).toEqual([
      "calls foreign:pkg#run (envelope)",
      "calls foreign:solid-js#createStore (envelope)",
    ]);
  }
});

test("owned draft aliases and helper parameters update the underlying store", async () => {
  const alias = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => { const row = d[0]; row.handler = run; }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(alias, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const helper = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      function mutate(row) { row.handler = run; }
      const [store] = createStore((d) => { mutate(d[0]); }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(helper, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const helperAlias = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      function mutate(row) { row.handler = run; }
      const [store] = createStore((d) => { const row = d[0]; mutate(row); }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(helperAlias, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nested = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [store] = createStore((d) => { const row = d[0][0]; row.handler = run; }, [[{}]]);
      store[0][0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(nested, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nestedHelper = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      function mutate(row) { row.handler = run; }
      const [store] = createStore((d) => { mutate(d[0][0]); }, [[{}]]);
      store[0][0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(nestedHelper, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const projected = await nf(`
    import { createProjection } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const store = createProjection((d) => { const row = d[0]; row.handler = run; }, [{}]);
      store[0].handler();
      return <main />;
    }
  `);
  expect(effectsOf(projected, [PROJECTION, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createProjection (envelope)",
  ]);
});

test("store proxy aliases observe later setter writes", async () => {
  const root = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [s, setS] = createStore([{}]);
      const row = s[0];
      setS(d => { d[0].handler = run; });
      row.handler();
      return <main />;
    }
  `);
  expect(effectsOf(root, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);

  const nested = await nf(`
    import { createStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [s, setS] = createStore([[{}]]);
      const row = s[0][0];
      setS(d => { d[0][0].handler = run; });
      row.handler();
      return <main />;
    }
  `);
  expect(effectsOf(nested, [STORE, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createStore (envelope)",
  ]);
});

test("createErrorBoundary retains structured thrown authority", async () => {
  const structured = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => { throw { handler: run }; },
        (error) => error().handler(),
      );
      view();
      return <main />;
    }
  `);
  expect(effectsOf(structured, [BOUNDARY, RUN])).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);

  const unused = await nf(`
    import { createErrorBoundary } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const view = createErrorBoundary(
        () => { throw { handler: run }; },
        () => 0,
      );
      view();
      return <main />;
    }
  `);
  expect(effectsOf(unused, [BOUNDARY, RUN])).toEqual([
    "calls foreign:solid-js#createErrorBoundary (envelope)",
  ]);
});
