/**
 * URL imports. A known npm CDN URL names a registry package and is refused
 * with a repair that installs it. Any other `http:`/`https:` import is vendored locally:
 * the module and every module it imports are stored under `.karst/vendor/`, and
 * `.karst/vendor/lock.json` records each URL with the sha384 of its fetched bytes. Both are
 * dependency files. This module holds the pure parts: the lock, the CDN table and file paths.
 */
import { DependencyRefusal, unsupportedDependencyFile } from "./diagnostics.js";

export const VENDOR_DIRECTORY = ".karst/vendor";
export const VENDOR_LOCK_PATH = ".karst/vendor/lock.json";

/** One fetched module. Paths are relative to {@link VENDOR_DIRECTORY}. */
export interface VendoredModule {
  /** The vendored file, its imports rewritten to vendored relative paths or release package names. */
  readonly path: string;
  /** `sha384-<base64>` of the bytes the URL answered. */
  readonly integrity: string;
  /** `sha384-<base64>` of the vendored file: the lock's bytes pin the files it names. */
  readonly file: string;
  /** The declarations the `X-TypeScript-Types` header named; absent: typed `any`. */
  readonly types?: string;
}

export interface VendorLock {
  /** URL to module, sorted by URL. An authored URL is a key exactly as written. */
  readonly modules: ReadonlyMap<string, VendoredModule>;
}

export const EMPTY_VENDOR_LOCK: VendorLock = Object.freeze({ modules: new Map() });

/** Whether `specifier` is a URL import. Root-relative paths are not URL imports. */
export function isUrlImport(specifier: string): boolean {
  return specifier.startsWith("https://") || specifier.startsWith("http://");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A path under the vendor directory a lock may name: relative, no `.`/`..` segments. */
function vendorPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value !== "lock.json" &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

const sha384 = (value: unknown): value is string =>
  typeof value === "string" && /^sha384-[A-Za-z0-9+/]{64}$/u.test(value);

/** Parse `.karst/vendor/lock.json`; null bytes is the empty lock. Malformed: KST_DEPENDENCY_FILE_MALFORMED. */
export function parseVendorLock(bytes: Uint8Array | null): VendorLock {
  if (bytes === null) return EMPTY_VENDOR_LOCK;
  const refuse = (detail: string): never => {
    throw new DependencyRefusal(
      unsupportedDependencyFile(VENDOR_LOCK_PATH, "lockfile-malformed", detail),
    );
  };
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return refuse("not UTF-8 JSON");
  }
  if (!isRecord(value) || value.lockfileVersion !== 1 || !isRecord(value.modules)) {
    return refuse("expected { lockfileVersion: 1, modules: {...} }");
  }
  const modules = new Map<string, VendoredModule>();
  for (const url of Object.keys(value.modules).sort()) {
    const row = value.modules[url];
    if (
      !isUrlImport(url) ||
      !isRecord(row) ||
      !vendorPath(row.path) ||
      !sha384(row.integrity) ||
      !sha384(row.file) ||
      (row.types !== undefined && !vendorPath(row.types))
    ) {
      return refuse(`modules[${JSON.stringify(url)}]`);
    }
    modules.set(
      url,
      Object.freeze({
        path: row.path,
        integrity: row.integrity,
        file: row.file,
        ...(row.types === undefined ? {} : { types: row.types as string }),
      }),
    );
  }
  return Object.freeze({ modules });
}

export function encodeVendorLock(lock: VendorLock): Uint8Array {
  const modules = Object.fromEntries(
    [...lock.modules]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([url, row]) => [
        url,
        {
          path: row.path,
          integrity: row.integrity,
          file: row.file,
          ...(row.types === undefined ? {} : { types: row.types }),
        },
      ]),
  );
  return new TextEncoder().encode(`${JSON.stringify({ lockfileVersion: 1, modules }, null, 2)}\n`);
}

/** A registry package a CDN URL names: `subpath` is `""` or starts with `/`; `range` null when unversioned. */
export interface CdnPackageImport {
  readonly cdn: string;
  readonly name: string;
  readonly range: string | null;
  readonly subpath: string;
}

/** Known npm CDNs and the path prefix their package paths follow. */
const CDN_PREFIXES: readonly (readonly [host: string, prefix: RegExp])[] = [
  ["esm.sh", /^\/(?:v\d+\/)?(?:stable\/)?/u],
  ["unpkg.com", /^\//u],
  ["cdn.jsdelivr.net", /^\/npm\//u],
  ["ga.jspm.io", /^\/npm:/u],
  ["jspm.dev", /^\/(?:npm:)?/u],
];

/** esm.sh build files: `/es2022/web.mjs` is the `web` entry, `/es2022/solid-js.mjs` the package root. */
const ESM_SH_BUILD =
  /^\/(?:es20\d\d|esnext|denonext|deno|node)\/(.+?)(?:\.development)?(?:\.bundle)?\.m?js$/u;

/**
 * The registry package a known npm CDN URL names, or null for any other URL (and for paths of
 * those hosts that are not npm packages, such as jsDelivr's `/gh/`). `https://esm.sh/octokit@4`
 * is `{ name: "octokit", range: "^4" }`: a partial version is a caret range, a full version or a
 * range is kept as written.
 */
export function cdnPackageImport(url: string): CdnPackageImport | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const row = CDN_PREFIXES.find(([host]) => parsed.hostname === host);
  if (row === undefined) return null;
  const pathname = decodeURIComponent(parsed.pathname);
  const prefix = row[1].exec(pathname);
  if (prefix === null) return null;
  const rest = pathname.slice(prefix[0].length);
  const match = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)(?:@([^/]+))?(\/.*)?$/iu.exec(rest);
  if (match === null) return null;
  const name = match[1]!;
  const version = match[2];
  let subpath = match[3] ?? "";
  if (row[0] === "esm.sh") {
    const build = ESM_SH_BUILD.exec(subpath);
    if (build !== null) subpath = build[1] === name.split("/").pop() ? "" : `/${build[1]!}`;
  }
  if (subpath === "/") subpath = "";
  const range =
    version === undefined || version === ""
      ? null
      : /^\d+(?:\.\d+)?$/u.test(version)
        ? `^${version}`
        : version;
  return Object.freeze({ cdn: row[0], name, range, subpath });
}

const EXTENSION = /\.(?:d\.[cm]?ts|[cm]?[jt]s|[jt]sx|json)$/u;

/**
 * The vendored path of `url` under {@link VENDOR_DIRECTORY}: host (and port), then the URL path,
 * each segment reduced to safe characters. A query becomes a suffix of the file name. A path
 * without a module extension takes `extension` (`.js`, `.ts` or `.d.ts`).
 */
export function vendorPathOf(
  url: string,
  extension: ".js" | ".ts" | ".d.ts",
  digest: (text: string) => string,
): string {
  const parsed = new URL(url);
  const safe = (segment: string) =>
    decodeURIComponent(segment)
      .replace(/[^\w.@+-]/gu, "_")
      .replace(/^\.+/u, "_");
  const host = safe(parsed.port === "" ? parsed.hostname : `${parsed.hostname}_${parsed.port}`);
  const segments = parsed.pathname.split("/").slice(1).map(safe);
  if (segments.length === 0 || segments.at(-1) === "") segments.splice(-1, 1, "index");
  let file = segments.pop()!;
  const known = EXTENSION.exec(file)?.[0];
  const stem = known === undefined ? file : file.slice(0, -known.length);
  const query = parsed.search === "" ? "" : `~${digest(parsed.search).slice(0, 12)}`;
  file = `${stem}${query}${known ?? extension}`;
  return [host, ...segments, file].join("/");
}
