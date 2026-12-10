import { getTableColumns, type Table } from "drizzle-orm";

import type { sqliteTablesOf } from "../collection-dialect-sqlite";
import {
  shapeRowRuleRefusal,
  shapeRowRuleSteps,
  type ShapeRowRule,
  type ShapeRowRuleStep,
} from "./misfits";
import {
  PUBLIC_SCHEMA,
  quotePgIdentifier,
  type PhysicalColumnView,
  type ShapeProjection,
} from "./projection";
import { ENUM_SET_SQL } from "./enum-set-sql";
import { shapePlanErrorMetadata } from "./refusal";
import type { ShapeTransition } from "./transition";
import { preparedDefault } from "./validate";

/**
 * Temporary views that present a candidate's shape over the saved tables, so a read through them
 * returns what the same read returns after the save. Pure: no IO.
 *
 * The views follow the shape transition activation would apply, not the declarations: a column
 * the saved table holds (declared, retained, or renamed) reads its saved values; a physically new
 * column reads its default in every row, or NULL; a column made required with a default reads its
 * NULLs as the default (`COALESCE`), as activation fills them. A default is printed in the form
 * activation stores it. Every view names its base table by schema, since most views carry the name
 * of their own base table.
 *
 * Answered row rules are lowered as activation lowers them (`shapeRowRuleSteps`) and layered in its
 * order, each layer a subquery over the one before: the renamed saved columns, then each value or
 * row step in step order (a `map-value` as a `CASE`, a multiple enum's `map-value` and
 * `remove-value` as activation's set rewrite (`ENUM_SET_SQL`), an existing column's `set-value` as a
 * `COALESCE`, a delete as the negation of the rows it deletes), then the fills and new columns, and
 * last a new column's `set-value` in every row.
 */
export interface PreviewView {
  /** The target entity. */
  readonly entity: string;
  /** The target table, which is the view's name. */
  readonly table: string;
  /** One `CREATE TEMP VIEW` statement. */
  readonly sql: string;
}

/**
 * The engine the views are printed for. SQLite prints a literal through its column codecs, so its
 * caller passes `sqliteTablesOf`: a Postgres host then never loads the SQLite dialect.
 */
export type PreviewViewDialect =
  | { readonly engine: "postgres" }
  | { readonly engine: "sqlite"; readonly sqliteTablesOf: typeof sqliteTablesOf };

const fieldKey = (entity: string, field: string): string => `${entity}\u0000${field}`;

function previewFault(reason: "default-not-prepared" | "transition-target-mismatch"): Error {
  return Object.assign(new Error(`KST_DATABASE_EXECUTION_FAILED: shape preview ${reason}`), {
    ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
    fault: "system" as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        component: "shape-database" as const,
        phase: "compose" as const,
        reason,
      }),
    }),
  });
}

/** The entities a preview transaction locks: every entity of the saved shape, sorted as shape locks are. */
export function previewShapeLocks(
  transition: Pick<ShapeTransition, "physicalCurrent">,
): readonly string[] {
  return Object.freeze(transition.physicalCurrent.map((entity) => entity.name).sort());
}

const textLiteral = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** A SQLite REAL literal: an integral number would read as INTEGER without its `.0`. */
function realLiteral(value: number): string {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
}

/** The SQLite literal of a value already in the stored form `sqliteTablesOf`'s column writes. */
function sqliteLiteral(kind: PhysicalColumnView["kind"], stored: unknown): string {
  if (stored === null) return "NULL";
  switch (kind) {
    case "number":
      if (typeof stored === "number") return realLiteral(stored);
      break;
    case "boolean":
    case "date":
      if (typeof stored === "number" && Number.isSafeInteger(stored)) return String(stored);
      break;
    default:
      if (typeof stored === "string") return textLiteral(stored);
  }
  throw previewFault("default-not-prepared");
}

/** The Postgres literal of a prepared value, cast to its column's type. */
function postgresLiteral(column: PhysicalColumnView, value: unknown): string {
  if (value === null) return `NULL::${column.pgType}`;
  const cast = (text: string) => `${textLiteral(text)}::${column.pgType}`;
  switch (column.kind) {
    case "boolean":
      if (typeof value === "boolean") return value ? "true" : "false";
      break;
    case "number":
      if (typeof value === "number") return cast(String(value));
      break;
    case "date":
      if (value instanceof Date) return cast(value.toISOString());
      break;
    case "json":
    case "blob":
      return cast(JSON.stringify(value));
    default:
      if (typeof value === "string") return cast(value);
  }
  throw previewFault("default-not-prepared");
}

/** A step that changes a saved entity's rows or values; drops change only which columns exist. */
type RowStep = Extract<
  ShapeRowRuleStep,
  { readonly kind: "map-value" | "remove-value" | "set-value" | "delete-rows" | "keep-one" }
>;

/** The rank column a `keep-one` layer adds; a field name never has a space. */
const RANK = '"karst rank"';

/**
 * The views a preview of `target` reads through, one per target entity that needs one, in the
 * target's order. `transition` is derived as activation derives it (answered drops and renames
 * only), so a step no view can show exactly has already refused (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_RETAINED_FIELD_COLLISION). An entity
 * needs a view when it is new, renamed, has a column that is new, renamed or filled, or has rows
 * or values an answered rule changes. A rule naming no misfit of the transition is skipped, as at
 * activation; a `set-value` whose value the field does not take refuses KST_SHAPE_ROW_RULE_INVALID.
 */
export function previewViews(
  input: PreviewViewDialect & {
    readonly transition: ShapeTransition;
    readonly target: ShapeProjection;
    /** The answered row rules, as activation takes them. */
    readonly rowRules?: readonly ShapeRowRule[];
  },
): readonly PreviewView[] {
  const { transition, target } = input;
  const sqlite = input.engine === "sqlite";
  const schema = quotePgIdentifier(sqlite ? "main" : PUBLIC_SCHEMA);
  const entityFrom = new Map<string, string>();
  const fieldFrom = new Map<string, string>();
  for (const rename of transition.renames) {
    if (rename.kind === "entity") entityFrom.set(rename.to, rename.from);
    else fieldFrom.set(fieldKey(rename.entity, rename.to), rename.from);
  }
  const dropped = new Set(transition.droppedRetained.map((row) => fieldKey(row.entity, row.field)));
  const filled = new Set(
    transition.rowChecks
      .filter((check) => check.check === "fill-default" && check.existing)
      .map((check) => fieldKey(check.entity, check.field)),
  );
  const saved = new Map(transition.physicalCurrent.map((entity) => [entity.name, entity]));
  const rowSteps = new Map<string, RowStep[]>();
  /** A new column's `set-value`, filled after the DDL and the added defaults. */
  const deferred = new Map<string, Extract<RowStep, { readonly kind: "set-value" }>>();
  for (const step of shapeRowRuleSteps(
    transition,
    Object.values(target.validators),
    input.rowRules ?? [],
  )) {
    if (step.kind === "drop-retained-column" || step.kind === "drop-removed") continue;
    if (step.kind === "set-value" && !step.existing) {
      deferred.set(fieldKey(step.entity, step.field), step);
      continue;
    }
    // A new column with no default: every row ranks alone, and nothing is deleted.
    if (step.kind === "keep-one" && !step.existing && step.default === undefined) continue;
    const steps = rowSteps.get(step.entity) ?? [];
    steps.push(step);
    rowSteps.set(step.entity, steps);
  }
  let sqliteTables: Readonly<Record<string, Table>> | undefined;
  const nullOf = (column: PhysicalColumnView) => (sqlite ? "NULL" : `NULL::${column.pgType}`);
  /** A prepared value of `column` as activation stores it. */
  const literalOf = (entity: string, column: PhysicalColumnView, prepared: unknown): string => {
    if (input.engine !== "sqlite") return postgresLiteral(column, prepared);
    if (prepared === null) return "NULL";
    sqliteTables ??= input.sqliteTablesOf(target) as unknown as Readonly<Record<string, Table>>;
    const codec = getTableColumns(sqliteTables[entity]!)[column.name]!;
    return sqliteLiteral(column.kind, codec.mapToDriverValue(prepared));
  };
  /** The column's default as activation stores it, or NULL when it declares none. */
  const defaultOf = (entity: string, column: PhysicalColumnView): string => {
    const declaration = target.validators[entity]!;
    if (declaration.fields[column.name]?.default === undefined) return nullOf(column);
    const prepared = preparedDefault(declaration, column.name);
    if (!prepared.ok) throw previewFault("default-not-prepared");
    return literalOf(entity, column, prepared.value);
  };
  /** A `set-value` rule's value, prepared as a declared default of its field would be. */
  const setValueOf = (
    step: Extract<RowStep, { readonly kind: "set-value" }>,
    column: PhysicalColumnView,
  ): string => {
    const declaration = target.validators[step.entity]!;
    const spec = declaration.fields[step.field]!;
    const prepared = preparedDefault(
      { ...declaration, fields: { [step.field]: { ...spec, default: step.value } } },
      step.field,
    );
    if (!prepared.ok) {
      throw shapeRowRuleRefusal(
        "invalid-option",
        `the value of row rule ${step.misfit} is not a ${step.entity}.${step.field} value`,
        step.misfit,
      );
    }
    return literalOf(step.entity, column, prepared.value);
  };
  const textOf = (expression: string) =>
    sqlite ? `cast(${expression} as text)` : `${expression}::text`;
  const set = ENUM_SET_SQL[input.engine];

  const views: PreviewView[] = [];
  for (const view of target.entities) {
    const name = quotePgIdentifier(view.table);
    const sourceEntity = entityFrom.get(view.entity) ?? view.entity;
    const base = saved.get(sourceEntity);
    if (base === undefined) {
      if (entityFrom.has(view.entity)) throw previewFault("transition-target-mismatch");
      // No row reads a default, but activation prepares each one for the new table: one that
      // does not prepare refuses here as it does there.
      for (const column of view.columns) {
        if (column.kind !== "synthetic") defaultOf(view.entity, column);
      }
      const columns = view.columns.map(
        (column) => `${nullOf(column)} AS ${quotePgIdentifier(column.name)}`,
      );
      views.push(
        Object.freeze({
          entity: view.entity,
          table: view.table,
          sql: `CREATE TEMP VIEW ${name} AS SELECT ${columns.join(", ")} WHERE ${sqlite ? "0" : "false"}`,
        }),
      );
      continue;
    }
    /** The saved column each target column reads, or undefined for a physically new one. */
    const sourceOf = (column: PhysicalColumnView): string | undefined => {
      if (column.kind === "synthetic") return column.name;
      const key = fieldKey(view.entity, column.name);
      // A rename target takes the renamed column, even where it also drops a colliding retained
      // column of its name.
      const renamedFrom = fieldFrom.get(key);
      if (renamedFrom !== undefined && !Object.hasOwn(base.fields, renamedFrom)) {
        throw previewFault("transition-target-mismatch");
      }
      return (
        renamedFrom ??
        (Object.hasOwn(base.fields, column.name) && !dropped.has(key) ? column.name : undefined)
      );
    };
    const sources = new Map(view.columns.map((column) => [column.name, sourceOf(column)]));
    const steps = rowSteps.get(view.entity) ?? [];
    let changed = sourceEntity !== view.entity || steps.length > 0;
    let from = `${schema}.${quotePgIdentifier(base.name.toLowerCase())}`;
    /** The name a column has in `from`. */
    let inner = (column: PhysicalColumnView) => sources.get(column.name)!;
    if (steps.length > 0) {
      // The rules run after the renames, over the target's names: the first layer renames.
      const present = view.columns.filter((column) => sources.get(column.name) !== undefined);
      const layer = (columns: readonly string[], source: string, where?: string) =>
        `(SELECT ${columns.join(", ")} FROM ${source} AS src${where === undefined ? "" : ` WHERE ${where}`})`;
      const own = (column: PhysicalColumnView) => `src.${quotePgIdentifier(column.name)}`;
      from = layer(
        present.map((column) => {
          const source = quotePgIdentifier(sources.get(column.name)!);
          return column.name === sources.get(column.name)
            ? `src.${source}`
            : `src.${source} AS ${quotePgIdentifier(column.name)}`;
        }),
        from,
      );
      inner = (column) => column.name;
      const columnOf = (field: string): PhysicalColumnView => {
        const column = present.find((candidate) => candidate.name === field);
        if (column === undefined) throw previewFault("transition-target-mismatch");
        return column;
      };
      for (const step of steps) {
        switch (step.kind) {
          case "map-value":
          case "remove-value":
          case "set-value": {
            const column = columnOf(step.field);
            const value =
              step.kind === "remove-value"
                ? set.rewrite(own(column), step.value, undefined, step.values)
                : step.kind === "map-value" && step.values !== undefined
                  ? set.rewrite(own(column), step.from, step.to, step.values)
                  : step.kind === "map-value"
                    ? `CASE WHEN ${own(column)} = ${literalOf(step.entity, column, step.from)} THEN ${literalOf(step.entity, column, step.to)} ELSE ${own(column)} END`
                    : `COALESCE(${own(column)}, ${setValueOf(step, column)})`;
            from = layer(
              present.map((other) =>
                other === column ? `${value} AS ${quotePgIdentifier(column.name)}` : own(other),
              ),
              from,
            );
            break;
          }
          case "delete-rows": {
            // The rows activation keeps: the negation of `deletedRows`.
            let kept: string;
            if (step.where === "all") kept = sqlite ? "0" : "false";
            else {
              const column = own(columnOf(step.field));
              kept =
                step.where === "null"
                  ? `${column} IS NOT NULL`
                  : step.where === "includes"
                    ? `NOT ${set.holds(column, [step.value!])}`
                    : `NOT (${textOf(column)} = ${textLiteral(step.value!)}) OR ${column} IS NULL`;
            }
            from = layer(present.map(own), from, kept);
            break;
          }
          case "keep-one": {
            // Ranked as `deletedRows` ranks: the lowest id of each group stays. NULLs count as
            // the default they will be filled with; without one they are neither ranked nor
            // deleted. A new column with a default groups every row.
            const column = step.existing ? own(columnOf(step.field)) : undefined;
            const key =
              column === undefined
                ? "1"
                : step.default === undefined
                  ? column
                  : `COALESCE(${column}, ${defaultOf(step.entity, columnOf(step.field))})`;
            from = layer(
              present.map(own),
              `(SELECT src.*, row_number() OVER (PARTITION BY ${key} ORDER BY src."id") AS ${RANK} FROM ${from} AS src)`,
              column !== undefined && step.default === undefined
                ? `${column} IS NULL OR src.${RANK} = 1`
                : `src.${RANK} = 1`,
            );
            break;
          }
        }
      }
    }
    const columns = view.columns.map((column) => {
      const alias = quotePgIdentifier(column.name);
      const key = fieldKey(view.entity, column.name);
      const source = sources.get(column.name);
      if (source === undefined) {
        changed = true;
        const set = deferred.get(key);
        return `${set === undefined ? defaultOf(view.entity, column) : setValueOf(set, column)} AS ${alias}`;
      }
      const value = `src.${quotePgIdentifier(inner(column))}`;
      if (filled.has(key)) {
        changed = true;
        return `COALESCE(${value}, ${defaultOf(view.entity, column)}) AS ${alias}`;
      }
      if (inner(column) === column.name) return value;
      changed = true;
      return `${value} AS ${alias}`;
    });
    if (!changed) continue;
    views.push(
      Object.freeze({
        entity: view.entity,
        table: view.table,
        sql: `CREATE TEMP VIEW ${name} AS SELECT ${columns.join(", ")} FROM ${from} AS src`,
      }),
    );
  }
  return Object.freeze(views);
}
