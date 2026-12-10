import { snapshotJsonValue, type JsonValue } from "./json-value";
import type {
  CollectionAccess,
  CollectionRelation,
  EntityStatement,
  FieldSpec,
  FieldType,
} from "./ladder";

/**
 * Why one collection field descriptor refuses (`collectionFieldRefusalV1`):
 * - `invalid-name`: the field name is not an identifier (`^[A-Za-z_$][A-Za-z0-9_$]*$`);
 * - `reserved-name`: `id` or a name starting with `_`;
 * - `invalid-descriptor`: the descriptor is not a plain object, or has a member its kind does not admit;
 * - `invalid-type`: `type` is not a string naming a field kind;
 * - `invalid-member`: a member value of the wrong form (`required: "yes"`, an empty target, a
 *   number's `decimals` that is not a whole number from 0 to `NUMBER_DECIMALS_MAX_V1`), `multiple`
 *   that is not `true` or is not on an enum, or `unique` on a multiple enum;
 * - `relationship-name`: a relationship name ending in `Id`;
 * - `generated-field-collision`: a sibling is named like the relationship's generated `${name}Id`;
 * - `invalid-enum-values`: enum values that are not a non-empty, duplicate-free string list;
 * - `invalid-enum-colors`: enum `colors` that are not an object from listed values to tag palette hues;
 * - `invalid-default`: a default that does not fit the field's kind;
 * - `invalid-stamp`: a date field's `stampWhen` that is neither `"create"` nor one other enum,
 *   boolean or text field and one of its values, or that sits on a required or defaulted field;
 * - `missing-target`: a relationship or join target outside the given collection names.
 */
export type CollectionFieldRefusalReasonV1 =
  | "invalid-name"
  | "reserved-name"
  | "invalid-descriptor"
  | "invalid-type"
  | "invalid-member"
  | "relationship-name"
  | "generated-field-collision"
  | "invalid-enum-values"
  | "invalid-enum-colors"
  | "invalid-default"
  | "invalid-stamp"
  | "missing-target";

export interface CollectionFieldRefusalV1 {
  readonly reason: CollectionFieldRefusalReasonV1;
  /** The descriptor member at fault (`values`, `collection`, `default`, ...); absent when the field itself is. */
  readonly member?: string;
  readonly message: string;
  /** The name to give the field instead (`relationship-name`: `customer` for `customerId`), when one is free. */
  readonly expected?: string;
}

/** The key relationship `name` is stored under: `customer` is stored as `customerId`. */
export function relationshipStoredKeyV1(name: string): string {
  return `${name}Id`;
}

/**
 * The name to give a relationship named like a stored key (`customerId`): the name without its
 * Id (`customer`), or undefined when `name` does not end in Id or that name is empty, reserved,
 * ends in Id itself or is in `siblings`, the other field names.
 */
export function relationshipNameForStoredKeyV1(
  name: string,
  siblings: ReadonlySet<string>,
): string | undefined {
  if (!name.endsWith("Id")) return undefined;
  const bare = name.slice(0, -2);
  return bare === "" ||
    bare === "id" ||
    bare.startsWith("_") ||
    bare.endsWith("Id") ||
    siblings.has(bare)
    ? undefined
    : bare;
}

const FIELD_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const SCALAR_KINDS: ReadonlySet<string> = new Set([
  "text",
  "number",
  "boolean",
  "date",
  "blob",
  "json",
]);
const KIND_MEMBERS: Readonly<Record<string, readonly string[]>> = {
  join: ["type", "collection", "on", "hasMany"],
  relationship: ["type", "collection", "required", "unique"],
  enum: ["type", "values", "colors", "multiple", "required", "unique", "default"],
  date: ["type", "required", "unique", "default", "stampWhen"],
  number: ["type", "required", "unique", "default", "decimals"],
};
const SCALAR_MEMBERS = ["type", "required", "unique", "default"];
/** The most digits a number's `decimals` shows after the decimal point. */
export const NUMBER_DECIMALS_MAX_V1 = 10;
/**
 * The colors an enum value may declare: the catalog's tag palette hues (`TAG_HUES`,
 * `@karst/catalog/tag-palette`), in hand-out order. A copy, because the client decoder keeps only
 * neutral runtime dependencies; `collection-roster.test.ts` pins it equal to the palette.
 */
export const ENUM_COLOR_HUES = [
  "blue",
  "green",
  "amber",
  "purple",
  "teal",
  "orange",
  "pink",
  "red",
  "gray",
] as const;

export type EnumColorHue = (typeof ENUM_COLOR_HUES)[number];

const HUES: ReadonlySet<string> = new Set(ENUM_COLOR_HUES);

const isRecord = (value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The descriptor members a field kind admits, in the order a descriptor is written (`type` first);
 * an unknown kind has the scalar members.
 */
export function collectionFieldMembersV1(kind: string): readonly string[] {
  return Object.hasOwn(KIND_MEMBERS, kind) ? KIND_MEMBERS[kind]! : SCALAR_MEMBERS;
}

/**
 * The rules of one field of a `collection(name, fields)` descriptor object, as JSON: the field
 * name, its descriptor's closed members per kind, enum values, the default, the relationship
 * name and generated `${name}Id` column against `siblings` (the other authored field names), and,
 * when `targets` is given, that a relationship or join target is one of those collection names.
 * A date's `stampWhen` is `"create"` or names one of `siblings`; with `descriptors`, the other fields' descriptors by
 * name, its value must fit that field. The collection decoder, the collection roster and the
 * `collection-fields` template source share it. Returns the first refusal, or undefined.
 */
export function collectionFieldRefusalV1(
  name: string,
  descriptor: JsonValue,
  siblings: ReadonlySet<string>,
  targets?: ReadonlySet<string>,
  descriptors?: Readonly<Record<string, JsonValue>>,
): CollectionFieldRefusalV1 | undefined {
  const field = JSON.stringify(name);
  const refusal = (
    reason: CollectionFieldRefusalReasonV1,
    message: string,
    member?: string,
  ): CollectionFieldRefusalV1 => ({ reason, message, ...(member === undefined ? {} : { member }) });
  if (name === "id" || name.startsWith("_"))
    return refusal("reserved-name", `field ${field} is reserved`);
  if (!FIELD_NAME.test(name)) return refusal("invalid-name", `field ${field} is not an identifier`);
  if (!isRecord(descriptor))
    return refusal("invalid-descriptor", `field ${field} must be a plain object`);
  const kind = descriptor.type;
  if (typeof kind !== "string" || !(SCALAR_KINDS.has(kind) || Object.hasOwn(KIND_MEMBERS, kind))) {
    return refusal(
      "invalid-type",
      `field ${field} has unsupported type ${JSON.stringify(kind ?? null)}`,
      "type",
    );
  }
  if (Object.hasOwn(descriptor, "multiple") && (kind !== "enum" || descriptor.multiple !== true))
    return refusal(
      "invalid-member",
      kind === "enum"
        ? `field ${field}.multiple must be true, for a set of its values, or absent, for one value`
        : `field ${field}.multiple applies only to an enum field; remove "multiple"`,
      "multiple",
    );
  const multiple = descriptor.multiple === true;
  const allowed = collectionFieldMembersV1(kind);
  const unknown = Object.keys(descriptor).find((key) => !allowed.includes(key));
  if (unknown !== undefined)
    return refusal(
      "invalid-descriptor",
      `field ${field} has unsupported option ${JSON.stringify(unknown)}; remove ${JSON.stringify(unknown)}: ` +
        `a ${kind} field takes only name, ${allowed.slice(0, -1).join(", ")} and ${allowed.at(-1)!}`,
    );
  for (const flag of ["required", "unique", "hasMany"]) {
    if (Object.hasOwn(descriptor, flag) && typeof descriptor[flag] !== "boolean") {
      return refusal("invalid-member", `field ${field}.${flag} must be a boolean`, flag);
    }
  }
  if (multiple && descriptor.unique === true)
    return refusal(
      "invalid-member",
      `field ${field} is a multiple enum, which cannot be unique; remove "unique"`,
      "unique",
    );
  if (kind === "join" || kind === "relationship") {
    for (const member of kind === "join" ? ["collection", "on"] : ["collection"]) {
      const value = descriptor[member];
      if (typeof value !== "string" || value === "")
        return refusal(
          "invalid-member",
          `field ${field}.${member} must be a non-empty string`,
          member,
        );
    }
    if (kind === "relationship") {
      if (name.endsWith("Id")) {
        const bare = relationshipNameForStoredKeyV1(name, siblings);
        if (bare === undefined)
          return refusal("relationship-name", `relationship ${field} cannot end in Id`);
        // The stored key is what data, where and rows use; the name is the relation.
        const key = relationshipStoredKeyV1(bare);
        return {
          reason: "relationship-name",
          message:
            `relationship ${field} cannot end in Id; name it ${JSON.stringify(bare)}, ` +
            `and Karst stores it as ${key}: write data: { ${key}: id } and where: { ${key}: id }; ` +
            `sort and returned rows use ${key} too; ${JSON.stringify(bare)} loads the linked ` +
            `record in select and filters on its fields in where`,
          expected: bare,
        };
      }
      const stored = relationshipStoredKeyV1(name);
      if (siblings.has(stored)) {
        return refusal(
          "generated-field-collision",
          `relationship ${field} collides with generated ${JSON.stringify(stored)}`,
        );
      }
    }
    if (targets !== undefined && !targets.has(descriptor.collection as string)) {
      return refusal(
        "missing-target",
        `field ${field} targets unknown collection ${JSON.stringify(descriptor.collection)}`,
        "collection",
      );
    }
    return undefined;
  }
  let values: readonly string[] = [];
  if (kind === "enum") {
    const listed = descriptor.values;
    if (
      !Array.isArray(listed) ||
      listed.length === 0 ||
      listed.some((value) => typeof value !== "string")
    ) {
      return refusal(
        "invalid-enum-values",
        `field ${field}.values must be a non-empty string array`,
        "values",
      );
    }
    values = listed as readonly string[];
    if (new Set(values).size !== values.length) {
      const repeated = [...new Set(values.filter((value, at) => values.indexOf(value) !== at))];
      return refusal(
        "invalid-enum-values",
        `field ${field}.values lists ${repeated.map((value) => JSON.stringify(value)).join(", ")} more than once; ` +
          "list each value once. To merge a value into one the field already lists, remove the old value; if records hold it, the save asks the person what to do with them",
        "values",
      );
    }
    if (Object.hasOwn(descriptor, "colors")) {
      const colors = descriptor.colors!;
      if (!isRecord(colors))
        return refusal(
          "invalid-enum-colors",
          `field ${field}.colors must be an object from values to colors`,
          "colors",
        );
      for (const [value, hue] of Object.entries(colors)) {
        if (!values.includes(value)) {
          return refusal(
            "invalid-enum-colors",
            `field ${field}.colors names ${JSON.stringify(value)}, which is not one of its values`,
            "colors",
          );
        }
        if (typeof hue !== "string" || !HUES.has(hue)) {
          return refusal(
            "invalid-enum-colors",
            `field ${field}.colors.${value} must be one of the colors ${ENUM_COLOR_HUES.join(", ")}`,
            "colors",
          );
        }
      }
    }
  }
  if (
    Object.hasOwn(descriptor, "decimals") &&
    !(
      Number.isInteger(descriptor.decimals) &&
      (descriptor.decimals as number) >= 0 &&
      (descriptor.decimals as number) <= NUMBER_DECIMALS_MAX_V1
    )
  )
    return refusal(
      "invalid-member",
      `field ${field}.decimals must be a whole number from 0 to ${NUMBER_DECIMALS_MAX_V1}, the digits shown after the decimal point, such as decimals: 2 to show 5.2 as 5.20`,
      "decimals",
    );
  if (Object.hasOwn(descriptor, "stampWhen")) {
    const refused = stampRefusal(name, descriptor, siblings, descriptors);
    if (refused !== undefined) return refusal("invalid-stamp", refused, "stampWhen");
  }
  if (!Object.hasOwn(descriptor, "default")) return undefined;
  const value = descriptor.default!;
  const fits =
    kind === "json"
      ? snapshotJsonValue(value).ok && !(descriptor.required === true && value === null)
      : kind === "number" || kind === "date"
        ? typeof value === "number" && Number.isFinite(value)
        : kind === "boolean"
          ? typeof value === "boolean"
          : kind === "text"
            ? typeof value === "string"
            : kind === "enum" && multiple
              ? Array.isArray(value) &&
                value.length > 0 &&
                new Set(value).size === value.length &&
                value.every((item) => typeof item === "string" && values.includes(item))
              : kind === "enum"
                ? typeof value === "string" && values.includes(value)
                : false;
  const form = multiple ? "multiple" : kind;
  return fits
    ? undefined
    : refusal(
        "invalid-default",
        `field ${field}.default does not fit ${multiple ? "a multiple enum" : kind}: ${DEFAULT_FORMS[form as keyof typeof DEFAULT_FORMS] ?? `a ${kind} field takes no default`}` +
          (kind === "enum" ? values.map((value) => JSON.stringify(value)).join(", ") : ""),
        "default",
      );
}

/** The default each kind takes, as a refusal of one that does not fit states it; an enum's values follow. */
const DEFAULT_FORMS = {
  json: "a json default is a JSON value, not null on a required field",
  number: "a number default is a finite number",
  date:
    "a date default is a fixed time in epoch milliseconds, such as 1767225600000; there is no current-time default. " +
    "To set the date to now automatically, replace default with stampWhen and remove required: " +
    'stampWhen: "create" sets it to now when the record is created, and no update changes it; ' +
    'stampWhen: { status: "resolved" }, naming another field and a value, sets it to now when a write sets status ' +
    'to "resolved", and an update setting another value empties it',
  boolean: "a boolean default is true or false",
  text: "a text default is a string",
  enum: "an enum default is one of its values: ",
  multiple: "a multiple enum default is a non-empty array of its values, each once; its values: ",
} as const;

/**
 * Why a date's `stampWhen` refuses, as the message: it is neither `"create"` nor one entry naming
 * another field of `siblings` and a value, the date is required or defaulted, or, with
 * `descriptors`, the named field is no enum, boolean or text field or the value does not fit it.
 */
function stampRefusal(
  name: string,
  descriptor: { readonly [key: string]: JsonValue },
  siblings: ReadonlySet<string>,
  descriptors: Readonly<Record<string, JsonValue>> | undefined,
): string | undefined {
  const field = JSON.stringify(name);
  const stamp = descriptor.stampWhen;
  if (stamp === "create")
    return descriptor.required === true || Object.hasOwn(descriptor, "default")
      ? `field ${field} has stampWhen "create", which sets it on create: remove its required and default`
      : undefined;
  const entries = isRecord(stamp) ? Object.entries(stamp) : [];
  if (entries.length !== 1 || entries[0]![0] === name || !siblings.has(entries[0]![0]))
    return `field ${field}.stampWhen must be "create" or name one other field of this collection and its value, as { status: "Resolved" }`;
  const [watched, reached] = entries[0]!;
  if (descriptor.required === true || Object.hasOwn(descriptor, "default"))
    return `field ${field} has stampWhen, which empties it while ${JSON.stringify(watched)} holds another value, so it takes no required and no default`;
  const other = descriptors?.[watched];
  if (other === undefined) return undefined;
  const kind = isRecord(other) ? other.type : undefined;
  if (kind === "enum" && isRecord(other) && other.multiple === true)
    return `field ${field}.stampWhen names ${JSON.stringify(watched)}, a multiple enum, which holds several values; name a single enum, boolean or text field`;
  if (kind === "enum") {
    const values = isRecord(other) && Array.isArray(other.values) ? other.values : [];
    return values.includes(reached)
      ? undefined
      : `field ${field}.stampWhen.${watched} must be one of ${JSON.stringify(values)}`;
  }
  if (kind === "boolean")
    return typeof reached === "boolean"
      ? undefined
      : `field ${field}.stampWhen.${watched} must be true or false`;
  if (kind === "text")
    return typeof reached === "string"
      ? undefined
      : `field ${field}.stampWhen.${watched} must be a string`;
  return `field ${field}.stampWhen names ${JSON.stringify(watched)}, a ${typeof kind === "string" ? kind : "non-scalar"} field; name an enum, boolean or text field`;
}

/**
 * A multiple enum's set in canonical form: each member once, in `values` order. Members `values`
 * does not list are dropped; a caller checks them first.
 */
export function enumSetCanonicalV1(
  members: readonly string[],
  values: readonly string[],
): readonly string[] {
  return values.filter((value) => members.includes(value));
}

/**
 * The color of every value of an enum field, in `values` order: its declared color, else a palette hue by position.
 * The nth value without a declared color takes the nth hue the field does not declare; past the
 * last such hue, the hues repeat from the first. `declared` holds checked `colors`
 * (`collectionFieldRefusalV1`).
 */
export function enumValueColorsV1(
  values: readonly string[],
  declared: Readonly<Record<string, string>> = {},
): readonly { readonly value: string; readonly color: EnumColorHue }[] {
  const taken = new Set(Object.values(declared));
  const free = ENUM_COLOR_HUES.filter((hue) => !taken.has(hue));
  const hues = free.length === 0 ? ENUM_COLOR_HUES : free;
  let position = 0;
  return Object.freeze(
    values.map((value) =>
      Object.freeze({
        value,
        color: Object.hasOwn(declared, value)
          ? (declared[value] as EnumColorHue)
          : hues[position++ % hues.length]!,
      }),
    ),
  );
}

/**
 * Why a collection's declared `title` refuses (`collectionTitleRefusalV1`):
 * - `unknown-title-field`: the title names no authored field (a stored `<name>Id` key is not one);
 * - `non-scalar-title`: the title names a relationship, join, json or blob field.
 */
export type CollectionTitleRefusalReasonV1 = "unknown-title-field" | "non-scalar-title";

export type CollectionResolutionReason =
  | "duplicate-collection"
  | "missing-target"
  | "invalid-join-source"
  | "invalid-back-reference"
  | "nonunique-reverse-one"
  | "generated-field-collision"
  | CollectionTitleRefusalReasonV1;

/**
 * The title rule of one collection statement: a title names an authored field of a scalar kind
 * (text, number, boolean, date, enum). Returns the refusal reason, or undefined (also without a
 * title). The collection decoder and the roster share it.
 */
export function collectionTitleRefusalV1(
  statement: EntityStatement,
): CollectionTitleRefusalReasonV1 | undefined {
  const title = statement.title;
  if (title === undefined) return undefined;
  if (statement.relations !== undefined && Object.hasOwn(statement.relations, title))
    return "non-scalar-title";
  const field = Object.hasOwn(statement.fields, title) ? statement.fields[title] : undefined;
  if (field === undefined || field.type.kind === "reference") return "unknown-title-field";
  return field.type.kind === "json" || field.type.kind === "blob" || field.type.kind === "enum-set"
    ? "non-scalar-title"
    : undefined;
}

/**
 * Why a collection's declared `access` refuses (KST_COLLECTION_ACCESS_INVALID, `collectionAccessRefusalV1`). Each names
 * the rule's location and never its content:
 * - `non-literal`: `access` is not JSON literal data, or not an object;
 * - `unknown-key`: a key, form or member shape the grammar does not admit;
 * - `unknown-field`: `field`, `ownerField` or a `fields` key names no stored field, or a rule names
 *   a field or relationship called `and` or `or`, which a logical `where` reads as a boolean;
 * - `unknown-path`: a path segment names no relationship, join or terminal field;
 * - `path-too-deep`: a path crosses more than `ACCESS_PATH_HOP_LIMIT` relationships and joins;
 * - `path-revisits-collection`: a path reaches a collection twice, the rule's own included;
 * - `path-not-text`: a path ends on anything but a text field;
 * - `field-not-text`: `$userId` is compared to a field that is not text;
 * - `literal-type-mismatch`: a literal does not fit its field's type;
 * - `empty-role-list`: `{ role: [] }`;
 * - `unknown-role`: a role outside `auth.roles` that is not `author` or `admin`;
 * - `unknown-variable`: a `$` value other than `$userId`;
 * - `owner-field-invalid`: `ownerField` is not an optional text field with no default, or `"owner"` has none;
 * - `field-rule-depends-on-row`: a field rule reads the row (`"owner"`, `field`, `path`).
 */
export type CollectionAccessRefusalReasonV1 =
  | "non-literal"
  | "unknown-key"
  | "unknown-field"
  | "unknown-path"
  | "path-too-deep"
  | "path-revisits-collection"
  | "path-not-text"
  | "field-not-text"
  | "literal-type-mismatch"
  | "empty-role-list"
  | "unknown-role"
  | "unknown-variable"
  | "owner-field-invalid"
  | "field-rule-depends-on-row";

export interface CollectionAccessRefusalV1 {
  readonly reason: CollectionAccessRefusalReasonV1;
  /** Where in `access`, dotted (`read.any.1.path`); absent when `access` itself is at fault. */
  readonly path?: string;
}

const ACCESS_REPAIRS: Readonly<Record<CollectionAccessRefusalReasonV1, string>> = {
  "non-literal": "access must be a plain object of literal data",
  "unknown-key": "use a key and rule form that access admits",
  "unknown-field":
    "name a stored field of this collection; a rule can't name a field or relationship called and or or, which a where reads as a boolean",
  "unknown-path": "name declared relationships and joins, ending on a field",
  "path-too-deep": "a path crosses at most 3 relationships and joins",
  "path-revisits-collection": "a path reaches each collection once",
  "path-not-text": "end the path on a text field",
  "field-not-text": "compare $userId to a text field",
  "literal-type-mismatch": "use a literal of the field's type",
  "empty-role-list": "name at least one role",
  "unknown-role": "name author, admin or a role listed in auth.roles",
  "unknown-variable": "the only variable is $userId, and a literal cannot start with $",
  "owner-field-invalid":
    "ownerField must name an optional text field with no default, which owner requires",
  "field-rule-depends-on-row": "a field rule looks at the caller only: role, authenticated or none",
};

function collectionAccessMessage(collection: string, refusal: CollectionAccessRefusalV1): string {
  const at = refusal.path === undefined ? "access" : `access.${refusal.path}`;
  return `collection ${JSON.stringify(collection)}: ${refusal.reason} at ${at}: ${ACCESS_REPAIRS[refusal.reason]}`;
}

const ACCESS_PATH_HOP_LIMIT = 3;
const ACCESS_RULE_KEYS = ["read", "create", "update", "remove", "write"];
const ACCESS_FIELD_RULE_KEYS = ["create", "update", "write"];
const ACCESS_KEYS = [...ACCESS_RULE_KEYS, "ownerField", "fields"];
const ACCESS_FORMS: Readonly<Record<string, readonly string[]>> = {
  role: ["role"],
  field: ["field", "equals"],
  path: ["path", "contains"],
  any: ["any"],
  all: ["all"],
};
const ACCESS_USER_ID = "$userId";
/** A logical `where` reads these keys as booleans, so a rule that names one can't be expressed. */
const WHERE_BOOLEAN_KEYS: readonly unknown[] = ["and", "or"];
const UUID_LITERAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const ownMember = <T>(record: Readonly<Record<string, T>> | undefined, key: string) =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** A literal the engine would refuse would fail every read of the collection, so it refuses here. */
function accessLiteralFits(field: FieldSpec, value: JsonValue): boolean {
  if (value === null) return field.optional === true;
  switch (field.type.kind) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "date": {
      if (typeof value !== "number") return false;
      const year = new Date(value).getUTCFullYear();
      return year >= 100 && year <= 9999;
    }
    case "enum":
      return typeof value === "string" && field.type.values.includes(value);
    case "reference":
      return typeof value === "string" && UUID_LITERAL.test(value);
    case "json":
      return true;
    // No literal is a blob or a set of values.
    case "blob":
    case "enum-set":
      return false;
  }
}

/**
 * The access rule of one collection statement, as JSON: the keys and forms, the fields and the literals.
 * A path needs the other collections, so without `roster` only its depth and its first segment are checked;
 * `validateCollectionRoster` passes the complete roster. Returns the first refusal, or undefined (also
 * without `access`). The collection decoder and the roster share it.
 */
export function collectionAccessRefusalV1(
  statement: EntityStatement,
  roster?: ReadonlyMap<string, EntityStatement>,
): CollectionAccessRefusalV1 | undefined {
  // Hand-built statements reach the roster, so the declared type is not yet established here.
  const access = statement.access as unknown as JsonValue | undefined;
  if (access === undefined) return undefined;
  if (!isRecord(access)) return { reason: "non-literal" };
  const refuse = (
    reason: CollectionAccessRefusalReasonV1,
    path: string,
  ): CollectionAccessRefusalV1 => ({ reason, path });

  const variableRefusal = (value: JsonValue, at: string) =>
    typeof value === "string" && value.startsWith("$") && value !== ACCESS_USER_ID
      ? refuse("unknown-variable", at)
      : undefined;

  const fieldForm = (rule: { readonly [key: string]: JsonValue }, at: string) => {
    const name = rule.field;
    if (WHERE_BOOLEAN_KEYS.includes(name)) return refuse("unknown-field", `${at}.field`);
    const field =
      name === "id"
        ? ({ type: { kind: "reference", entity: statement.name } } satisfies FieldSpec)
        : typeof name === "string"
          ? ownMember(statement.fields, name)
          : undefined;
    if (field === undefined) return refuse("unknown-field", `${at}.field`);
    const value = rule.equals!;
    const variable = variableRefusal(value, `${at}.equals`);
    if (variable !== undefined) return variable;
    if (value === ACCESS_USER_ID)
      return field.type.kind === "string" ? undefined : refuse("field-not-text", `${at}.field`);
    return accessLiteralFits(field, value)
      ? undefined
      : refuse("literal-type-mismatch", `${at}.equals`);
  };

  const pathForm = (rule: { readonly [key: string]: JsonValue }, at: string) => {
    const where = `${at}.path`;
    const path = rule.path;
    if (typeof path !== "string") return refuse("unknown-path", where);
    const segments = path.split(".");
    if (segments.includes("")) return refuse("unknown-path", where);
    if (segments.some((segment) => WHERE_BOOLEAN_KEYS.includes(segment)))
      return refuse("unknown-field", where);
    const hops = segments.slice(0, -1);
    if (hops.length > ACCESS_PATH_HOP_LIMIT) return refuse("path-too-deep", where);
    let current: EntityStatement | undefined = statement;
    const visited = new Set([statement.name]);
    for (const hop of hops) {
      if (current === undefined) break;
      const relation: CollectionRelation | undefined = ownMember(current.relations, hop);
      if (relation === undefined) return refuse("unknown-path", where);
      if (visited.has(relation.target)) return refuse("path-revisits-collection", where);
      visited.add(relation.target);
      current = roster?.get(relation.target);
    }
    if (current !== undefined) {
      const last = segments.at(-1)!;
      const field = ownMember(current.fields, last);
      if (field === undefined && ownMember(current.relations, last) === undefined && last !== "id")
        return refuse("unknown-path", where);
      if (field?.type.kind !== "string") return refuse("path-not-text", where);
    }
    const value = rule.contains!;
    const variable = variableRefusal(value, `${at}.contains`);
    if (variable !== undefined) return variable;
    return typeof value === "string"
      ? undefined
      : refuse("literal-type-mismatch", `${at}.contains`);
  };

  const ruleRefusal = (
    rule: JsonValue,
    at: string,
    onField: boolean,
  ): CollectionAccessRefusalV1 | undefined => {
    if (typeof rule === "string") {
      if (rule === "authenticated" || rule === "none" || (rule === "public" && !onField))
        return undefined;
      if (rule !== "owner") return refuse("unknown-key", at);
      if (onField) return refuse("field-rule-depends-on-row", at);
      return Object.hasOwn(access, "ownerField") ? undefined : refuse("owner-field-invalid", at);
    }
    if (!isRecord(rule)) return refuse("unknown-key", at);
    const keys = Object.keys(rule);
    const form = keys.find((key) => Object.hasOwn(ACCESS_FORMS, key));
    if (form === undefined)
      return refuse("unknown-key", keys.length === 0 ? at : `${at}.${keys[0]!}`);
    if (onField && (form === "field" || form === "path"))
      return refuse("field-rule-depends-on-row", at);
    const members = ACCESS_FORMS[form]!;
    const stray = keys.find((key) => !members.includes(key));
    if (stray !== undefined) return refuse("unknown-key", `${at}.${stray}`);
    const missing = members.find((member) => !Object.hasOwn(rule, member));
    if (missing !== undefined) return refuse("unknown-key", `${at}.${missing}`);
    if (form === "field") return fieldForm(rule, at);
    if (form === "path") return pathForm(rule, at);
    const value = rule[form]!;
    if (form === "role") {
      const roles = Array.isArray(value) ? value : [value];
      if (roles.length === 0) return refuse("empty-role-list", `${at}.role`);
      return roles.every((role) => typeof role === "string" && role !== "")
        ? undefined
        : refuse("unknown-key", `${at}.role`);
    }
    // An empty `all` would pass everyone, silently.
    if (!Array.isArray(value) || value.length === 0) return refuse("unknown-key", `${at}.${form}`);
    for (const [index, member] of (value as readonly JsonValue[]).entries()) {
      const refused = ruleRefusal(member, `${at}.${form}.${index}`, onField);
      if (refused !== undefined) return refused;
    }
    return undefined;
  };

  for (const [key, value] of Object.entries(access)) {
    if (!ACCESS_KEYS.includes(key)) return refuse("unknown-key", key);
    if (!ACCESS_RULE_KEYS.includes(key)) continue;
    const refused = ruleRefusal(value, key, false);
    if (refused !== undefined) return refused;
  }
  if (Object.hasOwn(access, "ownerField")) {
    const name = access.ownerField!;
    if (typeof name !== "string") return refuse("owner-field-invalid", "ownerField");
    if (WHERE_BOOLEAN_KEYS.includes(name)) return refuse("unknown-field", "ownerField");
    const field = ownMember(statement.fields, name);
    if (field === undefined && ownMember(statement.relations, name) === undefined)
      return refuse("unknown-field", "ownerField");
    // A default would plant a signed-out create's row under whoever the default names.
    if (field?.type.kind !== "string" || field.optional !== true || field.default !== undefined)
      return refuse("owner-field-invalid", "ownerField");
  }
  if (Object.hasOwn(access, "fields")) {
    const fields = access.fields!;
    if (!isRecord(fields)) return refuse("unknown-key", "fields");
    for (const [name, rules] of Object.entries(fields)) {
      const at = `fields.${name}`;
      if (ownMember(statement.fields, name) === undefined) return refuse("unknown-field", at);
      if (!isRecord(rules)) return refuse("unknown-key", at);
      for (const [key, rule] of Object.entries(rules)) {
        if (!ACCESS_FIELD_RULE_KEYS.includes(key)) return refuse("unknown-key", `${at}.${key}`);
        const refused = ruleRefusal(rule, `${at}.${key}`, true);
        if (refused !== undefined) return refused;
      }
    }
  }
  return undefined;
}

/** The platform roles, which a rule may always name and `auth.roles` may never list. */
export const PLATFORM_ROLE_NAMES_V1: readonly string[] = Object.freeze(["author", "admin"]);

/** One `{ role }` member of an admitted rule, located as a refusal locates it. */
export interface CollectionAccessRoleV1 {
  readonly role: string;
  readonly path: string;
}

/** Every role an admitted statement's `access` names, in declaration order. */
export function collectionAccessRolesV1(
  statement: EntityStatement,
): readonly CollectionAccessRoleV1[] {
  const found: CollectionAccessRoleV1[] = [];
  const visit = (rule: JsonValue, at: string): void => {
    if (!isRecord(rule)) return;
    if (Object.hasOwn(rule, "role")) {
      const named = rule.role!;
      const array = Array.isArray(named);
      for (const [index, role] of (array ? (named as readonly JsonValue[]) : [named]).entries())
        found.push({ role: role as string, path: array ? `${at}.role.${index}` : `${at}.role` });
    }
    for (const form of ["any", "all"]) {
      if (!Object.hasOwn(rule, form)) continue;
      for (const [index, member] of (rule[form] as readonly JsonValue[]).entries())
        visit(member, `${at}.${form}.${index}`);
    }
  };
  const access = (statement.access ?? {}) as unknown as { readonly [key: string]: JsonValue };
  for (const key of ACCESS_RULE_KEYS) if (Object.hasOwn(access, key)) visit(access[key]!, key);
  const fields = (access.fields ?? {}) as { readonly [key: string]: JsonValue };
  for (const [name, rules] of Object.entries(fields)) {
    for (const [key, rule] of Object.entries(rules as { readonly [key: string]: JsonValue }))
      visit(rule, `fields.${name}.${key}`);
  }
  return found;
}

/**
 * Whether an admitted statement names a role the project's `auth.roles` does not list. Separate from
 * {@link collectionAccessRefusalV1} because the list is startup-bound and project-level: a decoder
 * or a roster has no project, and the list must not move an artifact.
 */
export function collectionAccessUnlistedRolesV1(
  statement: EntityStatement,
  declaredRoles: readonly string[],
): readonly CollectionAccessRoleV1[] {
  return collectionAccessRolesV1(statement).filter(
    ({ role }) => !PLATFORM_ROLE_NAMES_V1.includes(role) && !declaredRoles.includes(role),
  );
}

/** Why `collectionStatementFromDescriptorsV1` refuses, with the coded diagnostic and repair its caller raises. */
export type CollectionStatementRefusalV1 =
  | {
      readonly code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE";
      readonly message: string;
      readonly repair: {
        readonly id: "restructure-for-statement-lane";
        readonly params: { readonly reason: "entity-field-not-representable" };
      };
    }
  | {
      readonly code: "KST_COLLECTION_DECLARATIONS_INVALID";
      readonly message: string;
      readonly repair: {
        readonly id: "fix-collection-decl";
        readonly params: {
          readonly reason:
            | "generated-field-collision"
            | "invalid-enum-colors"
            | "invalid-stamp"
            | "non-literal-title"
            | CollectionTitleRefusalReasonV1;
          readonly collection: string;
          readonly field?: string;
          readonly target?: string;
        };
      };
    }
  | {
      readonly code: "KST_COLLECTION_ACCESS_INVALID";
      readonly message: string;
      readonly repair: {
        readonly id: "fix-collection-access";
        readonly params: {
          readonly reason: CollectionAccessRefusalReasonV1;
          readonly collection: string;
          readonly path?: string;
        };
      };
    };

export type CollectionStatementDecodeV1 =
  | { readonly ok: true; readonly statement: EntityStatement }
  | { readonly ok: false; readonly refusal: CollectionStatementRefusalV1 };

/** The JSON nesting a descriptor member's value may reach, the literal grammar's limit. */
const JSON_DEPTH_LIMIT = 64;

function notRepresentable(reason: string): CollectionStatementDecodeV1 {
  return {
    ok: false,
    refusal: {
      code: "KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE",
      message: `collection declaration: ${reason}`,
      repair: {
        id: "restructure-for-statement-lane",
        params: { reason: "entity-field-not-representable" },
      },
    },
  };
}

function invalidDeclaration(
  reason: Extract<
    CollectionStatementRefusalV1,
    { code: "KST_COLLECTION_DECLARATIONS_INVALID" }
  >["repair"]["params"]["reason"],
  collection: string,
  message: string,
  field?: string,
): CollectionStatementDecodeV1 {
  return {
    ok: false,
    refusal: {
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      message: `collection ${JSON.stringify(collection)}: ${message}`,
      repair: {
        id: "fix-collection-decl",
        params: { reason, collection, ...(field === undefined ? {} : { field }) },
      },
    },
  };
}

function invalidAccess(
  collection: string,
  refusal: CollectionAccessRefusalV1,
): CollectionStatementDecodeV1 {
  return {
    ok: false,
    refusal: {
      code: "KST_COLLECTION_ACCESS_INVALID",
      message: collectionAccessMessage(collection, refusal),
      repair: { id: "fix-collection-access", params: { ...refusal, collection } },
    },
  };
}

/**
 * The own members of a plain object, in enumeration order. Undefined for anything else, which
 * includes an object with an accessor, a symbol key or a non-enumerable member. Reads no accessor.
 */
function plainMembers(value: unknown): readonly (readonly [string, unknown])[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const members: (readonly [string, unknown])[] = [];
  for (const key of Reflect.ownKeys(value)) {
    const member = Reflect.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !member?.enumerable || !Object.hasOwn(member, "value"))
      return undefined;
    members.push([key, member.value as unknown]);
  }
  return members;
}

function canonicalJsonArray(value: readonly unknown[], ancestors: Set<object>) {
  // A dense array's own keys are its indices and `length`.
  if (
    Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return undefined;
  const items: JsonValue[] = [];
  for (let index = 0; index < value.length; index++) {
    const member = Reflect.getOwnPropertyDescriptor(value, String(index));
    if (!member?.enumerable || !Object.hasOwn(member, "value")) return undefined;
    const item = canonicalJson(member.value as unknown, ancestors);
    if (item === undefined) return undefined;
    items.push(item);
  }
  return items;
}

function canonicalJsonObject(value: object, ancestors: Set<object>) {
  const members = plainMembers(value);
  if (members === undefined) return undefined;
  const entries: (readonly [string, JsonValue])[] = [];
  for (const [key, member] of members) {
    const item = canonicalJson(member, ancestors);
    if (item === undefined) return undefined;
    entries.push([key, item]);
  }
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * A descriptor member's value as owned JSON with sorted object keys, or undefined when it is not
 * JSON (a function, a host or class object, a hole, an accessor, a cycle, `undefined`). Any number
 * passes: the field rules refuse one that is not finite where they read it, and a JSON default
 * answers to `snapshotJsonValue`.
 */
function canonicalJson(value: unknown, ancestors: Set<object>): JsonValue | undefined {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (typeof value !== "object" || ancestors.has(value) || ancestors.size > JSON_DEPTH_LIMIT)
    return undefined;
  ancestors.add(value);
  const result = Array.isArray(value)
    ? canonicalJsonArray(value as readonly unknown[], ancestors)
    : canonicalJsonObject(value, ancestors);
  ancestors.delete(value);
  return result;
}

/**
 * Decode one `collection(name, descriptors, { title, access })` to its statement, without resolving
 * cross-collection targets. Normalization passes the literals it extracted; a runtime caller passes
 * what `collection()` returned. The same declaration decodes to the same statement either way:
 * - fields keep their authored order; object keys inside a member's value are sorted;
 * - a descriptor member holding `undefined` is absent; any other value that is not JSON refuses;
 * - `required: false`, `unique: false`, `hasMany: true` and an empty `colors` map state the default,
 *   so they decode like their omission.
 *
 * The statement owns its values; it shares nothing with `descriptors`.
 */
export function collectionStatementFromDescriptorsV1(
  name: string,
  descriptors: Readonly<Record<string, unknown>>,
  title: string | undefined,
  access?: unknown,
): CollectionStatementDecodeV1 {
  if (typeof name !== "string") return notRepresentable("collection name must be a string");
  if (name.length === 0) return notRepresentable("collection name must be non-empty");
  const authored = plainMembers(descriptors);
  if (authored === undefined)
    return notRepresentable(`collection ${JSON.stringify(name)} must be a plain object`);
  const fields: Record<string, FieldSpec> = {};
  const relations: Record<string, CollectionRelation> = {};
  const authoredNames: ReadonlySet<string> = new Set(authored.map(([fieldName]) => fieldName));
  // The other fields as JSON, for the rule a date's `stampWhen` checks against the field it names.
  const siblingDescriptors = Object.fromEntries(
    authored.map(([fieldName, value]) => [fieldName, canonicalJson(value, new Set()) ?? null]),
  );
  for (const [fieldName, value] of authored) {
    const members = plainMembers(value);
    const canonical: (readonly [string, JsonValue])[] = [];
    for (const [key, member] of members ?? []) {
      if (member === undefined) continue;
      const json = canonicalJson(member, new Set());
      if (json === undefined)
        return notRepresentable(`${name}.${fieldName}.${key} must be a JSON value`);
      canonical.push([key, json]);
    }
    const descriptor: { readonly [key: string]: JsonValue } = Object.fromEntries(canonical);
    const refused = collectionFieldRefusalV1(
      fieldName,
      members === undefined ? null : descriptor,
      authoredNames,
      undefined,
      siblingDescriptors,
    );
    if (refused?.reason === "generated-field-collision") {
      return {
        ok: false,
        refusal: {
          code: "KST_COLLECTION_DECLARATIONS_INVALID",
          message: refused.message,
          repair: {
            id: "fix-collection-decl",
            params: {
              reason: "generated-field-collision",
              collection: name,
              field: fieldName,
              target: relationshipStoredKeyV1(fieldName),
            },
          },
        },
      };
    }
    if (refused?.reason === "invalid-enum-colors" || refused?.reason === "invalid-stamp")
      return invalidDeclaration(refused.reason, name, refused.message, fieldName);
    if (refused !== undefined)
      return notRepresentable(`collection ${JSON.stringify(name)}: ${refused.message}`);
    const kind = descriptor.type as string;
    const required = descriptor.required === true;
    const unique = descriptor.unique === true;
    if (kind === "join") {
      const on = descriptor.on as string;
      relations[fieldName] = {
        kind: "join",
        target: descriptor.collection as string,
        on,
        sourceField: "id",
        targetField: relationshipStoredKeyV1(on),
        hasMany: descriptor.hasMany !== false,
      };
      continue;
    }
    if (kind === "relationship") {
      const target = descriptor.collection as string;
      const sourceField = relationshipStoredKeyV1(fieldName);
      fields[sourceField] = {
        type: { kind: "reference", entity: target },
        ...(required ? {} : { optional: true as const }),
        ...(unique ? { unique: true as const } : {}),
      };
      relations[fieldName] = {
        kind: "relationship",
        target,
        sourceField,
        targetField: "id",
        required,
        unique,
      };
      continue;
    }
    // The shared rules checked `colors`: listed values to palette hues, and `decimals`.
    const colors = descriptor.colors as Extract<FieldType, { kind: "enum" }>["colors"];
    const multiple = kind === "enum" && descriptor.multiple === true;
    const type: FieldType =
      kind === "enum"
        ? {
            kind: multiple ? "enum-set" : "enum",
            values: descriptor.values as string[],
            ...(colors === undefined || Object.keys(colors).length === 0 ? {} : { colors }),
          }
        : kind === "number" && descriptor.decimals !== undefined
          ? { kind: "number", decimals: descriptor.decimals as number }
          : {
              kind:
                kind === "text"
                  ? "string"
                  : (kind as "number" | "boolean" | "date" | "blob" | "json"),
            };
    const fallback = descriptor.default;
    // The shared rules checked `stampWhen`: "create", or one other field and one of its values.
    const stamp = descriptor.stampWhen as
      | Readonly<Record<string, string | boolean>>
      | "create"
      | undefined;
    const [watched, reached] =
      stamp === undefined || stamp === "create" ? [] : Object.entries(stamp)[0]!;
    fields[fieldName] = {
      type,
      ...(required ? {} : { optional: true as const }),
      ...(unique ? { unique: true as const } : {}),
      ...(stamp === "create"
        ? { stampWhen: "create" as const }
        : watched === undefined
          ? {}
          : { stampWhen: { field: watched, value: reached! } }),
      // The shared rules accepted the default, so a JSON default has its owned snapshot.
      ...(fallback === undefined
        ? {}
        : {
            default:
              kind === "json"
                ? (snapshotJsonValue(fallback) as { value: JsonValue }).value
                : multiple
                  ? enumSetCanonicalV1(fallback as readonly string[], descriptor.values as string[])
                  : fallback,
          }),
    };
  }
  if (title !== undefined && typeof title !== "string")
    return invalidDeclaration("non-literal-title", name, "title must be a string naming a field");
  let ownedAccess: JsonValue | undefined;
  if (access !== undefined) {
    const canonical = canonicalJson(access, new Set());
    const snapshot = canonical === undefined ? undefined : snapshotJsonValue(canonical);
    if (!snapshot?.ok) return invalidAccess(name, { reason: "non-literal" });
    ownedAccess = snapshot.value;
  }
  const statement: EntityStatement = {
    stmt: "entity",
    name,
    fields,
    relations,
    ...(title === undefined ? {} : { title }),
    // The access rule below decides whether this JSON holds the declared form.
    ...(ownedAccess === undefined ? {} : { access: ownedAccess as unknown as CollectionAccess }),
  };
  const refused = collectionTitleRefusalV1(statement);
  if (refused !== undefined) {
    // The fields a title can name, in declaration order, so the refusal says which to use.
    const scalar = Object.entries(statement.fields).flatMap(([field, spec]) =>
      spec.type.kind === "reference" ||
      spec.type.kind === "json" ||
      spec.type.kind === "blob" ||
      spec.type.kind === "enum-set"
        ? []
        : [JSON.stringify(field)],
    );
    const choices =
      scalar.length === 0
        ? ", and the collection declares none; add one to its fields"
        : `; use ${scalar.length === 1 ? "" : "one of "}${scalar.length < 2 ? scalar[0] : `${scalar.slice(0, -1).join(", ")} or ${scalar.at(-1)}`}`;
    return invalidDeclaration(
      refused,
      name,
      refused === "unknown-title-field"
        ? `title ${JSON.stringify(title)} names no declared field`
        : `title ${JSON.stringify(title)} must name a text, number, boolean, date or enum field${choices}`,
      title,
    );
  }
  const accessRefused = collectionAccessRefusalV1(statement);
  if (accessRefused !== undefined) return invalidAccess(name, accessRefused);
  return { ok: true, statement };
}

/** A relation as the collection statement (`EntityStatement`) and the shape facts (`CollectionView`) both carry it. */
export interface RelationshipOptionsRelationV1 {
  readonly kind: string;
  readonly target: string;
  readonly sourceField: string;
}

/**
 * What `relationshipOptions({ collection, field })` (`karst/db`) reads, statically. `relations` are
 * the relations of the collection the call names, or undefined when `collection` is not a literal
 * naming one collection; `field` is the literal field, or undefined when it is not a literal.
 *
 * - a literal pair reads the target of the stored relationship whose key is `field`;
 * - a literal collection with any other `field` reads the target of each of its stored relationships;
 * - otherwise every collection (`"every"`).
 *
 * A stored relationship (`kind: "relationship"`, key `${name}Id`) is the runtime's `one` relation
 * over a `reference` field; joins have no stored key. A literal pair naming none reads nothing: the
 * runtime refuses it (KST_COLLECTION_OPERATION_INVALID). A target's title does not matter: its `find` reads the target
 * either way. Effects analysis, server-operation admission and the application projection share
 * this rule; the decoder adds the tables of each target's read rule, which name no collection this
 * call does. Returns sorted, distinct collection names.
 */
export function relationshipOptionsReadsV1(
  relations: Readonly<Record<string, RelationshipOptionsRelationV1>> | undefined,
  field: string | undefined,
): readonly string[] | "every" {
  if (relations === undefined) return "every";
  const targets = Object.values(relations)
    .filter(
      (relation) =>
        relation.kind === "relationship" && (field === undefined || relation.sourceField === field),
    )
    .map((relation) => relation.target);
  return [...new Set(targets)].sort();
}

/** One coded user refusal for collection graph errors before physical projection. */
export class CollectionRosterError extends Error {
  readonly code = "KST_COLLECTION_DECLARATIONS_INVALID";
  readonly fault = "user";
  readonly candidateDisposition = "permanent";
  readonly repair: Readonly<{
    readonly id: "fix-collection-decl";
    readonly params: Readonly<{
      readonly reason: CollectionResolutionReason;
      readonly collection: string;
      readonly field?: string;
      readonly target?: string;
    }>;
  }>;

  constructor(
    reason: CollectionResolutionReason,
    collection: string,
    field?: string,
    target?: string,
  ) {
    super(
      `KST_COLLECTION_DECLARATIONS_INVALID: ${reason} in collection ${JSON.stringify(collection)}`,
    );
    this.name = "CollectionRosterError";
    this.repair = Object.freeze({
      id: "fix-collection-decl",
      params: Object.freeze({
        reason,
        collection,
        ...(field === undefined ? {} : { field }),
        ...(target === undefined ? {} : { target }),
      }),
    });
  }
}

/** One coded user refusal for an invalid `access` (KST_COLLECTION_ACCESS_INVALID). */
export class CollectionAccessError extends Error {
  readonly code = "KST_COLLECTION_ACCESS_INVALID";
  readonly fault = "user";
  readonly candidateDisposition = "permanent";
  readonly repair: Readonly<{
    readonly id: "fix-collection-access";
    readonly params: Readonly<{
      readonly reason: CollectionAccessRefusalReasonV1;
      readonly collection: string;
      readonly path?: string;
    }>;
  }>;

  constructor(collection: string, refusal: CollectionAccessRefusalV1) {
    super(`KST_COLLECTION_ACCESS_INVALID: ${collectionAccessMessage(collection, refusal)}`);
    this.name = "CollectionAccessError";
    this.repair = Object.freeze({
      id: "fix-collection-access",
      params: Object.freeze({ ...refusal, collection }),
    });
  }
}

const NO_SIBLINGS: ReadonlySet<string> = new Set();

/** Validate literal names and the complete directed relationship graph once. */
export function validateCollectionRoster(
  statements: Iterable<EntityStatement>,
): ReadonlyMap<string, EntityStatement> {
  const roster = new Map<string, EntityStatement>();
  for (const statement of statements) {
    if (roster.has(statement.name))
      throw new CollectionRosterError("duplicate-collection", statement.name);
    const title = collectionTitleRefusalV1(statement);
    if (title !== undefined)
      throw new CollectionRosterError(title, statement.name, statement.title);
    roster.set(statement.name, statement);
  }
  const names: ReadonlySet<string> = new Set(roster.keys());
  for (const statement of roster.values()) {
    for (const [field, relation] of Object.entries(statement.relations ?? {})) {
      if (field === "id" || field.startsWith("_") || Object.hasOwn(statement.fields, field)) {
        throw new CollectionRosterError(
          "generated-field-collision",
          statement.name,
          field,
          relation.target,
        );
      }
      // The descriptor rules hold for decoded statements; any refusal other than an unknown
      // target is a malformed relation, reported like a relation/stored-field mismatch below.
      const refused = collectionFieldRefusalV1(
        field,
        relation.kind === "join"
          ? { type: "join", collection: relation.target, on: relation.on }
          : { type: "relationship", collection: relation.target },
        NO_SIBLINGS,
        names,
      );
      if (refused !== undefined) {
        throw new CollectionRosterError(
          refused.reason === "missing-target" ? "missing-target" : "generated-field-collision",
          statement.name,
          field,
          relation.target,
        );
      }
      const target = roster.get(relation.target)!;
      if (relation.kind === "relationship") {
        const stored = statement.fields[relation.sourceField];
        if (
          relation.sourceField !== relationshipStoredKeyV1(field) ||
          relation.targetField !== "id" ||
          stored?.type.kind !== "reference" ||
          stored.type.entity !== relation.target ||
          (stored.optional === true) === relation.required ||
          (stored.unique === true) !== relation.unique
        ) {
          throw new CollectionRosterError(
            "generated-field-collision",
            statement.name,
            field,
            relation.target,
          );
        }
        continue;
      }
      const source = target.relations?.[relation.on];
      if (source?.kind !== "relationship") {
        throw new CollectionRosterError(
          "invalid-join-source",
          statement.name,
          field,
          relation.target,
        );
      }
      if (
        source.target !== statement.name ||
        relation.sourceField !== "id" ||
        relation.targetField !== source.sourceField
      ) {
        throw new CollectionRosterError(
          "invalid-back-reference",
          statement.name,
          field,
          relation.target,
        );
      }
      if (!relation.hasMany && !source.unique) {
        throw new CollectionRosterError(
          "nonunique-reverse-one",
          statement.name,
          field,
          relation.target,
        );
      }
    }
  }
  // After the graph checks: a path walks these relations.
  for (const statement of roster.values()) {
    const refused = collectionAccessRefusalV1(statement, roster);
    if (refused !== undefined) throw new CollectionAccessError(statement.name, refused);
  }
  return roster;
}
