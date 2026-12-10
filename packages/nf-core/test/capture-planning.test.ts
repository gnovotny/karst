import { describe, expect, test } from "vitest";

import {
  buildDeclIndex,
  captureTargetCanonicalKey,
  declarationReferences,
  encodeToString,
  isUnshadowedPinnedOpenClientAmbientRefusal,
  planCaptures,
  planDeclarationClosure,
  resolveBinding,
  resolvedImportLocalPredicate,
  type CaptureKind,
  type CaptureRefusalReason,
  type DeclModule,
  type DeclNode,
  type NormKind,
} from "../src/index";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
  exported = false,
): DeclNode => ({ kind, atoms, children, ...(exported ? { exported: true as const } : {}) });

const ident = (name: string): DeclNode => node("Ident", [name]);
const expr = (child: DeclNode): DeclNode => node("ExprStmt", [], [child]);
const block = (...children: DeclNode[]): DeclNode => node("Block", [], children);
const component = (name: string, params: DeclNode | null, ...statements: DeclNode[]): DeclNode =>
  node(
    "ComponentDecl",
    [name],
    [params ?? node("Missing"), node("Missing"), block(...statements), node("Missing")],
  );
/** `ComponentPropsParam[local]` `[TypeAnn]` (the object-form props parameter). */
const propsParam = (local = "props", type = "Props"): DeclNode =>
  node("ComponentPropsParam", [local], [typeAnnFrom(type, node)]);
/** `Call` `[callee, TypeArgs|Missing, ...args]`. */
const call = (callee: DeclNode, ...args: DeclNode[]): DeclNode =>
  node("Call", [], [callee, node("Missing"), ...args]);
/** `Element[tag]` `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const element = (tag: string, ...content: DeclNode[]): DeclNode =>
  node("Element", [tag], [node("AttrList"), node("Missing"), node("Missing"), ...content]);
const arrow = (body: DeclNode): DeclNode =>
  node("Arrow", [], [node("ParamList"), node("Missing"), body, node("Missing")]);
const fn = (name: string, body: DeclNode = block(), exported = false): DeclNode =>
  node("FuncDecl", [name], [node("ParamList"), node("Missing"), body, node("Missing")], exported);
const variable = (
  binding: "const" | "let",
  name: string,
  init: DeclNode,
  exported = false,
): DeclNode => node("VarDecl", [binding], [node("Ident", [name]), node("Missing"), init], exported);
const file = (
  path: string,
  declarations: readonly DeclNode[],
  imports: DeclModule["imports"] = [],
): DeclModule => ({ path, module: node("Module", [], declarations), imports });

type MatrixCase = {
  readonly label: string;
  readonly declaration: (name: string, exported: boolean) => DeclNode;
  readonly outcome:
    | { readonly status: "allowed"; readonly kind: CaptureKind }
    | { readonly status: "refused"; readonly reason: CaptureRefusalReason };
};

const matrix: readonly MatrixCase[] = [
  {
    label: "const closed-literal",
    declaration: (name, exported) => variable("const", name, node("NumLit", ["1"]), exported),
    outcome: { status: "allowed", kind: "const-value" },
  },
  {
    label: "const element",
    declaration: (name, exported) => variable("const", name, element("Text"), exported),
    outcome: { status: "refused", reason: "init-other" },
  },
  {
    label: "const other",
    declaration: (name, exported) => variable("const", name, call(ident("compute")), exported),
    outcome: { status: "refused", reason: "init-other" },
  },
  {
    label: "let closed-literal",
    declaration: (name, exported) => variable("let", name, node("NumLit", ["1"]), exported),
    outcome: { status: "refused", reason: "let" },
  },
  {
    label: "FuncDecl",
    declaration: (name, exported) => fn(name, block(), exported),
    outcome: { status: "allowed", kind: "function" },
  },
  {
    label: "InlineServerCallableDecl",
    declaration: (name, exported) =>
      node(
        "InlineServerCallableDecl",
        [name],
        [node("ParamList"), typeAnnFrom("Promise<string>", node), block(), node("Missing")],
        exported,
      ),
    outcome: { status: "refused", reason: "kind" },
  },
  {
    label: "ComponentDecl",
    declaration: (name, exported) => ({
      ...component(name, null),
      ...(exported ? { exported: true as const } : {}),
    }),
    outcome: { status: "refused", reason: "kind" },
  },
  {
    // claim/entity are platform Call-init VarDecls in NF (capture-matrix vocabulary).
    label: "ClaimDecl",
    declaration: (name, exported) => variable("const", name, call(ident("claim")), exported),
    outcome: { status: "refused", reason: "init-other" },
  },
  {
    label: "EntityDecl",
    declaration: (name, exported) => variable("const", name, call(ident("entity")), exported),
    outcome: { status: "refused", reason: "init-other" },
  },
];

type Origin = "local" | "import";
const origins: readonly Origin[] = ["local", "import"];

function directFixture(
  origin: Origin,
  row: MatrixCase,
): {
  readonly modules: readonly DeclModule[];
  readonly modulePath: string;
  readonly query: string;
  readonly target: { readonly modulePath: string; readonly localName: string };
} {
  if (origin === "local") {
    return {
      modules: [file("app/main.tsx", [row.declaration("target", false)])],
      modulePath: "app/main.tsx",
      query: "target",
      target: { modulePath: "app/main.tsx", localName: "target" },
    };
  }
  const owner = file("lib/owner.tsx", [row.declaration("target", true)]);
  return {
    modules: [
      owner,
      file("app/main.tsx", [], [{ local: "alias", imported: "target", specifier: "../lib/owner" }]),
    ],
    modulePath: "app/main.tsx",
    query: "alias",
    target: { modulePath: "lib/owner.tsx", localName: "target" },
  };
}

function transitiveFixture(origin: Origin, row: MatrixCase): ReturnType<typeof directFixture> {
  const base = directFixture(origin, row);
  const owner = base.modules.find((module) => module.path === base.modulePath)!;
  const helper = fn("helper", block(expr(ident(base.query))));
  const withHelper: DeclModule = {
    ...owner,
    module: { ...owner.module, children: [...owner.module.children, helper] },
  };
  return {
    ...base,
    modules: base.modules.map((module) => (module.path === base.modulePath ? withHelper : module)),
    query: "helper",
  };
}

describe("resolveBinding + planCaptures matrix", () => {
  for (const origin of origins) {
    for (const row of matrix) {
      test(`${origin} × ${row.label} × direct`, () => {
        const fixture = directFixture(origin, row);
        const index = buildDeclIndex(fixture.modules);
        const resolution = resolveBinding(
          { declIndex: index, modulePath: fixture.modulePath },
          fixture.query,
        );
        expect(resolution.status).toBe("bound");
        if (resolution.status !== "bound") return;
        expect(resolution.origin).toBe(origin);
        expect(resolution.target).toEqual(fixture.target);
        expect(resolution.capture).toEqual(row.outcome);

        const plan = planCaptures(
          arrow(ident(fixture.query)),
          { modulePath: fixture.modulePath },
          index,
        );
        if (row.outcome.status === "allowed") {
          expect(plan.refusals).toEqual([]);
          expect(plan.captures).toEqual([
            expect.objectContaining({
              target: fixture.target,
              classification: row.outcome.kind,
              handle: "__pc_0",
            }),
          ]);
        } else {
          expect(plan.captures).toEqual([]);
          expect(plan.refusals).toEqual([
            expect.objectContaining({
              name: fixture.query,
              reason: row.outcome.reason,
              resolution: expect.objectContaining({ target: fixture.target }),
            }),
          ]);
        }
      });

      test(`${origin} × ${row.label} × transitive-via-helper`, () => {
        const fixture = transitiveFixture(origin, row);
        const index = buildDeclIndex(fixture.modules);
        const plan = planCaptures(
          arrow(ident("helper")),
          { modulePath: fixture.modulePath },
          index,
        );
        const helperTarget = { modulePath: fixture.modulePath, localName: "helper" };
        expect(plan.captures).toContainEqual(
          expect.objectContaining({ target: helperTarget, classification: "function" }),
        );
        if (row.outcome.status === "allowed") {
          expect(plan.refusals).toEqual([]);
          expect(plan.captures).toContainEqual(
            expect.objectContaining({ target: fixture.target, classification: row.outcome.kind }),
          );
          expect(plan.captures).toHaveLength(2);
        } else {
          expect(plan.captures).toHaveLength(1);
          expect(plan.refusals).toContainEqual(
            expect.objectContaining({ reason: row.outcome.reason }),
          );
        }
      });
    }
  }
});

describe("capture resolution layers and owner-correct closure", () => {
  test("imported helper closes over its owner's private local and imports, never importer names", () => {
    const remote = file("lib/remote.tsx", [variable("const", "base", node("NumLit", ["3"]), true)]);
    const owner = file(
      "lib/owner.tsx",
      [
        variable("const", "factor", node("NumLit", ["2"])),
        fn(
          "helper",
          block(expr(node("Binary", ["+"], [ident("factor"), ident("remoteBase")]))),
          true,
        ),
      ],
      [{ local: "remoteBase", imported: "base", specifier: "./remote" }],
    );
    const importer = file(
      "app/main.tsx",
      [
        variable("const", "factor", node("NumLit", ["99"])),
        variable("const", "remoteBase", node("NumLit", ["100"])),
      ],
      [{ local: "useHelper", imported: "helper", specifier: "../lib/owner" }],
    );
    const index = buildDeclIndex([importer, remote, owner]);
    const plan = planCaptures(arrow(ident("useHelper")), { modulePath: "app/main.tsx" }, index);

    expect(plan.refusals).toEqual([]);
    expect(plan.captures.map((capture) => capture.target)).toEqual(
      expect.arrayContaining([
        { modulePath: "lib/owner.tsx", localName: "helper" },
        { modulePath: "lib/owner.tsx", localName: "factor" },
        { modulePath: "lib/remote.tsx", localName: "base" },
      ]),
    );
    expect(plan.captures.map((capture) => capture.target)).not.toEqual(
      expect.arrayContaining([
        { modulePath: "app/main.tsx", localName: "factor" },
        { modulePath: "app/main.tsx", localName: "remoteBase" },
      ]),
    );
  });

  test("body const shadowing a module const keeps instance runtime identity", () => {
    const card = component(
      "Card",
      propsParam(),
      variable("const", "count", node("NumLit", ["1"])),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([
      file("app/main.tsx", [variable("const", "count", node("NumLit", ["0"])), card]),
    ]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
    } as const;
    const plan = planCaptures(arrow(ident("count")), site, index);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: {
          kind: "body-decl",
          component: { modulePath: "app/main.tsx", localName: "Card" },
          localName: "count",
        },
        classification: "const-value",
        layer: "body-decl",
        runtimeIdentity: "app/main.tsx#Card#count",
      }),
    ]);
    expect(plan.recipe.projections[0]).toMatchObject({
      layer: "body-decl",
      runtimeIdentity: "app/main.tsx#Card#count",
    });
  });

  test("body and module declarations with the same name get distinct targets and handles", () => {
    const card = component(
      "Card",
      propsParam("props", "{ label: string }"),
      variable("const", "count", node("NumLit", ["1"])),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([
      file("app/main.tsx", [
        variable("const", "count", node("NumLit", ["0"])),
        fn("helper", block(expr(call(ident("count"))))),
        card,
      ]),
    ]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
    } as const;
    const body = arrow(node("Binary", ["+"], [call(ident("count")), call(ident("helper"))]));

    const plan = planCaptures(body, site, index);
    const bodyCount = plan.captures.find((capture) => capture.layer === "body-decl");
    const moduleCount = plan.captures.find(
      (capture) => capture.layer === "module" && capture.runtimeIdentity === "app/main.tsx#count",
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toHaveLength(3);
    expect(bodyCount).toMatchObject({
      target: {
        kind: "body-decl",
        component: { modulePath: "app/main.tsx", localName: "Card" },
        localName: "count",
      },
      classification: "const-value",
    });
    expect(moduleCount).toMatchObject({
      target: { modulePath: "app/main.tsx", localName: "count" },
      classification: "const-value",
    });
    expect(bodyCount?.canonicalKey).not.toBe(moduleCount?.canonicalKey);
    expect(bodyCount?.handle).not.toBe(moduleCount?.handle);
    expect(plan.recipe.rewrites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: "lift", from: "count", handle: bodyCount?.handle }),
        expect.objectContaining({
          scope: { helper: { modulePath: "app/main.tsx", localName: "helper" } },
          from: "count",
          handle: moduleCount?.handle,
        }),
      ]),
    );
  });

  test("body const uses its real initializer class", () => {
    const card = component(
      "Card",
      propsParam(),
      variable("const", "factor", node("NumLit", ["2"])),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([file("app/main.tsx", [card])]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
    } as const;
    expect(resolveBinding({ ...site, declIndex: index }, "factor")).toMatchObject({
      status: "bound",
      layer: "body-decl",
      capture: { status: "allowed", kind: "const-value" },
    });
    expect(planCaptures(arrow(ident("factor")), site, index)).toMatchObject({
      refusals: [],
      captures: [
        expect.objectContaining({
          classification: "const-value",
          layer: "body-decl",
          runtimeIdentity: "app/main.tsx#Card#factor",
        }),
      ],
    });
  });

  test("component-body let is a live ref cell, not a copied const-value", () => {
    const card = component(
      "Card",
      propsParam(),
      variable("let", "input", node("Missing")),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([file("app/main.tsx", [card])]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
    } as const;
    expect(resolveBinding({ ...site, declIndex: index }, "input")).toMatchObject({
      status: "bound",
      layer: "body-decl",
      capture: { status: "allowed", kind: "ref" },
    });
    const plan = planCaptures(arrow(ident("input")), site, index);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        classification: "ref",
        layer: "body-decl",
        runtimeIdentity: "app/main.tsx#Card#input",
        target: {
          kind: "body-decl",
          component: { modulePath: "app/main.tsx", localName: "Card" },
          localName: "input",
        },
      }),
    ]);
    // Causal: a closed-literal const is a copied initializer, not the live cell.
    const constCard = component(
      "Card",
      propsParam(),
      variable("const", "input", node("Missing")),
      node("Return", [], [element("Text")]),
    );
    expect(
      planCaptures(arrow(ident("input")), site, buildDeclIndex([file("app/main.tsx", [constCard])]))
        .captures[0],
    ).toMatchObject({ classification: "const-value" });
  });

  test("two component-body let cells keep distinct instance-qualified targets", () => {
    const left = component(
      "Left",
      propsParam(),
      variable("let", "input", node("Missing")),
      node("Return", [], [element("Text")]),
    );
    const right = component(
      "Right",
      propsParam(),
      variable("let", "input", node("Missing")),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([file("app/main.tsx", [left, right])]);
    const leftPlan = planCaptures(
      arrow(ident("input")),
      { modulePath: "app/main.tsx", component: { modulePath: "app/main.tsx", localName: "Left" } },
      index,
    );
    const rightPlan = planCaptures(
      arrow(ident("input")),
      { modulePath: "app/main.tsx", component: { modulePath: "app/main.tsx", localName: "Right" } },
      index,
    );
    expect(leftPlan.refusals).toEqual([]);
    expect(rightPlan.refusals).toEqual([]);
    expect(leftPlan.captures[0]).toMatchObject({
      classification: "ref",
      runtimeIdentity: "app/main.tsx#Left#input",
    });
    expect(rightPlan.captures[0]).toMatchObject({
      classification: "ref",
      runtimeIdentity: "app/main.tsx#Right#input",
    });
    expect(leftPlan.captures[0]!.canonicalKey).not.toBe(rightPlan.captures[0]!.canonicalKey);
  });

  test("module-scope let stays refused while a body let is capturable", () => {
    const card = component(
      "Card",
      propsParam(),
      variable("let", "input", node("Missing")),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([
      file("app/main.tsx", [variable("let", "shared", node("Missing")), card]),
    ]);
    expect(
      planCaptures(arrow(ident("shared")), { modulePath: "app/main.tsx" }, index).refusals,
    ).toEqual([expect.objectContaining({ name: "shared", reason: "let" })]);
    expect(
      planCaptures(
        arrow(ident("input")),
        {
          modulePath: "app/main.tsx",
          component: { modulePath: "app/main.tsx", localName: "Card" },
        },
        index,
      ).captures[0],
    ).toMatchObject({ classification: "ref", layer: "body-decl" });
  });

  test("component props and template binders resolve as distinct capture targets", () => {
    const card = component(
      "Card",
      node("ComponentParams", ["valid", "ok"], [typeAnnFrom("{ valid: boolean }", node)]),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([file("app/main.tsx", [card])]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
      templateBindings: [{ site: "b3:for-site", names: ["item", "index"] }],
    } as const;

    expect(resolveBinding({ ...site, declIndex: index }, "ok")).toMatchObject({
      status: "bound",
      layer: "component-params",
      origin: "param",
      target: { kind: "prop", path: ["valid"] },
      capture: { status: "allowed", kind: "prop" },
    });
    expect(resolveBinding({ ...site, declIndex: index }, "item")).toMatchObject({
      status: "bound",
      layer: "template-binder",
      origin: "template",
      capture: { status: "allowed", kind: "template" },
    });
    expect(resolveBinding({ ...site, declIndex: index }, "index")).toMatchObject({
      status: "bound",
      layer: "template-binder",
      origin: "template",
      capture: { status: "allowed", kind: "template" },
    });
    const plan = planCaptures(
      arrow(node("ArrayLit", [], [ident("ok"), ident("item"), ident("index")])),
      site,
      index,
    );
    expect(plan.refusals).toEqual([]);
    expect(plan.captures.map((capture) => capture.classification)).toEqual([
      "prop",
      "template",
      "template",
    ]);
    expect(plan.captures.map((capture) => capture.handle)).toEqual(["__pc_0", "__pc_1", "__pc_2"]);
  });

  test("PropRead extends the component-prop target path", () => {
    const card = component("Card", propsParam(), node("Return", [], [element("Text")]));
    const index = buildDeclIndex([file("app/main.tsx", [card])]);
    const plan = planCaptures(
      arrow(node("PropRead", ["props", "user", "name"])),
      {
        modulePath: "app/main.tsx",
        component: { modulePath: "app/main.tsx", localName: "Card" },
      },
      index,
    );
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: {
          kind: "prop",
          component: { modulePath: "app/main.tsx", localName: "Card" },
          path: ["user", "name"],
        },
        classification: "prop",
      }),
    ]);
    expect(plan.recipe.rewrites).toEqual([
      expect.objectContaining({
        from: "props",
        fromPath: ["user", "name"],
        operation: "prop-read",
      }),
    ]);
  });

  test("object-form PropRead roots defer property existence to installed types", () => {
    const card = component(
      "Card",
      propsParam("props", "{ label: string }"),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([file("app/main.tsx", [card])]);
    const site = {
      modulePath: "app/main.tsx",
      component: { modulePath: "app/main.tsx", localName: "Card" },
    } as const;

    expect(planCaptures(arrow(node("PropRead", ["label"])), site, index)).toMatchObject({
      captures: [expect.objectContaining({ classification: "prop" })],
      refusals: [],
    });
    expect(planCaptures(arrow(node("PropRead", ["forged"])), site, index)).toMatchObject({
      captures: [
        expect.objectContaining({
          classification: "prop",
          target: expect.objectContaining({ kind: "prop", path: ["forged"] }),
        }),
      ],
      refusals: [],
    });
  });

  test("a non-project import local is resolved, not unresolved-ref", () => {
    const index = buildDeclIndex([file("app/main.tsx", [])]);
    const isResolvedImportLocal = resolvedImportLocalPredicate([
      { local: "twMerge", specifier: "tailwind-merge" },
    ]);
    expect(isResolvedImportLocal).toBeTypeOf("function");
    const plan = planCaptures(arrow(ident("twMerge")), { modulePath: "app/main.tsx" }, index, {
      isResolvedImportLocal: isResolvedImportLocal!,
    });
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([]);
  });

  test("a name no import introduces is still unresolved-ref", () => {
    const index = buildDeclIndex([file("app/main.tsx", [])]);
    const isResolvedImportLocal = resolvedImportLocalPredicate([
      { local: "twMerge", specifier: "tailwind-merge" },
    ]);
    expect(isResolvedImportLocal!("ghost")).toBe(false);
    const plan = planCaptures(arrow(ident("ghost")), { modulePath: "app/main.tsx" }, index, {
      isResolvedImportLocal: isResolvedImportLocal!,
    });
    expect(plan.refusals).toEqual([
      { name: "ghost", reason: "unresolved-ref", resolution: { status: "absent" }, scope: "lift" },
    ]);
  });

  test("absent names produce typed unresolved-ref refusals", () => {
    const index = buildDeclIndex([file("app/main.tsx", [])]);
    expect(resolveBinding({ declIndex: index, modulePath: "app/main.tsx" }, "missing")).toEqual({
      status: "absent",
    });
    expect(
      planCaptures(arrow(ident("missing")), { modulePath: "app/main.tsx" }, index),
    ).toMatchObject({
      captures: [],
      refusals: [{ name: "missing", reason: "unresolved-ref", resolution: { status: "absent" } }],
    });
  });

  test("a capture of a destructured module binding resolves rather than unresolved-ref", () => {
    const shared = node(
      "VarDecl",
      ["const"],
      [
        node("ArrayPattern", [], [node("Ident", ["shared"])]),
        node("Missing"),
        node("NumLit", ["1"]),
      ],
    );
    const index = buildDeclIndex([file("app/main.tsx", [shared])]);
    const plan = planCaptures(arrow(ident("shared")), { modulePath: "app/main.tsx" }, index);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        classification: "const-value",
        target: { modulePath: "app/main.tsx", localName: "shared" },
      }),
    ]);
  });

  test("a nested ArrayPattern binding is not a free ref for capture planning", () => {
    const body = block(
      node(
        "VarDecl",
        ["const"],
        [
          node("ArrayPattern", [], [node("Ident", ["shared"])]),
          node("Missing"),
          node("NumLit", ["1"]),
        ],
      ),
      expr(ident("shared")),
    );
    const plan = planCaptures(
      arrow(body),
      { modulePath: "app/main.tsx" },
      buildDeclIndex([file("app/main.tsx", [])]),
    );
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([]);
  });

  test("a destructured parameter binding is local in capture and construction modes", () => {
    const body = node(
      "Arrow",
      [],
      [
        node(
          "ParamList",
          [],
          [
            node(
              "PatternParam",
              [],
              [
                node("Missing"),
                node(
                  "ObjectPattern",
                  [],
                  [node("PatternProp", ["x"], [ident("x"), node("Missing")])],
                ),
                node("Missing"),
              ],
            ),
          ],
        ),
        node("Missing"),
        ident("x"),
        node("Missing"),
      ],
    );
    const plan = planCaptures(
      body,
      { modulePath: "app/main.tsx" },
      buildDeclIndex([file("app/main.tsx", [])]),
    );

    expect(plan.captures).toEqual([]);
    expect(plan.refusals).toEqual([]);
  });

  test("native Router query/action deferral discharges only exact native leaves", () => {
    const query = node(
      "RouterClientQueryDecl",
      ["todos"],
      [call(ident("query")), node("Missing")],
      true,
    );
    const ordinaryQuery = variable("const", "ordinaryQuery", call(ident("query")), true);
    const mutable = variable("let", "mutable", call(ident("query")), true);
    const wrongQuery = node(
      "RouterServerQueryDecl",
      ["wrongQuery"],
      [call(ident("query")), node("Missing")],
      true,
    );
    const action = node(
      "RouterServerActionDecl",
      ["save"],
      [call(ident("action")), node("Missing")],
      true,
    );
    const ordinaryAction = variable("const", "ordinaryAction", call(ident("action")), true);
    const shadowedAction = node(
      "RouterClientActionDecl",
      ["shadowedAction"],
      [call(ident("action")), node("Missing")],
      true,
    );
    const server = node(
      "InlineServerCallableDecl",
      ["server"],
      [node("ParamList"), typeAnnFrom("Promise<string>", node), block(), node("Missing")],
      true,
    );
    const card = component(
      "Card",
      propsParam(),
      variable("const", "nested", call(ident("query"))),
      node("Return", [], [element("Text")]),
    );
    const index = buildDeclIndex([
      file("app/main.tsx", [
        query,
        ordinaryQuery,
        mutable,
        wrongQuery,
        action,
        ordinaryAction,
        shadowedAction,
        server,
        card,
      ]),
    ]);
    const acceptsOnlyQuery = (target: {
      readonly modulePath: string;
      readonly localName: string;
    }): boolean => target.modulePath === "app/main.tsx" && target.localName === "todos";
    const acceptsOnlyAction = (target: {
      readonly modulePath: string;
      readonly localName: string;
    }): boolean => target.modulePath === "app/main.tsx" && target.localName === "save";

    expect(
      planCaptures(arrow(ident("todos")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterQueryTarget: acceptsOnlyQuery,
      }).refusals,
    ).toEqual([]);
    expect(
      planCaptures(arrow(ident("ordinaryQuery")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterQueryTarget: acceptsOnlyQuery,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "ordinaryQuery", reason: "init-other" })]);
    expect(
      planCaptures(arrow(ident("mutable")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterQueryTarget: acceptsOnlyQuery,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "mutable", reason: "let" })]);
    expect(
      planCaptures(arrow(ident("server")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterQueryTarget: acceptsOnlyQuery,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "server", reason: "kind" })]);
    expect(
      planCaptures(arrow(ident("wrongQuery")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterQueryTarget: acceptsOnlyQuery,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "wrongQuery", reason: "kind" })]);
    expect(
      planCaptures(
        arrow(ident("nested")),
        {
          modulePath: "app/main.tsx",
          component: { modulePath: "app/main.tsx", localName: "Card" },
        },
        index,
        { isNativeRouterQueryTarget: acceptsOnlyQuery },
      ).refusals,
    ).toEqual([expect.objectContaining({ name: "nested", reason: "init-other" })]);
    expect(
      planCaptures(arrow(ident("save")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterActionTarget: acceptsOnlyAction,
      }).refusals,
    ).toEqual([]);
    expect(
      planCaptures(arrow(ident("ordinaryAction")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterActionTarget: acceptsOnlyAction,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "ordinaryAction", reason: "init-other" })]);
    expect(
      planCaptures(arrow(ident("shadowedAction")), { modulePath: "app/main.tsx" }, index, {
        isNativeRouterActionTarget: acceptsOnlyAction,
      }).refusals,
    ).toEqual([expect.objectContaining({ name: "shadowedAction", reason: "kind" })]);
  });
});

describe("CapturePlan determinism and __pc_ discipline", () => {
  test("permuted module, declaration, and import discovery yields byte-identical plans", () => {
    const values = file("lib/values.tsx", [
      variable("const", "zeta", node("NumLit", ["2"]), true),
      variable("const", "alpha", node("NumLit", ["1"]), true),
    ]);
    const helpers = file(
      "lib/helpers.tsx",
      [fn("helper", block(expr(node("Binary", ["+"], [ident("a"), ident("z")]))), true)],
      [
        { local: "z", imported: "zeta", specifier: "./values" },
        { local: "a", imported: "alpha", specifier: "./values" },
      ],
    );
    const app = file(
      "app/main.tsx",
      [],
      [{ local: "h", imported: "helper", specifier: "../lib/helpers" }],
    );
    const body = arrow(ident("h"));
    const first = planCaptures(
      body,
      { modulePath: app.path },
      buildDeclIndex([values, helpers, app]),
    );
    const second = planCaptures(
      body,
      { modulePath: app.path },
      buildDeclIndex([
        app,
        { ...helpers, imports: [...(helpers.imports ?? [])].reverse() },
        {
          ...values,
          module: { ...values.module, children: [...values.module.children].reverse() },
        },
      ]),
    );

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(second.captures.map((capture) => capture.canonicalKey)).toEqual(
      [...second.captures.map((capture) => capture.canonicalKey)].sort(),
    );
  });

  test("canonical target keys are target-based, alias-independent, and byte tagged", () => {
    const key = captureTargetCanonicalKey({ modulePath: "lib/å.tsx", localName: "factor" });
    expect(key.startsWith("44")).toBe(true); // ASCII D: declaration target
    expect(key).toBe(captureTargetCanonicalKey({ modulePath: "lib/å.tsx", localName: "factor" }));
    const bodyKey = captureTargetCanonicalKey({
      kind: "body-decl",
      component: { modulePath: "lib/å.tsx", localName: "Card" },
      localName: "factor",
    });
    expect(bodyKey.startsWith("42")).toBe(true); // ASCII B: component-qualified body target
    expect(bodyKey).not.toBe(key);
  });

  test("handles are dense for actual captures only and never enter NF/hash/checkpoint bytes", () => {
    const index = buildDeclIndex([
      file("app/main.tsx", [
        variable("const", "a", node("NumLit", ["0"])),
        variable("let", "bad", node("NumLit", ["0"])),
        variable("const", "z", node("NumLit", ["2"])),
      ]),
    ]);
    const nf = tree(
      n(
        "Arrow",
        [],
        [
          n("ParamList"),
          n("Missing"),
          n("ArrayLit", [], [n("Ident", ["z"]), n("Ident", ["bad"]), n("Ident", ["a"])]),
          n("Missing"),
        ],
      ),
    );
    const nfBytesBefore = encodeToString(nf);
    const idBefore = nf.id;
    const checkpointBefore = JSON.stringify({
      source: "const view = <Text label={z} />;",
      moduleId: nf.id,
      projectId: "prj_stable",
    });

    const plan = planCaptures(nf, { modulePath: "app/main.tsx" }, index);

    expect(plan.captures.map((capture) => capture.handle)).toEqual(["__pc_0", "__pc_1"]);
    expect(plan.refusals).toEqual([expect.objectContaining({ name: "bad", reason: "let" })]);
    expect(encodeToString(nf)).toBe(nfBytesBefore);
    expect(nf.id).toBe(idBefore);
    expect(checkpointBefore).not.toContain("__pc_");
    expect(nfBytesBefore).not.toContain("__pc_");
    expect(JSON.stringify(plan)).toContain("__pc_0");
  });
});

describe("declaration construction closure", () => {
  test("FuncDecl and ComponentDecl recursive self-references are local", () => {
    const helper = fn(
      "helper",
      block(expr(call(ident("helper"))), expr(ident("functionExternal"))),
    );
    const card = component(
      "Card",
      null,
      node("Return", [], [call(ident("render"), ident("Card"), ident("componentExternal"))]),
    );

    expect(declarationReferences(helper).map((reference) => reference.name)).toEqual([
      "functionExternal",
    ]);
    expect(declarationReferences(card).map((reference) => reference.name)).toEqual([
      "componentExternal",
      "render",
    ]);
  });

  test("ComponentDecl dependency traversal covers its complete Block and nested Fragment values", () => {
    const card = component(
      "Card",
      propsParam("props", "{ label: string }"),
      variable("const", "local", ident("before")),
      variable("const", "state", node("NumLit", ["0"])),
      variable("const", "setState", node("NumLit", ["0"])),
      node(
        "Return",
        [],
        [
          node(
            "Fragment",
            [],
            [element("span", ident("inside")), ident("local"), ident("state"), ident("setState")],
          ),
        ],
      ),
      expr(ident("after")),
    );

    expect(declarationReferences(card).map((reference) => reference.name)).toEqual([
      "after",
      "before",
      "inside",
    ]);
  });

  test("ComponentDecl dependency traversal uses the shared lexical transitions", () => {
    const card = component(
      "Card",
      propsParam("props", "CardProps"),
      variable("const", "state", node("NumLit", ["0"])),
      variable("const", "setState", node("NumLit", ["0"])),
      variable("const", "memo", arrow(ident("state"))),
      variable("const", "effect", arrow(block(expr(ident("memo"))))),
      node("ForOf", ["const"], [ident("item"), ident("item"), block(expr(ident("item")))]),
      node(
        "Try",
        [],
        [block(), ident("caught"), node("Missing"), block(expr(ident("caught"))), node("Missing")],
      ),
      node(
        "SwitchStmt",
        [],
        [
          node("NumLit", ["1"]),
          node(
            "Case",
            [],
            [
              node("NumLit", ["1"]),
              variable("const", "choice", node("NumLit", ["0"])),
              variable("const", "setChoice", node("NumLit", ["0"])),
            ],
          ),
          node("Default", [], [expr(node("ArrayLit", [], [ident("choice"), ident("setChoice")]))]),
        ],
      ),
      expr(
        call(
          ident("run"),
          node(
            "Arrow",
            [],
            [
              node(
                "ParamList",
                [],
                [
                  node(
                    "PatternParam",
                    [],
                    [
                      node("Missing"),
                      node(
                        "ObjectPattern",
                        [],
                        [node("PatternProp", ["value"], [ident("local"), node("Missing")])],
                      ),
                      node("Missing"),
                    ],
                  ),
                ],
              ),
              node("Missing"),
              ident("local"),
              node("Missing"),
            ],
          ),
        ),
      ),
      node(
        "Return",
        [],
        [
          node(
            "Fragment",
            [],
            [
              node("PropRead", ["label"]),
              ident("state"),
              ident("setState"),
              ident("memo"),
              ident("effect"),
              ident("outside"),
            ],
          ),
        ],
      ),
    );

    expect(declarationReferences(card).map((reference) => reference.name)).toEqual([
      "outside",
      "run",
    ]);
  });

  test("follows arbitrary const initializers through imports and private dependencies", () => {
    const config = file("lib/config.ts", [
      variable("const", "prefix", node("StrLit", ["tenant"])),
      variable(
        "const",
        "routeInfo",
        node("ObjectLit", [], [node("Prop", ["prefix"], [ident("prefix")])]),
        true,
      ),
    ]);
    const app = file(
      "app/main.tsx",
      [
        variable(
          "const",
          "routes",
          node("ObjectLit", [], [node("Prop", ["info"], [ident("info")])]),
          true,
        ),
      ],
      [{ local: "info", imported: "routeInfo", specifier: "../lib/config" }],
    );
    const plan = planDeclarationClosure(
      [{ modulePath: app.path, localName: "routes" }],
      buildDeclIndex([app, config]),
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.construction).toEqual([
      { modulePath: "app/main.tsx", localName: "routes" },
      { modulePath: "lib/config.ts", localName: "prefix" },
      { modulePath: "lib/config.ts", localName: "routeInfo" },
    ]);
  });

  test("classifies exact occurrences rather than declaration names", () => {
    const child = component("Child", null, node("Return", [], [element("div")]));
    const routes = variable(
      "const",
      "routes",
      node(
        "ObjectLit",
        [],
        [node("Prop", ["component"], [ident("Child")]), node("Prop", ["info"], [ident("Child")])],
      ),
    );
    const index = buildDeclIndex([file("app/main.tsx", [child, routes])]);
    const references = declarationReferences(routes);
    expect(references.map((reference) => reference.occurrencePath)).toEqual([
      [2, 0, 0],
      [2, 1, 0],
    ]);

    const plan = planDeclarationClosure(
      [{ modulePath: "app/main.tsx", localName: "routes" }],
      index,
      {
        classify: ({ reference, target }) =>
          target === undefined
            ? "refuse"
            : reference.occurrencePath.join(".") === "2.0.0"
              ? "live"
              : "construction",
      },
    );
    expect(plan.refusals).toEqual([]);
    expect(plan.live).toEqual([{ modulePath: "app/main.tsx", localName: "Child" }]);
    expect(plan.construction).toEqual([
      { modulePath: "app/main.tsx", localName: "Child" },
      { modulePath: "app/main.tsx", localName: "routes" },
    ]);
  });

  test("does not traverse deferred declarations", () => {
    const query = node(
      "RouterClientQueryDecl",
      ["todos"],
      [call(ident("query"), ident("server")), node("Missing")],
    );
    const server = fn("server", block(expr(ident("privateValue"))));
    const privateValue = variable("const", "privateValue", node("NumLit", ["1"]));
    const routes = variable("const", "routes", ident("todos"));
    const index = buildDeclIndex([file("app/main.tsx", [privateValue, query, routes, server])]);
    const plan = planDeclarationClosure(
      [{ modulePath: "app/main.tsx", localName: "routes" }],
      index,
      {
        classify: ({ targetRecord }) =>
          targetRecord?.declKind === "RouterClientQueryDecl" ? "deferred" : "construction",
      },
    );

    expect(plan.construction).toEqual([{ modulePath: "app/main.tsx", localName: "routes" }]);
    expect(plan.deferred).toEqual([{ modulePath: "app/main.tsx", localName: "todos" }]);
    expect(plan.refusals).toEqual([]);
  });

  test("terminates cycles and returns canonical order", () => {
    const index = buildDeclIndex([
      file("app/main.tsx", [
        variable("const", "z", ident("a")),
        variable("const", "a", ident("z")),
        variable("const", "routes", ident("z")),
      ]),
    ]);
    const plan = planDeclarationClosure(
      [{ modulePath: "app/main.tsx", localName: "routes" }],
      index,
    );
    expect(plan.construction).toEqual([
      { modulePath: "app/main.tsx", localName: "a" },
      { modulePath: "app/main.tsx", localName: "z" },
      { modulePath: "app/main.tsx", localName: "routes" },
    ]);
    expect(plan.refusals).toEqual([]);
  });

  test("construction follows parameter and loop binding defaults without widening capture", () => {
    const helper = node(
      "FuncDecl",
      ["helper"],
      [
        node(
          "ParamList",
          [],
          [
            node(
              "PatternParam",
              [],
              [
                node("Missing"),
                node(
                  "ObjectPattern",
                  [],
                  [node("PatternProp", ["value"], [ident("value"), ident("paramDefault")])],
                ),
                ident("wholeDefault"),
              ],
            ),
          ],
        ),
        node("Missing"),
        block(
          node(
            "ForOf",
            ["const"],
            [
              node(
                "ObjectPattern",
                [],
                [node("PatternProp", ["item"], [ident("item"), ident("itemDefault")])],
              ),
              ident("items"),
              block(),
            ],
          ),
        ),
        node("Missing"),
      ],
    );
    const declarations = [
      variable("const", "itemDefault", node("NumLit", ["1"])),
      variable("const", "items", node("ArrayLit")),
      variable("const", "paramDefault", node("NumLit", ["2"])),
      variable("const", "wholeDefault", node("ObjectLit")),
      helper,
      variable("const", "routes", ident("helper")),
    ];

    expect(declarationReferences(helper).map((reference) => reference.name)).toEqual(["items"]);
    expect(
      declarationReferences(helper, { mode: "construction" }).map((reference) => ({
        name: reference.name,
        occurrencePath: reference.occurrencePath,
      })),
    ).toEqual([
      { name: "itemDefault", occurrencePath: [2, 0, 0, 0, 1] },
      { name: "items", occurrencePath: [2, 0, 1] },
      { name: "paramDefault", occurrencePath: [0, 0, 1, 0, 1] },
      { name: "wholeDefault", occurrencePath: [0, 0, 2] },
    ]);

    const plan = planDeclarationClosure(
      [{ modulePath: "app/main.tsx", localName: "routes" }],
      buildDeclIndex([file("app/main.tsx", declarations)]),
    );
    expect(plan.construction).toEqual([
      { modulePath: "app/main.tsx", localName: "itemDefault" },
      { modulePath: "app/main.tsx", localName: "paramDefault" },
      { modulePath: "app/main.tsx", localName: "wholeDefault" },
      { modulePath: "app/main.tsx", localName: "items" },
      { modulePath: "app/main.tsx", localName: "helper" },
      { modulePath: "app/main.tsx", localName: "routes" },
    ]);
    expect(plan.refusals).toEqual([]);
  });
});

describe("FunctionExpr, SwitchStmt, and OptionalChain capture planning", () => {
  const site = { modulePath: "app/main.tsx" } as const;
  const param = (name: string): DeclNode =>
    node("Param", [name], [node("Missing"), node("Missing")]);
  const functionExpr = (selfName: string, params: readonly string[], body: DeclNode): DeclNode =>
    node(
      "FunctionExpr",
      ["ordinary", selfName],
      [node("ParamList", [], params.map(param)), node("Missing"), body, node("Missing")],
    );
  const switchStmt = (discriminant: DeclNode, ...clauses: DeclNode[]): DeclNode =>
    node("SwitchStmt", [], [discriminant, ...clauses]);
  const caseClause = (test: DeclNode, ...statements: DeclNode[]): DeclNode =>
    node("Case", [], [test, ...statements]);
  const defaultClause = (...statements: DeclNode[]): DeclNode => node("Default", [], statements);
  const optionalChain = (base: DeclNode, ...segments: DeclNode[]): DeclNode =>
    node("OptionalChain", [], [base, ...segments]);
  const chainMember = (mode: "optional" | "continuous", name: string): DeclNode =>
    node("ChainMember", [mode, name]);
  const chainIndex = (mode: "optional" | "continuous", key: DeclNode): DeclNode =>
    node("ChainIndex", [mode], [key]);
  const chainCall = (mode: "optional" | "continuous", ...args: DeclNode[]): DeclNode =>
    node("ChainCall", [mode], [node("Missing"), ...args]);
  const moduleIndex = (...declarations: DeclNode[]) =>
    buildDeclIndex([file("app/main.tsx", declarations)]);
  const targetOf = (localName: string) => ({ modulePath: "app/main.tsx", localName });

  test("named FunctionExpr self-name and params are not free; external body refs remain captured", () => {
    const index = moduleIndex(
      variable("const", "self", node("NumLit", ["1"])),
      variable("const", "arg", node("NumLit", ["2"])),
      variable("const", "outer", node("NumLit", ["3"])),
    );
    const plan = planCaptures(
      arrow(
        functionExpr(
          "self",
          ["arg"],
          block(expr(ident("self")), expr(ident("arg")), expr(ident("outer"))),
        ),
      ),
      site,
      index,
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: targetOf("outer"),
        classification: "const-value",
        handle: "__pc_0",
      }),
    ]);
    expect(plan.captures.map((capture) => capture.target)).not.toEqual(
      expect.arrayContaining([targetOf("self"), targetOf("arg")]),
    );
  });

  test("SwitchStmt discriminant captures in outer scope; clause declarations are shared and do not leak", () => {
    const index = moduleIndex(
      variable("const", "topic", node("NumLit", ["1"])),
      variable("const", "local", node("NumLit", ["2"])),
      variable("const", "shared", node("NumLit", ["3"])),
    );
    const plan = planCaptures(
      arrow(
        block(
          switchStmt(
            ident("topic"),
            caseClause(
              ident("fromDefault"),
              variable("const", "shared", node("NumLit", ["4"])),
              expr(ident("shared")),
              expr(ident("local")),
              expr(ident("helper")),
            ),
            defaultClause(
              variable("const", "fromDefault", node("NumLit", ["5"])),
              variable("const", "topic", node("NumLit", ["6"])),
              fn("helper"),
              expr(ident("shared")),
              expr(ident("topic")),
            ),
          ),
          expr(ident("shared")),
          expr(ident("helper")),
        ),
      ),
      site,
      index,
    );

    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: targetOf("local"),
        classification: "const-value",
        handle: "__pc_0",
      }),
      expect.objectContaining({
        target: targetOf("topic"),
        classification: "const-value",
        handle: "__pc_1",
      }),
      expect.objectContaining({
        target: targetOf("shared"),
        classification: "const-value",
        handle: "__pc_2",
      }),
    ]);
    expect(plan.refusals).toEqual([
      {
        name: "helper",
        reason: "unresolved-ref",
        resolution: { status: "absent" },
        scope: "lift",
      },
    ]);
  });

  test("OptionalChain static member and literal-index paths produce one member capture", () => {
    const index = moduleIndex(variable("const", "obj", node("NumLit", ["1"])));
    const member = planCaptures(
      arrow(optionalChain(ident("obj"), chainMember("optional", "foo"))),
      site,
      index,
    );
    const literalIndex = planCaptures(
      arrow(optionalChain(ident("obj"), chainIndex("optional", node("StrLit", ["bar"])))),
      site,
      index,
    );
    const memberThenIndex = planCaptures(
      arrow(
        optionalChain(
          ident("obj"),
          chainMember("optional", "foo"),
          chainIndex("continuous", node("NumLit", ["0"])),
        ),
      ),
      site,
      index,
    );

    const root = expect.objectContaining({
      target: targetOf("obj"),
      classification: "const-value",
      handle: "__pc_0",
    });
    expect(member.refusals).toEqual([]);
    expect(member.captures).toEqual([root]);
    expect(member.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: ["foo"],
        handle: "__pc_0",
        operation: "rename",
      }),
    ]);
    expect(literalIndex.refusals).toEqual([]);
    expect(literalIndex.captures).toEqual([root]);
    expect(literalIndex.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: ["bar"],
        handle: "__pc_0",
        operation: "rename",
      }),
    ]);
    expect(memberThenIndex.refusals).toEqual([]);
    expect(memberThenIndex.captures).toEqual([root]);
    expect(memberThenIndex.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: ["foo", "0"],
        handle: "__pc_0",
        operation: "rename",
      }),
    ]);
  });

  test("OptionalChain final ChainCall produces one call capture and still captures arguments", () => {
    const index = moduleIndex(
      variable("const", "obj", node("NumLit", ["1"])),
      variable("const", "arg", node("NumLit", ["2"])),
    );
    const plan = planCaptures(
      arrow(
        optionalChain(
          ident("obj"),
          chainMember("optional", "foo"),
          chainCall("continuous", ident("arg")),
        ),
      ),
      site,
      index,
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: targetOf("arg"),
        classification: "const-value",
        handle: "__pc_0",
      }),
      expect.objectContaining({
        target: targetOf("obj"),
        classification: "const-value",
        handle: "__pc_1",
      }),
    ]);
    expect(plan.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "arg",
        fromPath: [],
        handle: "__pc_0",
        operation: "rename",
      }),
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: ["foo"],
        handle: "__pc_1",
        operation: "rename",
      }),
    ]);
  });

  test("OptionalChain dynamic index fallback captures base and key without a static path", () => {
    const index = moduleIndex(
      variable("const", "obj", node("NumLit", ["1"])),
      variable("const", "key", node("NumLit", ["2"])),
    );
    const plan = planCaptures(
      arrow(optionalChain(ident("obj"), chainIndex("optional", ident("key")))),
      site,
      index,
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: targetOf("key"),
        classification: "const-value",
        handle: "__pc_0",
      }),
      expect.objectContaining({
        target: targetOf("obj"),
        classification: "const-value",
        handle: "__pc_1",
      }),
    ]);
    expect(plan.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "key",
        fromPath: [],
        handle: "__pc_0",
        operation: "rename",
      }),
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: [],
        handle: "__pc_1",
        operation: "rename",
      }),
    ]);
  });

  test("OptionalChain optional and continuous modes do not change capture target path", () => {
    const index = moduleIndex(variable("const", "obj", node("NumLit", ["1"])));
    const plan = planCaptures(
      arrow(
        node(
          "ArrayLit",
          [],
          [
            optionalChain(
              ident("obj"),
              chainMember("optional", "foo"),
              chainMember("continuous", "bar"),
            ),
            optionalChain(
              ident("obj"),
              chainMember("continuous", "foo"),
              chainMember("optional", "bar"),
            ),
          ],
        ),
      ),
      site,
      index,
    );

    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        target: targetOf("obj"),
        classification: "const-value",
        handle: "__pc_0",
      }),
    ]);
    expect(plan.recipe.rewrites).toEqual([
      expect.objectContaining({
        scope: "lift",
        from: "obj",
        fromPath: ["foo", "bar"],
        handle: "__pc_0",
        operation: "rename",
      }),
    ]);
  });
});

describe("pinned open-client HTMLInputElement resolution", () => {
  const site = { modulePath: "app/main.tsx" } as const;

  test("unshadowed instanceof HTMLInputElement is an absent pinned ambient, not a capture", () => {
    const index = buildDeclIndex([file("app/main.tsx", [])]);
    expect(resolveBinding({ declIndex: index, ...site }, "HTMLInputElement")).toEqual({
      status: "absent",
    });
    const plan = planCaptures(
      arrow(node("Binary", ["instanceof"], [ident("value"), ident("HTMLInputElement")])),
      site,
      index,
    );
    const html = plan.refusals.find((refusal) => refusal.name === "HTMLInputElement");
    const value = plan.refusals.find((refusal) => refusal.name === "value");
    expect(html).toMatchObject({
      reason: "unresolved-ref",
      resolution: { status: "absent" },
      scope: "lift",
    });
    expect(isUnshadowedPinnedOpenClientAmbientRefusal(html!)).toBe(true);
    expect(isUnshadowedPinnedOpenClientAmbientRefusal(value!)).toBe(false);
    expect(plan.captures).toEqual([]);
  });

  test("a lexical HTMLInputElement shadow wins over the ambient roster", () => {
    const index = buildDeclIndex([
      file("app/main.tsx", [variable("const", "HTMLInputElement", node("NumLit", ["1"]))]),
    ]);
    const resolution = resolveBinding({ declIndex: index, ...site }, "HTMLInputElement");
    expect(resolution).toMatchObject({
      status: "bound",
      origin: "local",
      capture: { status: "allowed", kind: "const-value" },
    });
    const plan = planCaptures(arrow(ident("HTMLInputElement")), site, index);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toEqual([
      expect.objectContaining({
        classification: "const-value",
        target: { modulePath: "app/main.tsx", localName: "HTMLInputElement" },
      }),
    ]);
    expect(
      isUnshadowedPinnedOpenClientAmbientRefusal({
        name: "HTMLInputElement",
        resolution,
      }),
    ).toBe(false);
  });

  test("a type-only HTMLInputElement TypeAnn is not a runtime capture", () => {
    const body = arrow(
      block(
        node(
          "VarDecl",
          ["const"],
          [ident("empty"), typeAnnFrom("HTMLInputElement | undefined", node), ident("undefined")],
        ),
        expr(ident("empty")),
      ),
    );
    const plan = planCaptures(body, site, buildDeclIndex([file("app/main.tsx", [])]));
    expect(plan.refusals.filter((refusal) => refusal.name === "HTMLInputElement")).toEqual([]);
    expect(plan.captures).toEqual([]);
    expect(
      declarationReferences(body).every((reference) => reference.name !== "HTMLInputElement"),
    ).toBe(true);
  });
});
