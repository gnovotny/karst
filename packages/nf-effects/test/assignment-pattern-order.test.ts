/**
 * A destructuring assignment evaluates each element in JavaScript's order: the leaf's reference
 * (a member leaf's object and key), then the element read, then the default, then the store. A
 * capability a leaf's key expression stores is therefore visible to that element's default.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { expect, test } from "vitest";

import { analyzeModule, renderEffect } from "../src/index";

async function effects(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function run() {
      "use server";
      const CAP = () => ctx.storage.grantUpload("1");
      ${body}
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  return analyzeModule(project.files[0]!.nf, {
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  }).functions.run!.effects.map(renderEffect);
}

const GRANT = "calls storage.grantUpload (exact)";

test.each([
  ["a plain index assignment", `box[(h = CAP, "k")] = h;`],
  ["an array pattern index leaf", `[box[(h = CAP, "k")] = h] = [];`],
  ["an object pattern index leaf", `({ q: box[(h = CAP, "k")] = h } = {});`],
  ["an array pattern leaf whose key calls a closure", `[box[key()] = h] = [];`],
])("%s evaluates its key before its default", async (_form, write) => {
  expect(
    await effects(`
      let h = () => 1;
      const key = () => { h = CAP; return "k"; };
      const box = {};
      ${write}
      box.k!();
    `),
  ).toContain(GRANT);
});

// `=` converts its key (`toString`) at the store, after the right side.
test.each([
  ["a plain index assignment", "box[kk] = (h = CAP, 1);"],
  ["an array pattern index leaf", "[box[kk] = (h = CAP, 1)] = [];"],
])("%s converts its key after the value", async (_form, write) => {
  expect(
    await effects(`
      let h = () => 1;
      const kk = { toString() { h(); return "k"; } };
      const box: any = {};
      ${write}
    `),
  ).toContain(GRANT);
});
