import {
  CANONICAL_DIGEST_HEX_LENGTH,
  hashCanonicalId,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  uvarint,
} from "@karst/crypto";
import {
  AUTHORED_CONTROL_FLOW_BINDINGS,
  AUTHORED_DECLARATION_NORM_KINDS,
  AUTHORED_ELEMENT_HEAD_KINDS,
  AUTHORED_NF_CHILD_ROLES,
  AUTHORED_NF_CHILD_ROLES_BY_KIND,
  AUTHORED_NORM_KINDS,
  AUTHORED_SITE_CONTAINER_KINDS,
  AUTHORED_SITE_ROW_KINDS,
  AUTHORED_STATEMENT_NORM_KINDS,
  AuthoredSiteRosterError,
  authoredSiteRoster,
  authoredSiteRosterDecodeStepsV1,
  authoredSiteRosterSuccessorV1,
  decodeAuthoredSiteAddress,
  decodeAuthoredSiteRef,
  decodeAuthoredSiteRoster,
  decodeAuthoredSiteRosterIndexV1,
  decodeAuthoredSiteRosterPartV1,
  encodeAuthoredSiteAddress,
  encodeAuthoredSiteRef,
  encodeAuthoredSiteRosterIndexV1,
  authoredSiteRosterContentIdV1,
  authoredSiteRosterTreeV1,
  isIssuedAuthoredSiteRosterPartV1,
  partTreeNodeBytesV1,
  partTreeObjectsV1,
  partTreeRefV1,
  encodeAuthoredSiteRoster,
  encodeAuthoredSiteRosterPayload,
  decodeSourceAuthoredSiteRosterV1,
  formatAuthoredDeclarationRef,
  formatAuthoredSiteHandle,
  formatAuthoredSiteRef,
  authoredSiteHandleTag,
  isAuthoredSiteHandleBase,
  joinAuthoredSiteHandle,
  programAuthoredSiteRosterV1,
  parseAuthoredSiteHandle,
  splitAuthoredSiteHandle,
  resolveAuthoredSiteAddress,
  validateAuthoredSiteRoster,
  validateSourceAuthoredSiteRosterV1,
  isCanonicalAuthoredSiteRosterV1,
  type AuthoredDeclarationRef,
  type AuthoredNfPathStep,
  type AuthoredSiteRef,
  type AuthoredSiteRosterPayloadV1,
  type AuthoredSiteRosterRow,
  type SourceAuthoredSiteRosterV1,
} from "@karst/atlas";
import { describe, expect, test } from "vitest";

const digest = (digit: string): `b3:${string}` => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const normalized = (digit: string): `npr2_b3:${string}` =>
  `npr2_b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const APP = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
} as const satisfies AuthoredDeclarationRef);
const BUTTON = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "Button",
} as const satisfies AuthoredDeclarationRef);

const moduleRef = (siteId: string): AuthoredSiteRef => ({
  container: { kind: "module", modulePath: "src/app.tsx" },
  siteId,
});
const appRef = (siteId: string): AuthoredSiteRef => ({
  container: { kind: "declaration", declaration: APP },
  siteId,
});
const step = (
  parentKind: AuthoredNfPathStep["parentKind"],
  role: AuthoredNfPathStep["role"],
  index: number,
): AuthoredNfPathStep => ({ parentKind, role, index });

const m0 = [step("Module", "statement", 0)] as const;
const m1 = [step("Module", "statement", 1)] as const;
const m2 = [step("Module", "statement", 2)] as const;
const m3 = [step("Module", "statement", 3)] as const;
const m3Block = [...m3, step("If", "consequent", 1)] as const;
const m3Element = [...m3Block, step("Block", "statement", 0), step("Return", "value", 0)] as const;
const m4Element = [step("Module", "statement", 4), step("VarDecl", "initializer", 2)] as const;
const appElement = [
  ...m0,
  step("ComponentDecl", "body", 0),
  step("Block", "statement", 0),
  step("Return", "value", 0),
] as const;
const appFragmentStep = step("Element", "content", 0);
const appFragment = [...appElement, appFragmentStep] as const;

function rows(): readonly AuthoredSiteRosterRow[] {
  const result: AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: moduleRef("s0"),
      sourceParent: null,
      occurrencePath: m0,
      contentId: digest("1"),
      span: { start: 0, end: 80 },
      nfKind: "ComponentDecl",
      declarations: [APP],
    },
    {
      kind: "declaration",
      ref: moduleRef("s1"),
      sourceParent: null,
      occurrencePath: m1,
      contentId: digest("2"),
      span: { start: 81, end: 110 },
      nfKind: "VarDecl",
      declarations: [BUTTON],
    },
    {
      kind: "declaration",
      ref: moduleRef("s2"),
      sourceParent: null,
      occurrencePath: m2,
      contentId: digest("3"),
      span: { start: 111, end: 125 },
      nfKind: "ExprStmt",
      declarations: [],
    },
    {
      kind: "statement",
      ref: moduleRef("s3"),
      sourceParent: null,
      occurrencePath: m3,
      contentId: digest("4"),
      span: { start: 126, end: 180 },
      nfKind: "If",
    },
    {
      kind: "block",
      ref: moduleRef("s4"),
      sourceParent: moduleRef("s3"),
      occurrencePath: m3Block,
      contentId: digest("5"),
      span: { start: 140, end: 180 },
    },
    {
      kind: "element",
      ref: moduleRef("s5"),
      sourceParent: moduleRef("s4"),
      occurrencePath: m3Element,
      contentId: digest("6"),
      span: { start: 150, end: 170 },
      head: { kind: "intrinsic", tag: "section" },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: m3Element,
    },
    {
      kind: "element",
      ref: moduleRef("s6"),
      sourceParent: null,
      occurrencePath: m4Element,
      contentId: digest("7"),
      span: { start: 181, end: 200 },
      head: { kind: "component", binding: BUTTON },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: m4Element,
    },
    {
      kind: "element",
      ref: appRef("s0"),
      sourceParent: moduleRef("s0"),
      occurrencePath: appElement,
      contentId: digest("8"),
      span: { start: 20, end: 60 },
      head: { kind: "control-flow", binding: "Show" },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: appElement.slice(1),
    },
    {
      kind: "element",
      ref: appRef("s1"),
      sourceParent: appRef("s0"),
      occurrencePath: appFragment,
      contentId: digest("9"),
      span: { start: 30, end: 50 },
      head: { kind: "fragment" },
      syntacticParent: appRef("s0"),
      attributes: { literal: [], nonLiteral: false },
      childPath: [appFragmentStep],
    },
  ];
  return result;
}

function payload(inputRows = rows()): AuthoredSiteRosterPayloadV1 {
  return {
    revision: 1,
    head: {
      sessionId: "session-a",
      walEpoch: "wal-a",
      seq: 3,
      projectId: normalized("a"),
    },
    rows: inputRows,
  };
}

describe("canonical authored-site roster", () => {
  test("freezes the neutral NF kind and child-role tags and covers every current parent kind", () => {
    expect(AUTHORED_NORM_KINDS).toEqual([
      "Module",
      "Block",
      "Missing",
      "VarDecl",
      "ExprStmt",
      "Return",
      "If",
      "While",
      "ForOf",
      "SwitchStmt",
      "Case",
      "Default",
      "Break",
      "Continue",
      "FuncDecl",
      "InlineServerCallableDecl",
      "InlineServerFunction",
      "CoreActionDecl",
      "RouterClientActionDecl",
      "RouterServerActionDecl",
      "RouterClientQueryDecl",
      "RouterServerQueryDecl",
      "TypeAliasDecl",
      "InterfaceDecl",
      "InterfaceHeritageList",
      "InterfaceMembers",
      "ImportDecl",
      "NamespaceImportDecl",
      "ComponentDecl",
      "ComponentParams",
      "ComponentPropsParam",
      "Ident",
      "NumLit",
      "StrLit",
      "BoolLit",
      "NullLit",
      "TemplateLit",
      "TaggedTemplate",
      "Unary",
      "Await",
      "Yield",
      "Binary",
      "Logical",
      "Cond",
      "Assign",
      "Call",
      "CollectionDecl",
      "DynamicImport",
      "Member",
      "Index",
      "OptionalChain",
      "ChainMember",
      "ChainIndex",
      "ChainCall",
      "Arrow",
      "FunctionExpr",
      "ParamList",
      "Param",
      "PatternParam",
      "ObjectLit",
      "Prop",
      "MethodProp",
      "ComputedProp",
      "ComputedMethodProp",
      "ArrayLit",
      "TypeAnn",
      "TypeArgs",
      "TypeParams",
      "TypeParam",
      "AsExpr",
      "NonNull",
      "Element",
      "AttrList",
      "Fragment",
      "Attr",
      "JsxText",
      "RefWire",
      "PropRead",
      "New",
      "Throw",
      "Try",
      "Spread",
      "ArrayPattern",
      "ObjectPattern",
      "PatternProp",
      "PatternDefault",
      "RestElement",
      "Update",
      "For",
      "VarDeclList",
      "SpreadAttr",
      "This",
      // Type nodes.
      "ComputedPatternProp",
      "TypeRef",
      "TypeKeyword",
      "LiteralType",
      "TemplateType",
      "UnionType",
      "IntersectionType",
      "ArrayType",
      "TupleType",
      "OptionalType",
      "RestType",
      "NamedTupleMember",
      "FunctionType",
      "ConstructorType",
      "ObjectType",
      "PropertySig",
      "MethodSig",
      "GetterSig",
      "SetterSig",
      "CallSig",
      "ConstructSig",
      "IndexSig",
      "ComputedPropertySig",
      "ComputedMethodSig",
      "ComputedGetterSig",
      "ComputedSetterSig",
      "ComputedName",
      "TypeOperator",
      "IndexedAccessType",
      "ConditionalType",
      "InferType",
      "MappedType",
      "TypeQuery",
      "ImportType",
      "ImportAttrs",
      "ThisType",
      "TypePredicate",
      "SideEffectImport",
      "Instance",
      "InstanceMember",
      "Assembly",
      "ImportMetaEnv",
      "ClassDecl",
      "ClassField",
      "ClassMethod",
      "ClassConstructor",
      "Super",
      "RegexLit",
      "AssignArrayPattern",
      "AssignObjectPattern",
      "AssignPatternProp",
      "AssignDefault",
      "AssignRest",
      "EnumDecl",
      "EnumMember",
      "GlobalAugmentation",
      "AmbientVar",
      "ClassComputedField",
      "ClassComputedMethod",
      "ClassMethodOverload",
      "PrivateMember",
      "FuncOverload",
    ]);
    // Array index is the wire tag: wrapper and split roles were appended, then type roles.
    expect(AUTHORED_NF_CHILD_ROLES).toEqual([
      "statement",
      "binding-target",
      "type-annotation",
      "initializer",
      "expression",
      "value",
      "test",
      "consequent",
      "alternate",
      "body",
      "iterable",
      "discriminant",
      "clause",
      "case-test",
      "params",
      "return-type",
      "call",
      "options",
      "substitution",
      "tag",
      "template",
      "operand",
      "left",
      "right",
      "assignment-target",
      "callee",
      "argument",
      "type-argument",
      "specifier",
      "object",
      "index",
      "base",
      "chain-segment",
      "parameter",
      "default",
      "property",
      "spread",
      "key",
      "element",
      "attribute",
      "ref",
      "content",
      "binding",
      "rest",
      "try-block",
      "catch-binding",
      "catch-block",
      "finally-block",
      "type-parameters",
      "type-parameter",
      "constraint",
      "update",
      "interface-members",
      "interface-heritage",
      "interface-member",
      "type-arguments",
      "attributes",
      "interface-heritage-list",
      "declarator",
      "method",
      "collection-name",
      "collection-fields",
      "type",
      "constituent",
      "member",
      "check",
      "extends",
      "instance",
      "heritage",
      "class-member",
      "enum-member",
      "global-declaration",
      "overload-signature",
    ]);
    expect(Object.keys(AUTHORED_NF_CHILD_ROLES_BY_KIND)).toEqual(AUTHORED_NORM_KINDS);
    expect(AUTHORED_NF_CHILD_ROLES_BY_KIND).toEqual({
      Module: ["statement"],
      Block: ["statement"],
      Missing: [],
      VarDecl: ["binding-target", "type-annotation", "initializer", "instance"],
      ExprStmt: ["expression"],
      Return: ["value"],
      If: ["test", "consequent", "alternate"],
      While: ["test", "body"],
      ForOf: ["binding-target", "iterable", "body"],
      SwitchStmt: ["discriminant", "clause"],
      Case: ["case-test", "statement"],
      Default: ["statement"],
      Break: [],
      Continue: [],
      FuncDecl: ["params", "return-type", "body", "type-parameters", "instance"],
      InlineServerCallableDecl: ["params", "return-type", "body", "type-parameters", "instance"],
      InlineServerFunction: ["params", "return-type", "body", "type-parameters"],
      CoreActionDecl: ["call"],
      RouterClientActionDecl: ["call", "options", "instance"],
      RouterServerActionDecl: ["call", "options", "instance"],
      RouterClientQueryDecl: ["call", "options", "instance"],
      RouterServerQueryDecl: ["call", "options", "instance"],
      TypeAliasDecl: ["type-annotation", "type-parameters", "instance"],
      InterfaceDecl: [
        "interface-members",
        "interface-heritage-list",
        "type-parameters",
        "instance",
      ],
      InterfaceHeritageList: ["interface-heritage"],
      InterfaceMembers: ["interface-member"],
      ImportDecl: [],
      NamespaceImportDecl: [],
      ComponentDecl: [
        "params",
        "return-type",
        "body",
        "type-parameters",
        "type-annotation",
        "instance",
      ],
      ComponentParams: ["type-annotation"],
      ComponentPropsParam: ["type-annotation"],
      Ident: [],
      NumLit: [],
      StrLit: [],
      BoolLit: [],
      NullLit: [],
      TemplateLit: ["substitution"],
      TaggedTemplate: ["tag", "type-arguments", "template"],
      Unary: ["operand"],
      Await: ["operand"],
      Yield: ["operand"],
      Binary: ["left", "right"],
      Logical: ["left", "right"],
      Cond: ["test", "consequent", "alternate"],
      Assign: ["assignment-target", "value"],
      Call: ["callee", "type-arguments", "argument"],
      CollectionDecl: ["collection-name", "collection-fields", "options"],
      DynamicImport: ["specifier"],
      Member: ["object"],
      Index: ["object", "index"],
      OptionalChain: ["base", "chain-segment"],
      ChainMember: [],
      ChainIndex: ["index"],
      ChainCall: ["type-arguments", "argument"],
      Arrow: ["params", "return-type", "body", "type-parameters"],
      FunctionExpr: ["params", "return-type", "body", "type-parameters"],
      ParamList: ["parameter"],
      Param: ["type-annotation", "default"],
      PatternParam: ["type-annotation", "binding", "default"],
      ObjectLit: ["property", "spread"],
      Prop: ["value"],
      MethodProp: ["method"],
      ComputedProp: ["key", "value"],
      ComputedMethodProp: ["key", "method"],
      ArrayLit: ["element", "spread"],
      TypeAnn: ["type"],
      TypeArgs: ["type-argument"],
      TypeParams: ["type-parameter"],
      TypeParam: ["constraint", "default"],
      AsExpr: ["operand", "type-annotation"],
      NonNull: ["operand"],
      Element: ["attributes", "type-arguments", "ref", "content"],
      AttrList: ["attribute"],
      Fragment: ["content"],
      Attr: ["value"],
      JsxText: [],
      RefWire: ["ref"],
      PropRead: [],
      New: ["callee", "type-arguments", "argument"],
      Throw: ["value"],
      Try: ["try-block", "catch-binding", "type-annotation", "catch-block", "finally-block"],
      Spread: ["value"],
      ArrayPattern: ["element", "rest"],
      ObjectPattern: ["property", "rest"],
      PatternProp: ["binding-target", "default"],
      PatternDefault: ["binding-target", "default"],
      RestElement: ["binding-target"],
      Update: ["assignment-target"],
      For: ["initializer", "test", "update", "body"],
      VarDeclList: ["declarator"],
      SpreadAttr: ["value"],
      This: [],
      ComputedPatternProp: ["key", "binding-target"],
      TypeRef: ["type-argument"],
      TypeKeyword: [],
      LiteralType: [],
      TemplateType: ["substitution"],
      UnionType: ["constituent"],
      IntersectionType: ["constituent"],
      ArrayType: ["element"],
      TupleType: ["element"],
      OptionalType: ["type"],
      RestType: ["type"],
      NamedTupleMember: ["type"],
      FunctionType: ["params", "return-type", "type-parameters"],
      ConstructorType: ["params", "return-type", "type-parameters"],
      ObjectType: ["member"],
      PropertySig: ["type"],
      MethodSig: ["params", "return-type", "type-parameters"],
      GetterSig: ["return-type"],
      SetterSig: ["params"],
      CallSig: ["params", "return-type", "type-parameters"],
      ConstructSig: ["params", "return-type", "type-parameters"],
      IndexSig: ["params", "type"],
      ComputedPropertySig: ["key", "type"],
      ComputedMethodSig: ["key", "params", "return-type", "type-parameters"],
      ComputedGetterSig: ["key", "return-type"],
      ComputedSetterSig: ["key", "params"],
      ComputedName: [],
      TypeOperator: ["type"],
      IndexedAccessType: ["object", "index"],
      ConditionalType: ["check", "extends", "consequent", "alternate"],
      InferType: ["constraint"],
      MappedType: ["constraint", "key", "template"],
      TypeQuery: ["type-argument"],
      ImportType: ["attributes", "type-argument"],
      ImportAttrs: [],
      ThisType: [],
      TypePredicate: ["type"],
      SideEffectImport: [],
      Instance: [],
      InstanceMember: [],
      Assembly: [],
      ImportMetaEnv: [],
      ClassDecl: [
        "heritage",
        "type-arguments",
        "type-parameters",
        "interface-heritage-list",
        "class-member",
      ],
      ClassField: ["type-annotation", "initializer"],
      ClassMethod: ["method"],
      ClassConstructor: ["method"],
      Super: [],
      RegexLit: [],
      AssignArrayPattern: ["element", "rest"],
      AssignObjectPattern: ["property", "rest"],
      AssignPatternProp: ["assignment-target", "default"],
      AssignDefault: ["assignment-target", "default"],
      AssignRest: ["assignment-target"],
      EnumDecl: ["enum-member"],
      EnumMember: ["initializer"],
      GlobalAugmentation: ["global-declaration"],
      AmbientVar: ["type-annotation"],
      ClassComputedField: ["key", "type-annotation", "initializer"],
      ClassComputedMethod: ["key", "method"],
      ClassMethodOverload: ["overload-signature"],
      PrivateMember: ["object"],
      FuncOverload: ["overload-signature"],
    });
    expect(AUTHORED_DECLARATION_NORM_KINDS).toContain("InterfaceDecl");
    expect(AUTHORED_DECLARATION_NORM_KINDS).toContain("NamespaceImportDecl");
    // A class owns one declaration row; its members own none.
    expect(AUTHORED_DECLARATION_NORM_KINDS).toContain("ClassDecl");
    for (const member of ["ClassField", "ClassMethod", "ClassConstructor"] as const) {
      expect(AUTHORED_DECLARATION_NORM_KINDS).not.toContain(member);
      expect(AUTHORED_STATEMENT_NORM_KINDS).not.toContain(member);
    }
    expect(AUTHORED_SITE_CONTAINER_KINDS).toEqual(["module", "declaration"]);
    expect(AUTHORED_SITE_ROW_KINDS).toEqual(["declaration", "statement", "block", "element"]);
    expect(AUTHORED_ELEMENT_HEAD_KINDS).toEqual([
      "intrinsic",
      "component",
      "control-flow",
      "fragment",
      "lexical",
    ]);
    expect(AUTHORED_CONTROL_FLOW_BINDINGS).toEqual([
      "Show",
      "For",
      "Switch",
      "Match",
      "Loading",
      "Errored",
      "Repeat",
      "Reveal",
    ]);
    expect(AUTHORED_DECLARATION_NORM_KINDS).toContain("ExprStmt");
    expect(AUTHORED_STATEMENT_NORM_KINDS).toContain("ExprStmt");
    expect(Object.isFrozen(AUTHORED_NORM_KINDS)).toBe(true);
    expect(Object.isFrozen(AUTHORED_NF_CHILD_ROLES_BY_KIND.Call)).toBe(true);
  });

  test("canonicalizes every row and resolved-head arm independently of input order", () => {
    const canonical = authoredSiteRoster(payload([...rows()].reverse()));
    const reordered = authoredSiteRoster(payload(rows()));

    expect(canonical).toEqual(reordered);
    expect(canonical.rosterId).toMatch(/^b3:[0-9a-f]{32}$/u);
    expect(canonical.rows.map((row) => row.kind)).toEqual([
      "declaration",
      "declaration",
      "declaration",
      "statement",
      "block",
      "element",
      "element",
      "element",
      "element",
    ]);
    expect(
      canonical.rows.filter((row) => row.kind === "element").map((row) => row.head.kind),
    ).toEqual(["intrinsic", "component", "control-flow", "fragment"]);
    expect(Object.keys(canonical)).toEqual(["revision", "head", "rows", "rosterId"]);
    expect(JSON.stringify(canonical)).not.toMatch(/runtime|ownerPath|DOM|domId/u);
    expect(Object.isFrozen(canonical)).toBe(true);
    expect(Object.isFrozen(canonical.rows)).toBe(true);
    expect(canonical.rows.every(Object.isFrozen)).toBe(true);
  });

  test("round-trips an interface declaration row through the authored-site codec", () => {
    const interfaceRow: AuthoredSiteRosterRow = {
      kind: "declaration",
      ref: moduleRef("s0"),
      sourceParent: null,
      occurrencePath: [step("Module", "statement", 0)],
      contentId: digest("a"),
      span: { start: 0, end: 48 },
      nfKind: "InterfaceDecl",
      declarations: [{ scope: "module", modulePath: "src/app.tsx", localName: "Shape" }],
    };
    const roster = authoredSiteRoster(payload([interfaceRow]));
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(roster))).toEqual(roster);
  });

  test("round-trips exact canonical bytes and binds head, paths, spans, contents, and heads", () => {
    const canonical = authoredSiteRoster(payload());
    const encoded = encodeAuthoredSiteRoster(canonical);
    expect(decodeAuthoredSiteRoster(encoded)).toEqual(canonical);

    const baseRows = rows();
    const mutations: AuthoredSiteRosterPayloadV1[] = [
      { ...payload(), head: { ...payload().head, seq: 4 } },
      payload(
        baseRows.map((row) =>
          row.ref.siteId === "s6" && row.ref.container.kind === "module"
            ? { ...row, contentId: digest("b") }
            : row,
        ),
      ),
      payload(
        baseRows.map((row) =>
          row.kind === "statement" ? { ...row, span: { ...row.span, end: row.span.end + 1 } } : row,
        ),
      ),
      payload(
        baseRows.map((row) =>
          row.kind === "element" && row.head.kind === "intrinsic"
            ? { ...row, head: { kind: "intrinsic", tag: "main" } }
            : row,
        ),
      ),
    ];
    for (const mutation of mutations) {
      expect(authoredSiteRoster(mutation).rosterId).not.toBe(canonical.rosterId);
    }

    const corrupted = Uint8Array.from(encoded);
    corrupted[corrupted.length - 1] ^= 1;
    expect(() => decodeAuthoredSiteRoster(corrupted)).toThrow(AuthoredSiteRosterError);
    // A trailing byte reads as one more module part, which is truncated.
    expect(() => decodeAuthoredSiteRoster(Uint8Array.from([...encoded, 0]))).toThrow(/truncated/u);
  });

  test("names a roster's rows in the given modules by content alone, never by head", () => {
    const canonical = authoredSiteRoster(payload());
    const atNextHead = authoredSiteRoster({ ...payload(), head: { ...payload().head, seq: 9 } });
    expect(atNextHead.rosterId).not.toBe(canonical.rosterId);
    const id = authoredSiteRosterContentIdV1(canonical, ["src/app.tsx"]);
    // Another head with equal rows, a module without rows, path order and a structured clone
    // (no retained parts) leave it unchanged.
    expect(authoredSiteRosterContentIdV1(atNextHead, ["src/app.tsx"])).toBe(id);
    expect(authoredSiteRosterContentIdV1(canonical, ["src/server.ts", "src/app.tsx"])).toBe(id);
    expect(authoredSiteRosterContentIdV1(structuredClone(canonical), ["src/app.tsx"])).toBe(id);
    // A module whose rows are left out, and any changed row, change it.
    expect(authoredSiteRosterContentIdV1(canonical, [])).not.toBe(id);
    const spanned = authoredSiteRoster(
      payload(
        rows().map((row) =>
          row.kind === "statement" ? { ...row, span: { ...row.span, end: row.span.end + 1 } } : row,
        ),
      ),
    );
    expect(authoredSiteRosterContentIdV1(spanned, ["src/app.tsx"])).not.toBe(id);
  });

  test("rejects malformed integer spellings at every public roster byte boundary", () => {
    const malformed = [
      { bytes: [0x80, 0], message: /non-minimal/u },
      { bytes: [0xff, 0], message: /non-minimal/u },
      { bytes: [0x80, 0x80, 0], message: /non-minimal/u },
      { bytes: [0x80], message: /truncated/u },
      { bytes: Array(8).fill(0x80), message: /overlong/u },
      { bytes: [...Array(7).fill(0xff), 0x10], message: /safe integer/u },
    ];
    for (const decode of [
      decodeAuthoredSiteRef,
      decodeAuthoredSiteRoster,
      decodeAuthoredSiteAddress,
    ]) {
      for (const { bytes, message } of malformed) {
        expect(() => decode(Uint8Array.from(bytes))).toThrow(message);
      }
    }
  });

  test("checks payload spelling and digest before publishing a decoded roster", () => {
    const value = authoredSiteRoster(payload([]));
    const payloadBytes = encodeAuthoredSiteRosterPayload(payload([]));
    const carrier = (id: string, bytes: Uint8Array): Uint8Array =>
      Uint8Array.from([...lengthPrefixedUtf8(id), ...lengthPrefixedBytes(bytes)]);
    expect(decodeAuthoredSiteRoster(carrier(value.rosterId, payloadBytes))).toEqual(value);
    expect(() => decodeAuthoredSiteRoster(carrier(digest("f"), payloadBytes))).toThrow(
      /encoded roster digest mismatch/u,
    );

    // The payload ends with its part tree root, `LP("null")` for no parts. Give that length a
    // non-minimal spelling and a matching digest: digest equality alone must not admit a
    // noncanonical payload.
    expect(payloadBytes.subarray(-5)).toEqual(lengthPrefixedUtf8("null"));
    const nonminimal = Uint8Array.from([
      ...payloadBytes.subarray(0, -5),
      0x84,
      0,
      ...payloadBytes.subarray(-4),
    ]);
    expect(() =>
      decodeAuthoredSiteRoster(carrier(hashCanonicalId("b3:", nonminimal), nonminimal)),
    ).toThrow(/non-minimal/u);
    const trailing = Uint8Array.from([...payloadBytes, 0]);
    expect(() =>
      decodeAuthoredSiteRoster(carrier(hashCanonicalId("b3:", trailing), trailing)),
    ).toThrow(/trailing/u);
  });

  test("binds ordered component member paths in canonical roster bytes", () => {
    const withMembers = (members: readonly string[]) =>
      payload(
        rows().map((row) =>
          row.kind === "element" && row.head.kind === "component"
            ? { ...row, head: { ...row.head, members } }
            : row,
        ),
      );
    const trigger = authoredSiteRoster(withMembers(["Trigger"]));
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(trigger))).toEqual(trigger);
    expect(authoredSiteRoster(withMembers(["Content"])).rosterId).not.toBe(trigger.rosterId);
    const nested = authoredSiteRoster(withMembers(["Nested", "Trigger"]));
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(nested))).toEqual(nested);
    expect(authoredSiteRoster(withMembers(["Trigger", "Nested"])).rosterId).not.toBe(
      nested.rosterId,
    );
    for (const members of [[], ["A.B"], [""]]) {
      expect(() => authoredSiteRoster(withMembers(members))).toThrow(AuthoredSiteRosterError);
    }
  });

  test("binds a lexical head's name and member path in canonical roster bytes", () => {
    // A lexical head names no declaration row, unlike a component head.
    const withHead = (head: unknown) =>
      payload(
        rows().map((row) =>
          row.kind === "element" && row.head.kind === "component"
            ? ({ ...row, head } as typeof row)
            : row,
        ),
      );
    const expectRoundTrip = (head: unknown) => {
      const roster = authoredSiteRoster(withHead(head));
      expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(roster))).toEqual(roster);
      expect(
        roster.rows.some(
          (row) => row.kind === "element" && JSON.stringify(row.head) === JSON.stringify(head),
        ),
      ).toBe(true);
      return roster.rosterId;
    };
    const bare = expectRoundTrip({ kind: "lexical", name: "Icon" });
    const member = expectRoundTrip({ kind: "lexical", name: "item", members: ["icon"] });
    expect(
      new Set([
        bare,
        member,
        expectRoundTrip({ kind: "lexical", name: "Glyph" }),
        expectRoundTrip({ kind: "lexical", name: "item", members: ["icon", "small"] }),
      ]).size,
    ).toBe(4);
    for (const head of [
      { kind: "lexical" },
      { kind: "lexical", name: "" },
      { kind: "lexical", name: "a.b" },
      { kind: "lexical", name: "Icon", members: [] },
      { kind: "lexical", name: "Icon", members: ["a.b"] },
      {
        kind: "lexical",
        name: "Icon",
        binding: { scope: "module", modulePath: "src/app.tsx", localName: "Icon" },
      },
    ]) {
      expect(() => authoredSiteRoster(withHead(head))).toThrow(AuthoredSiteRosterError);
    }
  });

  test("owns decoded nested values and validates paths at the public byte boundary", () => {
    const canonical = authoredSiteRoster(payload());
    const bytes = encodeAuthoredSiteRoster(canonical);
    const decoded = decodeAuthoredSiteRoster(bytes);
    bytes.fill(0);
    expect(decoded).toEqual(canonical);
    expect(encodeAuthoredSiteRoster(decoded)).toEqual(encodeAuthoredSiteRoster(canonical));
    for (const row of decoded.rows) {
      expect(Object.isFrozen(row.ref.container)).toBe(true);
      expect(Object.isFrozen(row.occurrencePath)).toBe(true);
      expect(row.occurrencePath.every(Object.isFrozen)).toBe(true);
      if (row.kind === "declaration") expect(row.declarations.every(Object.isFrozen)).toBe(true);
      if (row.kind === "element") expect(Object.isFrozen(row.head)).toBe(true);
    }

    // Same-length invalid path preserves the binary layout, reaching nested
    // semantic validation rather than just a truncated-carrier check.
    const corruptPath = (input: Uint8Array): Uint8Array => {
      const owned = Buffer.from(input);
      const offset = owned.indexOf("src/app.tsx");
      expect(offset).toBeGreaterThanOrEqual(0);
      owned.write("../app.tsxx", offset);
      return new Uint8Array(owned);
    };
    expect(() => decodeAuthoredSiteRef(corruptPath(encodeAuthoredSiteRef(appRef("s0"))))).toThrow(
      /canonical project-relative path/u,
    );
    expect(() =>
      decodeAuthoredSiteRoster(corruptPath(encodeAuthoredSiteRoster(canonical))),
    ).toThrow(/canonical project-relative path/u);
  });

  test("validates decoded path roles before any digest and rejects frozen look-alikes", () => {
    const row: AuthoredSiteRosterRow = {
      kind: "statement",
      ref: moduleRef("s0"),
      sourceParent: null,
      occurrencePath: [step("Module", "statement", Number.MAX_SAFE_INTEGER)],
      contentId: digest("a"),
      span: { start: 0, end: 1 },
      nfKind: "ExprStmt",
    };
    const bytes = Buffer.from(encodeAuthoredSiteRoster(authoredSiteRoster(payload([row]))));
    const path = Buffer.from([
      1,
      ...lengthPrefixedBytes(
        Uint8Array.from([
          AUTHORED_NORM_KINDS.indexOf("Module"),
          AUTHORED_NF_CHILD_ROLES.indexOf("statement"),
          ...uvarint(Number.MAX_SAFE_INTEGER),
        ]),
      ),
    ]);
    const offset = bytes.indexOf(path);
    expect(offset).toBeGreaterThan(0);
    expect(bytes.lastIndexOf(path)).toBe(offset);
    // Count, step length, parent kind, role: change the role without changing lengths.
    bytes[offset + 3] = AUTHORED_NF_CHILD_ROLES.indexOf("argument");
    expect(() => decodeAuthoredSiteRoster(bytes)).toThrow(/role is invalid for Module/u);
    const frozenPath = Object.freeze([Object.freeze(step("Module", "argument", 0))]);
    expect(() => authoredSiteRoster(payload([{ ...row, occurrencePath: frozenPath }]))).toThrow(
      /role is invalid for Module/u,
    );
  });

  test("round-trips element attributes through the module-part carrier and refuses a noncanonical set", () => {
    const base = rows();
    const elementIndex = base.findIndex((row) => row.kind === "element");
    const element = base[elementIndex]!;
    const withAttributes = (attributes: unknown) =>
      authoredSiteRoster(
        payload(
          base.map((row, index) =>
            index === elementIndex ? ({ ...element, attributes } as AuthoredSiteRosterRow) : row,
          ),
        ),
      );
    const attributes = {
      literal: [
        { name: "class", valueId: digest("a") },
        { name: "id", valueId: digest("b") },
      ],
      nonLiteral: true,
    };
    const attributed = withAttributes(attributes);
    expect(attributed.rosterId).not.toBe(authoredSiteRoster(payload()).rosterId);
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(attributed))).toEqual(attributed);
    expect(withAttributes({ ...attributes, nonLiteral: false }).rosterId).not.toBe(
      attributed.rosterId,
    );
    for (const bad of [
      { literal: [...attributes.literal].reverse(), nonLiteral: false },
      { literal: [attributes.literal[0], attributes.literal[0]], nonLiteral: false },
      { literal: [{ name: "class", valueId: "plain text" }], nonLiteral: false },
      { literal: [{ name: "", valueId: digest("a") }], nonLiteral: false },
      { literal: [], nonLiteral: 1 },
      { literal: [] },
      undefined,
    ]) {
      expect(() => withAttributes(bad)).toThrow(AuthoredSiteRosterError);
    }
  });

  test("pins the v8 domain, part tree root and numeric-tag hash preimage", () => {
    const value = authoredSiteRoster({
      revision: 1,
      head: { sessionId: "s", walEpoch: "w", seq: 0, projectId: normalized("a") },
      rows: [
        {
          kind: "statement",
          ref: { container: { kind: "module", modulePath: "src/a.tsx" }, siteId: "s0" },
          sourceParent: null,
          occurrencePath: [step("Module", "statement", 0)],
          contentId: digest("a"),
          span: { start: 0, end: 1 },
          nfKind: "ExprStmt",
        },
      ],
    });

    expect(value.rosterId).toBe("b3:40f87066ea293cf7b1ff6181b8e8389b");
  });

  test.each([
    [127, "b3:3f0473f503a8185ff020971b387e5279"],
    [128, "b3:7934606fdd099f2ab37e908c57798d5e"],
    [16383, "b3:129b5d540e93fc6de0284f4f62b97090"],
    [16384, "b3:2cfa27dcf288835d45701252eebf8df5"],
    [Number.MAX_SAFE_INTEGER, "b3:eb67b3d0a790bf5fbd13bc8419f0c357"],
  ] as const)("preserves Unicode and multi-byte path preimages at index %i", (index, rosterId) => {
    // Golden identities for the current kind tags (two kinds before `Call` were removed), including a 128-step path.
    const canonical = authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "s\u{10400}",
        walEpoch: "\uFEFFé",
        seq: index,
        projectId: normalized("a"),
      },
      rows: [
        {
          kind: "statement",
          ref: {
            container: { kind: "module", modulePath: `src/${"é".repeat(70)}.tsx` },
            siteId: "s0",
          },
          sourceParent: null,
          occurrencePath: [
            step("Module", "statement", index),
            ...Array.from({ length: 127 }, () => step("Call", "argument", index)),
          ],
          contentId: digest("a"),
          span: { start: index, end: index },
          nfKind: "ExprStmt",
        },
      ],
    });
    expect(canonical.rosterId).toBe(rosterId);
    const bytes = encodeAuthoredSiteRoster(canonical);
    expect(decodeAuthoredSiteRoster(bytes)).toEqual(canonical);
  });

  test("validates each module part and checks component heads across parts", () => {
    const OTHER = "src/other.tsx";
    const usage = (binding: AuthoredDeclarationRef): AuthoredSiteRosterRow => ({
      kind: "element",
      ref: { container: { kind: "module", modulePath: OTHER }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: m4Element,
      contentId: digest("a"),
      span: { start: 0, end: 9 },
      head: { kind: "component", binding },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: m4Element,
    });
    const base = authoredSiteRoster(payload());
    const withUsage = authoredSiteRoster(payload([usage(BUTTON), ...base.rows]));
    expect(withUsage.rows.map((row) => encodeAuthoredSiteRef(row.ref))).toEqual(
      [...withUsage.rows.map((row) => encodeAuthoredSiteRef(row.ref))].sort((left, right) =>
        Buffer.compare(Buffer.from(left), Buffer.from(right)),
      ),
    );
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(withUsage))).toEqual(withUsage);

    // Another module's component head must bind a declaration row of that module's part.
    for (const rosterRows of [
      [...base.rows, usage({ ...BUTTON, localName: "Missing" })],
      [usage(BUTTON)],
    ]) {
      expect(() => authoredSiteRoster(payload(rosterRows))).toThrowError(
        expect.objectContaining({ reason: "unresolved-container" }),
      );
    }
    // A declaration row binds only names of its own module.
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "declaration" && row.declarations[0] === BUTTON
              ? { ...row, declarations: [{ ...BUTTON, modulePath: OTHER }] }
              : row,
          ),
        ),
      ),
    ).toThrowError(expect.objectContaining({ reason: "malformed-roster" }));

    // The same snapshot rows reuse their part; rows that only share a first row are validated anew.
    expect(authoredSiteRoster(payload([...base.rows, usage(BUTTON)])).rosterId).toBe(
      withUsage.rosterId,
    );
    const unallocated: AuthoredSiteRosterRow = {
      kind: "statement",
      ref: moduleRef("s9"),
      sourceParent: null,
      occurrencePath: [step("Module", "statement", 9)],
      contentId: digest("b"),
      span: { start: 300, end: 301 },
      nfKind: "ExprStmt",
    };
    expect(() => authoredSiteRoster(payload([...base.rows, unallocated]))).toThrowError(
      expect.objectContaining({ reason: "site-allocation-mismatch" }),
    );
  });

  test("binds each part's rows to its module in the carrier", () => {
    const usage: AuthoredSiteRosterRow = {
      kind: "element",
      ref: { container: { kind: "module", modulePath: "src/other.tsx" }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: m4Element,
      contentId: digest("a"),
      span: { start: 0, end: 9 },
      head: { kind: "component", binding: BUTTON },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: m4Element,
    };
    const roster = authoredSiteRoster(payload([...rows(), usage]));
    const bytes = encodeAuthoredSiteRoster(roster);
    const fields: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.length;) {
      let length = 0;
      for (let scale = 1; ; scale *= 128) {
        const byte = bytes[offset++]!;
        length += (byte & 0x7f) * scale;
        if ((byte & 0x80) === 0) break;
      }
      fields.push(bytes.subarray(offset, offset + length));
      offset += length;
    }
    // rosterId, index, then one part per module in path order: src/app.tsx, src/other.tsx.
    expect(fields).toHaveLength(4);
    const rowsOf = (body: Uint8Array) => body.subarray(1);
    // Move the other module's row into the app part, keeping the index and its ids.
    const moved = Uint8Array.from([
      ...lengthPrefixedBytes(fields[0]!),
      ...lengthPrefixedBytes(fields[1]!),
      ...lengthPrefixedBytes(
        Uint8Array.from([fields[2]![0]! + 1, ...rowsOf(fields[2]!), ...rowsOf(fields[3]!)]),
      ),
      ...lengthPrefixedBytes(Uint8Array.of(0)),
    ]);
    expect(() => decodeAuthoredSiteRoster(moved)).toThrow(/rows from multiple modules/u);
    // Parts in another order than the index's module order.
    const swapped = Uint8Array.from([
      ...lengthPrefixedBytes(fields[0]!),
      ...lengthPrefixedBytes(fields[1]!),
      ...lengthPrefixedBytes(fields[3]!),
      ...lengthPrefixedBytes(fields[2]!),
    ]);
    expect(() => decodeAuthoredSiteRoster(swapped)).toThrow(/strictly ascending module path/u);
  });

  test("bounds a roster's encoded size when it is built, not only when it is encoded", () => {
    // Four modules, each part well under 4 MiB, together over it: every row repeats its long path.
    const big = (module: number) =>
      Array.from({ length: 12 }, (_, index): AuthoredSiteRosterRow => ({
        kind: "statement",
        ref: {
          container: { kind: "module", modulePath: `src/${"d/".repeat(50_000)}m${module}.tsx` },
          siteId: `s${index}`,
        },
        sourceParent: null,
        occurrencePath: [step("Module", "statement", index)],
        contentId: digest("a"),
        span: { start: index, end: index },
        nfKind: "ExprStmt",
      }));
    expect(() => authoredSiteRoster(payload(big(0)))).not.toThrow();
    const rows = [0, 1, 2, 3].flatMap(big);
    expect(() => authoredSiteRoster(payload(rows))).toThrow(/exceed 4 MiB/u);
    expect(() =>
      programAuthoredSiteRosterV1({
        basis: {
          kind: "program",
          programId: "demo",
          revisionId: null,
          sourceId: digest("c"),
        },
        rows,
      }),
    ).toThrow(/exceed 4 MiB/u);
  });

  test("bounds canonical text by encoded bytes including its length prefix", () => {
    for (const modulePath of ["a".repeat(4 * 1024 * 1024), "é".repeat(2 * 1024 * 1024)]) {
      expect(() =>
        encodeAuthoredSiteRef({ container: { kind: "module", modulePath }, siteId: "s0" }),
      ).toThrowError(
        expect.objectContaining({
          reason: "malformed-roster",
          message: expect.stringContaining("4 MiB"),
        }),
      );
    }
  });

  test("admits empty rosters and declaration owners with no owned source rows", () => {
    const value = authoredSiteRoster(payload([]));

    expect(value.rows).toEqual([]);
    expect(Object.isFrozen(value.rows)).toBe(true);
    expect(decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(value))).toEqual(value);
    expect(() =>
      resolveAuthoredSiteAddress(value, {
        rosterId: value.rosterId,
        ref: moduleRef("s0"),
      }),
    ).toThrow(/not a roster member/u);

    const emptyOwner = authoredSiteRoster(payload([rows()[0]!]));
    expect(emptyOwner.rows).toHaveLength(1);
    expect(emptyOwner.rows[0]?.kind).toBe("declaration");
    expect(emptyOwner.rows.some((row) => row.ref.container.kind === "declaration")).toBe(false);
  });

  test("stores project and program roster indices separately from canonical module parts", () => {
    const project = authoredSiteRoster(payload());
    const program = programAuthoredSiteRosterV1({
      basis: {
        kind: "program",
        programId: "demo",
        revisionId: null,
        sourceId: digest("c"),
      },
      rows: rows(),
    });

    for (const roster of [project, program]) {
      const indexBytes = encodeAuthoredSiteRosterIndexV1(roster);
      const index = decodeAuthoredSiteRosterIndexV1(indexBytes);
      const tree = partTreeObjectsV1(authoredSiteRosterTreeV1(roster));
      const parts = [...tree.parts].sort((a, b) => (a.modulePath < b.modulePath ? -1 : 1));
      const partBytes = new Map<string, Uint8Array>([
        ...parts.map((part) => [part.partId, part.bytes] as const),
        ...tree.nodes.map((node) => [node.id, partTreeNodeBytesV1(node)] as const),
      ]);
      expect(partTreeObjectsV1(authoredSiteRosterTreeV1(roster)).parts).toEqual(tree.parts);
      expect(authoredSiteRosterTreeV1(roster)).toBe(authoredSiteRosterTreeV1(roster));
      expect(isIssuedAuthoredSiteRosterPartV1(parts[0]!)).toBe(true);
      expect(isIssuedAuthoredSiteRosterPartV1({ ...parts[0]! })).toBe(false);
      const detached = parts[0]!.bytes;
      detached.fill(0);
      expect(parts[0]!.bytes).toEqual(partBytes.get(parts[0]!.partId));

      expect(index.rosterId).toBe(roster.rosterId);
      expect(index.root).toEqual(partTreeRefV1(authoredSiteRosterTreeV1(roster)));
      expect(decodeSourceAuthoredSiteRosterV1(indexBytes, (id) => partBytes.get(id))).toEqual(
        roster,
      );
      expect(decodeAuthoredSiteRosterPartV1(parts[0]!.bytes, parts[0]!.partId)).toEqual(parts[0]);
      expect(() => decodeSourceAuthoredSiteRosterV1(indexBytes, () => undefined)).toThrow(
        /absent/u,
      );

      const corrupted = parts[0]!.bytes.slice();
      corrupted[corrupted.length - 1] ^= 1;
      expect(() =>
        decodeSourceAuthoredSiteRosterV1(indexBytes, (id) =>
          id === parts[0]!.partId ? corrupted : partBytes.get(id),
        ),
      ).toThrow(AuthoredSiteRosterError);
    }
  });

  describe("a program roster is known by identity once derived or validated", () => {
    const basis = Object.freeze({
      kind: "program" as const,
      programId: "demo",
      revisionId: null,
      sourceId: digest("c"),
    });
    // Three modules, so the derivation sorts all rows and builds a new rows array.
    const statements = (modulePath: string): AuthoredSiteRosterRow[] =>
      Array.from({ length: 3 }, (_, index) => ({
        kind: "statement",
        ref: { container: { kind: "module", modulePath }, siteId: `s${index}` },
        sourceParent: null,
        occurrencePath: [step("Module", "statement", index)],
        contentId: digest("a"),
        span: { start: index, end: index + 1 },
        nfKind: "ExprStmt",
      }));
    const programRows = () => [...rows(), ...statements("src/b.tsx"), ...statements("src/c.tsx")];
    /** `run`'s value and how many program rosters it derived. */
    const derivations = <T>(run: () => T): { value: T; builds: number } => {
      let builds = 0;
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "atlas.authored-site-roster.program-builds") builds += amount;
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        return { value: run(), builds };
      } finally {
        delete global.__karstWorkSinkV1;
      }
    };

    test("lookups and validations of a derived roster derive nothing again", () => {
      const { value, builds } = derivations(() => {
        const roster = programAuthoredSiteRosterV1({ basis, rows: programRows() });
        const resolved = roster.rows.map((row) =>
          resolveAuthoredSiteAddress(roster, { rosterId: roster.rosterId, ref: row.ref }),
        );
        const validated = validateSourceAuthoredSiteRosterV1(roster);
        const again = roster.rows.map((row) =>
          resolveAuthoredSiteAddress(validated, { rosterId: roster.rosterId, ref: row.ref }),
        );
        return { roster, resolved, validated, again };
      });
      expect(builds).toBe(1);
      expect(value.resolved).toEqual(value.roster.rows);
      expect(value.again).toEqual(value.roster.rows);
      // Validation returns a fresh frozen object, as for a project roster.
      expect(value.validated).not.toBe(value.roster);
      expect(value.validated).toEqual(value.roster);
      expect(Object.isFrozen(value.validated)).toBe(true);
      // A program roster is canonical, but not a project roster.
      expect(isCanonicalAuthoredSiteRosterV1(value.roster)).toBe(false);
      expect(() => validateAuthoredSiteRoster(value.roster)).toThrow(AuthoredSiteRosterError);
    });

    test("a clone is validated once, then known by identity, and resolves as cold", () => {
      const roster = programAuthoredSiteRosterV1({ basis, rows: programRows() });
      const clone = structuredClone(roster);
      const { value: warm, builds } = derivations(() => {
        const validated = validateSourceAuthoredSiteRosterV1(clone);
        return roster.rows.map((row) =>
          resolveAuthoredSiteAddress(validated, { rosterId: roster.rosterId, ref: row.ref }),
        );
      });
      expect(builds).toBe(1);
      // Warm = cold: each lookup on the clone itself validates it whole and gives the same row.
      const cold = derivations(() =>
        roster.rows.map((row) =>
          resolveAuthoredSiteAddress(structuredClone(roster), {
            rosterId: roster.rosterId,
            ref: row.ref,
          }),
        ),
      );
      expect(cold.builds).toBe(roster.rows.length);
      expect(warm).toEqual(cold.value);
      // The same refusals warm and cold.
      const validated = validateSourceAuthoredSiteRosterV1(clone);
      for (const address of [
        { rosterId: digest("d"), ref: roster.rows[0]!.ref },
        { rosterId: roster.rosterId, ref: moduleRef("s99") },
      ]) {
        const refusal = (from: object) => {
          try {
            resolveAuthoredSiteAddress(from as typeof roster, address);
          } catch (error) {
            return (error as AuthoredSiteRosterError).reason;
          }
          return undefined;
        };
        expect(refusal(validated)).toBeDefined();
        expect(refusal(validated)).toBe(refusal(structuredClone(roster)));
      }
    });

    test("an object atlas did not derive or validate is still validated", () => {
      const roster = programAuthoredSiteRosterV1({ basis, rows: programRows() });
      const address = { rosterId: roster.rosterId, ref: roster.rows[0]!.ref };
      expect(() =>
        resolveAuthoredSiteAddress({ ...roster, rosterId: digest("d") }, address),
      ).toThrowError(expect.objectContaining({ reason: "roster-id-mismatch" }));
      const rewritten = {
        ...roster,
        rows: roster.rows.map((row, index) =>
          index === 0 ? { ...row, contentId: digest("e") } : row,
        ),
      };
      expect(() => resolveAuthoredSiteAddress(rewritten, address)).toThrowError(
        expect.objectContaining({ reason: "roster-id-mismatch" }),
      );
      expect(() =>
        validateSourceAuthoredSiteRosterV1({ ...roster, basis: { ...basis, programId: "" } }),
      ).toThrow(/basis is invalid/u);
    });
  });

  test("canonicalizes a large shallow roster without all-row ancestor scans", () => {
    const largeRows: AuthoredSiteRosterRow[] = Array.from({ length: 4_000 }, (_, index) => ({
      kind: "statement",
      ref: moduleRef(`s${index}`),
      sourceParent: null,
      occurrencePath: [step("Module", "statement", index)],
      contentId: digest("a"),
      span: { start: index, end: index + 1 },
      nfKind: "ExprStmt",
    }));

    const roster = authoredSiteRoster(payload(largeRows));
    expect(roster.rows).toHaveLength(4_000);
    expect(roster.rows.at(-1)?.ref.siteId).toBe("s3999");
  });

  test("resolves only exact roster-bound members of the required row kind", () => {
    const roster = authoredSiteRoster(payload());
    const address = { rosterId: roster.rosterId, ref: moduleRef("s3") } as const;
    const bytes = encodeAuthoredSiteAddress(address);

    expect(decodeAuthoredSiteAddress(bytes)).toEqual(address);
    expect(resolveAuthoredSiteAddress(roster, address, "statement").nfKind).toBe("If");
    expect(() => resolveAuthoredSiteAddress(roster, address, "element")).toThrow(/not element/u);
    expect(() =>
      resolveAuthoredSiteAddress(roster, {
        ...address,
        rosterId: digest("f"),
      }),
    ).toThrow(/different roster/u);
    expect(() =>
      resolveAuthoredSiteAddress(roster, {
        ...address,
        ref: moduleRef("s99"),
      }),
    ).toThrow(/not a roster member/u);
  });

  test("spells every address container as a lossless handle and refuses any other string", () => {
    const rosterId = digest("a");
    const cases = [
      [{ kind: "module", modulePath: "src/app.tsx" }, `${rosterId}:src/app.tsx:s0`],
      [{ kind: "declaration", declaration: APP }, `${rosterId}:src/app.tsx#App:s12`],
      [
        {
          kind: "declaration",
          declaration: {
            scope: "component",
            modulePath: "src/pages/Home.page.tsx",
            componentName: "Home",
            localName: "$row_1",
          },
        },
        `${rosterId}:src/pages/Home.page.tsx#Home.$row_1:s3`,
      ],
    ] as const;
    for (const [container, handle] of cases) {
      const address = {
        rosterId,
        ref: { container, siteId: handle.slice(handle.lastIndexOf(":") + 1) },
      };
      expect(formatAuthoredSiteHandle(address)).toBe(handle);
      expect(parseAuthoredSiteHandle(handle)).toEqual(address);
      // A page context row spells the same tail, and a component row the declaration part of it.
      const tail = handle.slice(rosterId.length + 1);
      expect(formatAuthoredSiteRef(address.ref)).toBe(tail);
      if (container.kind === "declaration")
        expect(formatAuthoredDeclarationRef(container.declaration)).toBe(
          tail.slice(0, tail.lastIndexOf(":")),
        );
    }
    for (const bad of [
      `${rosterId}:src/app.tsx`,
      `${rosterId}:src/app.tsx:x1`,
      `${rosterId}:src/app.tsx:s01`,
      `${rosterId}:src/app.tsx#:s1`,
      `${rosterId}:src/app.tsx#A.b.c:s1`,
      `${rosterId}:../app.tsx:s1`,
      `b3:${"A".repeat(32)}:src/app.tsx:s1`,
      ` ${rosterId}:src/app.tsx:s1`,
      `${rosterId}:src/app.tsx:s1 `,
      7,
      null,
      { rosterId, ref: moduleRef("s1") },
    ])
      expect(() => parseAuthoredSiteHandle(bad), JSON.stringify(bad)).toThrow(
        AuthoredSiteRosterError,
      );
    expect(() =>
      formatAuthoredSiteHandle({
        rosterId,
        ref: {
          container: { kind: "declaration", declaration: { ...APP, localName: "a.b" } },
          siteId: "s1",
        },
      }),
    ).toThrow(/no handle spelling/u);
    expect(() =>
      formatAuthoredSiteHandle({
        rosterId,
        ref: { container: { kind: "module", modulePath: "src/a:b.tsx" }, siteId: "s1" },
      }),
    ).toThrow(/no handle spelling/u);
  });

  test("splits a handle at its base and short handle, and joins a short handle only with the tag of the handle it makes", () => {
    const rosterId = digest("a");
    const cases = [
      [`${rosterId}:src/app.tsx`, "#App:s12"],
      [`${rosterId}:src/app.tsx`, ":s0"],
      [`${rosterId}:src/routes/tasks/[id].tsx`, "#TaskPage.$row_1:s3"],
      [`${rosterId}:src/routes/[...rest].tsx`, ":s4"],
    ] as const;
    for (const [base, rest] of cases) {
      const handle = `${base}${rest}`;
      parseAuthoredSiteHandle(handle);
      expect(splitAuthoredSiteHandle(handle)).toEqual({ base, short: rest });
      expect(isAuthoredSiteHandleBase(base)).toBe(true);
      const tag = authoredSiteHandleTag(handle);
      expect(tag).toMatch(/^[0-9a-f]{8}$/u);
      const short = `${rest}@${tag}`;
      expect(joinAuthoredSiteHandle(base, short)).toEqual({ ok: true, handle });
      // Base and short handle joined as one string name the handle too.
      expect(joinAuthoredSiteHandle(undefined, `${base}${short}`)).toEqual({ ok: true, handle });
      // Without its tag a short handle names no site; without a base it waits for one.
      expect(joinAuthoredSiteHandle(base, rest)).toEqual({ ok: false, reason: "not-printed" });
      expect(joinAuthoredSiteHandle(undefined, short)).toEqual({ ok: false, reason: "no-base" });
    }
    // A short handle printed under one base names no site beside another: another roster's (a
    // read before a save) or another module's (another block of one read). Nor does one with the
    // tag of another row of the block whose base is sent.
    const printed = `#App:s12@${authoredSiteHandleTag(`${rosterId}:src/app.tsx#App:s12`)}`;
    for (const other of [`${digest("b")}:src/app.tsx`, `${rosterId}:src/panel.tsx`]) {
      expect(joinAuthoredSiteHandle(other, printed)).toEqual({ ok: false, reason: "not-printed" });
      expect(joinAuthoredSiteHandle(undefined, `${other}${printed}`)).toEqual({
        ok: false,
        reason: "tag-mismatch",
      });
    }
    const otherRow = authoredSiteHandleTag(`${digest("b")}:src/app.tsx#App:s3`);
    expect(joinAuthoredSiteHandle(`${digest("b")}:src/app.tsx`, `#App:s12@${otherRow}`)).toEqual({
      ok: false,
      reason: "not-printed",
    });
    // A whole handle and every node id form pass through, with or without a base.
    for (const value of [
      `${rosterId}:src/app.tsx#App:s12`,
      "decl:app#App",
      "collection:tasks",
      "route:/tasks",
      "a:abc",
      "s5",
    ]) {
      expect(joinAuthoredSiteHandle(undefined, value)).toEqual({ ok: true, handle: value });
      expect(joinAuthoredSiteHandle(`${rosterId}:src/app.tsx`, value)).toEqual({
        ok: true,
        handle: value,
      });
    }
    for (const bad of [
      `${rosterId}:src/app.tsx#App`,
      `${rosterId}:src/app.tsx:s1`,
      `${rosterId}:`,
      "src/app.tsx",
      [`${rosterId}:src/app.tsx`],
    ])
      expect(isAuthoredSiteHandleBase(bad), JSON.stringify(bad)).toBe(false);
    expect(splitAuthoredSiteHandle(`${rosterId}:src/app.tsx`)).toBeUndefined();
    expect(splitAuthoredSiteHandle("#App:s12")).toBeUndefined();
  });

  test("keeps equal occurrences distinct and encodes nested-helper declaration containers", () => {
    const equalRows = rows().map((row) =>
      row.ref.container.kind === "module" && (row.ref.siteId === "s5" || row.ref.siteId === "s6")
        ? { ...row, contentId: digest("d") }
        : row,
    );
    const roster = authoredSiteRoster(payload(equalRows));
    const equal = roster.rows.filter((row) => row.contentId === digest("d"));
    expect(equal.map((row) => row.ref.siteId)).toEqual(["s5", "s6"]);

    const nestedRef: AuthoredSiteRef = {
      container: {
        kind: "declaration",
        declaration: {
          scope: "component",
          modulePath: "src/app.tsx",
          componentName: "App",
          localName: "helper",
        },
      },
      siteId: "s0",
    };
    expect(decodeAuthoredSiteRef(encodeAuthoredSiteRef(nestedRef))).toEqual(nestedRef);

    const snapshot = decodeAuthoredSiteRef(encodeAuthoredSiteRef(nestedRef));
    const first = encodeAuthoredSiteRef(snapshot);
    const second = encodeAuthoredSiteRef(snapshot);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    first[0] = first[0]! ^ 1;
    expect(encodeAuthoredSiteRef(snapshot)).toEqual(second);

    const mutable = {
      container: { kind: "module" as const, modulePath: "src/app.tsx" },
      siteId: "s1",
    };
    const before = encodeAuthoredSiteRef(mutable);
    mutable.siteId = "s2";
    expect(encodeAuthoredSiteRef(mutable)).not.toEqual(before);
  });

  test("refuses hostile, noncanonical, stale, and incomplete carriers without invoking getters", () => {
    let getterCalls = 0;
    const hostile = { ...payload() } as Record<string, unknown>;
    Object.defineProperty(hostile, "rows", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return rows();
      },
    });
    expect(() => authoredSiteRoster(hostile as unknown as AuthoredSiteRosterPayloadV1)).toThrow(
      /own enumerable data property/u,
    );
    expect(getterCalls).toBe(0);

    const sparse = Array(rows().length + 1);
    rows().forEach((row, index) => {
      sparse[index] = row;
    });
    expect(() => authoredSiteRoster(payload(sparse))).toThrow(/dense array/u);
    expect(() => authoredSiteRoster({ ...payload(), smuggled: "patch-id" } as never)).toThrow(
      /missing or unexpected/u,
    );
    const symbolCarrier = { ...payload() } as AuthoredSiteRosterPayloadV1 & Record<symbol, unknown>;
    symbolCarrier[Symbol("smuggled")] = "patch-id";
    expect(() => authoredSiteRoster(symbolCarrier)).toThrow(/symbol key/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "statement" ? ({ ...row, smuggled: "runtime-key" } as never) : row,
          ),
        ),
      ),
    ).toThrow(/missing or unexpected/u);
    expect(() =>
      authoredSiteRoster(Object.assign(Object.create({ inherited: true }), payload())),
    ).toThrow(/ordinary or null prototype/u);
    expect(() =>
      authoredSiteRoster({
        ...payload(),
        head: { ...payload().head, sessionId: "bad\ud800" },
      }),
    ).toThrow(/unpaired surrogate/u);
    expect(() =>
      authoredSiteRoster({
        ...payload(),
        head: { ...payload().head, projectId: digest("e") },
      } as never),
    ).toThrow(/canonical npr2_b3 id/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "declaration" && row.declarations.some((ref) => ref.localName === "App")
              ? { ...row, declarations: [APP, APP] }
              : row,
          ),
        ),
      ),
    ).toThrow(/repeats a binding/u);
    expect(() =>
      validateAuthoredSiteRoster({
        ...authoredSiteRoster(payload()),
        rosterId: digest("f"),
      }),
    ).toThrow(/digest mismatch/u);
  });

  test("snapshots dense data arrays without invoking accessors or accepting extra keys", () => {
    let getterCalls = 0;
    const accessor = [...rows()];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return rows()[0];
      },
    });
    const hidden = [...rows()];
    Object.defineProperty(hidden, "0", { enumerable: false });
    const extra = Object.assign([...rows()], { extra: true });
    const symbol = [...rows()];
    Object.defineProperty(symbol, Symbol("extra"), { value: true });
    // An extra key cannot compensate for a missing index in the key count.
    const substituted = [...rows()];
    // oxlint-disable-next-line typescript/no-array-delete -- the hole is the hostile input under test
    delete substituted[0];
    Object.defineProperty(substituted, "extra", { value: true });
    const trapped = new Proxy([...rows()], {
      getOwnPropertyDescriptor() {
        throw new Error("descriptor trap");
      },
    });
    for (const input of [accessor, hidden, extra, symbol, substituted, trapped]) {
      expect(() => authoredSiteRoster(payload(input))).toThrowError(
        expect.objectContaining({ reason: "malformed-roster" }),
      );
    }
    expect(getterCalls).toBe(0);

    const input = structuredClone(rows());
    const canonical = authoredSiteRoster(payload(input));
    const bytes = encodeAuthoredSiteRoster(canonical);
    expect(canonical.rows).not.toBe(input);
    expect(canonical.rows[0]!.occurrencePath).not.toBe(input[0]!.occurrencePath);
    Object.assign(input[0]!.occurrencePath[0]!, { index: 99 });
    expect(encodeAuthoredSiteRoster(canonical)).toEqual(bytes);
    expect(Object.isFrozen(canonical.rows[0]!.occurrencePath)).toBe(true);
  });

  test("reuses owned snapshot rows and still snapshots or refuses look-alikes", () => {
    const canonical = authoredSiteRoster(payload());
    const successorHead = { ...payload().head, seq: 4 };
    const rebound = authoredSiteRoster({ ...payload(canonical.rows), head: successorHead });
    const plain = authoredSiteRoster({
      ...payload(structuredClone(canonical.rows) as AuthoredSiteRosterRow[]),
      head: successorHead,
    });
    expect(rebound.rows.every((row, index) => row === canonical.rows[index])).toBe(true);
    expect(plain.rows.some((row, index) => row === canonical.rows[index])).toBe(false);
    expect(rebound.rosterId).toBe(plain.rosterId);
    expect(encodeAuthoredSiteRoster(rebound)).toEqual(encodeAuthoredSiteRoster(plain));

    const decoded = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(canonical));
    expect(decoded.rows.some((row, index) => row === canonical.rows[index])).toBe(false);
    expect(
      authoredSiteRoster(payload(decoded.rows)).rows.every(
        (row, index) => row === decoded.rows[index],
      ),
    ).toBe(true);

    const [first, ...rest] = canonical.rows;
    const copy = { ...first! };
    const fromCopy = authoredSiteRoster(payload([copy, ...rest]));
    expect(fromCopy.rows[0]).not.toBe(copy);
    expect(fromCopy.rosterId).toBe(canonical.rosterId);
    expect(() =>
      authoredSiteRoster(payload([{ ...first!, contentId: "b3:bad" } as never, ...rest])),
    ).toThrow(/canonical b3 id/u);

    let ownKeysCalls = 0;
    const proxy = new Proxy(first!, {
      ownKeys: (target) => {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
    });
    const fromProxy = authoredSiteRoster(payload([proxy, ...rest]));
    expect(ownKeysCalls).toBeGreaterThan(0);
    expect(fromProxy.rows[0]).not.toBe(proxy);
    expect(fromProxy.rosterId).toBe(canonical.rosterId);
    const trapped = new Proxy(first!, {
      getOwnPropertyDescriptor: () => {
        throw new Error("trap");
      },
    });
    expect(() => authoredSiteRoster(payload([trapped, ...rest]))).toThrowError(
      expect.objectContaining({ reason: "malformed-roster" }),
    );

    let getterCalls = 0;
    const getter = { ...first! };
    Object.defineProperty(getter, "contentId", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return first!.contentId;
      },
    });
    expect(() => authoredSiteRoster(payload([getter, ...rest]))).toThrow(
      /own enumerable data property/u,
    );
    expect(getterCalls).toBe(0);
  });

  test("rejects invalid and oversized byte carriers before copying them", () => {
    const hostile = Object.defineProperty({}, Symbol.iterator, {
      get() {
        throw new Error("iterator must not be read");
      },
    });
    const oversized = new Uint8Array(4 * 1024 * 1024 + 1);
    let iteratorReads = 0;
    Object.defineProperty(oversized, Symbol.iterator, {
      get() {
        iteratorReads += 1;
        throw new Error("oversized carrier must not be copied");
      },
    });
    const accessorCarrier = new Uint8Array([0]);
    let byteLengthReads = 0;
    Object.defineProperty(accessorCarrier, "byteLength", {
      get() {
        byteLengthReads += 1;
        throw new Error("byteLength getter must not be read");
      },
    });

    for (const decode of [
      decodeAuthoredSiteRef,
      decodeAuthoredSiteRoster,
      decodeAuthoredSiteAddress,
    ]) {
      expect(() => decode(hostile as never)).toThrow(/must be a Uint8Array/u);
      expect(() => decode(oversized)).toThrow(/at most 4 MiB/u);
      expect(() => decode(accessorCarrier)).toThrow();
    }
    expect(iteratorReads).toBe(0);
    expect(byteLengthReads).toBe(0);
  });

  test("refuses invalid role mappings, owner allocation, containment, and declaration containers", () => {
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "statement"
              ? { ...row, occurrencePath: [step("If", "argument", 0)] }
              : row,
          ),
        ),
      ),
    ).toThrow(/role is invalid for If/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.ref.siteId === "s6" && row.ref.container.kind === "module"
              ? { ...row, ref: moduleRef("s7") }
              : row,
          ),
        ),
      ),
    ).toThrow(/contiguous canonical-preorder/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "block" ? { ...row, sourceParent: moduleRef("s1") } : row,
          ),
        ),
      ),
    ).toThrow(/not the nearest selected ancestor/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().filter(
            (row) =>
              !(
                row.kind === "declaration" &&
                row.declarations.some((ref) => ref.localName === "App")
              ),
          ),
        ),
      ),
    ).toThrow(/declaration container has no declaration source row/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "element" && row.head.kind === "fragment"
              ? { ...row, childPath: [step("Element", "content", 1)] }
              : row,
          ),
        ),
      ),
    ).toThrow(/exact path suffix/u);
  });

  test("requires Module-rooted paths and the exact nearest selected source parent", () => {
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "statement"
              ? { ...row, occurrencePath: [step("Block", "statement", 0)] }
              : row,
          ),
        ),
      ),
    ).toThrow(/must begin at Module/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "element" && row.head.kind === "intrinsic"
              ? { ...row, sourceParent: moduleRef("s3") }
              : row,
          ),
        ),
      ),
    ).toThrow(/not the nearest selected ancestor/u);
    expect(() =>
      authoredSiteRoster(
        payload(rows().map((row) => (row.kind === "block" ? { ...row, sourceParent: null } : row))),
      ),
    ).toThrow(/omits the nearest selected ancestor/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "element" && row.head.kind === "component"
              ? { ...row, occurrencePath: m3Element }
              : row,
          ),
        ),
      ),
    ).toThrow(/repeats an occurrence path/u);
  });

  test("requires the exact declaration owner root and nearest JSX parent/path suffix", () => {
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.ref.container.kind === "declaration"
              ? {
                  ...row,
                  occurrencePath: [step("Module", "statement", 1), ...row.occurrencePath.slice(1)],
                }
              : row,
          ),
        ),
      ),
    ).toThrow(/owner must be a strict ancestor/u);

    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "element" && row.head.kind === "control-flow"
              ? { ...row, childPath: row.occurrencePath }
              : row,
          ),
        ),
      ),
    ).toThrow(/exact path suffix/u);

    const nestedPath = [...appFragment, step("Fragment", "content", 0)] as const;
    const nested: AuthoredSiteRosterRow = {
      kind: "element",
      ref: appRef("s2"),
      sourceParent: appRef("s1"),
      occurrencePath: nestedPath,
      contentId: digest("c"),
      span: { start: 35, end: 45 },
      head: { kind: "intrinsic", tag: "span" },
      syntacticParent: appRef("s1"),
      attributes: { literal: [], nonLiteral: false },
      childPath: [step("Fragment", "content", 0)],
    };
    expect(authoredSiteRoster(payload([...rows(), nested])).rows).toHaveLength(10);
    expect(() =>
      authoredSiteRoster(payload([...rows(), { ...nested, syntacticParent: appRef("s0") }])),
    ).toThrow(/not the nearest JSX ancestor/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "element" && row.head.kind === "fragment"
              ? { ...row, syntacticParent: null }
              : row,
          ),
        ),
      ),
    ).toThrow(/omits the nearest JSX ancestor/u);
  });

  test("catalog metadata never owns an authored declaration or statement site", () => {
    for (const kind of ["Instance", "InstanceMember", "Assembly"] as const) {
      expect(AUTHORED_DECLARATION_NORM_KINDS).not.toContain(kind);
      expect(AUTHORED_STATEMENT_NORM_KINDS).not.toContain(kind);
    }
  });

  test("enforces the closed declaration and statement NF-kind sets", () => {
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "declaration" ? { ...row, nfKind: "Return" as const } : row,
          ) as never,
        ),
      ),
    ).toThrow(/cannot own a declaration row/u);
    expect(() =>
      authoredSiteRoster(
        payload(
          rows().map((row) =>
            row.kind === "statement" ? { ...row, nfKind: "Ident" as const } : row,
          ) as never,
        ),
      ),
    ).toThrow(/cannot own a statement row/u);

    const exprAsDeclaration = rows().map((row) =>
      row.kind === "declaration" && row.ref.siteId === "s2"
        ? { ...row, nfKind: "ExprStmt" as const }
        : row,
    );
    const exprAsStatement = rows().map((row) =>
      row.kind === "statement" ? { ...row, nfKind: "ExprStmt" as const } : row,
    );
    expect(authoredSiteRoster(payload(exprAsDeclaration)).rows).toHaveLength(9);
    expect(authoredSiteRoster(payload(exprAsStatement)).rows).toHaveLength(9);
  });
});

describe("authored-site roster successor by module", () => {
  /** `rows()` moved to module `path`. */
  const moved = (path: string): AuthoredSiteRosterRow[] =>
    JSON.parse(JSON.stringify(rows()).replaceAll('"src/app.tsx"', JSON.stringify(path)));
  const next = { ...payload().head, seq: 4 };
  const whole = (...modules: (readonly AuthoredSiteRosterRow[])[]) =>
    authoredSiteRoster({ ...payload(modules.flat()), head: next });
  const previous = authoredSiteRoster(payload([...rows(), ...moved("src/b.tsx")]));

  test("equals the roster of the whole rows for a replaced, removed and added module", () => {
    for (const [modules, expected] of [
      [new Map([["src/b.tsx", moved("src/b.tsx")]]), whole(rows(), moved("src/b.tsx"))],
      [new Map([["src/b.tsx", []]]), whole(rows())],
      [
        new Map([["src/0.tsx", moved("src/0.tsx")]]),
        whole(moved("src/0.tsx"), rows(), moved("src/b.tsx")),
      ],
      [
        new Map([
          ["src/app.tsx", []],
          ["src/b.tsx", rows()],
        ]),
        undefined,
      ],
    ] as const) {
      if (expected === undefined) {
        expect(() => authoredSiteRosterSuccessorV1(previous, next, modules)).toThrow(
          AuthoredSiteRosterError,
        );
        continue;
      }
      const successor = authoredSiteRosterSuccessorV1(previous, next, modules);
      expect(successor.rosterId).toBe(expected.rosterId);
      expect(JSON.stringify(successor.rows)).toBe(JSON.stringify(expected.rows));
    }
  });

  test("refuses a roster it did not build", () => {
    const copy = { ...previous, rows: [...previous.rows] } as typeof previous;
    expect(() => authoredSiteRosterSuccessorV1(copy, next, new Map())).toThrow(
      AuthoredSiteRosterError,
    );
  });
});

describe("a roster carrier of either kind, decoded against a known roster", () => {
  /** `rows()` moved to module `path`. */
  const moved = (path: string): AuthoredSiteRosterRow[] =>
    JSON.parse(JSON.stringify(rows()).replaceAll('"src/app.tsx"', JSON.stringify(path)));
  const basis = Object.freeze({
    kind: "program" as const,
    programId: "demo",
    revisionId: null,
    sourceId: digest("c"),
  });
  const projectOf = (moduleB: readonly AuthoredSiteRosterRow[], seq = 3) =>
    authoredSiteRoster({ ...payload([...rows(), ...moduleB]), head: { ...payload().head, seq } });
  const programOf = (moduleB: readonly AuthoredSiteRosterRow[]) =>
    programAuthoredSiteRosterV1({ basis, rows: [...rows(), ...moduleB] });
  /** src/b.tsx with one row's content changed. */
  const changedB = () =>
    moved("src/b.tsx").map((row, index) =>
      index === 3 ? { ...row, contentId: digest("e") } : row,
    );
  /** Pairs of a roster and its successor with src/b.tsx changed, of each kind. */
  const successions = () =>
    [
      [projectOf(moved("src/b.tsx")), projectOf(changedB(), 4)],
      [programOf(moved("src/b.tsx")), programOf(changedB())],
    ] as const;
  /** `run`'s value, the module parts it validated and the rosters it built. */
  const counted = <T>(run: () => T): { value: T; parts: number; builds: number } => {
    const work = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => void work.set(name, (work.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const value = run();
      return {
        value,
        parts: work.get("atlas.authored-site-roster.parts-validated") ?? 0,
        builds:
          (work.get("atlas.authored-site-roster.builds") ?? 0) +
          (work.get("atlas.authored-site-roster.program-builds") ?? 0),
      };
    } finally {
      delete global.__karstWorkSinkV1;
    }
  };
  /** A decode's outcome as data: the roster's id and rows, or its refusal. */
  const verdict = (run: () => SourceAuthoredSiteRosterV1) => {
    try {
      const roster = run();
      return { rosterId: roster.rosterId, rows: JSON.stringify(roster.rows) };
    } catch (error) {
      if (!(error instanceof AuthoredSiteRosterError)) throw error;
      return { reason: error.reason, message: error.message };
    }
  };
  /** A carrier's top-level fields: roster id, index, then one part body per module. */
  const fieldsOf = (bytes: Uint8Array): Uint8Array[] => {
    const fields: Uint8Array[] = [];
    for (let offset = 0; offset < bytes.length;) {
      let length = 0;
      for (let scale = 1; ; scale *= 128) {
        const byte = bytes[offset++]!;
        length += (byte & 0x7f) * scale;
        if ((byte & 0x80) === 0) break;
      }
      fields.push(bytes.subarray(offset, offset + length));
      offset += length;
    }
    return fields;
  };
  const carrierOf = (fields: readonly Uint8Array[]): Uint8Array =>
    Uint8Array.from(fields.flatMap((field) => [...lengthPrefixedBytes(field)]));

  test("carries a project or program roster as its index carrier and parts, and round-trips it", () => {
    for (const roster of successions().map(([before]) => before)) {
      const bytes = encodeAuthoredSiteRoster(roster);
      const parts = [...partTreeObjectsV1(authoredSiteRosterTreeV1(roster)).parts].sort((a, b) =>
        a.modulePath < b.modulePath ? -1 : 1,
      );
      expect(parts).toHaveLength(2);
      expect(bytes).toEqual(
        Uint8Array.from([
          ...encodeAuthoredSiteRosterIndexV1(roster),
          ...parts.flatMap((part) => [...part.bytes]),
        ]),
      );
      const decoded = decodeAuthoredSiteRoster(bytes);
      expect(decoded).toEqual(roster);
      expect(encodeAuthoredSiteRoster(decoded)).toEqual(bytes);
    }
  });

  test("bounds a program carrier when it is encoded and decoded", () => {
    // One module whose part fits in 4 MiB; the index repeats its path and takes the carrier past it.
    const modulePath = `src/${"d/".repeat(170_000)}m.tsx`;
    const statements = Array.from({ length: 12 }, (_, index): AuthoredSiteRosterRow => ({
      kind: "statement",
      ref: { container: { kind: "module", modulePath }, siteId: `s${index}` },
      sourceParent: null,
      occurrencePath: [step("Module", "statement", index)],
      contentId: digest("a"),
      span: { start: index, end: index },
      nfKind: "ExprStmt",
    }));
    expect(() => authoredSiteRoster(payload(statements))).toThrow(/exceed 4 MiB/u);
    const program = programAuthoredSiteRosterV1({ basis, rows: statements });
    expect(() => encodeAuthoredSiteRoster(program)).toThrow(/exceed 4 MiB/u);
    const index = encodeAuthoredSiteRosterIndexV1(program);
    const part = partTreeObjectsV1(authoredSiteRosterTreeV1(program)).parts[0]!.bytes;
    expect(part.byteLength).toBeLessThan(4 * 1024 * 1024);
    const carrier = new Uint8Array(index.byteLength + part.byteLength);
    carrier.set(index);
    carrier.set(part, index.byteLength);
    expect(() => decodeAuthoredSiteRoster(carrier)).toThrow(/at most 4 MiB/u);
  });

  test("returns a fresh frozen roster that atlas knows by identity", () => {
    for (const [before] of successions()) {
      const known = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(before));
      const bytes = encodeAuthoredSiteRoster(before);
      const decoded = counted(() => decodeAuthoredSiteRoster(bytes, known));
      expect(decoded.builds).toBe(1);
      const roster = decoded.value;
      expect(roster).not.toBe(known);
      expect(roster).not.toBe(before);
      expect(Object.isFrozen(roster)).toBe(true);
      expect(Object.isFrozen(roster.rows)).toBe(true);
      expect(isCanonicalAuthoredSiteRosterV1(roster)).toBe(roster.revision === 1);
      // Lookups and validation read it as it is: nothing is built or validated again.
      const lookups = counted(() => {
        for (const row of roster.rows)
          expect(
            resolveAuthoredSiteAddress(roster, { rosterId: roster.rosterId, ref: row.ref }),
          ).toBe(row);
        return validateSourceAuthoredSiteRosterV1(roster);
      });
      expect(lookups.builds).toBe(0);
      expect(lookups.parts).toBe(0);
    }
  });

  test("reuses only a known roster's byte-equal parts, and gives the roster a cold decode gives", () => {
    for (const [before, after] of successions()) {
      const known = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(before));
      const bytes = encodeAuthoredSiteRoster(after);
      const warm = counted(() => decodeAuthoredSiteRoster(bytes, known));
      const cold = counted(() => decodeAuthoredSiteRoster(bytes));
      // Only the changed module is decoded and validated.
      expect(warm.parts).toBe(1);
      expect(cold.parts).toBe(2);
      expect(verdict(() => warm.value)).toEqual(verdict(() => cold.value));
      expect(warm.value.rosterId).toBe(after.rosterId);
      const inApp = (row: AuthoredSiteRosterRow) =>
        (row.ref.container.kind === "module"
          ? row.ref.container.modulePath
          : row.ref.container.declaration.modulePath) === "src/app.tsx";
      expect(warm.value.rows.filter(inApp).every((row) => known.rows.includes(row))).toBe(true);
      expect(warm.value.rows.some((row) => known.rows.includes(row) && !inApp(row))).toBe(false);
      // Equal bytes: nothing is decoded again, and the roster is a fresh object.
      const same = counted(() => decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(before), known));
      expect(same.parts).toBe(0);
      expect(same.value).not.toBe(known);
      expect(same.value).toEqual(known);
      expect(same.value.rows.every((row, index) => row === known.rows[index])).toBe(true);
      // A roster atlas did not build, decode or validate lends nothing.
      expect(counted(() => decodeAuthoredSiteRoster(bytes, structuredClone(known))).parts).toBe(2);
    }
  });

  test("yields once for each part it decodes, from a carrier copied when called", () => {
    const [[before, after]] = successions();
    const known = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(before));
    const run = (from?: SourceAuthoredSiteRosterV1) => {
      const bytes = encodeAuthoredSiteRoster(after);
      const steps = authoredSiteRosterDecodeStepsV1(bytes, from);
      bytes.fill(0);
      for (let yields = 0; ; yields += 1) {
        const step = steps.next();
        if (step.done === true) return { yields, roster: step.value };
      }
    };
    expect(run(known).yields).toBe(1);
    const cold = run();
    expect(cold.yields).toBe(2);
    expect(cold.roster.rosterId).toBe(after.rosterId);
  });

  test("refuses each tampered carrier as a decode without the known roster does", () => {
    const [[before, after]] = successions();
    const known = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(before));
    const [id, index, app, b] = fieldsOf(encodeAuthoredSiteRoster(after)) as [
      Uint8Array,
      Uint8Array,
      Uint8Array,
      Uint8Array,
    ];
    const [beforeId, beforeIndex] = fieldsOf(encodeAuthoredSiteRoster(before));
    const flipped = Uint8Array.from(app);
    flipped[flipped.length - 1] ^= 1;
    // The app part with its rows out of ref order: each row decodes, the part is noncanonical.
    const appRows = fieldsOf(app.subarray(1));
    const unordered = Uint8Array.from([app[0]!, ...carrierOf([...appRows].reverse())]);
    const flippedB = Uint8Array.from(b);
    flippedB[flippedB.length - 1] ^= 1;
    // `reuses`: the warm decode reaches the unchanged app part intact and takes `known`'s.
    const tampered: readonly (readonly [string, Uint8Array, string, boolean])[] = [
      [
        "a flipped byte in the unchanged part: it is not reused",
        carrierOf([id, index, flipped, b]),
        "malformed-roster",
        false,
      ],
      [
        "a flipped byte in the changed part",
        carrierOf([id, index, app, flippedB]),
        "malformed-roster",
        true,
      ],
      [
        "a reused part's rows reordered",
        carrierOf([id, index, unordered, b]),
        "roster-id-mismatch",
        false,
      ],
      ["reordered parts", carrierOf([id, index, b, app]), "malformed-roster", true],
      ["a repeated part", carrierOf([id, index, app, app, b]), "malformed-roster", true],
      ["a dropped part", carrierOf([id, index, app]), "roster-id-mismatch", true],
      [
        "a wrong roster id",
        carrierOf([lengthPrefixedUtf8(digest("f")).subarray(1), index, app, b]),
        "roster-id-mismatch",
        true,
      ],
      [
        "another roster's index and id",
        carrierOf([beforeId!, beforeIndex!, app, b]),
        "roster-id-mismatch",
        true,
      ],
      [
        "a trailing byte",
        Uint8Array.from([...carrierOf([id, index, app, b]), 0]),
        "malformed-roster",
        true,
      ],
    ];
    for (const [name, carrier, reason, reuses] of tampered) {
      const warm = counted(() => verdict(() => decodeAuthoredSiteRoster(carrier, known)));
      const cold = counted(() => verdict(() => decodeAuthoredSiteRoster(carrier)));
      expect({ name, ...warm.value }).toEqual({ name, ...cold.value });
      expect({ name, reason: warm.value.reason }).toEqual({ name, reason });
      expect({ name, reused: warm.parts < cold.parts }).toEqual({ name, reused: reuses });
    }
  });

  test("checks a reused part's component heads against the other modules again", () => {
    // src/a.tsx declares Button; src/b.tsx's component element binds it.
    const moduleA = moved("src/a.tsx").filter(
      (row) => !(row.kind === "element" && row.head.kind === "component"),
    );
    const moduleB = moved("src/b.tsx").map((row) =>
      row.kind === "element" && row.head.kind === "component"
        ? { ...row, head: { ...row.head, binding: { ...BUTTON, modulePath: "src/a.tsx" } } }
        : row,
    );
    const original = authoredSiteRoster(payload([...moduleA, ...moduleB]));
    const known = decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(original));
    // src/a.tsx stops declaring Button, a valid part on its own; src/b.tsx is unchanged.
    const droppedA = moduleA.map((row) =>
      row.kind === "declaration" && row.declarations.some((ref) => ref.localName === "Button")
        ? { ...row, declarations: [] }
        : row,
    );
    const [, , partA] = fieldsOf(encodeAuthoredSiteRoster(authoredSiteRoster(payload(droppedA))));
    const [id, index, , partB] = fieldsOf(encodeAuthoredSiteRoster(original));
    const carrier = carrierOf([id!, index!, partA!, partB!]);
    const warm = counted(() => verdict(() => decodeAuthoredSiteRoster(carrier, known)));
    const cold = verdict(() => decodeAuthoredSiteRoster(carrier));
    expect(cold).toMatchObject({ reason: "unresolved-container" });
    expect(warm.value).toEqual(cold);
    // src/b.tsx was reused; only src/a.tsx was decoded.
    expect(warm.parts).toBe(1);
  });
});
