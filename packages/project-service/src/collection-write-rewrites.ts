/**
 * Collection writes of an `application_write` that Karst plans in their one reading instead of
 * refusing them, each a KST_APPLICATION_WRITE_REWRITTEN row (`{reason, message}`) of the write.
 * The request-level ones run before the write is lowered (`rewriteApplicationCollectionWritesV1`),
 * so every check after them reads the rewritten write:
 *
 * - `relationship-option`: a relationship field that sends `hasMany: false` or `on: "id"`, members
 *   only a join takes, loses them: a relationship links one record by its id either way. Any other
 *   `on` may name a join's back-link (`on: "ingredients"`), and `hasMany: true` has two readings
 *   (one linked record, or a many-to-many link collection); either keeps the field's refusal.
 * - `collection-name`: a new collection named in lowercase snake_case (`recipe_ingredients`) is
 *   named in camelCase (`recipeIngredients`), and so is every reference to it in the write, when
 *   each place the name stands is one that names a collection, the basis has no collection of
 *   either name, and the write holds the camelCase name nowhere.
 *
 * The planner adds the `enum-value-removed` row of a field add (`enumValueRemovedRewriteV1`,
 * `program-template-fill.ts`), and its `field-declared` row (`fieldDeclaredRewriteV1`).
 */
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  applicationWriteRewriteMessageV1,
  type ApplicationWriteRewriteRowV1,
} from "@karst/authoring-surface/application-write-rewrite";
import { COLLECTION_KEY_V1 } from "@karst/authoring-surface/generated-paths";
import { canonicalJson, type JsonValue } from "./atomic-store.js";
import { LIBRARY_BLUEPRINT_RECORDS } from "./blueprints.gen.js";

/**
 * Whether `sent`, a field add's entry, gives a field the members `declared`, its normalized
 * declaration, gives it: the same members and values, where `required: false`, `unique: false`
 * and `hasMany: false` read as absent, as do an empty `rename` and `remove`. A reference collection
 * is never equal.
 */
export function fieldDeclaredAsSentV1(declared: unknown, sent: unknown): boolean {
  if (!isObject(declared) || !isObject(sent)) return false;
  const normal = (row: Loose, own: boolean) =>
    canonicalJson(
      Object.fromEntries(
        Object.entries(row).filter(
          ([key, value]) =>
            !(own && key === "name") &&
            !(["required", "unique", "hasMany"].includes(key) && value === false) &&
            !(own && key === "rename" && isObject(value) && Object.keys(value).length === 0) &&
            !(own && key === "remove" && Array.isArray(value) && value.length === 0),
        ),
      ) as JsonValue,
    );
  return normal(declared, false) === normal(sent, true);
}

/**
 * The `field-declared` row of a field add whose fields `sent` give `declared`, fields collection
 * `collection` declares exactly as sent (`fieldDeclaredAsSentV1`): the add is already done for
 * them, so Applied leaves them out and the entry adds the rest.
 */
export function fieldDeclaredRewriteV1(
  sent: readonly Readonly<Record<string, unknown>>[],
  declared: ReadonlySet<string>,
  collection: string,
): ApplicationWriteRewriteRowV1 {
  const names = sent.flatMap((row) =>
    typeof row.name === "string" && declared.has(row.name) ? [row.name] : [],
  );
  const one = names.length === 1;
  return {
    reason: "field-declared",
    message: applicationWriteRewriteMessageV1({
      text: `collection ${collection} already declares ${listed(names)} as this entry gives ${one ? "it" : "them"}, so the field add leaves ${one ? "it" : "them"} out`,
      sent: sent as JsonValue,
      applied: sent.filter(
        (row) => typeof row.name !== "string" || !declared.has(row.name),
      ) as JsonValue,
    }),
  };
}

/**
 * The `enum-value-removed` row of field add field `sent`, whose `values` leave out `values` of
 * enum field `field` of `collection` unnamed: Applied names them in `remove`. Only the save counts
 * the stored records, so the row says what it does when one holds a value.
 */
export function enumValueRemovedRewriteV1(
  sent: Readonly<Record<string, unknown>>,
  values: readonly string[],
  field: string,
  collection: string,
): ApplicationWriteRewriteRowV1 {
  const quoted = values.map((value) => JSON.stringify(value)).join(", ");
  const remove = Array.isArray(sent.remove) ? (sent.remove as readonly string[]) : [];
  return {
    reason: "enum-value-removed",
    message: [
      applicationWriteRewriteMessageV1({
        text: "a declared enum value that `values`, `rename` and `remove` leave out is removed",
        sent: sent as JsonValue,
        applied: { ...sent, remove: [...remove, ...values] } as JsonValue,
      }),
      `The save removes ${quoted} from enum field ${JSON.stringify(field)} of ${collection} if no stored record holds ${values.length === 1 ? "it" : "any of them"}; otherwise it refuses and prints the rename and remove forms.`,
    ].join("\n"),
  };
}

type Json = unknown;
type Loose = Readonly<Record<string, Json>>;
const isObject = (value: Json): value is Loose =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A write with its request-level collection rewrites taken, and their rows in the order taken. */
export interface CollectionWriteRewritesV1 {
  readonly operations: readonly ApplicationOperationV1[];
  readonly rows: readonly ApplicationWriteRewriteRowV1[];
}

/** The blueprint params of kind `kind`, by blueprint name. */
const paramsOfKind = (blueprint: Json, kind: "fields" | "collection"): readonly string[] => {
  const record = LIBRARY_BLUEPRINT_RECORDS.find((row) => row.name === blueprint);
  return record === undefined
    ? []
    : Object.entries(record.params).flatMap(([name, param]) => (param.kind === kind ? [name] : []));
};

/** Each field list of entry `entry` at `at`, as `[path, rows]`: the places a `Field` row stands. */
function fieldLists(entry: Loose, at: string): readonly (readonly [string, readonly Json[]])[] {
  if (
    (entry.kind === "collection.create" || entry.kind === "collection.field.add") &&
    Array.isArray(entry.fields)
  )
    return [[`${at}.fields`, entry.fields]];
  if (entry.kind === "assembly.create" && isObject(entry.params)) {
    const params = entry.params;
    return paramsOfKind(entry.blueprint, "fields").flatMap((name) =>
      Array.isArray(params[name])
        ? [[`${at}.params.${name}`, params[name] as Json[]] as const]
        : [],
    );
  }
  return [];
}

/**
 * `row` without a relationship's join-only members (`hasMany: false`, `on: "id"`), or undefined
 * when it keeps them.
 */
function relationshipRewrite(
  row: Json,
): { readonly row: Loose; readonly message: string } | undefined {
  if (!isObject(row) || row.type !== "relationship" || row.hasMany === true) return undefined;
  if (Object.hasOwn(row, "on") && row.on !== "id") return undefined;
  const dropped = (["hasMany", "on"] as const).filter(
    (member) => Object.hasOwn(row, member) && (member === "on" || row.hasMany === false),
  );
  if (dropped.length === 0) return undefined;
  const { hasMany: _hasMany, on: _on, ...kept } = row;
  // A hasMany of another value stays, for the field's own check to refuse.
  const applied =
    Object.hasOwn(row, "hasMany") && !dropped.includes("hasMany")
      ? { ...kept, hasMany: row.hasMany! }
      : kept;
  const both = dropped.length === 2;
  const why = [
    ...(dropped.includes("hasMany") ? ["only a join takes `hasMany`"] : []),
    ...(dropped.includes("on") ? ["a relationship always links by id"] : []),
  ];
  return {
    row: applied,
    message:
      applicationWriteRewriteMessageV1({
        text: `${dropped.map((member) => (member === "on" ? '`on: "id"`' : "`hasMany: false`")).join(" and ")} left out of a relationship field: ${why.join(", and ")}`,
        sent: row as JsonValue,
        applied: applied as JsonValue,
        members: true,
      }) +
      (both ? '\nFor a list of the records that link here, declare a "join" field instead.' : ""),
  };
}

const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u;
/** `a`, `a and b`, `a, b and c`. */
const listed = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const camel = (name: string) =>
  name
    .split("_")
    .map((part, at) => (at === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");

/**
 * Every string and key of `value` with its path under `at`: a key as `<path>{key}`, so a key
 * never matches a known place.
 */
function* strings(value: Json, at: string): Generator<readonly [string, string]> {
  if (typeof value === "string") yield [at, value];
  else if (Array.isArray(value))
    for (const [index, row] of value.entries()) yield* strings(row, `${at}[${index}]`);
  else if (isObject(value))
    for (const [key, row] of Object.entries(value)) {
      yield [`${at}{key}`, key];
      yield* strings(row, `${at}.${key}`);
    }
}

/**
 * `operations` with the request-level collection rewrites taken (the module comment), and their
 * rows. `collections`, given on a project target, names the basis collections; without it no
 * collection is renamed. An entry the rules do not touch is the same object.
 */
export function rewriteApplicationCollectionWritesV1(
  operations: readonly ApplicationOperationV1[],
  collections?: () => ReadonlySet<string>,
): CollectionWriteRewritesV1 {
  const taken: ApplicationWriteRewriteRowV1[] = [];
  let entries = operations as readonly Json[];
  // A relationship's join-only members.
  entries = entries.map((entry, index) => {
    if (!isObject(entry)) return entry;
    let changed: Loose | undefined;
    for (const [path, rows] of fieldLists(entry, `operations[${index}]`)) {
      const next = rows.map((row) => {
        const rewritten = relationshipRewrite(row);
        if (rewritten === undefined) return row;
        taken.push({ reason: "relationship-option", message: rewritten.message });
        return rewritten.row;
      });
      if (next.every((row, position) => row === rows[position])) continue;
      const key = path.slice(path.lastIndexOf(".") + 1);
      const base = changed ?? entry;
      changed =
        base.kind === "assembly.create"
          ? { ...base, params: { ...(base.params as Loose), [key]: next } }
          : { ...base, [key]: next };
    }
    return changed ?? entry;
  });
  // A new collection's snake_case name: the places a collection name stands, and the new names.
  const places = new Set<string>();
  const created: { readonly index: number; readonly path: string; readonly name: string }[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!isObject(entry)) continue;
    const at = `operations[${index}]`;
    if (entry.kind === "collection.create" && typeof entry.name === "string") {
      places.add(`${at}.name`);
      created.push({ index, path: `${at}.name`, name: entry.name });
    }
    if (entry.kind === "collection.field.add") places.add(`${at}.collection`);
    if (entry.kind === "assembly.create" && isObject(entry.params)) {
      const creates = paramsOfKind(entry.blueprint, "fields").length > 0;
      for (const name of paramsOfKind(entry.blueprint, "collection")) {
        places.add(`${at}.params.${name}`);
        // A blueprint with a fields parameter creates the collection its `collection` names.
        if (creates && name === "collection" && typeof entry.params[name] === "string")
          created.push({ index, path: `${at}.params.${name}`, name: entry.params[name] });
      }
    }
    for (const [path, rows] of fieldLists(entry, at))
      for (const [position, row] of rows.entries())
        if (isObject(row) && (row.type === "relationship" || row.type === "join"))
          places.add(`${path}[${position}].collection`);
  }
  const snake = created.filter(
    (row) => SNAKE.test(row.name) && COLLECTION_KEY_V1.test(camel(row.name)),
  );
  if (snake.length === 0)
    return { operations: entries as readonly ApplicationOperationV1[], rows: taken };
  const all = [...strings(entries, "operations")];
  const names = collections?.();
  const renames = new Map<string, string>();
  for (const { name } of snake) {
    const to = camel(name);
    if (
      names === undefined ||
      names.has(name) ||
      names.has(to) ||
      created.filter((row) => row.name === name).length > 1 ||
      // Two snake names that read as one camelCase name keep their refusal.
      snake.some((row) => row.name !== name && camel(row.name) === to) ||
      all.some(([path, value]) => (value === name && !places.has(path)) || value === to)
    )
      continue;
    renames.set(name, to);
  }
  if (renames.size === 0)
    return { operations: entries as readonly ApplicationOperationV1[], rows: taken };
  const renamed = (value: Json): Json =>
    typeof value === "string"
      ? (renames.get(value) ?? value)
      : Array.isArray(value)
        ? value.map(renamed)
        : isObject(value)
          ? Object.fromEntries(Object.entries(value).map(([key, row]) => [key, renamed(row)]))
          : value;
  for (const [name, to] of renames) {
    const at = all.filter(([, value]) => value === name).map(([path]) => path);
    const others = at.filter((path) => path !== created.find((row) => row.name === name)!.path);
    taken.push({
      reason: "collection-name",
      message: [
        applicationWriteRewriteMessageV1({
          text: "a snake_case collection name read as its camelCase form",
          sent: name,
          applied: to,
        }),
        (others.length === 0
          ? ""
          : `${listed(others)} now ${others.length === 1 ? "names" : "name"} ${JSON.stringify(to)} too. `) +
          `Use ${JSON.stringify(to)} wherever later calls or source code name this collection.`,
      ].join("\n"),
    });
  }
  const touched = new Set(
    all.flatMap(([path, value]) =>
      renames.has(value) ? [Number(/^operations\[(\d+)\]/u.exec(path)![1])] : [],
    ),
  );
  return {
    operations: entries.map((entry, index) =>
      touched.has(index) ? renamed(entry) : entry,
    ) as readonly ApplicationOperationV1[],
    rows: taken,
  };
}
