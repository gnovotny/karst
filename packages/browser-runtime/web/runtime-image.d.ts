export interface RuntimeImage {
  readonly boot: import("../src/image.js").ImageBootConfig;
  readonly bootBytes: Uint8Array;
  readonly version: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly filesForPack: (pack: ImagePack) => Promise<ReadonlyMap<string, Uint8Array>>;
}
export class BrowserImageError extends Error {
  readonly code: "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID";
  readonly fault: "system";
  readonly params: { readonly component: "browser-runtime-profile"; readonly reason: string };
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: BrowserImageError["params"];
  };
  constructor(reason: string);
}
export type ImagePack = import("../src/image.js").ImagePack;
export type ReadPack = (pack: ImagePack) => Promise<Uint8Array>;
export type Decompress = (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
export function parseBootConfig(bytes: Uint8Array, version: string): RuntimeImage["boot"];
export function parseImagePack(pack: ImagePack, raw: Uint8Array): Map<string, Uint8Array>;
export function loadRuntimeImage(
  bytes: Uint8Array,
  version: string,
  readPack: ReadPack,
): Promise<RuntimeImage>;
export function servedPacks(
  readFile: (path: string) => Promise<Uint8Array>,
  decompress: Decompress,
): ReadPack;
/** Whether `bytes` start with the zstd frame magic number. */
export function zstdFrame(bytes: Uint8Array): boolean;
export const FZSTD_PATH: string;
export function runtimeImageBase(version: string, imageBase?: string, origin?: string): URL;
export function fetchRuntimeImage(version: string, imageBase?: string): Promise<RuntimeImage>;
export function unavailableImageFile<T extends Error>(error: T): T & { imageFileUnavailable: true };
export function imageFileUnavailable(error: unknown): boolean;
