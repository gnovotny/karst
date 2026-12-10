export type BrowserPayloadVariant = "browser";

export interface BrowserPayloadReceipt {
  readonly schema: "karst.browser-payload.v1";
  readonly commit: string;
  readonly variant: BrowserPayloadVariant;
  readonly sha256: string;
  readonly lockHash: string;
  readonly node: string;
  readonly npm: string;
  readonly pnpm: string;
}

export interface BrowserPayloadToolchain {
  readonly node: string;
  readonly npm: string;
  readonly pnpm: string;
}

export interface BrowserPayloadSourceCommit {
  readonly tree: string;
  readonly commit: string;
}

export const BROWSER_PAYLOAD_SOURCE_EXCLUDED: readonly string[];
/** Refuses a TypeScript besides the release's patched `dist/typescript/` in either root, or an unpatched copy. */
export function assertOnePatchedTypeScript(releaseRoot: string, starter: string): Promise<void>;
export function browserPayloadSourceCommit(
  repository?: string,
): Promise<BrowserPayloadSourceCommit>;
export function browserPayloadToolchain(): Promise<BrowserPayloadToolchain>;
/** Per root-lock `name@version`: each dependency's resolved version, or null when contexts disagree. */
export type RootLockPins = Record<string, Record<string, string | null>>;
export function rootLockPins(rootLock: { snapshots?: Record<string, unknown> }): RootLockPins;
export function rootPinnedHookSource(pins: RootLockPins): string;
export function adoptRootLockEntries<T extends { packages?: Record<string, unknown> }>(
  lock: T & { pnpmfileChecksum?: string },
  rootLock: { packages?: Record<string, unknown> },
): Omit<T, "pnpmfileChecksum">;
/** npm `overrides`: a version, or a parent-scoped rule whose `.` member is the parent's version. */
export type NpmOverrides = { [name: string]: string | NpmOverrides };
export function rootPinnedOverrides(
  overrides: NpmOverrides | undefined,
  rootLock: { packages?: Record<string, unknown> },
  pins?: RootLockPins,
): NpmOverrides;
export function assertRootPinnedNpmLock(
  lock: { packages?: Record<string, unknown> },
  rootLock: { packages?: Record<string, unknown> },
  pins?: RootLockPins,
): void;
export function browserPayloadLockHash(release: Uint8Array, starter: Uint8Array): string;
export function browserPayloadPnpmBuildPolicy(policy: string): string;
export function assertBrowserPayloadReleaseCommit(
  commit: string,
  releaseMetadata: unknown,
  installedMetadata: unknown,
  variant?: BrowserPayloadVariant,
): void;
export function buildBrowserPayload(options: {
  commit: string;
  output: string;
  /** A directory the selected release assembly reuses build units from. */
  releaseBuildCache?: string;
  /** A directory the payload reuses its prepared third-party installs from. */
  installCache?: string;
}): Promise<BrowserPayloadReceipt>;
