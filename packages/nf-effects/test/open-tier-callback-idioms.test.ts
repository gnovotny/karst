import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeCallableModule, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test("open client Promise and local array callback controls admit (#967)", async () => {
  const root = await normalizeSource(
    `export async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}
export function App() {
  const rows = [{ provisional: true }];
  return <p>{rows.filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, { grants: [] });
  expect(effects.functions.pause!.effects).toEqual([]);
  expect(effects.functions.App!.effects).toEqual([]);
});

test("an injected callable Promise refuses; foreign rows are unmodelled data (#967)", async () => {
  const interpreted = await normalizeSource(
    `async (ms: number) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeCallableModule(interpreted, { name: "pause", bindings: {} })).toThrow(
    /KST_AMBIENT_AUTHORITY_FORBIDDEN/,
  );
  const foreign = await normalizeSource(
    `import { createOptimisticView } from "other-package";
export function App() {
  const rows = createOptimisticView([], () => [], { key: "id" });
  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(foreign, {
      foreignImports: [
        {
          local: "createOptimisticView",
          specifier: "other-package",
          imported: "createOptimisticView",
        },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:other-package#createOptimisticView (envelope)"]);
});

test("namespace helper rows admit while other factory forms stay opaque (#967)", async () => {
  const namespace = await normalizeSource(
    `import * as data from "karst/reactive-data";
export function App() {
  const rows = data.createOptimisticView(() => [], () => [], { key: "id" });
  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(namespace, {
      foreignImports: [{ local: "data", specifier: "karst/reactive-data", imported: "*" }],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:karst/reactive-data#createOptimisticView (envelope)"]);
  const member = await normalizeSource(
    `import { createOptimisticView } from "karst/reactive-data";
export function App() {
  const rows = createOptimisticView.extra(() => [], () => [], { key: "id" });
  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  // A member of the factory is package code: its rows are unmodelled data.
  expect(
    analyzeModule(member, {
      foreignImports: [
        {
          local: "createOptimisticView",
          specifier: "karst/reactive-data",
          imported: "createOptimisticView",
        },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:karst/reactive-data#createOptimisticView (envelope)"]);
  const alias = await normalizeSource(
    `import { createOptimisticView } from "karst/reactive-data";
export function App() {
  const makeView = createOptimisticView;
  const rows = makeView(() => [], () => [], { key: "id" });
  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  // Ordinary value aliases share foreign taint with arbitrary member results;
  // only import aliases currently prove the exact platform factory contract.
  expect(
    analyzeModule(alias, {
      foreignImports: [
        {
          local: "createOptimisticView",
          specifier: "karst/reactive-data",
          imported: "createOptimisticView",
        },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:karst/reactive-data#createOptimisticView (envelope)"]);
});

test("native Promise executor and display-row callbacks retain capability charges (#967)", async () => {
  const root = await normalizeSource(
    `import { createOptimisticView as makeView } from "karst/reactive-data";
import { notify } from "effects-test-capability";
export async function pause(ms: number): Promise<void> {
  "use server";
  const NativePromise = Promise;
  await new NativePromise((resolve) => { notify(ms); setTimeout(resolve, ms); });
}
export function App() {
  const rows = makeView(() => [], () => [], { key: "id" });
  const selected = rows.rows().filter((row) => { notify(row.provisional); return row.provisional; });
  return <p>{selected.length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const effects = analyzeModule(root, {
    foreignImports: [
      { local: "makeView", specifier: "karst/reactive-data", imported: "createOptimisticView" },
    ],
    capabilityImports: [{ local: "notify", path: ["notify"] }],
    grants: [{ grant: "service:notify" }],
  });
  expect(effects.functions.pause!.effects.map(renderEffect)).toEqual(["calls notify (exact)"]);
  expect(effects.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:karst/reactive-data#createOptimisticView (envelope)",
    "calls grant:service:notify (envelope)",
    "calls notify (exact)",
  ]);
});

test("permissive server Promise timer callback admits (#967)", async () => {
  const root = await normalizeSource(
    `export async function pause(ms: number): Promise<void> {
  "use server";
  await new Promise((resolve) => setTimeout(resolve, ms));
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(analyzeModule(root, { grants: [] }).functions.pause!.effects).toEqual([]);
});

test("open client row-view filter callback admits (#967)", async () => {
  const root = await normalizeSource(
    `import { createOptimisticView } from "karst/reactive-data";
export function App() {
  const rows = createOptimisticView([], () => [], { key: "id" });
  return <p>{rows.rows().filter((row) => row.provisional).length}</p>;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, {
      foreignImports: [
        {
          local: "createOptimisticView",
          specifier: "karst/reactive-data",
          imported: "createOptimisticView",
        },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:karst/reactive-data#createOptimisticView (envelope)"]);
});

test("open client writes through unshadowed browser object roots admit and escape the stored value", async () => {
  for (const source of [
    `export function D() { async function go() { window.location.href = "/"; } return <button onClick={go}>x</button>; }`,
    `export function D() { return <button onClick={async () => { window.location.href = "/"; }}>x</button>; }`,
    `export function D() { return <button onClick={() => { location.hash += "x"; }}>x</button>; }`,
  ]) {
    expect(
      analyzeModule(await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }), {
        grants: [],
      }).functions.D!.effects,
    ).toEqual([]);
  }
  // The receiver is browser-reachable, so a stored callable keeps its authority.
  const stored = await normalizeSource(
    `import { notify } from "effects-test-capability";
export function D() { function arm() { window.onbeforeunload = () => notify("bye"); } return <button onClick={arm}>x</button>; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(stored, {
      capabilityImports: [{ local: "notify", path: ["notify"] }],
      grants: [{ grant: "service:notify" }],
    }).functions.D!.effects.map(renderEffect),
  ).toEqual(["calls notify (exact)"]);
});

test("a member handler charges its component the same effects as the bare identifier and arrow spellings", async () => {
  const source = (
    declaration: string,
    handler: string,
  ): string => `import { notify } from "effects-test-capability";
function make() { return { press: () => notify("made") }; }
function Child(props: { onRun: () => void }) { return <button onClick={props.onRun}>x</button>; }
export function App() {
  ${declaration}
  return <div><button onClick={${handler}}>Go</button><Child onRun={${handler}} /></div>;
}`;
  const effectsOf = async (declaration: string, handler: string) =>
    analyzeModule(
      await normalizeSource(source(declaration, handler), {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }),
      {
        capabilityImports: [{ local: "notify", path: ["notify"] }],
        grants: [{ grant: "service:notify" }],
      },
    ).functions.App!.effects.map(renderEffect);
  for (const [declaration, handler] of [
    ['const api = { press: () => notify("pressed") };', "api.press"],
    ['const press = () => notify("pressed");', "press"],
    ['const api = { press: () => notify("pressed") };', "() => api.press()"],
    // The member of a function-call result (`<DataTable onSortChange={table.setSort} />`).
    ["const api = make();", "api.press"],
  ] as const) {
    expect(await effectsOf(declaration, handler), handler).toEqual(["calls notify (exact)"]);
  }
});

test("unanalyzable member writes keep the coded KST_UNSUPPORTED_SOURCE_FORM refusal outside the open browser-root slice", async () => {
  const refusal = expect.objectContaining({
    code: "KST_UNSUPPORTED_SOURCE_FORM",
    message: expect.stringContaining("local container member assignment"),
    repair: {
      id: "fix-parse-error",
      params: { reason: "unsupported-member-write", localName: "D" },
    },
  });
  // A lexical shadow of a browser root is an ordinary local value.
  const shadow = await normalizeSource(
    `export function D() { const window = () => 1; window.x = 2; return <p>x</p>; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(shadow, { grants: [] })).toThrow(refusal);
  // An imported binding of a browser-root spelling is project data, not the browser realm.
  const imported = await normalizeSource(
    `import { window } from "./w";
export function D() { window.href = "/"; return <p>x</p>; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(imported, { grants: [] })).toThrow(refusal);
  const dynamic = await normalizeSource(
    `export function D() { return <button onClick={(e) => { const k = String(e); window[k] = 1; }}>x</button>; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(dynamic, { grants: [] })).toThrow(refusal);
  const server = await normalizeSource(
    `export async function nav(): Promise<void> { "use server"; window.location.href = "/"; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(server, { grants: [] })).toThrow(
    /KST_UNSUPPORTED_SOURCE_FORM: nav: local container member assignment/,
  );
  const injected = await normalizeSource(`() => { window.location.href = "/"; }`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(() => analyzeCallableModule(injected, { name: "nav", bindings: {} })).toThrow(
    /KST_UNSUPPORTED_SOURCE_FORM: nav: local container member assignment/,
  );
});
