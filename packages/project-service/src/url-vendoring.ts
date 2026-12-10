/**
 * Vendoring of URL imports. The authored URLs the vendor lock lacks are
 * fetched with every module they import, and with the declarations an `X-TypeScript-Types` header
 * names. Each fetched module is stored under `.karst/vendor/` with its imports rewritten:
 *
 * - a relative, root-relative or full URL import becomes the relative path of its vendored file;
 * - a known npm CDN URL of a release package becomes the package name, so the release's copy
 *   serves it (Solid stays one instance), in declarations too (one copy of its types);
 * - a bare specifier (`solid-js`, `node:fs`) stays as written.
 *
 * `.karst/vendor/lock.json` records each URL with the sha384 of the bytes it answered and of the
 * stored file. A URL the lock records is never fetched again, so restore needs no network.
 *
 * The graph is bounded by the accepted dependency-file limits: each response is read up to the
 * per-file bound (a larger `content-length` refuses before reading), and the graph by file count
 * and aggregate bytes.
 *
 * Security disposition FILE / LEDGER (HRD-407): an authored URL
 * makes the host fetch any origin, loopback and private addresses included. Under disposable
 * local dogfood the author is the machine's owner; reassess before untrusted authored code is
 * admitted.
 */
import { sha256Hex, sha384Sri } from "@karst/crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";

import ts from "@typescript/typescript6";
import { ACCEPTED_DEPENDENCY_FILE_LIMITS_V1 } from "@karst/atlas";
import {
  DependencyRefusal,
  untypedUrlImport,
  urlVendoringFailed,
  type DependencyDiagnostic,
  type UrlVendoringReason,
} from "@karst/dependencies/diagnostics";
import {
  cdnPackageImport,
  encodeVendorLock,
  isUrlImport,
  VENDOR_DIRECTORY,
  vendorPathOf,
  type VendorLock,
  type VendoredModule,
} from "@karst/dependencies/vendor";

export type UrlFetch = (url: string) => Promise<Response>;

const FETCH_TIMEOUT_MS = 30_000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const defaultFetch: UrlFetch = (url) =>
  fetch(url, { redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

const digest = (text: string) => sha256Hex(text);

interface Fetched {
  readonly url: string;
  /** The URL the response came from after redirects; imports resolve against it. */
  readonly base: string;
  readonly text: string;
  readonly integrity: string;
  readonly declarations: boolean;
  /** The resolved `X-TypeScript-Types` URL of a module. */
  readonly types?: string;
}

/** A module import inside a fetched file and where its specifier text sits. */
interface Reference {
  readonly specifier: string;
  readonly start: number;
  readonly end: number;
}

function referencesOf(text: string, declarations: boolean): readonly Reference[] {
  const info = ts.preProcessFile(text, true, true);
  const rows = declarations ? [...info.importedFiles, ...info.referencedFiles] : info.importedFiles;
  return rows
    .map((row) => {
      // `preProcessFile` reports the specifier's span without quotes for imports; references span the path.
      const start =
        text.slice(row.pos, row.end) === row.fileName
          ? row.pos
          : text.indexOf(row.fileName, row.pos);
      return { specifier: row.fileName, start, end: start + row.fileName.length };
    })
    .filter((row) => row.start >= 0);
}

/** A specifier that names another module by URL: relative, root-relative or a full `http(s)` URL. */
function urlReference(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("/") ||
    isUrlImport(specifier)
  );
}

/** The release package a URL names on a known npm CDN, as the bare specifier its copy answers. */
function releaseSpecifier(
  url: string,
  releasePackageNames: ReadonlySet<string>,
): string | undefined {
  const cdn = cdnPackageImport(url);
  return cdn !== null && releasePackageNames.has(cdn.name)
    ? `${cdn.name}${cdn.subpath}`
    : undefined;
}

const LIMITS = ACCEPTED_DEPENDENCY_FILE_LIMITS_V1;

/** The body of `response`, or undefined once it exceeds `limit` bytes; read no further than that. */
async function boundedBody(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchModule(
  fetchUrl: UrlFetch,
  url: string,
  importedBy: string | undefined,
  declarations: boolean,
  remainingBytes: number,
): Promise<Fetched> {
  const fail = (reason: UrlVendoringReason, status?: number): never => {
    throw new DependencyRefusal(urlVendoringFailed(url, importedBy, reason, status));
  };
  let response: Response;
  try {
    response = await fetchUrl(url);
  } catch {
    return fail("network");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return fail("status", response.status);
  }
  const limit = Math.min(LIMITS.maxFileBytes, remainingBytes);
  const reason = limit < LIMITS.maxFileBytes ? "graph-too-large" : "too-large";
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel().catch(() => undefined);
    return fail(reason);
  }
  let bytes: Uint8Array | undefined;
  try {
    bytes = await boundedBody(response, limit);
  } catch {
    return fail("network");
  }
  if (bytes === undefined) return fail(reason);
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return fail("not-utf8");
  }
  const base = response.url === "" ? url : response.url;
  const header = declarations ? null : response.headers.get("x-typescript-types");
  return Object.freeze({
    url,
    base,
    text,
    integrity: sha384Sri(bytes),
    declarations,
    ...(header === null || header === "" ? {} : { types: new URL(header, base).href }),
  });
}

export interface UrlVendoringResult {
  /** The lock with the new URLs; the files and the lock are written. */
  readonly lock: VendorLock;
  /** An authored URL without `X-TypeScript-Types` is typed `any` (KST_URL_IMPORT_UNTYPED). */
  readonly warnings: readonly DependencyDiagnostic[];
}

/**
 * Fetch `urls` the lock lacks and the modules they import, write their vendored files and the
 * lock under `root`. A module that cannot be fetched or stored throws KST_URL_VENDORING_FAILED and writes nothing.
 */
export async function vendorUrlImports(input: {
  readonly root: string;
  readonly urls: readonly string[];
  readonly lock: VendorLock;
  readonly releasePackageNames: ReadonlySet<string>;
  readonly fetch?: UrlFetch;
}): Promise<UrlVendoringResult> {
  const fetchUrl = input.fetch ?? defaultFetch;
  const known = input.lock.modules;
  const fetched = new Map<string, Fetched>();
  const queue: {
    readonly url: string;
    readonly importedBy: string | undefined;
    readonly declarations: boolean;
  }[] = [...new Set(input.urls)]
    .filter((url) => !known.has(url))
    .sort()
    .map((url) => ({ url, importedBy: undefined, declarations: false }));
  const roots = queue.map((row) => row.url);
  const visit = (url: string, importedBy: string, declarations: boolean) => {
    if (!known.has(url) && !fetched.has(url) && !queue.some((row) => row.url === url)) {
      queue.push({ url, importedBy, declarations });
    }
  };
  let fetchedBytes = 0;
  while (queue.length > 0) {
    const next = queue.shift()!;
    // The vendored files, the new ones and `lock.json` stay within the accepted file count.
    if (known.size + fetched.size + 2 > LIMITS.maxFiles) {
      throw new DependencyRefusal(urlVendoringFailed(next.url, next.importedBy, "too-many-files"));
    }
    const module = await fetchModule(
      fetchUrl,
      next.url,
      next.importedBy,
      next.declarations,
      LIMITS.maxAggregateBytes - fetchedBytes,
    );
    fetchedBytes += Buffer.byteLength(module.text, "utf8");
    fetched.set(next.url, module);
    if (module.types !== undefined) visit(module.types, next.url, true);
    for (const reference of referencesOf(module.text, module.declarations)) {
      if (!urlReference(reference.specifier)) continue;
      const target = new URL(reference.specifier, module.base).href;
      if (releaseSpecifier(target, input.releasePackageNames) !== undefined) continue;
      visit(target, next.url, module.declarations);
    }
  }
  if (fetched.size === 0) return Object.freeze({ lock: input.lock, warnings: Object.freeze([]) });

  // Paths: a lock row keeps its path; a new URL takes a free one.
  const taken = new Set(
    [...known.values()].flatMap((row) =>
      row.types === undefined ? [row.path] : [row.path, row.types],
    ),
  );
  const pathOf = new Map<string, string>([...known].map(([url, row]) => [url, row.path]));
  for (const [url, module] of [...fetched].sort(([left], [right]) => (left < right ? -1 : 1))) {
    let path = vendorPathOf(url, module.declarations ? ".d.ts" : ".js", digest);
    if (module.declarations && !path.endsWith(".d.ts"))
      path = `${path.replace(/\.[cm]?[jt]sx?$/u, "")}.d.ts`;
    for (let index = 1; taken.has(path) || path === "lock.json"; index += 1) {
      path = path.replace(/((?:\.d)?\.[^./]+)$/u, `~${String(index)}$1`);
    }
    taken.add(path);
    pathOf.set(url, path);
  }

  const modules = new Map<string, VendoredModule>(known);
  const files: { readonly path: string; readonly text: string }[] = [];
  for (const [url, module] of fetched) {
    const own = pathOf.get(url)!;
    let text = module.text;
    for (const reference of [...referencesOf(module.text, module.declarations)].sort(
      (left, right) => right.start - left.start,
    )) {
      if (!urlReference(reference.specifier)) continue;
      const target = new URL(reference.specifier, module.base).href;
      const release = releaseSpecifier(target, input.releasePackageNames);
      let replacement = release;
      if (replacement === undefined) {
        const path = pathOf.get(target);
        if (path === undefined) throw new TypeError(`vendored import ${target} has no path`);
        let relative = posix.relative(posix.dirname(own), path);
        if (!relative.startsWith(".")) relative = `./${relative}`;
        // A declaration file imports another as its `.js` name; `.d.ts` imports are refused by tsc.
        replacement = module.declarations ? relative.replace(/\.d\.ts$/u, ".js") : relative;
      }
      text = `${text.slice(0, reference.start)}${replacement}${text.slice(reference.end)}`;
    }
    files.push({ path: own, text });
    const types = module.types === undefined ? undefined : pathOf.get(module.types);
    modules.set(
      url,
      Object.freeze({
        path: own,
        integrity: module.integrity,
        file: sha384Sri(text),
        ...(types === undefined ? {} : { types }),
      }),
    );
  }
  const lock: VendorLock = Object.freeze({ modules });
  const write = async (path: string, bytes: string | Uint8Array) => {
    const target = join(input.root, ...VENDOR_DIRECTORY.split("/"), ...path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.karst-write-${String(process.pid)}`;
    await writeFile(temporary, bytes);
    await rename(temporary, target);
  };
  for (const file of files) await write(file.path, file.text);
  await write("lock.json", encodeVendorLock(lock));
  const warnings = roots
    .filter((url) => modules.get(url)?.types === undefined)
    .map((url) => untypedUrlImport(url));
  return Object.freeze({ lock, warnings: Object.freeze(warnings) });
}
