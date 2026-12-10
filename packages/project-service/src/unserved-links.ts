/**
 * KST_LINK_PATH_UNROUTED: the literal links of a saved project revision to a path no route serves.
 *
 * Everything is read from the revision's NF (`SourceTargetSnapshotV1.norm`, which the gate
 * prepared), when a save asks and once per module file; nothing is parsed. A link
 * is the `href` of an intrinsic `<a>`, the `href` of an item of `karst/catalog`'s `AppNav`, or
 * the first argument of a call (`name(…)` or `name?.(…)`) of a `const` that `useNavigate()` from
 * `@solidjs/router` initializes, each a string literal written in place (through `as` and `!`),
 * or a template literal there that starts with text, whose text before the first substitution is
 * the link's start (`prefix`); names resolved through the module's scopes; a spread after an
 * `href` overrides it. Its position
 * is the value's, except for a plain JSX attribute string (`<a href="/x">`), whose value
 * normalization keeps no position: there it is the attribute name's, and such a string holding `&`
 * (a character reference JSX decodes) is not read. Only a root-relative value (`/contact`, `/contact?x#y`) is checked, on its path
 * part; a hash-only, query-only or relative value, and one with a scheme, host or `//`, is not. At
 * a revision a checked path is:
 *
 * - `uncertain` when the host reserves it (`reservedHostPathV1`), when a module's Router
 *   configuration can change matching (a namespace import of the Router, a `createRouter` read
 *   other than as a call with object-literal options, or options naming `base`, `transformUrl` or
 *   `history` as a property or method), or when a Router exists whose table reads as empty; else
 *   the Router table's match (`matchRoutePageV1`) decides:
 * - `served` when a page matches, `uncertain` when the match is `incomplete` (a row without a
 *   literal path or with a spread or computed key, which may set its `path` or `children`, is a gap;
 *   a row with a `matchFilters` key filters), and when nothing matches, `uncertain` if a
 *   module under the route directory that may hold an HTTP entry (one exporting an HTTP method
 *   name or re-exporting) or a `public/` file could answer the path, `pageless` under file pages
 *   when the module whose file names the path exports neither, nor a default (it is no page, and
 *   the note names it; its statements are read only for a link it matches), else `unserved`.
 *
 * A template link's start whose query or hash began names one path, answered as above. Any other
 * start is `served` when a page's pattern (`routePagePatternsV1`) matches some path with that
 * start, the substitution counting as possibly empty; `uncertain` without a table, with any gap in
 * it, or when a reserved host path, an HTTP entry or a `public/` file may extend the start;
 * `pageless` when only route directory modules that are no page may; else `unserved`. Only a template link pays for this: the rest are answered as before.
 *
 * The table is the source facts' (`sourceRouteTableV1`): the route facts the router compiles, or under file
 * pages the snapshot's page structure with each page's `route` configuration. Without a Router (no
 * `createRouter` or `@solidjs/router/fs` import, no file pages) the entry renders under a
 * generated root, whose table is `/` alone.
 *
 * Reported: each link of a module the save added or changed that is `unserved` or `pageless` at the
 * saved revision; and, only when something the answer depends on changed (route rows, Router presence
 * and configuration, the route directory's paths, `public/` files, or a route directory module an
 * answer read, `consulted`), each link of an unchanged module that was `served` at the basis and is
 * `unserved` now, or is `pageless` now and was not for the same module at the basis or names a
 * module the save changed. A link already dead at the basis in
 * a module the save did not change is not reported again. Notes are sorted by file, line and
 * column, at most `UNSERVED_LINK_NOTE_LIMIT`, each with the count of all of them.
 *
 * The basis is the last saved revision, held, or a snapshot the caller already read. Without
 * either, or when reading the basis fails, a module counts as changed when its text differs from
 * the last saved revision's, and only changed modules are reported; with no saved revision held
 * there is no note. The check never reads a snapshot itself.
 */
import { RESERVED_HOST_PATHS_V1, reservedHostPathV1 } from "@karst/app-host/reserved-host-paths";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import {
  sourceImportsV1,
  sourceRouteTableV1,
  type SourceRouteFactV1,
} from "@karst/authoring-surface/source-facts";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { workCount } from "@karst/crypto/work";
import {
  bindingPathV1,
  declarationLocalNames,
  isCanonicalProjectModulePath,
  moduleStatements,
  moduleBindingsV1,
  nodeAtPath,
  scopeChainAtV1,
  walkBindingsV1,
  type BindingV1,
  type NormNode,
} from "@karst/nf-core";
import {
  ArrayLit,
  Attr,
  Call,
  ChainCall,
  Element,
  Ident,
  ImportDecl,
  MethodProp,
  ObjectLit,
  OptionalChain,
  Prop,
  SpreadAttr,
  StrLit,
  TemplateLit,
  VarDecl,
} from "@karst/nf-core/nodes";
import {
  authenticatedAuthoredSourceTextOf,
  nfOccurrenceV1,
  peelOccurrenceV1,
  routePathFromFileV1,
  type NormFile,
} from "@karst/nf-transform";
import { canonicalJson } from "./atomic-store.js";
import {
  matchRoutePageV1,
  routeMatchTableV1,
  routePagePatternsV1,
  type RoutePageTableV1,
} from "@karst/authoring-surface/route-pages";
import type { SourceTargetSnapshotV1 } from "./source-target-authoring.js";

/** At most this many notes ride one result; each states the total. */
export const UNSERVED_LINK_NOTE_LIMIT = 8;

/** `pageless`: the page that matches is the file page `pageless`, whose module renders nothing. */
type Answer = "served" | "unserved" | "uncertain" | { readonly pageless: string };

/** HTTP entry export names of a route module (client-delivery's file routes). */
const HTTP_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);
const PAGELESS = new WeakMap<NormNode, boolean>();

/**
 * Whether a module renders nothing as a file page: no default export, and no HTTP entry export or
 * re-export that could answer the path instead. Read once per module, only for a matched link.
 */
function pagelessModule(module: NormNode): boolean {
  let known = PAGELESS.get(module);
  if (known === undefined) {
    known = !moduleStatements(module).some(
      (statement) =>
        statement.defaultExport === true ||
        (statement.exported === true &&
          (ImportDecl.is(statement) ||
            declarationLocalNames(statement).some((name) => HTTP_METHODS.has(name)))),
    );
    PAGELESS.set(module, known);
  }
  return known;
}

/**
 * A literal link: its form, value and one-based line and UTF-16 column. `prefix`: the value is a
 * template literal's text before its first substitution, so the link is any path it starts.
 */
export interface LinkV1 {
  readonly element: "a" | "AppNav" | "navigate";
  readonly href: string;
  readonly prefix?: true;
  readonly line: number;
  readonly column: number;
}

/** One module of a revision; a later revision keeps the object while the text is unchanged. */
interface Module {
  readonly path: string;
  readonly source: string;
  readonly file: NormFile;
}

interface Revision {
  readonly byPath: ReadonlyMap<string, Module>;
  /** The answer for a link; undefined for one that is not a root-relative path. */
  readonly answer: (link: LinkV1) => Answer | undefined;
  /**
   * Whether a page serves `/` itself: as `answer("/")`, except that only `public/index.html`
   * makes it uncertain, not any public file (every one lies below `/`).
   */
  readonly home: () => Answer;
  /** Everything an answer depends on besides the path. */
  readonly key: string;
  /**
   * The route directory modules an answer read for a page or an HTTP entry (`entryAnswer`), at this
   * revision or one before it: a change to one can change an answer `key` does not hold.
   */
  readonly consulted: ReadonlySet<string>;
  /** No Router: the entry renders under a generated root. */
  readonly generatedRoot: boolean;
  /** The Router table's match table, and every row and gap field it reads; none without one. */
  readonly routes?: { readonly table: RoutePageTableV1; readonly rows: string };
}

const ZERO = `b3:${"0".repeat(64)}` as const;
const BASE = "http://karst.invalid";
const ROUTER = "@solidjs/router";
const ROUTER_FS = "@solidjs/router/fs";
/** Router configuration keys that change the path a page is matched at, or how. */
const ROUTER_PATH_KEYS: ReadonlySet<string> = new Set(["base", "transformUrl", "history"]);

type Ref = NonNullable<SourceRouteFactV1["parent"]>;
/** A route address as matching reads it: module and occurrence (`fullPath` is not read). */
const ref = (path: string, occurrence: readonly number[]): Ref =>
  Object.freeze({ kind: "route" as const, path, fullPath: "", occurrence, sourceHash: ZERO });
const coverage = (path: string) =>
  Object.freeze({ path, contentHash: ZERO, startByte: 0, endByte: 0 });

/** A route row as matching reads it: address and path. */
const routeRow = (address: Ref, routePath: string) =>
  Object.freeze({
    address,
    routePath,
    componentName: null,
    source: "",
    coverage: coverage(address.path),
    at: Object.freeze({ path: address.path, occurrence: Object.freeze([]) }),
  }) satisfies SourceRouteFactV1;

/** The generated root's table: the one route `/`. */
const GENERATED_ROOT_TABLE = routeMatchTableV1([routeRow(ref("", [0]), "/")], []);

/** The path part of a root-relative link value; undefined for any other value. */
function pathOf(href: string): string | undefined {
  // `//host` and `/\host` leave the origin; anything not starting with `/` is relative or has a scheme.
  if (!href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\")) return undefined;
  try {
    const url = new URL(href, BASE);
    return url.origin === BASE ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

const decoded = (path: string): string => {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

/** A path segment as matching compares it: percent-decoded, in lower case. */
const segmentForm = (segment: string): string => {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
};

interface PathStart {
  /** The whole segments of the start, as matching compares them. */
  readonly whole: readonly string[];
  /** The segment the start begins and the substitution may continue (`""` after a `/`). */
  readonly begun: string;
}

/**
 * A template link's path start: `/a/b/c` has the whole segments `a` and `b` and begins `c`.
 * Undefined, so never reported, for a start the URL parser could rewrite before matching: one
 * that is not root-relative, or holds a backslash, a tab or line break, a dot segment (`%2e`
 * included) or an escape that does not decode (one the substitution may complete).
 */
function pathStartOf(href: string): PathStart | undefined {
  if (!href.startsWith("/") || href.startsWith("//") || /[\\\t\n\r]/u.test(href)) return undefined;
  const segments: string[] = [];
  for (const segment of href.slice(1).split("/")) {
    let form: string;
    try {
      form = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    if (form === "." || form === "..") return undefined;
    segments.push(form.toLowerCase());
  }
  const begun = segments.pop()!;
  return { whole: segments, begun };
}

/**
 * Whether the link names one path: a string literal, or a template literal whose query or hash
 * began before its first substitution.
 */
const staticPath = (link: LinkV1): boolean => link.prefix !== true || /[?#]/u.test(link.href);

/**
 * Whether a page pattern (`routePagePatternsV1`) matches some path with this start. The
 * substitution may be empty, so a page at the whole segments themselves counts.
 */
function patternAdmits(pattern: string, start: PathStart): boolean {
  const [head, splat] = pattern.split("/*", 2) as [string, string | undefined];
  const segments = head.split("/").filter(Boolean);
  for (const [index, segment] of start.whole.entries()) {
    if (index >= segments.length) return splat !== undefined;
    const written = segments[index]!;
    if (!written.startsWith(":") && segmentForm(written) !== segment) return false;
  }
  if (segments.length === start.whole.length) return start.begun === "" || splat !== undefined;
  const next = segments[start.whole.length]!;
  return next.startsWith(":") || segmentForm(next).startsWith(start.begun);
}

/**
 * Whether a page pattern matches the whole path `start` spells (its segments, then `begun`): a
 * `:param` takes one segment and a splat the rest, none included.
 */
function patternMatches(pattern: string, start: PathStart): boolean {
  const path = start.begun === "" ? start.whole : [...start.whole, start.begun];
  const [head, splat] = pattern.split("/*", 2) as [string, string | undefined];
  const segments = head.split("/").filter(Boolean);
  if (splat === undefined ? path.length !== segments.length : path.length < segments.length)
    return false;
  return segments.every(
    (written, index) => written.startsWith(":") || segmentForm(written) === path[index],
  );
}

/** What `binding` imports from package `from`: its imported name (`"*"`: the namespace). */
const importOf = (binding: BindingV1 | undefined, from: string): string | undefined =>
  binding?.import?.target.kind === "package" && binding.import.target.target === from
    ? binding.import.imported
    : undefined;

/** The name a call's callee reads, when it is a plain identifier. */
function calleeName(node: NormNode | undefined): string | undefined {
  if (node === undefined || !Call.is(node)) return undefined;
  const callee: NormNode = Call.callee(node);
  return Ident.is(callee) ? Ident.name(callee) : undefined;
}

/** A call `name(…)` or `name?.(…)` with an argument: the name and the first argument's occurrence. */
function directCall(node: NormNode, path: readonly number[]) {
  if (Call.is(node)) {
    const name = calleeName(node);
    return name === undefined || Call.argCount(node) === 0
      ? undefined
      : { name, argument: [...path, Call.argSlot(node, 0)] };
  }
  if (!OptionalChain.is(node) || OptionalChain.segmentCount(node) !== 1) return undefined;
  const base: NormNode = OptionalChain.base(node);
  const call: NormNode = OptionalChain.segment(node, 0);
  return Ident.is(base) && ChainCall.is(call) && ChainCall.argCount(call) > 0
    ? {
        name: Ident.name(base),
        argument: [...path, OptionalChain.segmentSlot(node, 0), ChainCall.argSlot(call, 0)],
      }
    : undefined;
}

const LINKS = new WeakMap<NormFile, readonly LinkV1[]>();

/** The literal links of a normalized module, in source order; read once per file. */
export function moduleLinksV1(file: NormFile): readonly LinkV1[] {
  const known = LINKS.get(file);
  if (known !== undefined) return known;
  workCount("project-service.unserved-links.links-read");
  const source = authenticatedAuthoredSourceTextOf(file) ?? "";
  const links: LinkV1[] = [];
  if (source.includes("href") || source.includes("useNavigate")) {
    const module = file.nf;
    /**
     * A string literal at `at` (through `as` and `!`), or a template literal's text before its
     * first substitution (`prefix`), at its span.
     */
    const add = (element: LinkV1["element"], at: readonly number[]) => {
      const path = peelOccurrenceV1(module, at);
      const value = nodeAtPath(module, path);
      if (value === undefined) return;
      // A template without a substitution normalizes to a string literal: a `TemplateLit` has one.
      const prefix = TemplateLit.is(value);
      if (!prefix && !StrLit.is(value)) return;
      const href = prefix ? TemplateLit.quasi(value, 0) : StrLit.value(value);
      // A template that starts with a substitution has no text to read.
      if (prefix && href === "") return;
      const offset = nfOccurrenceV1(file, path, value)?.span?.start;
      if (offset === undefined) throw new TypeError(`${file.path}: a link has no source position`);
      const breaks = [...source.slice(0, offset).matchAll(/\r\n?|[\n\u2028\u2029]/gu)];
      const start = breaks.length === 0 ? 0 : breaks.at(-1)!.index + breaks.at(-1)![0].length;
      links.push(
        Object.freeze({
          element,
          href,
          ...(prefix ? { prefix: true as const } : {}),
          line: breaks.length + 1,
          column: offset - start + 1,
        }),
      );
    };
    /** The index of the last entry named `name`, unless a spread (any other entry) follows it. */
    const last = (entries: readonly NormNode[], name: string): number => {
      let found = -1;
      entries.forEach((entry, index) => {
        if (Attr.is(entry) ? Attr.name(entry) === name : Prop.is(entry) && Prop.key(entry) === name)
          found = index;
        else if (
          SpreadAttr.is(entry) ||
          !(Attr.is(entry) || Prop.is(entry) || MethodProp.is(entry))
        )
          found = -1;
      });
      return found;
    };
    walkBindingsV1(module as never, (visited, path, chain) => {
      const node = visited as NormNode;
      if (Element.is(node)) {
        const tag = Element.tag(node);
        const attr = (index: number) => [...path, ...Element.attrPath(node, index)];
        const appNav = tag !== "a" && importOf(chain.lookup(tag), "karst/catalog") === "AppNav";
        const index =
          tag === "a" || appNav ? last(Element.attrs(node), tag === "a" ? "href" : "items") : -1;
        if (index === -1) return;
        if (!appNav) return add("a", [...attr(index), Attr.slots.value]);
        const array = peelOccurrenceV1(module, [...attr(index), Attr.slots.value]);
        const list = nodeAtPath(module, array);
        if (list === undefined || !ArrayLit.is(list)) return;
        ArrayLit.elements(list).forEach((item: NormNode, at) => {
          const href = ObjectLit.is(item) ? last(ObjectLit.properties(item), "href") : -1;
          if (href !== -1) add("AppNav", [...array, at, href, Prop.slots.value]);
        });
      } else {
        const called = directCall(node, path);
        const binding = called === undefined ? undefined : chain.lookup(called.name);
        if (binding?.kind !== "const") return;
        // `const name = useNavigate()`, with the `useNavigate` its declaration's scope reads.
        const declaration = bindingPathV1(binding).slice(0, -1);
        if (!VarDecl.is(nodeAtPath(module, declaration) ?? node)) return;
        const init = peelOccurrenceV1(module, [...declaration, VarDecl.slots.init]);
        const navigate = calleeName(nodeAtPath(module, init));
        if (
          navigate !== undefined &&
          importOf(scopeChainAtV1(module as never, init).lookup(navigate), ROUTER) === "useNavigate"
        )
          add("navigate", called!.argument);
      }
    });
    links.sort((a, b) => a.line - b.line || a.column - b.column);
  }
  const frozen = Object.freeze(links);
  LINKS.set(file, frozen);
  return frozen;
}

/** Whether a module imports a Router, and whether its configuration may change matching. */
interface RouterUse {
  readonly router: boolean;
  readonly configured: boolean;
}
const ROUTER_USE = new WeakMap<NormNode, RouterUse | null>();

/** Null for a module that imports neither Router package. */
function routerUseOf(file: NormFile): RouterUse | null {
  const module = file.nf;
  const known = ROUTER_USE.get(module);
  if (known !== undefined) return known;
  if (
    !sourceImportsV1(file).some(
      ({ target }) =>
        target.kind === "package" && (target.target === ROUTER || target.target === ROUTER_FS),
    )
  ) {
    ROUTER_USE.set(module, null);
    return null;
  }
  const imported = [...moduleBindingsV1(module as never).values()].flatMap((binding) => {
    const name = importOf(binding, ROUTER) ?? importOf(binding, ROUTER_FS);
    return name === undefined ? [] : [{ binding, name, fs: importOf(binding, ROUTER_FS) === name }];
  });
  const creators = imported.filter((row) => !row.fs && row.name === "createRouter");
  let configured = imported.some((row) => row.name === "*");
  if (!configured && creators.length > 0)
    walkBindingsV1(module as never, (visited, path, chain) => {
      const node = visited as NormNode;
      if (!Ident.is(node)) return false;
      const binding = chain.lookup(Ident.name(node));
      if (!creators.some((row) => row.binding === binding)) return false;
      const call = nodeAtPath(module, path.slice(0, -1));
      const options =
        call !== undefined &&
        Call.is(call) &&
        path.at(-1) === Call.slots.callee &&
        Call.argCount(call) > 0
          ? nodeAtPath(
              module,
              peelOccurrenceV1(module, [...path.slice(0, -1), Call.argSlot(call, 0)]),
            )
          : undefined;
      configured =
        options === undefined ||
        !ObjectLit.is(options) ||
        ObjectLit.properties(options).some((property: NormNode) => {
          const key = Prop.is(property)
            ? Prop.key(property)
            : MethodProp.is(property)
              ? MethodProp.key(property)
              : undefined;
          return key !== undefined && ROUTER_PATH_KEYS.has(key);
        });
      return configured;
    });
  const found = Object.freeze({
    router: imported.some((row) => row.fs || row.name === "*" || row.name === "createRouter"),
    configured,
  });
  ROUTER_USE.set(module, found);
  return found;
}

/**
 * A project module's route table input, by its NormFile; null for a program's module (programs
 * are separate applications: their modules neither link nor route the project). Matching reads
 * addresses, paths, parents and filters, never a row's source or coverage.
 */
const ROUTING_INPUT = new WeakMap<
  NormFile,
  { path: string; file: NormFile; source: ""; contentHash: typeof ZERO } | null
>();

function routingInputOf(file: NormFile) {
  let known = ROUTING_INPUT.get(file);
  if (known === undefined)
    ROUTING_INPUT.set(
      file,
      (known =
        isCanonicalProjectModulePath(file.path) && !file.path.startsWith("karst-programs/")
          ? Object.freeze({ path: file.path, file, source: "" as const, contentHash: ZERO })
          : null),
    );
  return known;
}

/**
 * The revision's answers. `held`: earlier revisions, whose match table it reuses when its Router
 * table's rows and gaps read the same (`table-reused`).
 */
function revisionOf(
  snapshot: SourceTargetSnapshotV1,
  previous: ReadonlyMap<string, Module> | undefined,
  held: readonly (Revision | undefined)[] = [],
): Revision {
  const inputs = snapshot.norm.files.flatMap((file) => routingInputOf(file) ?? []);
  const files = inputs.map((input) => input.file);
  // A kept module keeps its links; routing reads the revision's own files, whose imports resolve
  // against this revision's paths.
  const modules = files.map((file): Module => {
    const source = authenticatedAuthoredSourceTextOf(file);
    if (source === null) throw new TypeError(`${file.path} has no authored source`);
    const prior = previous?.get(file.path);
    return prior?.source === source ? prior : Object.freeze({ path: file.path, source, file });
  });
  const byPath = new Map(modules.map((module) => [module.path, module]));
  const routing = (snapshot.execution ?? snapshot.previewExecution)?.admissionConfiguration.routing;
  const routers = files.flatMap((file) => routerUseOf(file) ?? []);
  const generatedRoot = snapshot.filePages === undefined && !routers.some((use) => use.router);
  const configured = routers.some((use) => use.configured);
  let table: RoutePageTableV1 | undefined;
  let routes: Revision["routes"];
  if (!configured && generatedRoot) table = GENERATED_ROOT_TABLE;
  else if (!configured) {
    // The revision's own files, not a kept module's earlier NF.
    const read = sourceRouteTableV1(inputs, snapshot.filePages, false);
    // A Router whose table reads as empty routes from something not read.
    if (read.routes.length + read.gaps.length > 0) {
      const refOf = (at: Ref | null | undefined) => (at == null ? null : [at.path, at.occurrence]);
      // Matching reads only these fields of the rows and gaps (`routeMatchTableV1`).
      const rows = JSON.stringify([
        read.routes.map((row) => [
          row.address.path,
          row.address.occurrence,
          row.routePath,
          refOf(row.parent),
          row.matchFilters === true,
        ]),
        read.gaps.map((gap) => [gap.reason, gap.table, refOf(gap.parent)]),
      ]);
      const reused = held.find((revision) => revision?.routes?.rows === rows)?.routes;
      if (reused !== undefined) workCount("project-service.unserved-links.table-reused");
      table = reused?.table ?? routeMatchTableV1(read.routes, read.gaps);
      routes = { table, rows };
    }
  }
  // Every module under the route directory may hold an HTTP entry at its file's path.
  const directory = routing?.directory;
  const entries = modules.flatMap((module) => {
    if (directory === undefined || !module.path.startsWith(`${directory}/`)) return [];
    const file = module.path.slice(directory.length).replace(/\.tsx?$/u, "");
    const pattern = routePathFromFileV1(file)
      .replace(/\([^)/]+\)/gu, "")
      .replace(/\/+/gu, "/");
    return [routeRow(ref(module.path, [0]), pattern || "/")];
  });
  const entryTable = routeMatchTableV1(entries, []);
  const publicPaths = (snapshot.publicPaths ?? [])
    .filter((path) => path.startsWith("public/"))
    .map((path) => `/${path.slice("public/".length)}`)
    .sort();
  /** A public file at the path, or below it as a directory. */
  const publicFile = (path: string): boolean => {
    const forms = new Set([path, decoded(path)].map((form) => form.replace(/\/+$/u, "") || "/"));
    return publicPaths.some((file) =>
      [...forms].some((form) => file === form || file.startsWith(form === "/" ? "/" : `${form}/`)),
    );
  };
  // Kept from the revision before, whose answers this one may not read again.
  const consulted = new Set(held.find((revision) => revision !== undefined)?.consulted);
  /**
   * The answer of a path or start the route directory module `path` matches: `uncertain` while it
   * may hold an HTTP entry; else, under file pages, `pageless` (the file is no page: it has no
   * default export), and undefined, so routes do not decide it, under a Router table.
   */
  const entryAnswer = (path: string): Answer | undefined => {
    consulted.add(path);
    const module = byPath.get(path)?.file.nf;
    if (module === undefined || !pagelessModule(module)) return "uncertain";
    return snapshot.filePages === undefined ? undefined : { pageless: path };
  };
  /** The answer from routes alone: undefined when no route decides it. */
  const routedAnswer = (path: string): Answer | undefined => {
    const trimmed = path.replace(/\/+$/u, "") || "/";
    if (
      reservedHostPathV1(path, "page") !== undefined ||
      reservedHostPathV1(trimmed, "page") !== undefined ||
      table === undefined
    )
      return "uncertain";
    const match = matchRoutePageV1(table, path);
    if (match.kind === "matched") return "served";
    if (match.kind === "incomplete") return "uncertain";
    const entry = matchRoutePageV1(entryTable, path);
    if (entry.kind !== "matched") return entry.kind === "incomplete" ? "uncertain" : undefined;
    const answer = entryAnswer(entry.page.route.path);
    if (typeof answer !== "object") return answer;
    // Another module whose pattern matches the path (`[...all].ts`) may hold its HTTP entry.
    const start = pathStartOf(path);
    return start === undefined ||
      routePagePatternsV1(entryTable).some(
        ({ pattern, page }) =>
          page.route.path !== entry.page.route.path &&
          patternMatches(pattern, start) &&
          entryAnswer(page.route.path) === "uncertain",
      )
      ? "uncertain"
      : answer;
  };
  const answerOf = (href: string): Answer | undefined => {
    const path = pathOf(href);
    if (path === undefined) return undefined;
    const routed = routedAnswer(path);
    if (routed !== undefined && typeof routed !== "object") return routed;
    return publicFile(path) ? "uncertain" : (routed ?? "unserved");
  };
  /**
   * A template link's answer, by its path start: `served` when a page's pattern matches some path
   * with that start; `uncertain` when no table is read or it has gaps, or a reserved host path, an
   * HTTP entry or a `public/` file may extend the start; else `unserved`.
   */
  const startAnswerOf = (href: string): Answer | undefined => {
    const start = pathStartOf(href);
    if (start === undefined) return undefined;
    const reserved = RESERVED_HOST_PATHS_V1.some(
      (row) =>
        row.scope === "all" &&
        (row.path.startsWith(href) || href === row.path || href.startsWith(`${row.path}/`)),
    );
    if (reserved || table === undefined || table.gaps.length > 0) return "uncertain";
    if (routePagePatternsV1(table).some(({ pattern }) => patternAdmits(pattern, start)))
      return "served";
    const forms = [href, decoded(href)];
    if (publicPaths.some((file) => forms.some((form) => file.startsWith(form)))) return "uncertain";
    const entries = routePagePatternsV1(entryTable).flatMap(({ pattern, page }) =>
      patternAdmits(pattern, start) ? [entryAnswer(page.route.path)] : [],
    );
    return entries.find((answer) => answer === "uncertain") ?? entries[0] ?? "unserved";
  };
  let home: Answer | undefined;
  /** Each link's answer at this revision; a value repeated across modules is matched once. */
  const answers = new Map<string, Answer | undefined>();
  const startAnswers = new Map<string, Answer | undefined>();
  return {
    byPath,
    answer: (link) => {
      const [held, read] = staticPath(link) ? [answers, answerOf] : [startAnswers, startAnswerOf];
      if (!held.has(link.href)) held.set(link.href, read(link.href));
      return held.get(link.href);
    },
    home: () =>
      (home ??=
        routedAnswer("/") ?? (publicPaths.includes("/index.html") ? "uncertain" : "unserved")),
    key: JSON.stringify([
      generatedRoot,
      configured,
      routes?.rows ?? null,
      entries.map((entry) => entry.routePath).sort(),
      publicPaths,
    ]),
    consulted,
    generatedRoot,
    ...(routes === undefined ? {} : { routes }),
  };
}

interface Found {
  readonly path: string;
  readonly link: LinkV1;
  /** The file page the link opens, which renders nothing. */
  readonly pageless?: string;
}

function note(
  found: Found,
  count: number,
  generatedRoot: boolean,
  filePages: boolean,
): GateDiagnostic {
  const { path, link, pageless } = found;
  const started = !staticPath(link);
  const target = started ? link.href : pathOf(link.href)!;
  const element =
    link.element === "navigate"
      ? "navigate()"
      : link.element === "AppNav"
        ? "an AppNav item"
        : `<${link.element} href>`;
  if (pageless !== undefined)
    return Object.freeze({
      code: "KST_LINK_PATH_UNROUTED",
      fault: "user" as const,
      message:
        `${started ? `A path that starts with ${target}` : `The path ${target}`}, linked by ${element} at ` +
        `${path}:${link.line}:${link.column}, matches only ${pageless}, which has no default export, so the path shows the not-found page. ` +
        `The save stands; add a default export to ${pageless}: export its page component as default, or add \`export default function Page() { return <main>...</main>; }\`. ` +
        `Check: the result of the save that edits ${pageless} has no KST_LINK_PATH_UNROUTED note naming that file.`,
      file: path,
      line: link.line,
      col: link.column,
      repair: Object.freeze({
        id: "serve-or-change-link",
        params: Object.freeze({
          href: link.href,
          path: target,
          element: link.element,
          count,
          pageless,
          ...(started ? { prefix: true } : {}),
        }),
      }),
    });
  const repair = filePages
    ? "add a page file for it under the route directory"
    : "create the route (application_write route.create)";
  return Object.freeze({
    code: "KST_LINK_PATH_UNROUTED",
    fault: "user" as const,
    message:
      (started
        ? `No route serves a path that starts with ${target}, linked by ${element} at `
        : `No route serves this path: ${target}, linked by ${element} at `) +
      `${path}:${link.line}:${link.column}. ` +
      (generatedRoot
        ? "The app has no router, so its entry renders on every path, this one included. "
        : "") +
      `The save stands; ${repair}, or change the link.`,
    file: path,
    line: link.line,
    col: link.column,
    repair: Object.freeze({
      id: "serve-or-change-link",
      params: Object.freeze({
        href: link.href,
        path: target,
        element: link.element,
        count,
        ...(started ? { prefix: true } : {}),
        ...(generatedRoot ? { generatedRoot: true } : {}),
      }),
    }),
  });
}

export interface UnservedLinksV1 {
  /**
   * The KST_LINK_PATH_UNROUTED notes for a save from `basis` to `saved`, and whether the save took
   * `/` from a page that serves it to none (`homeRemoved`, KST_HOME_PAGE_REMOVED), a `/` file with
   * no default export (`pageless`) included: false when the basis is unknown or either answer is
   * uncertain. `read` is the basis snapshot when the caller
   * holds one. Modules whose text an earlier call already held keep what was read from them.
   */
  check(
    basis: SourceTargetBasisV1,
    read: SourceTargetSnapshotV1 | undefined,
    saved: SourceTargetSnapshotV1,
  ): { readonly notes: readonly GateDiagnostic[]; readonly homeRemoved: boolean };
}

const byPosition = (left: Found, right: Found): number =>
  (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) ||
  left.link.line - right.link.line ||
  left.link.column - right.link.column;

/** The save-time link check of one project target, holding its last saved revision. */
export function createUnservedLinksV1(): UnservedLinksV1 {
  /** The last saved revision, by its basis: the next save's basis when nothing landed between. */
  let last: { readonly basis: string; readonly revision: Revision } | undefined;
  const check: UnservedLinksV1["check"] = (
    basis: SourceTargetBasisV1,
    read: SourceTargetSnapshotV1 | undefined,
    saved: SourceTargetSnapshotV1,
  ) => {
    const key = canonicalJson(basis);
    let before: Revision | undefined;
    try {
      before =
        last?.basis === key
          ? last.revision
          : read === undefined
            ? undefined
            : revisionOf(read, last?.revision.byPath, [last?.revision]);
    } catch {
      workCount("project-service.unserved-links.basis-failed");
    }
    if (before === undefined) workCount("project-service.unserved-links.basis-unknown");
    const reference = before?.byPath ?? last?.revision.byPath;
    const after = revisionOf(saved, reference, [before, last?.revision]);
    last = { basis: canonicalJson(saved.basis), revision: after };
    const home = after.home();
    const homeRemoved =
      before !== undefined &&
      before.home() === "served" &&
      (home === "unserved" || typeof home === "object");
    if (reference === undefined) return { notes: Object.freeze([]), homeRemoved };
    /** Whether the save changed the module at `path`. */
    const touched = (path: string) => reference.get(path) !== after.byPath.get(path);
    const depends =
      before !== undefined && (before.key !== after.key || [...before.consulted].some(touched));
    const found: Found[] = [];
    for (const module of after.byPath.values()) {
      const changed = reference.get(module.path) !== module;
      if (!changed && !depends) continue;
      for (const link of moduleLinksV1(module.file)) {
        const answer = after.answer(link);
        if (typeof answer === "object") {
          const prior = changed ? undefined : before!.answer(link);
          // Reported again when the save changed the module and it is still no page.
          if (
            typeof prior !== "object" ||
            prior.pageless !== answer.pageless ||
            touched(answer.pageless)
          )
            found.push({ path: module.path, link, pageless: answer.pageless });
          continue;
        }
        if (answer !== "unserved") continue;
        if (changed || before!.answer(link) === "served") found.push({ path: module.path, link });
      }
    }
    const filePages =
      (saved.execution ?? saved.previewExecution)?.admissionConfiguration.routing?.pages ===
      "files";
    return {
      notes: Object.freeze(
        found
          .sort(byPosition)
          .slice(0, UNSERVED_LINK_NOTE_LIMIT)
          .map((row) => note(row, found.length, after.generatedRoot, filePages)),
      ),
      homeRemoved,
    };
  };
  return Object.freeze({ check });
}
