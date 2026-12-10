import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { BROWSER_IMAGE_WORKER_SCOPE } from "./browser-layout.js";

export const BROWSER_RUNTIME_PROFILE = "browser-runtime" as const;
export const BROWSER_RUNTIME_PROFILE_ENV = "KARST_RUNTIME_PROFILE" as const;
export const BROWSER_RUNTIME_BOOT_CONFIG_ENV = "KARST_RUNTIME_BOOT_CONFIG" as const;
export const BROWSER_RUNTIME_IMAGE_VERSION_ENV = "KARST_RUNTIME_IMAGE_VERSION" as const;

const SHA256 = /^[0-9a-f]{64}$/u;
const SUBSTITUTE_PACKAGES = Object.freeze({
  oxide: "@tailwindcss/oxide-wasm32-wasi",
  lightningcss: "lightningcss-wasm",
  esbuild: "esbuild-wasm",
  sqlite: "@sqlite.org/sqlite-wasm",
});

export interface BrowserRuntimeAuthorityManifest {
  readonly profile: typeof BROWSER_RUNTIME_PROFILE;
  readonly substitutes: typeof SUBSTITUTE_PACKAGES;
  readonly timeouts: Readonly<{ readinessMs: number; probeMs: number }>;
  readonly executableExclusions: readonly string[];
}

export interface BrowserRuntimePack {
  readonly path: string;
  readonly size: number;
  readonly rawSize: number;
  readonly encoding: "zstd";
  readonly late?: string;
}

export interface BrowserRuntimeProfile {
  readonly bootConfigPath: string;
  readonly imageVersion: string;
  readonly authority: BrowserRuntimeAuthorityManifest;
  readonly packs: readonly BrowserRuntimePack[];
  readonly substitutePins: Readonly<
    Record<
      keyof typeof SUBSTITUTE_PACKAGES,
      Readonly<{
        name: string;
        version: string;
        integrity: string;
      }>
    >
  >;
  /**
   * Starter packages with image-lowered files (Pi's bundle and what it imports), by name to the
   * starter's version. They join the release package set, so no dependency
   * change moves the files the lowered copies stand for.
   */
  readonly loweredPackages: Readonly<Record<string, string>>;
}

export type BrowserRuntimeProfileReason =
  | "missing-boot-config"
  | "missing-image-version"
  | "boot-config-unreadable"
  | "image-version-mismatch"
  | "boot-config-invalid"
  | "boot-invalid"
  | "pack-invalid"
  | "pack-unreadable"
  | "opening-history-missing"
  | "opening-history-unreadable"
  | "opening-history-mismatched"
  | "folder-sourced";

/** A supervisor/image mismatch is a system fault, not a project installation repair. */
export class BrowserRuntimeProfileError extends Error {
  readonly code = "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID" as const;
  readonly fault = "system" as const;
  readonly params: Readonly<{
    component: "browser-runtime-profile";
    reason: BrowserRuntimeProfileReason;
  }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: Readonly<{ component: "browser-runtime-profile"; reason: BrowserRuntimeProfileReason }>;
  }>;

  constructor(reason: BrowserRuntimeProfileReason) {
    super(`KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID: browser runtime profile ${reason}`);
    this.name = "BrowserRuntimeProfileError";
    this.params = Object.freeze({ component: "browser-runtime-profile", reason });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An empty, `.` or `..` segment, including a leading or trailing slash. */
const INVALID_SEGMENT = /(?:^|\/)\.{0,2}(?:\/|$)/u;

function validImagePath(value: unknown): value is string {
  return typeof value === "string" && !INVALID_SEGMENT.test(value);
}

function positiveTimeout(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 600_000;
}

/** Read the supervisor-selected boot configuration; image bytes are immutable deployment assets. */
export function parseBrowserRuntimeBootConfig(
  value: unknown,
  bootConfigPath: string,
  imageVersion: string,
): BrowserRuntimeProfile {
  if (
    !isAbsolute(bootConfigPath) ||
    !SHA256.test(imageVersion) ||
    !record(value) ||
    value.version !== imageVersion ||
    !record(value.pins) ||
    !record(value.pins.npm) ||
    !Array.isArray(value.packs) ||
    !record(value.authority)
  ) {
    throw new BrowserRuntimeProfileError(
      record(value) && value.version !== imageVersion
        ? "image-version-mismatch"
        : "boot-config-invalid",
    );
  }
  const authority = value.authority;
  if (
    authority.profile !== BROWSER_RUNTIME_PROFILE ||
    !record(authority.substitutes) ||
    !record(authority.timeouts) ||
    !positiveTimeout(authority.timeouts.readinessMs) ||
    !positiveTimeout(authority.timeouts.probeMs) ||
    !Array.isArray(authority.executableExclusions)
  )
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  const excluded = authority.executableExclusions;
  if (
    excluded.some((path) => !validImagePath(path) || path.startsWith("runtime/starter/")) ||
    new Set(excluded).size !== excluded.length
  )
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  const packs = value.packs.map((pack: unknown): BrowserRuntimePack => {
    if (
      !record(pack) ||
      !validImagePath(pack.path) ||
      pack.encoding !== "zstd" ||
      !Number.isSafeInteger(pack.size) ||
      (pack.size as number) <= 0 ||
      !Number.isSafeInteger(pack.rawSize) ||
      (pack.rawSize as number) < 4 ||
      (pack.late !== undefined && typeof pack.late !== "string")
    )
      throw new BrowserRuntimeProfileError("boot-config-invalid");
    return Object.freeze({
      path: pack.path,
      size: pack.size as number,
      rawSize: pack.rawSize as number,
      encoding: "zstd",
      ...(pack.late === undefined ? {} : { late: pack.late }),
    });
  });
  const lowered = value.loweredPackages ?? {};
  if (
    !record(lowered) ||
    Object.entries(lowered).some(
      ([name, version]) =>
        !/^(?:@[^/@\s]+\/)?[^/@\s]+$/u.test(name) ||
        typeof version !== "string" ||
        version.length === 0,
    )
  ) {
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  }
  const mount = relative("/", dirname(bootConfigPath)).split(sep).join("/");
  const mountPrefix = mount === "" ? "/" : `/${mount}/`;
  if (
    excluded.some(
      (path) =>
        !`/${path}`.startsWith(mountPrefix) &&
        !(mount === "runtime" && path.startsWith("workspace/node_modules/")),
    )
  ) {
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  }

  const pins = {} as Record<
    keyof typeof SUBSTITUTE_PACKAGES,
    { name: string; version: string; integrity: string }
  >;
  for (const role of Object.keys(SUBSTITUTE_PACKAGES) as (keyof typeof SUBSTITUTE_PACKAGES)[]) {
    const name = SUBSTITUTE_PACKAGES[role];
    if (authority.substitutes[role] !== name)
      throw new BrowserRuntimeProfileError("boot-config-invalid");
    const pin = value.pins.npm[name];
    if (
      !record(pin) ||
      typeof pin.version !== "string" ||
      pin.version.length === 0 ||
      typeof pin.integrity !== "string" ||
      !/^sha(?:256|512)-[A-Za-z0-9+/]+=*$/u.test(pin.integrity)
    ) {
      throw new BrowserRuntimeProfileError("boot-config-invalid");
    }
    pins[role] = Object.freeze({ name, version: pin.version, integrity: pin.integrity });
  }
  return Object.freeze({
    bootConfigPath,
    imageVersion,
    packs: Object.freeze(packs),
    authority: Object.freeze({
      profile: BROWSER_RUNTIME_PROFILE,
      substitutes: SUBSTITUTE_PACKAGES,
      timeouts: Object.freeze({
        readinessMs: authority.timeouts.readinessMs as number,
        probeMs: authority.timeouts.probeMs as number,
      }),
      executableExclusions: Object.freeze([...excluded] as string[]),
    }),
    substitutePins: Object.freeze(pins),
    loweredPackages: Object.freeze({ ...(lowered as Record<string, string>) }),
  });
}

/** One boot configuration read per process and selected immutable image. */
let selected:
  | Readonly<{ path: string; version: string; profile: BrowserRuntimeProfile }>
  | undefined;

/** Boot config presence alone never selects the profile. */
export function readValidatedBrowserRuntimeProfile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): BrowserRuntimeProfile | undefined {
  if (env[BROWSER_RUNTIME_PROFILE_ENV] === undefined) return undefined;
  if (env[BROWSER_RUNTIME_PROFILE_ENV] !== BROWSER_RUNTIME_PROFILE)
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  const path = env[BROWSER_RUNTIME_BOOT_CONFIG_ENV];
  if (path === undefined || !isAbsolute(path))
    throw new BrowserRuntimeProfileError("missing-boot-config");
  const version = env[BROWSER_RUNTIME_IMAGE_VERSION_ENV];
  if (version === undefined || !SHA256.test(version))
    throw new BrowserRuntimeProfileError("missing-image-version");
  if (selected?.path === path && selected.version === version) return selected.profile;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new BrowserRuntimeProfileError("boot-config-unreadable");
  }
  const profile = parseBrowserRuntimeBootConfig(value, path, version);
  selected = Object.freeze({ path, version, profile });
  return profile;
}

export { BROWSER_IMAGE_WORKER_SCOPE };

/** Image directory of the module executor's prebuilt runtime bundles, beside `boot.json`. */
export const BROWSER_MODULE_RUNTIME_DIR = "module-runtime";

/** The selected image's prebuilt module executor runtime root. */
export function browserModuleRuntimeRoot(
  profile: Pick<BrowserRuntimeProfile, "bootConfigPath">,
): string {
  return `${dirname(profile.bootConfigPath)}/${BROWSER_MODULE_RUNTIME_DIR}`;
}

export function browserImageUrl(
  profile: Pick<BrowserRuntimeProfile, "imageVersion">,
  path: string,
  base: string,
): string {
  if (!validImagePath(path)) throw new BrowserRuntimeProfileError("boot-config-invalid");
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return new URL(`${BROWSER_IMAGE_WORKER_SCOPE}${profile.imageVersion}/${encoded}`, base).href;
}

/** The image builder places this authority metadata in boot.json. */
export function browserRuntimeAuthorityManifest(
  timeouts: BrowserRuntimeAuthorityManifest["timeouts"],
  executableExclusions: readonly string[],
): BrowserRuntimeAuthorityManifest {
  if (
    !positiveTimeout(timeouts.readinessMs) ||
    !positiveTimeout(timeouts.probeMs) ||
    executableExclusions.some((path) => !validImagePath(path)) ||
    new Set(executableExclusions).size !== executableExclusions.length
  ) {
    throw new BrowserRuntimeProfileError("boot-config-invalid");
  }
  return Object.freeze({
    profile: BROWSER_RUNTIME_PROFILE,
    substitutes: SUBSTITUTE_PACKAGES,
    timeouts: Object.freeze({ readinessMs: timeouts.readinessMs, probeMs: timeouts.probeMs }),
    executableExclusions: Object.freeze([...executableExclusions]),
  });
}
