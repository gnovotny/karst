import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  catalogInstalledVersion,
  checkCatalogReleaseInputs,
  mergeCatalogDependencies,
} from "./gen-catalog-release-inputs.mjs";

const lock = {
  importers: {
    "packages/catalog": {
      dependencies: {
        "cmdk-solid": { version: "2.0.0-rc.0(solid-js@2.0.0-rc.11)" },
        "solid-js": { version: "link:../solid-kernel" },
      },
    },
  },
};
assert.equal(catalogInstalledVersion("cmdk-solid", lock, {}), "2.0.0-rc.0");
assert.equal(
  catalogInstalledVersion("solid-js", lock, { "solid-js": "2.0.0-rc.11" }),
  "2.0.0-rc.11",
);
assert.throws(() => catalogInstalledVersion("missing", lock, {}), /importer is missing missing/u);
assert.throws(() => catalogInstalledVersion("solid-js", lock, {}), /no exact installed version/u);

const rule = "emitted-public-js-or-type-reference";
const shared = { name: "shared", version: "1.0.0", rule };
const stale = { name: "removed", version: "1.0.0", rule };
const native = { name: "native", version: "1.0.0", rule: "native-platform-execution" };
const census = {
  projectExports: [
    {
      specifier: "karst/catalog",
      runtimeExports: ["Command"],
      typeExports: [],
      emittedPackageReferences: ["removed", "shared"],
    },
    { specifier: "karst/other", emittedPackageReferences: ["shared"] },
  ],
  exactInstalledDependencies: [shared, stale, native],
};
const dependency = { name: "cmdk-solid", version: "2.0.0-rc.0", rule };
assert.deepEqual(
  mergeCatalogDependencies(census, ["removed", "shared", "cmdk-solid"], [dependency]),
  [shared, native, dependency],
);
const installed = { name: "installed", version: "1.0.0", rule: "installed-file-tree-access" };
const withInstalled = {
  ...census,
  exactInstalledDependencies: [...census.exactInstalledDependencies, installed],
};
assert.deepEqual(mergeCatalogDependencies(withInstalled, ["installed"], [{ ...installed, rule }]), [
  shared,
  native,
  installed,
]);
assert.throws(
  () =>
    mergeCatalogDependencies(
      withInstalled,
      ["installed"],
      [{ ...installed, version: "2.0.0", rule }],
    ),
  /installed@2\.0\.0 conflicts with release rule installed-file-tree-access at 1\.0\.0/u,
);
assert.throws(
  () => mergeCatalogDependencies(census, ["native"], [{ ...native, rule }]),
  /native@1\.0\.0 conflicts with release rule native-platform-execution at 1\.0\.0/u,
);
assert.throws(
  () =>
    checkCatalogReleaseInputs(census, {
      runtimeExports: ["Command", "CommandDialog"],
      typeExports: ["CommandProps"],
      emittedPackageReferences: ["cmdk-solid"],
      exactInstalledDependencies: [shared, native, dependency],
    }),
  /CommandDialog.*CommandProps.*cmdk-solid.*run pnpm catalog:regen/u,
);

const usage = spawnSync(
  process.execPath,
  [new URL("./gen-catalog-release-inputs.mjs", import.meta.url).pathname, "--unknown"],
  {
    encoding: "utf8",
  },
);
assert.equal(usage.status, 2);
assert.match(usage.stderr, /usage:.*\[--check\]/u);
assert.doesNotMatch(usage.stderr, /\n\s+at /u);
console.log(
  "catalog release generator: versions, shared ownership, release-rule rows, drift repair and CLI usage passed",
);
