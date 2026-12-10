#!/usr/bin/env node
/**
 * Lock-integrity gate for the CSS-entry Oxide and Lightning CSS production pins.
 * The complete optional native roster must be in the lockfile before fixtures
 * become authoritative. The selected binding is compile-input authority only.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  exactNativeBindingName,
  hostNativeBindingName,
} from "../packages/style-engine/src/native-binding-names.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const require = createRequire(path.join(REPO, "packages/style-engine/package.json"));

export const OXIDE = { name: "@tailwindcss/oxide", version: "4.3.2" };
export const LIGHTNING = { name: "lightningcss", version: "1.32.0" };
export { exactNativeBindingName, hostNativeBindingName };

export function packageLockIntegrity(lock, packageKey) {
  const escapedKey = packageKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = lock.match(
    new RegExp(`^  (?:${escapedKey}|'${escapedKey}'|"${escapedKey}"):\\n((?:    .*\\n)*)`, "m"),
  );
  return row?.[1]?.match(/^    resolution: \{integrity: ([^}]+)\}$/m)?.[1];
}

export function pnpmPackageDir(repo, name, version) {
  const encoded = name.startsWith("@") ? name.replace("/", "+") : name;
  const candidate = path.join(
    repo,
    "node_modules",
    ".pnpm",
    `${encoded}@${version}`,
    "node_modules",
    name,
  );
  return existsSync(path.join(candidate, "package.json")) ? candidate : undefined;
}

export function selectedBindingNames(platform, arch, libc) {
  const host = { platform, arch, libc: platform === "linux" ? libc : null };
  return {
    oxide: exactNativeBindingName("oxide", host),
    lightning: exactNativeBindingName("lightningcss", host),
  };
}

/**
 * Pure decision over already-read manifests and lock text.
 * `selectedOxide` / `selectedLightning` are the resolved native package names.
 */
export function evaluateStyleNativePins({
  styleEngineManifest,
  lockText,
  oxidePublished,
  lightningPublished,
  selectedOxide,
  selectedLightning,
}) {
  const failures = [];
  if (styleEngineManifest.dependencies?.["@tailwindcss/oxide"] !== OXIDE.version) {
    failures.push(`style-engine must directly pin ${OXIDE.name}@${OXIDE.version}`);
  }
  if (styleEngineManifest.dependencies?.lightningcss !== LIGHTNING.version) {
    failures.push(`style-engine must directly pin ${LIGHTNING.name}@${LIGHTNING.version}`);
  }

  for (const [wrapper, published] of [
    [OXIDE, oxidePublished],
    [LIGHTNING, lightningPublished],
  ]) {
    const wrapperKey = `${wrapper.name}@${wrapper.version}`;
    if (!packageLockIntegrity(lockText, wrapperKey)) {
      failures.push(`missing lock integrity for ${wrapperKey}`);
    }
    for (const [name, version] of Object.entries(published.optionalDependencies ?? {})) {
      const key = `${name}@${version}`;
      if (!packageLockIntegrity(lockText, key)) failures.push(`missing lock integrity for ${key}`);
    }
  }

  if (!packageLockIntegrity(lockText, `${selectedOxide}@${OXIDE.version}`)) {
    failures.push(`selected Oxide binding ${selectedOxide} is not lock-gated`);
  }
  if (!packageLockIntegrity(lockText, `${selectedLightning}@${LIGHTNING.version}`)) {
    failures.push(`selected Lightning binding ${selectedLightning} is not lock-gated`);
  }

  return failures;
}

function resolvedPackageManifestPath(packageName) {
  let dir = path.dirname(require.resolve(packageName));
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "package.json");
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      if (parsed.name === packageName) return candidate;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`could not locate package.json for ${packageName}`);
}

export function main(repo = REPO) {
  const styleEngineManifest = JSON.parse(
    readFileSync(path.join(repo, "packages/style-engine/package.json"), "utf8"),
  );
  const oxidePublished = JSON.parse(
    readFileSync(resolvedPackageManifestPath("@tailwindcss/oxide"), "utf8"),
  );
  const lightningPublished = JSON.parse(
    readFileSync(resolvedPackageManifestPath("lightningcss"), "utf8"),
  );
  const lockText = readFileSync(path.join(repo, "pnpm-lock.yaml"), "utf8");
  const selected = {
    oxide: hostNativeBindingName("oxide"),
    lightning: hostNativeBindingName("lightningcss"),
  };
  const failures = evaluateStyleNativePins({
    styleEngineManifest,
    lockText,
    oxidePublished,
    lightningPublished,
    selectedOxide: selected.oxide,
    selectedLightning: selected.lightning,
  });

  if (failures.length > 0) {
    for (const failure of failures) console.error(`  FAIL  ${failure}`);
    process.exitCode = 1;
    return 1;
  }
  console.log(
    `check-style-native-pins: ${OXIDE.name}@${OXIDE.version} ${LIGHTNING.name}@${LIGHTNING.version}; selected ${selected.oxide}, ${selected.lightning}`,
  );
  return 0;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
