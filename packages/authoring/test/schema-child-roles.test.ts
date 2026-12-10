import { beforeAll, describe, expect, test } from "vitest";
import { AUTHORED_NF_CHILD_ROLES_BY_KIND, type AuthoredNfChildRole } from "@karst/atlas";
import { KINDS, schemaChildRole, type NormKind, type NormNode } from "@karst/nf-core";
import { KIND_SCHEMA } from "@karst/nf-core/kind-schema";

import { buildKindCorpus } from "../../nf-transform/test/support/kind-corpus";
import { childRole } from "../src/authored-site-occurrences";

// Child roles at every child position of the NF kind corpus. The daemon reads the generated schema roles. A hand-written oracle in the current
// format (below) checks them, and every role is one `atlas` accepts for its parent kind.

const invariant = (reason: string): never => {
  throw new Error(reason);
};

/**
 * Hand-written role oracle in the current format: fixed fields store `Missing` when absent, so roles
 * follow raw child indexes; wrapper kinds (`AttrList`, `TypeArgs`, `VarDeclList`,
 * `InterfaceHeritageList`) hold their lists; type nodes nest below the type edge.
 */
function expectedChildRole(parent: NormNode, index: number): AuthoredNfChildRole {
  const child = parent.children[index];
  if (child === undefined) return invariant(`${parent.kind} child ${index} is absent`);
  const fixed = (...roles: readonly AuthoredNfChildRole[]): AuthoredNfChildRole =>
    roles[index] ?? invariant(`${parent.kind} child ${index} is outside its slots`);
  switch (parent.kind) {
    case "Module":
    case "Block":
    case "Default":
      return "statement";
    case "Instance":
    case "InstanceMember":
    case "Assembly":
    case "Missing":
    case "Ident":
    case "This":
    case "ImportMetaEnv":
    case "NumLit":
    case "StrLit":
    case "RegexLit":
    case "BoolLit":
    case "NullLit":
    case "JsxText":
    case "PropRead":
    case "ImportDecl":
    case "NamespaceImportDecl":
    case "SideEffectImport":
    case "Break":
    case "Continue":
    case "ChainMember":
    case "TypeKeyword":
    case "LiteralType":
    case "ComputedName":
    case "ImportAttrs":
    case "ThisType":
    case "Super":
      return invariant(`${parent.kind} cannot have child ${index}`);
    case "ClassDecl":
      return index < 4
        ? fixed("heritage", "type-arguments", "type-parameters", "interface-heritage-list")
        : "class-member";
    case "ClassField":
      return fixed("type-annotation", "initializer");
    case "ClassMethod":
    case "ClassConstructor":
      return fixed("method");
    case "EnumDecl":
      return "enum-member";
    case "EnumMember":
      return fixed("initializer");
    case "GlobalAugmentation":
      return "global-declaration";
    case "AmbientVar":
      return fixed("type-annotation");
    case "ClassComputedField":
      return fixed("key", "type-annotation", "initializer");
    case "ClassComputedMethod":
      return fixed("key", "method");
    case "ClassMethodOverload":
    case "FuncOverload":
      return fixed("overload-signature");
    case "VarDecl":
      return fixed("binding-target", "type-annotation", "initializer", "instance");
    case "VarDeclList":
      return "declarator";
    case "ExprStmt":
      return fixed("expression");
    case "Return":
    case "Throw":
    case "Spread":
    case "Prop":
    case "Attr":
    case "SpreadAttr":
      return fixed("value");
    case "Yield":
    case "Unary":
    case "Await":
    case "NonNull":
      return fixed("operand");
    case "AsExpr":
      return fixed("operand", "type-annotation");
    case "TypeAnn":
      return fixed("type");
    case "If":
    case "Cond":
      return fixed("test", "consequent", "alternate");
    case "While":
      return fixed("test", "body");
    case "ForOf":
      return fixed("binding-target", "iterable", "body");
    case "For":
      return fixed("initializer", "test", "update", "body");
    case "SwitchStmt":
      return index === 0 ? "discriminant" : "clause";
    case "Case":
      return index === 0 ? "case-test" : "statement";
    case "FuncDecl":
    case "InlineServerCallableDecl":
      return fixed("params", "return-type", "body", "type-parameters", "instance");
    case "ComponentDecl":
      return fixed(
        "params",
        "return-type",
        "body",
        "type-parameters",
        "type-annotation",
        "instance",
      );
    case "InlineServerFunction":
    case "FunctionExpr":
    case "Arrow":
      return fixed("params", "return-type", "body", "type-parameters");
    case "CoreActionDecl":
      return fixed("call");
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return fixed("call", "options", "instance");
    case "TypeAliasDecl":
      return fixed("type-annotation", "type-parameters", "instance");
    case "InterfaceDecl":
      return fixed("interface-members", "interface-heritage-list", "type-parameters", "instance");
    case "InterfaceHeritageList":
      return "interface-heritage";
    case "InterfaceMembers":
      return "interface-member";
    case "ComponentParams":
    case "ComponentPropsParam":
      return fixed("type-annotation");
    case "TypeParams":
      return "type-parameter";
    case "TypeParam":
      return fixed("constraint", "default");
    case "TemplateLit":
      return "substitution";
    case "TaggedTemplate":
      return fixed("tag", "type-arguments", "template");
    case "Binary":
    case "Logical":
      return fixed("left", "right");
    case "Assign":
      return fixed("assignment-target", "value");
    case "Update":
      return fixed("assignment-target");
    case "Call":
    case "New":
      return index === 0 ? "callee" : index === 1 ? "type-arguments" : "argument";
    case "ChainCall":
      return index === 0 ? "type-arguments" : "argument";
    case "TypeArgs":
      return "type-argument";
    case "CollectionDecl":
      return fixed("collection-name", "collection-fields", "options");
    case "DynamicImport":
      return fixed("specifier");
    case "Member":
    case "PrivateMember":
      return fixed("object");
    case "Index":
      return fixed("object", "index");
    case "OptionalChain":
      return index === 0 ? "base" : "chain-segment";
    case "ChainIndex":
      return fixed("index");
    case "ParamList":
      return "parameter";
    case "Param":
      return fixed("type-annotation", "default");
    case "PatternParam":
      return fixed("type-annotation", "binding", "default");
    case "ObjectLit":
      return child.kind === "Spread" ? "spread" : "property";
    case "MethodProp":
      return fixed("method");
    case "ComputedProp":
      return fixed("key", "value");
    case "ComputedMethodProp":
      return fixed("key", "method");
    case "ArrayLit":
      return child.kind === "Spread" ? "spread" : "element";
    case "Element":
      return index === 0
        ? "attributes"
        : index === 1
          ? "type-arguments"
          : index === 2
            ? "ref"
            : "content";
    case "AttrList":
      return "attribute";
    case "Fragment":
      return "content";
    case "RefWire":
      return fixed("ref");
    case "Try":
      return fixed("try-block", "catch-binding", "type-annotation", "catch-block", "finally-block");
    case "ArrayPattern":
      return child.kind === "RestElement" ? "rest" : "element";
    case "ObjectPattern":
      return child.kind === "RestElement" ? "rest" : "property";
    case "PatternProp":
    case "PatternDefault":
      return fixed("binding-target", "default");
    case "RestElement":
      return fixed("binding-target");
    case "AssignArrayPattern":
      return child.kind === "AssignRest" ? "rest" : "element";
    case "AssignObjectPattern":
      return child.kind === "AssignRest" ? "rest" : "property";
    case "AssignPatternProp":
    case "AssignDefault":
      return fixed("assignment-target", "default");
    case "AssignRest":
      return fixed("assignment-target");
    // Type nodes.
    case "ComputedPatternProp":
      return fixed("key", "binding-target");
    case "TypeRef":
    case "TypeQuery":
      return "type-argument";
    case "TemplateType":
      return "substitution";
    case "UnionType":
    case "IntersectionType":
      return "constituent";
    case "ArrayType":
      return fixed("element");
    case "TupleType":
      return "element";
    case "OptionalType":
    case "RestType":
    case "NamedTupleMember":
    case "PropertySig":
    case "TypeOperator":
    case "TypePredicate":
      return fixed("type");
    case "FunctionType":
    case "ConstructorType":
    case "MethodSig":
    case "CallSig":
    case "ConstructSig":
      return fixed("params", "return-type", "type-parameters");
    case "ObjectType":
      return "member";
    case "GetterSig":
      return fixed("return-type");
    case "SetterSig":
      return fixed("params");
    case "IndexSig":
      return fixed("params", "type");
    case "ComputedPropertySig":
      return fixed("key", "type");
    case "ComputedMethodSig":
      return fixed("key", "params", "return-type", "type-parameters");
    case "ComputedGetterSig":
      return fixed("key", "return-type");
    case "ComputedSetterSig":
      return fixed("key", "params");
    case "IndexedAccessType":
      return fixed("object", "index");
    case "ConditionalType":
      return fixed("check", "extends", "consequent", "alternate");
    case "InferType":
      return fixed("constraint");
    case "MappedType":
      return fixed("constraint", "key", "template");
    case "ImportType":
      return index === 0 ? "attributes" : "type-argument";
  }
  const unmapped: never = parent;
  return invariant(`missing child-role mapping for ${JSON.stringify(unmapped)}`);
}

describe("schema child roles", () => {
  const positions = new Map<NormKind, number>();
  const mismatches: string[] = [];

  beforeAll(async () => {
    const { roots } = await buildKindCorpus();
    const walk = (node: NormNode): void => {
      for (let index = 0; index < node.children.length; index += 1) {
        const at = `${node.kind}[${index}] (${node.children[index]!.kind})`;
        positions.set(node.kind, (positions.get(node.kind) ?? 0) + 1);
        const schema = schemaChildRole(node, index);
        const daemon = childRole(node, index);
        const expected = expectedChildRole(node, index);
        if (schema !== daemon) mismatches.push(`${at}: schema ${schema} / daemon ${daemon}`);
        if (daemon !== expected) mismatches.push(`${at}: daemon ${daemon} / expected ${expected}`);
        if (!AUTHORED_NF_CHILD_ROLES_BY_KIND[node.kind].includes(daemon)) {
          mismatches.push(`${at}: atlas refuses role ${daemon}`);
        }
        walk(node.children[index]!);
      }
    };
    for (const { root } of roots) walk(root);
  }, 120_000);

  test("every child position has the schema role the oracle expects", () => {
    expect(mismatches.slice(0, 20)).toEqual([]);
  });

  test("the corpus reaches every kind that has children", () => {
    const withChildren = KINDS.filter((kind) => KIND_SCHEMA[kind].childFields.length > 0);
    expect(withChildren.filter((kind) => !positions.has(kind))).toEqual([]);
  });
});
