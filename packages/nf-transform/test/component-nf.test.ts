/**
 * `component-nf`: NF parse / print / body-grammar / prop-path cases.
 * Fixtures live under `packages/nf-transform/test/fixtures/cc2/`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "@typescript/typescript6";
import { describe, expect, test } from "vitest";
import {
  AUTHORED_DECLARATION_KINDS,
  FUEL_COST,
  collectScopeBindings,
  decode,
  deepEqualNode,
  encode,
  nodeOf,
  validateNode,
  type NormNode,
} from "@karst/nf-core";
import { Call, Element } from "@karst/nf-core/nodes";
import { componentParts } from "./support/node-parts";

import {
  normalizeSource,
  normalizeProjectModules,
  withSolidCreateSignalImport,
} from "./solid-source";
import { printModule } from "../src/print";
import { printProject } from "../src/print-project";
import { normalizeProjectModules as normalizeProjectModulesRaw, projectIdOf } from "../src/project";
import { NormalizeError } from "../src/proto";
import { typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const DECLS_TOPLEVEL = join(HERE, "fixtures", "cc2", "decls-toplevel", "app", "main.tsx");

/**
 * One authored source per declaration kind + its expected canonical print.
 *
 * `fuel` is per-kind because the kinds are not uniform and pretending they are
 * is how an accounting change hides: ordinary primitive bindings are `VarDecl`
 * charged 1, while the handler is a whole `FuncDecl` charged 2.
 */
const DECL_CASES = [
  {
    name: "signal",
    kind: "VarDecl",
    declName: "draft",
    fuel: 1,
    src: 'const [draft, setDraft] = createSignal("");\n',
    print: 'const [draft, setDraft] = createSignal("");\n',
  },
  {
    name: "createMemo",
    kind: "VarDecl",
    declName: "valid",
    fuel: 1,
    src: "const valid = createMemo(() => draft().trim().length > 0);\n",
    print: "const valid = createMemo(() => draft().trim().length > 0);\n",
  },
  {
    name: "handler",
    kind: "FuncDecl",
    declName: "save",
    fuel: 2,
    src: 'import { createSignal } from "solid-js";\nconst [draft, setDraft] = createSignal("");\nfunction save() {\n  setDraft("");\n}\n',
    print:
      'import { createSignal } from "solid-js";\n\nconst [draft, setDraft] = createSignal("");\nfunction save() {\n  setDraft("");\n}\n',
  },
  {
    name: "effect",
    kind: "VarDecl",
    declName: "watcher",
    fuel: 1,
    src: "const watcher = effect(() => {\n  draft();\n});\n",
    print: "const watcher = effect(() => {\n  draft();\n});\n",
  },
] as const;

function declOf(module: NormNode, name?: string): NormNode {
  const declarations = module.children.filter(
    (child) => child.kind === "VarDecl" || child.kind === "FuncDecl",
  );
  if (name === undefined) return declarations[0]!;
  const declaration = declarations.find((child) =>
    child.kind === "FuncDecl"
      ? child.atoms[0] === name
      : child.children[0]?.kind === "Ident"
        ? child.children[0].atoms[0] === name
        : child.children[0]?.children.some((binder) => binder.atoms[0] === name),
  );
  if (declaration === undefined) throw new Error(`missing declaration ${name}`);
  return declaration;
}

function nodesOfKind(node: NormNode, kind: string): NormNode[] {
  return [
    ...(node.kind === kind ? [node] : []),
    ...node.children.flatMap((child) => nodesOfKind(child, kind)),
  ];
}

describe("component-nf — declaration + component NF family", () => {
  // ── four top-level declaration kinds ──────────────────────────
  describe("each of signal/createMemo/handler/effect round-trips parse → print → parse with stable nf.id (decls-toplevel)", () => {
    for (const c of DECL_CASES) {
      test(`${c.name} → ${c.kind}`, async () => {
        const g = await normalizeSource(c.src, { catalogRecords: EMPTY_CATALOG_RECORDS });
        const decl = declOf(g, c.declName);
        expect(decl.kind).toBe(c.kind);
        const boundName =
          decl.kind === "VarDecl"
            ? decl.children[0]?.kind === "Ident"
              ? decl.children[0].atoms[0]
              : decl.children[0]?.children[0]?.atoms[0]
            : decl.atoms[0];
        expect(boundName).toBe(c.declName);

        const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
        expect(printed).toBe(c.print); // pinned print form (one spelling per kind)

        // The authored import is an NF node and prints back.
        const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
        expect(reparsed.id).toBe(g.id);
        expect(deepEqualNode(reparsed, g)).toBe(true);
        // Printing is idempotent: canonical text is a fixed point.
        expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
      });
    }

    test("the decls-toplevel fixture normalizes and round-trips all four kinds", async () => {
      const source = readFileSync(DECLS_TOPLEVEL, "utf8");
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const kinds = g.children.map((s) => s.kind);
      expect(kinds).toEqual(["ImportDecl", "VarDecl", "VarDecl", "FuncDecl", "VarDecl"]);

      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    });

    test("exportedness prints `export const` and is identity-bearing", async () => {
      const plain = await normalizeSource('const [draft, setDraft] = createSignal("");\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const exported = await normalizeSource(
        'export const [draft, setDraft] = createSignal("");\n',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(exported, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        'export const [draft, setDraft] = createSignal("");\n',
      );
      // The export keyword is folded into the merkle id (identity flag).
      expect(exported.id).not.toBe(plain.id);
    });
  });

  describe("each of the four kinds round-trips wire encode → decode with stable identity", () => {
    for (const c of DECL_CASES) {
      test(`${c.name} → ${c.kind}`, async () => {
        const g = await normalizeSource(c.src, { catalogRecords: EMPTY_CATALOG_RECORDS });
        const decoded = decode(encode(g));
        expect(deepEqualNode(decoded, g)).toBe(true);
        expect(decoded.id).toBe(g.id);
        expect(declOf(decoded, c.declName).kind).toBe(c.kind);
      });
    }
  });

  describe("each decl kind has a structural arity row and a deterministic fuel cost (callable children retain own fuel)", () => {
    for (const c of DECL_CASES) {
      test(`${c.kind} fuel cost is ${c.fuel}`, () => {
        expect(FUEL_COST[c.kind as keyof typeof FUEL_COST]).toBe(c.fuel);
      });
    }
    test("the Arrow child keeps its own (unchanged) fuel charge", () => {
      expect(FUEL_COST.Arrow).toBe(2);
    });

    // Convergence flattened a level, and that is an ACCOUNTING change, not a
    // rename: the handler used to cost 1 + 2 = 3 as a declaration plus its arrow, and is
    // now a bare `FuncDecl` at 2. Asserted here rather than absorbed, so the
    // number moves visibly if anyone re-nests the body under an Arrow.
    test("a handler declaration charges 2 in total and carries no Arrow child", async () => {
      const handler = DECL_CASES.find((c) => c.kind === "FuncDecl")!;
      const g = await normalizeSource(handler.src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const decl = declOf(g, handler.declName);
      expect(decl.kind).toBe("FuncDecl");
      expect(decl.children.map((child) => child.kind)).toEqual([
        "ParamList",
        "Missing",
        "Block",
        "Missing",
        "Missing",
      ]);
      expect(decl.children.some((child) => child.kind === "Arrow")).toBe(false);
      expect(FUEL_COST.FuncDecl).toBe(2);
    });
  });

  describe("former declaration-grammar spellings are ordinary VarDecl/Call", () => {
    const variants: readonly { readonly label: string; readonly src: string }[] = [
      {
        label: "function form (createMemo)",
        src: "const valid = createMemo(function () { return true; });",
      },
      { label: "extra args (createMemo)", src: "const valid = createMemo(() => 1, 2);" },
      { label: "withdrawn one-binder signal", src: "const draft = signal(0);" },
      { label: "extra args (signal)", src: 'const [draft, setDraft] = createSignal("", "");' },
      {
        label: "non-literal signal init with a call",
        src: "const [draft, setDraft] = createSignal(compute());",
      },
      { label: "arrow with a parameter (effect)", src: "const watcher = effect((x) => {});" },
    ];
    for (const v of variants) {
      test(v.label, async () => {
        const g = await normalizeSource(v.src, { catalogRecords: EMPTY_CATALOG_RECORDS });
        expect(g.children.some((child) => child.kind === "VarDecl")).toBe(true);
      });
    }
  });

  // ── ComponentDecl definition NF + body grammar ────────────────
  const cc2 = (...segs: string[]) => join(HERE, "fixtures", "cc2", ...segs);
  const readFixture = (...segs: string[]) => readFileSync(cc2(...segs), "utf8");
  const bodyDeclsOf = (component: NormNode): readonly NormNode[] =>
    componentParts(component).block.children;
  const throwsCode = async (src: string): Promise<NormalizeError> => {
    let caught: unknown;
    try {
      await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    return caught as NormalizeError;
  };

  describe("component-basic fixture round-trips: definition merkle subtree; body decl ids path-local under the definition", () => {
    test("task-title.tsx normalizes to a ComponentDecl with the expected child sequence", async () => {
      const g = await normalizeSource(readFixture("component-basic", "app", "task-title.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const component = g.children.find((s) => s.kind === "ComponentDecl")!;
      expect(component).toBeDefined();
      expect(component.atoms[0]).toBe("TaskTitle");
      // [ComponentPropsParam, Missing, Block, Missing, Missing, Missing]; the block retains declarations and Return.
      const kinds = component.children.map((c) => c.kind);
      expect(kinds).toEqual([
        "ComponentPropsParam",
        "Missing",
        "Block",
        "Missing",
        "Missing",
        "Missing",
      ]);
      expect(bodyDeclsOf(component).map((d) => d.kind)).toEqual([
        "VarDecl",
        "VarDecl",
        "VarDecl",
        "FuncDecl",
        "Return",
      ]);
      // The annotated props form: ComponentPropsParam [<local>] with one TypeAnn child.
      const params = componentParts(component).params!;
      expect(params.kind).toBe("ComponentPropsParam");
      expect(params.atoms).toEqual(["props"]);
      expect(params.children[0]!.kind).toBe("TypeAnn");
    });

    test("round-trips parse → print → parse with a stable definition merkle id (idempotent print)", async () => {
      const g = await normalizeSource(readFixture("component-basic", "app", "task-title.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
    });

    test("body decl ids are content-local: the same decl content hashes identically under or outside the definition", async () => {
      const g = await normalizeSource(readFixture("component-basic", "app", "task-title.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const component = g.children.find((s) => s.kind === "ComponentDecl")!;
      const draft = bodyDeclsOf(component).find(
        (d) => d.kind === "VarDecl" && d.children[0]?.children[0]?.atoms[0] === "draft",
      )!;
      const standalone = await normalizeSource('const [draft, setDraft] = createSignal("");\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(draft.id).toBe(standalone.children[0]!.id);
    });
  });

  describe("component parameter arity is explicit", () => {
    test("an exact zero-argument component omits ComponentParams and round-trips", async () => {
      const src = "function Empty() {\n  return <Text>empty</Text>;\n}\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const component = g.children.find((node) => node.kind === "ComponentDecl")!;
      expect(component.children.map((node) => node.kind)).toEqual([
        "Missing",
        "Missing",
        "Block",
        "Missing",
        "Missing",
        "Missing",
      ]);
      expect(componentParts(component).params).toBeNull();
      expect([...collectScopeBindings(component)]).toEqual([]);
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("function Empty() {");
      expect(printed).not.toContain("props: {}");

      const decoded = decode(encode(g));
      expect(decoded.id).toBe(g.id);
      expect(deepEqualNode(decoded, g)).toBe(true);
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(reparsed.id).toBe(g.id);
      expect(deepEqualNode(reparsed, g)).toBe(true);
    });

    test("a zero-argument component has no ambient prop binding", async () => {
      const err = await throwsCode("function Empty() { return <Text>{props.title}</Text>; }\n");
      expect(err.code).toBe("KST_UNRESOLVED_IDENTIFIER");
      expect(err.message).toContain("props");
    });

    test("a typed one-parameter component keeps its arbitrary binding name", async () => {
      const src =
        "function Named(input: { title: string }) {\n" +
        "  return <Text>{input.title}</Text>;\n" +
        "}\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const component = g.children.find((node) => node.kind === "ComponentDecl")!;
      const params = componentParts(component).params!;
      expect(params.kind).toBe("ComponentPropsParam");
      expect(params.atoms).toEqual(["input"]);
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("function Named(input: {");
      expect(printed).toContain("{input.title}");
      expect(
        deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
      ).toBe(true);
    });

    test("generic compiled-data TypeAnn keeps nested members and round-trips", async () => {
      const src =
        "export function App(props: { rows: AsyncIterable<{ id: string; nested: { title: string } }[]>; box: Box<string> }) {\n" +
        "  return <div>{props.box}</div>;\n" +
        "}\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const component = g.children.find((node) => node.kind === "ComponentDecl")!;
      const typeAnn = componentParts(component).params!.children[0]!;
      expect(typeAnn.kind).toBe("TypeAnn");
      expect(typeText(typeAnn)).toContain(
        "AsyncIterable<{ id: string; nested: { title: string } }[]>",
      );
      expect(typeText(typeAnn)).toContain("Box<string>");
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("AsyncIterable<{ id: string; nested: { title: string } }[]>");
      expect(printed).toContain("Box<string>");
      expect(
        deepEqualNode(await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }), g),
      ).toBe(true);
    });

    test("zero-argument and typed-empty components remain distinct NF identities", async () => {
      const zero = await normalizeSource("function Empty() { return <Text>empty</Text>; }\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const typed = await normalizeSource(
        "function Empty(props: {}) { return <Text>empty</Text>; }\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(zero.id).not.toBe(typed.id);
      expect(zero.children[0]!.children[0]!.kind).toBe("Missing");
      expect(typed.children[0]!.children[0]!.kind).toBe("ComponentPropsParam");
    });

    test("a component with more than one parameter is refused as a component body error", async () => {
      const err = await throwsCode(
        "function TooMany(first: {}, second: {}) { return <Text>x</Text>; }\n",
      );
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(err.fault).toBe("user");
      expect(err.message).toContain("a component definition takes zero or one parameter");
    });

    test("a one-parameter component without an annotation is refused as a component body error", async () => {
      const err = await throwsCode("function Missing(input) { return <Text>x</Text>; }\n");
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(err.fault).toBe("user");
      expect(err.message).toContain(
        "a present component parameter must be annotated — its annotation is the contract",
      );
    });
  });

  describe("editing one body decl changes only its merkle path (id-local assert)", () => {
    test("changing the draft signal init leaves sibling body decl ids untouched", async () => {
      const base = readFixture("component-basic", "app", "task-title.tsx");
      const edited = base.replace(
        'const [draft, setDraft] = createSignal("");',
        'const [draft, setDraft] = createSignal("seed");',
      );
      expect(edited).not.toBe(base);
      const g = await normalizeSource(base, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const h = await normalizeSource(edited, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const cg = g.children.find((s) => s.kind === "ComponentDecl")!;
      const ch = h.children.find((s) => s.kind === "ComponentDecl")!;
      const declBoundName = (d: NormNode): string | undefined =>
        d.kind === "VarDecl"
          ? d.children[0]?.kind === "Ident"
            ? d.children[0].atoms[0]
            : d.children[0]?.children[0]?.atoms[0]
          : d.atoms[0];
      const idByName = (c: NormNode) =>
        new Map(bodyDeclsOf(c).map((d) => [declBoundName(d), d.id] as const));
      const gi = idByName(cg);
      const hi = idByName(ch);
      // The edited decl's id moves; every sibling's id is unchanged.
      expect(hi.get("draft")).not.toBe(gi.get("draft"));
      for (const name of ["editing", "valid", "save"]) {
        expect(hi.get(name)).toBe(gi.get(name));
      }
      // The change propagates up the merkle path to the definition + module.
      expect(ch.id).not.toBe(cg.id);
      expect(h.id).not.toBe(g.id);
    });
  });

  describe("body grammar is closed", () => {
    test("solid-component-results: a post-return effect stays unreachable after normalize and print", async () => {
      const module = await normalizeSource(
        "function View() { return <Text>ok</Text>; }\n" +
          "export function App() {\n" +
          "  return <View />;\n" +
          "  effect();\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const runtimeEffects: string[] = [];
      const executable = ts.transpileModule(printed, {
        compilerOptions: {
          jsx: ts.JsxEmit.React,
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ESNext,
        },
      }).outputText;
      const exports: Record<string, () => unknown> = {};
      const runtimeResult = runInNewContext(`${executable}\nexports.App();`, {
        React: {
          createElement: (type: string | { readonly name?: string }) =>
            typeof type === "string" ? type : type.name,
        },
        effect: () => runtimeEffects.push("effect"),
        exports,
      });
      const returnPosition = printed.indexOf("return (\n    <View />");
      const effectPosition = printed.indexOf("effect();");

      expect(returnPosition).toBeGreaterThanOrEqual(0);
      expect(effectPosition).toBeGreaterThanOrEqual(0);

      expect({
        returnBeforeEffect: returnPosition < effectPosition,
        runtimeResult,
        runtimeEffects,
      }).toEqual({
        returnBeforeEffect: true,
        runtimeResult: "View",
        runtimeEffects: [],
      });
    });

    test("ordinary let and expression statements are admitted in a compiled component", async () => {
      const module = await normalizeSource(readFixture("component-invalid", "imperative.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const component = module.children.find((node) => node.kind === "ComponentDecl")!;
      expect(bodyDeclsOf(component).map((node) => node.kind)).toEqual([
        "VarDecl",
        "ExprStmt",
        "Return",
      ]);
    });

    test("multiple returns remain in the component block", async () => {
      const module = await normalizeSource(
        readFixture("component-invalid", "multiple-returns.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const component = module.children.find((node) => node.kind === "ComponentDecl")!;
      expect(bodyDeclsOf(component).filter((node) => node.kind === "Return")).toHaveLength(2);
    });

    test("a component block with no return remains structurally lossless", async () => {
      const module = await normalizeSource(readFixture("component-invalid", "no-return.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const component = module.children.find((node) => node.kind === "ComponentDecl")!;
      expect(bodyDeclsOf(component).some((node) => node.kind === "Return")).toBe(false);
    });
  });

  describe("body-decl namespace is unique (no duplicate or param-shadowing names)", () => {
    test("two body decls with the same name fail KST_COMPONENT_DECLARATION_FORM_INVALID, naming the duplicate", async () => {
      const err = await throwsCode(
        "export function F(props: { task: Task }) {\n" +
          "  const [a, setA] = createSignal(1);\n" +
          "  const [a, setA] = createSignal(2);\n" +
          "  return <Text>x</Text>;\n" +
          "}\n",
      );
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(err.fault).toBe("user");
      expect(err.repair?.id).toBe("use-component-body");
      expect(err.message).toContain("a"); // the duplicate name is surfaced
    });

    test("a body decl reusing a destructured prop local fails KST_COMPONENT_DECLARATION_FORM_INVALID, naming the collision", async () => {
      const err = await throwsCode(
        "export function F({ task }: { task: Task }) {\n" +
          '  const [task, setTask] = createSignal("");\n' +
          "  return <Text>x</Text>;\n" +
          "}\n",
      );
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(err.fault).toBe("user");
      expect(err.repair?.id).toBe("use-component-body");
      expect(err.message).toContain("task");
    });

    test("a body decl reusing the annotated `props` local fails KST_COMPONENT_DECLARATION_FORM_INVALID", async () => {
      const err = await throwsCode(
        "export function F(props: { task: Task }) {\n" +
          "  const [props, setProps] = createSignal(1);\n" +
          "  return <Text>x</Text>;\n" +
          "}\n",
      );
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
      expect(err.repair?.id).toBe("use-component-body");
      expect(err.message).toContain("props");
    });
  });

  describe("the annotated one-parameter binding name is preserved", () => {
    test("an annotated parameter named something other than `props` is admitted", async () => {
      const g = await normalizeSource(
        "export function F(p: { task: Task }) {\n  return <Text>{p.task}</Text>;\n}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const component = g.children.find((node) => node.kind === "ComponentDecl")!;
      expect(componentParts(component).params?.atoms).toEqual(["p"]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "function F(p: {",
      );
    });
  });

  describe("ordinary client callables retain JSX values", () => {
    test("inline route arrows round-trip through decoded schema validation", async () => {
      const source =
        'import { defineRoutes } from "@solidjs/router";\n' +
        "function App() { return <Text />; }\n" +
        "const routes = defineRoutes([{ component: () => <App /> }]);\n";
      const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const decoded = decode(encode(module));
      expect(module.id).toBe(reparsed.id);
      expect(deepEqualNode(module, reparsed)).toBe(true);
      expect(() => validateNode(decoded)).not.toThrow();
      expect(decoded.id).toBe(module.id);
      expect(nodesOfKind(module, "Arrow")).toHaveLength(1);
      expect(nodesOfKind(module, "Arrow")[0]!.children[2]!.kind).toBe("Element");
    });

    test("lowercase named helpers, function expressions, and nested values keep callable form", async () => {
      const source =
        "function helper(value: string) {\n" +
        "  const local = value;\n" +
        "  return [<Text>{local}</Text>, <Text>nested</Text>];\n" +
        "}\n" +
        "function fragmentHelper() { return <><Text>nested</Text><><Text>deep</Text></></>; }\n" +
        "const render = function (value: string) { return <Text>{value}</Text>; };\n";
      const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const reparsed = await normalizeSource(
        printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const decoded = decode(encode(module));
      expect(reparsed.id).toBe(module.id);
      expect(deepEqualNode(reparsed, module)).toBe(true);
      expect(() => validateNode(decoded)).not.toThrow();
      expect(module.children[0]!.kind).toBe("FuncDecl");
      expect(module.children[2]!.kind).toBe("VarDecl");
      expect(nodesOfKind(module, "FunctionExpr")).toHaveLength(1);
      expect(nodesOfKind(module, "Fragment")).toHaveLength(2);
    });

    test("callable parameters shadow enclosing component props without PropRead authority", async () => {
      const module = await normalizeSource(
        "function Panel(props: { label: string }) {\n" +
          "  return <Stack>{(props: string) => <Text>{props}</Text>}</Stack>;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const arrow = nodesOfKind(module, "Arrow")[0]!;
      expect(arrow.children[2]!.kind).toBe("Element");
      expect(nodesOfKind(arrow, "PropRead")).toHaveLength(0);
      expect(
        deepEqualNode(
          await normalizeSource(
            printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
          module,
        ),
      ).toBe(true);
      expect(() => validateNode(decode(encode(module)))).not.toThrow();
    });
  });

  describe("destructured aliases round-trip through wire decode [component-destructured]", () => {
    test("the destructured props form parses, prints, and survives wire encode → decode", async () => {
      const g = await normalizeSource(
        readFixture("component-destructured", "app", "task-title.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const component = g.children.find((s) => s.kind === "ComponentDecl")!;
      const params = componentParts(component).params!;
      expect(params.kind).toBe("ComponentParams");
      // { task } → property/local pair ["task", "task"].
      expect(params.atoms).toEqual(["task", "task"]);

      const decoded = decode(encode(g));
      expect(deepEqualNode(decoded, g)).toBe(true);
      expect(decoded.id).toBe(g.id);

      const reparsed = await normalizeSource(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(reparsed.id).toBe(g.id);
    });
  });

  describe("callable values and actual components", () => {
    test("the same element is legal as a ComponentDecl Return value", async () => {
      const g = await normalizeSource(readFixture("component-basic", "app", "task-title.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const component = g.children.find((s) => s.kind === "ComponentDecl")!;
      const result = componentParts(component).block.children.at(-1)!;
      expect(result.kind).toBe("Return");
      expect(result.children[0]!.kind).toBe("Element");
    });

    test("server-tier JSX is refused at placement, including nested arrows", async () => {
      await expect(
        normalizeSource(
          "async function server() {\n" +
            '  "use server";\n' +
            "  const content = () => <Text />;\n" +
            "  return 1;\n" +
            "}\n",
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
      ).rejects.toMatchObject({ code: "KST_JSX_IN_SERVER_CODE" });
    });

    test("injected-only declaration JSX is an ordinary createMemo call", async () => {
      const module = await normalizeSource("const memo = createMemo(() => <Text />);\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(module.children[0]?.kind).toBe("VarDecl");
      expect(module.children[0]?.children[2]?.kind).toBe("Call");
    });
  });

  // ── prop-path reads + destructured aliases in JSX ─────────────
  const collectPropReads = (node: NormNode): NormNode[] => {
    const out: NormNode[] = [];
    const walk = (n: NormNode): void => {
      if (n.kind === "PropRead") out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(node);
    return out;
  };
  const componentOf = (module: NormNode): NormNode =>
    module.children.find((s) => s.kind === "ComponentDecl")!;
  const roundTrips = async (source: string): Promise<NormNode> => {
    const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed); // idempotent
    return g;
  };

  describe("props.<path> and alias.<path> lower identically modulo print form", () => {
    const ANNOTATED =
      "export function A(props: { task: Task }) {\n" +
      "  return (\n    <Text label={props.task.title}>{props.task.done}</Text>\n  );\n}\n";
    const DESTRUCTURED =
      "export function A({ task }: { task: Task }) {\n" +
      "  return (\n    <Text label={task.title}>{task.done}</Text>\n  );\n}\n";

    test("both spellings produce the identical PropRead nodes (same atoms + merkle id)", async () => {
      const ann = await normalizeSource(ANNOTATED, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const des = await normalizeSource(DESTRUCTURED, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const annReads = collectPropReads(componentOf(ann));
      const desReads = collectPropReads(componentOf(des));
      expect(annReads.map((r) => r.atoms)).toEqual([
        ["task", "title"], // label attribute
        ["task", "done"], // expression child
      ]);
      expect(desReads.map((r) => r.atoms)).toEqual([
        ["task", "title"],
        ["task", "done"],
      ]);
      // Lowered identically — the PropRead subtrees hash the same across spellings.
      expect(annReads.map((r) => r.id)).toEqual(desReads.map((r) => r.id));
    });

    test("print regenerates the annotated spelling for the annotated definition", async () => {
      const g = await roundTrips(ANNOTATED);
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("label={props.task.title}");
      expect(printed).toContain("{props.task.done}");
    });

    test("print regenerates the alias spelling for the destructured definition", async () => {
      const g = await roundTrips(DESTRUCTURED);
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain("label={task.title}");
      expect(printed).toContain("{task.done}");
      expect(printed).not.toContain("props."); // never the annotated spelling
    });

    test("a renamed destructured alias prints the LOCAL, stores the PROP", async () => {
      // `{ onDone: done }` — local `done` aliases prop `onDone`.
      const g = await roundTrips(
        "export function A({ onDone: done }: { onDone: () => void }) {\n" +
          '  return <Button id="b" label="Go" onTap={done} />;\n' +
          "}\n",
      );
      const reads = collectPropReads(componentOf(g));
      expect(reads.map((r) => r.atoms)).toEqual([["onDone"]]); // stored root = PROP name
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onTap={done}",
      ); // printed = LOCAL alias
    });
  });

  describe("nested component prop assignment targets", () => {
    test("component prop writes retain their distinct canonical targets and round-trip", async () => {
      const sources = [
        ["props.raw.deep.text = 'w1'", "PropRead", ["raw", "deep", "text"]],
        ["draft.deep.text = 'destructured'", "PropRead", ["raw", "deep", "text"]],
        ["props.raw['text'] = 'w2'", "Index", []],
        ["const alias = props.raw; alias.text = 'w3'", "Member", ["text"]],
      ] as const;
      for (const [statement, targetKind, targetAtoms] of sources) {
        const parameter = statement.startsWith("draft")
          ? "{ raw: draft }: { raw: { text: string; deep: { text: string } } }"
          : "props: { raw: { text: string; deep: { text: string } } }";
        const module = await roundTrips(
          `export function App(${parameter}) {\n` +
            `  ${statement};\n` +
            "  return null;\n" +
            "}\n",
        );
        const block = componentParts(componentOf(module)).block;
        const assignment = block.children.find((node) => node.kind === "ExprStmt")!.children[0]!;
        expect(assignment.kind).toBe("Assign");
        expect(assignment.children[0]!.kind).toBe(targetKind);
        expect(assignment.children[0]!.atoms).toEqual(targetAtoms);
      }
    });

    test("direct prop replacement and optional-chain assignment remain refused", async () => {
      await expect(
        normalizeSource(
          "export function App(props: { raw: { text: string } }) {\n" +
            "  props.raw = { text: 'x' };\n" +
            "  return null;\n" +
            "}\n",
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
      ).rejects.toMatchObject({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        detail: "invalid assignment target PropRead",
      });
      await expect(
        normalizeSource(
          "export function App(props: { raw: { text: string } }) {\n" +
            "  props.raw?.text = 'x';\n" +
            "  return null;\n" +
            "}\n",
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
      ).rejects.toBeInstanceOf(NormalizeError);
    });

    test("a nested local that shadows the props spelling keeps an ordinary Member target", async () => {
      const module = await normalizeSource(
        "export function App(props: { raw: { text: string } }) {\n" +
          "  const write = (props: string) => { props.raw.text = 'local'; };\n" +
          "  return null;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const block = componentParts(componentOf(module)).block;
      const target = nodesOfKind(block, "Assign")[0]!.children[0]!;
      expect(target.kind).toBe("Member");
      expect(target.children[0]!.kind).toBe("Member");
      expect(target.children[0]!.children[0]!.kind).toBe("Ident");
    });

    test("a For item member write stays an unsupported local-container target", async () => {
      const module = await roundTrips(
        "export function App(props: { rows: { title: string }[] }) {\n" +
          "  return <For each={props.rows} keyed={(row) => row.title}>{(row) =>\n" +
          "    <Button onTap={() => row.title = 'after'}>{row.title}</Button>\n" +
          "  }</For>;\n" +
          "}\n",
      );
      const target = nodesOfKind(componentOf(module), "Assign")[0]!.children[0]!;
      expect(target.kind).toBe("Member");
      expect(target.atoms).toEqual(["title"]);
      expect(target.children[0]).toMatchObject({ kind: "PropRead", atoms: ["row"] });
    });

    test("canonical component prop write emission mutates one receiver with ordinary JS ordering", async () => {
      const module = await roundTrips(`
export function Plain(props: { raw: { text: number }; rhs: () => number }) {
  props.raw.text = props.rhs();
  return null;
}
export function Compound(props: { raw: { text: number }; rhs: () => number }) {
  props.raw.text += props.rhs();
  return null;
}
export function Bracket(props: { raw: { text: number }; rhs: () => number }) {
  props.raw["text"] = props.rhs();
  return null;
}
export function Alias(props: { raw: { text: number }; rhs: () => number }) {
  const alias = props.raw;
  alias.text = props.rhs();
  return null;
}
`);
      const executable = ts.transpileModule(
        printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ESNext,
          },
        },
      ).outputText;
      const result = runInNewContext(
        `${executable}
const trace = [];
let value = 2;
let rhsCount = 0;
const target = Object.defineProperty({}, "text", {
  get() { trace.push("final:get"); return value; },
  set(next) { trace.push("final:set:" + next + ":" + (this === target)); value = next; },
});
const props = {
  get raw() { trace.push("receiver"); return target; },
  rhs() { trace.push("rhs"); rhsCount += 1; return 3; },
};
exports.Plain(props);
const plain = [trace.join(","), value, rhsCount];
trace.length = 0;
exports.Compound(props);
const compound = [trace.join(","), value, rhsCount];
trace.length = 0;
exports.Bracket(props);
const bracket = [trace.join(","), value, rhsCount];
trace.length = 0;
exports.Alias(props);
const alias = [trace.join(","), value, rhsCount];
trace.length = 0;
let receiverRhs = 0;
try { exports.Plain({ get raw() { trace.push("receiver:throw"); throw new Error("receiver"); }, rhs() { receiverRhs += 1; return 1; } }); } catch {}
const receiverFailure = [trace.join(","), receiverRhs];
trace.length = 0;
try { exports.Plain({ get raw() { trace.push("receiver"); return target; }, rhs() { trace.push("rhs:throw"); throw new Error("rhs"); } }); } catch {}
const rhsFailure = [trace.join(","), value];
JSON.stringify({ plain, compound, bracket, alias, receiverFailure, rhsFailure });`,
        { exports: {} },
      );
      expect(JSON.parse(result)).toEqual({
        plain: ["receiver,rhs,final:set:3:true", 3, 1],
        compound: ["receiver,final:get,rhs,final:set:6:true", 6, 2],
        bracket: ["receiver,rhs,final:set:3:true", 3, 3],
        alias: ["receiver,rhs,final:set:3:true", 3, 4],
        receiverFailure: ["receiver:throw", 0],
        rhsFailure: ["receiver,rhs:throw", 3],
      });
    });
  });

  describe("built-in names in rendered expressions and helpers", () => {
    test("JSON.stringify stays an ordinary call with argument effects", async () => {
      const direct = await normalizeSource(
        `
import { createMemo } from "solid-js";
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{JSON.stringify(rows())}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(direct, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "JSON.stringify(rows())",
      );
      const helper = await normalizeSource(
        `
import { createMemo } from "solid-js";
function renderRows(value: unknown) {
  return JSON.stringify(value);
}
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{renderRows(rows())}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(helper, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "function renderRows(value: unknown) {\n  return JSON.stringify(value);\n}",
      );
      expect(printModule(helper, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "renderRows(rows())",
      );
    });

    test("serialization arguments keep getter and throw observation", async () => {
      const module = await roundTrips(`
export function Render(props: { rows: () => unknown }) {
  return JSON.stringify(props.rows());
}
`);
      const executable = ts.transpileModule(
        printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ESNext,
          },
        },
      ).outputText;
      const result = runInNewContext(
        `${executable}
let getterCalls = 0;
let toJSONCalls = 0;
let current = "first";
const row = {
  get title() { getterCalls += 1; return current; },
  toJSON() { toJSONCalls += 1; return { title: this.title }; },
};
const initial = exports.Render({ rows: () => [row] });
current = "second";
const updated = exports.Render({ rows: () => [row] });
let threw = false;
try {
  exports.Render({
    rows: () => [{ toJSON() { throw new Error("toJSON"); } }],
  });
} catch {
  threw = true;
}
JSON.stringify({ initial, updated, getterCalls, toJSONCalls, threw });`,
        { exports: {} },
      );
      expect(JSON.parse(result)).toEqual({
        initial: '[{"title":"first"}]',
        updated: '[{"title":"second"}]',
        getterCalls: 2,
        toJSONCalls: 2,
        threw: true,
      });
    });
  });

  describe("fixpoint holds for both the annotated and destructured print spellings", () => {
    test("component-basic/with-handler.tsx round-trips (annotated prop read as a handler)", async () => {
      const g = await roundTrips(readFixture("component-basic", "app", "with-handler.tsx"));
      const reads = collectPropReads(componentOf(g));
      expect(reads.map((r) => r.atoms)).toEqual([["onSave"]]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onTap={props.onSave}",
      );
    });

    test("a destructured definition reading its alias round-trips", async () => {
      await roundTrips(
        "export function D({ task }: { task: Task }) {\n" +
          "  return (\n    <Text label={task.title}>{task}</Text>\n  );\n}\n",
      );
    });

    test("component-basic/task-title.tsx carries a Task-5 prop read and round-trips", async () => {
      const g = await roundTrips(readFixture("component-basic", "app", "task-title.tsx"));
      const reads = collectPropReads(componentOf(g));
      expect(reads.map((r) => r.atoms)).toEqual([["task", "title"]]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{props.task.title}",
      );
    });

    test("the component-destructured fixture still round-trips (regression)", async () => {
      await roundTrips(readFixture("component-destructured", "app", "task-title.tsx"));
    });
  });

  // ── Fixture refresh — full project-file round-trip pin ─────────────────
  // Each .tsx under component-basic / component-removal-multifile must
  // normalize without diagnostics and fixpoint under parse(print(g)) ≅ g.
  describe("cc2 fixture projects round-trip file-by-file (parse(print(g)) ≅ g)", () => {
    const listTsx = (project: string): string[] => {
      const appDir = cc2(project, "app");
      return readdirSync(appDir)
        .filter((name) => name.endsWith(".tsx"))
        .sort()
        .map((name) => join(project, "app", name));
    };
    for (const project of ["component-basic", "component-removal-multifile"] as const) {
      for (const rel of listTsx(project)) {
        test(`${rel} normalizes without diagnostics and round-trips with stable ids`, async () => {
          const segs = rel.split("/");
          const source = readFixture(...segs);
          const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
          const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
          const reparsed = await normalizeSource(printed, {
            catalogRecords: EMPTY_CATALOG_RECORDS,
          });
          expect(reparsed.id).toBe(g.id);
          expect(deepEqualNode(reparsed, g)).toBe(true);
          expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
            printed,
          );
        });
      }
    }

    test("component-basic/task-title PropRead + body decls; with-handler handler PropRead", async () => {
      const title = await normalizeSource(readFixture("component-basic", "app", "task-title.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(collectPropReads(componentOf(title)).map((r) => r.atoms)).toEqual([["task", "title"]]);
      const handler = await normalizeSource(
        readFixture("component-basic", "app", "with-handler.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(collectPropReads(componentOf(handler)).map((r) => r.atoms)).toEqual([["onSave"]]);
    });

    test("component-removal-multifile: definition has PropRead; call-site file has App ComponentDecl", async () => {
      const def = await normalizeSource(
        readFixture("component-removal-multifile", "app", "task-title.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(collectPropReads(componentOf(def)).map((r) => r.atoms)).toEqual([["task", "title"]]);
      const main = await normalizeSource(
        readFixture("component-removal-multifile", "app", "main.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const app = main.children.find((s) => s.kind === "ComponentDecl" && s.atoms[0] === "App");
      expect(app).toBeDefined();
      expect(componentParts(app!).params?.atoms[0]).toBe("props"); // annotated empty props
    });

    // Entity-typed instantiation props must be graph references (Ident), never StrLit.
    // normalize.ts propValue: Identifier → Ident.
    const collectTaskAttrValues = (node: NormNode): NormNode[] => {
      const out: NormNode[] = [];
      const walk = (n: NormNode): void => {
        if (n.kind === "Attr" && n.atoms[0] === "task" && n.children[0]) out.push(n.children[0]);
        for (const c of n.children) walk(c);
      };
      walk(node);
      return out;
    };

    test("component-basic/main.tsx task props are Ident graph refs (not StrLit)", async () => {
      const g = await normalizeSource(readFixture("component-basic", "app", "main.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const taskVals = collectTaskAttrValues(g);
      expect(taskVals.map((v) => [v.kind, v.atoms[0]])).toEqual([
        ["Ident", "taskA"],
        ["Ident", "taskB"],
      ]);
      for (const v of taskVals) expect(v.kind).not.toBe("StrLit");
    });

    test("component-removal-multifile/main.tsx task props are Ident graph refs (not StrLit)", async () => {
      const g = await normalizeSource(
        readFixture("component-removal-multifile", "app", "main.tsx"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const taskVals = collectTaskAttrValues(g);
      expect(taskVals.map((v) => [v.kind, v.atoms[0]])).toEqual([
        ["Ident", "taskA"],
        ["Ident", "taskB"],
      ]);
      for (const v of taskVals) expect(v.kind).not.toBe("StrLit");
    });
  });

  describe("member access outside the prop/alias namespace (expression lift admits it)", () => {
    // Pre-1.5 these rejected KST_INVALID_JSX_ATTRIBUTE_OR_CHILD. Expression lift admits them as computed-
    // body-slice subtrees (`__m_`); prop-path reads still lower via tryPropRead
    // first. Unresolved free Idents remain KST_UNRESOLVED_IDENTIFIER at the layered namespace.
    test("{someGraphFn().x} admits as a lifted expression child", async () => {
      // someGraphFn is unresolved at module scope → KST_UNRESOLVED_IDENTIFIER (not KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
      // Provide a binding so the lift is observable.
      const g = await normalizeSource(
        'import { createMemo } from "solid-js";\n' +
          "const someGraphFn = createMemo(() => ({ x: 1 }));\n" +
          "export function A(props: { task: Task }) {\n" +
          "  return <Text>{someGraphFn().x}</Text>;\n" +
          "}\n" +
          "const root = <A task={null} />;\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const findMember = (n: NormNode): NormNode | undefined => {
        if (n.kind === "Member") return n;
        for (const c of n.children) {
          const hit = findMember(c);
          if (hit) return hit;
        }
        return undefined;
      };
      expect(findMember(g)?.kind).toBe("Member");
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{someGraphFn().x}",
      );
    });

    test("a member read on a non-prop root admits as a lifted expression (not PropRead)", async () => {
      const g = await normalizeSource(
        'import { createSignal } from "solid-js";\n' +
          "const [other, setOther] = createSignal({ x: 1 });\n" +
          "export function A(props: { task: Task }) {\n" +
          "  return <Text>{other().x}</Text>;\n" +
          "}\n" +
          "const root = <A task={null} />;\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const findMember = (n: NormNode): NormNode | undefined => {
        if (n.kind === "Member") return n;
        for (const c of n.children) {
          const hit = findMember(c);
          if (hit) return hit;
        }
        return undefined;
      };
      const m = findMember(g)!;
      expect(m.kind).toBe("Member");
      expect(m.atoms).toEqual(["x"]);
      // Not a PropRead of props.
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{other().x}",
      );
    });

    test("a member-expression prop in a TOP-LEVEL (non-component) element lifts; unresolved free Ident is KST_UNRESOLVED_IDENTIFIER", async () => {
      // Attr-position expression lift is both-contexts (congruence). An
      // unresolved free root is KST_UNRESOLVED_IDENTIFIER (layered namespace), not KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
      const err = await throwsCode("const root = <Text label={foo.bar} />;\n");
      expect(err.code).toBe("KST_UNRESOLVED_IDENTIFIER");
    });
  });

  // ── #114① — general prop-position reference sugar ──────────
  // Completes: zero-arg getter reads in ANY value prop slot lower
  // to Call (the read wire), kind-gated to signal/memo. Compiled event factories
  // also retain their authored Call; bare handler references stay bare.
  describe("#114① general prop-position reference sugar", () => {
    const attrOf = (element: NormNode, name: string): NormNode | undefined =>
      (Element.is(element) ? Element.attrs(element) : []).find(
        (c) => c.kind === "Attr" && c.atoms[0] === name,
      );

    const expectFixpoint = async (source: string): Promise<NormNode> => {
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(deepEqualNode(g, reparsed)).toBe(true);
      expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
      return g;
    };

    test("catalog-component value prop takes {draft()} and round-trips (Call + print call shape)", async () => {
      const g = await expectFixpoint(
        [
          'const [draft, setDraft] = createSignal("");',
          "const root = <Input value={draft()} />;",
          "",
        ].join("\n"),
      );
      const el = g.children.find((c) => c.kind === "VarDecl" && c.children[2]?.kind === "Element")!
        .children[2]!;
      const value = attrOf(el, "value")!.children[0]!;
      expect(value.kind).toBe("Call");
      expect(value.children[0]!.atoms[0]).toBe("draft");
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={draft()}",
      );
    });

    test("custom-component prop likewise admits the zero-arg getter read", async () => {
      // Instantiation rides a top-level root (component defs require a props
      // param; the call site need not be inside another definition).
      const src = [
        'const [draft, setDraft] = createSignal("");',
        "function Field(props: { value: string }) {",
        "  return <Text>{props.value}</Text>;",
        "}",
        "const root = <Field value={draft()} />;",
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      const rootDecl = g.children.find(
        (c) => c.kind === "VarDecl" && c.children[2]?.kind === "Element",
      )!;
      const el = rootDecl.children[2]!;
      expect(el.atoms[0]).toBe("Field");
      const value = attrOf(el, "value")!.children[0]!;
      expect(value.kind).toBe("Call");
      expect(value.children[0]!.atoms[0]).toBe("draft");
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={draft()}",
      );
    });

    test("compiled event factory calls retain their evaluation site and round-trip", async () => {
      const src = [
        "function save() { return async () => {}; }",
        'const root = <Button label="Go" onTap={save()} />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      const root = g.children.find((node) => node.kind === "VarDecl")!;
      const handler = attrOf(root.children[2]!, "onTap")!.children[0]!;
      expect(handler).toMatchObject({
        kind: "Call",
        children: [{ kind: "Ident", atoms: ["save"] }, { kind: "Missing" }],
      });
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onTap={save()}",
      );
      expect(deepEqualNode(decode(encode(g)), g)).toBe(true);
    });

    test("general value props retain lexical helper calls without read-kind gating", async () => {
      const src = ["function save() {}", "const root = <Input value={save()} />;", ""].join("\n");
      const g = await expectFixpoint(src);
      const root = g.children.find((node) => node.kind === "VarDecl")!;
      const value = attrOf(root.children[2]!, "value")!.children[0]!;
      expect(value.kind).toBe("Call");
      expect(value.children[0]).toMatchObject({ kind: "Ident", atoms: ["save"] });
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={save()}",
      );
    });
  });

  describe("read-position shadowing: no code is minted; the closure is Task-4 (KST_COMPONENT_DECLARATION_FORM_INVALID) + alias precedence", () => {
    test("regression pin — a body decl shadowing a destructured alias still fails at DECLARATION position (KST_COMPONENT_DECLARATION_FORM_INVALID)", async () => {
      // Namespace closure already fails an alias-shadowing body decl one
      // step earlier, so the read-position `alias-shadowed` steer is unreachable
      // dead code and no code is minted for it.
      const err = await throwsCode(
        "export function F({ task }: { task: Task }) {\n" +
          '  const [task, setTask] = createSignal("");\n' +
          "  return <Text>x</Text>;\n" +
          "}\n",
      );
      expect(err.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
    });

    test("a destructured alias read resolves to the PROP, never a same-named module binding", async () => {
      // A top-level `const [task, setTask] = createSignal(...)` PLUS a destructured `task` alias:
      // the read binds the prop (alias precedence), yielding a PropRead — not a
      // reference to the module signal.
      const g = await normalizeSource(
        'const [task, setTask] = createSignal("");\n' +
          "export function D({ task }: { task: Task }) {\n" +
          "  return <Text>{task.title}</Text>;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const reads = collectPropReads(componentOf(g));
      expect(reads.map((r) => r.atoms)).toEqual([["task", "title"]]);
      // The module-level signal is untouched and still present.
      expect(
        g.children.some(
          (s) => s.kind === "VarDecl" && s.children[0]?.children[0]?.atoms[0] === "task",
        ),
      ).toBe(true);
    });
  });

  // ── injection / className static-only for PropRead ────────
  describe("PropRead malformed-wire regressions (injection + className static-only)", () => {
    const sid = (n: number) => `b3:${n.toString(16).padStart(64, "0")}`;
    const leaf = (kind: NormNode["kind"], atoms: readonly string[]): NormNode =>
      nodeOf({
        kind,
        atoms,
        children: [],
        id: sid(atoms.join(".").length + kind.length * 17),
      });

    // INVERTED at. This pinned className as the one attribute with a
    // narrower value grammar; it now takes the same grammar as any other, so the
    // pin becomes the ROUND-TRIP proof the change actually owes. The original
    // static-string-only rule existed to stop `className={props.x}` from
    // print→reparse-ing to a different content id (the one-normalization
    // invariant), and `roundTrips` is precisely the assertion that discharges
    // that concern rather than waiving it.
    test("className={props.x} round-trips normalize→print→reparse", async () => {
      await roundTrips(
        "export function A(props: { cls: string }) {\n" +
          "  return <Stack className={props.cls} />;\n" +
          "}\n",
      );
    });

    test("a reactive className round-trips normalize→print→reparse", async () => {
      await roundTrips(
        "export function A(props: {}) {\n" +
          "  const [open, setOpen] = createSignal(false);\n" +
          '  return <Stack className={open() ? "block" : "hidden"} />;\n' +
          "}\n",
      );
    });

    test("Unicode identifier café round-trips normalize→print→reparse; Index is expression-lift not PropRead", async () => {
      // PropRead path atoms must accept valid TS Unicode identifiers.
      const annotated =
        "export function A(props: { café: { title: string } }) {\n" +
        "  return <Text label={props.café.title} />;\n" +
        "}\n";
      const destructured =
        "export function A({ café }: { café: { title: string } }) {\n" +
        "  return <Text label={café.title} />;\n" +
        "}\n";
      await roundTrips(annotated);
      await roundTrips(destructured);
      const g = await normalizeSource(annotated, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "props.café.title",
      );
      // Index form is NOT PropRead (tryPropRead is PropertyAccess only). Under
      // A free Ident `props` is a component-param capture — not a
      // template-binder escape — so rung-1.5 admits the Index as a lifted
      // expression. Real path-atom injection is refused at validateNode
      // (sibling row), not via the false-positive binder stack.
      const indexSrc =
        "export function A(props: { task: { title: string } }) {\n" +
        '  return <Text label={props.task["title} onTap={props.onSave"]} />;\n' +
        "}\n";
      const indexG = await normalizeSource(indexSrc, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(printModule(indexG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        'props.task["title} onTap={props.onSave"]',
      );
    });

    test("injection-shaped PropRead path atom fails validateNode (KST_MALFORMED_WIRE_INPUT)", () => {
      // Path segment that would close the attr and open another.
      const injected = "title} onTap={props.onSave";
      const task: NormNode = nodeOf({
        kind: "PropertySig",
        atoms: ["task"],
        children: [leaf("TypeRef", ["Task"])],
        id: sid(3),
      });
      const typeAnn: NormNode = nodeOf({
        kind: "TypeAnn",
        atoms: [],
        id: sid(5),
        children: [nodeOf({ kind: "ObjectType", atoms: [], children: [task], id: sid(4) })],
      });
      const params: NormNode = {
        kind: "ComponentParams",
        atoms: ["props", "props"],
        children: [typeAnn],
        id: sid(1),
      };
      const propRead: NormNode = {
        kind: "PropRead",
        atoms: ["task", injected],
        children: [],
        id: sid(2),
      };
      const attr: NormNode = {
        kind: "Attr",
        atoms: ["label"],
        children: [propRead],
        id: sid(3),
      };
      const el: NormNode = {
        kind: "Element",
        atoms: ["Stack"],
        children: [attr],
        id: sid(4),
      };
      const component: NormNode = {
        kind: "ComponentDecl",
        atoms: ["C"],
        children: [
          params,
          {
            kind: "Block",
            atoms: [],
            children: [{ kind: "Return", atoms: [], children: [el], id: sid(7) }],
            id: sid(8),
          },
        ],
        id: sid(5),
      };
      const module: NormNode = {
        kind: "Module",
        atoms: [],
        children: [component],
        id: sid(6),
      };
      expect(() => validateNode(module)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
    });
  });
});

describe("createMemo is an ordinary VarDecl/Call", () => {
  test("createMemo lowers to ordinary VarDecl/Call and prints back as createMemo", async () => {
    const g = await normalizeSource("const m = createMemo(() => 1);\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(declOf(g).kind).toBe("VarDecl");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "const m = createMemo(() => 1);",
    );
    const reparsed = await normalizeSource(
      printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(reparsed.id).toBe(g.id);
  });

  test("component-body createMemo lowers to ordinary VarDecl (no refusal)", async () => {
    const g = await normalizeSource(
      "export function Panel(props: {}) {\n" +
        "  const m = createMemo(() => 1);\n" +
        "  return <Text>ok</Text>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const component = g.children.find((s) => s.kind === "ComponentDecl");
    expect(component).toBeDefined();
    const memo = bodyDeclsOfForMemo(component!);
    expect(memo.map((d) => d.kind)).toContain("VarDecl");
  });

  test.each([
    ["async arrow", "async () => 1", "Arrow", ["async"]],
    [
      "async generator FunctionExpr",
      "async function* () { yield 1; }",
      "FunctionExpr",
      ["async-generator"],
    ],
  ] as const)(
    "an imported Solid createMemo with an %s remains a generic VarDecl/Call",
    async (_label, source, carrierKind, carrierAtoms) => {
      const module = await normalizeSource(
        `import { createMemo } from "solid-js";\nconst value = createMemo(${source});\n`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const declaration = declOf(module);
      expect(declaration.kind).toBe("VarDecl");
      const call = declaration.children[2]!;
      expect(call.kind).toBe("Call");
      expect(call.children[0]).toMatchObject({
        kind: "Ident",
        atoms: ["createMemo"],
      });
      expect(call.children[1]!.kind).toBe("Missing");
      expect(call.children[2]).toMatchObject({
        kind: carrierKind,
        atoms: carrierAtoms,
      });
      expect(module.children.some((node) => node.kind === "VarDecl")).toBe(true);
      expect(validateNode(module)).toBeUndefined();
    },
  );

  test("an imported Solid createMemo stays generic inside a component body", async () => {
    const module = await normalizeSource(
      `import { createMemo } from "solid-js";
export function Panel(props: {}) {
  const value = createMemo(async () => 1);
  return <Text>ok</Text>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const component = module.children.find((node) => node.kind === "ComponentDecl")!;
    const declaration = bodyDeclsOfForMemo(component)[0]!;
    expect(declaration.kind).toBe("VarDecl");
    expect(declaration.children[2]).toMatchObject({ kind: "Call" });
  });

  test("single-file capture indexing ignores unresolved relative imports beside a Solid memo alias", async () => {
    const module = await normalizeSource(
      `import { helper } from "./helper";
import { createMemo as solidMemo } from "solid-js";
export function Panel(props: {}) {
  const rows = solidMemo(() => [1]);
  return <Text>{JSON.stringify(rows())}</Text>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const component = module.children.find((node) => node.kind === "ComponentDecl")!;
    const declaration = bodyDeclsOfForMemo(component)[0]!;
    expect(declaration.kind).toBe("VarDecl");
    expect(declaration.children[2]?.children[0]).toMatchObject({
      kind: "Ident",
      atoms: ["solidMemo"],
    });
  });

  test("an ordinary module function named createMemo remains an ordinary declaration", async () => {
    const module = await normalizeSource(
      "function createMemo(value: unknown) { return value; }\n" +
        "const state = createMemo(() => 1);\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children.some((node) => node.kind === "VarDecl")).toBe(true);
    expect(declOf(module)).toMatchObject({ kind: "FuncDecl", atoms: ["createMemo"] });
  });

  test("an ordinary module function named effect remains an ordinary declaration", async () => {
    const module = await normalizeSource(
      "function effect(value: unknown) { return value; }\n" + "const state = effect(() => {});\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children.some((node) => node.kind === "VarDecl")).toBe(true);
  });

  test("an ordinary function named signal remains an ordinary Call", async () => {
    const module = await normalizeSource(
      "function signal(value: unknown) { return value; }\nconst state = signal(0);\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children.some((node) => node.kind === "VarDecl")).toBe(true);
  });

  test("an ordinary component-local createMemo function remains an ordinary declaration", async () => {
    const module = await normalizeSource(
      `export function Panel(props: {}) {
  function createMemo() { return () => 1; }
  const value = createMemo(() => 1);
  return <Text>ok</Text>;
}
`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const component = module.children.find((node) => node.kind === "ComponentDecl")!;
    expect(bodyDeclsOfForMemo(component).some((node) => node.kind === "FuncDecl")).toBe(true);
    expect(bodyDeclsOfForMemo(component).some((node) => node.kind === "VarDecl")).toBe(true);
  });

  test("unshadowed createMemo(async () => 1) is an ordinary VarDecl/Call", async () => {
    const module = await normalizeSource("const value = createMemo(async () => 1);\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(declOf(module).kind).toBe("VarDecl");
    expect(declOf(module).children[2]?.kind).toBe("Call");
  });

  test("rosters still name authored createMemo / effect spellings", () => {
    expect([...AUTHORED_DECLARATION_KINDS]).toEqual([
      "component",
      "signal",
      "createMemo",
      "effect",
      "entity",
      "fn",
      "class",
      "bind",
      "server-operation",
      "server-query",
      "enum",
    ]);
  });
});

function bodyDeclsOfForMemo(component: NormNode): readonly NormNode[] {
  return componentParts(component).block.children;
}

// The dialect is no longer gated on a per-project executor.
// `parseModuleToProto` used to refuse `createSignal(…)`, two-phase
// `createEffect(a, b)` and `keyed={false}` unless the caller passed
// `{ executor: "solid" }`; the option is gone and the Solid spellings are
// admitted on every parse. The former interpreter-refusal cases below are
// inverted rather than deleted, so a re-introduced gate fails here.
describe("ordinary native Solid calls", () => {
  test("tuple createSignal is one VarDecl with both binder names and round-trips", async () => {
    const src = 'const [draft, setDraft] = createSignal("");\n';
    const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = declOf(g);
    expect(decl.kind).toBe("VarDecl");
    expect(decl.children[0]?.children.map((child) => child.atoms[0])).toEqual([
      "draft",
      "setDraft",
    ]);
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toBe(src);
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(validateNode(g)).toBeUndefined();
  });

  test("setDraft(v) and setDraft(p => p + 1) are ordinary Calls", async () => {
    const value = await normalizeSource(
      "const [draft, setDraft] = createSignal(0);\nfunction bump() {\n  setDraft(1);\n}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const handler = value.children.find((c) => c.kind === "FuncDecl")!;
    const call = handler.children[2]!.children[0]!.children[0]!;
    expect(call.kind).toBe("Call");
    expect(call.children[0]!.kind).toBe("Ident");
    expect(call.children[0]!.atoms[0]).toBe("setDraft");
    expect(call.children[1]!.kind).toBe("Missing");
    expect(call.children[2]!.kind).toBe("NumLit");

    const updater = await normalizeSource(
      "const [draft, setDraft] = createSignal(0);\nfunction bump() {\n  setDraft((p) => p + 1);\n}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const updaterCall = updater.children.find((c) => c.kind === "FuncDecl")!.children[2]!
      .children[0]!.children[0]!;
    expect(updaterCall.children[0]!.atoms[0]).toBe("setDraft");
    expect(updaterCall.children[2]!.kind).toBe("Arrow");
  });

  test("two-phase createEffect is an ordinary Call with two runtime arguments", async () => {
    const src =
      "const watcher = createEffect(() => {\n  draft();\n}, () => {\n  setDraft(1);\n});\nconst [draft, setDraft] = createSignal(0);\n";
    const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = g.children.find((c) => c.kind === "VarDecl")!;
    expect(decl.children[0]?.atoms[0]).toBe("watcher");
    expect(decl.children[2]?.kind).toBe("Call");
    expect(decl.children[2]?.children.slice(2).map((child) => child.kind)).toEqual([
      "Arrow",
      "Arrow",
    ]);
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
  });

  test("createEffect(a, b) is admitted as ordinary source", async () => {
    const g = await normalizeSource("const watcher = createEffect(() => {}, () => {});\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(declOf(g).kind).toBe("VarDecl");
    expect(declOf(g).children[2]?.kind).toBe("Call");
  });

  test("effect(() => …) is an ordinary VarDecl/Call", async () => {
    const src = "const watcher = effect(() => {\n  draft();\n});\n";
    const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = declOf(g);
    expect(decl.kind).toBe("VarDecl");
    expect(decl.children[2]?.kind).toBe("Call");
    expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(src);
  });

  test("tuple createSignal is admitted as ordinary source", async () => {
    const g = await normalizeSource('const [draft, setDraft] = createSignal("");\n', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(declOf(g).kind).toBe("VarDecl");
    expect(declOf(g).children[0]?.children.map((child) => child.atoms[0])).toEqual([
      "draft",
      "setDraft",
    ]);
  });
});

describe("native evaluation timing — eager vs deferred captures", () => {
  const app = (imports: string, body: string): string =>
    `${imports}\nexport function App(props: {}) {\n${body}\n  return <Stack />;\n}\n`;

  const throwsCode = async (src: string): Promise<NormalizeError> => {
    try {
      await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    } catch (error) {
      if (error instanceof NormalizeError) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  const expectTdz = async (src: string, name = "later"): Promise<NormalizeError> => {
    const error = await throwsCode(src);
    expect(error.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
    expect(error.detail).toBe(
      `component body declaration \`${name}\` is used before it is declared; move its declaration above this one`,
    );
    expect(error.repair.id).toBe("use-component-body");
    return error;
  };

  test("createEffect compute is eager even with defer; apply/error bundle is deferred", async () => {
    await expectTdz(
      app(
        'import { createEffect } from "solid-js";',
        "  const watcher = createEffect(() => later, () => {}, { defer: true });\n  const later = 1;",
      ),
    );
    const deferred = await normalizeSource(
      app(
        'import { createEffect } from "solid-js";',
        "  const watcher = createEffect(() => 1, { effect: () => later, error: () => later });\n  const later = 1;",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deferred.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("default createRenderEffect compute and apply are eager", async () => {
    await expectTdz(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  createRenderEffect(() => later, () => {});\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  createRenderEffect(() => 1, () => later);\n  const later = 1;",
      ),
    );
  });

  test("createRenderEffect apply defers only under proven defer:true or schedule:true", async () => {
    const deferred = await normalizeSource(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  createRenderEffect(() => 1, () => later, { defer: true });\n  const later = 1;",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(deferred.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
    const scheduled = await normalizeSource(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  createRenderEffect(() => 1, () => later, { schedule: true });\n  const later = 1;",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(scheduled.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
    await expectTdz(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  createRenderEffect(() => later, () => {}, { defer: true });\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createRenderEffect } from "solid-js";',
        "  const options = { defer: true as boolean };\n  createRenderEffect(() => 1, () => later, options);\n  const later = 1;",
      ),
    );
  });

  test("onSettled, onCleanup, tracked, and reaction callbacks are deferred", async () => {
    const source = app(
      'import { onSettled, onCleanup, createTrackedEffect, createReaction } from "solid-js";',
      [
        "  onSettled(() => later);",
        "  onCleanup(() => later);",
        "  createTrackedEffect(() => later);",
        "  createReaction(() => later);",
        "  const later = 1;",
      ].join("\n"),
    );
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(module.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("createMemo compute defers only under exact literal lazy:true", async () => {
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        "  const value = createMemo(() => later);\n  const later = 1;",
      ),
    );
    const exactLazy = await normalizeSource(
      app(
        'import { createMemo } from "solid-js";',
        "  const value = createMemo(() => later, { lazy: true });\n  const later = 1;",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(exactLazy.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        "  const value = createMemo(() => later, { lazy: false });\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        "  const options = { lazy: true as boolean };\n  const value = createMemo(() => later, options);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        "  const extra = { lazy: true };\n  const value = createMemo(() => later, { ...extra });\n  const later = 1;",
      ),
    );
  });

  test("function-overload createSignal and createOptimistic follow proven lazy:true", async () => {
    await expectTdz(
      app(
        'import { createSignal } from "solid-js";',
        "  const [value, setValue] = createSignal(() => later);\n  const later = 1;",
      ),
    );
    const lazySignal = await normalizeSource(
      app(
        'import { createSignal } from "solid-js";',
        "  const [value, setValue] = createSignal(() => later, { lazy: true });\n  const later = 1;",
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(lazySignal.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
    await expectTdz(
      app(
        'import { createOptimistic } from "solid-js";',
        "  const [value, setValue] = createOptimistic(() => later);\n  const later = 1;",
      ),
    );
  });

  test("createProjection, createRevealOrder, and derived stores are eager", async () => {
    await expectTdz(
      app(
        'import { createProjection } from "solid-js";',
        "  const projected = createProjection(() => later, {});\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createRevealOrder } from "solid-js";',
        "  createRevealOrder(() => later);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createStore } from "solid-js";',
        "  const [store, setStore] = createStore((draft) => { draft.n = later; return draft; }, { n: 0 });\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createOptimisticStore } from "solid-js";',
        "  const [store, setStore] = createOptimisticStore((draft) => { draft.n = later; return draft; }, { n: 0 });\n  const later = 1;",
      ),
    );
  });

  test("loading and error boundary callbacks and option access are eager", async () => {
    await expectTdz(
      app(
        'import { createLoadingBoundary } from "solid-js";',
        "  const value = createLoadingBoundary(() => later, () => 0);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createLoadingBoundary } from "solid-js";',
        "  const value = createLoadingBoundary(() => 1, () => later);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createErrorBoundary } from "solid-js";',
        "  const value = createErrorBoundary(() => later, () => 0);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { createLoadingBoundary } from "solid-js";',
        "  const value = createLoadingBoundary(() => 1, () => 0, { on: later });\n  const later = 1;",
      ),
    );
  });

  test("createRoot, runWithOwner, and untrack callbacks are eager", async () => {
    await expectTdz(
      app(
        'import { createRoot } from "solid-js";',
        "  const value = createRoot(() => later);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { runWithOwner, getOwner } from "solid-js";',
        "  const value = runWithOwner(getOwner(), () => later);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import { untrack } from "solid-js";',
        "  const value = untrack(() => later);\n  const later = 1;",
      ),
    );
  });

  test("named alias and namespace access keep createMemo identity", async () => {
    await expectTdz(
      app(
        'import { createMemo as memo } from "solid-js";',
        "  const value = memo(() => later);\n  const later = 1;",
      ),
    );
    await expectTdz(
      app(
        'import * as Solid from "solid-js";',
        "  const value = Solid.createMemo(() => later);\n  const later = 1;",
      ),
    );
  });

  test("sync zero-parameter helper return and alias keep createMemo identity", async () => {
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  function factory() { return createMemo; }",
          "  const value = factory()(() => later);",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  const make = createMemo;",
          "  function factory() { return make; }",
          "  const value = factory()(() => later);",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  function factory() { const make = createMemo; return make; }",
          "  const value = factory()(() => later);",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  function factory() { return createMemo; }",
          "  const alias = factory;",
          "  const value = alias()(() => later);",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    const helperLazy = await normalizeSource(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  function factory() { return createMemo; }",
          "  const value = factory()(() => later, { lazy: true });",
          "  const later = 1;",
        ].join("\n"),
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(helperLazy.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("local and other-package createMemo lookalikes do not use the native lazy contract", async () => {
    await expectTdz(
      app(
        "",
        [
          "  function createMemo(compute: () => number, _options: { lazy?: boolean }) { return compute(); }",
          "  const value = createMemo(() => later, { lazy: true });",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "other-pkg";',
        "  const value = createMemo(() => later, { lazy: true });\n  const later = 1;",
      ),
    );
  });

  test("nested shadows and local callables keep TDZ and refuse lookalike identity", async () => {
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        ["  const value = (() => later)();", "  const later = 1;"].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        [
          "  function readLater() { return later; }",
          "  const value = readLater();",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import { createMemo } from "solid-js";',
        ["  if (true) {", "    const nested = later;", "    const later = 1;", "  }"].join("\n"),
      ),
    );
    await expectTdz(
      app(
        'import * as Solid from "solid-js";',
        [
          "  function createMemoLookalike(compute: () => number) { return compute(); }",
          "  const Solid = { createMemo: createMemoLookalike };",
          "  const value = Solid.createMemo(() => later);",
          "  const later = 1;",
        ].join("\n"),
      ),
    );
    const shadowedParam = await throwsCode(
      `import { createMemo } from "solid-js";\nexport function App(createMemo: (compute: () => number, options?: { lazy?: boolean }) => number) {\n  const value = createMemo(() => later, { lazy: true });\n  const later = 1;\n  return <Stack />;\n}\n`,
    );
    expect(shadowedParam.code).toBe("KST_COMPONENT_DECLARATION_FORM_INVALID");
    expect(shadowedParam.detail).toContain("`later` is used before it is declared");
  });

  test("lazy createMemo may capture a later object method", async () => {
    const module = await normalizeSource(
      `
    import { createMemo } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const value = createMemo(() => later.handler(), { lazy: true });
      const later = { handler: run };
      return <main />;
    }
  `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("a JSX event handler may capture a later const", async () => {
    const module = await normalizeSource(
      app("", "  const node = <Button onTap={() => later} />;\n  const later = 1;"),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("let is live after its declaration; assignment before let stays TDZ", async () => {
    const admitted = await normalizeSource(
      `
      export function App() {
        let input;
        const early = input;
        function bindInput(element) { input = element; }
        return <input ref={bindInput} />;
      }
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(admitted.children.some((child) => child.kind === "ComponentDecl")).toBe(true);

    await expectTdz(
      `
      export function App() {
        input = 1;
        let input;
        return <div>{input}</div>;
      }
    `,
      "input",
    );

    const afterDeclaration = await normalizeSource(
      `
      export function App() {
        let input;
        input = 1;
        return <div>{input}</div>;
      }
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(afterDeclaration.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  test("switch case tests see a later same-scope const as TDZ", async () => {
    await expectTdz(
      `
      import { same } from "pkg";
      export function App() {
        switch (0) {
          case same():
            break;
          case 1:
            const same = 0;
            break;
        }
        return <div />;
      }
    `,
      "same",
    );

    const withoutInnerConst = await normalizeSource(
      `
      import { same } from "pkg";
      export function App() {
        switch (0) {
          case same():
            break;
          case 1:
            break;
        }
        return <div />;
      }
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(withoutInnerConst.children.some((child) => child.kind === "ComponentDecl")).toBe(true);
  });

  describe("helper calls", () => {
    const helpers = (lines: readonly string[]): string =>
      app("", lines.map((line) => `  ${line}`).join("\n"));

    test("a helper chain walks each helper a bounded number of times, not once per call path", async () => {
      // At depth 40 any per-call-path walk would not finish.
      const depth = 40;
      const lines = [`const f${depth} = () => 1;`];
      for (let i = depth - 1; i >= 0; i--) {
        lines.push(`const f${i} = () => { f${i + 1}(); f${i + 1}(); };`);
      }
      let walks = 0;
      const host = globalThis as Record<string, unknown>;
      const previous = host.__karstWorkSinkV1;
      host.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "nf.lexical-analysis.function-walks") walks += amount;
        },
        span: () => {},
        mark: () => {},
      };
      try {
        await normalizeSource(helpers([...lines, "f0();"]), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        });
      } finally {
        host.__karstWorkSinkV1 = previous;
      }
      expect(walks).toBeGreaterThan(0);
      expect(walks).toBeLessThanOrEqual(8 * (depth + 1));
    });

    test.each([
      [
        "it gets different arguments",
        [
          "const apply = (f: () => unknown) => f();",
          "const a = () => 1;",
          "const b = () => later;",
          "apply(a);",
          "apply(b);",
        ],
      ],
      [
        "an outside binding was reassigned",
        [
          "const a = () => 1;",
          "const b = () => later;",
          "let f = a;",
          "const run = () => f();",
          "run();",
          "f = b;",
          "run();",
        ],
      ],
      [
        "an object field was reassigned",
        [
          "const a = () => 1;",
          "const b = () => later;",
          "const o = { f: a };",
          "const run = () => o.f();",
          "run();",
          "o.f = b;",
          "run();",
        ],
      ],
      [
        "its free name resolves to another binding",
        [
          "const read = () => later;",
          "const outer = () => { const later = 0; return read(); };",
          "outer();",
          "read();",
        ],
      ],
      [
        "the first call reassigned an outside binding",
        [
          "const a = () => 1;",
          "const b = () => later;",
          "let f = a;",
          "const pick = () => { f = b; };",
          "const run = () => f();",
          "pick();",
          "f = a;",
          "pick();",
          "run();",
        ],
      ],
    ])("a helper's second call refuses a setup-time read when %s", async (_label, lines) => {
      await expectTdz(helpers([...lines, "const later = 1;"]));
    });
  });
});

describe("compiled component callback props", () => {
  test.each([
    ["direct", 'const [selected, setSelected] = createSignal("");', "setSelected", false],
    [
      "alias",
      'const [selected, setSelected] = createSignal(""); const select = setSelected;',
      "select",
      false,
    ],
    ["nested JSX", 'const [selected, setSelected] = createSignal("");', "setSelected", true],
    ["module binding", "", "setSelected", false],
    ["lexical shadow", "const setSelected = (value: string) => value;", "setSelected", false],
  ])(
    "preserves the %s callback reference through canonical and wire roundtrips",
    async (name, setup, callback, nested) => {
      const source = `
      import { createSignal } from "solid-js";
      ${name === "module binding" ? 'const [selected, setSelected] = createSignal("");' : ""}
      function Child(props: { select: (value: string) => unknown }) {
        return <button onClick={() => props.select("selected")}>Select</button>;
      }
      export function App() {
        ${setup}
        return ${nested ? `<div>{true ? <Child select={${callback}} /> : <div />}</div>` : `<Child select={${callback}} />`};
      }
    `;
      const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const prop = nodesOfKind(module, "Attr").find((node) => node.atoms[0] === "select")!;
      expect(prop.children[0]!.kind).toBe("Ident");
      expect(prop.children[0]!.atoms[0]).toBe(callback);
      expect(
        deepEqualNode(
          await normalizeSource(
            printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
          module,
        ),
      ).toBe(true);
      expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
      expect(() => validateNode(module)).not.toThrow();
    },
  );

  test.each([
    ["a destructured", "{ renderItem }: { renderItem: () => string }", "renderItem()"],
    ["a props", "props: { renderItem: () => string }", "props.renderItem()"],
  ])(
    "calls %s function-valued prop as a JSX child and round-trips",
    async (_label, param, child) => {
      const module = await normalizeSource(
        `export function Row(${param}) { return <li>{${child}}</li>; }`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toContain(`{${child}}`);
      expect(
        deepEqualNode(
          await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
          module,
        ),
      ).toBe(true);
      expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
      expect(() => validateNode(module)).not.toThrow();
    },
  );

  test("preserves a setter-valued native condition and refuses an unresolved callback", async () => {
    const module = await normalizeSource(
      `
      import { createSignal } from "solid-js";
      export function App() {
        const [selected, setSelected] = createSignal("");
        return <Show when={setSelected}><div /></Show>;
      }
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "when={setSelected}",
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
    expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
    await expect(
      normalizeSource(
        `
      function Child(props: { select: unknown }) { return <div />; }
      export function App() { return <Child select={missingCallback} />; }
    `,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
  });

  test("a child setup call still invokes the exact passed callback after canonical printing", async () => {
    // Compiled component setup may invoke a setter; transferring it must neither
    // erase that call nor invoke the callback at the parent prop evaluation.
    const source = `
      function Child(props: { select: (value: string) => unknown }) {
        props.select("selected");
        return <div />;
      }
      export function App() {
        const [selected, setSelected] = createSignal("");
        return <Child select={setSelected} />;
      }
    `;
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const execute = (text: string): readonly string[] => {
      const trace: string[] = [];
      const setter = (value: string): string => {
        trace.push(value);
        return value;
      };
      const exports = {
        App: () => {
          throw new Error("App was not emitted");
        },
      };
      const js = ts.transpileModule(text, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, jsxFactory: "h" },
      }).outputText;
      runInNewContext(js, {
        exports,
        createSignal: () => [() => "", setter],
        h: (tag: unknown, props: { select?: unknown }) => {
          if (typeof tag !== "function") return {};
          expect(trace).toEqual([]);
          expect(props.select).toBe(setter);
          return tag(props);
        },
      });
      exports.App();
      return trace;
    };
    expect(execute(source)).toEqual(["selected"]);
    expect(execute(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }))).toEqual([
      "selected",
    ]);
  });

  test("retains the browser FormData constructor in a compiled form handler", async () => {
    const module = await normalizeSource(
      `
      export function App() {
        return <form onSubmit={(event: SubmitEvent) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget as HTMLFormElement);
          console.log(fields.get("title"));
        }}><input name="title" /></form>;
      }
    `,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "new FormData(",
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
    expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
  });
});

describe("native result provenance across project reconstruction", () => {
  test("synthesized runtime+typeof imports do not steal Solid value authority", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/model.ts",
          source: 'export const Task = { title: "ready" };\n',
        },
        {
          path: "app/main.tsx",
          source: [
            'import { createSignal } from "solid-js";',
            "const [count, setCount] = createSignal(1);",
            "export function load() { return Task; }",
            "export function inspect(value: typeof Task) { return value; }",
            "const root = <Text>{count() + 1}</Text>;",
            "",
          ].join("\n"),
        },
      ],
      // The Task import is synthesized by the opt-in import repair.
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
        autoRepair: true,
      },
    );
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(main.imports).toEqual([
      { local: "createSignal", imported: "createSignal", specifier: "solid-js" },
      { local: "Task", imported: "Task", specifier: "./model.ts" },
    ]);
    expect(main.nf.children.some((child) => child.kind === "ImportDecl")).toBe(true);
    const printed = printProject(project);
    const reparsed = await normalizeProjectModules(
      printed.map(({ path, text }) => ({ path, source: text })),
      {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
      },
    );
    expect(await projectIdOf(reparsed)).toBe(await projectIdOf(project));
  });

  test("a synthesized lookalike createSignal admits as ordinary JS, not a native result", async () => {
    const project = await normalizeProjectModulesRaw(
      [
        {
          path: "app/lib.ts",
          source:
            "export function createSignal(value: number) { return [() => value, (next: number) => next] as const; }\n",
        },
        {
          path: "app/main.tsx",
          source: [
            'import { createSignal } from "./lib";',
            "export function inspect(value: typeof createSignal) { return value; }",
            "const [count, setCount] = createSignal(1);",
            "const root = <Text>{count() + 1}</Text>;",
            "",
          ].join("\n"),
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const main = project.files.find((file) => file.path === "app/main.tsx")!;
    expect(nodesOfKind(main.nf, "SignalDecl")).toHaveLength(0);
    expect(
      nodesOfKind(main.nf, "Call").some((call) =>
        call.children.some((child) => child.kind === "Ident" && child.atoms[0] === "createSignal"),
      ),
    ).toBe(true);
  });
});

describe("solid-component-results future-green matrix — normalized component values", () => {
  test("empty, bare-return, and value-return components retain one canonical Block", async () => {
    const module = await normalizeSource(
      "function Empty() {}\n" +
        "function Stop() { return; }\n" +
        "function Value(props: { label: string }) { return props.label; }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const components = module.children.filter((node) => node.kind === "ComponentDecl");
    expect(
      components.map((node) => componentParts(node).block.children.map((child) => child.kind)),
    ).toEqual([[], ["Return"], ["Return"]]);
    // A bare `return;` stores its absent value as `Missing` and prints back as `return;`.
    expect(
      componentParts(components[1]!).block.children[0]!.children.map((child) => child.kind),
    ).toEqual(["Missing"]);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "  return;\n",
    );
    expect(componentParts(components[2]!).block.children[0]!.children[0]!.kind).toBe("PropRead");
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });
  test("nested component and module-scope fragments round-trip", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" + "  return <><Text>one</Text><><Text>two</Text></></>;\n" + "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const component = module.children[0]!;
    const returned = componentParts(component).block.children[0]!.children[0]!;
    expect(returned.kind).toBe("Fragment");
    expect(returned.children.some((child) => child.kind === "Fragment")).toBe(true);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
    const root = await normalizeSource("const root = <><Text>one</Text></>;\n", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(
      deepEqualNode(
        await normalizeSource(printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        root,
      ),
    ).toBe(true);
  });

  test("a Fragment in a component view-valued attribute round-trips", async () => {
    const module = await normalizeSource(
      'import { createSignal } from "solid-js";\n' +
        "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  return <Show when={open()} fallback={<><Text>x</Text></>}><Text>y</Text></Show>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const fragments = ((walk: (node: NormNode) => NormNode[]): NormNode[] => walk(module))(
      function walk(node): NormNode[] {
        return [...(node.kind === "Fragment" ? [node] : []), ...node.children.flatMap(walk)];
      },
    );
    expect(fragments).toHaveLength(1);
    expect(
      deepEqualNode(
        await normalizeSource(
          withSolidCreateSignalImport(
            printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          ),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
        module,
      ),
    ).toBe(true);
    await expect(
      normalizeSource("const root = <Show fallback={<></>}><Text>x</Text></Show>;\n", {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ).resolves.toBeDefined();
  });

  test("a Fragment in a user-component attribute round-trips as a component value", async () => {
    const module = await normalizeSource(
      "function Slot(props: { content: unknown }) { return <Stack />; }\n" +
        "function Panel() { return <Slot content={<><Text>x</Text></>} />; }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("platform key selectors reject Element and Fragment results identically", async () => {
    const source = (result: string) =>
      "function Panel() {\n" +
      "  const items = createMemo(() => []);\n" +
      `  return <For each={items()} keyed={(item) => ${result}}>{(item) => <Text>{item}</Text>}</For>;\n` +
      "}\n";
    const errorOf = (result: string) =>
      normalizeSource(source(result), { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (error: unknown) => error as NormalizeError,
      );
    const elementError = await errorOf("<Text />");
    const fragmentError = await errorOf("<></>");
    expect(fragmentError).toMatchObject({
      code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      detail: elementError?.detail,
    });
  });
  test("component JSX remains a value through a local and a nested client callable", async () => {
    const module = await normalizeSource(
      "function Panel(props: { label: string }) {\n" +
        "  const local = <Text>{props.label}</Text>;\n" +
        "  const render = (item: string) => <Stack>{local}<Text>{item}</Text></Stack>;\n" +
        "  return render(props.label);\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const block = componentParts(module.children[0]!).block;
    expect(block.children.map((child) => child.kind)).toEqual(["VarDecl", "VarDecl", "Return"]);
    expect(block.children[0]!.children[2]!.kind).toBe("Element");
    expect(block.children[1]!.children[2]!.kind).toBe("Arrow");
    const containsElement = (node: NormNode): boolean =>
      node.kind === "Element" || node.children.some(containsElement);
    expect(containsElement(block.children[1]!)).toBe(true);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("component call, array, and object values retain nested JSX", async () => {
    const module = await normalizeSource(
      "function choose(first: unknown, second: unknown) { return first; }\n" +
        "function Panel() {\n" +
        "  const chosen = choose(<Text>one</Text>, <></>);\n" +
        "  return <Stack content={[chosen, { fallback: <></> }]} direct={[<Text>two</Text>]} />;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const panel = module.children.find(
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Panel",
    )!;
    const find = (node: NormNode, kind: string): NormNode | undefined =>
      node.kind === kind ? node : node.children.map((child) => find(child, kind)).find(Boolean);
    const call = find(componentParts(panel).block, "Call")!;
    expect(call.kind).toBe("Call");
    expect(Call.args(call as NormNode & { kind: "Call" }).map((child) => child.kind)).toEqual([
      "Element",
      "Fragment",
    ]);
    expect(find(componentParts(panel).block, "ArrayLit")).toBeDefined();
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("component JSX children retain function, object, and Promise values", async () => {
    const module = await normalizeSource(
      "const Promise = { resolve: (value: unknown) => value };\n" +
        "function Panel() {\n" +
        "  return <Stack>{() => 1}{{ view: <Text>object</Text> }}{Promise.resolve(<Text>promise</Text>)}</Stack>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const panel = module.children.find((node) => node.kind === "ComponentDecl")!;
    const block = componentParts(panel).block;
    const collectKinds = (node: NormNode): string[] => [
      node.kind,
      ...node.children.flatMap(collectKinds),
    ];
    const kinds = collectKinds(block);
    expect(kinds).toContain("Arrow");
    expect(kinds).toContain("ObjectLit");
    expect(kinds.filter((kind) => kind === "Element")).toHaveLength(3);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a component intrinsic ordinary attribute round-trips an Arrow value", async () => {
    const module = await normalizeSource(
      "function Panel() { return <div render={() => 1} />; }\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(nodesOfKind(module, "Arrow")).toHaveLength(1);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a nested client callable parameter resolves inside its rendered attribute", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  return ((item: string) => <Text label={item.trim()} />)('x');\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a map callback parameter resolves inside its rendered attribute", async () => {
    const module = await normalizeSource(
      "function Panel(props: { items: string[] }) {\n" +
        "  return <Stack>{props.items.map((item) => <Text label={item.trim()} />)}</Stack>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a for-of binder shadows signal and element identities across its complete loop scope", async () => {
    const signal = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  for (const setOpen of setOpen) {}\n" +
        "  return <Text>{open()}</Text>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(signal, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        signal,
      ),
    ).toBe(true);

    const element = await normalizeSource(
      "const root = <Text />;\n" +
        "function Panel() {\n" +
        "  for (const root of root) {}\n" +
        "  return <Box />;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(
          printModule(element, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
        element,
      ),
    ).toBe(true);
  });

  test("a for-of binder shadows a component setter on a handler iterable RHS", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  function handle() { for (const setOpen of []) { setOpen(); } }\n" +
        "  return <Button onTap={handle}>{open()}</Button>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a catch binder shadows a component setter throughout its catch block", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  function handle() { try {} catch (setOpen) { setOpen(); } }\n" +
        "  return <Button onTap={handle}>{open()}</Button>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("scalar component returns of ordinary setter calls round-trip", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  return setOpen(true);\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("callable parameter defaults may mention ordinary setter calls", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  return ((value = setOpen(true)) => value)();\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a nested callable parameter shadows a component setter in rendered handlers", async () => {
    const module = await normalizeSource(
      "function invoke(value: unknown) { return value; }\n" +
        "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  return invoke((setOpen: () => void) => <Button onTap={() => setOpen()} />);\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a module-scope element is a component value in every position", async () => {
    const expressions = [
      "<Box>{root}</Box>",
      "<Box>{function () { return root; }}</Box>",
      "root",
      "[root]",
      "choose(root)",
      "({ view: root })",
    ];
    for (const expression of expressions) {
      const module = await normalizeSource(
        "const root = <Text />;\n" +
          "function choose(value: unknown) { return value; }\n" +
          `function Panel() { return ${expression}; }\n`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(
        deepEqualNode(
          await normalizeSource(
            printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
          module,
        ),
        expression,
      ).toBe(true);
    }
  });

  test("conditional and logical JSX values round-trip as component children", async () => {
    const module = await normalizeSource(
      "function Panel(props: { open: boolean }) {\n" +
        "  return <Stack>{props.open ? <Text>yes</Text> : <></>}{props.open && <Text>shown</Text>}</Stack>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const block = componentParts(module.children[0]!).block;
    expect(nodesOfKind(block, "Cond")).toHaveLength(1);
    expect(nodesOfKind(block, "Logical")).toHaveLength(1);
    expect(nodesOfKind(block, "Fragment")).toHaveLength(1);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("nested JSX in a component value preserves ordinary native Show conditions", async () => {
    const module = await normalizeSource(
      "function ordinary() { return true; }\n" +
        "function Panel() {\n" +
        "  return <Stack content={[<Show when={ordinary()}><Text>x</Text></Show>]} />;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "when={ordinary()}",
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
    expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
  });

  test("a handler inside nested component JSX keeps its write position", async () => {
    const module = await normalizeSource(
      "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  return <Stack content={[<Button onTap={() => setOpen(true)}>open</Button>]} />;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("a nested handler return is not an enclosing component result", async () => {
    const module = await normalizeSource(
      'import { createSignal } from "solid-js";\n' +
        "function Panel() {\n" +
        "  const [open, setOpen] = createSignal(false);\n" +
        "  function handle() { return setOpen(true); }\n" +
        "  return <Button onTap={handle}>{open()}</Button>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });

  test("an early conditional return and its successor return retain authored control flow", async () => {
    const module = await normalizeSource(
      "function Panel(props: { open: boolean }) {\n" +
        "  if (props.open) {\n" +
        "    const message = 'open';\n" +
        "    return <Text label={message.trim()}>open</Text>;\n" +
        "  }\n" +
        "  return <Text>closed</Text>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const block = componentParts(module.children[0]!).block;
    expect(block.children.map((child) => child.kind)).toEqual(["If", "Return"]);
    const countReturns = (node: NormNode): number =>
      (node.kind === "Return" ? 1 : 0) +
      node.children.reduce((count, child) => count + countReturns(child), 0);
    expect(countReturns(block)).toBe(2);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.match(/return /g)).toHaveLength(2);
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        module,
      ),
    ).toBe(true);
  });

  test("an early loop return and its successor return round-trip without synthesis", async () => {
    const source =
      "function Panel(props: { items: string[] }) {\n" +
      "  for (const item of props.items) {\n" +
      "    if (item) return <Text label={item.trim()}>{item}</Text>;\n" +
      "  }\n" +
      "  return <Text>none</Text>;\n" +
      "}\n";
    const module = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const block = componentParts(module.children[0]!).block;
    expect(block.children.map((child) => child.kind)).toEqual(["ForOf", "Return"]);
    expect(nodesOfKind(block, "Return")).toHaveLength(2);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.match(/return /g)).toHaveLength(2);
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        module,
      ),
    ).toBe(true);
  });

  test("switch branch returns round-trip without a synthetic successor", async () => {
    const module = await normalizeSource(
      "function Panel(props: { value: string }) {\n" +
        "  switch (props.value) {\n" +
        "    case 'a': const message = 'a'; return <Text label={message.trim()}>a</Text>;\n" +
        "    default: return <Text>other</Text>;\n" +
        "  }\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const block = componentParts(module.children[0]!).block;
    expect(block.children.map((child) => child.kind)).toEqual(["SwitchStmt"]);
    expect(nodesOfKind(block, "Return")).toHaveLength(2);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.match(/return /g)).toHaveLength(2);
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        module,
      ),
    ).toBe(true);
  });

  test("try, catch, and finally returns retain their authored positions", async () => {
    const module = await normalizeSource(
      "function Panel(props: { fail: boolean; final: boolean }) {\n" +
        "  try {\n" +
        "    if (props.fail) throw new Error('x');\n" +
        "    return <Text>ok</Text>;\n" +
        "  } catch (error) {\n" +
        "    return <Text label={error.message}>{error}</Text>;\n" +
        "  } finally {\n" +
        "    if (props.final) return <Text>final</Text>;\n" +
        "  }\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const block = componentParts(module.children[0]!).block;
    expect(block.children.map((child) => child.kind)).toEqual(["Try"]);
    expect(nodesOfKind(block, "Return")).toHaveLength(3);
    const printed = printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed.match(/return /g)).toHaveLength(3);
    expect(
      deepEqualNode(
        await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS }),
        module,
      ),
    ).toBe(true);
  });
  test("a nested callable parameter shadows the printable prop local", async () => {
    const module = await normalizeSource(
      "function Panel(props: { label: string }) {\n" +
        "  const render = (props: string) => <Text>{props}</Text>;\n" +
        "  return <Stack>{render(props.label)}</Stack>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const collect = (node: NormNode, kind: string): NormNode[] => [
      ...(node.kind === kind ? [node] : []),
      ...node.children.flatMap((child) => collect(child, kind)),
    ];
    expect(collect(module, "PropRead").map((node) => node.atoms)).toEqual([["label"]]);
    expect(collect(module, "Ident").some((node) => node.atoms[0] === "props")).toBe(true);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);

    const forged = ((rewrite: (node: NormNode) => NormNode): NormNode => rewrite(module))(
      function rewrite(node): NormNode {
        if (node.kind === "Ident" && node.atoms[0] === "props") {
          return { ...node, kind: "PropRead", atoms: ["label"], children: [] };
        }
        return { ...node, children: node.children.map(rewrite) };
      },
    );
    expect(() => validateNode(forged)).toThrowError(/KST_MALFORMED_WIRE_INPUT.*shadowed/);
    expect(() => printModule(forged, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toThrowError(
      expect.objectContaining({ code: "KST_INTERNAL_FAULT" }),
    );
  });

  test("component prop capability follows function, block, catch, loop, and template shadows", async () => {
    const module = await normalizeSource(
      "function Panel({ item }: { item: string }) {\n" +
        "  const items = createMemo(() => []);\n" +
        "  const render = (item: string) => <Text>{item}</Text>;\n" +
        "  if (true) { const item = 'block'; item; }\n" +
        "  try {} catch (item) { item; }\n" +
        "  for (const item of [item]) { item; }\n" +
        "  return <For each={items()} label={item}>{(item) => <Text>{item}</Text>}</For>;\n" +
        "}\n",
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    const collect = (node: NormNode, kind: string): NormNode[] => [
      ...(node.kind === kind ? [node] : []),
      ...node.children.flatMap((child) => collect(child, kind)),
    ];
    // One outer destructured-prop read and one independent template-item read.
    expect(collect(module, "PropRead").map((node) => node.atoms)).toEqual([["item"], ["item"]]);
    expect(
      collect(module, "Ident").filter((node) => node.atoms[0] === "item").length,
    ).toBeGreaterThan(3);
    expect(
      deepEqualNode(
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
        module,
      ),
    ).toBe(true);
  });
});

describe("component declared return type", () => {
  test("a zero-parameter component keeps its return-type annotation through print and wire", async () => {
    const src = 'export function App(): string {\n  return "hello";\n}\n';
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = module.children[0]!;
    const parts = componentParts(decl);
    expect(parts.params).toBeNull();
    expect(typeText(parts.returnType!)).toBe("string");
    expect(decl.children.map((child) => child.kind)).toEqual([
      "Missing",
      "TypeAnn",
      "Block",
      "Missing",
      "Missing",
      "Missing",
    ]);
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(src);
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
    validateNode(module);
    expect(deepEqualNode(decode(encode(module)), module)).toBe(true);
  });

  test("the annotation sits between the props parameter and the body", async () => {
    const src =
      "export function Title(props: { title: string }): string {\n  return props.title;\n}\n";
    const module = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
    const decl = module.children[0]!;
    const parts = componentParts(decl);
    expect(decl.children.map((child) => child.kind)).toEqual([
      "ComponentPropsParam",
      "TypeAnn",
      "Block",
      "Missing",
      "Missing",
      "Missing",
    ]);
    expect(parts.block).toBe(decl.children[2]);
    // The props type literal has its own canonical multi-line spelling.
    expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
      "}): string {\n  return props.title;\n}",
    );
    expect(
      (
        await normalizeSource(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        })
      ).id,
    ).toBe(module.id);
  });

  test("an unannotated component keeps its exact child layout and a distinct id", async () => {
    const plain = await normalizeSource('export function App() {\n  return "hello";\n}\n', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const annotated = await normalizeSource(
      'export function App(): string {\n  return "hello";\n}\n',
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(plain.children[0]!.children.map((child) => child.kind)).toEqual([
      "Missing",
      "Missing",
      "Block",
      "Missing",
      "Missing",
      "Missing",
    ]);
    expect(componentParts(plain.children[0]!).returnType).toBeNull();
    expect(annotated.id).not.toBe(plain.id);
  });
});

describe("writes in Show render callbacks", () => {
  const app = (callback: string): string => `
    import { createSignal, Show } from "solid-js";
    export function App() {
      const [row, setRow] = createSignal({ id: "a" });
      const [message, setMessage] = createSignal("");
      return <Show when={row()}>{${callback}}</Show>;
    }
  `;

  test("a handler arrow nested in the callback, including under a fallback, is bind position", async () => {
    const module = await normalizeSource(
      app(
        `(current) => <section><Show when={message()} fallback={<button onClick={async () => { if (!confirm("Remove?")) return; try { location.href = "/"; } catch (error) { setMessage(String(error)); } }}>Delete</button>}><button onClick={() => setRow({ id: current().id })}>Reset</button></Show></section>`,
      ),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    );
    expect(module.kind).toBe("Module");
  });
});
