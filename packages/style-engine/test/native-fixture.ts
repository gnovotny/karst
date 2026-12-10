import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  exactNativeBindingName,
  NativeBindingSelectionError,
  hostNativeBindingName,
} from "../src/native-binding-names.mjs";
import {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  TAILWIND_V432_OPTIMIZER_PRESET,
  type NativeBindingAuthority,
  type PinnedNativeBinding,
  type PinnedPackageIdentity,
  type PinnedPackageNameVersion,
  type StyleCompileNativeAuthority,
} from "../src/native-authority";

export {
  exactNativeBindingName,
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  TAILWIND_V432_OPTIMIZER_PRESET,
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const require = createRequire(import.meta.url);
const OXIDE_OPTIONAL_NAMES = Object.freeze([
  "@tailwindcss/oxide-android-arm64",
  "@tailwindcss/oxide-darwin-arm64",
  "@tailwindcss/oxide-darwin-x64",
  "@tailwindcss/oxide-freebsd-x64",
  "@tailwindcss/oxide-linux-arm-gnueabihf",
  "@tailwindcss/oxide-linux-arm64-gnu",
  "@tailwindcss/oxide-linux-arm64-musl",
  "@tailwindcss/oxide-linux-x64-gnu",
  "@tailwindcss/oxide-linux-x64-musl",
  "@tailwindcss/oxide-wasm32-wasi",
  "@tailwindcss/oxide-win32-arm64-msvc",
  "@tailwindcss/oxide-win32-x64-msvc",
]);
const LIGHTNINGCSS_OPTIONAL_NAMES = Object.freeze([
  "lightningcss-android-arm64",
  "lightningcss-darwin-arm64",
  "lightningcss-darwin-x64",
  "lightningcss-freebsd-x64",
  "lightningcss-linux-arm-gnueabihf",
  "lightningcss-linux-arm64-gnu",
  "lightningcss-linux-arm64-musl",
  "lightningcss-linux-x64-gnu",
  "lightningcss-linux-x64-musl",
  "lightningcss-win32-arm64-msvc",
  "lightningcss-win32-x64-msvc",
]);

export function resolvedPackageManifestPath(packageName: string): string {
  let dir = path.dirname(require.resolve(packageName));
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, "package.json");
    if (existsSync(candidate) && JSON.parse(readFileSync(candidate, "utf8")).name === packageName)
      return candidate;
    dir = path.dirname(dir);
  }
  throw new Error(`could not locate package.json for ${packageName}`);
}

export function packageLockIntegrity(lock: string, packageKey: string): string | undefined {
  const escapedKey = packageKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const row = lock.match(
    new RegExp(`^  (?:${escapedKey}|'${escapedKey}'|"${escapedKey}"):\\n((?:    .*\\n)*)`, "m"),
  );
  return row?.[1]?.match(/^    resolution: \{integrity: ([^}]+)\}$/m)?.[1];
}

function lockfileText(): string {
  return readFileSync(path.join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
}

function packageIdentity(pin: PinnedPackageNameVersion, lock: string): PinnedPackageIdentity {
  const integrity = packageLockIntegrity(lock, `${pin.name}@${pin.version}`);
  if (integrity === undefined)
    throw new Error(`missing lock integrity for ${pin.name}@${pin.version}`);
  return { ...pin, integrity };
}

function roster(
  pin: PinnedPackageNameVersion,
  names: readonly string[],
  lock: string,
): readonly PinnedNativeBinding[] {
  return names.map((name) => {
    const integrity = packageLockIntegrity(lock, `${name}@${pin.version}`);
    if (integrity === undefined)
      throw new Error(`missing lock integrity for ${name}@${pin.version}`);
    return { name, version: pin.version, integrity };
  });
}

export function completeOptionalNativeRoster(): readonly {
  readonly wrapper: PinnedPackageIdentity;
  readonly roster: readonly PinnedNativeBinding[];
}[] {
  const lock = lockfileText();
  return [
    {
      wrapper: packageIdentity(OXIDE_PACKAGE, lock),
      roster: roster(OXIDE_PACKAGE, OXIDE_OPTIONAL_NAMES, lock),
    },
    {
      wrapper: packageIdentity(LIGHTNINGCSS_PACKAGE, lock),
      roster: roster(LIGHTNINGCSS_PACKAGE, LIGHTNINGCSS_OPTIONAL_NAMES, lock),
    },
  ];
}

export function selectedNativeBinding(role: "oxide" | "lightningcss"): NativeBindingAuthority {
  const wrapper = role === "oxide" ? OXIDE_PACKAGE : LIGHTNINGCSS_PACKAGE;
  const name = hostNativeBindingName(role);
  if (name.includes("wasm32-wasi"))
    throw new NativeBindingSelectionError(`${role} must not select wasm32-wasi`);
  const group = completeOptionalNativeRoster().find(
    (entry) => entry.wrapper.name === wrapper.name,
  )!;
  const binding = group.roster.find((entry) => entry.name === name);
  if (binding === undefined)
    throw new NativeBindingSelectionError(
      `selected ${role} binding ${name} is outside the test roster`,
    );
  require.resolve(`${name}/package.json`);
  return { role, wrapper: group.wrapper, binding, policyVersion: NATIVE_SELECTION_POLICY_VERSION };
}

export function styleCompileNativeAuthority(): StyleCompileNativeAuthority {
  return {
    oxide: selectedNativeBinding("oxide"),
    lightningcss: selectedNativeBinding("lightningcss"),
    policyVersion: NATIVE_SELECTION_POLICY_VERSION,
  };
}

export function assertOptionalRosterMatchesPublishedWrappers(): void {
  for (const [wrapper, expected] of [
    ["@tailwindcss/oxide", OXIDE_OPTIONAL_NAMES],
    ["lightningcss", LIGHTNINGCSS_OPTIONAL_NAMES],
  ] as const) {
    const manifest = JSON.parse(readFileSync(resolvedPackageManifestPath(wrapper), "utf8")) as {
      optionalDependencies?: Record<string, string>;
    };
    if (
      JSON.stringify(Object.keys(manifest.optionalDependencies ?? {}).sort()) !==
      JSON.stringify([...expected].sort())
    ) {
      throw new Error(`${wrapper} optional roster drifted from the published package`);
    }
  }
  selectedNativeBinding("oxide");
  selectedNativeBinding("lightningcss");
}
