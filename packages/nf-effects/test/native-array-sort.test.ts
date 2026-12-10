import { normalizeProjectModules, normalizeSource } from "@karst/nf-transform";
import { expect, test } from "vitest";
import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  renderEffect,
} from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function effects(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: `import { CapabilityRoot as ctx } from "effects-test-capability";
      export function cancelBooking(rows: { start: string; status: string }[]) {
        "use server";
        ${body}
      }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const options = { capabilityImports: [{ local: "ctx", path: [] }], grants: [] };
  const ordinary = analyzeModule(root, options).functions.cancelBooking!.effects.map(renderEffect);
  const linked = analyzeLinkedModuleFacts(root, {
    ...options,
    modulePath: "src/operations.tsx",
    linkedImports: [],
    freeCallRoots: "runtime",
  }).directFunctions.cancelBooking!.effects.map(renderEffect);
  expect(linked).toEqual(ordinary);
  return ordinary;
}

test("native sort comparator receives both booking rows", async () => {
  expect(
    await effects(`return rows.filter(candidate => candidate.status === "waitlisted")
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());`),
  ).toEqual([]);
});

test("sort comparator has exactly two arguments and no thisArg", async () => {
  const found =
    await effects(`[{}, {}].sort(function (a, b, missing = () => ctx.storage.grantUpload("1")) {
    missing(); if (this === undefined) ctx.storage.metadata("1"); return 0;
  }, { run: () => 0 });`);
  expect(found).toContain("calls storage.grantUpload (exact)");
  expect(found.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
});

test("sort preserves comparator effects across zero and repeated invocations", async () => {
  expect(
    await effects(`let run = () => ctx.storage.grantUpload("1");
    [].sort(() => { run = () => 0; return 0; }); run();`),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await effects(`let run = () => 0;
    [1, 2].sort(() => { run(); run = () => ctx.storage.grantUpload("1"); return 0; });`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("sort reorders authority in the original array and its returned alias", async () => {
  for (const expression of ["original[0]()", "sorted[0]()"])
    expect(
      await effects(`const original = [() => 0, () => ctx.storage.grantUpload("1")];
      const sorted = original.sort(() => -1); ${expression};`),
    ).toContain("calls storage.grantUpload (exact)");
  expect(
    await effects(`const original = [() => 0, () => 0];
    const sorted = original.sort(() => 0); sorted[0] = () => ctx.storage.grantUpload("1"); original[0]();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("sort comparator item writes preserve the original element alias", async () => {
  expect(
    await effects(`const row = { run: () => 0 };
    [row, row].sort((a, b) => { b.run = () => ctx.storage.grantUpload("1"); return 0; }); row.run();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("sort moves sparse high-index authority into previously absent positions", async () => {
  expect(
    await effects(`const rows = [() => 0];
    rows[9] = () => ctx.storage.grantUpload("1"); rows.sort(() => 0); rows[1]();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("custom sort methods retain their own callable authority", async () => {
  expect(
    await effects(`const value = { sort: () => ctx.storage.grantUpload("1") }; value.sort();`),
  ).toContain("calls storage.grantUpload (exact)");
});

test("sort preserves conversion effects of comparator results and default ordering", async () => {
  for (const expression of [
    `[1, 2].sort(() => ({ valueOf: () => ctx.storage.grantUpload("1") }))`,
    `[{ toString: () => ctx.storage.grantUpload("1") }, {}].sort()`,
    `[{ toString: () => ctx.storage.grantUpload("1") }, {}].sort(undefined)`,
  ])
    expect(await effects(expression)).toContain("calls storage.grantUpload (exact)");
});

test("sorting a possible array retains each array's authority and identity", async () => {
  const found = await effects(`const a = [() => 0, () => ctx.storage.grantUpload("1")];
    const b = [() => 0, () => ctx.storage.metadata("1")];
    const selected = rows.length ? a : b; selected.sort(() => -1); a[0](); b[0]();`);
  expect(found).toContain("calls storage.grantUpload (exact)");
  expect(found.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
});

test("sort conversion methods receive their object and no arguments", async () => {
  for (const expression of [
    `[{ run: () => ctx.storage.grantUpload("1"), toString() { this.run(); return ""; } }, {}].sort()`,
    `[1, 2].sort(() => ({ run: () => ctx.storage.grantUpload("1"), valueOf() { this.run(); return 0; } }))`,
    `[1, 2].sort(() => ({ valueOf(missing = () => ctx.storage.grantUpload("1")) { missing(); return 0; } }))`,
  ])
    expect(await effects(expression)).toContain("calls storage.grantUpload (exact)");
});

test("foreign and injected comparators receive unmodelled data", async () => {
  const foreign = await normalizeSource(
    `import { rows } from "pkg";
    export function run() { return rows.sort((a,b) => a.start - b.start); }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(foreign, {
      foreignImports: [{ local: "rows", imported: "rows", specifier: "pkg" }],
      grants: [],
    }).functions.run!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#rows (envelope)"]);
  const injected = await normalizeSource(`rows => rows.sort((a,b) => a.start - b.start)`, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  // The injected entry's payload is plain data; its unmodelled `sort` calls back with data.
  expect(analyzeCallableModule(injected, { name: "run", bindings: {} }).effects).toEqual([]);
});
