import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { analyzeLinkedModuleFacts, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function effects(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: `
      import { CapabilityRoot as ctx } from "effects-test-capability";
      export function run() { "use server"; ${body} }
    `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const options = { capabilityImports: [{ local: "ctx", path: [] }], grants: [] };
  const ordinary = analyzeModule(root, options).functions.run!.effects.map(renderEffect);
  const linked = analyzeLinkedModuleFacts(root, {
    ...options,
    modulePath: "src/operations.tsx",
    linkedImports: [],
    freeCallRoots: "runtime",
  }).directFunctions.run!.effects.map(renderEffect);
  expect(linked).toEqual(ordinary);
  return ordinary;
}

test("sequence preserves left effects and right callable authority", async () => {
  const found = await effects(`
    const invoke = (ctx.storage.metadata("1"), () => ctx.storage.grantUpload("1"));
    invoke();
  `);
  expect(found).toContain("calls storage.grantUpload (exact)");
  expect(found.some((effect) => effect.startsWith("reads storage ("))).toBe(true);
});

test("sequence discards a bare callable without invoking or coercing it", async () => {
  expect(
    await effects(`const value = (() => ctx.storage.grantUpload("1"), 7); return value;`),
  ).toEqual([]);
});

test("sequence callee retains the function value without a method receiver", async () => {
  expect(
    await effects(`const object = { run() {
    if (this === undefined) ctx.storage.grantUpload("1");
  } }; (0, object.run)();`),
  ).toContain("calls storage.grantUpload (exact)");
});
