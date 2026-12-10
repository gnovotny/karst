import { PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES } from "./deterministic-stdlib";
import { RELAXED_PROFILE_ID } from "./nf";

/**
 * Exact ambient-name tables of the relaxed profile.
 * A free identifier in a relaxed module resolves to a row of its
 * projection's table or refuses in qualification; at runtime the table is the
 * root of the module scope, so lookup never falls through to process globals.
 *
 * Identity: each table is keyed by the relaxed profile id. The profile record
 * is part of every relaxed record, so the record covers the table.
 * A change that would refuse or rebind a record the table admitted mints a
 * new profile id. A table may gain rows without a new id when every earlier row
 * stays and binds the same value, and the id refused every read of the added
 * names, so every revision it admitted still qualifies and binds the same
 * values. `relaxed/v10` has no interpreter class-helper rows `cn` and
 * `cx`; authored code imports `cn` from `karst/catalog`. Earlier profile ids
 * are retired and have no table, so their revisions refuse.
 *
 * Row sources:
 * - `stdlib`: the interpreter's value (the same value application interpreted
 *   source sees): `undefined`, `NaN`, `Infinity`.
 * - `host`: a live host value the adapter supplies at activation, exactly one
 *   per row (`readRelaxedAmbientHostValues`). On the client, a row the realm
 *   holds as an accessor (`innerWidth`, `document`) or lacks (`AudioDecoder` in
 *   a browser without it) is supplied as a realm read: the evaluator reads it
 *   at each use, as native global lookup does.
 * - `global-this`: a frozen record exposing this same table (server only). The
 *   client's `globalThis` is a host row: the realm's global object, the value
 *   `window` already grants, so authored code can set page-visible properties.
 * - `frozen-data`: a deeply frozen plain object the adapter supplies at
 *   activation (`readRelaxedAmbientHostValues`): read, never called,
 *   constructed or written. The server `process` is `{ env }`, a copy taken
 *   when the instance is created of the realm's `process.env` variables the
 *   host names (the project environment file's names), never the live
 *   `process` (whose `getBuiltinModule` reaches every Node builtin) and never
 *   the host's own variables.
 * `import.meta.env` (row {@link IMPORT_META_ENV_ROW},
 *   which no identifier spells) is the public environment: on the server the
 *   `PUBLIC_` subset of the realm's whole `process.env` (the subset every
 *   browser of the app already receives), on the client the frozen object the
 *   shell installs under `PUBLIC_ENVIRONMENT_GLOBAL`, or an empty one.
 *
 * Every row is bound at activation, before module initialization. No row is
 * bound per invocation: request, transaction and current-user values reach
 * Karst programs through imported capabilities, and browser events arrive as
 * handler arguments. Only the host rebinds a row afterwards, and only a
 * frozen-data one: when its environment changes, an in-place update of the
 * instance binds the new frozen values (the interpreter's
 * `RelaxedInstanceUpdateOptions.changedAmbientRows`).
 */
export type RelaxedAmbientProjection = "client" | "server";

export interface RelaxedAmbientRow {
  readonly name: string;
  readonly source: "stdlib" | "host" | "global-this" | "frozen-data";
}

export interface RelaxedAmbientTable {
  readonly profileId: string;
  readonly projection: RelaxedAmbientProjection;
  /** Sorted by name, duplicate-free. */
  readonly rows: readonly RelaxedAmbientRow[];
}

const rowsOf = (
  source: RelaxedAmbientRow["source"],
  names: readonly string[],
): readonly RelaxedAmbientRow[] => names.map((name) => ({ name, source }));

/**
 * Interpreter values: the language constants. Every other standard global is
 * a host row, so its semantics are the realm's own.
 */
const STDLIB_NAMES: readonly string[] = ["Infinity", "NaN", "undefined"];

/**
 * ECMAScript and WHATWG globals both projections bind to the realm's live
 * values: calls, `new`, statics and instances are native, and results cross
 * in live. `Date` is the realm's constructor, so the profile has no
 * interpreter clock: `Date.now()` reads the host clock wherever it runs.
 */
const STANDARD_HOST_NAMES = [
  "AbortController",
  "Array",
  "Boolean",
  "Date",
  "Error",
  "EvalError",
  "Intl",
  "JSON",
  "Map",
  "Math",
  "Number",
  "Object",
  "Promise",
  "RangeError",
  "ReferenceError",
  "Set",
  "String",
  "Symbol",
  "SyntaxError",
  "TypeError",
  "URIError",
  "URL",
  "URLSearchParams",
  "console",
  "crypto",
  "decodeURIComponent",
  "encodeURIComponent",
  "fetch",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
] as const;

/**
 * The client projection's host rows: every browser value global a compiled
 * open-client module sees (`PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES`, generated
 * from the gate's ES2022 + DOM lib set, without `eval` and `Function`) plus the
 * standard rows. The open client tier permits ordinary
 * browser authority, so the interpreted client sees the same globals compiled
 * client code does; the interpreter rows keep their source.
 */
const CLIENT_HOST_NAMES: readonly string[] = [
  ...new Set([...STANDARD_HOST_NAMES, ...PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES, "globalThis"]),
].filter((name) => !STDLIB_NAMES.includes(name));

/**
 * The server projection's other host rows. The Fetch constructors are what a relaxed HTTP handler
 * receives and returns: it reads its `Request`, builds a `Response` (often
 * with `Headers`) and may stream a host stream as its body (another
 * response's `body`, `ReadableStream.from`) or a `new ReadableStream({ pull })`
 * whose callbacks are interpreted: they run on the invocation's retained
 * response-stream frame, unmetered (backlog #1144). `Blob`, `File` and `FormData` are the
 * bodies a `Request` reads (`request.formData()`) and a `Response` sends. The other rows are
 * the realm's authority-free intrinsics, as on the client, which has every one of them:
 * encoding, binary data (every typed array, `DataView`), cloning, URI, `RegExp`, `BigInt`,
 * `Reflect`, the weak collections and `WeakRef`, and the `AggregateError` and `DOMException`
 * classes. A function one of them calls (`Reflect.apply`) runs on the current invocation's
 * frame, as any host callback does. `RegExp`'s legacy statics (`RegExp.input`, `RegExp.$1`)
 * refuse on read in the evaluator: they hold the realm's last match.
 * Timers, `queueMicrotask` and `FinalizationRegistry` are
 * absent: their callbacks would run after the invocation frame drained,
 * outside any program lifetime (a later profile id that defines continuation
 * lifetimes may add them back). `Proxy` is absent only because no server project has needed
 * it: the in-place update guard sees a write to a proxy or its target read through the other
 * (`update-guard.ts`, `reachSeq`), so it is admitted when a project needs it.
 */
const SERVER_HOST_NAMES = [
  "AggregateError",
  "ArrayBuffer",
  "BigInt",
  "BigInt64Array",
  "BigUint64Array",
  "Blob",
  "DOMException",
  "DataView",
  "File",
  "Float32Array",
  "Float64Array",
  "FormData",
  "Headers",
  "Int16Array",
  "Int32Array",
  "Int8Array",
  "ReadableStream",
  "Reflect",
  "RegExp",
  "Request",
  "Response",
  "TextDecoder",
  "TextEncoder",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "WeakMap",
  "WeakRef",
  "WeakSet",
  "atob",
  "btoa",
  "decodeURI",
  "encodeURI",
  "structuredClone",
] as const;

/**
 * The row `import.meta.env` (an `ImportMetaEnv` expression) reads. No identifier spells it, so
 * no free name resolves to it, and the server `globalThis` record leaves it out.
 */
export const IMPORT_META_ENV_ROW = "import.meta.env";

const byName = (left: RelaxedAmbientRow, right: RelaxedAmbientRow): number =>
  left.name < right.name ? -1 : left.name > right.name ? 1 : 0;

function table(profileId: string, projection: RelaxedAmbientProjection): RelaxedAmbientTable {
  const rows =
    projection === "client"
      ? [
          ...rowsOf("stdlib", STDLIB_NAMES),
          ...rowsOf("host", CLIENT_HOST_NAMES),
          ...rowsOf("frozen-data", [IMPORT_META_ENV_ROW]),
        ]
      : [
          ...rowsOf("stdlib", STDLIB_NAMES),
          ...rowsOf("host", [...STANDARD_HOST_NAMES, ...SERVER_HOST_NAMES]),
          ...rowsOf("global-this", ["globalThis"]),
          ...rowsOf("frozen-data", ["process", IMPORT_META_ENV_ROW]),
        ];
  return freezeTable({ profileId, projection, rows: rows.sort(byName) });
}

function freezeTable(value: RelaxedAmbientTable): RelaxedAmbientTable {
  const names = value.rows.map((row) => row.name);
  if (names.some((name, index) => index > 0 && names[index - 1]! >= name)) {
    throw new Error(
      `Relaxed ambient table ${value.profileId}/${value.projection} is not sorted and duplicate-free`,
    );
  }
  return Object.freeze({
    profileId: value.profileId,
    projection: value.projection,
    rows: Object.freeze(value.rows.map((row) => Object.freeze({ ...row }))),
  });
}

/**
 * Whether `new <row>` is admitted. A host row constructs natively: a host
 * value that is not a constructor throws the realm's own catchable
 * `TypeError`, as native code would. Interpreter rows, frozen data and the
 * server's `globalThis` record refuse in qualification.
 */
export function isRelaxedAmbientConstructible(row: RelaxedAmbientRow): boolean {
  return row.source === "host";
}

/**
 * Whether `<row>(...)` is admitted. Host rows are live values called
 * natively; interpreter rows are constants, and frozen data and the server's
 * `globalThis` are records.
 */
export function isRelaxedAmbientCallable(row: RelaxedAmbientRow): boolean {
  return row.source === "host";
}

/** The current relaxed profile id and its per-projection tables; no other id has one. */
export const RELAXED_AMBIENT_TABLES: Readonly<
  Record<string, Readonly<Record<RelaxedAmbientProjection, RelaxedAmbientTable>>>
> = Object.freeze({
  [RELAXED_PROFILE_ID]: Object.freeze({
    client: table(RELAXED_PROFILE_ID, "client"),
    server: table(RELAXED_PROFILE_ID, "server"),
  }),
});

/** The exact table of one profile and projection, or `undefined` for an unknown profile. */
export function relaxedAmbientTable(
  profileId: string,
  projection: RelaxedAmbientProjection,
): RelaxedAmbientTable | undefined {
  return Object.hasOwn(RELAXED_AMBIENT_TABLES, profileId)
    ? RELAXED_AMBIENT_TABLES[profileId]![projection]
    : undefined;
}

const ROWS_BY_NAME = new WeakMap<RelaxedAmbientTable, ReadonlyMap<string, RelaxedAmbientRow>>();

/** The rows of `table` by name, built once per table. */
export function relaxedAmbientRowsByName(
  table: RelaxedAmbientTable,
): ReadonlyMap<string, RelaxedAmbientRow> {
  let rows = ROWS_BY_NAME.get(table);
  if (rows === undefined) {
    rows = new Map(table.rows.map((row) => [row.name, row]));
    ROWS_BY_NAME.set(table, rows);
  }
  return rows;
}

let relaxedAmbientNameSet: ReadonlySet<string> | undefined;

/**
 * Every name a row of the relaxed profile's client or server ambient table
 * spells: the JSX identifiers relaxed normalization admits
 * (`NormalizeProjectOptions.programAmbient`). Qualification then checks each
 * against the projection's own table.
 */
export function relaxedAmbientNames(): ReadonlySet<string> {
  const tables = RELAXED_AMBIENT_TABLES[RELAXED_PROFILE_ID]!;
  relaxedAmbientNameSet ??= new Set(
    [...tables.client.rows, ...tables.server.rows]
      .map((row) => row.name)
      .filter((name) => name !== IMPORT_META_ENV_ROW),
  );
  return relaxedAmbientNameSet;
}
