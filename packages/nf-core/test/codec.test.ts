import { CANONICAL_DIGEST_HEX_LENGTH, canonicalDigestBytes, hashCanonical } from "@karst/crypto";
import { expect, test } from "vitest";

import {
  decode,
  NF_WIRE_VERSION,
  NfWireVersionError,
  deepEqualNode,
  encode,
  encodeToString,
  FUNCTION_FLAVOR_ATOMS,
  validateNode,
  type NormNode,
} from "../src/index";
import { n, tree } from "./helpers";
import { assignContentIds } from "../src/content-address";
import { decodeRetainedNfModule, encodeRetainedNfModule } from "../src/retained-module";

// Wire format v7: interning, merkle dedup, exports, validation.

const constX = n("VarDecl", ["const"], [n("Ident", ["x"]), n("Missing"), n("NumLit", ["1"])]);
const smallModule = n(
  "Module",
  [],
  [
    constX,
    n(
      "ExprStmt",
      [],
      [
        n(
          "Call",
          [],
          [n("Member", ["log"], [n("Ident", ["console"])]), n("Missing"), n("Ident", ["x"])],
        ),
      ],
    ),
  ],
);

const retainedModule = () =>
  assignContentIds(tree(smallModule), (payload) => canonicalDigestBytes(hashCanonical(payload)));

function defaultExportModule(options: { readonly named: boolean }): NormNode {
  return assignContentIds(
    {
      kind: "Module",
      atoms: [],
      children: [
        {
          kind: "FuncDecl",
          atoms: ["main"],
          children: [
            { kind: "ParamList", atoms: [], children: [] },
            { kind: "Missing", atoms: [], children: [] },
            { kind: "Block", atoms: [], children: [] },
            { kind: "Missing", atoms: [], children: [] },
            { kind: "Missing", atoms: [], children: [] },
          ],
          defaultExport: true,
          ...(options.named ? { exported: true as const } : {}),
        },
        { kind: "ExprStmt", atoms: [], children: [{ kind: "NumLit", atoms: ["1"], children: [] }] },
      ],
    },
    (payload) => canonicalDigestBytes(hashCanonical(payload)),
  );
}

test("retained NF recovers the exact canonical module with real merkle identities", () => {
  const module = retainedModule();
  const bytes = encodeRetainedNfModule(module);
  expect(new TextDecoder().decode(bytes)).toBe(encodeToString(module));
  const recovered = decodeRetainedNfModule(bytes, module.id);
  expect(recovered).toEqual(module);
  expect(Object.isFrozen(recovered)).toBe(true);
  expect(Object.isFrozen(recovered.children[0])).toBe(true);
});

test("retained NF shares verified trees across producer, history and restore byte copies", () => {
  const module = retainedModule();
  const published = encodeRetainedNfModule(module);
  expect(decodeRetainedNfModule(published.slice(), module.id)).toBe(module);
  // A first physical decode, without prior producer encoding, is retained too.
  const separate = defaultExportModule({ named: true });
  const stored = new TextEncoder().encode(encodeToString(separate));
  const verified = decodeRetainedNfModule(stored, separate.id);
  expect(decodeRetainedNfModule(Buffer.from(stored), separate.id)).toBe(verified);
  expect(encodeRetainedNfModule(verified)).toEqual(stored);
});

test("retained NF decoded encodings are detached from input and later returned bytes", () => {
  const module = retainedModule();
  const expected = encodeRetainedNfModule(module);
  // A Buffer view catches accidental retention through Buffer.slice().
  const input = Buffer.from(expected);
  const recovered = decodeRetainedNfModule(input, module.id);
  input.fill(0);
  expect(() => decodeRetainedNfModule(input, module.id)).toThrow();
  expect(decodeRetainedNfModule(expected.slice(), module.id)).toBe(recovered);
  const first = encodeRetainedNfModule(recovered);
  expect(first).toEqual(expected);
  first.fill(0);
  expect(encodeRetainedNfModule(recovered)).toEqual(expected);
  expect(decodeRetainedNfModule(expected.slice(), module.id)).toBe(recovered);
  const forged = {
    ...recovered,
    children: [{ ...recovered.children[0]!, atoms: ["let"] }, ...recovered.children.slice(1)],
  };
  expect(() => encodeRetainedNfModule(forged)).toThrow(/identity/);
});

test("retained NF refuses a valid module supplied under another module id", () => {
  const module = retainedModule();
  expect(() =>
    decodeRetainedNfModule(
      encodeRetainedNfModule(module),
      `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    ),
  ).toThrow(/identity/);
});

test("retained NF refuses changed atoms behind unchanged recorded node ids", () => {
  const module = retainedModule();
  const wire = encode(module);
  const changed = { ...wire, strings: wire.strings.map((value) => (value === "1" ? "2" : value)) };
  expect(() =>
    decodeRetainedNfModule(new TextEncoder().encode(JSON.stringify(changed)), module.id),
  ).toThrow(/identity/);
});

test("retained NF refuses forged descendant ids even when the root id is unchanged", () => {
  const module = retainedModule();
  const wire = encode(module);
  const changed = {
    ...wire,
    nodes: wire.nodes.map((row, index) =>
      index === 0 ? [row[0], row[1], row[2], `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`] : row,
    ),
  };
  expect(() =>
    decodeRetainedNfModule(new TextEncoder().encode(JSON.stringify(changed)), module.id),
  ).toThrow(/canonical bytes/);
});

test("retained NF encoding refuses conflicting subtrees hidden behind a repeated content id", () => {
  const repeated = assignContentIds(
    tree(
      n(
        "Module",
        [],
        [n("ExprStmt", [], [n("NumLit", ["1"])]), n("ExprStmt", [], [n("NumLit", ["1"])])],
      ),
    ),
    (payload) => canonicalDigestBytes(hashCanonical(payload)),
  );
  const first = repeated.children[0]!;
  const conflicting = { ...first, children: [{ ...first.children[0]!, atoms: ["2"] }] };
  expect(() => encodeRetainedNfModule({ ...repeated, children: [first, conflicting] })).toThrow(
    /identity/,
  );
});

test("retained NF refuses noncanonical JSON and detached non-module roots", () => {
  const module = retainedModule();
  expect(() =>
    decodeRetainedNfModule(new TextEncoder().encode(`${encodeToString(module)} `), module.id),
  ).toThrow(/canonical bytes/);
  const child = module.children[0]!;
  expect(() =>
    decodeRetainedNfModule(new TextEncoder().encode(encodeToString(child)), child.id),
  ).toThrow(/Module/);
});

test("retained NF eviction preserves values and does not retain oversized wire values", () => {
  const make = (value: string) =>
    assignContentIds(
      {
        kind: "Module",
        atoms: [],
        children: [
          {
            kind: "ExprStmt",
            atoms: [],
            children: [{ kind: "StrLit", atoms: [value], children: [] }],
          },
        ],
      },
      (payload) => canonicalDigestBytes(hashCanonical(payload)),
    );
  const first = make("eviction-first");
  const bytes = encodeRetainedNfModule(first);
  const retained = decodeRetainedNfModule(bytes, first.id);
  for (let i = 0; i < 128; i++) encodeRetainedNfModule(make(`eviction-${i}`));
  const reloaded = decodeRetainedNfModule(bytes, first.id);
  expect(reloaded).not.toBe(retained);
  expect(reloaded).toEqual(first);
  expect(decodeRetainedNfModule(bytes.slice(), first.id)).toBe(reloaded);

  // Two entries below the individual limit still exceed the total byte budget.
  const largeRetained = make("a".repeat(4 * 1024 * 1024));
  const retainedBytes = encodeRetainedNfModule(largeRetained);
  expect(decodeRetainedNfModule(retainedBytes, largeRetained.id)).toBe(largeRetained);
  encodeRetainedNfModule(make("b".repeat(4 * 1024 * 1024)));
  expect(decodeRetainedNfModule(retainedBytes, largeRetained.id)).not.toBe(largeRetained);

  const large = make("x".repeat(8 * 1024 * 1024));
  const largeBytes = encodeRetainedNfModule(large);
  const largeFirst = decodeRetainedNfModule(largeBytes, large.id);
  const largeAgain = decodeRetainedNfModule(largeBytes, large.id);
  expect(largeAgain).not.toBe(largeFirst);
  expect(Buffer.from(encodeRetainedNfModule(largeAgain)).equals(largeBytes)).toBe(true);
});

test("encode → decode round-trips structurally (ids included)", () => {
  const root = tree(smallModule);
  const decoded = decode(encode(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.id).toBe(root.id);
});

test("decode accepts the JSON string form", () => {
  const root = tree(smallModule);
  const decoded = decode(encodeToString(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
});

test("wire preserves the canonical tagged-template node", () => {
  const tagged = n(
    "TaggedTemplate",
    [],
    [n("Ident", ["sql"]), n("Missing"), n("TemplateLit", ["select ", ""], [n("Ident", ["value"])])],
  );
  const root = tree(n("Module", [], [n("ExprStmt", [], [tagged])]));
  const decoded = decode(encode(root));

  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.children[0]!.children[0]!.kind).toBe("TaggedTemplate");
});

test("wire format is versioned", () => {
  const wire = encode(tree(constX));
  expect(wire.nfWireVersion).toBe(11);
  expect(wire.exports).toEqual([]);
});

test("wire v7 round-trips exportedness as sorted direct-module node indices", () => {
  const sameDeclaration = n(
    "VarDecl",
    ["const"],
    [n("Ident", ["same"]), n("Missing"), n("NumLit", ["1"])],
  );
  const root = tree(n("Module", [], [{ ...sameDeclaration, exported: true }, sameDeclaration]));
  const wire = encode(root);
  const exportedIndex = wire.nodes.findIndex((node) => node[3] === root.children[0]!.id);

  expect(exportedIndex).toBeGreaterThanOrEqual(0);
  expect(wire.exports).toEqual([exportedIndex]);
  expect(decode(wire).children.map((child) => child.exported === true)).toEqual([true, false]);
});

test("wire v10 is a hard cut and rejects v9 as another wire version", () => {
  const wire = encode(tree(smallModule));
  expect(() => decode({ ...wire, nfWireVersion: 9 } as never)).toThrowError(
    /KST_MALFORMED_WIRE_INPUT.*unsupported wire version 9/,
  );
  const failure = (() => {
    try {
      decode({ ...wire, nfWireVersion: 9 } as never);
    } catch (error) {
      return error;
    }
  })();
  expect(failure).toBeInstanceOf(NfWireVersionError);
  expect(failure).toMatchObject({ recorded: 9, supported: [NF_WIRE_VERSION] });
  // A version that is not an integer is malformed, not another format.
  expect(() => decode({ ...wire, nfWireVersion: "10" } as never)).toThrowError(
    /unsupported wire version 10/,
  );
  expect(() => decode({ ...wire, nfWireVersion: "10" } as never)).not.toThrowError(
    NfWireVersionError,
  );
});

test.each([
  ["missing", undefined],
  ["not an array", "0"],
  ["fractional", [0.5]],
  ["negative", [-1]],
  ["out of range", [Number.MAX_SAFE_INTEGER]],
  ["duplicate", [0, 0]],
  ["descending", [1, 0]],
] as const)("decode rejects %s export indices → KST_MALFORMED_WIRE_INPUT", (_name, exports) => {
  const wire = encode(tree(smallModule));
  const bad = { ...wire, exports };
  expect(() => decode(bad as never)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("decode rejects exports which do not name exportable direct Module children", () => {
  const module = tree(n("Module", [], [constX, n("ExprStmt", [], [n("NumLit", ["1"])])]));
  const wire = encode(module);
  const rootIndex = wire.root;
  const nestedIndex = wire.nodes.findIndex((node) => wire.strings[node[0]] === "Ident");
  const statementIndex = wire.nodes.findIndex((node) => wire.strings[node[0]] === "ExprStmt");

  for (const index of [rootIndex, nestedIndex, statementIndex]) {
    expect(() => decode({ ...wire, exports: [index] })).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  }
});

test("decode rejects a non-empty export list for a non-Module root", () => {
  const wire = encode(tree(constX));
  expect(() => decode({ ...wire, exports: [wire.root] })).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("encoding is deterministic (byte-identical across calls)", () => {
  const root = tree(smallModule);
  expect(encodeToString(root)).toBe(encodeToString(root));
  expect(encodeToString(root)).toBe(encodeToString(tree(smallModule)));
});

test("identical subtrees are deduplicated in the node table", () => {
  // x + x — the Ident("x") subtree must encode exactly once.
  const dup = n("Binary", ["+"], [n("Ident", ["x"]), n("Ident", ["x"])]);
  const root = tree(n("Module", [], [n("ExprStmt", [], [dup])]));
  const wire = encode(root);
  const identNodes = wire.nodes.filter((node) => wire.strings[node[0]] === "Ident");
  expect(identNodes).toHaveLength(1);
});

test("decoded shared subtrees alias (safe under frozen inputs)", () => {
  const dup = n("Binary", ["+"], [n("Ident", ["x"]), n("Ident", ["x"])]);
  const decoded = decode(encode(tree(n("ExprStmt", [], [dup]))));
  const binary = decoded.children[0]!;
  expect(binary.children[0]).toBe(binary.children[1]);
});

test("strings are interned in first-occurrence order and not duplicated", () => {
  const wire = encode(tree(smallModule));
  expect(new Set(wire.strings).size).toBe(wire.strings.length);
  expect(wire.strings.filter((s) => s === "Ident")).toHaveLength(1);
});

test("decode validates: unknown kind → KST_MALFORMED_WIRE_INPUT", () => {
  const wire = encode(tree(constX));
  const corrupted = {
    ...wire,
    strings: wire.strings.map((s) => (s === "VarDecl" ? "NotAKind" : s)),
  };
  expect(() => decode(corrupted)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("decode validates: atom arity → KST_MALFORMED_WIRE_INPUT", () => {
  // Ident with zero atoms is malformed (kind schema).
  const root = tree(n("ExprStmt", [], [n("Ident", ["x"])]));
  const wire = encode(root);
  const bad = {
    ...wire,
    nodes: wire.nodes.map((node) =>
      wire.strings[node[0]] === "Ident" ? ([node[0], [], node[2], node[3]] as typeof node) : node,
    ),
  };
  expect(() => decode(bad)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("decode validates: child arity → KST_MALFORMED_WIRE_INPUT", () => {
  // Cond requires exactly 3 children.
  const cond = tree(n("Cond", [], [n("Ident", ["a"]), n("NumLit", ["1"]), n("NumLit", ["2"])]));
  const wire = encode(cond);
  const bad = {
    ...wire,
    nodes: wire.nodes.map((node) =>
      wire.strings[node[0]] === "Cond"
        ? ([node[0], node[1], node[2].slice(0, 2), node[3]] as typeof node)
        : node,
    ),
  };
  expect(() => decode(bad)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("decode validates: statement-position slot kinds (If bodies are blocks) → KST_MALFORMED_WIRE_INPUT", () => {
  const bad = tree(n("If", [], [n("Ident", ["c"]), n("Ident", ["notABlock"]), n("Missing")]));
  expect(() => decode(encode(bad))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("decode rejects dangling child indices → KST_MALFORMED_WIRE_INPUT", () => {
  const wire = encode(tree(constX));
  const bad = { ...wire, root: wire.nodes.length + 5 };
  expect(() => decode(bad)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test("validateNode passes well-formed trees and is what decode enforces", () => {
  const root = tree(smallModule);
  expect(() => validateNode(root)).not.toThrow();
});

test("validateNode accepts exportedness only on exportable direct Module children", () => {
  const direct = tree(n("Module", [], [{ ...constX, exported: true }]));
  expect(() => validateNode(direct)).not.toThrow();

  const root = { ...tree(smallModule), exported: true as const };
  expect(() => validateNode(root)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);

  const nested = tree(
    n(
      "Module",
      [],
      [
        n(
          "If",
          [],
          [n("BoolLit", ["true"]), n("Block", [], [{ ...constX, exported: true }]), n("Missing")],
        ),
      ],
    ),
  );
  expect(() => validateNode(nested)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);

  const statement = tree(
    n("Module", [], [{ ...n("ExprStmt", [], [n("NumLit", ["1"])]), exported: true }]),
  );
  expect(() => validateNode(statement)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

test.skip("HRD-268 · encode refuses an exported flag outside a direct Module child instead of dropping it", () => {
  const nested = tree(
    n(
      "Module",
      [],
      [
        n(
          "If",
          [],
          [n("BoolLit", ["true"]), n("Block", [], [{ ...constX, exported: true }]), n("Missing")],
        ),
      ],
    ),
  );

  expect(() => encode(nested)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});

const fnSlots = [n("ParamList"), n("Missing"), n("Block"), n("Missing")] as const;
const identX = n("Ident", ["x"]);
const identXs = n("Ident", ["xs"]);
const num1 = n("NumLit", ["1"]);
const num2 = n("NumLit", ["2"]);

function expectCodecRoundTrip(proto: ReturnType<typeof n>) {
  const root = tree(proto);
  const decoded = decode(encode(root));
  expect(deepEqualNode(decoded, root)).toBe(true);
  expect(decoded.atoms).toEqual([...root.atoms]);
  expect(decoded.children.map((child) => child.id)).toEqual(root.children.map((child) => child.id));
  return decoded;
}

function expectCodecRefuse(proto: ReturnType<typeof n>) {
  const root = tree(proto);
  expect(() => validateNode(root)).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => decode(encode(root))).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
}

test("wire v7 round-trips async Arrow", () => {
  expectCodecRoundTrip(n("Arrow", ["async"], [...fnSlots]));
  expectCodecRoundTrip(n("Arrow", ["async"], [n("ParamList"), n("Missing"), num1, n("Missing")]));
});

test.each(
  FUNCTION_FLAVOR_ATOMS.flatMap((flavor) => [
    [`${flavor} anonymous`, [flavor]] as const,
    [`${flavor} named`, [flavor, "self"]] as const,
  ]),
)("wire v7 round-trips FunctionExpr %s", (_label, atoms) => {
  expectCodecRoundTrip(n("FunctionExpr", atoms, [...fnSlots]));
});

test.each([
  ["async", ["run", "async"]],
  ["async-generator", ["run", "async-generator"]],
] as const)("wire v7 round-trips %s FuncDecl", (_label, atoms) => {
  expectCodecRoundTrip(n("FuncDecl", atoms, [...fnSlots]));
});

test.each([
  ["const", ["const", "await"]],
  ["let", ["let", "await"]],
] as const)("wire v7 round-trips for-await ForOf with %s", (_label, atoms) => {
  expectCodecRoundTrip(n("ForOf", atoms, [identX, identXs, n("Block")]));
});

test("wire v7 round-trips empty and ordered SwitchStmt clauses", () => {
  expectCodecRoundTrip(n("SwitchStmt", [], [identX]));
  expectCodecRoundTrip(n("SwitchStmt", [], [identX, n("Case", [], [num1]), n("Default")]));
  const decoded = expectCodecRoundTrip(
    n(
      "SwitchStmt",
      [],
      [
        identX,
        n("Case", [], [num1, n("Break")]),
        n("Default", [], [n("Break")]),
        n("Case", [], [num2, n("ExprStmt", [], [num2])]),
      ],
    ),
  );
  expect(
    decoded.children
      .slice(1)
      .map((clause) => [clause.kind, clause.children.map((child) => child.kind)]),
  ).toEqual([
    ["Case", ["NumLit", "Break"]],
    ["Default", ["Break"]],
    ["Case", ["NumLit", "ExprStmt"]],
  ]);
});

test("wire v7 round-trips OptionalChain member, index, and call segments", () => {
  expectCodecRoundTrip(
    n(
      "OptionalChain",
      [],
      [identX, n("ChainMember", ["optional", "a"]), n("ChainMember", ["continuous", "b"])],
    ),
  );
  expectCodecRoundTrip(
    n(
      "OptionalChain",
      [],
      [identX, n("ChainIndex", ["optional"], [num1]), n("ChainIndex", ["continuous"], [identXs])],
    ),
  );
  expectCodecRoundTrip(
    n(
      "OptionalChain",
      [],
      [
        identX,
        n("ChainCall", ["optional"], [n("Missing")]),
        n("ChainCall", ["continuous"], [n("Missing"), num1, n("Spread", [], [identXs])]),
      ],
    ),
  );
  const decoded = expectCodecRoundTrip(
    n(
      "OptionalChain",
      [],
      [
        identX,
        n("ChainMember", ["continuous", "method"]),
        n("ChainCall", ["optional"], [n("Missing"), num1]),
        n("ChainIndex", ["optional"], [num2]),
      ],
    ),
  );
  expect(decoded.children.slice(1).map((seg) => [seg.kind, ...seg.atoms])).toEqual([
    ["ChainMember", "continuous", "method"],
    ["ChainCall", "optional"],
    ["ChainIndex", "optional"],
  ]);
});

test.each([
  ["Arrow unknown marker", n("Arrow", ["generator"], [...fnSlots])],
  ["Arrow extra atom", n("Arrow", ["async", "generator"], [...fnSlots])],
  ["FuncDecl unknown marker", n("FuncDecl", ["run", "sync"], [...fnSlots])],
  ["FuncDecl co-occurring markers", n("FuncDecl", ["run", "async", "generator"], [...fnSlots])],
  ["FunctionExpr missing flavor", n("FunctionExpr", [], [...fnSlots])],
  ["FunctionExpr unknown flavor", n("FunctionExpr", ["function"], [...fnSlots])],
  ["FunctionExpr reversed atoms", n("FunctionExpr", ["self", "ordinary"], [...fnSlots])],
  ["FunctionExpr extra atom", n("FunctionExpr", ["ordinary", "self", "extra"], [...fnSlots])],
  ["FunctionExpr reserved self-name", n("FunctionExpr", ["ordinary", "default"], [...fnSlots])],
  ["ForOf unknown marker", n("ForOf", ["const", "async"], [identX, identXs, n("Block")])],
  ["ForOf extra atom", n("ForOf", ["const", "await", "of"], [identX, identXs, n("Block")])],
  ["ForOf await-only arity", n("ForOf", ["await"], [identX, identXs, n("Block")])],
  [
    "ChainMember unknown mode",
    n(
      "OptionalChain",
      [],
      [identX, n("ChainMember", ["optional", "a"]), n("ChainMember", ["maybe", "b"])],
    ),
  ],
  ["ChainMember missing name", n("OptionalChain", [], [identX, n("ChainMember", ["optional"])])],
  [
    "ChainIndex extra atom",
    n("OptionalChain", [], [identX, n("ChainIndex", ["optional", "k"], [num1])]),
  ],
  [
    "ChainCall unknown mode",
    n(
      "OptionalChain",
      [],
      [
        identX,
        n("ChainCall", ["optional"], [n("Missing")]),
        n("ChainCall", ["maybe"], [n("Missing"), num1]),
      ],
    ),
  ],
] as const)("decode validates: invalid %s → KST_MALFORMED_WIRE_INPUT", (_label, proto) => {
  expectCodecRefuse(proto);
});

test.each([
  ["duplicate defaults", n("SwitchStmt", [], [identX, n("Default"), n("Default")])],
  ["case without test", n("SwitchStmt", [], [identX, n("Case")])],
  ["case with statement test", n("SwitchStmt", [], [identX, n("Case", [], [n("Break")])])],
  ["default with expression child", n("SwitchStmt", [], [identX, n("Default", [], [identX])])],
  ["non-clause child", n("SwitchStmt", [], [identX, n("ExprStmt", [], [num1])])],
  ["clause atom", n("SwitchStmt", [], [identX, n("Case", ["case"], [num1])])],
] as const)(
  "decode validates: %s SwitchStmt layout → KST_MALFORMED_WIRE_INPUT",
  (_label, proto) => {
    expectCodecRefuse(proto);
  },
);

test.each([
  ["no optional segment", n("OptionalChain", [], [identX, n("ChainMember", ["continuous", "a"])])],
  ["missing segment", n("OptionalChain", [], [identX])],
  [
    "missing base",
    n(
      "OptionalChain",
      [],
      [n("ChainMember", ["optional", "a"]), n("ChainMember", ["continuous", "b"])],
    ),
  ],
  ["empty children", n("OptionalChain")],
  ["index without key", n("OptionalChain", [], [identX, n("ChainIndex", ["optional"])])],
] as const)("decode validates: OptionalChain %s → KST_MALFORMED_WIRE_INPUT", (_label, proto) => {
  expectCodecRefuse(proto);
});

test.each([
  ["Case", n("Case", [], [num1])],
  ["Default", n("Default")],
  ["ChainMember", n("ChainMember", ["optional", "a"])],
  ["ChainIndex", n("ChainIndex", ["optional"], [num1])],
  ["ChainCall", n("ChainCall", ["optional"], [n("Missing")])],
] as const)("decode validates: orphan %s root → KST_MALFORMED_WIRE_INPUT", (_label, proto) => {
  expectCodecRefuse(proto);
});

test("decode/validate retain identity-bearing atoms and child order", () => {
  const decoded = expectCodecRoundTrip(
    n(
      "Module",
      [],
      [
        n("FuncDecl", ["load", "async"], [...fnSlots]),
        n("FuncDecl", ["gen", "async-generator"], [...fnSlots]),
        n("ForOf", ["const", "await"], [identX, identXs, n("Block")]),
        n(
          "SwitchStmt",
          [],
          [
            identX,
            n("Case", [], [num1, n("Break")]),
            n("Default", [], [n("Break")]),
            n("Case", [], [num2, n("Break")]),
          ],
        ),
        n("ExprStmt", [], [n("Arrow", ["async"], [...fnSlots])]),
        n("ExprStmt", [], [n("FunctionExpr", ["async-generator", "self"], [...fnSlots])]),
        n(
          "ExprStmt",
          [],
          [
            n(
              "OptionalChain",
              [],
              [
                identX,
                n("ChainMember", ["optional", "a"]),
                n("ChainIndex", ["continuous"], [num1]),
                n("ChainCall", ["optional"], [n("Missing"), num2]),
              ],
            ),
          ],
        ),
      ],
    ),
  );

  expect(decoded.children.map((child) => [child.kind, ...child.atoms])).toEqual([
    ["FuncDecl", "load", "async"],
    ["FuncDecl", "gen", "async-generator"],
    ["ForOf", "const", "await"],
    ["SwitchStmt"],
    ["ExprStmt"],
    ["ExprStmt"],
    ["ExprStmt"],
  ]);
  expect(decoded.children[3]!.children.slice(1).map((clause) => clause.kind)).toEqual([
    "Case",
    "Default",
    "Case",
  ]);
  expect(decoded.children[4]!.children[0]!.atoms).toEqual(["async"]);
  expect(decoded.children[5]!.children[0]!.atoms).toEqual(["async-generator", "self"]);
  expect(
    decoded.children[6]!.children[0]!.children.slice(1).map((seg) => [seg.kind, ...seg.atoms]),
  ).toEqual([
    ["ChainMember", "optional", "a"],
    ["ChainIndex", "continuous"],
    ["ChainCall", "optional"],
  ]);

  const switchRoot = tree(
    n("SwitchStmt", [], [identX, n("Case", [], [num1]), n("Case", [], [num2])]),
  );
  const switchWire = encode(switchRoot);
  const swappedSwitch = decode({
    ...switchWire,
    nodes: switchWire.nodes.map((node) => {
      if (switchWire.strings[node[0]] !== "SwitchStmt") return node;
      const [disc, first, second] = node[2];
      return [node[0], node[1], [disc, second, first], node[3]] as typeof node;
    }),
  });
  expect(swappedSwitch.children[1]!.children[0]!.atoms[0]).toBe("2");
  expect(swappedSwitch.children[2]!.children[0]!.atoms[0]).toBe("1");

  const chainRoot = tree(
    n(
      "OptionalChain",
      [],
      [identX, n("ChainMember", ["optional", "a"]), n("ChainMember", ["optional", "b"])],
    ),
  );
  const chainWire = encode(chainRoot);
  const swappedChain = decode({
    ...chainWire,
    nodes: chainWire.nodes.map((node) => {
      if (chainWire.strings[node[0]] !== "OptionalChain") return node;
      const [base, first, second] = node[2];
      return [node[0], node[1], [base, second, first], node[3]] as typeof node;
    }),
  });
  expect(swappedChain.children[1]!.atoms[1]).toBe("b");
  expect(swappedChain.children[2]!.atoms[1]).toBe("a");

  const arrowRoot = tree(n("Arrow", ["async"], [...fnSlots]));
  const arrowWire = encode(arrowRoot);
  const extraAtomIdx = arrowWire.strings.length;
  expect(() =>
    decode({
      ...arrowWire,
      strings: [...arrowWire.strings, "generator"],
      nodes: arrowWire.nodes.map((node) =>
        arrowWire.strings[node[0]] === "Arrow"
          ? ([node[0], [...node[1], extraAtomIdx], node[2], node[3]] as typeof node)
          : node,
      ),
    }),
  ).toThrowError(/KST_MALFORMED_WIRE_INPUT/);
});
