/**
 * Normalization conformance fixtures.
 *
 * Each group's `variants` are texts that MUST share one normal form → one root
 * content id and one canonical print. `differs` lists near-miss texts that
 * MUST hash differently from the group (structural or atom changes).
 */
export interface FixtureGroup {
  name: string;
  variants: readonly string[];
  differs?: readonly string[];
}

export interface ElementFixtureGroup extends FixtureGroup {
  expected: string;
}

/**
 * Element-subtree calls of unbound names that must fail closed at graph NF.
 * A call-shaped read (`machinery(...)` / `grant(...)`) routes through the
 * read-position expression path → free Ident KST_UNRESOLVED_IDENTIFIER.
 * Attr AND child share the one walkValue resolution path —
 * not placement KST_INVALID_JSX_ATTRIBUTE_OR_CHILD, not a derive-only backstop.
 */
export const ELEMENT_SUBTREE_AUTHORITY_REJECTS = [
  'const root = <Stack payload={machinery("slider", {}, [], [])} />;',
  'const root = <Stack>{grant("scoped-dom")}</Stack>;',
] as const;

export const ELEMENT_GROUPS: readonly ElementFixtureGroup[] = [
  {
    name: "element-single-root",
    variants: ["const root = <Stack />;", "const root=(<Stack/>);"],
    expected: "const root = (\n  <Stack />\n);\n",
  },
  {
    name: "element-deep-nesting",
    variants: [
      'const root = <Stack><Card title="hello" id="card"><span id="label">Hi</span></Card></Stack>;',
      'const root=(<Stack>\n<Card title={"hello"} id={"card"}>\n<span id="label">Hi</span>\n</Card>\n</Stack>);',
    ],
    expected: [
      "const root = (",
      "  <Stack>",
      '    <Card title="hello" id="card">',
      '      <span id="label">',
      "        Hi",
      "      </span>",
      "    </Card>",
      "  </Stack>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-attribute-values",
    variants: [
      'const model = null; const root = <Stack text="ok" count={2} enabled={true} hidden={false} nil={null} ref={model} options={{ mode: "x", active: true }} items={[1, model, null]} />;',
      'const model=null;const root=<Stack text="ok" count={2} enabled hidden={false} nil={null} ref={model} options={{mode:"x",active:true}} items={[1,model,null]}/>;',
    ],
    expected: [
      "const model = null;",
      "const root = (",
      '  <Stack text="ok" count={2} enabled hidden={false} nil={null} ref={model} options={{ mode: "x", active: true }} items={[1, model, null]} />',
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-attribute-entities",
    variants: [
      'const root = <Stack value="&quot;&amp;&lt;&gt;&#10;&#9;\\" />;',
      'const root = <Stack value="&#34;&#38;&#60;&#62;&#xA;&#x9;\\" />;',
    ],
    expected: 'const root = (\n  <Stack value="&quot;&amp;&lt;&gt;&#10;&#9;\\" />\n);\n',
  },
  {
    name: "element-entity-equivalent-text",
    variants: [
      "const root = <Stack>&amp; &lt; &gt; &#123; &#125;</Stack>;",
      "const root = <Stack>&#38; &#60; &#62; &#x7b; &#x7d;</Stack>;",
    ],
    expected: "const root = (\n  <Stack>\n    &amp; &lt; &gt; &#123; &#125;\n  </Stack>\n);\n",
  },
  {
    name: "element-cooked-whitespace-text",
    // Solid's JSX text rule: later lines lose leading whitespace, lines join
    // with one space, every whitespace run collapses to one space, and a
    // single-line whitespace-only child renders as one space.
    variants: [
      "const root = <Stack>  first\n        second\tchunk\n      third  <span id=\"end\" />   </Stack>;",
      "const root = <Stack>  first second\tchunk third  <span id=\"end\" /> </Stack>;",
      "const root = <Stack> first second chunk third <span id=\"end\" /> </Stack>;",
    ],
    expected: [
      "const root = (",
      '  <Stack> first second chunk third <span id="end" /> </Stack>',
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-inline-whitespace-between-elements",
    // A single-line whitespace-only child renders one space, like `{" "}`
    // but as text; the printer keeps it literal between its neighbours on one line.
    variants: [
      "const root = <p><b>a</b> <i>b</i></p>;",
    ],
    differs: [
      "const root = <p><b>a</b><i>b</i></p>;",
      'const root = <p><b>a</b>{" "}<i>b</i></p>;',
      "const root = <p><b>a</b>&nbsp;<i>b</i></p>;",
    ],
    expected: [
      "const root = (",
      "  <p>",
      "    <b>",
      "      a",
      "    </b> <i>",
      "      b",
      "    </i>",
      "  </p>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-newline-whitespace-dropped",
    // Whitespace-only text containing a line feed renders nothing.
    variants: [
      "const root = <p><b>a</b><i>b</i></p>;",
      "const root = <p><b>a</b>\n  <i>b</i></p>;",
      "const root = <p><b>a</b>  \n  <i>b</i>\r\n</p>;",
      // A lone CR starts the compiler's dropped-text pattern `/^[\r\n]\s*$/`.
      "const root = <p><b>a</b>\r  <i>b</i></p>;",
    ],
    expected: [
      "const root = (",
      "  <p>",
      "    <b>",
      "      a",
      "    </b>",
      "    <i>",
      "      b",
      "    </i>",
      "  </p>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-interior-whitespace-run",
    // Interior runs collapse to one space; lines join with one space, and a
    // trailing space before a line feed is kept (Solid trims only later lines' leading whitespace).
    variants: [
      "const root = <p>a b </p>;",
      "const root = <p>a   b\t</p>;",
      "const root = <p>a\n     b </p>;",
      "const root = <p>a \n\n  b  \n</p>;",
    ],
    differs: [
      "const root = <p>a b</p>;",
      "const root = <p>a&nbsp;b </p>;",
    ],
    expected: [
      "const root = (",
      "  <p>",
      "    a b </p>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-nbsp-reference",
    // `&nbsp;` decodes after trimming, so it survives; a literal U+00A0 is
    // JavaScript whitespace and collapses like a space.
    variants: [
      "const root = <p>a&nbsp;&nbsp;b</p>;",
      "const root = <p>a&#160;&#xA0;b</p>;",
    ],
    differs: [
      "const root = <p>a\u00a0\u00a0b</p>;",
    ],
    expected: [
      "const root = (",
      "  <p>",
      "    a&#160;&#160;b",
      "  </p>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "fragment-inline-whitespace",
    // Fragment children follow the same text rule as element children.
    variants: [
      "export function View() {\n  return <><b>a</b> <i>b</i>\n  </>;\n}",
      "export function View() {\n  return <><b>a</b>   <i>b</i></>;\n}",
    ],
    differs: [
      "export function View() {\n  return <><b>a</b><i>b</i></>;\n}",
    ],
    expected: [
      "export function View() {",
      "  return (",
      "    <>",
      "      <b>",
      "        a",
      "      </b> <i>",
      "        b",
      "      </i>",
      "    </>",
      "  );",
      "}",
      "",
    ].join("\n"),
  },
  {
    name: "element-non-ascii-edge-whitespace",
    variants: [
      // Referenced whitespace decodes after Solid trims, so it survives; the
      // printer re-references every JavaScript whitespace code point. U+200B
      // is not JavaScript whitespace and prints literally.
      "const root = <Stack>&#11;&#12;&#160;&#5760;&#8192;&#8193;&#8194;&#8195;&#8196;&#8197;&#8198;&#8199;&#8200;&#8201;&#8202;&#8203;&#8239;&#8287;&#12288;&#65279;edge&#11;&#12;&#160;&#5760;&#8192;&#8193;&#8194;&#8195;&#8196;&#8197;&#8198;&#8199;&#8200;&#8201;&#8202;&#8203;&#8239;&#8287;&#12288;&#65279;</Stack>;",
    ],
    expected: [
      "const root = (",
      "  <Stack>",
      "    &#11;&#12;&#160;&#5760;&#8192;&#8193;&#8194;&#8195;&#8196;&#8197;&#8198;&#8199;&#8200;&#8201;&#8202;\u200b&#8239;&#8287;&#12288;&#65279;edge&#11;&#12;&#160;&#5760;&#8192;&#8193;&#8194;&#8195;&#8196;&#8197;&#8198;&#8199;&#8200;&#8201;&#8202;\u200b&#8239;&#8287;&#12288;&#65279;",
      "  </Stack>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-entity-decoded-line-breaks",
    variants: [
      "const root = <Stack>before&#13;cr&#10;lf&#8232;ls&#8233;ps</Stack>;",
      "const root = <Stack>before&#xD;cr&#xA;lf&#x2028;ls&#x2029;ps</Stack>;",
    ],
    expected: [
      "const root = (",
      "  <Stack>",
      "    before&#13;cr&#10;lf&#8232;ls&#8233;ps",
      "  </Stack>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-mixed-children",
    variants: [
      'const root = <Stack>before <strong id="strong">bold</strong> after</Stack>;',
      'const root=(<Stack>before <strong id={"strong"}>bold</strong> after</Stack>);',
    ],
    expected: [
      "const root = (",
      "  <Stack>",
      '    before <strong id="strong">',
      "      bold",
      "    </strong> after",
      "  </Stack>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "intrinsics-nf-children",
    variants: [
      'const root = <main><h1 id="heading">Title</h1><br id="break" /></main>;',
      'const root=(<main><h1 id={"heading"}>Title</h1><br id={"break"}/></main>);',
    ],
    expected: [
      "const root = (",
      "  <main>",
      '    <h1 id="heading">',
      "      Title",
      "    </h1>",
      '    <br id="break" />',
      "  </main>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "intrinsics-nf-attributes",
    variants: [
      'const root = <details open aria-label="More"><summary id="summary">More</summary></details>;',
      'const root=(<details open={true} aria-label={"More"}><summary id={"summary"}>More</summary></details>);',
    ],
    expected: [
      "const root = (",
      '  <details open aria-label="More">',
      '    <summary id="summary">',
      "      More",
      "    </summary>",
      "  </details>",
      ");",
      "",
    ].join("\n"),
  },
  {
    name: "element-hyphenated-component-tag",
    variants: ["const root = <My-Thing />;", "const root=(<My-Thing/>);"],
    expected: "const root = (\n  <My-Thing />\n);\n",
  },
];

const ALL_GROUPS: readonly FixtureGroup[] = [
  {
    name: "arith-formatting",
    variants: [
      "const x = 1 + 2 * 3;",
      "const x=1+2*3",
      "/* leading */ const x = (1 + (2 * 3)); // trailing",
      "const  x  =\n  1 +\n  2 * 3;",
    ],
    differs: ["const x = (1 + 2) * 3;", "let x = 1 + 2 * 3;", "const y = 1 + 2 * 3;"],
  },
  {
    name: "numeric-spelling",
    variants: [
      "const n = 1000;",
      "const n = 1e3;",
      "const n = 1_000;",
      "const n = 0x3E8;",
    ],
    differs: ["const n = 1001;", 'const n = "1000";'],
  },
  {
    name: "string-spelling",
    variants: [
      'const s = "aA";',
      "const s = 'aA';",
      'const s = "a\\u0041";',
      "const s = `aA`;",
    ],
    differs: ['const s = "aa";', "const s = `a${1}`;"],
  },
  {
    name: "template-interpolation",
    variants: [
      "const a = 1;\nconst b = 2;\nconst t = `x${ a }y${ b }`;",
      "const a = 1;\nconst b = 2;\nconst t = `x${a}y${b}`;",
    ],
    differs: [
      "const a = 1;\nconst b = 2;\nconst t = `x${a}y${b}z`;",
      "const a = 1;\nconst b = 2;\nconst t = `x${b}y${a}`;",
    ],
  },
  {
    name: "object-shorthand",
    variants: [
      'const a = 1;\nconst b = "k";\nconst o = { a, b: 2 };',
      'const a = 1;\nconst b = "k";\nconst o = {a:a,b:2};',
      'const a = 1;\nconst b = "k";\nconst o = {\n  a: a,\n  b: 2,\n};',
    ],
    differs: [
      'const a = 1;\nconst b = "k";\nconst o = { a, b: 3 };',
      'const a = 1;\nconst b = "k";\nconst o = { b: 2, a };',
      'const a = 1;\nconst b = "k";\nconst o = { a, [b]: 2 };',
    ],
  },
  {
    name: "arrow-parens",
    variants: [
      "const f = (x) => x + 1;",
      "const f = x => (x + 1);",
      "const f = (x) => (x) + 1;",
    ],
    // An arrow `const` is not a `function` declaration: hoisting, `this`, `arguments`
    // and `new` differ. A block body is a different spelling of the arrow's body.
    differs: [
      "const f = (x) => x + 2;",
      "const f = (x, y) => x + 1;",
      "const f = (x) => { return x + 1; };",
      "function f(x) { return x + 1; }",
    ],
  },
  {
    name: "else-if-canonicalization",
    variants: [
      "let c = true;\nlet d = false;\nfunction f() {}\nfunction g() {}\nif (c) { f(); } else if (d) g();",
      "let c = true;\nlet d = false;\nfunction f() {}\nfunction g() {}\nif (c) f(); else { if (d) { g(); } }",
      "let c = true;\nlet d = false;\nfunction f() {}\nfunction g() {}\nif(c){f();}else{if(d){g();}}",
    ],
    differs: [
      "let c = true;\nlet d = false;\nfunction f() {}\nfunction g() {}\nif (c) { f(); } if (d) g();",
      "let c = true;\nlet d = false;\nfunction f() {}\nfunction g() {}\nif (d) { f(); } else if (c) g();",
    ],
  },
  {
    name: "typed-declaration",
    variants: [
      "const total: number = 0;",
      "const total :  number = 0; // note",
    ],
    // Annotated vs unannotated is a REAL difference (a type edit is a patch).
    differs: ["const total = 0;", "const total: string = 0;"],
  },
  {
    name: "module-slice",
    variants: [
      [
        "const all: Task[] = [];",
        "const now = Date.now();",
        "function overdue(tasks: Task[], now: number): Task[] {",
        "  const out: Task[] = [];",
        "  for (const t of tasks) {",
        "    if (!t.done && t.due < now) {",
        "      out.push(t);",
        "    }",
        "  }",
        "  return out;",
        "}",
        "const label = (t: Task) => `${t.title} (${t.due})`;",
        "let count = 0;",
        "while (count < overdue(all, now).length) {",
        "  count += 1;",
        "}",
      ].join("\n"),
      [
        "const all: Task[] = [];",
        "const now = Date.now();",
        "function overdue(tasks: Task[], now: number): Task[] {",
        "  const out: Task[] = []",
        "  for (const t of tasks)",
        "    if ((!t.done) && (t.due < now)) out.push(t)",
        "  return out",
        "}",
        "/* label helper */",
        "const label = (t: Task) => `${ t.title } (${ t.due })`",
        "let count = 0",
        "while (count < overdue(all, now).length) count += 1",
      ].join("\n"),
    ],
  },
  {
    name: "server-operation-observational",
    variants: [
      'export async function echo(value: string): Promise<string> { "use server"; return value; }',
      [
        "export async function echo(",
        "  value: string,",
        "): Promise<string> {",
        '  "use server";',
        "  return value;",
        "}",
      ].join("\n"),
    ],
    differs: [
      'export async function echo(value: number): Promise<string> { "use server"; return String(value); }',
      'export async function echo(value: string): Promise<number> { "use server"; return 1; }',
    ],
  },
  ...ELEMENT_GROUPS,
];

export const GROUPS: readonly FixtureGroup[] = ALL_GROUPS;

/** Modules sharing a subtree: merkle locality (shared FuncDecl keeps its id; roots differ). */
export const MERKLE_PAIR = {
  a: "function inc(x: number) {\n  return x + 1;\n}\nconst seed = 1;",
  b: "function inc(x: number) {\n  return x + 1;\n}\nconst seed = 2;",
};

/** Inputs that must fail normalization with a stable code. */
export const UNSUPPORTED: readonly { name: string; src: string; code: string }[] = [
  { name: "class-expression", src: "const A = class {};", code: "KST_CLASS_FORM_UNSUPPORTED" },
  { name: "var-keyword", src: "var x = 1;", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  { name: "optional-chaining", src: "const v = a?.b;", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  // Static object/array destructuring is admitted (Task 8). Computed keys in
  // binding position remain refused — a dynamic name is an authority question.
  { name: "computed-key-destructuring", src: "const { [k]: v } = o;", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  // Array spread is admitted (Task 6). A hole is still out of slice.
  { name: "array-hole", src: "const a = [1, , 2];", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  { name: "labeled-break", src: "outer: while (a) { break outer; }", code: "KST_UNSUPPORTED_SOURCE_FORM" },
  {
    name: "logical-compound-assignment",
    src: "function p(a: number) { a ||= 3; return a; }",
    code: "KST_UNSUPPORTED_SOURCE_FORM",
  },
  { name: "parse-error", src: "const = ;", code: "KST_PARSE_ERROR" },
];
