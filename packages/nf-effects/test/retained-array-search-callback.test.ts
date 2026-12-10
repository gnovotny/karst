import { normalizeProjectModules } from "@karst/nf-transform";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeCallableModule, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

test.each(["filter", "find"])(
  "a retained component handler reads a row selected by %s",
  async (method) => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "src/App.tsx",
          source: `import { createMemo } from "solid-js";
import { notify } from "effects-test-capability";
export function Tasks() {
  const rows = createMemo(() => [{ id: "first", done: false }]);
  return <ShowTasks onToggle={id => {
    const task = rows().${method}(item => item.id === id)${method === "filter" ? "[0]" : ""};
    if (task) notify(task.done);
  }} />;
}
function ShowTasks(props: { onToggle: (id: string) => void }) {
  return <button onClick={() => props.onToggle("first")}>Toggle</button>;
}`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const root = normalized.files[0]!.nf;
    const result = analyzeModule(root, {
      foreignImports: [{ local: "createMemo", specifier: "solid-js", imported: "createMemo" }],
      capabilityImports: [{ local: "notify", path: ["notify"] }],
      grants: [{ grant: "service:notify" }],
    });
    expect(result.functions.Tasks!.effects.map(renderEffect)).toContain("calls notify (exact)");
  },
);

test("find charges its predicate and preserves authority in its selected row", async () => {
  const root = await normalizeSource(
    `import { notify } from "effects-test-capability";
import { record } from "pkg";
export function run() {
  const rows = [{ done: false, run: notify }];
  const selected = rows.find(row => { record(row.done); return true; });
  selected?.run();
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, {
      foreignImports: [{ local: "record", specifier: "pkg", imported: "record" }],
      capabilityImports: [{ local: "notify", path: ["notify"] }],
      grants: [{ grant: "service:notify" }],
    }).functions.run!.effects.map(renderEffect),
  ).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls grant:service:notify (envelope)",
    "calls notify (entity)",
    "reads notify.* (envelope)",
    "writes notify.* (envelope)",
  ]);
});

test("find returns undefined as well as row values, so a missing-row default remains charged", async () => {
  const root = await normalizeSource(
    `import { notify } from "effects-test-capability";
function fallback(row = notify) { row(); }
export function run() { fallback([{ done: false }].find(row => row.done)); }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, {
      capabilityImports: [{ local: "notify", path: ["notify"] }],
    }).functions.run!.effects.map(renderEffect),
  ).toContain("calls notify (exact)");
});

test("find does not substitute its predicate result for the selected row", async () => {
  const root = await normalizeSource(
    `import { notify } from "effects-test-capability";
export function run() { return [{ done: false }].find(() => notify)?.done; }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, {
      capabilityImports: [{ local: "notify", path: ["notify"] }],
    }).functions.run!.effects,
  ).toEqual([]);
});

test.each(["filter", "map", "find"])(
  "optional chains keep native %s callback row values",
  async (method) => {
    const root = await normalizeSource(
      `export function run() {
  const rows = [{ done: false }];
  return rows.${method}(row => row.done)?.${method === "find" ? "done" : "length"};
}`,
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(analyzeModule(root).functions.run!.effects).toEqual([]);
  },
);

test("foreign and injected find callbacks receive unmodelled data", async () => {
  const foreign = await normalizeSource(
    `import { rows } from "pkg";
export function run() { return rows.find(row => row.done); }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(foreign, {
      foreignImports: [{ local: "rows", specifier: "pkg", imported: "rows" }],
      grants: [],
    }).functions.run!.effects,
  ).toEqual([{ kind: "calls", subject: "foreign:pkg#rows", tier: "envelope" }]);
  const injected = await normalizeSource(`() => [{ done: false }].find(row => row.done)`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  // Generic callable analysis does not model `find`: its callback reads unmodelled elements.
  expect(analyzeCallableModule(injected, { name: "run", bindings: {} }).effects).toEqual([]);
});
