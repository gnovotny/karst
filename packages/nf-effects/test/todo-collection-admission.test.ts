/**
 * Compiled-client Array.filter/map callbacks, Solid setter updaters,
 * DOM event members, and local container assignment. Session seam is
 * analyzeModule (daemon re-exports it). Callable/linked/injected paths stay
 * fail-closed. Each proving assertion has a causal source mutation.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";

import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  renderEffect,
} from "../src/index";
import { normalizeTestSource } from "./fixtures/normalize-test-source";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const SOLID = {
  foreignImports: [
    { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
    { local: "record", specifier: "pkg", imported: "record" },
  ],
  grants: [] as const,
};

async function nf(source: string) {
  return normalizeTestSource(source, ["setFlag"]);
}

function appEffects(source: Awaited<ReturnType<typeof nf>>) {
  return analyzeModule(source, SOLID).functions.App!.effects.map(renderEffect);
}

test("filter/map item members admit on compiled-client arrays", async () => {
  const filterSrc = await nf(`
    export function App() {
      const rows = [{ id: "a", done: false }];
      return rows.filter((row) => row.done).length;
    }
  `);
  expect(analyzeModule(filterSrc).functions.App!.effects).toEqual([]);

  const mapSrc = await nf(`
    export function App() {
      const rows = [{ id: "a", title: "x" }];
      return rows.map((row) => row.title);
    }
  `);
  expect(analyzeModule(mapSrc).functions.App!.effects).toEqual([]);
});

test("filter callback effects are charged from the item member, not a later rewrite", async () => {
  const charged = await nf(`
    import { record } from "pkg";
    export function App() {
      const rows = [{ id: "a" }];
      rows.filter((row) => { record(row.id); return true; });
      return null;
    }
  `);
  expect(appEffects(charged)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const mutated = await nf(`
    import { record } from "pkg";
    export function App() {
      const rows = [{ id: "a" }];
      rows.filter((row) => true);
      return null;
    }
  `);
  expect(appEffects(mutated)).toEqual([]);
});

test("setter updater filter/map keep item members and capability narrowing", async () => {
  const todos = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [todos, setTodos] = createSignal([{ id: "a", done: false }]);
      const remove = (id) => setTodos((rows) => rows.filter((row) => {
        record(row.id);
        return row.id !== id;
      }));
      const toggle = (id) => setTodos((rows) => rows.map((row) =>
        row.id === id ? { ...row, done: !row.done } : row
      ));
      return <button onClick={() => { remove("a"); toggle("a"); }}>x</button>;
    }
  `);
  expect(appEffects(todos)).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const capability = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export function run() {
      const rows = [ctx];
      rows.filter((cap) => { cap.storage.grantUpload("v"); return true; });
    }
  `);
  expect(
    analyzeModule(capability, {
      capabilityImports: [{ local: "ctx", path: [] }],
    }).functions.run!.effects.map(renderEffect),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("DOM event callbacks admit currentTarget members", async () => {
  const src = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [title, setTitle] = createSignal("");
      function onTitleInput(event) {
        record(event.currentTarget.id);
        setTitle(event.currentTarget.value);
      }
      return <input value={title()} onInput={onTitleInput} />;
    }
  `);
  expect(appEffects(src)).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const mutated = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [title, setTitle] = createSignal("");
      function onTitleInput(event) {
        setTitle(event.currentTarget.value);
      }
      return <input value={title()} onInput={onTitleInput} />;
    }
  `);
  expect(appEffects(mutated)).toEqual(["calls foreign:solid-js#createSignal (envelope)"]);
});

test("AsExpr operands keep filter/map and signal-init identity", async () => {
  const src = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [todos, setTodos] = createSignal([] as { id: string }[]);
      setTodos((rows) => (rows as { id: string }[]).filter((row) => {
        record(row.id);
        return true;
      }));
      return (todos() as { id: string }[]).map((row) => row.id);
    }
  `);
  expect(appEffects(src)).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("push remains admitted; member assignment updates the same Ident in order", async () => {
  const push = await nf(`
    export function App() {
      const next = [];
      next.push({ id: "a", title: "x", done: false });
      return next.length;
    }
  `);
  expect(analyzeModule(push).functions.App!.effects).toEqual([]);

  const storedCallable = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      next.push({ id: "a", run: record });
      return next.length;
    }
  `);
  expect(appEffects(storedCallable)).toEqual([]);

  const assign = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      next[0] = { id: "a", run: record };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(assign)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const laterWrite = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      next[0] = { id: "a", run: record };
      next[0] = { id: "b" };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(laterWrite)).toEqual([]);
});

test("module containers retain identity for compiled-client writes", async () => {
  const trace = await nf(`
    const events = [];
    function record(entry) {
      events.push(entry);
      const node = document.getElementById("trace");
      if (node) node.textContent = events.join("|");
      return events.join("|");
    }
    export function App() {
      record("ready");
      return events.length;
    }
  `);
  expect(analyzeModule(trace).functions.App!.effects).toEqual([]);

  const storedAuthority = await nf(`
    import { record } from "pkg";
    const events = [];
    function append(entry) { events.push(entry); }
    export function App() {
      append(record);
      events[0]();
      return null;
    }
  `);
  // The container outlives App's instantiation: any other definition reads
  // the initial module environment, so App, which names it, has no signature.
  expect(analyzeModule(storedAuthority, SOLID).functions.App).toBeUndefined();
});

test("push is an ordered local-container write; aliases and overwrites observe it", async () => {
  const throughAlias = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      alias.push({ id: "a", run: record });
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(throughAlias)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const throughOriginal = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      next.push({ id: "a", run: record });
      alias[0].run();
      return null;
    }
  `);
  expect(appEffects(throughOriginal)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const evaluationOrder = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      next.push({ id: "a", run: record });
      next.push({ id: "b" });
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(evaluationOrder)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const overwritten = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      next.push({ id: "a", run: record });
      next[0] = { id: "b" };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(overwritten)).toEqual([]);

  const overwriteThroughAlias = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      alias.push({ id: "a", run: record });
      next[0] = { id: "b" };
      alias[0].run();
      return null;
    }
  `);
  expect(appEffects(overwriteThroughAlias)).toEqual([]);

  const independent = await nf(`
    import { record } from "pkg";
    export function App() {
      const left = [];
      const right = [];
      left.push({ id: "a", run: record });
      right[0].run();
      return null;
    }
  `);
  expect(appEffects(independent)).toEqual([]);

  const emptyForOf = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      for (const row of []) next.push({ id: "a", run: record });
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(emptyForOf)).toEqual([]);

  const copiedForOf = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      for (const row of [{ id: "a", run: record }]) next.push(row);
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(copiedForOf)).toEqual(["calls foreign:pkg#record (envelope)"]);
});

test("conditional array identity keeps each possible alias", async () => {
  const src = await nf(`
    import { record } from "pkg";
    export function App(props: { choose: boolean }) {
      const left = [];
      const right = [];
      let selected = left;
      if (props.choose) selected = right;
      selected.push({ run: record });
      right[0].run();
      return null;
    }
  `);
  expect(appEffects(src)).toEqual(["calls foreign:pkg#record (envelope)"]);
});

test("aliases observe the same local-container writes in evaluation order", async () => {
  const throughAlias = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      alias[0] = { id: "a", run: record };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(throughAlias)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const throughOriginal = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      next[0] = { id: "a", run: record };
      alias[0].run();
      return null;
    }
  `);
  expect(appEffects(throughOriginal)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const aliasOfAlias = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      const again = alias;
      again[0] = { id: "a", run: record };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(aliasOfAlias)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const droppedWrite = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(droppedWrite)).toEqual([]);

  const overwritten = await nf(`
    import { record } from "pkg";
    export function App() {
      const next = [];
      const alias = next;
      alias[0] = { id: "a", run: record };
      next[0] = { id: "b" };
      alias[0].run();
      return null;
    }
  `);
  expect(appEffects(overwritten)).toEqual([]);

  const independent = await nf(`
    import { record } from "pkg";
    export function App() {
      const left = [];
      const right = [];
      left[0] = { id: "a", run: record };
      right[0].run();
      return null;
    }
  `);
  expect(appEffects(independent)).toEqual([]);

  const independentCausal = await nf(`
    import { record } from "pkg";
    export function App() {
      const left = [];
      const right = [];
      left[0] = { id: "a", run: record };
      left[0].run();
      return null;
    }
  `);
  expect(appEffects(independentCausal)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const objectAlias = await nf(`
    import { record } from "pkg";
    export function App() {
      const row = { done: false };
      const alias = row;
      alias.run = record;
      row.run();
      return null;
    }
  `);
  expect(appEffects(objectAlias)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const objectOverwrite = await nf(`
    import { record } from "pkg";
    export function App() {
      const row = { done: false, run: record };
      const alias = row;
      alias.run = undefined;
      row.run();
      return null;
    }
  `);
  expect(appEffects(objectOverwrite)).toEqual([]);

  const branchJoin = await nf(`
    import { record } from "pkg";
    export function App(props: { take: boolean }) {
      const next = [];
      const alias = next;
      if (props.take) alias[0] = { id: "a", run: record };
      next[0].run();
      return null;
    }
  `);
  expect(appEffects(branchJoin)).toEqual(["calls foreign:pkg#record (envelope)"]);
});

test("object member assignment preserves later same-binding reads", async () => {
  const assigned = await nf(`
    import { record } from "pkg";
    export function App() {
      const row = { done: false, run: record };
      row.run = record;
      row.run();
      return null;
    }
  `);
  expect(appEffects(assigned)).toEqual(["calls foreign:pkg#record (envelope)"]);

  const erased = await nf(`
    import { record } from "pkg";
    export function App() {
      const row = { done: false, run: record };
      row.run = undefined;
      row.run();
      return null;
    }
  `);
  expect(appEffects(erased)).toEqual([]);
});

test("stale updater input keeps erased members off the successor array", async () => {
  const stale = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [todos, setTodos] = createSignal([{ id: "a", run: record }]);
      setTodos((rows) => {
        const staleRow = rows[0];
        const next = rows.map((row) => ({ id: row.id }));
        staleRow.run();
        return next;
      });
      return null;
    }
  `);
  expect(appEffects(stale)).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const successor = await nf(`
    import { createSignal } from "solid-js";
    import { record } from "pkg";
    export function App() {
      const [todos, setTodos] = createSignal([{ id: "a", run: record }]);
      setTodos((rows) => {
        const next = rows.map((row) => ({ id: row.id }));
        next[0].run();
        return next;
      });
      return null;
    }
  `);
  expect(appEffects(successor)).toEqual(["calls foreign:solid-js#createSignal (envelope)"]);
});

const TODO_APP = `
  import { createSignal, For } from "solid-js";
  export function App() {
    const [todos, setTodos] = createSignal([] as { id: string; title: string; done: boolean }[]);
    const [title, setTitle] = createSignal("");
    let nextId = 1;
    function addTodo() {
      const text = title().trim();
      if (!text) return;
      setTodos((rows) => {
        const next = [];
        for (const row of rows) next.push(row);
        next.push({ id: String(nextId), title: text, done: false });
        nextId += 1;
        return next;
      });
      setTitle("");
    }
    function toggleTodo(id) {
      setTodos((rows) => rows.map((row) =>
        row.id === id ? { ...row, done: !row.done } : row
      ));
    }
    function removeTodo(id) {
      setTodos((rows) => rows.filter((row) => row.id !== id));
    }
    return <main>
      <input id="title" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
      <button id="add" onClick={addTodo}>Add</button>
      <ul>
        <For each={todos() as { id: string; title: string; done: boolean }[]}>{(todo) =>
          <li data-id={todo.id}>
            <input class="toggle" type="checkbox" checked={todo.done} onChange={() => toggleTodo(todo.id)} />
            <span class="title">{todo.title}</span>
            <button class="remove" onClick={() => removeTodo(todo.id)}>x</button>
          </li>
        }</For>
      </ul>
    </main>;
  }
`;

test("uninitialized component let is a live cell for a later ref assignment", async () => {
  const src = await nf(`
    export function App() {
      let input;
      const early = input;
      function bindInput(element) { input = element; }
      function addTodo() { return input instanceof HTMLInputElement ? input.value : early; }
      return <input ref={bindInput} onClick={addTodo} />;
    }
  `);
  expect(analyzeModule(src).functions.App!.effects).toEqual([]);

  await expect(
    nf(`
    export function App() {
      input = 1;
      let input;
      return <div>{input}</div>;
    }
  `),
  ).rejects.toMatchObject({
    code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    message: expect.stringContaining(
      "component body declaration `input` is used before it is declared",
    ),
  });
});

test("complete client-only TODO module admits through Session analyzeModule", async () => {
  const root = await nf(TODO_APP);
  expect(
    analyzeModule(root, {
      foreignImports: [
        { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
        { local: "For", specifier: "solid-js", imported: "For" },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual([
    "calls foreign:solid-js#For (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("direct prop replacement and callable authority stay fail-closed", async () => {
  await expect(
    nf(`
    export function App(props: { raw: { text: string } }) {
      props.raw = { text: "x" };
      return null;
    }
  `),
  ).rejects.toMatchObject({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    message: expect.stringContaining("invalid assignment target PropRead"),
  });

  // Opaque code calls the callback with unmodelled data, so reading it is admitted.
  const opaque = await nf(`
    export function App() {
      sink((value) => value.id);
      return null;
    }
  `);
  expect(analyzeModule(opaque).functions.App!.effects).toEqual([]);

  const injected = await nf(`
    const observed = effect(() => {
      const rows = [{ id: "a", done: false }];
      return rows.filter((row) => row.done).length;
    });
  `);
  // An unmodelled `filter` of an authority-free array calls back with data.
  expect(() => analyzeModule(injected)).not.toThrow();

  const callable = await nf("const run=()=>{const a=[]; a[0]=setFlag; a[0]()}; run");
  expect(() =>
    analyzeCallableModule(callable, {
      name: "arr-mut",
      bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );

  const callablePush = await nf("const run=()=>{const a=[]; a.push(setFlag); a[0]()}; run");
  expect(() =>
    analyzeCallableModule(callablePush, {
      name: "arr-push",
      bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );

  const injectedPush = await nf(`
    const observed = effect(() => {
      const next = [];
      next.push({ id: "a" });
      return next.length;
    });
  `);
  expect(() => analyzeModule(injectedPush)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );

  const unresolvedThroughPush = await nf(`
    export function App() {
      const next = [];
      next.push(sink);
      next[0]((value) => value.id);
      return null;
    }
  `);
  // The free name stays opaque through the array, so its callback reads unmodelled data.
  expect(analyzeModule(unresolvedThroughPush).functions.App!.effects).toEqual([]);
});

const MODULE_CONTAINER_TRACK = [{ local: "track", specifier: "analytics", imported: "track" }];

async function clientModules(sources: Readonly<Record<string, string>>) {
  const normalized = await normalizeProjectModules(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  return (path: string) => normalized.files.find((file) => file.path === path)!.nf;
}

const MODULE_CONTAINER_LATER = `export function Later() { for (const f of registry) f(); return null; }`;

test.each([
  [
    "array push",
    "registry",
    `const registry: Array<() => void> = [];
export function View() { registry.push(() => { track(1); }); return <X />; }
${MODULE_CONTAINER_LATER}`,
  ],
  [
    "index assignment",
    "registry",
    `const registry: Array<() => void> = [];
export function View() { registry[0] = () => { track(1); }; return <X />; }
export function Later() { registry[0]?.(); return null; }`,
  ],
  [
    "property assignment",
    "holder",
    `const holder: { run?: () => void } = {};
export function View() { holder.run = () => { track(1); }; return <X />; }
export function Later() { holder.run?.(); return null; }`,
  ],
  [
    "same-module helper",
    "registry",
    `const registry: Array<() => void> = [];
function keep(spec: { sink: Array<() => void>; run: () => void }) { spec.sink.push(spec.run); }
export function View() { keep({ sink: registry, run: () => { track(1); } }); return <X />; }
${MODULE_CONTAINER_LATER}`,
  ],
])(
  "a callback stored into a module-held container by %s leaves its readers unknown",
  async (_form, _cell, body) => {
    const root = (
      await clientModules({
        "src/view.tsx": `import { track } from "analytics";\n${body}`,
      })
    )("src/view.tsx");
    // Every public definition starts from the initial module environment, so
    // `Later` would never see the stored callback and `track` would vanish: every
    // definition naming the cell has no signature, which impact reports as unknown.
    const functions = analyzeModule(root, {
      foreignImports: MODULE_CONTAINER_TRACK,
      grants: [],
    }).functions;
    expect([functions.View, functions.Later]).toEqual([undefined, undefined]);
  },
);

test.each([
  ["a sibling holder", "const alpha = { list: zeta };", "zeta"],
  ["an alias", "const alpha = zeta;", "zeta"],
  ["a nested holder", "const aOuter = { inner: zeta };", "zeta"],
  ["the outer holder", "const aOuter = { inner: zeta };", "aOuter.inner"],
])(
  "every binding holding a container a callback is stored into is unmodeled (%s)",
  async (_form, holder, read) => {
    const root = (
      await clientModules({
        "src/view.tsx": `import { track } from "analytics";
const zeta: Array<() => void> = [];
${holder}
export function View() { zeta.push(() => { track(1); }); return null; }
export function Later() { for (const f of ${read}) f(); return null; }`,
      })
    )("src/view.tsx");
    const functions = analyzeModule(root, {
      foreignImports: MODULE_CONTAINER_TRACK,
      grants: [],
    }).functions;
    expect([functions.View, functions.Later]).toEqual([undefined, undefined]);
  },
);

test("a callback stored into a module-held container through an imported helper leaves its readers unknown", async () => {
  const modules = await clientModules({
    "src/keep.ts": `export function keep(spec: { sink: Array<() => void>; run: () => void }) {
  spec.sink.push(spec.run);
}`,
    "src/view.tsx": `import { track } from "analytics";
import { keep } from "./keep";
const registry: Array<() => void> = [];
export function View() { keep({ sink: registry, run: () => { track(1); } }); return <X />; }
${MODULE_CONTAINER_LATER}`,
  });
  const declaration = modules("src/keep.ts").children.find((node) => node.kind === "FuncDecl")!;
  const functions = analyzeModule(modules("src/view.tsx"), {
    foreignImports: MODULE_CONTAINER_TRACK,
    grants: [],
    projectFunctionImports: [
      {
        local: "keep",
        modulePath: "src/keep.ts",
        exportName: "keep",
        declaration,
        moduleBindings: new Set(["keep"]),
      },
    ],
  }).functions;
  expect([functions.View, functions.Later]).toEqual([undefined, undefined]);
});

test("linked analysis refuses a callback stored into a module-held container", async () => {
  const root = (
    await clientModules({
      "src/server.ts": `import { track } from "analytics";
const registry: Array<() => void> = [];
export function keep() { registry.push(() => { track(1); }); }
export function later() { for (const f of registry) f(); }`,
    })
  )("src/server.ts");
  expect(() =>
    analyzeLinkedModuleFacts(root, {
      modulePath: "src/server.ts",
      linkedImports: [],
      foreignImports: MODULE_CONTAINER_TRACK,
      grants: [],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_VALUE_HELD_IN_MODULE_STATE",
      message: expect.stringContaining("unmodeled module cell 'registry'"),
      repair: {
        id: "keep-value-out-of-module-state",
        params: expect.objectContaining({ cell: "registry" }),
      },
    }),
  );
});

test.each([
  ["an untyped", "let cell;"],
  ["a typed", "let cell: string | undefined;"],
])("%s module let without an initializer starts undefined", async (_form, declaration) => {
  const root = (
    await clientModules({
      "src/server.ts": `${declaration}
export function read() { return cell === undefined; }
export function write(value: string) { cell = value; }`,
    })
  )("src/server.ts");
  const ordinary = analyzeModule(root, {}).functions;
  expect([ordinary.read!.effects, ordinary.write!.effects].map((e) => e.map(renderEffect))).toEqual(
    [["reads module:cell (exact)"], ["writes module:cell (exact)"]],
  );
  const linked = analyzeLinkedModuleFacts(root, { modulePath: "src/server.ts", linkedImports: [] });
  expect(linked.directFunctions.write!.effects.map(renderEffect)).toEqual([
    "writes module:cell (exact)",
  ]);
  const callable = await nf(`${declaration}
const run = () => { const before = cell; cell = "x"; return before; }; run`);
  expect(
    analyzeCallableModule(callable, { name: "run", bindings: {} }).effects.map(renderEffect),
  ).toEqual(["reads module:cell (exact)", "writes module:cell (exact)"]);
});

const PROMISE_GATE = `let release;
let opened = 0;
const gate = new Promise((resolve) => { release = () => { opened += 1; resolve(); }; });
export async function open() { release(); }
export async function wait() { await gate; return 1; }`;

test("a callback a module-init closure writes into a module let leaves only its readers unknown", async () => {
  const root = (await clientModules({ "src/server.ts": PROMISE_GATE }))("src/server.ts");
  // Ordinary analysis (preview impact) admits what publication admits. `open` calls a
  // value it cannot model, so it has no signature; `wait` never names the cell.
  const functions = analyzeModule(root, {}).functions;
  expect(functions.open).toBeUndefined();
  expect(functions.wait!.effects).toEqual([]);
  expect(() =>
    analyzeLinkedModuleFacts(root, {
      modulePath: "src/server.ts",
      linkedImports: [],
      freeCallRoots: "runtime",
    }),
  ).not.toThrow();
  // A definition reaching a reader through a call is unknown too.
  const caller = (
    await clientModules({
      "src/server.ts": `${PROMISE_GATE}\nexport function go() { open(); }`,
    })
  )("src/server.ts");
  expect(analyzeModule(caller, {}).functions.go).toBeUndefined();
});

test("authority-free values stored into a module-held container stay admitted", async () => {
  const root = (
    await clientModules({
      "src/view.tsx": `const rows: number[] = [];
const registry: Array<() => number> = [];
export function View() { rows.push(1); registry.push(() => 1); return <X />; }
${MODULE_CONTAINER_LATER}`,
    })
  )("src/view.tsx");
  const functions = analyzeModule(root, {}).functions;
  expect([functions.View!.effects, functions.Later!.effects]).toEqual([[], []]);
});

test("a function-local container keeps its stored callback's effects", async () => {
  const root = (
    await clientModules({
      "src/view.tsx": `import { track } from "analytics";
export function View() {
  const local: Array<() => void> = [];
  local.push(() => { track(1); });
  for (const f of local) f();
  return <X />;
}`,
    })
  )("src/view.tsx");
  expect(
    analyzeModule(root, {
      foreignImports: MODULE_CONTAINER_TRACK,
      grants: [],
    }).functions.View!.effects.map(renderEffect),
  ).toEqual(["calls foreign:analytics#track (envelope)"]);
});
