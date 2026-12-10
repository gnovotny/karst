import ts from "@typescript/typescript6";
import type { NormNode } from "@karst/nf-core";
import { Element } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { normalizeProjectModulesSync } from "../src/index";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import { ELEMENT_SUBTREE_AUTHORITY_REJECTS } from "./fixtures/groups";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const ENTITY_NAMES =
  `quot amp apos lt gt nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml OElig oelig Scaron scaron Yuml fnof circ tilde Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau Upsilon Phi Chi Psi Omega alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega thetasym upsih piv ensp emsp thinsp zwnj zwj lrm rlm ndash mdash lsquo rsquo sbquo ldquo rdquo bdquo dagger Dagger bull hellip permil prime Prime lsaquo rsaquo oline frasl euro image weierp real trade alefsym larr uarr rarr darr harr crarr lArr uArr rArr dArr hArr forall part exist empty nabla isin notin ni prod sum minus lowast radic prop infin ang and or cap cup int there4 sim cong asymp ne equiv le ge sub sup nsub sube supe oplus otimes perp sdot lceil rceil lfloor rfloor lang rang loz spades clubs hearts diams`.split(
    " ",
  );

const element = (node: NormNode): NormNode => {
  const found = node.kind === "Element" ? node : node.children.map(elementOrNull).find(Boolean);
  if (!found) throw new Error("fixture did not lower an Element");
  return found;
};

const attrsOf = (node: NormNode): readonly NormNode[] =>
  Element.is(node) ? Element.attrs(node) : [];
const contentOf = (node: NormNode): readonly NormNode[] =>
  Element.is(node) ? Element.content(node) : [];

const elementOrNull = (node: NormNode): NormNode | null => {
  if (node.kind === "Element") return node;
  for (const child of node.children) {
    const found = elementOrNull(child);
    if (found) return found;
  }
  return null;
};

const reject = async (
  source: string,
  code: NormalizeError["code"],
  options?: Parameters<typeof normalizeSource>[1],
) => {
  const error = await normalizeSource(source, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...options,
  }).then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(NormalizeError);
  expect((error as NormalizeError).code).toBe(code);
};

const shape = (node: NormNode): unknown => ({
  kind: node.kind,
  atoms: node.atoms,
  children: node.children.map(shape),
});

/** TypeScript's JSX emit of one quoted attribute value: the attribute entity decoder's oracle. */
const compilerCookedAttribute = (raw: string): string | undefined => {
  const emitted = ts.transpileModule(`const root = <Stack a="${raw}" />;`, {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ESNext },
  }).outputText;
  const sf = ts.createSourceFile(
    "emitted.js",
    emitted,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let cooked: string | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "a" &&
      ts.isStringLiteral(node.initializer)
    ) {
      cooked = node.initializer.text;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return cooked;
};

const graphCookedAttribute = async (raw: string): Promise<string | undefined> =>
  attrsOf(
    element(
      await normalizeSource(`const root = <Stack a="${raw}" />;`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ),
  ).find((node) => node.kind === "Attr" && node.atoms[0] === "a")?.children[0]?.atoms[0];

const cookedTexts = async (raw: string): Promise<readonly string[]> =>
  contentOf(
    element(
      await normalizeSource(`const root = <Stack>${raw}</Stack>;`, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ),
  )
    .filter((node) => node.kind === "JsxText")
    .map((node) => node.atoms[0]!);

describe("TSX PropValue lowering", () => {
  test("lowers all admitted value forms, reserved bindings, authored attribute order, and nested elements", async () => {
    const root = await normalizeSource(
      `
      function handler() { return null; }
      const model = null;
      const root = <Stack z={[1, true, null, model]} onTap={handler} bare obj={{ n: 42, ok: false }} s="a &amp; b" n={42} b={true} nil={null} ref={model}>
        <div id="child" />
      </Stack>;
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const view = element(root);
    expect(view.atoms).toEqual(["Stack"]);
    expect(
      attrsOf(view)
        .filter((n) => n.kind === "Attr")
        .map((n) => n.atoms[0]),
    ).toEqual(["z", "onTap", "bare", "obj", "s", "n", "b", "nil", "ref"]);
    expect(
      [...attrsOf(view).filter((node) => node.kind === "Attr")]
        .sort((a, b) => a.atoms[0]!.localeCompare(b.atoms[0]!))
        .map((node) => [node.atoms[0], shape(node.children[0]!)]),
    ).toEqual([
      ["b", { kind: "BoolLit", atoms: ["true"], children: [] }],
      ["bare", { kind: "BoolLit", atoms: ["true"], children: [] }],
      ["n", { kind: "NumLit", atoms: ["42"], children: [] }],
      ["nil", { kind: "NullLit", atoms: [], children: [] }],
      [
        "obj",
        {
          kind: "ObjectLit",
          atoms: [],
          children: [
            {
              kind: "Prop",
              atoms: ["n"],
              children: [{ kind: "NumLit", atoms: ["42"], children: [] }],
            },
            {
              kind: "Prop",
              atoms: ["ok"],
              children: [{ kind: "BoolLit", atoms: ["false"], children: [] }],
            },
          ],
        },
      ],
      ["onTap", { kind: "Ident", atoms: ["handler"], children: [] }],
      ["ref", { kind: "Ident", atoms: ["model"], children: [] }],
      ["s", { kind: "StrLit", atoms: ["a & b"], children: [] }],
      [
        "z",
        {
          kind: "ArrayLit",
          atoms: [],
          children: [
            { kind: "NumLit", atoms: ["1"], children: [] },
            { kind: "BoolLit", atoms: ["true"], children: [] },
            { kind: "NullLit", atoms: [], children: [] },
            { kind: "Ident", atoms: ["model"], children: [] },
          ],
        },
      ],
    ]);
    expect(contentOf(view).find((n) => n.kind === "Element")?.atoms).toEqual(["div"]);
  });

  test("preserves a direct factory Call in an on[A-Z] attribute", async () => {
    const root = await normalizeSource(
      [
        "function handler() {}",
        "function makeHandler(value: () => void) { return value; }",
        "const root = <button onClick={makeHandler(handler)} />;",
        "",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const event = attrsOf(element(root)).find((node) => node.atoms[0] === "onClick");

    expect(shape(event!.children[0]!)).toEqual({
      kind: "Call",
      atoms: [],
      children: [
        { kind: "Ident", atoms: ["makeHandler"], children: [] },
        { kind: "Missing", atoms: [], children: [] },
        { kind: "Ident", atoms: ["handler"], children: [] },
      ],
    });
    expect(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "onClick={makeHandler(handler)}",
    );
    expect(
      (
        await normalizeSource(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(root.id);
  });

  test.each([
    { name: "onclick", value: "{() => save()}", replacement: "onClick" },
    { name: "onmouseover", value: "{function () { save(); }}", replacement: "onMouseOver" },
    { name: "ondblclick", value: "{(event) => save(event)}", replacement: "onDblClick" },
    { name: "on:click", value: "{() => save()}", replacement: "onClick" },
    { name: "on:keydown", value: "{(() => save())}", replacement: "onKeyDown" },
    { name: "on:ping", value: '"p"', replacement: "onPing" },
  ])(
    "refuses the inert attribute $name with KST_LOWERCASE_EVENT_ATTRIBUTE and the $replacement repair",
    async ({ name, value, replacement }) => {
      const source = `function save(..._: unknown[]) {}\nconst root = <button ${name}=${value}>go</button>;\n`;
      const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(NormalizeError);
      expect(error).toMatchObject({
        code: "KST_LOWERCASE_EVENT_ATTRIBUTE",
        fault: "user",
        repair: {
          id: "rename-event-attribute",
          params: {
            name,
            replacement,
            candidateStart: source.indexOf(name),
            candidateEnd: source.indexOf(name) + name.length,
          },
        },
      });
    },
  );

  test("admits camelCase handlers, string-valued lowercase names, non-function values and component props", async () => {
    for (const body of [
      "<button onClick={() => save()}>go</button>",
      '<button onclick="return 1">go</button>',
      "<button onclick={handler}>go</button>",
      "<Widget onclick={() => save()} />",
      "<Widget on:click={() => save()} />",
    ]) {
      const source = [
        "function save() {}",
        "function handler() {}",
        "function Widget(props: { onclick?: () => void }) { return <i />; }",
        `const root = ${body};`,
        "",
      ].join("\n");
      await expect(
        normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        body,
      ).resolves.toBeDefined();
    }
  });

  test("preserves a non-computed member access on a binding in an on[A-Z] attribute", async () => {
    const source = [
      'import { Button } from "karst/catalog";',
      "function make() { return { setSort: () => {} }; }",
      "function Child(props: { onRun: () => void }) { return <p onClick={props.onRun}>run</p>; }",
      "export default function App() {",
      '  const api = { actions: { press: () => console.log("pressed") } };',
      "  const table = make();",
      "  return <div>",
      "    <Button onClick={api.actions.press}>Go</Button>",
      "    <button onClick={(api.actions).press}>Go</button>",
      "    <Child onRun={table.setSort} />",
      "  </div>;",
      "}",
      "",
    ].join("\n");
    const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const handlers: unknown[] = [];
    const visit = (node: NormNode): void => {
      if (node.kind === "Attr" && (node.atoms[0] === "onClick" || node.atoms[0] === "onRun")) {
        handlers.push(shape(node.children[0]!));
      }
      node.children.forEach(visit);
    };
    visit(root);
    const press = {
      kind: "Member",
      atoms: ["press"],
      children: [
        {
          kind: "Member",
          atoms: ["actions"],
          children: [{ kind: "Ident", atoms: ["api"], children: [] }],
        },
      ],
    };
    // The prop-path pass-through in Child stays a PropRead; the three member handlers follow.
    expect(handlers).toEqual([
      { kind: "PropRead", atoms: ["onRun"], children: [] },
      press,
      press,
      {
        kind: "Member",
        atoms: ["setSort"],
        children: [{ kind: "Ident", atoms: ["table"], children: [] }],
      },
    ]);
    // The value prints as written: no wrapper arrow and no receiver binding.
    const printed = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("<Button onClick={api.actions.press}>");
    expect(printed).toContain("<button onClick={api.actions.press}>");
    expect(printed).toContain("<Child onRun={table.setSort} />");
    expect((await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id).toBe(
      root.id,
    );
  });

  test("a member handler at module scope resolves its root like a bare identifier", async () => {
    const admitted = await normalizeSource(
      "const api = { press: () => {} };\nconst root = <button onClick={api.press} />;",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(shape(attrsOf(element(admitted))[0]!.children[0]!)).toEqual({
      kind: "Member",
      atoms: ["press"],
      children: [{ kind: "Ident", atoms: ["api"], children: [] }],
    });
    await reject("const root = <button onClick={missing.press} />;", "KST_UNRESOLVED_IDENTIFIER");
  });

  test("admits any expression in event position and prints it back unchanged", async () => {
    const lines = (expression: string): string =>
      [
        "function make() { return { press: () => {} }; }",
        "function handler() {}",
        "function makeHandler(value: () => void) { return value; }",
        "export function App() {",
        "  const api = make();",
        "  const factory = { make: makeHandler };",
        "  const handlers = [handler];",
        "  return <div>",
        `    <button onClick={${expression}}>Go</button>`,
        "  </div>;",
        "}",
      ].join("\n");
    for (const expression of [
      "api?.press",
      'api["press"]',
      "make().press",
      "api.press ?? api.press",
      "true ? api.press : api.press",
      "factory.make(handler)",
      "makeHandler?.(handler)",
      "makeHandler(...handlers)",
      "[handler, 1]",
      "null",
      "undefined",
    ]) {
      const root = await normalizeSource(lines(expression), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const printed = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed, expression).toContain(`onClick={${expression}}`);
      expect(
        (await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS })).id,
        expression,
      ).toBe(root.id);
    }
  });

  test("refuses a literal or JSX value that is never a handler in event position", async () => {
    for (const value of ['"tap"', "{1}", "{true}", "{{x: 1}}", "{`tap`}", "", "{<b />}"]) {
      const source = `function tap() {} const root = <Button onTap${value ? `=${value}` : ""} />;`;
      const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error, value).toBeInstanceOf(NormalizeError);
      expect((error as NormalizeError).code, value).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
      expect((error as NormalizeError).message, value).toContain("never a handler");
    }
  });

  test("rejects duplicate explicit attrs", async () => {
    for (const attrs of [
      'a="1" a="2"',
      'id="a" id="b"',
      "use={x} use={y}",
      "onTap={x} onTap={y}",
    ]) {
      await reject(`const root = <Stack ${attrs} />;`, "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
    }
  });

  test("top-level expression children: resolved admit; unresolved free Ident is KST_UNRESOLVED_IDENTIFIER", async () => {
    // One-grammar: placement admits expression children in both contexts.
    // Binding-aware free-ref resolution (walkValue) then refuses unresolved names
    // as KST_UNRESOLVED_IDENTIFIER — same path as attr values.
    await expect(
      normalizeSource("const value = null; const root = <Stack>{value}</Stack>;", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
    await reject('const root = <Stack>{grant("scoped-dom")}</Stack>;', "KST_UNRESOLVED_IDENTIFIER");
    await reject("const root = <Stack>{mystery}</Stack>;", "KST_UNRESOLVED_IDENTIFIER");
    await reject("const root = <Stack>{foo()}</Stack>;", "KST_UNRESOLVED_IDENTIFIER");
  });

  test("rejects authority vocabulary in element attr and child subtrees", async () => {
    // Call-shaped authority (`machinery(...)` / `grant(...)`) routes through the
    // read-position expression path and fails free-Ident as KST_UNRESOLVED_IDENTIFIER — attr AND
    // child share the one walkValue resolution path.
    for (const source of ELEMENT_SUBTREE_AUTHORITY_REJECTS) {
      await reject(source, "KST_UNRESOLVED_IDENTIFIER");
    }
  });

  test("admits member-expression component tags and top-level fragments but rejects namespaced tags", async () => {
    await expect(
      normalizeSource("const root = <>text</>;", { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
    expect(
      element(
        await normalizeSource("const root = <UI.Stack />;", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).atoms,
    ).toEqual(["UI.Stack"]);
    await reject("const root = <svg:path />;", "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
  });
});

describe("JSX attribute entity decoding", () => {
  test("matches TypeScript 6 for all 253 vendored named entities", async () => {
    expect(ENTITY_NAMES).toHaveLength(253);
    expect(new Set(ENTITY_NAMES).size).toBe(253);
    const raw = ENTITY_NAMES.map((name) => `&${name};`).join(" ");
    expect(await graphCookedAttribute(raw)).toBe(compilerCookedAttribute(raw));
  });
});

// JSX text follows the installed Solid compiler (`trimWhitespace`, then HTML
// character references); client-executor's jsx-text-solid-differential test
// compares these rules against the compiler itself.
describe("JSX text cooking", () => {
  const refusal = async (source: string): Promise<NormalizeError> => {
    const error = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(NormalizeError);
    return error as NormalizeError;
  };

  test("trims and collapses whitespace as Solid, then decodes references", async () => {
    expect(
      await cookedTexts(`  first&#33; &#x41; &copy;
        second\tchunk
      third  `),
    ).toEqual([" first! A \u00a9 second chunk third "]);
    expect(await cookedTexts("a \n\n  b  \n")).toEqual(["a b "]);
    expect(await cookedTexts("\n  a\r\n")).toEqual(["a"]);
    expect(await cookedTexts("a\rb")).toEqual(["ab"]);
  });

  test("keeps single-line space-only text as one space and drops text with a line break", async () => {
    expect(await cookedTexts("   ")).toEqual([" "]);
    expect(await cookedTexts("\n   ")).toEqual([]);
    expect(await cookedTexts("   \n   ")).toEqual([]);
    // A lone CR starts the compiler's dropped-text pattern `/^[\r\n]\s*$/`.
    expect(await cookedTexts("\r   ")).toEqual([]);
  });

  test("decodes referenced whitespace after trimming, so it survives", async () => {
    expect(await cookedTexts("&nbsp;&#32;&#9;")).toEqual(["\u00a0 \t"]);
    expect(await cookedTexts("a\u00a0\u00a0b")).toEqual(["a b"]);
  });

  test("keeps a bare ampersand that starts no reference", async () => {
    expect(await cookedTexts("AT&T & co&#38;")).toEqual(["AT&T & co&"]);
  });

  test.each([
    ["unknown named reference", "&bogus;"],
    ["HTML5-only named reference", "&check;"],
    ["decoders disagree on notin", "&notin;"],
    ["HTML5 remaps lang", "&lang;"],
    ["legacy prefix without semicolon", "&copyright"],
    ["numeric reference without semicolon", "&#65"],
    ["NUL reference", "&#0;"],
    ["C1 reference", "&#128;"],
    ["surrogate reference", "&#xD800;"],
    ["out of range reference", "&#x110000;"],
    ["malformed numeric reference", "&#;"],
  ])("refuses a reference without one Solid rendering: %s", async (_name, raw) => {
    const error = await refusal(`const root = <Stack>a ${raw}</Stack>;`);
    expect(error.code).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
    expect(error.repair).toMatchObject({
      id: "rewrite-jsx-text",
      params: {
        reason: "ambiguous-reference",
        reference: raw,
        candidateStart: 20,
        candidateEnd: 22 + raw.length,
      },
    });
  });

  test.each([
    ["tab", "\t"],
    ["NBSP", "\u00a0"],
    ["ideographic space", "\u3000"],
    ["space and tab", " \t "],
    ["space around a CR", " \r "],
  ])("refuses single-line whitespace-only text that is not all spaces: %s", async (_name, raw) => {
    // `checkLength` counts only `/^ *$/` whitespace toward hydration markers,
    // so `{n()}\t` and its canonical `{n()}&#32;` would compile differently.
    const error = await refusal(`function n() { return 1; }\nconst root = <p>{n()}${raw}</p>;`);
    expect(error.code).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
    expect(error.repair).toMatchObject({
      id: "rewrite-jsx-text",
      params: { reason: "non-space-whitespace" },
    });
  });

  test("merges text split only by an empty container under an intrinsic element", async () => {
    const root = await normalizeSource("const root = <p>a {/* note */} b{}c</p>;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(contentOf(element(root)).map((node) => node.atoms[0])).toEqual(["a  bc"]);
  });

  test.each([
    ["component", "const root = <Stack>a{}b</Stack>;"],
    ["component with spaces", "const root = <Stack>a {} b</Stack>;"],
    ["component with a comment", "const root = <Stack>a{/* note */}b</Stack>;"],
    ["fragment", "export function View() {\n  return <>a{}b</>;\n}"],
  ])("refuses text split by an empty container under a %s", async (_name, source) => {
    // The compiler passes the runs as separate children (`["a", "b"]`).
    const error = await refusal(source);
    expect(error.code).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
    expect(error.repair).toMatchObject({
      id: "rewrite-jsx-text",
      params: { reason: "split-text" },
    });
  });

  test.each([
    ["whitespace", "export function Box(props: object) {\n  return <div {...props}>\n  </div>;\n}"],
    [
      "an empty container",
      "export function Box(props: object) {\n  return <div {...props}>{}</div>;\n}",
    ],
    [
      "a comment",
      "export function Box(props: object) {\n  return <div {...props}>{/* c */}</div>;\n}",
    ],
  ])(
    "refuses content of %s that renders nothing under an element spread",
    async (_name, source) => {
      const error = await refusal(source);
      expect(error.code).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
      expect(error.repair).toMatchObject({
        id: "rewrite-jsx-text",
        params: { reason: "spread-content" },
      });
    },
  );

  test.each([
    ["a self-closed element", "<div {...props} />"],
    ["an empty element", "<div {...props}></div>"],
    ["rendered content", "<div {...props}>\n    a\n  </div>"],
    ["a component", "<Box {...props}>\n  </Box>"],
  ])("admits %s under a spread", async (_name, site) => {
    await normalizeSource(
      `function Box(props: object) {\n  return <p />;\n}\nexport function View(props: object) {\n  return ${site};\n}`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
  });

  test("admits raw-text element text that prints without references", async () => {
    const root = await normalizeSource("const root = <style>a</style>;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(contentOf(element(root)).map((node) => node.atoms[0])).toEqual(["a"]);
    expect(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "\n    a\n",
    );
  });

  test("admits raw-text element text whose edge spaces print literally beside its tags", async () => {
    const root = await normalizeSource("const root = <style> a </style>;", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(contentOf(element(root)).map((node) => node.atoms[0])).toEqual([" a "]);
    expect(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "<style> a </style>",
    );
  });

  test.each([
    ["reference in script", "const root = <script>a &amp;&amp; b</script>;"],
    ["doubled space in style", "const root = <style>a&#32; b</style>;"],
    ["referenced tab in xmp", "const root = <xmp>a&#9;b</xmp>;"],
  ])("refuses raw-text element text that needs a reference: %s", async (_name, source) => {
    // The HTML parser does not decode references under raw-text elements.
    const error = await refusal(source);
    expect(error.code).toBe("KST_JSX_TEXT_NOT_PRINTABLE");
    expect(error.repair).toMatchObject({
      id: "rewrite-jsx-text",
      params: { reason: "raw-text-element" },
    });
  });
});

describe("element containment and identity", () => {
  const nestedTsx = (depth: number): string => {
    let source = "const root = <Stack>";
    for (let i = 1; i <= depth; i += 1) source += `<Stack id="n${i}">`;
    source += "leaf";
    for (let i = 0; i < depth; i += 1) source += "</Stack>";
    return `${source}</Stack>;`;
  };

  test("counts nested TSX toward the deterministic NF depth bound", async () => {
    await expect(
      normalizeSource(nestedTsx(128), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
    // This shape currently overflows the delegated TS parser on the test host;
    // normalizeSource must re-code that RangeError as KST_SOURCE_NESTING_DEPTH_EXCEEDED. On a host with a
    // deeper native stack, the explicit JSX walk bound yields the same result.
    await reject(nestedTsx(MAX_NF_DEPTH + 500), "KST_SOURCE_NESTING_DEPTH_EXCEEDED");
  });

  test("admits function-body elements and top-level call arguments, refuses server-body JSX", async () => {
    const module = await normalizeSource("function f() { const nested = <Stack />; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(element(module).atoms).toEqual(["Stack"]);
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
    await expect(
      normalizeSource("function f(x) {} f(<Stack />);", { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).resolves.toBeDefined();
    await reject(
      'export const f = async () => {\n  "use server";\n  const view = <Stack />;\n};',
      "KST_JSX_IN_SERVER_CODE",
    );
  });

  test("treats DOM ids as ordinary attributes, not source identity", async () => {
    await expect(
      normalizeSource("const root = <Stack><Button /></Stack>;", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
    await expect(
      normalizeSource('const root = <Stack id="root" />;', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
    await expect(
      normalizeSource('function child() {} const root = <Stack><Button id="child" /></Stack>;', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
    await expect(
      normalizeSource('const root = <Stack><Button id="same"/><Button id="same"/></Stack>;', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("resolves Ident attrs against declarations, never DOM ids", async () => {
    await reject(
      'const root = <Stack target={child}><Button id="child" /></Stack>;',
      "KST_UNRESOLVED_IDENTIFIER",
    );
    await expect(
      normalizeSource(
        'const child = null; const root = <Stack target={child}><Button id="child" /></Stack>;',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
    await reject("const root = <Stack target={missing} />;", "KST_UNRESOLVED_IDENTIFIER");
  });

  test("a use: directive reads its binding: bound in the module or the component it admits, unbound it refuses", async () => {
    await reject(
      "export function App() {\n  return <div><i use:tip /></div>;\n}",
      "KST_UNRESOLVED_IDENTIFIER",
    );
    await reject(
      "export function App() {\n  return <div><i use:tip={1} /></div>;\n}",
      "KST_UNRESOLVED_IDENTIFIER",
    );
    await expect(
      normalizeSource(
        "function tip(element: Element) {}\nexport function App() {\n  return <div><i use:tip /></div>;\n}",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
    await expect(
      normalizeSource(
        "export function App() {\n  const tip = (element: Element) => {};\n  return <div><i use:tip /></div>;\n}",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("a use: directive in a function that is not a component reads its binding too", async () => {
    const view = (declaration: string) =>
      `${declaration}function view() {\n  return <i use:tip>x</i>;\n}\n` +
      "export function App() {\n  return <div>{view()}</div>;\n}\n";
    await reject(view(""), "KST_UNRESOLVED_IDENTIFIER");
    await expect(
      normalizeSource(view("function tip(element: Element) {}\n"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("an unbound directive's refusal locates its attribute name", () => {
    const refusal = (source: string) => {
      try {
        normalizeProjectModulesSync([{ path: "app/main.tsx", source }], {
          catalogRecords: EMPTY_CATALOG_RECORDS,
          admitsVehicleSpecifier: () => true,
        });
      } catch (error) {
        return error as NormalizeError;
      }
      throw new Error("admitted");
    };
    // In a component, and in another function.
    expect(
      refusal("export function App() {\n  return <div><i use:nope>x</i></div>;\n}\n").repair.params,
    ).toMatchObject({
      name: "nope",
      candidateLine: 2,
      candidateColumn: 18,
      candidateStart: 41,
      candidateEnd: 49,
    });
    expect(
      refusal(
        "function view() {\n  return <i use:nope>x</i>;\n}\nexport function App() {\n  return <div>{view()}</div>;\n}\n",
      ).repair.params,
    ).toMatchObject({ name: "nope", candidateLine: 2, candidateColumn: 13 });
  });
});

describe("native intrinsics and class alias normalization", () => {
  test("admits ordinary Solid intrinsic tags with their authored names", async () => {
    expect(
      element(
        await normalizeSource("const root = <script />;", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).atoms,
    ).toEqual(["script"]);
    expect(
      element(
        await normalizeSource("const root = <div />;", { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).atoms,
    ).toEqual(["div"]);
  });

  test("canonicalizes className to class before NF identity", async () => {
    const ordered = await normalizeSource('const root = <div className="flex p-4" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const canonical = await normalizeSource('const root = <div class="flex p-4" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const reordered = await normalizeSource('const root = <div className="p-4 flex" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const fraction = await normalizeSource('const root = <div className="w-2/4" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const reduced = await normalizeSource('const root = <div className="w-1/2" />;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(ordered).toEqual(canonical);
    expect(ordered).not.toEqual(reordered);
    expect(fraction).not.toEqual(reduced);
    expect(
      (
        await normalizeSource('const root = <div className="flex p-4" />;', {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(ordered.id);
    expect(printModule(ordered, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      'class="flex p-4"',
    );
    expect(printModule(ordered, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain(
      "className",
    );
  });

  test("class and className collide after alias normalization", async () => {
    await reject(
      'const root = <div class="flex" className="p-4" />;',
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    );
  });

  test("admits className strings outside the retired vendored subset", async () => {
    await expect(
      normalizeSource('const root = <div className="bg-notacolor-500" />;', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });
});
