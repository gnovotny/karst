import { describe, expect, test } from "vitest";

import { normalizeSource, printModule } from "../src/index.js";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

describe("class/style expression normal form", () => {
  test("className object values canonicalize to class and retain entry order", async () => {
    const graph = await normalizeSource(
      'export function App(props: {}) { return <div className={{ "p-4": true, muted: false }} />; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const canonical = await normalizeSource(
      'export function App(props: {}) { return <div class={{ "p-4": true, muted: false }} />; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

    expect(printed).toContain('class={{ "p-4": true, muted: false }}');
    expect(printed).not.toContain("className");
    expect(graph.id).toBe(canonical.id);
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      graph.id,
    );
  });

  test("native recursive class arrays retain removals and reactive entries", async () => {
    const graph = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        "export function App(props: {}) {",
        "  const [active, setActive] = createSignal(true);",
        '  return <div class={["array-token", { active: active() }, active() ? [true, 2, 0, ["nested-token", false, null, undefined]] : undefined]} />;',
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

    expect(printed).toContain('[true, 2, 0, ["nested-token", false, null, undefined]]');
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      graph.id,
    );
  });

  test("style object values retain shorthand/longhand order and reactive entries", async () => {
    const graph = await normalizeSource(
      [
        'import { createSignal } from "solid-js";',
        "export function App(props: {}) {",
        '  const [gap, setGap] = createSignal("8px");',
        '  return <div style={{ margin: "0", "margin-left": gap(), "--gap": "8px" }} />;',
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

    expect(printed.indexOf('margin: "0"')).toBeLessThan(printed.indexOf('"margin-left": gap()'));
    expect(printed.indexOf('"margin-left": gap()')).toBeLessThan(printed.indexOf('"--gap": "8px"'));
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      graph.id,
    );

    const ordered = await normalizeSource(
      'export function App(props: {}) { return <div style={{ margin: "0", "margin-left": "8px" }} />; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const reordered = await normalizeSource(
      'export function App(props: {}) { return <div style={{ "margin-left": "8px", margin: "0" }} />; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const equivalentFormatting = await normalizeSource(
      "export function App(props: {}) { return <div style={ { 'margin': '0', 'margin-left': '8px' } } />; }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(ordered.id).not.toBe(reordered.id);
    expect(ordered.id).toBe(equivalentFormatting.id);
  });

  test("zero-argument ordinary helpers and calls with constant arguments remain authored calls", async () => {
    const graph = await normalizeSource(
      [
        'function makeStyle() { return { color: "red" }; }',
        "function classes(base: string) { return base; }",
        "export function App(props: {}) {",
        '  return <div class={classes("p-4")} style={makeStyle()} />;',
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

    expect(printed).toContain('class={classes("p-4")}');
    expect(printed).toContain("style={makeStyle()}");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      graph.id,
    );

    const alias = await normalizeSource(
      [
        'function makeClass() { return "p-4"; }',
        "export function App(props: {}) { return <div className={makeClass()} />; }",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const canonical = await normalizeSource(
      [
        'function makeClass() { return "p-4"; }',
        "export function App(props: {}) { return <div class={makeClass()} />; }",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(alias.id).toBe(canonical.id);
  });

  test("value helpers, native conditions and event factories retain calls", async () => {
    await expect(
      normalizeSource(
        [
          "export function App({ makeStyle }: { makeStyle: () => { color: string } }) {",
          "  return <div style={makeStyle()} />;",
          "}",
          "",
        ].join("\n"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeTruthy();

    const helper = [
      'function helper() { return "value"; }',
      "function isDisabled() { return true; }",
      "function makeHandler() { return async () => {}; }",
      "",
    ].join("\n");
    await expect(
      normalizeSource(
        `${helper}export function App(props: {}) { return <button title={helper()} disabled={isDisabled()} />; }\n`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeTruthy();
    const condition = await normalizeSource(
      `${helper}export function App(props: {}) { return <Show when={helper()}><div /></Show>; }\n`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(condition, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "when={helper()}",
    );
    expect(
      (
        await normalizeSource(
          printModule(condition, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        )
      ).id,
    ).toBe(condition.id);
    await expect(
      normalizeSource(`${helper}const root = <Show when={helper()}><div /></Show>;\n`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeTruthy();
    const event = await normalizeSource(
      `${helper}export function App(props: {}) { return <div onClick={makeHandler()} />; }\n`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(event, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "onClick={makeHandler()}",
    );
    expect(
      (
        await normalizeSource(printModule(event, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(event.id);
  });

  test("class and className still refuse as one duplicate after alias normalization", async () => {
    await expect(
      normalizeSource(
        'export function App(props: {}) { return <div class="a" className={{ b: true }} />; }\n',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({ code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" });
  });
});
