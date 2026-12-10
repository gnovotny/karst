export const IMAGE_WORKER_SCOPE: string;
export const BUILTIN_SHIMS: "browser/layer/builtin/";
export function imagePackKey(
  origin: string,
  imageBase: string,
  version: string,
  packPath: string,
): string;
export function imageRequestPath(
  pathname: string,
): { imageVersion: string; path: string } | undefined;
export const FS_ROUTE: string;
export const THREAD_KEY: RegExp;
export function fsRequestPath(
  pathname: string,
):
  | { clientId: string; path: string; thread?: undefined; kind?: undefined }
  | { clientId: string; path: string; thread: string; kind: "esm" | "cjs" | "json" | "error" }
  | undefined;
export function contentType(path: string): string;
export const IMAGE_RETIRED: "karst-image-retired";
export const IMAGE_RETIRED_CONFIRM_MS: number;
export function retiredImageReporter(options: {
  bootUrl(version: string): URL;
  fetch(url: URL, init: RequestInit): Promise<Response>;
  wait(ms: number): Promise<void>;
  notify(version: string): void;
}): (version: string) => Promise<void>;
export interface ImageFileCache {
  match(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | undefined>;
  put(key: string, response: Response): Promise<void>;
}
export function imageFileServer(options: {
  cache?: ImageFileCache;
  origin: string;
  imageBase: string;
  readBoot(version: string): Promise<Uint8Array>;
  readPack(pack: import("./runtime-image.js").ImagePack, version: string): Promise<Uint8Array>;
  readyFile?(version: string, path: string): Promise<Uint8Array | null | undefined>;
}): {
  file(version: string, path: string): Promise<Uint8Array | undefined>;
  rawPack(version: string, path: string): Promise<Uint8Array | undefined>;
};
