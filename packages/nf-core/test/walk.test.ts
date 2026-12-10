import { describe, expect, test } from "vitest";

import * as N from "../src/generated/nodes.gen";
import {
  KINDS,
  RUNTIME_VISITOR_KEYS,
  TYPE_EDGE_CHILD_MASK,
  METADATA_CHILD_MASK,
  isMetadataChild,
  instanceRecordAtomsV1,
  makeNode,
  withInstanceMetadataV1,
  forEachTypeNameIn,
  VISITOR_KEYS,
  childAt,
  childCount,
  forEachChild,
  forEachRuntimeChild,
  isRuntimeChild,
  isTypeEdgeChild,
  mapChildren,
  someChild,
  someRuntimeChild,
  type NormKind,
  type NormNode,
} from "../src/index";
import { KIND_SCHEMA, type AtomField } from "../src/schema/kind-schema";
import { n, tree } from "./helpers";
import { typeAnnFrom } from "./type-text";

// The NF walker API: structural walks see every child,
// runtime walks skip type edges exactly where `RUNTIME_VISITOR_KEYS` does.

interface FieldChild {
  readonly kind: string;
  readonly children: readonly FieldChild[];
  readonly field: string;
}

/** A node of `kind` whose children name the field they sit in; list fields get two members. */
function fieldNode(kind: NormKind): {
  readonly kind: string;
  readonly children: readonly FieldChild[];
} {
  const children: FieldChild[] = [];
  for (const field of KIND_SCHEMA[kind].childFields) {
    const count = field.card === "list" ? 2 : 1;
    for (let i = 0; i < count; i += 1)
      children.push({ kind: "Missing", children: [], field: field.name });
  }
  return { kind, children };
}

describe("walker tables", () => {
  test("every kind has structural keys, runtime keys and a type-edge mask", () => {
    for (const table of [
      VISITOR_KEYS,
      RUNTIME_VISITOR_KEYS,
      TYPE_EDGE_CHILD_MASK,
      METADATA_CHILD_MASK,
    ]) {
      expect(Object.keys(table).sort()).toEqual([...KINDS].sort());
    }
  });

  test("isRuntimeChild agrees with RUNTIME_VISITOR_KEYS at every child of every kind", () => {
    for (const kind of KINDS) {
      const node = fieldNode(kind);
      const runtimeFields = new Set(RUNTIME_VISITOR_KEYS[kind]);
      const visited: string[] = [];
      forEachRuntimeChild(node, (child) => visited.push(child.field));
      node.children.forEach((child, i) => {
        expect([kind, i, isRuntimeChild(node, i)]).toEqual([
          kind,
          i,
          runtimeFields.has(child.field),
        ]);
        expect(isTypeEdgeChild(node, i) || isMetadataChild(node, i)).toBe(
          !runtimeFields.has(child.field),
        );
      });
      expect(visited).toEqual(
        node.children.map((c) => c.field).filter((f) => runtimeFields.has(f)),
      );
    }
  });
});

describe("walker functions", () => {
  const fn = tree(
    n(
      "FuncDecl",
      ["f"],
      [
        n("ParamList", [], [n("Param", ["a"], [typeAnnFrom("number", n), n("Missing")])]),
        typeAnnFrom("number", n),
        n("Block", [], [n("Return", [], [n("Ident", ["a"])])]),
        n("TypeParams", [], [n("TypeParam", ["T"], [n("Missing"), n("Missing")])]),
      ],
    ),
  );

  test("structural walks visit every child with its stored index", () => {
    const seen: string[] = [];
    forEachChild(fn, (child, i) => seen.push(`${i}:${child.kind}`));
    expect(seen).toEqual(["0:ParamList", "1:TypeAnn", "2:Block", "3:TypeParams", "4:Missing"]);
    expect(childCount(fn)).toBe(5);
    expect(childAt(fn, 2).kind).toBe("Block");
    expect(mapChildren(fn, (child, i) => `${child.kind}@${i}`)).toEqual([
      "ParamList@0",
      "TypeAnn@1",
      "Block@2",
      "TypeParams@3",
      "Missing@4",
    ]);
  });

  test("runtime walks skip type edges and never reach type text", () => {
    const kinds: string[] = [];
    const walk = (node: NormNode): void => {
      kinds.push(node.kind);
      forEachRuntimeChild(node, walk);
    };
    walk(fn);
    expect(kinds).toEqual([
      "FuncDecl",
      "ParamList",
      "Param",
      "Missing",
      "Block",
      "Return",
      "Ident",
    ]);
    expect(someRuntimeChild(fn, (child) => child.kind === "TypeAnn")).toBe(false);
    expect(someChild(fn, (child) => child.kind === "TypeAnn")).toBe(true);

    const call = tree(
      n(
        "Call",
        [],
        [n("Ident", ["g"]), n("TypeArgs", [], [typeAnnFrom("T", n)]), n("Ident", ["x"])],
      ),
    );
    const indexes: number[] = [];
    for (let i = 0; i < childCount(call); i += 1) if (isRuntimeChild(call, i)) indexes.push(i);
    expect(indexes).toEqual([0, 2]);

    const alias = tree(n("TypeAliasDecl", ["A"], [typeAnnFrom("string", n), n("Missing")]));
    forEachRuntimeChild(alias, () => {
      throw new Error("an erased declaration has no runtime child");
    });
    expect(isTypeEdgeChild(alias, 0)).toBe(true);
  });

  test("state is passed through, so a hot walker needs no closure; some stops at the first match", () => {
    const counter = { visits: 0 };
    const count = (_child: NormNode, _i: number, state: { visits: number }): void => {
      state.visits += 1;
    };
    forEachRuntimeChild(fn, count, counter);
    forEachChild(fn, count, counter);
    expect(counter.visits).toBe(2 + 5);

    const tested: number[] = [];
    expect(
      someChild(
        fn,
        (_child, i, limit: number) => {
          tested.push(i);
          return i >= limit;
        },
        1,
      ),
    ).toBe(true);
    expect(tested).toEqual([0, 1]);
  });

  test("an unknown kind is refused, also for inherited property names", () => {
    expect(() => isRuntimeChild({ kind: "Bogus", children: [] }, 0)).toThrow(
      /KST_MALFORMED_WIRE_INPUT: unknown kind Bogus/u,
    );
    expect(() => forEachRuntimeChild({ kind: "toString", children: [] }, () => {})).toThrow(
      /unknown kind toString/u,
    );
  });
});

describe("atom accessors", () => {
  const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  const members = (field: AtomField): readonly string[] => {
    if (field.card === "list" && field.tuple !== undefined) {
      return [
        `${field.item}Count`,
        ...field.tuple.map((m) => `${field.item}${capitalize(m.name)}`),
      ];
    }
    if (field.card === "list") return [field.name, `${field.item}Count`, field.item!];
    if (field.tuple !== undefined)
      return field.tuple.map((m) => `${field.name}${capitalize(m.name)}`);
    return [field.name];
  };

  test("every atom field of every kind has generated accessors", () => {
    const objects = N as unknown as Record<string, Record<string, unknown>>;
    for (const kind of KINDS) {
      for (const field of KIND_SCHEMA[kind].atomFields) {
        for (const member of members(field))
          expect([kind, member, typeof objects[kind]![member]]).toEqual([kind, member, "function"]);
      }
    }
  });
});

test("catalog metadata is structural identity and is excluded from runtime and type walks", () => {
  const marker = makeNode(
    "Instance",
    instanceRecordAtomsV1({
      id: "i:walk",
      item: "library:RecordList",
      version: `v:${"a".repeat(32)}`,
      seal: `b3:${"b".repeat(32)}`,
      fills: { data: { kind: "literal", value: "Binding" } },
    }),
    [],
  );
  const declaration = makeNode(
    "FuncDecl",
    ["f"],
    [
      makeNode("ParamList", [], []),
      makeNode("Missing", [], []),
      makeNode("Block", [], []),
      makeNode("Missing", [], []),
    ],
  );
  const marked = withInstanceMetadataV1(declaration, marker);
  expect(marked.id).not.toBe(declaration.id);
  expect(someChild(marked, (child) => child.kind === "Instance")).toBe(true);
  expect(someRuntimeChild(marked, (child) => child.kind === "Instance")).toBe(false);
  expect(isTypeEdgeChild(marked, N.FuncDecl.slots.instance)).toBe(false);
  const typeNames: string[] = [];
  forEachTypeNameIn(marked, (use) => {
    typeNames.push(use.name);
  });
  expect(typeNames).toEqual([]);
  expect(withInstanceMetadataV1(marked).id).toBe(declaration.id);
});
