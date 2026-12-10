import { describe, expect, it } from "vitest";
import { SourceTypeProjectV1, type SourceRangeV1 } from "../src/source-type-lookup.js";
import { repositoryInstalledPackageTypes } from "./installed-package-types-fixture.js";

const PAGE = "src/Page.tsx";

/** The range of `name` at the `occurrence`-th match of `marker`, which starts with it. */
const range = (
  source: string,
  marker: string,
  name = marker.match(/^[\w$]+/u)![0],
  occurrence = 0,
): SourceRangeV1 => {
  let at = -1;
  for (let index = 0; index <= occurrence; index += 1) {
    at = source.indexOf(marker, at + 1);
    if (at < 0) throw new Error(`no ${marker} #${occurrence}`);
  }
  return { start: at, end: at + name.length };
};

/** The answer for a capture of the page component: its uses, or its binder without uses, by marker. */
function answer(
  page: string,
  binder: string,
  uses: readonly string[],
  others: Record<string, string> = {},
) {
  const project = new SourceTypeProjectV1(
    [[PAGE, page], ...Object.entries(others)],
    repositoryInstalledPackageTypes(),
  );
  return project.typeOf({
    path: PAGE,
    ranges: uses.length === 0 ? [range(page, binder)] : uses.map((use) => range(page, use)),
  });
}

describe("source type lookup", () => {
  it("types a signal accessor from the installed Solid declarations, with its package import", () => {
    const page =
      'import { createSignal } from "solid-js";\n' +
      "export function Page() {\n  const [count] = createSignal(0);\n  return <p>{count()}</p>;\n}\n";
    expect(answer(page, "count]", ["count()"])).toEqual({
      kind: "type",
      text: "SourceAccessor<number>",
      imports: [{ name: "SourceAccessor", from: { package: "solid-js" } }],
    });
  });

  it("types a keyed For item accessor with the project type's module and Solid's Accessor", () => {
    const page =
      'import { For } from "solid-js";\nimport { rows } from "./rows";\n' +
      "export function Page() {\n  return <ul><For each={rows} keyed={(row) => row.id}>{(row) => <li>{row().id}</li>}</For></ul>;\n}\n";
    expect(
      answer(page, "row) => <li>", ["row()"], {
        "src/rows.ts": "export type Row = { id: string };\nexport const rows: Row[] = [];\n",
      }),
    ).toEqual({
      kind: "type",
      text: "Accessor<Row>",
      imports: [
        { name: "Accessor", from: { package: "solid-js" } },
        { name: "Row", from: { project: "src/rows.ts" } },
      ],
    });
  });

  it("widens a lone literal and needs no import for a library type", () => {
    const page =
      'export function Page() {\n  const title = "a";\n  const at = new Date();\n' +
      "  return <p>{title}{at.getTime()}</p>;\n}\n";
    expect(answer(page, "title =", ["title}"])).toEqual({
      kind: "type",
      text: "string",
      imports: [],
    });
    expect(answer(page, "at =", ["at.getTime"])).toEqual({
      kind: "type",
      text: "Date",
      imports: [],
    });
  });

  it("answers any for any, and for a printed type with the any keyword", () => {
    const capture = (type: string, prefix = "") =>
      answer(
        `${prefix}export function Page() {\n` +
          `  const x: ${type} = undefined as never;\n  return <p>{String(x)}</p>;\n}\n`,
        "x:",
        ["x)"],
      );
    expect(capture("any")).toEqual({ kind: "untyped", reason: "any" });
    expect(capture("any[]")).toEqual({ kind: "untyped", reason: "any" });
    expect(capture("{ a: any }")).toEqual({ kind: "untyped", reason: "any" });
    expect(capture("Accessor<any>", 'import type { Accessor } from "solid-js";\n')).toEqual({
      kind: "untyped",
      reason: "any",
    });
    // A value from a package the lookup does not load is any.
    expect(
      answer(
        'import { make } from "unloaded-package";\nexport function Page() {\n  const value = make();\n' +
          "  return <p>{value}</p>;\n}\n",
        "value =",
        ["value}"],
      ),
    ).toEqual({ kind: "untyped", reason: "any" });
  });

  it("answers unexported for a type the destination cannot import", () => {
    const local = (declaration: string) =>
      answer(
        `${declaration}export function Page() {\n` +
          '  const local: Local = { id: "a" };\n  return <p>{local.id}</p>;\n}\n',
        "local:",
        ["local.id"],
      );
    // A module type without export.
    expect(local("type Local = { id: string };\n")).toEqual({
      kind: "untyped",
      reason: "unexported",
    });
    // The same type exported.
    expect(local("export type Local = { id: string };\n")).toEqual({
      kind: "type",
      text: "Local",
      imports: [{ name: "Local", from: { project: PAGE } }],
    });
    // A type declared inside the component.
    const page =
      'export function Page() {\n  type Inner = { id: string };\n  const inner: Inner = { id: "a" };\n' +
      "  return <p>{inner.id}</p>;\n}\n";
    expect(answer(page, "inner:", ["inner.id"])).toEqual({ kind: "untyped", reason: "unexported" });
  });

  it("names a module type without export when the destination is its module", () => {
    const page =
      'type Local = { id: string };\nexport function Page() {\n  const local: Local = { id: "a" };\n  return <p>{local.id}</p>;\n}\n';
    const project = new SourceTypeProjectV1(
      [
        [PAGE, page],
        ["src/Other.tsx", "export const other = 1;\n"],
      ],
      repositoryInstalledPackageTypes(),
    );
    const request = (destination: string) =>
      project.typeOf({
        path: PAGE,
        ranges: [range(page, "local.id")],
        destination,
      });
    expect(request(PAGE)).toEqual({
      kind: "type",
      text: "Local",
      imports: [{ name: "Local", from: { project: PAGE } }],
    });
    expect(request("src/Other.tsx")).toEqual({ kind: "untyped", reason: "unexported" });
    // A type declared inside the component is not at module scope there either.
    const inner =
      'export function Page() {\n  type Inner = { id: string };\n  const inner: Inner = { id: "a" };\n' +
      "  return <p>{inner.id}</p>;\n}\n";
    expect(
      new SourceTypeProjectV1([[PAGE, inner]], repositoryInstalledPackageTypes()).typeOf({
        path: PAGE,
        ranges: [range(inner, "inner.id")],
        destination: PAGE,
      }),
    ).toEqual({ kind: "untyped", reason: "unexported" });
  });

  it("types by the widest use, and answers mixed for uses no one type covers", () => {
    const card =
      "export type Item = { name: string };\n" +
      "export function Page(props: { item?: Item; v: string | number }) {\n";
    // Narrowing inside the element: the unnarrowed use covers the narrowed one.
    const kept = `${card}  const item = props.item;\n  return <p>{item && item.name}</p>;\n}\n`;
    expect(answer(kept, "item =", ["item &&", "item.name"])).toEqual({
      kind: "type",
      text: "Item | undefined",
      imports: [{ name: "Item", from: { project: PAGE } }],
    });
    // Narrowing outside the element holds at every use: the uses decide, not the binder.
    const early = `${card}  const item = props.item;\n  if (!item) return null;\n  return <p>{item.name}</p>;\n}\n`;
    expect(answer(early, "item =", ["item.name"])).toEqual({
      kind: "type",
      text: "Item",
      imports: [{ name: "Item", from: { project: PAGE } }],
    });
    // string at one use, number at the other.
    const split =
      `${card}  const v = props.v;\n  const isStr = typeof v === "string";\n` +
      "  return <p>{isStr && v.length}{!isStr && v.toFixed()}</p>;\n}\n";
    expect(answer(split, "v =", ["v.length", "v.toFixed"])).toEqual({
      kind: "untyped",
      reason: "mixed",
    });
  });

  it("refuses a range that is not exactly one identifier", () => {
    const page = 'export function Page() {\n  const title = "a";\n  return <p>{title}</p>;\n}\n';
    const project = new SourceTypeProjectV1([[PAGE, page]]);
    const use = range(page, "title}");
    expect(() =>
      project.typeOf({
        path: PAGE,
        ranges: [{ start: use.start, end: use.end - 1 }],
      }),
    ).toThrow(/is not exactly one identifier/u);
  });
});

describe("source type names", () => {
  it("names where each named type is imported from", () => {
    const source = `import { createSignal } from "solid-js";
type Local = { id: string };
export function Page() {
  const [count] = createSignal(0);
  const local: Local = { id: "a" };
  const date = new Date();
  const params = useParamsLike();
  return <p>{count()}{local.id}{date.getTime()}{params}</p>;
}
declare function useParamsLike(): import("./hidden").Hidden;
`;
    const project = new SourceTypeProjectV1(
      [
        [PAGE, source],
        ["src/hidden.ts", "export type Hidden = { a: string };\n"],
      ],
      repositoryInstalledPackageTypes(),
    );
    const names = (name: string) => project.typeAt(PAGE, source.indexOf(name)).names;
    expect(names("count]")).toEqual([
      { name: "SourceAccessor", source: { kind: "package", specifier: "solid-js" } },
    ]);
    expect(names("local:")).toEqual([
      { name: "Local", source: { kind: "project", path: PAGE, exported: false } },
    ]);
    expect(names("date =")).toEqual([{ name: "Date", source: { kind: "lib" } }]);
    expect(names("params =")).toEqual([
      { name: "Hidden", source: { kind: "project", path: "src/hidden.ts", exported: true } },
    ]);
  });

  it("types JSX results and names their public namespace without an explicit JSX import", () => {
    const source =
      "export function Page() {\n" +
      "  const Row = (p: { label: string }) => <li>{p.label}</li>;\n" +
      "  const render = () => <span>rendered</span>;\n" +
      '  return <ul><Row label="a" />{render()}</ul>;\n}\n';
    const project = new SourceTypeProjectV1([[PAGE, source]], repositoryInstalledPackageTypes());
    const names = [{ name: "JSX", source: { kind: "package", specifier: "@solidjs/web" } }];
    expect(project.typeAt(PAGE, source.indexOf("Row ="))).toEqual({
      text: "(p: { label: string; }) => JSX.Element",
      any: false,
      names,
    });
    expect(project.typeAt(PAGE, source.indexOf("render ="))).toEqual({
      text: "() => JSX.Element",
      any: false,
      names,
    });
  });

  it("maps each printed name to the symbol printed, and a name two symbols share to none", () => {
    const a =
      'interface Item { a: 1 }\nimport type { Box } from "./b";\n' +
      "export declare const bag: { [k: string]: Item; box: Box };\nexport const own: Box = { item: { b: 1 } };\n";
    const project = new SourceTypeProjectV1([
      ["src/a.ts", a],
      ["src/b.ts", "export interface Item { b: 1 }\nexport interface Box { item: Item }\n"],
    ]);
    // a's Item is reachable only through the index signature; b's only through Box.
    expect(project.typeAt("src/a.ts", a.indexOf("bag")).names).toEqual([
      { name: "Box", source: { kind: "project", path: "src/b.ts", exported: true } },
      { name: "Item", source: { kind: "project", path: "src/a.ts", exported: false } },
    ]);
  });

  it("leaves package values any without installed declarations", () => {
    const page =
      'import { For } from "solid-js";\nimport { rows } from "./rows";\n' +
      "export function Page() {\n  return <ul><For each={rows} keyed={(row) => row.id}>{(row) => <li>{row().id}</li>}</For></ul>;\n}\n";
    const untyped = new SourceTypeProjectV1([
      [PAGE, page],
      ["src/rows.ts", "export type Row = { id: string };\nexport const rows: Row[] = [];\n"],
    ]);
    expect(untyped.typeAt(PAGE, page.indexOf("(row) => <li>") + 1)).toMatchObject({ any: true });
  });
});

describe("empty props from a component's declared type", () => {
  const FN = { stands: "for a function" };
  /** The empty props of `Card`, declared in the page after `types`. */
  const empty = (
    parameter: string,
    types = "",
    others: Record<string, string> = {},
    packages = false,
  ) =>
    new SourceTypeProjectV1(
      [
        [PAGE, `${types}\nexport function Card(${parameter}) { return <p />; }\n`],
        ...Object.entries(others),
      ],
      packages ? repositoryInstalledPackageTypes() : undefined,
    ).emptyPropsOf(PAGE, "Card", FN);

  it("fills each required prop by its type and leaves an optional one out", () => {
    expect(
      empty(
        "props: Props",
        `import type { Deal } from "./deals";
         type Stage = "lead" | "won" | "lost";
         enum Tone { Calm = "calm", Loud = "loud" }
         type Props = {
           deals: Deal[]; names: readonly string[]; title: string; total: number; open: boolean;
           stage: Stage; inline: "b" | "a"; size: 2 | 4; tone: Tone; on: true;
           note?: string; maybe: string | undefined; nothing: null; owner: Deal | null;
           onSave: (deal: Deal) => Promise<void>; pair: [number, string, boolean?];
           selection: { kind: "contacts" | "deals"; filter: { text: string; tags: string[] } };
           byId: Record<string, Deal>; mixed: number | string;
         };`,
        { "src/deals.ts": "export interface Deal { id: string; amount: number }\n" },
      ),
    ).toEqual({
      deals: [],
      names: [],
      title: "",
      total: 0,
      open: false,
      stage: "lead",
      // As written, not sorted.
      inline: "b",
      size: 2,
      tone: "calm",
      on: true,
      nothing: null,
      owner: null,
      onSave: FN,
      pair: [0, ""],
      selection: { kind: "contacts", filter: { text: "", tags: [] } },
      byId: {},
      mixed: 0,
    });
  });

  it("reads a destructured parameter, an arrow component and an intersection of objects", () => {
    expect(empty("{ rows }: { rows: string[]; label?: string }")).toEqual({ rows: [] });
    expect(
      new SourceTypeProjectV1([
        [
          PAGE,
          "type A = { a: string };\nexport const Card = (props: A & { b: number }) => <p>{props.a}</p>;\n",
        ],
      ]).emptyPropsOf(PAGE, "Card", FN),
    ).toEqual({ a: "", b: 0 });
  });

  it("is empty for a component without a parameter or with only optional props", () => {
    expect(empty("")).toEqual({});
    expect(empty("props: { label?: string; onPick?: () => void }")).toEqual({});
  });

  it("leaves a Solid child out and fills an accessor as a function, with installed declarations", () => {
    expect(
      empty(
        "props: { children: JSX.Element; count: Accessor<number> }",
        'import type { Accessor } from "solid-js";\nimport type { JSX } from "@solidjs/web";',
        {},
        true,
      ),
    ).toEqual({ count: FN });
  });

  it("has none for a required prop it cannot fill", () => {
    for (const type of [
      "any",
      "unknown",
      "never",
      "bigint",
      "symbol",
      "object",
      "Date",
      "Map<string, number>",
      "HTMLElement",
      "Money",
      "Box<string>",
      "`id-${string}`",
      "string & { brand: true }",
      "Tree",
      "Deep",
    ])
      expect(
        empty(
          `props: { value: ${type} }`,
          `class Money { constructor(readonly cents: number) {} }
           class Box<T> { constructor(readonly value: T) {} get(): T { return this.value; } }
           type Tree = { next: Tree };
           type Deep = { a: { b: { c: { d: { e: string } } } } };`,
        ),
        type,
      ).toBeNull();
    // Untyped, generic, and not declared in the module.
    expect(empty("props")).toBeNull();
    expect(
      new SourceTypeProjectV1([
        [PAGE, "export function Card<T>(props: { item: T }) { return <p />; }\n"],
      ]).emptyPropsOf(PAGE, "Card", FN),
    ).toBeNull();
    expect(
      new SourceTypeProjectV1([[PAGE, "export const Card = 1;\n"]]).emptyPropsOf(PAGE, "Card", FN),
    ).toBeNull();
  });

  describe("a prop typed by a project type takes the project's first sample of it", () => {
    const TYPES = 'import type { Pet } from "./pets/types";\n';
    const PETS = "export type Pet = { name: string; age: number; tags: string[] };\n";
    const sample = (
      others: Record<string, string>,
      parameter = "props: { pet: Pet }",
      max?: number,
    ) =>
      new SourceTypeProjectV1([
        [PAGE, `${TYPES}export function Card(${parameter}) { return <p />; }\n`],
        ["src/pets/types.ts", PETS],
        ...Object.entries(others),
      ]).emptyPropsOf(PAGE, "Card", FN, max);

    it("reads an annotated or satisfies const, by path then source order", () => {
      const rex = { name: "Rex", age: -3, tags: ["dog", "good"] };
      expect(
        sample({
          "src/pets/b.ts": `import type { Pet } from "./types";
            export const later: Pet = { name: "Later", age: 1, tags: [] };`,
          "src/pets/a.ts": `import type { Pet } from "./types";
            const untyped = { name: "Untyped", age: 0, tags: [] };
            const rex: Pet = { name: "Rex", age: -3, tags: ["dog", \`good\`] } as const;
            export const other: Pet = { name: "Other", age: 2, tags: [] };`,
        }),
      ).toEqual({ pet: rex });
      expect(
        sample({
          "src/pets/a.ts": `import type { Pet } from "./types";
            export const rex = { name: "Rex", age: -3, tags: ["dog", "good"] } satisfies Pet;`,
        }),
      ).toEqual({ pet: rex });
    });

    it("follows module-level consts, local or imported, and fills an array of the type with one", () => {
      expect(
        sample(
          {
            "src/pets/names.ts": 'export const NAME = "Rex";\nexport const TAGS = ["dog"];\n',
            "src/pets/a.ts": `import type { Pet } from "./types";
              import { NAME, TAGS } from "./names";
              const AGE = 3;
              export const rex: Pet = { name: NAME, age: AGE, tags: TAGS };`,
          },
          "props: { pets: Pet[]; first: Pet }",
        ),
      ).toEqual({
        pets: [{ name: "Rex", age: 3, tags: ["dog"] }],
        first: { name: "Rex", age: 3, tags: ["dog"] },
      });
    });

    it("keeps the empty value for a computed initializer or a sample over the byte limit", () => {
      const empty = { pet: { name: "", age: 0, tags: [] } };
      expect(
        sample({
          "src/pets/a.ts": `import type { Pet } from "./types";
            const base = { name: "Rex", age: 3, tags: [] };
            export const spread: Pet = { ...base };
            export const called: Pet = make();
            export const all: Pet[] = [spread];
            function make(): Pet { return base; }`,
        }),
      ).toEqual(empty);
      expect(
        sample(
          {
            "src/pets/a.ts": `import type { Pet } from "./types";
              export const rex: Pet = { name: "${"x".repeat(64)}", age: 3, tags: [] };`,
          },
          undefined,
          64,
        ),
      ).toEqual(empty);
    });
  });

  it("fills an object four levels deep and a recursive type that ends in an array or an optional", () => {
    expect(
      empty(
        "props: { a: { b: { c: { d: string } } }; tree: Tree }",
        "type Tree = { children: Tree[]; parent?: Tree };",
      ),
    ).toEqual({ a: { b: { c: { d: "" } } }, tree: { children: [] } });
  });
});
