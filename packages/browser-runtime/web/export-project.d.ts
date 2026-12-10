export const FFLATE_PATH: string;

export type ExportProjectResult =
  | { readonly ok: true; readonly files: ReadonlyMap<string, Uint8Array> }
  | { readonly ok: false; readonly code: `KST_${string}`; readonly message: string };

export { exportArchiveName, isExportName, zipExport, type ZipSync } from "./export-zip.js";
import type { ZipSync } from "./export-zip.js";
/** fflate's `unzipSync`: every entry's bytes by path. */
export type UnzipSync = (bytes: Uint8Array) => Record<string, Uint8Array>;
export function loadZip(
  imageVersion: string,
  imageBase?: string,
): Promise<{ zipSync: ZipSync; unzipSync: UnzipSync }>;
export function offerDownload(bytes: Uint8Array, fileName: string, doc?: Document): void;
