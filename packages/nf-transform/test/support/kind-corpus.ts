/**
 * The NF kind corpus: every fixture source the normalize and daemon suites carry, supplemental
 * sources and native-data declarations for kinds the fixtures do not reach, synthetic nodes for
 * wire-only layouts, and the wire goldens. `kind-schema-validation.test.ts` and the daemon's
 * schema role test share it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { hashCanonicalId } from "@karst/crypto";
import { decode, METADATA_CHILD_MASK, nodeOf, type NormKind, type NormNode } from "@karst/nf-core";

import { normalizeSource } from "../../src/normalize-source";
import { normalizeProjectModules } from "../../src/project";
import { ELEMENT_GROUPS, GROUPS } from "../fixtures/groups";
import { assemblyMarker, instanceMarker, instanceRecordFixture } from "./assembly-record";
import { FIXTURE_CATALOG_RECORDS } from "./catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "..", "..", "..");

/** Sources reaching kinds the fixture files do not. */
const SUPPLEMENTAL_SOURCES: readonly string[] = [
  `${instanceMarker(instanceRecordFixture("i:a1", { title: "Tasks" }))}
export function CatalogRoot() { return <div />; }
/** @template-instance-member i:a1 c:a1 0 */
const catalogMember = 1;`,
  `${assemblyMarker()}\nexport const assemblyPart = 1;`,
  "export interface Shape<T = string> extends Base<T>, Other { a: T; b?: number }\ninterface Base<T> { base: T }\ninterface Other { other: string }",
  'type Alias<T extends string = "x"> = { v: T };',
  "export function* gen() { yield; yield 1; yield* [2]; }",
  'export async function dyn() { const m = await import("./m"); return m; }',
  'export async function tag(): Promise<string> { "use server"; return String.raw<string>`a${1}b`; }',
  "export function sw(x: number) { switch (x) { case 1: return 1; default: break; } return x; }",
  "export function loops(x: number) { for (let i = 0, j = i; i < 2; i++) { continue; } for (;;) { break; } for (; x < 1; ) { x += 1; } return x; }",
  "export function nn(x: number | undefined) { return x!; }",
  'export const o = { m() { return 1; }, ["k"]() { return 2; }, k: 1 };',
  "export function pats({ a, b = 1, ...rest }: any, [c, , d = 2, ...e]: any[], ...more: any[]) { return [a, b, rest, c, d, e, more]; }",
  "export function chain(a: any, c: number) { return a?.b?.[c]?.(c); }",
  'import * as ns from "./ns";\nexport type T = typeof ns.a;',
  'import * as solid from "solid-js";\nexport function sig(s: typeof solid.createSignal) { return s; }',
  'export { x } from "./x";',
  "export function tc(a?: number) { try { return a; } catch (e) { throw e; } finally { } }",
  "export function tt(a?: number) { try { return a; } catch (e: unknown) { throw e; } }",
  "export function ret(a?: number) { if (a) return; return a; }",
  'export function go() { return (async () => { "use server"; return 1; })(); }',
  'import { GET } from "@solidjs/web/server-functions";\nexport const read = GET(async <T,>(x: T, n?: number): Promise<T> => { "use server"; return x; });\nconst count = GET(function count(...n: number[]): number { "use server"; return n.length; });\nexport { count };',
  'import * as S from "@solidjs/web/server-functions";\nexport const one = S.GET(async () => { "use server"; return 1; });',
  "export const n = new Map<string, number>();",
  "export const v = <T,>(x: T) => x as unknown as T;",
  "export const f = function named() { return this; };",
  "export const re = [/a\\/(b)/gi, /\\x61[/]/];",
  "let a = 1, b = 2, r: unknown; const o = { k: 0, n: [0] }; [a, , o.k = 3, o.n[0], ...r] = [b, a, 1, 2]; ({ a, k: b = 4, n: [o.k], ...r } = { a: 1, n: [2] });",
  "export function env(k: string) { return [import.meta.env.PUBLIC_A, import.meta.env[k], import.meta.env]; }",
  'function View(props: { title: string }) { return <div z="first" {...props} id="last" />; }',
  'import type { JSX } from "solid-js";\nexport function Typed(props: { title: string }): JSX.Element { return <p>{props.title}</p>; }',
  // Type nodes: every type kind with children.
  'export const KEY = "k";\nexport function types<T>(x: [this, `a${number}`, A | B, A & B, T[], [a?: T, ...r: T[]], [T?, ...T[]], ' +
    '<U>(x: U, ...[a]: U[]) => x is U, abstract new () => T, keyof T, T["a"], T extends infer U extends string ? U : never, ' +
    '{ readonly [K in keyof T as `g${string & K}`]-?: T[K] }, typeof KEY, typeof types<T>, import("./m", { with: { k: "v" } }).M<T>, ' +
    "{ a?: T; m<V>(v: V): void; get g(): T; set s(v: T); (): void; new (x: T): T; readonly [k: string]: unknown; " +
    "[KEY]?: T; [KEY]<V>(v: V): T; get [KEY](): T; set [KEY](v: T) }, ({ [KEY]: [y] }: T) => asserts y is T]): void {}",
];

/**
 * Class declarations: every member kind, modifier, marker and heritage shape (`Ident` and `Member` operands, with and without `implements` and type parameters).
 */
const CLASS_SOURCES: readonly string[] = [
  `interface Shape { n: number }
class Base {
  private count = 0;
  static readonly kind?: string;
  constructor(n: number) {}
  get n(): number { return this.count; }
  set n(v: number) {}
  m() { return 1; }
}
const ns = { Base };
class Derived extends ns.Base {
  x!: number;
  public constructor() { super(1); super.m(); }
  override async m() { return super.m(); }
}
export class Boxed<T extends object, U = T> extends Base implements Shape {
  protected static override readonly tag: string = "box";
  "a-b" = 1;
  static *gen() { yield 1; }
  async *agen() { yield super.m(); }
}
class Empty {}
class Registry<V> extends Map<string, V> {}`,
  `export class Private {
  #n = 0;
  #f?: () => void;
  static #count: number;
  get #double(): number { return this.#n * 2; }
  #bump(by: number) { this.#n += by; }
  tick() { this.#n++; this.#f?.(); this.#bump(1); Private.#count = this.#double; }
  *[Symbol.iterator]() { yield this.#n; }
  [Symbol.asyncIterator]?: () => AsyncIterator<number>;
  add(a: string): this;
  protected static add<T>(a: T, b: number): void;
  add(a: unknown): this { return this; }
  maybe?(): void;
}
export function over(a: string): string;
function over(a: number): number;
export function over(a: string | number): string | number { return a; }`,
];

/**
 * Declaration forms of the dialect-syntax plan's declaration track: enums, typed component
 * declarators, `declare global` and block-level types.
 */
const DECLARATION_SOURCES: readonly string[] = [
  `export enum Color { Red, Green = 4, Blue, "dark-blue" = Blue * 2 + Color.Red }
const enum Mode { On = "on", Off = \`off\` }
enum Empty {}`,
  `import type { Component, ParentComponent } from "solid-js";
export const Badge: Component<{ n: number }> = (props) => <b>{props.n}</b>;
const Pair: ParentComponent<{ a: string }> = ({ a }) => <i>{a}</i>;
const Bare: Component = () => <hr />;`,
  `export {};
declare global {
  interface Window { karstFlag: number }
  type GlobalId = string;
  var karstDepth: number;
  let karstName: string;
  const karstMode: "a" | "b";
}
export function scoped(x: unknown) {
  type Local = { n: number };
  interface Shape { s: string }
  return (x as Local).n + (x as Shape).s.length;
}`,
];

/** Native data declarations reach their kinds through the normalization classification pass. */
const NATIVE_DATA_SOURCES: readonly { readonly source: string }[] = [
  {
    source:
      'import { query as routerQuery } from "@solidjs/router";\nconst saveTodo = routerQuery(async (title: string): Promise<string> => { "use server"; return title; }, "save");\n',
  },
  {
    source:
      'import { action as coreAction } from "solid-js";\nfunction saveTodo(title: string): string { return title; }\nconst save = coreAction(saveTodo);\n',
  },
  {
    source:
      'import { action as routerAction } from "@solidjs/router";\nfunction saveTodo(title: string): string { return title; }\nconst save = routerAction(saveTodo);\n',
  },
  {
    source:
      'import { action as routerAction } from "@solidjs/router";\nasync function saveTodo(title: string): Promise<string> {\n  "use server";\n  return title;\n}\nconst save = routerAction(saveTodo);\n',
  },
  {
    source:
      'import { query as routerQuery } from "@solidjs/router";\nasync function listTodos(): Promise<readonly string[]> { return []; }\nconst todos = routerQuery(listTodos, "todos");\n',
  },
];

async function normalizeNativeData(entry: (typeof NATIVE_DATA_SOURCES)[number]): Promise<NormNode> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source: entry.source }], {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    admitsVehicleSpecifier: (specifier: string) =>
      specifier === (entry.source.includes("@solidjs/router") ? "@solidjs/router" : "solid-js"),
  });
  return project.files[0]!.nf;
}

/** Hand-built node with a synthetic canonical id (validators check the id format only). */
export const synth = (
  kind: NormKind,
  atoms: readonly string[],
  children: readonly NormNode[] = [],
): NormNode =>
  nodeOf({
    kind,
    atoms,
    children:
      METADATA_CHILD_MASK[kind] !== 0 &&
      children.length === 31 - Math.clz32(METADATA_CHILD_MASK[kind])
        ? [...children, synth("Missing", [])]
        : children,
    id: hashCanonicalId(
      "b3:",
      new TextEncoder().encode(JSON.stringify([kind, atoms, children.map((c) => c.id)])),
    ),
  });

/** Layouts no single-file source reaches: RefWire (wire-only), router option groups and bare imports. */
function syntheticRoots(): CorpusRoot[] {
  const missing = synth("Missing", []);
  const ref = synth("RefWire", [], [synth("Ident", ["handle"])]);
  const call = synth(
    "Call",
    [],
    [synth("Ident", ["routerQuery"]), missing, synth("Ident", ["load"])],
  );
  const pollOptions = synth(
    "ObjectLit",
    [],
    [synth("Prop", ["pollIntervalMs"], [synth("NumLit", ["5"])])],
  );
  // The named form has no single-file source spelling.
  const namedInlineServer = synth(
    "InlineServerCallableDecl",
    ["save"],
    [synth("ParamList", []), missing, synth("Block", []), missing],
  );
  return [
    { label: "synthetic:RefWire", root: ref },
    { label: "synthetic:InlineServerCallableDecl", root: synth("Module", [], [namedInlineServer]) },
    // Bare imports lower to `SideEffectImport`.
    {
      label: "synthetic:SideEffectImport",
      root: synth(
        "Module",
        [],
        [
          synth("SideEffectImport", ["project", "app/theme.css"]),
          synth("SideEffectImport", ["unresolved", "app/missing"]),
        ],
      ),
    },
    {
      label: "synthetic:Element+RefWire",
      root: synth(
        "Element",
        ["div"],
        [
          synth("AttrList", [], [synth("Attr", ["id"], [synth("StrLit", ["a"])])]),
          missing,
          ref,
          synth("JsxText", ["x"]),
        ],
      ),
    },
    {
      label: "synthetic:RouterClientQueryDecl+live-refresh",
      root: synth(
        "RouterClientQueryDecl",
        ["todos", "live-refresh", "refresh"],
        [call, pollOptions],
      ),
    },
    {
      label: "synthetic:RouterClientActionDecl+optimism",
      root: synth(
        "RouterClientActionDecl",
        ["save", "optimism", "optimistic"],
        [call, synth("ObjectLit", [])],
      ),
    },
    {
      label: "synthetic:RouterServerActionDecl+optimism",
      root: synth(
        "RouterServerActionDecl",
        ["persist", "optimism", "optimistic"],
        [call, synth("ObjectLit", [])],
      ),
    },
  ];
}

export interface CorpusRoot {
  readonly label: string;
  readonly root: NormNode;
}

const listFiles = (dir: string, accept: (path: string) => boolean): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listFiles(path, accept));
    else if (accept(path)) out.push(path);
  }
  return out;
};

const isSourceFixture = (path: string) => /\.tsx(\.txt)?$|\.ts\.txt$/u.test(path);

export async function buildKindCorpus(): Promise<{ roots: CorpusRoot[]; refused: number }> {
  const sources: { label: string; text: string }[] = [];
  for (const group of [...GROUPS, ...ELEMENT_GROUPS]) {
    [...group.variants, ...(group.differs ?? [])].forEach((text, i) =>
      sources.push({ label: `groups:${group.name}#${i}`, text }),
    );
  }
  for (const dir of ["nf-transform/test/fixtures", "authoring/test/fixtures"]) {
    for (const path of listFiles(join(PACKAGES, dir), isSourceFixture)) {
      sources.push({ label: relative(PACKAGES, path), text: readFileSync(path, "utf8") });
    }
  }
  SUPPLEMENTAL_SOURCES.forEach((text, i) => sources.push({ label: `supplemental#${i}`, text }));
  CLASS_SOURCES.forEach((text, i) => sources.push({ label: `classes#${i}`, text }));
  DECLARATION_SOURCES.forEach((text, i) => sources.push({ label: `declarations#${i}`, text }));
  const roots: CorpusRoot[] = [];
  let refused = 0;
  for (const [index, entry] of NATIVE_DATA_SOURCES.entries()) {
    roots.push({ label: `native:${index}`, root: await normalizeNativeData(entry) });
  }
  for (const { label, text } of sources) {
    try {
      roots.push({
        label,
        root: await normalizeSource(text, { catalogRecords: FIXTURE_CATALOG_RECORDS }),
      });
    } catch {
      refused += 1; // invalid fixtures and sources outside single-file normalization
    }
  }
  roots.push(...syntheticRoots());
  for (const path of listFiles(join(HERE, "..", "goldens", "wire"), (p) => p.endsWith(".json"))) {
    roots.push({ label: relative(PACKAGES, path), root: decode(readFileSync(path, "utf8")) });
  }
  return { roots, refused };
}
