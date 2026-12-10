import { BROWSER_IMAGE_BASE } from "./browser-layout.js";
// The page turns the service process's verified exported tree into a deterministic zip and offers it for download.
import { runtimeImageBase } from "./runtime-image.js";

// Shared with the project service's export route.
export { exportArchiveName, isExportName, zipExport } from "./export-zip.js";

/** Pinned in image-pins.json and served from the image like fzstd (`runtime-image.js`). */
export const FFLATE_PATH = "node_modules/fflate/esm/browser.js";
/** fflate's zip writer and reader from the selected immutable image. */
export async function loadZip(imageVersion, imageBase = BROWSER_IMAGE_BASE) {
  const { zipSync, unzipSync } = await import(
    new URL(FFLATE_PATH, runtimeImageBase(imageVersion, imageBase)).href
  );
  return { zipSync, unzipSync };
}

/** Offer `bytes` as a download named `fileName` (Blob, object URL, `<a download>`). */
export function offerDownload(bytes, fileName, doc = document) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  link.hidden = true;
  doc.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // The click starts the download from the URL; revoke it once the browser has read it.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
