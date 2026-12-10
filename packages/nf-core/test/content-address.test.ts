import {
  CANONICAL_DIGEST_BYTES,
  CANONICAL_DIGEST_HEX_LENGTH,
  canonicalDigestBytes,
  digestToId,
  hashCanonical,
} from "@karst/crypto";
import { expect, test } from "vitest";

import {
  assignContentIds,
  idPayload,
  isImmutableNfNode,
  isIssuedContentAddressedNode,
  type ContentAddressable,
  type HashBytes,
  type NormNode,
} from "../src/index";

// The one merkle walk behind every `b3:` id.

/** Deterministic stand-in for BLAKE3: canonical bytes folded from the payload. Returns
 *  a FRESH buffer every call. */
const freshHash: HashBytes = (payload) => {
  const out = new Uint8Array(CANONICAL_DIGEST_BYTES);
  for (let i = 0; i < payload.length; i++) {
    const slot = i % CANONICAL_DIGEST_BYTES;
    out[slot] = ((out[slot]! * 31 + payload[i]!) & 0xff) >>> 0;
  }
  return out;
};

/** Same function, but hands back a view into ONE buffer it overwrites on every
 *  call — the shape a reused `hash-wasm` instance is free to have. */
const makeAliasingHash = (): HashBytes => {
  const scratch = new Uint8Array(CANONICAL_DIGEST_BYTES);
  return (payload) => {
    scratch.fill(0);
    for (let i = 0; i < payload.length; i++) {
      const slot = i % CANONICAL_DIGEST_BYTES;
      scratch[slot] = ((scratch[slot]! * 31 + payload[i]!) & 0xff) >>> 0;
    }
    return scratch;
  };
};

/** Two children, so a sibling hashes between one child's digest and the moment
 *  its parent folds that digest in — the window where an aliased buffer bites. */
const tree: ContentAddressable = {
  kind: "Module" as ContentAddressable["kind"],
  atoms: [],
  children: [
    { kind: "NumLit" as ContentAddressable["kind"], atoms: ["1"], children: [] },
    {
      kind: "Unary" as ContentAddressable["kind"],
      atoms: ["-"],
      children: [{ kind: "NumLit" as ContentAddressable["kind"], atoms: ["2"], children: [] }],
    },
  ],
};

test("a hasher that reuses its output buffer still produces the same ids", () => {
  const withFresh = assignContentIds(tree, freshHash);
  const withAliasing = assignContentIds(tree, makeAliasingHash());

  expect(withAliasing.id).toBe(withFresh.id);
  expect(withAliasing.children.map((c) => c.id)).toEqual(withFresh.children.map((c) => c.id));
  expect(withAliasing.children[1]!.children[0]!.id).toBe(withFresh.children[1]!.children[0]!.id);
});

test("the parent hashes exactly the documented payload over its children's digests", () => {
  // Pins that threading the digest up did not change the hash INPUT: the
  // parent's payload is idPayload(kind, atoms, [child digests]) where each
  // child digest is what the hasher returned for that child's own payload.
  const seen: Uint8Array[] = [];
  const recording: HashBytes = (payload) => {
    seen.push(new Uint8Array(payload));
    return freshHash(payload);
  };
  assignContentIds(tree, recording);

  const leaf1 = idPayload("NumLit", ["1"], []);
  const leaf2 = idPayload("NumLit", ["2"], []);
  const unary = idPayload("Unary", ["-"], [freshHash(leaf2)]);
  const root = idPayload("Module", [], [freshHash(leaf1), freshHash(unary)]);

  expect(seen).toEqual([leaf1, leaf2, unary, root]);
});

test("`exported` folds the synthetic atom into the payload, not the output atoms", () => {
  const plain: ContentAddressable = {
    kind: "Decl" as ContentAddressable["kind"],
    atoms: ["x"],
    children: [],
  };
  const exported: ContentAddressable = { ...plain, exported: true };

  const a = assignContentIds(plain, freshHash);
  const b = assignContentIds(exported, freshHash);

  expect(b.id).not.toBe(a.id);
  expect(b.atoms).toEqual(["x"]);
  expect(b.exported).toBe(true);
  expect(a.exported).toBeUndefined();
});

test("a forged input id is ignored and recomputed", () => {
  const input = {
    kind: "NumLit" as ContentAddressable["kind"],
    atoms: ["1"],
    children: [],
    id: `b3:${"f".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  } as ContentAddressable & { readonly id: string };

  const output = assignContentIds(input, freshHash);

  expect(output.id).not.toBe(input.id);
  expect(output.id).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
});

test("named and default exports preserve flag order in the payload and frozen output", () => {
  for (const flags of [
    {},
    { exported: true },
    { defaultExport: true },
    { exported: true, defaultExport: true },
  ] as const) {
    const input: ContentAddressable = { kind: "FuncDecl", atoms: ["f"], children: [], ...flags };
    const seen: Uint8Array[] = [];
    const output = assignContentIds(input, (payload) => {
      seen.push(payload);
      return freshHash(payload);
    });
    expect(seen).toEqual([
      idPayload(
        "FuncDecl",
        [
          "f",
          ...(input.exported === true ? ["export"] : []),
          ...(input.defaultExport === true ? ["export-default"] : []),
        ],
        [],
      ),
    ]);
    expect(output).toEqual({ ...input, id: output.id });
    expect(Object.isFrozen(output)).toBe(true);
    expect(output.atoms).not.toBe(input.atoms);
  }
});

test("reversing distinct children changes only the parent order identity", () => {
  const reversed: ContentAddressable = { ...tree, children: [...tree.children].reverse() };
  const forward = assignContentIds(tree, freshHash);
  const backward = assignContentIds(reversed, freshHash);

  expect(backward.id).not.toBe(forward.id);
  expect(new Set(backward.children.map((child) => child.id))).toEqual(
    new Set(forward.children.map((child) => child.id)),
  );
});

test("the output is a frozen snapshot rather than an alias of input arrays", () => {
  const atoms = ["1"];
  const children: ContentAddressable[] = [];
  const input: ContentAddressable = {
    kind: "NumLit" as ContentAddressable["kind"],
    atoms,
    children,
  };
  const output = assignContentIds(input, freshHash);
  atoms[0] = "2";
  children.push({ kind: "NumLit" as ContentAddressable["kind"], atoms: ["3"], children: [] });

  expect(output.atoms).toEqual(["1"]);
  expect(output.children).toEqual([]);
  expect(Object.isFrozen(output)).toBe(true);
  expect(Object.isFrozen(output.atoms)).toBe(true);
  expect(Object.isFrozen(output.children)).toBe(true);
});

const ca = (
  kind: ContentAddressable["kind"],
  atoms: readonly string[] = [],
  children: readonly ContentAddressable[] = [],
): ContentAddressable => ({ kind, atoms, children });

const contentId = (node: ContentAddressable): string => assignContentIds(node, freshHash).id;

const emptyParamList = ca("ParamList");
const missing = ca("Missing");
const emptyBlock = ca("Block");
const closureChildren = [emptyParamList, missing, emptyBlock, missing];
const ident = (name: string): ContentAddressable => ca("Ident", [name]);
const num = (value: string): ContentAddressable => ca("NumLit", [value]);
const exprStmt = (expr: ContentAddressable): ContentAddressable => ca("ExprStmt", [], [expr]);

const legacyArrow = ca("Arrow", [], closureChildren);
const ordinaryFuncDecl = ca("FuncDecl", ["f"], [...closureChildren, missing]);
const generatorFuncDecl = ca("FuncDecl", ["f", "generator"], [...closureChildren, missing]);
const legacyForOf = ca("ForOf", ["const"], [ident("x"), ident("xs"), emptyBlock]);

// Pinned stand-in ids in the v6 domain with the metadata field empty. Literals, not recomputed by the assertion.
const LEGACY_ARROW_ID = "b3:7aa02df63608665794e98705ad0c04e4";
const LEGACY_FUNC_DECL_ID = "b3:8f33e11178daada1087d811faba5af7d";
const LEGACY_GENERATOR_FUNC_DECL_ID = "b3:c036baefb6b6af14dc0d37669787ee18";
const LEGACY_FOR_OF_ID = "b3:40f3b876402e2cbe04c7da224baa601c";

test("legacy Arrow, FuncDecl, and ForOf keep pinned content ids", () => {
  expect(contentId(legacyArrow)).toBe(LEGACY_ARROW_ID);
  expect(contentId(ordinaryFuncDecl)).toBe(LEGACY_FUNC_DECL_ID);
  expect(contentId(generatorFuncDecl)).toBe(LEGACY_GENERATOR_FUNC_DECL_ID);
  expect(contentId(legacyForOf)).toBe(LEGACY_FOR_OF_ID);
});

test("new async and await markers change identity; absent markers keep the pinned ids", () => {
  expect(contentId(legacyArrow)).toBe(LEGACY_ARROW_ID);
  expect(contentId(ca("Arrow", ["async"], closureChildren))).not.toBe(LEGACY_ARROW_ID);

  expect(contentId(ordinaryFuncDecl)).toBe(LEGACY_FUNC_DECL_ID);
  expect(contentId(generatorFuncDecl)).toBe(LEGACY_GENERATOR_FUNC_DECL_ID);
  const asyncFuncDeclId = contentId(ca("FuncDecl", ["f", "async"], [...closureChildren, missing]));
  const asyncGeneratorFuncDeclId = contentId(
    ca("FuncDecl", ["f", "async-generator"], [...closureChildren, missing]),
  );
  expect(asyncFuncDeclId).not.toBe(LEGACY_FUNC_DECL_ID);
  expect(asyncGeneratorFuncDeclId).not.toBe(LEGACY_FUNC_DECL_ID);
  expect(asyncGeneratorFuncDeclId).not.toBe(LEGACY_GENERATOR_FUNC_DECL_ID);
  expect(asyncFuncDeclId).not.toBe(asyncGeneratorFuncDeclId);

  expect(contentId(legacyForOf)).toBe(LEGACY_FOR_OF_ID);
  expect(
    contentId(ca("ForOf", ["const", "await"], [ident("x"), ident("xs"), emptyBlock])),
  ).not.toBe(LEGACY_FOR_OF_ID);
});

test("FunctionExpr flavor and optional self-name change identity", () => {
  const ordinary = contentId(ca("FunctionExpr", ["ordinary"], closureChildren));
  const generator = contentId(ca("FunctionExpr", ["generator"], closureChildren));
  const asyncExpr = contentId(ca("FunctionExpr", ["async"], closureChildren));
  const asyncGenerator = contentId(ca("FunctionExpr", ["async-generator"], closureChildren));
  const namedOrdinary = contentId(ca("FunctionExpr", ["ordinary", "self"], closureChildren));

  expect(generator).not.toBe(ordinary);
  expect(asyncExpr).not.toBe(ordinary);
  expect(asyncGenerator).not.toBe(ordinary);
  expect(asyncGenerator).not.toBe(generator);
  expect(asyncGenerator).not.toBe(asyncExpr);
  expect(namedOrdinary).not.toBe(ordinary);
});

test("Case/Default, position, clause order, and statement order change identity", () => {
  const stmtA = exprStmt(num("1"));
  const stmtB = exprStmt(num("2"));
  const caseOne = ca("Case", [], [num("1"), stmtA, stmtB]);
  const caseTwo = ca("Case", [], [num("2"), stmtA]);
  const defaultClause = ca("Default", [], [stmtA]);

  expect(contentId(caseOne)).not.toBe(contentId(defaultClause));

  const disc = ident("x");
  expect(contentId(ca("SwitchStmt", [], [disc, caseOne, defaultClause]))).not.toBe(
    contentId(ca("SwitchStmt", [], [disc, defaultClause, caseOne])),
  );
  expect(contentId(ca("SwitchStmt", [], [disc, caseOne, caseTwo]))).not.toBe(
    contentId(ca("SwitchStmt", [], [disc, caseTwo, caseOne])),
  );
  expect(contentId(ca("Case", [], [num("1"), stmtA, stmtB]))).not.toBe(
    contentId(ca("Case", [], [num("1"), stmtB, stmtA])),
  );
});

test("OptionalChain segment kind, mode, content, and grouped boundary change identity", () => {
  const base = ident("a");
  const optionalMemberB = ca("ChainMember", ["optional", "b"]);
  const continuousMemberC = ca("ChainMember", ["continuous", "c"]);
  const optionalMemberC = ca("ChainMember", ["optional", "c"]);
  const memberChain = ca("OptionalChain", [], [base, optionalMemberB]);
  const indexChain = ca("OptionalChain", [], [base, ca("ChainIndex", ["optional"], [num("0")])]);
  const callChain = ca("OptionalChain", [], [base, ca("ChainCall", ["optional"], [missing])]);

  expect(contentId(memberChain)).not.toBe(contentId(indexChain));
  expect(contentId(indexChain)).not.toBe(contentId(callChain));
  expect(contentId(memberChain)).not.toBe(contentId(callChain));

  const continuousTail = ca("OptionalChain", [], [base, optionalMemberB, continuousMemberC]);
  const optionalTail = ca("OptionalChain", [], [base, optionalMemberB, optionalMemberC]);
  expect(contentId(continuousTail)).not.toBe(contentId(optionalTail));

  expect(contentId(memberChain)).not.toBe(
    contentId(ca("OptionalChain", [], [base, ca("ChainMember", ["optional", "d"])])),
  );
  expect(contentId(indexChain)).not.toBe(
    contentId(ca("OptionalChain", [], [base, ca("ChainIndex", ["optional"], [num("1")])])),
  );
  expect(contentId(callChain)).not.toBe(
    contentId(ca("OptionalChain", [], [base, ca("ChainCall", ["optional"], [missing, num("1")])])),
  );

  // (a?.b).c is an outer Member; a?.b.c is one continuous chain.
  expect(contentId(ca("Member", ["c"], [memberChain]))).not.toBe(contentId(continuousTail));
});

/** The merkle definition, recomputed naively: no scratch buffer, no digest stack, no cache. */
const referenceDigest = (node: ContentAddressable, hash: HashBytes): Uint8Array =>
  new Uint8Array(
    hash(
      idPayload(
        node.kind,
        [
          ...node.atoms,
          ...(node.exported === true ? ["export"] : []),
          ...(node.defaultExport === true ? ["export-default"] : []),
        ],
        node.children.map((child) => referenceDigest(child, hash)),
      ),
    ),
  );

const everyNode = (node: NormNode, out: NormNode[] = []): NormNode[] => {
  out.push(node);
  for (const child of node.children) everyNode(child, out);
  return out;
};

const everyInput = (
  node: ContentAddressable,
  out: ContentAddressable[] = [],
): ContentAddressable[] => {
  out.push(node);
  for (const child of node.children) everyInput(child, out);
  return out;
};

/** Repeated leaves, exports, multi-byte and long atoms, and payloads past one 1024-byte chunk. */
const mixedTree: ContentAddressable = ca(
  "Module",
  [],
  [
    ca(
      "FuncDecl",
      ["f"],
      [
        emptyParamList,
        missing,
        ca("Block", [], [exprStmt(ident("x")), exprStmt(ident("x"))]),
        missing,
      ],
    ),
    { ...ca("VarDecl", ["const"], [ident("x"), num("1")]), exported: true },
    { ...ca("FuncDecl", ["g"], closureChildren), defaultExport: true },
    { ...ca("FuncDecl", ["h"]), exported: true, defaultExport: true },
    ca(
      "ExprStmt",
      [],
      [ca("StrLit", ["é🙂"]), ca("StrLit", ["x".repeat(300)]), ca("StrLit", [""]), ca("StrLit")],
    ),
    ca(
      "ArrayLit",
      [],
      Array.from({ length: 80 }, (_, i) => num(String(i % 3))),
    ),
    ca("Missing", ["not-shared"]),
    ident("x"),
    num("x"),
  ],
);

test("every id equals the naive merkle digest, with the canonical hash and a stand-in", () => {
  const canonical: HashBytes = (payload) => canonicalDigestBytes(hashCanonical(payload));
  for (const [output, hash] of [
    [assignContentIds(mixedTree), canonical],
    [assignContentIds(mixedTree, canonical), canonical],
    [assignContentIds(mixedTree, freshHash), freshHash],
    [assignContentIds(mixedTree, makeAliasingHash()), freshHash],
  ] as const) {
    const outputs = everyNode(output);
    const inputs = everyInput(mixedTree);
    expect(outputs).toHaveLength(inputs.length);
    for (const [index, input] of inputs.entries()) {
      expect(outputs[index]!.id).toBe(digestToId(referenceDigest(input, hash)));
      expect(outputs[index]!.atoms).toEqual(input.atoms);
    }
  }
});

test("a repeated leaf is hashed once per walk but every position gets its own frozen node", () => {
  const leafPayload = idPayload("Ident", ["x"], []);
  let leafHashes = 0;
  const output = assignContentIds(mixedTree, (payload) => {
    if (
      payload.length === leafPayload.length &&
      payload.every((byte, i) => byte === leafPayload[i])
    )
      leafHashes++;
    return freshHash(payload);
  });
  const xs = everyNode(output).filter((node) => node.kind === "Ident" && node.atoms[0] === "x");
  expect(xs).toHaveLength(4);
  expect(leafHashes).toBe(1);
  expect(new Set(xs).size).toBe(4);
  expect(new Set(xs.map((node) => node.id)).size).toBe(1);
  for (const node of xs) {
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node.atoms)).toBe(true);
    expect(isIssuedContentAddressedNode(node)).toBe(true);
  }
  // A second walk hashes the leaf again: the cache lives for one call.
  assignContentIds(ident("x"), (payload) => {
    leafHashes++;
    return freshHash(payload);
  });
  expect(leafHashes).toBe(2);
});

test("leaves that differ in kind, atoms or export flags never share an id", () => {
  const ids = [
    ident("x"),
    num("x"),
    ca("StrLit", [""]),
    ca("StrLit"),
    ca("Ident", ["x", "y"]),
    { ...ident("x"), exported: true as const },
    { ...ident("x"), defaultExport: true as const },
    ca("Missing", ["x"]),
    missing,
  ].map(
    (leaf) => assignContentIds(ca("ExprStmt", [], [leaf, ident("x")]), freshHash).children[0]!.id,
  );
  expect(new Set(ids).size).toBe(ids.length);
});

test("only an atomless Missing is the shared node; a Missing with an atom is refused or hashed", () => {
  const [first, second] = assignContentIds(ca("Block", [], [missing, missing]), freshHash).children;
  expect(first).toBe(second);
  const withAtom = assignContentIds(
    ca("Block", [], [ca("Missing", ["x"]), missing]),
    freshHash,
  ).children;
  expect(withAtom[0]).not.toBe(withAtom[1]);
  expect(() =>
    assignContentIds(ca("Missing", [undefined as unknown as string]), freshHash),
  ).toThrow(RangeError);
  expect(() => assignContentIds(ca("Ident", [7 as unknown as string]), freshHash)).toThrow(
    RangeError,
  );
});

test("the issuance mark is not carried by copies or proxies of an issued node", () => {
  const output = assignContentIds(mixedTree, freshHash);
  for (const node of everyNode(output)) expect(isIssuedContentAddressedNode(node)).toBe(true);
  expect(isIssuedContentAddressedNode({ ...output })).toBe(false);
  expect(isIssuedContentAddressedNode(new Proxy(output, {}))).toBe(false);
  expect(isIssuedContentAddressedNode(structuredClone(output))).toBe(false);
  expect(isIssuedContentAddressedNode(JSON.parse(JSON.stringify(output)))).toBe(false);
  expect(isIssuedContentAddressedNode(mixedTree)).toBe(false);
  expect(isIssuedContentAddressedNode(null)).toBe(false);
  expect(isIssuedContentAddressedNode(output.id)).toBe(false);
  // The mark is invisible to reflection, so issued nodes keep their plain data shape.
  expect(Reflect.ownKeys(output)).toEqual(["kind", "atoms", "children", "id"]);
});

test("a frozen view over immutable nodes is immutable; a node that can still change is not", () => {
  const output = assignContentIds(mixedTree, freshHash);
  const func = output.children[0]!;
  const view = (node: NormNode, children: readonly NormNode[]): NormNode =>
    Object.freeze({ ...node, children: Object.freeze([...children]) });
  expect(isImmutableNfNode(output)).toBe(true);
  // A view over issued children, and a view of such a view (a statement rewritten below it).
  expect(isImmutableNfNode(view(output, output.children))).toBe(true);
  expect(isImmutableNfNode(view(output, [view(func, func.children)]))).toBe(true);
  // Unfrozen node, unfrozen children array, or a mutable descendant: not immutable.
  expect(isImmutableNfNode({ ...output })).toBe(false);
  expect(isImmutableNfNode(Object.freeze({ ...output, children: [...output.children] }))).toBe(
    false,
  );
  expect(isImmutableNfNode(view(output, [{ ...func }]))).toBe(false);
  expect(isImmutableNfNode(view(output, [view(func, [{ ...func.children[0]! }])]))).toBe(false);
  expect(isImmutableNfNode(mixedTree)).toBe(false);
});

test("a hash that does not return exactly one canonical digest is refused", () => {
  for (const bad of [
    () => new Uint8Array(CANONICAL_DIGEST_BYTES - 1),
    () => new Uint8Array(CANONICAL_DIGEST_BYTES + 1),
    () => Array.from({ length: CANONICAL_DIGEST_BYTES }, () => 1) as unknown as Uint8Array,
    () => new Uint16Array(CANONICAL_DIGEST_BYTES) as unknown as Uint8Array,
  ]) {
    expect(() => assignContentIds(tree, bad)).toThrow(RangeError);
  }
});

test("a node whose kind or export flag answers differently per read cannot poison the leaf cache", () => {
  const honest = ident("x");
  const alone = assignContentIds(honest, freshHash).id;
  const flipping = <T>(first: T, then: T) => {
    let reads = 0;
    return () => (reads++ === 0 ? first : then);
  };
  const evilKind = { atoms: ["x"], children: [] } as unknown as ContentAddressable;
  Object.defineProperty(evilKind, "kind", { get: flipping<string>("Ident", "NumLit") });
  const evilExport = { kind: "Ident", atoms: ["x"], children: [] } as unknown as ContentAddressable;
  Object.defineProperty(evilExport, "exported", {
    get: flipping<true | undefined>(undefined, true),
  });
  for (const evil of [evilKind, evilExport]) {
    const [first, second] = assignContentIds(ca("Block", [], [evil, honest]), freshHash).children;
    // One read per node: the evil node is hashed, keyed and issued as what it first said it was.
    expect(first!.id).toBe(alone);
    expect(second!.id).toBe(alone);
  }
});
