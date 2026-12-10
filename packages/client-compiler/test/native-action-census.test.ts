import type { NormProject } from "@karst/nf-transform";
import type { NormNode } from "@karst/nf-core";
import { Call } from "@karst/nf-core/nodes";
import { describe, expect, it } from "vitest";

import { NativeSolidDataCompileError } from "../src/compile/contracts";
import { admitNativeRouterActionProjection } from "../src/compile/native-action-census";

const PATH = "app/main.tsx";
const SOURCE_ID = "source-decl";
const ACTION_ID = "action-decl";
const QUERY_ID = "query-decl";

function node(
  kind: string,
  atoms: readonly string[],
  children: readonly NormNode[],
  id: string,
): NormNode {
  return { kind, atoms, children, id } as NormNode;
}

function sourceDeclaration(): NormNode {
  return node(
    "FuncDecl",
    ["saveTask"],
    [
      node("ParamList", [], [], "source-params"),
      node("Missing", [], [], "source-result"),
      node("Block", [], [], "source-body"),
      node("Missing", [], [], "source-type-params"),
    ],
    SOURCE_ID,
  );
}

function factoryCall(
  factory: "action" | "query",
  runtimeArguments: readonly NormNode[],
  typeArguments: readonly NormNode[] = [],
  id: string,
): NormNode {
  return node(
    "Call",
    [],
    [
      node("Ident", [factory], [], `${id}-head`),
      typeArguments.length === 0
        ? node("Missing", [], [], `${id}-type-args`)
        : node("TypeArgs", [], typeArguments, `${id}-type-args`),
      ...runtimeArguments,
    ],
    `${id}-call`,
  );
}

function parts(call: NormNode): {
  readonly runtimeArguments: readonly NormNode[];
  readonly typeArguments: readonly NormNode[];
} {
  if (!Call.is(call)) throw new Error("expected a Call");
  return { runtimeArguments: Call.args(call), typeArguments: Call.typeArgs(call) };
}

function namedSource(): NormNode {
  return node("Ident", ["saveTask"], [], "named-source");
}

/** A `TypeAnn` over one type node; `name[]` is an array of a keyword element. */
function typeAnn(text: string, id: string): NormNode {
  const array = text.endsWith("[]");
  const name = array ? text.slice(0, -2) : text;
  const named = array
    ? node("TypeKeyword", [name], [], `${id}-element`)
    : node("TypeRef", [name], [], `${id}-ref`);
  return node("TypeAnn", [], [array ? node("ArrayType", [], [named], `${id}-array`) : named], id);
}

function nativeLeaf(name: string, call: NormNode, id: string): NormNode {
  return node(
    "RouterServerActionDecl",
    [name],
    [call, node("Missing", [], [], `${id}-options`)],
    id,
  );
}

function projectOf(children: readonly NormNode[]): NormProject {
  return {
    files: [
      {
        path: PATH,
        nf: node("Module", [], children, "module"),
        imports: [],
      },
    ],
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
}

function namedActionProjection() {
  return {
    actions: [
      {
        actionProjectionId: "act-1",
        declarationSiteId: ACTION_ID,
        serverReferenceId: "ref-1",
      },
    ],
    roots: [
      {
        actionRootId: "root-1",
        declarationId: ACTION_ID,
        declarationOccurrencePath: "root.1",
        modulePath: PATH,
        exportName: "save",
        sourceKind: "named" as const,
        sourceDeclarationId: SOURCE_ID,
        serverReferenceId: "ref-1",
        actionProjectionId: "act-1",
      },
    ],
    emission: [
      {
        kind: "action" as const,
        side: "client" as const,
        modulePath: PATH,
        exportName: "save",
        projectionId: "act-1",
      },
    ],
  };
}

describe("managed action/query source identity", () => {
  it("keeps exact source identity when the call has explicit type arguments", () => {
    const untypedActionCall = factoryCall("action", [namedSource()], [], ACTION_ID);
    const typedActionCall = factoryCall(
      "action",
      [namedSource()],
      [typeAnn("SaveResult", "action-type")],
      ACTION_ID,
    );
    const untypedQueryCall = factoryCall(
      "query",
      [namedSource(), node("StrLit", ["tasks"], [], "query-key")],
      [],
      QUERY_ID,
    );
    const typedQueryCall = factoryCall(
      "query",
      [namedSource(), node("StrLit", ["tasks"], [], "query-key")],
      [typeAnn("string[]", "query-type")],
      QUERY_ID,
    );

    expect(parts(typedActionCall).runtimeArguments).toEqual(
      parts(untypedActionCall).runtimeArguments,
    );
    expect(parts(typedQueryCall).runtimeArguments).toEqual(
      parts(untypedQueryCall).runtimeArguments,
    );
    expect(parts(typedActionCall).runtimeArguments[0]).toMatchObject({
      kind: "Ident",
      atoms: ["saveTask"],
    });
    expect(parts(typedQueryCall).runtimeArguments[0]).toMatchObject({
      kind: "Ident",
      atoms: ["saveTask"],
    });
    expect(parts(typedActionCall).typeArguments.map((child) => child.kind)).toEqual(["TypeAnn"]);
    expect(parts(typedQueryCall).typeArguments.map((child) => child.kind)).toEqual(["TypeAnn"]);

    const untyped = admitNativeRouterActionProjection(
      projectOf([sourceDeclaration(), nativeLeaf("save", untypedActionCall, ACTION_ID)]),
      namedActionProjection(),
    );
    const typed = admitNativeRouterActionProjection(
      projectOf([sourceDeclaration(), nativeLeaf("save", typedActionCall, ACTION_ID)]),
      namedActionProjection(),
    );
    expect(untyped.roots[0]!.sourceDeclarationId).toBe(SOURCE_ID);
    expect(typed.roots[0]!.sourceDeclarationId).toBe(untyped.roots[0]!.sourceDeclarationId);
  });

  it("refuses a type-only suffix that would otherwise masquerade as the source", () => {
    const masquerade = typeAnn("saveTask", SOURCE_ID);
    const actionCall = factoryCall("action", [], [masquerade], ACTION_ID);
    const queryCall = factoryCall("query", [], [masquerade], QUERY_ID);
    expect(parts(actionCall).runtimeArguments).toEqual([]);
    expect(parts(queryCall).runtimeArguments).toEqual([]);
    expect(parts(actionCall).typeArguments[0]).toBe(masquerade);
    expect(parts(queryCall).typeArguments[0]).toBe(masquerade);

    let caught: unknown;
    try {
      admitNativeRouterActionProjection(
        projectOf([sourceDeclaration(), nativeLeaf("save", actionCall, ACTION_ID)]),
        namedActionProjection(),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NativeSolidDataCompileError);
    const error = caught as NativeSolidDataCompileError;
    expect(error.code).toBe("KST_COMPILE_WITNESS_INVALID");
    expect(error.message).toMatch(/lost its exact source runtime argument/);
    expect(error.message).not.toMatch(/not an exact reference/);
  });

  // A content id does not locate a declaration: each root names its occurrence (#1132).
  it("joins two identical action declarations of one module by occurrence", () => {
    const project = projectOf([
      sourceDeclaration(),
      nativeLeaf("save", factoryCall("action", [namedSource()], [], ACTION_ID), ACTION_ID),
      nativeLeaf("save", factoryCall("action", [namedSource()], [], ACTION_ID), ACTION_ID),
    ]);
    const twins = (first: string, second: string) => {
      const base = namedActionProjection();
      return {
        actions: [base.actions[0]!, { ...base.actions[0]!, actionProjectionId: "act-2" }],
        roots: [
          { ...base.roots[0]!, declarationOccurrencePath: first },
          {
            ...base.roots[0]!,
            actionRootId: "root-2",
            actionProjectionId: "act-2",
            declarationOccurrencePath: second,
          },
        ],
        emission: [base.emission[0]!, { ...base.emission[0]!, projectionId: "act-2" }],
      };
    };
    expect(
      admitNativeRouterActionProjection(project, twins("root.1", "root.2")).roots.map((root) => [
        root.actionProjectionId,
        root.declarationOccurrencePath,
      ]),
    ).toEqual([
      ["act-1", "root.1"],
      ["act-2", "root.2"],
    ]);
    expect(() => admitNativeRouterActionProjection(project, twins("root.1", "root.1"))).toThrow(
      /does not cover the exact RouterServerActionDecl roster/,
    );
    expect(() => admitNativeRouterActionProjection(project, twins("root.1", "root.0"))).toThrow(
      /has no exact RouterServerActionDecl/,
    );
  });
});
