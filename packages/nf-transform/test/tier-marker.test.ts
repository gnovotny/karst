/**
 * Tier is DECLARED, not derived. `"use server"` carries the marker; unmarked
 * is client. The marker moves the content id. The marker may be carried by
 * the module or by the declaration, and the two normalize identically.
 *
 * Every named `"use server"` function is one async server-marked `FuncDecl`.
 * Type annotations do not select its representation or executor.
 */
import { describe, expect, test } from "vitest";
import {
  decode,
  deepEqualNode,
  encode,
  moduleFunctionsByTier,
  validateNode,
  type NormNode,
} from "@karst/nf-core";

import { normalizeProjectModules, normalizeSource } from "./solid-source";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Every node of `kind` in the tree, in document order. */
const nodesOfKind = (root: NormNode, kind: string): NormNode[] => {
  const out: NormNode[] = [];
  const walk = (n: NormNode): void => {
    if (n.kind === kind) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
};

const refusalOf = async (src: string): Promise<NormalizeError> => {
  try {
    await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
  } catch (e) {
    if (e instanceof NormalizeError) return e;
    throw e;
  }
  throw new Error("expected a refusal, got an admit");
};

/** The canonical named server-function shape, without optional annotations. */
const MARKED_FUNCTION = [
  "async function notify(id: string) {",
  '  "use server";',
  "  return id;",
  "}",
].join("\n");

const MARKED_ARROW = [
  "const notify = async (id: string) => {",
  '  "use server";',
  "  return id;",
  "};",
].join("\n");

const UNMARKED_FUNCTION = ["async function notify(id: string) {", "  return id;", "}"].join("\n");

describe("tier-marker — one named server-function representation", () => {
  test("a marked async function admits as a FuncDecl carrying server and async atoms", async () => {
    const g = await normalizeSource(MARKED_FUNCTION, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decls = nodesOfKind(g, "FuncDecl");
    expect(decls).toHaveLength(1);
    expect(decls[0]!.atoms).toEqual(["notify", "server", "async"]);
  });

  test("the directive leaves the body — it is the declaration's tier, not a statement", async () => {
    const g = await normalizeSource(MARKED_FUNCTION, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = nodesOfKind(g, "FuncDecl")[0]!;
    expect(decl.children.map((c) => c.kind)).toEqual([
      "ParamList",
      "Missing",
      "Block",
      "Missing",
      "Missing",
    ]);
    const body = decl.children[2]!;
    // One statement — the `return`. A carried directive would make it two, and
    // would run on the client tier as an ordinary expression statement.
    expect(body.children.map((c) => c.kind)).toEqual(["Return"]);
  });

  test("an unmarked module-scope function is unchanged — one atom, no marker", async () => {
    const g = await normalizeSource(UNMARKED_FUNCTION, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decls = nodesOfKind(g, "FuncDecl");
    expect(decls).toHaveLength(1);
    expect(decls[0]!.atoms).toEqual(["notify", "async"]);
  });
});

describe("tier-marker — the marker rides identity", () => {
  test("marked and unmarked bodies that are otherwise identical have DIFFERENT ids", async () => {
    const marked = await normalizeSource(MARKED_FUNCTION, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const unmarked = await normalizeSource(UNMARKED_FUNCTION, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    // Population before verdict: both must actually hold the declaration, or
    // this row would pass on two empty modules.
    expect(nodesOfKind(marked, "FuncDecl")).toHaveLength(1);
    expect(nodesOfKind(unmarked, "FuncDecl")).toHaveLength(1);
    expect(marked.id).not.toBe(unmarked.id);
    expect(deepEqualNode(marked, unmarked)).toBe(false);
  });

  test("a top-level server arrow stays an arrow: an inline server function its const binds", async () => {
    const fromArrow = await normalizeSource(
      MARKED_ARROW.replace("(id: string) =>", "(id: string): Promise<string> =>"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(fromArrow, "FuncDecl")).toHaveLength(0);
    const inline = nodesOfKind(fromArrow, "InlineServerFunction");
    expect(inline).toHaveLength(1);
    expect(inline[0]!.atoms).toEqual(["async"]);
    const printed = printModule(fromArrow, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("const notify = async (id: string): Promise<string> => {");
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        fromArrow,
      ),
    ).toBe(true);
  });

  test("print emits the directive back, and parse(print(g)) ≅ g", async () => {
    const g = await normalizeSource(MARKED_FUNCTION, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain("async function notify(id: string)");
    expect(printed).toContain('"use server";');
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(reparsed.id).toBe(g.id);
  });

  test("an exported marked function round-trips with both its export and its tier", async () => {
    const g = await normalizeSource(`export ${MARKED_FUNCTION}`, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = nodesOfKind(g, "FuncDecl")[0]!;
    expect(decl.atoms).toEqual(["notify", "server", "async"]);
    expect(decl.exported).toBe(true);
    const reparsed = await normalizeSource(
      printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.id).toBe(g.id);
  });
});

describe("tier-marker — the wire cannot express a tier the source cannot", () => {
  test("an NF carrying the marker is authored-equivalent — encode/decode and print/re-lower agree", async () => {
    // Adjudicated rather than filed. A review raised "a hand-forged NF marker is
    // admitted" as record forgery; it is not a debt, and this row is why.
    // `admitWireProject`'s law is a project FIXPOINT — print every file, re-lower
    // the whole set through the honest `normalizeProject`, require per-file
    // content-id equality — so an NF is admitted exactly when it is what some
    // authored source lowers to. Forging the marker is therefore the same act as
    // writing `"use server"`, which at this trust class is not an attack, it is
    // authoring. The property is asserted so it cannot silently stop holding.
    const authored = await normalizeSource(MARKED_FUNCTION, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const overWire = decode(encode(authored));
    expect(overWire.id).toBe(authored.id);
    const decl = nodesOfKind(overWire, "FuncDecl")[0]!;
    expect(decl.atoms).toEqual(["notify", "server", "async"]);
    const reLowered = await normalizeSource(
      printModule(overWire, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reLowered.id).toBe(authored.id);
  });

  test("the module directive atom rides the wire, and a server-export without it refuses", async () => {
    const authored = await normalizeSource(
      '"use server";\nexport const fmt = (n: number) => n;\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const overWire = decode(encode(authored));
    expect(overWire.atoms).toEqual(["server-module"]);
    expect(overWire.id).toBe(authored.id);
    const wire = encode(authored);
    const rootIndex = wire.root;
    const stripped = {
      ...wire,
      nodes: wire.nodes.map((node, i) =>
        i === rootIndex ? [node[0], [], node[2], node[3]] : node,
      ),
    };
    expect(() => decode(stripped as never)).toThrowError(
      /KST_MALFORMED_WIRE_INPUT: a server-module export marker requires the Module server-module directive atom/,
    );
  });
});

describe("tier-marker — annotations do not select representation", () => {
  const TYPED = [
    "export async function moveTask(id: string): Promise<string> {",
    '  "use server";',
    "  return id;",
    "}",
  ].join("\n");

  test("typed and untyped named server functions both lower to the same FuncDecl shape", async () => {
    const g = await normalizeSource(TYPED, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(nodesOfKind(g, "InlineServerCallableDecl")).toHaveLength(0);
    expect(nodesOfKind(g, "FuncDecl")[0]!.atoms).toEqual(["moveTask", "server", "async"]);
  });

  test("an async marked function without a Promise annotation keeps the server FuncDecl representation", async () => {
    // Type annotations do not select representation or execution. Source
    // `async` remains represented because it controls JavaScript suspension.
    const g = await normalizeSource(
      ["async function moveTask(id: string) {", '  "use server";', "  return id;", "}"].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "InlineServerCallableDecl")).toHaveLength(0);
    const decl = nodesOfKind(g, "FuncDecl")[0]!;
    expect(decl.atoms).toEqual(["moveTask", "server", "async"]);
  });

  test("a result annotation does not classify the server declaration", async () => {
    const g = await normalizeSource(
      ["async function moveTask(id: string): number {", '  "use server";', "  return 1;", "}"].join(
        "\n",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(g, "FuncDecl")[0]!.atoms).toEqual(["moveTask", "server", "async"]);
  });

  test("sync and async are both server callables without changing their node kind", async () => {
    const sync = await normalizeSource(
      ["function moveTask(id: string): string {", '  "use server";', "  return id;", "}"].join(
        "\n",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const inline = await normalizeSource(
      [
        "const wrapped = use((id: string): string => {",
        '  "use server";',
        "  return id;",
        "});",
      ].join("\n"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(sync, "FuncDecl")[0]!.atoms).toEqual(["moveTask", "server"]);
    expect(nodesOfKind(inline, "InlineServerFunction")[0]!.atoms).toEqual([]);
  });
});

describe("tier-marker — module-level use server", () => {
  test("a module directive and a function directive are different placements", async () => {
    const moduleScoped = await normalizeSource(
      '"use server";\nexport async function saveTodo(t: string) {\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const fnScoped = await normalizeSource(
      'export async function saveTodo(t: string) {\n  "use server";\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(moduleScoped.atoms).toEqual(["server-module"]);
    expect(fnScoped.atoms).toEqual([]);
    // The declarations are the same server function; only the module's placement atom differs.
    expect(deepEqualNode(moduleScoped.children[0]!, fnScoped.children[0]!)).toBe(true);
    expect(moduleScoped.id).not.toBe(fnScoped.id);
  });

  test("a module directive plus a function directive on the same export is the same NF", async () => {
    const both = await normalizeSource(
      '"use server";\nexport async function saveTodo(t: string) {\n  "use server";\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const moduleOnly = await normalizeSource(
      '"use server";\nexport async function saveTodo(t: string) {\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(both, moduleOnly)).toBe(true);
    expect(both.id).toBe(moduleOnly.id);
  });

  test.each([
    ['"use server";\nexport async function saveTodo(t: string) {\n  return t;\n}\n'],
    [
      '"use server";\nexport async function a(t: string) {\n  return t;\n}\nexport function b(n: number) {\n  return n;\n}\n',
    ],
    ['export async function saveTodo(t: string) {\n  "use server";\n  return t;\n}\n'],
    // An unexported function keeps its own directive inside a server module.
    [
      '"use server";\nasync function own(t: string) {\n  "use server";\n  return t;\n}\nexport async function a(t: string) {\n  return own(t);\n}\n',
    ],
  ])("each directive placement prints back unchanged: %s", async (source) => {
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(source);
    const again = await normalizeSource(
      printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(again, module)).toBe(true);
    expect(again.id).toBe(module.id);
  });

  test("every EXPORTED module-scope function is marked, and an unexported one is NOT", async () => {
    const m = await normalizeSource(
      '"use server";\nexport async function a(t: string) {\n  return t;\n}\nfunction fmt(n: number) {\n  return String(n);\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(moduleFunctionsByTier(m).server.map((n) => n.atoms[0])).toEqual(["a"]);
    expect(moduleFunctionsByTier(m).client.map((n) => n.atoms[0])).toEqual(["fmt"]);
  });

  test("the directive must be the FIRST statement — a later one still refuses", async () => {
    const e = await refusalOf('const x = 1;\n"use server";\nfunction a(t: string) { return t; }\n');
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(e.message).toMatch(/first/);
    expect(e.message).toMatch(/module "use server" directive must be the first statement/);
  });

  test("a directive prologue may precede imports", async () => {
    const m = await normalizeSource(
      '"use server";\nimport { helper } from "./util";\nexport async function a(t: string) {\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(moduleFunctionsByTier(m).server.map((n) => n.atoms[0])).toEqual(["a"]);
  });

  test("an import before the directive refuses as not-first", async () => {
    const e = await refusalOf(
      'import { helper } from "./util";\n"use server";\nexport function a(t: string) {\n  return t;\n}\n',
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(e.message).toMatch(/first/);
    expect(e.message).toMatch(/module "use server" directive must be the first statement/);
  });

  test("a component in a server module refuses — a component is a client root", async () => {
    const e = await refusalOf(
      '"use server";\nexport async function Row(props: {}) {\n  return <Stack />;\n}\n',
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(e.message).toMatch(/component definition is client/);
  });

  test("ordinary createSignal in a server module is a variable, not a client declaration head", async () => {
    await expect(
      normalizeSource(
        '"use server";\nimport { createSignal } from "solid-js";\nconst [c, setC] = createSignal(0);\n',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("a tier-neutral const is still admitted in a server module", async () => {
    await expect(
      normalizeSource('"use server";\nconst LIMIT = 10;\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("functionTier reads the same atom for a module-marked export", async () => {
    const moduleScoped = await normalizeSource(
      '"use server";\nexport async function saveTodo(t: string) {\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const fnScoped = await normalizeSource(
      'export async function saveTodo(t: string) {\n  "use server";\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(moduleFunctionsByTier(moduleScoped).server[0]!.atoms).toEqual([
      "saveTodo",
      "server",
      "async",
    ]);
    expect(moduleFunctionsByTier(fnScoped).server[0]!.atoms).toEqual([
      "saveTodo",
      "server",
      "async",
    ]);
  });
});

/**
 * `functionIsNamedExport` and `functionExportFlags` answer different
 * spellings. These cases pin the current answers so the two cannot drift
 * silently.
 */
describe("tier-marker — export predicates (functionExportFlags vs functionIsNamedExport)", () => {
  test("export function admits as a named export", async () => {
    const m = await normalizeSource("export function a(t: string) {\n  return t;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(moduleFunctionsByTier(m).client.map((n) => n.atoms[0])).toEqual(["a"]);
    expect(nodesOfKind(m, "FuncDecl")[0]!.exported).toBe(true);
  });

  test("export async function without a directive admits as a client async FuncDecl", async () => {
    const m = await normalizeSource(
      "export async function a(t: string): Promise<string> {\n  return t;\n}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decl = nodesOfKind(m, "FuncDecl")[0]!;
    expect(decl.atoms).toEqual(["a", "async"]);
    expect(decl.exported).toBe(true);
    expect(moduleFunctionsByTier(m).client.map((n) => n.atoms[0])).toEqual(["a"]);
  });

  test("export async function in a directive module is marked", async () => {
    const m = await normalizeSource(
      '"use server";\nexport async function a(t: string): Promise<string> {\n  return t;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(m, "InlineServerCallableDecl")).toHaveLength(0);
    expect(moduleFunctionsByTier(m).server[0]!.atoms).toEqual(["a", "server", "async"]);
  });

  test("export default function carries default identity", async () => {
    const m = await normalizeSource("export default function a(t: string) {\n  return t;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decl = nodesOfKind(m, "FuncDecl")[0]!;
    expect(decl.defaultExport).toBe(true);
    expect(decl.exported).toBeUndefined();
  });

  test("export const retains an evaluated server-export binding in a directive module", async () => {
    const m = await normalizeSource('"use server";\nexport const fmt = (n: number) => n;\n', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const decls = nodesOfKind(m, "VarDecl");
    expect(decls).toHaveLength(1);
    expect(decls[0]!.atoms).toEqual(["const", "server-export"]);
    expect(decls[0]!.children[2]?.kind).toBe("Arrow");
    expect(decls[0]!.exported).toBe(true);
    expect(moduleFunctionsByTier(m).client).toHaveLength(0);
    expect(moduleFunctionsByTier(m).server).toHaveLength(0);
    expect(nodesOfKind(m, "InlineServerCallableDecl")).toHaveLength(0);
  });

  test("a server-export binding prints its module directive and round-trips", async () => {
    for (const source of [
      '"use server";\nexport const fmt = (n: number) => n;\n',
      '"use server";\nexport const load = async function (id: string): Promise<string> { return id; };\n',
    ]) {
      const m = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(m, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed.startsWith('"use server";\n'), printed).toBe(true);
      const again = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(deepEqualNode(again, m), printed).toBe(true);
      expect(again.id).toBe(m.id);
    }
  });

  test("the project printer puts the directive ahead of the imports", async () => {
    const source = [
      '"use server";',
      'import { helper } from "./helper";',
      "const LIMIT = 3;",
      "export const fmt = (n: number) => helper(n) + LIMIT;",
      "export async function save(id: string): Promise<string> { return id; }",
    ].join("\n");
    const helper = { path: "app/helper.ts", source: "export const helper = (n: number) => n;\n" };
    const normalize = (text: string) =>
      normalizeProjectModules([helper, { path: "app/server.ts", source: text }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
    const project = await normalize(source);
    const printed = printProject(project).find((file) => file.path === "app/server.ts")!.text;
    expect(printed.startsWith('"use server";\nimport { helper } from "./helper";\n'), printed).toBe(
      true,
    );
    const again = await normalize(printed);
    const server = (p: typeof project) => p.files.find((file) => file.path === "app/server.ts")!.nf;
    expect(deepEqualNode(server(again), server(project)), printed).toBe(true);
  });

  test("a function-only server module prints its module directive and no function directive", async () => {
    const m = await normalizeSource(
      '"use server";\nexport async function save(id: string) { return id; }\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const printed = printModule(m, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.startsWith('"use server";\n'), printed).toBe(true);
    expect(printed.match(/"use server"/g), printed).toHaveLength(1);
  });

  test("a module without the directive prints no module directive", async () => {
    const m = await normalizeSource(
      'export async function save(id: string) {\n  "use server";\n  return id;\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      printModule(m, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }).startsWith('"use server"'),
    ).toBe(false);
  });

  test("unexported function admits unmarked", async () => {
    const m = await normalizeSource("function a(t: string) {\n  return t;\n}\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(moduleFunctionsByTier(m).client.map((n) => n.atoms[0])).toEqual(["a"]);
    expect(nodesOfKind(m, "FuncDecl")[0]!.exported).toBeUndefined();
  });

  test("unexported async function admits as an unmarked client FuncDecl", async () => {
    const m = await normalizeSource(
      "async function a(t: string): Promise<string> {\n  return t;\n}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const decl = nodesOfKind(m, "FuncDecl")[0]!;
    expect(decl.atoms).toEqual(["a", "async"]);
    expect(decl.exported).toBeUndefined();
    expect(moduleFunctionsByTier(m).client.map((n) => n.atoms[0])).toEqual(["a"]);
  });

  test("a directive module keeps an unexported async helper unmarked through roundtrip", async () => {
    const m = await normalizeSource(
      '"use server";\nasync function a(t: string): Promise<string> {\n  return t;\n}\n' +
        "export async function save(t: string): Promise<string> {\n  return a(t);\n}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const tiers = moduleFunctionsByTier(m);
    expect(tiers.client.map((n) => n.atoms[0])).toEqual(["a"]);
    expect(tiers.client[0]!.atoms).toEqual(["a", "async"]);
    expect(tiers.client[0]!.exported).toBeUndefined();
    expect(tiers.server.map((n) => n.atoms[0])).toEqual(["save"]);
    expect(tiers.server[0]!.atoms).toEqual(["save", "server", "async"]);
    expect(tiers.server[0]!.exported).toBe(true);
    const reparsed = await normalizeSource(
      printModule(m, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deepEqualNode(reparsed, m)).toBe(true);
    expect(reparsed.id).toBe(m.id);
  });
});

describe("tier-marker — the marker's placement is closed", () => {
  test("the directive must be the first statement", async () => {
    const e = await refusalOf(
      ["async function notify(id: string) {", "  return id;", '  "use server";', "}"].join("\n"),
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(e.message).toMatch(/first/);
  });

  test("a marked function inside a component body refuses — a component is client", async () => {
    const e = await refusalOf(
      [
        "export function Row(props: {}) {",
        "  async function save() {",
        '    "use server";',
        "  }",
        "  return <Stack />;",
        "}",
      ].join("\n"),
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
  });

  test("a TEMPLATE-literal `use server` refuses — a near-miss marker must not do nothing", async () => {
    // TypeScript's directive prologue is string literals only, so a backtick
    // spelling is an ordinary expression statement: it would lower as CLIENT and
    // the author's declaration would be silently ignored while looking right.
    const e = await refusalOf(
      ["async function notify(id: string) {", "  `use server`;", "  return id;", "}"].join("\n"),
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(e.message).toMatch(/string literal/);
  });

  test.each([
    "export const f = () => { `use server`; return 1; };",
    "export const f = async () => { `use server`; return 1; };",
    "export const Row = () => { `use server`; return <Stack />; };",
  ])(
    "a TEMPLATE-literal `use server` in a const arrow refuses instead of printing a marker: %s",
    async (source) => {
      const e = await refusalOf(source);
      expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
      expect(e.message).toMatch(/template literal declares nothing/);
    },
  );

  test("a marked COMPONENT refuses — the tier marker cannot be worn by a view", async () => {
    const e = await refusalOf(
      [
        "export async function Row(props: {}) {",
        '  "use server";',
        "  return <Stack />;",
        "}",
      ].join("\n"),
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
  });

  test("a server-callable generator still refuses KST_SERVER_FUNCTION_INVALID — the two markers never co-occur", async () => {
    const e = await refusalOf(
      ["function* save() {", '  "use server";', "  yield 1;", "}"].join("\n"),
    );
    expect(e.code).toBe("KST_SERVER_FUNCTION_INVALID");
  });
});

test.each([
  'export function f() { ("use server"); return 1; }',
  'export function f() { (("use server")); return 1; }',
  "export function f() { (`use server`); return 1; }",
  "export const f = () => { (`use server`); return 1; };",
  'export const f = () => { ("use server"); return 1; };',
  'export const f: () => number = () => { ("use server"); return 1; };',
  'export const f = function () { ("use server"); return 1; };',
  'export const f = { m() { ("use server"); return 1; } };',
  'export function App() { ("use server"); return <main />; }',
])("parenthesized callable markers cannot change authority after print: %s", async (source) => {
  const error = await refusalOf(source);
  expect(error.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  expect(error.message).toContain("parenthesized");
});

test.each([
  'export function f() { (("use strict")); return 1; }',
  'export function f() { ("use client"); return 1; }',
  'export function f() { Math.random(); ("use client"); }',
  'export function f() { "x"; ("use strict"); return 1; }',
  'export const f = () => { Math.random(); "use esm"; return 1; };',
  "export const f = () => { `use strict`; return 1; };",
])("callable strings other than the server marker round trip: %s", async (source) => {
  const original = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    (
      await normalizeSource(printModule(original, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      })
    ).id,
  ).toBe(original.id);
});

test.each([
  'export function f(a = 1) { ("use strict"); return a; }',
  'export function f(a = 1) { "use strict"; return a; }',
  "export function f(a = 1) { `use strict`; return a; }",
  'export const f = (a = 1) => { ("use strict"); return a; };',
  'export function f({ a }: { a: number }) { ("use strict"); return a; }',
  'export const f = function (...a: number[]) { ("use strict"); return a; };',
  'export function App({ label }: { label: string }) { ("use strict"); return <main>{label}</main>; }',
])('a first-position "use strict" refuses after non-simple parameters: %s', async (source) => {
  // Print writes it as a directive, a SyntaxError after such a parameter list.
  const error = await refusalOf(source);
  expect(error.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  expect(error.message).toContain('"use strict" cannot be the first statement');
});

test.each([
  'export function f(a: number) { ("use strict"); return a; }',
  'export function f(a = 1) { Math.random(); ("use strict"); return a; }',
  'export function f(a = 1) { const g = () => { "use strict"; return 1; }; return a + g(); }',
])(
  '"use strict" with simple parameters or after the first statement still round trips: %s',
  async (source) => {
    const original = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(
      (
        await normalizeSource(
          printModule(original, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        )
      ).id,
    ).toBe(original.id);
  },
);

test("parenthesized strings in a nested control-flow block retain ordinary expression semantics", async () => {
  const original = await normalizeSource(
    'export function f() { if (true) { ("use server"); } return 1; }',
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(
    (
      await normalizeSource(printModule(original, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      })
    ).id,
  ).toBe(original.id);
});

describe("tier-marker — a GET(...) definition is a named server function", () => {
  const GET_IMPORT = 'import { GET } from "@solidjs/web/server-functions";\n';
  const normalized = (source: string) =>
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const print = (module: NormNode) =>
    printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const onlyFunction = (module: NormNode): NormNode => {
    const decls = nodesOfKind(module, "FuncDecl");
    expect(decls).toHaveLength(1);
    return decls[0]!;
  };

  test.each([
    {
      label: "an exported arrow",
      source: `${GET_IMPORT}export const listTasks = GET(async (id: string): Promise<string> => {\n  "use server";\n  return id;\n});\n`,
      atoms: ["listTasks", "server", "async", "get-arrow"],
      exported: true,
      printed: "export const listTasks = GET(async (id: string): Promise<string> => {",
    },
    {
      label: "the named function form, whose body reads its own name",
      source: `${GET_IMPORT}export const countDown = GET(async function countDown(n: number): Promise<number> {\n  "use server";\n  return n > 0 ? countDown(n - 1) : 0;\n});\n`,
      atoms: ["countDown", "server", "async", "get-function"],
      exported: true,
      printed:
        "export const countDown = GET(async function countDown(n: number): Promise<number> {",
    },
    {
      label: "an anonymous function, printed named",
      source: `${GET_IMPORT}export const listTasks = GET(async function (id: string) {\n  "use server";\n  return id;\n});\n`,
      atoms: ["listTasks", "server", "async", "get-function"],
      exported: true,
      printed: "export const listTasks = GET(async function listTasks(id: string) {",
    },
    {
      label: "a renamed GET import",
      source: `import { GET as G } from "@solidjs/web/server-functions";\nexport const listTasks = G(async () => {\n  "use server";\n  return 1;\n});\n`,
      atoms: ["listTasks", "server", "async", "get-arrow"],
      exported: true,
      printed: "export const listTasks = G(async () => {",
    },
    {
      label: "a namespace GET",
      source: `import * as S from "@solidjs/web/server-functions";\nexport const listTasks = S.GET(async () => {\n  "use server";\n  return 1;\n});\n`,
      atoms: ["listTasks", "server", "async", "get-arrow"],
      exported: true,
      printed: "export const listTasks = S.GET(async () => {",
    },
    {
      label: "a non-exported const",
      source: `${GET_IMPORT}const listTasks = GET(async () => {\n  "use server";\n  return 1;\n});\nexport const alias = listTasks;\n`,
      atoms: ["listTasks", "server", "async", "get-arrow"],
      exported: undefined,
      printed: "\nconst listTasks = GET(async () => {",
    },
    {
      label: "a later export list",
      source: `${GET_IMPORT}const listTasks = GET(async () => {\n  "use server";\n  return 1;\n});\nexport { listTasks };\n`,
      atoms: ["listTasks", "server", "async", "get-arrow"],
      exported: true,
      printed: "export const listTasks = GET(async () => {",
    },
    {
      label: "optional and rest parameters",
      source: `${GET_IMPORT}export const search = GET(async (term: string, limit?: number, ...tags: string[]) => {\n  "use server";\n  return [term, limit, tags];\n});\n`,
      atoms: ["search", "server", "async", "get-arrow"],
      exported: true,
      printed:
        "export const search = GET(async (term: string, limit?: number, ...tags: string[]) => {",
    },
    {
      label: "a non-async arrow",
      source: `${GET_IMPORT}export const one = GET(() => {\n  "use server";\n  return 1;\n});\n`,
      atoms: ["one", "server", "get-arrow"],
      exported: true,
      printed: "export const one = GET(() => {",
    },
  ])("$label", async ({ source, atoms, exported, printed }) => {
    const module = await normalized(source);
    expect(nodesOfKind(module, "InlineServerFunction")).toHaveLength(0);
    const decl = onlyFunction(module);
    expect(decl.atoms).toEqual(atoms);
    expect(decl.exported).toBe(exported);
    const text = print(module);
    expect(text).toContain(printed);
    // The GET import is the printed callee's binding: it stays a value import.
    expect(text).not.toContain("import type");
    expect(text).not.toContain("type GET");
    const reparsed = await normalized(text);
    expect(deepEqualNode(reparsed, module)).toBe(true);
    expect(reparsed.id).toBe(module.id);
    expect(decode(encode(module)).id).toBe(module.id);
  });

  test("the definition's function is the one a named server function declaration lowers to", async () => {
    const viaGet = onlyFunction(
      await normalized(
        `${GET_IMPORT}export const f = GET(async (a: string, b?: number): Promise<string> => {\n  "use server";\n  return a + String(b);\n});\n`,
      ),
    );
    const declared = onlyFunction(
      await normalized(
        'export async function f(a: string, b?: number): Promise<string> {\n  "use server";\n  return a + String(b);\n}\n',
      ),
    );
    expect(viaGet.atoms).toEqual([...declared.atoms, "get-arrow"]);
    expect(viaGet.children.map((child) => child.id)).toEqual(
      declared.children.map((child) => child.id),
    );
  });

  test.each([
    {
      label: "a declaration annotation",
      source: `${GET_IMPORT}export const f: () => Promise<number> = GET(async () => {\n  "use server";\n  return 1;\n});\n`,
      detail: "takes no declaration annotation",
    },
    {
      label: "a generator",
      source: `${GET_IMPORT}export const f = GET(async function* f() {\n  "use server";\n  yield 1;\n});\n`,
      detail: "generator server functions are not admitted",
    },
    {
      label: "a function name other than the const's",
      source: `${GET_IMPORT}export const a = GET(async function b() {\n  "use server";\n  return 1;\n});\n`,
      detail: "name the function `a`, or use an arrow",
    },
    {
      label: "a default parameter",
      source: `${GET_IMPORT}export const f = GET(async (a = 1) => {\n  "use server";\n  return a;\n});\n`,
      detail: "server parameters must be named parameters",
    },
    {
      // Split into its own statement, the declarator would print as a definition the original
      // never lowered to, so normalize -> print -> normalize would change the module's identity.
      label: "a declarator of a multi-declarator const",
      source: `${GET_IMPORT}export const n = 1, f = GET(async () => {\n  "use server";\n  return 1;\n});\n`,
      detail: "declare `f` in its own `const` statement",
    },
    {
      label: "a first declarator of a multi-declarator const",
      source: `${GET_IMPORT}const f = GET(async () => {\n  "use server";\n  return 1;\n}), n = 1;\n`,
      detail: "declare `f` in its own `const` statement",
    },
  ])("refuses $label", async ({ source, detail }) => {
    const error = await refusalOf(source);
    expect(error.code).toBe("KST_SERVER_FUNCTION_INVALID");
    expect(error.message).toContain(detail);
  });

  test("under a module use server directive GET(...) is no definition and refuses", async () => {
    const source = `"use server";\n${GET_IMPORT}export const f = GET(async () => {\n  "use server";\n  return 1;\n});\n`;
    // The export stays the module's evaluated server export, which classification refuses.
    const module = await normalized(source);
    expect(nodesOfKind(module, "FuncDecl")).toHaveLength(0);
    const [declaration] = nodesOfKind(module, "VarDecl");
    expect(declaration!.atoms).toEqual(["const", "server-export"]);
    await expect(
      normalizeProjectModules([{ path: "app/server.ts", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_FUNCTION_INVALID",
      message: expect.stringContaining('GET(...) cannot wrap a "use server" module export'),
    });
  });

  test("comments around the definition print back, and the definition round-trips", async () => {
    const source =
      `${GET_IMPORT}// leading\n/** doc */\nexport const listTasks = GET(async (id: string /* id */) => {\n` +
      '  "use server";\n  // body\n  return id; // trailing\n}); // after\n';
    const project = await normalizeProjectModules([{ path: "app/data.ts", source }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    const printed = printProject(project)[0]!.text;
    for (const comment of [
      "// leading",
      "/** doc */",
      "/* id */",
      "// body",
      "// trailing",
      "// after",
    ])
      expect(printed).toContain(comment);
    const again = await normalizeProjectModules([{ path: "app/data.ts", source: printed }], {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    });
    expect(again.files[0]!.nf.id).toBe(project.files[0]!.nf.id);
  });

  // The definition prints its head from atoms, so a comment attached inside the head has no
  // place to print and the printer refuses rather than drop it.
  test.each([
    ["between export and const", "export /* c */ const f = GET(async () => {"],
    ["between the name and =", "export const f /* c */ = GET(async () => {"],
    ["before the function", "export const f = GET(/* c */ async () => {"],
    ["after GET(", "export const f = GET( // c\n  async () => {"],
  ])(
    "a comment %s in the definition head refuses KST_COMMENT_PLACEMENT_UNSUPPORTED at print",
    async (_label, head) => {
      const source = `${GET_IMPORT}${head}\n  "use server";\n  return 1;\n});\n`;
      const project = await normalizeProjectModules([{ path: "app/data.ts", source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
      });
      expect(() => printProject(project)).toThrowError(
        expect.objectContaining({ code: "KST_COMMENT_PLACEMENT_UNSUPPORTED" }) as Error,
      );
    },
  );

  test("GET of a function without a use server body is no definition", async () => {
    const module = await normalized(`${GET_IMPORT}export const f = GET(async () => 1);\n`);
    expect(nodesOfKind(module, "FuncDecl")).toHaveLength(0);
    expect(nodesOfKind(module, "VarDecl")).toHaveLength(1);
  });

  test("the marker requires the GET import and a module without the use server directive", async () => {
    const module = await normalized(
      `${GET_IMPORT}export const f = GET(async () => {\n  "use server";\n  return 1;\n});\n`,
    );
    const withoutImport = {
      ...module,
      children: module.children.filter((child) => child.kind !== "ImportDecl"),
    };
    expect(() => validateNode(withoutImport)).toThrowError(
      /requires a value import of GET from @solidjs\/web\/server-functions/,
    );
    expect(() => validateNode({ ...module, atoms: ["server-module"] })).toThrowError(
      /GET server function definition is not admitted in a server module/,
    );
  });
});
