/**
 * Generic callable effect analysis (transition-analysis family).
 * Final-expression modules analyzed against neutral injected bindings; no
 * client-runtime types.
 */
import {
  canonicalClosureOccurrenceKey,
  declarationLocalNames,
  type CanonicalClosureOccurrence,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { CoreActionDecl, RouterDeclaration } from "@karst/nf-core/nodes";
import { normalizeProjectModules } from "@karst/nf-transform";
import { expect, test } from "vitest";

import {
  analyzeCallableModule,
  analyzeLinkedModuleFacts,
  analyzeModule,
  EffectsRejectError,
  renderEffect,
  unionSignatures,
  type AdmittedCallableOccurrences,
  type ModuleEffects,
  type Signature,
} from "../src/index";
import {
  analyzeCallableEntryWithWorkForTest,
  MAX_ABSTRACT_LOCATIONS,
  MAX_ABSTRACT_VALUE_WORK,
  MAX_SCOPE_BINDINGS,
  MAX_SUMMARY_ITERS,
  withAnalysisBudgetsForTest,
} from "../src/analyze";
import { normalizeTestSource } from "./fixtures/normalize-test-source";

const TRANSITION_SYNTHETIC_FOREIGN_LOCALS = [
  "getFlag",
  "setFlag",
  "setFocus",
  "grantScoped",
  "sink",
  "freeAuth",
  "freeName",
  "foo",
  "storage",
  "constructor",
  "plain",
  "WeakSet",
] as const;

async function nf(source: string) {
  return normalizeTestSource(source, TRANSITION_SYNTHETIC_FOREIGN_LOCALS);
}

/** A package callable whose call marks that a value may have been missing. */
const MARK = {
  foreignImports: [{ local: "mark", specifier: "pkg", imported: "mark" }],
  grants: [],
};

/** Each published signature's rendered effects. */
function signatures(mod: ModuleEffects): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(mod.functions).map(([name, sig]) => [name, sig.effects.map(renderEffect)]),
  );
}

test("EffectsRejectError owns typed metadata for every emitted code", () => {
  for (const [code, repairId] of [
    ["KST_UNSUPPORTED_SOURCE_FORM", "fix-parse-error"],
    ["KST_DUPLICATE_IMPORT_LOCAL", "resolve-import-collision"],
    ["KST_AMBIENT_AUTHORITY_FORBIDDEN", "remove-ambient-authority"],
  ] as const) {
    const error = new EffectsRejectError(code, "refused", { name: "candidate" });
    expect(error.fault, code).toBe("user");
    expect(error.repair, code).toEqual({ id: repairId, params: { name: "candidate" } });
  }
});

const NATIVE_DATA_MODULE_PATH = "app/main.tsx";

async function nativeDataNf(source: string) {
  const project = await normalizeProjectModules([{ path: NATIVE_DATA_MODULE_PATH, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return project.files[0]!.nf;
}

function rendered(sig: Signature): string[] {
  return sig.effects.map(renderEffect);
}

function retainedCallableOccurrences(
  root: NormNode,
  modulePath: string,
  owners: readonly string[],
): AdmittedCallableOccurrences {
  const facts = new Map<
    string,
    {
      readonly occurrence: CanonicalClosureOccurrence;
      readonly disposition: "retained-compiled";
    }
  >();
  for (const ownerName of owners) {
    const owner = root.children.find((node) => declarationLocalNames(node).includes(ownerName));
    if (owner === undefined) throw new Error(`missing owner ${ownerName}`);
    const pending: Array<{ readonly node: NormNode; readonly path: readonly number[] }> = [
      { node: owner, path: [] },
    ];
    let found: { readonly node: NormNode; readonly path: readonly number[] } | undefined;
    while (pending.length > 0) {
      const candidate = pending.shift()!;
      if (
        candidate.path.length > 0 &&
        (candidate.node.kind === "Arrow" || candidate.node.kind === "FunctionExpr")
      ) {
        found = candidate;
        break;
      }
      candidate.node.children.forEach((node, index) => {
        pending.push({ node, path: [...candidate.path, index] });
      });
    }
    if (found === undefined) throw new Error(`missing callable in ${ownerName}`);
    const occurrence: CanonicalClosureOccurrence = Object.freeze({
      owner: Object.freeze({ modulePath, localName: ownerName }),
      occurrencePath: Object.freeze([...found.path]),
      role: "callable",
    });
    facts.set(canonicalClosureOccurrenceKey(occurrence), {
      occurrence,
      disposition: "retained-compiled",
    });
  }
  return { modulePath, facts };
}

// ---------------------------------------------------------------------------
// Final-expression resolution + binding effects
// ---------------------------------------------------------------------------

test("inline final Arrow: direct binding call yields reads node:flag (exact)", async () => {
  const root = await nf("(payload) => getFlag() && payload.ok");
  const sig = analyzeCallableModule(root, {
    name: "guard:focused",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.name).toBe("guard:focused");
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("named final Ident of top-level Arrow: writer yields writes node:flag (exact)", async () => {
  const root = await nf("const run = () => setFlag(true); run");
  const sig = analyzeCallableModule(root, {
    name: "action:0",
    bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
  });
  expect(sig.name).toBe("action:0");
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("named final Ident of FuncDecl is accepted", async () => {
  const root = await nf("function run() { return getFlag(); } run");
  const sig = analyzeCallableModule(root, {
    name: "entry",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.name).toBe("entry");
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("call binding emits calls subject at declared tier (default exact)", async () => {
  const root = await nf("() => grantScoped()");
  const sig = analyzeCallableModule(root, {
    name: "action",
    bindings: { grantScoped: { kind: "calls", subject: "grant:scoped-dom" } },
  });
  expect(rendered(sig)).toEqual(["calls grant:scoped-dom (exact)"]);
});

test("tier override on binding is retained", async () => {
  const root = await nf("() => getFlag()");
  const sig = analyzeCallableModule(root, {
    name: "g",
    bindings: { getFlag: { kind: "reads", subject: "node:flag", tier: "entity" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (entity)"]);
});

// ---------------------------------------------------------------------------
// Aliasing, helpers, shadowing, escape
// ---------------------------------------------------------------------------

test("aliasing/rebinding a bound-effect preserves the effect on call", async () => {
  const root = await nf("const run = () => { const g = getFlag; return g(); }; run");
  const sig = analyzeCallableModule(root, {
    name: "alias",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("module-local helper calls retain transitive binding effects", async () => {
  const root = await nf("const helper = () => getFlag(); const run = () => helper(); run");
  const sig = analyzeCallableModule(root, {
    name: "with-helper",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("passing bound-effect to unknown callee conservatively emits it", async () => {
  const root = await nf("const run = (fn) => fn(getFlag); run");
  const sig = analyzeCallableModule(root, {
    name: "escape",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("parameter shadowing prevents ambient binding from leaking back in", async () => {
  const root = await nf("const run = (getFlag) => getFlag(); run");
  const sig = analyzeCallableModule(root, {
    name: "shadow-param",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.effects).toEqual([]);
});

test("local VarDecl shadowing prevents ambient binding leak", async () => {
  const root = await nf("const run = () => { const getFlag = () => true; return getFlag(); }; run");
  const sig = analyzeCallableModule(root, {
    name: "shadow-local",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  // local is plain (nested Arrow → plain in v0 walk); call is unknown, no binding effect
  expect(sig.effects).toEqual([]);
});

test("module-local function name takes precedence over ambient binding", async () => {
  const root = await nf("const getFlag = () => true; const run = () => getFlag(); run");
  const sig = analyzeCallableModule(root, {
    name: "shadow-module-fn",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.effects).toEqual([]);
});

// ---------------------------------------------------------------------------
// Rejects
// ---------------------------------------------------------------------------

function ambientAuthorityRefusal(name: string, localName: string) {
  return expect.objectContaining({
    code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
    fault: "user",
    meta: expect.objectContaining({ name, localName }),
    repair: {
      id: "remove-ambient-authority",
      params: { name, localName },
    },
  });
}

test("free undeclared call root rejects with KST_AMBIENT_AUTHORITY_FORBIDDEN (never disappears as plain)", async () => {
  const root = await nf("() => freeAuth()");
  let caught: unknown;
  try {
    analyzeCallableModule(root, { name: "bad", bindings: {} });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("freeAuth", "bad"));
  expect((caught as EffectsRejectError).message).toContain("bad: free undeclared call root");
  expect((caught as EffectsRejectError).message).not.toContain("#callable:");
});

test("free undeclared member call root rejects KST_AMBIENT_AUTHORITY_FORBIDDEN (not empty signature)", async () => {
  const root = await nf("() => foo.bar()");
  let caught: unknown;
  try {
    analyzeCallableModule(root, { name: "bad", bindings: {} });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("foo", "bad"));
});

test("bare storage.metadata is ambient authority and rejects KST_AMBIENT_AUTHORITY_FORBIDDEN", async () => {
  const root = await nf("() => storage.metadata('sha256-deadbeef')");
  expect(() => analyzeCallableModule(root, { name: "bare-storage", bindings: {} })).toThrow(
    ambientAuthorityRefusal("storage", "bare-storage"),
  );
});

test("free undeclared index call root rejects KST_AMBIENT_AUTHORITY_FORBIDDEN", async () => {
  const root = await nf("() => foo['bar']()");
  let caught: unknown;
  try {
    analyzeCallableModule(root, { name: "bad", bindings: {} });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("foo", "bad"));
});

test("non-callable final expression rejects with KST_UNSUPPORTED_SOURCE_FORM", async () => {
  for (const src of ["const x = 1; x", "42", "const run = () => 1; run()"]) {
    const root = await nf(src);
    let caught: unknown;
    try {
      analyzeCallableModule(root, { name: "x", bindings: {} });
    } catch (e) {
      caught = e;
    }
    expect(caught, src).toBeInstanceOf(EffectsRejectError);
    expect((caught as EffectsRejectError).code, src).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  }
});

// ---------------------------------------------------------------------------
// Bound-effect / unresolved through member · index · compound callees
// ---------------------------------------------------------------------------

test("object-member call of bound-effect emits the declared effect", async () => {
  const root = await nf("const run = () => { const o = { w: setFlag }; return o.w(); }; run");
  const sig = analyzeCallableModule(root, {
    name: "member-call",
    bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("literal-key index call of bound-effect emits the declared effect", async () => {
  const root = await nf("const run = () => { const o = { w: setFlag }; return o['w'](); }; run");
  const sig = analyzeCallableModule(root, {
    name: "index-lit",
    bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("dynamic index on struct conservatively emits escaped bound effects", async () => {
  const root = await nf(
    "const run = (k) => { const o = { w: setFlag, r: getFlag }; return o[k]; }; run",
  );
  const sig = analyzeCallableModule(root, {
    name: "index-dyn",
    bindings: {
      setFlag: { kind: "writes", subject: "node:flag" },
      getFlag: { kind: "reads", subject: "node:flag" },
    },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("conditional callee of bound-effects emits both arms (conservative)", async () => {
  const root = await nf("const run = (c) => (c ? getFlag : setFlag)(); run");
  const sig = analyzeCallableModule(root, {
    name: "cond-callee",
    bindings: {
      getFlag: { kind: "reads", subject: "node:flag" },
      setFlag: { kind: "writes", subject: "node:flag" },
    },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("logical callee of bound-effect emits the effect", async () => {
  const root = await nf("const run = (x) => (x || getFlag)(); run");
  const sig = analyzeCallableModule(root, {
    name: "logical-callee",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("conditional free arm rejects KST_AMBIENT_AUTHORITY_FORBIDDEN (unresolved taint)", async () => {
  const root = await nf("const run = (c) => (c ? freeAuth : getFlag)(); run");
  let caught: unknown;
  try {
    analyzeCallableModule(root, {
      name: "cond-free",
      bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("freeAuth", "run"));
});

test("unknown callee of escaped bound-effect still emits it", async () => {
  const root = await nf("const run = (fn) => { const o = { w: setFlag }; fn(o.w); }; run");
  const sig = analyzeCallableModule(root, {
    name: "escape-member",
    bindings: { setFlag: { kind: "writes", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("free root cannot disappear through an array callee", async () => {
  const root = await nf("const run = () => [freeAuth][0](); run");
  expect(() => analyzeCallableModule(root, { name: "array-free", bindings: {} })).toThrow(
    ambientAuthorityRefusal("freeAuth", "run"),
  );
});

test("free root cannot escape as an argument to an unknown callee", async () => {
  const root = await nf("const run = (fn) => fn(freeAuth); run");
  expect(() => analyzeCallableModule(root, { name: "arg-free", bindings: {} })).toThrow(
    ambientAuthorityRefusal("freeAuth", "run"),
  );
});

// ---------------------------------------------------------------------------
// Lexical ambient shadowing
// ---------------------------------------------------------------------------

test("top-level non-function declaration shadows same-named ambient binding", async () => {
  const root = await nf("const getFlag = 1; const run = () => getFlag(); run");
  const sig = analyzeCallableModule(root, {
    name: "shadow-toplevel-const",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.effects).toEqual([]);
});

test("block-local shadow does not suppress ambient after block exit", async () => {
  // Bare nested Block is outside NF v0.1; if-then Block is the supported lexical frame.
  const root = await nf(
    "const run = () => { if (true) { const getFlag = () => true; getFlag(); } return getFlag(); }; run",
  );
  const sig = analyzeCallableModule(root, {
    name: "block-exit",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("lexical declaration shadows ambient for whole block including pre-declaration", async () => {
  const root = await nf("const run = () => { getFlag(); const getFlag = () => true; }; run");
  // Pre-declaration use of a block-local cell is TDZ — structured KST_UNSUPPORTED_SOURCE_FORM, never ambient leak.
  expect(() =>
    analyzeCallableModule(root, {
      name: "tdz-shadow",
      bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
    }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("sibling if/else branches do not flatten scope across branches", async () => {
  const root = await nf(`
    const run = (c) => {
      if (c) { const getFlag = () => true; getFlag(); }
      else { getFlag(); }
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "if-else-scope",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  // else arm still sees ambient; then arm local does not pollute else
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("ForOf loop binding is scoped to the loop body", async () => {
  const root = await nf(`
    const run = (xs) => {
      for (const getFlag of xs) { getFlag(); }
      return getFlag();
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "forof-scope",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

// ---------------------------------------------------------------------------
// options.name collision-free analysis key
// ---------------------------------------------------------------------------

test("options.name colliding with free call root still rejects KST_AMBIENT_AUTHORITY_FORBIDDEN", async () => {
  const root = await nf("() => freeAuth()");
  let caught: unknown;
  try {
    analyzeCallableModule(root, { name: "freeAuth", bindings: {} });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("freeAuth", "freeAuth"));
});

test("options.name colliding with ambient binding still emits the binding effect", async () => {
  const root = await nf("() => getFlag()");
  const sig = analyzeCallableModule(root, {
    name: "getFlag",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.name).toBe("getFlag");
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("options.name colliding with helper does not erase transitive effects", async () => {
  const root = await nf("const helper = () => getFlag(); const run = () => helper(); run");
  const sig = analyzeCallableModule(root, {
    name: "helper",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.name).toBe("helper");
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("named recursive final callable retains self-call without erasing body effects", async () => {
  const root = await nf(`
    function run(n) {
      if (n > 0) run(n - 1);
      return getFlag();
    }
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "run",
    bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
  });
  expect(sig.name).toBe("run");
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

// ---------------------------------------------------------------------------
// Ambient own-property lookup
// ---------------------------------------------------------------------------

test("ambient lookup requires own property (inherited constructor is not a binding)", async () => {
  // Bracket keys avoid TS special-casing of the name `constructor`.
  const proto: Record<string, { kind: "calls"; subject: string }> = Object.create(null);
  proto["constructor"] = { kind: "calls", subject: "grant:evil" };
  const bindings: Record<string, { kind: "reads" | "writes" | "calls"; subject: string }> =
    Object.create(proto);
  bindings["getFlag"] = { kind: "reads", subject: "node:flag" };
  const root = await nf("() => { getFlag(); constructor(); }");
  let caught: unknown;
  try {
    analyzeCallableModule(root, { name: "own-only", bindings });
  } catch (e) {
    caught = e;
  }
  // constructor is free (not own) → KST_AMBIENT_AUTHORITY_FORBIDDEN; must not silently become grant:evil
  expect(caught).toBeInstanceOf(EffectsRejectError);
  expect((caught as EffectsRejectError).code).toBe("KST_AMBIENT_AUTHORITY_FORBIDDEN");
  expect(caught).toEqual(ambientAuthorityRefusal("constructor", "own-only"));
});

test("null-prototype bindings map works for ordinary own keys", async () => {
  const bindings: Record<string, { kind: "reads"; subject: string }> = Object.assign(
    Object.create(null),
    { getFlag: { kind: "reads" as const, subject: "node:flag" } },
  );
  const root = await nf("() => getFlag()");
  const sig = analyzeCallableModule(root, { name: "null-proto", bindings });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("own hostile-valid identifier binding is admitted", async () => {
  const bindings: Record<string, { kind: "calls"; subject: string }> = Object.create(null);
  bindings["constructor"] = { kind: "calls", subject: "grant:own-ctor" };
  const root = await nf("() => constructor()");
  const sig = analyzeCallableModule(root, { name: "own-ctor", bindings });
  expect(rendered(sig)).toEqual(["calls grant:own-ctor (exact)"]);
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

test("analysis is byte-deterministic across repeated runs and never mutates bindings", async () => {
  const flagBindings = () => ({
    getFlag: { kind: "reads" as const, subject: "node:flag" },
    setFlag: { kind: "writes" as const, subject: "node:flag" },
  });
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly source: string;
    readonly bindings: Readonly<
      Record<string, { readonly kind: "reads" | "writes" | "calls"; readonly subject: string }>
    >;
    readonly expected?: readonly string[];
  }> = [
    {
      // Signature ordering across several effect kinds.
      name: "multi",
      source: "() => { setFlag(true); getFlag(); grantScoped(); }",
      bindings: {
        setFlag: { kind: "writes", subject: "node:flag" },
        getFlag: { kind: "reads", subject: "node:flag" },
        grantScoped: { kind: "calls", subject: "grant:scoped-dom" },
      },
      expected: [
        "calls grant:scoped-dom (exact)",
        "reads node:flag (exact)",
        "writes node:flag (exact)",
      ],
    },
    {
      name: "det-nested",
      source: `
        const invoke = (fn) => fn();
        const run = () => invoke(() => setFlag());
        run
      `,
      bindings: flagBindings(),
      expected: ["writes node:flag (exact)"],
    },
    {
      // Multi-value callee selection.
      name: "perm",
      source: `
        const r = () => getFlag();
        const w = () => setFlag();
        const run = (c) => (c ? r : w)();
        run
      `,
      bindings: flagBindings(),
      expected: ["reads node:flag (exact)", "writes node:flag (exact)"],
    },
    {
      // Live rebinding observed by a nested Arrow.
      name: "det",
      source: `
        const run = (c) => {
          let f = getFlag;
          const g = () => f();
          if (c) f = setFlag;
          g();
        };
        run
      `,
      bindings: flagBindings(),
    },
  ];
  for (const { name, source, bindings, expected } of cases) {
    const freeze = JSON.stringify(bindings);
    const root = await nf(source);
    const a = analyzeCallableModule(root, { name, bindings });
    const b = analyzeCallableModule(root, { name, bindings });
    expect(JSON.stringify(a), name).toBe(JSON.stringify(b));
    expect(JSON.stringify(bindings), name).toBe(freeze);
    if (expected !== undefined) expect(rendered(a), name).toEqual(expected);
  }
});

// ---------------------------------------------------------------------------
// unionSignatures
// ---------------------------------------------------------------------------

test("unionSignatures: output name is supplied name; simple edges dedupe by (kind,subject) strongest tier", () => {
  const a: Signature = {
    name: "a",
    effects: [
      { kind: "reads", subject: "node:flag", tier: "entity" },
      { kind: "writes", subject: "node:x", tier: "exact" },
    ],
  };
  const b: Signature = {
    name: "b",
    effects: [
      { kind: "reads", subject: "node:flag", tier: "exact" },
      { kind: "calls", subject: "grant:g", tier: "exact" },
    ],
  };
  const u = unionSignatures("branch:0", [a, b]);
  expect(u.name).toBe("branch:0");
  expect(rendered(u)).toEqual([
    "calls grant:g (exact)",
    "reads node:flag (exact)",
    "writes node:x (exact)",
  ]);
  // inputs not mutated
  expect(a.effects).toHaveLength(2);
  expect(b.effects).toHaveLength(2);
});

// ---------------------------------------------------------------------------
// Ordinary analyzeModule unchanged
// ---------------------------------------------------------------------------

test("ordinary analyzeModule still treats free call roots as plain (no KST_AMBIENT_AUTHORITY_FORBIDDEN)", async () => {
  const root = await nf("const f = () => freeAuth();");
  const mod = analyzeModule(root, {});
  expect(mod.functions["f"]!.effects).toEqual([]);
});

// ---------------------------------------------------------------------------
// Multi-value lattice — Critical under-approximation matrix
// ---------------------------------------------------------------------------

const RW = {
  getFlag: { kind: "reads" as const, subject: "node:flag" },
  setFlag: { kind: "writes" as const, subject: "node:flag" },
};

test("fn⊕fn conditional callee merges both module-function effects", async () => {
  const root = await nf(`
    const r = () => getFlag();
    const w = () => setFlag();
    const run = (c) => (c ? r : w)();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-fn-cond", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("fn⊕fn logical callee merges both module-function effects", async () => {
  const root = await nf(`
    const r = () => getFlag();
    const w = () => setFlag();
    const run = (c) => (c || r || w)();
    run
  `);
  // (c || r || w) — all three arms may be the callee value; c is plain, r and w are fns
  const sig = analyzeCallableModule(root, { name: "fn-fn-logical", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("fn⊕bound conditional callee retains both authorities", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => (c ? w : getFlag)();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-bound-cond", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("fn⊕bound logical callee retains both authorities", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => (c || w || getFlag)();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-bound-logical", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("fn⊕plain conditional callee still emits the fn authority", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => (c ? w : (() => true))();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-plain-cond", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("fn⊕plain logical callee still emits the fn authority", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => (c || w)();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-plain-logical", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("unresolved⊕fn conditional rejects KST_AMBIENT_AUTHORITY_FORBIDDEN (never drops free root)", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => (c ? freeAuth : w)();
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "unres-fn", bindings: RW })).toThrow(
    ambientAuthorityRefusal("freeAuth", "run"),
  );
});

test("unresolved⊕bound logical rejects KST_AMBIENT_AUTHORITY_FORBIDDEN", async () => {
  const root = await nf(`
    const run = (c) => (c || freeAuth || getFlag)();
    run
  `);
  expect(() =>
    analyzeCallableModule(root, { name: "unres-bound", bindings: { getFlag: RW.getFlag } }),
  ).toThrow(ambientAuthorityRefusal("freeAuth", "run"));
});

test("aliased alternatives: const f = c ? r : w; f() merges both", async () => {
  const root = await nf(`
    const r = () => getFlag();
    const w = () => setFlag();
    const run = (c) => { const f = c ? r : w; return f(); };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "alias-alts", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("alternative helpers: only one calls bound-effect arg — effect still retained", async () => {
  const root = await nf(`
    const a = (f) => f();
    const b = (f) => true;
    const run = (c) => (c ? a : b)(getFlag);
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "alt-arg-bound",
    bindings: { getFlag: RW.getFlag },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("literal array selection of module function retains write", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = () => [w][0]();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "arr-lit", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("dynamic object index over multiple module functions merges both", async () => {
  const root = await nf(`
    const r = () => getFlag();
    const w = () => setFlag();
    const run = (k) => ({ r, w })[k]();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "obj-dyn", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("dynamic array index over multiple module functions merges both", async () => {
  const root = await nf(`
    const r = () => getFlag();
    const w = () => setFlag();
    const run = (i) => [r, w][i]();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "arr-dyn", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("module function passed to unknown callee conservatively includes its summary", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (unknown) => unknown(w);
    run
  `);
  const sig = analyzeCallableModule(root, { name: "escape-fn", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

// ---------------------------------------------------------------------------
// Nested Arrow capture + higher-order
// ---------------------------------------------------------------------------

test("nested Arrow direct ambient capture emits binding effect", async () => {
  const root = await nf(`
    const run = () => {
      const g = () => getFlag();
      return g();
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "nested-ambient",
    bindings: { getFlag: RW.getFlag },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("nested Arrow local-alias capture through higher-order helper", async () => {
  const root = await nf(`
    const invoke = (fn) => fn();
    const run = () => invoke(() => setFlag());
    run
  `);
  const sig = analyzeCallableModule(root, { name: "ho-capture", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("nested Arrow capture of local alias of ambient", async () => {
  const root = await nf(`
    const run = () => {
      const a = setFlag;
      const g = () => a();
      return g();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "local-alias-cap", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

// ---------------------------------------------------------------------------
// Top-level module environment capture
// ---------------------------------------------------------------------------

test("top-level bound-effect alias captured by final callable", async () => {
  const root = await nf(`
    const alias = setFlag;
    const run = () => alias();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "toplevel-alias", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("top-level object/member alias captured by final callable", async () => {
  const root = await nf(`
    const bag = { w: setFlag };
    const run = () => bag.w();
    run
  `);
  const sig = analyzeCallableModule(root, { name: "toplevel-obj", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

// ---------------------------------------------------------------------------
// Control-flow environment joins
// ---------------------------------------------------------------------------

test("if without else: assignment join retains pre-branch authority", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = setFlag;
      if (c) f = () => true;
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "if-no-else", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("if/else last-wins assignment still joins both arm authorities", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = getFlag;
      if (c) { f = setFlag; }
      else { f = () => true; }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "if-else-join", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("if/else branch-order symmetry for joined authorities", async () => {
  const a = await nf(`
    const run = (c) => {
      let f = () => true;
      if (c) f = setFlag; else f = getFlag;
      f();
    };
    run
  `);
  const b = await nf(`
    const run = (c) => {
      let f = () => true;
      if (c) f = getFlag; else f = setFlag;
      f();
    };
    run
  `);
  const sa = rendered(analyzeCallableModule(a, { name: "sym-a", bindings: RW }));
  const sb = rendered(analyzeCallableModule(b, { name: "sym-b", bindings: RW }));
  expect(sa).toEqual(sb);
  expect(sa).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("zero-iteration while retains pre-loop authority", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = setFlag;
      while (c) { f = () => true; }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "while-zero", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("zero-iteration for-of retains pre-loop authority", async () => {
  const root = await nf(`
    const run = (xs) => {
      let f = setFlag;
      for (const x of xs) { f = () => true; }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "forof-zero", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("loop needing more than one join round retains may-write", async () => {
  // Two dependent rebindings inside the loop body: fixpoint must propagate.
  const root = await nf(`
    const run = (c) => {
      let a = getFlag;
      let b = getFlag;
      while (c) {
        b = a;
        a = setFlag;
      }
      b();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "loop-multi-round", bindings: RW });
  // zero-iter: b=getFlag; after rounds: b may be getFlag or setFlag
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("recursive closure reassignment in a loop converges and retains may-write", async () => {
  // Same Arrow node is re-registered with joined captures; fixpoint must stabilize
  // (node-stable local ids) and still include the zero-iteration write authority.
  const root = await nf(`
    const run = (c) => {
      let f = setFlag;
      while (c) { f = () => f(); }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "loop-rec-closure", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("ENV_JOIN_BOUND is a documented positive fail-closed ceiling", async () => {
  const { ENV_JOIN_BOUND } = await import("../src/analyze");
  expect(ENV_JOIN_BOUND).toBeGreaterThan(0);
  expect(Number.isInteger(ENV_JOIN_BOUND)).toBe(true);
});

// ---------------------------------------------------------------------------
// Injective memo keys — delimiter collision probes
// ---------------------------------------------------------------------------

test("memo keys distinguish delimiter-like subjects (no summary collision)", async () => {
  // Two helpers with subjects that would collide under naive "a|b" concatenation.
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const h1 = () => ctx.email.x();
    const h2 = () => ctx.email.y();
    const run1 = () => h1(ctx);
    const run2 = () => h2(ctx);
  `);
  // Ordinary analyzeModule: capability path subjects must stay distinct under memoization.
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  const e1 = mod.functions["run1"]!.effects.map(renderEffect);
  const e2 = mod.functions["run2"]!.effects.map(renderEffect);
  expect(e1).not.toEqual(e2);
  expect(e1.some((s) => s.includes("X") || s.includes("x"))).toBe(true);
  expect(e2.some((s) => s.includes("Y") || s.includes("y"))).toBe(true);
});

test("memo keys distinguish delimiter-like struct field names", async () => {
  const root = await nf(`
    const run = () => {
      const o = { "a|b": getFlag, "a": setFlag };
      return o["a|b"]();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "delim-fields", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
  // Sibling field must not leak into this summary via key collision.
  expect(rendered(sig)).not.toContain("writes node:flag (exact)");
});

test("memo: argument count and order stay distinct under callable analysis", async () => {
  // Each call shape must get its own summary: a key that collapsed argument count or order
  // would answer a later shape with an earlier, wrong summary.
  const cases: ReadonlyArray<readonly [name: string, source: string, expected: readonly string[]]> =
    [
      [
        "once-call",
        "const once = (f) => f();\nconst run = () => once(getFlag);\nrun",
        ["reads node:flag (exact)"],
      ],
      [
        "twice-call",
        "const once = (f) => f();\nconst twice = (f, g) => { f(); g(); };\nconst run = () => twice(getFlag, setFlag);\nrun",
        ["reads node:flag (exact)", "writes node:flag (exact)"],
      ],
      [
        "order-ab",
        "const use = (a, b) => { a(); b(); };\nconst run = () => use(getFlag, setFlag);\nrun",
        ["reads node:flag (exact)", "writes node:flag (exact)"],
      ],
      [
        "order-ba",
        "const use = (a, b) => { a(); b(); };\nconst run = () => use(setFlag, getFlag);\nrun",
        ["reads node:flag (exact)", "writes node:flag (exact)"],
      ],
      [
        "one-arg",
        "const take = (f, g) => { f(); if (g) g(); };\nconst run = () => take(getFlag);\nrun",
        ["reads node:flag (exact)"],
      ],
      [
        "two-arg",
        "const take = (f, g) => { f(); if (g) g(); };\nconst run = () => take(getFlag, setFlag);\nrun",
        ["reads node:flag (exact)", "writes node:flag (exact)"],
      ],
    ];
  for (const [name, source, expected] of cases) {
    expect(rendered(analyzeCallableModule(await nf(source), { name, bindings: RW })), name).toEqual(
      expected,
    );
  }
});

// ---------------------------------------------------------------------------
// Permutation / nonmutation / ordinary analyzeModule never-narrower
// ---------------------------------------------------------------------------

test("ordinary analyzeModule conditional helper selection includes every possible helper effect", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const readTask = () => ctx.storage.metadata("1");
    const writeTask = () => ctx.storage.grantUpload("1");
    const run = (c) => (c ? readTask : writeTask)(ctx);
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  const effects = mod.functions["run"]!.effects.map(renderEffect).sort();
  // Must include BOTH arms — never narrower than a single-winner join.
  expect(effects.some((e) => e.startsWith("reads ") && e.includes("storage"))).toBe(true);
  expect(effects.some((e) => e.startsWith("calls ") && e.includes("grantUpload"))).toBe(true);
});

// ---------------------------------------------------------------------------
// Stable abstract interpreter seam — architectural correction matrix
// ---------------------------------------------------------------------------

test("live lexical capture: later top-level alias is seen by earlier Arrow", async () => {
  const root = await nf("const run = () => alias(); const alias = setFlag; run");
  const sig = analyzeCallableModule(root, { name: "live-alias-arrow", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("live lexical capture: later top-level alias is seen by earlier FuncDecl", async () => {
  const root = await nf("function run() { return alias(); } const alias = setFlag; run");
  const sig = analyzeCallableModule(root, { name: "live-alias-func", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("live lexical capture: reassignment after nested Arrow definition is observed", async () => {
  const root = await nf(
    "const run = () => { let f=getFlag; const g=()=>f(); f=setFlag; g(); }; run",
  );
  const sig = analyzeCallableModule(root, { name: "live-rebind", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("live lexical capture: conditional reassignment joins both authorities for nested call", async () => {
  const root = await nf(
    "const run = (c) => { let f=getFlag; const g=()=>f(); if(c) f=setFlag; g(); }; run",
  );
  const sig = analyzeCallableModule(root, { name: "live-cond-rebind", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("live lexical capture: nested Arrow over later local binding", async () => {
  const root = await nf(
    "const run = () => { const g=()=>later(); const later=setFlag; g(); }; run",
  );
  const sig = analyzeCallableModule(root, { name: "live-later-local", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("closure write to captured alias is visible to caller afterward", async () => {
  const root = await nf(`
    const run = () => {
      let f = getFlag;
      const set = () => { f = setFlag; };
      set();
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "closure-write-back", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("same Arrow source under read-only and writer captures through HO helper — both survive", async () => {
  // Branch-sensitive call sites: same Arrow/g under different live-cell values of f.
  // Memoized HO helper must not collapse the two call-context summaries.
  const root = await nf(`
    const memo = (fn) => fn;
    const run = (c) => {
      let f = getFlag;
      const g = () => f();
      if (c) {
        memo(g)();
      } else {
        f = setFlag;
        memo(g)();
      }
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "dual-capture", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("nested FuncDecl is hoisted and forward-callable", async () => {
  const root = await nf("const run = () => { helper(); function helper() { setFlag(); } }; run");
  const sig = analyzeCallableModule(root, { name: "nested-hoist", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("nested FuncDecl self-recursion retains ambient write", async () => {
  const root = await nf(`
    const run = (n) => {
      function helper(k) {
        if (k) helper(k - 1);
        setFlag();
      }
      helper(n);
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "nested-self-rec", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("nested FuncDecl mutual recursion with ambient write", async () => {
  const root = await nf(`
    const run = () => {
      function a() { b(); }
      function b() { setFlag(); }
      a();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "nested-mutual", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("expression Cond assignment joins both arm bindings (not sequential overwrite)", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = getFlag;
      c ? (f = setFlag) : (f = () => true);
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "expr-cond-assign", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("logical assignment joins skipped-LHS and evaluated-RHS paths", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = setFlag;
      c && (f = () => true);
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "logical-assign", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("while condition participates in fixpoint transfer", async () => {
  const root = await nf(`
    const run = (c) => {
      let a = () => true;
      let b = () => true;
      while ((b = a) && c) { a = setFlag; }
      b();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "while-cond-xfer", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("?: and logical branch-order symmetry for assignment authorities", async () => {
  const a = await nf(`
    const run = (c) => {
      let f = () => true;
      c ? (f = setFlag) : (f = getFlag);
      f();
    };
    run
  `);
  const b = await nf(`
    const run = (c) => {
      let f = () => true;
      c ? (f = getFlag) : (f = setFlag);
      f();
    };
    run
  `);
  const sa = rendered(analyzeCallableModule(a, { name: "cond-sym-a", bindings: RW }));
  const sb = rendered(analyzeCallableModule(b, { name: "cond-sym-b", bindings: RW }));
  expect(sa).toEqual(sb);
  expect(sa).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("recursive SCC: both members retain the reachable storage read", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const a = () => { b(ctx); ctx.storage.metadata("1"); };
    const b = () => a(ctx);
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  const ea = mod.functions["a"]!.effects.map(renderEffect);
  const eb = mod.functions["b"]!.effects.map(renderEffect);
  expect(ea.some((e) => e.startsWith("reads ") && e.includes("storage"))).toBe(true);
  expect(eb.some((e) => e.startsWith("reads ") && e.includes("storage"))).toBe(true);
});

test("mutual recursion: write owned only by second member reaches first", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const a = () => b(ctx);
    const b = () => { a(ctx); ctx.storage.grantUpload("1"); };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["a"]!.effects.map(renderEffect).some((e) => e.startsWith("calls "))).toBe(
    true,
  );
  expect(mod.functions["b"]!.effects.map(renderEffect).some((e) => e.startsWith("calls "))).toBe(
    true,
  );
});

test("bare function reference is not fabricated as a call", async () => {
  const root = await nf(`
    const w = () => setFlag();
    const run = (c) => { c || w; };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "no-fabricate", bindings: RW });
  expect(sig.effects).toEqual([]);
});

test("escaped parameterized helper includes capability effects (not plain args)", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const read = () => ctx.storage.metadata("1");
    const run = (unknown) => unknown(read);
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect).some((e) => e.includes("storage"))).toBe(
    true,
  );
});

test("escaped private parameterized helper without a known call reads unmodelled arguments", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const run = (unknown) => {
      const read = (c = ctx) => c.storage.metadata("1");
      unknown(read);
    };
  `);
  // Opaque code supplies unmodelled data, not a blanket PLAIN instantiation: the argument
  // may be missing, so the capability default runs.
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect).some((e) => e.includes("storage"))).toBe(
    true,
  );
});

// ---------------------------------------------------------------------------
// Unknown-future-callback-argument lattice (pure data callbacks vs authority escape)
// ---------------------------------------------------------------------------

test("pure filter callback on data path is accepted (equality collapses unknown-arg)", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function canMove(me, task, now) {
      return now - task.createdAt <= 86400000 && (task.assignee === me || task.tags.filter((t) => t === "open").length > 0);
    }
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["canMove"]).toBeDefined();
  expect(mod.functions["canMove"]!.effects).toEqual([]);
});

test("aliased pure filter callback propagates unknown-arg and accepts", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function canMove(me, task, now) {
      const cb = (t) => t === "open";
      return task.tags.filter(cb).length > 0;
    }
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["canMove"]!.effects).toEqual([]);
});

test("helper pure equality over unknown-arg is accepted", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function canMove(me, task, now) {
      function isOpen(t) { return t === "open"; }
      return task.tags.filter(isOpen).length > 0;
    }
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["canMove"]!.effects).toEqual([]);
});

test("a prior known pure call does not prevent safe future callback analysis", async () => {
  const root = await nf(`
    const run = (unknown) => {
      const isOpen = (value) => value === "open";
      isOpen("closed");
      unknown(isOpen);
    };
  `);
  const mod = analyzeModule(root, {});
  expect(mod.functions["run"]!.effects).toEqual([]);
});

test("a prior known plain call cannot erase unknown future callback arguments", async () => {
  const root = await nf(`
    const run = (unknown) => {
      const read = (value = mark) => value();
      read(null);
      unknown(read);
    };
  `);
  expect(signatures(analyzeModule(root, MARK)).run).toEqual(["calls foreign:pkg#mark (envelope)"]);
});

test("unknown-arg member authority extraction refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => t.secret;
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg index authority extraction refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => t[0];
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg direct invocation refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => t();
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg passed to opaque callee refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => sink(t);
    const run = () => cb;
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "returned",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg returned/escaped from callback refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => t;
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg alias then member refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => { const x = t; return x.secret; };
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg through helper member refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const root = await nf(`
    function use(x) { return x.secret; }
    const cb = (t) => use(t);
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown-arg through struct field member refuses KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // A callback the entry returns escapes to authored callers, which may pass authority.
  const root = await nf(`
    const cb = (t) => { const o = { v: t }; return o.v.secret; };
    const run = () => cb;
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "returned", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown iterable elements retain callback-argument authority", async () => {
  const root = await nf(`
    const cb = (items) => {
      for (const item of items) item.secret;
    };
    const run = () => cb;
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "unknown-iterable",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/unknown (future )?callback argument/i),
    }),
  );
});

test("unknown iterable authority survives an alias", async () => {
  const root = await nf(`
    const cb = (items) => {
      const alias = items;
      for (const item of alias) item.secret;
    };
    const run = () => cb;
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "unknown-iterable-alias",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("unknown iterable authority survives a helper", async () => {
  const root = await nf(`
    const use = (value) => value.secret;
    const cb = (items) => {
      for (const item of items) use(item);
    };
    const run = () => cb;
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "unknown-iterable-helper",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("unknown iterable authority survives a mixed alternative", async () => {
  const root = await nf(`
    const cb = (items, chooseUnknown) => {
      const mixed = chooseUnknown ? items : ["safe"];
      for (const item of mixed) item.secret;
    };
    const run = () => cb;
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "unknown-iterable-alt",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("pure equality over an unknown iterable element remains admissible", async () => {
  const root = await nf(`
    const cb = (items) => {
      for (const item of items) item === "safe";
    };
    const run = () => sink(cb);
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "unknown-iterable-pure",
    bindings: { sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)"]);
});

test("an unresolved iterable remains unresolved through the loop binding", async () => {
  const root = await nf(`
    const run = () => {
      for (const value of freeName) value();
    };
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "free-iter", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_AMBIENT_AUTHORITY_FORBIDDEN",
      message: expect.stringMatching(/freeName|ambient|free call/i),
    }),
  );
});

test("a capability value cannot be treated as a plain iterable", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const run = () => {
      for (const value of ctx) value;
    };
  `);
  expect(() => analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/iterable/i),
    }),
  );
});

test("a bound-effect value cannot be treated as a plain iterable", async () => {
  const root = await nf(`
    const run = () => {
      for (const value of getFlag) value();
    };
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "bound-iter",
      bindings: { getFlag: { kind: "reads", subject: "node:flag" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/iterable/i),
    }),
  );
});

test("a callable value cannot be treated as a plain iterable", async () => {
  const root = await nf(`
    const helper = () => true;
    const run = () => {
      for (const value of helper) value();
    };
    run
  `);
  expect(() => analyzeCallableModule(root, { name: "fn-iter", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(/iterable/i),
    }),
  );
});

test("unknown callback arguments cannot be laundered through a module let", async () => {
  const root = await nf(`
    let saved = 0;
    const set = (value) => { saved = value; };
    const use = () => saved.secret;
    const cb = (value) => { set(value); use(); };
    const run = () => cb;
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({ set: ["writes module:saved (exact)"] });
});

test("nested unknown callback arguments cannot be laundered through a module let", async () => {
  const root = await nf(`
    let saved = 0;
    const set = (value) => {
      const alias = value;
      saved = { payload: alias };
    };
    const cb = (value) => set(value);
    const run = (opaque) => opaque(cb);
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({
    set: ["writes module:saved (exact)"],
    cb: ["writes module:saved (exact)"],
    run: ["writes module:saved (exact)"],
  });
});

test("a callable cannot be laundered through a module let before opaque instantiation", async () => {
  const root = await nf(`
    let saved = 0;
    const helper = (value) => value.secret;
    const set = () => { saved = helper; };
    const run = (opaque) => { set(); opaque(saved); };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({
    helper: [],
    set: ["writes module:saved (exact)"],
  });
});

test("a callable cannot be laundered through a module-let initializer", async () => {
  const root = await nf(`
    const helper = (value) => value.secret;
    let saved = helper;
    const run = (opaque) => opaque(saved);
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({ helper: [] });
});

test("a top-level callable alias cannot be laundered through a module let", async () => {
  const root = await nf(`
    let saved = 0;
    const helper = (value) => value.secret;
    const alias = helper;
    const set = () => { saved = alias; };
    const run = (opaque) => { set(); opaque(saved); };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({
    helper: [],
    set: ["writes module:saved (exact)"],
  });
});

test("a prebuilt top-level callable container cannot be laundered through a module let", async () => {
  const root = await nf(`
    let saved = 0;
    const helper = (value) => value.secret;
    const box = { helper };
    const set = () => { saved = box; };
    const run = (opaque) => { set(); opaque(saved); };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({
    helper: [],
    set: ["writes module:saved (exact)"],
  });
});

test("a function literal written in a module-level object literal keeps its edges", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const label = "box";
    const box = { label, size: 2, helper: () => ctx.storage.grantUpload("1"), nested: { inner: function () { return ctx.storage.grantUpload("2"); } } };
    const run = () => box.helper(ctx);
    const deep = () => box.nested.inner();
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(mod.functions["deep"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test.each([
  ["a field a call made", 'const box = { helper: make(() => ctx.storage.grantUpload("1")) };'],
  [
    "a literal another field of which a call made",
    'const box = { helper: () => ctx.storage.grantUpload("1"), other: make(() => 1) };',
  ],
  [
    "a field a later spread may replace",
    'const other = { helper: make(() => 1) };\nconst box = { helper: () => ctx.storage.grantUpload("1"), ...other };',
  ],
])(
  "an isolated preflight cannot publish a fork-local callable in %s",
  async (_label, declaration) => {
    const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function make(f) { return () => f(); }
    ${declaration}
    const run = () => box.helper(ctx);
  `);
    expect(() => analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining("unsupported fork-local callable"),
      }),
    );
  },
);

test("isolated preflight retains production-registered helper containers", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const helper = () => ctx.storage.grantUpload("1");
    const box = { helper };
    const run = () => box.helper(ctx);
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("a pure callable module-cell probe does not fabricate public call edges", async () => {
  const root = await nf(`
    let saved = 0;
    const pure = () => 0;
    const set = () => { saved = pure; };
    const run = () => set();
  `);
  const mod = analyzeModule(root, {});
  expect(mod.callEdges).not.toContainEqual(["set", "pure"]);
});

test("a pure callable module-cell probe does not mutate the live walk store", async () => {
  const root = await nf(`
    let saved = 0;
    const set = () => {
      let x = 0;
      const pure = (value) => { x = value; };
      saved = pure;
      return x.secret;
    };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("a discarded module-cell callable is re-probed after captured-state growth", async () => {
  const root = await nf(`
    let saved = 0;
    const run = (opaque) => {
      let x = 0;
      const stored = () => x.secret;
      saved = stored;
      const set = (value) => { x = value; };
      opaque(set);
    };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({ run: ["writes module:saved (exact)"] });
});

test("mutually exclusive escape paths do not share retained callback state", async () => {
  const root = await nf(`
    const run = (opaque, chooseReader) => {
      let x = 0;
      if (chooseReader) {
        const reader = () => x.secret;
        opaque(reader);
      } else {
        const set = (value) => { x = value; };
        opaque(set);
      }
    };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("a later common capture mutation preserves escape-path correlation", async () => {
  const root = await nf(`
    const run = (opaque, chooseReader) => {
      let x = 0;
      let y = 0;
      const marker = () => 0;
      if (chooseReader) {
        const reader = () => { y === y; return x.secret; };
        opaque(reader);
      } else {
        const set = (value) => { x = value; };
        opaque(set);
      }
      y = marker;
    };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("a common-suffix escape does not erase earlier branch capture correlation", async () => {
  const root = await nf(`
    const run = (opaque, chooseReader) => {
      let x = 0;
      let y = 0;
      const marker = () => 0;
      if (chooseReader) {
        const reader = () => { y === y; return x.secret; };
        opaque(reader);
      } else {
        const set = (value) => { x = value; };
        opaque(set);
      }
      const noop = () => true;
      opaque(noop);
      y = marker;
    };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("a common-suffix callback retains a factless authority branch", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const run = (opaque, chooseAuthority) => {
      let x = 0;
      if (chooseAuthority) {
        x = ctx;
      } else {
        const nuisance = () => 0;
        opaque(nuisance);
      }
      const cb = () => x.secret;
      opaque(cb);
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "reads secret.* (envelope)",
    "writes secret.* (envelope)",
  ]);
});

test("a public returned callback retains a factless authority branch", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const run = (opaque, chooseAuthority) => {
      let x = 0;
      if (chooseAuthority) {
        x = ctx;
      } else {
        const nuisance = () => 0;
        opaque(nuisance);
      }
      return () => x.secret;
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "reads secret.* (envelope)",
    "writes secret.* (envelope)",
  ]);
});

test("a known-call returned callback retains a factless authority branch", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const make = (opaque, chooseAuthority) => {
      let x = 0;
      if (chooseAuthority) {
        x = ctx;
      } else {
        const nuisance = () => 0;
        opaque(nuisance);
      }
      return () => x.secret;
    };
    const run = (opaque, chooseAuthority) => {
      const cb = make(opaque, chooseAuthority);
      opaque(cb);
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "reads secret.* (envelope)",
    "writes secret.* (envelope)",
  ]);
});

test("discard re-probes use the obligation's correlated branch store", async () => {
  const root = await nf(`
    let saved = 0;
    const run = (opaque, chooseStored) => {
      let x = 0;
      let y = 0;
      const marker = () => 0;
      if (chooseStored) {
        const stored = () => { y === y; return x.secret; };
        saved = stored;
      } else {
        const set = (value) => { x = value; };
        opaque(set);
      }
      y = marker;
    };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("escape reclosure refreshes newly reachable capture locations", async () => {
  // Opaque code may call `set` with no argument; only the reclosed `stored` reaches `get`.
  const root = await nf(`
    const run = (opaque) => {
      const make = () => {
        let hidden = () => 0;
        const get = () => hidden();
        const set = (value = mark) => { hidden = value; };
        opaque(set);
        return get;
      };
      let local = () => 0;
      const stored = () => local();
      opaque(stored);
      local = make();
    };
  `);
  expect(signatures(analyzeModule(root, MARK)).run).toEqual(["calls foreign:pkg#mark (envelope)"]);
});

test("discard re-probes refresh newly reachable capture locations", async () => {
  const root = await nf(`
    let saved = 0;
    const run = (opaque) => {
      const make = () => {
        let hidden = 0;
        const get = () => hidden.secret;
        const set = (value) => { hidden = value; };
        opaque(set);
        return get;
      };
      let local = () => 0;
      const stored = () => local();
      saved = stored;
      local = make();
    };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(signatures(analyzeModule(root, {}))).toEqual({ run: ["writes module:saved (exact)"] });
});

test("public return escape retains correlated discard obligations", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    let saved = 0;
    const run = () => {
      let x = 0;
      const stored = () => x.secret;
      const set = () => { x = ctx; };
      saved = stored;
      return set;
    };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(
    signatures(analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })),
  ).toEqual({ run: ["writes module:saved (exact)"] });
});

test("a discard probe cannot publish effects through the live local store", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    let saved = 0;
    const stash = () => {
      let local = () => 1;
      const stored = () => { local = () => ctx.storage.grantUpload("1"); };
      saved = stored;
      local();
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["stash"]!.effects.map(renderEffect)).toEqual([
    "writes module:saved (exact)",
  ]);
});

test("returning an opaque caller's unknown argument remains a pure discard", async () => {
  const root = await nf(`
    let saved = 0;
    const identity = (value) => value;
    const stash = () => { saved = identity; };
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("summary-transported escapes retain their original public call-edge provenance", async () => {
  const root = await nf(`
    const cb = () => true;
    const leak = (opaque) => opaque(cb);
    const run = (opaque) => leak(opaque);
  `);
  const mod = analyzeModule(root, {});
  expect(mod.callEdges).toContainEqual(["leak", "cb"]);
  expect(mod.callEdges).toContainEqual(["run", "leak"]);
  expect(mod.callEdges).not.toContainEqual(["run", "cb"]);
});

test("caller and known-callee escapes compose on the same path", async () => {
  const root = await nf(`
    const leak = (cb) => sink(cb);
    const run = () => {
      let g = getFlag;
      const first = () => g();
      const second = () => { g = setFlag; };
      sink(first);
      leak(second);
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "sequential-summary-escapes",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads node:flag (exact)",
    "writes node:flag (exact)",
  ]);
});

test("caller and callee escape sessions compose in both feedback directions", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const leak = (opaque, cb) => opaque(cb);
    const run = (opaque) => {
      let g = () => 0;
      let x = 0;
      const setter = () => { x = ctx; };
      const first = () => g();
      const second = () => { g = setter; return x.secret; };
      opaque(first);
      leak(opaque, second);
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "reads secret.* (envelope)",
    "writes secret.* (envelope)",
  ]);
});

test("capability authority cannot be laundered through an unmodeled module let", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    let saved = 0;
    const set = () => { saved = ctx; };
    const run = () => {
      set(ctx);
      saved.storage.grantUpload("1");
    };
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(
    signatures(analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })),
  ).toEqual({ set: ["writes module:saved (exact)"] });
});

test("local private names and edges are absent from public ModuleEffects", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const run = () => {
      const helper = () => ctx.storage.metadata("1");
      return helper();
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(Object.keys(mod.functions).sort()).toEqual(["run"]);
  expect(mod.callEdges.every(([a, b]) => !a.includes("#local") && !b.includes("#local"))).toBe(
    true,
  );
  expect(mod.functions["run"]!.effects.map(renderEffect).some((e) => e.includes("storage"))).toBe(
    true,
  );
});

test("known helper return of bound-effect is invoked by caller", async () => {
  const root = await nf(`
    const pick = () => setFlag;
    const run = () => { const f = pick(); f(); };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "ret-bound", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("unused returned function is not fabricated as execution", async () => {
  const root = await nf(`
    const make = () => setFlag;
    const run = () => { make(); };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "ret-unused", bindings: RW });
  expect(sig.effects).toEqual([]);
});

test("module FuncDecl before later alias is legal live capture", async () => {
  const root = await nf("function run() { return alias(); } const alias = setFlag; run");
  const sig = analyzeCallableModule(root, { name: "func-before-alias", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("illegal eager TDZ read of later const rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // body of run reads later — legal when invoked after init; top-level eager is different.
  // Eager top-level TDZ: reading before init at module eval time.
  const eager = await nf("const a = b; const b = setFlag; a");
  expect(() => analyzeCallableModule(eager, { name: "tdz-eager", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("illegal eager TDZ call of later const rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const eager = await nf("const a = b(); const b = setFlag; a");
  expect(() => analyzeCallableModule(eager, { name: "tdz-call", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("top-level let read/write in callable mode is retained", async () => {
  const root = await nf("let hits = 0; hits = hits + 1; const run = () => hits; run");
  const sig = analyzeCallableModule(root, { name: "toplevel-let", bindings: {} });
  expect(rendered(sig).some((e) => e.includes("module:hits"))).toBe(true);
});

test("supported top-level effect statement is retained in callable mode", async () => {
  const root = await nf("setFlag(); const run = () => true; run");
  const sig = analyzeCallableModule(root, { name: "toplevel-effect", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("own constructor/__proto__ bindings remain own-key safe under seam", async () => {
  const bindings: Record<string, { kind: "calls"; subject: string }> = Object.create(null);
  bindings["__proto__"] = { kind: "calls", subject: "grant:proto" };
  bindings["constructor"] = { kind: "calls", subject: "grant:ctor" };
  const root = await nf("() => { constructor(); }");
  const sig = analyzeCallableModule(root, { name: "own-keys", bindings });
  expect(rendered(sig)).toEqual(["calls grant:ctor (exact)"]);
});

test("throw path is deterministic and does not poison subsequent analysis", async () => {
  const bad = await nf("() => freeAuth()");
  const good = await nf("() => getFlag()");
  for (let i = 0; i < 3; i++) {
    expect(() => analyzeCallableModule(bad, { name: "bad", bindings: {} })).toThrow(
      expect.objectContaining({ code: "KST_AMBIENT_AUTHORITY_FORBIDDEN" }),
    );
  }
  const sig = analyzeCallableModule(good, {
    name: "good",
    bindings: { getFlag: RW.getFlag },
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("resource-limit refusal is constructible (ENV_JOIN_BOUND / structured KST_UNSUPPORTED_SOURCE_FORM)", async () => {
  const { ENV_JOIN_BOUND } = await import("../src/analyze");
  expect(ENV_JOIN_BOUND).toBeGreaterThan(0);
  // Deep mutual rebinding through a loop with growing alt sets should either
  // converge or refuse KST_UNSUPPORTED_SOURCE_FORM — never stack overflow or widen to silent plain.
  const root = await nf(`
    const run = (c) => {
      let a = getFlag;
      let b = setFlag;
      while (c) {
        const t = a;
        a = () => { t(); b(); };
        b = a;
      }
      a();
    };
    run
  `);
  let result: "ok" | "reject" = "ok";
  try {
    analyzeCallableModule(root, { name: "resource", bindings: RW });
  } catch (e) {
    expect(e).toBeInstanceOf(EffectsRejectError);
    expect((e as EffectsRejectError).code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
    result = "reject";
  }
  // Either converges with both authorities or refuses — never empty false-admit.
  if (result === "ok") {
    const sig = analyzeCallableModule(root, { name: "resource", bindings: RW });
    expect(rendered(sig).length).toBeGreaterThan(0);
  }
});

// ---------------------------------------------------------------------------
// Post-state, residual, completion lanes
// ---------------------------------------------------------------------------

test("opaque callback may-call: read + write both survive (not strong-write only)", async () => {
  const root = await nf(
    "const run=(unknown)=>{ let f=getFlag; const cb=()=>{f=setFlag}; unknown(cb); f() }; run",
  );
  const sig = analyzeCallableModule(root, { name: "opaque-may", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("opaque callback may be invoked repeatedly until its state effects stabilize", async () => {
  const root = await nf(`
    const run = (unknown) => {
      let g = getFlag;
      let next = setFlag;
      const cb = () => {
        const captured = g;
        g = next;
        next = setFlag;
        captured();
      };
      unknown(cb);
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "opaque-repeat", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("declared bound-effect callees conservatively invoke escaped callback authority", async () => {
  const root = await nf("const run=()=>sink(()=>setFlag()); run");
  const sig = analyzeCallableModule(root, {
    name: "bound-callback",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("plain final-entry payload does not exempt an opaque self escape", async () => {
  // The entry's payload is present; the opaque holder may call `run` without one.
  const root = await nf(`
    const run = (payload = setFlag) => {
      sink(run);
      payload();
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "self-escape",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  // The default runs at envelope tier (Bind never joins it as an exact write).
  expect(rendered(sig)).toContain("writes node:flag (envelope)");
});

test("escaped callback arguments share one arbitrary-order state fixpoint", async () => {
  const root = await nf(`
    const run = () => {
      let g = getFlag;
      let next = setFlag;
      const first = () => g();
      const second = () => { g = next; };
      sink(first, second);
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "bound-callback-order",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads node:flag (exact)",
    "writes node:flag (exact)",
  ]);
});

test("callbacks retained by separate opaque calls share one state fixpoint", async () => {
  const root = await nf(`
    const run = () => {
      let g = getFlag;
      let next = setFlag;
      const first = () => g();
      const second = () => { g = next; };
      sink(first);
      sink(second);
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "separate-opaque-order",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads node:flag (exact)",
    "writes node:flag (exact)",
  ]);
});

test("retained callbacks do not duplicate a factless alternative at every opaque call", async () => {
  const callbackCalls = Array.from(
    { length: 10 },
    (_, index) => `sink(() => { getFlag(); return ${index}; });`,
  ).join("\n");
  const root = await nf(`
    const run = () => {
      ${callbackCalls}
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "retained-no-factless-power-set",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "reads node:flag (exact)"]);
});

test("reentrant callback siblings schedule through one outer fixpoint", async () => {
  const callbackCalls = Array.from(
    { length: 6 },
    (_, index) => `const cb${index} = () => sink(); sink(cb${index});`,
  ).join("\n");
  const root = await nf(`
    const run = () => {
      ${callbackCalls}
    };
    run
  `);
  const { signature: sig, work } = analyzeCallableEntryWithWorkForTest(root, {
    name: "reentrant-sibling-worklist",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(work.sessionApplications).toBeLessThanOrEqual(64);
  expect(work.summaryIterations).toBeLessThanOrEqual(16);
  expect(work.summaryKeys).toBeLessThanOrEqual(32);
  expect(rendered(sig)).toEqual(["calls sink (exact)"]);
});

test("an escaped callback's nested opaque escape is closed by the outer consumer", async () => {
  const root = await nf(`
    const run = () => {
      sink(() => sink(() => setFlag()));
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "nested-escape-deferred-prefix",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("route-retained component does not export a pre-declarator local TDZ checkpoint", async () => {
  const root = await nf(`
    import { createLoadingBoundary, createMemo } from "solid-js";
    import { defineRoutes } from "@solidjs/router";
    export function App() {
      const rows = createMemo(() => 0);
      const visible = createLoadingBoundary(
        () => JSON.stringify(rows()),
        () => "loading",
      );
      return <main>{visible()}</main>;
    }
    export const routes = defineRoutes([{ path: "/", component: App }]);
  `);
  expect(() =>
    analyzeModule(root, {
      foreignImports: [
        {
          local: "createLoadingBoundary",
          specifier: "solid-js",
          imported: "createLoadingBoundary",
        },
        { local: "createMemo", specifier: "solid-js", imported: "createMemo" },
        {
          local: "defineRoutes",
          specifier: "@solidjs/router",
          imported: "defineRoutes",
        },
      ],
      grants: [],
    }),
  ).not.toThrow();
});

test("opaque invocation before a callback capture initializes still rejects", async () => {
  const root = await nf(`
    const run = () => {
      sink(() => later());
      const later = () => 0;
    };
    run
  `);
  expect(() =>
    analyzeCallableModule(root, {
      name: "callback-before-capture-init",
      bindings: { sink: { kind: "calls", subject: "sink" } },
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("temporal dead zone read of 'later'"),
    }),
  );
});

test("route-retained callback observes a later local-cell authority write", async () => {
  const root = await nf(`
    import { defineRoutes } from "@solidjs/router";
    import { run, sink } from "pkg";
    export function App() {
      let current = () => 0;
      sink(() => current());
      current = () => run();
      return <main />;
    }
    export const routes = defineRoutes([{ path: "/", component: App }]);
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      {
        local: "defineRoutes",
        specifier: "@solidjs/router",
        imported: "defineRoutes",
      },
      { local: "run", specifier: "pkg", imported: "run" },
      { local: "sink", specifier: "pkg", imported: "sink" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:pkg#sink (envelope)",
  ]);
});

test("a retained callback is reclosed after later caller-state growth", async () => {
  const root = await nf(`
    const run = () => {
      let g = getFlag;
      const cb = () => g();
      sink(cb);
      g = setFlag;
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "post-escape-growth",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads node:flag (exact)",
    "writes node:flag (exact)",
  ]);
});

test("a callback escaped through a helper is reclosed after caller-state growth", async () => {
  const root = await nf(`
    const run = () => {
      let g = getFlag;
      const cb = () => g();
      const leak = () => sink(cb);
      leak();
      g = setFlag;
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "nested-post-escape-growth",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads node:flag (exact)",
    "writes node:flag (exact)",
  ]);
});

test("a retained caller callback observes transient known-callee state", async () => {
  const root = await nf(`
    const run = () => {
      let g = () => 0;
      const retained = () => g();
      sink(retained);
      const helper = () => {
        g = () => setFlag();
        sink();
        g = () => 0;
      };
      helper();
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "callee-transient-caller-session",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("a known callee continuation observes retained-caller callback post-state", async () => {
  const root = await nf(`
    const run = () => {
      let apply = () => 0;
      let invoke = () => 0;
      const retained = () => apply();
      sink(retained);
      const helper = () => {
        apply = () => { invoke = setFlag; };
        sink();
        invoke();
        apply = () => 0;
      };
      helper();
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "callee-continuation-after-caller-reentry",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("co-retained callbacks observe transient state during escape reclosure", async () => {
  const root = await nf(`
    const run = () => {
      let g = () => 0;
      const b = () => g();
      const helper = () => {
        g = () => setFlag();
        sink();
        g = () => 0;
      };
      const a = () => helper();
      sink(a);
      sink(b);
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "escape-transient-co-retained-session",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("self-reentrant retained callback observes its own transient state", async () => {
  // Adversarial: recursive opaque reentry must see the mid-body setter.
  // A retained `a` does g(); g=()=>setFlag(); sink(); g=()=>0 — the sink may
  // re-invoke `a`, whose leading g() must contribute the write. Physically
  // dropping the current fact from the operational session would miss this.
  const root = await nf(`
    const run = () => {
      let g = () => 0;
      const a = () => {
        g();
        g = () => setFlag();
        sink();
        g = () => 0;
      };
      sink(a);
    };
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "escape-self-reentrant-transient",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual(["calls sink (exact)", "writes node:flag (exact)"]);
});

test("a callback escaped during module evaluation is reclosed after a later module statement", async () => {
  const root = await nf(`
    let g = getFlag;
    const cb = () => g();
    sink(cb);
    g = setFlag;
    () => true
  `);
  const sig = analyzeCallableModule(root, {
    name: "module-post-escape-growth",
    bindings: { ...RW, sink: { kind: "calls", subject: "sink" } },
  });
  expect(rendered(sig)).toEqual([
    "calls sink (exact)",
    "reads module:g (exact)",
    "reads node:flag (exact)",
    "writes module:g (exact)",
    "writes node:flag (exact)",
  ]);
});

test("known helper definitely invokes callback: strong-update of captured alias", async () => {
  const root = await nf(
    "const once=(f)=>f(); const run=()=>{ let f=getFlag; const cb=()=>{f=setFlag}; once(cb); f() }; run",
  );
  const sig = analyzeCallableModule(root, { name: "strong-cb", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("factory-returned closure over parameter retains authority", async () => {
  const root = await nf("const make=(f)=>()=>f(); const run=()=>make(setFlag)(); run");
  const sig = analyzeCallableModule(root, { name: "ret-param", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("factory-returned closure over parameter retains read authority", async () => {
  const root = await nf("const make=(f)=>()=>f(); const run=()=>make(getFlag)(); run");
  const sig = analyzeCallableModule(root, { name: "ret-param-r", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("factory-returned closure over local retains authority", async () => {
  const root = await nf(
    "const make=()=>{let f=getFlag; return ()=>f()}; const run=()=>make()(); run",
  );
  const sig = analyzeCallableModule(root, { name: "ret-local", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("two returned closures share one local cell: call-before/set/call-after", async () => {
  const root = await nf(`
    const make = () => {
      let f = getFlag;
      return { r: () => f(), w: () => { f = setFlag; } };
    };
    const run = () => {
      const o = make();
      o.r();
      o.w();
      o.r();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "shared-cell", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("separate factory call sites receive distinct activation cells", async () => {
  const root = await nf(`
    const make = () => {
      let f = getFlag;
      return { set: () => { f = setFlag; }, call: () => f() };
    };
    const run = () => {
      const a = make();
      const b = make();
      a.set();
      a.call();
      b.call();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "factory-activations", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("bounded factory allocation sites weak-update when activations can coexist", async () => {
  const root = await nf(`
    let previous = null;
    let current = null;
    const make = () => {
      let f = getFlag;
      return { set: () => { f = setFlag; }, call: () => f() };
    };
    const run = () => {
      previous = current;
      current = make();
      if (previous) {
        current.set();
        previous.call();
      }
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "factory-weak-region", bindings: RW });
  expect(rendered(sig)).toContain("reads node:flag (exact)");
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("bounded wrapper call strings do not strong-kill peer factory regions", async () => {
  const root = await nf(`
    const make = () => {
      let f = setFlag;
      return { use: () => f(), kill: () => { f = () => true; } };
    };
    const w1 = () => make();
    const w2 = () => w1();
    const w3 = () => w2();
    const run = () => {
      const a = w3();
      const b = w3();
      a.kill();
      b.use();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "factory-wrapper-region", bindings: RW });
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("known helper with closure-arg capturing local propagates post-state to caller", async () => {
  const root = await nf(`
    const once = (f) => f();
    const run = () => {
      let f = getFlag;
      once(() => { f = setFlag; });
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "arg-reach", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("fn⊕plain call retains every post path (unchanged arm + known apply)", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = getFlag;
      const g = () => { f = setFlag; };
      (c ? g : 0)();
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-plain", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("fn⊕fn captured-state updates start from one state and retain every post path", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = getFlag;
      const w = () => { f = setFlag; };
      const r = () => { f = getFlag; };
      (c ? w : r)();
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "fn-fn", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("computed-only property callable retains residual authority", async () => {
  const root = await nf("const run=(k,k2)=>{const o={[k]:setFlag}; o[k2]()}; run");
  const sig = analyzeCallableModule(root, { name: "computed-only", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("mixed known/computed property: exact and dynamic selection retain authority", async () => {
  const root = await nf("const run=(k)=>{const o={w:getFlag,[k]:setFlag}; o.w(); o[k]()}; run");
  const sig = analyzeCallableModule(root, { name: "mixed-prop", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("local object mutation raises KST_UNSUPPORTED_SOURCE_FORM (no silent observe-and-drop)", async () => {
  const root = await nf("const run=()=>{const o={}; o.w=setFlag; o.w()}; run");
  expect(() => analyzeCallableModule(root, { name: "obj-mut", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("local array mutation raises KST_UNSUPPORTED_SOURCE_FORM (no silent observe-and-drop)", async () => {
  const root = await nf("const run=()=>{const a=[]; a[0]=setFlag; a[0]()}; run");
  expect(() => analyzeCallableModule(root, { name: "arr-mut", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("local array push raises KST_UNSUPPORTED_SOURCE_FORM (no silent observe-and-drop)", async () => {
  const root = await nf("const run=()=>{const a=[]; a.push(setFlag); a[0]()}; run");
  expect(() => analyzeCallableModule(root, { name: "arr-push", bindings: RW })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );
});

const LINKED_FLAG = {
  foreignImports: [
    { local: "getFlag", specifier: "pkg", imported: "getFlag" },
    { local: "setFlag", specifier: "pkg", imported: "setFlag" },
  ],
  grants: [] as const,
};

function asServerFuncs(root: Awaited<ReturnType<typeof nf>>) {
  return {
    ...root,
    children: root.children.map((node) =>
      node.kind === "FuncDecl" ? { ...node, atoms: [node.atoms[0]!, "server"] } : node,
    ),
  };
}

function linkedDriveFacts(root: Awaited<ReturnType<typeof nf>>) {
  return analyzeLinkedModuleFacts(asServerFuncs(root), {
    modulePath: "src/drive.ts",
    linkedImports: [],
    ...LINKED_FLAG,
  });
}

const LOCAL_CONTAINER_REFUSAL = expect.objectContaining({
  code: "KST_UNSUPPORTED_SOURCE_FORM",
  message: expect.stringContaining("local container member assignment"),
});

test("linked server callable push of authority-bearing values returns the array", async () => {
  const root = asServerFuncs(
    await nf(`
    import { setFlag } from "pkg";
    export function drive() {
      const effects = [];
      effects.push(setFlag);
      return effects;
    }
  `),
  );
  expect(analyzeModule(root, LINKED_FLAG).functions.drive!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
  ]);
  expect(
    analyzeLinkedModuleFacts(root, {
      modulePath: "src/drive.ts",
      linkedImports: [],
      ...LINKED_FLAG,
    }).directFunctions.drive!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#setFlag (envelope)"]);
});

test("linked local-array aliases append in sequence and share identity", async () => {
  const root = await nf(`
    import { getFlag, setFlag } from "pkg";
    export function drive() {
      const next = [];
      const alias = next;
      alias.push(setFlag);
      next.push(getFlag);
      next[0]();
      alias[1]();
    }
  `);
  expect(linkedDriveFacts(root).directFunctions.drive!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#getFlag (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
  ]);
});

test("linked callback branches append in either order and join to the same authority", async () => {
  const root = await nf(`
    import { getFlag, setFlag } from "pkg";
    export function drive(flag) {
      const next = [];
      function first() { next.push(setFlag); }
      function second() { next.push(getFlag); }
      if (flag) { first(); second(); } else { second(); first(); }
      next[0]();
    }
  `);
  expect(linkedDriveFacts(root).directFunctions.drive!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#getFlag (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
  ]);
});

test("unknown receivers, non-array push names, and other mutators keep current dispatch", async () => {
  const unknown = await nf("const run=(receiver)=>{receiver.push(setFlag)}; run");
  expect(rendered(analyzeCallableModule(unknown, { name: "unknown-push", bindings: RW }))).toEqual([
    "writes node:flag (exact)",
  ]);

  const named = await nf(
    "const run=()=>{const receiver={push:(value)=>value()}; receiver.push(setFlag)}; run",
  );
  expect(rendered(analyzeCallableModule(named, { name: "named-push", bindings: RW }))).toEqual([
    "writes node:flag (exact)",
  ]);

  const pop = await nf("const run=()=>{const a=[]; a.pop()}; run");
  expect(analyzeCallableModule(pop, { name: "arr-pop", bindings: RW }).effects).toEqual([]);

  const unshift = await nf("const run=()=>{const a=[]; a.unshift(setFlag)}; run");
  expect(rendered(analyzeCallableModule(unshift, { name: "arr-unshift", bindings: RW }))).toEqual([
    "writes node:flag (exact)",
  ]);

  const linkedUnknown = await nf(`
    import { setFlag } from "pkg";
    export function drive(receiver) { receiver.push(setFlag); }
  `);
  expect(linkedDriveFacts(linkedUnknown).directFunctions.drive!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
  ]);

  const linkedNamed = await nf(`
    import { setFlag } from "pkg";
    export function drive() {
      const receiver = { push: (value) => value() };
      receiver.push(setFlag);
    }
  `);
  expect(linkedDriveFacts(linkedNamed).directFunctions.drive!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
  ]);

  const linkedMutators = await nf(`
    import { setFlag } from "pkg";
    export function drive() {
      const a = [];
      a.pop();
      a.unshift(setFlag);
    }
  `);
  expect(linkedDriveFacts(linkedMutators).directFunctions.drive!.effects.map(renderEffect)).toEqual(
    ["calls foreign:pkg#setFlag (envelope)"],
  );
});

test("generic local push, unidentified array push, and unsupported member writes still refuse", async () => {
  const genericPush = await nf("const run=()=>{const a=[]; a.push(setFlag); a[0]()}; run");
  expect(() => analyzeCallableModule(genericPush, { name: "arr-push", bindings: RW })).toThrow(
    LOCAL_CONTAINER_REFUSAL,
  );

  const genericServerPush = asServerFuncs(
    await nf(`
    export function drive() { const a = []; a.push(setFlag); a[0](); }
    drive
  `),
  );
  expect(() =>
    analyzeCallableModule(genericServerPush, { name: "arr-push", bindings: RW }),
  ).toThrow(LOCAL_CONTAINER_REFUSAL);

  const restPush = await nf("const run=(...rows)=>{rows.push(setFlag)}; run");
  expect(() => analyzeCallableModule(restPush, { name: "rest-push", bindings: RW })).toThrow(
    LOCAL_CONTAINER_REFUSAL,
  );

  const linkedRest = await nf(`
    import { setFlag } from "pkg";
    export function drive(...rows) { rows.push(setFlag); }
  `);
  expect(() => linkedDriveFacts(linkedRest)).toThrow(LOCAL_CONTAINER_REFUSAL);

  const memberWrite = await nf("const run=()=>{const a=[]; a[0]=setFlag; a[0]()}; run");
  expect(() => analyzeCallableModule(memberWrite, { name: "arr-mut", bindings: RW })).toThrow(
    LOCAL_CONTAINER_REFUSAL,
  );

  const injectedPush = await nf(`
    const observed = effect(() => {
      const next = [];
      next.push({ id: "a" });
      return next.length;
    });
  `);
  expect(() => analyzeModule(injectedPush)).toThrow(LOCAL_CONTAINER_REFUSAL);
});

test("linked native array writes preserve alias authority without invoking the stored callback", async () => {
  for (const invoke of [false, true]) {
    const root = await nf(`
      import { setFlag } from "pkg";
      export function drive() {
        const a = [];
        const alias = a;
        a[0] = setFlag;
        ${invoke ? "alias[0]();" : ""}
      }
    `);
    expect(linkedDriveFacts(root).directFunctions.drive!.effects.map(renderEffect)).toEqual(
      invoke ? ["calls foreign:pkg#setFlag (envelope)"] : [],
    );
  }
});

test("possible local-container mutation beside a capability arm keeps both authorities", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const writer = () => ctx.storage.grantUpload("v");
    const run = (c) => {
      const o = c ? {} : ctx;
      o.w = writer;
      o.w(ctx);
    };
  `);
  expect(
    analyzeModule(root, {
      capabilityImports: [{ local: "ctx", path: [] }],
    }).functions.run!.effects.map(renderEffect),
  ).toEqual([
    "calls storage.grantUpload (exact)",
    "calls w (exact)",
    "reads ctx.* (envelope)",
    "writes ctx.* (envelope)",
  ]);
});

test("local function-object mutation rejects instead of losing assigned authority", async () => {
  const root = await nf("const f=()=>{}; const run=()=>{f.x=setFlag; f.x()}; run");
  expect(() => analyzeCallableModule(root, { name: "fn-prop-mut", bindings: RW })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("member assignment"),
    }),
  );
});

test("bound function-object mutation rejects instead of aliasing the base effect", async () => {
  const root = await nf("const run=()=>{getFlag.x=setFlag; getFlag.x()}; run");
  expect(() => analyzeCallableModule(root, { name: "bound-prop-mut", bindings: RW })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("member assignment"),
    }),
  );
});

test("for-of array element authority is retained", async () => {
  const root = await nf("const run=()=>{for(const f of [setFlag]) f()}; run");
  const sig = analyzeCallableModule(root, { name: "forof-el", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("for-of [getFlag,setFlag] invokes both may-elements", async () => {
  const root = await nf("const run=()=>{for(const f of [getFlag,setFlag]) f()}; run");
  const sig = analyzeCallableModule(root, { name: "forof-both", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("for-of empty/unknown iterable keeps zero path (no fabricated call)", async () => {
  const root = await nf("const run=(xs)=>{for(const f of xs) f(); getFlag()}; run");
  const sig = analyzeCallableModule(root, { name: "forof-zero", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("for-of exit includes state after a normal iteration", async () => {
  const root = await nf(`
    const run = () => {
      let f = getFlag;
      for (const x of [0]) { f = setFlag; }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "forof-post", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("for-of exit includes state after continue", async () => {
  const root = await nf(`
    const run = () => {
      let f = getFlag;
      for (const x of [0]) { f = setFlag; continue; }
      f();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "forof-continue-post", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("unconditional return excludes dead assignment after return", async () => {
  const root = await nf("const run=()=>{ let f=getFlag; return f(); f=setFlag; f(); }; run");
  const sig = analyzeCallableModule(root, { name: "dead-after-ret", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("conditional return keeps only live fallthrough write", async () => {
  const root = await nf("const run=(c)=>{ let f=getFlag; if(c) return f(); f=setFlag; f(); }; run");
  const sig = analyzeCallableModule(root, { name: "cond-ret", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("break excludes dead writes after break in loop", async () => {
  const root = await nf(`
    const run = () => {
      let f = getFlag;
      while (true) {
        f();
        break;
        f = setFlag;
      }
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "break-dead", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("continue excludes dead writes after continue in loop", async () => {
  const root = await nf(`
    const run = (c) => {
      let f = getFlag;
      while (c) {
        f();
        continue;
        f = setFlag;
      }
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "cont-dead", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("loop convergence includes cells reachable only through live closures", async () => {
  const root = await nf(`
    const run = (c) => {
      let g = getFlag;
      let h = () => getFlag();
      while (c) {
        const captured = g;
        g = setFlag;
        h = () => captured();
      }
      h();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "hidden-loop-cell", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("overwritten object fields and unselected array elements retain evaluation reads", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const f = () => {
      const o = { x: ctx.me.role, x: 0 };
      const a = [ctx.env.region, 0][1];
    };
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["f"]!.effects.map(renderEffect)).toEqual([
    "reads ctx.me.role (exact)",
    "reads env.region (exact)",
  ]);
});

test("ignored known-call arguments retain direct and returned data reads", async () => {
  const direct = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function ignore(x) {}
    function run() { ignore(ctx.me.role); }
  `);
  expect(
    analyzeModule(direct, { capabilityImports: [{ local: "ctx", path: [] }] }).functions[
      "run"
    ]!.effects.map(renderEffect),
  ).toEqual(["reads ctx.me.role (exact)"]);

  const nested = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function ignore(x) {}
    function helper() { return ctx.me.role; }
    function run() { ignore(helper(ctx)); }
  `);
  expect(
    analyzeModule(nested, { capabilityImports: [{ local: "ctx", path: [] }] }).functions[
      "run"
    ]!.effects.map(renderEffect),
  ).toEqual(["reads ctx.me.role (exact)"]);

  const handles = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function ignore(x) {}
    function run() { ignore(ctx.me); ignore(ctx.env); }
  `);
  expect(
    analyzeModule(handles, { capabilityImports: [{ local: "ctx", path: [] }] }).functions[
      "run"
    ]!.effects.map(renderEffect),
  ).toEqual([]);
});

test("possible pre-declarator read rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  // One feasible branch reads the hoisted cell before its declaration. The
  // analyzer must reject the module even though another branch is harmless.
  const root = await nf(
    "const run=(c)=>{ if(c){ f(); const f=setFlag; } else { setFlag(); } }; run",
  );
  expect(() => analyzeCallableModule(root, { name: "tdz-join", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});
test("eager assignment before let/Arrow declaration rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const root = await nf("const run=()=>{ f=setFlag; let f=getFlag; }; run");
  expect(() => analyzeCallableModule(root, { name: "tdz-assign", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("top-level TDZ assignment before declaration rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const root = await nf("later = setFlag; const later = getFlag; const run = () => later(); run");
  expect(() => analyzeCallableModule(root, { name: "tdz-top-assign", bindings: RW })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("assignment"),
    }),
  );
});

test("same source closure under two activation contexts retains distinct captures", async () => {
  const root = await nf(`
    const make = (f) => () => f();
    const run = () => { make(getFlag)(); make(setFlag)(); };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "two-act", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("recursive function returning itself terminates (no RangeError)", async () => {
  const root = await nf("const run=()=>run; run");
  let err: unknown;
  try {
    const sig = analyzeCallableModule(root, { name: "rec-self", bindings: {} });
    expect(sig.effects).toEqual([]);
  } catch (e) {
    err = e;
    expect(e).toBeInstanceOf(EffectsRejectError);
    expect((e as EffectsRejectError).code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  }
  // Must not be RangeError / stack overflow
  expect(err === undefined || err instanceof EffectsRejectError).toBe(true);
});

test("recursive provisional summaries apply their current post-state", async () => {
  const root = await nf(`
    let f = getFlag;
    function rec(c) {
      if (c) { f = setFlag; return; }
      rec(true);
      f();
    }
    const run = () => rec(false);
    run
  `);
  const sig = analyzeCallableModule(root, { name: "rec-post", bindings: RW });
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("escaping self-return reaches a post-state fixpoint before cycle cutoff", async () => {
  const root = await nf(`
    let g = getFlag;
    let next = getFlag;
    const run = () => {
      const captured = g;
      g = next;
      next = setFlag;
      captured();
      return run;
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "rec-state", bindings: RW });
  expect(rendered(sig)).toContain("reads node:flag (exact)");
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("escaped returned closure is closed over repeated consumer invocation", async () => {
  const root = await nf(`
    const run = () => {
      let g = getFlag;
      let next = setFlag;
      return () => {
        const captured = g;
        g = next;
        next = setFlag;
        captured();
      };
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "returned-repeat", bindings: RW });
  expect(rendered(sig)).toContain("reads node:flag (exact)");
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("recursive nested self-closure return terminates or coded-refuses", async () => {
  const root = await nf("const run=()=>()=>run; run");
  let err: unknown;
  try {
    analyzeCallableModule(root, { name: "rec-nest", bindings: {} });
  } catch (e) {
    err = e;
    expect(e).toBeInstanceOf(EffectsRejectError);
    expect((e as EffectsRejectError).code).toBe("KST_UNSUPPORTED_SOURCE_FORM");
  }
  expect(err === undefined || err instanceof EffectsRejectError).toBe(true);
});

test("constructible nested struct hits the Abs depth budget as KST_ANALYZED_VALUE_TOO_LARGE", async () => {
  let nested = "getFlag";
  for (let i = 0; i < 70; i++) nested = `{ n: ${nested} }`;
  const root = await nf(`const run = () => (${nested}); run`);
  expect(() => analyzeCallableModule(root, { name: "abs-budget", bindings: RW })).toThrow(
    expect.objectContaining({
      code: "KST_ANALYZED_VALUE_TOO_LARGE",
      message: expect.stringContaining("abstract value depth budget exceeded"),
    }),
  );
});

test("deep acyclic helper chains coded-refuse before native stack overflow", async () => {
  // 120 helpers reach the production depth guard (256 frames) at about the 86th nested call.
  const defs: string[] = [];
  for (let i = 119; i > 0; i--) defs.push(`function f${i}(){ f${i - 1}(); }`);
  defs.push("function f0(){}");
  const root = await nf(defs.join("\n"));
  expect(() => analyzeModule(root, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("callable interpretation depth exceeded"),
    }),
  );
});

test("deep expression walks coded-refuse before native stack overflow", async () => {
  const root = await nf(`const run = () => 1${" + 1".repeat(300)}; run`);
  expect(() => analyzeCallableModule(root, { name: "walk-depth", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("AST walk depth exceeded"),
    }),
  );
});

test("wide shallow source indexing hits a coded total-walk budget", async () => {
  const { MAX_INTERPRET_STEPS } = await import("../src/analyze");
  const values = Array.from({ length: MAX_INTERPRET_STEPS + 1 }, () => "0").join(",");
  const root = await nf(`const run = () => [${values}]; run`);
  expect(() => analyzeCallableModule(root, { name: "walk-width", bindings: {} })).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("interpretation step budget exceeded"),
    }),
  );
});

test("analysis work budgets keep their production values", () => {
  expect({
    MAX_SUMMARY_ITERS,
    MAX_ABSTRACT_LOCATIONS,
    MAX_SCOPE_BINDINGS,
    MAX_ABSTRACT_VALUE_WORK,
  }).toEqual({
    MAX_SUMMARY_ITERS: 4_096,
    MAX_ABSTRACT_LOCATIONS: 8_192,
    MAX_SCOPE_BINDINGS: 4_096,
    MAX_ABSTRACT_VALUE_WORK: 3_000_000,
  });
  expect(() =>
    withAnalysisBudgetsForTest({ scopeBindings: MAX_SCOPE_BINDINGS + 1 }, () => undefined),
  ).toThrow(RangeError);
});

// The budget cases below narrow the budget under test so the input just above it stays small; the
// check sites are the production ones, and the constants are pinned above.
test("helper chains below the depth guard hit a coded abstract-value work budget", async () => {
  // Summary canonicalization and store materialization still consume bounded
  // work after unchanged branch stores share persistent snapshots.
  const budget = 30_000;
  const chain = (count: number) => {
    const defs: string[] = [];
    for (let i = count - 1; i > 0; i--) defs.push(`function f${i}(){ f${i - 1}(); }`);
    defs.push("function f0(){}");
    return nf(defs.join("\n"));
  };
  const withinBudget = await chain(10);
  const overBudget = await chain(20);
  withAnalysisBudgetsForTest({ abstractValueWork: budget }, () => analyzeModule(withinBudget, {}));
  expect(() =>
    withAnalysisBudgetsForTest({ abstractValueWork: budget }, () => analyzeModule(overBudget, {})),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(`abstract value work budget exceeded (${budget})`),
    }),
  );
  analyzeModule(overBudget, {});
});

test("wide shallow lexical frames hit a coded scope-binding budget", async () => {
  const budget = 8;
  const source = (count: number) =>
    `const run = () => { ${Array.from({ length: count }, (_, i) => `const value${i} = ${i};`).join(
      "\n",
    )} }; run`;
  const analyze = (root: NormNode) =>
    analyzeCallableModule(root, { name: "scope-width", bindings: {} });
  const atBudget = await nf(source(budget));
  const overBudget = await nf(source(budget + 1));
  withAnalysisBudgetsForTest({ scopeBindings: budget }, () => analyze(atBudget));
  expect(() =>
    withAnalysisBudgetsForTest({ scopeBindings: budget }, () => analyze(overBudget)),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(`scope binding budget exceeded (${budget})`),
    }),
  );
  // The narrowed budget is scoped to the call; the same input is admitted under production.
  analyze(overBudget);
});

test("many bounded call contexts hit a coded abstract-location budget", async () => {
  const budget = 24;
  const calls = Array.from({ length: Math.ceil(budget / 3) + 1 }, () => "use(0, 0, 0);").join("\n");
  const root = await nf(`
    const use = (a, b, c) => a === b && b === c;
    const run = () => { ${calls} };
    run
  `);
  expect(() =>
    withAnalysisBudgetsForTest({ abstractLocations: budget }, () =>
      analyzeCallableModule(root, { name: "location-width", bindings: {} }),
    ),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(`abstract location budget exceeded (${budget})`),
    }),
  );
});

test("isolated discard probes share the production abstract-location budget", async () => {
  const budget = 24;
  const assignments = Array.from({ length: Math.ceil(budget / 3) + 1 }, () => "saved = pure;").join(
    "\n",
  );
  const root = await nf(`
    let saved = 0;
    const pure = (a, b, c) => a === b && b === c;
    const run = () => { ${assignments} };
  `);
  // The refusal is the discard probe's: its crossing check carries the shared budget refusal.
  expect(() =>
    withAnalysisBudgetsForTest({ abstractLocations: budget }, () => analyzeModule(root, {})),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(
        new RegExp(
          `value cannot cross unmodeled module cell 'saved': KST_UNSUPPORTED_SOURCE_FORM: ` +
            `callable analysis: abstract location budget exceeded \\(${budget}\\)`,
        ),
      ),
    }),
  );
});

test("isolated discard probes share the production summary-iteration budget", async () => {
  const budget = 16;
  const assignments = Array.from({ length: budget + 1 }, () => "saved = pure;").join("\n");
  const root = await nf(`
    let saved = 0;
    const pure = () => 0;
    const run = () => { ${assignments} };
  `);
  // Each probe summarizes `pure` in an isolated fork; only a budget charged to the production
  // analyzer can be exhausted by many one-iteration probes.
  expect(() =>
    withAnalysisBudgetsForTest({ summaryIterations: budget }, () => analyzeModule(root, {})),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringMatching(
        new RegExp(
          `value cannot cross unmodeled module cell 'saved': KST_UNSUPPORTED_SOURCE_FORM: ` +
            `pure: abstract summary iteration bound exceeded \\(${budget}\\)`,
        ),
      ),
    }),
  );
});

test("a discard probe's non-convergence refuses instead of becoming an impact gap", async () => {
  const { ENV_JOIN_BOUND } = await import("../src/analyze");
  // Each loop round moves the object one variable further, so the loop needs more join
  // rounds than the bound; only the probe of the stored function runs it.
  const n = ENV_JOIN_BOUND + 8;
  const decls = Array.from({ length: n + 1 }, (_, i) => `let v${i} = 0;`).join(" ");
  const shifts = Array.from({ length: n }, (_, i) => `v${n - i} = v${n - i - 1};`).join(" ");
  const root = await nf(`
    let saved = 0;
    const run = () => {
      saved = () => {
        ${decls} let go = true;
        while (go) { ${shifts} v0 = {}; go = v${n} === 0; }
        return v${n};
      };
    };
  `);
  expect(() => analyzeModule(root, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(
        `value cannot cross unmodeled module cell 'saved': KST_UNSUPPORTED_SOURCE_FORM: run: abstract environment did not converge within ${ENV_JOIN_BOUND} join rounds`,
      ),
    }),
  );
});

test("sequential session products coded-refuse before alternative explosion", async () => {
  const { MAX_ESCAPE_ALTS } = await import("../src/analyze");
  const width = Math.floor(Math.sqrt(MAX_ESCAPE_ALTS)) + 1;
  const declarations = (prefix: string) =>
    Array.from({ length: width }, (_, i) => `const ${prefix}${i} = () => 0;`).join("\n");
  const branches = (prefix: string) => {
    let body = `opaque(${prefix}${width - 1});`;
    for (let i = width - 2; i >= 0; i--) {
      body = `if (choose) { opaque(${prefix}${i}); } else { ${body} }`;
    }
    return body;
  };
  const root = await nf(`
    ${declarations("callee")}
    ${declarations("caller")}
    const leak = (opaque, choose) => {
      ${branches("callee")}
    };
    const run = (opaque, choose) => {
      ${branches("caller")}
      leak(opaque, choose);
    };
  `);
  expect(() => analyzeModule(root, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("escape alternative budget exceeded"),
    }),
  );
});

test("unsupported top-level render nodes in a callable module coded-refuse", async () => {
  const elementRoot = await nf(`
    function helper() {}
    const view = <Button onTap={helper} />;
    const run = () => view;
    run
  `);
  const viewDeclaration = elementRoot.children.find(
    (node) => node.kind === "VarDecl" && node.children[0]?.atoms[0] === "view",
  )!;
  const element = viewDeclaration.children[2]!;
  const fragmentRoot = {
    ...elementRoot,
    children: elementRoot.children.map((node) =>
      node === viewDeclaration
        ? {
            ...node,
            children: node.children.map((child) =>
              child === element
                ? { ...child, kind: "Fragment" as const, atoms: [], children: [element] }
                : child,
            ),
          }
        : node,
    ),
  };

  for (const [kind, root] of [
    ["Element", elementRoot],
    ["Fragment", fragmentRoot],
  ] as const) {
    expect(() =>
      analyzeCallableModule(root, {
        name: `${kind.toLowerCase()}-refuse`,
        bindings: {},
      }),
    ).toThrow(
      expect.objectContaining({
        code: "KST_UNSUPPORTED_SOURCE_FORM",
        message: expect.stringContaining(`unsupported expression kind '${kind}'`),
      }),
    );
  }
});

test("ordinary module analysis admits inert top-level Element trees", async () => {
  const root = await nf(`
    const view = <Stack><Button id="save">Save</Button></Stack>;
    function run() {}
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("native variable refs are assignment targets, not eager reads", async () => {
  const root = await nf(`
    function App() {
      let button;
      return <button ref={button}>Save</button>;
    }
  `);

  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("native callback refs retain their effects", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function record() { ctx.storage.grantUpload("1"); }
    export function App() {
      return <button ref={(_button) => record()}>Save</button>;
    }
  `);
  const mod = analyzeModule(root, {
    capabilityImports: [{ local: "ctx", path: [] }],
  });

  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("ordinary Element descriptors preserve embedded callable authority", async () => {
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    function remove() { ctx.storage.grantUpload("1"); }
    const view = <Button onTap={remove} />;
    function run() { view.attrs.onTap(ctx); }
  `);
  const mod = analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(mod.functions["run"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
});

test("ordinary top-level preflight treats a forward same-scope read as inert", async () => {
  const root = await nf(`
    const alias = grant;
    const grant = 0;
    function run() {}
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();

  // The other primitive-member mint — same PLAIN→shape refinement, not authority.
  const str = await nf(`
    const alias = g;
    const g = "x";
    function run() {}
  `);
  expect(() => analyzeModule(str, {})).not.toThrow();

  // Rest-of-PLAIN is `{}` (`absRest` of a PLAIN atom). Same class.
  const rest = await nf(`
    const alias = rest;
    const { x, ...rest } = null;
    function run() {}
  `);
  expect(() => analyzeModule(rest, {})).not.toThrow();
});

test("ordinary module analysis admits a forward JSX attr bound to a later Call-of-PLAIN", async () => {
  // Primitive-member modelling mints UNKNOWN for Call-of-PLAIN (`makeConfig()`, `opaque()`, `collection()`).
  // The TDZ placeholder for a same-scope forward read is PLAIN. Before this
  // pin, the forward-provenance check keyed those two differently and
  // refused forward element attrs and $ref-to-later-entity patches.
  const host = await nf(`
    const host = (
      <Stack>
        <Badge id="keep" />
        <Slider id="m7" max={100} min={0} config={m7Config} value={50} />
      </Stack>
    );
    const m7Config = makeConfig([], []);
    function run() {}
  `);
  expect(() => analyzeModule(host, {})).not.toThrow();

  const alias = await nf(`
    const alias = later;
    const later = opaque();
    function run() {}
  `);
  expect(() => analyzeModule(alias, {})).not.toThrow();
});

test("ordinary forward binding cannot launder a later container through a PLAIN placeholder", async () => {
  const alias = await nf(`
    const alias = later;
    const later = { a: 1 };
    function run() {}
  `);
  expect(() => analyzeModule(alias, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("forward binding 'alias' changes abstract provenance"),
    }),
  );

  const host = await nf(`
    const host = <Button onTap={later} />;
    const later = { a: 1 };
    function run() {}
  `);
  expect(() => analyzeModule(host, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("forward binding 'host' changes abstract provenance"),
    }),
  );
});

test("ordinary forward aliases cannot launder later callable authority", async () => {
  // The witness uses `let` (reassignable, so never hoisted). A `const` arrow is also a `VarDecl`
  // and refuses the same way; the row below states both spellings and shows the
  // authority is attributed, not lost.
  const root = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const alias = remove;
    let remove = () => ctx.storage.grantUpload("1");
    function run() { alias(ctx); }
  `);
  // Ordinary analysis cannot follow the value through the module cell: every definition
  // that reads the cell, or reaches a reader, has no signature (an impact gap).
  expect(
    signatures(analyzeModule(root, { capabilityImports: [{ local: "ctx", path: [] }] })),
  ).toEqual({});
});

test("a forward alias chain longer than the join bound refuses instead of keeping a placeholder", async () => {
  const { ENV_JOIN_BOUND } = await import("../src/analyze");
  // Each round completes one more alias, from the end of the chain back to `a0`.
  const source = (n: number) => `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const grant = () => ctx.storage.grantUpload("1");
    ${Array.from({ length: n }, (_, i) => `const a${i} = a${i + 1};`).join("\n")}
    const a${n} = [grant].at(0);
    function run() { a0(); }
  `;
  const options = { capabilityImports: [{ local: "ctx", path: [] }] };
  expect(signatures(analyzeModule(await nf(source(3)), options)).run).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  const long = await nf(source(ENV_JOIN_BOUND + 8));
  expect(() => analyzeModule(long, options)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(
        `forward bindings did not converge within ${ENV_JOIN_BOUND} join rounds`,
      ),
    }),
  );
});

// ---------------------------------------------------------------------------
// The three lines the integration merge left load-bearing and unpinned.
//
// `main`'s element-descriptor `brand` and this leg's struct `shape` met in one
// file and were union-resolved with no reviewer. The final whole-branch
// adversarial seat found the encoder CORRECT and three lines whose deletion
// reds nothing in the existing suite — two of which open the gate on the
// UNSAFE side. Each row below is written against a named mutation and was
// confirmed red under it by the controller, not by report.
// ---------------------------------------------------------------------------

test("the struct identity key keeps `brand`, so a branded arm cannot swallow an unbranded one", async () => {
  // MUTATION: in `absCanonical`, replace the struct tail
  // `a.brand === undefined ? body : [...body, a.brand]` with `body`.
  // Then `{ onTap: handler }` and an `element-attrs` descriptor with the same
  // fields serialize to ONE key, `joinAbs` collapses the alternative to a
  // single atom, and the last writer's brand wins. With the branded arm last,
  // the opaque ObjectLit arm vanishes and `onTap` is classified `entry`
  // instead of `opaque` — the handler body is admitted and its unknown
  // callback argument is never seen. That is the UNDER-declaring direction.
  // An `entry` handler receives a present payload; opaque code may omit it, so only
  // the opaque arm runs the default.
  const root = await nf(`
    import { mark } from "pkg";
    function handler(e = mark) { e(); }
    const view = <Button onTap={handler} />;
    function run(cond) {
      const obj = { onTap: handler };
      sink(cond ? obj : view.attrs);
    }
  `);
  expect(signatures(analyzeModule(root, MARK)).run).toEqual(["calls foreign:pkg#mark (envelope)"]);
});

test("the forward-provenance erasure keeps `fn`, so a hoisted callable cannot ride a PLAIN placeholder", async () => {
  // MUTATION: add `case "fn":` to `eraseUnknownPrecision`'s PLAIN arm.
  // `absForwardProvenanceKey` erases UNKNOWN to PLAIN so a Call-of-PLAIN
  // completion compares equal to its own TDZ placeholder (the row above).
  // It must NOT erase `fn`. The nested spelling is the pin because it forces
  // the RECURSION through a struct field; the bare alias is the cheap sibling.
  // Neither is covered by the two rows above: the container row refuses on
  // struct-vs-PLAIN whatever `fn` does, and the callable row uses a `let`
  // arrow, which is a module cell and never a `fn` Abs at all.
  const nested = await nf(`
    const host = { fn: laterFn, val: laterVal };
    const laterFn = alreadyHoisted;
    function alreadyHoisted() {}
    const laterVal = makeConfig([], []);
    function run() {}
  `);
  expect(() => analyzeModule(nested, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("forward binding 'host' changes abstract provenance"),
    }),
  );

  const bare = await nf(`
    const alias = laterFn;
    const laterFn = alreadyHoisted;
    function alreadyHoisted() {}
    function run() {}
  `);
  expect(() => analyzeModule(bare, {})).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("forward binding 'alias' changes abstract provenance"),
    }),
  );
});

test("the envelope degrade carries `brand` through, so a degraded descriptor still classifies its handlers", async () => {
  // MUTATION: delete `if (a.brand !== undefined) degraded.brand = a.brand`
  // from `degradeAuthorityToEnvelope`'s struct arm — the line the merge
  // invented. `makeConfig()` is Call-of-PLAIN, so `absMayBeUndefined(UNKNOWN)`
  // holds and `bindParamDefault` joins the default and degrades it. A
  // degraded descriptor that forgot its brand makes `on[A-Z]` `opaque`
  // instead of `entry`, and this ADMITTED record starts refusing KST_UNSUPPORTED_SOURCE_FORM.
  //
  // Note the direction: losing the brand OVER-declares, which is the safe
  // side of the gate. This row exists because the line is REACHABLE and
  // deleting it changes behaviour with nothing else going red — not because
  // the drop is dangerous.
  const root = await nf(`
    function handler(e) { return e.foo; }
    const view = <Button onTap={handler} />;
    function helper(x = view) { sink(x); }
    const config = makeConfig();
    function run() { helper(config); }
  `);
  expect(() => analyzeModule(root, {})).not.toThrow();
});

test("an object-rest of an element-attrs map keeps its handler classification", async () => {
  // MUTATION: omit `obj.brand` from `absRest`'s `structAbs` rebuild (the
  // earlier drop). Then `const { id, ...rest } = view.attrs; sink(rest)` treats
  // `onTap` as opaque instead of a handler entry, and `e.foo` refuses KST_UNSUPPORTED_SOURCE_FORM.
  // `sink(view.attrs)` still admits — the drop is object-rest only. The brand
  // atom is `element-attrs`; `fieldEscapeInvocation` has no `element` reader.
  const full = await nf(`
    function handler(e) { return e.foo; }
    const view = <Button onTap={handler} />;
    function run() { sink(view.attrs); }
  `);
  expect(() => analyzeModule(full, {})).not.toThrow();

  const rest = await nf(`
    function handler(e) { return e.foo; }
    const view = <Button onTap={handler} />;
    function run() {
      const { id, ...rest } = view.attrs;
      sink(rest);
    }
  `);
  expect(() => analyzeModule(rest, {})).not.toThrow();
});

test("a forward alias hoists for a function declaration but not for an arrow const, and authority is attributed in full", async () => {
  // A const arrow stays a `VarDecl`, so it initializes in statement order and an alias
  // declared above it reads it in TDZ (coded refusal). A function declaration hoists, so the same
  // alias resolves. Declared before the alias, the arrow attributes the same authority as the
  // function. A laundered alias would show `run` with NO effects; that is the failure this row
  // would catch.
  const early = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const alias = remove;
    const remove = () => ctx.storage.grantUpload("1");
    function run() { alias(ctx); }
  `);
  expect(() => analyzeModule(early, { capabilityImports: [{ local: "ctx", path: [] }] })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
  const arrow = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const remove = () => ctx.storage.grantUpload("1");
    const alias = remove;
    function run() { alias(ctx); }
  `);
  const fn = await nf(`
    import { CapabilityRoot as ctx } from "effects-test-capability";
    const alias = remove;
    function remove() { ctx.storage.grantUpload("1"); }
    function run() { alias(ctx); }
  `);
  const fromArrow = analyzeModule(arrow, { capabilityImports: [{ local: "ctx", path: [] }] });
  const fromFunction = analyzeModule(fn, { capabilityImports: [{ local: "ctx", path: [] }] });
  expect(fromArrow.functions["run"]!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
  ]);
  expect(fromArrow.functions["run"]!.effects.map(renderEffect)).toEqual(
    fromFunction.functions["run"]!.effects.map(renderEffect),
  );
});

test("ordinary function analysis still coded-refuses a block-local TDZ read", async () => {
  const root = await nf(`
    function run() {
      const alias = grant;
      const grant = 0;
    }
  `);
  expect(() => analyzeModule(root, {})).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("preceding top-level effects and final named entry effects are both retained", async () => {
  const root = await nf("setFlag(); const run = () => getFlag(); run");
  const sig = analyzeCallableModule(root, { name: "once-top", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("final named Arrow uses its live reassigned closure value", async () => {
  const root = await nf("let run=()=>getFlag(); run=()=>setFlag(); run");
  const sig = analyzeCallableModule(root, { name: "live-arrow-entry", bindings: RW });
  expect(rendered(sig)).toContain("writes node:flag (exact)");
  expect(rendered(sig)).not.toContain("reads node:flag (exact)");
});

test("final named Arrow reassigned to a non-Closure rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const root = await nf("let run=()=>getFlag(); run=setFlag; run");
  expect(() =>
    analyzeCallableModule(root, { name: "nonclosure-arrow-entry", bindings: RW }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("final callable alternatives start from common state and retain every branch", async () => {
  const root = await nf(`
    let f = getFlag;
    const a = () => { f = setFlag; };
    const b = () => f();
    let run = () => {};
    run = getCond() ? a : b;
    run
  `);
  const sig = analyzeCallableModule(root, {
    name: "entry-alts",
    bindings: { ...RW, getCond: { kind: "reads", subject: "node:cond" } },
  });
  expect(rendered(sig)).toContain("reads node:flag (exact)");
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("final FuncDecl reassignment is a coded refusal", async () => {
  const root = await nf("function run(){getFlag();} run=()=>setFlag(); run");
  expect(() => analyzeCallableModule(root, { name: "live-decl-entry", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("final FuncDecl reassigned to a non-Closure rejects KST_UNSUPPORTED_SOURCE_FORM", async () => {
  const root = await nf("function run(){getFlag();} run=setFlag; run");
  expect(() =>
    analyzeCallableModule(root, { name: "nonclosure-decl-entry", bindings: RW }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));
});

test("top-level FuncDecl reassignment coded-refuses before declaration reset", async () => {
  const root = await nf("run=setFlag; function run(){getFlag();} const entry=()=>run(); entry");
  expect(() => analyzeCallableModule(root, { name: "decl-hoist-once", bindings: RW })).toThrow(
    expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }),
  );
});

test("block FuncDecl hoists once and its source statement is a no-op", async () => {
  const root = await nf(`
    const entry = () => {
      f = setFlag;
      function f() { getFlag(); }
      f();
    };
    entry
  `);
  const sig = analyzeCallableModule(root, { name: "block-decl-hoist", bindings: RW });
  expect(rendered(sig)).toContain("writes node:flag (exact)");
  expect(rendered(sig)).not.toContain("reads node:flag (exact)");
});

test("persistent final callable state is closed over repeated entry invocation", async () => {
  const root = await nf(`
    let g = getFlag;
    let next = setFlag;
    const run = () => {
      const captured = g;
      g = next;
      next = setFlag;
      captured();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "entry-repeat", bindings: RW });
  expect(rendered(sig)).toContain("reads node:flag (exact)");
  expect(rendered(sig)).toContain("writes node:flag (exact)");
});

test("top-level let Arrow remains a declared module-state channel", async () => {
  const root = await nf(`
    let helper = () => getFlag();
    const run = () => {
      helper = () => getFlag();
      helper();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "let-arrow-state", bindings: RW });
  expect(rendered(sig)).toContain("reads module:helper (exact)");
  expect(rendered(sig)).toContain("writes module:helper (exact)");

  const ordinary = analyzeModule(root, {});
  expect(ordinary.moduleState).toContain("module:helper");
});

test("preceding top-level effects and final inline entry effects are both retained", async () => {
  const root = await nf("getFlag(); (payload) => setFlag()");
  const sig = analyzeCallableModule(root, {
    name: "inline-once",
    bindings: RW,
  });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("SwitchStmt clause declarations share one lexical scope", async () => {
  const root = await nf(`
    () => {
      switch (getFlag()) {
        case 0:
          function choose() { setFlag(); }
          break;
        default:
          choose();
      }
    }
  `);
  const sig = analyzeCallableModule(root, { name: "switch-scope", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("OptionalChain retains base, computed-key, argument, and reached callable effects", async () => {
  const root = await nf(`
    () => ({ run: function (effect) { effect(); } })?.[getFlag()]?.(setFlag)
  `);
  const sig = analyzeCallableModule(root, { name: "optional-reach", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("OptionalChain evaluates a reached foreign-style base without dropping its call", async () => {
  const root = await nf("() => make()?.run() ");
  const sig = analyzeCallableModule(root, {
    name: "optional-base",
    bindings: { make: { kind: "calls", subject: "service:make" } },
  });
  expect(rendered(sig)).toEqual(["calls service:make (exact)"]);
});

test("FunctionExpr is a callable carrier and its body runs only when reached", async () => {
  const root = await nf(`
    const dormant = function () { setFlag(); };
    () => getFlag()
  `);
  const sig = analyzeCallableModule(root, { name: "function-expr-dormant", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);

  const reached = await nf(`
    const run = function () { setFlag(); };
    run
  `);
  expect(
    rendered(
      analyzeCallableModule(reached, {
        name: "function-expr-reached",
        bindings: RW,
      }),
    ),
  ).toEqual(["writes node:flag (exact)"]);
});

test("named FunctionExpr self binding stays inside the callable and supports recursion", async () => {
  const root = await nf(`
    const run = function self(flag) {
      if (flag) return self(false);
      setFlag();
    };
    run
  `);
  const sig = analyzeCallableModule(root, { name: "function-expr-self", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("async, generator, and for-await markers retain possible body effects", async () => {
  const asyncExpr = await nf("const run = async function () { setFlag(); }; run");
  expect(
    rendered(
      analyzeCallableModule(asyncExpr, {
        name: "async-function-expr",
        bindings: RW,
      }),
    ),
  ).toEqual(["writes node:flag (exact)"]);

  const generatorExpr = await nf("const run = function* () { yield setFlag(); }; run");
  expect(
    rendered(
      analyzeCallableModule(generatorExpr, {
        name: "generator-function-expr",
        bindings: RW,
      }),
    ),
  ).toEqual(["writes node:flag (exact)"]);

  const forAwait = await nf(`
    async () => {
      for await (const effect of [getFlag]) effect();
    }
  `);
  expect(
    rendered(
      analyzeCallableModule(forAwait, {
        name: "for-await-effects",
        bindings: RW,
      }),
    ),
  ).toEqual(["reads node:flag (exact)"]);
});

test("an async handler retains cell effects on both sides of await", async () => {
  const root = await nf(`
    async () => {
      setBefore();
      await readHeld();
      setAfter();
    }
  `);
  const sig = analyzeCallableModule(root, {
    name: "async-handler-continuation",
    bindings: {
      setBefore: { kind: "writes", subject: "node:before" },
      readHeld: { kind: "reads", subject: "node:held" },
      setAfter: { kind: "writes", subject: "node:after" },
    },
  });
  expect(rendered(sig)).toEqual([
    "reads node:held (exact)",
    "writes node:after (exact)",
    "writes node:before (exact)",
  ]);
});

test("ordinary module analysis consumes FunctionExpr, SwitchStmt, and OptionalChain", async () => {
  const root = await nf(`
    export const run = async function () {
      switch (ctx.me.id) {
        case "owner":
          return ctx.storage?.grantUpload("artifact");
        default:
          return null;
      }
    };
  `);
  const mod = analyzeModule(root, {
    entryCapabilityBindings: new Map([["run", ["ctx"]]]),
  });
  expect(mod.functions.run!.effects.map(renderEffect)).toEqual([
    "calls storage.grantUpload (exact)",
    "reads ctx.me.id (exact)",
  ]);
});

test("SwitchStmt keeps discriminant, tests, fallthrough bodies, and break dead-code distinct", async () => {
  const root = await nf(`
    () => {
      switch (discriminant()) {
        case match():
          firstBody();
        default:
          fallthroughBody();
          break;
          deadAfterBreak();
      }
    }
  `);
  const sig = analyzeCallableModule(root, {
    name: "switch-independent-effects",
    bindings: {
      discriminant: { kind: "reads", subject: "switch:discriminant" },
      match: { kind: "calls", subject: "switch:test" },
      firstBody: { kind: "writes", subject: "switch:first-body" },
      fallthroughBody: { kind: "calls", subject: "switch:fallthrough-body" },
      deadAfterBreak: { kind: "calls", subject: "switch:dead" },
    },
  });
  expect(rendered(sig)).toEqual([
    "calls switch:fallthrough-body (exact)",
    "calls switch:test (exact)",
    "reads switch:discriminant (exact)",
    "writes switch:first-body (exact)",
  ]);
});

test("top-level control flow charges what it reaches to module initialization", async () => {
  const root = await nf(`
    import { fire } from "pkg";
    if (true) {
      switch (1) { default: fire(); }
    }
    for (let i = 0; i < 2; i++) { try { fire(); } catch { fire(); } }
    for (const x of [1]) { while (x < 0) { fire(); } }
    { fire(); }
    const o = { n: 0 };
    o.n = 1;
    export function run() { return o.n; }
  `);
  const foreignImports = [{ local: "fire", specifier: "pkg", imported: "fire" }];
  expect(analyzeModule(root, { foreignImports, grants: [] }).functions.run!.effects).toEqual([]);
  const linked = analyzeLinkedModuleFacts(root, {
    modulePath: "src/module-init.ts",
    linkedImports: [],
    foreignImports,
    grants: [],
  });
  expect(linked.moduleInitDirect.map(renderEffect)).toEqual(["calls foreign:pkg#fire (envelope)"]);
  expect(linked.directFunctions.run!.effects).toEqual([]);
});

test("current non-executing native module declaration carriers remain accepted", async () => {
  const source = `import { action as coreAction } from "solid-js";
import { action as routerAction, query as routerQuery } from "@solidjs/router";
async function saveAction(): Promise<number> { "use server"; return 3; }
async function loadQuery(): Promise<number> { "use server"; return 5; }
export const core = coreAction(async () => 1);
export const clientAction = routerAction(async () => 2);
export const serverAction = routerAction(saveAction);
export const clientQuery = routerQuery(async () => 4, "client");
export const serverQuery = routerQuery(loadQuery, "server");
export function run() { return 1; }
`;
  const root = await nativeDataNf(source);
  expect(root.children.map((node) => node.kind)).toEqual([
    "ImportDecl",
    "ImportDecl",
    "FuncDecl",
    "FuncDecl",
    "CoreActionDecl",
    "RouterClientActionDecl",
    "RouterServerActionDecl",
    "RouterClientQueryDecl",
    "RouterServerQueryDecl",
    "FuncDecl",
  ]);
  for (const declaration of root.children.slice(4, 9)) {
    // One constructor call; a router declaration stores `Missing` for its absent options.
    const call = CoreActionDecl.is(declaration)
      ? CoreActionDecl.call(declaration)
      : RouterDeclaration.is(declaration)
        ? RouterDeclaration.call(declaration)
        : undefined;
    expect(call).toMatchObject({ kind: "Call" });
    if (RouterDeclaration.is(declaration))
      expect(RouterDeclaration.options(declaration)).toBeUndefined();
  }
  expect(Object.keys(analyzeModule(root).functions)).toEqual(["saveAction", "loadQuery", "run"]);
  expect(
    Object.keys(
      analyzeLinkedModuleFacts(root, {
        modulePath: "src/native-data-carriers.ts",
        linkedImports: [],
      }).directFunctions,
    ),
  ).toEqual(["loadQuery", "run", "saveAction"]);
});

test("native data leaves evaluate their exact Call generically without minting leaf authority", async () => {
  const source = `import { action as coreAction } from "solid-js";
import { action as routerAction, query as routerQuery } from "@solidjs/router";
import { fire } from "pkg";
async function saveAction(): Promise<number> { "use server"; return 3; }
async function loadQuery(): Promise<number> { "use server"; return 5; }
export function App() {
  const core = coreAction(async () => fire());
  const clientAction = routerAction(async () => fire());
  const serverAction = routerAction(saveAction);
  const clientQuery = routerQuery(async () => fire(), "client");
  const serverQuery = routerQuery(loadQuery, "server");
  return <main />;
}
`;
  const root = await nativeDataNf(source);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "coreAction", specifier: "solid-js", imported: "action" },
      { local: "routerAction", specifier: "@solidjs/router", imported: "action" },
      { local: "routerQuery", specifier: "@solidjs/router", imported: "query" },
      { local: "fire", specifier: "pkg", imported: "fire" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:@solidjs/router#action (envelope)",
    "calls foreign:@solidjs/router#query (envelope)",
    "calls foreign:pkg#fire (envelope)",
    "calls foreign:solid-js#action (envelope)",
  ]);
});

test("SwitchStmt inside a callable remains analyzable rather than module-init refused", async () => {
  const root = await nf(`
    import { fire } from "pkg";
    export function run() {
      if (true) {
        switch (1) { default: fire(); }
      }
    }
  `);
  const foreignImports = [{ local: "fire", specifier: "pkg", imported: "fire" }];
  const ordinary = analyzeModule(root, { foreignImports, grants: [] });
  expect(ordinary.functions.run!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#fire (envelope)",
  ]);

  const linked = analyzeLinkedModuleFacts(root, {
    modulePath: "src/callable-switch.ts",
    linkedImports: [],
    foreignImports,
    grants: [],
  });
  expect(linked.directFunctions.run!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#fire (envelope)",
  ]);
});

test("ComponentDecl analyzes every reachable block result path without charging dead code", async () => {
  const root = await nf(`
    import {
      disc, match, body, optional, LocalView, BranchView, NestedView, dead
    } from "pkg";
    export function App(props: { failed: boolean; empty: boolean; ready: boolean }) {
      const empty = <></>;
      const local = <><LocalView /></>;
      const invoke = function () { body(); };
      switch (disc()) {
        case match():
          invoke();
          break;
        default:
          optional?.run();
      }
      if (props.failed) {
        return <><BranchView /><><span /></></>;
      }
      if (props.empty) return empty;
      return props.ready ? <><NestedView /></> : local;
      dead();
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      "disc",
      "match",
      "body",
      "optional",
      "LocalView",
      "BranchView",
      "NestedView",
      "dead",
    ].map((local) => ({
      local,
      specifier: "pkg",
      imported: local,
    })),
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#BranchView (envelope)",
    "calls foreign:pkg#LocalView (envelope)",
    "calls foreign:pkg#NestedView (envelope)",
    "calls foreign:pkg#body (envelope)",
    "calls foreign:pkg#disc (envelope)",
    "calls foreign:pkg#match (envelope)",
    "calls foreign:pkg#optional (envelope)",
  ]);
});

test("component prop writes share open-client admission and retain RHS effects", async () => {
  const bodies = [
    `props.raw.text = touch();`,
    `props.raw["text"] = touch();`,
    `const alias = props.raw; alias.text = touch();`,
  ];
  for (const body of bodies) {
    const root = await nf(`
      import { touch } from "pkg";
      export function App(props: { raw: { text: string } }) {
        ${body}
        return null;
      }
    `);
    const mod = analyzeModule(root, {
      foreignImports: [{ local: "touch", specifier: "pkg", imported: "touch" }],
      grants: [],
    });
    expect(mod.functions.App!.effects.map(renderEffect), body).toEqual([
      "calls foreign:pkg#touch (envelope)",
    ]);
  }
});

test("component prop write escapes stored authority and nested handlers keep admission", async () => {
  const root = await nf(`
    import { touch } from "pkg";
    export function App(props: { raw: { handler?: () => void; text: string } }) {
      props.raw.handler = touch;
      function write() { props.raw["text"] = "nested"; }
      write();
      return null;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [{ local: "touch", specifier: "pkg", imported: "touch" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#touch (envelope)",
  ]);
});

test("compiled-client local member writes admit; computed and template writes still refuse", async () => {
  const local = await nf(`
    export function App(props: { raw: { text: string } }) {
      const local = { text: "before" };
      local.text = "after";
      return null;
    }
  `);
  expect(analyzeModule(local).functions.App!.effects).toEqual([]);

  const computed = await nf(`
    export function App(props: { raw: Record<string, string>; key: string }) {
      props.raw[props.key] = "after";
      return null;
    }
  `);
  expect(() => analyzeModule(computed)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      message: expect.stringContaining("local container member assignment"),
      meta: expect.objectContaining({ localName: "App", reason: "unsupported-member-write" }),
      repair: {
        id: "fix-parse-error",
        params: { reason: "unsupported-member-write", localName: "App" },
      },
    }),
  );

  const templateIndex = await nf(`
    export function App(props: { rows: Array<{ raw: { text: string } }> }) {
      return <For each={props.rows}>{(row) =>
        <button onClick={() => row.raw["text"] = "after"}>write</button>
      }</For>;
    }
  `);
  expect(() => analyzeModule(templateIndex)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      fault: "user",
      message: expect.stringContaining("local container member assignment"),
      meta: expect.objectContaining({ localName: "App", reason: "unsupported-member-write" }),
      repair: {
        id: "fix-parse-error",
        params: { reason: "unsupported-member-write", localName: "App" },
      },
    }),
  );
});

test("For callback effects are charged when Solid invokes every result path", async () => {
  // Auto-repair defaults off, so the fixture imports For explicitly.
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
      import { For } from "solid-js";
      import { run } from "pkg";
      export function App(props: { rows: string[]; enabled: boolean }) {
        return <For each={props.rows}>{(row) => {
          if (props.enabled) return row;
          run();
          return <Text>{row}</Text>;
        }}</For>;
      }
    `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const root = project.files[0]!.nf;
  const mod = analyzeModule(root, {
    foreignImports: [{ local: "run", specifier: "pkg", imported: "run" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
  ]);
});

test("For keyed-function effects are charged at reconciliation", async () => {
  // Auto-repair defaults off, so the fixture imports For explicitly.
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
      import { For } from "solid-js";
      import { run } from "pkg";
      export function App(props: { rows: string[] }) {
        return <For each={props.rows} keyed={(row) => { run(); return row; }}>{(row) => row()}</For>;
      }
    `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const mod = analyzeModule(project.files[0]!.nf, {
    foreignImports: [{ local: "run", specifier: "pkg", imported: "run" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
  ]);
});

test("permissive server Array filter receives known rows without losing capability effects", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/operations.ts",
        source: `
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export async function listRows(rows: { id: string }[]) {
      "use server";
      return rows.filter(row => row.id === "wanted");
    }
    export async function inspectKnown() {
      "use server";
      const rows = [ctx];
      rows.filter(row => { row.storage.grantUpload("1"); return true; });
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const mod = analyzeModule(project.files[0]!.nf, {
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
  });
  expect(mod.functions.listRows!.effects).toEqual([]);
  expect(mod.functions.inspectKnown!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
  const linked = analyzeLinkedModuleFacts(project.files[0]!.nf, {
    modulePath: "app/operations.ts",
    linkedImports: [],
    capabilityImports: [{ local: "ctx", path: [] }],
    grants: [],
    freeCallRoots: "runtime",
  });
  expect(linked.directFunctions.listRows!.effects).toEqual([]);
  expect(linked.directFunctions.inspectKnown!.effects.map(renderEffect)).toContain(
    "calls storage.grantUpload (exact)",
  );
});

test.each([
  [
    "DatePicker nested callable collections",
    `function DatePickerContext(props: { children?: unknown }) { return null; }
     export function App() {
       return <DatePickerContext>{(api) => api().weeks.map((week) =>
         week.map((day) => <Text>{day.day}</Text>)
       )}</DatePickerContext>;
     }`,
  ],
  [
    "Combobox item member chain",
    `function Combobox(props: { itemComponent: (props: unknown) => unknown }) { return null; }
     export function App() {
       return <Combobox itemComponent={(props) => <Item>{props.item.rawValue}</Item>} />;
     }`,
  ],
  [
    "Select method receiver",
    `function SelectValue(props: { children?: unknown }) { return null; }
     export function App() {
       return <SelectValue>{(state) => state.selectedOption()}</SelectValue>;
     }`,
  ],
  [
    "Pagination page",
    `function Pagination(props: { itemComponent: (props: unknown) => unknown }) { return null; }
     function PaginationItem(props: { page: unknown; children?: unknown }) { return null; }
     export function App() {
       return <Pagination itemComponent={(props) =>
         <PaginationItem page={props.page}>{props.page}</PaginationItem>
       } />;
     }`,
  ],
])("compiled-client-open element callback accepts library data: $0", async (_name, source) => {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  expect(analyzeModule(project.files[0]!.nf).functions.App!.effects).toEqual([]);
});

test("Errored fallback invokes its library error/reset data and retains captured effects", async () => {
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
    import { Errored } from "solid-js";
    import { record } from "pkg";
    export function App() {
      return <Errored fallback={(error, reset) => (
        <section>
          <p>{JSON.stringify(error())}</p>
          <button onClick={() => { reset(); record(); }}>Retry</button>
        </section>
      )}><main>ready</main></Errored>;
    }
  `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const mod = analyzeModule(project.files[0]!.nf, {
    foreignImports: [
      { local: "Errored", specifier: "solid-js", imported: "Errored" },
      { local: "record", specifier: "pkg", imported: "record" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#record (envelope)",
    "calls foreign:solid-js#Errored (envelope)",
  ]);
});

test("a two-parameter ordinary local helper retains argument-dependent effects", async () => {
  const root = await nf(`
    import { record } from "pkg";
    export function App() {
      function change(id: string, deleting: boolean) {
        if (deleting) record(id);
        return id;
      }
      return <button onClick={() => change("x", true)}>Change</button>;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [{ local: "record", specifier: "pkg", imported: "record" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#record (envelope)",
  ]);
});

test("compiled-client-open does not widen a callback passed to a generic opaque callee", async () => {
  // Open-client data is always present; opaque code may omit the argument.
  const root = await nf(`
    export function App() {
      sink((value = mark) => value());
      return <main />;
    }
  `);
  expect(signatures(analyzeModule(root, MARK)).App).toEqual(["calls foreign:pkg#mark (envelope)"]);
});

test("open client callback data stays joined with known capability and signal facts", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { cap } from "pkg";
    function Pager(props: { itemComponent: (props: unknown) => unknown }) { return null; }
    export function App() {
      const [page, setPage] = createSignal(1);
      let saved = {};
      function itemComponent(props) {
        saved = props;
        setPage((previous) => previous);
        return page();
      }
      function useKnownCapability() {
        saved.storage.grantUpload("1");
      }
      itemComponent(cap);
      saved = {};
      return <Pager itemComponent={itemComponent} onReady={useKnownCapability} />;
    }
  `);
  const mod = analyzeModule(root, {
    capabilityImports: [{ local: "cap", path: [] }],
    foreignImports: [{ local: "createSignal", specifier: "solid-js", imported: "createSignal" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
    "calls storage.grantUpload (exact)",
  ]);
});

test("the authenticated For contract retains its owned-value callback boundary", async () => {
  // Auto-repair defaults off, so the fixture imports For explicitly.
  const project = await normalizeProjectModules(
    [
      {
        path: "app/main.tsx",
        source: `
      import { For } from "solid-js";
      export function App(props: { rows: string[] }) {
        return <For each={props.rows} keyed={(row) => row}>{(row) => row()}</For>;
      }
    `,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  expect(analyzeModule(project.files[0]!.nf).functions.App!.effects).toEqual([]);
});

test("component sibling handlers share capture state without exceeding the summary-key budget", async () => {
  const locals = Array.from({ length: 48 }, (_, index) => `const value${index} = ${index};`).join(
    "\n",
  );
  const handlers = Array.from(
    { length: 18 },
    (_, index) =>
      `function handler${index}() { ${index === 17 ? "setFlag();" : ""} return value${index}; }`,
  ).join("\n");
  const buttons = Array.from(
    { length: 18 },
    (_, index) => `<button onClick={handler${index}} />`,
  ).join("\n");
  const root = await nf(`
    import { setFlag } from "pkg";
    export function App() {
      ${locals}
      ${handlers}
      return <main>${buttons}</main>;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [{ local: "setFlag", specifier: "pkg", imported: "setFlag" }],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
  ]);
});

test("solid createProjection callback owns its draft and preserves same-callback field readback", async () => {
  const root = await nf(`
    import { createProjection } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const projected = createProjection((draft) => {
        const invoke = () => setFlag();
        draft.run = invoke;
        draft.run();
      }, {});
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createProjection", specifier: "solid-js", imported: "createProjection" },
      { local: "setFlag", specifier: "pkg", imported: "setFlag" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createProjection (envelope)",
  ]);
});

test("createProjection lookalikes and external receivers do not acquire owned-draft writes", async () => {
  const lookalike = await nf(`
    import { createProjection } from "other";
    export function App() {
      createProjection((draft) => { draft.value = 1; }, {});
      return <main />;
    }
  `);
  expect(() =>
    analyzeModule(lookalike, {
      foreignImports: [
        { local: "createProjection", specifier: "other", imported: "createProjection" },
      ],
      grants: [],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );

  const external = await nf(`
    import { createProjection } from "solid-js";
    import { external } from "pkg";
    export function App() {
      createProjection((_draft) => { external.value = 1; }, {});
      return <main />;
    }
  `);
  expect(() =>
    analyzeModule(external, {
      foreignImports: [
        { local: "createProjection", specifier: "solid-js", imported: "createProjection" },
        { local: "external", specifier: "pkg", imported: "external" },
      ],
      grants: [],
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining("local container member assignment"),
    }),
  );

  const capability = await nf(`
    import { createProjection } from "solid-js";
    import { CapabilityRoot as ctx } from "effects-test-capability";
    export function run() {
      createProjection((_draft) => { ctx.db.tasks.value = 1; }, {});
    }
  `);
  const capabilityMod = analyzeModule(capability, {
    capabilityImports: [{ local: "ctx", path: [] }],
    foreignImports: [
      { local: "createProjection", specifier: "solid-js", imported: "createProjection" },
    ],
    grants: [],
  });
  expect(capabilityMod.functions.run!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createProjection (envelope)",
    "writes db.* (envelope)",
  ]);
});

test("owned store setter invokes an imported updater", async () => {
  const root = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { update } from "pkg";
    export function App() {
      const [_value, setValue] = createOptimisticStore({ count: 0 });
      setValue(update);
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      {
        local: "createOptimisticStore",
        specifier: "solid-js",
        imported: "createOptimisticStore",
      },
      { local: "update", specifier: "pkg", imported: "update" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#update (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);
});

test("createProjection returns authority assigned into its owned draft", async () => {
  const root = await nf(`
    import { createProjection } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const projected = createProjection((draft) => { draft.handler = run; }, {});
      projected.handler();
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createProjection", specifier: "solid-js", imported: "createProjection" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createProjection (envelope)",
  ]);
});

test("derived createOptimisticStore returns authority assigned into its owned draft", async () => {
  const root = await nf(`
    import { createOptimisticStore } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [projected] = createOptimisticStore((draft) => { draft.handler = run; }, {});
      projected.handler();
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      {
        local: "createOptimisticStore",
        specifier: "solid-js",
        imported: "createOptimisticStore",
      },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createOptimisticStore (envelope)",
  ]);
});

test("module-scope createSignal and createMemo execute through module-init analysis", async () => {
  const root = await nf(`
    import { createSignal, createMemo } from "solid-js";
    import { fire } from "pkg";
    const [value, setValue] = createSignal(0);
    const projected = createMemo(() => fire());
    export function run() {
      setValue(() => fire);
      value()();
    }
  `);
  expect(root.children.map((node) => node.kind)).toEqual([
    "ImportDecl",
    "ImportDecl",
    "VarDecl",
    "VarDecl",
    "FuncDecl",
  ]);
  const foreignImports = [
    { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
    { local: "createMemo", specifier: "solid-js", imported: "createMemo" },
    { local: "fire", specifier: "pkg", imported: "fire" },
  ];
  const ordinary = analyzeModule(root, { foreignImports, grants: [] });
  expect(ordinary.functions.run!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#fire (envelope)",
  ]);

  const linked = analyzeLinkedModuleFacts(root, {
    modulePath: "src/module-app-state.ts",
    linkedImports: [],
    foreignImports,
    grants: [],
  });
  expect(linked.moduleInitDirect.map(renderEffect)).toEqual([
    "calls foreign:pkg#fire (envelope)",
    "calls foreign:solid-js#createMemo (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
  expect(linked.directFunctions.run!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#fire (envelope)",
  ]);
});

test("createSignal setter owns updater state", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue((previous) => {
        if (previous) setFlag();
        return previous;
      });
      return <main>{value()}</main>;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "setFlag", specifier: "pkg", imported: "setFlag" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#setFlag (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createSignal setter invokes an imported updater", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { update } from "pkg";
    export function App() {
      const [_value, setValue] = createSignal(0);
      setValue(update);
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "update", specifier: "pkg", imported: "update" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#update (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createSignal updater return becomes getter state", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      value()();
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const overwritten = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      const replacement = setValue(0);
      replacement();
      value()();
      return <main />;
    }
  `);
  const overwrittenMod = analyzeModule(overwritten, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(overwrittenMod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("direct signal getter transport preserves invocation timing and later cell values", async () => {
  const storeOnly = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    function keep(read) { const saved = read; }
    export function App() {
      const [value, setValue] = createSignal(0);
      keep(value);
      setValue(() => run);
      return <main />;
    }
  `);
  const immediate = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    function consume(read) { read()(); }
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      consume(value);
      return <main />;
    }
  `);
  const retained = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App(props: { subscribe: (read: () => unknown) => () => void }) {
      const [value, setValue] = createSignal(0);
      props.subscribe(value);
      setValue(() => run);
      return <main />;
    }
  `);
  const options = {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  } as const;

  expect(analyzeModule(storeOnly, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
  expect(analyzeModule(immediate, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
  expect(analyzeModule(retained, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("component-local expose() getter return keeps later subscribe facts without an eager read", async () => {
  const options = {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  } as const;

  const unusedReturn = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [draft, setDraft] = createSignal(0);
      function expose() { return draft; }
      setDraft(() => run);
      expose();
      return <main />;
    }
  `);
  expect(analyzeModule(unusedReturn, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const retained = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App(props: { subscribe: (read: () => unknown) => () => void }) {
      const [draft, setDraft] = createSignal(0);
      function expose() { return draft; }
      props.subscribe(expose());
      setDraft(() => run);
      return <main />;
    }
  `);
  expect(analyzeModule(retained, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);

  const alias = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App(props: { subscribe: (read: () => unknown) => () => void }) {
      const [draft, setDraft] = createSignal(0);
      const getter = draft;
      function expose() { return getter; }
      props.subscribe(expose());
      setDraft(() => run);
      return <main />;
    }
  `);
  expect(analyzeModule(alias, options).functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createSignal updater receives the current sequential state", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      setValue(() => run);
      const replacement = setValue((previous) => {
        previous();
        return 0;
      });
      replacement();
      value()();
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createSignal updater array spread extracts elements from alternative states", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { run } from "pkg";
    export function App(props: { ready: boolean }) {
      const [value, setValue] = createSignal([]);
      if (props.ready) setValue([run]);
      else setValue([]);
      setValue((previous) => [...previous]);
      value()[0]();
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "run", specifier: "pkg", imported: "run" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:pkg#run (envelope)",
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createSignal lookalikes do not acquire getter or setter contracts", async () => {
  const foreign = await nf(`
    import { createSignal } from "other";
    import { setFlag } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      value(() => setFlag());
      return <main />;
    }
  `);
  expect(
    analyzeModule(foreign, {
      foreignImports: [
        { local: "createSignal", specifier: "other", imported: "createSignal" },
        { local: "setFlag", specifier: "pkg", imported: "setFlag" },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual([
    "calls foreign:other#createSignal (envelope)",
    "calls foreign:pkg#setFlag (envelope)",
  ]);

  const aliasedAction = await nf(`
    import { createSignal } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const [value, setValue] = createSignal(0);
      value(() => setFlag());
      return <main />;
    }
  `);
  expect(
    analyzeModule(aliasedAction, {
      foreignImports: [
        { local: "createSignal", specifier: "solid-js", imported: "action" },
        { local: "setFlag", specifier: "pkg", imported: "setFlag" },
      ],
      grants: [],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#setFlag (envelope)", "calls foreign:solid-js#action (envelope)"]);
});

test("createSignal getter does not retain ignored callback arguments", async () => {
  const root = await nf(`
    import { createSignal } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const [value, _setValue] = createSignal(0);
      value(() => setFlag());
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createSignal", specifier: "solid-js", imported: "createSignal" },
      { local: "setFlag", specifier: "pkg", imported: "setFlag" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createSignal (envelope)",
  ]);
});

test("createMemo accessor does not retain ignored callback arguments", async () => {
  const root = await nf(`
    import { createMemo } from "solid-js";
    import { setFlag } from "pkg";
    export function App() {
      const value = createMemo(() => 0);
      value(() => setFlag());
      return <main />;
    }
  `);
  const mod = analyzeModule(root, {
    foreignImports: [
      { local: "createMemo", specifier: "solid-js", imported: "createMemo" },
      { local: "setFlag", specifier: "pkg", imported: "setFlag" },
    ],
    grants: [],
  });
  expect(mod.functions.App!.effects.map(renderEffect)).toEqual([
    "calls foreign:solid-js#createMemo (envelope)",
  ]);
});

test("OptionalChain preserves a grouped Member base receiver and returned callable authority", async () => {
  const root = await nf("() => ([setFlag].at)?.(0)()");
  const sig = analyzeCallableModule(root, { name: "optional-member-base", bindings: RW });
  expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
});

test("grouped OptionalChain member references preserve their receiver", async () => {
  for (const source of ["() => ([setFlag]?.at)(0)()", '() => ([setFlag]?.["at"])(0)()']) {
    const root = await nf(source);
    const sig = analyzeCallableModule(root, { name: "optional-grouped-reference", bindings: RW });
    expect(rendered(sig)).toEqual(["writes node:flag (exact)"]);
  }
});

test("grouped OptionalChain reference boundaries keep same-name and nullish behavior", async () => {
  for (const source of [
    "() => ({ at: setFlag }?.at)()",
    '() => ({ at: setFlag }?.["at"])()',
    "() => [setFlag]?.at(0)()",
  ]) {
    const root = await nf(source);
    expect(
      rendered(
        analyzeCallableModule(root, {
          name: "optional-reference-controls",
          bindings: RW,
        }),
      ),
    ).toEqual(["writes node:flag (exact)"]);
  }

  const nullish = await nf(`
    () => {
      (null?.at)(setFlag);
      (undefined?.[getFlag()])(setFlag);
    }
  `);
  expect(
    analyzeCallableModule(nullish, {
      name: "optional-reference-nullish",
      bindings: RW,
    }).effects,
  ).toEqual([]);
});

test("definite nullish OptionalChain suppresses computed keys and call arguments", async () => {
  const root = await nf(`
    () => {
      null?.[getFlag()];
      undefined?.(setFlag());
    }
  `);
  const sig = analyzeCallableModule(root, { name: "optional-nullish", bindings: RW });
  expect(sig.effects).toEqual([]);
});

test("SwitchStmt later VarDecl shadows an imported same-name case-test callee from entry", async () => {
  await expect(
    nf(`
    import { same } from "pkg";
    export function App() {
      switch (0) {
        case same():
          break;
        case 1:
          const same = 0;
          break;
      }
      return <div id="root" />;
    }
  `),
  ).rejects.toMatchObject({
    code: "KST_COMPONENT_DECLARATION_FORM_INVALID",
    message: expect.stringContaining(
      "component body declaration `same` is used before it is declared",
    ),
  });
});

test("SwitchStmt case tests observe state changes from earlier tests in source order", async () => {
  const assignedFirst = await nf(`
    () => {
      let selected = getFlag;
      switch (0) {
        case (selected = setFlag): break;
        case selected(): break;
      }
    }
  `);
  expect(
    rendered(
      analyzeCallableModule(assignedFirst, {
        name: "switch-test-order-assigned-first",
        bindings: RW,
      }),
    ),
  ).toEqual(["writes node:flag (exact)"]);

  const calledFirst = await nf(`
    () => {
      let selected = getFlag;
      switch (0) {
        case selected(): break;
        case (selected = setFlag): break;
      }
    }
  `);
  expect(
    rendered(
      analyzeCallableModule(calledFirst, {
        name: "switch-test-order-called-first",
        bindings: RW,
      }),
    ),
  ).toEqual(["reads node:flag (exact)"]);
});

test("exact null survives Member, Index, and Cond into optional short-circuit", async () => {
  for (const source of [
    "() => ({ x: null }).x?.[getFlag()]",
    "() => ([null][0])?.(setFlag())",
    "() => (true ? null : null)?.[getFlag()]",
  ]) {
    const root = await nf(source);
    expect(
      analyzeCallableModule(root, {
        name: "optional-derived-null",
        bindings: RW,
      }).effects,
    ).toEqual([]);
  }
});

test("maybe-null OptionalChain retains the active non-null path", async () => {
  const root = await nf("() => (getFlag() ? null : { run: setFlag })?.run()");
  const sig = analyzeCallableModule(root, { name: "optional-maybe-null", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("linked analysis positively retains FunctionExpr, SwitchStmt, and OptionalChain facts", async () => {
  const root = await nf(`
    export let saved = 0;
    export const helper = function () { saved = 1; };
    export function run(flag) {
      switch (flag) {
        case 0:
          helper?.();
          break;
        default:
          return 0;
      }
    }
  `);
  const facts = analyzeLinkedModuleFacts(root, {
    modulePath: "src/linked-effects.ts",
    linkedImports: [],
  });
  expect(facts.directFunctions.helper!.effects.map(renderEffect)).toEqual([
    "writes module:saved (exact)",
  ]);
  expect(facts.directFunctions.run!.effects).toEqual([]);
  expect(facts.lexicalCalls).toContainEqual({
    caller: { kind: "definition", localName: "run" },
    calleeLocalName: "helper",
    mode: "direct-call",
  });
});

test("optional calls remove nullish atoms from the active callback path", async () => {
  for (const source of [
    "() => (getFlag() ? null : function (cb) {})?.(setFlag)",
    "() => (getFlag() ? null : { run: function (cb) {} })?.run(setFlag)",
    "() => (getFlag() ? undefined : function (cb) {})?.(setFlag)",
  ]) {
    const root = await nf(source);
    expect(
      rendered(
        analyzeCallableModule(root, {
          name: "optional-narrowed-active",
          bindings: RW,
        }),
      ),
    ).toEqual(["reads node:flag (exact)"]);
  }
});

test("definite null direct calls evaluate arguments without fabricating callback escape", async () => {
  const bareCallback = await nf("() => (null)(setFlag)");
  expect(
    analyzeCallableModule(bareCallback, {
      name: "null-direct-bare-callback",
      bindings: RW,
    }).effects,
  ).toEqual([]);

  const invokedArgument = await nf("() => (null)(setFlag())");
  expect(
    rendered(
      analyzeCallableModule(invokedArgument, {
        name: "null-direct-invoked-argument",
        bindings: RW,
      }),
    ),
  ).toEqual(["writes node:flag (exact)"]);
});

test("maybe-null zero-argument optional call still reaches the callable arm", async () => {
  const root = await nf("() => (getFlag() ? null : setFlag)?.()");
  const sig = analyzeCallableModule(root, { name: "optional-zero-arg-active", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)", "writes node:flag (exact)"]);
});

test("JSON.stringify retains argument effects and is not folded to a constant", async () => {
  const root = await nf(`
    const renderRows = (value) => JSON.stringify(value);
    const run = () => renderRows(getFlag());
    run
  `);
  const sig = analyzeCallableModule(root, { name: "json-arg", bindings: RW });
  expect(rendered(sig)).toEqual(["reads node:flag (exact)"]);
});

test("an admitted factory-result occurrence is registered without a projected handler node", async () => {
  const modulePath = "src/factory-result.tsx";
  const root = await nf(`
    import { notify } from "notify-package";
    let flag = false;
    function makeHandler() {
      return () => { flag = true; notify(); };
    }
    const handler = makeHandler();
    const root = <button onClick={handler}>Run</button>;
  `);
  const authority = {
    foreignImports: [{ local: "notify", imported: "notify", specifier: "notify-package" }],
    grants: [],
  };

  expect(() => analyzeModule(root, authority)).toThrow(
    expect.objectContaining({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
    }),
  );

  const admittedCallableOccurrences = retainedCallableOccurrences(root, modulePath, [
    "makeHandler",
  ]);
  const effects = analyzeModule(root, {
    ...authority,
    admittedCallableOccurrences,
  });
  expect(effects.functions.makeHandler!.effects.map(renderEffect)).toEqual([
    "calls foreign:notify-package#notify (envelope)",
    "writes module:flag (exact)",
  ]);

  const occurrence = [...admittedCallableOccurrences.facts.values()][0]!.occurrence;
  const owner = root.children.find((node) =>
    declarationLocalNames(node).includes(occurrence.owner.localName),
  )!;
  const callable = occurrence.occurrencePath.reduce((node, index) => node.children[index]!, owner);
  expect(() =>
    analyzeModule(root, {
      ...authority,
      admittedCallableOccurrences,
      liftedHandlerNodes: new Set([callable]),
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "provenance-mismatch" } },
    }),
  );
});

test("equal-content factory results remain distinct admitted occurrences", async () => {
  const modulePath = "src/equal-factories.tsx";
  const root = await nf(`
    let flag = false;
    function leftFactory() { return () => { flag = true; }; }
    function rightFactory() { return () => { flag = true; }; }
    const left = leftFactory();
    const right = rightFactory();
    const root = <main><button id="left-button" onClick={left}>Left</button><button id="right-button" onClick={right}>Right</button></main>;
  `);
  const factoryArrows = root.children
    .filter((node) => node.kind === "FuncDecl")
    .map((node) => node.children[2]!.children[0]!.children[0]!);
  expect(factoryArrows).toHaveLength(2);
  expect(factoryArrows[0]!.id).toBe(factoryArrows[1]!.id);

  expect(() =>
    analyzeModule(root, {
      admittedCallableOccurrences: retainedCallableOccurrences(root, modulePath, ["leftFactory"]),
    }),
  ).toThrow(expect.objectContaining({ code: "KST_UNSUPPORTED_SOURCE_FORM" }));

  expect(
    analyzeModule(root, {
      admittedCallableOccurrences: retainedCallableOccurrences(root, modulePath, [
        "leftFactory",
        "rightFactory",
      ]),
    }).functions,
  ).toMatchObject({
    leftFactory: { effects: [{ kind: "writes", subject: "module:flag", tier: "exact" }] },
    rightFactory: { effects: [{ kind: "writes", subject: "module:flag", tier: "exact" }] },
  });
});
