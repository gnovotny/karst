/**
 * Adapted from Payload CMS's MIT-licensed Drizzle operatorMap.ts and
 * buildAndOrConditions.ts, pinned at 5f9bcac2f07ba3d2b360483ed9e0c2588335b26b.
 * See packages/db/upstream/payload/{LICENSE.md,UPSTREAM.json}.
 *
 * Payload's operator dispatch is retained, with explicit type validation and
 * two-valued null semantics required by Karst's ordinary collection API.
 */
import { sql, type SQL } from "drizzle-orm";

import type { CollectionDialect } from "./collection-dialect";

export type ScalarKind =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "enum"
  | "enum-set"
  | "uuid"
  | "reference"
  | "blob"
  | "json";

export type ScalarOperator =
  | "equals"
  | "not_equals"
  | "in"
  | "not_in"
  | "exists"
  | "greater_than"
  | "greater_than_equal"
  | "less_than"
  | "less_than_equal"
  | "contains"
  | "like"
  | "not_like"
  | "includes"
  | "includes_any";

const COMMON = new Set<ScalarOperator>(["equals", "not_equals", "in", "not_in", "exists"]);
const ORDERED = new Set<ScalarOperator>([
  "greater_than",
  "greater_than_equal",
  "less_than",
  "less_than_equal",
]);
const TEXT = new Set<ScalarOperator>(["contains", "like", "not_like"]);

/** The operators a multiple enum (`enum-set`) takes, and no other kind does. */
export const ENUM_SET_OPERATORS: readonly ScalarOperator[] = Object.freeze([
  "includes",
  "includes_any",
  "exists",
]);

export function permitsOperator(kind: ScalarKind, operator: string): operator is ScalarOperator {
  if (kind === "blob") return operator === "exists";
  if (kind === "enum-set") return ENUM_SET_OPERATORS.includes(operator as ScalarOperator);
  if (COMMON.has(operator as ScalarOperator)) return true;
  if ((kind === "number" || kind === "date") && ORDERED.has(operator as ScalarOperator))
    return true;
  return kind === "text" && TEXT.has(operator as ScalarOperator);
}

/** Every result is SQL TRUE or FALSE, including a null field. */
export function scalarCondition(
  column: SQL,
  operator: ScalarOperator,
  value: unknown,
  dialect: Pick<CollectionDialect, "contains" | "like" | "includesAny">,
): SQL {
  const equal = (needle: unknown): SQL =>
    needle === null ? sql`${column} is null` : sql`coalesce(${column} = ${needle}, false)`;
  switch (operator) {
    case "equals":
      return equal(value);
    case "not_equals":
      return sql`not (${equal(value)})`;
    case "in": {
      // One list: SQLite counts each `or` as a level of expression depth, and stops at 1,000.
      const values = value as readonly unknown[];
      const present = values.filter((item) => item !== null);
      const listed = sql`coalesce(${column} in (${sql.join(present as SQL[], sql`, `)}), false)`;
      if (present.length === values.length) return present.length === 0 ? sql`false` : listed;
      return present.length === 0 ? equal(null) : sql`(${listed} or ${equal(null)})`;
    }
    case "not_in":
      return sql`not (${scalarCondition(column, "in", value, dialect)})`;
    case "exists":
      return value ? sql`${column} is not null` : sql`${column} is null`;
    case "greater_than":
      return sql`coalesce(${column} > ${value}, false)`;
    case "greater_than_equal":
      return sql`coalesce(${column} >= ${value}, false)`;
    case "less_than":
      return sql`coalesce(${column} < ${value}, false)`;
    case "less_than_equal":
      return sql`coalesce(${column} <= ${value}, false)`;
    case "contains": {
      const literal = (value as string).replace(/[\\%_]/gu, (match) => `\\${match}`);
      return sql`coalesce(${dialect.contains(column, `%${literal}%`)}, false)`;
    }
    case "like":
      return sql`coalesce(${dialect.like(column, value)}, false)`;
    case "not_like":
      return sql`not (${scalarCondition(column, "like", value, dialect)})`;
    case "includes":
      return dialect.includesAny(column, [value as string]);
    case "includes_any":
      return dialect.includesAny(column, value as readonly string[]);
  }
}

/** Payload-style sibling AND and explicit AND/OR, including empty identities. */
export function combineConditions(kind: "and" | "or", parts: readonly SQL[]): SQL {
  if (parts.length === 0) return kind === "and" ? sql`true` : sql`false`;
  return sql`(${sql.join([...parts], kind === "and" ? sql` and ` : sql` or `)})`;
}
