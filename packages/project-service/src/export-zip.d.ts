/** The deterministic export zip shared by the karstbox page and the service; see `export-zip.js`. */
export function isExportName(value: unknown): value is string;
export function exportArchiveName(project: string): string;
/** fflate's `zipSync`, as the page and Node each load the pinned package. */
export type ZipSync = (
  entries: Record<string, [Uint8Array, { mtime: Date }]>,
  options: { level: 6 },
) => Uint8Array<ArrayBuffer>;
export function zipExport(
  files: ReadonlyMap<string, Uint8Array>,
  zipSync: ZipSync,
): Uint8Array<ArrayBuffer>;
