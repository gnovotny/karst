/**
 * The Karst installer: a frozen, incremental install of
 * `package-lock.json` v3 into `<root>/node_modules` (`installer-frozen.ts`), and resolution of a
 * new lockfile from `package.json` (`installer-resolve.ts`). It runs no lifecycle scripts, links no
 * `bin` entries and keeps no archive or metadata cache. Browser-safe: `fetch`, WebCrypto and
 * `DecompressionStream` are the web platform's; files go through a `FileStore`.
 */
export type { ReleasePatch } from "./installer-archive.js";
export {
  clearPackage,
  inPool,
  installFrozen,
  type FrozenInstallInput,
  type FrozenInstallResult,
  type InstallHost,
  type RegistryAccess,
} from "./installer-frozen.js";
export {
  changeDependencies,
  resolveLockfile,
  type ChangeInput,
  type ChangeResult,
  type DependencyChange,
  type PackageExtension,
  type ReleasePolicy,
  type ResolveInput,
  type ResolveResult,
} from "./installer-resolve.js";
