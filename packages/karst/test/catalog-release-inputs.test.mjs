import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "vitest";
import census from "../release-input-census.json" with { type: "json" };
import {
  checkCatalogReleaseInputs,
  checkProjectExportRosters,
  collectCatalogReleaseInputs,
} from "../../../scripts/gen-catalog-release-inputs.mjs";

test("checks release census correspondence and reconstructs a missing cmdk-solid dependency", async () => {
  const missing = structuredClone(census);
  missing.exactInstalledDependencies = missing.exactInstalledDependencies.filter(
    ({ name }) => name !== "cmdk-solid",
  );
  const started = performance.now();
  const generated = await collectCatalogReleaseInputs(missing);
  checkCatalogReleaseInputs(census, generated);
  assert.throws(
    () => checkCatalogReleaseInputs(missing, generated),
    /cmdk-solid expected .*found missing/u,
  );
  console.log(
    `catalog census missing cmdk-solid refused in ${((performance.now() - started) / 1000).toFixed(3)}s`,
  );
}, 30_000);

test("checks every hand-maintained project export roster against its entry build", async () => {
  await checkProjectExportRosters(census);
  const drifted = structuredClone(census);
  const templates = drifted.projectExports.find(({ specifier }) => specifier === "karst/templates");
  templates.runtimeExports = templates.runtimeExports.filter((name) => name !== "optionalMember");
  await assert.rejects(
    checkProjectExportRosters(drifted),
    /karst\/templates runtime exports drifted: expected hole,instanceKey; found hole,instanceKey,optionalMember/u,
  );
}, 30_000);
