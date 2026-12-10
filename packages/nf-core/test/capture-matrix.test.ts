/**
 * Capture-plan conformance matrix — IR layer (whitelist predicates +
 * canonical resolver adapter). Tests-only; asserts TARGET outcomes.
 *
 * Graph admits shape-legal NF; daemon mints KST_INLINE_HANDLER_INVALID for capture-closure
 * refusals. TARGET for in-scope non-capturables: bound-with-capture-refused
 * (origin + target DeclKey + typed reason) — never isBound(false) absence.
 */
import { describe, expect, test } from "vitest";

import {
  buildDeclIndex,
  classifyInitializer,
  resolvedImportLocalPredicate,
  solidPrimitiveImportFacts,
} from "../src/decl-index";
import {
  captureDecisionForDecl,
  componentParamBindings,
  handlerBindTargetDecision,
  resolveBinding,
  type BindingResolution,
  type CaptureRefusalReason,
  type CaptureSite,
} from "../src/resolve-binding";
import { planCaptures } from "../src/plan-captures";
import type { DeclNode as CaptureTree } from "../src/decl-index";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

const asTree = (proto: ReturnType<typeof n>): CaptureTree => tree(proto);

/** Synthetic module path for IR-local DeclKey pins (the production DeclIndex supplies real paths). */
const MOD = "app/main.tsx";

/**
 * Matrix aliases checked against the production refusal-reason union.
 * Single edit point for all reason-string assertions in this suite.
 */
const MATRIX_REFUSAL_REASON = {
  initOther: "init-other",
  let: "let",
  kind: "kind",
  transition: "transition",
} as const satisfies Readonly<Record<string, CaptureRefusalReason>>;

/** Route all reason-string pins through the production-typed shim. */
function matrixRefusalReason(key: keyof typeof MATRIX_REFUSAL_REASON): CaptureRefusalReason {
  return MATRIX_REFUSAL_REASON[key];
}

/** VarDecl factory: kind atoms[0] = const|let, name, init tree. */
const varDecl = (
  kw: "const" | "let",
  name: string,
  init: ReturnType<typeof n>,
): ReturnType<typeof n> => n("VarDecl", [kw], [n("Ident", [name]), n("Missing"), init]);

const num = (v: string) => n("NumLit", [v]);
const call = (callee: string, ...args: ReturnType<typeof n>[]) =>
  n("Call", [], [n("Ident", [callee]), n("Missing"), ...args]);
const fn = (name: string, body: ReturnType<typeof n> = n("Block")) =>
  n("FuncDecl", [name], [n("ParamList"), n("Missing"), body, n("Missing")]);
const componentDecl = (
  name: string,
  params: ReturnType<typeof n> | null,
  ...statements: ReturnType<typeof n>[]
) =>
  n(
    "ComponentDecl",
    [name],
    [params ?? n("Missing"), n("Missing"), n("Block", [], statements), n("Missing")],
  );
/** `(params) => body` with the fixed four-child callable layout. */
const arrowOf = (body: ReturnType<typeof n>, params: ReturnType<typeof n>[] = []) =>
  n("Arrow", [], [n("ParamList", [], params), n("Missing"), body, n("Missing")]);
/** Untyped named parameter, optionally defaulted. */
const param = (name: string, init?: ReturnType<typeof n>) =>
  n("Param", [name], [n("Missing"), init ?? n("Missing")]);
/** Attribute-less element `<tag />`. */
const element = (tag: string) => n("Element", [tag], [n("AttrList"), n("Missing"), n("Missing")]);
/** `(props: T)` component parameter. */
const propsParam = (local: string) =>
  n("ComponentPropsParam", [local], [typeAnnFrom("{ label: string }", n)]);

const isProjectableLiteralInit = (node: CaptureTree | undefined): boolean =>
  classifyInitializer(node) === "closed-literal";
const isLiftCapturableModuleDecl = (decl: CaptureTree): boolean => {
  const decision = captureDecisionForDecl({
    declKind: decl.kind,
    bindingKind:
      decl.kind === "VarDecl" && decl.atoms[0] === "const"
        ? "const"
        : decl.kind === "VarDecl"
          ? "let"
          : null,
    initializerClass: decl.kind === "VarDecl" ? classifyInitializer(decl.children[2]) : "other",
  });
  return (
    decision.status === "allowed" &&
    (decision.kind === "const-value" || decision.kind === "function")
  );
};

type CaptureBinding = {
  readonly layer: string;
  readonly name: string;
  readonly origin?: string;
  readonly target?: unknown;
  readonly capture?: { readonly kind: string; readonly reason?: string };
  readonly declKind?: string;
};

type CaptureEnv = {
  readonly propMode: "annotated" | "destructured" | "none";
  readonly aliasToProp: ReadonlyMap<string, string>;
  bindingOf(name: string): CaptureBinding | undefined;
  isBound(name: string): boolean;
  isWriteResolvable(name: string): boolean;
  isTemplateBinder(name: string): boolean;
  layerOf(name: string): string | undefined;
  boundNames(): ReadonlySet<string>;
  withTemplateBinders(names: readonly string[]): CaptureEnv;
};

const declarationForKind = (name: string, kind: string): CaptureTree => {
  if (kind === "VarDecl") return asTree(varDecl("const", name, call("compute")));
  if (kind === "FuncDecl") return asTree(fn(name));
  if (kind === "ComponentDecl") {
    return asTree(componentDecl(name, null));
  }
  return asTree(n(kind, [name]));
};

function makeEnv(
  module: CaptureTree,
  site: CaptureSite,
  imports: readonly {
    readonly local: string;
    readonly imported: string;
    readonly specifier?: string;
  }[] = [],
  exportedKinds: ReadonlyMap<string, string> = new Map(),
  templateNames: readonly string[] = [],
): CaptureEnv {
  const ownerDecls = [...exportedKinds].map(([name, kind]) => {
    const declaration = declarationForKind(name, kind);
    return { ...declaration, exported: true as const };
  });
  const files = [
    // A fixture import without a specifier names the owner module (`app/owner.tsx`).
    { path: MOD, module, imports: imports.map((row) => ({ specifier: "./owner", ...row })) },
    ...(ownerDecls.length > 0
      ? [
          {
            path: "app/owner.tsx",
            module: { kind: "Module" as const, atoms: [], children: ownerDecls },
          },
        ]
      : []),
  ];
  const index = buildDeclIndex(files);
  const effectiveSite: CaptureSite =
    templateNames.length === 0
      ? site
      : { ...site, templateBindings: [{ site: "matrix", names: templateNames }] };
  const resolutionOf = (name: string): BindingResolution =>
    resolveBinding({ ...effectiveSite, declIndex: index }, name);
  const bindingOf = (name: string): CaptureBinding | undefined => {
    const resolution = resolutionOf(name);
    if (resolution.status !== "bound") return undefined;
    const target =
      "kind" in resolution.target
        ? resolution.target
        : {
            ...resolution.target,
            // Preserve the pre-owner-path assertion surface; production
            // resolveBinding tests pin the canonical imported DeclKey.
            ...(resolution.origin === "import" ? { localName: name } : {}),
          };
    return {
      layer: resolution.layer,
      name,
      origin: resolution.origin,
      target,
      capture:
        resolution.capture.status === "refused"
          ? { kind: "refused", reason: resolution.capture.reason }
          : { kind: resolution.capture.kind },
      declKind: resolution.declKind,
    };
  };
  const names = new Set<string>([
    ...(index.locals.get(MOD)?.keys() ?? []),
    ...(index.imports.get(MOD)?.keys() ?? []),
    ...templateNames,
  ]);
  if (site.component !== undefined) {
    const component = index.decls.get(site.component)?.declaration;
    for (const name of componentParamBindings(component?.children[0]).locals) names.add(name);
    for (const child of component?.children.at(-1)?.children ?? []) {
      const name = child.kind === "VarDecl" ? child.children[0]?.atoms[0] : child.atoms[0];
      if (name !== undefined) names.add(name);
    }
  }
  return {
    propMode:
      site.component === undefined
        ? "none"
        : componentParamBindings(index.decls.get(site.component)?.declaration.children[0]).mode,
    aliasToProp:
      site.component === undefined
        ? new Map()
        : componentParamBindings(index.decls.get(site.component)?.declaration.children[0])
            .aliasToProp,
    bindingOf,
    isBound: (name) => resolutionOf(name).status === "bound",
    isWriteResolvable: (name) => {
      const resolution = resolutionOf(name);
      return (
        resolution.status === "bound" &&
        resolution.capture.status === "allowed" &&
        resolution.capture.kind === "store"
      );
    },
    isTemplateBinder: (name) => {
      const resolution = resolutionOf(name);
      return resolution.status === "bound" && resolution.layer === "template-binder";
    },
    layerOf: (name) => bindingOf(name)?.layer,
    boundNames: () => names,
    withTemplateBinders: (next) =>
      makeEnv(module, site, imports, exportedKinds, [...templateNames, ...next]),
  };
}

const buildModuleCaptureEnv = (
  module: CaptureTree,
  imports: readonly {
    readonly local: string;
    readonly imported: string;
    readonly specifier?: string;
  }[] = [],
  exportedKinds: ReadonlyMap<string, string> = new Map(),
): CaptureEnv => makeEnv(module, { modulePath: MOD }, imports, exportedKinds);

/**
 * The resolveBinding target shape.
 * Exact per-row pins: origin · qualified target · typed refusal reason.
 * Exists-checks that `undefined` satisfies are forbidden.
 *
 * `target.modulePath` is optional: buildModuleCaptureEnv never receives owner
 * paths, so imported rows must not assert untruthful owner paths. Full DeclKey
 * owner truth is a resolveBinding unit-suite obligation.
 */
type DeclKey = { readonly modulePath?: string; readonly localName: string };
type ExpectedTarget = DeclKey & {
  readonly kind?: "body-decl";
  readonly component?: { readonly modulePath: string; readonly localName: string };
};

type BindingWithCapture = CaptureBinding & {
  readonly capture?: { readonly kind: string; readonly reason?: string };
  readonly origin?: string;
  readonly target?: ExpectedTarget & { readonly kind?: string };
  readonly declKind?: string;
};

type BoundRefusedExpected = {
  readonly origin: "local" | "import";
  readonly target: ExpectedTarget;
  readonly reason: string;
  readonly targetKind?: string;
};

function expectBoundCaptureRefused(
  env: CaptureEnv,
  name: string,
  expected: BoundRefusedExpected,
): void {
  expect(env.isBound(name), `${name} must stay bound (D2 attribution)`).toBe(true);
  const b = env.bindingOf(name) as BindingWithCapture | undefined;
  expect(b, `${name} bindingOf`).toBeDefined();
  // Exact capture refused + typed reason — no soft typeof/exists that undefined satisfies.
  expect(b!.capture, `${name} capture`).toEqual({
    kind: "refused",
    reason: expected.reason,
  });
  expect(b!.origin, `${name} origin`).toBe(expected.origin);
  expect(b!.target, `${name} target`).toEqual(expect.objectContaining(expected.target));
  if (expected.targetKind !== undefined) {
    expect(b!.declKind, `${name} refused target kind (innermost, not outer)`).toBe(
      expected.targetKind,
    );
  }
}

// ── Capturability whitelist (origin × decl-kind × init × reach) ─────────

describe("capture matrix — ir whitelist predicates", () => {
  describe("init structural class (VarDecl only)", () => {
    test("LIVE: closed-literal const is lift-capturable", () => {
      for (const init of [
        num("2"),
        n("StrLit", ["a"]),
        n("BoolLit", ["true"]),
        n("NullLit"),
        n("ArrayLit", [], [num("1"), num("2")]),
        n("ObjectLit", [], [n("Prop", ["k"], [num("1")])]),
      ]) {
        expect(isProjectableLiteralInit(asTree(init)), init.kind).toBe(true);
        expect(isLiftCapturableModuleDecl(asTree(varDecl("const", "x", init))), init.kind).toBe(
          true,
        );
      }
    });

    test("LIVE: Element init is NOT lift-capturable (document root)", () => {
      const d = asTree(varDecl("const", "root", element("Text")));
      expect(isLiftCapturableModuleDecl(d)).toBe(false);
    });

    test("LIVE: other/computed Call init is NOT lift-capturable", () => {
      const d = asTree(varDecl("const", "x", call("compute")));
      expect(isProjectableLiteralInit(asTree(call("compute")))).toBe(false);
      expect(isLiftCapturableModuleDecl(d)).toBe(false);
    });

    test("LIVE: top-level let is NOT lift-capturable (even with literal init)", () => {
      expect(isLiftCapturableModuleDecl(asTree(varDecl("let", "x", num("1"))))).toBe(false);
    });
  });

  describe("decl-kind whitelist (local origin)", () => {
    test("LIVE: FuncDecl is lift-capturable", () => {
      expect(isLiftCapturableModuleDecl(asTree(fn("helper")))).toBe(true);
    });

    test("LIVE: local projectable const seeds module env; ordinary Call bindings are not write-resolvable", () => {
      const mod = asTree(
        n(
          "Module",
          [],
          [
            varDecl("const", "factor", num("2")),
            fn("helper"),
            varDecl("const", "count", call("createSignal", num("0"))),
            varDecl("const", "valid", call("createMemo", arrowOf(n("Block")))),
            varDecl("const", "watch", call("createEffect", arrowOf(n("Block")))),
          ],
        ),
      );
      const env = buildModuleCaptureEnv(mod);
      expect(env.isBound("factor")).toBe(true);
      expect(env.isWriteResolvable("factor")).toBe(false);
      expect(env.isBound("helper")).toBe(true);
      expect(env.isWriteResolvable("helper")).toBe(false);
      expect(env.isBound("count")).toBe(true);
      expect(env.isWriteResolvable("count")).toBe(false);
      expect(env.isBound("valid")).toBe(true);
      expect(env.isWriteResolvable("valid")).toBe(false);
      expect(env.isBound("watch")).toBe(true);
      expect(env.isWriteResolvable("watch")).toBe(false);
    });

    test("LIVE: claim/entity Call-init are NOT lift-capturable (predicate)", () => {
      expect(isLiftCapturableModuleDecl(asTree(varDecl("const", "m7", call("claim"))))).toBe(false);
      expect(isLiftCapturableModuleDecl(asTree(varDecl("const", "Task", call("entity"))))).toBe(
        false,
      );
    });

    // In-scope non-capturable → bound + capture refused (not deleted).
    test("LIVE: local const x=compute() is bound-with-capture-refused", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "x", call("compute"))]));
      const env = buildModuleCaptureEnv(mod);
      expectBoundCaptureRefused(env, "x", {
        origin: "local",
        target: { modulePath: MOD, localName: "x" },
        reason: matrixRefusalReason("initOther"),
      });
    });

    test("LIVE: local let is bound-with-capture-refused", () => {
      const mod = asTree(n("Module", [], [varDecl("let", "x", num("1"))]));
      const env = buildModuleCaptureEnv(mod);
      expectBoundCaptureRefused(env, "x", {
        origin: "local",
        target: { modulePath: MOD, localName: "x" },
        reason: matrixRefusalReason("let"),
      });
    });

    test("LIVE: local claim Call-init is bound-with-capture-refused", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "m7", call("claim"))]));
      const env = buildModuleCaptureEnv(mod);
      expectBoundCaptureRefused(env, "m7", {
        origin: "local",
        target: { modulePath: MOD, localName: "m7" },
        reason: matrixRefusalReason("initOther"),
      });
    });

    test("LIVE: local entity Call-init is bound-with-capture-refused", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "Task", call("entity"))]));
      const env = buildModuleCaptureEnv(mod);
      expectBoundCaptureRefused(env, "Task", {
        origin: "local",
        target: { modulePath: MOD, localName: "Task" },
        reason: matrixRefusalReason("initOther"),
      });
    });

    // ComponentDecl is currently seeded as a module binder (free-ref namespace)
    // but is NOT on the capturability whitelist — target: bound + capture refused.
    test("LIVE: local ComponentDecl is bound-with-capture-refused", () => {
      const mod = asTree(
        n(
          "Module",
          [],
          [componentDecl("Card", propsParam("props"), n("Return", [], [element("Text")]))],
        ),
      );
      const env = buildModuleCaptureEnv(mod);
      expectBoundCaptureRefused(env, "Card", {
        origin: "local",
        target: { modulePath: MOD, localName: "Card" },
        reason: matrixRefusalReason("kind"),
      });
      expect(
        isLiftCapturableModuleDecl(
          asTree(componentDecl("Card", propsParam("props"), n("Return", [], [element("Text")]))),
        ),
      ).toBe(false);
    });
  });

  describe("origin: import via declaration-kind fixtures", () => {
    test("LIVE: another module's export is not bound without an import", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [],
        new Map([
          ["count", "VarDecl"],
          ["save", "FuncDecl"],
          ["Card", "ComponentDecl"],
        ]),
      );
      for (const name of ["count", "save", "Card"]) {
        expect(env.isBound(name)).toBe(false);
        expect(env.bindingOf(name)).toBeUndefined();
        expect(env.isWriteResolvable(name)).toBe(false);
      }
    });

    test("LIVE: import alias of VarDecl is bound, not write-resolvable", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "n", imported: "count" }],
        new Map([["count", "VarDecl"]]),
      );
      expect(env.isBound("n")).toBe(true);
      expect(env.isWriteResolvable("n")).toBe(false);
    });

    test("LIVE: import alias of FuncDecl is bound, not write-resolvable", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "h", imported: "helper" }],
        new Map([["helper", "FuncDecl"]]),
      );
      expect(env.isBound("h")).toBe(true);
      expect(env.isWriteResolvable("h")).toBe(false);
    });

    test("LIVE: import alias of a handler is bound but not write-resolvable; severance still bites", () => {
      // Local ≠ imported.
      const kinds = new Map([["save", "FuncDecl"]]);
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "doSave", imported: "save" }],
        kinds,
      );
      expect(env.isBound("doSave")).toBe(true);
      expect(env.isWriteResolvable("doSave")).toBe(false);
      // Severance: import deleted → neither the alias nor the export name is bound.
      const bare = buildModuleCaptureEnv(asTree(n("Module")), [], kinds);
      expect(bare.isBound("doSave")).toBe(false);
      expect(bare.isBound("save")).toBe(false);
    });

    // The test adapter turns declaration-kind fixtures into real owner modules;
    // production resolution obtains the owner DeclKey from the DeclIndex.
    test("LIVE: foreign VarDecl other/computed alias is bound (fixture owner)", () => {
      // Local ≠ imported.
      const kinds = new Map([["x", "VarDecl"]]);
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "fx", imported: "x" }],
        kinds,
      );
      expect(env.isBound("fx")).toBe(true);
      expect(env.bindingOf("fx")).toMatchObject({ layer: "module", name: "fx" });
      expect(env.isWriteResolvable("fx")).toBe(false);
      const bare = buildModuleCaptureEnv(asTree(n("Module")), [], kinds);
      expect(bare.isBound("fx")).toBe(false);
      expect(bare.isBound("x")).toBe(false);
    });

    test("LIVE: foreign claim-kind export alias is bound (fixture owner)", () => {
      // Local ≠ imported.
      const kinds = new Map([["m7", "VarDecl"]]);
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "cm7", imported: "m7" }],
        kinds,
      );
      expect(env.isBound("cm7")).toBe(true);
      expect(env.bindingOf("cm7")).toMatchObject({ layer: "module", name: "cm7" });
      expect(env.isWriteResolvable("cm7")).toBe(false);
      const bare = buildModuleCaptureEnv(asTree(n("Module")), [], kinds);
      expect(bare.isBound("cm7")).toBe(false);
      expect(bare.isBound("m7")).toBe(false);
    });

    test("LIVE: imported InlineServerCallableDecl/ComponentDecl aliases bound (fixture owner)", () => {
      // Local ≠ imported (Ent/C ≠ Task/Card). Entity is a VarDecl in NF;
      // InlineServerCallableDecl is the real kind-refused declaration this row pins.
      const kinds = new Map([
        ["Task", "InlineServerCallableDecl"],
        ["Card", "ComponentDecl"],
      ]);
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [
          { local: "Ent", imported: "Task" },
          { local: "C", imported: "Card" },
        ],
        kinds,
      );
      expect(env.isBound("Ent")).toBe(true);
      expect(env.bindingOf("Ent")).toMatchObject({ layer: "module", name: "Ent" });
      expect(env.isWriteResolvable("Ent")).toBe(false);
      expect(env.isBound("C")).toBe(true);
      expect(env.bindingOf("C")).toMatchObject({ layer: "module", name: "C" });
      expect(env.isWriteResolvable("C")).toBe(false);
      // Severance: nothing is bound without import entries.
      const bare = buildModuleCaptureEnv(asTree(n("Module")), [], kinds);
      expect(bare.isBound("Ent")).toBe(false);
      expect(bare.isBound("C")).toBe(false);
      expect(bare.isBound("Task")).toBe(false);
      expect(bare.isBound("Card")).toBe(false);
    });

    // Refused capture — no untruthful owner modulePath (paths never enter env builder).
    test("LIVE: foreign VarDecl other is bound-with-capture-refused (localName only)", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "fx", imported: "x" }],
        new Map([["x", "VarDecl"]]),
      );
      expectBoundCaptureRefused(env, "fx", {
        origin: "import",
        target: { localName: "fx" },
        reason: matrixRefusalReason("initOther"),
      });
    });

    test("LIVE: foreign claim-kind is bound-with-capture-refused (localName only)", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [{ local: "cm7", imported: "m7" }],
        new Map([["m7", "VarDecl"]]),
      );
      expectBoundCaptureRefused(env, "cm7", {
        origin: "import",
        target: { localName: "cm7" },
        reason: matrixRefusalReason("initOther"),
      });
    });

    test("LIVE: imported ServerFunction/Component aliases bound-with-capture-refused (localName only)", () => {
      const env = buildModuleCaptureEnv(
        asTree(n("Module")),
        [
          { local: "Ent", imported: "Task" },
          { local: "C", imported: "Card" },
        ],
        new Map([
          ["Task", "InlineServerCallableDecl"],
          ["Card", "ComponentDecl"],
        ]),
      );
      expectBoundCaptureRefused(env, "Ent", {
        origin: "import",
        target: { localName: "Ent" },
        reason: matrixRefusalReason("kind"),
      });
      expectBoundCaptureRefused(env, "C", {
        origin: "import",
        target: { localName: "C" },
        reason: matrixRefusalReason("kind"),
      });
    });
  });

  describe("template-binder × module-capture shadowing", () => {
    test("LIVE: template binder shadows module signal for free-Ident", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "item", num("0"))]));
      const env = buildModuleCaptureEnv(mod).withTemplateBinders(["item"]);
      expect(env.isBound("item")).toBe(true);
      expect(env.isTemplateBinder("item")).toBe(true);
      // Template binder is not write-resolvable (module signal occluded).
      expect(env.isWriteResolvable("item")).toBe(false);
      expect(env.layerOf("item")).toBe("template-binder");
    });

    test("LIVE: template binder shadows module closed-literal const", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "item", num("99"))]));
      const env = buildModuleCaptureEnv(mod).withTemplateBinders(["item"]);
      expect(env.isTemplateBinder("item")).toBe(true);
      expect(env.layerOf("item")).toBe("template-binder");
    });
  });

  describe("reach: direct vs transitive (predicate pins; full closure is planCaptures)", () => {
    test("LIVE: direct free ref of projectable const is in module env", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "factor", num("2"))]));
      expect(buildModuleCaptureEnv(mod).isBound("factor")).toBe(true);
    });

    test("LIVE: helper FuncDecl capturable; non-projectable dep x is NOT lift-capturable", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "x", call("compute")), fn("helper")]));
      const env = buildModuleCaptureEnv(mod);
      expect(env.isBound("helper")).toBe(true);
      expect(isLiftCapturableModuleDecl(asTree(varDecl("const", "x", call("compute"))))).toBe(
        false,
      );
    });

    test("LIVE: helper dep x is bound-with-capture-refused (transitive attribution surface)", () => {
      const mod = asTree(n("Module", [], [varDecl("const", "x", call("compute")), fn("helper")]));
      const env = buildModuleCaptureEnv(mod);
      // x stays bound for planCaptures dependency attribution (never silent omit).
      expectBoundCaptureRefused(env, "x", {
        origin: "local",
        target: { modulePath: MOD, localName: "x" },
        reason: matrixRefusalReason("initOther"),
      });
    });
  });
});

describe("body-local capture targets", () => {
  test("LIVE: body signal shadows module signal with instance-qualified plan metadata", () => {
    const component = asTree(
      componentDecl(
        "Card",
        propsParam("props"),
        varDecl("const", "count", num("1")),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(
      n("Module", [], [varDecl("const", "count", num("0")), component as never]),
    );
    const index = buildDeclIndex([{ path: MOD, module }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const body = asTree(arrowOf(n("Ident", ["count"])));
    expect(planCaptures(body, site, index).captures[0]).toMatchObject({
      target: {
        kind: "body-decl",
        component: { modulePath: MOD, localName: "Card" },
        localName: "count",
      },
      layer: "body-decl",
      runtimeIdentity: `${MOD}#Card#count`,
      classification: "const-value",
    });
  });

  test("LIVE: body const closed literal is a const-value capture", () => {
    const component = asTree(
      componentDecl(
        "Card",
        propsParam("props"),
        varDecl("const", "factor", num("2")),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([{ path: MOD, module }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    expect(resolveBinding({ ...site, declIndex: index }, "factor")).toMatchObject({
      status: "bound",
      layer: "body-decl",
      capture: { status: "allowed", kind: "const-value" },
    });
  });

  test("LIVE: body let is a ref cell; module let stays refused", () => {
    const component = asTree(
      componentDecl(
        "Card",
        propsParam("props"),
        varDecl("let", "input", n("Missing")),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(
      n("Module", [], [varDecl("let", "shared", n("Missing")), component as never]),
    );
    const index = buildDeclIndex([{ path: MOD, module }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    expect(resolveBinding({ ...site, declIndex: index }, "input")).toMatchObject({
      status: "bound",
      layer: "body-decl",
      capture: { status: "allowed", kind: "ref" },
    });
    expect(
      planCaptures(asTree(arrowOf(n("Ident", ["input"]))), site, index).captures[0],
    ).toMatchObject({
      classification: "ref",
      layer: "body-decl",
      runtimeIdentity: `${MOD}#Card#input`,
    });
    expect(resolveBinding({ modulePath: MOD, declIndex: index }, "shared")).toMatchObject({
      status: "bound",
      layer: "module",
      capture: { status: "refused", reason: matrixRefusalReason("let") },
    });
  });

  test("an aliased exact solid-js createMemo body local is a store capture", () => {
    const component = asTree(
      componentDecl(
        "Card",
        null,
        varDecl("const", "rows", call("solidMemo", arrowOf(n("Block")))),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([
      {
        path: MOD,
        module,
        imports: [{ local: "solidMemo", imported: "createMemo", specifier: "solid-js" }],
      },
    ]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const plan = planCaptures(asTree(call("rows")), site, index, {
      isResolvedImportLocal: (name) => name === "solidMemo",
      solidPrimitiveImportFacts: solidPrimitiveImportFacts([
        { local: "solidMemo", imported: "createMemo", specifier: "solid-js" },
      ]),
    });

    expect(plan.refusals).toEqual([]);
    expect(plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "rows" },
      classification: "store",
      layer: "body-decl",
    });
  });

  test("a local createMemo shadow leaves its result init-other", () => {
    const component = asTree(
      componentDecl(
        "Card",
        null,
        fn("createMemo", n("Block", [], [n("Return", [], [num("1")])])),
        varDecl("const", "rows", call("createMemo", arrowOf(n("Block")))),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([
      {
        path: MOD,
        module,
        imports: [{ local: "createMemo", imported: "createMemo", specifier: "solid-js" }],
      },
    ]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const plan = planCaptures(asTree(call("rows")), site, index, {
      isResolvedImportLocal: (name) => name === "createMemo",
      solidPrimitiveImportFacts: solidPrimitiveImportFacts([
        { local: "createMemo", imported: "createMemo", specifier: "solid-js" },
      ]),
    });

    expect(plan.captures).toEqual([]);
    expect(plan.refusals).toMatchObject([{ name: "rows", reason: "init-other" }]);
  });

  test("a foreign createMemo import leaves its result init-other", () => {
    const component = asTree(
      componentDecl(
        "Card",
        null,
        varDecl("const", "rows", call("foreignMemo", arrowOf(n("Block")))),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([
      {
        path: MOD,
        module,
        imports: [{ local: "foreignMemo", imported: "createMemo", specifier: "foreign-memos" }],
      },
    ]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const plan = planCaptures(asTree(call("rows")), site, index, {
      isResolvedImportLocal: (name) => name === "foreignMemo",
    });

    expect(plan.captures).toEqual([]);
    expect(plan.refusals).toMatchObject([{ name: "rows", reason: "init-other" }]);
  });
});

describe("native createMemo provenance", () => {
  const memoCall = (callee: ReturnType<typeof n>, ...rest: ReturnType<typeof n>[]) =>
    n("Call", [], [callee, n("Missing"), ...rest]);
  /** `callee<number>(...args)`: explicit type arguments occupy the TypeArgs slot. */
  const typedMemoCall = (callee: ReturnType<typeof n>, ...rest: ReturnType<typeof n>[]) =>
    n("Call", [], [callee, n("TypeArgs", [], [typeAnn]), ...rest]);
  const ident = (name: string) => n("Ident", [name]);
  const arrow = arrowOf(n("Block"));
  const typeAnn = typeAnnFrom("number", n);
  const member = (object: string, name: string) => n("Member", [name], [ident(object)]);
  const index = (object: string, key: string) =>
    n("Index", [], [ident(object), n("StrLit", [key])]);
  const numericIndex = (object: string, key: string) => n("Index", [], [ident(object), num(key)]);
  const returnIdent = (name: string) => n("Return", [], [ident(name)]);
  const functionExpr = (
    flavor: "ordinary" | "async",
    name: string | undefined,
    body: ReturnType<typeof n>,
    params: ReturnType<typeof n>[] = [],
  ) =>
    n("FunctionExpr", name === undefined ? [flavor] : [flavor, name], [
      n("ParamList", [], params),
      n("Missing"),
      body,
      n("Missing"),
    ]);
  const solid = (...bindings: Array<{ local: string; imported: string }>) =>
    bindings.map((binding) => ({ ...binding, specifier: "solid-js" as const }));

  const memoPlan = (
    initializer: ReturnType<typeof n>,
    imports: Array<{ local: string; imported: string; specifier: string }>,
    extraBody: ReturnType<typeof n>[] = [],
    extraModule: ReturnType<typeof n>[] = [],
    params: ReturnType<typeof n> | null = null,
  ) => {
    const component = asTree(
      componentDecl(
        "Card",
        params,
        ...extraBody,
        varDecl("const", "rows", initializer),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [...extraModule, component as never]));
    const index = buildDeclIndex([{ path: MOD, module, imports }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const facts = solidPrimitiveImportFacts(imports);
    const isResolvedImportLocal = resolvedImportLocalPredicate(imports) ?? (() => false);
    const options = {
      isResolvedImportLocal,
      ...(facts === undefined ? {} : { solidPrimitiveImportFacts: facts }),
    };
    return {
      plan: planCaptures(asTree(call("rows")), site, index, options),
      resolution: resolveBinding({ ...site, declIndex: index, ...options }, "rows"),
    };
  };

  const expectStore = (result: ReturnType<typeof memoPlan>) => {
    expect(result.resolution).toMatchObject({
      status: "bound",
      layer: "body-decl",
      capture: { status: "allowed", kind: "store" },
    });
    expect(result.plan.refusals).toEqual([]);
    expect(result.plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "rows" },
      classification: "store",
      layer: "body-decl",
    });
  };

  const expectInitOther = (result: ReturnType<typeof memoPlan>) => {
    expect(result.resolution).toMatchObject({
      capture: { status: "refused", reason: "init-other" },
    });
    expect(result.plan.captures).toEqual([]);
    expect(result.plan.refusals).toMatchObject([{ name: "rows", reason: "init-other" }]);
  };

  test("direct, renamed, namespace, helper, and TypeAnn calls share the store fact", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const renamed = solid({ local: "solidMemo", imported: "createMemo" });
    const namespace = solid({ local: "Solid", imported: "*" });
    const helper = fn("factory", n("Block", [], [returnIdent("createMemo")]));
    const inner = fn(
      "factory",
      n("Block", [], [varDecl("const", "make", ident("createMemo")), returnIdent("make")]),
    );
    const arrowHelper = varDecl("const", "factory", arrowOf(ident("createMemo")));
    const results = [
      memoPlan(memoCall(ident("createMemo"), arrow), imports),
      memoPlan(typedMemoCall(ident("createMemo"), arrow), imports),
      memoPlan(memoCall(ident("solidMemo"), arrow), renamed),
      memoPlan(memoCall(member("Solid", "createMemo"), arrow), namespace),
      memoPlan(typedMemoCall(member("Solid", "createMemo"), arrow), namespace),
      memoPlan(memoCall(index("Solid", "createMemo"), arrow), namespace),
      memoPlan(memoCall(ident("make"), arrow), imports, [
        varDecl("const", "make", ident("createMemo")),
      ]),
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [helper]),
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [inner]),
      memoPlan(memoCall(memoCall(ident("alias")), arrow), imports, [
        helper,
        varDecl("const", "alias", ident("factory")),
      ]),
      memoPlan(
        memoCall(ident("make"), arrow),
        imports,
        [],
        [varDecl("const", "make", ident("createMemo"))],
      ),
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [], [helper]),
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [arrowHelper]),
    ];
    for (const result of results) expectStore(result);
  });

  test("a local createMemo lookalike does not acquire native memo facts", () => {
    expectInitOther(
      memoPlan(
        memoCall(ident("createMemo"), arrow),
        [],
        [fn("createMemo", n("Block", [], [n("Return", [], [arrowOf(n("Block"))])]))],
      ),
    );
  });

  test("a component param named createMemo shadows the import", () => {
    expectInitOther(
      memoPlan(
        memoCall(ident("createMemo"), arrow),
        solid({ local: "createMemo", imported: "createMemo" }),
        [],
        [],
        propsParam("createMemo"),
      ),
    );
  });

  test("a local namespace object lookalike does not acquire native memo facts", () => {
    expectInitOther(
      memoPlan(
        memoCall(member("Solid", "createMemo"), arrow),
        solid({ local: "Solid", imported: "*" }),
        [
          fn("createMemoLookalike", n("Block", [], [n("Return", [], [arrowOf(n("Block"))])])),
          varDecl("const", "Solid", n("ObjectLit")),
        ],
      ),
    );
  });

  test("parameterized and argument-bearing sync helpers forward createMemo", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const ignoresArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("x")]),
        n("Missing"),
        n("Block", [], [returnIdent("createMemo")]),
        n("Missing"),
      ],
    );
    const forwardsArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("make")]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const defaultsArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [n("Param", ["make"], [n("Missing"), ident("createMemo")])]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const forwardsArrowArgument = varDecl(
      "const",
      "factory",
      arrowOf(ident("make"), [param("make")]),
    );
    const ignoresExtraArguments = fn("factory", n("Block", [], [returnIdent("createMemo")]));

    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), num("1")), arrow), imports, [ignoresArgument]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("createMemo")), arrow), imports, [
        forwardsArgument,
      ]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("createMemo")), arrow), imports, [
        forwardsArrowArgument,
      ]),
    );
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [defaultsArgument]));
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("undefined")), arrow), imports, [
        defaultsArgument,
      ]),
    );
    expectStore(
      memoPlan(
        memoCall(memoCall(ident("factory"), n("Spread", [], [n("ArrayLit")])), arrow),
        imports,
        [defaultsArgument],
      ),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), num("1")), arrow), imports, [
        ignoresExtraArguments,
      ]),
    );
    expectStore(
      memoPlan(
        memoCall(
          memoCall(ident("factory"), n("Spread", [], [n("ArrayLit", [], [num("1")])])),
          arrow,
        ),
        imports,
        [ignoresExtraArguments],
      ),
    );
  });

  test("defaults use only omitted or lexically unshadowed undefined arguments", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const defaultsArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [n("Param", ["make"], [n("Missing"), ident("createMemo")])]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const defaultsFromEarlierArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [param("make"), n("Param", ["fallback"], [n("Missing"), ident("make")])],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("fallback")]),
        n("Missing"),
      ],
    );

    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [defaultsArgument]));
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("undefined")), arrow), imports, [
        defaultsArgument,
      ]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("createMemo")), arrow), imports, [
        defaultsFromEarlierArgument,
      ]),
    );

    const shadowed = memoPlan(
      memoCall(memoCall(ident("factory"), ident("undefined")), arrow),
      imports,
      [varDecl("const", "undefined", ident("createSignal")), defaultsArgument],
    );
    expect(shadowed.resolution).toMatchObject({
      capture: { status: "allowed", kind: "const-value" },
    });
    expect(shadowed.resolution).not.toMatchObject({
      capture: { status: "allowed", kind: "store" },
    });

    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory"), ident("undefined")), arrow), imports, [
        varDecl("const", "undefined", num("1")),
        defaultsArgument,
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory"), ident("unknown")), arrow), imports, [
        defaultsArgument,
      ]),
    );
    expectInitOther(
      memoPlan(
        memoCall(memoCall(ident("factory"), ident("undefined")), arrow),
        imports,
        [defaultsArgument],
        [],
        propsParam("undefined"),
      ),
    );

    const importedUndefined = memoPlan(
      memoCall(memoCall(ident("factory"), ident("undefined")), arrow),
      solid(
        { local: "createMemo", imported: "createMemo" },
        { local: "undefined", imported: "createSignal" },
      ),
      [defaultsArgument],
    );
    expect(importedUndefined.resolution).toMatchObject({
      capture: { status: "allowed", kind: "const-value" },
    });
    expectInitOther(
      memoPlan(
        memoCall(memoCall(ident("factory"), ident("undefined")), arrow),
        [
          { local: "createMemo", imported: "createMemo", specifier: "solid-js" },
          { local: "undefined", imported: "value", specifier: "foreign-values" },
        ],
        [defaultsArgument],
      ),
    );
  });

  test("cross-module undefined import authority follows the declaration owner", () => {
    const ownerPath = "app/owner.tsx";
    const factoryWithDefault = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [n("Param", ["make"], [n("Missing"), ident("createMemo")])]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const ownerWithDefault = asTree(
      n(
        "Module",
        [],
        [
          factoryWithDefault,
          {
            ...varDecl(
              "const",
              "rows",
              memoCall(memoCall(ident("factory"), ident("undefined")), arrow),
            ),
            exported: true as const,
          },
        ],
      ),
    );
    const main = asTree(n("Module"));
    const mainImports = [{ local: "rows", imported: "rows", specifier: "./owner" }];
    const solidImports = [{ local: "createMemo", imported: "createMemo", specifier: "solid-js" }];
    const ownerFacts = solidPrimitiveImportFacts(solidImports)!;
    const resolveImportedRows = (
      module: CaptureTree,
      ownerImports: Array<{ local: string; imported: string; specifier: string }>,
      rootImportPredicate: (name: string) => boolean,
    ) => {
      const index = buildDeclIndex([
        { path: ownerPath, module, imports: ownerImports },
        { path: MOD, module: main, imports: mainImports },
      ]);
      const ownerImportPredicate = resolvedImportLocalPredicate(ownerImports) ?? (() => false);
      const options = {
        isResolvedImportLocal: rootImportPredicate,
        isResolvedImportLocalByModule: new Map([[ownerPath, ownerImportPredicate]]),
        solidPrimitiveImportFactsByModule: new Map([[ownerPath, ownerFacts]]),
      };
      const site = { modulePath: MOD } as const;
      return {
        resolution: resolveBinding({ ...site, declIndex: index, ...options }, "rows"),
        plan: planCaptures(asTree(call("rows")), site, index, options),
      };
    };

    const foreignUndefined = resolveImportedRows(
      ownerWithDefault,
      [...solidImports, { local: "undefined", imported: "value", specifier: "foreign-values" }],
      () => false,
    );
    expect(foreignUndefined.resolution).toMatchObject({
      capture: { status: "refused", reason: "init-other" },
    });
    expect(foreignUndefined.plan.captures).toEqual([]);
    expect(foreignUndefined.plan.refusals).toMatchObject([{ name: "rows", reason: "init-other" }]);

    const languageUndefined = resolveImportedRows(
      ownerWithDefault,
      solidImports,
      (name) => name === "undefined",
    );
    expect(languageUndefined.resolution).toMatchObject({
      capture: { status: "allowed", kind: "store" },
    });
    expect(languageUndefined.plan.refusals).toEqual([]);
    expect(languageUndefined.plan.captures[0]).toMatchObject({
      classification: "store",
      target: { modulePath: ownerPath, localName: "rows" },
    });
  });

  test("pure ordinary values may be unused without erasing helper provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const positional = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("option"), param("make")]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const array = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("ArrayPattern", [], [ident("option"), ident("make")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const rest = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("RestElement", [], [ident("values")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [n("Return", [], [numericIndex("values", "1")])]),
        n("Missing"),
      ],
    );

    for (const [initializer, helper] of [
      [
        memoCall(memoCall(ident("factory"), ident("option"), ident("createMemo")), arrow),
        positional,
      ],
      [
        memoCall(
          memoCall(ident("factory"), n("ArrayLit", [], [ident("option"), ident("createMemo")])),
          arrow,
        ),
        array,
      ],
      [memoCall(memoCall(ident("factory"), ident("option"), ident("createMemo")), arrow), rest],
    ] as const) {
      expectStore(memoPlan(initializer, imports, [varDecl("const", "option", num("1")), helper]));
    }
    expectStore(
      memoPlan(
        memoCall(memoCall(ident("factory"), ident("option"), ident("createMemo")), arrow),
        imports,
        [positional],
        [],
        n("ComponentParams", ["option", "option"], [typeAnnFrom("{ option: number }", n)]),
      ),
    );
  });

  test("module const arguments are pure only after their declaration initializes", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const helper = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("option"), param("make")]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const option = varDecl("const", "option", num("1"));
    const rows = varDecl(
      "const",
      "rows",
      memoCall(memoCall(ident("factory"), ident("option"), ident("createMemo")), arrow),
    );
    const resolveRows = (declarations: ReturnType<typeof n>[]) => {
      const module = asTree(n("Module", [], declarations));
      const index = buildDeclIndex([{ path: MOD, module, imports }]);
      const facts = solidPrimitiveImportFacts(imports)!;
      const options = {
        isResolvedImportLocal: () => false,
        solidPrimitiveImportFacts: facts,
      };
      return {
        resolution: resolveBinding({ modulePath: MOD, declIndex: index, ...options }, "rows"),
        plan: planCaptures(asTree(call("rows")), { modulePath: MOD }, index, options),
      };
    };

    const initialized = resolveRows([helper, option, rows]);
    expect(initialized.resolution).toMatchObject({
      capture: { status: "allowed", kind: "store" },
    });
    expect(initialized.plan.refusals).toEqual([]);
    expect(initialized.plan.captures[0]).toMatchObject({
      target: { modulePath: MOD, localName: "rows" },
      classification: "store",
    });

    const tdz = resolveRows([helper, rows, option]);
    expect(tdz.resolution).toMatchObject({
      capture: { status: "refused", reason: "init-other" },
    });
    expect(tdz.plan.captures).toEqual([]);
    expect(tdz.plan.refusals).toMatchObject([{ name: "rows", reason: "init-other" }]);
  });

  test("deferred component and imported helper calls see initialized module consts", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const helper = fn("factory", n("Block", [], [returnIdent("make")]));
    const make = varDecl("const", "make", ident("createMemo"));
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [], [helper, make]));

    const ownerPath = "app/owner.tsx";
    const exportedHelper = { ...helper, exported: true as const };
    const owner = asTree(n("Module", [], [exportedHelper, make]));
    const component = asTree(
      componentDecl(
        "Card",
        null,
        varDecl("const", "rows", memoCall(memoCall(ident("factory")), arrow)),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const projectImport = { local: "factory", imported: "factory", specifier: "./owner" };
    const index = buildDeclIndex([
      { path: ownerPath, module: owner, imports },
      { path: MOD, module, imports: [projectImport] },
    ]);
    const site = {
      modulePath: MOD,
      component: { modulePath: MOD, localName: "Card" },
    } as const;
    const options = {
      isResolvedImportLocal: () => false,
      isResolvedImportLocalByModule: new Map([
        [MOD, (_name: string) => false],
        [ownerPath, (_name: string) => false],
      ]),
      solidPrimitiveImportFactsByModule: new Map([
        [ownerPath, solidPrimitiveImportFacts(imports)!],
      ]),
    };
    const resolution = resolveBinding({ ...site, declIndex: index, ...options }, "rows");
    const plan = planCaptures(asTree(call("rows")), site, index, options);
    expect(resolution).toMatchObject({ capture: { status: "allowed", kind: "store" } });
    expect(plan.refusals).toEqual([]);
    expect(plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "rows" },
      classification: "store",
    });
  });

  test("later unsafe defaults invalidate earlier derived provenance", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const helper = (laterDefault: ReturnType<typeof n>) =>
      n(
        "FuncDecl",
        ["factory"],
        [
          n(
            "ParamList",
            [],
            [
              n("Param", ["make"], [n("Missing"), ident("createMemo")]),
              n("Param", ["later"], [n("Missing"), laterDefault]),
            ],
          ),
          n("Missing"),
          n("Block", [], [returnIdent("make")]),
          n("Missing"),
        ],
      );

    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        helper(n("Assign", ["="], [ident("make"), ident("createSignal")])),
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        helper(memoCall(ident("factory"))),
      ]),
    );
  });

  test("later-parameter TDZ and FunctionExpr self-name defaults do not leak imports", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const laterTdz = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n("Param", ["make"], [n("Missing"), ident("later")]),
            n("Param", ["later"], [n("Missing"), ident("createMemo")]),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const selfDefault = varDecl(
      "const",
      "factory",
      functionExpr("ordinary", "createMemo", n("Block", [], [returnIdent("make")]), [
        n("Param", ["make"], [n("Missing"), ident("createMemo")]),
      ]),
    );

    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [laterTdz]));
    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [selfDefault]));
  });

  test("exact fresh ArrayLit defaults support ArrayPattern forwarding", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const makeDefault = n("PatternDefault", [], [ident("make"), ident("createMemo")]);
    const direct = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("ArrayPattern", [], [makeDefault]), n("ArrayLit")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const nested = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [
                n("Missing"),
                n(
                  "ArrayPattern",
                  [],
                  [n("PatternDefault", [], [n("ArrayPattern", [], [makeDefault]), n("ArrayLit")])],
                ),
                n("ArrayLit"),
              ],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );

    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [direct]));
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [nested]));
  });

  test("effectful explicit arguments invalidate helper-return provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const ignoresArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("unused")]),
        n("Missing"),
        n("Block", [], [returnIdent("createMemo")]),
        n("Missing"),
      ],
    );
    const selectsSecond = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("ArrayPattern", [], [ident("unused"), ident("make")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );

    for (const argument of [
      n("Assign", ["="], [ident("state"), num("1")]),
      memoCall(ident("mutate")),
      member("options", "value"),
      index("options", "value"),
    ]) {
      expectInitOther(
        memoPlan(memoCall(memoCall(ident("factory"), argument), arrow), imports, [ignoresArgument]),
      );
    }
    expectInitOther(
      memoPlan(
        memoCall(
          memoCall(
            ident("factory"),
            n("ArrayLit", [], [memoCall(ident("mutate")), ident("createMemo")]),
          ),
          arrow,
        ),
        imports,
        [selectsSecond],
      ),
    );
    expectInitOther(
      memoPlan(
        memoCall(
          memoCall(
            ident("factory"),
            n("Spread", [], [n("ArrayLit", [], [memoCall(ident("mutate")), ident("createMemo")])]),
          ),
          arrow,
        ),
        imports,
        [ignoresArgument],
      ),
    );
  });

  test("exact array spreads and rest indexes forward bounded argument provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const positional = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("make")]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const rest = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("RestElement", [], [ident("makes")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [n("Return", [], [numericIndex("makes", "0")])]),
        n("Missing"),
      ],
    );
    const exactSpread = n(
      "Spread",
      [],
      [n("ArrayLit", [], [n("Spread", [], [n("ArrayLit", [], [ident("createMemo")])])])],
    );

    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), exactSpread), arrow), imports, [positional]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), ident("createMemo")), arrow), imports, [rest]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), exactSpread), arrow), imports, [rest]),
    );
  });

  test("exact ArrayPattern parameters preserve known slots and bind trailing rest", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const arrayArgument = n("ArrayLit", [], [num("1"), ident("createMemo")]);
    const selected = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [
                n("Missing"),
                n("ArrayPattern", [], [ident("unknownSlot"), ident("make")]),
                n("Missing"),
              ],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const selectedUnknown = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("ArrayPattern", [], [ident("make")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const rest = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [
                n("Missing"),
                n(
                  "ArrayPattern",
                  [],
                  [ident("unknownSlot"), n("RestElement", [], [ident("makes")])],
                ),
                n("Missing"),
              ],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [n("Return", [], [index("makes", "0")])]),
        n("Missing"),
      ],
    );

    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), arrayArgument), arrow), imports, [selected]),
    );
    expectStore(
      memoPlan(memoCall(memoCall(ident("factory"), arrayArgument), arrow), imports, [rest]),
    );
    expectInitOther(
      memoPlan(
        memoCall(memoCall(ident("factory"), n("ArrayLit", [], [ident("unknown")])), arrow),
        imports,
        [selectedUnknown],
      ),
    );
  });

  test("unknown spreads and unproved rest entries do not invent provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const positional = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("make")]),
        n("Missing"),
        n("Block", [], [returnIdent("make")]),
        n("Missing"),
      ],
    );
    const secondRestEntry = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("RestElement", [], [ident("makes")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [n("Return", [], [numericIndex("makes", "1")])]),
        n("Missing"),
      ],
    );
    const firstRestEntry = n(
      "FuncDecl",
      ["factory"],
      [
        n(
          "ParamList",
          [],
          [
            n(
              "PatternParam",
              [],
              [n("Missing"), n("RestElement", [], [ident("makes")]), n("Missing")],
            ),
          ],
        ),
        n("Missing"),
        n("Block", [], [n("Return", [], [numericIndex("makes", "0")])]),
        n("Missing"),
      ],
    );

    expectInitOther(
      memoPlan(
        memoCall(memoCall(ident("factory"), n("Spread", [], [ident("unknown")])), arrow),
        imports,
        [positional],
      ),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory"), ident("createMemo")), arrow), imports, [
        secondRestEntry,
      ]),
    );
    expectInitOther(
      memoPlan(
        memoCall(memoCall(ident("factory"), num("1"), ident("createMemo")), arrow),
        imports,
        [firstRestEntry],
      ),
    );
    expectStore(
      memoPlan(
        memoCall(memoCall(ident("factory"), num("1"), ident("createMemo")), arrow),
        imports,
        [secondRestEntry],
      ),
    );
  });

  test("a mutated const array alias cannot carry primitive provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    expectInitOther(
      memoPlan(memoCall(index("args", "0"), arrow), imports, [
        varDecl("const", "args", n("ArrayLit", [], [ident("createMemo")])),
        n("ExprStmt", [], [n("Assign", ["="], [index("args", "0"), ident("unknown")])]),
      ]),
    );
  });

  test("a named FunctionExpr self-binding shadows an imported primitive", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const selfReturning = varDecl(
      "const",
      "factory",
      functionExpr("ordinary", "createMemo", n("Block", [], [returnIdent("createMemo")])),
    );
    const unrelatedSelf = varDecl(
      "const",
      "factory",
      functionExpr("ordinary", "self", n("Block", [], [returnIdent("createMemo")])),
    );

    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [selfReturning]),
    );
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [unrelatedSelf]));
  });

  test("an unresolved helper argument shadows primitive imports instead of inventing provenance", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const forwardsArgument = n(
      "FuncDecl",
      ["factory"],
      [
        n("ParamList", [], [param("createMemo")]),
        n("Missing"),
        n("Block", [], [returnIdent("createMemo")]),
        n("Missing"),
      ],
    );

    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory"), ident("unknown")), arrow), imports, [
        forwardsArgument,
      ]),
    );
  });

  test("an async helper does not synchronously forward createMemo", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const asyncFn = n(
      "FuncDecl",
      ["factory", "async"],
      [n("ParamList"), n("Missing"), n("Block", [], [returnIdent("createMemo")]), n("Missing")],
    );
    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [asyncFn]));
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        varDecl(
          "const",
          "factory",
          functionExpr("async", undefined, n("Block", [], [returnIdent("createMemo")])),
        ),
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [
              n(
                "Return",
                [],
                [functionExpr("async", undefined, n("Block", [], [returnIdent("createMemo")]))],
              ),
            ],
          ),
        ),
      ]),
    );
  });

  test("an unproved block helper does not acquire native memo facts", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const conditional = fn(
      "factory",
      n(
        "Block",
        [],
        [
          n("If", [], [ident("cond"), n("Block", [], [returnIdent("fake")]), n("Missing")]),
          returnIdent("createMemo"),
        ],
      ),
    );
    const twoReturns = fn(
      "factory",
      n("Block", [], [returnIdent("fake"), returnIdent("createMemo")]),
    );
    const afterReturn = fn(
      "factory",
      n("Block", [], [returnIdent("createMemo"), n("ExprStmt", [], [ident("fake")])]),
    );
    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [conditional]));
    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [twoReturns]));
    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [afterReturn]));
  });

  test("a simple const-alias plus terminal return still forwards createMemo", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const helper = fn(
      "factory",
      n("Block", [], [varDecl("const", "make", ident("createMemo")), returnIdent("make")]),
    );
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [helper]));
  });

  test("a helper-local const createMemo leaves earlier and self aliases in TDZ", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [
              varDecl("const", "make", ident("createMemo")),
              varDecl("const", "createMemo", ident("createMemo")),
              returnIdent("make"),
            ],
          ),
        ),
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [varDecl("const", "createMemo", ident("createMemo")), returnIdent("createMemo")],
          ),
        ),
      ]),
    );
  });

  test("a helper-local const forward reference does not acquire native memo facts", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [
              varDecl("const", "make", ident("later")),
              varDecl("const", "later", ident("createMemo")),
              returnIdent("make"),
            ],
          ),
        ),
      ]),
    );
  });

  test("an earlier initialized helper-local alias may feed a later alias", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const helper = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", ident("createMemo")),
          varDecl("const", "alias", ident("make")),
          returnIdent("alias"),
        ],
      ),
    );
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [helper]));
  });

  test("a later helper-local function shadows imported createMemo throughout the helper", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const namespace = solid({ local: "Solid", imported: "*" });
    const localCreateMemo = fn(
      "createMemo",
      n("Block", [], [n("Return", [], [arrowOf(num("1"))])]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [varDecl("const", "make", ident("createMemo")), localCreateMemo, returnIdent("make")],
          ),
        ),
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), namespace, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [
              varDecl("const", "make", member("Solid", "createMemo")),
              fn("Solid", n("Block", [], [n("Return", [], [arrowOf(n("Block"))])])),
              returnIdent("make"),
            ],
          ),
        ),
      ]),
    );
    expectInitOther(
      memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [
        fn(
          "factory",
          n(
            "Block",
            [],
            [
              fn("make", n("Block", [], [returnIdent("createMemo")])),
              varDecl("const", "make", ident("createMemo")),
              returnIdent("make"),
            ],
          ),
        ),
      ]),
    );
  });

  test("a hoisted helper call still forwards createMemo", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const later = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", memoCall(ident("inner"))),
          fn("inner", n("Block", [], [returnIdent("createMemo")])),
          returnIdent("make"),
        ],
      ),
    );
    const earlier = fn(
      "factory",
      n(
        "Block",
        [],
        [
          fn("inner", n("Block", [], [returnIdent("createMemo")])),
          varDecl("const", "make", memoCall(ident("inner"))),
          returnIdent("make"),
        ],
      ),
    );
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [later]));
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [earlier]));
  });

  test("a nested helper inherits an outer createMemo shadow", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const factory = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "createMemo", ident("createSignal")),
          fn("inner", n("Block", [], [returnIdent("createMemo")])),
          n("Return", [], [memoCall(ident("inner"))]),
        ],
      ),
    );
    const result = memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [factory]);

    expect(result.resolution).toMatchObject({
      capture: { status: "allowed", kind: "const-value" },
    });
    expect(result.plan.refusals).toEqual([]);
    expect(result.plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "rows" },
      classification: "const-value",
    });
  });

  test("a nested helper inherits an outer native memo alias", () => {
    const imports = solid({ local: "createMemo", imported: "createMemo" });
    const factory = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", ident("createMemo")),
          fn("inner", n("Block", [], [returnIdent("make")])),
          n("Return", [], [memoCall(ident("inner"))]),
        ],
      ),
    );

    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [factory]));
  });

  test("a module helper does not inherit its caller's local shadow", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const factory = fn("factory", n("Block", [], [n("Return", [], [memoCall(ident("inner"))])]));
    const inner = fn("inner", n("Block", [], [returnIdent("createMemo")]));

    expectStore(
      memoPlan(
        memoCall(memoCall(ident("factory")), arrow),
        imports,
        [varDecl("const", "createMemo", ident("createSignal")), factory],
        [inner],
      ),
    );
  });

  test("a nested local declaration may re-shadow an inherited alias", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const constShadow = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", ident("createSignal")),
          fn(
            "inner",
            n("Block", [], [varDecl("const", "make", ident("createMemo")), returnIdent("make")]),
          ),
          n("Return", [], [memoCall(ident("inner"))]),
        ],
      ),
    );
    const functionShadow = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", ident("createSignal")),
          fn(
            "inner",
            n(
              "Block",
              [],
              [
                fn("make", n("Block", [], [returnIdent("createMemo")])),
                n("Return", [], [memoCall(ident("make"))]),
              ],
            ),
          ),
          n("Return", [], [memoCall(ident("inner"))]),
        ],
      ),
    );

    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [constShadow]));
    expectStore(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [functionShadow]));
  });

  test("a nested helper does not escape an inherited TDZ", () => {
    const imports = solid(
      { local: "createMemo", imported: "createMemo" },
      { local: "createSignal", imported: "createSignal" },
    );
    const factory = fn(
      "factory",
      n(
        "Block",
        [],
        [
          varDecl("const", "make", memoCall(ident("inner"))),
          fn("inner", n("Block", [], [returnIdent("createMemo")])),
          varDecl("const", "createMemo", ident("createSignal")),
          returnIdent("make"),
        ],
      ),
    );

    expectInitOther(memoPlan(memoCall(memoCall(ident("factory")), arrow), imports, [factory]));
  });
});

describe("native createSignal provenance", () => {
  const ident = (name: string) => n("Ident", [name]);
  const member = (object: string, name: string) => n("Member", [name], [ident(object)]);
  const signalCall = (callee: ReturnType<typeof n>) =>
    n("Call", [], [callee, n("Missing"), n("NumLit", ["0"])]);
  const tuple = (initializer: ReturnType<typeof n>) =>
    n(
      "VarDecl",
      ["const"],
      [n("ArrayPattern", [], [ident("count"), ident("setCount")]), n("Missing"), initializer],
    );
  const solid = (...bindings: Array<{ local: string; imported: string }>) =>
    bindings.map((binding) => ({ ...binding, specifier: "solid-js" as const }));

  const signalPlan = (
    initializer: ReturnType<typeof n>,
    imports: Array<{ local: string; imported: string; specifier: string }>,
    extraBody: ReturnType<typeof n>[] = [],
    captured: "count" | "setCount" = "count",
  ) => {
    const component = asTree(
      componentDecl(
        "Card",
        null,
        ...extraBody,
        tuple(initializer),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([{ path: MOD, module, imports }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const facts = solidPrimitiveImportFacts(imports);
    const isResolvedImportLocal = resolvedImportLocalPredicate(imports) ?? (() => false);
    const options = {
      isResolvedImportLocal,
      ...(facts === undefined ? {} : { solidPrimitiveImportFacts: facts }),
    };
    return {
      plan: planCaptures(asTree(call(captured)), site, index, options),
      resolution: resolveBinding({ ...site, declIndex: index, ...options }, captured),
    };
  };

  test("named, aliased, and namespace tuples capture the getter as store and the setter as function", () => {
    const imports = solid({ local: "createSignal", imported: "createSignal" });
    const renamed = solid({ local: "makeSignal", imported: "createSignal" });
    const namespace = solid({ local: "Solid", imported: "*" });
    const getters = [
      signalPlan(signalCall(ident("createSignal")), imports),
      signalPlan(signalCall(ident("makeSignal")), renamed),
      signalPlan(signalCall(member("Solid", "createSignal")), namespace),
    ];
    for (const result of getters) {
      expect(result.resolution).toMatchObject({
        capture: { status: "allowed", kind: "store" },
      });
      expect(result.plan.refusals).toEqual([]);
      expect(result.plan.captures[0]).toMatchObject({
        target: { kind: "body-decl", localName: "count" },
        classification: "store",
      });
    }
    const setter = signalPlan(signalCall(ident("createSignal")), imports, [], "setCount");
    expect(setter.resolution).toMatchObject({
      capture: { status: "allowed", kind: "function" },
    });
    expect(setter.plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "setCount" },
      classification: "function",
    });
  });

  test("a function-passing helper preserves signal getter and setter facts", () => {
    const imports = solid({ local: "createSignal", imported: "createSignal" });
    const forward = n(
      "FuncDecl",
      ["forward"],
      [
        n("ParamList", [], [param("make")]),
        n("Missing"),
        n("Block", [], [n("Return", [], [ident("make")])]),
        n("Missing"),
      ],
    );
    const forwardedSignal = signalCall(
      n("Call", [], [ident("forward"), n("Missing"), ident("createSignal")]),
    );

    const getter = signalPlan(forwardedSignal, imports, [forward]);
    expect(getter.resolution).toMatchObject({
      capture: { status: "allowed", kind: "store" },
    });
    expect(getter.plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "count" },
      classification: "store",
    });

    const setter = signalPlan(forwardedSignal, imports, [forward], "setCount");
    expect(setter.resolution).toMatchObject({
      capture: { status: "allowed", kind: "function" },
    });
    expect(setter.plan.captures[0]).toMatchObject({
      target: { kind: "body-decl", localName: "setCount" },
      classification: "function",
    });
  });

  test("default-wrapped tuple identifiers retain getter and setter capture facts", () => {
    for (const primitive of ["createSignal", "createOptimistic"] as const) {
      const imports = solid({ local: primitive, imported: primitive });
      const initializer = signalCall(ident(primitive));
      const component = asTree(
        componentDecl(
          "Card",
          null,
          n(
            "VarDecl",
            ["const"],
            [
              n(
                "ArrayPattern",
                [],
                [
                  n("PatternDefault", [], [ident("count"), num("1")]),
                  n("PatternDefault", [], [ident("setCount"), ident("fallback")]),
                ],
              ),
              n("Missing"),
              initializer,
            ],
          ),
          n("Return", [], [element("Text")]),
        ),
      );
      const module = asTree(n("Module", [], [component as never]));
      const index = buildDeclIndex([{ path: MOD, module, imports }]);
      const site = {
        modulePath: MOD,
        component: { modulePath: MOD, localName: "Card" },
      } as const;
      const facts = solidPrimitiveImportFacts(imports);
      const options = facts === undefined ? {} : { solidPrimitiveImportFacts: facts };

      expect(resolveBinding({ ...site, declIndex: index, ...options }, "count")).toMatchObject({
        capture: { status: "allowed", kind: "store" },
      });
      expect(resolveBinding({ ...site, declIndex: index, ...options }, "setCount")).toMatchObject({
        capture: { status: "allowed", kind: "function" },
      });
    }
  });

  test("omitted, nested, and rest tuple positions do not invent getter ownership", () => {
    const imports = solid({ local: "createSignal", imported: "createSignal" });
    const initializer = signalCall(ident("createSignal"));
    const component = asTree(
      componentDecl(
        "Card",
        null,
        n(
          "VarDecl",
          ["const"],
          [n("ArrayPattern", [], [n("Missing"), ident("setOnly")]), n("Missing"), initializer],
        ),
        n(
          "VarDecl",
          ["const"],
          [
            n("ArrayPattern", [], [n("ArrayPattern", [], [ident("nested")])]),
            n("Missing"),
            initializer,
          ],
        ),
        n(
          "VarDecl",
          ["const"],
          [
            n("ArrayPattern", [], [n("RestElement", [], [ident("rest")])]),
            n("Missing"),
            initializer,
          ],
        ),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([{ path: MOD, module, imports }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const facts = solidPrimitiveImportFacts(imports);
    const options = facts === undefined ? {} : { solidPrimitiveImportFacts: facts };

    expect(resolveBinding({ ...site, declIndex: index, ...options }, "setOnly")).toMatchObject({
      capture: { status: "allowed", kind: "function" },
    });
    for (const name of ["nested", "rest"]) {
      expect(resolveBinding({ ...site, declIndex: index, ...options }, name)).toMatchObject({
        capture: { status: "refused", reason: "init-other" },
      });
    }
  });

  test("a local createSignal lookalike does not acquire native signal facts", () => {
    const result = signalPlan(
      signalCall(ident("createSignal")),
      [],
      [fn("createSignal", n("Block", [], [n("Return", [], [n("ArrayLit")])]))],
    );
    expect(result.resolution).toMatchObject({
      capture: { status: "refused", reason: "init-other" },
    });
    expect(result.plan.refusals).toMatchObject([{ name: "count", reason: "init-other" }]);
  });

  test("imported module-scope tuple getter classifies against the owner module", () => {
    const stateDecl = {
      ...asTree(tuple(signalCall(ident("createSignal")))),
      exported: true as const,
    };
    const state = asTree(n("Module", [], [stateDecl]));
    const main = asTree(
      n("Module", [], [n("VarDecl", ["const"], [ident("root"), n("Missing"), element("Text")])]),
    );
    const index = buildDeclIndex([
      {
        path: "app/state.tsx",
        module: state,
        imports: [{ local: "createSignal", imported: "createSignal", specifier: "solid-js" }],
      },
      {
        path: MOD,
        module: main,
        imports: [
          { local: "count", imported: "count", specifier: "./state" },
          { local: "setCount", imported: "setCount", specifier: "./state" },
        ],
      },
    ]);
    const ownerFacts = solidPrimitiveImportFacts([
      { local: "createSignal", imported: "createSignal", specifier: "solid-js" },
    ]);
    const site = {
      modulePath: MOD,
      declIndex: index,
      ...(ownerFacts === undefined
        ? {}
        : { solidPrimitiveImportFactsByModule: new Map([["app/state.tsx", ownerFacts]]) }),
    };
    expect(resolveBinding(site, "count")).toMatchObject({
      origin: "import",
      capture: { status: "allowed", kind: "store" },
    });
    expect(resolveBinding(site, "setCount")).toMatchObject({
      origin: "import",
      capture: { status: "allowed", kind: "function" },
    });
  });

  test("ident-bound createSignal is the pair value, not a getter store", () => {
    const imports = solid({ local: "createSignal", imported: "createSignal" });
    const component = asTree(
      componentDecl(
        "Card",
        null,
        varDecl("const", "pair", signalCall(ident("createSignal"))),
        n("Return", [], [element("Text")]),
      ),
    );
    const module = asTree(n("Module", [], [component as never]));
    const index = buildDeclIndex([{ path: MOD, module, imports }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const facts = solidPrimitiveImportFacts(imports);
    const resolution = resolveBinding(
      {
        ...site,
        declIndex: index,
        ...(facts === undefined ? {} : { solidPrimitiveImportFacts: facts }),
      },
      "pair",
    );
    expect(resolution).toMatchObject({
      capture: { status: "allowed", kind: "const-value" },
    });
  });
});

describe("body-declaration capture plans", () => {
  const componentPlan = (moduleChildren: ReturnType<typeof n>[], body: ReturnType<typeof n>) => {
    const component = componentDecl(
      "Card",
      propsParam("props"),
      varDecl("const", "count", num("1")),
      varDecl("const", "value", call("createMemo", body)),
      n("Return", [], [element("Text")]),
    );
    const module = asTree(n("Module", [], [...moduleChildren, component]));
    const index = buildDeclIndex([{ path: MOD, module }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    return planCaptures(asTree(body), site, index);
  };

  test("LIVE: body createMemo VarDecl plans module closed literal as const-value", () => {
    const body = arrowOf(n("Ident", ["factor"]));
    const plan = componentPlan([varDecl("const", "factor", num("3"))], body);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures).toMatchObject([
      {
        target: { modulePath: MOD, localName: "factor" },
        classification: "const-value",
        layer: "module",
      },
    ]);
  });

  test("LIVE: body createMemo VarDecl plans module FuncDecl as function", () => {
    const body = arrowOf(call("plusOne", num("4")));
    const plan = componentPlan([fn("plusOne")], body);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures[0]).toMatchObject({
      target: { modulePath: MOD, localName: "plusOne" },
      classification: "function",
      layer: "module",
    });
  });

  test("LIVE: body createMemo VarDecl plans same-name body store target", () => {
    const body = arrowOf(call("count"));
    const plan = componentPlan([varDecl("const", "count", num("100"))], body);
    expect(plan.refusals).toEqual([]);
    expect(plan.captures[0]).toMatchObject({
      target: {
        kind: "body-decl",
        component: { modulePath: MOD, localName: "Card" },
        localName: "count",
      },
      classification: "const-value",
      layer: "body-decl",
    });
  });

  test("LIVE: body createMemo VarDecl retains exact in-scope refusal from the plan", () => {
    const body = arrowOf(n("Ident", ["dynamic"]));
    const plan = componentPlan([varDecl("const", "dynamic", call("make"))], body);
    expect(plan.captures).toEqual([]);
    expect(plan.refusals).toMatchObject([
      {
        scope: "lift",
        name: "dynamic",
        reason: "init-other",
        resolution: {
          status: "bound",
          layer: "module",
          capture: { status: "refused", reason: "init-other" },
        },
      },
    ]);
  });

  test("admits only the authenticated body useAction invoker as callable", () => {
    const invoke = varDecl("const", "invoke", call("useAction", n("Ident", ["save"])));
    const arbitrary = varDecl("const", "arbitrary", call("otherCall"));
    const handler = fn(
      "run",
      n("Block", [], [n("ExprStmt", [], [call("invoke")]), n("ExprStmt", [], [call("arbitrary")])]),
    );
    const component = componentDecl(
      "Card",
      null,
      invoke,
      arbitrary,
      handler,
      n("Return", [], [element("button")]),
    );
    const module = asTree(n("Module", [], [component]));
    const index = buildDeclIndex([{ path: MOD, module }]);
    const site = { modulePath: MOD, component: { modulePath: MOD, localName: "Card" } } as const;
    const target = {
      kind: "body-decl" as const,
      component: site.component,
      localName: "invoke",
    };
    const plan = planCaptures(asTree(handler), site, index, {
      isNativeRouterActionInvokerTarget: (candidate) =>
        candidate.component.modulePath === target.component.modulePath &&
        candidate.component.localName === target.component.localName &&
        candidate.localName === target.localName,
    });

    expect(plan.captures).toMatchObject([
      {
        target,
        classification: "function",
        layer: "body-decl",
      },
    ]);
    expect(plan.refusals).toMatchObject([
      {
        name: "arbitrary",
        reason: "init-other",
      },
    ]);

    const invokeResolution = resolveBinding({ ...site, declIndex: index }, "invoke");
    const arbitraryResolution = resolveBinding({ ...site, declIndex: index }, "arbitrary");
    expect(
      handlerBindTargetDecision(invokeResolution, {
        isNativeRouterActionInvokerTarget: (candidate) => candidate.localName === "invoke",
      }),
    ).toEqual({ status: "admitted" });
    expect(
      handlerBindTargetDecision(arbitraryResolution, {
        isNativeRouterActionInvokerTarget: (candidate) => candidate.localName === "invoke",
      }),
    ).toEqual({ status: "refused", reason: "var-decl" });
  });
});
