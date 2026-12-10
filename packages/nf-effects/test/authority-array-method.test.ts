/**
 * #902 and #900: an array-method Call keeps the element Abs, and a
 * forward wrap of that result publishes the completed Abs, not the TDZ
 * placeholder. Shared artifacts (signatures.test.ts #880 table / envelope
 * residue, transition-analysis.test.ts six pins) are not edited here.
 */
import { parseModuleToProto } from "@karst/nf-transform";
import { classifyProjectSpecifier, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeModule, renderEffect, type ForeignImport, type GrantDecl } from "../src/index";

const CAP = { capabilityImports: [{ local: "ctx", path: [] }] } as const;
const GRANTS: readonly GrantDecl[] = [{ grant: "network" }];

function withImportedCtx(source: string): string {
  if (source.includes("effects-test-capability")) return source;
  const stripped = source
    .replace(/function\s+(\w+)\s*\(\s*ctx\s*\)/g, "function $1()")
    .replace(/function\s+(\w+)\s*\(\s*ctx\s*,\s*/g, "function $1(");
  return `import { CapabilityRoot as ctx } from "effects-test-capability";\n${stripped}`;
}

async function effectsOf(
  source: string,
  extra?: { foreignImports?: ForeignImport[]; grants?: readonly GrantDecl[] },
) {
  const root = await normalizeSource(withImportedCtx(source), {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  return analyzeModule(root, { ...CAP, ...extra });
}

async function sigOf(source: string, name = "run"): Promise<string[]> {
  return (await effectsOf(source)).functions[name]!.effects.map(renderEffect);
}

async function importedRootSigOf(source: string, name = "run"): Promise<string[]> {
  const root = await normalizeSource(
    `import { CapabilityRoot as ctx } from "effects-test-capability";\n${source}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    capabilityImports: [{ local: "ctx", path: [] }],
  }).functions[name]!.effects.map(renderEffect);
}

function foreignImportsOf(source: string): ForeignImport[] {
  return parseModuleToProto(source, { catalogRecords: NO_CATALOG_RECORDS_V1 })
    .imports.filter((b) => classifyProjectSpecifier("app/main.tsx", b.specifier) !== "project")
    .map((b) => ({ local: b.local, imported: b.imported, specifier: b.specifier }));
}

test("array-method hole 1: [ctx].at(0) publishes the stored grant at exact tier", async () => {
  expect(
    await sigOf(`function run(ctx) { const later = [ctx].at(0); later.storage.grantUpload("v"); }`),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("array-method hole 2: [ctx].pop() publishes the stored grant at exact tier", async () => {
  expect(
    await sigOf(`function run(ctx) { const later = [ctx].pop(); later.storage.grantUpload("v"); }`),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("array-method hole 3: [ctx.storage.grantUpload].at(0) publishes the stored grant at exact tier", async () => {
  expect(
    await sigOf(`function run(ctx) { const later = [ctx.storage.grantUpload].at(0); later("v"); }`),
  ).toEqual([
    "calls storage.grantUpload (exact)",
    "reads storage.* (envelope)",
    "writes storage.* (envelope)",
  ]);
});

test("array-method hole 4: a module-level closure through .at(0) publishes the stored grant at exact tier", async () => {
  expect(
    await importedRootSigOf(
      `const later = [() => ctx.storage.grantUpload("v")].at(0); function run() { later(); }`,
    ),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("array-method controls: [undefined].at(0) stays envelope; [1].at(0) / helper without default stay []", async () => {
  const helper = `function helper(c = ctx) { return c.storage.grantUpload("v"); }`;
  expect(
    await importedRootSigOf(`${helper}\nfunction run() { return helper([undefined].at(0)); }`),
  ).toEqual(["calls storage.grantUpload (envelope)"]);
  expect(await importedRootSigOf(`${helper}\nfunction run() { return helper([].pop()); }`)).toEqual(
    ["calls storage.grantUpload (envelope)"],
  );
  expect(
    await sigOf(`function helper(f) { return f(); }\nfunction run() { return helper([1].at(0)); }`),
  ).toEqual([]);
});

test("forward wrap: [remove].at(0) forward wrap publishes the same grant as the direct call", async () => {
  const directSrc = `
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { remove(ctx); }
  `;
  const wrappedSrc = `
    const alias = later;
    const later = [remove].at(0);
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { alias(ctx); }
  `;
  const direct = await effectsOf(directSrc);
  const wrapped = await effectsOf(wrappedSrc);
  expect(wrapped.functions["run"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(wrapped.functions["run"]!.effects).toEqual(direct.functions["run"]!.effects);
});

test("forward wrap: foreign wrap through [createClient].at(0) matches the direct foreign reach", async () => {
  const directSrc = `import { createClient } from "pkg";
function run(ctx) { return createClient(ctx); }`;
  const wrappedSrc = `import { createClient } from "pkg";
const alias = later;
const later = [createClient].at(0);
function run(ctx) { return alias(ctx); }`;
  const opts = (source: string) => ({
    foreignImports: foreignImportsOf(source),
    grants: GRANTS,
  });
  const direct = await effectsOf(directSrc, opts(directSrc));
  const wrapped = await effectsOf(wrappedSrc, opts(wrappedSrc));
  expect(wrapped.functions["run"]!.effects.map(renderEffect)).toEqual(
    direct.functions["run"]!.effects.map(renderEffect),
  );
});

test("forward-wrap controls: makeConfig() still admits; six modelled-tag wraps still refuse", async () => {
  const opaqueCall = await normalizeSource(
    `
    const host = (
      <Stack>
        <Badge id="keep" />
        <Slider id="m7" max={100} min={0} config={m7Config} value={50} />
      </Stack>
    );
    const m7Config = makeConfig([], []);
    function run() {}
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(opaqueCall, {})).not.toThrow();

  const collection = await normalizeSource(
    `
    import { collection } from "karst/db";
    const task = collection("task", { title: { type: "text", required: true } });
    function run() {}
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => analyzeModule(collection, {})).not.toThrow();

  const refuse = async (source: string) => {
    await expect(async () =>
      analyzeModule(await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }), CAP),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    });
  };

  await refuse(`
    const alias = later;
    const later = { a: 1 };
    function run() {}
  `);
  await refuse(`
    const alias = later;
    const later = [remove][0];
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { alias(ctx); }
  `);
  await refuse(`
    function identity(x) { return x; }
    const alias = later;
    const later = identity(remove);
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { alias(ctx); }
  `);
  await refuse(`
    const host = { fn: laterFn, val: laterVal };
    const laterFn = alreadyHoisted;
    function alreadyHoisted() {}
    const laterVal = makeConfig([], []);
    function run() {}
  `);
  await refuse(`
    const alias = later;
    const later = cond ? remove : 1;
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { alias(ctx); }
  `);
  await refuse(`
    const alias = later;
    const later = { ...{ f: remove } };
    function remove(ctx) { ctx.storage.grantUpload("v"); }
    function run(ctx) { alias(ctx); }
  `);
});
