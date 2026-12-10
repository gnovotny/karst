import { expect, test } from "vitest";

import { deepEqualNode, type NormNode } from "@karst/nf-core";
import { InlineServerFunction } from "@karst/nf-core/nodes";

const isInlineSourceServerFunction = (node: NormNode): boolean => InlineServerFunction.is(node);

import { inlineServerFunctionSitesOf, normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** The module path a single-file parse names its occurrence subjects with. */
const MAIN_PATH = "app/main.tsx";

function descendants(node: NormNode): readonly NormNode[] {
  return [node, ...node.children.flatMap(descendants)];
}

test("a private anonymous use-server function remains inside its ordinary wrapper", async () => {
  const source = `const wrap = (value: unknown) => value;
const load = wrap(async (id: string): Promise<string> => {
  "use server";
  const prefix = "task";
  return prefix + ":" + id;
});
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const inline = descendants(normalized).filter(isInlineSourceServerFunction);

  expect(inline).toHaveLength(1);
  expect(printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    'const load = wrap(async (id: string): Promise<string> => {\n  "use server";',
  );

  const reparsed = await normalizeSource(
    printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(deepEqualNode(reparsed, normalized)).toBe(true);
});

test("an unannotated async use-server arrow keeps missing contract slots", async () => {
  const source = `const wrap = (value: unknown) => value;
const load = wrap(async (id) => {
  "use server";
  return await Promise.resolve(id);
});
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const inline = descendants(normalized).find(isInlineSourceServerFunction)!;
  const parameters = inline.children[0]!;

  expect(parameters.children[0]!.children[0]!.kind).toBe("Missing");
  expect(inline.children[1]!.kind).toBe("Missing");
  expect(printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "wrap(async (id) => {",
  );
  expect(
    deepEqualNode(
      await normalizeSource(
        printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
      normalized,
    ),
  ).toBe(true);
});

test("a synchronous inline use-server arrow admits on the same carrier", async () => {
  const normalized = await normalizeSource(
    `const wrap = (value: unknown) => value;
const load = wrap((id) => {
  "use server";
  return id;
});
`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(descendants(normalized).find(isInlineSourceServerFunction)?.atoms).toEqual([]);
  expect(printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "wrap((id) => {",
  );
});

test("a nested wrapper keeps its scope and a directive function in any argument slot", async () => {
  const source = `function App(props: {}) {
  const decorate = (label: string, value: unknown) => value;
  const load = decorate("late", async (id: string): Promise<string> => {
    "use server";
    return "task:" + id;
  });
  return <button>{String(load)}</button>;
}
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });

  expect(descendants(normalized).filter(isInlineSourceServerFunction)).toHaveLength(1);
  expect(inlineServerFunctionSitesOf(normalized, MAIN_PATH)).toEqual([
    expect.objectContaining({
      declarationId: descendants(normalized).find(isInlineSourceServerFunction)!.id,
      nodePath: expect.any(Array),
      subject: expect.objectContaining({ slot: "directive-function" }),
    }),
  ]);
  expect(printed).toContain(
    'const load = decorate("late", async (id: string): Promise<string> => {',
  );
  expect(printed).toContain('"use server";');
  expect(
    deepEqualNode(
      await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      normalized,
    ),
  ).toBe(true);
});

test("an ordinary callback stays an ordinary callback and creates no server site", async () => {
  const source = `const decorate = (value: unknown) => value;
const local = decorate(async (id: string): Promise<string> => "local:" + id);
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

  expect(descendants(normalized).filter(isInlineSourceServerFunction)).toEqual([]);
  expect(inlineServerFunctionSitesOf(normalized, MAIN_PATH)).toEqual([]);
  expect(printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    'decorate(async (id: string): Promise<string> => "local:" + id)',
  );
});

test("an anonymous function expression uses the same directive site path", async () => {
  const source = `const wrap = (value: unknown) => value;
const load = wrap(async function (id: string): Promise<string> {
  "use server";
  return "task:" + id;
});
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

  expect(descendants(normalized).filter(isInlineSourceServerFunction)).toHaveLength(1);
  expect(inlineServerFunctionSitesOf(normalized, MAIN_PATH)).toHaveLength(1);
  expect(
    deepEqualNode(
      await normalizeSource(
        printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
      normalized,
    ),
  ).toBe(true);
});

test("a marked anonymous function in an object property is one server site", async () => {
  const source = `const handlers = {
  load: async (id: string): Promise<string> => {
    "use server";
    return "task:" + id;
  },
};
`;

  const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

  expect(descendants(normalized).filter(isInlineSourceServerFunction)).toHaveLength(1);
  expect(inlineServerFunctionSitesOf(normalized, MAIN_PATH)).toEqual([
    expect.objectContaining({
      nodePath: expect.any(Array),
      subject: expect.objectContaining({ slot: "directive-function" }),
    }),
  ]);
  expect(printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "load: async (id: string): Promise<string> => {",
  );
  expect(
    deepEqualNode(
      await normalizeSource(
        printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
      normalized,
    ),
  ).toBe(true);
});

test.each([
  [
    "array element function expression",
    `const handlers = [async function (id: string): Promise<string> {
  "use server";
  return "array:" + id;
}];
`,
  ],
  [
    "conditional arm arrow",
    `const handler = true
  ? async (id: string): Promise<string> => {
      "use server";
      return "conditional:" + id;
    }
  : null;
`,
  ],
  [
    "assignment right-hand function expression",
    `let handler: unknown;
handler = async function (id: string): Promise<string> {
  "use server";
  return "assignment:" + id;
};
`,
  ],
  [
    "immediately-called arrow",
    `const result = (async (id: string): Promise<string> => {
  "use server";
  return "callee:" + id;
})("now");
`,
  ],
])(
  "a marked anonymous function in an %s uses the same server-site path",
  async (_label, source) => {
    const normalized = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

    expect(descendants(normalized).filter(isInlineSourceServerFunction)).toHaveLength(1);
    expect(inlineServerFunctionSitesOf(normalized, MAIN_PATH)).toHaveLength(1);
    expect(
      deepEqualNode(
        await normalizeSource(
          printModule(normalized, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
        normalized,
      ),
    ).toBe(true);
  },
);

test("a directive site's subject is its owner and binding name or unbound ordinal, not its path", async () => {
  const move = `const move = async (id: string): Promise<string> => {
  "use server";
  return id;
};
export function App() {
  const save = async (id: string): Promise<string> => {
    "use server";
    return id;
  };
  const drop = async (id: string): Promise<string> => {
    "use server";
    return id;
  };
  const all = [save, drop, async (): Promise<number> => {
    "use server";
    return 1;
  }];
  return <button>{String(all)}</button>;
}
`;
  const owners = async (source: string) =>
    inlineServerFunctionSitesOf(
      await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      MAIN_PATH,
    ).map((site) => site.subject.ownerName);

  const base = await owners(move);
  // The const arrow itself is the owner's initializer; a local binding's initializer is keyed by
  // its name, any other site by its ordinal among the owner's unbound sites.
  expect(base).toEqual(["move", "App/save", "App/drop", "App#0"]);
  expect(await owners(`import { x } from "./x";\nconst unrelated = 1;\n${move}`)).toEqual(base);
  // An unrelated element and statement above the sites inside the owner keep every subject.
  expect(
    await owners(
      move
        .replace(
          "export function App() {\n",
          "export function App() {\n  const label = <p>hi</p>;\n",
        )
        .replace("return <button>", "return <><div>{label}</div><button>")
        .replace("</button>;", "</button></>;"),
    ),
  ).toEqual(base);
  expect((await owners(move.replace("const move", "const moved")))[0]).toBe("moved");
  // Renaming a binding renames its site; the other sites keep theirs.
  expect(await owners(move.replace("const save", "const persist"))).toEqual([
    "move",
    "App/persist",
    "App/drop",
    "App#0",
  ]);
  // Another unbound site before an unbound one shifts its ordinal (accepted): the inserted site is
  // `App#0`, the former `App#0` becomes `App#1`.
  expect(
    await owners(
      move.replace(
        "const all = [",
        'void (async () => { "use server"; return 0; });\n  const all = [',
      ),
    ),
  ).toEqual(["move", "App/save", "App/drop", "App#0", "App#1"]);
  // An unnamed owner is its kind and statement index; the same rule applies inside it.
  expect(await owners(`void (async () => {\n  "use server";\n  return 1;\n});\n`)).toEqual([
    "ExprStmt@0#0",
  ]);
});

test("same-named bindings in one owner get distinct subjects by their ordinal", async () => {
  const source = `export function App(props: { a: boolean }) {
  if (props.a) {
    const save = async (): Promise<number> => {
      "use server";
      return 1;
    };
    void save;
  }
  {
    const save = async (): Promise<number> => {
      "use server";
      return 2;
    };
    void save;
  }
  return <div />;
}
`;
  const owners = async (text: string) =>
    inlineServerFunctionSitesOf(
      await normalizeSource(text, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      MAIN_PATH,
    ).map((site) => site.subject.ownerName);

  expect(await owners(source)).toEqual(["App/save", "App/save#1"]);
  // Stable under an unrelated edit before both.
  expect(
    await owners(source.replace("  if (props.a) {", "  const n = 1;\n  void n;\n  if (props.a) {")),
  ).toEqual(["App/save", "App/save#1"]);
});
