/**
 * The literal form of a collection declaration, shared by admission and NF termination: what source
 * syntax must hold before `collectionStatementFromDescriptorsV1` applies the descriptor rules.
 */
import {
  collectionStatementFromDescriptorsV1,
  mapChildren,
  type EntityStatement,
  type JsonValue,
  type NormKind,
} from "@karst/nf-core";
import {
  ArrayLit,
  BoolLit,
  CollectionDecl,
  ComputedProp,
  NumLit,
  ObjectLit,
  Prop,
  StrLit,
  Unary,
} from "@karst/nf-core/nodes";
import { collectionDeclarationCall } from "./decl-shape";
import { NormalizeError, proto, type ProtoNode } from "./proto";

interface Tree {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly Tree[];
}

function refuse(reason: string): never {
  throw new NormalizeError(
    "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
    `collection declaration: ${reason}`,
    {
      id: "restructure-for-statement-lane",
      params: { reason: "entity-field-not-representable" },
    },
  );
}

function propertyMap(node: Tree, where: string): Map<string, Tree> {
  if (!ObjectLit.is(node)) refuse(`${where} must be a plain object literal`);
  const properties = new Map<string, Tree>();
  for (const child of ObjectLit.properties(node)) {
    // Methods (`MethodProp`), computed properties and spreads are refused alike.
    if (!Prop.is(child)) {
      refuse(`${where} admits only named properties; computed keys and spreads are unsupported`);
    }
    const key = Prop.key(child);
    if (properties.has(key)) refuse(`${where} repeats ${JSON.stringify(key)}`);
    properties.set(key, Prop.value(child));
  }
  return properties;
}

function literalString(node: Tree | undefined, where: string): string {
  if (node === undefined || !StrLit.is(node)) refuse(`${where} must be a string literal`);
  return StrLit.value(node);
}

function literalBoolean(node: Tree | undefined, where: string): boolean {
  const value = node !== undefined && BoolLit.is(node) ? BoolLit.value(node) : undefined;
  if (value !== "true" && value !== "false") refuse(`${where} must be a boolean literal`);
  return value === "true";
}

/** `n`, `-n` or `+n` for a numeric literal `n`; undefined for any other node. */
function signedNumber(node: Tree): number | undefined {
  if (NumLit.is(node)) return Number(NumLit.value(node));
  if (!Unary.is(node)) return undefined;
  const op = Unary.op(node);
  const operand = Unary.operand(node);
  if ((op !== "-" && op !== "+") || !NumLit.is(operand)) return undefined;
  return (op === "-" ? -1 : 1) * Number(NumLit.value(operand));
}

/** A descriptor member's literal value as JSON; the shared decoder checks and orders that JSON. */
function jsonLiteral(node: Tree, where: string, depth = 0): JsonValue {
  if (depth > 64) refuse(`${where} exceeds the JSON value nesting limit`);
  if (node.kind === "NullLit") return null;
  if (ArrayLit.is(node))
    return ArrayLit.elements(node).map((child) => jsonLiteral(child, where, depth + 1));
  if (ObjectLit.is(node)) {
    const entries: Array<readonly [string, JsonValue]> = [];
    const seen = new Set<string>();
    for (const property of ObjectLit.properties(node)) {
      // Methods (`MethodProp`, `ComputedMethodProp`) and spreads are refused.
      let computed: boolean;
      let key: string;
      let value: Tree;
      if (ComputedProp.is(property)) {
        computed = true;
        key = literalString(ComputedProp.key(property), `${where} key`);
        value = ComputedProp.value(property);
      } else if (Prop.is(property)) {
        computed = false;
        key = Prop.key(property);
        value = Prop.value(property);
      } else {
        refuse(`${where} admits only literal data properties`);
      }
      // An ordinary __proto__ property in JS changes the object's prototype; it
      // is not an own document key. Computed string syntax owns that data key.
      if (!computed && key === "__proto__")
        refuse(`${where} __proto__ data key must use computed string syntax`);
      if (seen.has(key)) refuse(`${where} repeats a property`);
      seen.add(key);
      entries.push([key, jsonLiteral(value, where, depth + 1)]);
    }
    return Object.fromEntries(entries);
  }
  if (StrLit.is(node)) return StrLit.value(node);
  if (BoolLit.is(node)) return literalBoolean(node, where);
  const number = signedNumber(node);
  if (number !== undefined) return number;
  return refuse(`${where} must be a literal JSON value`);
}

/** The options argument's literal-form refusals (KST_COLLECTION_DECLARATIONS_INVALID). */
function refuseOptions(
  reason: "invalid-options" | "non-literal-title",
  collection: string,
  message: string,
): never {
  throw new NormalizeError(
    "KST_COLLECTION_DECLARATIONS_INVALID",
    `collection ${JSON.stringify(collection)}: ${message}`,
    {
      id: "fix-collection-decl",
      params: { reason, collection },
    },
  );
}

/** The rule's literal form: anything `jsonLiteral` refuses is KST_COLLECTION_ACCESS_INVALID, not the descriptor grammar's KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE. */
function accessLiteral(node: Tree, collection: string): JsonValue {
  try {
    return jsonLiteral(node, "access");
  } catch (error) {
    if (
      !(error instanceof NormalizeError) ||
      error.code !== "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE"
    )
      throw error;
    throw new NormalizeError(
      "KST_COLLECTION_ACCESS_INVALID",
      `collection ${JSON.stringify(collection)}: non-literal at access: access must be a plain object of literal data`,
      { id: "fix-collection-access", params: { reason: "non-literal", collection } },
    );
  }
}

/**
 * The options argument `{ title?: "<field>", access?: <literal> }`: a plain object literal of named
 * properties. Returns those it holds; the shared decoder checks them.
 */
function collectionOptions(
  options: Tree | undefined,
  collection: string,
): { title?: string; access?: JsonValue } {
  const result: { title?: string; access?: JsonValue } = {};
  if (options === undefined) return result;
  if (!ObjectLit.is(options))
    refuseOptions("invalid-options", collection, "options must be a plain object literal");
  for (const property of ObjectLit.properties(options)) {
    if (!Prop.is(property)) {
      refuseOptions(
        "invalid-options",
        collection,
        "options admit only named properties; computed keys, methods and spreads are unsupported",
      );
    }
    const key = Prop.key(property);
    if (key !== "title" && key !== "access")
      refuseOptions("invalid-options", collection, `unsupported option ${JSON.stringify(key)}`);
    if (Object.hasOwn(result, key))
      refuseOptions("invalid-options", collection, `options repeat ${JSON.stringify(key)}`);
    const value = Prop.value(property);
    if (key === "access") {
      result.access = accessLiteral(value, collection);
      continue;
    }
    if (!StrLit.is(value))
      refuseOptions(
        "non-literal-title",
        collection,
        "title must be a string literal naming a field",
      );
    result.title = StrLit.value(value);
  }
  return result;
}

/** Decode a single collection without resolving cross-collection targets. */
export function collectionStatementFromNode(node: Tree): EntityStatement | null {
  const init = collectionDeclarationCall(node);
  if (init === undefined) return null;
  const name = literalString(CollectionDecl.name(init), "collection name");
  const descriptors = Object.fromEntries(
    [...propertyMap(CollectionDecl.fields(init), `collection ${JSON.stringify(name)}`)].map(
      ([fieldName, descriptor]) => {
        const where = `${name}.${fieldName}`;
        const members = [...propertyMap(descriptor, where)].map(
          ([key, value]) => [key, jsonLiteral(value, `${where}.${key}`)] as const,
        );
        return [fieldName, Object.fromEntries(members)] as const;
      },
    ),
  );
  const { title, access } = collectionOptions(CollectionDecl.options(init), name);
  const decoded = collectionStatementFromDescriptorsV1(name, descriptors, title, access);
  if (decoded.ok) return decoded.statement;
  throw new NormalizeError(decoded.refusal.code, decoded.refusal.message, decoded.refusal.repair);
}

/**
 * Erase explicit descriptor defaults, an empty enum `colors` map and an empty options object (`collection(n, f, {})` is
 * `collection(n, f)`) before NF hashing and canonical printing.
 */
export function canonicalizeCollectionDeclaration(node: ProtoNode): ProtoNode {
  const init = collectionDeclarationCall(node);
  if (init === undefined) return node;
  const options = CollectionDecl.options(init);
  const emptyOptions =
    options !== undefined && ObjectLit.is(options) && ObjectLit.properties(options).length === 0;
  const canonical = canonicalFields(init);
  if (canonical === init && !emptyOptions) return node;
  const result: ProtoNode = emptyOptions
    ? {
        ...canonical,
        children: mapChildren(canonical, (child, index) =>
          index === CollectionDecl.slots.options ? proto("Missing") : child,
        ),
      }
    : canonical;
  return { ...node, children: mapChildren(node, (child) => (child === init ? result : child)) };
}

/** The declaration with explicit descriptor defaults erased, or `init` itself when none is. */
function canonicalFields(init: ProtoNode & { readonly kind: "CollectionDecl" }): ProtoNode {
  const object = CollectionDecl.fields(init);
  if (!ObjectLit.is(object)) return init;
  // Only named data properties carry descriptor options; methods and other
  // properties are left as written (collection admission refuses them).
  const fields = ObjectLit.properties(object);
  const properties = fields.map((field): ProtoNode => {
    if (!Prop.is(field)) return field;
    const descriptor = Prop.value(field);
    if (!ObjectLit.is(descriptor)) return field;
    const options = ObjectLit.properties(descriptor);
    const normalized = options.filter((option) => {
      if (!Prop.is(option)) return true;
      const key = Prop.key(option);
      const value = Prop.value(option);
      const flag = BoolLit.is(value) ? BoolLit.value(value) : undefined;
      return (
        !((key === "required" || key === "unique") && flag === "false") &&
        !(key === "hasMany" && flag === "true") &&
        // An empty enum `colors` map declares nothing: every value takes its positional color.
        !(key === "colors" && ObjectLit.is(value) && ObjectLit.properties(value).length === 0)
      );
    });
    return normalized.length === options.length
      ? field
      : {
          ...field,
          children: [{ ...descriptor, children: normalized }],
        };
  });
  if (properties.every((field, index) => field === fields[index])) return init;
  return {
    ...init,
    children: mapChildren(init, (child, index) =>
      index === CollectionDecl.slots.fields ? { ...object, children: properties } : child,
    ),
  };
}
