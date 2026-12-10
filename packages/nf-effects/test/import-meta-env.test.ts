import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";
import { analyzeLinkedModuleFacts, analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// `import.meta.env` is data with no authority of its own.

async function effects(body: string) {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: `
      import { CapabilityRoot as ctx } from "effects-test-capability";
      export function run(name: string) { "use server"; ${body} }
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

test("reading import.meta.env has no effect", async () => {
  expect(
    await effects(`
    const env = import.meta.env;
    return [import.meta.env.PUBLIC_A, import.meta.env[name], import.meta.env?.PUBLIC_B, env.PUBLIC_C];
  `),
  ).toEqual([]);
});

test("an env value passed to a capability keeps the capability's effect", async () => {
  expect(await effects(`return ctx.storage.metadata(import.meta.env.PUBLIC_KEY ?? "");`)).toEqual(
    expect.arrayContaining([expect.stringMatching(/^reads storage \(/)]),
  );
});
