/**
 * Relaxed code keys records by Symbols. Analysis cannot name a Symbol key, so a capability stored
 * under one must reach the envelope through the unknown-key path, or the function must refuse; it
 * is never dropped. Hand-written iterators keep KST_UNSUPPORTED_SOURCE_FORM (`native-promise-callbacks.test.ts`).
 */
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";

import { analyzeLinkedModuleFacts, renderEffect } from "../src/index";

const HEADER = `"use server";
"use interpreter";
import {CapabilityRoot as ctx} from "effects-test-capability";
`;

/** The function's rendered effects, or `"refused"` for an analysis refusal. */
async function effectsOf(source: string, name: string): Promise<string[] | "refused"> {
  const project = await normalizeProjectModules([{ path: "src/operations.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  try {
    const functions = analyzeLinkedModuleFacts(project.files[0]!.nf, {
      grants: [],
      capabilityImports: [{ local: "ctx", path: [] }],
      modulePath: "src/operations.tsx",
      linkedImports: [],
      // `Symbol` is a plain value of the relaxed server table.
      plainGlobals: new Set(["Symbol", "Object"]),
      relaxedMembers: true,
    }).directFunctions;
    return functions[name]!.effects.map(renderEffect);
  } catch (error) {
    if ((error as { code?: unknown }).code === "KST_UNSUPPORTED_SOURCE_FORM") return "refused";
    throw error;
  }
}

const CALL = `ctx.storage.grantUpload("v")`;

test.each([
  ["a literal value", `const o = { [k]: ctx }; o[k].storage.grantUpload("v");`],
  ["a member write", `const o = {}; o[k] = ctx; o[k].storage.grantUpload("v");`],
  ["an arrow value", `const o = { [k]: () => { ${CALL}; } }; o[k]();`],
  ["a method", `const o = { [k]() { ${CALL}; } }; o[k]();`],
  ["a spread copy", `const o = { [k]: ctx }; const p = { ...o }; p[k].storage.grantUpload("v");`],
  ["a rest copy", `const o = { [k]: ctx }; const { ...r } = o; r[k].storage.grantUpload("v");`],
  ["Object.assign", `const p = Object.assign({}, { [k]: ctx }); p[k].storage.grantUpload("v");`],
  ["a returned record", `return { [k]: ctx };`],
])("a capability under a Symbol key keeps its effect: %s", async (_name, body) => {
  for (const key of [`Symbol("k")`, `Symbol.for("k")`, `Symbol.toStringTag`]) {
    const fn = `function run() { const k = ${key}; ${body} }`;
    for (const source of [
      `${HEADER}export ${fn}`,
      `${HEADER}${fn}\nexport function entry() { return run(); }`,
    ]) {
      const effects = await effectsOf(source, "run");
      expect(
        effects === "refused" ||
          effects.some((effect) => effect.includes("grantUpload") || effect.includes("ctx.*")),
      ).toBe(true);
    }
  }
});
