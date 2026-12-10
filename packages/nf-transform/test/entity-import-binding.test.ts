import { describe, expect, test } from "vitest";

import {
  entityStatementFromNorm,
  isEntityDecl,
  normalizeProjectModules,
  printProject,
} from "../src/index";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const canonicalSource = `import { collection } from "karst/db";
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean" },
});
`;

describe("ordinary karst/db collection authoring imports", () => {
  test("adding an operation import does not change collection schema or declaration identity", async () => {
    const markerOnly = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: canonicalSource,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const withRuntimeCapability = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: canonicalSource.replace("import { collection }", "import { collection, find }"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const markerDecl = markerOnly.files[0]!.nf.children.find(isEntityDecl)!;
    const capabilityDecl = withRuntimeCapability.files[0]!.nf.children.find(isEntityDecl)!;

    expect(capabilityDecl.id).toBe(markerDecl.id);
    expect(entityStatementFromNorm(capabilityDecl)).toEqual(entityStatementFromNorm(markerDecl));
    // The import statement is an NF node: the module differs by its added binding.
    expect(withRuntimeCapability.files[0]!.nf.id).not.toBe(markerOnly.files[0]!.nf.id);
  });

  test("aliases normalize by imported binding identity and print as authored", async () => {
    const canonical = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: canonicalSource,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const aliased = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: `import { collection as defineCollection } from "karst/db";
export const Task = defineCollection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean" },
});
`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const canonicalDecl = canonical.files[0]!.nf.children.find(isEntityDecl)!;
    const aliasedDecl = aliased.files[0]!.nf.children.find(isEntityDecl)!;
    expect(aliasedDecl.id).toBe(canonicalDecl.id);
    expect(entityStatementFromNorm(aliasedDecl)).toEqual(entityStatementFromNorm(canonicalDecl));
    const printed = printProject(aliased)[0]!.text;
    expect(printed).toContain('import { collection as defineCollection } from "karst/db";');
    expect(printed).toContain('export const Task = defineCollection("task", {');
  });

  test("a lexical shadow of an import alias remains an ordinary call", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: `import { collection as defineCollection } from "karst/db";
export const Task = defineCollection("task", { title: { type: "text" } });
export function ordinary(defineCollection, fields) {
  return defineCollection("not-a-collection", fields);
}
`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(project.files[0]!.nf.children.filter(isEntityDecl)).toHaveLength(1);
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('return defineCollection("not-a-collection", fields);');
  });

  test("module-scope collection shadows survive canonical print and reparse", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.ts",
          source: `import { collection as defineCollection } from "karst/db";
function ordinary(value, fields) { return { value, fields }; }
const collection = ordinary;
const fields = { label: "ordinary" };
export const Task = defineCollection("task", { title: { type: "text" } });
export function useOrdinary() { return collection(fields.label, {}); }
`,
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printProject(project)[0]!.text;
    expect(printed).toContain('import { collection as defineCollection } from "karst/db";');

    const reparsed = await normalizeProjectModules([{ path: "app/main.ts", source: printed }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(reparsed.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(entityStatementFromNorm(reparsed.files[0]!.nf.children.find(isEntityDecl)!)).toEqual(
      entityStatementFromNorm(project.files[0]!.nf.children.find(isEntityDecl)!),
    );
    expect(printProject(reparsed)[0]!.text).toBe(printed);
    expect(printed).toContain("return collection(fields.label, {});");
  });

  test.each([
    ['const Task = collection("task", { title: { type: "text" } });\n', "collection"],
    [
      'import { collection } from "karst/db";\nconst Task = defineCollection("task", { title: { type: "text" } });\n',
      "defineCollection",
    ],
  ])("gives an unbound %s no parser-level exception", async (source, name) => {
    // An ordinary unbound read: it refuses as unbound (#1243), not as a collection declaration.
    await expect(
      normalizeProjectModules([{ path: "app/main.ts", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      repair: { id: "declare-element-reference", params: { name } },
    });
  });
});
