/**
 * Seeded generator and runner for the NF operation round-trip property test
 * (`nf-operation-roundtrip.test.ts`; design `nf-operations-without-renormalization.md` §7).
 *
 * A case is one to three chained batches over a committed fixture. Each batch holds one to six
 * steps; a step is one operation, or a few that only make sense together (a `module.create` with a
 * declaration in it, the removal of a module's every declaration and the module). Targets come
 * from the current NF (node handles with occurrence, module declarations, component statements,
 * components, functions, arrays, collections, modules); operands from per-position corpora holding
 * the edge alphabets. A batch applies through `applyNfOperationsV1`; an applied batch is compared
 * with cold normalization of its written texts (`nfOutcomeParityV1`), and the next batch of the case
 * starts from its outcome. A mismatching batch is shrunk by dropping steps while the same field
 * still differs.
 *
 * No Vitest import: `tsx` runs the opt-in sweep through `runRoundTrip` outside Vitest, where the
 * TypeScript-walking normalizer is not slowed by Vitest's module proxy.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  declarationLocalNames,
  EXPR_KINDS,
  splitCatalogRecordsFileV1,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
  type NormNode,
} from "@karst/nf-core";

import {
  applyNfOperationsV1,
  isKeptNfOutcomeV1,
  isNfRefactorOperationV1,
  nfOutcomeParityV1,
  nfOutcomeWrittenSourcesV1 as outcomeSources,
  type NfCollectionFieldV1,
  type NfComponentRefV1,
  type NfJsxPlacementV1,
  type NfNodeHandleV1,
  type NfOperationsInputV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
  type NfParityMismatchV1,
  type NfPlacementV1,
} from "../../src/nf-operations";
import {
  checkKeptProjectNfV1,
  normalizeProjectModulesSync,
  type NormFile,
  type ProjectSource,
} from "../../src/project";
import { assemblyRecordFixture } from "./assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./catalog-records";

type AppliedOutcome = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;
type ColdOptions = Parameters<typeof normalizeProjectModulesSync>[1];

/**
 * The gate's verdict on an outcome whose NF it keeps (`isKeptNfOutcomeV1`): `kept` when
 * `checkKeptProjectNfV1` admits the candidate, else its refusal code. Undefined for an outcome the
 * gate normalizes again.
 */
export function keptVerdict(
  outcome: AppliedOutcome,
  written: ProjectSource,
  options: ColdOptions,
):
  | { readonly kind: "kept" }
  | { readonly kind: "gate-refused"; readonly code: string }
  | undefined {
  if (!isKeptNfOutcomeV1(outcome)) return undefined;
  const files = new Set(outcome.files.map((file) => file.path));
  try {
    checkKeptProjectNfV1(outcome.files, options, {
      changedPaths: new Set(outcome.changed.map((row) => row.path)),
      sources: written.filter((file) => files.has(file.path)),
    });
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code !== "string") throw error;
    return { kind: "gate-refused", code };
  }
  return { kind: "kept" };
}

// ---------------------------------------------------------------------------------------------
// PRNG

/** mulberry32: a 32-bit seeded PRNG. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Random {
  constructor(readonly next: () => number) {}
  int(bound: number): number {
    return Math.floor(this.next() * bound);
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
  pick<T>(items: readonly T[]): T | undefined {
    return items.length === 0 ? undefined : items[this.int(items.length)];
  }
}

// ---------------------------------------------------------------------------------------------
// Fixtures

export interface RoundTripFixture {
  readonly name: string;
  readonly sources: ProjectSource;
  readonly files: readonly NormFile[];
  readonly cold: ColdOptions;
  readonly input: Omit<NfOperationsInputV1, "files" | "operations">;
  /** The directory new modules go in. */
  readonly moduleDir: string;
}

const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures");

function readTree(root: string, dir = root): ProjectSource {
  return readdirSync(dir)
    .sort()
    .flatMap((name): ProjectSource => {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) return readTree(root, full);
      if (!/\.tsx?$/u.test(name)) return [];
      return [{ path: relative(root, full), source: readFileSync(full, "utf8") }];
    });
}

/** The heavy page's `karst/catalog` imports; the host's membership holds at least these. */
const HEAVY_CATALOG_MEMBERS = new Set(
  (
    "AppNav Button ConfirmedAction DataTable DetailList Dialog DialogContent DialogTitle " +
    "RecordCards RecordForm RecordFormActions RecordFormBack RecordFormBody RecordFormDialog " +
    "RecordFormButton RecordFormSubmit RecordValue Sheet SheetContent SheetTitle recordHref " +
    "listHref readableLabel"
  ).split(" "),
);

/** Every type request answers `unknown`: extraction's prop types do not enter normalization's checks. */
const UNKNOWN_TYPES: NfOperationsInputV1["typeOf"] = () => ({
  kind: "type",
  text: "unknown",
  imports: [],
});

function fixture(
  name: string,
  root: string,
  entryPath: string | null,
  moduleDir: string,
  catalogRecords: CatalogRecordResolverV1,
  catalogMembership?: ReadonlySet<string>,
): RoundTripFixture {
  const sources = readTree(root);
  const cold: ColdOptions = {
    catalogRecords,
    admitsVehicleSpecifier: () => true,
    ...(catalogMembership === undefined
      ? {}
      : { authorImportableMembership: new Map([["karst/catalog", catalogMembership]]) }),
  };
  return {
    name,
    sources,
    files: normalizeProjectModulesSync(sources, cold).files,
    cold,
    input: {
      catalogRecords,
      ...(catalogMembership === undefined ? {} : { catalogMembership }),
      entryPath,
      typeOf: UNKNOWN_TYPES,
    },
    moduleDir,
  };
}

/** The committed fixtures, by name. Normalized once per process. */
export function roundTripFixtures(): readonly RoundTripFixture[] {
  const heavyRoot = join(FIXTURES_DIR, "catalog-heavy-page");
  // Read as a store reads it: each key must be its record's digest under the current domain.
  const split = splitCatalogRecordsFileV1(
    readFileSync(join(heavyRoot, "karst.records.json"), "utf8"),
  );
  if (!split.ok) throw new Error(`catalog-heavy-page/karst.records.json: ${split.detail}`);
  const records = new Map(
    split.rows.map((row) => [row.digest, JSON.parse(row.text) as CatalogRecordV1]),
  );
  const heavyRecords: CatalogRecordResolverV1 = (digest) =>
    records.get(digest) ?? FIXTURE_CATALOG_RECORDS(digest);
  const small = (name: string, entry: string | null) =>
    fixture(name, join(FIXTURES_DIR, "nf-roundtrip", name), entry, "app", FIXTURE_CATALOG_RECORDS);
  return [
    small("splice", "app/main.tsx"),
    small("extract", "app/main.tsx"),
    small("mixed", null),
    fixture("heavy", join(heavyRoot), "src/app.tsx", "src", heavyRecords, HEAVY_CATALOG_MEMBERS),
  ];
}

// ---------------------------------------------------------------------------------------------
// Targets

interface Site {
  readonly path: string;
  readonly node: NormNode;
  readonly occurrence: readonly number[];
  readonly parent: NormNode | undefined;
  readonly index: number;
}

const contentStart = (node: NormNode): number => (node.kind === "Element" ? 3 : 0);
const isJsx = (node: NormNode | undefined): node is NormNode =>
  node !== undefined && (node.kind === "Element" || node.kind === "Fragment");

class Targets {
  readonly sites: readonly Site[];
  constructor(readonly files: readonly NormFile[]) {
    const sites: Site[] = [];
    for (const file of files) {
      const visit = (
        node: NormNode,
        occurrence: number[],
        parent: NormNode | undefined,
        index: number,
      ): void => {
        sites.push({ path: file.path, node, occurrence, parent, index });
        node.children.forEach((child, at) => visit(child, [...occurrence, at], node, at));
      };
      visit(file.nf, [], undefined, -1);
    }
    this.sites = sites;
  }
  /** Name uses: identifiers, element tags and import bindings, project-wide. */
  private uses: Map<string, number> | undefined;
  private useCount(node: NormNode, into: Map<string, number>): void {
    const names =
      node.kind === "Ident" || node.kind === "PropRead" || node.kind === "Element"
        ? node.atoms.slice(0, 1)
        : node.kind === "ImportDecl"
          ? node.atoms.slice(2)
          : [];
    for (const name of names) into.set(name, (into.get(name) ?? 0) + 1);
    for (const child of node.children) this.useCount(child, into);
  }
  /** Whether no code outside `site` names a binding `site` declares (a heuristic). */
  unreferenced(site: Site): boolean {
    if (this.uses === undefined) {
      this.uses = new Map();
      for (const file of this.files) this.useCount(file.nf, this.uses);
    }
    const own = new Map<string, number>();
    this.useCount(site.node, own);
    const names = [...localNames(site.node), ...site.node.atoms.slice(0, 1)];
    return names.every((name) => (this.uses!.get(name) ?? 0) <= (own.get(name) ?? 0));
  }
  /** Modules no other module imports. */
  unimported(): string[] {
    const imported = new Set(
      this.where((site) => site.node.kind === "ImportDecl" && site.node.atoms[0] === "project").map(
        (site) => site.node.atoms[1]!,
      ),
    );
    return this.paths().filter((path) => !imported.has(path));
  }
  handle(site: Site): NfNodeHandleV1 {
    return { kind: "node", path: site.path, id: site.node.id, occurrence: site.occurrence };
  }
  where(pick: (site: Site) => boolean): Site[] {
    return this.sites.filter(pick);
  }
  /** JSX elements and fragments that are the content of an element or fragment. */
  jsxContent(): Site[] {
    return this.where(
      (site) => isJsx(site.node) && isJsx(site.parent) && site.index >= contentStart(site.parent),
    );
  }
  jsx(): Site[] {
    return this.where((site) => isJsx(site.node));
  }
  elements(): Site[] {
    return this.where((site) => site.node.kind === "Element");
  }
  expressions(): Site[] {
    return this.where(
      (site) =>
        EXPR_KINDS.has(site.node.kind) &&
        site.node.kind !== "Element" &&
        site.node.kind !== "Fragment" &&
        site.parent !== undefined,
    );
  }
  arrays(): Site[] {
    return this.where((site) => site.node.kind === "ArrayLit");
  }
  /** Module statements other than imports. */
  moduleDeclarations(): Site[] {
    return this.where(
      (site) =>
        site.occurrence.length === 1 &&
        site.node.kind !== "ImportDecl" &&
        site.node.kind !== "NamespaceImportDecl" &&
        site.node.kind !== "SideEffectImport" &&
        site.node.kind !== "Assembly" &&
        site.node.kind !== "Instance",
    );
  }
  /** Statements of a module-scope component's body. */
  componentStatements(): Site[] {
    return this.where(
      (site) =>
        site.occurrence.length === 3 &&
        site.parent?.kind === "Block" &&
        this.at(site.path, site.occurrence.slice(0, 1))?.kind === "ComponentDecl",
    );
  }
  components(): Site[] {
    return this.where((site) => site.occurrence.length === 1 && site.node.kind === "ComponentDecl");
  }
  functions(): Site[] {
    return this.where((site) => site.occurrence.length === 1 && site.node.kind === "FuncDecl");
  }
  collections(): Site[] {
    return this.where((site) => site.node.kind === "CollectionDecl");
  }
  childrenOf(parent: Site): Site[] {
    return this.where(
      (site) =>
        site.path === parent.path &&
        site.occurrence.length === parent.occurrence.length + 1 &&
        parent.occurrence.every((step, at) => site.occurrence[at] === step),
    );
  }
  at(path: string, occurrence: readonly number[]): NormNode | undefined {
    let node: NormNode | undefined = this.files.find((file) => file.path === path)?.nf;
    for (const index of occurrence) node = node?.children[index];
    return node;
  }
  paths(): string[] {
    return this.files.map((file) => file.path);
  }
  componentRef(site: Site): NfComponentRefV1 {
    return { kind: "component", path: site.path, name: site.node.atoms[0]! };
  }
}

const DECLARATION_KINDS = new Set([
  "VarDecl",
  "FuncDecl",
  "ComponentDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "ClassDecl",
  "RouterServerQueryDecl",
  "RouterClientQueryDecl",
  "RouterServerActionDecl",
  "RouterClientActionDecl",
  "CoreActionDecl",
  "InlineServerCallableDecl",
]);
const isDeclaration = (node: NormNode): boolean => DECLARATION_KINDS.has(node.kind);

function localNames(node: NormNode): readonly string[] {
  try {
    return declarationLocalNames(node as Parameters<typeof declarationLocalNames>[0]);
  } catch {
    return [];
  }
}

/** Prop names a component's props type declares. */
function propNames(component: NormNode): string[] {
  const names: string[] = [];
  const visit = (node: NormNode): void => {
    if (node.kind === "PropertySig" && node.atoms[0] !== undefined) names.push(node.atoms[0]);
    node.children.forEach(visit);
  };
  const props = component.children[0];
  if (props !== undefined) visit(props);
  return names;
}

function parameterNames(fn: NormNode): string[] {
  const list = fn.children.find((child) => child.kind === "ParamList");
  return (list?.children ?? []).flatMap((param) =>
    param.kind === "Param" && param.atoms[0] !== undefined ? [param.atoms[0]] : [],
  );
}

function areaRecordSlugs(source: string): string[] {
  return [...source.matchAll(/@area-record \{"slug":"([a-z][a-z0-9-]*)"/gu)].map(
    (match) => match[1]!,
  );
}

// ---------------------------------------------------------------------------------------------
// Operand corpora: the edge alphabets of design §7. A corpus draws an edge item one time in four,
// so most cases stay applicable while every edge keeps reaching the executor.

interface Corpus {
  readonly common: readonly string[];
  readonly edge: readonly string[];
}

function draw(random: Random, corpus: Corpus): string {
  return random.pick(random.chance(0.25) ? corpus.edge : corpus.common)!;
}

const TEXTS: Corpus = {
  common: ["Plain", "a & b", "<tag>", "{brace}", "}", "  spaced   out  ", "é ü — “q”", "&amp;"],
  edge: [
    "line\nbreak",
    "",
    " nbsp",
    "\ud800",
    "'single' \"double\"",
    "/* not a comment */",
    "x".repeat(120),
    " ",
    "\t",
    "{",
    "a\u2028b",
  ],
};

const JSX: Corpus = {
  common: [
    "<b>new</b>",
    '<span>a &amp; b {"{"}</span>',
    "<>frag</>",
    "<>\n  <i>one</i>\n  <i>two</i>\n</>",
    '<div {...{ id: "s" }} />',
    "<input ref={undefined} />",
    '<button type="button" onClick={() => {}}>go</button>',
    "<i>  spaced   text  </i>",
    "<div><div><div><div><span>deep</span></div></div></div></div>",
    '<label for="x" class="c">L</label>',
    '<p>text {"{"} brace</p>',
    "<ul>\n  <li>1</li>\n  <li>2</li>\n</ul>",
  ],
  edge: [
    "<p>{count()}</p>",
    "<p>{/* note */}</p>",
    "<em>{currentUser()?.id}</em>",
    "<Show when={true}><b>s</b></Show>",
    "{1 + 2}",
    "<span>{props.title}</span>",
    "<span>{Storage.metadata}</span>",
    "<b>{setCount}</b>",
    "<p>{undefined}</p>",
    "<>{}</>",
  ],
};

const ATTRIBUTE_NAMES = [
  "class",
  "className",
  "id",
  "title",
  "ref",
  "onClick",
  "style",
  "data-x",
  "aria-label",
  "use:tooltip",
  "disabled",
  "each",
  "when",
];

const ATTRIBUTE_VALUES: Corpus = {
  common: [
    '"lit"',
    "1",
    "true",
    "() => {}",
    "undefined",
    "{ a: 1 }",
    "`t${1}`",
    "[1, 2]",
    '"a & b"',
    "null",
    "(event) => event.preventDefault()",
    '{ color: "red" }',
  ],
  edge: ["count()", "setCount", "() => setCount(1)", "props.title"],
};

const MODULE_STATEMENTS: Corpus = {
  common: [
    "const fresh = 1;",
    'export const shared = "s";',
    "function helperX(n: number) {\n  return n + 1;\n}",
    "export function Widget() {\n  return <b>w</b>;\n}",
    "type Fresh = { a: string };",
    "const element = <b>v</b>;",
    'export async function act() {\n  "use server";\n  return 1;\n}',
    "const list = [1, 2, 3].map((n) => n * 2);",
    "let mutable = 0;",
    "interface Shape {\n  a: number;\n}",
  ],
  edge: [
    '"use client";',
    "// lead\nconst commented = 2;",
    "const store = Storage;",
    "/** Doc. */\nexport function documented(): number {\n  return 1;\n}",
    "export { };",
  ],
};

const COMPONENT_STATEMENTS: Corpus = {
  common: [
    "const local = 1;",
    "let n = 0;",
    "const items2 = [1, 2];",
    "const label2 = () => `x${1}`;",
  ],
  edge: [
    "const [value, setValue] = createSignal(0);",
    "const title = props.title;",
    "const handler = () => setCount(2);",
    "const doubled = () => count() * 2;",
    "if (count() > 3) {\n  setCount(0);\n}",
    'console.log("x");',
    "// note\nconst noted = 3;",
  ],
};

const EXPRESSIONS: Corpus = {
  common: [
    "1",
    '"s"',
    "null",
    "undefined",
    "(() => 2)()",
    "[1]",
    "{ k: 1 }",
    "`x`",
    "true",
    '"a" + "b"',
    "-1",
    "<b>e</b>",
  ],
  edge: ["a + 1", "count()", "props.title", "x ?? 0", "setCount(1)"],
};

const ARRAY_ELEMENTS: Corpus = {
  common: ['{ href: "/x", label: "X" }', "1", '"s"', "[]", "() => 0", "null"],
  edge: ["...[]", "<i>a</i>"],
};

const COLLECTION_FIELDS: {
  readonly common: readonly NfCollectionFieldV1[];
  readonly edge: readonly NfCollectionFieldV1[];
} = {
  common: [
    { name: "phone", type: "text" },
    { name: "score", type: "number", required: true, default: 0 },
    { name: "active", type: "boolean" },
    { name: "due", type: "date" },
    { name: "kind", type: "enum", values: ["a", "b */"], colors: { a: "blue" } },
    { name: "meta", type: "json", default: { k: [1, "x"] } },
    { name: "code", type: "text", unique: true },
  ],
  edge: [
    { name: "name", type: "text" },
    { name: "bad", type: "nope" },
    { name: "needed", type: "text", required: true },
    { name: "file", type: "blob" },
    { name: "owner", type: "relationship", collection: "people" },
    { name: "client", type: "relationship", collection: "clients" },
    { name: "links", type: "join", collection: "people", on: "name" },
  ],
};

const PACKAGE_BINDINGS = [
  { packageName: "solid-js", exportName: "createMemo" },
  { packageName: "solid-js", exportName: "For" },
  { packageName: "solid-js", exportName: "Show" },
  { packageName: "solid-js", exportName: "Accessor", mode: "type" as const },
  { packageName: "karst/catalog", exportName: "Button" },
  { packageName: "karst/storage", exportName: "Storage" },
  { packageName: "karst/auth", exportName: "currentUser" },
  { packageName: "node:fs", exportName: "readFileSync" },
  { packageName: "@solidjs/router", exportName: "query" },
  { packageName: "solid-js", exportName: "createSignal", localName: "signal" },
  // Without localName the export's own name is the local, which must be one normalization binds.
  { packageName: "@solidjs/router", exportName: "Show" },
  { packageName: "pkg", exportName: "default" },
  { packageName: "pkg", exportName: "class" },
  { packageName: "pkg", exportName: "await" },
  { packageName: "pkg", exportName: "__t_x" },
];

/** Edge names for renames and import locals: reserved words, platform controls, an event prop. */
const NAMES = [
  "renamed",
  "Renamed",
  "count",
  "props",
  "class",
  "helper2",
  "x",
  "Card",
  "Show",
  "For",
  "onTap",
];

/** A new name for `old`: mostly fresh with its first letter's case, sometimes an edge name. */
function newName(random: Random, old: string | undefined): string {
  if (random.chance(0.25)) return random.pick(NAMES)!;
  const upper = old !== undefined && /^[A-Z]/u.test(old);
  return random.pick(upper ? ["Renamed", "Fresh2"] : ["renamed", "fresh2", "helper2"])!;
}

/** Whether `name` is read in `node` (an identifier or prop read). */
function reads(node: NormNode, name: string): boolean {
  if ((node.kind === "Ident" || node.kind === "PropRead") && node.atoms[0] === name) return true;
  return node.children.some((child) => reads(child, name));
}
const ROUTE_PATHS = ["/new", "/clients", "/x/:id", "/", "/a/b", "/tasks"];
const AREA_SLUGS = ["crm", "notes", "tasks", "a-b", "fresh"];

// ---------------------------------------------------------------------------------------------
// Step generators

export const OPERATION_KINDS = [
  "jsx.remove",
  "jsx.property.remove",
  "jsx.property.set",
  "jsx.content.set",
  "jsx.insert",
  "jsx.replace",
  "jsx.move",
  "declaration.remove",
  "declaration.create",
  "declaration.replace",
  "expression.replace",
  "expression.element.insert",
  "module.create",
  "module.remove",
  "module.assembly.set",
  "module.import.ensure",
  "rename",
  "parameter.add",
  "parameter.remove",
  "component.extract",
  "route.create",
  "route.layout",
  "route.remove",
  "route.record",
  "jsdoc.tag.set",
  "jsdoc.tag.remove",
  "area.record.set",
  "area.record.remove",
  "collection.field.add",
] as const satisfies readonly NfOperationV1["kind"][];

type OperationKind = (typeof OPERATION_KINDS)[number];

interface Context {
  readonly random: Random;
  readonly targets: Targets;
  readonly sources: ProjectSource;
  readonly fixture: RoundTripFixture;
  /** The kinds the batch may hold. */
  readonly kinds: readonly OperationKind[];
  /** A counter for fresh names within a batch. */
  fresh: number;
}

type Step = readonly NfOperationV1[];
type Generator = (context: Context) => Step | undefined;

function jsxPlacement(
  context: Context,
  parent: Site | undefined,
): { readonly placement: NfJsxPlacementV1 } {
  const { random, targets } = context;
  const siblings =
    parent === undefined
      ? []
      : targets
          .childrenOf(parent)
          .filter(
            (site) =>
              site.index >= contentStart(parent.node) && (isJsx(site.node) || random.chance(0.1)),
          );
  const roll = random.int(4);
  const sibling = random.pick(siblings);
  if (roll < 2 || sibling === undefined)
    return { placement: { kind: roll === 0 ? "first" : "last" } };
  return {
    placement: { kind: roll === 2 ? "before" : "after", sibling: targets.handle(sibling) },
  };
}

function statementPlacement(context: Context, siblings: readonly Site[]): NfPlacementV1 {
  const sibling = context.random.pick(siblings);
  if (sibling === undefined || context.random.chance(0.3)) return { kind: "start" };
  return {
    kind: context.random.chance(0.5) ? "before" : "after",
    target: context.targets.handle(sibling),
  };
}

/** Component names a `createRouter` table of the project names. */
function routedNames(context: Context): ReadonlySet<string> {
  return new Set(
    context.sources
      .filter((file) => file.source.includes("createRouter("))
      .flatMap((file) =>
        [...file.source.matchAll(/component:\s*([A-Za-z_$][\w$]*)/gu)].map((match) => match[1]!),
      ),
  );
}

/** Mostly a routed component; without a routes table, mostly nothing. */
function routedComponent(context: Context): Site | undefined {
  const routed = routedNames(context);
  if (routed.size === 0 && context.random.chance(0.9)) return undefined;
  const components = context.targets.components();
  return context.random.chance(0.85)
    ? (context.random.pick(components.filter((site) => routed.has(site.node.atoms[0]!))) ??
        context.random.pick(components))
    : context.random.pick(components);
}

const comments = (context: Context) =>
  context.random.chance(0.5) ? { comments: "remove" as const } : {};

const GENERATORS: Readonly<Record<OperationKind, Generator>> = {
  "jsx.remove": (context) => {
    const target = context.random.pick(context.targets.jsxContent());
    return (
      target && [
        { kind: "jsx.remove", target: context.targets.handle(target), ...comments(context) },
      ]
    );
  },
  "jsx.property.remove": (context) => {
    const elements = context.targets.elements();
    const target = context.random.chance(0.92)
      ? (context.random.pick(
          elements.filter((site) =>
            (site.node.children[0]?.children ?? []).some((attr) => attr.kind === "Attr"),
          ),
        ) ?? context.random.pick(elements))
      : context.random.pick(elements);
    if (target === undefined) return undefined;
    const own = (target.node.children[0]?.children ?? []).flatMap((attr) =>
      attr.kind === "Attr" && attr.atoms[0] !== undefined ? [attr.atoms[0]] : [],
    );
    const name = context.random.chance(0.92)
      ? (context.random.pick(own) ?? context.random.pick(ATTRIBUTE_NAMES)!)
      : context.random.pick(ATTRIBUTE_NAMES)!;
    return [{ kind: "jsx.property.remove", target: context.targets.handle(target), name }];
  },
  "jsx.property.set": (context) => {
    const target = context.random.pick(context.targets.elements());
    if (target === undefined) return undefined;
    const own = (target.node.children[0]?.children ?? []).flatMap((attr) =>
      attr.kind === "Attr" && attr.atoms[0] !== undefined ? [attr.atoms[0]] : [],
    );
    const name = context.random.chance(0.4)
      ? (context.random.pick(own) ?? context.random.pick(ATTRIBUTE_NAMES)!)
      : context.random.pick(ATTRIBUTE_NAMES)!;
    return [
      {
        kind: "jsx.property.set",
        target: context.targets.handle(target),
        name,
        valueExpression: draw(context.random, ATTRIBUTE_VALUES),
      },
    ];
  },
  "jsx.content.set": (context) => {
    const textual = context.targets.elements().filter((site) => {
      const content = site.node.children.slice(3);
      return content.length === 0 || (content.length === 1 && content[0]!.kind === "JsxText");
    });
    const target = context.random.chance(0.85)
      ? context.random.pick(textual)
      : context.random.pick(context.targets.jsx());
    return (
      target && [
        {
          kind: "jsx.content.set",
          target: context.targets.handle(target),
          content: { kind: "text", text: draw(context.random, TEXTS) },
        },
      ]
    );
  },
  "jsx.insert": (context) => {
    const { random, targets } = context;
    const component = random.chance(0.15) ? random.pick(targets.components()) : undefined;
    const parent = component === undefined ? random.pick(targets.jsx()) : undefined;
    if (component === undefined && parent === undefined) return undefined;
    return [
      {
        kind: "jsx.insert",
        parent: component === undefined ? targets.handle(parent!) : targets.componentRef(component),
        ...jsxPlacement(context, parent),
        source: draw(random, JSX),
      },
    ];
  },
  "jsx.replace": (context) => {
    const target = context.random.pick(context.targets.jsxContent());
    return (
      target && [
        {
          kind: "jsx.replace",
          target: context.targets.handle(target),
          source: draw(context.random, JSX),
        },
      ]
    );
  },
  "jsx.move": (context) => {
    const { random, targets } = context;
    const target = random.pick(targets.jsxContent());
    if (target === undefined) return undefined;
    // Mostly a destination outside the moved element.
    const inside = (site: Site): boolean =>
      site.path === target.path &&
      target.occurrence.every((step, at) => site.occurrence[at] === step);
    const containers = targets.jsx().filter((site) => random.chance(0.1) || !inside(site));
    const local = containers.filter((site) => site.path === target.path);
    const parent = random.chance(0.7) ? random.pick(local) : random.pick(containers);
    if (parent === undefined) return undefined;
    return [
      {
        kind: "jsx.move",
        target: targets.handle(target),
        parent: targets.handle(parent),
        ...jsxPlacement(context, parent),
      },
    ];
  },
  "declaration.remove": (context) => {
    const { random, targets } = context;
    const pool = (
      random.chance(0.6) ? targets.moduleDeclarations() : targets.componentStatements()
    ).filter((site) => random.chance(0.15) || isDeclaration(site.node));
    const free = pool.filter((site) => targets.unreferenced(site));
    const target = random.chance(0.75)
      ? (random.pick(free) ?? random.pick(pool))
      : random.pick(pool);
    return (
      target && [
        {
          kind: "declaration.remove",
          target: targets.handle(target),
          ...(random.chance(0.8) ? { comments: "remove" as const } : {}),
        },
      ]
    );
  },
  "declaration.create": (context) => {
    const { random, targets } = context;
    if (random.chance(0.4)) {
      const component = random.pick(targets.components());
      if (component !== undefined) {
        const siblings = targets
          .componentStatements()
          .filter(
            (site) =>
              site.path === component.path && site.occurrence[0] === component.occurrence[0],
          );
        return [
          {
            kind: "declaration.create",
            owner: targets.componentRef(component),
            placement: statementPlacement(context, siblings),
            source: draw(random, COMPONENT_STATEMENTS),
          },
        ];
      }
    }
    const path = random.pick(targets.paths())!;
    return [
      {
        kind: "declaration.create",
        owner: { kind: "module", path },
        placement: statementPlacement(
          context,
          targets.moduleDeclarations().filter((site) => site.path === path),
        ),
        source: draw(random, MODULE_STATEMENTS),
      },
    ];
  },
  "declaration.replace": (context) => {
    const { random, targets } = context;
    const component = random.chance(0.4);
    const target = random.pick(
      (component ? targets.componentStatements() : targets.moduleDeclarations()).filter(
        (site) =>
          random.chance(0.1) ||
          (isDeclaration(site.node) &&
            site.node.kind !== "ComponentDecl" &&
            !/^[A-Z]/u.test(localNames(site.node)[0] ?? site.node.atoms[0] ?? "")),
      ),
    );
    if (target === undefined) return undefined;
    const names = localNames(target.node);
    const name = names.length === 1 ? names[0]! : target.node.atoms[0];
    const exported = target.node.exported === true ? "export " : "";
    // The replacement keeps the declaration's category and names; an edge draw does not.
    const keyword = target.node.atoms[0] === "let" ? "let" : "const";
    const tsx = target.path.endsWith(".tsx");
    const pattern = target.node.kind === "VarDecl" ? target.node.children[0]?.kind : undefined;
    const variants =
      names.length > 1 && pattern === "ArrayPattern"
        ? [`${exported}${keyword} [${names.join(", ")}] = [1, 2];`]
        : name === undefined || !/^[A-Za-z_$][\w$]*$/u.test(name)
          ? []
          : target.node.kind === "FuncDecl"
            ? [
                `${exported}function ${name}(n: number) {\n  return n;\n}`,
                ...(tsx ? [`${exported}function ${name}() {\n  return <b>replaced</b>;\n}`] : []),
              ]
            : target.node.kind === "TypeAliasDecl"
              ? [`${exported}type ${name} = { replaced: string };`]
              : target.node.kind === "InterfaceDecl"
                ? [`${exported}interface ${name} {\n  replaced: string;\n}`]
                : target.node.kind === "VarDecl"
                  ? [
                      `${exported}${keyword} ${name} = 2;`,
                      `${exported}${keyword} ${name} = () => 1;`,
                      `${exported}${keyword} ${name} = [1, 2];`,
                      ...(tsx ? [`${exported}${keyword} ${name} = <b>v</b>;`] : []),
                    ]
                  : [];
    return [
      {
        kind: "declaration.replace",
        target: targets.handle(target),
        source:
          variants.length === 0 || random.chance(0.15)
            ? draw(random, component ? COMPONENT_STATEMENTS : MODULE_STATEMENTS)
            : random.pick(variants)!,
      },
    ];
  },
  "expression.replace": (context) => {
    const target = context.random.pick(context.targets.expressions());
    return (
      target && [
        {
          kind: "expression.replace",
          target: context.targets.handle(target),
          source: draw(context.random, EXPRESSIONS),
        },
      ]
    );
  },
  "expression.element.insert": (context) => {
    const { random, targets } = context;
    const target = random.pick(targets.arrays());
    if (target === undefined) return undefined;
    const element = random.pick(targets.childrenOf(target));
    const roll = random.int(4);
    const placement: NfJsxPlacementV1 =
      roll < 2 || element === undefined
        ? { kind: roll === 0 ? "first" : "last" }
        : { kind: roll === 2 ? "before" : "after", sibling: targets.handle(element) };
    return [
      {
        kind: "expression.element.insert",
        target: targets.handle(target),
        placement,
        source: draw(random, ARRAY_ELEMENTS),
      },
    ];
  },
  "module.create": (context) => {
    const { random, fixture } = context;
    const alias = `m${context.fresh++}`;
    const path = random.chance(0.15)
      ? random.pick(context.targets.paths())!
      : `${fixture.moduleDir}/fresh-${alias}.${random.chance(0.5) ? "tsx" : "ts"}`;
    const create: NfOperationV1 = { kind: "module.create", path, as: alias };
    if (random.chance(0.1)) return [create];
    // Without declaration.create (a run of the checked set), the module holds an area record.
    if (!context.kinds.includes("declaration.create"))
      return [
        create,
        {
          kind: "area.record.set",
          module: { kind: "module", path },
          record: { slug: random.pick(AREA_SLUGS)! },
        },
      ];
    return [
      create,
      {
        kind: "declaration.create",
        owner: { kind: "alias", name: alias },
        placement: { kind: "start" },
        source: draw(random, MODULE_STATEMENTS),
      },
    ];
  },
  "module.remove": (context) => {
    const { random, targets } = context;
    const path =
      (random.chance(0.9) ? random.pick(targets.unimported()) : undefined) ??
      random.pick(targets.paths())!;
    if (random.chance(0.15)) return [{ kind: "module.remove", path, ...comments(context) }];
    // Empty the module first: its records and every declaration go, then the module.
    const declarations = targets.moduleDeclarations().filter((site) => site.path === path);
    const slugs = areaRecordSlugs(context.sources.find((file) => file.path === path)?.source ?? "");
    return [
      { kind: "module.assembly.set", module: { kind: "module", path } },
      ...slugs.map((slug): NfOperationV1 => ({
        kind: "area.record.remove",
        module: { kind: "module", path },
        slug,
      })),
      ...declarations.map((site): NfOperationV1 => ({
        kind: "declaration.remove",
        target: targets.handle(site),
        comments: "remove",
      })),
      { kind: "module.remove", path, comments: "remove" },
    ];
  },
  "module.assembly.set": (context) => {
    const { random, targets } = context;
    const path = random.pick(targets.paths())!;
    return [
      {
        kind: "module.assembly.set",
        module: { kind: "module", path },
        ...(random.chance(0.6) ? {} : { record: assemblyRecordFixture(`a:rt${random.int(4)}`) }),
      },
    ];
  },
  "module.import.ensure": (context) => {
    const { random, targets } = context;
    const path = random.pick(targets.paths())!;
    if (random.chance(0.35)) {
      const declaration = random.pick(
        targets
          .moduleDeclarations()
          .filter(
            (site) =>
              site.path !== path && site.node.exported === true && localNames(site.node).length > 0,
          ),
      );
      if (declaration !== undefined) {
        const name = localNames(declaration.node)[0]!;
        return [
          {
            kind: "module.import.ensure",
            module: { kind: "module", path },
            binding: {
              kind: "project",
              declaration:
                declaration.node.kind === "ComponentDecl"
                  ? { kind: "component", path: declaration.path, name }
                  : { kind: "declaration", scope: "module", path: declaration.path, name },
              ...(random.chance(0.3) ? { localName: random.pick(NAMES)! } : {}),
            },
          },
        ];
      }
    }
    return [
      {
        kind: "module.import.ensure",
        module: { kind: "module", path },
        binding: { kind: "package", ...random.pick(PACKAGE_BINDINGS)! },
      },
    ];
  },
  rename: (context) => {
    const { random, targets } = context;
    const roll = random.int(4);
    if (roll === 0) {
      const component = random.pick(targets.components());
      const prop = component && random.pick(propNames(component.node));
      // An `on[A-Z]` name makes each use's value a handler, which a literal or JSX never is.
      const name = random.chance(0.2) ? "onTap" : newName(random, prop);
      if (component !== undefined && prop !== undefined)
        return [{ kind: "rename", target: targets.handle(component), name, prop }];
    }
    if (roll === 1) {
      const fn = random.pick(targets.functions());
      const parameter = fn && random.pick(parameterNames(fn.node));
      if (fn !== undefined && parameter !== undefined)
        return [
          {
            kind: "rename",
            target: targets.handle(fn),
            name: newName(random, parameter),
            parameter,
          },
        ];
    }
    const target =
      roll === 2
        ? random.pick(targets.componentStatements().filter((site) => site.node.kind === "VarDecl"))
        : random.pick(targets.moduleDeclarations());
    if (target === undefined) return undefined;
    const names = localNames(target.node);
    const binding = names.length > 1 ? random.pick(names)! : undefined;
    return [
      {
        kind: "rename",
        target: targets.handle(target),
        name: newName(random, binding ?? names[0] ?? target.node.atoms[0]),
        ...(binding === undefined ? {} : { binding }),
      },
    ];
  },
  "parameter.add": (context) => {
    const { random, targets } = context;
    const target = random.pick([...targets.functions(), ...targets.components()]);
    if (target === undefined) return undefined;
    const fn = target.node.kind === "FuncDecl";
    return [
      {
        kind: "parameter.add",
        target: targets.handle(target),
        name: random.pick(["extra", "flag", "count", "title"])!,
        type: random.pick(["number", "string", "boolean", "{ a: number }"])!,
        ...(random.chance(0.7) ? { value: random.pick(["1", '"v"', "true", "{ a: 1 }"])! } : {}),
        ...(random.chance(0.3) ? { optional: true } : {}),
        ...(fn ? { placement: random.chance(0.5) ? { kind: "first" } : { kind: "last" } } : {}),
      },
    ];
  },
  "parameter.remove": (context) => {
    const { random, targets } = context;
    const target = random.pick([...targets.functions(), ...targets.components()]);
    if (target === undefined) return undefined;
    const names =
      target.node.kind === "FuncDecl" ? parameterNames(target.node) : propNames(target.node);
    // Mostly a name the body does not read (one an earlier `parameter.add` of the case added).
    const body = target.node.children.slice(1);
    const unread = names.filter(
      (name) => name !== "children" && !body.some((node) => reads(node, name)),
    );
    const name =
      (random.chance(0.95) ? random.pick(unread) : undefined) ??
      (random.chance(0.05) ? random.pick(names) : undefined);
    if (name === undefined)
      return random.chance(0.03)
        ? [{ kind: "parameter.remove", target: targets.handle(target), name: "missing" }]
        : undefined;
    return [{ kind: "parameter.remove", target: targets.handle(target), name }];
  },
  "component.extract": (context) => {
    const { random, targets, fixture } = context;
    const target = random.pick(targets.jsxContent().filter((site) => site.node.kind === "Element"));
    if (target === undefined) return undefined;
    const name = random.pick(["Extracted", "Header", "Card", "Show", "For"])!;
    return [
      {
        kind: "component.extract",
        target: targets.handle(target),
        name,
        destination: random.chance(0.5)
          ? { kind: "new-module", path: `${fixture.moduleDir}/extracted-${context.fresh++}.tsx` }
          : {
              kind: "existing-module",
              module: { kind: "module", path: random.pick(targets.paths())! },
              placement: { kind: "start" },
            },
      },
    ];
  },
  "route.create": (context) => {
    const { random, targets } = context;
    if (routedNames(context).size === 0 && random.chance(0.9)) return undefined;
    const exported = targets.components().filter((site) => site.node.exported === true);
    const component = random.chance(0.8)
      ? (random.pick(exported.filter((site) => !routedNames(context).has(site.node.atoms[0]!))) ??
        random.pick(exported))
      : random.pick(targets.components());
    if (component === undefined) return undefined;
    return [
      {
        kind: "route.create",
        path: random.pick(ROUTE_PATHS)!,
        component: targets.componentRef(component),
        ...(random.chance(0.4) ? { derived: true } : {}),
        ...(random.chance(0.4) ? { link: random.chance(0.5) ? {} : { label: "Fresh" } } : {}),
        ...(random.chance(0.2) ? { record: "clients" } : {}),
        ...(random.chance(0.1) ? { list: "tasks" } : {}),
      },
    ];
  },
  "route.layout": (context) => {
    if (routedNames(context).size === 0 && context.random.chance(0.9)) return undefined;
    // Mostly a component that renders its children.
    const components = context.targets.components();
    const component = context.random.chance(0.8)
      ? (context.random.pick(components.filter((site) => reads(site.node, "children"))) ??
        context.random.pick(components))
      : context.random.pick(components);
    return (
      component && [{ kind: "route.layout", component: context.targets.componentRef(component) }]
    );
  },
  "route.remove": (context) => {
    const component = routedComponent(context);
    return (
      component && [
        {
          kind: "route.remove",
          component: context.targets.componentRef(component),
          ...comments(context),
        },
      ]
    );
  },
  "route.record": (context) => {
    const { random, targets } = context;
    const component = routedComponent(context);
    if (component === undefined) return undefined;
    const record = random.pick(["clients", "tasks", undefined]);
    return [
      {
        kind: "route.record",
        component: targets.componentRef(component),
        ...(record === undefined ? {} : { record }),
        ...(random.chance(0.3) ? { key: "list" as const } : {}),
      },
    ];
  },
  "jsdoc.tag.set": (context) => {
    const { random, targets } = context;
    const declaration = random.chance(0.7) ? random.pick(targets.moduleDeclarations()) : undefined;
    return [
      {
        kind: "jsdoc.tag.set",
        target:
          declaration === undefined
            ? { kind: "module", path: random.pick(targets.paths())! }
            : targets.handle(declaration),
        tag: "area",
        value: random.pick(AREA_SLUGS)!,
      },
    ];
  },
  "jsdoc.tag.remove": (context) => {
    const { random, targets } = context;
    const declaration = random.chance(0.7) ? random.pick(targets.moduleDeclarations()) : undefined;
    return [
      {
        kind: "jsdoc.tag.remove",
        target:
          declaration === undefined
            ? { kind: "module", path: random.pick(targets.paths())! }
            : targets.handle(declaration),
        tag: "area",
      },
    ];
  },
  "area.record.set": (context) => {
    const { random, targets, sources } = context;
    const path = random.pick(targets.paths())!;
    const existing = areaRecordSlugs(sources.find((file) => file.path === path)?.source ?? "");
    const slug = random.pick(AREA_SLUGS)!;
    return [
      {
        kind: "area.record.set",
        module: { kind: "module", path },
        record: {
          slug,
          ...(random.chance(0.5) ? { name: random.pick(["CRM", "Notes & more", " "])! } : {}),
          ...(random.chance(0.3) ? { parent: random.pick(AREA_SLUGS)! } : {}),
          ...(random.chance(0.3) ? { description: "A */ described area" } : {}),
        },
        ...(random.chance(0.3) && existing.length > 0 ? { replaces: random.pick(existing)! } : {}),
      },
    ];
  },
  "area.record.remove": (context) => {
    const { random, targets, sources } = context;
    const holding = sources.filter((file) => areaRecordSlugs(file.source).length > 0);
    if (holding.length === 0 && random.chance(0.8)) return undefined;
    const file = random.chance(0.8) ? random.pick(holding) : undefined;
    const path = file?.path ?? random.pick(targets.paths())!;
    const slug =
      file === undefined ? random.pick(AREA_SLUGS)! : random.pick(areaRecordSlugs(file.source))!;
    return [{ kind: "area.record.remove", module: { kind: "module", path }, slug }];
  },
  "collection.field.add": (context) => {
    const { random, targets } = context;
    const site = random.pick(targets.collections());
    if (site === undefined) return undefined;
    const name = site.node.children[0]?.atoms[0] ?? "missing";
    const count = 1 + random.int(2);
    const fields = Array.from({ length: count }, (_, at) =>
      random.pick(
        random.chance(0.15) ? COLLECTION_FIELDS.edge : COLLECTION_FIELDS.common.slice(at * 2),
      )!,
    );
    return [
      {
        kind: "collection.field.add",
        module: { kind: "module", path: site.path },
        collection: random.chance(0.95) ? name : "absent",
        fields,
      },
    ];
  },
};

// ---------------------------------------------------------------------------------------------
// Cases

interface Batch {
  /** Each step's operation kind (the kind its table row counts it under) and operations. */
  readonly steps: readonly { readonly kind: OperationKind; readonly operations: Step }[];
}

function generateBatch(
  random: Random,
  fixture: RoundTripFixture,
  files: readonly NormFile[],
  sources: ProjectSource,
  only?: readonly OperationKind[],
): Batch {
  const targets = new Targets(files);
  const kinds = only ?? OPERATION_KINDS;
  const context: Context = { random, targets, sources, fixture, kinds, fresh: 0 };
  const size = random.chance(0.55)
    ? 1
    : random.chance(0.75)
      ? 2 + random.int(2)
      : 4 + random.int(3);
  const steps: { kind: OperationKind; operations: Step }[] = [];
  for (let attempt = 0; steps.length < size && attempt < size * 8; attempt++) {
    const kind = random.pick(kinds)!;
    const refactor = isNfRefactorOperationV1({ kind });
    // A refactor operation is its batch's only operation.
    if (refactor && steps.length > 0) continue;
    const operations = GENERATORS[kind](context);
    if (operations === undefined) continue;
    steps.push({ kind, operations });
    if (refactor) break;
  }
  return { steps };
}

const operationsOf = (batch: Batch): NfOperationV1[] =>
  batch.steps.flatMap((step) => step.operations);

/**
 * A seeded batch on `fixture`'s files, as the round trip generates one, with the seeded source
 * that drew it for the caller's own draws (the working batch test cuts it into segments).
 */
export function generatedRoundTripBatch(
  fixture: RoundTripFixture,
  seed: number,
): { readonly operations: readonly NfOperationV1[]; readonly random: Random } {
  const random = new Random(
    mulberry32(Math.imul(seed, 2654435761) ^ nameHash(fixture.name) ^ 0x5eed),
  );
  const batch = generateBatch(random, fixture, fixture.files, fixture.sources);
  return { operations: operationsOf(batch), random };
}

type BatchResult =
  | {
      readonly kind: "refused";
      readonly step: OperationKind | undefined;
      readonly code: string;
      readonly message: string;
      readonly reason?: string;
    }
  | { readonly kind: "unchanged" }
  | ((
      | { readonly kind: "equal" }
      | { readonly kind: "cold-refused"; readonly code: string }
      | NfParityMismatchV1
    ) & {
      readonly verification: string;
      /** For an outcome the gate keeps: `kept`, or the code `checkKeptProjectNfV1` refused with. */
      readonly gate?: string;
    });

function stepAt(batch: Batch, index: number | undefined): OperationKind | undefined {
  if (index === undefined) return undefined;
  let at = 0;
  for (const step of batch.steps) {
    at += step.operations.length;
    if (index < at) return step.kind;
  }
  return undefined;
}

interface Applied {
  readonly result: BatchResult;
  readonly outcome?: AppliedOutcome;
}

function applyBatch(
  fixture: RoundTripFixture,
  files: readonly NormFile[],
  sources: ProjectSource,
  batch: Batch,
): Applied {
  const outcome = applyNfOperationsV1({ ...fixture.input, files, operations: operationsOf(batch) });
  if (outcome.kind === "refused") {
    const reason = outcome.diagnostic.repair.params?.reason;
    return {
      result: {
        kind: "refused",
        step: stepAt(batch, outcome.index),
        code: outcome.diagnostic.code,
        message: outcome.diagnostic.message,
        ...(typeof reason === "string" ? { reason } : {}),
      },
    };
  }
  if (outcome.verification === "none") return { result: { kind: "unchanged" }, outcome };
  const written = outcomeSources(outcome, sources);
  const parity = nfOutcomeParityV1(outcome, written, fixture.cold);
  const kept = keptVerdict(outcome, written, fixture.cold);
  const verdict = {
    verification: outcome.verification,
    ...(kept === undefined ? {} : { gate: kept.kind === "kept" ? "kept" : kept.code }),
  };
  if (parity.kind === "equal") return { result: { kind: "equal", ...verdict }, outcome };
  if (parity.kind === "cold-refused")
    return { result: { kind: "cold-refused", code: parity.code, ...verdict }, outcome };
  return { result: { ...parity, ...verdict }, outcome };
}

/** Drops steps while the batch still mismatches on the same field. */
function shrink(
  fixture: RoundTripFixture,
  files: readonly NormFile[],
  sources: ProjectSource,
  batch: Batch,
  field: string,
): Batch {
  let current = batch;
  for (let index = 0; index < current.steps.length;) {
    if (current.steps.length === 1) break;
    const candidate: Batch = { steps: current.steps.filter((_, at) => at !== index) };
    const { result } = applyBatch(fixture, files, sources, candidate);
    if (result.kind === "mismatch" && result.field === field) current = candidate;
    else index++;
  }
  return current;
}

export interface MismatchReport {
  readonly fixture: string;
  readonly seed: number;
  /** Batches applied before the mismatching one (a chained case). */
  readonly prefix: readonly NfOperationV1[][];
  readonly operations: readonly NfOperationV1[];
  readonly kinds: readonly OperationKind[];
  readonly field: string;
  readonly path: string;
  readonly at?: readonly number[];
  readonly verification: string;
  readonly actual: unknown;
  readonly expected: unknown;
}

export interface OperationRow {
  /** Batches holding the operation kind. */
  cases: number;
  /** Of those, batches the executor applied (an unchanged batch included). */
  applied: number;
  /** Applied batches whose changed modules equal cold normalization. */
  equal: number;
  /** Batches the executor refused at this kind's step, by code and reason. */
  refused: number;
  refusedBy: Map<string, number>;
  /** Batches another step of refused. */
  refusedElsewhere: number;
  /** Applied batches that changed nothing. */
  unchanged: number;
  /** Mismatching applied batches, by field, after shrinking (a kind in the shrunk batch). */
  mismatches: Map<string, number>;
  /** Applied batches whose written texts cold normalization refuses, by code. */
  coldRefused: Map<string, number>;
  /** Applied batches whose NF the gate keeps (`trusted` or `checked`, `checkKeptProjectNfV1` passing). */
  kept: number;
  /** Kept outcomes `checkKeptProjectNfV1` refuses, by code. */
  gateRefused: Map<string, number>;
  /** Kept outcomes the gate refuses and cold normalization admits. */
  overRefused: number;
  /** Kept outcomes the gate admits and cold normalization refuses. */
  falseAdmits: number;
}

export interface RoundTripReport {
  readonly rows: Map<OperationKind, OperationRow>;
  readonly mismatches: MismatchReport[];
  readonly batches: number;
  readonly cases: number;
  readonly byFixture: Map<string, { cases: number; batches: number; applied: number; ms: number }>;
}

const emptyRow = (): OperationRow => ({
  cases: 0,
  applied: 0,
  equal: 0,
  refused: 0,
  refusedBy: new Map(),
  refusedElsewhere: 0,
  unchanged: 0,
  mismatches: new Map(),
  coldRefused: new Map(),
  kept: 0,
  gateRefused: new Map(),
  overRefused: 0,
  falseAdmits: 0,
});

const bump = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

export interface RoundTripOptions {
  readonly fixtures: readonly RoundTripFixture[];
  /** Case seeds, for every fixture or by fixture name. */
  readonly seeds: readonly number[] | ((fixture: string) => readonly number[]);
  /** Restricts the generated kinds (mutation check 3 narrows it). */
  readonly only?: readonly OperationKind[];
  /** Keeps a mismatch's case unshrunk. */
  readonly shrink?: boolean;
  /** Called once per finished case, for progress output. */
  readonly progress?: (fixture: string, seed: number) => void;
  /** Called once per batch with its operations and result, for raw output. */
  readonly onBatch?: (event: {
    readonly fixture: string;
    readonly seed: number;
    readonly link: number;
    readonly kinds: readonly OperationKind[];
    readonly operations: readonly NfOperationV1[];
    readonly result: BatchResult;
  }) => void;
}

/** Runs every seed over every fixture and tabulates the outcomes per operation kind. */
/**
 * Yields to the event loop every 16 cases: normalization's decl-index reads a `WeakRef`, which keeps
 * its target alive until the current job ends, so one synchronous loop over many cases retains
 * every case's parts (~2.6 MB each on the heavy page) and runs out of heap.
 */
export async function runRoundTrip(options: RoundTripOptions): Promise<RoundTripReport> {
  const rows = new Map<OperationKind, OperationRow>(
    OPERATION_KINDS.map((kind) => [kind, emptyRow()]),
  );
  const mismatches: MismatchReport[] = [];
  const byFixture = new Map<
    string,
    { cases: number; batches: number; applied: number; ms: number }
  >();
  let batches = 0;
  let cases = 0;
  for (const fixture of options.fixtures) {
    const tally = { cases: 0, batches: 0, applied: 0, ms: 0 };
    byFixture.set(fixture.name, tally);
    const started = performance.now();
    const seeds = typeof options.seeds === "function" ? options.seeds(fixture.name) : options.seeds;
    for (const seed of seeds) {
      if (cases % 16 === 15) await new Promise((resolve) => setImmediate(resolve));
      const random = new Random(mulberry32(Math.imul(seed, 2654435761) ^ nameHash(fixture.name)));
      cases++;
      tally.cases++;
      let files = fixture.files;
      let sources = fixture.sources;
      const prefix: NfOperationV1[][] = [];
      const chain = random.chance(0.7) ? 1 : 2 + random.int(2);
      for (let link = 0; link < chain; link++) {
        const batch = generateBatch(random, fixture, files, sources, options.only);
        if (batch.steps.length === 0) break;
        batches++;
        tally.batches++;
        const { result, outcome } = applyBatch(fixture, files, sources, batch);
        const kinds = [...new Set(batch.steps.map((step) => step.kind))];
        options.onBatch?.({
          fixture: fixture.name,
          seed,
          link,
          kinds,
          operations: operationsOf(batch),
          result,
        });
        for (const kind of kinds) rows.get(kind)!.cases++;
        if (result.kind === "refused") {
          for (const kind of kinds) {
            const row = rows.get(kind)!;
            if (kind === result.step) {
              row.refused++;
              bump(
                row.refusedBy,
                `${result.code}${result.reason === undefined ? "" : ` ${result.reason}`}`,
              );
            } else row.refusedElsewhere++;
          }
          break;
        }
        tally.applied++;
        for (const kind of kinds) {
          const row = rows.get(kind)!;
          row.applied++;
          if (result.kind === "unchanged") row.unchanged++;
          if (result.kind === "equal") row.equal++;
          if (result.kind === "cold-refused") bump(row.coldRefused, result.code);
          if (result.kind === "unchanged" || result.gate === undefined) continue;
          if (result.gate === "kept") {
            row.kept++;
            if (result.kind === "cold-refused") row.falseAdmits++;
          } else {
            bump(row.gateRefused, result.gate);
            if (result.kind !== "cold-refused") row.overRefused++;
          }
        }
        if (result.kind === "mismatch") {
          const shrunk =
            options.shrink === false ? batch : shrink(fixture, files, sources, batch, result.field);
          const final =
            shrunk === batch ? result : applyBatch(fixture, files, sources, shrunk).result;
          const report = final.kind === "mismatch" ? final : result;
          const shrunkKinds = [...new Set(shrunk.steps.map((step) => step.kind))];
          for (const kind of shrunkKinds) bump(rows.get(kind)!.mismatches, report.field);
          mismatches.push({
            fixture: fixture.name,
            seed,
            prefix: [...prefix],
            operations: operationsOf(shrunk),
            kinds: shrunkKinds,
            field: report.field,
            path: report.path,
            ...(report.at === undefined ? {} : { at: report.at }),
            verification: report.verification,
            actual: report.actual,
            expected: report.expected,
          });
          break;
        }
        if (
          outcome === undefined ||
          result.kind === "cold-refused" ||
          (result.kind !== "unchanged" && result.gate !== undefined && result.gate !== "kept")
        )
          break;
        prefix.push(operationsOf(batch));
        files = outcome.files;
        sources = outcomeSources(outcome, sources);
      }
      options.progress?.(fixture.name, seed);
    }
    tally.ms = performance.now() - started;
  }
  return { rows, mismatches, batches, cases, byFixture };
}

function nameHash(name: string): number {
  let hash = 2166136261;
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

const formatMap = (map: Map<string, number>): string =>
  [...map]
    .sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
    .map(([key, count]) => `${key} ×${count}`)
    .join("; ");

/** The per-operation table as Markdown. */
export function formatRoundTripTable(report: RoundTripReport): string {
  const lines = [
    "| Operation | Batches | Applied | Equal | Unchanged | Refused here | Refused elsewhere | Applied rate | Mismatches | Cold refusals | Kept | Gate refusals | Over-refused | False admits |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---|---:|---:|",
  ];
  for (const [kind, row] of report.rows) {
    const rate = row.applied + row.refused === 0 ? 0 : row.applied / (row.applied + row.refused);
    lines.push(
      `| \`${kind}\` | ${row.cases} | ${row.applied} | ${row.equal} | ${row.unchanged} | ${row.refused} | ${row.refusedElsewhere} | ${(rate * 100).toFixed(0)}% | ${formatMap(row.mismatches) || "0"} | ${formatMap(row.coldRefused) || "0"} | ${row.kept} | ${formatMap(row.gateRefused) || "0"} | ${row.overRefused} | ${row.falseAdmits} |`,
    );
  }
  return lines.join("\n");
}

/** Executor refusal codes per operation kind, as Markdown. */
export function formatRefusals(report: RoundTripReport): string {
  return [...report.rows]
    .filter(([, row]) => row.refusedBy.size > 0)
    .map(([kind, row]) => `- \`${kind}\`: ${formatMap(row.refusedBy)}`)
    .join("\n");
}

/** The applied rate of `kind`: applied batches over those applied or refused at its own step. */
export function appliedRate(row: OperationRow): number {
  return row.applied + row.refused === 0 ? 0 : row.applied / (row.applied + row.refused);
}
