/**
 * SQL over a multiple enum's column (`enum-set`), which holds a JSON array of its values (jsonb on
 * Postgres, canonical JSON text on SQLite) or NULL for none. Activation's row rules and the preview
 * views lower a multiple enum's misfit options with these same expressions, so a preview's rows
 * equal activation's. Values are printed as text literals. Pure: no IO.
 */

export interface EnumSetSql {
  /** True when the set in `column` holds any of `values`; false for NULL. */
  holds(column: string, values: readonly string[]): string;
  /**
   * The set in `column` with `from` replaced by `to`, or dropped when `to` is undefined: each value
   * once, ordered as `order` lists them (a value `order` does not list sorts after, by its text),
   * and NULL when no value is left. A set that does not hold `from` is the column unchanged, so a
   * preview's view and activation's guarded update leave the same rows as stored.
   */
  rewrite(column: string, from: string, to: string | undefined, order: readonly string[]): string;
}

const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** The position of `value` in `order`, past its end for a value it does not list. */
const rank = (value: string, order: readonly string[]): string =>
  order.length === 0
    ? "0"
    : `CASE ${value} ${order.map((entry, at) => `WHEN ${literal(entry)} THEN ${at}`).join(" ")} ELSE ${order.length} END`;

/** `rewritten` where the set in `column` holds `from`, else the column as stored. */
const guarded = (
  holds: EnumSetSql["holds"],
  column: string,
  from: string,
  rewritten: string,
): string => `CASE WHEN ${holds(column, [from])} THEN ${rewritten} ELSE ${column} END`;

/** The values of the set after the step, each once, from a table function of its elements. */
const elements = (elementsOf: string, from: string, to: string | undefined): string =>
  `SELECT DISTINCT ${
    to === undefined
      ? "karst_set.value"
      : `CASE WHEN karst_set.value = ${literal(from)} THEN ${literal(to)} ELSE karst_set.value END`
  } AS value FROM ${elementsOf}${to === undefined ? ` WHERE karst_set.value <> ${literal(from)}` : ""}`;

const postgresHolds = (column: string, values: readonly string[]) =>
  `EXISTS (SELECT 1 FROM jsonb_array_elements_text(${column}) AS karst_set(value) WHERE karst_set.value IN (${values.map(literal).join(", ")}))`;
const POSTGRES: EnumSetSql = Object.freeze({
  holds: postgresHolds,
  // `jsonb_agg` of no row is NULL.
  rewrite: (column: string, from: string, to: string | undefined, order: readonly string[]) =>
    guarded(
      postgresHolds,
      column,
      from,
      `(SELECT jsonb_agg(karst_new.value ORDER BY ${rank("karst_new.value", order)}, karst_new.value) FROM (${elements(
        `jsonb_array_elements_text(${column}) AS karst_set(value)`,
        from,
        to,
      )}) AS karst_new)`,
    ),
});

const sqliteHolds = (column: string, values: readonly string[]) =>
  `EXISTS (SELECT 1 FROM json_each(${column}) AS karst_set WHERE karst_set.value IN (${values.map(literal).join(", ")}))`;
const SQLITE: EnumSetSql = Object.freeze({
  holds: sqliteHolds,
  // `json_group_array` of no row is `[]`, which a set stores as NULL.
  rewrite: (column: string, from: string, to: string | undefined, order: readonly string[]) =>
    guarded(
      sqliteHolds,
      column,
      from,
      `(SELECT nullif(json_group_array(karst_new.value ORDER BY ${rank("karst_new.value", order)}, karst_new.value), '[]') FROM (${elements(
        `json_each(${column}) AS karst_set`,
        from,
        to,
      )}) AS karst_new)`,
    ),
});

/** The multiple enum SQL of each engine. */
export const ENUM_SET_SQL: Readonly<Record<"postgres" | "sqlite", EnumSetSql>> = Object.freeze({
  postgres: POSTGRES,
  sqlite: SQLITE,
});
