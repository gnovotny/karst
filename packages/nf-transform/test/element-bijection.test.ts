import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { decode, deepEqualNode, encode, type NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import type { PrintedAuthoredUseMarker } from "@karst/atlas";
import { describe, expect, test } from "vitest";

import { normalizeSource, normalizeProjectModules } from "./solid-source";
import {
  authoredUseMarkerForDeclaration,
  printElement,
  printModule,
  printTopLevelDecl,
  printTopLevelDeclWithSites,
} from "../src/print";
import { issueAuthoredUseMarkerForTesting } from "../src/testing";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import { sourceUseRowsV1 } from "../src/project";
import { ELEMENT_GROUPS } from "./fixtures/groups";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** 1-based line/column of `index` in `text`, matching the printer's cursor. */
const lineColAt = (text: string, index: number): { line: number; column: number } => {
  let line = 1;
  let column = 1;
  for (let i = 0; i < index;) {
    const c = text.charCodeAt(i);
    if (c === 0x0d) {
      line += 1;
      column = 1;
      i += text.charCodeAt(i + 1) === 0x0a ? 2 : 1;
      continue;
    }
    if (c === 0x0a || c === 0x2028 || c === 0x2029) {
      line += 1;
      column = 1;
      i += 1;
      continue;
    }
    column += 1;
    i += 1;
  }
  return { line, column };
};

const atToken = (text: string, needle: string, from = 0): { line: number; column: number } => {
  const index = text.indexOf(needle, from);
  expect(index, `missing ${JSON.stringify(needle)}`).toBeGreaterThan(-1);
  return lineColAt(text, index);
};

const dummy = (kind: string, atoms: string[], children: NormNode[] = [], n = 1): NormNode =>
  ({ kind, atoms, children, id: `b3:${String(n).padStart(64, "0")}` }) as NormNode;

const occurrencePaths = (root: NormNode, kind: string): number[][] => {
  const out: number[][] = [];
  const walk = (node: NormNode, path: number[]): void => {
    if (node.kind === kind) out.push(path);
    node.children.forEach((child, index) => walk(child, [...path, index]));
  };
  walk(root, []);
  return out;
};

const tokenSpan = (
  text: string,
  needle: string,
  from = 0,
): {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly index: number;
} => {
  const index = text.indexOf(needle, from);
  expect(index, `missing ${JSON.stringify(needle)}`).toBeGreaterThan(-1);
  const start = lineColAt(text, index);
  const end = lineColAt(text, index + needle.length);
  return {
    startLine: start.line,
    startColumn: start.column,
    endLine: end.line,
    endColumn: end.column,
    index,
  };
};

const refuseAuthoredUse = (
  node: NormNode,
  markers: readonly {
    readonly useSiteId: string;
    readonly nfOccurrencePath: readonly number[];
    readonly role: "call" | "value";
  }[],
  detail: RegExp,
): void => {
  let thrown: unknown;
  try {
    printTopLevelDeclWithSites(
      node,
      markers.map((marker) => issueAuthoredUseMarkerForTesting(node, marker)),
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(NormalizeError);
  expect((thrown as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
  expect((thrown as NormalizeError).fault).toBe("system");
  expect((thrown as NormalizeError).repair).toEqual({ id: "report-system-fault" });
  expect((thrown as NormalizeError).message).toMatch(detail);
};

const printWithTestAuthoredUses = (
  node: NormNode,
  markers: readonly {
    readonly useSiteId: string;
    readonly nfOccurrencePath: readonly number[];
    readonly role: "call" | "value";
  }[],
) =>
  printTopLevelDeclWithSites(
    node,
    markers.map((marker) => issueAuthoredUseMarkerForTesting(node, marker)),
    SINGLE_SOURCE_PRINT_SPECIFIERS,
  );

const nodesOfKind = (root: NormNode, kind: string): NormNode[] => {
  const out: NormNode[] = [];
  const walk = (node: NormNode): void => {
    if (node.kind === kind) out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
};

describe("canonical element print and parse(print(g)) bijection", () => {
  for (const group of ELEMENT_GROUPS) {
    for (const [index, source] of group.variants.entries()) {
      test(`${group.name}[${index}]`, async () => {
        const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
        const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
        const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });

        expect(printed).toBe(group.expected);
        expect(reparsed.id).toBe(graph.id);
        expect(deepEqualNode(reparsed, graph)).toBe(true);
        expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
      });
    }
  }
});

describe("JsxText print refusals", () => {
  // Each content child prints on its own line: an empty atom would vanish and
  // two adjacent atoms would reparse as one text child.
  test.each([
    ["empty", [""], "cannot print empty JsxText content"],
    ["adjacent", ["a", "b"], "cannot print adjacent JsxText content"],
  ])("refuses %s JsxText content", async (_name, atoms, message) => {
    const graph = await normalizeSource("const root = <Stack>a</Stack>;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const withTexts = (node: NormNode): NormNode =>
      node.kind === "Element"
        ? {
            ...node,
            children: [
              ...node.children.slice(0, 3),
              ...atoms.map((atom) => ({ ...node.children[3]!, atoms: [atom] })),
            ],
          }
        : { ...node, children: node.children.map(withTexts) };
    const mutated = withTexts(graph);
    expect(() => printModule(mutated, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toThrow(
      NormalizeError,
    );
    expect(() => printModule(mutated, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toThrow(
      message,
    );
  });
});

describe("element printer entry points", () => {
  test("roundtrips standard hyphenated JSX attribute names", async () => {
    const graph = await normalizeSource(
      'const root = <Button aria-label="Save" data-state="ready" />;',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe('const root = (\n  <Button aria-label="Save" data-state="ready" />\n);\n');
    await expect(
      normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toEqual(graph);
  });

  test.each([
    ["lowercase custom tag", "const root = <my-thing />;", "my-thing"],
    ["member component tag", "const root = <UI.Thing />;", "UI.Thing"],
  ])("admits and round-trips a %s", async (_name, source, atom) => {
    const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(graph, "Element")[0]!.atoms).toEqual([atom]);
    await expect(
      normalizeSource(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toEqual(graph);
  });

  test("keeps namespaced tags denied", async () => {
    await expect(
      normalizeSource("const root = <svg:path />;", { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    });
  });

  test("prints one top-level declaration without the module trailing newline", async () => {
    const module = await normalizeSource("const root = <Stack />;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(printTopLevelDecl(module.children[0]!, SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      "const root = (\n  <Stack />\n);",
    );
  });

  test("aligns an element subtree to the caller-provided pad", async () => {
    const module = await normalizeSource(
      'const root = <Stack><span id="child">text</span></Stack>;',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const element = module.children[0]!.children[2]!;
    expect(printElement(element, "    ", SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(
      [
        "    <Stack>",
        '      <span id="child">',
        "        text",
        "      </span>",
        "    </Stack>",
      ].join("\n"),
    );
  });

  const ID = `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const nestedElement = (depth: number): NormNode => {
    const attrs = { kind: "AttrList", atoms: [], children: [], id: ID } as NormNode;
    const missing = { kind: "Missing", atoms: [], children: [], id: ID } as NormNode;
    let node: NormNode = {
      kind: "Element",
      atoms: ["Leaf"],
      children: [attrs, missing, missing],
      id: ID,
    } as NormNode;
    for (let index = 0; index < depth; index += 1) {
      node = {
        kind: "Element",
        atoms: ["Stack"],
        children: [attrs, missing, missing, node],
        id: ID,
      } as NormNode;
    }
    return node;
  };

  test("printElement prints a directly supplied under-bound element tree", () => {
    expect(() =>
      printElement(nestedElement(MAX_NF_DEPTH - 200), "", SINGLE_SOURCE_PRINT_SPECIFIERS),
    ).not.toThrow();
  });

  test("printElement fails with stable KST_SOURCE_NESTING_DEPTH_EXCEEDED above the depth bound", () => {
    let thrown: unknown;
    try {
      printElement(nestedElement(MAX_NF_DEPTH + 1), "", SINGLE_SOURCE_PRINT_SPECIFIERS);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(NormalizeError);
    expect((thrown as NormalizeError).code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
  });

  test.each([
    ["ordinary intrinsic", "script", "<script />"],
    ["member component", "UI.Stack", "<UI.Stack />"],
  ])("prints an %s graph tag", async (_name, registryKey, expected) => {
    const module = await normalizeSource("const root = <Stack />;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const valid = module.children[0]!.children[2]!;
    const retargeted: NormNode = { ...valid, atoms: [registryKey] };
    expect(printElement(retargeted, "", SINGLE_SOURCE_PRINT_SPECIFIERS)).toBe(expected);
  });

  test("fails coded for a malformed hand-built attribute", async () => {
    const module = await normalizeSource('const root = <Stack title="ok" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const valid = module.children[0]!.children[2]!;
    const attrList = valid.children[0]!;
    const attr = attrList.children[0]!;
    const invalid = {
      ...valid,
      children: [
        { ...attrList, children: [{ ...attr, atoms: ["bad name"] }] },
        ...valid.children.slice(1),
      ],
    } as NormNode;
    expect(() => printElement(invalid, "", SINGLE_SOURCE_PRINT_SPECIFIERS)).toThrowError(
      NormalizeError,
    );
    try {
      printElement(invalid, "", SINGLE_SOURCE_PRINT_SPECIFIERS);
    } catch (error) {
      expect((error as NormalizeError).code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
    }
  });
});

describe("printTopLevelDeclWithSites — positional sidecar", () => {
  for (const group of ELEMENT_GROUPS) {
    for (const [index, source] of group.variants.entries()) {
      test(`text === printTopLevelDecl over ${group.name}[${index}]`, async () => {
        const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
        const fromSites = graph.children.map((decl) => {
          const printed = printTopLevelDeclWithSites(
            decl,
            undefined,
            SINGLE_SOURCE_PRINT_SPECIFIERS,
          );
          expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
          return printed.text;
        });
        const joined = `${fromSites.join("\n")}\n`;
        expect(joined).toBe(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }));
        const reparsed = await normalizeSource(joined, { catalogRecords: EMPTY_CATALOG_RECORDS });
        expect(reparsed.id).toBe(graph.id);
        expect(deepEqualNode(reparsed, graph)).toBe(true);
      });
    }
  }

  test("nfIdAt names the enclosing node; first character resolves; outside is undefined", async () => {
    const graph = await normalizeSource("const root = <Stack />;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const element = decl.children[2]!;
    const ident = nodesOfKind(decl, "Ident").find((node) => node.atoms[0] === "root")!;
    const printed = printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(printed.text.split("\n")[0]!).toHaveLength(14);
    expect(printed.text.split("\n")[1]!).toHaveLength(11);

    expect(printed.nfIdAt(1, 1)).toBe(decl.id);

    const atTag = atToken(printed.text, "<Stack");
    expect(printed.nfIdAt(atTag.line, atTag.column)).toBe(element.id);

    const atIdent = atToken(printed.text, "root");
    expect(printed.nfIdAt(atIdent.line, atIdent.column)).toBe(ident.id);

    const close = printed.text.indexOf("/>") + 1;
    const lastOfElement = lineColAt(printed.text, close);
    expect(printed.nfIdAt(lastOfElement.line, lastOfElement.column)).toBe(element.id);
    const afterElement = lineColAt(printed.text, close + 1);
    expect(printed.nfIdAt(afterElement.line, afterElement.column)).toBe(decl.id);
    expect(printed.nfIdAt(afterElement.line, afterElement.column)).not.toBe(element.id);

    const lastOfDecl = lineColAt(printed.text, printed.text.length - 1);
    expect(printed.nfIdAt(lastOfDecl.line, lastOfDecl.column)).toBe(decl.id);
    const pastDecl = lineColAt(printed.text, printed.text.length);
    expect(printed.nfIdAt(pastDecl.line, pastDecl.column)).toBeUndefined();

    expect(printed.nfIdAt(0, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, 0)).toBeUndefined();
    expect(printed.nfIdAt(99, 1)).toBeUndefined();
    expect(printed.nfIdAt(NaN, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, NaN)).toBeUndefined();
    expect(printed.nfIdAt(1.5, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, 1.5)).toBeUndefined();
    expect(printed.nfIdAt(Infinity, 1)).toBeUndefined();
    expect(printed.nfIdAt(-Infinity, 1)).toBeUndefined();
    expect(printed.nfIdAt(-1, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, -1)).toBeUndefined();
    expect(printed.nfIdAt(1, 19)).toBeUndefined();
    expect(printed.nfIdAt(2, 9999)).toBeUndefined();

    // The neighbours the original defect passed only by luck. `nfIdAt(NaN, 1)`
    // fabricated an id because `NaN < n` and `NaN === n` are both false, so
    // every non-empty site "contained" it; `Infinity` returned undefined only
    // because `Infinity > endLine` happened to hold. The guard is now a real
    // predicate (`Number.isInteger` + `>= 1` + a per-line length bound), and
    // these pin that rather than the arithmetic that used to stand in for it.
    // `Infinity` as a COLUMN is the one that had no luck behind it at all.
    expect(printed.nfIdAt(1, Infinity)).toBeUndefined();
    expect(printed.nfIdAt(1, -Infinity)).toBeUndefined();
    expect(printed.nfIdAt(-0, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, -0)).toBeUndefined();
    expect(printed.nfIdAt(Number.MAX_SAFE_INTEGER, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, Number.MAX_SAFE_INTEGER)).toBeUndefined();
    // A JS caller is not bound by the TypeScript signature. A coercible string
    // must fail closed, not be coerced into a position — the whole contract is
    // "the enclosing node's id, or undefined; never a guess".
    expect(printed.nfIdAt("1" as unknown as number, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, "1" as unknown as number)).toBeUndefined();
  });

  test("no printed output carries a raw CR, so the cursor's CRLF split-write path stays unreachable", async () => {
    // `PrintSink` carries a `skipLF` flag for the case where one `write()` ends
    // on CR and the next begins with LF — V8 counts that as ONE break, and a
    // naive per-write scan would count two. The re-review asked for a
    // printer-level case pinning it. There cannot be one: every content path
    // that can carry a CR escapes it before `write()` sees it, so `skipLF` is
    // defensive code no printed output can reach.
    //
    // A test that "locks" unreachable code is a test that can never fail. What
    // is worth locking is the reachability claim itself — if someone stops
    // escaping CR on any of these paths, `skipLF` goes live and this goes red
    // pointing at the counter, which is the only thing that would then need one.
    const cr = "\r";
    // Executed to establish what each of these really does, rather than assumed:
    //   StrLit    → `const s = "a\rb";`   CR escaped by JSON.stringify at print
    //   Template  → `const t = "a\rb";`   normalization folds a break-free
    //                                     template to a StrLit; escaped there
    //   JsxText   → `<Stack>\n    ab\n`   CR dropped at NORMALIZE (Solid trimming),
    //                                     so it never reaches escapeJsxText
    // Three different mechanisms, one outcome. That is the point: no single
    // guard is holding this, so a regression can arrive from any of the three.
    const sources = [
      `const s = ${JSON.stringify(`a${cr}b`)};`,
      "const t = `a\\rb`;",
      `const j = <Stack>a${cr}b</Stack>;`,
    ];
    for (const source of sources) {
      const graph = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printTopLevelDeclWithSites(
        graph.children[0]!,
        undefined,
        SINGLE_SOURCE_PRINT_SPECIFIERS,
      );
      expect(printed.text).not.toContain(cr);
      // Non-vacuity: these really are the CR-bearing sources, not three empties.
      expect(printed.text.length).toBeGreaterThan(8);
    }
    // The counter is still V8's for the breaks that DO reach it. LS/PS are line
    // terminators in JS and the printer emits them raw inside a template.
    const LS = "\u2028";
    const ls = await normalizeSource(`const t = \`a${LS}b\`;`, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const lsPrinted = printTopLevelDeclWithSites(
      ls.children[0]!,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(lsPrinted.text).toContain(LS);
    expect(lsPrinted.text.split(LS)).toHaveLength(2);
    // The payload: line 2 EXISTS. If the cursor did not count LS as a break the
    // whole declaration would be one line and this would be undefined. It is
    // the innermost node covering the position (the Template), not the decl —
    // asserting the decl id here is what made the first draft of this case red.
    expect(lsPrinted.nfIdAt(2, 1)).toBeDefined();
    expect(lsPrinted.nfIdAt(1, 1)).toBe(ls.children[0]!.id);
    expect(lsPrinted.nfIdAt(3, 1)).toBeUndefined();
  });

  test("nfIdAt names innermost Attr, JsxText, Param, TypeAnn, ParamList, and in-situ statements", async () => {
    const jsx = await normalizeSource('const root = <Stack title="ok">hello</Stack>;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const jsxDecl = jsx.children[0]!;
    const jsxPrinted = printTopLevelDeclWithSites(
      jsxDecl,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const attr = nodesOfKind(jsxDecl, "Attr")[0]!;
    const value = nodesOfKind(jsxDecl, "StrLit")[0]!;
    const jsxText = nodesOfKind(jsxDecl, "JsxText")[0]!;
    const atAttr = atToken(jsxPrinted.text, "title=");
    expect(jsxPrinted.nfIdAt(atAttr.line, atAttr.column)).toBe(attr.id);
    const atQuoted = atToken(jsxPrinted.text, '"ok"');
    expect(jsxPrinted.nfIdAt(atQuoted.line, atQuoted.column)).toBe(value.id);
    const atText = atToken(jsxPrinted.text, "hello");
    expect(jsxPrinted.nfIdAt(atText.line, atText.column)).toBe(jsxText.id);

    const fn = await normalizeSource(
      "function greet(name: string, n: number) { const y = 1; return y; }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const fnDecl = fn.children[0]!;
    const fnPrinted = printTopLevelDeclWithSites(fnDecl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    const paramList = nodesOfKind(fnDecl, "ParamList")[0]!;
    const nameParam = nodesOfKind(fnDecl, "Param").find((node) => node.atoms[0] === "name")!;
    const typeAnn = nodesOfKind(fnDecl, "TypeAnn").find((node) => typeText(node) === "string")!;
    const innerVar = nodesOfKind(fnDecl, "VarDecl")[0]!;
    const num = nodesOfKind(fnDecl, "NumLit")[0]!;
    const ret = nodesOfKind(fnDecl, "Return")[0]!;
    const atName = atToken(fnPrinted.text, "name");
    expect(fnPrinted.nfIdAt(atName.line, atName.column)).toBe(nameParam.id);
    const atType = atToken(fnPrinted.text, ": string");
    expect(fnPrinted.nfIdAt(atType.line, atType.column)).toBe(typeAnn.id);
    const atComma = atToken(fnPrinted.text, ", ");
    expect(fnPrinted.nfIdAt(atComma.line, atComma.column)).toBe(paramList.id);
    const atInner = atToken(fnPrinted.text, "const y");
    expect(fnPrinted.nfIdAt(atInner.line, atInner.column)).toBe(innerVar.id);
    const atNum = atToken(fnPrinted.text, "1");
    expect(fnPrinted.nfIdAt(atNum.line, atNum.column)).toBe(num.id);
    const atRet = atToken(fnPrinted.text, "return");
    expect(fnPrinted.nfIdAt(atRet.line, atRet.column)).toBe(ret.id);
  });

  test("nfIdAt names innermost StrLit, BoolLit, ComponentPropsParam, PropRead, and ordinary ref Attr", async () => {
    const strGraph = await normalizeSource('const s = "ok";', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const strDecl = strGraph.children[0]!;
    const strPrinted = printTopLevelDeclWithSites(
      strDecl,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const strLit = nodesOfKind(strDecl, "StrLit")[0]!;
    const atStr = atToken(strPrinted.text, '"ok"');
    expect(strPrinted.nfIdAt(atStr.line, atStr.column)).toBe(strLit.id);

    const boolGraph = await normalizeSource("const b = false;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const boolDecl = boolGraph.children[0]!;
    const boolPrinted = printTopLevelDeclWithSites(
      boolDecl,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const boolLit = nodesOfKind(boolDecl, "BoolLit")[0]!;
    const atBool = atToken(boolPrinted.text, "false");
    expect(boolPrinted.nfIdAt(atBool.line, atBool.column)).toBe(boolLit.id);

    const card = await normalizeSource(
      "export function Card(props: { title: string }) { const box = ref(); return <Stack title={props.title} ref={box}>hello</Stack>; }",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const cardDecl = card.children[0]!;
    const cardPrinted = printTopLevelDeclWithSites(
      cardDecl,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const params = nodesOfKind(cardDecl, "ComponentPropsParam")[0]!;
    const propRead = nodesOfKind(cardDecl, "PropRead")[0]!;
    const refAttr = nodesOfKind(cardDecl, "Attr").find((node) => node.atoms[0] === "ref")!;
    const atParams = atToken(cardPrinted.text, "props");
    expect(cardPrinted.nfIdAt(atParams.line, atParams.column)).toBe(params.id);
    const atRead = atToken(cardPrinted.text, "props.title");
    expect(cardPrinted.nfIdAt(atRead.line, atRead.column)).toBe(propRead.id);
    const atRef = atToken(cardPrinted.text, "ref={");
    expect(cardPrinted.nfIdAt(atRef.line, atRef.column)).toBe(refAttr.id);
  });

  test("the map survives a declaration containing JSX, a nested arrow, and a template literal", async () => {
    const graph = await normalizeSource(
      [
        "export function Card(props: {}) {",
        '  const [items, setItems] = createSignal(["a"]);',
        "  return (",
        "    <Stack>",
        "      <Text>{`n=${items()}`}</Text>",
        "      <For each={items()} keyed={(item) => item}>",
        "        {(item) => <Text>{item}</Text>}",
        "      </For>",
        "    </Stack>",
        "  );",
        "}",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decl = graph.children[0]!;
    expect(decl.kind).toBe("ComponentDecl");
    const printed = printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));

    const template = nodesOfKind(decl, "TemplateLit")[0]!;
    const arrows = nodesOfKind(decl, "Arrow");
    const elements = nodesOfKind(decl, "Element");
    const stack = elements.find((node) => node.atoms[0] === "Stack")!;
    expect(template).toBeDefined();
    expect(arrows.length).toBeGreaterThan(0);
    expect(stack).toBeDefined();

    expect(printed.nfIdAt(1, 1)).toBe(decl.id);

    const atTemplate = lineColAt(printed.text, printed.text.indexOf("`n="));
    expect(printed.nfIdAt(atTemplate.line, atTemplate.column)).toBe(template.id);

    const atStack = lineColAt(printed.text, printed.text.indexOf("<Stack"));
    expect(printed.nfIdAt(atStack.line, atStack.column)).toBe(stack.id);

    // Union of both sides. main (lane P) replaced a weak `arrows.some(...)` with
    // the two SPECIFIC arrow ids, because the For template arrow also satisfies
    // `some`; lane N renamed the slot `key` -> `keyed`. Keep main's strength and
    // lane N's spelling -- taking either side whole loses one of them.
    const forEl = elements.find((node) => node.atoms[0] === "For")!;
    if (!Element.is(forEl)) throw new Error("For is not an Element");
    const keyAttr = Element.attrs(forEl).find(
      (child) => child.kind === "Attr" && child.atoms[0] === "keyed",
    )!;
    const keyFn = keyAttr.children[0]!;
    const templateArrow = Element.content(forEl).find((child) => child.kind === "Arrow")!;
    expect(keyFn.kind).toBe("Arrow");
    expect(arrows).toContain(keyFn);
    expect(arrows).toContain(templateArrow);
    expect(keyFn.id).not.toBe(templateArrow.id);

    const keyNeedle = printed.text.indexOf("keyed={(item) => item}");
    expect(keyNeedle).toBeGreaterThan(-1);
    const atKeyArrow = lineColAt(printed.text, printed.text.indexOf("=>", keyNeedle));
    expect(printed.nfIdAt(atKeyArrow.line, atKeyArrow.column)).toBe(keyFn.id);

    const templateNeedle = printed.text.indexOf("{(item) => (");
    expect(templateNeedle).toBeGreaterThan(-1);
    const atTemplateArrow = lineColAt(printed.text, printed.text.indexOf("=>", templateNeedle));
    expect(printed.nfIdAt(atTemplateArrow.line, atTemplateArrow.column)).toBe(templateArrow.id);

    expect(printed.nfIdAt(0, 1)).toBeUndefined();
    expect(printed.nfIdAt(1, 0)).toBeUndefined();
  });

  test("write() counts LS, PS, CR, and CRLF as V8 line terminators", async () => {
    const lsGraph = await normalizeSource('const x = "a\u2028b";', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const lsDecl = lsGraph.children[0]!;
    const lsPrinted = printTopLevelDeclWithSites(lsDecl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(lsPrinted.text).toBe(printTopLevelDecl(lsDecl, SINGLE_SOURCE_PRINT_SPECIFIERS));
    expect(lsPrinted.text.includes("\u2028")).toBe(true);
    const lsLit = nodesOfKind(lsDecl, "StrLit")[0]!;
    expect(lsPrinted.nfIdAt(1, 12)).toBe(lsLit.id);
    expect(lsPrinted.nfIdAt(2, 1)).toBe(lsLit.id);
    const lsReparsed = await normalizeSource(`${lsPrinted.text}\n`, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(deepEqualNode(lsReparsed, lsGraph)).toBe(true);

    const psGraph = await normalizeSource('const x = "a\u2029b";', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const psDecl = psGraph.children[0]!;
    const psPrinted = printTopLevelDeclWithSites(psDecl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(psPrinted.text.includes("\u2029")).toBe(true);
    const psLit = nodesOfKind(psDecl, "StrLit")[0]!;
    expect(psPrinted.nfIdAt(2, 1)).toBe(psLit.id);
    const psReparsed = await normalizeSource(`${psPrinted.text}\n`, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(deepEqualNode(psReparsed, psGraph)).toBe(true);

    const crIdent = dummy("Ident", ["a\rb"], [], 3);
    const crDecl = dummy(
      "VarDecl",
      ["const"],
      [dummy("Ident", ["x"], [], 1), dummy("Missing", [], [], 2), crIdent],
      4,
    );
    const crPrinted = printTopLevelDeclWithSites(crDecl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(crPrinted.text).toBe("const x = a\rb;");
    expect(crPrinted.nfIdAt(2, 1)).toBe(crIdent.id);
    expect(crPrinted.nfIdAt(3, 1)).toBeUndefined();

    const crlfIdent = dummy("Ident", ["a\r\nb"], [], 7);
    const crlfDecl = dummy(
      "VarDecl",
      ["const"],
      [dummy("Ident", ["x"], [], 5), dummy("Missing", [], [], 6), crlfIdent],
      8,
    );
    const crlfPrinted = printTopLevelDeclWithSites(
      crlfDecl,
      undefined,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(crlfPrinted.text).toBe("const x = a\r\nb;");
    expect(crlfPrinted.nfIdAt(2, 1)).toBe(crlfIdent.id);
    expect(crlfPrinted.nfIdAt(3, 1)).toBeUndefined();
  });
});

describe("printTopLevelDeclWithSites — authored-use occurrence path", () => {
  const duplicateCallsSource = "const x = foo() + foo();";

  test("malformed marker objects refuse with coded system diagnostics", async () => {
    const graph = await normalizeSource("const x = foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const malformed: readonly unknown[] = [
      null,
      [],
      { useSiteId: 7, nfOccurrencePath: [2], role: "call" },
      { useSiteId: "", nfOccurrencePath: [2], role: "call" },
      { useSiteId: "bad-role", nfOccurrencePath: [2], role: "read" },
      { useSiteId: "missing-path", role: "call" },
      { useSiteId: "sparse", nfOccurrencePath: Array(1), role: "call" },
      { useSiteId: "fractional", nfOccurrencePath: [2.5], role: "call" },
      { useSiteId: "unsafe", nfOccurrencePath: [Number.MAX_SAFE_INTEGER + 1], role: "call" },
    ];
    for (const marker of malformed) {
      let caught: unknown;
      try {
        printTopLevelDeclWithSites(
          decl,
          [marker] as unknown as readonly PrintedAuthoredUseMarker[],
          SINGLE_SOURCE_PRINT_SPECIFIERS,
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      expect((caught as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
      expect((caught as NormalizeError).fault).toBe("system");
    }
    expect(() =>
      printTopLevelDeclWithSites(
        decl,
        null as unknown as readonly PrintedAuthoredUseMarker[],
        SINGLE_SOURCE_PRINT_SPECIFIERS,
      ),
    ).toThrowError(NormalizeError);
  });

  test("marker rosters refuse sparse, inherited, and changing iterator behavior", async () => {
    const graph = await normalizeSource("const x = foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const marker = issueAuthoredUseMarkerForTesting(decl, {
      useSiteId: "foo-call",
      nfOccurrencePath: [2],
      role: "call",
    });
    const expectRosterRefusal = (roster: readonly PrintedAuthoredUseMarker[]): void => {
      let caught: unknown;
      try {
        printTopLevelDeclWithSites(decl, roster, SINGLE_SOURCE_PRINT_SPECIFIERS);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      expect((caught as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
      expect((caught as NormalizeError).fault).toBe("system");
    };

    expectRosterRefusal(new Array(1) as readonly PrintedAuthoredUseMarker[]);

    const inherited = new Array(1) as PrintedAuthoredUseMarker[];
    const inheritedPrototype = Object.create(Array.prototype) as Record<PropertyKey, unknown>;
    Object.defineProperty(inheritedPrototype, 0, {
      configurable: true,
      enumerable: true,
      value: marker,
    });
    Object.setPrototypeOf(inherited, inheritedPrototype);
    expect(Object.prototype.hasOwnProperty.call(inherited, 0)).toBe(false);
    expect(inherited[0]).toBe(marker);
    expectRosterRefusal(inherited);

    let iteratorCreations = 0;
    const changing = [marker];
    Object.defineProperty(changing, Symbol.iterator, {
      configurable: true,
      value: () => {
        iteratorCreations += 1;
        const yielded = iteratorCreations === 1 ? marker : { ...marker };
        return [yielded][Symbol.iterator]();
      },
    });
    expectRosterRefusal(changing);
    expect(iteratorCreations).toBe(0);
  });

  test("marker snapshots reject hostile bounds and admit one-read proxy boundaries", async () => {
    const graph = await normalizeSource("const x = foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const marker = issueAuthoredUseMarkerForTesting(decl, {
      useSiteId: "foo-call",
      nfOccurrencePath: [2],
      role: "call",
    });
    const expectRosterRefusal = (roster: readonly PrintedAuthoredUseMarker[]): void => {
      let caught: unknown;
      try {
        printTopLevelDeclWithSites(decl, roster, SINGLE_SOURCE_PRINT_SPECIFIERS);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      expect((caught as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
      expect((caught as NormalizeError).fault).toBe("system");
      expect((caught as NormalizeError).repair).toEqual({ id: "report-system-fault" });
    };

    expect(
      printTopLevelDeclWithSites(decl, [marker], SINGLE_SOURCE_PRINT_SPECIFIERS).authoredUseRecords,
    ).toHaveLength(1);

    for (const throws of [false, true]) {
      let getterCalls = 0;
      const roster = new Array(1) as PrintedAuthoredUseMarker[];
      Object.defineProperty(roster, 0, {
        configurable: true,
        enumerable: true,
        get: () => {
          getterCalls += 1;
          if (throws) throw new Error("marker roster getter escaped");
          return marker;
        },
      });
      expectRosterRefusal(roster);
      expect(getterCalls).toBe(0);
    }

    let fieldGetterCalls = 0;
    const accessorMarker = issueAuthoredUseMarkerForTesting(decl, {
      get useSiteId() {
        fieldGetterCalls += 1;
        return "foo-call";
      },
      nfOccurrencePath: [2],
      role: "call",
    });
    expectRosterRefusal([accessorMarker]);
    expect(fieldGetterCalls).toBe(0);

    let pathGetterCalls = 0;
    const accessorPath = new Array(1) as number[];
    Object.defineProperty(accessorPath, 0, {
      configurable: true,
      enumerable: true,
      get: () => {
        pathGetterCalls += 1;
        return 2;
      },
    });
    expectRosterRefusal([
      issueAuthoredUseMarkerForTesting(decl, {
        useSiteId: "foo-call",
        nfOccurrencePath: accessorPath,
        role: "call",
      }),
    ]);
    expect(pathGetterCalls).toBe(0);

    const throwingProxy = new Proxy([marker], {
      getOwnPropertyDescriptor: () => {
        throw new Error("marker proxy reflection escaped");
      },
    });
    expectRosterRefusal(throwingProxy);

    let oversizedRosterLengthReads = 0;
    let oversizedRosterIndexReads = 0;
    const oversizedRoster = new Proxy([marker], {
      getOwnPropertyDescriptor: (target, key) => {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (key === "length") {
          oversizedRosterLengthReads += 1;
          return { ...descriptor, value: Number.MAX_SAFE_INTEGER };
        }
        if (key === "0") oversizedRosterIndexReads += 1;
        return descriptor;
      },
    });
    expectRosterRefusal(oversizedRoster);
    expect(oversizedRosterLengthReads).toBe(1);
    expect(oversizedRosterIndexReads).toBe(0);

    let oversizedPathLengthReads = 0;
    let oversizedPathIndexReads = 0;
    const oversizedPath = new Proxy([2], {
      getOwnPropertyDescriptor: (target, key) => {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (key === "length") {
          oversizedPathLengthReads += 1;
          return { ...descriptor, value: Number.MAX_SAFE_INTEGER };
        }
        if (key === "0") oversizedPathIndexReads += 1;
        return descriptor;
      },
    });
    expectRosterRefusal([
      issueAuthoredUseMarkerForTesting(decl, {
        useSiteId: "oversized-path",
        nfOccurrencePath: oversizedPath,
        role: "call",
      }),
    ]);
    expect(oversizedPathLengthReads).toBe(1);
    expect(oversizedPathIndexReads).toBe(0);

    const trackDescriptors = <T extends object>(target: T, reads: Map<PropertyKey, number>): T =>
      new Proxy(target, {
        getOwnPropertyDescriptor: (object, key) => {
          reads.set(key, (reads.get(key) ?? 0) + 1);
          return Reflect.getOwnPropertyDescriptor(object, key);
        },
      });
    const pathReads = new Map<PropertyKey, number>();
    const markerReads = new Map<PropertyKey, number>();
    const rosterReads = new Map<PropertyKey, number>();
    const honestPath = trackDescriptors([2], pathReads);
    const honestMarker = trackDescriptors(
      {
        useSiteId: "honest-proxy",
        nfOccurrencePath: honestPath,
        role: "call" as const,
      },
      markerReads,
    );
    const issuedHonestMarker = issueAuthoredUseMarkerForTesting(decl, honestMarker);
    const honestRoster = trackDescriptors([issuedHonestMarker], rosterReads);
    expect(
      printTopLevelDeclWithSites(decl, honestRoster, SINGLE_SOURCE_PRINT_SPECIFIERS)
        .authoredUseRecords,
    ).toEqual([expect.objectContaining({ useSiteId: "honest-proxy", role: "call" })]);
    expect(rosterReads.get("length")).toBe(1);
    expect(rosterReads.get("0")).toBe(1);
    expect(pathReads.get("length")).toBe(1);
    expect(pathReads.get("0")).toBe(1);
    for (const key of ["useSiteId", "nfOccurrencePath", "role"]) {
      expect(markerReads.get(key), `descriptor reads for ${key}`).toBe(1);
    }
  });

  test("issued absolute provenance adapts exactly to declaration-relative printed Babel positions", async () => {
    const source = `export function use() {
  const label = "😀";
  return "😀" && label + foo();
}
export function foo() { return "ok"; }
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const rows = sourceUseRowsV1(file) ?? [];
    const declarationIndex = file.nf.children.findIndex((node) => node.atoms[0] === "use");
    expect(declarationIndex).toBeGreaterThanOrEqual(0);
    const declarationPath = `root.${declarationIndex}`;
    const inDeclaration = rows.filter((row) =>
      row.occurrencePath.startsWith(`${declarationPath}.`),
    );
    const call = inDeclaration.find(
      (row) => row.role === "call" && source.slice(row.start, row.end).startsWith("foo"),
    )!;
    const value = inDeclaration.find(
      (row) => row.role === "value" && source.slice(row.start, row.end) === "label",
    )!;
    const declaration = file.nf.children[declarationIndex]!;
    const markers = Object.freeze([
      authoredUseMarkerForDeclaration("foo-call", call, file, declaration, declarationPath),
      authoredUseMarkerForDeclaration("label-value", value, file, declaration, declarationPath),
    ]);
    expect(markers.every((marker) => Object.isFrozen(marker))).toBe(true);
    expect(markers.every((marker) => Object.isFrozen(marker.nfOccurrencePath))).toBe(true);

    const printed = printTopLevelDeclWithSites(
      declaration,
      markers,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(printed.text).toBe(printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS));
    expect(printed.authoredUseRecords.map((row) => row.useSiteId).sort()).toEqual([
      "foo-call",
      "label-value",
    ]);
    for (const record of printed.authoredUseRecords) {
      const line = printed.text.split(/\r\n|\r|\n|\u2028|\u2029/u)[record.startLine - 1]!;
      const spelling = record.role === "call" ? "foo" : "label";
      const babelStartColumn = line.indexOf(spelling);
      expect(record.startColumn).toBe(babelStartColumn + 1);
      expect(record.endColumn).toBe(babelStartColumn + spelling.length + 1);
    }
  });

  test("optional-chain call provenance prints the exact accumulated callee", async () => {
    const source = [
      "export function view() { return read()[0]?.title; }",
      "export function read() { return []; }",
      "",
    ].join("\n");
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const call = (sourceUseRowsV1(file) ?? []).find(
      (row) => row.role === "call" && source.slice(row.start, row.end) === "read()",
    )!;
    const declaration = file.nf.children[0]!;
    const marker = authoredUseMarkerForDeclaration(
      "optional-read",
      call,
      file,
      declaration,
      "root.0",
    );
    const printed = printTopLevelDeclWithSites(
      declaration,
      [marker],
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    const read = tokenSpan(printed.text, "read");
    expect(printed.text).toBe(printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS));
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "optional-read", role: "call", ...spanFields(read) },
    ]);
    expect(printed.text.slice(read.index, read.index + "read()[0]?.title".length)).toBe(
      "read()[0]?.title",
    );
  });

  test("provenance adapter refuses unfrozen rows, numeric aliases, and inexact prefixes", async () => {
    const source = "export function use() { return foo(); }\nexport function foo() { return 1; }\n";
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const file = project.files[0]!;
    const call = (sourceUseRowsV1(file) ?? []).find((row) => row.role === "call")!;
    const declaration = file.nf.children[0]!;
    const refusal = (row: typeof call, declarationPath: string): void => {
      let caught: unknown;
      try {
        authoredUseMarkerForDeclaration("site", row, file, declaration, declarationPath);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizeError);
      expect((caught as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
      expect((caught as NormalizeError).fault).toBe("system");
    };
    refusal({ ...call }, "root.0");
    refusal(Object.freeze({ ...call }), "root.0");
    refusal(call, "root.00");
    refusal(Object.freeze({ ...call, occurrencePath: "root.00.2" }), "root.0");
    refusal(Object.freeze({ ...call, occurrencePath: "root.10.2" }), "root.1");

    for (const incomplete of [
      Object.freeze({ role: call.role, occurrencePath: call.occurrencePath }),
      Object.freeze({ ...call, path: undefined }),
      Object.freeze({ ...call, start: undefined }),
      Object.freeze({ ...call, end: undefined }),
    ]) {
      refusal(incomplete as typeof call, "root.0");
    }

    const collected = (sourceUseRowsV1(file) ?? []).find((row) => row.role === "call")!;
    expect(
      authoredUseMarkerForDeclaration("collected", collected, file, declaration, "root.0"),
    ).toEqual({
      useSiteId: "collected",
      nfOccurrencePath: call.occurrencePath.slice("root.0.".length).split(".").map(Number),
      role: "call",
    });
  });

  test("provenance rows and opaque markers cannot cross exact file or declaration scopes", async () => {
    const sourceA =
      "export function use() { return foo() + 1; }\nexport function foo() { return 1; }\n";
    const sourceB =
      "export function use() { return foo() + 2; }\nexport function foo() { return 1; }\n";
    const sourceC = `${sourceA}// source-only change\n`;
    const [projectA, projectB, projectC] = await Promise.all(
      [sourceA, sourceB, sourceC].map((source) =>
        normalizeProjectModules([{ path: "app/main.tsx", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ),
    );
    const fileA = projectA.files[0]!;
    const fileB = projectB.files[0]!;
    const fileC = projectC.files[0]!;
    const declarationA = fileA.nf.children[0]!;
    const declarationB = fileB.nf.children[0]!;
    const declarationC = fileC.nf.children[0]!;
    const rowA = sourceUseRowsV1(fileA)!.find((row) => row.role === "call")!;
    expect(fileA.nf.id).not.toBe(fileB.nf.id);
    expect(fileA.nf.id).toBe(fileC.nf.id);
    expect(sourceUseRowsV1(fileA)).toEqual(sourceUseRowsV1(fileB));
    expect(sourceUseRowsV1(fileA)).toEqual(sourceUseRowsV1(fileC));

    expect(() =>
      authoredUseMarkerForDeclaration("stale", rowA, fileB, declarationB, "root.0"),
    ).toThrowError(NormalizeError);
    expect(() =>
      authoredUseMarkerForDeclaration("stale-source", rowA, fileC, declarationC, "root.0"),
    ).toThrowError(NormalizeError);
    expect(() =>
      authoredUseMarkerForDeclaration(
        "wrong-declaration",
        rowA,
        fileA,
        fileA.nf.children[1]!,
        "root.0",
      ),
    ).toThrowError(NormalizeError);
    expect(() =>
      authoredUseMarkerForDeclaration("clone-file", rowA, { ...fileA }, declarationA, "root.0"),
    ).toThrowError(NormalizeError);

    const marker = authoredUseMarkerForDeclaration("exact", rowA, fileA, declarationA, "root.0");
    expect(
      printTopLevelDeclWithSites(declarationA, [marker], SINGLE_SOURCE_PRINT_SPECIFIERS)
        .authoredUseRecords,
    ).toHaveLength(1);
    expect(() =>
      printTopLevelDeclWithSites(declarationB, [marker], SINGLE_SOURCE_PRINT_SPECIFIERS),
    ).toThrowError(NormalizeError);
    expect(() =>
      printTopLevelDeclWithSites(declarationC, [marker], SINGLE_SOURCE_PRINT_SPECIFIERS),
    ).toThrowError(NormalizeError);
    expect(() =>
      printTopLevelDeclWithSites(
        declarationA,
        [{ ...marker }] as unknown as readonly PrintedAuthoredUseMarker[],
        SINGLE_SOURCE_PRINT_SPECIFIERS,
      ),
    ).toThrowError(NormalizeError);
    expect(() =>
      printTopLevelDeclWithSites(
        declarationA,
        [
          {
            useSiteId: marker.useSiteId,
            nfOccurrencePath: [...marker.nfOccurrencePath],
            role: marker.role,
          },
        ] as unknown as readonly PrintedAuthoredUseMarker[],
        SINGLE_SOURCE_PRINT_SPECIFIERS,
      ),
    ).toThrowError(NormalizeError);
  });

  test("authored-use output owns and freezes its roster and rows", async () => {
    const graph = await normalizeSource("const x = foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printWithTestAuthoredUses(graph.children[0]!, [
      { useSiteId: "foo-call", nfOccurrencePath: [2], role: "call" },
    ]);
    expect(Object.isFrozen(printed.authoredUseRecords)).toBe(true);
    expect(Object.isFrozen(printed.authoredUseRecords[0])).toBe(true);
    expect(() => {
      (printed.authoredUseRecords as unknown as PrintedAuthoredUseMarker[]).pop();
    }).toThrow(TypeError);
    expect(() => {
      (printed.authoredUseRecords[0] as { useSiteId: string }).useSiteId = "changed";
    }).toThrow(TypeError);
    expect(printed.authoredUseRecordAt(1, 11)?.useSiteId).toBe("foo-call");
  });

  test("duplicate byte-identical calls sharing NF ids are selected by path, not id", async () => {
    const graph = await normalizeSource(duplicateCallsSource, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const callPaths = occurrencePaths(decl, "Call");
    expect(callPaths).toEqual([
      [2, 0],
      [2, 1],
    ]);
    const left = decl.children[2]!.children[0]!;
    const right = decl.children[2]!.children[1]!;
    expect(left.id).toBe(right.id);
    expect(left.kind).toBe("Call");

    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "second", nfOccurrencePath: [2, 1], role: "call" },
      { useSiteId: "first", nfOccurrencePath: [2, 0], role: "call" },
    ]);
    expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
    const first = tokenSpan(printed.text, "foo");
    const second = tokenSpan(printed.text, "foo", first.index + 1);
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "first", role: "call", ...spanFields(first) },
      { useSiteId: "second", role: "call", ...spanFields(second) },
    ]);
    expect(printed.authoredUseRecordAt(first.startLine, first.startColumn)?.useSiteId).toBe(
      "first",
    );
    expect(printed.authoredUseRecordAt(second.startLine, second.startColumn)?.useSiteId).toBe(
      "second",
    );
  });

  test("order reversal of markers does not swap the recorded occurrences", async () => {
    const graph = await normalizeSource(duplicateCallsSource, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const forward = printWithTestAuthoredUses(decl, [
      { useSiteId: "a", nfOccurrencePath: [2, 0], role: "call" },
      { useSiteId: "b", nfOccurrencePath: [2, 1], role: "call" },
    ]);
    const reversed = printWithTestAuthoredUses(decl, [
      { useSiteId: "b", nfOccurrencePath: [2, 1], role: "call" },
      { useSiteId: "a", nfOccurrencePath: [2, 0], role: "call" },
    ]);
    expect(reversed.authoredUseRecords).toEqual(forward.authoredUseRecords);
    expect(reversed.authoredUseRecords.map((row) => row.useSiteId)).toEqual(["a", "b"]);
  });

  test("nested call paths mark the inner callee, not the outer", async () => {
    const graph = await normalizeSource("const x = foo(bar());", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    // `Call` is `[callee, TypeArgs|Missing, ...args]`, so the first argument is child 2.
    expect(occurrencePaths(decl, "Call")).toEqual([[2], [2, 2]]);
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "inner", nfOccurrencePath: [2, 2], role: "call" },
      { useSiteId: "outer", nfOccurrencePath: [2], role: "call" },
    ]);
    const foo = tokenSpan(printed.text, "foo");
    const bar = tokenSpan(printed.text, "bar");
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "outer", role: "call", ...spanFields(foo) },
      { useSiteId: "inner", role: "call", ...spanFields(bar) },
    ]);
  });

  test("call and value roles record distinct spans on the same declaration", async () => {
    const graph = await normalizeSource("const x = foo(foo);", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "as-call", nfOccurrencePath: [2], role: "call" },
      { useSiteId: "as-value", nfOccurrencePath: [2, 2], role: "value" },
    ]);
    const callee = tokenSpan(printed.text, "foo");
    const value = tokenSpan(printed.text, "foo", callee.index + 1);
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "as-call", role: "call", ...spanFields(callee) },
      { useSiteId: "as-value", role: "value", ...spanFields(value) },
    ]);
  });

  test("call and its callee Ident cannot both claim one printed token", async () => {
    const graph = await normalizeSource("const x = foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    refuseAuthoredUse(
      graph.children[0]!,
      [
        { useSiteId: "call", nfOccurrencePath: [2], role: "call" },
        { useSiteId: "callee", nfOccurrencePath: [2, 0], role: "value" },
      ],
      /authored-use printed span .* is claimed by both "callee" and "call"/,
    );
  });

  test("1-based UTF-16 coordinates survive multiline Unicode", async () => {
    const graph = await normalizeSource("const x = foo(`a\u2028b😀`) + foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "first", nfOccurrencePath: [2, 0], role: "call" },
      { useSiteId: "second", nfOccurrencePath: [2, 1], role: "call" },
    ]);
    expect(printed.text.includes("\u2028")).toBe(true);
    const first = tokenSpan(printed.text, "foo");
    const second = tokenSpan(printed.text, "foo", first.index + 1);
    expect(first.startLine).toBe(1);
    expect(second.startLine).toBe(2);
    expect(printed.authoredUseRecords[0]).toMatchObject({
      useSiteId: "first",
      startLine: first.startLine,
      startColumn: first.startColumn,
      endLine: first.endLine,
      endColumn: first.endColumn,
    });
    expect(printed.authoredUseRecords[1]).toMatchObject({
      useSiteId: "second",
      startLine: second.startLine,
      startColumn: second.startColumn,
      endLine: second.endLine,
      endColumn: second.endColumn,
    });
  });

  test("parse-print wire intern aliases identical Calls; path still distinguishes them", async () => {
    const graph = await normalizeSource(duplicateCallsSource, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decoded = decode(encode(graph));
    expect(deepEqualNode(decoded, graph)).toBe(true);
    const decl = decoded.children[0]!;
    const left = decl.children[2]!.children[0]!;
    const right = decl.children[2]!.children[1]!;
    expect(left.id).toBe(right.id);
    expect(left).toBe(right);
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "right", nfOccurrencePath: [2, 1], role: "call" },
      { useSiteId: "left", nfOccurrencePath: [2, 0], role: "call" },
    ]);
    const first = tokenSpan(printed.text, "foo");
    const second = tokenSpan(printed.text, "foo", first.index + 1);
    expect(printed.authoredUseRecords.map((row) => row.useSiteId)).toEqual(["left", "right"]);
    expect(printed.authoredUseRecords[0]).toMatchObject(spanFields(first));
    expect(printed.authoredUseRecords[1]).toMatchObject(spanFields(second));
  });

  test("call role on foo()() refuses the outer Call callee", async () => {
    const graph = await normalizeSource("const x = foo()();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    expect(occurrencePaths(decl, "Call")).toEqual([[2], [2, 0]]);
    expect(decl.children[2]!.children[0]!.kind).toBe("Call");
    expect(printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS).text).toBe(
      printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS),
    );
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "outer", nfOccurrencePath: [2], role: "call" }],
      /authored-use role call does not match Call callee at 2/,
    );
  });

  test("inner Ident callee of foo()() still records the identifier span", async () => {
    const graph = await normalizeSource("const x = foo()();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "inner", nfOccurrencePath: [2, 0], role: "call" },
    ]);
    expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
    const foo = tokenSpan(printed.text, "foo");
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "inner", role: "call", ...spanFields(foo) },
    ]);
    expect(printed.text.slice(foo.index, foo.index + 5)).toBe("foo()");
  });

  test("call role records the exact static Member callee of obj.foo()", async () => {
    const graph = await normalizeSource("const x = obj.foo();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    expect(occurrencePaths(decl, "Call")).toEqual([[2]]);
    expect(decl.children[2]!.children[0]!.kind).toBe("Member");
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "member", nfOccurrencePath: [2], role: "call" },
    ]);
    expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
    const callee = tokenSpan(printed.text, "obj.foo");
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "member", role: "call", ...spanFields(callee) },
    ]);
  });

  test("call role refuses arr[idx]() whose callee is Index", async () => {
    const graph = await normalizeSource("const x = arr[idx]();", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    expect(occurrencePaths(decl, "Call")).toEqual([[2]]);
    expect(decl.children[2]!.children[0]!.kind).toBe("Index");
    expect(printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS).text).toBe(
      printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS),
    );
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "index", nfOccurrencePath: [2], role: "call" }],
      /authored-use role call does not match Index callee at 2/,
    );
  });

  test("call role records the Ident after a UTF-16 emoji, not the whole call", async () => {
    const graph = await normalizeSource('const x = "😀" + foo();', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    const printed = printWithTestAuthoredUses(decl, [
      { useSiteId: "after-emoji", nfOccurrencePath: [2, 1], role: "call" },
    ]);
    expect(printed.text).toBe(printTopLevelDecl(decl, SINGLE_SOURCE_PRINT_SPECIFIERS));
    const emoji = tokenSpan(printed.text, "😀");
    expect(emoji.endColumn - emoji.startColumn).toBe(2);
    const foo = tokenSpan(printed.text, "foo");
    expect(foo.startColumn).toBeGreaterThan(emoji.endColumn);
    expect(printed.authoredUseRecords).toEqual([
      { useSiteId: "after-emoji", role: "call", ...spanFields(foo) },
    ]);
    expect(printed.authoredUseRecordAt(foo.startLine, foo.startColumn)?.useSiteId).toBe(
      "after-emoji",
    );
    expect(printed.authoredUseRecordAt(foo.startLine, foo.startColumn - 1)).toBeUndefined();
  });

  test("binding-position Ident refuses a value marker", async () => {
    const graph = await normalizeSource("const foo = bar;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    expect(decl.children[0]!.kind).toBe("Ident");
    expect(decl.children[0]!.atoms[0]).toBe("foo");
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "binder", nfOccurrencePath: [0], role: "value" }],
      /authored-use role value does not match binding Ident at 0/,
    );
  });

  test("authored-use records stay on marked heads when other ordinary calls are present", async () => {
    const graph = await normalizeSource(
      `export function App(props: {}) {
  function foo() { return 0; }
  const [n, setN] = createSignal(0);
  return <div>{foo()}</div>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decl = graph.children.find((child) => child.kind === "ComponentDecl")!;
    const callPaths = occurrencePaths(decl, "Call");
    const fooPath = callPaths.find((path) => nodeAt(decl, path)?.children[0]?.atoms[0] === "foo");
    expect(fooPath).toBeDefined();
    const unmarked = printTopLevelDeclWithSites(decl, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
    const marked = printWithTestAuthoredUses(decl, [
      { useSiteId: "foo-call", nfOccurrencePath: fooPath!, role: "call" },
    ]);
    expect(marked.text).toBe(unmarked.text);
    const foo = tokenSpan(marked.text, "foo", marked.text.lastIndexOf("foo"));
    expect(marked.authoredUseRecords).toEqual([
      { useSiteId: "foo-call", role: "call", ...spanFields(foo) },
    ]);
  });

  test("missing, duplicate, wrong path, wrong role, and two markers on one occurrence refuse", async () => {
    const graph = await normalizeSource(duplicateCallsSource, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = graph.children[0]!;
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "gone", nfOccurrencePath: [9], role: "call" }],
      /authored-use path 9 does not exist/,
    );
    refuseAuthoredUse(
      decl,
      [
        { useSiteId: "dup", nfOccurrencePath: [2, 0], role: "call" },
        { useSiteId: "dup", nfOccurrencePath: [2, 1], role: "call" },
      ],
      /duplicate authored-use site "dup"/,
    );
    refuseAuthoredUse(
      decl,
      [
        { useSiteId: "a", nfOccurrencePath: [2, 0], role: "call" },
        { useSiteId: "b", nfOccurrencePath: [2, 0], role: "value" },
      ],
      /two authored-use markers on one occurrence 2\.0/,
    );
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "ident", nfOccurrencePath: [2, 0, 0], role: "call" }],
      /authored-use role call does not match Ident at 2\.0\.0/,
    );
    refuseAuthoredUse(
      decl,
      [{ useSiteId: "call-as-value", nfOccurrencePath: [2, 0], role: "value" }],
      /authored-use role value does not match Call at 2\.0/,
    );
  });
});

function spanFields(span: {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
}): {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
} {
  return {
    startLine: span.startLine,
    startColumn: span.startColumn,
    endLine: span.endLine,
    endColumn: span.endColumn,
  };
}

function nodeAt(root: NormNode, path: readonly number[]): NormNode | undefined {
  let node: NormNode | undefined = root;
  for (const index of path) {
    node = node?.children[index];
  }
  return node;
}
