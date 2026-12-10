import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
/**
 * Rung-1.5 expression-lift derive/Tier-0. Fixtures:
 * `packages/nf-transform/test/fixtures/rung15/`. KST_INLINE_HANDLER_INVALID.
 * Forged free identifiers and callees through `deriveModuleFromNorm` refuse
 * KST_INLINE_HANDLER_INVALID (user fault, `fix-lifted-node`); a forged root content id stays a
 * retained source occurrence and does not throw.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  assignIds,
  authenticatedAuthoredSourceOccurrencesOf,
  memoLiftName,
  handlerLiftName,
  normalizeProjectModules,
  normalizeSource,
  printModule,
} from "@karst/nf-transform";
import { buildDeclIndex, nodeOf, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { ComponentDecl, Element } from "@karst/nf-core/nodes";
import { ViewStateError } from "../src/diagnostics";
import { derive, deriveModuleFromNorm } from "../src/module";
import { deriveProject } from "../src/project-derive";
import {
  D13_NESTED_SOURCE,
  D13_OUTER_SOURCE,
  HANDLER_AUTHORING_PINS,
  handlerAuthoringSources,
} from "./fixtures/solid-handler-authoring";
import { retainedCompiledCallableNodesOf } from "./retained-closure-test-support.js";
import { authoredOccurrencesOf } from "./support/authored-occurrences.js";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "..", "..", "nf-transform", "test", "fixtures", "rung15");

/** The body Block of a ComponentDecl. */
function componentBody(node: NormNode): NormNode {
  if (!ComponentDecl.is(node)) throw new Error(`expected ComponentDecl, got ${node.kind}`);
  return ComponentDecl.body(node);
}
const readFixture = (...segs: string[]) => readFileSync(join(FIX, ...segs), "utf8");
const MAIN = "app/main.tsx";
const ADMITS_SOLID = {
  admitsVehicleSpecifier: (specifier: string): boolean => specifier === "solid-js",
};

/** Minimal proto-shaped tree (assignIds accepts pre-id protos). */
type Protoish = {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly Protoish[];
};
const p = (
  kind: string,
  atoms: readonly string[] = [],
  children: readonly Protoish[] = [],
): Protoish => ({ kind, atoms, children });

const FORGE = JSON.parse(readFileSync(join(FIX, "invalid", "forged-c-id.forge.json"), "utf8")) as {
  readonly claimedIdentity: string;
  readonly forgedRootContentId: string;
  readonly expressionBodyPin: string;
};

/** Find bind-position Arrows under on[A-Z] attrs. */
const bindArrows = (g: NormNode): NormNode[] => {
  const out: NormNode[] = [];
  const walk = (n: NormNode): void => {
    if (n.kind === "Attr" && /^on[A-Z]/.test(n.atoms[0] ?? "")) {
      const v = n.children[0];
      if (v?.kind === "Arrow") out.push(v);
    }
    for (const c of n.children) walk(c);
  };
  walk(g);
  return out;
};

/** First Attr value by name. */
const firstAttrValue = (g: NormNode, name: string): NormNode | undefined => {
  let hit: NormNode | undefined;
  const walk = (n: NormNode): void => {
    if (hit) return;
    if (n.kind === "Attr" && n.atoms[0] === name) {
      hit = n.children[0];
      return;
    }
    for (const c of n.children) walk(c);
  };
  walk(g);
  return hit;
};

/** First non-Attr/Element/JsxText expression child under an Element (Text child expr). */
const firstExprChild = (g: NormNode): NormNode | undefined => {
  let hit: NormNode | undefined;
  const walk = (n: NormNode): void => {
    if (hit) return;
    if (Element.is(n)) {
      for (const c of Element.content(n)) {
        if (c.kind !== "Element" && c.kind !== "JsxText" && c.kind !== "Arrow") {
          hit = c;
          return;
        }
        walk(c);
        if (hit) return;
      }
      return;
    }
    for (const c of n.children) walk(c);
  };
  walk(g);
  return hit;
};

describe("expression-lift", () => {
  // ── Projection + sharing ──────────────────────────────────
  describe("arrow-basic derives a lifted handler under __h_", () => {
    test("retains one admitted callable occurrence without a projected handler", async () => {
      const module = await derive(readFixture("arrow-basic", "app", "main.tsx"));
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...module.admittedClosures.values()].some((row) => row.occurrence.role === "callable"),
      ).toBe(true);
    });

    test("retains a typed bind arrow in its source scope", async () => {
      const module = await derive(
        [
          'import { createSignal } from "solid-js";',
          "export function TodoRow(props: { todo: { id: string; title: string } }) {",
          '  const [title, setTitle] = createSignal("");',
          "  return <Input value={title()} onCommit={(next: string) => setTitle(next)} />;",
          "}",
          "",
        ].join("\n"),
      );
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].some((node) => node.kind === "Arrow"),
      ).toBe(true);
    });
  });

  describe("expr-basic derives lifted memos under __m_ for both read sites", () => {
    test("retains both expression reads without projected memo identities", async () => {
      const module = await derive(readFixture("expr-basic", "app", "main.tsx"));
      expect([...module.liftedNodes]).toEqual([]);
      const retained = [...(module.retainedCompiledExpressions ?? [])];
      expect(retained.some((node) => node.kind === "Unary")).toBe(true);
      expect(retained.some((node) => node.kind === "Binary")).toBe(true);
    });
  });

  describe("expr-dedup projects ONE computed node for the shared expression (dedup-one-node)", () => {
    test("retains identical read occurrences independently", async () => {
      const module = await derive(readFixture("expr-dedup", "app", "main.tsx"));
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].filter((node) => node.kind === "Binary"),
      ).toHaveLength(2);
    });
  });

  describe("toplevel lifted handler takes file#__h_<hash> and lifted memo takes file#__m_<hash> (file-scoped private identity)", () => {
    test("module-scope JSX takes no lift identities or binding rows", async () => {
      const module = await derive(readFixture("toplevel", "app", "main.tsx"));
      expect([...module.liftedNodes]).toEqual([]);
      expect(module.bindings).toEqual([]);
    });
  });

  // ── Derive-side admission only (KST_INLINE_HANDLER_INVALID) ────────────────────
  /** Deep-clone NF, optionally rewriting Ident atoms; re-assign content ids. */
  const cloneRewriteIdents = async (
    root: NormNode,
    rewrite: (name: string) => string,
  ): Promise<NormNode> => {
    const strip = (n: NormNode): Protoish => ({
      kind: n.kind,
      atoms: n.atoms.map((a) => (n.kind === "Ident" ? rewrite(a) : a)),
      children: n.children.map(strip),
    });
    return (await assignIds(strip(root) as Parameters<typeof assignIds>[0])) as NormNode;
  };

  /** Rewrite only call-target identifiers, leaving ordinary pattern binders intact. */
  const cloneRewriteCallCallees = async (
    root: NormNode,
    rewrite: (name: string) => string,
  ): Promise<NormNode> => {
    const strip = (n: NormNode, callCallee = false): Protoish => ({
      kind: n.kind,
      atoms: callCallee && n.kind === "Ident" ? n.atoms.map(rewrite) : [...n.atoms],
      children: n.children.map((child, index) => strip(child, n.kind === "Call" && index === 0)),
    });
    return (await assignIds(strip(root) as Parameters<typeof assignIds>[0])) as NormNode;
  };

  describe("KST_INLINE_HANDLER_INVALID: a lifted body whose free reference resolves to no declaration in scope fails closed at derive", () => {
    test("forged free Ident in a bind Arrow past NF refuses KST_INLINE_HANDLER_INVALID unresolved-ref", async () => {
      // Honest source cannot carry an unbound free Ident (KST_UNRESOLVED_IDENTIFIER at graph).
      // Hostile path: clone-rewrite the free Ident to a name with no binder,
      // re-assign content ids (provenance clean); derive does not re-admit.
      const src = [
        "function a() {}",
        "export function App() { return <Text onTap={() => a()} />; }",
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "a" ? "noSuchDecl" : name,
      );

      const thrown = await deriveModuleFromNorm(src, forged, MAIN, {}).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(ViewStateError);
      expect((thrown as ViewStateError).code).toBe("KST_INLINE_HANDLER_INVALID");
      expect((thrown as ViewStateError).fault).toBe("user");
      expect((thrown as ViewStateError).repair?.id).toBe("fix-lifted-node");
      expect((thrown as ViewStateError).repair?.params).toMatchObject({
        reason: "unresolved-ref",
        name: "noSuchDecl",
      });
    });
  });

  describe("KST_INLINE_HANDLER_INVALID: a lifted body referencing a binding outside its lexical scope (component-internal name from top level / sibling component's internal) fails closed at derive", () => {
    test("component body capturing a sibling component's internal name refuses KST_INLINE_HANDLER_INVALID", async () => {
      // `secret` is bound only inside Other; Card's handler must not see it.
      const src = [
        'import { createSignal } from "solid-js";\nexport function Other(props: { label: string }) {',
        "  const [secret, setSecret] = createSignal(false);",
        "  return <Text>{props.label}</Text>;",
        "}",
        "export function Card(props: { label: string }) {",
        "  const [flag, setFlag] = createSignal(false);",
        "  return <Text onTap={() => setFlag(true)}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteCallCallees(honest, (name) =>
        name === "setFlag" ? "secret" : name,
      );
      const thrown = await deriveModuleFromNorm(src, forged, MAIN, {}).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(ViewStateError);
      expect((thrown as ViewStateError).code).toBe("KST_INLINE_HANDLER_INVALID");
      expect((thrown as ViewStateError).repair?.params).toMatchObject({
        reason: "unresolved-ref",
        name: "secret",
      });
    });
  });

  describe("KST_INLINE_HANDLER_INVALID: bare contract-prop name is NOT a free binder — must be props.x or destructured alias", () => {
    test("lifted body with bare prop name (annotated props) refuses KST_INLINE_HANDLER_INVALID unresolved-ref", async () => {
      // Honest source uses `props.label` (PropRead). Hostile path: rewrite the
      // free Ident `setFlag` in a lifted handler to the bare contract-prop name
      // `label` — must NOT resolve as bound (was wrongly admitted before).
      const src = [
        'import { createSignal } from "solid-js";\nexport function Card(props: { label: string }) {',
        "  const [flag, setFlag] = createSignal(false);",
        "  return <Text onTap={() => setFlag(true)}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteCallCallees(honest, (name) =>
        name === "setFlag" ? "label" : name,
      );
      const thrown = await deriveModuleFromNorm(src, forged, MAIN, {}).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(ViewStateError);
      expect((thrown as ViewStateError).code).toBe("KST_INLINE_HANDLER_INVALID");
      expect((thrown as ViewStateError).repair?.params).toMatchObject({
        reason: "unresolved-ref",
        name: "label",
      });
    });
  });

  describe("language-value Idents NaN / Infinity admit in lifted bodies", () => {
    test("honest lifted body referencing NaN and Infinity admits", async () => {
      const withLang =
        'import { createSignal } from "solid-js";\nconst [x, setX] = createSignal(0);\n' +
        "const root = <Text onTap={() => { setX(NaN); setX(Infinity); }} />;\n";
      const module = await derive(withLang);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].some((node) => node.kind === "Arrow"),
      ).toBe(true);
      expect(
        [...module.admittedClosures.values()].some((row) => row.occurrence.role === "callable"),
      ).toBe(true);
    });
  });

  describe("compiled-handler ambient Promise is lexical-first", () => {
    test("a retained local Promise shadow stays in compiled scope", async () => {
      const source = [
        "function compute() { return {}; }",
        "const Promise = compute();",
        "const root = <button onClick={async () => { await Infinity; }} />;",
        "",
      ].join("\n");
      const honest = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "Infinity" ? "Promise" : name,
      );

      await expect(
        deriveModuleFromNorm(source, forged, MAIN, {
          authoredOccurrences: await authoredOccurrencesOf(source),
        }),
      ).resolves.toBeDefined();
    });

    test("a retained imported Promise shadow stays in compiled scope", async () => {
      const sources = [
        { path: "app/state.tsx", source: "export let Promise = 1;\n" },
        {
          path: MAIN,
          source: [
            'import { Promise } from "./state";',
            "const root = <button onClick={async () => { await Infinity; }} />;",
            "",
          ].join("\n"),
        },
      ];
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const main = project.files.find((file) => file.path === MAIN)!;
      const forged = await cloneRewriteIdents(main.nf, (name) =>
        name === "Infinity" ? "Promise" : name,
      );
      const indexedFiles = project.files.map((file) => ({
        path: file.path,
        module: file.path === MAIN ? forged : file.nf,
        imports: file.imports,
      }));

      await expect(
        deriveModuleFromNorm(sources[1]!.source, forged, MAIN, {
          imports: main.imports,
          declIndex: buildDeclIndex(indexedFiles),
        }),
      ).resolves.toBeDefined();
    });
  });

  describe("pinned open-client ambient JSON is lexical-first", () => {
    test("a retained local JSON shadow stays in compiled scope", async () => {
      const source = [
        "function compute() { return {}; }",
        "const JSON = compute();",
        "const root = <Text onTap={() => Infinity} />;",
        "",
      ].join("\n");
      const honest = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "Infinity" ? "JSON" : name,
      );

      await expect(
        deriveModuleFromNorm(source, forged, MAIN, {
          authoredOccurrences: await authoredOccurrencesOf(source),
        }),
      ).resolves.toBeDefined();
    });

    test("a retained imported JSON shadow stays in compiled scope", async () => {
      const sources = [
        { path: "app/state.tsx", source: "export let JSON = 1;\n" },
        {
          path: MAIN,
          source: [
            'import { JSON } from "./state";',
            "function render() { return JSON + 0; }",
            "const root = <Text>{render()}</Text>;",
            "",
          ].join("\n"),
        },
      ];
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const main = project.files.find((file) => file.path === MAIN)!;

      await expect(
        deriveModuleFromNorm(sources[1]!.source, main.nf, MAIN, {
          authoredOccurrences: authenticatedAuthoredSourceOccurrencesOf(main)!,
          imports: main.imports,
          declIndex: buildDeclIndex(
            project.files.map((file) => ({
              path: file.path,
              module: file.nf,
              imports: file.imports,
            })),
          ),
        }),
      ).resolves.toBeDefined();
    });

    test("an init-other component body local stays in compiled lexical scope", async () => {
      const source = [
        "function compute() { return {}; }",
        "export function App(props: {}) {",
        "  const other = compute();",
        "  return <Text onTap={() => other} />;",
        "}",
        "",
      ].join("\n");
      const module = await derive(source);
      const handler = firstAttrValue(module.componentNodes.get("App")!.nf, "onTap");
      expect(handler?.kind).toBe("Arrow");
      expect(module.retainedCompiledExpressions?.has(handler!)).toBe(true);
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "handler")).toEqual(
        [],
      );
    });
  });

  describe("pinned open-client HTMLInputElement at derive", () => {
    test("instanceof HTMLInputElement of a signal read derives a memo without refusing HTMLInputElement", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "export function App(props: {}) {",
        "  const [value, setValue] = createSignal(null);",
        "  return <Text>{value() instanceof HTMLInputElement}</Text>;",
        "}",
        "",
      ].join("\n");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].some((node) => node.kind === "Binary"),
      ).toBe(true);
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value() instanceof HTMLInputElement",
      );
    });

    test("a module helper using instanceof HTMLInputElement derives without refusing the helper", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "function isInput(value: unknown) { return value instanceof HTMLInputElement; }",
        "export function App(props: {}) {",
        "  const [value, setValue] = createSignal(null);",
        "  return <Text>{isInput(value())}</Text>;",
        "}",
        "",
      ].join("\n");
      const module = await derive(source);
      expect(module.nf.kind).toBe("Module");
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "return value instanceof HTMLInputElement;",
      );
    });

    test("a lifted handler instanceof HTMLInputElement derives without refusing HTMLInputElement", async () => {
      const source = [
        "export function App(props: {}) {",
        "  return <button onClick={() => {",
        "    if (null instanceof HTMLInputElement) return;",
        "  }} />;",
        "}",
        "",
      ].join("\n");
      const module = await derive(source);
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "null instanceof HTMLInputElement",
      );
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain(
        "__pc_",
      );
    });

    test("a retained local HTMLInputElement shadow stays in compiled scope", async () => {
      const source = [
        "function compute() { return {}; }",
        "const HTMLInputElement = compute();",
        "const root = <Text onTap={() => Infinity} />;",
        "",
      ].join("\n");
      const honest = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "Infinity" ? "HTMLInputElement" : name,
      );

      await expect(
        deriveModuleFromNorm(source, forged, MAIN, {
          authoredOccurrences: await authoredOccurrencesOf(source),
        }),
      ).resolves.toBeDefined();
    });
  });

  describe("component-local compiled reads retain ordinary lexical scope", () => {
    test("the plural submission value remains a component local instead of a detached memo", async () => {
      const project = await deriveProject([{ path: MAIN, source: D13_OUTER_SOURCE }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      });
      const module = project.files[0]!.module;
      const component = module.componentNodes.get("App")!.nf;
      const submissions = componentBody(component).children.find(
        (node) =>
          node.kind === "VarDecl" &&
          node.children[0]?.kind === "Ident" &&
          node.children[0].atoms[0] === "submissions",
      );
      expect(submissions?.children[2]).toMatchObject({
        kind: "Call",
        children: expect.arrayContaining([
          { kind: "Ident", atoms: ["useSubmissions"], children: [], id: expect.any(String) },
        ]),
      });

      const reads: NormNode[] = [];
      const visit = (node: NormNode): void => {
        if (
          node.kind === "Member" &&
          node.atoms[0] === "length" &&
          node.children[0]?.kind === "Ident" &&
          node.children[0].atoms[0] === "submissions"
        )
          reads.push(node);
        for (const child of node.children) visit(child);
      };
      visit(component);
      expect(reads).toHaveLength(1);
      expect(module.liftedByContentId.has(reads[0]!)).toBe(false);
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "memo")).toEqual([]);
      expect(module.retainedCompiledExpressions?.has(reads[0]!)).toBe(true);
      const canonical = printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(canonical).toContain("const submissions = useSubmissions(save);");
      expect(canonical).toContain("{submissions.length}");

      const witness = project.nativeSolidDataCompileWitness!;
      const submissionsUses = witness.actionUses.filter((use) => use.kind === "submissions");
      expect(submissionsUses).toHaveLength(1);
      const use = submissionsUses[0]!;
      expect(D13_OUTER_SOURCE.slice(use.source.start, use.source.end)).toBe("useSubmissions(save)");
      expect(use.actionRootId).toBe(witness.actionRoots[0]!.actionRootId);
      expect(use.lexicalOwner).toMatchObject({ kind: "component", name: "App" });
      expect(witness.actionEmission.occurrenceIds).toEqual([use.emissionOccurrenceId]);
      expect(witness.actionEmission.uses).toEqual([
        expect.objectContaining({
          emissionOccurrenceId: use.emissionOccurrenceId,
          actionUseSiteIds: [use.actionUseSiteId],
          kinds: ["submissions"],
          ownerSlot: "app/main.tsx#App",
          expectedText: "useSubmissions",
        }),
      ]);
    });

    test("an ordinary call-initialized local receives the same compiled-scope treatment", async () => {
      const module = await derive(
        [
          "function makeValue() { return { length: 1 }; }",
          "export function App() {",
          "  const value = makeValue();",
          "  return <p>{value.length}</p>;",
          "}",
          "",
        ].join("\n"),
      );

      expect([...module.liftedNodes.values()].filter((node) => node.kind === "memo")).toEqual([]);
    });

    test("a nested lexical shadow remains local to its authored block", async () => {
      const module = await derive(
        [
          "function makeValue() { return { length: 1 }; }",
          "export function App() {",
          "  const value = makeValue();",
          "  if (true) {",
          "    const value = [1, 2];",
          "    return <p>{value.length}</p>;",
          "  }",
          "  return <p>{value.length}</p>;",
          "}",
          "",
        ].join("\n"),
      );

      expect([...module.liftedNodes.values()].filter((node) => node.kind === "memo")).toEqual([]);
    });

    test("the nested For source remains an admitted baseline", async () => {
      const project = await deriveProject([{ path: MAIN, source: D13_NESTED_SOURCE }], {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      });
      expect(project.files[0]!.module.componentNodes.has("App")).toBe(true);
    });

    test("retained reads keep their source scope without a lift refusal", async () => {
      const source = [
        "function makeValue() { return { length: 1 }; }",
        "function known() { return 1; }",
        "export function App() {",
        "  const value = makeValue();",
        "  return <p>{value.length + known()}</p>;",
        "}",
        "",
      ].join("\n");
      const normalized = await normalizeProjectModules([{ path: MAIN, source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const main = normalized.files[0]!;
      const forged = await cloneRewriteIdents(main.nf, (name) =>
        name === "known" ? "missing" : name,
      );

      await expect(
        deriveModuleFromNorm(source, forged, MAIN, {
          authoredOccurrences: await authoredOccurrencesOf(source),
          imports: main.imports,
          declIndex: buildDeclIndex([{ path: MAIN, module: forged, imports: main.imports }]),
        }),
      ).resolves.toBeDefined();
    });

    test("a setter call in a read-position child derives", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "export function App() {",
        "  const [count, setCount] = createSignal(0);",
        "  return <p>{setCount(1)}</p>;",
        "}",
        "",
      ].join("\n");

      await expect(derive(source)).resolves.toBeDefined();
    });
  });

  describe("component-local let cells retain ordinary compiled scope", () => {
    const namedSource = [
      'import { createSignal } from "solid-js";',
      "export function App() {",
      '  const [title, setTitle] = createSignal("");',
      "  let input: HTMLInputElement | undefined;",
      "  const early = input;",
      "  function addTodo() {",
      '    setTitle(input?.value ?? "");',
      "  }",
      "  return <div>",
      "    <input ref={(element) => { input = element; }} />",
      "    <button onClick={addTodo}>Add</button>",
      "    <span>{title()}</span>",
      '    <span>{early === undefined ? "true" : "false"}</span>',
      "  </div>;",
      "}",
      "",
    ].join("\n");

    test("a named handler reads the live ref cell instead of a copied initializer", async () => {
      const module = await derive(namedSource);
      const component = module.componentNodes.get("App")!.nf;
      const body = componentBody(component);
      const inputDecl = body.children.find(
        (node) =>
          node.kind === "VarDecl" &&
          node.atoms[0] === "let" &&
          node.children[0]?.kind === "Ident" &&
          node.children[0].atoms[0] === "input",
      );
      const addTodo = body.children.find(
        (node) => node.kind === "FuncDecl" && node.atoms[0] === "addTodo",
      );
      expect(inputDecl).toBeDefined();
      expect(addTodo).toBeDefined();
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "handler")).toEqual(
        [],
      );
      const canonical = printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(canonical).toContain("let input");
      expect(canonical).toContain("const early = input;");
      expect(canonical).toContain("function addTodo()");
      expect(canonical).toContain('setTitle(input?.value ?? "")');
      expect(canonical).not.toMatch(/^let input/m);
    });

    test("an inline handler that captures the cell stays in compiled component scope", async () => {
      const module = await derive(
        [
          'import { createSignal } from "solid-js";',
          "export function App() {",
          '  const [title, setTitle] = createSignal("");',
          "  let input: HTMLInputElement | undefined;",
          "  return <div>",
          "    <input ref={(element) => { input = element; }} />",
          '    <button onClick={() => setTitle(input?.value ?? "")}>Add</button>',
          "    <span>{title()}</span>",
          "  </div>;",
          "}",
          "",
        ].join("\n"),
      );
      const click = firstAttrValue(module.componentNodes.get("App")!.nf, "onClick");
      expect(click?.kind).toBe("Arrow");
      expect(module.retainedCompiledExpressions?.has(click!)).toBe(true);
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "handler")).toEqual(
        [],
      );
    });

    test("two definitions keep distinct body-local cells and do not lift them to module scope", async () => {
      const module = await derive(
        [
          "function Field(props: { readonly id: string }) {",
          "  let input: HTMLInputElement | undefined;",
          "  function read() { return input; }",
          "  return <input id={props.id} ref={(element) => { input = element; }} onClick={read} />;",
          "}",
          "export function App() {",
          '  return <div><Field id="a" /><Field id="b" /></div>;',
          "}",
          "",
        ].join("\n"),
      );
      const lets = componentBody(module.componentNodes.get("Field")!.nf).children.filter(
        (node) =>
          node.kind === "VarDecl" &&
          node.atoms[0] === "let" &&
          node.children[0]?.atoms[0] === "input",
      );
      expect(lets).toHaveLength(1);
      expect(
        module.nf.children.some(
          (node) =>
            node.kind === "VarDecl" &&
            node.atoms[0] === "let" &&
            node.children[0]?.atoms[0] === "input",
        ),
      ).toBe(false);
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "function Field",
      );
    });

    test("a live cell cannot mask an unrelated unbound name", async () => {
      const source = [
        "export function App() {",
        "  let input: HTMLInputElement | undefined;",
        "  return <button onClick={() => { input; Infinity; }}>Add</button>;",
        "}",
        "",
      ].join("\n");
      const honest = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "Infinity" ? "missing" : name,
      );

      await expect(deriveModuleFromNorm(source, forged, MAIN, {})).rejects.toMatchObject({
        code: "KST_INLINE_HANDLER_INVALID",
        repair: { params: { reason: "unresolved-ref", name: "missing" } },
      });
    });

    test("a module-scope let remains a retained compiled read", async () => {
      await expect(
        derive(
          [
            "let input: HTMLInputElement | undefined;",
            "export function App() {",
            "  return <button onClick={() => input}>Add</button>;",
            "}",
            "",
          ].join("\n"),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe("direct handler factories retain their component construction site", () => {
    test("the exact event Call is retained without becoming a detached handler", async () => {
      const project = await deriveProject(handlerAuthoringSources("d15"), {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      });
      const module = project.files.find((file) => file.path === "src/App.tsx")!.module;
      const component = module.componentNodes.get("App")!.nf;
      const call = firstAttrValue(component, "onClick");
      expect(call).toMatchObject({
        kind: "Call",
        children: expect.arrayContaining([
          { kind: "Ident", atoms: ["saveHandler"], children: [], id: expect.any(String) },
        ]),
      });
      expect(module.retainedCompiledExpressions?.has(call!)).toBe(true);
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "handler")).toEqual(
        [],
      );

      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onClick={saveHandler(saving, setSaving, setMessage, run, title, setTitle)}",
      );
    });

    test("module-scope JSX records no retained expression occurrence", async () => {
      // Module-scope JSX is ordinary client code: it runs from the compiled module and
      // derivation keeps no retained-expression row for it.
      const module = await derive(
        [
          "function handler() {}",
          "function makeHandler(value: () => void) { return value; }",
          "const root = <button onClick={makeHandler(handler)}>Save</button>;",
          "",
        ].join("\n"),
      );
      const root = module.nf.children.find(
        (node) => node.kind === "VarDecl" && node.children[0]?.atoms[0] === "root",
      )?.children[2];
      const call = firstAttrValue(root!, "onClick");

      expect(call?.kind).toBe("Call");
      expect(module.retainedCompiledExpressions?.has(call!) ?? false).toBe(false);
    });
  });

  describe("named object-factory handlers remain compiled component locals", () => {
    test("an exact synchronous object factory returning an async callback binds directly", async () => {
      const source = [
        "function makeSave(context: { title: () => string }) {",
        "  return async () => { context.title(); };",
        "}",
        "export function App() {",
        '  function title() { return "draft"; }',
        "  const save = makeSave({ title });",
        "  return <button onClick={save}>Save</button>;",
        "}",
        "",
      ].join("\n");
      const module = await derive(source);

      expect(module.componentNodes.has("App")).toBe(true);
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "const save = makeSave({ title: title });",
      );
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onClick={save}",
      );
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "handler")).toEqual(
        [],
      );
    });

    test("a call-initialized value remains a retained compiled callback", async () => {
      const source = [
        "function makeValue(context: { title: () => string }) { return context.title(); }",
        "export function App() {",
        '  function title() { return "draft"; }',
        "  const save = makeValue({ title });",
        "  return <button onClick={save}>Save</button>;",
        "}",
        "",
      ].join("\n");

      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].some((node) => node.kind === "Ident"),
      ).toBe(true);
    });
  });

  describe("forged __m_ past NF refuses at derive admission (KST_INLINE_HANDLER_ID_MISMATCH provenance mismatch; forge recipe invalid/forged-c-id.forge.json)", () => {
    test("forged root content-id remains a retained source occurrence", async () => {
      const source = readFixture("invalid", "forged-c-id.tsx");
      const honest = await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      // Locate the lifted expression child and stamp the forge recipe's root id.
      const expr = firstExprChild(honest);
      expect(expr).toBeDefined();
      const realName = await memoLiftName(expr!, new Map());
      expect(realName).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(realName).not.toBe(FORGE.claimedIdentity);

      // Deep-clone the module NF, then overwrite the expression root content id
      // with the forged recipe value (recompute-and-compare must refuse).
      const clone = (n: NormNode): NormNode =>
        nodeOf({
          kind: n.kind,
          atoms: n.atoms,
          children: n.children.map(clone),
          id: n === expr ? FORGE.forgedRootContentId : n.id,
        });
      const forgedNf = clone(honest);

      const thrown = await deriveModuleFromNorm(source, forgedNf, MAIN, {
        authoredOccurrences: await authoredOccurrencesOf(source),
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });
  });

  describe("forged __h_ past NF refuses at derive admission (KST_INLINE_HANDLER_ID_MISMATCH provenance mismatch)", () => {
    test("forged handler root content-id remains a retained source occurrence", async () => {
      const src = [
        'import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
        "const root = <Text onTap={() => setEditing(true)} />;",
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const arrows = bindArrows(honest);
      expect(arrows).toHaveLength(1);
      const arrow = arrows[0]!;
      const realName = await handlerLiftName(arrow, new Map());
      expect(realName).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));

      const clone = (n: NormNode): NormNode =>
        nodeOf({
          kind: n.kind,
          atoms: n.atoms,
          children: n.children.map(clone),
          id: n === arrow ? FORGE.forgedRootContentId : n.id,
        });
      const forgedNf = clone(honest);
      const thrown = await deriveModuleFromNorm(src, forgedNf, MAIN, {}).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });

    test("genuine non-lift children (PropRead / bare getter) silently skip — no KST_INLINE_HANDLER_INVALID", async () => {
      // {props.x} and {someBareGetter()} are not lift roots; admit as content.
      const src = [
        'import { createSignal } from "solid-js";\nexport function Card(props: { label: string }) {',
        "  const [count, setCount] = createSignal(0);",
        "  return <Text>{props.label}{count()}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const module = await derive(src);
      // Only genuine lifts would appear; PropRead + bare getter are silent.
      const memos = [...module.liftedNodes.values()].filter((n) => n.kind === "memo");
      expect(memos).toHaveLength(0);
    });
  });

  describe("deduped handler: two sites retain separate callable occurrences", () => {
    test("two onTap sites with identical arrow bodies remain separately admitted", async () => {
      const src = [
        'import { createSignal } from "solid-js";\nconst [flag, setFlag] = createSignal(false);',
        "const root = (",
        "  <Stack>",
        '    <Text id="a" onTap={() => setFlag(true)} />',
        '    <Text id="b" onTap={() => setFlag(true)} />',
        "  </Stack>",
        ");",
        "",
      ].join("\n");
      const module = await derive(src);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(2);
      expect(
        [...module.admittedClosures.values()].filter((row) => row.occurrence.role === "callable"),
      ).toHaveLength(2);
    });
  });

  describe("lifts inside For template bodies project with template binders in scope", () => {
    test("handler under For template retains item binder context", async () => {
      // Graph admits binder PropReads inside bind-position handlers (read-position
      // Binary `{item.n > 0}` is KST_INVALID_JSX_ATTRIBUTE_OR_CHILD free-Ident escape at normalize).
      // Projection must still walk structural template Arrows and
      // thread binders into lexical scope + mint env.
      const withItem = [
        'import { createSignal, For } from "solid-js";\nconst [rows, setRows] = createSignal([{ n: 1 }]);',
        "const [flag, setFlag] = createSignal(false);",
        "const root = (",
        "  <For each={rows()}>",
        "    {(item) => <Text onTap={() => setFlag(item.n)} />}",
        "  </For>",
        ");",
        "",
      ].join("\n");
      const moduleA = await derive(withItem);
      expect([...moduleA.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(moduleA)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(2);
      expect(
        [...moduleA.admittedClosures.values()].some(
          (row) =>
            row.occurrence.role === "callable" &&
            row.dependencies.some((dependency) => dependency.reference.name === "item"),
        ),
      ).toBe(true);
      // item is in scope — no KST_INLINE_HANDLER_INVALID.

      // Differently-named binder mints the same __h_ (alpha-invariance via mint env).
      const withRow = [
        'import { createSignal, For } from "solid-js";\nconst [rows, setRows] = createSignal([{ n: 1 }]);',
        "const [flag, setFlag] = createSignal(false);",
        "const root = (",
        "  <For each={rows()}>",
        "    {(row) => <Text onTap={() => setFlag(row.n)} />}",
        "  </For>",
        ");",
        "",
      ].join("\n");
      const moduleB = await derive(withRow);
      expect([...moduleB.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(moduleB)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(2);
      expect(
        [...moduleB.admittedClosures.values()].some(
          (row) =>
            row.occurrence.role === "callable" &&
            row.dependencies.some((dependency) => dependency.reference.name === "row"),
        ),
      ).toBe(true);
    });

    test("component template compiled expressions preserve their callback binder context", async () => {
      const module = await derive(
        `import { For } from "solid-js";
export function List(props: { rows: string[] }) {
  return <For each={props.rows}>{(row) => <Text label={row.trim()}>{row}</Text>}</For>;
}
`,
      );
      expect([...module.liftedNodes]).toEqual([]);
      expect([...(module.retainedCompiledExpressions ?? [])].length).toBeGreaterThan(0);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "row"),
        ),
      ).toBe(true);
    });

    test("ordinary map callback JSX preserves its compiled binder context", async () => {
      const module = await derive(
        `export function List(props: { rows: string[] }) {
  return <Stack>{props.rows.map((row) => <Text label={row.trim()}>{row}</Text>)}</Stack>;
}
`,
      );
      expect([...module.liftedNodes]).toEqual([]);
      expect([...(module.retainedCompiledExpressions ?? [])].length).toBeGreaterThan(0);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "row"),
        ),
      ).toBe(true);
    });

    test("nested block locals remain compiled shadows instead of borrowing outer authority", async () => {
      const source = `function label() { return "outer"; }
export function Card(props: { failed: boolean }) {
  if (props.failed) {
    const label = "inner";
    return <Text value={label.trim()} />;
  }
  return <Text />;
}
`;
      const module = await derive(source);
      expect([...module.liftedNodes.values()].filter((node) => node.kind === "memo")).toEqual([]);
    });
  });

  // ── Raw-hash sharing is intentional; path-qualify per definition ─
  describe("cross-component identical expression text retains occurrence identity", () => {
    test("two components retain both expression occurrences without projected identities", async () => {
      const source = [
        'import { createSignal } from "solid-js";\nexport function A(props: { label: string }) {',
        '  const [draft, setDraft] = createSignal("");',
        "  return <Text>{draft().trim().length > 0}</Text>;",
        "}",
        "export function B(props: { label: string }) {",
        '  const [draft, setDraft] = createSignal("");',
        "  return <Text>{draft().trim().length > 0}</Text>;",
        "}",
        'const root = <A label="x" />;',
        "",
      ].join("\n");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].filter((node) => node.kind === "Binary"),
      ).toHaveLength(2);
    });

    test("site-keyed retained map resolves A's site and B's site independently", async () => {
      const source = [
        'import { createSignal } from "solid-js";\nexport function A(props: { label: string }) {',
        '  const [draft, setDraft] = createSignal("");',
        "  return <Text>{draft().trim().length > 0}</Text>;",
        "}",
        "export function B(props: { label: string }) {",
        '  const [draft, setDraft] = createSignal("");',
        "  return <Text>{draft().trim().length > 0}</Text>;",
        "}",
        'const root = <A label="x" />;',
        "",
      ].join("\n");
      const module = await derive(source);
      // Walk component bodies in module.nf to find each component's expr site.
      const siteByDef = new Map<string, NormNode>();
      for (const child of module.nf.children) {
        if (child.kind !== "ComponentDecl") continue;
        const name = child.atoms[0];
        if (name === undefined) continue;
        const expr = firstExprChild(componentBody(child));
        if (expr) siteByDef.set(name, expr);
      }
      expect(siteByDef.has("A")).toBe(true);
      expect(siteByDef.has("B")).toBe(true);
      const retained = module.retainedCompiledExpressions ?? new Set<NormNode>();
      expect(retained.has(siteByDef.get("A")!)).toBe(true);
      expect(retained.has(siteByDef.get("B")!)).toBe(true);
    });
  });

  // ── Honest normalize output through daemon derive ─────────
  describe("honest normalize output through deriveModuleFromNorm", () => {
    test("honest normalize output (bare-Ident bind) derives", async () => {
      // Projection mints __h_ handlers for Arrow binds; bare-Ident remains the
      // named-action path.
      const src = ["function a() {}", "const root = <Text onTap={a} />;", ""].join("\n");
      const nf = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      await expect(
        deriveModuleFromNorm(src, nf, "app/main.tsx", {
          authoredOccurrences: await authoredOccurrencesOf(src),
        }),
      ).resolves.toBeDefined();
    });

    test("honest project-normalize output with bind-position Arrow derives as retained", async () => {
      const src = [
        'import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
        "export function App() { return <Text onTap={() => setEditing(true)} />; }",
        "",
      ].join("\n");
      const project = await normalizeProjectModules([{ path: MAIN, source: src }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...ADMITS_SOLID,
      });
      const file = project.files[0]!;
      const module = await deriveModuleFromNorm(src, file.nf, MAIN, {
        authoredOccurrences: await authoredOccurrencesOf(src),
        imports: file.imports,
      });
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...module.admittedClosures.values()].some((row) => row.occurrence.role === "callable"),
      ).toBe(true);
    });

    test("direct derive fallback retains its import aliases when no DeclIndex is supplied", async () => {
      const source = [
        'import { createMemo as memo } from "solid-js";',
        "const n = memo(() => 1);",
        "export function App() {",
        "  return <Text>{n() + 1}</Text>;",
        "}",
        "",
      ].join("\n");
      const project = await normalizeProjectModules([{ path: MAIN, source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...ADMITS_SOLID,
      });
      const file = project.files[0]!;

      const module = await deriveModuleFromNorm(source, file.nf, MAIN, {
        authoredOccurrences: await authoredOccurrencesOf(source),
        imports: file.imports,
      });

      expect(file.imports).toContainEqual({
        local: "memo",
        imported: "createMemo",
        specifier: "solid-js",
      });
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].some((node) => node.kind === "Binary"),
      ).toBe(true);
    });
  });

  // ── Re-review follow-ups ────────────────────────────────────────────
  describe("re-review — publication retains the admitted callable", () => {
    test("an inline handler remains a publication-visible admitted callable", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "const [flag, setFlag] = createSignal(false);",
        "const root = <Text onTap={() => setFlag(true)} />;",
        "",
      ].join("\n");
      const project = await deriveProject([{ path: MAIN, source }]);
      const carrier = project.files[0]!;
      expect([...carrier.module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(carrier.module)].some((node) => node.kind === "Arrow"),
      ).toBe(true);
      expect(
        [...carrier.module.admittedClosures.values()].some(
          (row) => row.occurrence.role === "callable",
        ),
      ).toBe(true);
    });
  });

  describe("re-review — effects allow-set is occurrence-keyed, not content-id-keyed", () => {
    test("a byte-identical unprojected arrow remains distinct from the admitted event occurrence", async () => {
      // The projected onTap handler and the object-literal `bag.f` arrow have the
      // SAME content-id (identical body). A content-id-keyed allow-set would carry
      // both — laundering the unprojected callable through the effects gate; the
      // occurrence (NormNode) allow-set carries only the projected handler.
      const module = await derive(
        [
          'import { createSignal } from "solid-js";\nconst [flag, setFlag] = createSignal(false);',
          "const bag = { f: () => setFlag(true) };",
          "const root = <Text onTap={() => setFlag(true)} />;",
          "",
        ].join("\n"),
      );
      const arrows: NormNode[] = [];
      const walk = (n: NormNode): void => {
        if (n.kind === "Arrow") arrows.push(n);
        for (const c of n.children) walk(c);
      };
      walk(module.nf);
      expect(arrows).toHaveLength(2);
      expect(arrows[0]!.id).toBe(arrows[1]!.id); // identical content-id
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((a) => a.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...module.admittedClosures.values()].filter((row) => row.occurrence.role === "callable"),
      ).toHaveLength(1);
    });
  });

  // ── #136 / rung-1.5.x follow-up ────────────────────────────────────────

  describe("#136 ④ retained source occurrences preserve provenance-independent admission", () => {
    test("scope-violation source remains a retained compiled occurrence", async () => {
      // Registry KST_INLINE_HANDLER_INVALID prose names scope-violation as a distinct CAUSE, but
      // as-built the lexical scope check is one membership test: a free name bound
      // only outside the body's lexical scope (here: sibling component's
      // internal) emits reason "unresolved-ref" — the same emit site as a
      // truly-undeclared name (module.ts).
      // Component A declares body signal `inner`; top-level lifted body
      // free-refs `inner`. Stays KST_INLINE_HANDLER_INVALID fault user (only
      // provenance-mismatch moves to KST_INLINE_HANDLER_ID_MISMATCH system).
      const src = [
        'import { createSignal } from "solid-js";\nexport function A(props: { label: string }) {',
        "  const [inner, setInner] = createSignal(false);",
        "  return <Text>{props.label}</Text>;",
        "}",
        "const [flag, setFlag] = createSignal(false);",
        "const root = <Text onTap={() => setFlag(true)} />;",
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      // Provenance-clean rewrite: free Ident `setFlag` → `inner` (bound only inside A).
      const forged = await cloneRewriteIdents(honest, (name) =>
        name === "setFlag" ? "inner" : name,
      );
      const thrown = await deriveModuleFromNorm(src, forged, MAIN, {
        authoredOccurrences: await authoredOccurrencesOf(src),
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });

    test("handler-shape source remains a retained compiled occurrence", async () => {
      // Bind-position non-lift-root Arrow (two Params → not isHandlerLiftRoot)
      // reaches tryHandler → reason handler-shape. Hand-built NF: rewrite the
      // honest zero-param bind Arrow's ParamList to carry two Params, re-assign
      // content ids; derive does not re-admit (graph would not emit this).
      const src = [
        "function a() {}",
        "export function App() { return <Text onTap={() => a()} />; }",
        "",
      ].join("\n");
      const honest = await normalizeSource(src, { catalogRecords: NO_CATALOG_RECORDS_V1 });
      const strip = (n: NormNode, underOn = false): Protoish => {
        if (n.kind === "Attr" && /^on[A-Z]/.test(n.atoms[0] ?? "")) {
          return {
            kind: n.kind,
            atoms: [...n.atoms],
            children: n.children.map((c) => strip(c, true)),
          };
        }
        if (underOn && n.kind === "Arrow") {
          return {
            kind: "Arrow",
            atoms: [...n.atoms],
            children: [
              p(
                "ParamList",
                [],
                [
                  p("Param", ["e"], [p("Missing"), p("Missing")]),
                  p("Param", ["extra"], [p("Missing"), p("Missing")]),
                ],
              ),
              ...n.children.slice(1).map((c) => strip(c, false)),
            ],
          };
        }
        return {
          kind: n.kind,
          atoms: [...n.atoms],
          children: n.children.map((c) => strip(c, false)),
        };
      };
      const forged = (await assignIds(
        strip(honest) as Parameters<typeof assignIds>[0],
      )) as NormNode;
      const thrown = await deriveModuleFromNorm(src, forged, MAIN, {
        authoredOccurrences: await authoredOccurrencesOf(src),
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });
  });

  describe("native setter calls retain ordinary call arity at daemon derivation", () => {
    test.each([
      ["zero", "setEditing()"],
      ["two", "setEditing(true, false)"],
    ] as const)(
      "a %s-argument setter call remains visible in a bind arrow",
      async (_label, call) => {
        const source = [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          `const root = <Text onTap={() => ${call}} />;`,
          "",
        ].join("\n");
        const module = await derive(source);
        expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
          call,
        );
      },
    );

    test.each([
      ["zero", "setEditing()"],
      ["two", "setEditing(true, false)"],
    ] as const)(
      "a %s-argument setter call remains visible in a native effect",
      async (_label, call) => {
        const source = [
          'import { createEffect, createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          `createEffect(() => ${call});`,
          'const root = <Text value="x" />;',
          "",
        ].join("\n");
        const module = await derive(source);
        expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
          call,
        );
      },
    );

    test("derive retains exact-arity-1 setEditing(true) (bind-arrow + effect)", async () => {
      const bind = await derive(
        [
          'import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
          "const root = <Text onTap={() => setEditing(true)} />;",
          "",
        ].join("\n"),
      );
      expect([...bind.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(bind)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...bind.admittedClosures.values()].some((row) => row.occurrence.role === "callable"),
      ).toBe(true);

      const effectMod = await derive(
        [
          'import { createEffect, createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
          "const watch = createEffect(() => setEditing(true));",
          'const root = <Text value="x" />;',
          "",
        ].join("\n"),
      );
      // The call is an ordinary binding, not a lifted action.
      expect(effectMod.nf.children.some((c) => c.kind === "VarDecl")).toBe(true);
      expect([...effectMod.liftedNodes.values()].some((n) => n.bareName === "watch")).toBe(false);
    });

    test("derive preserves every imported accessor n.set call for installed type authority", async () => {
      const state = {
        path: "app/state.tsx",
        source:
          'import { createSignal } from "solid-js";\nexport const [editing, setEditing] = createSignal(false);\n',
      };
      for (const [label, body] of [
        ["0", "n.set()"],
        ["1", "n.set(true)"],
        ["2", "n.set(true, false)"],
      ] as const) {
        const project = await deriveProject([
          state,
          {
            path: MAIN,
            source: [
              'import { editing as n } from "./state";',
              `const root = <Text onTap={() => ${body}} />;`,
              "",
            ].join("\n"),
          },
        ]);
        const main = project.files.find((file) => file.path === MAIN)!;
        expect(
          printModule(main.module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          label,
        ).toContain(body);
      }
    });

    test("derive preserves nested <For> setter calls at every authored arity", async () => {
      for (const [label, call] of [
        ["0", "setEditing()"],
        ["1", "setEditing(true)"],
        ["2", "setEditing(true, false)"],
      ] as const) {
        const src = [
          'import { createMemo, createSignal, For } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
          "const items = createMemo(() => [1]);",
          `const root = <For each={items()}>{item => <Text onTap={() => ${call}} />}</For>;`,
          "",
        ].join("\n");
        const module = await derive(src);
        expect(
          printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
          label,
        ).toContain(call);
      }
    });

    test("derive admits free decl write + nested-arrow param shadow wrong-arity", async () => {
      const src = [
        'import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);',
        "function go() {",
        "  setEditing(true);",
        "  ((setEditing) => setEditing(1, 2))((a, b) => a + b);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      const mod = await derive(src);
      expect(mod.nf.children.some((c) => c.kind === "FuncDecl")).toBe(true);
    });

    test("derive preserves a component-local zero-argument setter call", async () => {
      const src = [
        'import { createSignal } from "solid-js";\nexport function Card(props: { label: string }) {',
        "  const [flag, setFlag] = createSignal(false);",
        "  return <Text onTap={() => setFlag()}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const module = await derive(src);
      expect(printModule(module.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "setFlag()",
      );
    });
  });

  describe("#136 ② prop-capture retained occurrences derive", () => {
    test("invalid={!props.valid} remains a deferred compiled read", async () => {
      const source = readFixture("invalid", "props-valid-false-positive.tsx");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].some((node) => node.kind === "Unary"),
      ).toBe(true);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "valid"),
        ),
      ).toBe(true);
    });

    test("destructured-prop bind-arrow remains a deferred compiled callable", async () => {
      const source = readFixture("invalid", "destructured-prop-capture.tsx");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...module.admittedClosures.values()].some(
          (row) =>
            row.occurrence.role === "callable" &&
            row.dependencies.some((dependency) => dependency.reference.name === "valid"),
        ),
      ).toBe(true);
    });

    test("aliased prop { valid: ok } retains computed + handler occurrences", async () => {
      const source = readFixture("invalid", "aliased-prop-capture.tsx");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...(module.retainedCompiledExpressions ?? [])].some((node) => node.kind === "Unary"),
      ).toBe(true);
      expect(
        [...retainedCompiledCallableNodesOf(module)].filter((node) => node.kind === "Arrow"),
      ).toHaveLength(1);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "valid"),
        ),
      ).toBe(true);
    });
  });

  describe("#136 ① closure fixtures derive today (daemon admits)", () => {
    test("LIVE: count()*factor remains a deferred compiled read (module const in scope)", async () => {
      const source = readFixture("closure-factor", "app", "main.tsx");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "factor"),
        ),
      ).toBe(true);
    });

    test("LIVE: helper(1) remains a deferred compiled read (module FuncDecl in scope)", async () => {
      const source = readFixture("closure-helper", "app", "main.tsx");
      const module = await derive(source);
      expect([...module.liftedNodes]).toEqual([]);
      expect(
        [...module.admittedClosures.values()].some((row) =>
          row.dependencies.some((dependency) => dependency.reference.name === "helper"),
        ),
      ).toBe(true);
    });

    test("non-projectable const x = compute() remains compiled", async () => {
      const src = [
        "function compute() { return 1; }",
        "const x = compute();",
        "const root = <Text>{x + 0}</Text>;",
        "",
      ].join("\n");
      const thrown = await derive(src).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });

    test("top-level let capture remains compiled (not capturable)", async () => {
      const src = ["let x = 1;", "const root = <Text>{x + 0}</Text>;", ""].join("\n");
      const thrown = await derive(src).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });
  });
});
