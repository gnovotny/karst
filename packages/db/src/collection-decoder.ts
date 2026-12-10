import {
  type AccessRule,
  type EntityStatement,
  type NormNode,
  relationshipOptionsReadsV1,
  unwrapAsExpr,
} from "@karst/nf-core";
import {
  ArrayLit,
  BoolLit,
  Call,
  ComputedProp,
  Ident,
  Member,
  MethodProp,
  ObjectLit,
  Prop,
  StrLit,
} from "@karst/nf-core/nodes";
import { accessRuleFor, type AccessOperation } from "./collection-access";
import type { DecodedDatabaseCall, DecodedDatabaseEffect, ImportBinding } from "./decoder";

export const COLLECTION_OPERATION_NAMES = Object.freeze([
  "find",
  "findById",
  "findOne",
  "count",
  "aggregate",
  "distinct",
  "create",
  "createMany",
  "update",
  "remove",
  "updateMany",
  "removeMany",
  "relationshipOptions",
] as const);
export type CollectionOperationName = (typeof COLLECTION_OPERATION_NAMES)[number];

/**
 * Import provenance, supplied by the gate after lexical resolution. `transaction` has no decoded
 * effect of its own: its callback's operations carry them.
 */
export interface CollectionOperationImport {
  readonly local: string;
  readonly operation: CollectionOperationName | "transaction" | "*";
}

export function resolveCollectionOperationImports(
  imports: readonly ImportBinding[],
): readonly CollectionOperationImport[] {
  return imports.flatMap((binding) => {
    if (
      binding.specifier !== "karst/db" ||
      imports.filter((item) => item.local === binding.local).length !== 1
    )
      return [];
    if (
      binding.imported !== "*" &&
      binding.imported !== "transaction" &&
      !COLLECTION_OPERATION_NAMES.includes(binding.imported as CollectionOperationName)
    )
      return [];
    return [
      {
        local: binding.local,
        operation: binding.imported as CollectionOperationImport["operation"],
      },
    ];
  });
}

/**
 * The roster's declarations named `name`. A decode reads collections only through it, so a caller
 * that records each name it is asked for knows every collection a decode read.
 */
export type CollectionsNamedV1 = (name: string) => readonly EntityStatement[];

const COLLECTIONS_BY_NAME = new WeakMap<readonly EntityStatement[], CollectionsNamedV1>();
const NO_COLLECTIONS: readonly EntityStatement[] = Object.freeze([]);

/** The by-name lookup of a roster, built once per roster array. */
export function collectionsNamedV1(collections: readonly EntityStatement[]): CollectionsNamedV1 {
  let named = COLLECTIONS_BY_NAME.get(collections);
  if (named === undefined) {
    const byName = new Map<string, EntityStatement[]>();
    for (const collection of collections) {
      const rows = byName.get(collection.name);
      if (rows === undefined) byName.set(collection.name, [collection]);
      else rows.push(collection);
    }
    named = (name) => byName.get(name) ?? NO_COLLECTIONS;
    COLLECTIONS_BY_NAME.set(collections, named);
  }
  return named;
}

/** Type-only `as` and `!` wrappers do not change the value. */
const unwrap = (node: NormNode | undefined): NormNode | undefined =>
  node === undefined ? undefined : unwrapAsExpr(node);

/** A literal object is exact only without spreads, non-literal computed keys or duplicate keys. */
function properties(node: NormNode | undefined): Map<string, NormNode> | undefined {
  node = unwrap(node);
  if (node?.kind !== "ObjectLit") return undefined;
  const result = new Map<string, NormNode>();
  for (const child of ObjectLit.properties(node)) {
    // An object method is a keyed property whose value is its FunctionExpr; a computed key is
    // as exact as a plain one only when it is a string literal.
    const computedKey = ComputedProp.is(child) ? unwrap(ComputedProp.key(child)) : undefined;
    const entry = Prop.is(child)
      ? { key: Prop.key(child), value: Prop.value(child) }
      : MethodProp.is(child)
        ? { key: MethodProp.key(child), value: MethodProp.method(child) }
        : ComputedProp.is(child) && computedKey?.kind === "StrLit"
          ? { key: StrLit.value(computedKey), value: ComputedProp.value(child) }
          : undefined;
    if (entry === undefined || result.has(entry.key)) return undefined;
    result.set(entry.key, entry.value);
  }
  return result;
}

/**
 * The collections a rule's paths cross. A path reads raw joins, so a collection it crosses adds no rule
 * of its own. Every caller is covered: a rule that some caller answers with a constant still names its
 * tables here, so the envelope depends on neither the caller nor auth. Admission walks each path, so a
 * hop that resolves to nothing belongs to a project it refuses.
 */
function addRulePathReads(
  named: CollectionsNamedV1,
  collection: EntityStatement,
  rule: AccessRule,
  reads: Set<string>,
): void {
  if (typeof rule !== "object") return;
  if ("any" in rule || "all" in rule) {
    for (const part of "any" in rule ? rule.any : rule.all)
      addRulePathReads(named, collection, part, reads);
    return;
  }
  if (!("path" in rule)) return;
  let current: EntityStatement | undefined = collection;
  for (const hop of rule.path.split(".").slice(0, -1)) {
    const name: string | undefined = current?.relations?.[hop]?.target;
    current = name === undefined ? undefined : named(name)[0];
    if (current === undefined) return;
    reads.add(current.name);
  }
}

function addOperationRuleReads(
  named: CollectionsNamedV1,
  collection: EntityStatement,
  operation: AccessOperation,
  reads: Set<string>,
): void {
  if (collection.access !== undefined)
    addRulePathReads(named, collection, accessRuleFor(collection.access, operation), reads);
}

/** Decode data-only collection options against the same canonical collection facts as shape. */
export function decodeCollectionCall(
  node: NormNode,
  options: {
    readonly imports: readonly CollectionOperationImport[];
    readonly collectionsNamed: CollectionsNamedV1;
  },
): DecodedDatabaseCall | null {
  if (!Call.is(node)) return null;
  const callee = Call.callee(node);
  let method: CollectionOperationName | undefined;
  if (callee.kind === "Ident") {
    const matches = options.imports.filter(
      (binding) =>
        binding.local === Ident.name(callee) &&
        binding.operation !== "*" &&
        binding.operation !== "transaction",
    );
    if (matches.length === 1) method = matches[0]!.operation as CollectionOperationName;
  } else if (callee.kind === "Member") {
    const object = Member.object(callee);
    const name = Member.name(callee);
    if (object.kind === "Ident") {
      const matches = options.imports.filter(
        (binding) => binding.local === Ident.name(object) && binding.operation === "*",
      );
      if (
        matches.length === 1 &&
        COLLECTION_OPERATION_NAMES.includes(name as CollectionOperationName)
      )
        method = name as CollectionOperationName;
    }
  }
  if (method === undefined) return null;
  return decodeCollectionOperationArguments(method, Call.args(node), options);
}

/** Decode options only after the caller has authenticated the operation identity. */
export function decodeCollectionOperationArguments(
  method: CollectionOperationName,
  runtimeArguments: readonly NormNode[],
  options: {
    readonly collectionsNamed: CollectionsNamedV1;
  },
): DecodedDatabaseCall {
  const named = options.collectionsNamed;
  const writes = ["create", "createMany", "update", "remove", "updateMany", "removeMany"].includes(
    method,
  );
  const operation =
    method === "create" || method === "createMany"
      ? "insert"
      : method === "update" || method === "updateMany"
        ? "update"
        : method === "remove" || method === "removeMany"
          ? "delete"
          : "select";
  const input = runtimeArguments.length === 1 ? properties(runtimeArguments[0]) : undefined;
  if (method === "relationshipOptions") return decodeRelationshipOptions(input, named);
  const collectionName = unwrap(input?.get("collection"));
  const matches = collectionName?.kind === "StrLit" ? named(StrLit.value(collectionName)) : [];
  if (matches.length !== 1)
    return {
      operation,
      effects: [
        { kind: "reads", subject: "db.*", tier: "envelope" },
        ...(writes ? [{ kind: "writes", subject: "db.*", tier: "envelope" } as const] : []),
      ],
    };
  const root = matches[0]!;
  const reads = new Set([root.name]);
  // Each collection the operation reads under its read rule. A `create` returns its own root row with
  // no read rule, so its root joins only if a relation reaches it.
  const ruled = new Set<EntityStatement>(
    method === "create" || method === "createMany" ? [] : [root],
  );
  let wide = false;
  /** `rule` false: the read takes no rule of the target, as a rollup's `count: "all"`. */
  function target(name: string, rule = true): EntityStatement | undefined {
    const found = named(name);
    if (found.length !== 1) {
      wide = true;
      return undefined;
    }
    reads.add(name);
    if (rule) ruled.add(found[0]!);
    return found[0];
  }
  // A non-literal predicate, selection or flag may follow any relation of the collection. The runtime
  // admits only relation traversal, so the reach is bounded by the relations' transitive targets.
  function closure(collection: EntityStatement): void {
    const seen = new Set([collection.name]);
    const pending = [collection];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      for (const relation of Object.values(next.relations ?? {})) {
        if (seen.has(relation.target)) continue;
        seen.add(relation.target);
        const related = target(relation.target);
        if (related !== undefined) pending.push(related);
      }
    }
  }
  function visit(
    collection: EntityStatement,
    value: NormNode | undefined,
    mode: "where" | "select",
  ): void {
    if (value === undefined) return;
    const fields = properties(value);
    if (fields === undefined) {
      closure(collection);
      return;
    }
    for (const [key, child] of fields) {
      if (mode === "where" && (key === "and" || key === "or")) {
        const branches = unwrap(child);
        if (branches?.kind !== "ArrayLit") {
          closure(collection);
          continue;
        }
        for (const branch of ArrayLit.elements(branches)) visit(collection, branch, "where");
        continue;
      }
      const relation = Object.hasOwn(collection.relations ?? {}, key)
        ? collection.relations?.[key]
        : undefined;
      if (relation === undefined) {
        if (key !== "id" && !Object.hasOwn(collection.fields, key)) wide = true;
        continue;
      }
      const related = target(relation.target);
      if (related === undefined) continue;
      if (mode === "select") {
        const flag = unwrap(child);
        if (flag?.kind === "BoolLit" && BoolLit.value(flag) === "true") continue;
        const nested = properties(child);
        if (nested === undefined) {
          closure(related);
          continue;
        }
        visit(related, nested.get("select"), "select");
        visit(related, nested.get("where"), "where");
      } else if (relation.kind === "join" && relation.hasMany) {
        const quantifiers = properties(child);
        if (quantifiers === undefined) {
          closure(related);
          continue;
        }
        for (const [quantifier, predicate] of quantifiers) {
          if (!["some", "none", "every"].includes(quantifier)) wide = true;
          visit(related, predicate, "where");
        }
      } else visit(related, child, "where");
    }
  }
  visit(root, input!.get("where"), "where");
  visit(root, input!.get("select"), "select");
  // `labels: true` joins each relationship target whose stored key the read projects, when it has a
  // title to load or a rule that must prove it visible. A non-literal flag adds the root's relation
  // closure.
  const labels = unwrap(input!.get("labels"));
  if (labels !== undefined && labels.kind !== "BoolLit") closure(root);
  else if (labels !== undefined && BoolLit.value(labels) === "true") {
    const select = input!.get("select");
    const selected = select === undefined ? undefined : properties(select);
    for (const relation of Object.values(root.relations ?? {})) {
      if (
        relation.kind !== "relationship" ||
        (select !== undefined && !selected?.has(relation.sourceField))
      )
        continue;
      const found = named(relation.target);
      if (found.length !== 1) wide = true;
      else if (found[0]!.title !== undefined || found[0]!.access !== undefined)
        target(relation.target);
    }
  }
  // `rollups` reads each literal `from`, and its closure when that entry's `where` is not literal (the
  // runtime takes stored fields only there). A rollups object or an entry that is not literal, or a
  // `from` that names no single collection, may read any collection that links to the root: the
  // decoder looks collections up only by name, so that is the `db.*` envelope. A literal
  // `count: "all"` reads `from` without its rule.
  const rollups = input!.get("rollups");
  if (rollups !== undefined) {
    const entries = properties(rollups);
    if (entries === undefined) wide = true;
    for (const entry of entries?.values() ?? []) {
      const rollup = properties(entry);
      const from = unwrap(rollup?.get("from"));
      const count = unwrap(rollup?.get("count"));
      const all = count?.kind === "StrLit" && StrLit.value(count) === "all";
      const source = from?.kind === "StrLit" ? target(StrLit.value(from), !all) : undefined;
      if (source === undefined) wide = true;
      else visit(source, rollup!.get("where"), "where");
    }
  }
  for (const collection of ruled) addOperationRuleReads(named, collection, "read", reads);
  if (writes)
    addOperationRuleReads(
      named,
      root,
      operation === "insert" ? "create" : operation === "update" ? "update" : "remove",
      reads,
    );
  const effects: DecodedDatabaseEffect[] = [...reads]
    .sort()
    .map((subject) => ({ kind: "reads", subject, tier: "exact" }));
  if (wide) effects.push({ kind: "reads", subject: "db.*", tier: "envelope" });
  if (writes) {
    const fields = properties(input!.get("data"));
    // `create` stamps the owner field when the caller left it out. `createMany` names no `fields`.
    const stamped = method === "create" ? root.access?.ownerField : undefined;
    effects.push({
      kind: "writes",
      subject: root.name,
      tier: "exact",
      ...(fields
        ? {
            fields: [
              ...new Set([...fields.keys(), ...(stamped === undefined ? [] : [stamped])]),
            ].sort(),
          }
        : {}),
    });
  }
  return { operation, effects };
}

/**
 * `relationshipOptions` reads relation targets, never its own collection (`relationshipOptionsReadsV1`).
 * A collection literal that names no single collection is as wide as `find`'s.
 */
function decodeRelationshipOptions(
  input: Map<string, NormNode> | undefined,
  named: CollectionsNamedV1,
): DecodedDatabaseCall {
  const collection = unwrap(input?.get("collection"));
  const field = unwrap(input?.get("field"));
  const matches = collection?.kind === "StrLit" ? named(StrLit.value(collection)) : [];
  const targets = relationshipOptionsReadsV1(
    matches.length === 1 ? (matches[0]!.relations ?? {}) : undefined,
    field?.kind === "StrLit" ? StrLit.value(field) : undefined,
  );
  if (targets === "every")
    return { operation: "select", effects: [{ kind: "reads", subject: "db.*", tier: "envelope" }] };
  // Its `find` runs under each target's read rule.
  const reads = new Set(targets);
  for (const target of new Set(targets))
    for (const collection of named(target)) addOperationRuleReads(named, collection, "read", reads);
  return {
    operation: "select",
    effects: [...reads].sort().map((subject) => ({ kind: "reads", subject, tier: "exact" })),
  };
}
