/**
 * What a Kit plan may do, for every engine's planner: the approved hints, the checks that hold a
 * diff to them, and the refusals. It loads no Kit, so it costs nothing where no shape changes.
 */
import {
  derivedPhysicalNames,
  drizzleKitSchemaIdentifierKey,
  drizzleKitSchemaIdentifiers,
  isCanonicalShapeProjection,
  type DrizzleKitSchemaIdentifier,
  type PhysicalColumnView,
  type ShapeProjection,
} from "./projection";
import { shapePlanErrorMetadata } from "./refusal";

export type ApprovedKitPhysicalHint =
  | {
      readonly kind: "drop-column";
      readonly schema: "public";
      readonly table: string;
      readonly column: string;
    }
  | {
      /** `table` names the table after any `rename-table` hint of the same diff. */
      readonly kind: "rename-column";
      readonly schema: "public";
      readonly table: string;
      readonly from: string;
      readonly to: string;
    }
  | {
      /**
       * Rename a table with its rows. The primary key, indexes and constraints
       * named after the table are renamed with it; references to it stay.
       */
      readonly kind: "rename-table";
      readonly schema: "public";
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly kind: "create-index";
      readonly schema: "public";
      readonly table: string;
      readonly index: string;
    };

export interface ApprovedKitDiffInput {
  readonly before: ShapeProjection;
  readonly after: ShapeProjection;
  readonly hints: readonly ApprovedKitPhysicalHint[];
}

export type RefusalReason =
  | "projection-not-normalized"
  | "missing-hint"
  | "unexpected-hint"
  | "unsupported-destructive-diff"
  | "kit-result"
  | "kit-missing-hints"
  | "malformed-sql";

export type RenameHint = Extract<ApprovedKitPhysicalHint, { readonly kind: "rename-column" }>;

type TableRenameHint = Extract<ApprovedKitPhysicalHint, { readonly kind: "rename-table" }>;

/** An index or constraint whose name derives from a renamed table or column. */
interface DerivedRename {
  readonly role: "index" | "constraint";
  readonly before: { readonly table: string; readonly name: string };
  readonly after: { readonly table: string; readonly name: string };
}

/** A reference whose index changes kind; Kit cannot pair the drop and the create itself. */
interface IndexReplacement {
  readonly table: string;
  readonly prior: string;
}

export interface ApprovedPhysicalChanges {
  readonly tableRenames: readonly TableRenameHint[];
  /** Before table to after table, for renamed tables. */
  readonly tableMap: ReadonlyMap<string, string>;
  readonly renames: readonly RenameHint[];
  readonly derived: readonly DerivedRename[];
  /** Before identifier key to the after identifier key it becomes. */
  readonly correspondence: ReadonlyMap<string, string>;
  /**
   * Every before index absent from the after target in a table with an index replacement.
   * Diffing these drops first leaves Kit only creates to pair in those tables.
   */
  readonly droppedIndexes: readonly { readonly table: string; readonly name: string }[];
}

const kitDiffErrors = new WeakSet<object>();

/**
 * Kit resolves a create and a delete of the same kind in one table by asking for a hint.
 * The API passes no hint handler, so that question throws a MissingHintsError, which has no
 * runtime export: it is recognized by its code and its non-empty `missingHints` list.
 */
function isKitMissingHints(error: unknown): boolean {
  const fields = error as { readonly code?: unknown; readonly missingHints?: unknown } | null;
  return (
    error instanceof Error &&
    fields?.code === "missing_hints" &&
    Array.isArray(fields.missingHints) &&
    fields.missingHints.length > 0
  );
}

export function refusal(reason: RefusalReason): Error {
  const error = Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: Drizzle Kit diff refused (${reason})`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      name: "KitDiffError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: Object.freeze({ component: "kit-diff" as const, phase: reason }),
      },
    },
  );
  kitDiffErrors.add(error);
  return error;
}

function isKitDiffError(value: unknown): value is Error {
  return typeof value === "object" && value !== null && kitDiffErrors.has(value);
}

/** Any failure that is not one of this module's own refusals is a Kit-result fault. */
export async function refusingUnexpected<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw isKitDiffError(error) ? error : refusal("kit-result");
  }
}

export function assertNormalizedProjection(projection: ShapeProjection): void {
  if (
    !isCanonicalShapeProjection(projection) ||
    !Object.isFrozen(projection) ||
    !Object.isFrozen(projection.generatedTables) ||
    !Object.isFrozen(projection.drizzleTables) ||
    !Object.isFrozen(projection.constraints) ||
    !Object.isFrozen(projection.references) ||
    !Object.isFrozen(projection.kit) ||
    projection.kit.schema !== projection.drizzleTables ||
    projection.kit.tables.length !== Object.keys(projection.drizzleTables).length ||
    projection.kit.tables.some(
      (table) => !Object.values(projection.drizzleTables).includes(table),
    ) ||
    projection.generatedTables.some(
      (table) =>
        !Object.isFrozen(table) ||
        !Object.isFrozen(table.columns) ||
        !Object.isFrozen(table.constraints) ||
        table.schema !== "public" ||
        projection.drizzleTables[table.entity] === undefined,
    )
  ) {
    throw refusal("projection-not-normalized");
  }
}

interface PhysicalColumn {
  /** The table, renamed to its after name on the before side. */
  readonly table: string;
  readonly column: PhysicalColumnView;
  /** The referenced table, renamed to its after name on the before side. */
  readonly referenceTable?: string;
}

type TableMap = (table: string) => string;

const unmapped: TableMap = (table) => table;

/** A reference names its target by table: an entity's table is its lowercased name. */
const referenceTableOf = (column: PhysicalColumnView, mapTable: TableMap): string | undefined =>
  column.referenceTarget === undefined ? undefined : mapTable(column.referenceTarget.toLowerCase());

function physicalColumns(
  projection: ShapeProjection,
  mapTable: TableMap = unmapped,
): ReadonlyMap<string, PhysicalColumn> {
  const columns = new Map<string, PhysicalColumn>();
  for (const generated of projection.generatedTables) {
    const table = mapTable(generated.table);
    for (const column of generated.columns) {
      const referenceTable = referenceTableOf(column, mapTable);
      columns.set(`${table}\u0000${column.name}`, {
        table,
        column,
        ...(referenceTable === undefined ? {} : { referenceTable }),
      });
    }
  }
  return columns;
}

function physicalColumnSignature({ column, referenceTable }: PhysicalColumn): string {
  return JSON.stringify({
    pgType: column.pgType,
    nullable: column.physicalNullable,
    unique: column.unique,
    referenceTable: referenceTable ?? null,
  });
}

function immutableColumnSignature({ column, referenceTable }: PhysicalColumn): string {
  return JSON.stringify({
    pgType: column.pgType,
    nullable: column.physicalNullable,
    referenceTable: referenceTable ?? null,
  });
}

/** The physical tables, with the approved table and column renames applied. */
export function physicalSignature(
  projection: ShapeProjection,
  renames: readonly RenameHint[] = [],
  mapTable: TableMap = unmapped,
): string {
  const renamed = new Map(
    renames.map((rename) => [`${rename.table}\u0000${rename.from}`, rename.to]),
  );
  return JSON.stringify(
    [...projection.generatedTables]
      .map((generated) => ({ generated, table: mapTable(generated.table) }))
      .sort((left, right) => left.table.localeCompare(right.table))
      .map(({ generated, table }) => ({
        table,
        columns: generated.columns
          .map((column) => {
            const referenceTable = referenceTableOf(column, mapTable);
            return {
              name: renamed.get(`${table}\u0000${column.name}`) ?? column.name,
              signature: physicalColumnSignature({
                table,
                column,
                ...(referenceTable === undefined ? {} : { referenceTable }),
              }),
            };
          })
          .sort((left, right) => left.name.localeCompare(right.name)),
      })),
  );
}

function hintKey(hint: ApprovedKitPhysicalHint): string {
  switch (hint.kind) {
    case "drop-column":
      return `drop\u0000${hint.table}\u0000${hint.column}`;
    case "rename-column":
      return `rename\u0000${hint.table}\u0000${hint.from}\u0000${hint.to}`;
    case "rename-table":
      return `rename-table\u0000${hint.from}\u0000${hint.to}`;
    case "create-index":
      return `create-index\u0000${hint.table}\u0000${hint.index}`;
  }
}

/** Indexes keyed by their table's after name and their own name. */
function physicalIndexes(
  projection: ShapeProjection,
  mapTable: TableMap = unmapped,
): ReadonlyMap<string, DrizzleKitSchemaIdentifier> {
  return new Map(
    drizzleKitSchemaIdentifiers(projection)
      .filter((identifier) => identifier.role === "index")
      .map((identifier) => [`${mapTable(identifier.table)}\u0000${identifier.name}`, identifier]),
  );
}

/** Index creates that need a hint, keyed by the new index, with the index each replaces. */
function requiredCreateIndexes(
  before: ShapeProjection,
  after: ShapeProjection,
  beforeIndexes: ReadonlyMap<string, DrizzleKitSchemaIdentifier>,
  afterIndexes: ReadonlyMap<string, DrizzleKitSchemaIdentifier>,
  renamed: Renamed,
): ReadonlyMap<string, IndexReplacement & { readonly next: DrizzleKitSchemaIdentifier }> {
  const beforeTableByEntity = new Map(
    before.generatedTables.map((table) => [table.entity, table.table]),
  );
  const beforeReferences = new Map(
    before.references.map((reference) => {
      const table = beforeTableByEntity.get(reference.entity);
      if (table === undefined) throw refusal("projection-not-normalized");
      return [
        `${renamed.table(table)}\u0000${renamed.column(table, reference.field)}`,
        {
          indexName: reference.indexName,
          renamedIndexName:
            renamed.derived.get(`${table}\u0000${reference.indexName}`) ?? reference.indexName,
        },
      ];
    }),
  );
  const tableByEntity = new Map(after.generatedTables.map((table) => [table.entity, table.table]));
  const required = new Map<
    string,
    IndexReplacement & { readonly next: DrizzleKitSchemaIdentifier }
  >();
  for (const reference of after.references) {
    const table = tableByEntity.get(reference.entity);
    if (table === undefined) throw refusal("projection-not-normalized");
    const prior = beforeReferences.get(`${table}\u0000${reference.field}`);
    if (prior === undefined || prior.renamedIndexName === reference.indexName) continue;
    const priorKey = `${table}\u0000${prior.indexName}`;
    const nextKey = `${table}\u0000${reference.indexName}`;
    const next = afterIndexes.get(nextKey);
    if (
      next === undefined ||
      beforeIndexes.has(nextKey) ||
      !beforeIndexes.has(priorKey) ||
      afterIndexes.has(priorKey)
    )
      throw refusal("projection-not-normalized");
    required.set(nextKey, { table, prior: prior.indexName, next });
  }
  return required;
}

/** The approved table and column renames, by before names. */
interface Renamed {
  /** A before table's after name. */
  readonly table: TableMap;
  /** A before column's after name. */
  readonly column: (beforeTable: string, column: string) => string;
  /**
   * `beforeTable\u0000name` of each primary key, index and constraint named after a renamed
   * table or column, to the name the after side derives for it.
   */
  readonly derived: ReadonlyMap<string, string>;
}

function renamedNames(
  before: ShapeProjection,
  tableRenames: readonly TableRenameHint[],
  renames: readonly RenameHint[],
): Renamed {
  const tableTo = new Map(tableRenames.map((rename) => [rename.from, rename.to]));
  const table: TableMap = (name) => tableTo.get(name) ?? name;
  const columnTo = new Map(
    renames.map((rename) => [`${rename.table}\u0000${rename.from}`, rename.to]),
  );
  const column = (beforeTable: string, name: string): string =>
    columnTo.get(`${table(beforeTable)}\u0000${name}`) ?? name;
  const derived = new Map<string, string>();
  const names = derivedPhysicalNames;
  for (const generated of before.generatedTables) {
    const from = generated.table;
    const to = table(from);
    if (from !== to) derived.set(`${from}\u0000${names.primaryKey(from)}`, names.primaryKey(to));
    for (const { name } of generated.columns) {
      const next = column(from, name);
      if (from === to && name === next) continue;
      derived.set(`${from}\u0000${names.uniqueIndex(from, name)}`, names.uniqueIndex(to, next));
      derived.set(
        `${from}\u0000${names.referenceIndex(from, name)}`,
        names.referenceIndex(to, next),
      );
      derived.set(
        `${from}\u0000${names.referenceConstraint(from, name)}`,
        names.referenceConstraint(to, next),
      );
    }
  }
  return Object.freeze({ table, column, derived });
}

export function approvedPhysicalChanges(input: ApprovedKitDiffInput): ApprovedPhysicalChanges {
  const supplied = new Map<string, ApprovedKitPhysicalHint>();
  for (const hint of input.hints) {
    if (hint.schema !== "public" || supplied.has(hintKey(hint))) throw refusal("unexpected-hint");
    supplied.set(hintKey(hint), hint);
  }
  const consumed = new Set<string>();

  const beforeTables = new Set(input.before.generatedTables.map((table) => table.table));
  const afterTables = new Set(input.after.generatedTables.map((table) => table.table));
  const tableRenames: TableRenameHint[] = [];
  const tableTo = new Set<string>();
  for (const hint of input.hints) {
    if (hint.kind !== "rename-table") continue;
    if (
      !beforeTables.has(hint.from) ||
      !afterTables.has(hint.to) ||
      afterTables.has(hint.from) ||
      beforeTables.has(hint.to) ||
      tableRenames.some((rename) => rename.from === hint.from) ||
      tableTo.has(hint.to)
    )
      throw refusal("unexpected-hint");
    tableTo.add(hint.to);
    consumed.add(hintKey(hint));
    tableRenames.push(hint);
  }
  tableRenames.sort((left, right) => left.from.localeCompare(right.from));
  const mapTable = renamedNames(input.before, tableRenames, []).table;
  if ([...beforeTables].some((table) => !afterTables.has(mapTable(table)))) {
    throw refusal("unsupported-destructive-diff");
  }

  const before = physicalColumns(input.before, mapTable);
  const after = physicalColumns(input.after);
  const removed = [...before].filter(([key]) => !after.has(key));
  const added = [...after].filter(([key]) => !before.has(key));
  const changed = [...before].filter(([key, value]) => {
    const next = after.get(key);
    return next !== undefined && immutableColumnSignature(value) !== immutableColumnSignature(next);
  });
  if (changed.length > 0) throw refusal("unsupported-destructive-diff");

  const renames: RenameHint[] = [];
  const renamedFrom = new Set<string>();
  const renamedTo = new Set<string>();
  for (const hint of input.hints) {
    if (hint.kind !== "rename-column") continue;
    const fromKey = `${hint.table}\u0000${hint.from}`;
    const toKey = `${hint.table}\u0000${hint.to}`;
    const oldColumn = before.get(fromKey);
    const newColumn = after.get(toKey);
    if (
      oldColumn === undefined ||
      newColumn === undefined ||
      renamedFrom.has(fromKey) ||
      renamedTo.has(toKey) ||
      after.has(fromKey) ||
      before.has(toKey) ||
      physicalColumnSignature(oldColumn) !== physicalColumnSignature(newColumn)
    )
      throw refusal("unexpected-hint");
    renamedFrom.add(fromKey);
    renamedTo.add(toKey);
    consumed.add(hintKey(hint));
    renames.push(hint);
  }
  const renamed = renamedNames(input.before, tableRenames, renames);

  // Each before identifier of a renamed table or column takes the after identifier it
  // becomes, when the after side has one; otherwise Kit sees it removed.
  const afterIdentifiers = new Set(
    drizzleKitSchemaIdentifiers(input.after).map(drizzleKitSchemaIdentifierKey),
  );
  const correspondence = new Map<string, string>();
  const derived: DerivedRename[] = [];
  for (const identifier of drizzleKitSchemaIdentifiers(input.before)) {
    const table = renamed.table(identifier.table);
    const name =
      identifier.role === "table"
        ? table
        : identifier.role === "column"
          ? renamed.column(identifier.table, identifier.name)
          : (renamed.derived.get(`${identifier.table}\u0000${identifier.name}`) ?? identifier.name);
    if (table === identifier.table && name === identifier.name) continue;
    const next = drizzleKitSchemaIdentifierKey({ role: identifier.role, table, name });
    if (!afterIdentifiers.has(next)) {
      if (identifier.role === "table" || renamedFrom.has(`${table}\u0000${identifier.name}`)) {
        throw refusal("projection-not-normalized");
      }
      continue;
    }
    correspondence.set(drizzleKitSchemaIdentifierKey(identifier), next);
    if (
      (identifier.role === "index" || identifier.role === "constraint") &&
      name !== identifier.name
    ) {
      derived.push(
        Object.freeze({
          role: identifier.role,
          before: Object.freeze({ table: identifier.table, name: identifier.name }),
          after: Object.freeze({ table, name }),
        }),
      );
    }
  }

  const beforeIndexes = physicalIndexes(input.before, mapTable);
  const afterIndexes = physicalIndexes(input.after);
  const requiredIndexCreates = requiredCreateIndexes(
    input.before,
    input.after,
    beforeIndexes,
    afterIndexes,
    renamed,
  );
  const replacementTables = new Set<string>();
  for (const hint of input.hints) {
    if (hint.kind !== "create-index") continue;
    const replacement = requiredIndexCreates.get(`${hint.table}\u0000${hint.index}`);
    if (replacement === undefined) {
      throw refusal("unexpected-hint");
    }
    consumed.add(hintKey(hint));
    replacementTables.add(replacement.table);
  }
  const droppedIndexes = [...beforeIndexes.values()]
    .filter((index) => {
      const table = mapTable(index.table);
      const name = renamed.derived.get(`${index.table}\u0000${index.name}`) ?? index.name;
      return replacementTables.has(table) && !afterIndexes.has(`${table}\u0000${name}`);
    })
    .map(({ table, name }) => Object.freeze({ table, name }));
  for (const { next } of requiredIndexCreates.values()) {
    const key = `create-index\u0000${next.table}\u0000${next.name}`;
    if (!supplied.has(key)) throw refusal("missing-hint");
  }

  const unrenamedRemoved = removed.filter(([key]) => !renamedFrom.has(key));
  const unrenamedAdded = added.filter(([key]) => !renamedTo.has(key));
  if (unrenamedRemoved.length > 0 && unrenamedAdded.length > 0) {
    throw refusal("unsupported-destructive-diff");
  }
  for (const [, { table, column }] of unrenamedRemoved) {
    const key = `drop\u0000${table}\u0000${column.name}`;
    if (!supplied.has(key)) throw refusal("missing-hint");
    consumed.add(key);
  }
  if ([...supplied.keys()].some((key) => !consumed.has(key))) {
    throw refusal("unexpected-hint");
  }
  // Kit orders renames by table, then by the renamed column's position in that table.
  const afterOrder = new Map(
    drizzleKitSchemaIdentifiers(input.after).map((identifier, index) => [
      drizzleKitSchemaIdentifierKey(identifier),
      index,
    ]),
  );
  const position = (rename: RenameHint): number =>
    afterOrder.get(
      drizzleKitSchemaIdentifierKey({
        role: "column",
        table: rename.table,
        name: rename.to,
      }),
    )!;
  renames.sort((left, right) => position(left) - position(right));
  return Object.freeze({
    tableRenames: Object.freeze(tableRenames),
    tableMap: new Map(tableRenames.map((rename) => [rename.from, rename.to])),
    renames: Object.freeze(renames),
    derived: Object.freeze(derived),
    correspondence,
    droppedIndexes: Object.freeze(droppedIndexes),
  });
}

export async function kitCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isKitMissingHints(error)) {
      throw refusal("kit-missing-hints");
    }
    throw refusal("kit-result");
  }
}
