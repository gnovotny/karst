import { beforeAll, describe, expect, test } from "vitest";
import {
  IrError,
  KINDS,
  canonicalInstanceJsonV1,
  validateNode,
  makeNode,
  type JsonValue,
  type NormKind,
  type NormNode,
} from "@karst/nf-core";
import {
  KIND_SCHEMA,
  allowedKinds,
  grammarAccepts,
  type AtomGrammar,
  type ChildField,
  type KindDecl,
} from "@karst/nf-core/kind-schema";

import { buildKindCorpus, synth, type CorpusRoot } from "./support/kind-corpus";

// The generated validator per kind: every kind is reached
// by the normalize and codec fixtures and admitted there, and mutations of each kind's fixture
// nodes that break its declared shape are refused with KST_MALFORMED_WIRE_INPUT through `validateNode`. Before
// `SPEC` was deleted, a differential over 9,076,968 local and 19,160 whole-tree verdicts showed
// the generated validator accepting and refusing exactly what `SPEC` did.

interface Occurrence {
  readonly node: NormNode;
  readonly root: NormNode;
  readonly path: readonly number[];
  readonly rootSize: number;
}

const subtreeSize = (node: NormNode): number =>
  node.children.reduce((sum, c) => sum + subtreeSize(c), 1);

/** Per kind, the occurrences of its smallest distinct (atom count, child count) forms, up to three. */
function occurrencesByKind(roots: readonly CorpusRoot[]): Map<NormKind, Occurrence[]> {
  const all: Occurrence[] = [];
  for (const { root } of roots) {
    const rootSize = subtreeSize(root);
    const walk = (node: NormNode, path: number[]): void => {
      all.push({ node, root, path: [...path], rootSize });
      node.children.forEach((c, i) => walk(c, [...path, i]));
    };
    walk(root, []);
  }
  all.sort((a, b) => subtreeSize(a.node) - subtreeSize(b.node) || a.rootSize - b.rootSize);
  const byKind = new Map<NormKind, Occurrence[]>();
  const form = (n: NormNode) => `${n.atoms.length}:${n.children.length}`;
  for (const occurrence of all) {
    const list = byKind.get(occurrence.node.kind) ?? [];
    if (list.length < 3 && !list.some((o) => form(o.node) === form(occurrence.node)))
      list.push(occurrence);
    byKind.set(occurrence.node.kind, list);
  }
  return byKind;
}

const withChildren = (node: NormNode, children: readonly NormNode[]): NormNode => ({
  ...node,
  children,
});
const withAtoms = (node: NormNode, atoms: readonly string[]): NormNode => ({ ...node, atoms });

const replaceAt = (root: NormNode, path: readonly number[], replacement: NormNode): NormNode => {
  if (path.length === 0) return replacement;
  const [head, ...rest] = path;
  return withChildren(
    root,
    root.children.map((c, i) => (i === head ? replaceAt(c, rest, replacement) : c)),
  );
};

/** No field of any kind admits a Module child. */
const MODULE_CHILD = synth("Module", []);

/** The stored child count of a kind without a list field (absent fields store `Missing`). */
const fixedArity = (decl: KindDecl): number | undefined =>
  decl.childFields.some((f) => f.card === "list") ? undefined : decl.childFields.length;

/** Well-formed nodes used as children of kinds a field does not admit. */
const FOREIGN_CHILDREN: readonly NormNode[] = [
  synth("NumLit", ["1"]),
  synth("Block", []),
  synth("TypeAnn", [], [synth("TypeKeyword", ["string"])]),
];

/** The declared field each stored child fills (schema layouts). */
function childFieldsByPosition(decl: KindDecl, count: number): readonly ChildField[] {
  const out: ChildField[] = [];
  for (const field of decl.childFields) {
    if (field.card === "list") while (out.length < count) out.push(field);
    else out.push(field);
  }
  return out;
}

/** The grammar each stored atom of a declared-atom kind is read with, as the generated checks read it. */
function atomGrammarsByPosition(
  decl: KindDecl,
  atoms: readonly string[],
): readonly (AtomGrammar | undefined)[] {
  const out: (AtomGrammar | undefined)[] = [];
  for (const field of decl.atomFields) {
    const members = field.tuple ?? [{ name: field.name, grammar: field.grammar! }];
    const present = () =>
      out.length < atoms.length && grammarAccepts(members[0]!.grammar, atoms[out.length]!);
    if (field.card === "one") out.push(field.grammar);
    else if (field.card === "optional") {
      if (present()) for (const member of members) out.push(member.grammar);
    } else {
      while (out.length < atoms.length) for (const member of members) out.push(member.grammar);
    }
  }
  return out;
}

/** "class" is outside every literal set below and is not a binding name. */
const NON_MEMBER_ATOM = "class";
const closedGrammar = (grammar: AtomGrammar | undefined): boolean =>
  grammar === "bindingName" ||
  (typeof grammar === "object" &&
    !Array.isArray(grammar) &&
    "oneOf" in grammar &&
    !(grammar as { readonly oneOf: readonly string[] }).oneOf.includes(NON_MEMBER_ATOM));

/**
 * Mutations every kind's declaration refuses: a Module child inserted or substituted anywhere;
 * an atom appended where the last atom field is required; the atoms dropped where the first field
 * is required; a child dropped from a fixed-arity kind. For declared layouts also: each child
 * replaced by a well-formed node of a kind its field does not admit, and each literal or
 * binding-name atom replaced by a non-member.
 */
function* refusedMutations(
  node: NormNode,
): Generator<{ readonly label: string; readonly node: NormNode }> {
  const decl = KIND_SCHEMA[node.kind];
  const cs = node.children;
  yield { label: "Module child first", node: withChildren(node, [MODULE_CHILD, ...cs]) };
  yield { label: "Module child last", node: withChildren(node, [...cs, MODULE_CHILD]) };
  for (let i = 0; i < cs.length; i += 1) {
    yield {
      label: `child ${i} replaced by Module`,
      node: withChildren(
        node,
        cs.map((c, j) => (j === i ? MODULE_CHILD : c)),
      ),
    };
  }
  const lastAtom = decl.atomFields.at(-1);
  if (lastAtom === undefined || lastAtom.card === "one") {
    yield { label: "atom appended", node: withAtoms(node, [...node.atoms, "\u0000"]) };
  }
  if (decl.atomFields[0]?.card === "one" && node.atoms.length > 0) {
    yield { label: "atoms dropped", node: withAtoms(node, []) };
  }
  const fields = childFieldsByPosition(decl, cs.length);
  for (let i = 0; i < cs.length; i += 1) {
    const admitted = new Set(allowedKinds(fields[i]!.allow));
    // `Missing` fills an absent optional field, so it is no foreign child there.
    if (fields[i]!.card === "optional") admitted.add("Missing");
    for (const foreign of FOREIGN_CHILDREN.filter((f) => !admitted.has(f.kind)).slice(0, 2)) {
      yield {
        label: `child ${i} (${fields[i]!.name}) replaced by ${foreign.kind}`,
        node: withChildren(
          node,
          cs.map((c, j) => (j === i ? foreign : c)),
        ),
      };
    }
  }
  const grammars = atomGrammarsByPosition(decl, node.atoms);
  for (let i = 0; i < node.atoms.length; i += 1) {
    if (!closedGrammar(grammars[i])) continue;
    yield {
      label: `atom ${i} replaced by ${JSON.stringify(NON_MEMBER_ATOM)}`,
      node: withAtoms(
        node,
        node.atoms.map((a, j) => (j === i ? NON_MEMBER_ATOM : a)),
      ),
    };
  }
  const arity = fixedArity(decl);
  if (arity !== undefined && arity > 0 && cs.length === arity) {
    for (let i = 0; i < cs.length; i += 1) {
      yield {
        label: `child ${i} dropped`,
        node: withChildren(
          node,
          cs.filter((_, j) => j !== i),
        ),
      };
    }
  }
}

const refusalOf = (root: NormNode): string | null => {
  try {
    validateNode(root);
    return null;
  } catch (error) {
    return error instanceof IrError ? error.message : `not an IrError: ${String(error)}`;
  }
};

describe("generated validator per kind", () => {
  let roots: CorpusRoot[] = [];
  let byKind = new Map<NormKind, Occurrence[]>();

  beforeAll(async () => {
    ({ roots } = await buildKindCorpus());
    byKind = occurrencesByKind(roots);
  }, 120_000);

  test("the corpus reaches every kind and validateNode admits every root", () => {
    expect(KINDS.filter((kind) => !byKind.has(kind))).toEqual([]);
    for (const { label, root } of roots) expect(refusalOf(root), label).toBeNull();
  });

  test.each([...KINDS])(
    "%s: shape-breaking mutations of its fixture nodes refuse KST_MALFORMED_WIRE_INPUT",
    (kind) => {
      let refused = 0;
      let foreignChildren = 0;
      let hasChildren = false;
      for (const occurrence of byKind.get(kind) ?? []) {
        hasChildren ||= occurrence.node.children.length > 0;
        for (const mutation of refusedMutations(occurrence.node)) {
          const verdict = refusalOf(replaceAt(occurrence.root, occurrence.path, mutation.node));
          expect(
            verdict,
            `${kind} ${mutation.label} in [${occurrence.node.atoms.join(", ")}]`,
          ).toMatch(
            kind === "Instance" || kind === "InstanceMember"
              ? /^KST_TEMPLATE_INSTANCE_MARKER_INVALID: /u
              : kind === "Assembly"
                ? /^KST_ASSEMBLY_RECORD_INVALID: /u
                : /^KST_MALFORMED_WIRE_INPUT: /u,
          );
          refused += 1;
          if (/^child \d+ \(.*\) replaced by /u.test(mutation.label)) foreignChildren += 1;
        }
      }
      expect(refused).toBeGreaterThan(0);
      if (hasChildren) expect(foreignChildren).toBeGreaterThan(0);
    },
  );
});

test("malformed and redundant empty instance JSON refuse the catalog code", () => {
  const atoms = ["i:valid", "library:RecordList", `v:${"a".repeat(32)}`, `b3:${"b".repeat(32)}`];
  for (const data of [
    "{",
    '{"fills":{}}',
    '{"fills":{"child":{"kind":"child-template","item":"library:RecordList","fills":{}}}}',
  ]) {
    expect(() => makeNode("Instance", [...atoms, data], [])).toThrowError(
      expect.objectContaining({ code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID" }),
    );
  }
  expect(() => makeNode("Instance", atoms, [])).not.toThrow();
});

test("malformed assembly backlinks and overrides refuse the catalog code", () => {
  const atoms = ["i:list", "library:RecordList", `v:${"a".repeat(32)}`, `b3:${"b".repeat(32)}`];
  const assembly = { id: "a:k3f9a", part: "list" };
  const node = (data: Readonly<Record<string, JsonValue>>) =>
    makeNode("Instance", [...atoms, canonicalInstanceJsonV1({ fills: {}, ...data })], []);
  const overrides = {
    "root/titleField": { base: "name", value: "email" },
    "c:abc123/label": { value: "Open" },
  };
  expect(() => node({ assembly, overrides })).not.toThrow();
  // No part key is special: `main` is one more part.
  expect(() => node({ assembly: { ...assembly, part: "main" } })).not.toThrow();
  const refused: readonly (readonly [string, Readonly<Record<string, JsonValue>>])[] = [
    ["shared parameters on a backlink", { assembly: { ...assembly, params: {} } }],
    ["a membership map on a backlink", { assembly: { ...assembly, parts: {} } }],
    ["blueprint provenance on a backlink", { assembly: { ...assembly, name: "MasterDetail" } }],
    ["backlink without a part", { assembly: { id: assembly.id } }],
    ["backlink with an empty part", { assembly: { ...assembly, part: "" } }],
    ["assembly id without the a: prefix", { assembly: { ...assembly, id: "i:list" } }],
    [
      "the retired blueprint field",
      {
        blueprint: {
          name: "MasterDetail",
          version: `v:${"c".repeat(32)}`,
          group: "g:main",
          part: "list",
        },
      },
    ],
    ["override address without a member key", { overrides: { titleField: { value: "email" } } }],
    [
      "override address with an invalid member key",
      { overrides: { "child/titleField": { value: "email" } } },
    ],
    ["override without value", { overrides: { "root/titleField": { base: "name" } } }],
    [
      "override with an extra key",
      { overrides: { "root/titleField": { value: "email", pinned: true } } },
    ],
    ["override that is not an object", { overrides: { "root/titleField": "email" } }],
  ];
  for (const [label, data] of refused) {
    expect(() => node(JSON.parse(JSON.stringify(data))), label).toThrowError(
      expect.objectContaining({ code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID" }),
    );
  }
});

describe("class declaration rules", () => {
  const missing = synth("Missing", []);
  const fn = (body: readonly NormNode[], params: readonly NormNode[] = []): NormNode =>
    synth(
      "FunctionExpr",
      ["ordinary"],
      [synth("ParamList", [], params), missing, synth("Block", [], body), missing],
    );
  const stmt = (expression: NormNode): NormNode => synth("ExprStmt", [], [expression]);
  const superCall = (): NormNode => stmt(synth("Call", [], [synth("Super", []), missing]));
  const superRead = (): NormNode => stmt(synth("Member", ["x"], [synth("Super", [])]));
  const arrow = (body: readonly NormNode[]): NormNode =>
    synth("Arrow", [], [synth("ParamList", []), missing, synth("Block", [], body), missing]);
  const iife = (callee: NormNode): NormNode => stmt(synth("Call", [], [callee, missing]));
  const ctor = (body: readonly NormNode[]): NormNode => synth("ClassConstructor", [], [fn(body)]);
  const method = (body: readonly NormNode[], role = "method", params: readonly NormNode[] = []) =>
    synth("ClassMethod", ["m", role], [fn(body, params)]);
  const field = (atoms: readonly string[], type: NormNode, value: NormNode): NormNode =>
    synth("ClassField", atoms, [type, value]);
  const cls = (members: readonly NormNode[], heritage: NormNode = missing): NormNode =>
    synth("ClassDecl", ["C"], [heritage, missing, missing, missing, ...members]);
  const derived = (members: readonly NormNode[]): NormNode =>
    cls(members, synth("Ident", ["Base"]));
  const moduleOf = (...statements: readonly NormNode[]): NormNode =>
    synth("Module", [], statements);
  const param = synth("Param", ["v"], [missing, missing]);
  const numberType = synth("TypeAnn", [], [synth("TypeKeyword", ["number"])]);

  test("admits super calls and reads in their placements", () => {
    const admitted = [
      derived([ctor([superCall(), superRead(), iife(arrow([superCall()]))])]),
      cls([method([superRead(), iife(arrow([superRead()]))])]),
      cls([field(["f"], missing, synth("Member", ["x"], [synth("Super", [])]))]),
      cls([], synth("Member", ["Base"], [synth("Member", ["ns"], [synth("Ident", ["lib"])])])),
      cls([method([], "get"), method([], "set", [param])]),
      cls([
        field(["f", "definite"], numberType, missing),
        field(["g", "optional"], missing, missing),
      ]),
    ];
    for (const root of admitted) expect(refusalOf(moduleOf(root))).toBeNull();
  });

  test("refuses Super outside its placements", () => {
    const outside = /^KST_MALFORMED_WIRE_INPUT: Super is legal only as/u;
    const refused = [
      // `super()` outside a derived class's constructor.
      cls([ctor([superCall()])]),
      derived([method([superCall()])]),
      derived([field(["f"], missing, synth("Call", [], [synth("Super", []), missing]))]),
      // A nested non-arrow function closes the place.
      derived([ctor([iife(fn([superCall()]))])]),
      cls([method([iife(fn([superRead()]))])]),
      // Not a call's callee or a member read's object.
      cls([method([stmt(synth("Super", []))])]),
      cls([
        method([stmt(synth("Call", [], [synth("Ident", ["f"]), missing, synth("Super", [])]))]),
      ]),
    ];
    for (const root of refused) expect(refusalOf(moduleOf(root))).toMatch(outside);
    expect(refusalOf(moduleOf(superRead()))).toMatch(outside);
  });

  test("refuses Super as an assignment target's object", () => {
    const target = synth("Member", ["x"], [synth("Super", [])]);
    for (const write of [
      synth("Assign", ["="], [target, synth("NumLit", ["1"])]),
      synth("Update", ["++", "postfix"], [target]),
    ]) {
      expect(refusalOf(moduleOf(cls([method([stmt(write)])])))).toMatch(
        /^KST_MALFORMED_WIRE_INPUT: Super is never an assignment target's object/u,
      );
    }
    // A destructuring pattern's leaves are writes too: `[super.x]`, `[super.x = 1]`,
    // `[...super.x]` and `({ a: super.x })`.
    for (const pattern of [
      synth("AssignArrayPattern", [], [target]),
      synth(
        "AssignArrayPattern",
        [],
        [synth("AssignDefault", [], [target, synth("NumLit", ["1"])])],
      ),
      synth("AssignArrayPattern", [], [synth("AssignRest", [], [target])]),
      synth("AssignObjectPattern", [], [synth("AssignPatternProp", ["a"], [target, missing])]),
    ]) {
      const write = synth("Assign", ["="], [pattern, synth("ArrayLit", [], [])]);
      expect(refusalOf(moduleOf(cls([method([stmt(write)])])))).toMatch(
        /^KST_MALFORMED_WIRE_INPUT: Super is never an assignment target's object/u,
      );
    }
  });

  test("refuses call heritage", () => {
    const call = synth("Call", [], [synth("Ident", ["mixin"]), missing, synth("Ident", ["Base"])]);
    expect(refusalOf(moduleOf(cls([], call)))).toMatch(/^KST_MALFORMED_WIRE_INPUT: /u);
    expect(refusalOf(moduleOf(cls([], synth("Member", ["Base"], [call]))))).toMatch(
      /^KST_MALFORMED_WIRE_INPUT: structural rule violated for ClassDecl/u,
    );
  });

  test("refuses a second constructor", () => {
    expect(refusalOf(moduleOf(cls([ctor([]), ctor([])])))).toMatch(
      /^KST_MALFORMED_WIRE_INPUT: structural rule violated for ClassDecl/u,
    );
  });

  test("refuses a class below module top level", () => {
    expect(refusalOf(moduleOf(synth("Block", [], [cls([])])))).toMatch(
      /^KST_MALFORMED_WIRE_INPUT: ClassDecl is legal only as a direct Module statement/u,
    );
  });

  test("refuses accessor arity, a valued definite field and reserved member names", () => {
    const refused = [
      cls([method([], "get", [param])]),
      cls([method([], "set")]),
      cls([field(["f", "definite"], numberType, synth("NumLit", ["1"]))]),
      cls([field(["f", "definite"], missing, missing)]),
      cls([synth("ClassMethod", ["constructor", "method"], [fn([])])]),
      cls([field(["constructor"], missing, missing)]),
      cls([synth("ClassMethod", ["prototype", "method", "static"], [fn([])])]),
    ];
    for (const root of refused)
      expect(refusalOf(moduleOf(root))).toMatch(
        /^KST_MALFORMED_WIRE_INPUT: structural rule violated for Class/u,
      );
    expect(
      refusalOf(
        moduleOf(cls([synth("ClassMethod", ["constructor", "method", "static"], [fn([])])])),
      ),
    ).toBeNull();
  });
});

// No reader models a block's type scope, so a type declared below module top level may not reuse a
// module-scope type name; a `declare global` declaration is global and may.
describe("block-level and global type declarations", () => {
  const missing = synth("Missing", []);
  const numberType = synth("TypeAnn", [], [synth("TypeKeyword", ["number"])]);
  const alias = (name: string): NormNode =>
    synth("TypeAliasDecl", [name], [numberType, missing, missing]);
  const fn = (...body: readonly NormNode[]): NormNode =>
    synth("FuncDecl", ["f"], [synth("ParamList", []), missing, synth("Block", [], body), missing]);
  const moduleOf = (...statements: readonly NormNode[]): NormNode =>
    synth("Module", [], statements);
  const global = (...declarations: readonly NormNode[]): NormNode =>
    synth("GlobalAugmentation", [], declarations);

  test("a block-level type may not reuse a module-scope type name", () => {
    expect(refusalOf(moduleOf(alias("N"), fn(alias("M"))))).toBeNull();
    expect(refusalOf(moduleOf(alias("N"), fn(alias("N"))))).toMatch(
      /^KST_MALFORMED_WIRE_INPUT: a type declared below module top level may not reuse the module-scope type name N/u,
    );
    expect(refusalOf(moduleOf(alias("N"), global(alias("N"))))).toBeNull();
  });

  test("declare global stands only as a direct Module statement", () => {
    const ambient = synth("AmbientVar", ["var", "depth"], [numberType]);
    expect(refusalOf(moduleOf(global(ambient, alias("G"))))).toBeNull();
    expect(refusalOf(moduleOf(fn(global(ambient))))).toMatch(
      /^KST_MALFORMED_WIRE_INPUT: GlobalAugmentation is legal only as a direct Module statement/u,
    );
  });
});
