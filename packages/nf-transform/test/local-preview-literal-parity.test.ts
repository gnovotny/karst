/**
 * Local preview P1 (docs/specs/execution.md#previews): for a literal slot (a literal
 * JSX attribute value, or an element's sole text child), `jsx.property.set` with a literal value
 * and `jsx.content.set` through the NF operation executor, and cold normalization of the spliced
 * bytes, give the module NF that nf-core's local builder (`localLiteralCandidateV1`) gives for the
 * value the save writes. Compared by root id.
 */
import { describe, expect, test } from "vitest";
import {
  localLiteralCandidateV1,
  nodeAtPath,
  replaceLiteralV1,
  type NfUnitV1,
  type LocalLiteralSlotV1,
  type LocalLiteralValueV1,
  type NormNode,
} from "@karst/nf-core";
import { Attr, Element, JsxText, NumLit } from "@karst/nf-core/nodes";

import { applyNfOperationsV1, type NfOperationV1 } from "../src/nf-operations";
import { normalizeProjectModulesSync, type NormFile } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const OPTIONS = { admitsVehicleSpecifier: () => true };
const MAIN_PATH = "app/main.tsx";

const SOURCE = `export default function App() {
  return (
    <main>
      <h1 id="title" class="p-4" title="a" tabIndex={1}>Hello</h1>
      <button id="go" disabled={true} hidden>
        Go
      </button>
      <input id="field" tabIndex={-1} step={1.5} title={"braced"} />
      <p id="lines">
        line one
        line two
      </p>
      <span id="padded"> padded </span>
    </main>
  );
}
`;

function moduleOf(source: string): NormFile {
  return normalizeProjectModulesSync([{ path: MAIN_PATH, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...OPTIONS,
  }).files.find((file) => file.path === MAIN_PATH)!;
}

/** The path of the element whose `id` attribute is `id`. */
function elementPath(root: NormNode, id: string): readonly number[] {
  const found: number[][] = [];
  const visit = (node: NormNode, path: number[]): void => {
    if (Element.is(node)) {
      const attr = Element.attrs(node).find(
        (row) => Attr.is(row) && Attr.name(row) === "id" && row.children[0]?.atoms[0] === id,
      );
      if (attr !== undefined) found.push(path);
    }
    node.children.forEach((child, at) => visit(child, [...path, at]));
  };
  visit(root, []);
  expect(found, id).toHaveLength(1);
  return found[0]!;
}

/** The path of an element's attribute value (the slot of a property edit). */
function attrValuePath(root: NormNode, id: string, name: string): readonly number[] {
  const path = elementPath(root, id);
  const element = nodeAtPath(root, path)! as NormNode & { kind: "Element" };
  const at = Element.attrs(element).findIndex((row) => Attr.is(row) && Attr.name(row) === name);
  expect(at, name).toBeGreaterThanOrEqual(0);
  return [...path, ...Element.attrPath(element, at), Attr.slots.value];
}

/** The path of an element's sole text child (the slot of a content edit). */
function textPath(root: NormNode, id: string): readonly number[] {
  const path = elementPath(root, id);
  const element = nodeAtPath(root, path)! as NormNode & { kind: "Element" };
  expect(Element.contentChildCount(element)).toBe(1);
  expect(JsxText.is(Element.content(element)[0]!)).toBe(true);
  return [...path, Element.contentChildSlot(element, 0)];
}

/**
 * The local builder's module NF for `value` at `path`, over a unit that holds only the module: the
 * unit's rows are P2's; here only the leaf and the rehashed module count.
 */
function localModule(
  root: NormNode,
  target: LocalLiteralSlotV1["target"],
  path: readonly number[],
  value: LocalLiteralValueV1,
): NormNode {
  const result = localLiteralCandidateV1(
    {
      unit: {
        moduleId: root.id,
        owned: [],
        queries: [],
        actions: [],
        sites: [],
      } as unknown as NfUnitV1,
      node: root,
    },
    { target, kind: value.kind, moduleId: root.id, unitId: "local", path },
    value,
  );
  if (!result.ok) throw new Error(`builder refused: ${result.reason}`);
  expect(result.unit.unit.moduleId).toBe(result.unit.node.id);
  return result.unit.node;
}

interface Outcome {
  readonly executor: NormNode;
  readonly cold: NormNode;
  readonly text: string;
  readonly hunks: readonly { readonly text: string }[] | undefined;
}

/** Apply one operation and cold-normalize the saved (spliced) bytes. */
function execute(source: string, operation: NfOperationV1): Outcome {
  const file = moduleOf(source);
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: [file],
    operations: [operation],
    reprint: false,
  });
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  const changed = outcome.changed.find((row) => row.path === MAIN_PATH);
  if (changed === undefined) throw new Error("unchanged");
  return {
    executor: changed.file.nf,
    cold: moduleOf(changed.text).nf,
    text: changed.text,
    hunks: changed.hunks,
  };
}

function handle(source: string, id: string) {
  const root = moduleOf(source).nf;
  return {
    kind: "node",
    path: MAIN_PATH,
    id: nodeAtPath(root, elementPath(root, id))!.id,
  } as const;
}

/** Executor NF, cold NF of the saved bytes and the local replacement are one NF. */
function expectParity(outcome: Outcome, local: NormNode): void {
  expect(outcome.executor.id).toBe(outcome.cold.id);
  expect(local.id).toBe(outcome.cold.id);
}

function propertySet(
  id: string,
  name: string,
  valueExpression: string,
  value: LocalLiteralValueV1,
) {
  const root = moduleOf(SOURCE).nf;
  const outcome = execute(SOURCE, {
    kind: "jsx.property.set",
    target: handle(SOURCE, id),
    name,
    valueExpression,
  });
  const path = attrValuePath(root, id, name);
  const local = localModule(root, { kind: "attribute", name }, path, value);
  return { outcome, local, path };
}

function contentSet(id: string, text: string) {
  const root = moduleOf(SOURCE).nf;
  const outcome = execute(SOURCE, {
    kind: "jsx.content.set",
    target: handle(SOURCE, id),
    content: { kind: "text", text },
  });
  const local = localModule(root, { kind: "text" }, textPath(root, id), { kind: "text", text });
  return { outcome, local };
}

describe("P1: string attribute slots", () => {
  test.each([
    { label: "plain", value: "b" },
    { label: "double quote", value: 'say "hi"' },
    { label: "single quote", value: "it's" },
    { label: "backslash", value: "a\\b" },
    { label: "ampersand and an entity spelling", value: "Tom &amp; Jerry & co" },
    { label: "angle brackets and braces", value: "<b>{x}</b>" },
    { label: "line feed and tab", value: "one\ntwo\tthree" },
    { label: "unicode and an astral character", value: "Grüße 日本 🎉" },
    { label: "empty", value: "" },
    { label: "leading and trailing spaces", value: "  spaced  " },
    { label: "whitespace only", value: " " },
    { label: "a lone surrogate (refused only in text)", value: "a\ud800" },
  ])("title $label: executor, cold and local agree", ({ value }) => {
    const { outcome, local } = propertySet("title", "title", JSON.stringify(value), {
      kind: "string",
      text: value,
    });
    expectParity(outcome, local);
  });

  test.each([
    { label: "a utility list", value: "bg-amber-200 p-4" },
    { label: "a partly typed utility", value: "bg-amb" },
    { label: "irregular spaces and a repeat", value: "  p-4   p-4 text-xl " },
    { label: "a variant and an arbitrary value", value: "hover:bg-[#fff] w-[calc(100%-2px)]" },
  ])("class to $label: executor, cold and local agree", ({ value }) => {
    const { outcome, local } = propertySet("title", "class", JSON.stringify(value), {
      kind: "string",
      text: value,
    });
    expectParity(outcome, local);
  });

  test("an expression-container string slot (title={'braced'}) takes the same StrLit", () => {
    const root = moduleOf(SOURCE).nf;
    expect(nodeAtPath(root, attrValuePath(root, "field", "title"))!.kind).toBe("StrLit");
    const { outcome, local } = propertySet("field", "title", '"b"', { kind: "string", text: "b" });
    expectParity(outcome, local);
    // The splice prints the attribute form, not the container: the bytes change shape, the NF does not.
    expect(outcome.text).toContain('title="b"');
  });
});

describe("P1: number attribute slots", () => {
  test.each([
    { label: "1 to 2", value: 2 },
    { label: "to 0", value: 0 },
    { label: "to a decimal", value: 2.25 },
    { label: "to a large integer", value: 1e21 },
    { label: "to a small exponent", value: 1e-7 },
  ])("tabIndex $label: executor, cold and local agree", ({ value }) => {
    const { outcome, local } = propertySet("title", "tabIndex", String(value), {
      kind: "number",
      number: value,
    });
    expectParity(outcome, local);
  });

  test("a decimal slot (step={1.5}) to another decimal", () => {
    const { outcome, local } = propertySet("field", "step", "0.25", {
      kind: "number",
      number: 0.25,
    });
    expectParity(outcome, local);
  });

  test("a negative number is a Unary minus over a NumLit, not a NumLit with a sign", () => {
    const root = moduleOf(SOURCE).nf;
    const negative = nodeAtPath(root, attrValuePath(root, "field", "tabIndex"))!;
    expect(negative.kind).toBe("Unary");
    expect(negative.atoms).toEqual(["-"]);
    expect(negative.children.map((child) => [child.kind, child.atoms])).toEqual([
      ["NumLit", ["1"]],
    ]);
    // nf-core's constructor accepts a NumLit atom "-2" (its atom grammar is any string), but that
    // node is not what the executor writes: the local builder emits the Unary form.
    const naive = replaceLiteralV1(
      root,
      attrValuePath(root, "field", "tabIndex"),
      NumLit.build(["-2"], []),
    );
    const { outcome, local } = propertySet("field", "tabIndex", "-2", {
      kind: "number",
      number: -2,
    });
    expectParity(outcome, local);
    expect(naive.id).not.toBe(outcome.cold.id);
    // A positive slot set negative changes the slot's node kind (NumLit to Unary).
    const flipped = propertySet("title", "tabIndex", "-1", { kind: "number", number: -1 });
    expectParity(flipped.outcome, flipped.local);
  });

  test("-0, which Helm prints as the source `-0`, keeps its sign as Unary(-, 0)", () => {
    const zero = propertySet("title", "tabIndex", "-0", { kind: "number", number: -0 });
    expectParity(zero.outcome, zero.local);
    // 0 is another literal: the sign is in the NF.
    const plain = propertySet("title", "tabIndex", "0", { kind: "number", number: 0 });
    expect(plain.local.id).not.toBe(zero.local.id);
  });

  test("the leaf follows the value, not the field's text: `0x1F` saves and previews as 31", () => {
    // Helm's number field parses `0x1F` to 31 (`literalOf`) and the save writes `String(31)`.
    const value = { kind: "number", number: Number("0x1F") } as const;
    const { outcome, local, path } = propertySet("title", "tabIndex", String(31), value);
    expectParity(outcome, local);
    expect(nodeAtPath(local, path)!.atoms).toEqual(["31"]);
    // A leaf spelled from the field's text would be another NF.
    const root = moduleOf(SOURCE).nf;
    expect(replaceLiteralV1(root, path, NumLit.build(["0x1F"], [])).id).not.toBe(outcome.cold.id);
  });
});

describe("P1: boolean attribute slots", () => {
  test("disabled={true} to {false}", () => {
    const { outcome, local } = propertySet("go", "disabled", "false", {
      kind: "boolean",
      boolean: false,
    });
    expectParity(outcome, local);
    expect(outcome.text).toContain("disabled={false}");
  });

  test("a bare attribute (hidden) is a BoolLit true slot; set to false and back to true", () => {
    const root = moduleOf(SOURCE).nf;
    const bare = nodeAtPath(root, attrValuePath(root, "go", "hidden"))!;
    expect([bare.kind, bare.atoms]).toEqual(["BoolLit", ["true"]]);
    const { outcome, local } = propertySet("go", "hidden", "false", {
      kind: "boolean",
      boolean: false,
    });
    expectParity(outcome, local);
    // The bare form and `{true}` are one NF: setting true on the bare slot is unchanged.
    const same = applyNfOperationsV1({
      catalogRecords: EMPTY_CATALOG_RECORDS,
      files: [moduleOf(SOURCE)],
      operations: [
        {
          kind: "jsx.property.set",
          target: handle(SOURCE, "go"),
          name: "hidden",
          valueExpression: "true",
        },
      ],
      reprint: false,
    });
    expect(same.kind).toBe("applied");
    if (same.kind === "applied") expect(same.changed).toEqual([]);
    // The local replacement with the slot's own literal is the running NF.
    expect(
      localModule(
        root,
        { kind: "attribute", name: "hidden" },
        attrValuePath(root, "go", "hidden"),
        {
          kind: "boolean",
          boolean: true,
        },
      ).id,
    ).toBe(root.id);
  });
});

describe("P1: JSX text slots", () => {
  test.each([
    { label: "plain", id: "title", text: "Quarterly results" },
    { label: "leading and trailing spaces", id: "title", text: " Welcome " },
    { label: "two inner spaces", id: "title", text: "a  b" },
    { label: "braces", id: "title", text: "{count}" },
    { label: "angle brackets", id: "title", text: "a < b > c" },
    { label: "ampersand and an entity spelling", id: "title", text: "Tom &amp; Jerry & co" },
    { label: "a numeric entity spelling", id: "title", text: "&#123;" },
    { label: "unicode and an astral character", id: "title", text: "Grüße 日本 🎉" },
    { label: "a line feed", id: "title", text: "line one\nline two" },
    { label: "a tab", id: "title", text: "a\tb" },
    { label: "a non-breaking space", id: "title", text: "a b" },
    { label: "multi-line source text", id: "lines", text: "one line" },
    { label: "multi-line source to edge spaces", id: "lines", text: " both " },
    { label: "edge-spaced source text", id: "padded", text: "tight" },
    { label: "edge-spaced source to edge spaces", id: "padded", text: "  wide  " },
    { label: "text on its own lines", id: "go", text: "Stop" },
    { label: "one space", id: "title", text: " " },
    { label: "two spaces", id: "title", text: "  " },
    { label: "a line feed only", id: "title", text: "\n" },
    { label: "a tab only", id: "title", text: "\t" },
    { label: "a non-breaking space only", id: "title", text: "\u00a0" },
    { label: "multi-line source to whitespace only", id: "lines", text: " " },
  ])("$label: executor, cold and local agree", ({ id, text }) => {
    const { outcome, local } = contentSet(id, text);
    expectParity(outcome, local);
  });

  test("the slot holds the cooked text: multi-line source text is one atom with single spaces", () => {
    const root = moduleOf(SOURCE).nf;
    expect(nodeAtPath(root, textPath(root, "lines"))!.atoms).toEqual(["line one line two"]);
    expect(nodeAtPath(root, textPath(root, "padded"))!.atoms).toEqual([" padded "]);
  });

  test("the executor refuses text no local slot may take: empty text and a lone surrogate", () => {
    for (const text of ["", "\ud800"]) {
      const outcome = applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: [moduleOf(SOURCE)],
        operations: [
          {
            kind: "jsx.content.set",
            target: handle(SOURCE, "title"),
            content: { kind: "text", text },
          },
        ],
        reprint: false,
      });
      expect(outcome.kind, JSON.stringify(text)).toBe("refused");
    }
  });
});

describe("the local builder refuses what no save writes or no slot holds", () => {
  const root = moduleOf(SOURCE).nf;
  const unit = {
    unit: {
      moduleId: root.id,
      owned: [],
      queries: [],
      actions: [],
      sites: [],
    } as unknown as NfUnitV1,
    node: root,
  };
  const text = { kind: "text" } as const;
  const title = { kind: "attribute", name: "title" } as const;
  const tabIndex = { kind: "attribute", name: "tabIndex" } as const;
  const slot = (
    target: LocalLiteralSlotV1["target"],
    path: readonly number[],
    moduleId = root.id,
  ): LocalLiteralSlotV1 => ({ target, kind: "string", moduleId, unitId: "local", path });
  const reason = (s: LocalLiteralSlotV1, value: LocalLiteralValueV1) => {
    const result = localLiteralCandidateV1(unit, s, value);
    return result.ok ? "built" : result.reason;
  };

  test.each([
    { label: "empty text", value: { kind: "text", text: "" }, refusal: "text is empty" },
    {
      label: "text with a lone surrogate",
      value: { kind: "text", text: "a\ud800" },
      refusal: "text holds a lone surrogate",
    },
  ] as const)("$label", ({ value, refusal }) => {
    expect(reason(slot(text, textPath(root, "title")), value)).toBe(refusal);
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "the number %s",
    (number) => {
      expect(
        reason(slot(tabIndex, attrValuePath(root, "title", "tabIndex")), {
          kind: "number",
          number,
        }),
      ).toBe("number is not finite");
    },
  );

  test("a unit other than the slot's module", () => {
    expect(
      reason(slot(title, attrValuePath(root, "title", "title"), `b3:${"0".repeat(64)}`), {
        kind: "string",
        text: "b",
      }),
    ).toBe("running unit is not the slot's module");
  });

  test("a path that does not reach the slot it names", () => {
    const value = { kind: "string", text: "b" } as const;
    const path = attrValuePath(root, "title", "title");
    expect(reason(slot(title, [...path.slice(0, -1), 99]), value)).toBe(
      "slot path leaves the module",
    );
    expect(reason(slot(title, []), value)).toBe("slot path leaves the module");
    expect(reason(slot({ kind: "attribute", name: "class" }, path), value)).toBe(
      "slot path does not reach the value of attribute class",
    );
    expect(reason(slot(text, path), value)).toBe("slot path does not reach a sole text child");
    expect(reason(slot(title, elementPath(root, "title")), value)).toBe(
      "slot path does not reach the value of attribute title",
    );
  });

  test("a value of another kind than the literal at the slot", () => {
    const number = { kind: "number", number: 2 } as const;
    expect(reason(slot(title, attrValuePath(root, "title", "title")), number)).toBe(
      "a number value does not replace StrLit",
    );
    expect(
      reason(slot(tabIndex, attrValuePath(root, "title", "tabIndex")), {
        kind: "string",
        text: "2",
      }),
    ).toBe("a string value does not replace NumLit");
    expect(
      reason(
        slot({ kind: "attribute", name: "disabled" }, attrValuePath(root, "go", "disabled")),
        number,
      ),
    ).toBe("a number value does not replace BoolLit");
    expect(reason(slot(text, textPath(root, "title")), { kind: "string", text: "b" })).toBe(
      "a string value does not replace JsxText",
    );
    expect(
      reason(slot(title, attrValuePath(root, "title", "title")), { kind: "text", text: "b" }),
    ).toBe("a text value does not replace StrLit");
  });
});

describe("the local builder renames rows that name a node on the path", () => {
  const root = moduleOf(SOURCE).nf;
  const path = attrValuePath(root, "title", "title");
  const declaration = nodeAtPath(root, path.slice(0, 1))!;
  const off = nodeAtPath(root, elementPath(root, "go"))!;
  const slot = {
    target: { kind: "attribute", name: "title" },
    kind: "string",
    moduleId: root.id,
    unitId: "local",
    path,
  } as const;
  const build = (rows: Partial<NfUnitV1>) =>
    localLiteralCandidateV1(
      {
        unit: {
          moduleId: root.id,
          owned: [],
          queries: [],
          actions: [],
          sites: [],
          ...rows,
        } as unknown as NfUnitV1,
        node: root,
      },
      slot,
      { kind: "string", text: "b" },
    );

  test("the owned row of the declaration on the path follows; rows off the path stay by object", () => {
    const owned = [{ localName: "App", nodeId: declaration.id, cellKind: "definition" }];
    const queries = [{ queryId: "off", declarationNodeId: off.id, callNodeId: off.id }];
    const result = build({ owned, queries } as unknown as Partial<NfUnitV1>);
    if (!result.ok) throw new Error(result.reason);
    const newDeclaration = nodeAtPath(result.unit.node, path.slice(0, 1))!.id;
    expect(result.unit.unit.owned).toEqual([{ ...owned[0], nodeId: newDeclaration }]);
    expect(result.unit.unit.queries[0]).toBe(queries[0]);
  });

  test("a query or action row on the path refuses: no proof covers that shape", () => {
    const row = { declarationNodeId: declaration.id, callNodeId: off.id };
    for (const rows of [{ queries: [{ queryId: "q", ...row }] }, { actions: [row] }]) {
      const result = build(rows as unknown as Partial<NfUnitV1>);
      expect(result).toEqual({ ok: false, reason: "slot sits inside a query or action" });
    }
  });
});
