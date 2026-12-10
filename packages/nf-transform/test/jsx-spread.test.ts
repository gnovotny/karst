import { deepEqualNode } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { normalizeProjectModules } from "../src/project";
import { printProject } from "../src/print-project";
import { harvestClassCandidates } from "../src/class-candidate-harvest";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

describe("ordered JSX attributes", () => {
  test.each([
    'function View(props: { title: string }) { return <div z="first" {...props} id="last" />; }',
    'function View() { return <div z="first" id="last" a="end" />; }',
    'function View(props: { title: string }) { return <div {...{ ...props, title: "last" }} />; }',
    "function helper() {} function View() { return <button {...{ onClick: () => helper() }} />; }",
    'function props() { return { title: "hello" }; } function View() { return <div {...props()} />; }',
  ])("round-trips authored order: %s", async (source) => {
    const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      root.id,
    );
    if (source.includes('z="first"')) {
      expect(printed.indexOf('z="first"')).toBeLessThan(printed.indexOf('id="last"'));
    }
    if (source.includes("{...")) expect(printed).toContain("{...");
  });

  test("rejects duplicate explicit attributes across a spread", async () => {
    await expect(
      normalizeSource('function View(props: {}) { return <div id="a" {...props} id="b" />; }', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).rejects.toMatchObject({ code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" });
  });

  test.each([
    'function View(props: {}) { return <div {...props} /* label */ title="hello" />; }',
    'function View(props: { title: string }) { return <div {...{ title: props.title /* value */ + "!" }} />; }',
  ])("preserves supported comments around spread operands: %s", async (source) => {
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printProject(project)[0]!.text;
    const again = await normalizeProjectModules([{ path: "app/main.tsx", source: printed }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
    expect(printProject(again)[0]!.text).toBe(printed);
    expect(again.files[0]!.sourceComments!.rows.map((row) => row.text)).toEqual(
      project.files[0]!.sourceComments!.rows.map((row) => row.text),
    );
  });

  test("namespaced attributes preserve their exact key across canonical round-trip", async () => {
    const module = await normalizeSource(
      'const root = <svg xmlns:xlink="http://www.w3.org/1999/xlink" />;\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });

    expect(printed).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    expect(deepEqualNode(module, reparsed)).toBe(true);
    expect(reparsed.id).toBe(module.id);
  });
});

describe("spread class harvest", () => {
  test("harvests class literals from closed bags and degrades unknown effective class", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source:
            'function View(props: {}) { return <div><div {...{ class: "flex p-4" }} /><div class="hidden" {...props} /></div>; }',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const harvest = harvestClassCandidates(project.files, {
      origin: "session",
      generationTier: "workspace-author",
    });
    expect(harvest.sites.map((site) => site.candidate)).toEqual(["flex", "p-4"]);
    expect(harvest.degradations).toHaveLength(1);
    expect(harvest.degradations[0]!.diagnostic.code).toBe("KST_CLASS_STRING_NOT_STATIC");
  });
});
