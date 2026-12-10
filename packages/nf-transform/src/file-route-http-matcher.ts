/**
 * HTTP method-table matching. `fileRouteHttpMatcherV1` ports filesystem-routing
 * 0.4.0 `createAPIMatcher` (`src/api.ts`, MIT, Copyright (c) 2026 Ryan Carniato) and the radix3
 * 1.1.2 `createRouter` insert/lookup it builds on (`src/router.ts`, MIT, Copyright (c) Pooya
 * Parsa), so a request selects the handler the exported application selects. Neither package is a
 * product dependency; `test/file-route-http-matcher.test.ts` checks this port against them.
 *
 * Kept upstream behavior: a trailing slash is ignored, static segments match case-sensitively and
 * URL-encoded, parameter values stay percent-encoded, a static child wins over a parameter, and
 * `HEAD` uses an explicit `HEAD` handler, otherwise `GET`. Duplicate and optional-parameter paths
 * are refused at admission (KST_ROUTE_PATH_CONFLICT, KST_HTTP_ROUTE_PATTERN_UNSUPPORTED), so the table holds neither.
 */
import type { FileRouteHttpMethodV1 } from "./native-facts-file-routes";

/** One row of a method table: its method and served pattern (`/api/users/:id`, `/files/*rest`). */
export interface FileRouteHttpMatchableV1 {
  readonly method: FileRouteHttpMethodV1;
  readonly path: string;
}

export type FileRouteHttpLookupV1<T> =
  | { readonly kind: "entry"; readonly entry: T; readonly params: Readonly<Record<string, string>> }
  /** The path has entries, but none serves the method. */
  | { readonly kind: "method" }
  | { readonly kind: "none" };

const NORMAL = 0;
const WILDCARD = 1;
const PLACEHOLDER = 2;

interface RadixNode<D> {
  readonly type: number;
  maxDepth: number;
  readonly children: Map<string, RadixNode<D>>;
  data: D | null;
  paramName: string | null;
  wildcardChildNode: RadixNode<D> | null;
  readonly placeholderChildren: RadixNode<D>[];
}

function radixNode<D>(type = NORMAL): RadixNode<D> {
  return {
    type,
    maxDepth: 0,
    children: new Map(),
    data: null,
    paramName: null,
    wildcardChildNode: null,
    placeholderChildren: [],
  };
}

function nodeType(section: string): number {
  if (section.startsWith("**")) return WILDCARD;
  if (section[0] === ":" || section === "*") return PLACEHOLDER;
  return NORMAL;
}

const normalizeTrailingSlash = (path: string): string => path.replace(/\/$/u, "") || "/";

/** radix3 `createRouter({ routes })`: insertion and lookup over normalized paths. */
function radixRouter<D>(routes: ReadonlyMap<string, D>) {
  const root = radixNode<D>();
  const statics = new Map<string, RadixNode<D>>();
  for (const [rawPath, data] of routes) {
    const path = normalizeTrailingSlash(rawPath);
    let isStatic = true;
    let node = root;
    let unnamed = 0;
    const matched = [node];
    for (const section of path.split("/")) {
      const existing = node.children.get(section);
      if (existing !== undefined) {
        node = existing;
        continue;
      }
      const type = nodeType(section);
      const child = radixNode<D>(type);
      node.children.set(section, child);
      if (type === PLACEHOLDER) {
        child.paramName = section === "*" ? `_${unnamed++}` : section.slice(1);
        node.placeholderChildren.push(child);
        isStatic = false;
      } else if (type === WILDCARD) {
        node.wildcardChildNode = child;
        child.paramName = section.slice(3) || "_";
        isStatic = false;
      }
      matched.push(child);
      node = child;
    }
    for (const [depth, entry] of matched.entries()) {
      entry.maxDepth = Math.max(matched.length - depth, entry.maxDepth);
    }
    node.data = data;
    if (isStatic) statics.set(path, node);
  }
  return (
    rawPath: string,
  ): { readonly data: D; readonly params: Readonly<Record<string, string>> } | undefined => {
    const path = normalizeTrailingSlash(rawPath);
    const exact = statics.get(path);
    if (exact !== undefined)
      return exact.data === null ? undefined : { data: exact.data, params: {} };
    const sections = path.split("/");
    const params: Record<string, string> = {};
    let wildcardNode: RadixNode<D> | null = null;
    let wildcardParam: string | null = null;
    let node: RadixNode<D> | null = root;
    for (let index = 0; index < sections.length; index += 1) {
      const section = sections[index]!;
      if (node.wildcardChildNode !== null) {
        wildcardNode = node.wildcardChildNode;
        wildcardParam = sections.slice(index).join("/");
      }
      const next: RadixNode<D> | undefined = node.children.get(section);
      if (next === undefined) {
        if (node.placeholderChildren.length > 1) {
          const remaining = sections.length - index;
          node = node.placeholderChildren.find((child) => child.maxDepth === remaining) ?? null;
        } else {
          node = node.placeholderChildren[0] ?? null;
        }
        if (node === null) break;
        if (node.paramName !== null) params[node.paramName] = section;
      } else {
        node = next;
      }
    }
    if ((node === null || node.data === null) && wildcardNode !== null) {
      node = wildcardNode;
      params[node.paramName ?? "_"] = wildcardParam!;
    }
    if (node === null || node.data === null) return undefined;
    return { data: node.data, params: Object.freeze(params) };
  };
}

/** `createAPIMatcher`'s path translation: `*rest` becomes `**:rest`, static segments are encoded. */
function radixPath(path: string): string {
  return path
    .replace(/\*([^/]*)/gu, (_, name: string) => `**:${name}`)
    .split("/")
    .map((segment) =>
      segment.startsWith(":") || segment.startsWith("*") ? segment : encodeURIComponent(segment),
    )
    .join("/");
}

/**
 * A matcher over one method table. `pathname` is the request URL's pathname as received (still
 * percent-encoded). The result names the entry and its params, or why no entry serves the request.
 */
export function fileRouteHttpMatcherV1<T extends FileRouteHttpMatchableV1>(
  entries: readonly T[],
): (pathname: string, method: string) => FileRouteHttpLookupV1<T> {
  const byPath = new Map<string, Map<string, T>>();
  for (const entry of entries) {
    const key = radixPath(entry.path);
    const methods = byPath.get(key) ?? new Map<string, T>();
    methods.set(entry.method, entry);
    byPath.set(key, methods);
  }
  const lookup = radixRouter(byPath);
  return (pathname, method) => {
    const matched = lookup(pathname);
    if (matched === undefined) return { kind: "none" };
    const entry =
      method === "HEAD"
        ? (matched.data.get("HEAD") ?? matched.data.get("GET"))
        : matched.data.get(method);
    return entry === undefined
      ? { kind: "method" }
      : { kind: "entry", entry, params: matched.params };
  };
}
