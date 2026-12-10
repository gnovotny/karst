#!/usr/bin/env node
/**
 * Self-test for the CSS-entry Oxide/Lightning lock-integrity gate.
 * Six+ cases because this is a new CI seam (`scripts/check-style-native-pins.mjs`).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LIGHTNING,
  OXIDE,
  evaluateStyleNativePins,
  exactNativeBindingName,
  packageLockIntegrity,
} from "./check-style-native-pins.mjs";
import { exactNativeBindingName as productionExactNativeBindingName } from "../packages/style-engine/src/native-binding-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SCRIPT = join(HERE, "check-style-native-pins.mjs");

let failures = 0;
let checks = 0;
const check = (name, fn) => {
  checks += 1;
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${error.message}`);
  }
};

const STYLE_ENGINE = {
  dependencies: {
    "@tailwindcss/oxide": OXIDE.version,
    lightningcss: LIGHTNING.version,
  },
};

const OXIDE_PUBLISHED = {
  optionalDependencies: {
    "@tailwindcss/oxide-linux-x64-gnu": OXIDE.version,
    "@tailwindcss/oxide-darwin-arm64": OXIDE.version,
  },
};

const LIGHTNING_PUBLISHED = {
  optionalDependencies: {
    "lightningcss-linux-x64-gnu": LIGHTNING.version,
    "lightningcss-darwin-arm64": LIGHTNING.version,
  },
};

const LOCK = [
  "  '@tailwindcss/oxide@4.3.2':",
  "    resolution: {integrity: sha512-oxide-wrapper}",
  "  '@tailwindcss/oxide-linux-x64-gnu@4.3.2':",
  "    resolution: {integrity: sha512-oxide-linux}",
  "  '@tailwindcss/oxide-darwin-arm64@4.3.2':",
  "    resolution: {integrity: sha512-oxide-darwin}",
  "  lightningcss@1.32.0:",
  "    resolution: {integrity: sha512-lightning-wrapper}",
  "  lightningcss-linux-x64-gnu@1.32.0:",
  "    resolution: {integrity: sha512-lightning-linux}",
  "  lightningcss-darwin-arm64@1.32.0:",
  "    resolution: {integrity: sha512-lightning-darwin}",
  "",
].join("\n");

function evaluate(overrides = {}) {
  return evaluateStyleNativePins({
    styleEngineManifest: STYLE_ENGINE,
    lockText: LOCK,
    oxidePublished: OXIDE_PUBLISHED,
    lightningPublished: LIGHTNING_PUBLISHED,
    selectedOxide: "@tailwindcss/oxide-linux-x64-gnu",
    selectedLightning: "lightningcss-linux-x64-gnu",
    ...overrides,
  });
}

console.log("check-style-native-pins.test: lock integrity and pin refusals");

check("reads wrapper lock integrity including quoted pnpm keys", () => {
  assert.equal(packageLockIntegrity(LOCK, "lightningcss@1.32.0"), "sha512-lightning-wrapper");
  assert.equal(
    packageLockIntegrity(LOCK, "@tailwindcss/oxide-linux-x64-gnu@4.3.2"),
    "sha512-oxide-linux",
  );
  assert.equal(packageLockIntegrity(LOCK, "missing@1.0.0"), undefined);
});

check("the planted lock and manifests pass", () => {
  assert.deepEqual(evaluate(), []);
});

check("refuses when style-engine does not directly pin Oxide 4.3.2", () => {
  const failuresForPins = evaluate({
    styleEngineManifest: { dependencies: { lightningcss: LIGHTNING.version } },
  });
  assert.equal(failuresForPins.length, 1);
  assert.match(failuresForPins[0], /@tailwindcss\/oxide@4\.3\.2/);
});

check("refuses when style-engine does not directly pin Lightning CSS 1.32.0", () => {
  const failuresForPins = evaluate({
    styleEngineManifest: { dependencies: { "@tailwindcss/oxide": OXIDE.version } },
  });
  assert.equal(failuresForPins.length, 1);
  assert.match(failuresForPins[0], /lightningcss@1\.32\.0/);
});

check("refuses when an optional native platform is missing from the lockfile", () => {
  const lockWithoutDarwin = LOCK.replace(
    "  '@tailwindcss/oxide-darwin-arm64@4.3.2':\n    resolution: {integrity: sha512-oxide-darwin}\n",
    "",
  );
  const failuresForRoster = evaluate({ lockText: lockWithoutDarwin });
  assert.equal(failuresForRoster.length, 1);
  assert.match(failuresForRoster[0], /oxide-darwin-arm64@4\.3\.2/);
});

check("refuses when the selected native binding is not lock-gated", () => {
  const failuresForSelected = evaluate({
    selectedOxide: "@tailwindcss/oxide-linux-x64-musl",
  });
  assert.equal(failuresForSelected.length, 1);
  assert.match(failuresForSelected[0], /selected Oxide binding @tailwindcss\/oxide-linux-x64-musl/);
});

check("shares the production exact linux/arch/libc selector and never falls back", () => {
  assert.equal(exactNativeBindingName, productionExactNativeBindingName);
  assert.equal(
    exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "gnu" }),
    "@tailwindcss/oxide-linux-x64-gnu",
  );
  assert.equal(
    exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "musl" }),
    "@tailwindcss/oxide-linux-x64-musl",
  );
  assert.equal(
    exactNativeBindingName("oxide", { platform: "win32", arch: "x64", libc: null }),
    "@tailwindcss/oxide-win32-x64-msvc",
  );
  assert.doesNotMatch(
    exactNativeBindingName("oxide", { platform: "linux", arch: "x64", libc: "gnu" }),
    /wasm32-wasi/,
  );
  try {
    exactNativeBindingName("oxide", { platform: "aix", arch: "ppc64", libc: null });
    throw new Error("expected KST_STYLE_COMPILER_PIN_MISMATCH");
  } catch (error) {
    assert.equal(error.code, "KST_STYLE_COMPILER_PIN_MISMATCH");
    assert.equal(error.fault, "system");
  }
});

check("the live worktree script exits 0 and names both selected bindings", () => {
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /@tailwindcss\/oxide@4\.3\.2/);
  assert.match(result.stdout, /lightningcss@1\.32\.0/);
  assert.match(result.stdout, /selected @tailwindcss\/oxide-/);
  assert.match(result.stdout, /lightningcss-/);
});

if (failures > 0) {
  console.error(`\ncheck-style-native-pins.test: ${failures} failure(s) of ${checks}.`);
  process.exit(1);
}
console.log(`\ncheck-style-native-pins.test: ${checks} checks passed.`);
