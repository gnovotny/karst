import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";

import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function effects(body: string, directive = '"use server";') {
  const root = await normalizeSource(
    `
    import { consume } from "pkg";
    export async function run(input) { ${directive} ${body} }
  `,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  return analyzeModule(root, {
    foreignImports: [{ local: "consume", specifier: "pkg", imported: "consume" }],
    grants: [],
    collections: [
      { stmt: "entity", name: "tasks", fields: { title: { type: { kind: "string" } } } },
    ],
  }).functions.run!.effects.map(renderEffect);
}

const reads = "reads db.* (envelope)";
const writes = "writes db.* (envelope)";

test("literal native DB imports retain collection operation authority", async () => {
  expect(
    await effects(`await (await import("karst/db")).remove({collection:"tasks",id:input.id});`),
  ).toEqual(["reads tasks (exact)", "writes tasks (exact)"]);
  expect(await effects(`return (await import("karst/db")).find({collection:"tasks"});`)).toEqual([
    "reads tasks (exact)",
  ]);
  // A constant specifier is its literal.
  expect(
    await effects(`const DB = "karst/db"; return (await import(DB)).find({collection:"tasks"});`),
  ).toEqual(["reads tasks (exact)"]);
});

test("import Promise and namespace aliases preserve provenance through helpers", async () => {
  expect(
    await effects(`
    function load() { return import("karst/db"); }
    const pending = load(); const namespace = await pending;
    const {update: change} = namespace;
    await change({collection:"tasks",id:input.id,data:{title:"changed"}});
    return namespace["find"]({collection:"tasks"});
  `),
  ).toEqual(["reads tasks (exact)", "writes tasks.title (exact)"]);
});

test("namespace escape conserves the full DB authority bound", async () => {
  expect(await effects(`consume(await import("karst/db"));`)).toEqual([
    "calls foreign:pkg#consume (envelope)",
    reads,
    writes,
  ]);
});

test.each([
  `return import(input.module);`,
  `return import("other/db");`,
  `return import("karst/db").then(api => api.remove(input));`,
  `consume(import("karst/db"));`,
  `return import("karst/db");`,
])("unsupported import consumption refuses without losing authority: %s", async (body) => {
  await expect(effects(body)).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("normal-source interpretation does not acquire dynamic module authority", async () => {
  await expect(
    effects(`return await import("karst/db");`, '"use interpreter";'),
  ).rejects.toMatchObject({ code: "KST_UNSUPPORTED_SOURCE_FORM" });
});

test("dynamic options keep wide authority and payload expressions retain their effects", async () => {
  expect(await effects(`const {update} = await import("karst/db"); await update(input);`)).toEqual([
    reads,
    writes,
  ]);
  expect(
    await effects(
      `const {create} = await import("karst/db"); await create({collection:"tasks",data:{title:consume()}});`,
    ),
  ).toEqual([
    "calls foreign:pkg#consume (envelope)",
    "reads tasks (exact)",
    "writes tasks.title (exact)",
  ]);
});
