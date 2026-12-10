/** Template preparation over NF produced by the real normalizer. */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";
import { Call } from "@karst/nf-core/nodes";

import { assignIdsSync } from "../src/hash";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { printModule } from "../src/print";
import { normalizeProjectModules, type NormFile } from "../src/project";
import {
  fillTemplate,
  templateCollectionTitleSlotV1,
  type TemplateFillValue,
} from "../src/template/fill";
import {
  prepareTemplate,
  type TemplateSlot,
  type TemplateSlotTable,
} from "../src/template/prepare";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const OPTIONS = {
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>([
    ["karst/db", new Set(["CollectionName", "CollectionField", "collection", "find", "update"])],
    ["karst/catalog", new Set(["Table", "Button", "Card", "ErrorState", "LoadingState"])],
  ]),
};

const MAIN = "app/main.tsx";

async function moduleOf(
  source: string,
  extra: ReadonlyArray<{ path: string; source: string }> = [],
): Promise<NormFile> {
  const project = await normalizeProjectModules([{ path: MAIN, source }, ...extra], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...OPTIONS,
  });
  return project.files.find((file) => file.path === MAIN)!;
}

async function prepared(
  source: string,
  name: string,
  extra: ReadonlyArray<{ path: string; source: string }> = [],
) {
  const result = prepareTemplate(await moduleOf(source, extra), name);
  if (!result.ok) throw new Error(`expected preparation, got ${JSON.stringify(result)}`);
  return result.table;
}

/**
 * The slot `id`, its opaque facts without the type node they were read from (asserted separately),
 * so expectations name the printed text.
 */
function slot(table: TemplateSlotTable, id: string): TemplateSlot {
  const found = table.slots.find((row) => row.id === id)!;
  return JSON.parse(
    JSON.stringify(found, (_key, value: unknown) =>
      typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "opaque"
        ? { kind: "opaque", text: (value as { text: string }).text }
        : value,
    ),
  ) as TemplateSlot;
}

function at(root: NormNode, path: readonly number[]): NormNode {
  return path.reduce((node, index) => node.children[index]!, root);
}

const unspelled = { kind: "opaque", text: "" } as const;

const RECORD_LIST = `import { hole } from "karst/templates";
import { type CollectionName, find } from "karst/db";
import { Table } from "karst/catalog";

export function RecordList(props: { heading: string }) {
  const load = async () => {
    "use server";
    return find({ collection: hole<CollectionName>("collection") });
  };
  const presentation = hole<"table" | "cards">("presentation");
  const keep = hole<(row: ProjectRow) => boolean>("filter");
  return (
    <Table
      caption={props.heading}
      subtitle={hole<string>("subtitle", { required: false })}
      load={load}
      rowKey={hole<string>("rowKey", { kind: "field-path", of: "collection" })}
      columns={[
        hole<string>("titleColumn", { kind: "field-path", of: "collection" }),
        hole<string>("statusColumn", { kind: "field-path", of: "collection" }),
      ]}
      presentation={presentation}
      filter={keep}
    />
  );
}
`;

const SET_FIELD = `import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
import { update } from "karst/db";
import { Button } from "karst/catalog";

export function SetField(props: { id: string; label: string }) {
  const save = async (id: string) => {
    "use server";
    await update({
      collection: hole<CollectionName>("collection"),
      id,
      data: {
        [hole<string>("field", { kind: "field-path", of: "collection", filter: "writable" })]: hole("value", { of: "field" }),
      },
    });
  };
  return <Button title={hole<CollectionName>("collection")} onClick={() => save(props.id)}>{props.label}</Button>;
}
`;

describe("template preparation", () => {
  test("state sites follow local factory aliases and namespace calls and component tags", async () => {
    const table = await prepared(
      `import { createSignal as signal } from "solid-js";
import * as solid from "solid-js";
import * as stores from "solid-js/store";
import * as controls from "solid-js/web";
export function Counter() {
  const factory = signal;
  const alias = factory;
  const [count] = alias(0);
  const [other] = solid["createSignal"](1);
  const makeStore = stores["createStore"];
  const [state] = makeStore({ count: 0 });
  function shadow(alias: () => number, solid: { createSignal: () => number }) {
    return alias() + solid["createSignal"]();
  }
  return <controls.Dynamic component="b"><b>{count()}{other()}{state.count}</b></controls.Dynamic>;
}
`,
      "Counter",
    );
    expect(table.stateSites.map((site) => site.kind)).toEqual([
      "createSignal",
      "createSignal",
      "createStore",
      "component",
    ]);
    expect(
      table.stateSites
        .filter((site) => site.kind !== "component")
        .map((site) => {
          const call = at(table.nf, site.path);
          if (!Call.is(call)) throw new Error(`expected a Call, got ${call.kind}`);
          return Call.callee(call).kind;
        }),
    ).toEqual(["Ident", "Index", "Ident"]);
    expect(at(table.nf, table.stateSites[3]!.path).kind).toBe("Element");
  });

  test("a record-list template: schema collection, dependent field paths, presentation and filter", async () => {
    const table = await prepared(RECORD_LIST, "RecordList");
    expect(table.template.module).toBe(MAIN);
    expect(table.template.export).toBe("RecordList");
    expect(table.template.declarationId).toBe(table.nf.id);
    expect(table.slots.map((row) => [row.id, row.kind, row.dependsOn])).toEqual([
      ["collection", "literal", []],
      ["presentation", "literal", []],
      ["filter", "expression", []],
      ["subtitle", "literal", []],
      ["rowKey", "field-path", ["collection"]],
      ["titleColumn", "field-path", ["collection"]],
      ["statusColumn", "field-path", ["collection"]],
    ]);

    const collection = slot(table, "collection");
    expect(collection).toMatchObject({
      source: "schema-collections",
      type: { kind: "opaque", text: "CollectionName" },
      required: true,
      // Inside the "use server" function nothing from the component is visible.
      scope: [],
    });
    expect(collection.occurrences.map((row) => row.placement)).toEqual(["expression"]);

    expect(slot(table, "presentation").type).toEqual({
      kind: "literal-union",
      values: ["table", "cards"],
    });
    expect(slot(table, "filter").type).toEqual({
      params: [{ name: "row", type: { kind: "opaque", text: "ProjectRow" } }],
      result: { kind: "boolean" },
    });
    // `const keep` holds the slot itself and is in its TDZ; `load` has no written type.
    expect(slot(table, "filter").scope).toEqual([
      { name: "presentation", type: { kind: "literal-union", values: ["table", "cards"] } },
      { name: "props", type: { kind: "object", members: { heading: { kind: "string" } } } },
    ]);

    const rowKey = slot(table, "rowKey");
    expect(rowKey.occurrences.map((row) => row.placement)).toEqual(["prop"]);
    expect(rowKey.type).toEqual({ kind: "string" });
    expect(rowKey.scope.map((binding) => binding.name)).toEqual(["keep", "presentation", "props"]);
    expect(rowKey.scope.find((binding) => binding.name === "keep")!.type).toEqual({
      kind: "opaque",
      text: "(row: ProjectRow) => boolean",
    });
    expect(slot(table, "titleColumn").occurrences.map((row) => row.placement)).toEqual([
      "expression",
    ]);
    expect(slot(table, "statusColumn").required).toBe(true);
    expect(slot(table, "subtitle")).toMatchObject({ required: false, type: { kind: "string" } });

    // The placeholder of every occurrence is the hole Call at its path, identified by content id.
    for (const row of table.slots) {
      for (const occurrence of row.occurrences) {
        const node = at(table.nf, occurrence.path);
        if (!Call.is(node)) throw new Error(`expected a Call, got ${node.kind}`);
        expect(node.id).toBe(occurrence.placeholderId);
        expect(Call.arg(node, 0).atoms[0]).toBe(row.id);
      }
    }
    // Hole type arguments are not requirements; `CollectionName` is read only there.
    expect(table.imports).toEqual([
      {
        target: { kind: "package", target: "karst/catalog" },
        imported: "Table",
        local: "Table",
        mode: "value",
      },
      {
        target: { kind: "package", target: "karst/db" },
        imported: "find",
        local: "find",
        mode: "value",
      },
    ]);
    // `CollectionName` resolves the collection slot's opaque type; the unimported `ProjectRow`
    // resolves nowhere and is left to the type checker.
    expect(table.typeContextImports).toEqual([
      {
        target: { kind: "package", target: "karst/db" },
        imported: "CollectionName",
        local: "CollectionName",
        mode: "type",
      },
    ]);
  });

  test("a set-field server template: collection → field → value chain, collection reused across tiers", async () => {
    const table = await prepared(SET_FIELD, "SetField");
    expect(table.slots.map((row) => row.id)).toEqual(["collection", "field", "value"]);

    const collection = slot(table, "collection");
    expect(collection.kind).toBe("literal");
    expect(collection.source).toBe("schema-collections");
    expect(collection.occurrences.map((row) => row.placement)).toEqual(["expression", "prop"]);
    expect(new Set(collection.occurrences.map((row) => row.placeholderId)).size).toBe(1);
    // Server occurrence sees `id`; client occurrence sees `props`, `save`: nothing is common.
    expect(collection.scope).toEqual([]);

    expect(slot(table, "field")).toMatchObject({
      kind: "field-path",
      dependsOn: ["collection"],
      filter: "writable",
      type: { kind: "string" },
      scope: [{ name: "id", type: { kind: "string" } }],
    });
    expect(slot(table, "field").occurrences.map((row) => row.placement)).toEqual(["property-key"]);
    expect(slot(table, "value")).toMatchObject({
      kind: "literal",
      dependsOn: ["field"],
      type: unspelled,
      required: true,
    });
    expect(slot(table, "value").source).toBeUndefined();
    expect(table.imports.map((row) => row.local)).toEqual(["Button", "update"]);
  });

  test("a project template: named project types are opaque, JSX children infer child templates", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
import type { JSX } from "solid-js";
import type { ProjectRow } from "./projects";
import { Card } from "karst/catalog";

export function ProjectCard(props: { row: ProjectRow }) {
  const project = hole<ProjectRow>("project");
  return <Card title={hole<string | null>("title")} rank={hole<1 | 2 | 3 | undefined>("rank")}>{hole<JSX.Element>("body")}</Card>;
}
`,
      "ProjectCard",
      [
        {
          path: "app/projects.ts",
          source: "export type ProjectRow = { id: string; title: string };\n",
        },
      ],
    );
    expect(slot(table, "project")).toMatchObject({
      kind: "literal",
      type: { kind: "opaque", text: "ProjectRow" },
    });
    expect(slot(table, "title").type).toEqual({ kind: "nullable", inner: { kind: "string" } });
    expect(slot(table, "rank").type).toEqual({
      kind: "optional",
      inner: { kind: "literal-union", values: [1, 2, 3] },
    });
    expect(slot(table, "body")).toMatchObject({
      kind: "child-template",
      type: { kind: "opaque", text: "JSX.Element" },
    });
    expect(slot(table, "body").occurrences.map((row) => row.placement)).toEqual(["child"]);
    expect(slot(table, "body").scope).toEqual([
      { name: "project", type: { kind: "opaque", text: "ProjectRow" } },
      {
        name: "props",
        type: { kind: "object", members: { row: { kind: "opaque", text: "ProjectRow" } } },
      },
    ]);
    // `ProjectRow` is read by the props annotation; `JSX` only by a hole type argument.
    expect(table.imports.map((row) => [row.local, row.mode])).toEqual([
      ["ProjectRow", "type"],
      ["Card", "value"],
    ]);
    // Qualified hole types retain their imported head for the checker prelude.
    expect(table.typeContextImports.map((row) => [row.local, row.mode])).toEqual([
      ["ProjectRow", "type"],
      ["JSX", "type"],
    ]);
  });

  test("spelled-out object types become nested facts; anything else stays opaque", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Detail({ title, count: n }: { title: string; count: number }) {
  const record = hole<{ title: string; due?: Date | null; meta: { rank: -1 | 2; tags: string[] } }>("record");
  const pick = hole<(row: { id: string }, index?: number) => string | null>("pick");
  const fixed = hole<(row: { id: string }) => boolean>("fixed", { kind: "literal" });
  const bare = hole<number>("bare", { kind: "expression" });
  return <p title={title}>{hole<Record<string, string>>("other")}{n}</p>;
}
`,
      "Detail",
    );
    expect(slot(table, "record").type).toEqual({
      kind: "object",
      members: {
        title: { kind: "string" },
        due: { kind: "optional", inner: { kind: "nullable", inner: { kind: "date" } } },
        meta: {
          kind: "object",
          members: {
            rank: { kind: "literal-union", values: [-1, 2] },
            tags: { kind: "opaque", text: "string[]" },
          },
        },
      },
    });
    expect(slot(table, "pick")).toMatchObject({
      kind: "expression",
      type: {
        params: [
          { name: "row", type: { kind: "object", members: { id: { kind: "string" } } } },
          { name: "index", type: { kind: "optional", inner: { kind: "number" } } },
        ],
        result: { kind: "nullable", inner: { kind: "string" } },
      },
    });
    expect(slot(table, "fixed")).toMatchObject({
      kind: "literal",
      type: { kind: "opaque", text: "(row: { id: string }) => boolean" },
    });
    expect(slot(table, "bare")).toMatchObject({
      kind: "expression",
      type: { params: [], result: { kind: "number" } },
    });
    expect(slot(table, "other")).toMatchObject({
      kind: "literal",
      type: { kind: "opaque", text: "Record<string, string>" },
    });
    // Destructured component parameters take their member facts.
    expect(
      slot(table, "other").scope.filter(
        (binding) => binding.name === "n" || binding.name === "title",
      ),
    ).toEqual([
      { name: "n", type: { kind: "number" } },
      { name: "title", type: { kind: "string" } },
    ]);
  });

  test("a binding without a written type is not in scope but still shadows", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function List(props: { label: string; rows: string[] }) {
  const count: number = props.rows.length;
  return (
    <ul title={hole<string>("outer")}>
      {props.rows.map((label, index: number) => <li title={hole<string>("inner")}>{label}</li>)}
      {hole<string>("note", { required: false })}
    </ul>
  );
}
`,
      "List",
    );
    expect(slot(table, "outer").scope.map((binding) => binding.name)).toEqual(["count", "props"]);
    // The callback parameter `label` has no written type, so it is excluded.
    expect(slot(table, "inner").scope).toEqual([
      { name: "count", type: { kind: "number" } },
      { name: "index", type: { kind: "number" } },
      {
        name: "props",
        type: {
          kind: "object",
          members: { label: { kind: "string" }, rows: { kind: "opaque", text: "string[]" } },
        },
      },
    ]);
    expect(slot(table, "note")).toMatchObject({
      required: false,
      occurrences: [{ placement: "child" }],
    });
  });

  test("an unannotated binding shadows a typed outer binding of the same name", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Shadow(title: string) {
  const pick = (title) => hole<string>("inner");
  return <p title={hole<string>("outer")}>{pick(title)}</p>;
}
`,
      "Shadow",
    );
    expect(slot(table, "outer").scope).toEqual([{ name: "title", type: { kind: "string" } }]);
    expect(slot(table, "inner").scope).toEqual([]);
  });

  test("Date is the built-in only when no import, type parameter or the text itself shadows it", async () => {
    const dates = [
      {
        path: "app/dates.ts",
        source: "export type Date = { day: number };\nexport type Row = { id: string };\n",
      },
    ];
    const imported = await prepared(
      `import { hole } from "karst/templates";
import type { Date } from "./dates";
export function When() { return <p>{hole<Date>("when", { kind: "literal" })}</p>; }
`,
      "When",
      dates,
    );
    expect(slot(imported, "when").type).toEqual({ kind: "opaque", text: "Date" });
    expect(imported.typeContextImports.map((row) => [row.imported, row.local, row.mode])).toEqual([
      ["Date", "Date", "type"],
    ]);

    const aliased = await prepared(
      `import { hole } from "karst/templates";
import type { Row as Date } from "./dates";
export function When() { return <p>{hole<Date | null>("when")}</p>; }
`,
      "When",
      dates,
    );
    expect(slot(aliased, "when").type).toEqual({ kind: "opaque", text: "Date | null" });

    const parameter = await prepared(
      `import { hole } from "karst/templates";
export function When<Date>(props: { at: Date }) { return <p>{hole<Date>("when", { kind: "literal" })}</p>; }
`,
      "When",
    );
    expect(slot(parameter, "when").type).toEqual({ kind: "opaque", text: "Date" });
    expect(slot(parameter, "when").scope).toEqual([
      {
        name: "props",
        type: { kind: "object", members: { at: { kind: "opaque", text: "Date" } } },
      },
    ]);
    // A type parameter is not an import a prelude could supply.
    expect(parameter.typeContextImports).toEqual([]);

    const generic = await prepared(
      `import { hole } from "karst/templates";
export function When() {
  const pick = hole<<Date>(value: Date, at: Date) => Date>("pick");
  const plain = hole<(at: Date) => boolean>("plain");
  return <p>{String(pick)}{String(plain)}</p>;
}
`,
      "When",
    );
    expect(slot(generic, "pick").type).toEqual({
      params: [
        { name: "value", type: { kind: "opaque", text: "Date" } },
        { name: "at", type: { kind: "opaque", text: "Date" } },
      ],
      result: { kind: "opaque", text: "Date" },
    });
    expect(slot(generic, "plain").type).toEqual({
      params: [{ name: "at", type: { kind: "date" } }],
      result: { kind: "boolean" },
    });
  });

  test("optional parameters, this parameters and destructured function-type parameters", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function pick(a: string, b?: number, c?: string | undefined) {
  const f = hole<(this: Window, row: { id: string }, { id }: { id: string }) => boolean>("f");
  return hole<string>("x");
}
`,
      "pick",
    );
    expect(slot(table, "x").scope).toEqual([
      { name: "a", type: { kind: "string" } },
      { name: "b", type: { kind: "optional", inner: { kind: "number" } } },
      { name: "c", type: { kind: "optional", inner: { kind: "string" } } },
      {
        name: "f",
        type: {
          kind: "opaque",
          text: "(this: Window, row: { id: string }, { id }: { id: string }) => boolean",
        },
      },
    ]);
    expect(slot(table, "f").type).toEqual({
      params: [
        { name: "row", type: { kind: "object", members: { id: { kind: "string" } } } },
        { name: "", type: { kind: "object", members: { id: { kind: "string" } } } },
      ],
      result: { kind: "boolean" },
    });
  });

  test("a zero-parameter function type is an expression of the whole function type", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function List() {
  const rows = hole<() => readonly ProjectRow[]>("rows");
  return <p>{String(rows().length)}</p>;
}
`,
      "List",
    );
    expect(slot(table, "rows")).toMatchObject({
      kind: "expression",
      type: { params: [], result: { kind: "opaque", text: "() => readonly ProjectRow[]" } },
    });
  });

  test("a parameter default sees only earlier parameters", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function pick(a: string, b: string = hole<string>("d"), c: number = 1) { return b + a + c; }
`,
      "pick",
    );
    expect(slot(table, "d").scope).toEqual([{ name: "a", type: { kind: "string" } }]);
  });

  test("member facts are own properties", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Tpl({ toString }: { label: string }) {
  return <p>{hole<{ __proto__: string; label: string }>("o")}</p>;
}
`,
      "Tpl",
    );
    const row = slot(table, "o");
    if (row.kind === "expression" || row.type.kind !== "object")
      throw new Error("expected an object fact");
    const type = row.type;
    expect(Object.getPrototypeOf(type.members)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(type.members, "__proto__")).toBe(true);
    expect(type.members["__proto__"]).toEqual({ kind: "string" });
    // `toString` is not a member of the props type: no type, so not in scope.
    expect(slot(table, "o").scope).toEqual([]);
  });

  test("a binding TypeScript may narrow at the hole is not in scope", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Tpl(props: { mode: "table" | "cards"; label: string }) {
  const fixed: "table" | "cards" = "table";
  let status: "open" | "closed" | null = null;
  status = "open";
  const label: string = props.label;
  if (props.mode === "table") {
    return <p title={hole<string>("inIf")} />;
  }
  return <p title={hole<string>("afterReturn")}>{label}{hole<string>("child", { required: false })}</p>;
}
`,
      "Tpl",
    );
    // `fixed` is narrowed by its initializer, `status` by assignment: TS2367 for `fixed === "cards"`.
    expect(slot(table, "inIf").scope.map((binding) => binding.name)).toEqual(["label"]);
    // Inside `if (props.mode === "table")`, `props.mode === "cards"` is TS2367; after its return too.
    expect(slot(table, "afterReturn").scope.map((binding) => binding.name)).toEqual(["label"]);

    const plain = await prepared(
      `import { hole } from "karst/templates";
export function Tpl(props: { mode: "table" | "cards" }) {
  const mode = hole<"table" | "cards">("mode");
  return <p title={hole<string>("t")}>{props.mode === "table" ? <b /> : <i title={hole<string>("u")} />}</p>;
}
`,
      "Tpl",
    );
    // A hole-initialized const and a parameter are not narrowed outside conditionals.
    expect(slot(plain, "t").scope.map((binding) => binding.name)).toEqual(["mode", "props"]);
    expect(slot(plain, "u").scope).toEqual([]);
  });

  test("an AsExpr type is read for imports and module references", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
import type { Row } from "./rows";
export function Tpl(props: { value: unknown }) { return <p title={(props.value as Row).id}>{hole<string>("a")}</p>; }
`,
      "Tpl",
      [{ path: "app/rows.ts", source: "export type Row = { id: string };\n" }],
    );
    expect(table.imports.map((row) => [row.local, row.mode])).toEqual([["Row", "type"]]);
  });

  test("requirements carry the import node's target: a barrel import names the barrel", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
import { label } from "./barrel";
export function Tpl() { return <p title={label}>{hole<string>("a")}</p>; }
`,
      "Tpl",
      [
        { path: "app/barrel.ts", source: 'export { label } from "./labels";\n' },
        { path: "app/labels.ts", source: 'export const label = "x";\n' },
      ],
    );
    expect(table.imports).toEqual([
      {
        target: { kind: "project", target: "app/barrel.ts" },
        imported: "label",
        local: "label",
        mode: "value",
      },
    ]);
  });

  test("a collection preset's marker is read from the import nodes: a namespace import of karst/db", async () => {
    const table = await prepared(
      `import * as db from "karst/db";
import { hole } from "karst/templates";
export const Notes = db.collection(hole<string>("name") as db.CollectionName, { title: { type: "text" } });
`,
      "Notes",
    );
    expect(table.imports).toEqual([
      {
        target: { kind: "package", target: "karst/db" },
        imported: "*",
        local: "db",
        mode: "value",
      },
    ]);
  });

  test("a collection preset declared by let is refused with its module (KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE), so no fill writes one", async () => {
    await expect(
      moduleOf(`import { collection, type CollectionName } from "karst/db";
import { hole } from "karst/templates";
export let Notes = collection(hole<string>("name") as CollectionName, { title: { type: "text" } });
`),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      message: expect.stringContaining("require const"),
    });
  });

  test.each(["type Date = { day: number };", "interface Date { day: number }"])(
    "a module-local Date type is refused rather than imported: %s",
    async (declaration) => {
      const result = prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
${declaration}
export function When() { return <p>{hole<Date>("when", { kind: "literal" })}</p>; }
`),
        "When",
      );
      expect(result).toEqual({
        ok: false,
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        template: "When",
        reason: "module-reference",
        slot: "when",
      });
    },
  );

  test("a spec equal after defaults is the same slot", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Tpl() { return <p title={hole<string>("a")}>{hole<string>("a", { required: true })}</p>; }
`,
      "Tpl",
    );
    expect(slot(table, "a").occurrences.map((row) => row.placement)).toEqual(["prop", "child"]);
  });

  test("slot docs and the template's JSDoc are recorded; one name takes one doc", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
// Not a description.
/**
 * Shows one greeting.
 *
 * Second paragraph,
 * wrapped.
 */
export function Tpl() {
  return <p title={hole<string>("text", { doc: "The greeting." })}>{hole<string>("text")}{hole<string>("plain")}</p>;
}
`,
      "Tpl",
    );
    expect(table.description).toBe("Shows one greeting.\n\nSecond paragraph, wrapped.");
    expect(slot(table, "text").doc).toBe("The greeting.");
    expect(slot(table, "plain")).not.toHaveProperty("doc");
    const bare = await prepared(
      `import { hole } from "karst/templates";
export function Tpl() { return <p>{hole<string>("text")}</p>; }
`,
      "Tpl",
    );
    expect(bare).not.toHaveProperty("description");
  });

  test("a pointer mark on any occurrence of a name marks its slot", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Tpl() {
  return <p title={hole<string>("text")}>{hole<string>("text", { pointer: true, doc: "The greeting." })}{hole<string>("plain")}</p>;
}
`,
      "Tpl",
    );
    expect(slot(table, "text")).toMatchObject({ pointer: true, doc: "The greeting." });
    expect(slot(table, "plain")).not.toHaveProperty("pointer");
  });

  test("optional expression positions and dependent fields preserve source defaults", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  const fallback = hole<string>("sortField", { kind: "field-path", of: "collection", required: false }) ?? "title";
  const keep = hole<(row: unknown) => boolean>("filter", { required: false }) ?? (() => true);
  return <p title={hole<CollectionName>("collection")}>{fallback}{String(keep)}</p>;
}
`,
      "Tpl",
    );
    expect(table.slots.map((row) => row.id)).toEqual(["filter", "collection", "sortField"]);
    expect(slot(table, "sortField")).toMatchObject({
      required: false,
      occurrences: [{ placement: "expression" }],
    });
    expect(slot(table, "filter")).toMatchObject({ required: false, kind: "expression" });
  });

  test("provided parent values precede child slots without becoming schema dependencies", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function Tpl() {
  return <p>{hole<JSX.Element>("body", { provides: "collection" })}{hole<string>("caption")}{hole<string>("collection")}</p>;
}
`,
      "Tpl",
    );
    expect(table.slots.map((row) => row.id)).toEqual(["caption", "collection", "body"]);
    expect(slot(table, "body")).toMatchObject({ provides: "collection", dependsOn: [] });
  });

  test("library named sources carry metadata, allow schema-derived expressions and collection targets", async () => {
    const source = `import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  const target = hole<CollectionName>("target", { from: "related-collections", of: "relationship" });
  const fields = hole<readonly unknown[]>("fields", { kind: "expression", from: "create-fields", of: "collection" });
  const relationship = hole<string>("relationship", { kind: "field-path", from: "required-relationship", of: "collection" });
  return <p title={hole<CollectionName>("collection")}>{target}{String(fields)}{relationship}</p>;
}
`;
    const result = prepareTemplate(await moduleOf(source), "Tpl", { templateOrigin: "library" });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.table.slots.map((row) => row.id)).toEqual([
      "collection",
      "fields",
      "relationship",
      "target",
    ]);
    expect(slot(result.table, "fields")).toMatchObject({
      from: "create-fields",
      required: false,
      dependsOn: ["collection"],
    });
    expect(slot(result.table, "target")).toMatchObject({
      from: "related-collections",
      required: false,
      source: "schema-collections",
    });
    expect(prepareTemplate(await moduleOf(source), "Tpl")).toMatchObject({
      ok: false,
      reason: "unsupported-type",
      slot: "target",
    });
  });

  test("the generic Collection preset names its collection from a slot, requires its fields and takes an optional title", async () => {
    const source = readFileSync(
      new URL("../../catalog/src/templates/collection.tsx", import.meta.url),
      "utf8",
    );
    const result = prepareTemplate(await moduleOf(source), "Collection", {
      templateOrigin: "library",
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.table.collection).toEqual({ nameSlot: "name" });
    expect(
      result.table.slots.map(({ id, kind, required, from, dependsOn }) => ({
        id,
        kind,
        required,
        from,
        dependsOn,
      })),
    ).toEqual([
      { id: "name", kind: "literal", required: true, from: undefined, dependsOn: [] },
      { id: "fields", kind: "literal", required: true, from: "collection-fields", dependsOn: [] },
      { id: "title", kind: "literal", required: false, from: undefined, dependsOn: [] },
    ]);
    expect(slot(result.table, "name").type).toEqual({ kind: "string" });
    expect(templateCollectionTitleSlotV1(result.table)).toBe("title");
    // The fill needs only the collection marker; the asserted name type stays out of imports.
    expect(result.table.imports.map((row) => `${row.target.target}#${row.imported}`)).toEqual([
      "karst/db#collection",
    ]);
  });

  test("the default export is addressed as default", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export default function Page() { return <p>{hole<string>("text")}</p>; }
`,
      "default",
    );
    expect(table.slots.map((row) => row.id)).toEqual(["text"]);
  });

  test("Conditional and Boundary glue: slot kinds, requiredness, and no bindings for their children", async () => {
    const catalog = new URL("../../catalog/src/templates/", import.meta.url);
    const glue = async (file: string, name: string) => {
      const result = prepareTemplate(
        await moduleOf(readFileSync(new URL(file, catalog), "utf8")),
        name,
        { templateOrigin: "library" },
      );
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.table.slots.map(({ id, kind, required, scope }) => ({
        id,
        kind,
        required,
        scope: scope.map((binding) => binding.name),
      }));
    };
    expect(await glue("conditional.tsx", "Conditional")).toEqual([
      { id: "negate", kind: "literal", required: false, scope: [] },
      { id: "when", kind: "scope-binding", required: true, scope: [] },
      { id: "fallback", kind: "child-template", required: false, scope: [] },
      { id: "content", kind: "child-template", required: true, scope: [] },
    ]);
    expect(await glue("boundary.tsx", "Boundary")).toEqual([
      { id: "content", kind: "child-template", required: true, scope: [] },
    ]);
  });

  test("FieldCondition: a required operator from comparison-operators and an optional value, both of the field", async () => {
    const source = readFileSync(
      new URL("../../catalog/src/templates/field-condition.tsx", import.meta.url),
      "utf8",
    );
    const result = prepareTemplate(await moduleOf(source), "FieldCondition", {
      templateOrigin: "library",
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(
      result.table.slots.map(({ id, kind, required, from, filter, dependsOn, scope }) => ({
        id,
        kind,
        required,
        from,
        filter,
        dependsOn,
        scope: scope.map((binding) => binding.name),
      })),
    ).toEqual([
      {
        id: "record",
        kind: "scope-binding",
        required: true,
        from: undefined,
        filter: undefined,
        dependsOn: [],
        scope: [],
      },
      {
        id: "fallback",
        kind: "child-template",
        required: false,
        from: undefined,
        filter: undefined,
        dependsOn: [],
        scope: [],
      },
      {
        id: "collection",
        kind: "literal",
        required: true,
        from: undefined,
        filter: undefined,
        dependsOn: [],
        scope: [],
      },
      {
        id: "field",
        kind: "field-path",
        required: true,
        from: undefined,
        filter: "comparable",
        dependsOn: ["collection"],
        scope: [],
      },
      {
        id: "operator",
        kind: "literal",
        required: true,
        from: "comparison-operators",
        filter: undefined,
        dependsOn: ["field"],
        scope: [],
      },
      {
        id: "value",
        kind: "literal",
        required: false,
        from: undefined,
        filter: undefined,
        dependsOn: ["field"],
        scope: [],
      },
      {
        id: "content",
        kind: "child-template",
        required: true,
        from: undefined,
        filter: undefined,
        dependsOn: [],
        scope: [],
      },
    ]);
    expect(slot(result.table, "collection").source).toBe("schema-collections");
    // The operator's prepared type lists every operator; specialization narrows it per field kind.
    expect(slot(result.table, "operator").type).toEqual({
      kind: "literal-union",
      values: [
        "equals",
        "not-equals",
        "greater-than",
        "less-than",
        "before",
        "after",
        "before-now",
        "after-now",
      ],
    });
  });

  test("comparison-operators is a literal of a field path", async () => {
    const prepare = async (body: string) =>
      prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  return <p title={hole<CollectionName>("collection")} data-f={hole<string>("field", { kind: "field-path", of: "collection" })}>${body}</p>;
}
`),
        "Tpl",
        { templateOrigin: "library" },
      );
    expect(
      await prepare('{hole<string>("op", { of: "field", from: "comparison-operators" })}'),
    ).toMatchObject({ ok: true });
    expect(
      await prepare('{hole<string>("op", { of: "collection", from: "comparison-operators" })}'),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "op" });
    expect(
      await prepare(
        '{hole<string>("op", { kind: "field-path", of: "field", from: "comparison-operators" })}',
      ),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "op" });
  });

  test("ValueCondition: an operator and an optional value, both of the bound subject", async () => {
    const source = readFileSync(
      new URL("../../catalog/src/templates/value-condition.tsx", import.meta.url),
      "utf8",
    );
    const result = prepareTemplate(await moduleOf(source), "ValueCondition", {
      templateOrigin: "library",
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(
      result.table.slots.map(({ id, kind, required, from, dependsOn }) => ({
        id,
        kind,
        required,
        from,
        dependsOn,
      })),
    ).toEqual([
      { id: "subject", kind: "scope-binding", required: true, from: undefined, dependsOn: [] },
      {
        id: "operator",
        kind: "literal",
        required: true,
        from: "comparison-operators",
        dependsOn: ["subject"],
      },
      { id: "value", kind: "literal", required: false, from: undefined, dependsOn: ["subject"] },
      { id: "fallback", kind: "child-template", required: false, from: undefined, dependsOn: [] },
      { id: "content", kind: "child-template", required: true, from: undefined, dependsOn: [] },
    ]);
    expect(slot(result.table, "subject").type).toEqual({
      kind: "opaque",
      text: "() => string | number | boolean | Date | null | undefined",
    });
  });

  test("a literal of a slot is admitted for a field path or a bound accessor, not for rows or another kind", async () => {
    const prepare = async (holes: string, origin: "library" | "project" = "project") =>
      prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  const rows: () => readonly Readonly<Record<string, unknown>>[] | undefined = () => undefined;
  return <p title={hole<CollectionName>("collection")}>${holes}</p>;
}
`),
        "Tpl",
        { templateOrigin: origin },
      );
    const subject = '{String(hole<() => number>("subject", { kind: "scope-binding" })())}';
    const accepted = await prepare(`${subject}{hole<number>("v", { of: "subject" })}`);
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    expect(slot(accepted.table, "v")).toMatchObject({ kind: "literal", dependsOn: ["subject"] });
    expect(
      await prepare(
        `${subject}{hole<string>("op", { of: "subject", from: "comparison-operators" })}`,
        "library",
      ),
    ).toMatchObject({ ok: true });
    // A plain literal, a child template and a rows binding type no literal.
    expect(await prepare('{hole<string>("s")}{hole<string>("v", { of: "s" })}')).toMatchObject({
      ok: false,
      reason: "unknown-dependency",
      slot: "v",
    });
    expect(await prepare('{hole<JSX.Element>("s")}{hole<string>("v", { of: "s" })}')).toMatchObject(
      { ok: false, reason: "unknown-dependency", slot: "v" },
    );
    const rows =
      '{String(hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("r", { kind: "scope-binding" }))}';
    expect(await prepare(`${rows}{hole<string>("v", { of: "r" })}`)).toMatchObject({
      ok: false,
      reason: "unknown-dependency",
      slot: "v",
    });
    expect(
      await prepare(
        `${rows}{hole<string>("op", { of: "r", from: "comparison-operators" })}`,
        "library",
      ),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "op" });
    // Other named sources keep their collection or field dependencies.
    expect(
      await prepare(
        `${subject}{hole<string>("b", { of: "subject", from: "date-bucket" })}`,
        "library",
      ),
    ).toMatchObject({ ok: false, reason: "unknown-dependency", slot: "b" });
  });
});

describe("template preparation refusals", () => {
  async function refusal(
    source: string,
    name = "Tpl",
    templateOrigin: "library" | "project" = "project",
  ) {
    const result = prepareTemplate(
      await moduleOf(`import { hole } from "karst/templates";\n${source}`),
      name,
      { templateOrigin },
    );
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe(
      result.reason === "template-not-found"
        ? "KST_TEMPLATE_NOT_FOUND"
        : "KST_TEMPLATE_PREPARATION_FAILED",
    );
    expect(result.template).toBe(name);
    return { reason: result.reason, slot: result.slot };
  }

  test("one hole name with two different docs, or an empty doc", async () => {
    expect(
      await refusal(
        `export function Tpl() { return <p title={hole<string>("a", { doc: "x" })}>{hole<string>("a", { doc: "y" })}</p>; }`,
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(`export function Tpl() { return <p>{hole<string>("a", { doc: " " })}</p>; }`),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("an unknown template export", async () => {
    expect(
      await refusal('export function Other() { return <p>{hole<string>("a")}</p>; }\n'),
    ).toEqual({ reason: "template-not-found", slot: undefined });
  });

  test("a non-literal hole name", async () => {
    expect(
      await refusal("export function Tpl(name: string) { return <p>{hole<string>(name)}</p>; }\n"),
    ).toEqual({ reason: "invalid-hole", slot: undefined });
  });

  test("a non-literal or invalid spec", async () => {
    expect(
      await refusal(
        'const spec = { kind: "literal" } as const;\nexport function Tpl() { return <p>{hole<string>("a", spec)}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { kind: "view" })}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("a filter outside a field-path slot, or a collection hole that is not a literal", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { filter: "writable" })}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'import type { CollectionName } from "karst/db";\n' +
          'export function Tpl() { return <p title={hole<CollectionName>("c", { kind: "expression" })} />; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "c" });
  });

  test("a collection name is a literal, a required string hole or an optional one with a literal default; collection-fields takes no of", async () => {
    const preset = async (
      name: string,
      fields = 'hole<Readonly<Record<string, CollectionField>>>("fields", { from: "collection-fields" })',
    ) =>
      prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
import { collection, type CollectionField, type CollectionName } from "karst/db";
export const Tpl = collection(${name}, ${fields});`),
        "Tpl",
        { templateOrigin: "library" },
      );
    expect(await preset('hole<string>("name")')).toMatchObject({
      ok: true,
      table: { collection: { nameSlot: "name" } },
    });
    expect(await preset('"fixed" as CollectionName')).toMatchObject({
      ok: true,
      table: { collection: { name: "fixed" } },
    });
    expect(
      await preset('(hole<string>("name", { required: false }) ?? "task") as CollectionName'),
    ).toMatchObject({ ok: true, table: { collection: { nameSlot: "name", default: "task" } } });
    // A computed name, a non-string name hole, an optional one without a literal default, or a
    // required one with a default refuses.
    expect(await preset('(hole<string>("name") ?? "task") as CollectionName')).toMatchObject({
      ok: false,
      reason: "invalid-hole",
      slot: "name",
    });
    expect(
      await preset('(hole<string>("name", { required: false }) ?? String(1)) as CollectionName'),
    ).toMatchObject({ ok: false, reason: "invalid-hole" });
    expect(await preset('String(hole<string>("name")) as CollectionName')).toMatchObject({
      ok: false,
      reason: "invalid-hole",
    });
    expect(await preset('hole<number>("name") as never')).toMatchObject({
      ok: false,
      reason: "invalid-hole",
      slot: "name",
    });
    expect(
      await preset('hole<string>("name", { required: false }) as CollectionName'),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "name" });
    expect(
      await preset(
        'hole<string>("name") as CollectionName',
        'hole<Readonly<Record<string, CollectionField>>>("fields", { from: "collection-fields", of: "name" })',
      ),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "fields" });
  });

  test("a shadowed or non-call hole reference", async () => {
    // The template reads the imported marker, so its binding stays a value binding.
    expect(
      await refusal(
        "export function Tpl() {\n" +
          '  const show = () => { const hole = (n: string) => n; return hole("a"); };\n' +
          '  return <p title={hole<string>("t")}>{show()}</p>;\n}\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: undefined });
    expect(
      await refusal('export function Tpl() { const h = hole; return <p>{h<string>("a")}</p>; }\n'),
    ).toEqual({ reason: "invalid-hole", slot: undefined });
  });

  test("a JSX tag bound to the marker", async () => {
    const result = prepareTemplate(
      await moduleOf(
        'import { hole as Hole } from "karst/templates";\n' +
          "export function Tpl() { return <p><Hole /></p>; }\n",
      ),
      "Tpl",
    );
    expect(result).toEqual({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      template: "Tpl",
      reason: "invalid-hole",
    });
    const outside = prepareTemplate(
      await moduleOf(
        'import { hole as Hole } from "karst/templates";\n' +
          'export function Tpl() { return <p title={Hole<string>("a")} />; }\nexport function Other() { return <Hole.Part />; }\n',
      ),
      "Tpl",
    );
    expect(outside).toEqual({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      template: "Tpl",
      reason: "hole-outside-template",
    });
  });

  test("a hole outside the exported template declaration", async () => {
    expect(
      await refusal(
        'const title = hole<string>("title");\nexport function Tpl() { return <p>{hole<string>("a")}</p>; }\n',
      ),
    ).toEqual({ reason: "hole-outside-template", slot: undefined });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a")}</p>; }\n' +
          'export function Other() { return <p>{hole<string>("b")}</p>; }\n',
      ),
    ).toEqual({ reason: "hole-outside-template", slot: undefined });
  });

  test("a hole without a type argument and without of", async () => {
    expect(await refusal('export function Tpl() { return <p title={hole("a")} />; }\n')).toEqual({
      reason: "invalid-hole",
      slot: "a",
    });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole("a", { kind: "child-template" })}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("required: false at a computed property key", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p title={String({ [hole<string>("a", { required: false })]: 1 })} />; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("invalid provided values and named source metadata refuse", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { provides: "a" })}</p>; }',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<JSX.Element>("a", { provides: "missing" })}</p>; }',
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<JSX.Element>("a", { provides: "b" })}{hole<JSX.Element>("b", { provides: "a" })}</p>; }',
      ),
    ).toEqual({ reason: "dependency-cycle", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { from: "create-fields" })}</p>; }',
        "Tpl",
        "library",
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { of: "b", from: "create-fields" })}{hole<string>("b")}</p>; }',
        "Tpl",
        "library",
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "a" });
    // Steps need a literal slot and a sibling create-fields table over the same collection.
    const steps = async (spec: string, fields: string) =>
      prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() { return <p title={hole<CollectionName>("c")}>{String(hole<readonly unknown[]>("a", ${spec}))}${fields}</p>; }`),
        "Tpl",
        { templateOrigin: "library" },
      );
    const fields = '{String(hole<readonly unknown[]>("f", { of: "c", from: "create-fields" }))}';
    expect(await steps('{ of: "c", from: "form-steps" }', fields)).toMatchObject({ ok: true });
    expect(await steps('{ of: "c", from: "form-steps" }', "")).toMatchObject({
      ok: false,
      reason: "invalid-hole",
      slot: "a",
    });
    expect(
      await steps('{ kind: "expression", of: "c", from: "form-steps" }', fields),
    ).toMatchObject({ ok: false, reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<JSX.Element>("a", { provides: "b" })}{hole<JSX.Element>("a", { provides: "c" })}{hole<string>("b")}{hole<string>("c")}</p>; }',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("when names a literal-union or boolean slot and a member of its type, on an optional slot", async () => {
    const tpl = (spec: string, mode = 'hole<"table" | "cards">("mode")') =>
      `export function Tpl() { return <p title={${mode}}>{String(hole<number>("a", ${spec}))}</p>; }`;
    const table = await prepared(
      `import { hole } from "karst/templates";\n${tpl('{ required: false, when: "mode=table" }')}`,
      "Tpl",
    );
    expect(slot(table, "a").when).toEqual({ slot: "mode", value: "table" });
    const flag = await prepared(
      `import { hole } from "karst/templates";\n${tpl('{ required: false, when: "mode=false" }', 'hole<boolean>("mode")')}`,
      "Tpl",
    );
    expect(slot(flag, "a").when).toEqual({ slot: "mode", value: false });
    expect(await refusal(tpl('{ required: false, when: "missing=table" }'))).toEqual({
      reason: "unknown-dependency",
      slot: "a",
    });
    for (const spec of [
      '{ required: false, when: "mode=grid" }',
      '{ when: "mode=table" }',
      '{ required: false, when: "a=table" }',
    ])
      expect(await refusal(tpl(spec))).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(tpl('{ required: false, when: "mode=x" }', 'hole<string>("mode")')),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    // The spec reader refuses a when that is not `<slot>=<value>`.
    expect(await refusal(tpl('{ required: false, when: "mode" }'))).toEqual({
      reason: "invalid-hole",
      slot: "a",
    });
  });

  test("route-links needs no collection; other sources still need of", async () => {
    const links = async (type: string, spec: string) =>
      prepareTemplate(
        await moduleOf(`import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() { return <p title={hole<CollectionName>("c")}>{String(hole<${type}>("items", ${spec}))}</p>; }`),
        "Tpl",
        { templateOrigin: "library" },
      );
    const records = "readonly { label: string; href: string }[]";
    const accepted = await links(records, '{ from: "route-links" }');
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    expect(slot(accepted.table, "items")).toMatchObject({
      kind: "literal",
      from: "route-links",
      required: false,
      dependsOn: [],
    });
    expect(await links(records, '{ of: "c", from: "route-links" }')).toMatchObject({
      ok: false,
      reason: "invalid-hole",
      slot: "items",
    });
    for (const type of [
      "readonly { label: string }[]",
      "{ label: string; href: string }",
      "readonly { label: string; href: string; icon?: string }[]",
      'readonly { label: string; href: string; icon?: "home" | "star" }[]',
    ]) {
      expect(await links(type, '{ from: "route-links" }')).toMatchObject({
        ok: false,
        reason: "invalid-hole",
        slot: "items",
      });
    }
    // An optional icon is `LucideIcon` bound to `karst/templates`, aliases included.
    const iconLinks = async (imports: string, type: string) =>
      prepareTemplate(
        await moduleOf(`${imports}
export function Tpl() { return <p>{String(hole<${type}>("items", { from: "route-links" }))}</p>; }`),
        "Tpl",
        { templateOrigin: "library" },
      );
    const iconed = await iconLinks(
      'import { hole, type LucideIcon } from "karst/templates";',
      "readonly { label: string; href: string; icon?: LucideIcon }[]",
    );
    if (!iconed.ok) throw new Error(JSON.stringify(iconed));
    expect(iconed.table.typeContextImports).toEqual([
      {
        target: { kind: "package", target: "karst/templates" },
        imported: "LucideIcon",
        local: "LucideIcon",
        mode: "type",
      },
    ]);
    expect(
      await iconLinks(
        'import { hole, type LucideIcon as Glyph } from "karst/templates";',
        "readonly { label: string; href: string; icon?: Glyph }[]",
      ),
    ).toMatchObject({ ok: true });
    for (const [imports, type] of [
      [
        'import { hole, type LucideIcon } from "karst/templates";',
        "readonly { label: string; href: string; icon: LucideIcon }[]",
      ],
      [
        'import { hole } from "karst/templates";\nimport type { LucideIcon } from "@lucide/solid";',
        "readonly { label: string; href: string; icon?: LucideIcon }[]",
      ],
      [
        'import { hole, type LucideIcon } from "karst/templates";',
        "readonly { label: string; href: string; glyph?: LucideIcon }[]",
      ],
    ]) {
      expect(await iconLinks(imports!, type!)).toMatchObject({
        ok: false,
        reason: "invalid-hole",
        slot: "items",
      });
    }
    for (const from of ["row-keys", "where", "form-steps", "create-fields"]) {
      expect(await links(records, `{ from: "${from}" }`)).toMatchObject({
        ok: false,
        reason: "invalid-hole",
        slot: "items",
      });
    }
  });

  test("a dependency on an unknown slot", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("a", { of: "missing" })}</p>; }\n',
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "a" });
  });

  test("a dependency cycle", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p title={hole<string>("a", { kind: "field-path", of: "b" })}>' +
          '{hole<string>("b", { kind: "field-path", of: "a" })}</p>; }\n',
      ),
    ).toEqual({ reason: "dependency-cycle", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("self", { kind: "field-path", of: "self" })}</p>; }\n',
      ),
    ).toEqual({ reason: "dependency-cycle", slot: "self" });
  });

  test("a dependency on a slot of the wrong kind, or a field path without of", async () => {
    const db = 'import type { CollectionName } from "karst/db";\n';
    // A field path of a plain literal.
    expect(
      await refusal(
        'export function Tpl() { return <p title={hole<string>("c")}>{hole<string>("f", { kind: "field-path", of: "c" })}</p>; }\n',
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "f" });
    // A literal of a collection rather than of a field path.
    expect(
      await refusal(
        `${db}export function Tpl() { return <p title={hole<CollectionName>("c")}>{hole<string>("v", { of: "c" })}</p>; }\n`,
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "v" });
    expect(
      await refusal(
        'export function Tpl() { return <p>{hole<string>("f", { kind: "field-path" })}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "f" });
  });

  test("an expression slot of a collection: library templates only, with a row parameter", async () => {
    const source = (filter: string) => `import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  const keep = ${filter};
  return <p title={hole<CollectionName>("collection")}>{String(keep)}</p>;
}
`;
    const accepted = prepareTemplate(
      await moduleOf(
        source('hole<(row: unknown, query: string) => boolean>("filter", { of: "collection" })'),
      ),
      "Tpl",
      { templateOrigin: "library" },
    );
    if (!accepted.ok) throw new Error(JSON.stringify(accepted));
    expect(slot(accepted.table, "filter")).toMatchObject({
      kind: "expression",
      dependsOn: ["collection"],
    });

    // A project template: nothing yet proves it passes rows of the chosen collection.
    const project = prepareTemplate(
      await moduleOf(source('hole<(row: unknown) => boolean>("filter", { of: "collection" })')),
      "Tpl",
    );
    expect(project).toEqual({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      template: "Tpl",
      reason: "unsupported-type",
      slot: "filter",
    });
  });

  test("an invalid expression dependency or a dependent collection slot", async () => {
    const db = 'import type { CollectionName } from "karst/db";\n';
    const tpl = (body: string) =>
      `${db}export function Tpl() { return <p title={hole<CollectionName>("c")}>${body}</p>; }\n`;
    // Of a plain literal rather than a collection.
    expect(
      await refusal(
        'export function Tpl() { return <p title={hole<string>("c")}>' +
          '{String(hole<(row: unknown) => boolean>("f", { of: "c" }))}</p>; }\n',
        "Tpl",
        "library",
      ),
    ).toEqual({ reason: "unknown-dependency", slot: "f" });
    // No parameter to receive the row.
    expect(
      await refusal(tpl('{String(hole<() => boolean>("f", { of: "c" }))}'), "Tpl", "library"),
    ).toEqual({ reason: "invalid-hole", slot: "f" });
    expect(
      await refusal(
        tpl('{String(hole<boolean>("f", { kind: "expression", of: "c" }))}'),
        "Tpl",
        "library",
      ),
    ).toEqual({ reason: "invalid-hole", slot: "f" });
    // A collection slot never depends on another slot.
    expect(
      await refusal(tpl('{hole<CollectionName>("d", { of: "c" })}'), "Tpl", "library"),
    ).toEqual({ reason: "invalid-hole", slot: "d" });
    expect(await refusal(tpl('{hole<CollectionName>("d", { of: "c" })}'))).toEqual({
      reason: "invalid-hole",
      slot: "d",
    });
  });

  test("a reused name with a different type, spec or inferred kind", async () => {
    expect(
      await refusal(
        'export function Tpl() { return <p title={hole<string>("a")}>{hole<number>("a")}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'export function Tpl() { return <p title={hole<string>("a")}>{hole<string>("a", { required: false })}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
    expect(
      await refusal(
        'import type { JSX } from "solid-js";\n' +
          'export function Tpl() { return <p title={hole<JSX.Element>("a")}>{hole<JSX.Element>("a")}</p>; }\n',
      ),
    ).toEqual({ reason: "invalid-hole", slot: "a" });
  });

  test("an unsupported placement", async () => {
    expect(
      await refusal('export function Tpl() { hole<void>("effect"); return <p />; }\n'),
    ).toEqual({ reason: "unsupported-placement", slot: "effect" });
    expect(
      await refusal(
        'export function Tpl() { return <p title={String({ [hole<string>("k", { kind: "child-template" })]: 1 })} />; }\n',
      ),
    ).toEqual({ reason: "unsupported-placement", slot: "k" });
    expect(
      await refusal(
        'import type { JSX } from "solid-js";\n' +
          'export function Tpl() { return <p title={hole<JSX.Element>("a", { kind: "child-template" })} />; }\n',
      ),
    ).toEqual({ reason: "unsupported-placement", slot: "a" });
    expect(
      await refusal(
        'import type { JSX } from "solid-js";\n' +
          'export function Tpl() { const body = hole<JSX.Element>("a", { kind: "child-template" }); return <p>{body}</p>; }\n',
      ),
    ).toEqual({ reason: "unsupported-placement", slot: "a" });
  });

  test("a read of a sibling module declaration a fill would not carry", async () => {
    expect(
      await refusal(
        'function helper() { return "x"; }\nexport function Tpl() { return <p title={helper()}>{hole<string>("a")}</p>; }\n',
      ),
    ).toEqual({ reason: "module-reference", slot: undefined });
    expect(
      await refusal(
        'type Row = { id: string };\nexport function Tpl(props: { row: Row }) { return <p>{hole<string>("a")}</p>; }\n',
      ),
    ).toEqual({ reason: "module-reference", slot: undefined });
    expect(
      await refusal(
        "type Row = { id: string };\nexport function Tpl(props: { value: unknown }) { return <p title={(props.value as Row).id} />; }\n",
      ),
    ).toEqual({ reason: "module-reference", slot: undefined });
    expect(
      await refusal(
        "type Row = { id: string };\n" +
          'export async function tpl(sql: any) { "use server"; return sql<Row>`select ${hole<string>("a")}`; }\n',
        "tpl",
      ),
    ).toEqual({ reason: "module-reference", slot: undefined });
    // A hole type argument naming a module type: a type-check prelude could not import it.
    expect(
      await refusal(
        'type Row = { id: string };\nexport function Tpl() { return <p>{String(hole<(row: Row) => boolean>("keep"))}</p>; }\n',
      ),
    ).toEqual({ reason: "module-reference", slot: "keep" });
  });
});

describe("child-list preparation", () => {
  test("array JSX holes infer child-list and permit provided values", async () => {
    const table = await prepared(
      `import { hole } from "karst/templates";
export function List() { return <section>{hole<string>("collection")}{hole<JSX.Element[]>("items", { required: false, provides: "collection", doc: "Children in order." })}</section>; }
`,
      "List",
    );
    expect(slot(table, "items")).toMatchObject({
      kind: "child-list",
      required: false,
      provides: "collection",
      doc: "Children in order.",
      occurrences: [{ placement: "child" }],
    });
  });

  test("ambiguous addresses, non-child list placement and optional text boundaries refuse", async () => {
    for (const name of ["a/b", "a[1]", "a]"]) {
      expect(
        prepareTemplate(
          await moduleOf(`import { hole } from "karst/templates";
export function List() { return <section>{hole<JSX.Element[]>("${name}")}</section>; }`),
          "List",
        ),
      ).toMatchObject({ ok: false, reason: "invalid-hole", slot: name });
    }
    for (const body of [
      '<p title={hole<JSX.Element[]>("items", { kind: "child-list" })} />',
      '<p>a {hole<JSX.Element[]>("items", { required: false })} b</p>',
    ]) {
      expect(
        prepareTemplate(
          await moduleOf(`import { hole } from "karst/templates";
export function List() { return ${body}; }`),
          "List",
        ),
      ).toMatchObject({ ok: false });
    }
  });
});

describe("optional array elements", () => {
  const source = (element: string) => `import { hole, optionalMember } from "karst/templates";
export function Tpl() {
  const items = ["a"].concat(${element});
  return <p>{items.join(",")}</p>;
}
`;

  test("an optional .concat element is admitted and gated by its boolean slot", async () => {
    const file = await moduleOf(
      source(
        '[optionalMember(hole<boolean>("extra", { required: false }), hole<string>("extraText"))]',
      ),
    );
    const result = prepareTemplate(file, "Tpl");
    if (!result.ok) throw new Error(JSON.stringify(result));
    const { table } = result;
    expect(table.optionalMembers).toEqual([{ path: expect.any(Array), slot: "extra" }]);
    expect(at(table.nf, table.optionalMembers![0]!.path.slice(0, -1)).kind).toBe("ArrayLit");
    expect(slot(table, "extraText")).toMatchObject({ kind: "literal", required: true });
    const filled = (fills: Readonly<Record<string, TemplateFillValue>>) => {
      const outcome = fillTemplate(table, fills, {
        program: null,
        instanceKey: "a",
        modules: [file],
      });
      if (outcome.kind !== "filled") return outcome;
      expect(outcome.covered).toBe(true);
      return printModule(
        assignIdsSync({ kind: "Module", atoms: [], children: [outcome.declaration] }),
        { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS },
      );
    };
    // Omitted or false removes the element, and its slots are not required.
    const omitted: readonly Readonly<Record<string, TemplateFillValue>>[] = [
      {},
      { extra: { kind: "literal", value: false } },
    ];
    for (const fills of omitted) {
      const printed = filled(fills) as string;
      expect(printed).toContain('["a"].concat([])');
      expect(printed).not.toMatch(/optionalMember|hole/u);
    }
    // True keeps the element, whose slots are then required.
    expect(filled({ extra: { kind: "literal", value: true } })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["extraText"],
    });
    expect(
      filled({
        extra: { kind: "literal", value: true },
        extraText: { kind: "literal", value: "b" },
      }),
    ).toContain('["a"].concat(["b"])');
    expect(filled({ extra: { kind: "literal", value: "yes" } })).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "extra",
    });
  });

  test("a marker that is not an array element or object member value refuses", async () => {
    for (const element of [
      'optionalMember(hole<boolean>("extra"), ["b"])',
      '[...optionalMember(hole<boolean>("extra"), ["b"])]',
      '[optionalMember(hole<string>("extra"), "b")]',
      // A derived condition names both the slot it is of and its source.
      '[optionalMember(hole<boolean>("extra", { from: "relationship-filters" }), "b")]',
    ]) {
      expect(prepareTemplate(await moduleOf(source(element)), "Tpl")).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        reason: "invalid-hole",
      });
    }
  });
});

describe("optional JSX attributes", () => {
  const source = (element: string) => `import { hole, optionalMember } from "karst/templates";
import { Button } from "karst/catalog";
export function Tpl() {
  return ${element};
}
`;
  const marker = (name: string, value = '"b"') =>
    `optionalMember(hole<boolean>("${name}", { required: false }), ${value})`;

  test("a marker that is an attribute's whole value is admitted, also twice on one element", async () => {
    const table = await prepared(
      source(`<Button title={${marker("titled")}} aria-label={${marker("labelled")}}>Go</Button>`),
      "Tpl",
    );
    expect(table.optionalMembers?.map((member) => member.slot)).toEqual(["titled", "labelled"]);
    for (const member of table.optionalMembers!)
      expect(at(table.nf, member.path.slice(0, -1)).kind).toBe("Attr");
  });

  test("a marker inside an attribute's value, in a spread or as a child refuses", async () => {
    for (const element of [
      `<Button title={"a".length > 0 && ${marker("extra")}}>Go</Button>`,
      `<Button {...${marker("extra", '{ title: "b" }')}}>Go</Button>`,
      `<Button>{${marker("extra")}}</Button>`,
      // A bare `"use server"` function is a server attribute only when it is the whole value.
      `<Button onClick={${marker("extra", 'async () => { "use server"; return 1; }')}}>Go</Button>`,
    ]) {
      expect(prepareTemplate(await moduleOf(source(element)), "Tpl"), element).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_PREPARATION_FAILED",
        reason: "invalid-hole",
      });
    }
  });
});

test("an aliased collection marker import stays when every optional member is removed", async () => {
  const file = await moduleOf(`import { hole, optionalMember } from "karst/templates";
import { collection as defineCollection, type CollectionName } from "karst/db";
export const Tpl = defineCollection("tpl" as CollectionName, {
  title: { type: "text" },
  pinned: optionalMember(hole<boolean>("pinned", { required: false }), { type: "boolean" }),
});`);
  const result = prepareTemplate(file, "Tpl", { templateOrigin: "library" });
  if (!result.ok) throw new Error(JSON.stringify(result));
  expect(result.table.optionalImports).toBeUndefined();
  const outcome = fillTemplate(
    result.table,
    {},
    { program: null, instanceKey: "a", modules: [file] },
  );
  if (outcome.kind !== "filled") throw new Error(JSON.stringify(outcome));
  expect(outcome.imports.map((row) => [row.imported, row.local])).toContainEqual([
    "collection",
    "defineCollection",
  ]);
});

describe("instanceKey() marker", () => {
  const source = (
    body: string,
    imports = 'import { hole, instanceKey } from "karst/templates";',
  ) => `${imports}
export function Keyed() {
${body}
}
`;

  test("records each call by resolved binding, outside the slot table", async () => {
    const file = await moduleOf(
      source(
        '  const key = instanceKey();\n  return <p data-key={key} title={instanceKey()}>{hole<string>("label")}</p>;',
      ),
    );
    const result = prepareTemplate(file, "Keyed");
    if (!result.ok) throw new Error(JSON.stringify(result));
    const { table } = result;
    expect(table.slots.map((row) => row.id)).toEqual(["label"]);
    expect(table.instanceKeys).toHaveLength(2);
    for (const occurrence of table.instanceKeys!) {
      const call = at(table.nf, occurrence.path);
      expect(call.kind).toBe("Call");
      expect(call.id).toBe(occurrence.placeholderId);
    }
    expect(table.imports.map((row) => row.imported)).not.toContain("instanceKey");
    const outcome = fillTemplate(
      table,
      { label: { kind: "literal", value: "x" } },
      { program: null, instanceKey: "a", modules: [file] },
    );
    if (outcome.kind !== "filled") throw new Error(JSON.stringify(outcome));
    expect(outcome.covered).toBe(true);
    const printed = printModule(
      assignIdsSync({ kind: "Module", atoms: [], children: [outcome.declaration] }),
      { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS },
    );
    expect(printed).not.toContain("instanceKey");
    expect(printed.match(/"Keyed i:a\/root\/0;"/gu)).toHaveLength(2);
  });

  test("an aliased import is the marker", async () => {
    const file = await moduleOf(
      source(
        '  return <p data-key={key()}>{hole<string>("label")}</p>;',
        'import { hole, instanceKey as key } from "karst/templates";',
      ),
    );
    const result = prepareTemplate(file, "Keyed");
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.table.instanceKeys).toHaveLength(1);
    expect(result.table.imports.map((row) => row.local)).not.toContain("key");
    const outcome = fillTemplate(
      result.table,
      { label: { kind: "literal", value: "x" } },
      { instanceKey: "a", program: null, modules: [file] },
    );
    if (outcome.kind !== "filled") throw new Error(JSON.stringify(outcome));
    const printed = printModule(
      assignIdsSync({ kind: "Module", atoms: [], children: [outcome.declaration] }),
      { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS },
    );
    expect(printed).toContain('"Keyed i:a/root/0;"');
    expect(printed).not.toContain("key()");
  });

  test("a project function named instanceKey is not the marker", async () => {
    const file = await moduleOf(
      source(
        '  return <p data-key={instanceKey()}>{hole<string>("label")}</p>;',
        'import { hole } from "karst/templates";\nimport { instanceKey } from "./keys";',
      ),
      [{ path: "app/keys.ts", source: 'export function instanceKey(): string { return "k"; }\n' }],
    );
    const result = prepareTemplate(file, "Keyed");
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.table.instanceKeys).toBeUndefined();
    expect(result.table.imports.map((row) => row.imported)).toContain("instanceKey");
  });

  test.each([
    // The template reads the imported marker, so its binding stays a value binding.
    [
      '  const keyOf = () => { const instanceKey = () => "x"; return instanceKey(); };\n' +
        '  return <p data-key={instanceKey()} title={keyOf()}>{hole<string>("label")}</p>;',
      "invalid-hole",
    ],
    ['  return <p data-key={instanceKey("x")}>{hole<string>("label")}</p>;', "invalid-hole"],
    ['  return <p data-key={instanceKey<string>()}>{hole<string>("label")}</p>;', "invalid-hole"],
    [
      '  const read = instanceKey;\n  return <p data-key={read()}>{hole<string>("label")}</p>;',
      "invalid-hole",
    ],
    ['  instanceKey();\n  return <p>{hole<string>("label")}</p>;', "unsupported-placement"],
  ])("refuses %s", async (body, reason) => {
    expect(prepareTemplate(await moduleOf(source(body)), "Keyed")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason,
    });
  });

  test("keys a component-scoped live query and keeps its wrapper import", async () => {
    const file = await moduleOf(
      source(
        [
          '  const rows = withLiveRefresh(query(async (term: string) => { "use server"; return term; }, instanceKey()));',
          '  return <p>{String(rows.key)}{hole<string>("label")}</p>;',
        ].join("\n"),
        [
          'import { query } from "@solidjs/router";',
          'import { withLiveRefresh } from "karst/reactive-data";',
          'import { hole, instanceKey } from "karst/templates";',
        ].join("\n"),
      ),
    );
    const result = prepareTemplate(file, "Keyed");
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.table.instanceKeys).toHaveLength(1);
    expect(result.table.imports.map((row) => row.imported).sort()).toEqual([
      "query",
      "withLiveRefresh",
    ]);
  });

  test("a call outside the template declaration refuses", async () => {
    const file = await moduleOf(`import { hole, instanceKey } from "karst/templates";
export const key = instanceKey();
export function Keyed() { return <p>{hole<string>("label")}</p>; }
`);
    expect(prepareTemplate(file, "Keyed")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "hole-outside-template",
    });
  });
});

describe("field-tones preparation", () => {
  const source = (
    type = 'readonly { key: string; value: string; tone: "success" | "warning" }[]',
  ) => `import { hole } from "karst/templates";
import type { CollectionName } from "karst/db";
export function Tpl() {
  const collection = hole<CollectionName>("collection");
  const tones = hole<${type}>("tones", { of: "collection", from: "field-tones", required: false });
  return <p data-collection={collection} data-tones={tones} />;
}`;
  test("records scalar members and leaves the source optional", async () => {
    const result = prepareTemplate(await moduleOf(source()), "Tpl", { templateOrigin: "library" });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(slot(result.table, "tones")).toMatchObject({
      kind: "literal",
      from: "field-tones",
      required: false,
      rowKeys: {
        kind: "array",
        members: [
          { name: "key", type: { kind: "string" } },
          { name: "value", type: { kind: "string" } },
          { name: "tone", type: { kind: "literal-union", values: ["success", "warning"] } },
        ],
      },
    });
  });
  test.each([
    '{ key: string; value: string; tone: "success" }',
    'readonly { key: string; value: number; tone: "success" }[]',
    "readonly { key: string; value: string; tone: string }[]",
    'readonly { key: string; tone: "success" }[]',
  ])("rejects unsupported shapes %s", async (type) => {
    expect(
      prepareTemplate(await moduleOf(source(type)), "Tpl", { templateOrigin: "library" }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_PREPARATION_FAILED",
      reason: "invalid-hole",
      slot: "tones",
    });
  });
  test("collection-independent chart-data needs no of", async () => {
    const result = prepareTemplate(
      await moduleOf(
        'import { hole } from "karst/templates"; export function Tpl() { return <p data-value={hole<{ labels: readonly string[] }>("data", { from: "chart-data" })} />; }',
      ),
      "Tpl",
      { templateOrigin: "library" },
    );
    expect(result).toMatchObject({ ok: true });
  });
});
