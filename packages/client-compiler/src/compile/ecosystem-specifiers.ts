export const SOLID_CORE: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/signals",
  "@solidjs/web",
  "@solidjs/web/server-functions",
  "@solidjs/web/server-functions/client",
]);

/**
 * The partition root over Lucide's `Icon` and `context` files. Lucide exports neither by subpath,
 * so this name is Karst's own and enters a roster only through the barrel projection.
 */
export const LUCIDE_CORE_SPECIFIER = "@lucide/solid/#host-core";

/**
 * A partition root authored code may not name. It is checked on authored specifiers only: the
 * barrel table maps `{ LucideProvider } from "@lucide/solid"` to this root after they are read.
 */
export function isInternalPartitionSpecifier(specifier: string): boolean {
  return specifier === LUCIDE_CORE_SPECIFIER;
}

export function notInstalledBrowserLibrary(specifier: string): string {
  return `${JSON.stringify(specifier)} is not an installed browser library`;
}

/**
 * The installed specifiers among a revision's imports: bare package names and vendored `http(s)`
 * URL imports, which link to the library extension like packages do.
 * Root-relative paths are Karst's own served modules.
 */
export function ecosystemSpecifiers(specifiers: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const specifier of specifiers) {
    if (SOLID_CORE.has(specifier) || specifier.startsWith("/") || seen.has(specifier)) continue;
    seen.add(specifier);
    out.push(specifier);
  }
  return out.sort();
}
