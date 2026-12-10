import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
/**
 * Expression-lift NF conformance. Golden fixtures:
 * `packages/nf-transform/test/fixtures/rung15/`
 * (`parse(print(g)) ≅ g`, docs/specs/product-invariants.md#checkpoints-and-canonical-form).
 *
 * KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED / KST_UNSUPPORTED_SOURCE_FORM / KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION / KST_INVALID_JSX_ATTRIBUTE_OR_CHILD fire at normalization.
 * Derive-side KST_INLINE_HANDLER_INVALID lives in expression-lift-derive.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { deepEqualNode, decode, encode, validateNode, type NormNode } from "@karst/nf-core";
import { Call, Element } from "@karst/nf-core/nodes";

import {
  assertMemoReparseCongruence,
  assertHandlerReparseCongruence,
  memoExprSourceImage,
  memoLiftName,
  handlerArrowSourceImage,
  handlerLiftName,
} from "../src/lift-name";
import { memoLiftNameForAdmittedNf, handlerLiftNameForAdmittedNf } from "../src/lift-identity";
import { collectFreeReferences } from "@karst/nf-core";
import { normalizeSource as normalizeSourceRaw } from "../src/normalize-source";
import { withSolidCreateSignalImport } from "./solid-source";
import { printModule } from "../src/print";
import {
  normalizeProjectModules as normalizeProjectModulesRaw,
  projectIdOf,
  type NormalizeProjectOptions,
  type ProjectSource,
} from "../src/project";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import { admitWireProject } from "../src/wire-admission";
import { assignIds } from "../src/hash";
import { proto } from "../src/proto";
import { createHash } from "node:crypto";
import { typeAnnFromText, typeText } from "./support/type-text";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const HERE = dirname(fileURLToPath(import.meta.url));
const rung15 = (...segs: string[]) => join(HERE, "fixtures", "rung15", ...segs);
const readFixture = (...segs: string[]) => readFileSync(rung15(...segs), "utf8");
const FORGE_PATH = join(HERE, "fixtures", "rung15", "invalid", "forged-c-id.forge.json");

// Admission derives the manifest from the module's import nodes.
const admitWireFromSource = (module: NormNode) =>
  admitWireProject([{ nf: module, path: "app/main.tsx" }], "wire");

const normalizeSource = (
  source: string,
  ...rest: Parameters<typeof normalizeSourceRaw> extends [unknown, ...infer Tail] ? Tail : never
) => normalizeSourceRaw(withSolidCreateSignalImport(source), ...rest);

const normalizeProjectModules = (source: ProjectSource, options?: NormalizeProjectOptions) =>
  normalizeProjectModulesRaw(
    source.map((file) => ({ ...file, source: withSolidCreateSignalImport(file.source) })),
    {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...{
        ...options,
        admitsVehicleSpecifier: (specifier: string) =>
          specifier === "solid-js" || options?.admitsVehicleSpecifier?.(specifier) === true,
      },
    },
  );

/**
 * Frozen forge recipe for `invalid/forged-c-id`.
 * Recompute-and-compare provenance (`recomputeCanonicalSubtree`): pre-claim an
 * identity / root content-id that fails recompute-and-compare against the
 * legal substrate body in `forged-c-id.tsx`.
 */
export const FORGED_C_ID_WIRE = JSON.parse(readFileSync(FORGE_PATH, "utf8")) as {
  readonly claimedIdentity: string;
  readonly forgedRootContentId: string;
  readonly substrate: string;
  readonly expressionBodyPin: string;
};

/** Concrete pre-claimed `__m_<64-hex>` that does not match the substrate body. */
export const FORGED_C_ID_CLAIMED = FORGED_C_ID_WIRE.claimedIdentity;

async function expectFixpoint(source: string): Promise<NormNode> {
  const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(withSolidCreateSignalImport(printed), {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  expect(deepEqualNode(g, reparsed)).toBe(true);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  return g;
}

/** Every bind-position Arrow under an `on[A-Z]` Attr, pre-order. */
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

/** Owning ComponentDecl for a node reached through the complete component Block. */
const componentContextFor = (g: NormNode, target: NormNode): NormNode | undefined => {
  let owner: NormNode | undefined;
  const walk = (node: NormNode, component: NormNode | undefined): void => {
    if (owner !== undefined) return;
    const next = node.kind === "ComponentDecl" ? node : component;
    if (node === target) {
      owner = next;
      return;
    }
    for (const child of node.children) walk(child, next);
  };
  walk(g, undefined);
  return owner;
};

const liftNames = async (g: NormNode): Promise<string[]> =>
  Promise.all(bindArrows(g).map((a) => handlerLiftName(a, new Map(), componentContextFor(g, a))));

/** Build a zero-param handler Arrow with a synthetic content id (wire attacks). */
const mintHandlerArrow = async (body: ReturnType<typeof proto>): Promise<NormNode> =>
  assignIds(proto("Arrow", [], [proto("ParamList"), proto("Missing"), body, proto("Missing")]));

/** Canonical body for forged ComponentDecl shape tests. */
const forgedComponentBlock = () =>
  proto(
    "Block",
    [],
    [
      proto(
        "Return",
        [],
        [
          proto(
            "Element",
            ["Text"],
            [proto("AttrList", [], []), proto("Missing"), proto("Missing")],
          ),
        ],
      ),
    ],
  );

/** Nested-For-like seed: outer depth-0 + inner depth-1 item binder. */
const NESTED_FOR_ENV = new Map<string, string>([["inner", "0:tpl-binder:1:0"]]);

/** Pinned full print of arrow-basic (byte-equality — never a hoisted __h_ decl). */
const ARROW_BASIC_PRINTED = [
  'import { createSignal } from "solid-js";',
  'import { collection } from "karst/db";',
  "",
  'export const Task = collection("task", { title: { type: "text", required: true }, done: { type: "boolean", default: false } });',
  "const taskA = null;",
  "export function TaskTitle(props: { task: Task }) {",
  "  const [editing, setEditing] = createSignal(false);",
  "  return (",
  "    <Text onTap={() => setEditing(true)}>",
  "      {props.task.title}",
  "    </Text>",
  "  );",
  "}",
  "const root = (",
  "  <TaskTitle task={taskA} />",
  ");",
  "",
].join("\n");

/** Pinned full print of expr-basic (byte-equality — never a hoisted __m_ decl). */
const EXPR_BASIC_PRINTED = [
  'import { createMemo, createSignal } from "solid-js";',
  'import { collection } from "karst/db";',
  "",
  'export const Task = collection("task", { title: { type: "text", required: true }, done: { type: "boolean", default: false } });',
  "const taskA = null;",
  "export function TaskTitle(props: { task: Task }) {",
  '  const [draft, setDraft] = createSignal("");',
  "  const valid = createMemo(() => draft().trim().length > 0);",
  "  return (",
  "    <Stack>",
  "      <Input value={draft()} invalid={!valid()} />",
  "      <Text>",
  "        {draft().trim().length > 0}",
  "      </Text>",
  "    </Stack>",
  "  );",
  "}",
  "const root = (",
  "  <TaskTitle task={taskA} />",
  ");",
  "",
].join("\n");

/**
 * Collect nodes for which `memoLiftName` succeeds. Walks non-bind Attr
 * values and non-Element/JsxText/Arrow Element children; only successful mints
 * count (exceptions are not "not a lift" silences for the root-kind × position matrix — the
 * matrix asserts exact per-cell outcomes without this helper).
 */
const liftedExprs = async (g: NormNode): Promise<NormNode[]> => {
  const out: NormNode[] = [];
  const tryMint = async (n: NormNode, component?: NormNode): Promise<void> => {
    try {
      await memoLiftName(n, new Map(), component);
      out.push(n);
    } catch {
      // not a mintable lift
    }
  };
  const walk = async (n: NormNode, component?: NormNode): Promise<void> => {
    const owner = n.kind === "ComponentDecl" ? n : component;
    if (n.kind === "Attr") {
      const name = n.atoms[0] ?? "";
      const v = n.children[0];
      if (v && !/^on[A-Z]/.test(name)) await tryMint(v, owner);
      if (v) await walk(v, owner);
      return;
    }
    if (Element.is(n)) {
      for (const c of Element.attrs(n)) await walk(c, owner);
      for (const c of Element.content(n)) {
        if (c.kind !== "Element" && c.kind !== "JsxText" && c.kind !== "Arrow") {
          await tryMint(c, owner);
        }
        await walk(c, owner);
      }
      return;
    }
    for (const c of n.children) await walk(c, owner);
  };
  await walk(g);
  return out;
};

const memoNames = async (g: NormNode): Promise<string[]> =>
  Promise.all(
    (await liftedExprs(g)).map((e) => memoLiftName(e, new Map(), componentContextFor(g, e))),
  );

/** First Attr value by name (outcome pin for known fixture positions). */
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

/** Mint a synthetic zero-param Arrow whose body is `body` (for domain-separation pins). */
const mintZeroParamArrow = async (body: ReturnType<typeof proto>): Promise<NormNode> =>
  assignIds(proto("Arrow", [], [proto("ParamList"), proto("Missing"), body, proto("Missing")]));

describe("expression-lift", () => {
  // ── bind-position arrows (`__h_`) ─────────────────────────────
  describe("arrow-basic: zero-param bind arrow parses + fixpoint + pinned print", () => {
    test("arrow-basic fixture normalizes, fixpoints, and prints the inline arrow (never a hoisted __h_ decl)", async () => {
      const source = readFixture("arrow-basic", "app", "main.tsx");
      const g = await expectFixpoint(source);
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      const arrow = arrows[0]!;
      expect(arrow.children[0]!.children).toHaveLength(0); // zero-param
      expect(arrow.children[2]!.kind).not.toBe("Element");

      const names = await liftNames(g);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));

      // Full byte-equality print pin (not toContain).
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toBe(ARROW_BASIC_PRINTED);
      expect(printed).not.toContain("__h_");
      expect(printed).not.toMatch(/function __h_/);
      expect(printed).not.toMatch(/const __h_/);

      // Re-lift after print yields the same identity (fixpoint over the lift).
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(await liftNames(reparsed)).toEqual(names);
    });

    test("bare-Ident and named-action onTap remain byte-identical through normalize∘print", async () => {
      // Regression: PropRead/Ident bind edges must not churn when Arrow admission lands.
      const bare = ["function doSave() {}", "const root = <Text onTap={doSave} />;", ""].join("\n");
      const g = await expectFixpoint(bare);
      expect(bindArrows(g)).toHaveLength(0);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        ["function doSave() {}", "const root = (", "  <Text onTap={doSave} />", ");", ""].join(
          "\n",
        ),
      );
    });
  });

  describe("alpha-equivalence: textual/whitespace variants of () => setA(1) collide on __h_", () => {
    const variants = [
      "const [a, setA] = createSignal(0);\nconst root = <Text onTap={() => setA(1)} />;\n",
      "const [a, setA] = createSignal(0);\nconst root = <Text onTap={()=>setA(1)} />;\n",
      "const [a, setA] = createSignal(0);\nconst root = <Text onTap={ () =>  setA( 1 ) } />;\n",
      "const [a, setA] = createSignal(0);\nconst root = <Text onTap={() => {\n  setA(1);\n}} />;\n",
    ];

    test("whitespace/paren variants of () => setA(1) share one __h_ (expression form)", async () => {
      // First three are expression-body textual variants — same NF, same hash.
      const names = await Promise.all(
        variants.slice(0, 3).map(async (src) => {
          const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
          const lifts = await liftNames(g);
          expect(lifts).toHaveLength(1);
          expect(lifts[0]).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
          return lifts[0]!;
        }),
      );
      expect(new Set(names).size).toBe(1);
    });

    test("block-body () => { setA(1); } is a DISTINCT NF shape from expression-body (not forced equal)", async () => {
      // PIN (SHOULD 3 / ratified): block-vs-expression bodies of the same
      // logical action mint DIFFERENT __h_ — alpha-equivalence covers arrow
      // *params* only, not Block vs expression structure. A future "normalize
      // to expr" rewrite would be an intentional law change, not a silent drift.
      const exprG = await normalizeSource(variants[0]!, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const blockG = await normalizeSource(variants[3]!, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const [exprName] = await liftNames(exprG);
      const [blockName] = await liftNames(blockG);
      expect(exprName).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(blockName).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(blockName).not.toBe(exprName);
    });

    test("block-local const rename CHANGES __h_ (alpha-equivalence covers params only)", async () => {
      // PIN (SHOULD 3 / ratified): the canonicalizer rewrites Arrow *parameters*,
      // not block-local VarDecl binders. Renaming `const x` → `const y` inside
      // an otherwise identical block-bodied handler is a real identity change —
      // documented decision, not a bug (templates avoided this by forbidding
      // block bodies entirely). Built as NF (not source): block-local binders
      // are not modelled by the attr-Ident resolver, so this pins the *hash*
      // law over the structural form.
      const blockBody = (local: string) =>
        proto(
          "Block",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [proto("Ident", [local]), proto("Missing"), proto("NumLit", ["1"])],
            ),
            proto(
              "ExprStmt",
              [],
              [
                proto(
                  "Call",
                  [],
                  [
                    proto("Member", ["set"], [proto("Ident", ["a"])]),
                    proto("Missing"),
                    proto("Ident", [local]),
                  ],
                ),
              ],
            ),
          ],
        );
      const withX = await mintHandlerArrow(blockBody("x"));
      const withY = await mintHandlerArrow(blockBody("y"));
      const nx = await handlerLiftName(withX, new Map());
      const ny = await handlerLiftName(withY, new Map());
      expect(nx).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(ny).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(nx).not.toBe(ny);
    });

    test("alpha-renames parameter roots inside typeof annotations", async () => {
      // A parameter rename must not move handler identity when the same binder
      // appears as a typeof query root. Semantic type edits remain identity
      // relevant; only the bound name is canonicalized with the parameter.
      // Built as NF (nested callback body of a zero-param bind arrow).
      const typedNested = (param: string) =>
        proto(
          "Arrow",
          [],
          [
            proto(
              "ParamList",
              [],
              [proto("Param", [param], [typeAnnFromText(`typeof ${param}`), proto("Missing")])],
            ),
            proto("Missing"),
            proto("Ident", [param]),
            proto("Missing"),
          ],
        );
      const withX = await mintHandlerArrow(typedNested("x"));
      const withY = await mintHandlerArrow(typedNested("y"));
      const nx = await handlerLiftName(withX, new Map());
      const ny = await handlerLiftName(withY, new Map());
      expect(nx).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(ny).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(nx).toBe(ny);
    });

    test("object-pattern handler identity alpha-renames binders but retains key, type and body semantics", async () => {
      const identity = async (parameter: string, body: string): Promise<string> => {
        const graph = await normalizeSource(
          [
            "export function Card(props: {}) {",
            "  const [n, setN] = createSignal(0);",
            `  return <button onClick={(${parameter}) => ${body}} />;`,
            "}",
          ].join("\n"),
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        );
        return handlerLiftName(bindArrows(graph)[0]!, new Map());
      };
      const base = await identity("{ value: local }: { value: number }", "setN(local)");
      const renamed = await identity(
        "{ /* formatting */ value: other }: { value: number }",
        "setN(other)",
      );
      expect(renamed).toBe(base);
      expect(await identity("{ count: local }", "setN(local)")).not.toBe(
        await identity("{ value: local }", "setN(local)"),
      );
      expect(await identity("{ value: local }: { value: string }", "setN(local)")).not.toBe(base);
      expect(await identity("{ value: local }: { value: number }", "setN(local + 1)")).not.toBe(
        base,
      );
    });
  });

  describe("identical arrows at two sites share one __h_ identity; bind edges stay per-site", () => {
    test("two onTap sites with the same arrow body share one handlerLiftName; two Attr edges remain", async () => {
      const src = [
        "export function Card(props: { label: string }) {",
        "  const [a, setA] = createSignal(0);",
        "  return (",
        "    <Stack>",
        '      <Text id="t1" onTap={() => setA(1)}>{props.label}</Text>',
        '      <Text id="t2" onTap={() => setA(1)}>{props.label}</Text>',
        "    </Stack>",
        "  );",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(2);
      const names = await liftNames(g);
      expect(names).toHaveLength(2);
      expect(names[0]).toBe(names[1]);
      expect(names[0]).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      // Content-identical arrows share a merkle id; identity is derived, not stored.
      expect(arrows[0]!.id).toBe(arrows[1]!.id);
      // Per-site bind edges: two onTap Attrs in the tree (structural, not hoisted).
      const onTapAttrs: NormNode[] = [];
      const walk = (n: NormNode): void => {
        if (n.kind === "Attr" && n.atoms[0] === "onTap") onTapAttrs.push(n);
        for (const c of n.children) walk(c);
      };
      walk(g);
      expect(onTapAttrs).toHaveLength(2);
      expect(onTapAttrs[0]).not.toBe(onTapAttrs[1]); // two edge sites
      expect(onTapAttrs[0]!.children[0]).toBe(arrows[0]);
      expect(onTapAttrs[1]!.children[0]).toBe(arrows[1]);
    });
  });

  describe("native bind parameters", () => {
    test("the historical untyped parameter fixture now admits and fixpoints", async () => {
      const graph = await expectFixpoint(readFixture("invalid", "param-arrow.tsx"));
      expect(bindArrows(graph)).toHaveLength(1);
    });
  });

  describe("async/optional bind bodies keep their commissioned lanes", () => {
    test("an async bind arrow preserves Await and the async marker", async () => {
      const source = [
        "export function Card(props: { label: string }) {",
        "  const [editing, setEditing] = createSignal(false);",
        "  return <Text onTap={async () => await Promise.resolve(setEditing(true))}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const graph = await expectFixpoint(source);
      const arrow = bindArrows(graph)[0]!;
      expect(arrow.atoms).toEqual(["async"]);
      const hasAwait = (node: NormNode): boolean =>
        node.kind === "Await" || node.children.some(hasAwait);
      expect(hasAwait(arrow)).toBe(true);
    });

    test("a native tuple setter is admitted in the bind body and fixpoints", async () => {
      const source = [
        "export function Card(props: { label: string }) {",
        "  const [editing, setEditing] = createSignal(false);",
        "  return <Text onTap={() => setEditing(true)}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const graph = await expectFixpoint(source);
      expect(bindArrows(graph)).toHaveLength(1);
      expect(await liftNames(graph)).toHaveLength(1);
    });

    test("destructured handler locals stay out of captures while the outer setter remains", async () => {
      const source = [
        "export function Card(props: {}) {",
        '  const [draft, setDraft] = createSignal("");',
        "  return <input onInput={({ currentTarget: { value: next } }) => setDraft(next)} />;",
        "}",
      ].join("\n");
      const graph = await expectFixpoint(source);
      const arrow = bindArrows(graph)[0]!;
      expect(collectFreeReferences(arrow)).toContain("setDraft");
      expect(collectFreeReferences(arrow)).not.toContain("currentTarget");
      expect(collectFreeReferences(arrow)).not.toContain("value");
      expect(collectFreeReferences(arrow)).not.toContain("next");
    });

    test("destructured handler binders shadow component props, getter and setter names", async () => {
      const source = [
        "export function Card(props: {}) {",
        '  const [draft, setDraft] = createSignal("");',
        "  return <button onClick={({ props, draft, setDraft }) => { props; draft; setDraft; }} />;",
        "}",
      ].join("\n");
      const graph = await expectFixpoint(source);
      expect(collectFreeReferences(bindArrows(graph)[0]!)).toEqual([]);
    });

    test("switch clauses share local scope for free refs, KST_UNRESOLVED_IDENTIFIER, and lift hashes", async () => {
      const source = [
        "export function Card(props: { label: string }) {",
        "  const [mode, setMode] = createSignal(0);",
        "  return <Text onTap={() => {",
        "    switch (mode()) {",
        "      case 0:",
        "        const local = 1;",
        "        break;",
        "      default:",
        "        local;",
        "    }",
        "  }}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const graph = await expectFixpoint(source);
      expect(collectFreeReferences(graph)).not.toContain("local");
      const names = await liftNames(graph);
      expect(names).toHaveLength(1);
      const reparsed = await normalizeSource(
        printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(await liftNames(reparsed)).toEqual(names);
    });

    test("JSX-bodied bind arrows (direct / fragment / return / array / call / object) all steer KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED", async () => {
      // Attack: previously leaked to KST_MALFORMED_WIRE_INPUT / KST_INVALID_JSX_ATTRIBUTE_OR_CHILD / KST_UNRESOLVED_IDENTIFIER — every
      // out-of-action-slice body must name-this-handler up front.
      const shapes: ReadonlyArray<{ label: string; source: string }> = [
        {
          label: "direct Element body",
          source: 'const root = <Text onTap={() => <Text id="t" />} />;\n',
        },
        {
          label: "JSX fragment body",
          source: "const root = <Text onTap={() => <>x</>} />;\n",
        },
        {
          label: "return Element",
          source: 'const root = <Text onTap={() => { return <Text id="t" />; }} />;\n',
        },
        {
          label: "Element in array",
          source: 'const root = <Text onTap={() => [<Text id="t" />]} />;\n',
        },
        {
          label: "Element in call arg",
          source: [
            "function f() {}",
            'const root = <Text onTap={() => f(<Text id="t" />)} />;',
            "",
          ].join("\n"),
        },
        {
          label: "Element in object prop",
          source: 'const root = <Text onTap={() => ({ a: <Text id="t" /> })} />;\n',
        },
      ];
      for (const { label, source } of shapes) {
        const thrown = await normalizeSource(source, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, label).toBeInstanceOf(NormalizeError);
        const err = thrown as NormalizeError;
        expect(err.code, label).toBe("KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED");
        expect(err.fault, label).toBe("user");
        expect(err.repair?.id, label).toBe("name-this-handler");
      }
    });
  });

  describe("PropRead handler passthrough (onTap={props.onSave}) is unchanged", () => {
    test("with-handler-style PropRead still lowers and prints as props.onSave", async () => {
      const src = [
        "export function SaveButton(props: { onSave: () => void }) {",
        '  return <Button id="save" label="Save" onTap={props.onSave} />;',
        "}",
        "function doSave() {}",
        "const root = <SaveButton onSave={doSave} />;",
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(bindArrows(g)).toHaveLength(0);
      const findOnTap = (n: NormNode): NormNode | undefined => {
        if (n.kind === "Attr" && n.atoms[0] === "onTap") return n;
        for (const c of n.children) {
          const hit = findOnTap(c);
          if (hit) return hit;
        }
        return undefined;
      };
      const onTap = findOnTap(g)!;
      expect(onTap.children[0]!.kind).toBe("PropRead");
      expect(onTap.children[0]!.atoms).toEqual(["onSave"]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "onTap={props.onSave}",
      );
    });
  });

  describe("ordinary component function-valued props", () => {
    test("Arrow on a non-on[A-Z] component attr round-trips as an ordinary prop", async () => {
      const src = "const root = <Text value={() => 1} />;\n";
      const g = await expectFixpoint(src);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={() => 1}",
      );
    });
  });

  describe("forged __h_ id rejects at graph NF via recompute-and-compare provenance", () => {
    test("forged root content-id on a bind arrow throws; real arrow still mints", async () => {
      const src = [
        "const [a, setA] = createSignal(0);",
        "const root = <Text onTap={() => setA(1)} />;",
        "",
      ].join("\n");
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const arrow = bindArrows(g)[0]!;
      const real = await handlerLiftName(arrow, new Map());
      expect(real).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));

      const forged = { ...arrow, id: "b3:" + "0".repeat(CANONICAL_DIGEST_HEX_LENGTH) };
      await expect(handlerLiftName(forged as never, new Map())).rejects.toThrow(
        /recompute|canonical/i,
      );
      // Still mints from the real node after the refuse.
      expect(await handlerLiftName(arrow, new Map())).toBe(real);
    });

    test("pre-canonicalization nodes (no content id) throw; a defaulted parameter mints", async () => {
      const protoish = {
        kind: "Arrow",
        atoms: [] as string[],
        children: [
          { kind: "ParamList", atoms: [], children: [] },
          { kind: "Missing", atoms: [], children: [] },
          {
            kind: "Call",
            atoms: [],
            children: [
              {
                kind: "Member",
                atoms: ["set"],
                children: [{ kind: "Ident", atoms: ["a"], children: [] }],
              },
              { kind: "NumLit", atoms: ["1"], children: [] },
            ],
          },
        ],
      };
      await expect(handlerLiftName(protoish as never, new Map())).rejects.toThrow(/canonical NF/);

      const defaultedParamArrow = await assignIds(
        proto(
          "Arrow",
          [],
          [
            proto(
              "ParamList",
              [],
              [
                proto("Param", ["a"], [proto("Missing"), proto("Missing")]),
                proto("Param", ["b"], [proto("Missing"), proto("NumLit", ["0"])]),
              ],
            ),
            proto("Missing"),
            proto("Ident", ["a"]),
            proto("Missing"),
          ],
        ),
      );
      await expect(handlerLiftName(defaultedParamArrow, new Map())).resolves.toMatch(/^__h_/);
    });
  });

  describe("CRITICAL 1 — reparse-congruence rejects divergent wire; admits legal undefined", () => {
    // Law (driver 2026-07-17): PRINT candidate in pinned attr wrapper → RE-LOWER
    // → require content-id match. No per-shape atom blacklist. Structural
    // zero-param / non-Element checks remain as cheap fast-fails in ir.

    test("pinned source-image wrapper is the attr-context shell (free Idents seeded)", async () => {
      const legal = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [
            proto("Member", ["set"], [proto("Ident", ["a"])]),
            proto("Missing"),
            proto("NumLit", ["1"]),
          ],
        ),
      );
      // Free Ident `a` is seeded so KST_UNRESOLVED_IDENTIFIER does not reject the isolated
      // re-lower; the Arrow content id is compared alone.
      expect(handlerArrowSourceImage(legal)).toBe(
        ["const a = 0;", "const root = (", "  <Text onTap={() => a.set(1)} />", ");", ""].join(
          "\n",
        ),
      );
    });

    test("a template-bound handler reparses under its For item scope", async () => {
      const graph = await normalizeSource(
        "export function App(props: { rows: { title: string }[] }) {\n" +
          "  return <For each={props.rows}>{(row) =>\n" +
          "    <Button onTap={() => row.title = 'after'}>{row.title}</Button>\n" +
          "  }</For>;\n" +
          "}\n",
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const arrow = bindArrows(graph)[0]!;
      const component = componentContextFor(graph, arrow);
      const env = new Map([["row", "0:tpl-binder:0:0"]]);
      const image = handlerArrowSourceImage(arrow, component, ["row"]);
      expect(image).toContain("<For each={templateItems$0()}");
      expect(image).toContain('row.title = "after"');
      await expect(handlerLiftName(arrow, env, component, ["row"])).resolves.toMatch(
        new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
    });

    test("Ident(['true']) refuses at lift + reparse-congruence (print→BoolLit)", async () => {
      const forged = await mintHandlerArrow(proto("Ident", ["true"]));
      await expect(handlerLiftName(forged, new Map())).rejects.toThrow(
        /source-image|diverges|re-lower/i,
      );
      await expect(assertHandlerReparseCongruence(forged)).rejects.toThrow(
        /source-image|diverges|re-lower/i,
      );
      // Structural wire validate still admits (provenance is congruence, not
      // the atom blacklist) — congruence is the fail-closed gate.
      const live = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [
                        proto(
                          "Attr",
                          ["onTap"],
                          [
                            proto(
                              "Arrow",
                              [],
                              [
                                proto("ParamList"),
                                proto("Missing"),
                                proto("Ident", ["true"]),
                                proto("Missing"),
                              ],
                            ),
                          ],
                        ),
                      ],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(live)).not.toThrow();
    });

    test("NumLit(['01']) / ['NaN'] / ['Infinity'] refuse at lift + congruence", async () => {
      for (const atom of ["01", "NaN", "Infinity"] as const) {
        const forged = await mintHandlerArrow(proto("NumLit", [atom]));
        await expect(handlerLiftName(forged, new Map()), atom).rejects.toThrow(
          /source-image|diverges|re-lower/i,
        );
        await expect(assertHandlerReparseCongruence(forged), atom).rejects.toThrow(
          /source-image|diverges|re-lower/i,
        );
      }
    });

    test("wire JSX hidden in VarDecl initializer refuses congruence (print≢re-lower)", async () => {
      // Attack: Block admits VarDecl with Element init; source JSX prewalk
      // rejects the authored form, but a correctly-hashed wire handler of
      // `() => { const x = <Text/>; }` previously validated and minted __h_.
      const forged = await mintHandlerArrow(
        proto(
          "Block",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["x"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [proto("AttrList", [], []), proto("Missing"), proto("Missing")],
                ),
              ],
            ),
          ],
        ),
      );
      await expect(assertHandlerReparseCongruence(forged)).rejects.toThrow(
        /source-image|re-lower|diverges/i,
      );
      await expect(handlerLiftName(forged, new Map())).rejects.toThrow(
        /source-image|re-lower|diverges/i,
      );
    });

    test("LEGAL: onTap={() => undefined} admits (undefined is Ident; congruence stable)", async () => {
      // Regression: the retired atom blacklist treated Ident(["undefined"]) as
      // un-authorable; source lowering represents `undefined` as Ident and
      // print↔reparse is stable — reparse-congruence admits.
      const src = "const root = <Text onTap={() => undefined} />;\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      expect(arrows[0]!.children[2]!.kind).toBe("Ident");
      expect(arrows[0]!.children[2]!.atoms).toEqual(["undefined"]);
      const name = await handlerLiftName(arrows[0]!, new Map());
      expect(name).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      await expect(assertHandlerReparseCongruence(arrows[0]!)).resolves.toBeUndefined();
      // Named action with the same body still admits (unchanged path).
      await expect(
        normalizeSource("function a() { undefined; }\nconst root = <Text onTap={a} />;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).resolves.toBeDefined();
    });

    test("legal canonical handler still mints, validates, and is source-image congruent", async () => {
      const legal = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [
            proto("Member", ["set"], [proto("Ident", ["a"])]),
            proto("Missing"),
            proto("NumLit", ["1"]),
          ],
        ),
      );
      const name = await handlerLiftName(legal, new Map());
      expect(name).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      await expect(assertHandlerReparseCongruence(legal)).resolves.toBeUndefined();

      const live = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [
                        proto(
                          "Attr",
                          ["onTap"],
                          [
                            proto(
                              "Arrow",
                              [],
                              [
                                proto("ParamList"),
                                proto("Missing"),
                                proto(
                                  "Call",
                                  [],
                                  [
                                    proto("Member", ["set"], [proto("Ident", ["a"])]),
                                    proto("Missing"),
                                    proto("NumLit", ["1"]),
                                  ],
                                ),
                                proto("Missing"),
                              ],
                            ),
                          ],
                        ),
                      ],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(live)).not.toThrow();
    });
  });

  describe("CRITICAL 2 — seeded-scope depth collision: enclosing binders never alias nested params", () => {
    test("() => use(inner,(x)=>x) and () => use(inner,(x)=>inner) mint DIFFERENT __h_ under nested-For env", async () => {
      // Attack: restarting at depth 0 under seed {inner → 0:tpl-binder:1:0}
      // made nested param x also 0:tpl-binder:1:0, collapsing both handlers to
      // use(B1,(B1)=>B1). Fix: start binder numbering BELOW the seeded max depth.
      const nestedX = proto(
        "Arrow",
        [],
        [
          proto("ParamList", [], [proto("Param", ["x"], [proto("Missing"), proto("Missing")])]),
          proto("Missing"),
          proto("Ident", ["x"]),
          proto("Missing"),
        ],
      );
      const nestedInner = proto(
        "Arrow",
        [],
        [
          proto("ParamList", [], [proto("Param", ["x"], [proto("Missing"), proto("Missing")])]),
          proto("Missing"),
          proto("Ident", ["inner"]),
          proto("Missing"),
        ],
      );
      const capture = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [proto("Ident", ["use"]), proto("Missing"), proto("Ident", ["inner"]), nestedX],
        ),
      );
      const free = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [proto("Ident", ["use"]), proto("Missing"), proto("Ident", ["inner"]), nestedInner],
        ),
      );
      const nCapture = await handlerLiftName(capture, NESTED_FOR_ENV);
      const nFree = await handlerLiftName(free, NESTED_FOR_ENV);
      expect(nCapture).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(nFree).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(nCapture).not.toBe(nFree);
    });

    test("enclosing-binder RENAME invariance still holds under seeded env", async () => {
      // Pure rename of the seeded free name (inner→item) with the same
      // canonical binder token must keep the identity.
      const body = proto(
        "Call",
        [],
        [
          proto("Ident", ["use"]),
          proto("Missing"),
          proto("Ident", ["inner"]),
          proto("NumLit", ["1"]),
        ],
      );
      const bodyRenamed = proto(
        "Call",
        [],
        [
          proto("Ident", ["use"]),
          proto("Missing"),
          proto("Ident", ["item"]),
          proto("NumLit", ["1"]),
        ],
      );
      const a = await mintHandlerArrow(body);
      const b = await mintHandlerArrow(bodyRenamed);
      const envA = new Map([["inner", "0:tpl-binder:1:0"]]);
      const envB = new Map([["item", "0:tpl-binder:1:0"]]);
      expect(await handlerLiftName(a, envA)).toBe(await handlerLiftName(b, envB));
    });

    test("empty-env nested arrows still distinguish capture vs free (no regression)", async () => {
      const nestedX = proto(
        "Arrow",
        [],
        [
          proto("ParamList", [], [proto("Param", ["x"], [proto("Missing"), proto("Missing")])]),
          proto("Missing"),
          proto("Ident", ["x"]),
          proto("Missing"),
        ],
      );
      const nestedInner = proto(
        "Arrow",
        [],
        [
          proto("ParamList", [], [proto("Param", ["x"], [proto("Missing"), proto("Missing")])]),
          proto("Missing"),
          proto("Ident", ["inner"]),
          proto("Missing"),
        ],
      );
      const capture = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [proto("Ident", ["use"]), proto("Missing"), proto("Ident", ["inner"]), nestedX],
        ),
      );
      const free = await mintHandlerArrow(
        proto(
          "Call",
          [],
          [proto("Ident", ["use"]), proto("Missing"), proto("Ident", ["inner"]), nestedInner],
        ),
      );
      expect(await handlerLiftName(capture, new Map())).not.toBe(
        await handlerLiftName(free, new Map()),
      );
    });
  });

  describe("IMPORTANT 1 — __h_/__m_/__t_ prefix squatting (every binding position)", () => {
    // Fence lives at graph normalize (bindingName → KST_RESERVED_BINDING_NAME rename-declaration)
    // AND at IR isBindingNameAtom for EVERY binding position (FuncDecl name,
    // VarDecl Ident-child name, Param, declaration names, import aliases at source).
    // Derive-side KST_INLINE_HANDLER_INVALID remains for edges.
    test("authored action named __h_<64hex> fails closed at normalize (KST_RESERVED_BINDING_NAME)", async () => {
      const hex = "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
      const src = [
        `function __h_${hex}() {}`,
        `const root = <Text onTap={__h_${hex}} />;`,
        "",
      ].join("\n");
      const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      const err = thrown as NormalizeError;
      expect(err.code).toBe("KST_RESERVED_BINDING_NAME");
      expect(err.repair?.id).toBe("rename-declaration");
    });

    test("authored decls under __m_ / __t_ / __pc_ / __pm_ prefixes also refuse (same fence)", async () => {
      // `__pc_` is the prop-capture handle namespace (#136 $pc$N collision);
      // `__pm_` is the private component-method invoker namespace.
      const hex = "b".repeat(CANONICAL_DIGEST_HEX_LENGTH);
      for (const prefix of ["__m_", "__t_", "__pc_", "__pm_"] as const) {
        const name = `${prefix}${hex}`;
        const src = `function ${name}() {}\nconst root = <Text onTap={${name}} />;\n`;
        const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, prefix).toBeInstanceOf(NormalizeError);
        expect((thrown as NormalizeError).code, prefix).toBe("KST_RESERVED_BINDING_NAME");
      }
    });

    test("authored $pc$0 is legal Ident but does not collide with generated __pc_ handles", async () => {
      // Generated handles use reserved `__pc_N`; authored `$pc$0` is a normal
      // binding and cannot suppress a prop-capture handle.
      const src = [
        "export function Card(props: { valid: boolean }) {",
        "  const [$pc$0, set$pc$0] = createSignal(99);",
        "  return <Text invalid={!props.valid}>{$pc$0()}</Text>;",
        "}",
        "const root = <Card valid={true} />;",
        "",
      ].join("\n");
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(g.kind).toBe("Module");
    });

    test("authored pm_0 and $pm$0 remain legal ordinary bindings", async () => {
      const src = [
        "const [pm_0, setPm_0] = createSignal(1);",
        "const [$pm$0, set$pm$0] = createSignal(2);",
        "const root = <Text>{pm_0() + $pm$0()}</Text>;",
        "",
      ].join("\n");
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(g.kind).toBe("Module");
    });

    test("wire FuncDecl named __h_<64hex> refuses validateNode (KST_MALFORMED_WIRE_INPUT)", async () => {
      const hex = "c".repeat(CANONICAL_DIGEST_HEX_LENGTH);
      const live = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "FuncDecl",
              [`__h_${hex}`],
              [proto("ParamList"), proto("Missing"), proto("Block"), proto("Missing")],
            ),
          ],
        ),
      );
      expect(() => validateNode(live)).toThrowError(/KST_MALFORMED_WIRE_INPUT|bad atoms/);
    });

    test("wire VarDecl Ident name __h_<64hex> refuses validateNode (KST_MALFORMED_WIRE_INPUT)", async () => {
      const hex = "d".repeat(CANONICAL_DIGEST_HEX_LENGTH);
      const live = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [proto("Ident", [`__h_${hex}`]), proto("Missing"), proto("NumLit", ["1"])],
            ),
          ],
        ),
      );
      expect(() => validateNode(live)).toThrowError(/KST_MALFORMED_WIRE_INPUT|bad child/);
    });

    test("ordinary action names still admit", async () => {
      const src = ["function doSave() {}", "const root = <Text onTap={doSave} />;", ""].join("\n");
      await expect(
        normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toBeDefined();
    });
  });

  describe("DEPTH GUARD — rejectJsxInBindBody honors MAX_NF_DEPTH → KST_SOURCE_NESTING_DEPTH_EXCEEDED", () => {
    test("deeply nested expression in bind-arrow body yields KST_SOURCE_NESTING_DEPTH_EXCEEDED (not RangeError)", async () => {
      // Build a parser-friendly deep paren nest hosting a JSX element so the
      // up-front JSX walk (not the later expr walk) is the first to overflow
      // the bound. Depth is counted on the TS node tree during the JSX prewalk.
      const deep = (n: number): string => {
        let s = "<Text />";
        for (let i = 0; i < n; i++) s = `(${s})`;
        return s;
      };
      const nest = MAX_NF_DEPTH + 200;
      const src = `const root = <Text onTap={() => ${deep(nest)}} />;\n`;
      const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
      expect(thrown).not.toBeInstanceOf(RangeError);
    });
  });

  describe("encoded→decoded wire-module round-trip for a legal bind arrow", () => {
    test("normalize → encode → decode → validate → print∘parse ≅ g and re-lifts the same __h_", async () => {
      const src = [
        "const [a, setA] = createSignal(0);",
        "const root = <Text onTap={() => setA(1)} />;",
        "",
      ].join("\n");
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const wire = encode(g);
      const decoded = decode(wire);
      expect(() => validateNode(decoded)).not.toThrow();
      expect(deepEqualNode(g, decoded)).toBe(true);
      await expect(admitWireFromSource(decoded)).resolves.toBeDefined();
      const names = await liftNames(g);
      expect(await liftNames(decoded)).toEqual(names);
      // Print of the decoded module re-normalizes to the same graph.
      const reparsed = await normalizeSource(
        printModule(decoded, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(deepEqualNode(g, reparsed)).toBe(true);
      expect(await liftNames(reparsed)).toEqual(names);
    });
  });

  // ── Round-3 — architectural ingress + residual findings ────────────────
  describe("ROUND-3 — wire-admission ingress (congruence is the ingress law)", () => {
    test("admitWireProject rejects a decoded module whose bind arrow fails reparse-congruence (KST_MALFORMED_WIRE_INPUT)", async () => {
      // Legal substrate module, then forge Ident(['true']) into the handler body
      // while preserving a content-id that matches the forged tree (structural
      // validateNode admits; congruence must refuse at ingress).
      const withForged = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [
                        proto(
                          "Attr",
                          ["onTap"],
                          [
                            proto(
                              "Arrow",
                              [],
                              [
                                proto("ParamList"),
                                proto("Missing"),
                                proto("Ident", ["true"]),
                                proto("Missing"),
                              ],
                            ),
                          ],
                        ),
                      ],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(withForged)).not.toThrow();
      const thrown = await admitWireProject(
        [{ nf: withForged, path: "app/main.tsx" }],
        "wire",
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
      expect((thrown as NormalizeError).fault).toBe("user");
      expect((thrown as NormalizeError).message).toMatch(/canonical re-validation/);
    });

    test("admitWireProject admits a legal bind-arrow module", async () => {
      const src =
        "const [a, setA] = createSignal(0);\nconst root = <Text onTap={() => setA(1)} />;\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      await expect(admitWireFromSource(g)).resolves.toBeDefined();
    });
  });

  describe("ROUND-3 — prefix fence completeness (ComponentParams + binding positions)", () => {
    test("wire ComponentParams destructured local __h_squat refuses validateNode (KST_MALFORMED_WIRE_INPUT)", async () => {
      const live = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "ComponentDecl",
              ["Card"],
              [
                proto("ComponentParams", ["x", "__h_squat"], [typeAnnFromText("{ x: number }")]),
                proto("Missing"),
                forgedComponentBlock(),
                proto("Missing"),
                proto("Missing"),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(live)).toThrowError(/KST_MALFORMED_WIRE_INPUT|bad atoms/);
    });

    test("source ComponentParams destructured local __h_squat refuses normalize (KST_RESERVED_BINDING_NAME)", async () => {
      const src = [
        "function Card({ x: __h_squat }: { x: number }) {",
        "  return <Text />;",
        "}",
        "const root = <Card x={1} />;",
        "",
      ].join("\n");
      const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_RESERVED_BINDING_NAME");
    });
  });

  describe("ROUND-3 — slice parity: inline bind-arrow FuncDecl scope (named-action parity)", () => {
    test("onTap={() => { function f() {}; f(); }} admits and mints __h_", async () => {
      const inline = "const root = <Text onTap={() => { function f() {}; f(); }} />;\n";
      const named = [
        "function a() { function f() {}; f(); }",
        "const root = <Text onTap={a} />;",
        "",
      ].join("\n");
      const gInline = await normalizeSource(inline, { catalogRecords: EMPTY_CATALOG_RECORDS });
      await expect(
        normalizeSource(named, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toBeDefined();
      const arrows = bindArrows(gInline);
      expect(arrows).toHaveLength(1);
      const name = await handlerLiftName(arrows[0]!, new Map());
      expect(name).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      await expect(
        admitWireProject([{ nf: gInline, path: "app/main.tsx" }], "wire"),
      ).resolves.toBeDefined();
    });

    test("forward local binding f(); function f() {} admits in bind-arrow body", async () => {
      const src = "const root = <Text onTap={() => { f(); function f() {} }} />;\n";
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      expect(await handlerLiftName(arrows[0]!, new Map())).toMatch(
        new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
    });

    test("inline local-fn body and equivalent named action share the same __h_ modulo bind spelling", async () => {
      // Same body named vs inline onTap. Convergence ends CONTAINER identity —
      // the named form is a FuncDecl with no Arrow — but the slice itself is
      // what parity is about, and both lower to the identical Block.
      const body = "{ function f() {}; f(); }";
      const inline = `const root = <Text onTap={() => ${body}} />;\n`;
      const named = [`function a() ${body}`, "const root = <Text onTap={a} />;", ""].join("\n");
      const gInline = await normalizeSource(inline, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const gNamed = await normalizeSource(named, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const inlineArrow = bindArrows(gInline)[0]!;
      const namedDecl = gNamed.children.find((c) => c.kind === "FuncDecl")!;
      // Both containers are [ParamList, TypeAnn, Block]; the Block is the slice.
      const inlineBody = inlineArrow.children[2]!;
      const namedBody = namedDecl.children[2]!;
      expect(inlineBody.kind).toBe("Block");
      expect(namedBody.kind).toBe("Block");
      expect(deepEqualNode(inlineBody, namedBody)).toBe(true);
      expect(namedBody.id).toBe(inlineBody.id);
    });
  });

  describe("ROUND-3 — binderDepthOf input validation", () => {
    test("unsafe scope depth 9007199254740992 rejects (no d+1===d collision)", async () => {
      const arrow = await mintHandlerArrow(
        proto("Call", [], [proto("Ident", ["a"]), proto("Missing"), proto("NumLit", ["1"])]),
      );
      // Build a zero-param body that is a free Ident so env values are consulted.
      const body = await mintHandlerArrow(proto("Ident", ["x"]));
      const badEnv = new Map<string, string>([["outer", "0:tpl-binder:9007199254740992:0"]]);
      await expect(handlerLiftName(body, badEnv)).rejects.toThrow(
        /binder depth|out of range|safe integer/,
      );
      // Legal safe depth still works.
      const okEnv = new Map<string, string>([["outer", "0:tpl-binder:1:0"]]);
      await expect(handlerLiftName(body, okEnv)).resolves.toMatch(
        new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
      void arrow;
    });
  });

  describe("ROUND-3 — language values preserve their native JSX meaning", () => {
    test("undefined admits in a native handler and ordinary native value attribute", async () => {
      await expectFixpoint("const root = <button onClick={() => undefined} />;\n");
      const graph = await expectFixpoint("const root = <input value={undefined} />;\n");
      expect(firstAttrValue(graph, "value")).toMatchObject({
        kind: "Ident",
        atoms: ["undefined"],
      });
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={undefined}",
      );
    });

    test("NaN/Infinity in handler body admit; on ordinary attr reject", async () => {
      await expect(
        normalizeSource("const root = <Text onTap={() => NaN} />;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).resolves.toBeDefined();
      await expect(
        normalizeSource("const root = <Text onTap={() => Infinity} />;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).resolves.toBeDefined();
      for (const lit of ["NaN", "Infinity"] as const) {
        const thrown = await normalizeSource(`const root = <Text value={${lit}} />;\n`, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, lit).toBeInstanceOf(NormalizeError);
        expect((thrown as NormalizeError).code, lit).toBe("KST_UNRESOLVED_IDENTIFIER");
      }
    });
  });

  describe("ROUND-3 — wrapper seed edge: free module const named root", () => {
    test("handler body may freely reference a module const named root (admits)", async () => {
      const src = [
        "const [root, setRoot] = createSignal(0);",
        // View binding cannot also be `root` — use a different view name.
        "const view = <Text onTap={() => setRoot(1)} />;",
        "",
      ].join("\n");
      // `root` as both signal and free capture in the handler — the congruence
      // wrapper must not reserve `root` when it is a free Ident of the body.
      const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      const name = await handlerLiftName(arrows[0]!, new Map());
      expect(name).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      await expect(assertHandlerReparseCongruence(arrows[0]!)).resolves.toBeUndefined();
      await expect(admitWireFromSource(g)).resolves.toBeDefined();
    });

    test("forward-captured block local is not wrapper-seeded (blockOwnBindings parity)", async () => {
      // `const f = () => x; const x = 1` — x is block-local (forward capture),
      // not a free module capture. freeIdentsInHandler must use blockOwnBindings
      // so `x` is never seeded as `const x = 0` in the congruence wrapper.
      const arrow = await mintHandlerArrow(
        proto(
          "Block",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["f"]),
                proto("Missing"),
                proto(
                  "Arrow",
                  [],
                  [proto("ParamList"), proto("Missing"), proto("Ident", ["x"]), proto("Missing")],
                ),
              ],
            ),
            proto(
              "VarDecl",
              ["const"],
              [proto("Ident", ["x"]), proto("Missing"), proto("NumLit", ["1"])],
            ),
            proto("ExprStmt", [], [proto("Call", [], [proto("Ident", ["f"]), proto("Missing")])]),
          ],
        ),
      );
      const image = handlerArrowSourceImage(arrow);
      // No seed decl for the block-local `x`; only the root shell.
      expect(image).not.toMatch(/const x = 0;/);
      expect(image).not.toMatch(/^const x = /m);
      // Free module captures would appear as seed decls before `const root`;
      // forward-captured `x` must not.
      expect(image).toMatch(/^const root = \(/);
      expect(image).toContain("const f = () => x");
      expect(image).toContain("const x = 1");
      // Legal handlers still admit via congruence.
      await expect(assertHandlerReparseCongruence(arrow)).resolves.toBeUndefined();
    });

    test("a ForOf array-pattern binder is not wrapper-seeded as a free ident", async () => {
      const arrow = await mintHandlerArrow(
        proto(
          "Block",
          [],
          [
            proto(
              "ForOf",
              ["const"],
              [
                proto("ArrayPattern", [], [proto("Ident", ["k"])]),
                proto("Ident", ["xs"]),
                proto("Block", [], [proto("ExprStmt", [], [proto("Ident", ["k"])])]),
              ],
            ),
          ],
        ),
      );
      const image = handlerArrowSourceImage(arrow);
      expect(image).not.toMatch(/const k = 0;/);
      expect(image).toMatch(/const xs = 0;/);
      await expect(assertHandlerReparseCongruence(arrow)).resolves.toBeUndefined();
    });
  });

  // ── Round-4 — mandatory admission immutability + fail-closed ───────────
  describe("wire admission provenance", () => {
    test("admitWireProject provenance wire → user/refuse-wire; internal → system/report-system-fault", async () => {
      const forgedArrow = await mintHandlerArrow(proto("Ident", ["true"]));
      const withForged = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [
                        proto(
                          "Attr",
                          ["onTap"],
                          [
                            proto(
                              "Arrow",
                              [],
                              [
                                proto("ParamList"),
                                proto("Missing"),
                                proto("Ident", ["true"]),
                                proto("Missing"),
                              ],
                            ),
                          ],
                        ),
                      ],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      void forgedArrow;
      const wireErr = await admitWireProject(
        [{ nf: withForged, path: "app/main.tsx" }],
        "wire",
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(wireErr).toBeInstanceOf(NormalizeError);
      expect((wireErr as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
      expect((wireErr as NormalizeError).fault).toBe("user");
      expect((wireErr as NormalizeError).repair?.id).toBe("refuse-wire");

      const intErr = await admitWireProject(
        [{ nf: withForged, path: "app/main.tsx" }],
        "internal",
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(intErr).toBeInstanceOf(NormalizeError);
      expect((intErr as NormalizeError).code).toBe("KST_INTERNAL_FAULT");
      expect((intErr as NormalizeError).fault).toBe("system");
      expect((intErr as NormalizeError).repair?.id).toBe("report-system-fault");
    });
  });

  describe("ROUND-4 — ComponentParams property-name positive (local-only fence)", () => {
    test("{ __h_label: label } and { default: value } admit; { x: __h_squat } rejects", async () => {
      const okLabel = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "ComponentDecl",
              ["Card"],
              [
                proto(
                  "ComponentParams",
                  ["__h_label", "label"],
                  [typeAnnFromText("{ __h_label: string }")],
                ),
                proto("Missing"),
                forgedComponentBlock(),
                proto("Missing"),
                proto("Missing"),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(okLabel)).not.toThrow();

      const okDefault = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "ComponentDecl",
              ["Card"],
              [
                proto(
                  "ComponentParams",
                  ["default", "value"],
                  [typeAnnFromText("{ default: number }")],
                ),
                proto("Missing"),
                forgedComponentBlock(),
                proto("Missing"),
                proto("Missing"),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(okDefault)).not.toThrow();

      const badLocal = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "ComponentDecl",
              ["Card"],
              [
                proto("ComponentParams", ["x", "__h_squat"], [typeAnnFromText("{ x: number }")]),
                proto("Missing"),
                forgedComponentBlock(),
                proto("Missing"),
                proto("Missing"),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(badLocal)).toThrowError(/KST_MALFORMED_WIRE_INPUT|bad atoms/);
    });
  });

  describe("ROUND-4 — slice parity: inline vs named-action lexical scope", () => {
    const bodies = {
      "forward fn call": "{ f(); function f() {} }",
      "forward VarDecl capture": "{ const f = () => x; const x = 1; f(); }",
      "recursive local fn": "{ function f() { f(); } f(); }",
      // Nested arrow rebinds `x` — block-local shadowing without a bare nested Block
      // (bare nested Block is outside the handler body slice → KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED).
      shadowing: "{ const x = 1; const f = () => { const x = 2; return x; }; f(); }",
    } as const;

    for (const [label, body] of Object.entries(bodies)) {
      test(`inline and named-action agree on: ${label}`, async () => {
        const inline = `const root = <Text onTap={() => ${body}} />;\n`;
        const named = [`function a() ${body}`, "const root = <Text onTap={a} />;", ""].join("\n");
        const gInline = await normalizeSource(inline, { catalogRecords: EMPTY_CATALOG_RECORDS });
        const gNamed = await normalizeSource(named, { catalogRecords: EMPTY_CATALOG_RECORDS });
        expect(gInline).toBeDefined();
        expect(gNamed).toBeDefined();
        // Both mint / admit without KST_UNRESOLVED_IDENTIFIER.
        await expect(
          admitWireProject([{ nf: gInline, path: "app/main.tsx" }], "wire"),
        ).resolves.toBeDefined();
      });
    }
  });

  // ── read-position expressions (`__m_`) ────────────────────────
  describe("expr-basic: invalid={!valid()} + {draft().trim().length > 0} parse + fixpoint + pinned print", () => {
    test("expr-basic fixture normalizes, fixpoints, and prints inline expressions (never a hoisted __m_ decl)", async () => {
      const source = readFixture("expr-basic", "app", "main.tsx");
      const g = await expectFixpoint(source);
      const exprs = await liftedExprs(g);
      // Two lifted sites: invalid={!valid()} and the Text child expression.
      expect(exprs).toHaveLength(2);
      // Attr value is Unary(!, Call(valid)); child is Binary(>, Member/Call chain, 0).
      expect(exprs.some((e) => e.kind === "Unary")).toBe(true);
      expect(exprs.some((e) => e.kind === "Binary")).toBe(true);

      const names = await memoNames(g);
      expect(names).toHaveLength(2);
      for (const n of names)
        expect(n).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      // Distinct expression shapes → distinct identities.
      expect(names[0]).not.toBe(names[1]);

      // Full byte-equality print pin (not toContain).
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).toBe(EXPR_BASIC_PRINTED);
      expect(printed).not.toContain("__m_");
      expect(printed).not.toMatch(/function __m_/);
      expect(printed).not.toMatch(/const __m_/);
      // Bare getter value={draft()} is NOT rewritten into a lift spelling.
      expect(printed).toContain("value={draft()}");
      expect(printed).toContain("invalid={!valid()}");
      expect(printed).toContain("{draft().trim().length > 0}");

      // Re-lift after print yields the same identities (fixpoint over the lift).
      const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(await memoNames(reparsed)).toEqual(names);
    });
  });

  describe("expr-dedup: same expression at two sites shares one __m_ (dedup-one-node)", () => {
    test("two sites with draft().trim().length > 0 share one memoLiftName; two edge sites remain", async () => {
      const source = readFixture("expr-dedup", "app", "main.tsx");
      const g = await expectFixpoint(source);
      const exprs = await liftedExprs(g);
      expect(exprs).toHaveLength(2);
      const names = await memoNames(g);
      expect(names).toHaveLength(2);
      expect(names[0]).toBe(names[1]);
      expect(names[0]).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      // Content-identical expression subtrees share a merkle id.
      expect(exprs[0]!.id).toBe(exprs[1]!.id);
      // Per-site edges: child + disabled attr remain two structural sites.
      expect(exprs[0]).not.toBe(exprs[1]);
    });
  });

  describe("precedence-over-prop-reads: {task.title} in component/template stays path read; graph-value member read lifts", () => {
    test("{props.task.title} stays PropRead (marker equality vs rung-1); non-prop member chain lifts", async () => {
      // Prop-path pin: identical to rung-1 / component-nf PropRead lowering.
      const propSrc = [
        "export function TaskTitle(props: { task: { title: string } }) {",
        "  return <Text>{props.task.title}</Text>;",
        "}",
        'const root = <TaskTitle task={{ title: "x" }} />;',
        "",
      ].join("\n");
      const propG = await expectFixpoint(propSrc);
      expect(await liftedExprs(propG)).toHaveLength(0);
      const findPropRead = (n: NormNode): NormNode | undefined => {
        if (n.kind === "PropRead") return n;
        for (const c of n.children) {
          const hit = findPropRead(c);
          if (hit) return hit;
        }
        return undefined;
      };
      const pr = findPropRead(propG)!;
      expect(pr.kind).toBe("PropRead");
      expect(pr.atoms).toEqual(["task", "title"]);
      expect(printModule(propG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{props.task.title}",
      );

      // Graph-value member read on a non-prop base lifts (expression subtree).
      // `task.title` where `task` is a module binding is NOT tryPropRead.
      const liftSrc = [
        "export function Card(props: { label: string }) {",
        '  const [task, setTask] = createSignal({ title: "x" });',
        "  // Member on a Call (signal read) is outside bare-getter + PropRead.",
        "  return <Text>{task().title}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const liftG = await expectFixpoint(liftSrc);
      const lifted = await liftedExprs(liftG);
      expect(lifted).toHaveLength(1);
      expect(lifted[0]!.kind).toBe("Member");
      const name = await memoLiftName(lifted[0]!, new Map());
      expect(name).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(printModule(liftG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{task().title}",
      );
    });
  });

  describe("bare getter non-lift: when={editing()} / value={draft()} stay read edges", () => {
    test("zero-arg getter Calls stay Call[Ident] and do not mint __m_", async () => {
      const src = [
        "export function Editor(props: { label: string }) {",
        "  const [editing, setEditing] = createSignal(false);",
        '  const [draft, setDraft] = createSignal("");',
        "  return (",
        "    <Show when={editing()}>",
        '      <Input id="in" value={draft()} />',
        "    </Show>",
        "  );",
        "}",
        'const root = <Editor label="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(await liftedExprs(g)).toHaveLength(0);
      // Structural pin: when/value are bare Call[Ident], not lifted trees.
      const findAttr = (n: NormNode, name: string): NormNode | undefined => {
        if (n.kind === "Attr" && n.atoms[0] === name) return n;
        for (const c of n.children) {
          const hit = findAttr(c, name);
          if (hit) return hit;
        }
        return undefined;
      };
      const when = findAttr(g, "when")!.children[0]!;
      if (!Call.is(when)) throw new Error(`expected a Call, got ${when.kind}`);
      expect(Call.argCount(when)).toBe(0);
      expect(Call.typeArgList(when)).toBeUndefined();
      expect(Call.callee(when).kind).toBe("Ident");
      expect(Call.callee(when).atoms).toEqual(["editing"]);
      const value = findAttr(g, "value")!.children[0]!;
      if (!Call.is(value)) throw new Error(`expected a Call, got ${value.kind}`);
      expect(Call.callee(value).atoms).toEqual(["draft"]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "when={editing()}",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "value={draft()}",
      );
    });
  });

  describe("signal setters in read and handler positions", () => {
    test("a setter call in a For template child and in nested handlers admits and round-trips", async () => {
      const nestedHandler = [
        'import { createSignal, For, Show } from "solid-js";',
        "export function App() {",
        "  const [saving, setSaving] = createSignal(false);",
        '  const [rows] = createSignal([{ id: "a", title: "one", done: false }]);',
        "  return (",
        "    <Show when={saving()} keyed>{_attempt =>",
        "      <ul>",
        "        <For each={rows()} keyed={row => row.id}>",
        "          {row => <li>",
        "            <span>{row().title}</span>",
        "            <button onClick={async () => { setSaving(true); setSaving(false); }}>Complete</button>",
        "          </li>}",
        "        </For>",
        "      </ul>",
        "    }</Show>",
        "  );",
        "}",
        "",
      ].join("\n");
      await expectFixpoint(nestedHandler);

      const directChild = [
        'import { createSignal, For } from "solid-js";',
        "export function App() {",
        "  const [saving, setSaving] = createSignal(false);",
        '  const [rows] = createSignal([{ id: "a" }]);',
        "  return (",
        "    <For each={rows()} keyed={row => row.id}>",
        "      {row => <li>{setSaving(true)}</li>}",
        "    </For>",
        "  );",
        "}",
        "",
      ].join("\n");
      await expectFixpoint(directChild);
    });

    test("native tuple setter writes remain valid in handler and effect write contexts", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "const [count, setCount] = createSignal(0);",
        "const sync = effect(() => setCount(1));",
        "const root = <Text onTap={() => setCount(2)} />;",
        "",
      ].join("\n");
      await expectFixpoint(source);
    });

    test("createSignal tuples remain ordinary source without a special import fence", async () => {
      await expectFixpoint(
        [
          'import { createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(0);",
          "const root = <Text>{count()}</Text>;",
          "",
        ].join("\n"),
      );
    });

    test("module createSignal tuples admit ordinary let bindings", async () => {
      const source = [
        'import { createSignal } from "solid-js";',
        "let [count, setCount] = createSignal(0);",
        "const root = <Text>{count()}</Text>;",
        "",
      ].join("\n");
      await expectFixpoint(source);
    });

    test("setter spreads remain ordinary call syntax through direct, call, apply, or bind", async () => {
      const writes = [
        "setCount(...values)",
        "setCount.call(null, ...values)",
        "setCount.apply(null, [...values])",
        "setCount.bind(null, ...values)()",
      ] as const;
      for (const write of writes) {
        const source = [
          'import { createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(0);",
          "const values = [1];",
          `const root = <Text onTap={() => ${write}} />;`,
          "",
        ].join("\n");
        await expectFixpoint(source);
      }
    });

    test("compiled Show preserves setter-valued and setter-invoking conditions", async () => {
      const values = ["setCount", "alias", "wrapper.write"] as const;
      for (const value of values) {
        const source = [
          'import { createSignal, Show } from "solid-js";',
          "export function Card(props: { label: string }) {",
          "  const [count, setCount] = createSignal(0);",
          "  const alias = setCount;",
          "  const wrapper = { write: setCount };",
          `  return <Show when={${value}}><Text>{props.label}</Text></Show>;`,
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n");
        const graph = await expectFixpoint(source);
        expect(firstAttrValue(graph, "when")?.kind, value).toBe(
          value === "wrapper.write" ? "Member" : "Ident",
        );
        expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), value).toContain(
          `when={${value}}`,
        );
        await expect(admitWireFromSource(graph), value).resolves.toBeDefined();
        const invoking = await expectFixpoint(
          source.replace(`when={${value}}`, `when={${value}(1)}`),
        );
        await expect(admitWireFromSource(invoking), value).resolves.toBeDefined();
      }
    });
  });

  describe("`||=` in a lifted expression fails closed at graph NF (invalid/logical-assign-in-expr → KST_UNSUPPORTED_SOURCE_FORM)", () => {
    test("logical-assign-in-expr fixture steers KST_UNSUPPORTED_SOURCE_FORM (operator fence unchanged)", async () => {
      const thrown = await normalizeSource(readFixture("invalid", "logical-assign-in-expr.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      const err = thrown as NormalizeError;
      // `||=` is outside ASSIGN_OPS and BINARY_OPS → KST_UNSUPPORTED_SOURCE_FORM (no new expression power).
      expect(err.code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
      expect(err.fault).toBe("user");
    });
  });

  describe("array holes fail closed at graph NF (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD)", () => {
    test("an array hole retains KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", async () => {
      // Array hole inside an attr value stays PropValue path → exact KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
      const hole = [
        "export function Card(props: { label: string }) {",
        "  return <Text invalid={[1,,2]}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const thrownHole = await normalizeSource(hole, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrownHole).toBeInstanceOf(NormalizeError);
      expect((thrownHole as NormalizeError).code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
    });
  });

  describe("forged __m_ id rejects at graph NF via recompute-and-compare (invalid/forged-c-id.forge.json; FORGED_C_ID_CLAIMED)", () => {
    test("forged root content-id on a lifted expression throws; real expr still mints", async () => {
      const source = readFixture("invalid", "forged-c-id.tsx");
      // Substrate is a component without a root const — wrap for normalizeSource.
      // forged-c-id.tsx is a ComponentDecl-only file; add a root instantiation.
      const withRoot = `${source}\nconst root = <Card label="x" />;\n`;
      const g = await normalizeSource(withRoot, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const exprs = await liftedExprs(g);
      expect(exprs).toHaveLength(1);
      const expr = exprs[0]!;
      const real = await memoLiftName(expr, new Map());
      expect(real).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      // Frozen forge recipe: claimed identity must NOT equal the real mint.
      expect(FORGED_C_ID_CLAIMED).toMatch(
        new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
      expect(real).not.toBe(FORGED_C_ID_CLAIMED);

      const forged = { ...expr, id: FORGED_C_ID_WIRE.forgedRootContentId };
      await expect(memoLiftName(forged as never, new Map())).rejects.toThrow(
        /recompute|canonical/i,
      );
      // Still mints from the real node after the refuse.
      expect(await memoLiftName(expr, new Map())).toBe(real);
    });

    test("pre-canonicalization nodes (no content id) throw at memoLiftName", async () => {
      const protoish = {
        kind: "Unary",
        atoms: ["!"] as string[],
        children: [
          {
            kind: "Call",
            atoms: [] as string[],
            children: [{ kind: "Ident", atoms: ["valid"], children: [] }],
          },
        ],
      };
      await expect(memoLiftName(protoish as never, new Map())).rejects.toThrow(/canonical NF/);
    });

    test("admitWireProject rejects Ident(['true']) unary attr via module fixpoint (KST_MALFORMED_WIRE_INPUT)", async () => {
      // Ident(['true']) is unauthorable — prints as keyword `true`, re-lower diverges.
      const withForged = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [
                        proto(
                          "Attr",
                          ["invalid"],
                          [proto("Unary", ["!"], [proto("Ident", ["true"])])],
                        ),
                      ],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      expect(() => validateNode(withForged)).not.toThrow();
      const thrown = await admitWireProject(
        [{ nf: withForged, path: "app/main.tsx" }],
        "wire",
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
      expect((thrown as NormalizeError).fault).toBe("user");
      expect((thrown as NormalizeError).message).toMatch(/canonical re-validation/);
    });

    test("admitWireProject rejects forged DESCENDANT content id (module recompute-and-compare)", async () => {
      // Honest legal module, then forge only a leaf id (keep parent claims).
      const g = await normalizeSource(
        [
          "export function Card(props: { label: string }) {",
          "  const valid = createMemo(() => true);",
          "  return <Text invalid={!valid()}>{props.label}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      await expect(
        admitWireProject([{ nf: g, path: "app/main.tsx" }], "wire"),
      ).resolves.toBeDefined();
      const expr = firstAttrValue(g, "invalid")!;
      expect(expr.kind).toBe("Unary");
      const forgedLeafId = "b3:" + "a".repeat(CANONICAL_DIGEST_HEX_LENGTH);
      expect(expr.id).not.toBe(forgedLeafId);

      // Graft forged leaf id into the module tree without rehashing ancestors.
      const forgeIds = (n: NormNode): NormNode => {
        if (n.id === expr.id) {
          return { ...n, id: forgedLeafId, children: n.children.map(forgeIds) };
        }
        return { ...n, children: n.children.map(forgeIds) };
      };
      const forged = forgeIds(g);
      expect(() => validateNode(forged)).not.toThrow();
      // Mint-path would also refuse the forged leaf; pin ingress here.
      const thrown = await admitWireProject([{ nf: forged, path: "app/main.tsx" }], "wire").then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
      expect((thrown as NormalizeError).message).toMatch(
        /recompute-and-compare|canonical re-validation/,
      );
    });

    test("admitWireProject admits a legal lifted-expression module", async () => {
      const g = await normalizeSource(
        [
          "export function Card(props: { label: string }) {",
          '  const [draft, setDraft] = createSignal("");',
          "  return <Text>{draft().trim().length > 0}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n"),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      await expect(
        admitWireProject([{ nf: g, path: "app/main.tsx" }], "wire"),
      ).resolves.toBeDefined();
    });
  });

  describe("HIGH 4 — Call-root lifts (not bare-getter kind-check)", () => {
    test("label={helper(1)} and label={draft().trim()} lift legally", async () => {
      const trimSrc = [
        "export function Card(props: { label: string }) {",
        '  const [draft, setDraft] = createSignal("  hi  ");',
        "  return (",
        "    <Stack>",
        "      <Text label={draft().trim()} />",
        '      <Text label={draft().length > 0 ? draft().trim() : "x"} />',
        "    </Stack>",
        "  );",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(trimSrc);
      const lifts = await liftedExprs(g);
      expect(lifts.length).toBeGreaterThanOrEqual(2);
      for (const e of lifts) {
        const name = await memoLiftName(e, new Map());
        expect(name).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      }
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "label={draft().trim()}",
      );

      // Non-bare Call with args via module-level function + component attr.
      const callSrc = [
        "function helper(n: number) { return String(n); }",
        "export function Card(props: { label: string }) {",
        "  return <Text label={helper(1)}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const g2 = await expectFixpoint(callSrc);
      const callLifts = await liftedExprs(g2);
      expect(callLifts.some((n) => n.kind === "Call")).toBe(true);
      expect(printModule(g2, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "label={helper(1)}",
      );
      await expect(
        admitWireProject([{ nf: g2, path: "app/main.tsx" }], "wire"),
      ).resolves.toBeDefined();
    });
  });

  // ── ACCEPTANCE ORACLES ─────────────────────────────────────────
  describe("acceptance oracles", () => {
    test("ORACLE 1a: rehashed forged module with <Text label={missing}/> refuses at admission (KST_MALFORMED_WIRE_INPUT)", async () => {
      // Honest normalize rejects KST_UNRESOLVED_IDENTIFIER on unresolved Ident; a forged module
      // that re-hashes the same tree must still refuse at project fixpoint.
      const forged = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [proto("Attr", ["label"], [proto("Ident", ["missing"])])],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      // Recompute-and-compare passes (ids authentic); honest fixpoint diverges.
      const thrown = await admitWireProject([{ nf: forged, path: "app/main.tsx" }], "wire").then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
      expect((thrown as NormalizeError).fault).toBe("user");
      expect((thrown as NormalizeError).message).toMatch(
        /fixpoint|re-lower|KST_UNRESOLVED_IDENTIFIER|unresolved/i,
      );
    });

    test("ORACLE 1b: invalid-path file refuses at admission", async () => {
      const g = await normalizeSource('const root = <Text label="x" />;\n', {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const thrown = await admitWireProject([{ nf: g, path: "../evil.tsx" }], "wire").then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
    });

    test("ORACLE 1b: import-spoofed cross-file Ident refuses without the export", async () => {
      // Single-file module claiming a free Ident that is not local — honest
      // re-lower cannot resolve it (no sibling export) → KST_MALFORMED_WIRE_INPUT.
      const spoofed = await assignIds(
        proto(
          "Module",
          [],
          [
            proto(
              "VarDecl",
              ["const"],
              [
                proto("Ident", ["root"]),
                proto("Missing"),
                proto(
                  "Element",
                  ["Text"],
                  [
                    proto(
                      "AttrList",
                      [],
                      [proto("Attr", ["label"], [proto("Ident", ["importedThing"])])],
                    ),
                    proto("Missing"),
                    proto("Missing"),
                  ],
                ),
              ],
            ),
          ],
        ),
      );
      const thrown = await admitWireProject(
        [
          {
            path: "app/main.tsx",
            nf: spoofed,
            imports: [
              {
                local: "importedThing",
                imported: "importedThing",
                specifier: "./ghost",
              },
            ],
          },
        ],
        "wire",
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_MALFORMED_WIRE_INPUT");
    });

    test("ORACLE 1c: legal multi-file fixtures (lift fixtures / simple project) still admit", async () => {
      const src = [
        "export function Card(props: { label: string }) {",
        "  const v = createMemo(() => true);",
        "  return <Text invalid={!v()}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const norm = await normalizeProjectModules([{ path: "app/main.tsx", source: src }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      await expect(
        admitWireProject(
          norm.files.map((f) => ({ path: f.path, nf: f.nf, imports: f.imports })),
          "wire",
        ),
      ).resolves.toMatchObject({ exportsByPath: expect.any(Map) });
      const id = await projectIdOf(norm);
      expect(id).toMatch(/^prj_/);
    });

    test("Index-form props.tags[0] admitWireProject is byte-equal fixpoint (should-fix)", async () => {
      // Direct admitWireProject pin for Index over annotated props (not only
      // normalize + printed substring). Wire re-admission of the honest NF must
      // succeed (project fixpoint) and project id is stable.
      const src = [
        "export function TagInfo(props: { tags: string[] }) {",
        "  return <Text>{props.tags[0]}</Text>;",
        "}",
        'const root = <TagInfo tags={["alpha", "beta"]} />;',
        "",
      ].join("\n");
      const norm = await normalizeProjectModules([{ path: "app/main.tsx", source: src }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const id1 = await projectIdOf(norm);
      await expect(
        admitWireProject(
          norm.files.map((f) => ({ path: f.path, nf: f.nf, imports: f.imports })),
          "wire",
        ),
      ).resolves.toMatchObject({ exportsByPath: expect.any(Map) });
      // Re-normalize from printed form → same project id (byte-equality of NF).
      const printed = printModule(norm.files[0]!.nf, {
        specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
      });
      const norm2 = await normalizeProjectModules([{ path: "app/main.tsx", source: printed }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(norm2.files[0]!.nf.id).toBe(norm.files[0]!.nf.id);
      expect(await projectIdOf(norm2)).toBe(id1);
    });

    test("ORACLE 3: constant computed shapes admit unlifted; reactive ObjectLit lifts; pure stays PropValue", async () => {
      const constants = [
        "{1 + 2}",
        "{{x: 1 + 2}}",
        "{[1 + 2]}",
        '{{["x"]: 1}}',
        // Literal-based member chains are constants too — the classifier must
        // give ONE verdict at normalize and mint (driver fix r3: the TS-side
        // scan counted PropertyAccess NAME identifiers as reactive, admitting
        // NF whose __m_ mint then refused as constant).
        '{"a".length}',
        "{`a`.length}",
      ];
      for (const expr of constants) {
        const src = [
          "export function C(props: { label: string }) {",
          `  return <Text label=${expr}>{props.label}</Text>;`,
          "}",
          'const root = <C label="x" />;',
          "",
        ].join("\n");
        const g = await expectFixpoint(src);
        expect(await liftedExprs(g), expr).toHaveLength(0);
      }

      const reactive = [
        "export function C(props: { label: string }) {",
        '  const [draft, setDraft] = createSignal("");',
        "  return <Text label={{ ok: draft() }}>{props.label}</Text>;",
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      const reactG = await expectFixpoint(reactive);
      const lifts = await liftedExprs(reactG);
      expect(lifts.some((n) => n.kind === "ObjectLit")).toBe(true);

      const pure = [
        "export function C(props: { label: string }) {",
        "  return <Text label={{ x: 1 }}>{props.label}</Text>;",
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      const pureG = await expectFixpoint(pure);
      expect(await liftedExprs(pureG)).toHaveLength(0);
      expect(firstAttrValue(pureG, "label")!.kind).toBe("ObjectLit");
    });

    test("SHOULD: nested-arrow shadow subtraction — xs.map(item => item.id) legal inside For binder item", async () => {
      const src = [
        "export function List(props: { items: { id: string }[] }) {",
        "  return (",
        "    <For each={props.items} keyFn={(item) => item.id}>",
        '      {(item) => <Text label={props.items.map(item => item.id).join(",")} />}',
        "    </For>",
        "  );",
        "}",
        "const root = <List items={[]} />;",
        "",
      ].join("\n");
      // Inner arrow param `item` shadows the For binder — must NOT KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
      const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        (g) => g,
        (e: unknown) => e,
      );
      // May fail for other reasons (map not in slice etc.) — but NOT binder-escape KST_INVALID_JSX_ATTRIBUTE_OR_CHILD.
      if (thrown instanceof NormalizeError) {
        expect(thrown.message).not.toMatch(/template binder as a free Ident/i);
      } else {
        expect(thrown).toBeDefined();
      }
    });

    test("SHOULD: pure Ident/literal expression children are legal unlifted content", async () => {
      // Complete component Block traversal leaves bare Ident (signal name) and
      // literal JSX values as PropValue-shaped unlifted content.
      const src = [
        "export function C(props: { label: string }) {",
        "  const [rows, setRows] = createSignal(null);",
        '  return <Text>{rows}{42}{"x"}</Text>;',
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(await liftedExprs(g)).toHaveLength(0);
    });

    test("SHOULD: object and array literals with a spread admit as attribute and child values", async () => {
      const cases = [
        {
          site: "<div style={{ ...base, color: c() }} />",
          text: "style={{ ...base, color: c() }}",
        },
        {
          site: "<Child value={{ ...base, n: count() }} />",
          text: "value={{ ...base, n: count() }}",
        },
        { site: "<Child items={[...xs(), 9]} />", text: "items={[...xs(), 9]}" },
        { site: '<p>{[...words(), "!"]}</p>', text: '{[...words(), "!"]}' },
        { site: "<div style={{ ...base }} />", text: "style={{ ...base }}" },
      ];
      for (const { site, text } of cases) {
        const src = [
          "function Child(props: { value?: unknown; items?: number[] }) {",
          "  return <p />;",
          "}",
          "export function C(props: { label: string }) {",
          "  const base = { color: 'red' };",
          "  const [c] = createSignal('blue');",
          "  const [count] = createSignal(1);",
          "  const [xs] = createSignal([1]);",
          "  const [words] = createSignal(['a']);",
          `  return ${site};`,
          "}",
          'const root = <C label="x" />;',
          "",
        ].join("\n");
        const g = await expectFixpoint(src);
        const lifts = await liftedExprs(g);
        expect(lifts, site).toHaveLength(1);
        expect(JSON.stringify(lifts[0]), site).toContain('"Spread"');
        expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), site).toContain(
          text,
        );
      }
    });

    test("SHOULD: a spread literal with no identifier stays an inline constant", async () => {
      const src = [
        "export function C(props: { label: string }) {",
        "  return <Text label={{ ...{ a: 1 } }}>{props.label}</Text>;",
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(await liftedExprs(g)).toHaveLength(0);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "label={{ ...{ a: 1 } }}",
      );
    });

    test("SHOULD: an object method or an array hole in an attribute or child value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", async () => {
      const sites = [
        "<Text label={{ m() { return 1; } }}>{props.label}</Text>",
        "<Text label={{ ...base, get g() { return 1; } }}>{props.label}</Text>",
        "<Text label={[1, , n()]}>{props.label}</Text>",
        "<Text label={[...xs(), , 2]}>{props.label}</Text>",
        "<Text>{[1, , 2]}</Text>",
      ];
      for (const site of sites) {
        const src = [
          "export function C(props: { label: string }) {",
          "  const base = { a: 1 };",
          "  const [n] = createSignal(1);",
          "  const [xs] = createSignal([1]);",
          `  return ${site};`,
          "}",
          'const root = <C label="x" />;',
          "",
        ].join("\n");
        const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, site).toBeInstanceOf(NormalizeError);
        expect((thrown as NormalizeError).code, site).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
      }
    });

    test("SHOULD: canonical project fixpoint family (components · transitions · both prop forms)", async () => {
      const sources: Array<{ path: string; source: string }> = [
        {
          path: "app/main.tsx",
          source: ['import { Card } from "./card";', 'const root = <Card label="hi" />;', ""].join(
            "\n",
          ),
        },
        {
          path: "app/card.tsx",
          source: [
            "export function Card(props: { label: string }) {",
            "  const v = createMemo(() => true);",
            "  return <Text invalid={!v()}>{props.label}</Text>;",
            "}",
            "export function Other({ title }: { title: string }) {",
            "  return <Text>{title}</Text>;",
            "}",
            "",
          ].join("\n"),
        },
      ];
      const norm = await normalizeProjectModules(sources, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      await expect(
        admitWireProject(
          norm.files.map((f) => ({ path: f.path, nf: f.nf, imports: f.imports })),
          "wire",
        ),
      ).resolves.toMatchObject({ exportsByPath: expect.any(Map) });
      // Second admit after re-print is still green (printer/parser drift pin).
      const printed = (await import("../src/print-project")).printProject(norm);
      const again = await normalizeProjectModules(
        printed.map((p) => ({ path: p.path, source: p.text })),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(await projectIdOf(again)).toBe(await projectIdOf(norm));
    });
  });

  describe("root-kind × position matrix (exact codes)", () => {
    test("matrix: root kinds × positions with exact expected codes", async () => {
      type Expect =
        | { outcome: "lift"; kind: string }
        | { outcome: "bare-read" }
        | { outcome: "prop-value" }
        | { outcome: "constant" }
        | { outcome: "prop-read" }
        | { outcome: "fallback"; kind: string }
        | { outcome: "handler" }
        | { outcome: "refuse"; code: string };

      /** Programmatic generators — root expression fragment → full module. */
      const wrap = {
        "component-attr": (expr: string) =>
          [
            'import { createMemo } from "solid-js";',
            "export function C(props: { label: string }) {",
            '  const [d, setD] = createSignal("");',
            "  const v = createMemo(() => true);",
            "  const helper = createMemo(() => 1);",
            `  return <Text label={${expr}}>{props.label}</Text>;`,
            "}",
            'const root = <C label="x" />;',
            "",
          ].join("\n"),
        "component-child": (expr: string) =>
          [
            'import { createMemo } from "solid-js";',
            "export function C(props: { label: string }) {",
            '  const [d, setD] = createSignal("");',
            "  const v = createMemo(() => true);",
            `  return <Text>{${expr}}</Text>;`,
            "}",
            'const root = <C label="x" />;',
            "",
          ].join("\n"),
        "top-level-attr": (expr: string) =>
          [
            'import { createMemo } from "solid-js";',
            'const [d, setD] = createSignal("");',
            "const v = createMemo(() => true);",
            `const root = <Text label={${expr}} />;\n`,
          ].join("\n"),
        "top-level-child": (expr: string) =>
          [
            'import { createMemo } from "solid-js";',
            'const [d, setD] = createSignal("");',
            "const v = createMemo(() => true);",
            `const root = <Text>{${expr}}</Text>;\n`,
          ].join("\n"),
        "top-level-platform-read": (expr: string) =>
          [
            'import { createMemo, Show } from "solid-js";',
            'const [d, setD] = createSignal("");',
            "const v = createMemo(() => true);",
            `const root = <Show when={${expr}}><Text id="content">x</Text></Show>;\n`,
          ].join("\n"),
        "platform-read": (expr: string) =>
          [
            'import { createMemo, Show } from "solid-js";',
            "export function C(props: { label: string }) {",
            "  const [editing, setEditing] = createSignal(false);",
            '  const [d, setD] = createSignal("");',
            "  const v = createMemo(() => true);",
            `  return <Show when={${expr}}><Text>{props.label}</Text></Show>;`,
            "}",
            'const root = <C label="x" />;',
            "",
          ].join("\n"),
        // Compiled fallbacks preserve ordinary component values. Inject each
        // expression so the matrix checks its actual retained shape.
        "platform-view": (expr: string) =>
          [
            'import { createMemo, Show } from "solid-js";',
            "export function C(props: { label: string }) {",
            "  const v = createMemo(() => true);",
            "  const [editing, setEditing] = createSignal(false);",
            `  return <Show when={v()} fallback={${expr}}><Text>{props.label}</Text></Show>;`,
            "}",
            'const root = <C label="x" />;',
            "",
          ].join("\n"),
        // The bind slot takes an on[A-Z] value; the cell expr is injected so the
        // cell varies what lands in bind position.
        "bind-slot": (expr: string) =>
          [
            "export function C(props: { label: string }) {",
            "  const [editing, setEditing] = createSignal(false);",
            `  return <Text onTap={${expr}}>{props.label}</Text>;`,
            "}",
            'const root = <C label="x" />;',
            "",
          ].join("\n"),
      } as const;

      type Pos = keyof typeof wrap;

      /** Exact cells: root-kind × position → expected outcome. */
      const cells: Array<{
        root: string;
        pos: Pos;
        expr: string;
        expect: Expect;
      }> = [
        // Unary — top-level-child admits (one grammar, both contexts).
        {
          root: "Unary",
          pos: "component-attr",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "Unary",
          pos: "component-child",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "Unary",
          pos: "top-level-attr",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "Unary",
          pos: "top-level-child",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        // Binary
        {
          root: "Binary",
          pos: "component-attr",
          expr: "d().trim().length > 0",
          expect: { outcome: "lift", kind: "Binary" },
        },
        {
          root: "Binary",
          pos: "component-child",
          expr: "d().trim().length > 0",
          expect: { outcome: "lift", kind: "Binary" },
        },
        {
          root: "Binary",
          pos: "top-level-attr",
          expr: "d().trim().length > 0",
          expect: { outcome: "lift", kind: "Binary" },
        },
        {
          root: "Binary",
          pos: "top-level-child",
          expr: "d().trim().length > 0",
          expect: { outcome: "lift", kind: "Binary" },
        },
        // Logical
        {
          root: "Logical",
          pos: "component-attr",
          expr: "v() && true",
          expect: { outcome: "lift", kind: "Logical" },
        },
        {
          root: "Logical",
          pos: "component-child",
          expr: "v() || false",
          expect: { outcome: "lift", kind: "Logical" },
        },
        // Cond
        {
          root: "Cond",
          pos: "component-attr",
          expr: "v() ? 1 : 0",
          expect: { outcome: "lift", kind: "Cond" },
        },
        {
          root: "Cond",
          pos: "component-child",
          expr: "v() ? 1 : 0",
          expect: { outcome: "lift", kind: "Cond" },
        },
        // Call (non-bare)
        {
          root: "Call",
          pos: "component-attr",
          expr: "helper(1)",
          expect: { outcome: "lift", kind: "Call" },
        },
        // Member / Index
        {
          root: "Member",
          pos: "component-attr",
          expr: "d().trim",
          expect: { outcome: "lift", kind: "Member" },
        },
        {
          root: "Index",
          pos: "component-attr",
          expr: 'd()["length"]',
          expect: { outcome: "lift", kind: "Index" },
        },
        // TemplateLit
        {
          root: "TemplateLit",
          pos: "component-attr",
          expr: "`x${d()}`",
          expect: { outcome: "lift", kind: "TemplateLit" },
        },
        // ArrayLit pure / reactive / constant
        {
          root: "ArrayLit-pure",
          pos: "component-attr",
          expr: "[1, 2]",
          expect: { outcome: "prop-value" },
        },
        {
          root: "ArrayLit-reactive",
          pos: "component-attr",
          expr: "[d()]",
          expect: { outcome: "lift", kind: "ArrayLit" },
        },
        {
          root: "ArrayLit-const",
          pos: "component-attr",
          expr: "[1 + 2]",
          expect: { outcome: "constant" },
        },
        // ObjectLit pure / reactive / constant / computed-key / spread
        {
          root: "ObjectLit-pure",
          pos: "component-attr",
          expr: "{ a: 1 }",
          expect: { outcome: "prop-value" },
        },
        {
          root: "ObjectLit-reactive",
          pos: "component-attr",
          expr: "{ ok: d() }",
          expect: { outcome: "lift", kind: "ObjectLit" },
        },
        {
          root: "ObjectLit-const",
          pos: "component-attr",
          expr: "{ x: 1 + 2 }",
          expect: { outcome: "constant" },
        },
        {
          root: "ObjectLit-computed-key",
          pos: "component-attr",
          expr: '{ ["x"]: 1 }',
          expect: { outcome: "constant" },
        },
        {
          root: "ObjectLit-spread",
          pos: "component-attr",
          expr: "{ ...{ a: 1 } }",
          expect: { outcome: "constant" },
        },
        // Constant Binary
        {
          root: "Binary-const",
          pos: "component-attr",
          expr: "1 + 2",
          expect: { outcome: "constant" },
        },
        // Ident / PropRead / bare getter / write / platform / bind
        { root: "Ident", pos: "top-level-attr", expr: "d", expect: { outcome: "prop-value" } },
        {
          root: "PropRead",
          pos: "component-child",
          expr: "props.label",
          expect: { outcome: "prop-read" },
        },
        {
          root: "bare-getter",
          pos: "platform-read",
          expr: "editing()",
          expect: { outcome: "bare-read" },
        },
        // The lifted × platform-read cells. Before these the column
        // held ONE cell (the bare getter above), which is how a shape three
        // layers already admitted reached derive undecided (#262).
        // Normalize's behaviour is unchanged by them; these pin it so the
        // daemon/runtime halves can never again drift from it silently.
        {
          root: "Unary",
          pos: "platform-read",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "Binary",
          pos: "platform-read",
          expr: "v() === true",
          expect: { outcome: "lift", kind: "Binary" },
        },
        {
          root: "Logical",
          pos: "platform-read",
          expr: "v() && editing()",
          expect: { outcome: "lift", kind: "Logical" },
        },
        {
          root: "Cond",
          pos: "platform-read",
          expr: "v() ? true : false",
          expect: { outcome: "lift", kind: "Cond" },
        },
        {
          root: "Member",
          pos: "platform-read",
          expr: "d().trim",
          expect: { outcome: "lift", kind: "Member" },
        },
        {
          root: "TemplateLit",
          pos: "platform-read",
          expr: "`x${d()}`",
          expect: { outcome: "lift", kind: "TemplateLit" },
        },
        {
          root: "ObjectLit-reactive",
          pos: "platform-read",
          expr: "{ ok: d() }",
          expect: { outcome: "lift", kind: "ObjectLit" },
        },
        {
          root: "Unary",
          pos: "top-level-platform-read",
          expr: "!v()",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "write-set",
          pos: "component-attr",
          expr: "!setD(1)",
          expect: { outcome: "lift", kind: "Unary" },
        },
        {
          root: "view-call",
          pos: "platform-view",
          expr: "v()",
          expect: { outcome: "fallback", kind: "Call" },
        },
        {
          root: "bind-arrow",
          pos: "bind-slot",
          expr: "() => setEditing(true)",
          expect: { outcome: "handler" },
        },
        // Injected-expr cells prove the view/bind wrappers vary: a compiled
        // fallback retains the expression, and a bind slot takes any expression;
        // this cell's component-local memo is outside the event capture namespace
        // and therefore refuses as unresolved in either shape.
        {
          root: "Unary",
          pos: "platform-view",
          expr: "!v()",
          expect: { outcome: "fallback", kind: "Unary" },
        },
        {
          root: "Unary",
          pos: "bind-slot",
          expr: "!v()",
          expect: { outcome: "refuse", code: "KST_UNRESOLVED_IDENTIFIER" },
        },
        {
          root: "Call",
          pos: "bind-slot",
          expr: "v()",
          expect: { outcome: "refuse", code: "KST_UNRESOLVED_IDENTIFIER" },
        },
      ];

      for (const cell of cells) {
        const name = `${cell.root}@${cell.pos}`;
        const source = wrap[cell.pos](cell.expr);
        const thrown = await normalizeSource(source, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }).then(
          (g) => g,
          (e: unknown) => e,
        );
        if (cell.expect.outcome === "refuse") {
          expect(thrown, name).toBeInstanceOf(NormalizeError);
          expect((thrown as NormalizeError).code, name).toBe(cell.expect.code);
          continue;
        }
        expect(thrown, name).not.toBeInstanceOf(NormalizeError);
        const g = thrown as NormNode;
        await expect(admitWireFromSource(g), name).resolves.toBeDefined();
        const lifts = await liftedExprs(g);
        if (cell.expect.outcome === "lift") {
          const wantKind = cell.expect.kind;
          expect(
            lifts.some((n) => n.kind === wantKind),
            `${name} kind ${wantKind}`,
          ).toBe(true);
        } else if (cell.expect.outcome === "bare-read") {
          expect(firstAttrValue(g, "when")?.kind, name).toBe("Call");
          expect(lifts, name).toHaveLength(0);
        } else if (cell.expect.outcome === "fallback") {
          expect(firstAttrValue(g, "fallback")?.kind, name).toBe(cell.expect.kind);
          expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), name).toContain(
            `fallback={${cell.expr}}`,
          );
        } else if (cell.expect.outcome === "prop-read") {
          const findPr = (n: NormNode): boolean => n.kind === "PropRead" || n.children.some(findPr);
          expect(findPr(g), name).toBe(true);
          expect(lifts, name).toHaveLength(0);
        } else if (
          cell.expect.outcome === "prop-value" ||
          cell.expect.outcome === "constant" ||
          cell.expect.outcome === "handler"
        ) {
          expect(lifts, name).toHaveLength(0);
        }
      }
    });
  });

  describe("alpha-equivalence + domain separation: __m_ vs __h_ of equivalent bodies", () => {
    test("strict and admitted-NF lift identity paths agree for the same normal form", async () => {
      const body = proto(
        "Unary",
        ["!"],
        [proto("Call", [], [proto("Ident", ["x"]), proto("Missing")])],
      );
      const exprNode = await assignIds(body);
      const arrow = await mintZeroParamArrow(body);
      const env = new Map<string, string>();

      expect(await handlerLiftName(arrow, env)).toBe(
        await handlerLiftNameForAdmittedNf(arrow, env),
      );
      expect(await memoLiftName(exprNode, env)).toBe(
        await memoLiftNameForAdmittedNf(exprNode, env),
      );
    });

    test("whitespace variants of draft().trim().length > 0 share one __m_", async () => {
      const variants = [
        'export function C(props: { label: string }) {\n  const [draft, setDraft] = createSignal("");\n  return <Text>{draft().trim().length > 0}</Text>;\n}\nconst root = <C label="x" />;\n',
        'export function C(props: { label: string }) {\n  const [draft, setDraft] = createSignal("");\n  return <Text>{draft( ).trim( ).length>0}</Text>;\n}\nconst root = <C label="x" />;\n',
        'export function C(props: { label: string }) {\n  const [draft, setDraft] = createSignal("");\n  return <Text>{ draft().trim().length > 0 }</Text>;\n}\nconst root = <C label="x" />;\n',
      ];
      const names = await Promise.all(
        variants.map(async (src) => {
          const g = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS });
          const lifts = await memoNames(g);
          expect(lifts).toHaveLength(1);
          expect(lifts[0]).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
          return lifts[0]!;
        }),
      );
      expect(new Set(names).size).toBe(1);
    });

    test("__m_ of () => !x() is domain-separated from __h_ of the identical arrow body", async () => {
      // Domain separation is on the HASH INPUT wrapper kind (MemoLift vs
      // HandlerLift), not just the returned prefix — same body must not collide.
      // Use Unary(!, Call(x)) so the expression is a lifted form (not a bare
      // getter Call, which is non-lifted read-edge sugar and kind-checked as
      // readable under enforcePlatformReadSlotKinds).
      const body = proto(
        "Unary",
        ["!"],
        [proto("Call", [], [proto("Ident", ["x"]), proto("Missing")])],
      );
      const exprNode = await assignIds(body);
      const arrow = await mintZeroParamArrow(body);
      const cName = await memoLiftName(exprNode, new Map());
      const hName = await handlerLiftName(arrow, new Map());
      expect(cName).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(hName).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      // Prefixes differ by construction; digests must also differ (domain wrap).
      expect(cName.slice(4)).not.toBe(hName.slice(4));
    });

    test("pinned computed source-image wrapper is the read-position attr shell", async () => {
      const legal = await assignIds(
        proto("Unary", ["!"], [proto("Call", [], [proto("Ident", ["valid"]), proto("Missing")])]),
      );
      expect(memoExprSourceImage(legal)).toBe(
        ["const valid = 0;", "const root = (", "  <Text label={!valid()} />", ");", ""].join("\n"),
      );
      await expect(assertMemoReparseCongruence(legal)).resolves.toBeUndefined();
    });
  });

  // ── top-level surface parity ──────────────────────────────────
  //
  // Graph mints bare `__h_`/`__m_` (content hash only). File-scoped consumer
  // identity (`path#bareHash` via hybridRuntimeId / dts) is derive
  // projection — not asserted here (no manufactured file# concatenation).

  describe("toplevel: bare mint; file# identity is the projection's", () => {
    test("toplevel fixture: bind arrow mints bare __h_; {task.title} mints bare __m_; print never materializes them", async () => {
      const source = readFixture("toplevel", "app", "main.tsx");
      const g = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });

      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      expect(arrows[0]!.children[0]!.children).toHaveLength(0); // zero-param
      expect(arrows[0]!.children[2]!.kind).not.toBe("Element");

      const bareH = (await liftNames(g))[0]!;
      expect(bareH).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(bareH.includes("#")).toBe(false);

      const exprs = await liftedExprs(g);
      expect(exprs.length).toBeGreaterThanOrEqual(1);
      // Graph-value member read `{task.title}` — Member, not PropRead (task is module value).
      const memberLift = exprs.find((e) => e.kind === "Member");
      expect(memberLift).toBeDefined();
      expect(memberLift!.atoms[0]).toBe("title");
      expect(memberLift!.children[0]?.kind).toBe("Ident");
      expect(memberLift!.children[0]?.atoms[0]).toBe("task");

      const bareC = await memoLiftName(memberLift!, new Map());
      expect(bareC).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      expect(bareC.includes("#")).toBe(false);

      // Print never materializes derived identities (derived-inline).
      const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      expect(printed).not.toContain("__h_");
      expect(printed).not.toContain("__m_");
    });
  });

  describe("toplevel fixpoint: parse ∘ print re-lifts the same bare ids", () => {
    test("parse ∘ print fixpoint and re-lift yields the same bare __h_/__m_ identities", async () => {
      const source = readFixture("toplevel", "app", "main.tsx");
      const g = await expectFixpoint(source);

      const namesH = await liftNames(g);
      const namesC = await memoNames(g);
      expect(namesH).toHaveLength(1);
      expect(namesC.length).toBeGreaterThanOrEqual(1);
      expect(namesH[0]).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
      for (const c of namesC)
        expect(c).toMatch(new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));

      const reparsed = await normalizeSource(
        printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(await liftNames(reparsed)).toEqual(namesH);
      expect(await memoNames(reparsed)).toEqual(namesC);
    });
  });

  describe("free-ref resolution: unresolved free Ident is KST_UNRESOLVED_IDENTIFIER in attr AND child (both contexts)", () => {
    test("top-level child {grant}/{foo}/{mystery} and attr grant refuse KST_UNRESOLVED_IDENTIFIER", async () => {
      const cases = [
        'const root = <Stack>{grant("x")}</Stack>;',
        "const root = <Stack>{foo()}</Stack>;",
        "const root = <Stack>{mystery}</Stack>;",
        'const root = <Text label={grant("x")} />;',
        "const root = <Text label={!foo()} />;",
      ];
      for (const source of cases) {
        const thrown = await normalizeSource(source, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, source).toBeInstanceOf(NormalizeError);
        expect((thrown as NormalizeError).code, source).toBe("KST_UNRESOLVED_IDENTIFIER");
      }
    });

    test("component child {grant} and ATTR label={grant} refuse KST_UNRESOLVED_IDENTIFIER (close fail-open)", async () => {
      const childSrc = [
        "export function C(props: { label: string }) {",
        '  return <Stack>{grant("x")}</Stack>;',
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      const attrSrc = [
        "export function C(props: { label: string }) {",
        '  return <Text label={grant("x")} />;',
        "}",
        'const root = <C label="x" />;',
        "",
      ].join("\n");
      for (const source of [childSrc, attrSrc]) {
        const thrown = await normalizeSource(source, {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, source).toBeInstanceOf(NormalizeError);
        expect((thrown as NormalizeError).code, source).toBe("KST_UNRESOLVED_IDENTIFIER");
      }
    });

    test("resolved module/body refs admit; PropRead stays admitted (KST_INLINE_HANDLER_INVALID)", async () => {
      // Module-level resolved ternary child.
      const topResolved = [
        'import { createMemo } from "solid-js";',
        "const v = createMemo(() => true);",
        "const root = <Stack>{v() ? 1 : 0}</Stack>;",
        "",
      ].join("\n");
      const topG = await expectFixpoint(topResolved);
      expect((await liftedExprs(topG)).some((e) => e.kind === "Cond")).toBe(true);

      // Component body-local signal child + PropRead attr/child.
      const bodyLocal = [
        "export function C(props: { label: string; x: string }) {",
        "  const [s, setS] = createSignal(0);",
        "  return <Text title={props.x}>{s()}{props.label}</Text>;",
        "}",
        'const root = <C label="x" x="y" />;',
        "",
      ].join("\n");
      const bodyG = await expectFixpoint(bodyLocal);
      // PropRead must not be false-positived as free Ident.
      expect(printModule(bodyG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "title={props.x}",
      );
      expect(printModule(bodyG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "{props.label}",
      );
      expect(printModule(bodyG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain("{s()}");
    });

    test("imported name defers under project parse (not single-module KST_UNRESOLVED_IDENTIFIER)", async () => {
      // Project path uses deferUnresolved — imported locals resolve at derive.
      const sources = [
        {
          path: "app/main.tsx",
          source: [
            'import { helper } from "./lib";',
            "const root = <Stack>{helper()}</Stack>;",
            "",
          ].join("\n"),
        },
        {
          path: "app/lib.tsx",
          source: ["export const helper = createMemo(() => 1);", ""].join("\n"),
        },
      ];
      await expect(
        normalizeProjectModules(sources, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toBeDefined();
    });
  });

  describe("a module-scope `const x = <JSX/>` is an ordinary value", () => {
    const M = [
      "const m = <Slider max={1} min={0} value={0} />;",
      "const n = <Slider max={1} min={0} value={0} />;",
      "",
    ].join("\n");
    const reads: [string, string][] = [
      ["bare child {m}", "const root = <Stack>{m}</Stack>;\n"],
      [
        "cond child {t()?m:n}",
        "const t = createMemo(() => true);\nconst root = <Stack>{t() ? m : n}</Stack>;\n",
      ],
      ["attr label={m}", "const root = <Text label={m} />;\n"],
      ["member {m.foo}", "const root = <Stack>{m.foo}</Stack>;\n"],
      ["component child {m}", "export function App() {\n  return <Stack>{m}</Stack>;\n}\n"],
    ];
    for (const [label, src] of reads) {
      test(`${label} admits`, async () => {
        await expect(
          normalizeSource(M + src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
          label,
        ).resolves.toBeDefined();
      });
    }
    test("a signal/memo value IS legal content (no over-reject)", async () => {
      await expect(
        normalizeSource(
          "const [rows, setRows] = createSignal(0);\nconst root = <Stack>{rows}</Stack>;\n",
          { catalogRecords: EMPTY_CATALOG_RECORDS },
        ),
      ).resolves.toBeDefined();
      await expect(
        normalizeSource("const [s, setS] = createSignal(0);\nconst root = <Text label={s} />;\n", {
          catalogRecords: EMPTY_CATALOG_RECORDS,
        }),
      ).resolves.toBeDefined();
    });
  });

  // Exact golden bare hashes. A future identity change
  // must update these literals deliberately — not slip past a regex-only pin.
  const ARROW_BASIC_H = "__h_407a17802e79c3263cfcaca165fcd148";
  const EXPR_BASIC_C = [
    "__m_8fd99d234ea459b72f89585f64026862",
    "__m_6a82154d10b4f06a5c34841fe5197fa8",
  ] as const;

  describe("component-context regression: arrow-basic/expr-basic bare __h_/__m_ goldens (Tasks 1–2 unchanged)", () => {
    test("arrow-basic and expr-basic mint exact bare __h_/__m_ goldens (NOT file#)", async () => {
      const arrowSrc = readFixture("arrow-basic", "app", "main.tsx");
      const exprSrc = readFixture("expr-basic", "app", "main.tsx");
      const arrowG = await normalizeSource(arrowSrc, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const exprG = await normalizeSource(exprSrc, { catalogRecords: EMPTY_CATALOG_RECORDS });

      const hNames = await liftNames(arrowG);
      expect(hNames).toEqual([ARROW_BASIC_H]);
      expect(hNames[0]!.includes("#")).toBe(false);

      const cNames = await memoNames(exprG);
      expect(cNames).toEqual([...EXPR_BASIC_C]);
      for (const c of cNames) {
        expect(c.includes("#")).toBe(false);
      }

      // Stability: re-normalize yields the same bare identities.
      const arrowG2 = await normalizeSource(arrowSrc, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const exprG2 = await normalizeSource(exprSrc, { catalogRecords: EMPTY_CATALOG_RECORDS });
      expect(await liftNames(arrowG2)).toEqual(hNames);
      expect(await memoNames(exprG2)).toEqual(cNames);

      // Print still never materializes derived ids.
      expect(printModule(arrowG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        ARROW_BASIC_PRINTED,
      );
      expect(printModule(exprG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        EXPR_BASIC_PRINTED,
      );
    });
  });

  // ── Adversarial rows — executed, not reasoned ─────────
  // Hostile constructs smuggled inside lifted handler/read bodies must fail
  // closed with their exact code (forged/pre-canonicalization ids are pinned
  // above via handlerLiftName/memoLiftName provenance).
  describe("adversarial: hostile constructs inside lifted bodies fail closed", () => {
    const refuse = async (src: string): Promise<NormalizeError> => {
      const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeInstanceOf(NormalizeError);
      return thrown as NormalizeError;
    };

    test("machinery/authority vocabulary in a lifted handler body → KST_UNRESOLVED_IDENTIFIER", async () => {
      const err = await refuse(
        `export function C(props: { label: string }) {\n` +
          `  return <Text onTap={() => grant("scoped-dom")}>{props.label}</Text>;\n}\n`,
      );
      expect(err.code).toBe("KST_UNRESOLVED_IDENTIFIER");
      expect(err.message).toContain("grant"); // refusal fired on the smuggled name
    });

    test("machinery/authority vocabulary in a lifted read-position child → KST_UNRESOLVED_IDENTIFIER", async () => {
      const err = await refuse(
        `export function C(props: { label: string }) {\n` +
          `  return <Text>{grant("x")}</Text>;\n}\n`,
      );
      expect(err.code).toBe("KST_UNRESOLVED_IDENTIFIER");
      expect(err.message).toContain("grant");
    });

    test("reserved platform name unresolved → KST_UNRESOLVED_IDENTIFIER (Show() in a lifted handler body; {For} as a bare-Ident child)", async () => {
      // `Show()` is a free reference inside a lifted handler body.
      const showErr = await refuse(
        `export function C(props: { label: string }) {\n` +
          `  return <Text onTap={() => Show()}>{props.label}</Text>;\n}\n`,
      );
      expect(showErr.code).toBe("KST_UNRESOLVED_IDENTIFIER");
      expect(showErr.message).toContain("Show");
      // `{For}` is a bare-Ident child (legal UNLIFTED content shape) that resolves to
      // no declaration — the same unresolved-reference fence, not a lifted body.
      const forErr = await refuse(
        `export function C(props: { label: string }) {\n` + `  return <Text>{For}</Text>;\n}\n`,
      );
      expect(forErr.code).toBe("KST_UNRESOLVED_IDENTIFIER");
      expect(forErr.message).toContain("For");
    });
  });

  // ── #136 / rung-1.5.x follow-up ───────────────
  // Green-as-skip rows carry full bodies + tags. Live rows pin current
  // behavior that must not churn (hash pins, arity-1 admitted, genuine
  // binder-escape still refused).

  /** #136 hash-stability: exact bare identities for admitted fixtures. */
  const EXPR_DEDUP_C = "__m_6a82154d10b4f06a5c34841fe5197fa8";
  const TOPLEVEL_H = "__h_407a17802e79c3263cfcaca165fcd148";
  const TOPLEVEL_C = "__m_36a6ffde3a1fd731547ae409232d6b9c";

  /**
   * Encoded-NF baseline pins (content ids + canonical encode digest).
   * Printed TSX omits content ids — these catch full NF / merkle churn. Type-node lowering re-pinned the three
   * fixtures with a type annotation (type nodes replace type text); lifted names did not move.
   * The nf-v4 domain / wire 5 bump (native facts) re-pinned every id, mint and digest.
   * Import statements as NF nodes re-pinned the module ids and digests; lifted names
   * did not move. Catalog instances bump nf-v5 / wire 6 and append absent declaration
   * metadata; all content ids, lifted names and encode digests are deliberately re-pinned. The
   * collection options child bumps nf-v6 / wire 7; all are re-pinned again. Wire 9 (an import
   * binding's mode follows its use) re-pins the encode digests. Wire 10 (a component's declarator
   * type slot) re-pins the encode digests and the ids of the fixtures with a component.
   */
  const ARROW_BASIC_NF_ID = "b3:d9b10a60abf411e8309ad492c9defc16";
  const ARROW_BASIC_ENCODE_SHA256 =
    "9c81f2eaadb31f34c81aed7fdeb1b8226f1d43320b386fb92b68b7e23d836350";
  // Authored Input attribute order changes the enclosing graph, not lifted identities.
  const EXPR_BASIC_NF_ID = "b3:9427a911429f322ef480e2749e7e7f7c";
  const EXPR_BASIC_ENCODE_SHA256 =
    "ecf71d41714d2ed1ff7bfc7ca217eaf8433dcbe6e123dcbe22aa98d950f3b71a";
  const EXPR_DEDUP_NF_ID = "b3:1e16fd152f00ef418b79486d8a309b6f";
  const EXPR_DEDUP_ENCODE_SHA256 =
    "357ae8eb450a80179f8b4ede2f6286ff9c98c8bdf0d15312e85e6dcfbe904730";
  const TOPLEVEL_NF_ID = "b3:867c34ef2b05202d73054baff1e2223c";
  const TOPLEVEL_ENCODE_SHA256 = "c8a916eb789606e917653055a603a4470578063b0d7e0099af610503591ec38f";

  /** SHA-256 of canonical `encode(nf)` JSON — full wire-byte pin without 4KB literals. */
  const encodeSha256 = (nf: NormNode): string =>
    createHash("sha256")
      .update(JSON.stringify(encode(nf)))
      .digest("hex");

  describe("#136 hash-stability: admitted fixtures keep byte-identical NF + bare __h_/__m_ (live pin)", () => {
    test("arrow-basic / expr-basic / expr-dedup / toplevel bare identities are frozen", async () => {
      // Already-admitted fixtures must keep content-hash identities.
      const arrowG = await normalizeSource(readFixture("arrow-basic", "app", "main.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const exprG = await normalizeSource(readFixture("expr-basic", "app", "main.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const dedupG = await normalizeSource(readFixture("expr-dedup", "app", "main.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const topG = await normalizeSource(readFixture("toplevel", "app", "main.tsx"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });

      expect(await liftNames(arrowG)).toEqual([ARROW_BASIC_H]);
      expect(await memoNames(exprG)).toEqual([...EXPR_BASIC_C]);
      expect(await memoNames(dedupG)).toEqual([EXPR_DEDUP_C, EXPR_DEDUP_C]);
      expect(await liftNames(topG)).toEqual([TOPLEVEL_H]);
      expect(await memoNames(topG)).toEqual([TOPLEVEL_C]);

      // Full print pins (no hoisted __h_/__m_ decls) stay byte-identical.
      expect(printModule(arrowG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        ARROW_BASIC_PRINTED,
      );
      expect(printModule(exprG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
        EXPR_BASIC_PRINTED,
      );
      // Re-normalize is identity-stable.
      expect(
        await liftNames(
          await normalizeSource(
            printModule(arrowG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        ),
      ).toEqual([ARROW_BASIC_H]);
      expect(
        await memoNames(
          await normalizeSource(
            printModule(exprG, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
            { catalogRecords: EMPTY_CATALOG_RECORDS },
          ),
        ),
      ).toEqual([...EXPR_BASIC_C]);

      // Encoded-NF baseline: merkle root id + canonical encode digest.
      // Print pins omit content ids — these catch full NF / id churn.
      expect(arrowG.id).toBe(ARROW_BASIC_NF_ID);
      expect(encodeSha256(arrowG)).toBe(ARROW_BASIC_ENCODE_SHA256);

      expect(exprG.id).toBe(EXPR_BASIC_NF_ID);
      expect(encodeSha256(exprG)).toBe(EXPR_BASIC_ENCODE_SHA256);

      expect(dedupG.id).toBe(EXPR_DEDUP_NF_ID);
      expect(encodeSha256(dedupG)).toBe(EXPR_DEDUP_ENCODE_SHA256);

      expect(topG.id).toBe(TOPLEVEL_NF_ID);
      expect(encodeSha256(topG)).toBe(TOPLEVEL_ENCODE_SHA256);
    });
  });

  describe("#136 ② component-param capture env", () => {
    test("invalid={!props.valid} admits as a memo lift (not KST_INVALID_JSX_ATTRIBUTE_OR_CHILD template-binder escape)", async () => {
      const source = readFixture("invalid", "props-valid-false-positive.tsx");
      const g = await expectFixpoint(source);
      const exprs = await liftedExprs(g);
      expect(exprs.length).toBeGreaterThanOrEqual(1);
      const names = await memoNames(g);
      expect(
        names.some((n) => new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`).test(n)),
      ).toBe(true);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "invalid={!props.valid}",
      );
    });

    test("bind-arrow free-Ident of a destructured prop admits (ComponentParams join bodyBound)", async () => {
      const source = readFixture("invalid", "destructured-prop-capture.tsx");
      const g = await expectFixpoint(source);
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      const name = await handlerLiftName(arrows[0]!, new Map(), componentContextFor(g, arrows[0]!));
      expect(name).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    });

    test("aliased destructured prop { valid: ok } admits in read + handler", async () => {
      const source = readFixture("invalid", "aliased-prop-capture.tsx");
      const g = await expectFixpoint(source);
      const names = await memoNames(g);
      expect(
        names.some((n) => new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`).test(n)),
      ).toBe(true);
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      expect(
        await handlerLiftName(arrows[0]!, new Map(), componentContextFor(g, arrows[0]!)),
      ).toMatch(new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    });

    test("contextual lift source images avoid a free LiftContext collision", async () => {
      const g = await expectFixpoint(
        [
          "const LiftContext = 1;",
          "export function Card(props: { valid: boolean }) {",
          "  return <Text invalid={!props.valid && LiftContext > 0} onTap={() => LiftContext} />;",
          "}",
          "",
        ].join("\n"),
      );
      const arrows = bindArrows(g);
      expect(arrows).toHaveLength(1);
      const arrow = arrows[0]!;
      const component = componentContextFor(g, arrow);
      expect(component).toBeDefined();
      const handlerImage = handlerArrowSourceImage(arrow, component);
      expect(handlerImage).toContain("const LiftContext = 0;");
      expect(handlerImage).toContain("function LiftContext$0(");
      await expect(handlerLiftName(arrow, new Map(), component)).resolves.toMatch(
        new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );

      const expr = (await liftedExprs(g)).find((node) => node.kind === "Logical");
      expect(expr).toBeDefined();
      const exprComponent = componentContextFor(g, expr!);
      const memoImage = memoExprSourceImage(expr!, exprComponent);
      expect(memoImage).toContain("const LiftContext = 0;");
      expect(memoImage).toContain("function LiftContext$0(");
      await expect(memoLiftName(expr!, new Map(), exprComponent)).resolves.toMatch(
        new RegExp(`^__m_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
    });

    test("NF round-trip: newly-admitted prop-capture spellings stay parse∘print ≅ g", async () => {
      for (const fixture of [
        "props-valid-false-positive.tsx",
        "destructured-prop-capture.tsx",
        "aliased-prop-capture.tsx",
      ] as const) {
        const source = readFixture("invalid", fixture);
        await expectFixpoint(source);
      }
    });

    test("For template binders admit ordinary property expressions", async () => {
      const graph = await expectFixpoint(readFixture("admitted", "template-binder-expression.tsx"));
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "item.n > 0",
      );
    });
  });

  describe("native primitive calls preserve ordinary call syntax", () => {
    test("a key-selector arrow that calls a setter is an ordinary selector", async () => {
      const src = [
        "const [editing, setEditing] = createSignal(false);",
        "const [items, setItems] = createSignal([]);",
        "const root = (",
        "  <For each={items()} keyed={(item) => setEditing()}>",
        '    {(item) => <Text id="t">{item.name}</Text>}',
        "  </For>",
        ");",
        "",
      ].join("\n");
      const graph = await expectFixpoint(src);
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "keyed={(item) => setEditing()}",
      );
    });

    test("setEditing() in a bind arrow is preserved", async () => {
      const graph = await expectFixpoint(readFixture("invalid", "set-arity-zero.tsx"));
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "setEditing()",
      );
    });

    test("setEditing(true, false) in a bind arrow is preserved", async () => {
      const graph = await expectFixpoint(readFixture("invalid", "set-arity-two.tsx"));
      expect(printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "setEditing(true, false)",
      );
    });

    test("getter member calls remain ordinary calls in inline and named handlers", async () => {
      const sources = [
        [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          "const root = <Text onTap={() => editing.set(true)} />;",
          "",
        ].join("\n"),
        [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          "function go() { editing.set(true); }",
          "const root = <Text onTap={go} />;",
          "",
        ].join("\n"),
        [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          "const readEditing = editing;",
          "function go() { readEditing.set(true); }",
          "const root = <Text onTap={go} />;",
          "",
        ].join("\n"),
        [
          'import { createSignal } from "solid-js";',
          "const [editing, setEditing] = createSignal(false);",
          "const readEditing = editing;",
          "function go() { readEditing?.set(true); }",
          "const root = <Text onTap={go} />;",
          "",
        ].join("\n"),
      ];
      for (const source of sources) {
        await expectFixpoint(source);
      }
    });

    test("setter aliases and call/apply/bind preserve authored arguments", async () => {
      const calls = [
        "alias()",
        "alias(1, 2)",
        "setCount.call(null)",
        "setCount.call(null, 1, 2)",
        "setCount.apply(null, [])",
        "setCount.apply(null, [1, 2])",
        "setCount.bind(null)()",
        "setCount.bind(null, 1, 2)()",
        "bound()",
      ];
      for (const call of calls) {
        const source = [
          'import { createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(0);",
          "const alias = setCount;",
          "const bound = setCount.bind(null);",
          `const root = <Text onTap={() => ${call}} />;`,
          "",
        ].join("\n");
        await expectFixpoint(source);
      }
      await expectFixpoint(
        [
          'import { createSignal } from "solid-js";',
          "const [count, setCount] = createSignal(0);",
          "const alias = setCount;",
          "const bound = setCount.bind(null);",
          "function go() { alias(1); setCount.call(null, 1); setCount.apply(null, [1]); bound(1); }",
          "const root = <Text onTap={go} />;",
          "",
        ].join("\n"),
      );
    });

    test("a spread in a bound setter alias remains ordinary call syntax", async () => {
      for (const bind of ["setCount.bind(null, ...values)", "setCount.bind(...values)"]) {
        const source = [
          'import { createSignal } from "solid-js";',
          "export function Card(props: { label: string }) {",
          "  const [count, setCount] = createSignal(0);",
          "  const values = [1, 2];",
          `  const write = ${bind};`,
          "  function go() { write(); }",
          "  return <Text onTap={go}>{props.label}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n");
        await expectFixpoint(source);
      }
    });

    test("optional getter member calls and ordinary nested members remain ordinary", async () => {
      const direct = [
        'import { createSignal } from "solid-js";',
        "const [editing, setEditing] = createSignal(false);",
        "const root = <Text onTap={() => editing?.set(true, false).value} />;",
        "",
      ].join("\n");
      await expectFixpoint(direct);

      const nested = [
        'import { createSignal } from "solid-js";',
        "const [holder, setHolder] = createSignal({ editing: { set: 0 } });",
        "const root = <Text onTap={() => holder?.setEditing(1, 2)} />;",
        "",
      ].join("\n");
      await expectFixpoint(nested);
    });

    test("getter member calls preserve grouped optional chains and static computed keys", async () => {
      const shapes: ReadonlyArray<{
        readonly label: string;
        readonly call: (args: string) => string;
      }> = [
        { label: "continuous dot", call: (args) => `editing?.set(${args})` },
        { label: "grouped dot optional call", call: (args) => `(editing.set)?.(${args})` },
        { label: "grouped optional dot ordinary call", call: (args) => `(editing?.set)(${args})` },
        {
          label: "grouped optional dot optional call",
          call: (args) => `(editing?.set)?.(${args})`,
        },
        { label: "direct computed", call: (args) => `editing["set"](${args})` },
        { label: "continuous computed", call: (args) => `editing?.["set"](${args})` },
        { label: "grouped computed optional call", call: (args) => `(editing["set"])?.(${args})` },
        {
          label: "grouped optional computed ordinary call",
          call: (args) => `(editing?.["set"])(${args})`,
        },
        {
          label: "grouped optional computed optional call",
          call: (args) => `(editing?.["set"])?.(${args})`,
        },
      ];
      for (const shape of shapes) {
        for (const [arity, args] of [
          [0, ""],
          [1, "true"],
          [2, "true, false"],
        ] as const) {
          const source = [
            'import { createSignal } from "solid-js";',
            "const [editing, setEditing] = createSignal(false);",
            `const root = <Text onTap={() => ${shape.call(args)}} />;`,
            "",
          ].join("\n");
          await expect(expectFixpoint(source), `${shape.label}/${arity}`).resolves.toBeDefined();
        }
      }
    });

    test("grouped optional-call recognition preserves shadows and ordinary members", async () => {
      const localShadow = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() {",
        "  const editing = 1;",
        "  (editing?.set)?.(true, false);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      await expectFixpoint(localShadow);

      const ordinaryMember = [
        "const [editing, setEditing] = createSignal(false);",
        "const root = <Text onTap={() => (editing?.reset)?.(true, false)} />;",
        "",
      ].join("\n");
      await expectFixpoint(ordinaryMember);
    });

    test("bare createSignal setters preserve optional-call boundaries and arguments", async () => {
      const shapes: ReadonlyArray<{
        readonly label: string;
        readonly call: (args: string) => string;
      }> = [
        { label: "ordinary", call: (args) => `setEditing(${args})` },
        { label: "optional", call: (args) => `setEditing?.(${args})` },
        { label: "grouped optional", call: (args) => `(setEditing)?.(${args})` },
        { label: "optional trailing member", call: (args) => `setEditing?.(${args}).value` },
        { label: "optional trailing chain", call: (args) => `setEditing?.(${args})?.value` },
      ];
      for (const shape of shapes) {
        for (const [arity, args] of [
          [0, ""],
          [1, "true"],
          [2, "true, false"],
        ] as const) {
          const source = [
            "const [editing, setEditing] = createSignal(false);",
            `const root = <Text onTap={() => ${shape.call(args)}} />;`,
            "",
          ].join("\n");
          await expect(expectFixpoint(source), `${shape.label}/${arity}`).resolves.toBeDefined();
        }
      }
    });

    test("bare optional-call recognition preserves setter shadows and ordinary names", async () => {
      const localShadow = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() {",
        "  const setEditing = 1;",
        "  setEditing?.(true, false);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      await expectFixpoint(localShadow);

      const ordinaryName = [
        "function go() {",
        "  const notify = 1;",
        "  notify?.(true, false);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      await expectFixpoint(ordinaryName);
    });

    test("component parameter and local bindings shadow a module bare setter", async () => {
      const moduleSetter = "const [editing, setEditing] = createSignal(false);";
      const shadows = [
        [
          moduleSetter,
          "export function Card(setEditing: { label: string }) {",
          "  return <Text onTap={() => setEditing?.(true, false)}>{setEditing.label}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n"),
        [
          moduleSetter,
          "export function Card({ label: setEditing }: { label: string }) {",
          "  return <Text onTap={() => setEditing?.(true, false)}>{setEditing}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n"),
        [
          moduleSetter,
          "export function Card(props: { label: string }) {",
          "  const setEditing = 1;",
          "  return <Text onTap={() => setEditing?.(true, false)}>{props.label}</Text>;",
          "}",
          'const root = <Card label="x" />;',
          "",
        ].join("\n"),
      ];
      for (const [index, source] of shadows.entries()) {
        await expect(expectFixpoint(source), `shadow/${index}`).resolves.toBeDefined();
      }
    });

    test("module and component-local bare setters preserve authored arguments", async () => {
      const sources = [
        (args: string) =>
          [
            "const [editing, setEditing] = createSignal(false);",
            "export function Card(props: { label: string }) {",
            `  return <Text onTap={() => setEditing?.(${args})}>{props.label}</Text>;`,
            "}",
            'const root = <Card label="x" />;',
            "",
          ].join("\n"),
        (args: string) =>
          [
            "export function Card(props: { label: string }) {",
            "  const [editing, setEditing] = createSignal(false);",
            `  return <Text onTap={() => setEditing?.(${args})}>{props.label}</Text>;`,
            "}",
            'const root = <Card label="x" />;',
            "",
          ].join("\n"),
      ];
      for (const [scope, source] of sources.entries()) {
        await expect(
          expectFixpoint(source("true, false")),
          `scope/${scope}/2`,
        ).resolves.toBeDefined();
        await expect(expectFixpoint(source("true")), `scope/${scope}/1`).resolves.toBeDefined();
      }
    });

    test("named action bodies preserve zero- and two-argument setter calls", async () => {
      for (const body of ["setEditing()", "setEditing(true, false)"] as const) {
        const src = [
          "const [editing, setEditing] = createSignal(false);",
          `function go() { ${body}; }`,
          "const root = <Text onTap={go} />;",
          "",
        ].join("\n");
        await expect(expectFixpoint(src), body).resolves.toBeDefined();
      }
    });

    test("effect bodies preserve setter call arguments", async () => {
      for (const body of ["setEditing()", "setEditing(true, false)"] as const) {
        const src = [
          "const [editing, setEditing] = createSignal(false);",
          `const watch = effect(() => ${body});`,
          'const root = <Text value="x" />;',
          "",
        ].join("\n");
        await expect(expectFixpoint(src), body).resolves.toBeDefined();
      }
      const admit = [
        "const [editing, setEditing] = createSignal(false);",
        "const watch = effect(() => setEditing(true));",
        'const root = <Text value="x" />;',
        "",
      ].join("\n");
      const g = await expectFixpoint(admit);
      expect(g.children.some((c) => c.kind === "VarDecl")).toBe(true);
    });

    test("block-local map.set(k, v) calls admit in action bodies", async () => {
      const src = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() {",
        "  const map = editing();",
        "  map.set(1, 2);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(g.children.some((c) => c.kind === "FuncDecl")).toBe(true);
    });

    test("block-local callable shadows preserve their authored arguments", async () => {
      const src = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() {",
        "  const setEditing = 1;",
        "  setEditing(1, 2);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(g.children.some((c) => c.kind === "FuncDecl")).toBe(true);
    });

    test("imported setter aliases preserve authored call arguments", async () => {
      const state = "export const [editing, setEditing] = createSignal(false);\n";
      for (const [label, body] of [
        ["0", "n()"],
        ["1", "n(true)"],
        ["2", "n(true, false)"],
      ] as const) {
        const thrown = await normalizeProjectModules(
          [
            { path: "app/state.tsx", source: state },
            {
              path: "app/main.tsx",
              source: [
                'import { setEditing as n } from "./state";',
                `const root = <Text onTap={() => ${body}} />;`,
                "",
              ].join("\n"),
            },
          ],
          { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
        ).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, label).toBeUndefined();
      }
    });

    test("nested <For> handlers preserve setter call arguments", async () => {
      const items = "const items = createMemo(() => [1]);";
      const editing = "const [editing, setEditing] = createSignal(false);";
      for (const [label, call] of [
        ["0", "setEditing()"],
        ["1", "setEditing(true)"],
        ["2", "setEditing(true, false)"],
      ] as const) {
        const src = [
          editing,
          items,
          `const root = <For each={items()}>{item => <Text onTap={() => ${call}} />}</For>;`,
          "",
        ].join("\n");
        const graph = await expectFixpoint(src);
        expect(bindArrows(graph).length, label).toBeGreaterThanOrEqual(1);
      }
    });

    test("free decl write + nested-arrow param shadow: free site fences, shadowed does not", async () => {
      // Occurrence-aware: free `setEditing(true)` admits; param-shadowed
      // `setEditing(1, 2)` must not KST_UNSUPPORTED_SOURCE_FORM (runtime rewriteWrites parity).
      const src = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() {",
        "  setEditing(true);",
        "  ((setEditing) => setEditing(1, 2))(1);",
        "}",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      const g = await expectFixpoint(src);
      expect(g.children.some((c) => c.kind === "FuncDecl")).toBe(true);
    });

    test("one-argument setter calls still admit in bind arrows and named actions", async () => {
      const bind = [
        "const [editing, setEditing] = createSignal(false);",
        "const root = <Text onTap={() => setEditing(true)} />;",
        "",
      ].join("\n");
      const named = [
        "const [editing, setEditing] = createSignal(false);",
        "function go() { setEditing(true); }",
        "const root = <Text onTap={go} />;",
        "",
      ].join("\n");
      const gBind = await expectFixpoint(bind);
      const gNamed = await expectFixpoint(named);
      const arrows = bindArrows(gBind);
      expect(arrows).toHaveLength(1);
      expect(await handlerLiftName(arrows[0]!, new Map())).toMatch(
        new RegExp(`^__h_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
      );
      // Named path still has no bind-arrow; the named handler admits.
      expect(bindArrows(gNamed)).toHaveLength(0);
      expect(gNamed.children.some((c) => c.kind === "FuncDecl")).toBe(true);
    });

    test("component-local setter calls preserve authored arguments", async () => {
      const src = [
        "export function Card(props: { label: string }) {",
        "  const [flag, setFlag] = createSignal(false);",
        "  return <Text onTap={() => setFlag()}>{props.label}</Text>;",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      await expectFixpoint(src);
    });

    test("const x = compute() is admitted as an ordinary retained compiled value", async () => {
      const src = [
        "function compute() { return 1; }",
        "const x = compute();",
        "const root = <Text>{x + 0}</Text>;",
        "",
      ].join("\n");
      await expect(
        normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toBeDefined();
    });

    test("top-level let is admitted as an ordinary retained compiled value", async () => {
      const src = ["let x = 1;", "const root = <Text>{x + 0}</Text>;", ""].join("\n");
      await expect(
        normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ).resolves.toBeDefined();
    });

    test("a local callable shadows a same-named exported value", async () => {
      const thrown = await normalizeProjectModules(
        [
          {
            path: "app/state.tsx",
            source: "export const [editing, setEditing] = createSignal(false);\n",
          },
          {
            path: "app/main.tsx",
            source: [
              "const setEditing = (a: boolean, b: boolean) => a || b;", // non-signal local shadow
              "const root = <Text onTap={() => setEditing(true, false)} />;",
              "",
            ].join("\n"),
          },
        ],
        { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
      ).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(thrown).toBeUndefined();
    });

    test("inside For, compiled Show preserves the prop call beside a same-named module memo", async () => {
      // Native condition syntax preserves the lexical call. The checker decides
      // whether the component parameter is callable; it is not a memo read.
      const src = [
        'import { createSignal, createMemo, For, Show } from "solid-js";',
        "const props = createMemo(() => true);",
        "const [items, setItems] = createSignal([{ n: 1 }]);",
        "export function Card(props: { label: string }) {",
        "  return (",
        "    <For each={items()}>",
        "      {(item) => <Show when={props()}><Text>x</Text></Show>}",
        "    </For>",
        "  );",
        "}",
        'const root = <Card label="x" />;',
        "",
      ].join("\n");
      const graph = await expectFixpoint(src);
      const when = firstAttrValue(graph, "when")!;
      expect(when).toMatchObject({
        kind: "Call",
        children: [{ kind: "Ident", atoms: ["props"] }, { kind: "Missing" }],
      });
      const component = componentContextFor(graph, when)!;
      expect(component.children[0]).toMatchObject({
        kind: "ComponentPropsParam",
        atoms: ["props"],
      });
      expect(
        collectFreeReferences({ kind: "Module", atoms: [], children: [component] }),
      ).not.toContain("props");
      await expect(admitWireFromSource(graph)).resolves.toBeDefined();
    });

    test("inside For, a destructured prop call retains its alias beside a same-named module memo", async () => {
      // The alias stays bound to the component prop across the template scope;
      // The checker owns callability, independently of normalization.
      const src = [
        'import { createSignal, createMemo, For, Show } from "solid-js";',
        "const ok = createMemo(() => true);",
        "const [items, setItems] = createSignal([{ n: 1 }]);",
        "export function Card({ valid: ok }: { valid: boolean }) {",
        "  return (",
        "    <For each={items()}>",
        "      {(item) => <Show when={ok()}><Text>x</Text></Show>}",
        "    </For>",
        "  );",
        "}",
        "const root = <Card valid={false} />;",
        "",
      ].join("\n");
      const graph = await expectFixpoint(src);
      const when = firstAttrValue(graph, "when")!;
      expect(when).toMatchObject({
        kind: "Call",
        children: [{ kind: "PropRead", atoms: ["valid"] }, { kind: "Missing" }],
      });
      const component = componentContextFor(graph, when)!;
      expect(component.children[0]).toMatchObject({
        kind: "ComponentParams",
        atoms: ["valid", "ok"],
      });
      expect(
        collectFreeReferences({ kind: "Module", atoms: [], children: [component] }),
      ).not.toContain("ok");
      await expect(admitWireFromSource(graph)).resolves.toBeDefined();
    });

    test("bare cross-file setter exports preserve authored call arguments", async () => {
      const state = "export const [editing, setEditing] = createSignal(false);\n";
      for (const [label, body] of [
        ["0", "setEditing()"],
        ["1", "setEditing(true)"],
        ["2", "setEditing(true, false)"],
      ] as const) {
        const thrown = await normalizeProjectModules(
          [
            { path: "app/state.tsx", source: state },
            {
              path: "app/main.tsx",
              source: [
                // Bare cross-file free Ident — no authored import, supplied by
                // the opt-in import repair.
                `const root = <Text onTap={() => ${body}} />;`,
                "",
              ].join("\n"),
            },
          ],
          {
            catalogRecords: EMPTY_CATALOG_RECORDS,
            admitsVehicleSpecifier: () => true,
            autoRepair: true,
          },
        ).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(thrown, label).toBeUndefined();
      }
    });
  });

  describe("pinned open-client ambients", () => {
    test("JSON.stringify of a reactive read admits without minting a JSON capture", async () => {
      const g = await normalizeSource(
        `
import { createMemo } from "solid-js";
export function App() {
  const rows = createMemo(() => [{ title: "a" }]);
  return <main>{JSON.stringify(rows())}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "JSON.stringify(rows())",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
    });

    test("a module helper using JSON.stringify admits beside the call site", async () => {
      const g = await normalizeSource(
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
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "return JSON.stringify(value);",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "renderRows(rows())",
      );
    });
  });

  describe("pinned open-client HTMLInputElement", () => {
    const identNamed = (root: NormNode, name: string): NormNode[] => {
      const out: NormNode[] = [];
      const walk = (node: NormNode): void => {
        if (node.kind === "Ident" && node.atoms[0] === name) out.push(node);
        for (const child of node.children) walk(child);
      };
      walk(root);
      return out;
    };

    test("direct instanceof HTMLInputElement admits without minting a capture", async () => {
      const g = await normalizeSource(
        `
export function App(props: { value: unknown }) {
  return <main>{props.value instanceof HTMLInputElement}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "props.value instanceof HTMLInputElement",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
    });

    test("a lifted handler instanceof HTMLInputElement admits without minting a capture", async () => {
      const g = await normalizeSource(
        `
export function App(props: { value: unknown }) {
  return <button onClick={() => {
    if (props.value instanceof HTMLInputElement) return;
  }} />;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "props.value instanceof HTMLInputElement",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
    });

    test("a module helper using instanceof HTMLInputElement admits beside the call site", async () => {
      const g = await normalizeSource(
        `
function isInput(value: unknown) {
  return value instanceof HTMLInputElement;
}
export function App(props: { value: unknown }) {
  return <main>{isInput(props.value)}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "return value instanceof HTMLInputElement;",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "isInput(props.value)",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
    });

    test("type-only HTMLInputElement stays a TypeAnn and is not a runtime Ident", async () => {
      const g = await normalizeSource(
        `
export function App() {
  const empty: HTMLInputElement | undefined = undefined;
  return <main>{empty === undefined ? "none" : "has"}</main>;
}
`,
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      );
      const typeAnns: string[] = [];
      const walk = (node: NormNode): void => {
        if (node.kind === "TypeAnn") typeAnns.push(typeText(node));
        for (const child of node.children) walk(child);
      };
      walk(g);
      expect(typeAnns.some((text) => text.includes("HTMLInputElement"))).toBe(true);
      expect(identNamed(g, "HTMLInputElement")).toEqual([]);
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
        "HTMLInputElement",
      );
      expect(printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).not.toContain("__pc_");
    });
  });
});
