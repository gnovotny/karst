/** A project module URL (`/m/b3-…`) or a release module URL (`/m/r/b3-…`). */
const CLIENT_MODULE_URL = /\/m\/(?:r\/)?b3-[0-9a-f]+\.js/gu;

/**
 * Every module a link needs, found from bytes alone: each module names the modules it imports,
 * and the registration module the lazy ones, by URL. `moduleAt` returns a module's bytes, or
 * `undefined` for one the walk may not enter (the base library). This is the link's closure, so
 * a reader without the partition can check exactly what a publication serves for it.
 */
export function libraryLinkClosureUrls(
  linkBytes: Uint8Array | string,
  moduleAt: (url: string) => Uint8Array | string | undefined,
): ReadonlySet<string> {
  // Text is scanned as given: URLs are ASCII, so decoding a module's UTF-8 bytes finds the same ones.
  const decoder = new TextDecoder();
  const reached = new Set<string>();
  const pending = [linkBytes];
  while (pending.length > 0) {
    const module = pending.pop()!;
    for (const [url] of (typeof module === "string" ? module : decoder.decode(module)).matchAll(
      CLIENT_MODULE_URL,
    )) {
      if (reached.has(url)) continue;
      const bytes = moduleAt(url);
      if (bytes === undefined) continue;
      reached.add(url);
      pending.push(bytes);
    }
  }
  return reached;
}
