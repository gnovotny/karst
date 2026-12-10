import { describe, expect, it } from "vitest";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { forEachChild, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModulesSync, type NormFile } from "@karst/nf-transform";
import { repositoryInstalledPackageTypes } from "../../authoring/test/installed-package-types-fixture.js";
import { DEFAULT_KARST_ENTRY_MODULE } from "../src/definition.js";
import { executeProjectNfOperationsOnV1 } from "../src/project-nf-authoring.js";
import { nfTypeRangesV1, sourceTypePortV1 } from "../src/source-type-port.js";

const PATH = "src/Card.tsx";

const normalize = (source: string): NormFile =>
  normalizeProjectModulesSync([{ path: PATH, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  }).files[0]!;

/** The path of the `occurrence`-th node of `kind` whose atoms start with `atoms`, in walk order. */
function pathOf(
  file: NormFile,
  kind: string,
  atoms: readonly string[],
  occurrence = 0,
): readonly number[] {
  const found: (readonly number[])[] = [];
  const walk = (node: NormNode, path: readonly number[]): void => {
    if (node.kind === kind && atoms.every((atom, index) => node.atoms[index] === atom))
      found.push(path);
    forEachChild(node, (child, index) => walk(child, [...path, index]));
  };
  walk(file.nf, []);
  if (found[occurrence] === undefined)
    throw new Error(`no ${kind} ${atoms.join(".")} #${occurrence}`);
  return found[occurrence]!;
}

/** The range of `name` inside the first match of `marker`. */
const rangeAt = (source: string, marker: string, name: string) => {
  const start = source.indexOf(marker) + marker.indexOf(name);
  return { start, end: start + name.length };
};

describe("typeOf port ranges", () => {
  const annotated =
    'import { createSignal, For } from "solid-js";\n' +
    "export function Card(props: { user: { name: string }; items: string[] }) {\n" +
    "  const [count] = createSignal(0);\n" +
    "  return <div><p>{props.user.name}{count()}</p><For each={props.items}>{(item) => <i>{item}</i>}</For></div>;\n}\n";

  it("maps a prop root inside props.user.name to user's range, and the props parameter alone to its name", () => {
    const file = normalize(annotated);
    const props = pathOf(file, "ComponentPropsParam", ["props"]);
    expect(nfTypeRangesV1(file, props, [pathOf(file, "PropRead", ["user", "name"])])).toEqual([
      rangeAt(annotated, "props.user.name", "user"),
    ]);
    expect(nfTypeRangesV1(file, props, [])).toEqual([rangeAt(annotated, "props:", "props")]);
  });

  it("maps uses to their identifier ranges, and a binder without uses to its declaring name", () => {
    const file = normalize(annotated);
    // A destructured const and a read of it.
    const count = pathOf(file, "Ident", ["count"]);
    expect(nfTypeRangesV1(file, count, [pathOf(file, "Ident", ["count"], 1)])).toEqual([
      rangeAt(annotated, "count()", "count"),
    ]);
    expect(nfTypeRangesV1(file, count, [])).toEqual([rangeAt(annotated, "[count]", "count")]);
    // A <For> item parameter and its read, which lowers to a PropRead that starts at the item.
    const item = pathOf(file, "Param", ["item"]);
    expect(nfTypeRangesV1(file, item, [pathOf(file, "PropRead", ["item"])])).toEqual([
      rangeAt(annotated, "{item}", "item"),
    ]);
    expect(nfTypeRangesV1(file, item, [])).toEqual([rangeAt(annotated, "(item)", "item")]);
  });

  it("maps a destructured prop read to the local it starts with", () => {
    const source =
      "export function Card({ user: person }: { user: { name: string } }) {\n" +
      "  return <div><p>{person.name}</p></div>;\n}\n";
    const file = normalize(source);
    const params = pathOf(file, "ComponentParams", []);
    expect(nfTypeRangesV1(file, params, [pathOf(file, "PropRead", ["user", "name"])])).toEqual([
      rangeAt(source, "person.name", "person"),
    ]);
    // Destructured parameters bind several names: without a use, none is the capture's.
    expect(() => nfTypeRangesV1(file, params, [])).toThrow(/names no single binding/u);
  });

  it("maps a class declaration binder to its name", () => {
    const source =
      "export class Counter {\n  value = 0;\n}\nexport const counter = new Counter();\n";
    const file = normalizeProjectModulesSync([{ path: "src/model.ts", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    }).files[0]!;
    const counter = pathOf(file, "ClassDecl", ["Counter"]);
    expect(nfTypeRangesV1(file, counter, [pathOf(file, "Ident", ["Counter"])])).toEqual([
      rangeAt(source, "new Counter", "Counter"),
    ]);
    expect(nfTypeRangesV1(file, counter, [])).toEqual([
      rangeAt(source, "class Counter", "Counter"),
    ]);
  });

  it("answers the type lookup's type for the mapped ranges", () => {
    const file = normalize(annotated);
    const typeOf = sourceTypePortV1([file], undefined);
    expect(
      typeOf({
        path: PATH,
        binding: pathOf(file, "ComponentPropsParam", ["props"]),
        uses: [pathOf(file, "PropRead", ["user", "name"])],
      }),
    ).toEqual({ kind: "type", text: "{ name: string; }", imports: [] });
  });

  it("answers untyped unmapped when another basis module has no authenticated text", () => {
    const file = normalize(annotated);
    // A copy of a normalized file carries no authenticated source text.
    const other = {
      ...normalizeProjectModulesSync(
        [{ path: "src/Other.ts", source: "export const other = 1;\n" }],
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
      ).files[0]!,
    };
    expect(
      sourceTypePortV1(
        [file, other],
        undefined,
      )({
        path: PATH,
        binding: pathOf(file, "ComponentPropsParam", ["props"]),
        uses: [pathOf(file, "PropRead", ["user", "name"])],
      }),
    ).toEqual({ kind: "untyped", reason: "unmapped" });
  });

  it("answers untyped unmapped for a request it cannot locate in the text", () => {
    const file = normalize(annotated);
    // An element reads no identifier the lookup can type.
    expect(
      sourceTypePortV1(
        [file],
        undefined,
      )({
        path: PATH,
        binding: pathOf(file, "Ident", ["count"]),
        uses: [pathOf(file, "Element", ["p"])],
      }),
    ).toEqual({ kind: "untyped", reason: "unmapped" });
  });
});

describe("component.extract through a project batch", () => {
  const SELECTOR = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
  } as const;

  /** Extracts the one `tag` element of the entry module, typed by the real port over installed Solid types. */
  async function extract(
    source: string,
    tag: string,
    name: string,
    destination:
      | { readonly kind: "new-module"; readonly path: string }
      | {
          readonly kind: "existing-module";
          readonly module: { readonly kind: "module"; readonly path: string };
          readonly placement: { readonly kind: "start" };
        },
  ) {
    const modules = [{ path: DEFAULT_KARST_ENTRY_MODULE, source }];
    const normalized = await normalizeProjectSourcesForDerive(modules, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    });
    const file = normalized.files.find((entry) => entry.path === DEFAULT_KARST_ENTRY_MODULE)!;
    const occurrence = pathOf(file, "Element", [tag]);
    const id = occurrence.reduce<NormNode>((node, index) => node.children[index]!, file.nf).id;
    return executeProjectNfOperationsOnV1(
      { selector: SELECTOR, sourceOwner: "project", modules, normalized },
      [
        {
          kind: "component.extract",
          target: { kind: "node", path: DEFAULT_KARST_ENTRY_MODULE, id, occurrence },
          name,
          destination,
        },
      ],
      NO_CATALOG_RECORDS_V1,
      DEFAULT_KARST_ENTRY_MODULE,
      false,
      undefined,
      undefined,
      sourceTypePortV1(normalized.files, repositoryInstalledPackageTypes()),
    );
  }

  it("types a signal capture from the installed Solid declarations and imports its type", async () => {
    const result = await extract(
      'import { createSignal } from "solid-js";\n\n' +
        "export function App() {\n  const [count, setCount] = createSignal(0);\n" +
        "  return (\n    <main>\n      <button onClick={() => setCount(count() + 1)}>{count()}</button>\n    </main>\n  );\n}\n",
      "button",
      "Counter",
      { kind: "new-module", path: "src/Counter.tsx" },
    );
    expect(result.kind, JSON.stringify(result)).toBe("executed");
    if (result.kind !== "executed") return;
    const counter = result.files.find((entry) => entry.path === "src/Counter.tsx")!.source;
    expect(counter).toMatch(/^import type \{ Setter, SourceAccessor \} from "solid-js";\n/u);
    // Props follow the element's first read of each.
    expect(counter).toContain(
      "export function Counter(props: { setCount: Setter<number>; count: SourceAccessor<number> }) {",
    );
    expect(
      result.files.find((entry) => entry.path === DEFAULT_KARST_ENTRY_MODULE)!.source,
    ).toContain("      <Counter setCount={setCount} count={count} />\n");
  });

  const LOCAL_TYPE =
    "type Entry = { title: string };\n\n" +
    'export function App() {\n  const entry: Entry = { title: "a" };\n' +
    "  return (\n    <main>\n      <h1>{entry.title}</h1>\n    </main>\n  );\n}\n";

  it("a type the source does not export types a prop in its own module, and refuses prop-type unexported elsewhere", async () => {
    const same = await extract(LOCAL_TYPE, "h1", "Title", {
      kind: "existing-module",
      module: { kind: "module", path: DEFAULT_KARST_ENTRY_MODULE },
      placement: { kind: "start" },
    });
    expect(same.kind, JSON.stringify(same)).toBe("executed");
    if (same.kind !== "executed") return;
    const text = same.files.find((entry) => entry.path === DEFAULT_KARST_ENTRY_MODULE)!.source;
    expect(text).toContain("function Title(props: { entry: Entry }) {");
    expect(text).toContain("<Title entry={entry} />");
    expect(
      await extract(LOCAL_TYPE, "h1", "Title", { kind: "new-module", path: "src/Title.tsx" }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          repair: { params: { reason: "prop-type", prop: "entry", untyped: "unexported" } },
        },
      ],
    });
  });
});
