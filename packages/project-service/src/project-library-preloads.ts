import { libraryBindingFromBytes, libraryLinkPreloadsFromBytes } from "@karst/atlas";
import type { BoundProjectPublication } from "./publication-store.js";
import { projectPublishedFileBytes } from "./publication-reader.js";

const preloads = new WeakMap<BoundProjectPublication, readonly string[]>();

/** Read the admitted document's library roots and compiler-owned static closure once per publication. */
export function projectLibraryPreloads(publication: BoundProjectPublication): readonly string[] {
  const held = preloads.get(publication);
  if (held !== undefined) return held;
  const files = new Map(publication.material.files.map((file) => [file.servedPath, file]));
  const revision = JSON.parse(
    new TextDecoder().decode(projectPublishedFileBytes(files.get("/assets/client-revision.json")!)),
  ) as {
    library: readonly { url: string; hash: string }[];
  };
  const urls = new Set<string>();
  for (const ref of revision.library) {
    const file = files.get(ref.url);
    if (file?.digest !== ref.hash || file.role !== "client-module")
      throw new TypeError("document library preload is outside its publication");
    urls.add(ref.url);
    const bytes = projectPublishedFileBytes(file);
    if (libraryBindingFromBytes(bytes) === undefined) continue;
    for (const dependency of libraryLinkPreloadsFromBytes(bytes)) {
      const module = files.get(dependency.url);
      if (module?.digest !== dependency.hash || module.role !== "client-module")
        throw new TypeError("static library preload is outside its publication");
      urls.add(dependency.url);
    }
  }
  const result = Object.freeze([...urls].sort());
  preloads.set(publication, result);
  return result;
}

/** Canonical module paths require no HTML escaping. The browser reuses these native module records. */
export function projectModulePreloadHtml(urls: readonly string[]): string {
  return urls
    .map((url) => {
      if (!/^\/m\/(?:r\/)?b3-[a-f0-9]+\.js$/u.test(url))
        throw new TypeError("document module preload path is invalid");
      return `<link rel="modulepreload" href="${url}">`;
    })
    .join("");
}
