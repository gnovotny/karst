import { describe, expect, test } from "vitest";

import { nodeAtPath, type NormNode } from "@karst/nf-core";
import { normalizeProjectModulesSync, type NormProject, type ProjectSource } from "../src/index";
import {
  applyNfOperationsV1,
  type NfNodeHandleV1,
  type NfOperationsInputV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
} from "../src/nf-operations/index";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { printModule } from "../src/print";
import { expectOutcomeColdParity } from "./support/operation-parity";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

type Applied = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;
type Refused = Extract<NfOperationsOutcomeV1, { kind: "refused" }>;

const OPTIONS = { admitsVehicleSpecifier: () => true } as const;

interface Fixture {
  readonly sources: ProjectSource;
  readonly project: NormProject;
}

const fixture = (sources: ProjectSource): Fixture => ({
  sources,
  project: normalizeProjectModulesSync(sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...OPTIONS,
  }),
});

/** The handle of the one module statement (or, with `local`, the one component body statement) declaring `name`. */
function declaration(from: Fixture, path: string, name: string, local?: string): NfNodeHandleV1 {
  const module = from.project.files.find((file) => file.path === path)!.nf;
  const names = (node: NormNode): readonly string[] =>
    node.kind === "VarDecl"
      ? collectIdents(node.children[0]!)
      : node.atoms[0] === undefined
        ? []
        : [node.atoms[0]];
  let list = module.children;
  let prefix: number[] = [];
  if (local !== undefined) {
    const at = list.findIndex((node) => node.kind === "ComponentDecl" && node.atoms[0] === local);
    list = list[at]!.children[2]!.children;
    prefix = [at, 2];
  }
  const at = list.findIndex((node) => node.kind !== "ImportDecl" && names(node).includes(name));
  if (at < 0) throw new Error(`no declaration of ${name} in ${path}`);
  return { kind: "node", path, id: list[at]!.id, occurrence: [...prefix, at] };
}

function collectIdents(node: NormNode): string[] {
  if (node.kind === "Ident") return [node.atoms[0]!];
  return node.children.flatMap(collectIdents);
}

function run(
  from: Fixture,
  operation: NfOperationV1,
  input: Partial<NfOperationsInputV1> = {},
): NfOperationsOutcomeV1 {
  return applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: from.project.files,
    operations: [operation],
    ...input,
  });
}

/** Applies, and checks cold parity of every changed module. */
function applied(
  from: Fixture,
  operation: NfOperationV1,
  input: Partial<NfOperationsInputV1> = {},
): Applied {
  const outcome = run(from, operation, input);
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  expectOutcomeColdParity(outcome, from.sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...OPTIONS,
  });
  return outcome;
}

function refused(outcome: NfOperationsOutcomeV1): Refused {
  if (outcome.kind !== "refused") throw new Error("applied");
  return outcome;
}

const textOf = (outcome: Applied, path: string): string =>
  outcome.changed.find((entry) => entry.path === path)!.text;

/** `<module> <node kind>` of each reported site, in order. */
const siteKinds = (from: Fixture, outcome: Applied): string[] =>
  outcome.operations[0]!.sites!.map(
    (site) =>
      `${site.path} ${(nodeAtPath(from.project.files.find((file) => file.path === site.path)!.nf, site.occurrence) as NormNode).kind}`,
  );

const rename = (
  target: NfNodeHandleV1,
  name: string,
  extra: { binding?: string; parameter?: string; prop?: string } = {},
): NfOperationV1 => ({ kind: "rename", target, name, ...extra });

const CARD = `export function Card(props: { title: string }) {
  return <h1>{props.title}</h1>;
}
`;

describe("rename of a module declaration", () => {
  const cardProject = () =>
    fixture([
      { path: "src/ui/card.tsx", source: CARD },
      {
        path: "src/pages/home.tsx",
        source: `import { Card } from "../ui/card";

export function Home() {
  return (
    <main>
      <Card title="New" />
      <Card title="Old" />
    </main>
  );
}
`,
      },
      {
        path: "src/pages/list.tsx",
        source: `import { Card as Tile } from "../ui/card";

export function List() {
  return <Tile title="A" />;
}
`,
      },
      {
        path: "src/routes.tsx",
        source: `import { defineRoutes } from "@solidjs/router";
import { Card } from "./ui/card";

export const routes = defineRoutes([{ path: "/card", component: Card }]);
`,
      },
    ]);

  test("the rename example: every site, the aliased import's local kept, the route table renamed", () => {
    const from = cardProject();
    const outcome = applied(
      from,
      rename(declaration(from, "src/ui/card.tsx", "Card"), "ProductCard"),
    );
    // Each renamed site is a name edit: every other byte is kept.
    expect(textOf(outcome, "src/ui/card.tsx")).toBe(CARD.replace("Card", "ProductCard"));
    expect(textOf(outcome, "src/pages/home.tsx")).toBe(`import { ProductCard } from "../ui/card";

export function Home() {
  return (
    <main>
      <ProductCard title="New" />
      <ProductCard title="Old" />
    </main>
  );
}
`);
    expect(textOf(outcome, "src/pages/list.tsx")).toContain(
      `import { ProductCard as Tile } from "../ui/card";`,
    );
    expect(textOf(outcome, "src/pages/list.tsx")).toContain(`<Tile title="A" />`);
    expect(textOf(outcome, "src/routes.tsx")).toContain(`import { ProductCard } from "./ui/card";`);
    expect(textOf(outcome, "src/routes.tsx")).toContain(`component: ProductCard`);
    expect(siteKinds(from, outcome)).toEqual([
      "src/ui/card.tsx ComponentDecl",
      "src/pages/home.tsx ImportDecl",
      "src/pages/home.tsx Element",
      "src/pages/home.tsx Element",
      "src/pages/list.tsx ImportDecl",
      "src/routes.tsx ImportDecl",
      "src/routes.tsx Ident",
    ]);
    expect(outcome.operations[0]!.sites!.every((site) => site.change.kind === "node")).toBe(true);
    const refs = outcome.operations[0]!.refs!;
    expect(refs[0]).toMatchObject({ kind: "node", path: "src/ui/card.tsx", occurrence: [0] });
    expect(
      refs
        .slice(1)
        .map((ref) => ref.path)
        .sort(),
    ).toEqual(["src/pages/home.tsx", "src/pages/list.tsx", "src/routes.tsx", "src/ui/card.tsx"]);
  });

  test("a shorthand property keeps its key; a destructured declaration renames one binding", () => {
    const from = fixture([
      {
        path: "src/settings.ts",
        source: `export const count = 1;
export const shown = { count };

const settings = { label: "a", size: 2 };
const { label, size } = settings;

export const caption = label + String(size);
`,
      },
    ]);
    const shorthand = applied(from, rename(declaration(from, "src/settings.ts", "count"), "total"));
    expect(textOf(shorthand, "src/settings.ts")).toContain(
      "export const total = 1;\nexport const shown = { count: total };",
    );
    const pattern = applied(
      from,
      rename(declaration(from, "src/settings.ts", "label"), "heading", { binding: "label" }),
    );
    expect(textOf(pattern, "src/settings.ts")).toContain(
      "const { label: heading, size } = settings;",
    );
    expect(textOf(pattern, "src/settings.ts")).toContain(
      "export const caption = heading + String(size);",
    );
  });

  test("a collection declaration keeps its collection name", () => {
    const from = fixture([
      {
        path: "src/db.ts",
        source: `import { collection } from "karst/db";

export const Todos = collection("todos", { title: { type: "text", required: true } });
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/db.ts", "Todos"), "Tasks"));
    expect(textOf(outcome, "src/db.ts")).toContain(`export const Tasks = collection("todos", `);
  });

  test("a component's declarator type resolves in the module scope, not the component's", () => {
    const SOURCE = `type Comp<P> = (props: P) => unknown;
export type T = { title: string };
export const props = { title: "x" };

export const Card: Comp<T> = <T,>(props: T) => <h1>{String(props)}</h1>;

export const Copy: Comp<typeof props> = (props) => <h1>{props.title}</h1>;
`;
    const from = fixture([{ path: "app/card.tsx", source: SOURCE }]);
    // The module type T: its use in Card's declarator renames; the arrow's own T does not.
    const typeRenamed = textOf(
      applied(from, rename(declaration(from, "app/card.tsx", "T"), "Shape")),
      "app/card.tsx",
    );
    expect(typeRenamed).toContain("export type Shape = { title: string };");
    expect(typeRenamed).toContain("export const Card: Comp<Shape> = <T,>(props: T) => {");
    // The module value props: its use in Copy's declarator renames; Copy's parameter does not.
    const valueRenamed = textOf(
      applied(from, rename(declaration(from, "app/card.tsx", "props"), "sample")),
      "app/card.tsx",
    );
    expect(valueRenamed).toContain('export const sample = { title: "x" };');
    expect(valueRenamed).toContain("export const Copy: Comp<typeof sample> = (props) => {");
    expect(valueRenamed).toContain("{props.title}");
    expect(valueRenamed).toContain("{String(props)}");
  });

  test("a .ts generic arrow renames with its <T> spelling kept; print writes <T,>", () => {
    const from = fixture([
      { path: "src/id.ts", source: "export const id = <T>(x: T): T => x;\n" },
      { path: "src/use.ts", source: 'import { id } from "./id";\n\nexport const seven = id(7);\n' },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/id.ts", "id"), "same"));
    expect(textOf(outcome, "src/id.ts")).toBe("export const same = <T>(x: T): T => x;\n");
    expect(textOf(outcome, "src/use.ts")).toBe(
      'import { same } from "./id";\n\nexport const seven = same(7);\n',
    );
    const module = from.project.files.find((file) => file.path === "src/id.ts")!.nf;
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "export const id = <T,>(x: T): T => x;\n",
    );
  });

  test("a module type renamed onto a block-level type's name refuses; elsewhere it renames", () => {
    const from = fixture([
      {
        path: "src/shape.ts",
        source: `export type Size = number;

export function area(x: unknown): Size {
  type Side = number;
  type Spare = string;
  return (x as Side) * 2;
}
`,
      },
    ]);
    // A use of the block-level type would bind to the renamed module type.
    expect(
      refused(run(from, rename(declaration(from, "src/shape.ts", "Size"), "Side"))).diagnostic,
    ).toMatchObject({
      code: "KST_EDIT_OPERATION_REFUSED",
      repair: { params: { reason: "capture" } },
    });
    // An unused one has no use to capture; the result's NF breaks the block-level type rule.
    expect(
      refused(run(from, rename(declaration(from, "src/shape.ts", "Size"), "Spare"))).diagnostic,
    ).toMatchObject({ code: "KST_EDIT_OPERATION_REFUSED" });
    const outcome = applied(from, rename(declaration(from, "src/shape.ts", "Size"), "Extent"));
    expect(textOf(outcome, "src/shape.ts")).toContain("export function area(x: unknown): Extent {");
    expect(textOf(outcome, "src/shape.ts")).toContain("return (x as Side) * 2;");
  });

  test("a function with overload signatures refuses rename; its parameters rename", () => {
    const from = fixture([
      {
        path: "src/twice.ts",
        source: `export function twice(a: string): string;
export function twice(a: number): number;
export function twice(a: string | number): string | number {
  return typeof a === "string" ? a + a : a * 2;
}
`,
      },
    ]);
    const module = from.project.files[0]!.nf;
    const at = module.children.findIndex((node) => node.kind === "FuncDecl");
    const implementation: NfNodeHandleV1 = {
      kind: "node",
      path: "src/twice.ts",
      id: module.children[at]!.id,
      occurrence: [at],
    };
    // The overloads keep their name, so renaming the implementation alone breaks them.
    expect(
      refused(run(from, rename(implementation, "double"))).diagnostic.repair.params,
    ).toMatchObject({ reason: "declaration" });
    // An overload signature binds no name.
    expect(
      refused(run(from, rename(declaration(from, "src/twice.ts", "twice"), "double"))).diagnostic
        .repair.params,
    ).toMatchObject({ reason: "target" });
    const outcome = applied(from, rename(implementation, "value", { parameter: "a" }));
    expect(textOf(outcome, "src/twice.ts")).toContain("export function twice(a: string): string;");
    expect(textOf(outcome, "src/twice.ts")).toContain(
      "export function twice(value: string | number): string | number {",
    );
  });

  test("an enum renames across modules; a member rename refuses KST_SOURCE_OPERATION_INAPPLICABLE", () => {
    const COLORS = "export enum Color { Red = 1, Blue = Color.Red * 2 }\n";
    const from = fixture([
      { path: "src/colors.ts", source: COLORS },
      {
        path: "src/paint.ts",
        source: `import { Color } from "./colors";

export function paint(c: Color): number {
  return c === Color.Blue ? Color[2].length : Color.Red;
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/colors.ts", "Color"), "Hue"));
    expect(textOf(outcome, "src/colors.ts")).toBe(
      "export enum Hue { Red = 1, Blue = Hue.Red * 2 }\n",
    );
    expect(textOf(outcome, "src/paint.ts")).toBe(`import { Hue } from "./colors";

export function paint(c: Hue): number {
  return c === Hue.Blue ? Hue[2].length : Hue.Red;
}
`);
    const enumAt = declaration(from, "src/colors.ts", "Color");
    const module = from.project.files.find((file) => file.path === "src/colors.ts")!.nf;
    const at = enumAt.occurrence![0]!;
    const member = module.children[at]!.children[0]!;
    const memberRename = refused(
      run(
        from,
        rename(
          {
            kind: "node",
            path: "src/colors.ts",
            id: member.id,
            occurrence: [at, 0],
          },
          "Crimson",
        ),
      ),
    );
    expect(memberRename.diagnostic.code).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
  });

  test("a recursive function renames its own calls", () => {
    const from = fixture([
      {
        path: "src/math.ts",
        source: `export function fact(n: number): number {
  return n <= 1 ? 1 : n * fact(n - 1);
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/math.ts", "fact"), "factorial"));
    expect(textOf(outcome, "src/math.ts")).toContain("n * factorial(n - 1)");
    // A parameter of the function's name shadows it: its reads are not recursive uses.
    const shadowed = fixture([
      {
        path: "src/own.ts",
        source: `export function own(own: number): number {
  return own;
}
`,
      },
    ]);
    expect(
      textOf(
        applied(shadowed, rename(declaration(shadowed, "src/own.ts", "own"), "f")),
        "src/own.ts",
      ),
    ).toBe("export function f(own: number): number {\n  return own;\n}\n");
  });

  test("a re-export and a dynamic import's written member and destructured key", () => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}
`,
      },
      { path: "src/index.ts", source: `export { helper } from "./util";\n` },
      {
        path: "src/use.ts",
        source: `import { helper } from "./index";

export const one = helper(1);

export async function two(): Promise<string> {
  return (await import("./util")).helper(2);
}

export async function three(): Promise<string> {
  const { helper } = await import("./util");
  return helper(3);
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/util.ts", "helper"), "format"));
    expect(textOf(outcome, "src/index.ts")).toBe(`export { format } from "./util";\n`);
    const use = textOf(outcome, "src/use.ts");
    expect(use).toContain(`import { format } from "./index";`);
    expect(use).toContain("export const one = format(1);");
    expect(use).toContain(`(await import("./util")).format(2)`);
    expect(use).toContain(`const { format: helper } = await import("./util");`);
    expect(use).toContain("return helper(3);");
    expect(siteKinds(from, outcome)).toEqual([
      "src/util.ts FuncDecl",
      "src/index.ts ImportDecl",
      "src/use.ts ImportDecl",
      "src/use.ts Ident",
      "src/use.ts Member",
      "src/use.ts PatternProp",
    ]);
  });

  test("an exported type, through a type-only import and an import type", () => {
    const from = fixture([
      {
        path: "src/types.ts",
        source: `export interface Item {
  id: string;
}
`,
      },
      {
        path: "src/use.ts",
        source: `import type { Item } from "./types";

export function first(items: Item[]): Item | undefined {
  return items[0];
}

export type Other = import("./types").Item;
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/types.ts", "Item"), "Entry"));
    const use = textOf(outcome, "src/use.ts");
    expect(use).toContain(`import type { Entry } from "./types";`);
    expect(use).toContain("export function first(items: Entry[]): Entry | undefined {");
    expect(use).toContain(`export type Other = import("./types").Entry;`);
  });

  test.each([0, 1])(
    "merged interfaces rename together through either declaration (handle %i)",
    (which) => {
      const from = fixture([
        {
          path: "src/types.ts",
          source: `export interface Item {
  id: string;
}

export interface Item {
  label: string;
}

export const first: Item = { id: "a", label: "b" };
`,
        },
        {
          path: "src/use.ts",
          source: `import type { Item } from "./types";

export function label(item: Item): string {
  return item.label;
}
`,
        },
      ]);
      const module = from.project.files.find((file) => file.path === "src/types.ts")!.nf;
      const at = module.children
        .map((node, index) => (node.kind === "InterfaceDecl" ? index : -1))
        .filter((index) => index >= 0)[which]!;
      const outcome = applied(
        from,
        rename(
          { kind: "node", path: "src/types.ts", id: module.children[at]!.id, occurrence: [at] },
          "Entry",
        ),
      );
      expect(textOf(outcome, "src/types.ts")).toBe(`export interface Entry {
  id: string;
}

export interface Entry {
  label: string;
}

export const first: Entry = { id: "a", label: "b" };
`);
      const use = textOf(outcome, "src/use.ts");
      expect(use).toContain(`import type { Entry } from "./types";`);
      expect(use).toContain("export function label(item: Entry): string {");
    },
  );

  test("a default-exported component: its default import keeps its local", () => {
    const from = fixture([
      {
        path: "src/card.tsx",
        source: `// The card.
function Card() {
  return <p>card</p>;
}

export default Card;
`,
      },
      {
        path: "src/main.tsx",
        source: `import Card from "./card";

export function Main() {
  return <Card />;
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/card.tsx", "Card"), "Tile"));
    expect(outcome.changed.map((entry) => entry.path)).toEqual(["src/card.tsx"]);
    // The declaration's name and `export default Card;` are name edits.
    expect(outcome.changed[0]!.reprinted).toBeUndefined();
    expect(textOf(outcome, "src/card.tsx")).toBe(
      "// The card.\nfunction Tile() {\n  return <p>card</p>;\n}\n\nexport default Tile;\n",
    );
  });

  test("the same name is unchanged", () => {
    const from = cardProject();
    const outcome = applied(from, rename(declaration(from, "src/ui/card.tsx", "Card"), "Card"));
    expect(outcome.operations[0]).toMatchObject({ status: "unchanged", sites: [] });
    expect(outcome.changed).toEqual([]);
  });

  test("a class renames its value and type uses across modules, never a same-named member key", () => {
    const from = fixture([
      {
        path: "src/counter.ts",
        source: `export class Counter {
  Counter = 0;
  increment(): number {
    this.Counter++;
    return this.Counter;
  }
  clone(): Counter {
    return new Counter();
  }
  static create(): Counter {
    return new Counter();
  }
}
`,
      },
      {
        path: "src/use.ts",
        source: `import { Counter } from "./counter";

export class Doubled extends Counter {}

export function make(): Counter {
  const counter: Counter = new Counter();
  counter.increment();
  return counter;
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/counter.ts", "Counter"), "Tally"));
    const counter = textOf(outcome, "src/counter.ts");
    expect(counter).toContain("export class Tally {");
    expect(counter).toContain("  Counter = 0;");
    expect(counter).toContain("this.Counter++;");
    expect(counter).toContain("return this.Counter;");
    expect(counter).toContain("clone(): Tally {");
    expect(counter).toContain("return new Tally();");
    expect(counter).toContain("static create(): Tally {");
    const use = textOf(outcome, "src/use.ts");
    expect(use).toContain(`import { Tally } from "./counter";`);
    expect(use).toContain("export class Doubled extends Tally {}");
    expect(use).toContain("export function make(): Tally {");
    expect(use).toContain("const counter: Tally = new Tally();");
    expect(use).toContain("counter.increment();");
    expect(siteKinds(from, outcome)).toEqual([
      "src/counter.ts ClassDecl",
      "src/counter.ts TypeRef",
      "src/counter.ts Ident",
      "src/counter.ts TypeRef",
      "src/counter.ts Ident",
      "src/use.ts ImportDecl",
      "src/use.ts Ident",
      "src/use.ts TypeRef",
      "src/use.ts TypeRef",
      "src/use.ts Ident",
    ]);
  });
});

describe("rename of a component-local declaration and of a parameter", () => {
  const COUNTER = `import { createSignal, For } from "solid-js";

export function Counter() {
  const [item, setItem] = createSignal("a");
  return (
    <div>
      <button onClick={() => setItem(item() + "b")}>{item()}</button>
      <For each={["x", "y"]}>{(item) => <span>{item}</span>}</For>
    </div>
  );
}
`;

  test("binding picks one name of [item, setItem]; a <For> callback that shadows it is left alone", () => {
    const from = fixture([{ path: "src/counter.tsx", source: COUNTER }]);
    const target = declaration(from, "src/counter.tsx", "item", "Counter");
    expect(refused(run(from, rename(target, "current"))).diagnostic.repair.params).toMatchObject({
      reason: "request-shape",
      field: "binding",
    });
    const outcome = applied(from, rename(target, "current", { binding: "item" }));
    expect(textOf(outcome, "src/counter.tsx")).toBe(
      COUNTER.replace("const [item, setItem]", "const [current, setItem]").replace(
        `setItem(item() + "b")}>{item()}</button>`,
        `setItem(current() + "b")}>{current()}</button>`,
      ),
    );
    expect(siteKinds(from, outcome)).toEqual([
      "src/counter.tsx Ident",
      "src/counter.tsx Ident",
      "src/counter.tsx Ident",
    ]);
  });

  test("a parameter of a module function, and a name of a destructured one", () => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function scale(n: number, by: number): number {
  const twice = (n: number) => n * 2;
  return twice(n) * by + n;
}

export const area = (unit: number, { w, h }: { w: number; h: number }) => unit * w * h;
`,
      },
    ]);
    const simple = applied(
      from,
      rename(declaration(from, "src/util.ts", "scale"), "value", { parameter: "n" }),
    );
    expect(textOf(simple, "src/util.ts"))
      .toContain(`export function scale(value: number, by: number): number {
  const twice = (n: number) => n * 2;
  return twice(value) * by + value;
}`);
    expect(siteKinds(from, simple)).toEqual([
      "src/util.ts Param",
      "src/util.ts Ident",
      "src/util.ts Ident",
    ]);
    const area = declaration(from, "src/util.ts", "area");
    const destructured = applied(from, rename(area, "width", { parameter: "w" }));
    expect(textOf(destructured, "src/util.ts")).toContain(
      "export const area = (unit: number, { w: width, h }: { w: number; h: number }) => unit * width * h;",
    );
    expect(siteKinds(from, destructured)).toEqual(["src/util.ts Ident", "src/util.ts Ident"]);
    // `binding` beside `parameter` may only repeat it.
    expect(
      textOf(applied(from, rename(area, "width", { parameter: "w", binding: "w" })), "src/util.ts"),
    ).toContain("{ w: width, h }");
    expect(
      refused(run(from, rename(area, "width", { parameter: "w", binding: "h" }))).diagnostic,
    ).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: { params: { reason: "request-shape", field: "binding" } },
    });
    expect(
      refused(
        run(from, rename(declaration(from, "src/util.ts", "scale"), "x", { parameter: "missing" })),
      ).diagnostic.repair.params,
    ).toMatchObject({ reason: "target" });
  });

  test("a component's props local and a destructured prop's local", () => {
    const from = fixture([
      {
        path: "src/card.tsx",
        source: `export function Card(props: { title: string }) {
  const size = props.title.length;
  return <h1 title={props.title}>{size}</h1>;
}

export function Box({ title }: { title: string }) {
  return <p>{title}</p>;
}
`,
      },
    ]);
    const props = applied(
      from,
      rename(declaration(from, "src/card.tsx", "Card"), "p", { parameter: "props" }),
    );
    expect(textOf(props, "src/card.tsx")).toContain(`export function Card(p: { title: string }) {
  const size = p.title.length;
  return (
    <h1 title={p.title}>
      {size}
    </h1>
  );
}`);
    expect(siteKinds(from, props)).toEqual([
      "src/card.tsx ComponentPropsParam",
      "src/card.tsx PropRead",
      "src/card.tsx PropRead",
    ]);
    const local = applied(
      from,
      rename(declaration(from, "src/card.tsx", "Box"), "heading", { parameter: "title" }),
    );
    expect(textOf(local, "src/card.tsx"))
      .toContain(`export function Box({ title: heading }: { title: string }) {
  return (
    <p>
      {heading}
    </p>
  );
}`);
    expect(siteKinds(from, local)).toEqual([
      "src/card.tsx ComponentParams",
      "src/card.tsx PropRead",
    ]);
  });
});

describe("rename refusals", () => {
  const params = (outcome: NfOperationsOutcomeV1) => refused(outcome).diagnostic.repair.params;

  test("an unproven site refuses KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference and lists it", () => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}
`,
      },
      {
        path: "src/p.ts",
        source: `export async function load(name: string): Promise<unknown> {
  return import(name);
}
`,
      },
    ]);
    const outcome = refused(
      run(from, rename(declaration(from, "src/util.ts", "helper"), "format")),
    );
    expect(outcome.diagnostic.code).toBe("KST_SOURCE_OPERATION_INAPPLICABLE");
    expect(outcome.diagnostic.repair.params).toMatchObject({
      reason: "unproven-reference",
      sites: ["src/p.ts:2:computed-dynamic-import"],
      siteCount: 1,
    });
  });

  test("a name exported in both namespaces refuses at its imports", () => {
    const from = fixture([
      {
        path: "src/status.ts",
        source: `export const Status = { on: "on" } as const;
export type Status = (typeof Status)[keyof typeof Status];
`,
      },
      {
        path: "src/use.ts",
        source: `import { Status } from "./status";

export const current: Status = Status.on;
`,
      },
    ]);
    expect(
      params(run(from, rename(declaration(from, "src/status.ts", "Status"), "State"))),
    ).toMatchObject({ reason: "unproven-reference", sites: ["src/use.ts:1:merged-name"] });
  });

  test.each([
    { name: "a module binding of the declaring module", target: "helper", to: "other" },
    { name: "a module binding of an importing module", target: "helper", to: "local" },
    {
      name: "a parameter around a renamed use (a renamed declaration onto seed)",
      target: "count",
      to: "seed",
    },
    { name: "a catch variable around a renamed use", target: "count", to: "error" },
  ])("name-collision: $name", ({ target, to }) => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}

export const other = 1;
export const count = 2;

export function grow(seed: number): number {
  return seed + count;
}

export function safe(): number {
  try {
    return count;
  } catch (error) {
    return count + String(error).length;
  }
}
`,
      },
      {
        path: "src/use.ts",
        source: `import { helper } from "./util";

const local = 3;

export const one = helper(local);
`,
      },
    ]);
    const outcome = refused(run(from, rename(declaration(from, "src/util.ts", target), to)));
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "name-collision", name: to });
  });

  test("capture: a nested read of the new name that resolves at module scope", () => {
    const from = fixture([
      {
        path: "src/panel.tsx",
        source: `import { createSignal } from "solid-js";

const limit = 10;

export function Panel() {
  const [size] = createSignal(3);
  const total = () => size() + limit;
  return <p>{total()}</p>;
}
`,
      },
    ]);
    expect(
      params(
        run(
          from,
          rename(declaration(from, "src/panel.tsx", "size", "Panel"), "limit", { binding: "size" }),
        ),
      ),
    ).toMatchObject({ reason: "capture", name: "limit", site: "src/panel.tsx:7" });
    // A global read inside the renamed binding's scope is captured too.
    const global = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): number {
  console.log(n);
  return n;
}
`,
      },
    ]);
    expect(
      params(run(global, rename(declaration(global, "src/util.ts", "helper"), "console"))),
    ).toMatchObject({ reason: "capture", name: "console", site: "src/util.ts:2" });
  });

  test("capture: another module's unbound read that the import repair would bind to the renamed export", () => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): number {
  return n;
}
`,
      },
      {
        path: "src/other.ts",
        source: `export function log(): void {
  console.log("x");
}
`,
      },
    ]);
    expect(
      params(run(from, rename(declaration(from, "src/util.ts", "helper"), "console"))),
    ).toMatchObject({ reason: "capture", name: "console", site: "src/other.ts:2" });
  });

  test("capture: the post-check finds an unresolved type name the renamed type would claim", () => {
    const from = fixture([
      {
        path: "src/types.ts",
        source: `export interface Item {
  id: string;
}
`,
      },
      { path: "src/use.ts", source: `export type Copy = Row;\n` },
    ]);
    expect(
      params(run(from, rename(declaration(from, "src/types.ts", "Item"), "Row"))),
    ).toMatchObject({ reason: "capture", name: "Row", site: "src/use.ts:1" });
  });

  test.each([
    { name: "a component to a lowercase name", source: CARD, target: "Card", to: "card" },
    { name: "a component to an HTTP method name", source: CARD, target: "Card", to: "POST" },
    {
      name: "a function to a component name",
      source: `export function helper(): number {\n  return 1;\n}\n`,
      target: "helper",
      to: "Helper",
    },
    {
      name: "an arrow const to a component name",
      source: `export const helper = () => 1;\n`,
      target: "helper",
      to: "Helper",
    },
  ])("kind-change: $name", ({ source, target, to }) => {
    const from = fixture([{ path: "src/m.tsx", source }]);
    expect(params(run(from, rename(declaration(from, "src/m.tsx", target), to)))).toMatchObject({
      reason: "kind-change",
    });
  });

  test("kind-change: a component-local JSX tag would become an intrinsic element", () => {
    const from = fixture([
      {
        path: "src/list.tsx",
        source: `export function List() {
  const Row = (props: { label: string }) => <li>{props.label}</li>;
  return <ul><Row label="a" /></ul>;
}
`,
      },
    ]);
    expect(
      params(run(from, rename(declaration(from, "src/list.tsx", "Row", "List"), "row"))),
    ).toMatchObject({ reason: "kind-change" });
  });

  test("a plain function may take an HTTP method name outside a route directory, and a value may change case", () => {
    const from = fixture([
      {
        path: "src/m.ts",
        source: `export function handler(): number {
  return 1;
}

export const MAX = 5;
`,
      },
    ]);
    expect(
      textOf(applied(from, rename(declaration(from, "src/m.ts", "handler"), "POST")), "src/m.ts"),
    ).toContain("export function POST()");
    expect(
      textOf(applied(from, rename(declaration(from, "src/m.ts", "MAX"), "max")), "src/m.ts"),
    ).toContain("export const max = 5;");
  });

  test("reserved-export: route and HTTP method names in a route directory", () => {
    const from = fixture([
      {
        path: "src/routes/users.ts",
        source: `export function GET(): Response {
  return new Response("users");
}

export function load(): number {
  return 1;
}
`,
      },
    ]);
    const routing = { routing: { directory: "src/routes", pages: "explicit" as const } };
    expect(
      params(run(from, rename(declaration(from, "src/routes/users.ts", "GET"), "get"), routing)),
    ).toMatchObject({ reason: "reserved-export", name: "GET" });
    expect(
      params(run(from, rename(declaration(from, "src/routes/users.ts", "load"), "POST"), routing)),
    ).toMatchObject({ reason: "reserved-export", name: "POST" });
    expect(
      params(run(from, rename(declaration(from, "src/routes/users.ts", "load"), "route"), routing)),
    ).toMatchObject({ reason: "reserved-export", name: "route" });
  });

  test("reserved-export: a route module that re-exports the binding under its name", () => {
    const from = fixture([
      {
        path: "src/handlers.ts",
        source: `export function list(): Response {
  return new Response("list");
}

export function GET(): Response {
  return new Response("get");
}

export const cfg = { cache: true };
`,
      },
      { path: "src/routes/users.ts", source: `export { list, GET, cfg } from "../handlers";\n` },
      {
        path: "src/use.ts",
        source: `import { cfg, list } from "./handlers";\n\nexport const used = [cfg, list];\n`,
      },
    ]);
    const routing = (pages: "explicit" | "files") => ({
      routing: { directory: "src/routes", pages },
    });
    const at = (name: string) => declaration(from, "src/handlers.ts", name);
    const reserved = (name: string) => ({
      reason: "reserved-export",
      path: "src/routes/users.ts",
      name,
    });
    expect(params(run(from, rename(at("list"), "GET"), routing("explicit")))).toMatchObject(
      reserved("GET"),
    );
    expect(params(run(from, rename(at("GET"), "list"), routing("explicit")))).toMatchObject(
      reserved("GET"),
    );
    expect(params(run(from, rename(at("cfg"), "route"), routing("files")))).toMatchObject(
      reserved("route"),
    );
    // Without a route directory the same rename applies; the renamed binding takes its sorted place.
    const outcome = applied(from, rename(at("list"), "PUT"));
    expect(textOf(outcome, "src/routes/users.ts")).toBe(
      `export { GET, PUT, cfg } from "../handlers";\n`,
    );
    expect(textOf(outcome, "src/use.ts")).toContain(`import { PUT, cfg } from "./handlers";`);
  });

  test("reserved-export: a rename that changes the client entry; renaming the entry itself is allowed", () => {
    const entry = { entryPath: "app/main.tsx" };
    const two = fixture([
      {
        path: "app/main.tsx",
        source: `export function App() {
  return <p>app</p>;
}

export function Other() {
  return <p>other</p>;
}
`,
      },
    ]);
    expect(
      params(run(two, rename(declaration(two, "app/main.tsx", "App"), "Main"), entry)),
    ).toMatchObject({ reason: "reserved-export" });
    const one = fixture([
      {
        path: "app/main.tsx",
        source: `export function App() {
  return <p>app</p>;
}
`,
      },
    ]);
    expect(
      textOf(
        applied(one, rename(declaration(one, "app/main.tsx", "App"), "Main"), entry),
        "app/main.tsx",
      ),
    ).toContain("export function Main()");
  });

  test("request shape: a name that is not an identifier, a prop beside a parameter, a bare collection statement, another operation", () => {
    const from = fixture([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}

export type Text = string;
`,
      },
      {
        path: "src/db.ts",
        source: `import { collection } from "karst/db";

collection("todos", { title: { type: "text", required: true } });
`,
      },
    ]);
    const target = declaration(from, "src/util.ts", "helper");
    // A keyword type cannot be renamed onto, a type or a value.
    expect(
      params(run(from, rename(declaration(from, "src/util.ts", "Text"), "string"))),
    ).toMatchObject({ reason: "invalid-identifier", field: "name" });
    for (const name of ["2x", "class", "a-b", "string", "any", "undefined", "never"]) {
      expect(refused(run(from, rename(target, name))).diagnostic).toMatchObject({
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "invalid-identifier", field: "name" } },
      });
    }
    expect(params(run(from, rename(target, "x", { prop: "n", parameter: "n" })))).toMatchObject({
      reason: "request-shape",
      field: "prop",
    });
    // A prop names a prop of a component.
    expect(params(run(from, rename(target, "x", { prop: "n" })))).toMatchObject({
      reason: "target",
    });
    const module = from.project.files.find((file) => file.path === "src/db.ts")!.nf;
    const bare: NfNodeHandleV1 = {
      kind: "node",
      path: "src/db.ts",
      id: module.children[1]!.id,
      occurrence: [1],
    };
    expect(params(run(from, rename(bare, "Todos")))).toMatchObject({
      reason: "request-shape",
      field: "target",
    });
    const batch = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: from.project.files,
      operations: [rename(target, "format"), { kind: "module.create", path: "src/new.ts" }],
    });
    expect(refused(batch).diagnostic.repair.params).toMatchObject({
      reason: "request-shape",
      field: "kind",
    });
  });
});

describe("rename of a prop", () => {
  const PROPS_CARD = `import { For } from "solid-js";

export function Card(props: { title: string; name: string; user: { name: string }; tags: string[] }) {
  const size = props.title.length;
  const label = (props: { title: string }) => props.title;
  return (
    <article title={props.title}>
      {props.name}
      {props.user.name}
      {label({ title: String(size) })}
      <For each={props.tags}>{(title) => <b>{title}</b>}</For>
    </article>
  );
}
`;
  const USES = [
    {
      path: "src/pages/home.tsx",
      source: `import { Card } from "../ui/card";

export function Home() {
  return (
    <main>
      <Card title="Home" name="a" user={{ name: "u" }} tags={[]} />
      <Card name="b" user={{ name: "v" }} tags={[]} title="Other" />
    </main>
  );
}
`,
    },
    {
      path: "src/pages/list.tsx",
      source: `import { Card as Tile } from "../ui/card";

export function List() {
  return <Tile title="A" name="n" user={{ name: "w" }} tags={["x"]} />;
}
`,
    },
    // A type use does not refuse: the gate's type check owns its consequences.
    {
      path: "src/types.ts",
      source: `import { Card } from "./ui/card";

export type CardView = typeof Card;
`,
    },
  ];
  const project = (card: string = PROPS_CARD, uses = USES) =>
    fixture([{ path: "src/ui/card.tsx", source: card }, ...uses]);
  const target = (from: Fixture, name = "Card") => declaration(from, "src/ui/card.tsx", name);
  const prop = (from: Fixture, old: string, to: string, name?: string) =>
    rename(target(from, name), to, { prop: old });
  const params = (outcome: NfOperationsOutcomeV1) => refused(outcome).diagnostic.repair.params;

  test("a component whose declarator carries its props type refuses coded", () => {
    const typed = project(
      `import type { Component } from "solid-js";

export const Card: Component<{ title: string }> = (props) => <h1>{props.title}</h1>;
`,
      [],
    );
    const outcome = refused(run(typed, prop(typed, "title", "heading")));
    expect(outcome.diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    });
    expect(outcome.diagnostic.message).toMatch(/declarator's type/u);
  });

  test("an inline type: the member, every root read and the attribute at every use, through an aliased import", () => {
    const from = project();
    const outcome = applied(from, prop(from, "title", "heading"));
    // Name rows: only the name tokens change. A nested function's own props parameter shadows the
    // component's, the article's own title attribute is no prop, and the <For> binder named title is no prop read.
    expect(textOf(outcome, "src/ui/card.tsx")).toBe(
      PROPS_CARD.replace("props: { title: string; name", "props: { heading: string; name")
        .replace("const size = props.title.length;", "const size = props.heading.length;")
        .replace("<article title={props.title}>", "<article title={props.heading}>"),
    );
    expect(textOf(outcome, "src/pages/home.tsx")).toBe(
      USES[0]!.source
        .replace(`<Card title="Home"`, `<Card heading="Home"`)
        .replace(`title="Other"`, `heading="Other"`),
    );
    expect(textOf(outcome, "src/pages/list.tsx")).toBe(
      USES[1]!.source.replace(`<Tile title="A"`, `<Tile heading="A"`),
    );
    expect(outcome.changed.every((entry) => entry.reprinted === undefined)).toBe(true);
    expect(siteKinds(from, outcome)).toEqual([
      "src/ui/card.tsx ComponentDecl",
      "src/pages/home.tsx Element",
      "src/pages/home.tsx Element",
      "src/pages/list.tsx Element",
    ]);
    expect(outcome.operations[0]!.sites!.every((site) => site.change.kind === "node")).toBe(true);
    expect(outcome.operations[0]!.refs![0]).toMatchObject({
      kind: "node",
      path: "src/ui/card.tsx",
      occurrence: [1],
    });
  });

  test("only the root changes: renaming name leaves props.user.name and the user attribute's name alone", () => {
    const from = project();
    const outcome = applied(from, prop(from, "name", "label"));
    const card = textOf(outcome, "src/ui/card.tsx");
    expect(card).toContain("title: string; label: string; user: { name: string }");
    expect(card).toContain("{props.label}");
    expect(card).toContain("{props.user.name}");
    expect(textOf(outcome, "src/pages/list.tsx")).toContain(
      `<Tile title="A" label="n" user={{ name: "w" }} tags={["x"]} />`,
    );
  });

  test("a same-module type alias and interface; destructured props keep their locals", () => {
    const alias = project(
      `type CardProps = { title: string; size: number };

export function Card({ title: heading, size }: CardProps) {
  return <h1 title={heading}>{size}</h1>;
}
`,
      [USES[1]!].map((use) => ({
        ...use,
        source: `import { Card as Tile } from "../ui/card";

export function List() {
  return <Tile title="A" size={1} />;
}
`,
      })),
    );
    const keyed = applied(alias, prop(alias, "title", "caption"));
    // A destructured read spells its local, not the prop: the read has no name token, so the component is reprinted.
    expect(textOf(keyed, "src/ui/card.tsx")).toContain(
      "type CardProps = { caption: string; size: number };",
    );
    expect(textOf(keyed, "src/ui/card.tsx")).toContain(
      "export function Card({ caption: heading, size }: CardProps) {",
    );
    expect(textOf(keyed, "src/ui/card.tsx")).toContain("<h1 title={heading}>");
    expect(textOf(keyed, "src/pages/list.tsx")).toContain(`<Tile caption="A" size={1} />`);
    expect(siteKinds(alias, keyed)).toEqual([
      "src/ui/card.tsx ComponentDecl",
      "src/ui/card.tsx TypeAliasDecl",
      "src/pages/list.tsx Element",
    ]);
    const shorthand = applied(alias, prop(alias, "size", "count"));
    expect(textOf(shorthand, "src/ui/card.tsx")).toContain(
      "export function Card({ title: heading, count: size }: CardProps) {",
    );

    const iface = project(
      `interface CardProps {
  title: string;
}

export function Card(props: CardProps) {
  return <h1>{props.title}</h1>;
}
`,
      [],
    );
    // An interface member's rename is a name edit too.
    const member = applied(iface, prop(iface, "title", "heading"));
    expect(textOf(member, "src/ui/card.tsx")).toBe(`interface CardProps {
  heading: string;
}

export function Card(props: CardProps) {
  return <h1>{props.heading}</h1>;
}
`);
  });

  test("a props type that is shared, extends a type or is not the module's refuses KST_SOURCE_OPERATION_INAPPLICABLE target", () => {
    const shared = project(
      `export type CardProps = { title: string };

export function Card(props: CardProps) {
  return <h1>{props.title}</h1>;
}
`,
      [
        {
          path: "src/sample.ts",
          source: `import type { CardProps } from "./ui/card";

export const sample: CardProps = { title: "" };
`,
        },
      ],
    );
    expect(refused(run(shared, prop(shared, "title", "heading"))).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: {
        params: { reason: "target", sites: ["src/sample.ts:1:import", "src/sample.ts:3:type"] },
      },
    });
    const extending = project(
      `interface Base {
  id: string;
}

interface CardProps extends Base {
  title: string;
}

export function Card(props: CardProps) {
  return <h1>{props.title}</h1>;
}
`,
      [],
    );
    expect(params(run(extending, prop(extending, "title", "heading")))).toMatchObject({
      reason: "target",
    });
    const merged = project(
      `interface CardProps {
  title: string;
}

interface CardProps {
  size: number;
}

export function Card(props: CardProps) {
  return <h1>{props.title}</h1>;
}
`,
      [],
    );
    expect(params(run(merged, prop(merged, "title", "heading")))).toMatchObject({
      reason: "target",
    });
    const intersection = project(
      `type A = { title: string };

export function Card(props: A & { size: number }) {
  return <h1>{props.title}</h1>;
}
`,
      [],
    );
    expect(params(run(intersection, prop(intersection, "title", "heading")))).toMatchObject({
      reason: "target",
    });
    const generic = project(
      `type CardProps<T> = { title: T };

export function Card(props: CardProps<string>) {
  return <h1>{props.title}</h1>;
}
`,
      [],
    );
    expect(params(run(generic, prop(generic, "title", "heading")))).toMatchObject({
      reason: "target",
    });
    const imported = project(
      `import type { CardProps } from "./props";

export function Card(props: CardProps) {
  return <h1>{props.title}</h1>;
}
`,
      [{ path: "src/ui/props.ts", source: "export type CardProps = { title: string };\n" }],
    );
    expect(params(run(imported, prop(imported, "title", "heading")))).toMatchObject({
      reason: "target",
    });
  });

  test("uses through a default import and a barrel re-export; reads in an effect and a handler", () => {
    const from = fixture([
      {
        path: "src/ui/card.tsx",
        source: `import { createEffect } from "solid-js";

export function Card(props: { title: string }) {
  createEffect(() => console.log(props.title));
  return <button onClick={() => alert(props.title)}>{props.title}</button>;
}

export default Card;
`,
      },
      { path: "src/ui/index.ts", source: `export { Card } from "./card";\n` },
      {
        path: "src/pages/home.tsx",
        source: `import Tile from "../ui/card";
import { Card } from "../ui/index";

export function Home() {
  return <main><Tile title="Home" /><Card title="Barrel" /></main>;
}
`,
      },
    ]);
    const outcome = applied(from, prop(from, "title", "heading"));
    expect(textOf(outcome, "src/ui/card.tsx")).toBe(`import { createEffect } from "solid-js";

export function Card(props: { heading: string }) {
  createEffect(() => console.log(props.heading));
  return <button onClick={() => alert(props.heading)}>{props.heading}</button>;
}

export default Card;
`);
    expect(textOf(outcome, "src/pages/home.tsx")).toContain(
      `<main><Tile heading="Home" /><Card heading="Barrel" /></main>`,
    );
    // The barrel names the component, not its props: it is unchanged.
    expect(outcome.changed.map((entry) => entry.path).sort()).toEqual([
      "src/pages/home.tsx",
      "src/ui/card.tsx",
    ]);
  });

  test("a prop name need not be a binding name: default and class", () => {
    const from = project();
    const outcome = applied(from, prop(from, "title", "default"));
    expect(textOf(outcome, "src/ui/card.tsx")).toContain("props: { default: string; name");
    expect(textOf(outcome, "src/ui/card.tsx")).toContain("const size = props.default.length;");
    expect(textOf(outcome, "src/pages/list.tsx")).toContain(`<Tile default="A"`);
    const destructured = project(
      `export function Card({ title }: { title: string }) {
  return <h1>{title}</h1>;
}
`,
      [],
    );
    expect(
      textOf(applied(destructured, prop(destructured, "title", "class")), "src/ui/card.tsx"),
    ).toContain("export function Card({ class: title }: { class: string }) {");
  });

  test("an absent prop refuses KST_SOURCE_OPERATION_INAPPLICABLE target; children and ref refuse KST_SOURCE_REQUEST_INVALID; the same name is unchanged", () => {
    const from = project();
    expect(refused(run(from, prop(from, "missing", "other"))).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    });
    expect(params(run(from, prop(from, "children", "body")))).toMatchObject({
      reason: "request-shape",
      field: "prop",
    });
    expect(params(run(from, prop(from, "title", "ref")))).toMatchObject({
      reason: "request-shape",
      field: "name",
    });
    expect(params(run(from, prop(from, "title", "a-b")))).toMatchObject({
      reason: "invalid-identifier",
      field: "name",
    });
    expect(params(run(from, prop(from, "title", "className")))).toMatchObject({
      reason: "invalid-identifier",
      field: "name",
    });
    const same = applied(from, prop(from, "title", "title"));
    expect(same.operations[0]).toMatchObject({ status: "unchanged", sites: [] });
    expect(same.changed).toEqual([]);
  });

  test("a spread at a use, a value use and the props local used whole refuse KST_SOURCE_OPERATION_INAPPLICABLE unproven-reference", () => {
    const spread = project(PROPS_CARD, [
      {
        path: "src/pages/home.tsx",
        source: `import { Card } from "../ui/card";

const rest = { title: "x" };

export function Home() {
  return <Card {...rest} name="a" user={{ name: "u" }} tags={[]} />;
}
`,
      },
    ]);
    expect(refused(run(spread, prop(spread, "title", "heading"))).diagnostic).toMatchObject({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "unproven-reference", sites: ["src/pages/home.tsx:6:spread"] } },
    });
    const value = project(PROPS_CARD, [
      {
        path: "src/routes.tsx",
        source: `import { Card } from "./ui/card";

export const cards = [Card];
`,
      },
    ]);
    expect(params(run(value, prop(value, "title", "heading")))).toMatchObject({
      reason: "unproven-reference",
      sites: ["src/routes.tsx:3:value"],
    });
    const dynamic = project(PROPS_CARD, [
      {
        path: "src/view.tsx",
        source: `import { Dynamic } from "solid-js/web";
import { Card } from "./ui/card";

export function View() {
  return <Dynamic component={Card} title="x" />;
}
`,
      },
    ]);
    expect(params(run(dynamic, prop(dynamic, "title", "heading")))).toMatchObject({
      reason: "unproven-reference",
      sites: ["src/view.tsx:5:value"],
    });
    const lazy = project(
      `${PROPS_CARD}
export default Card;
`,
      [
        {
          path: "src/lazy.tsx",
          source: `import { lazy } from "solid-js";

export const LazyCard = lazy(() => import("./ui/card"));
`,
        },
      ],
    );
    expect(params(run(lazy, prop(lazy, "title", "heading")))).toMatchObject({
      reason: "unproven-reference",
      sites: ["src/lazy.tsx:3:value"],
    });
    for (const body of [
      "const { title } = props;",
      `const [local] = splitProps(props, ["title"]);`,
      "const all = { ...props };",
      "const passed = String(props);",
      `const indexed = props["title"];`,
      "const chained = props?.title;",
    ]) {
      const whole = project(
        PROPS_CARD.replace("  const size", `  ${body}\n  const size`).replace(
          `import { For } from "solid-js";`,
          `import { For, splitProps } from "solid-js";`,
        ),
        [],
      );
      expect(params(run(whole, prop(whole, "title", "heading")))).toMatchObject({
        reason: "unproven-reference",
        sites: ["src/ui/card.tsx:4:props"],
      });
    }
  });

  test.each([
    { name: "the props type already has the member", old: "title", to: "name" },
    {
      name: "the component already reads the name",
      old: "title",
      to: "extra",
      read: "{props.extra}",
    },
    { name: "a use already passes the name", old: "title", to: "data", passes: true },
  ])("name-collision: $name", ({ old, to, read, passes }) => {
    const card =
      read === undefined
        ? PROPS_CARD
        : PROPS_CARD.replace("{props.name}", `{props.name}\n      ${read}`);
    const uses =
      passes === true
        ? [{ ...USES[1]!, source: USES[1]!.source.replace(`title="A"`, `title="A" data="d"`) }]
        : USES;
    const outcome = refused(run(project(card, uses), prop(project(card, uses), old, to)));
    expect(outcome.diagnostic.code).toBe("KST_EDIT_OPERATION_REFUSED");
    expect(outcome.diagnostic.repair.params).toMatchObject({ reason: "name-collision", name: to });
  });

  test("capture: the new name is an enclosing <For> binder at a prop read", () => {
    const from = project(
      `import { For } from "solid-js";

export function Card(props: { title: string; tags: string[] }) {
  return <For each={props.tags}>{(tag) => <b>{props.title}{tag}</b>}</For>;
}
`,
      [],
    );
    expect(params(run(from, prop(from, "title", "tag")))).toMatchObject({
      reason: "capture",
      name: "tag",
      site: "src/ui/card.tsx:4",
    });
  });
});

describe("rename of a directive", () => {
  test("a use: directive is a read of its binding: the attribute's name follows the rename", () => {
    const from = fixture([
      {
        path: "src/tip.ts",
        source:
          'export function tip(element: Element) {\n  element.setAttribute("title", "tip");\n}\n',
      },
      {
        path: "src/page.tsx",
        source: `import { tip } from "./tip";

export function Page() {
  return (
    <main>
      <i use:tip>a</i>
    </main>
  );
}
`,
      },
    ]);
    const outcome = applied(from, rename(declaration(from, "src/tip.ts", "tip"), "tooltip"));
    expect(textOf(outcome, "src/page.tsx")).toBe(`import { tooltip } from "./tip";

export function Page() {
  return (
    <main>
      <i use:tooltip>a</i>
    </main>
  );
}
`);
    expect(siteKinds(from, outcome)).toEqual([
      "src/tip.ts FuncDecl",
      "src/page.tsx ImportDecl",
      "src/page.tsx Attr",
    ]);
  });
});
