import { describe, expect, it } from "vitest";

import { decode, encode } from "@karst/nf-core";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const component = (head: string): string => `${head} function App() { return <div>Hello</div>; }`;

describe("default component export identity", () => {
  it("admits a direct named default component declaration", async () => {
    const module = await normalizeSource(component("export default"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(module.children[0]).toMatchObject({
      kind: "ComponentDecl",
      atoms: ["App"],
      defaultExport: true,
    });
    expect(module.children[0]!.exported).toBeUndefined();
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "export default function App()",
    );
  });

  it("canonicalizes a same-file default binding to the direct form", async () => {
    const module = await normalizeSource(
      "function App() { return <div>Hello</div>; }\nexport default App;",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("export default function App()");
    expect(printed).not.toContain("export default App;");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      module.id,
    );
  });

  it("preserves simultaneous named and default bindings", async () => {
    const module = await normalizeSource(
      "export function App() { return <div>Hello</div>; }\nexport default App;",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children[0]).toMatchObject({ exported: true, defaultExport: true });
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("export function App()");
    expect(printed).toContain("export default App;");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      module.id,
    );
  });

  it("gives named-only, default-only, and dual bindings distinct identities", async () => {
    const named = await normalizeSource(component("export"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const defaulted = await normalizeSource(component("export default"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const dual = await normalizeSource(
      "export function App() { return <div>Hello</div>; }\nexport default App;",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(new Set([named.id, defaulted.id, dual.id])).toHaveLength(3);
    expect(
      new Set([named.children[0]!.id, defaulted.children[0]!.id, dual.children[0]!.id]),
    ).toHaveLength(3);
  });

  it("round-trips the default binding through wire v2", async () => {
    const module = await normalizeSource(component("export default"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const wire = encode(module);
    expect(wire.defaultExport).toBeTypeOf("number");
    expect(wire.exports).toEqual([]);
    const decoded = decode(wire);
    expect(decoded.id).toBe(module.id);
    expect(decoded.children[0]!.defaultExport).toBe(true);
  });

  it("lowers both default import spellings to one binding that prints as the default clause", async () => {
    const clause = await normalizeSource(
      'import App from "./app";\nexport function use() { return App; }',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const named = await normalizeSource(
      'import { default as App } from "./app";\nexport function use() { return App; }',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(named.id).toBe(clause.id);
    const printed = printModule(clause, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain('import App from "./app";');
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      clause.id,
    );
  });

  it("round-trips a default clause beside named bindings and a type-only default import", async () => {
    for (const source of [
      'import App, { helper } from "./app";\nexport function use() { return [App, helper]; }',
      'import type Props from "./props";\nexport function use(value: Props) { return value; }',
    ]) {
      const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain(source.split("\n")[0]!);
      expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
        module.id,
      );
    }
  });

  it("admits default imports of npm packages in either spelling, printed as the default form", async () => {
    const read = 'export const c = clsx("a");\nexport function App() { return <div />; }';
    for (const [source, app, clause] of [
      ['import clsx from "clsx";', read, "import clsx"],
      ['import { default as clsx } from "clsx";', read, "import clsx"],
      [
        'import clsx, { clsx as named } from "clsx";',
        'export const c = clsx(named("a"));\nexport function App() { return <div />; }',
        "import clsx, ",
      ],
      [
        'import type Clsx from "clsx";',
        "export function App(props: { c?: Clsx }) { return <div />; }",
        "import type Clsx",
      ],
      // An unread default binding is a type binding of its statement, not an `import type`.
      [
        'import clsx from "clsx";',
        "export function App() { return <div />; }",
        "import { type default as clsx }",
      ],
    ] as const) {
      const module = await normalizeSource(`${source}\n${app}`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed.startsWith(clause), `${source}: ${printed}`).toBe(true);
      expect(
        (await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id,
        source,
      ).toBe(module.id);
    }
    expect(
      (
        await normalizeSource(
          'import clsx from "clsx";\nexport function App() { return <div />; }',
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        )
      ).id,
    ).toBe(
      (
        await normalizeSource(
          'import { default as clsx } from "clsx";\nexport function App() { return <div />; }',
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        )
      ).id,
    );
  });

  it("refuses default imports of karst modules", async () => {
    for (const source of [
      'import Catalog, { AppNav } from "karst/catalog";',
      'import { default as Db } from "karst/db";',
      'import Core from "@karst/nf-core";',
      'import t from "karst";',
    ]) {
      await expect(
        normalizeSource(`${source}\nexport function App() { return <div />; }`, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        source,
      ).rejects.toMatchObject({
        code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
        message: expect.stringContaining("default imports of karst modules are not admitted"),
      });
    }
  });

  it("refuses default re-exports", async () => {
    for (const source of [
      'export { default } from "./app";',
      'export { default as App } from "./app";',
      'export { App as default } from "./app";',
    ]) {
      await expect(
        normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        source,
      ).rejects.toMatchObject({
        code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
        message: expect.stringContaining("default re-exports are not admitted"),
      });
    }
  });

  it("refuses anonymous default declarations", async () => {
    await expect(
      normalizeSource("export default function () { return <div />; }", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    } satisfies Partial<NormalizeError>);
  });

  it("refuses arbitrary default expressions", async () => {
    await expect(
      normalizeSource("export default <div />;", { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    } satisfies Partial<NormalizeError>);
  });

  it("refuses a default on a server declaration", async () => {
    for (const [source, code] of [
      [
        '"use server";\nexport default async function load() { return 1; }',
        "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      ],
      [
        'export default async function load() { "use server"; return 1; }',
        "KST_SERVER_FUNCTION_INVALID",
      ],
    ] as const) {
      await expect(
        normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        source,
      ).rejects.toMatchObject({
        code,
      } satisfies Partial<NormalizeError>);
    }
  });

  it("refuses a same-file default binding to a non-component", async () => {
    await expect(
      normalizeSource("function helper() { return 1; }\nexport default helper;", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
    } satisfies Partial<NormalizeError>);
  });
});
