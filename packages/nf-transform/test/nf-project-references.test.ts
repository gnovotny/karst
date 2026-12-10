import { describe, expect, test } from "vitest";

import { nodeAtPath } from "@karst/nf-core";
import { normalizeProjectModulesSync, type NormFile, type ProjectSource } from "../src/index";
import {
  nfSiteLinesV1,
  nfSiteLineV1,
  projectReferencesV1,
  type NfBindingRefV1,
  type NfProjectReferencesV1,
} from "../src/nf-operations/project-references";
import { referenceSites } from "../src/nf-operations/scope";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const normalize = (sources: ProjectSource): readonly NormFile[] =>
  normalizeProjectModulesSync(sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  }).files;

const moduleBinding = (
  path: string,
  name: string,
  namespace: "value" | "type" = "value",
): NfBindingRefV1 => ({ path, scope: [], name, namespace });

/** `module kind renamed` per site, the declaration first, then module path and walk order. */
const summary = (result: NfProjectReferencesV1): string[] =>
  result.sites.map(
    (site) => `${site.path} ${site.kind}${site.renamed ? "" : " kept"}${site.prop ? " prop" : ""}`,
  );

const CARD = `export function Card(props: { title: string }) {
  return <h1>{props.title}</h1>;
}
`;

describe("projectReferencesV1", () => {
  test("a component used across modules: imports, tags, an aliased import and a route table", () => {
    const files = normalize([
      { path: "src/ui/card.tsx", source: CARD },
      {
        path: "src/pages/home.tsx",
        source: `import { Card } from "../ui/card";

export function Home() {
  return <main><Card title="New" /><Card title="Old" /></main>;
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
        source: `import { Card } from "./ui/card";

export const table = [{ path: "/card", component: Card }];
`,
      },
    ]);
    const result = projectReferencesV1({ files, target: moduleBinding("src/ui/card.tsx", "Card") });
    expect(summary(result)).toEqual([
      "src/ui/card.tsx declaration",
      "src/pages/home.tsx import",
      "src/pages/home.tsx jsx",
      "src/pages/home.tsx jsx",
      // The imported name changes; the local `Tile` and its uses keep their spelling.
      "src/pages/list.tsx import",
      "src/pages/list.tsx jsx kept",
      "src/routes.tsx import",
      "src/routes.tsx value",
    ]);
    expect(result.unproven).toEqual([]);
  });

  test("a use: directive is a value use of its binding, at its attribute", () => {
    const files = normalize([
      {
        path: "src/tip.ts",
        source: "export function tip(element: Element) {\n  element.remove();\n}\n",
      },
      {
        path: "src/page.tsx",
        source: `import { tip } from "./tip";

function local(element: Element) {
  element.remove();
}

export function Page() {
  return <main><i use:tip>a</i><b use:local>b</b></main>;
}
`,
      },
    ]);
    const result = projectReferencesV1({ files, target: moduleBinding("src/tip.ts", "tip") });
    expect(summary(result)).toEqual([
      "src/tip.ts declaration",
      "src/page.tsx import",
      "src/page.tsx value",
    ]);
    const page = files.find((file) => file.path === "src/page.tsx")!;
    expect(nodeAtPath(page.nf, result.sites[2]!.occurrence)).toMatchObject({
      kind: "Attr",
      atoms: ["use:tip"],
    });
    expect(
      referenceSites(page.nf, new Set(["tip"]))
        .filter((site) => site.name === "local")
        .map((site) => site.binder),
    ).toEqual([[]]);
  });

  test("a const alias is a value use of the binding; the alias's own uses are not", () => {
    const files = normalize([
      {
        path: "src/ui/card.tsx",
        source: `${CARD}
const Tile = Card;

export const views = [Tile, Tile];
`,
      },
    ]);
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/ui/card.tsx", "Card") })),
    ).toEqual(["src/ui/card.tsx declaration", "src/ui/card.tsx value"]);
  });

  test("calls through aliased and default imports are uses whose spelling is kept", () => {
    const files = normalize([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}
`,
      },
      {
        path: "src/card.tsx",
        source: `export default function Card() {
  return <p>card</p>;
}
`,
      },
      {
        path: "src/main.tsx",
        source: `import { helper as h } from "./util";
import Card from "./card";

export function Main() {
  return <div>{h(1)}<Card /></div>;
}
`,
      },
    ]);
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/util.ts", "helper") })),
    ).toEqual(["src/util.ts declaration", "src/main.tsx import", "src/main.tsx call kept"]);
    // A default import names `default`: nothing it spells changes.
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/card.tsx", "Card") })),
    ).toEqual(["src/card.tsx declaration", "src/main.tsx import kept", "src/main.tsx jsx kept"]);
  });

  test("a shadowing local of the same name is not a use", () => {
    const files = normalize([
      { path: "src/ui/card.tsx", source: CARD },
      {
        path: "src/page.tsx",
        source: `import { Card } from "./ui/card";

export function Page() {
  const show = (Card: string) => Card.length;
  return <div>{show("x")}<Card title="t" /></div>;
}
`,
      },
    ]);
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/ui/card.tsx", "Card") })),
    ).toEqual(["src/ui/card.tsx declaration", "src/page.tsx import", "src/page.tsx jsx"]);
  });

  test("a type used through a type-only import, an annotation and an import type", () => {
    const files = normalize([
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
    expect(
      summary(
        projectReferencesV1({ files, target: moduleBinding("src/types.ts", "Item", "type") }),
      ),
    ).toEqual([
      "src/types.ts declaration",
      "src/use.ts import",
      "src/use.ts type",
      "src/use.ts type",
      "src/use.ts type",
    ]);
  });

  test("a re-export is a site, and imports routed through it name the binding", () => {
    const files = normalize([
      { path: "src/ui/card.tsx", source: CARD },
      { path: "src/ui/index.ts", source: `export { Card } from "./card";\n` },
      {
        path: "src/page.tsx",
        source: `import { Card } from "./ui/index";

export function Page() {
  return <Card title="t" />;
}
`,
      },
    ]);
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/ui/card.tsx", "Card") })),
    ).toEqual([
      "src/ui/card.tsx declaration",
      "src/page.tsx import",
      "src/page.tsx jsx",
      "src/ui/index.ts re-export",
    ]);
  });

  test("dynamic imports: written members and destructured keys are proven, other uses are not", () => {
    const util = {
      path: "src/util.ts",
      source: `export function helper(n: number): string {
  return String(n);
}
`,
    };
    const files = normalize([
      util,
      {
        path: "src/load.ts",
        source: `export async function a(): Promise<string> {
  const { helper } = await import("./util");
  return helper(1);
}

export async function b(): Promise<string> {
  return (await import("./util")).helper(2);
}

export async function c(): Promise<unknown> {
  return import("./util");
}
`,
      },
    ]);
    const result = projectReferencesV1({ files, target: moduleBinding("src/util.ts", "helper") });
    expect(summary(result)).toEqual([
      "src/util.ts declaration",
      "src/load.ts import",
      "src/load.ts value",
    ]);
    expect(result.unproven.map((site) => `${site.path} ${site.reason}`)).toEqual([
      "src/load.ts dynamic-import",
    ]);
  });

  test("lazy(() => import()) reads only the default export", () => {
    const files = normalize([
      {
        path: "src/page.tsx",
        source: `export function helper(): string {
  return "h";
}

export default function Page() {
  return <p>{helper()}</p>;
}
`,
      },
      {
        path: "src/app.tsx",
        source: `import { lazy } from "solid-js";

const LazyPage = lazy(() => import("./page"));

export function App() {
  return <LazyPage />;
}
`,
      },
    ]);
    const helper = projectReferencesV1({ files, target: moduleBinding("src/page.tsx", "helper") });
    expect(summary(helper)).toEqual(["src/page.tsx declaration", "src/page.tsx call"]);
    expect(helper.unproven).toEqual([]);
    const page = projectReferencesV1({ files, target: moduleBinding("src/page.tsx", "Page") });
    expect(summary(page)).toEqual(["src/page.tsx declaration", "src/app.tsx value kept"]);
    expect(page.unproven).toEqual([]);
  });

  test("a computed import(), a namespace import type and an unresolved type name are unproven", () => {
    const files = normalize([
      {
        path: "src/util.ts",
        source: `export function helper(n: number): string {
  return String(n);
}

export interface Item {
  id: string;
}
`,
      },
      {
        path: "src/p.ts",
        source: `export async function load(name: string): Promise<unknown> {
  return import(name);
}

export type Module = typeof import("./util");
export type Helper = typeof import("./util").helper;
export type Row = Item;
`,
      },
    ]);
    const helper = projectReferencesV1({ files, target: moduleBinding("src/util.ts", "helper") });
    expect(summary(helper)).toEqual(["src/util.ts declaration", "src/p.ts type"]);
    expect(helper.unproven.map((site) => site.reason)).toEqual([
      "computed-dynamic-import",
      "import-type-namespace",
    ]);
    const item = projectReferencesV1({
      files,
      target: moduleBinding("src/util.ts", "Item", "type"),
    });
    expect(item.unproven.map((site) => site.reason)).toEqual([
      "unresolved",
      "computed-dynamic-import",
    ]);
  });

  test("a binding that is not exported is only searched in its own module", () => {
    const files = normalize([
      {
        path: "src/a.ts",
        source: `function local(): number {
  return 1;
}

export const value = local() + local();
`,
      },
      {
        path: "src/b.ts",
        source: `export function local(): number {
  return 2;
}
`,
      },
    ]);
    expect(
      summary(projectReferencesV1({ files, target: moduleBinding("src/a.ts", "local") })),
    ).toEqual(["src/a.ts declaration", "src/a.ts call", "src/a.ts call"]);
  });

  test("a component-local signal: its uses inside the component, not a shadowing callback parameter", () => {
    const source = `import { createSignal, For } from "solid-js";

export function Counter() {
  const [count, setCount] = createSignal(0);
  return <div>
    <button onClick={() => setCount(count() + 1)}>{count()}</button>
    <For each={[1, 2]}>{(count) => <span>{count}</span>}</For>
  </div>;
}
`;
    const files = normalize([{ path: "src/counter.tsx", source }]);
    const module = files[0]!.nf;
    const first = referenceSites(module, new Set(["createSignal", "For"]), true).find(
      (site) => site.name === "count",
    )!;
    const result = projectReferencesV1({
      files,
      target: {
        path: "src/counter.tsx",
        scope: first.binder as number[],
        name: "count",
        namespace: "value",
      },
    });
    expect(summary(result)).toEqual([
      "src/counter.tsx declaration",
      "src/counter.tsx call",
      "src/counter.tsx call",
    ]);
    expect(nodeAtPath(module, result.sites[0]!.occurrence)?.kind).toBe("Ident");
  });

  test("a parameter: its uses in its function", () => {
    const files = normalize([
      {
        path: "src/util.ts",
        source: `export function scale(n: number, by: number): number {
  const twice = (n: number) => n * 2;
  return twice(n) * by + n;
}
`,
      },
    ]);
    const result = projectReferencesV1({
      files,
      target: { path: "src/util.ts", scope: [0], name: "n", namespace: "value" },
    });
    expect(summary(result)).toEqual([
      "src/util.ts declaration",
      "src/util.ts value",
      "src/util.ts value",
    ]);
  });

  test("a recursive read of a function or component is a use; a parameter or prop local of its name shadows it", () => {
    const files = normalize([
      {
        path: "src/a.tsx",
        source: `export function fact(n: number): number {
  return n <= 1 ? 1 : n * fact(n - 1);
}

export function Tree(props: { depth: number }) {
  return <div>{props.depth > 0 ? <Tree depth={props.depth - 1} /> : null}</div>;
}

export function own(own: number): number {
  return own;
}

export function Slot({ Slot }: { Slot: () => unknown }) {
  return <section><Slot /></section>;
}

export function Leaf(Leaf: { depth: number }) {
  return <p>{Leaf.depth}</p>;
}
`,
      },
    ]);
    const of = (name: string) =>
      summary(projectReferencesV1({ files, target: moduleBinding("src/a.tsx", name) }));
    expect(of("fact")).toEqual(["src/a.tsx declaration", "src/a.tsx call"]);
    expect(of("Tree")).toEqual(["src/a.tsx declaration", "src/a.tsx jsx"]);
    expect(of("own")).toEqual(["src/a.tsx declaration"]);
    expect(of("Slot")).toEqual(["src/a.tsx declaration"]);
    expect(of("Leaf")).toEqual(["src/a.tsx declaration"]);
  });

  test("a name that the declaring module binds in both namespaces is unproven at its imports", () => {
    const files = normalize([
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
    const result = projectReferencesV1({ files, target: moduleBinding("src/status.ts", "Status") });
    expect(result.unproven.map((site) => `${site.path} ${site.reason}`)).toEqual([
      "src/use.ts merged-name",
    ]);
  });

  test("a target the module does not bind throws", () => {
    const files = normalize([{ path: "src/ui/card.tsx", source: CARD }]);
    expect(() =>
      projectReferencesV1({ files, target: moduleBinding("src/ui/card.tsx", "Missing") }),
    ).toThrow(/binds no value/);
  });
});

describe("nfSiteLinesV1", () => {
  test("names each site's line as nfSiteLineV1 does, and 0 without authenticated source", () => {
    const files = normalize([
      { path: "src/ui/card.tsx", source: CARD },
      {
        path: "src/pages/home.tsx",
        source: `import { Card } from "../ui/card";

export function Home() {
  return (
    <main>
      <Card title="New" />
      <Card
        title="Old"
      />
    </main>
  );
}
`,
      },
    ]);
    const home = files.find((file) => file.path === "src/pages/home.tsx")!;
    const sites = projectReferencesV1({
      files,
      target: moduleBinding("src/ui/card.tsx", "Card"),
    }).sites.filter((site) => site.path === home.path);
    const lines = nfSiteLinesV1(home);
    expect(sites.map((site) => lines(site.occurrence))).toEqual([1, 6, 7]);
    expect(sites.map((site) => nfSiteLineV1(home, site.occurrence))).toEqual([1, 6, 7]);
    // A copy of a normalized file carries no authenticated source text.
    const copy = nfSiteLinesV1({ ...home });
    expect(sites.map((site) => copy(site.occurrence))).toEqual([0, 0, 0]);
    expect(nfSiteLinesV1(undefined)([])).toBe(0);
  });

  test("CRLF, a lone CR and astral text: only LF breaks a line, and both forms agree", () => {
    const home = (source: string) =>
      normalize([
        { path: "src/ui/card.tsx", source: CARD },
        { path: "src/pages/home.tsx", source },
      ]);
    const linesOf = (source: string): number[] => {
      const files = home(source);
      const file = files.find((each) => each.path === "src/pages/home.tsx")!;
      const sites = projectReferencesV1({
        files,
        target: moduleBinding("src/ui/card.tsx", "Card"),
      }).sites.filter((site) => site.path === file.path);
      const lines = nfSiteLinesV1(file);
      const many = sites.map((site) => lines(site.occurrence));
      expect(sites.map((site) => nfSiteLineV1(file, site.occurrence))).toEqual(many);
      return many;
    };
    const body = (eol: string, text: string) =>
      [
        `import { Card } from "../ui/card";`,
        `export const a = "${text}";`,
        "export function Home() {",
        `  return <main><Card title="${text}" />`,
        `    <Card title="b" /></main>;`,
        "}",
        "",
      ].join(eol);
    expect(linesOf(body("\n", "x"))).toEqual([1, 4, 5]);
    expect(linesOf(body("\r\n", "x"))).toEqual([1, 4, 5]);
    // Astral and multi-byte text before a site moves no line: offsets are UTF-16 units. Byte
    // offsets would run this text's 80-odd extra bytes past the last site's short line.
    expect(linesOf(body("\n", `${"\u{1F600}".repeat(20)}é漢`))).toEqual([1, 4, 5]);
    // A lone CR breaks no row in the viewer (it splits on LF), so it starts no line here.
    expect(linesOf(body("\n", "x").replace("\nexport function", "\rexport function"))).toEqual([
      1, 3, 4,
    ]);
  });
});
