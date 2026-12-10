import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  renderEffect,
} from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function analyze(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function run(input: { id: string; title?: string }) {
      "use server";
      ${body}
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const options = { capabilityImports: [{ local: "ctx", path: [] }], grants: [] };
  const root = project.files[0]!.nf;
  const ordinary = analyzeModule(root, options).functions.run!.effects.map(renderEffect);
  const linked = analyzeLinkedModuleFacts(root, {
    ...options,
    modulePath: "app/operations.ts",
    linkedImports: [],
    freeCallRoots: "runtime",
  }).directFunctions.run!.effects.map(renderEffect);
  expect(linked).toEqual(ordinary);
  return ordinary;
}

test("native flatMap propagates flattened and scalar callable results", async () => {
  for (const result of [
    "[() => ctx.storage.grantUpload('1')]",
    "() => ctx.storage.grantUpload('1')",
  ]) {
    expect(
      await analyze(`
      const rows = [{ id: "1" }].flatMap(row => { row.id; return ${result}; });
      rows[0]();
    `),
    ).toContain("calls storage.grantUpload (exact)");
  }
});

test("native every evaluates predicate effects but does not return its callable result", async () => {
  expect(
    await analyze(`
    const result = [{ id: "1" }].every(row => {
      row.id;
      ctx.storage.grantUpload("1");
      return () => ctx.storage.metadata("1");
    });
    return result;
  `),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("native object rest is writable and its root is independent from its source", async () => {
  expect(
    await analyze(`
    const { id, ...data } = input;
    if (data.title !== undefined) data.title = data.title.trim();
    const source = { run: () => ctx.storage.grantUpload("1") };
    const { ...copy } = source;
    copy.run = () => 0;
    source.run();
  `),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("rest retains nested aliases and authority written through the copy", async () => {
  expect(
    await analyze(`
    const nested = { run: () => 0 };
    const source = { nested };
    const { ...copy } = source;
    const alias = copy.nested;
    alias.run = () => ctx.storage.grantUpload("1");
    source.nested.run();
  `),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test.each(["flatMap", "every", "map", "filter", "find"])(
  "%s preserves zero-call and subsequent-item capture authority",
  async (method) => {
    expect(
      await analyze(`
      let invoke = () => ctx.storage.grantUpload("1");
      [].${method}(() => { invoke = () => 0; return []; });
      invoke();
    `),
    ).toContain("calls storage.grantUpload (exact)");
    expect(
      await analyze(`
      let invoke = () => 0;
      [1, 2].${method}(() => {
        invoke();
        invoke = () => ctx.storage.grantUpload("1");
        return [];
      });
    `),
    ).toContain("calls storage.grantUpload (exact)");
  },
);

test("flatMap flattens one level and retains the third callback argument", async () => {
  expect(
    await analyze(`
    const rows = [ctx].flatMap((row, index, source) => [[source[0]]]);
    rows[0][0].storage.grantUpload("1");
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("rest copy writes do not mutate the source root and array rest gets its own identity", async () => {
  expect(
    await analyze(`
    const source = { run: () => 0 };
    const { ...copy } = source;
    copy.run = () => ctx.storage.grantUpload("1");
    source.run();
  `),
  ).toEqual([]);
  expect(
    await analyze(`
    const source = [() => ctx.storage.grantUpload("1")];
    const [...copy] = source;
    copy[0] = () => 0;
    source[0]();
  `),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("injected-only declarations retain their local write refusal", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    function run(input: { id: string }) {
      const { ...copy } = input;
      copy.id = "new";
    }
    run;
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeCallableModule(project.files[0]!.nf, { name: "run", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      repair: expect.objectContaining({ id: "fix-parse-error" }),
    }),
  );
});

test("native callbacks retain direct capability and linked callable identity", async () => {
  expect(await analyze(`["1"].every(ctx.storage.grantUpload);`)).toContain(
    "calls storage.grantUpload (exact)",
  );
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { visit } from "./visit";
    export async function run() { "use server"; return [1].every(visit); }
  `,
      },
      { path: "app/visit.ts", source: `export function visit(value: number) { return true; }` },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const facts = analyzeLinkedModuleFacts(project.files[0]!.nf, {
    modulePath: "app/operations.ts",
    linkedImports: [{ local: "visit", kind: "callable" }],
    freeCallRoots: "runtime",
  });
  expect(facts.lexicalCalls).toContainEqual({
    caller: { kind: "definition", localName: "run" },
    calleeLocalName: "visit",
    mode: "direct-call",
  });
});

// A helper's rest parameter is `signatures.test.ts` "destructure / default / rest".
test("a server function's rest parameter binds the caller's ctx and charges its call", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function f(...args) { "use server"; args[0].storage.grantUpload("v"); }
    export async function run() { "use server"; f(ctx); }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const effects = analyzeModule(project.files[0]!.nf, {
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  }).functions.run!.effects.map(renderEffect);
  expect(effects).toEqual(["calls storage.grantUpload (exact)"]);
});

test.each([
  `export async function f(...args) { "use server"; args[2].storage.grantUpload("v"); }`,
  `function f(first, ...args) { args[1].storage.grantUpload("v"); }`,
])("a spread of unknown length reaches every rest element: %s", async (f) => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    ${f}
    export async function run(flag) { "use server"; const xs = flag ? [ctx] : [1, 2, ctx]; await f(...xs); }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const effects = analyzeModule(project.files[0]!.nf, {
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  }).functions.run!.effects.map(renderEffect);
  expect(effects).toEqual(["calls storage.grantUpload (exact)"]);
});
