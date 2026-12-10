import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { analyzeLinkedModuleFacts, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function effects(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function saveDraft(lines: { quantity: number; unitPrice: number }[]) {
      "use server";
      ${body}
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const options = { capabilityImports: [{ local: "ctx", path: [] }], grants: [] };
  const ordinary = analyzeModule(root, options).functions.saveDraft!.effects.map(renderEffect);
  const linked = analyzeLinkedModuleFacts(root, {
    ...options,
    modulePath: "app/operations.ts",
    linkedImports: [],
    freeCallRoots: "runtime",
  }).directFunctions.saveDraft!.effects.map(renderEffect);
  expect(linked).toEqual(ordinary);
  return ordinary;
}

test("native some and reduce receive line-item data in the original draft calculation", async () => {
  expect(
    await effects(`
    if (!lines.length || lines.some(x => x.quantity <= 0)) throw new Error("Invalid lines");
    return lines.reduce((n, x) => n + x.quantity * x.unitPrice, 0);
  `),
  ).toEqual([]);
});

test("some returns a boolean while preserving predicate effects and its exact receiver", async () => {
  expect(
    await effects(`
    const result = [{ quantity: 1 }].some(function (item, index, source) {
      this.run();
      item.quantity;
      return () => ctx.storage.metadata("1");
    }, { run: () => ctx.storage.grantUpload("1") });
    return result;
  `),
  ).toEqual(["calls storage.grantUpload (exact)"]);
});

test("reduce carries initial, item, and returned accumulator authority", async () => {
  for (const expression of [
    `[1].reduce((acc, item) => acc, ctx)`,
    `[ctx].reduce((acc, item) => acc)`,
    `[1].reduce((acc, item) => ctx, {})`,
    `[ctx].reduce((acc, item, index, source) => source[0], {})`,
  ]) {
    expect(
      await effects(`const result = ${expression}; result.storage.grantUpload("1");`),
    ).toContain("calls storage.grantUpload (exact)");
  }
});

test("reduce reaches accumulator authority introduced by an earlier callback invocation", async () => {
  expect(
    await effects(`
    [1, 2].reduce((acc, item) => { acc.run(); return { run: () => ctx.storage.grantUpload("1") }; }, { run: () => 0 });
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("some and reduce preserve zero-call and repeated-call captured writes", async () => {
  for (const expression of [
    `[].some(() => { invoke = () => 0; return false; })`,
    `[].reduce((acc) => { invoke = () => 0; return acc; }, 0)`,
  ]) {
    expect(
      await effects(`let invoke = () => ctx.storage.grantUpload("1"); ${expression}; invoke();`),
    ).toContain("calls storage.grantUpload (exact)");
  }
  expect(
    await effects(`
    let invoke = () => 0;
    [1, 2].reduce((acc) => { invoke(); invoke = () => ctx.storage.grantUpload("1"); return acc; }, 0);
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("reduce passes exactly four callback arguments and no this receiver", async () => {
  expect(
    await effects(`
    [1].reduce(function (acc, item, index, source, extra = () => ctx.storage.grantUpload("1")) {
      extra();
      return acc;
    }, 0);
  `),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await effects(`
    [1].reduce(function (acc) { if (this === undefined) ctx.storage.grantUpload("1"); return acc; }, 0);
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("reduction retains alias writes and callback-returned closure capture authority", async () => {
  expect(
    await effects(`
    const seed = { run: () => 0 };
    [1].reduce((acc) => { acc.run = () => ctx.storage.grantUpload("1"); return acc; }, seed);
    seed.run();
  `),
  ).toContain("calls storage.grantUpload (exact)");
  expect(
    await effects(`
    const callback = [ctx].reduce((acc, item) => { const retained = item; return () => retained.storage.grantUpload("1"); }, () => 0);
    callback();
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("external reducer receives accumulator and fourth-argument authority", async () => {
  expect(
    await effects(`
    [ctx].reduce(ctx.storage.grantUpload, ctx);
  `),
  ).toContain("calls storage.grantUpload (exact)");
});

test("unknown spread arity retains the omitted initial-value path", async () => {
  expect(
    await effects(`
    const callback = (acc) => acc;
    const args = lines.length ? [callback] : [callback, {}];
    const result = [ctx].reduce(...args);
    result.storage.grantUpload("1");
  `),
  ).toContain("calls storage.grantUpload (exact)");
});
