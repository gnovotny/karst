import type { RelaxedAmbientRow, RelaxedAmbientTable } from "@karst/nf-core";
import { PUBLIC_ENVIRONMENT_GLOBAL, publicEnvironmentOf } from "@karst/nf-core/public-environment";

import { InterpError } from "./errors";

// The exact tables are data of the relaxed profile. They live in `@karst/nf-core`
// (`relaxed-ambient-table.ts`), where project normalization also reads their names.
export {
  IMPORT_META_ENV_ROW,
  isRelaxedAmbientCallable,
  isRelaxedAmbientConstructible,
  RELAXED_AMBIENT_TABLES,
  relaxedAmbientRowsByName,
  relaxedAmbientTable,
  type RelaxedAmbientProjection,
  type RelaxedAmbientRow,
  type RelaxedAmbientTable,
} from "@karst/nf-core";

/**
 * A client host row the evaluator reads from `realm` at each use, as native
 * global lookup does: the realm holds it as an accessor, whose value changes
 * (`innerWidth`, `scrollY`) or whose getter may throw, or lacks it. A read of
 * a name the realm lacks throws the `ReferenceError` native code throws;
 * `typeof` of it is `"undefined"`.
 */
export interface RelaxedAmbientRealmRead {
  readonly realm: object;
  readonly name: string;
}

const REALM_READS = new WeakSet<object>();

/** Whether `value` is a {@link RelaxedAmbientRealmRead} minted by {@link readRelaxedAmbientHostValues}. */
export function isRelaxedAmbientRealmRead(value: unknown): value is RelaxedAmbientRealmRead {
  return typeof value === "object" && value !== null && REALM_READS.has(value);
}

function realmRead(realm: object, name: string): RelaxedAmbientRealmRead {
  const read = Object.freeze({ realm, name });
  REALM_READS.add(read);
  return read;
}

/** The property descriptor `name` resolves to on `realm` or its prototype chain. */
function realmDescriptor(realm: object, name: string): PropertyDescriptor | undefined {
  for (
    let object: object | null = realm;
    object !== null;
    object = Reflect.getPrototypeOf(object)
  ) {
    const descriptor = Reflect.getOwnPropertyDescriptor(object, name);
    if (descriptor !== undefined) return descriptor;
  }
  return undefined;
}

/** Whether `row` takes a value the adapter supplies at activation. */
function isSuppliedActivationRow(row: RelaxedAmbientRow): boolean {
  return row.source === "host" || row.source === "frozen-data";
}

const EMPTY_ENVIRONMENT: Readonly<Record<string, string>> = Object.freeze({});

/**
 * The server's frozen-data rows from one copy of `realm.process.env`: later writes to the live
 * environment do not reach them. `process.env` holds only the variables `names` lists; every
 * other variable, the host's own included, is absent. A realm without `process.env` has no
 * variables.
 */
function serverEnvironmentRows(
  realm: object,
  names: ReadonlySet<string>,
): { readonly process: object; readonly publicEnvironment: object } {
  const live = (realm as { readonly process?: { readonly env?: unknown } }).process?.env;
  // `fromEntries` defines own properties, so a variable named `__proto__` cannot reach the prototype.
  const all: Record<string, string> =
    typeof live === "object" && live !== null
      ? Object.fromEntries(
          Object.entries(live).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  const env = Object.fromEntries(Object.entries(all).filter(([name]) => names.has(name)));
  return {
    process: Object.freeze({ env: Object.freeze(env) }),
    publicEnvironment: publicEnvironmentOf(all),
  };
}

/**
 * The frozen-data rows of `table` alone, by row name, built from `realm` now: the server's from
 * one copy of `realm.process.env` per call, its `process.env` narrowed to `environmentNames`; the
 * client's `import.meta.env` from `realm[PUBLIC_ENVIRONMENT_GLOBAL]`, or an empty frozen object
 * when the shell installed none. The client projection ignores `environmentNames`. An adapter
 * whose realm environment changed passes rows of the result to an in-place update
 * (`RelaxedInstanceUpdateOptions.changedAmbientRows`).
 */
export function readRelaxedAmbientEnvironment(
  table: RelaxedAmbientTable,
  realm: object,
  environmentNames: Iterable<string> = [],
): Readonly<Record<string, unknown>> {
  const values = Object.create(null) as Record<string, unknown>;
  const server =
    table.projection === "server"
      ? serverEnvironmentRows(realm, new Set(environmentNames))
      : undefined;
  for (const row of table.rows) {
    if (row.source !== "frozen-data") continue;
    values[row.name] =
      server === undefined
        ? ((realm as Record<symbol, unknown>)[PUBLIC_ENVIRONMENT_GLOBAL] ?? EMPTY_ENVIRONMENT)
        : row.name === "process"
          ? server.process
          : server.publicEnvironment;
  }
  return Object.freeze(values);
}

/**
 * The host values of `table`, read by exact name from `realm` (the adapter's
 * own global object); the result has exactly the table's host and frozen-data
 * rows. A data property is read once, at activation. On the client an
 * accessor or absent name is a {@link RelaxedAmbientRealmRead}: browsers
 * differ in which globals they define. On the server a missing name is a host
 * configuration fault. Frozen-data rows are built here, once per call (one per
 * instance): {@link readRelaxedAmbientEnvironment}.
 */
export function readRelaxedAmbientHostValues(
  table: RelaxedAmbientTable,
  realm: object,
  environmentNames: Iterable<string> = [],
): Readonly<Record<string, unknown>> {
  const values = Object.create(null) as Record<string, unknown>;
  const environment = readRelaxedAmbientEnvironment(table, realm, environmentNames);
  for (const row of table.rows) {
    if (!isSuppliedActivationRow(row)) continue;
    if (row.source === "frozen-data") {
      values[row.name] = environment[row.name];
      continue;
    }
    if (table.projection === "client") {
      const descriptor = realmDescriptor(realm, row.name);
      values[row.name] =
        descriptor !== undefined && "value" in descriptor
          ? descriptor.value
          : realmRead(realm, row.name);
      continue;
    }
    if (!(row.name in realm)) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `Relaxed ambient host value ${row.name} is absent from this realm`,
      );
    }
    values[row.name] = (realm as Record<string, unknown>)[row.name];
  }
  return Object.freeze(values);
}

/** Whether `value` is an object whose own values, transitively, are frozen. */
function isDeeplyFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return typeof value !== "function";
  if (!Object.isFrozen(value)) return false;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!("value" in descriptor) || !isDeeplyFrozen(descriptor.value)) return false;
  }
  return true;
}

/**
 * Validate a supplied activation value set against `table`: exactly the host
 * and frozen-data activation rows, as own data properties, each frozen-data
 * value a deeply frozen object. Returns the values by name.
 */
export function relaxedAmbientActivationValues(
  table: RelaxedAmbientTable,
  supplied: unknown,
): Map<string, unknown> | string {
  if (supplied === null || typeof supplied !== "object") return "ambient values are not a record";
  const expected = table.rows.filter(isSuppliedActivationRow).map((row) => row.name);
  const frozen = new Set(
    table.rows.filter((row) => row.source === "frozen-data").map((row) => row.name),
  );
  const keys = Reflect.ownKeys(supplied);
  if (keys.length !== expected.length) return "ambient values do not match the table's host rows";
  const values = new Map<string, unknown>();
  for (const name of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(supplied, name);
    if (descriptor === undefined || !("value" in descriptor)) {
      return `ambient host value ${name} is missing or not a data property`;
    }
    if (
      frozen.has(name) &&
      (typeof descriptor.value !== "object" || !isDeeplyFrozen(descriptor.value))
    ) {
      return `ambient value ${name} is not deeply frozen data`;
    }
    values.set(name, descriptor.value);
  }
  return values;
}

/**
 * Validate the rows an in-place update replaces (`RelaxedInstanceUpdateOptions.changedAmbientRows`)
 * against `table`: each an own data property naming a frozen-data row, its value a deeply frozen
 * object, as at activation. Returns the values by name.
 */
export function relaxedAmbientReplacementValues(
  table: RelaxedAmbientTable,
  supplied: unknown,
): Map<string, unknown> | string {
  if (supplied === null || typeof supplied !== "object") return "ambient rows are not a record";
  const frozen = new Set(
    table.rows.filter((row) => row.source === "frozen-data").map((row) => row.name),
  );
  const values = new Map<string, unknown>();
  for (const name of Reflect.ownKeys(supplied)) {
    if (typeof name !== "string" || !frozen.has(name))
      return `ambient row ${String(name)} is not a frozen-data row of the ${table.projection} table`;
    const descriptor = Object.getOwnPropertyDescriptor(supplied, name)!;
    if (
      !("value" in descriptor) ||
      typeof descriptor.value !== "object" ||
      descriptor.value === null ||
      !isDeeplyFrozen(descriptor.value)
    )
      return `ambient value ${name} is not deeply frozen data`;
    values.set(name, descriptor.value);
  }
  return values;
}
