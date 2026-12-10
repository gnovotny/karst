// The export tree as one deterministic zip. karstbox
// page and the project service's export route share this module, so a tree gives the same bytes
// either way. It has no imports: each side passes its own copy of the pinned fflate's `zipSync`
// (the page loads it from the runtime image, Node imports the package).

/**
 * Every zip entry gets this time, so the archive bytes depend only on the tree. It is the earliest
 * DOS date a zip entry can hold; fflate writes the local-time fields, which this local-time Date
 * fixes whatever the time zone.
 */
const ZIP_ENTRY_TIME = new Date(1980, 0, 1, 0, 0, 0);
const EXPORT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A name the export's package and archive may carry: letters, digits, `.`, `_`, `-`. */
export function isExportName(value) {
  return typeof value === "string" && EXPORT_NAME.test(value);
}

/** `<project>-export.zip`. */
export function exportArchiveName(project) {
  if (!isExportName(project)) throw new TypeError("export name is invalid");
  return `${project}-export.zip`;
}

/**
 * The export tree as one zip archive: entries in byte order of their paths, each with the fixed
 * entry time, so the same tree always gives the same bytes. `zipSync` is fflate's.
 */
export function zipExport(files, zipSync) {
  if (!(files instanceof Map) || files.size === 0) throw new TypeError("export tree is empty");
  const paths = [...files.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const entries = {};
  for (const path of paths) {
    const bytes = files.get(path);
    if (!(bytes instanceof Uint8Array)) throw new TypeError(`export entry ${path} is not bytes`);
    entries[path] = [bytes, { mtime: ZIP_ENTRY_TIME }];
  }
  return zipSync(entries, { level: 6 });
}
