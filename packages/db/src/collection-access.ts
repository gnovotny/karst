import type { AccessRule, CollectionAccess } from "@karst/nf-core";

import type {
  CollectionDefinition,
  CollectionField,
  CollectionRelation,
  CollectionSchema,
} from "./collection-runtime";

export interface AccessCaller {
  readonly id: string;
  /** App roles and the platform role, flattened: an admin's list holds both `admin` and `author`. */
  readonly roles: readonly string[];
}

/**
 * `"off"`: auth disabled, or inside `asSystem`, and the compile adds nothing. A null caller is signed out.
 * `"unprovided"`: an exported app declares rules and gave `karst/db/postgres` no `currentUser`; an
 * operation that reaches a collection with `access` refuses KST_CURRENT_USER_PROVIDER_MISSING, and one that does not is unchanged.
 */
export type AccessContext = "off" | "unprovided" | { readonly caller: AccessCaller | null };

export type AccessOperation = "read" | "create" | "update" | "remove";

export type LogicalWhere = Readonly<Record<string, unknown>>;

/** `true` is every row and `false` no row, so a caller can skip a statement or a condition. */
export type AccessWhere = boolean | LogicalWhere;

const USER_ID = "$userId";

/**
 * The internal member beside `every`: the rule that decides which rows it ranges over. `validateWhere`
 * refuses it from authored input and admits it from a compiled guard.
 */
export const EVERY_VISIBLE = "visible";

/**
 * A binding's reader is the one seam whose value no type holds, so a wrong one refuses here: read as
 * `"off"` or as a signed-in caller, it would open every row.
 */
export function checkedAccessContext(value: unknown): AccessContext {
  if (value === "off" || value === "unprovided") return value;
  if (typeof value === "object" && value !== null && Object.hasOwn(value, "caller")) {
    const { caller } = value as { readonly caller: unknown };
    if (caller === null) return value as AccessContext;
    if (typeof caller === "object") {
      const { id, roles } = caller as { readonly id?: unknown; readonly roles?: unknown };
      if (typeof id === "string" && id !== "" && Array.isArray(roles))
        return value as AccessContext;
    }
  }
  throw Object.assign(
    new Error(
      "KST_WORKER_INVOCATION_ACCESS_MISSING: the invocation's access value is not a caller",
    ),
    {
      code: "KST_WORKER_INVOCATION_ACCESS_MISSING",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "invalid-access-context" } },
    },
  );
}

/** The caller of a context that is not `"off"`. Reaching a rule with no provider refuses, so it can't fail open. */
export function contextCaller(context: Exclude<AccessContext, "off">): AccessCaller | null {
  if (context === "unprovided")
    throw Object.assign(
      new Error(
        "KST_CURRENT_USER_PROVIDER_MISSING: a collection with access rules needs a currentUser provider",
      ),
      {
        code: "KST_CURRENT_USER_PROVIDER_MISSING",
        fault: "user",
        repair: { id: "provide-current-user", params: { reason: "access-without-provider" } },
        [Symbol.for("solid.SafeError")]: true,
      },
    );
  return context.caller;
}

/** A named key beats `write`. `read` has no fallback, and a missing key is `"none"`. */
export function accessRuleFor(access: CollectionAccess, operation: AccessOperation): AccessRule {
  return access[operation] ?? (operation === "read" ? undefined : access.write) ?? "none";
}

function anyOf(parts: readonly AccessWhere[]): AccessWhere {
  if (parts.includes(true)) return true;
  const open = parts.filter((part) => part !== false) as LogicalWhere[];
  return open.length === 0 ? false : open.length === 1 ? open[0]! : { or: open };
}

export function allOf(parts: readonly AccessWhere[]): AccessWhere {
  if (parts.includes(false)) return false;
  const open = parts.filter((part) => part !== true) as LogicalWhere[];
  return open.length === 0 ? true : open.length === 1 ? open[0]! : { and: open };
}

/**
 * `{ team: { members: { some: { user: { equals } } } } }`. A to-one predicate is the target's own
 * `where`; a to-many predicate takes `some`.
 */
function pathWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  path: string,
  value: string,
): LogicalWhere {
  const segments = path.split(".");
  const field = segments.pop()!;
  const hops: { name: string; many: boolean }[] = [];
  let current = collection;
  for (const name of segments) {
    const relation = current.relations[name]!;
    hops.push({ name, many: relation.cardinality === "many" });
    current = schema.collections[relation.target]!;
  }
  return hops.reduceRight<LogicalWhere>(
    (inner, { name, many }) => ({ [name]: many ? { some: inner } : inner }),
    { [field]: { equals: value } },
  );
}

/**
 * The rule as a logical `where` or a constant. Admission established the rule against `schema`, so a
 * name it holds resolves. A `path` reads the raw join: the result carries no target's rule, so rules
 * never recurse.
 */
export function accessWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  rule: AccessRule,
  caller: AccessCaller | null,
): AccessWhere {
  const member = (part: AccessRule) => accessWhere(schema, collection, part, caller);
  if (rule === "public") return true;
  if (rule === "authenticated") return caller != null;
  if (rule === "none") return false;
  if (rule === "owner") {
    if (caller == null) return false;
    return { [collection.access!.ownerField!]: { equals: caller.id } };
  }
  if ("any" in rule) return anyOf(rule.any.map(member));
  if ("all" in rule) return allOf(rule.all.map(member));
  if ("role" in rule) {
    if (caller == null) return false;
    const listed = typeof rule.role === "string" ? [rule.role] : rule.role;
    return listed.some((role) => caller.roles.includes(role));
  }
  if ("field" in rule) {
    if (rule.equals === USER_ID) {
      if (caller == null) return false;
      return { [rule.field]: { equals: caller.id } };
    }
    // A rule holds JSON, where a date literal is epoch ms; a `where` compares a Date.
    const literal =
      collection.fields[rule.field]!.kind === "date" && typeof rule.equals === "number"
        ? new Date(rule.equals)
        : rule.equals;
    return { [rule.field]: { equals: literal } };
  }
  if (rule.contains !== USER_ID) return pathWhere(schema, collection, rule.path, rule.contains);
  return caller == null ? false : pathWhere(schema, collection, rule.path, caller.id);
}

/** The rule of `operation` on `collection`: true with rules off or a collection with no `access`. */
export function operationAccessWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  operation: AccessOperation,
  context: AccessContext,
): AccessWhere {
  if (context === "off" || collection.access === undefined) return true;
  return accessWhere(
    schema,
    collection,
    accessRuleFor(collection.access, operation),
    contextCaller(context),
  );
}

/** `where` ANDed with a rule. Constant true returns `where` itself; false renders as SQL `false`. */
export function constrainWhere(
  collection: CollectionDefinition,
  where: LogicalWhere | undefined,
  access: AccessWhere,
): LogicalWhere | undefined {
  if (access === true) return where;
  const rule = access === false ? { [collection.idField ?? "id"]: { in: [] } } : access;
  return where === undefined ? rule : { and: [where, rule] };
}

/**
 * The first incoming key the caller may not write. A field rule looks at the caller only, so it
 * compiles to a constant. A named key beats `write`, and a missing one leaves the key unrestricted.
 */
export function deniedWriteField(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  keys: readonly string[],
  operation: "create" | "update",
  caller: AccessCaller | null,
): string | undefined {
  const fields = collection.access?.fields;
  if (fields === undefined) return undefined;
  return keys.find((key) => {
    if (!Object.hasOwn(fields, key)) return false;
    const declared = fields[key]!;
    const rule = declared[operation] ?? declared.write;
    return rule !== undefined && accessWhere(schema, collection, rule, caller) !== true;
  });
}

function readsChanged(
  collection: CollectionDefinition,
  key: string,
  value: unknown,
  changed: ReadonlySet<string>,
): boolean {
  if (key === "and" || key === "or")
    return (value as readonly LogicalWhere[]).some((part) =>
      Object.entries(part).some(([name, nested]) =>
        readsChanged(collection, name, nested, changed),
      ),
    );
  return changed.has(relationOf(collection, key)?.sourceField ?? key);
}

/**
 * What a write can still fail of a rule its guard already passed. A required condition that reads
 * only unchanged keys stays true, so it drops; undefined means nothing is left to check. A branch of
 * an `or` stays with its siblings when one of them changed: the guard does not say which one held.
 */
export function changedPart(
  collection: CollectionDefinition,
  where: LogicalWhere,
  changed: ReadonlySet<string>,
): LogicalWhere | undefined {
  const parts: LogicalWhere[] = [];
  for (const [key, value] of Object.entries(where)) {
    if (key === "and") {
      for (const member of value as readonly LogicalWhere[]) {
        const part = changedPart(collection, member, changed);
        if (part !== undefined) parts.push(part);
      }
    } else if (readsChanged(collection, key, value, changed)) parts.push({ [key]: value });
  }
  return parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : { and: parts };
}

/** The root's own fields a compiled rule compares, which a write's statement can return. */
export function ruleRowFields(
  collection: CollectionDefinition,
  where: LogicalWhere,
): readonly string[] {
  const fields = new Set<string>();
  const walk = (part: LogicalWhere): void => {
    for (const [key, value] of Object.entries(part)) {
      if (key === "and" || key === "or") (value as readonly LogicalWhere[]).forEach(walk);
      else if (relationOf(collection, key) === undefined) fields.add(key);
    }
  };
  walk(where);
  return [...fields];
}

/** `column = value` as both engines answer it: null matches only null, and a uuid reads in any case. */
function fieldVerdict(
  field: CollectionField,
  condition: LogicalWhere,
  actual: unknown,
): boolean | undefined {
  const operators = Object.keys(condition);
  if (operators.length !== 1 || operators[0] !== "equals") return undefined;
  // The database compares `json` by its own value rules, not by these bytes.
  if (field.kind === "json" || field.kind === "blob" || actual === undefined) return undefined;
  const expected = condition.equals;
  if (expected === null || actual === null) return expected === actual;
  // FILE (COMMENT), chokepoint `fieldVerdict`: a Postgres `timestamptz` holding sub-millisecond
  // precision reads back truncated here, so this can say true where SQL says false. It needs a raw
  // or `drizzle` write, since collection writes hold whole milliseconds.
  if (field.kind === "date")
    return actual instanceof Date && expected instanceof Date
      ? actual.getTime() === expected.getTime()
      : undefined;
  if (field.kind === "uuid" || field.kind === "reference")
    return (actual as string).toLowerCase() === (expected as string).toLowerCase();
  return actual === expected;
}

/**
 * A compiled rule on a row a write returned, with no SQL. Undefined means the row alone can't say: a
 * relation, or a value only the database compares exactly.
 */
export function rowVerdict(
  collection: CollectionDefinition,
  where: LogicalWhere,
  row: Readonly<Record<string, unknown>>,
): boolean | undefined {
  const verdicts = (parts: readonly LogicalWhere[]) =>
    parts.map((part) => rowVerdict(collection, part, row));
  let verdict: boolean | undefined = true;
  for (const [key, value] of Object.entries(where)) {
    let part: boolean | undefined;
    if (key === "and") {
      const members = verdicts(value as readonly LogicalWhere[]);
      part = members.includes(false) ? false : members.includes(undefined) ? undefined : true;
    } else if (key === "or") {
      const members = verdicts(value as readonly LogicalWhere[]);
      part = members.includes(true) ? true : members.includes(undefined) ? undefined : false;
    } else if (relationOf(collection, key) === undefined) {
      part = fieldVerdict(collection.fields[key]!, value as LogicalWhere, row[key]);
    }
    if (part === false) return false;
    if (part === undefined) verdict = undefined;
  }
  return verdict;
}

/**
 * An authored `where`, with each target's read rule at each relation hop: inside the hop's `exists`,
 * so a rule and a filter test the same row.
 *
 * Only authored input comes through here. A rule's own tree is attached after the walk and never
 * re-enters it, so nothing marks a raw subtree and authored input has no mark to set.
 */
function expandWhere(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  where: LogicalWhere,
  context: AccessContext,
): LogicalWhere {
  return Object.fromEntries(
    Object.entries(where).map(([key, value]) => {
      if (key === "and" || key === "or")
        return [
          key,
          (value as readonly LogicalWhere[]).map((part) =>
            expandWhere(schema, collection, part, context),
          ),
        ];
      const relation = relationOf(collection, key);
      if (relation === undefined) return [key, value];
      const target = schema.collections[relation.target]!;
      const rule = operationAccessWhere(schema, target, "read", context);
      if (relation.cardinality === "one")
        return [
          key,
          constrainWhere(target, expandWhere(schema, target, value as LogicalWhere, context), rule),
        ];
      return [key, expandQuantifiers(schema, target, value as LogicalWhere, rule, context)];
    }),
  );
}

/**
 * `some` and `none` take the rule through `and`. `every` renders as `not exists (link and not (cond))`,
 * where an `and` would negate the rule and make a hidden row a counterexample. So its rule travels as
 * `visible`, which the renderer places outside the negation.
 */
function expandQuantifiers(
  schema: CollectionSchema,
  target: CollectionDefinition,
  predicates: LogicalWhere,
  rule: AccessWhere,
  context: AccessContext,
): LogicalWhere {
  const expanded: Record<string, unknown> = {};
  for (const [mode, nested] of Object.entries(predicates)) {
    const inner = expandWhere(schema, target, nested as LogicalWhere, context);
    expanded[mode] = mode === "every" ? inner : constrainWhere(target, inner, rule);
  }
  if (Object.hasOwn(predicates, "every") && rule !== true)
    expanded[EVERY_VISIBLE] = constrainWhere(target, undefined, rule);
  return expanded;
}

/** Each selected relation's level ANDs its target's rule: a hidden to-one is null, a to-many row gone. */
function expandSelect(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  select: LogicalWhere,
  context: AccessContext,
): LogicalWhere {
  return Object.fromEntries(
    Object.entries(select).map(([key, selected]) => {
      const relation = relationOf(collection, key);
      if (relation === undefined) return [key, selected];
      const target = schema.collections[relation.target]!;
      const nested = (selected === true ? {} : selected) as LogicalWhere;
      const level: Record<string, unknown> = { ...nested };
      if (Object.hasOwn(nested, "select"))
        level.select = expandSelect(schema, target, nested.select as LogicalWhere, context);
      const where = constrainWhere(
        target,
        Object.hasOwn(nested, "where")
          ? expandWhere(schema, target, nested.where as LogicalWhere, context)
          : undefined,
        operationAccessWhere(schema, target, "read", context),
      );
      if (where !== undefined) level.where = where;
      return [key, level];
    }),
  );
}

function relationOf(
  collection: CollectionDefinition,
  name: string,
): CollectionRelation | undefined {
  return Object.hasOwn(collection.relations, name) ? collection.relations[name] : undefined;
}

/**
 * Validated authored options with the rules applied, once, before reach is collected: `where` and
 * `select` take each target's read rule, and a read's root takes `root`. With context `"off"` the
 * options come back untouched, so the statements are the ones with no rules at all.
 */
export function compileOperationAccess(
  schema: CollectionSchema,
  collection: CollectionDefinition,
  options: LogicalWhere,
  root: AccessWhere,
  context: AccessContext,
): LogicalWhere {
  if (context === "off") return options;
  const compiled: Record<string, unknown> = { ...options };
  const where = constrainWhere(
    collection,
    Object.hasOwn(options, "where")
      ? expandWhere(schema, collection, options.where as LogicalWhere, context)
      : undefined,
    root,
  );
  if (where !== undefined) compiled.where = where;
  if (Object.hasOwn(options, "select"))
    compiled.select = expandSelect(schema, collection, options.select as LogicalWhere, context);
  return compiled;
}
