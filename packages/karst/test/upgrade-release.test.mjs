import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { assertProductionInstalledReadClosure } from "../scripts/assemble-release.mjs";

test("release assembly accepts the upgrade command's installation reads", async () => {
  const source = await readFile(new URL("../../cli/src/upgrade.ts", import.meta.url), "utf8");
  expect(() =>
    assertProductionInstalledReadClosure({
      "packages/cli/src/upgrade.ts": source,
    }),
  ).not.toThrow();
});

test("release assembly accepts the executable and its compile-cache housekeeping", async () => {
  const sources = {};
  for (const path of ["packages/cli/src/bin.ts", "packages/cli/src/release-compile-cache-dir.ts"]) {
    sources[path] = await readFile(new URL(`../../../${path}`, import.meta.url), "utf8");
  }
  expect(() => assertProductionInstalledReadClosure(sources)).not.toThrow();
});
