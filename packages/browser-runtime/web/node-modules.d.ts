import type { FolderCallContext, FolderPacks, FolderProvider } from "./folders.js";

export const INSTALL_RECORD: "/.karst-install.json";
export const PACKS: "/.karst-packs";
export function packName(location: string): string;
export const INSTALL_RECORD_SCHEMA: "karst.node-modules-install.v1";

export type PackagePlace =
  | { readonly kind: "modules"; readonly base: string }
  | { readonly kind: "scope"; readonly base: string; readonly scope: string }
  | { readonly kind: "record"; readonly base: string }
  | { readonly kind: "package"; readonly location: string; readonly root: boolean };

export function packagePlace(path: string): PackagePlace;
export function lockLocations(bytes: Uint8Array): Set<string>;
export function recordHeld(bytes: Uint8Array, imageVersion: string): Set<string> | null | undefined;

/** The browser-node provider surface both sides implement (paths mount-local). */
export type NodeModulesSide = Omit<FolderProvider, "readRange" | "utimes" | "append"> &
  Partial<Pick<FolderProvider, "readRange" | "utimes" | "append">>;

export const NODE_MODULES_CACHE_BYTES: number;

export function nodeModulesProvider(options: {
  image: NodeModulesSide;
  folder: FolderProvider & { check(ctx: FolderCallContext): void };
  packs: FolderPacks;
  imageLocations: ReadonlySet<string>;
  imageVersion: string;
  fsError: (code: string, ctx: { syscall?: string; reportPath?: string }) => Error;
  prefix: string;
  events?: { remove(path: string): void; add(path: string, isDir: boolean): void };
  /** The most file bytes kept in memory; `NODE_MODULES_CACHE_BYTES` by default. */
  cacheBytes?: number;
}): FolderProvider & { readonly name: "karst-node-modules" };

export type { FolderCallContext };
