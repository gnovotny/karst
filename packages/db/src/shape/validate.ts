import type { EntityStatement, FieldType } from "@karst/nf-core";
import { enumSetCanonicalV1, snapshotJsonValue } from "@karst/nf-core";

/**
 * Write-validation. The validator owns field
 * required-ness (DDL NOT NULL guards only the synthetic `id`). It walks
 * the present values, then — on `insert` only — applies literal defaults for
 * absent fields BEFORE the required check, so a default is never left to PG.
 * All diagnostics are collected (the walk never short-circuits); codes are
 * the user codes of {@link ShapeDiagnosticCode} (docs/specs/diagnostics.md).
 */
export type WriteOp = "insert" | "update" | "delete";

/**
 * What no engine may disagree on. Postgres stores no NUL in text or JSON, where SQLite would store it
 * and compare past it. A date outside `storableDate`'s years does not read back as written on Postgres:
 * it refuses years before 1 and after 9999, and its text for years 1 to 99 parses as 19xx or 20xx.
 */
export function storableText(value: string): boolean {
  return !value.includes("\0");
}

/** {@link storableText} over a snapshot's strings and keys. */
export function storableJson(value: unknown): boolean {
  if (typeof value === "string") return storableText(value);
  if (typeof value !== "object" || value === null) return true;
  if (Array.isArray(value)) return value.every(storableJson);
  return Object.entries(value).every(([key, member]) => storableText(key) && storableJson(member));
}

export function storableDate(milliseconds: number): boolean {
  const year = new Date(milliseconds).getUTCFullYear();
  return year >= 100 && year <= 9999;
}

/** The codes write-shape validation and insert preparation produce. */
export type ShapeDiagnosticCode =
  | "KST_REQUIRED_FIELD_MISSING"
  | "KST_ENUM_VALUE_INVALID"
  | "KST_FIELD_TYPE_MISMATCH"
  | "KST_RESERVED_FIELD_WRITTEN"
  | "KST_UNKNOWN_FIELD"
  | "KST_DATABASE_EXECUTION_FAILED";

export interface ShapeDiagnostic {
  readonly code: ShapeDiagnosticCode;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly field?: string;
}

type WriteValueCode = Exclude<ShapeDiagnosticCode, "KST_DATABASE_EXECUTION_FAILED">;

/**
 * The repair id each write-value code's registry row names, as literal `{code, repair}` pairs the
 * diagnostics lint checks against the rows.
 */
const WRITE_VALUE_REPAIRS: {
  readonly [Code in WriteValueCode]: {
    readonly code: Code;
    readonly repair: { readonly id: "correct-write-value" };
  };
} = {
  KST_REQUIRED_FIELD_MISSING: {
    code: "KST_REQUIRED_FIELD_MISSING",
    repair: { id: "correct-write-value" },
  },
  KST_ENUM_VALUE_INVALID: { code: "KST_ENUM_VALUE_INVALID", repair: { id: "correct-write-value" } },
  KST_FIELD_TYPE_MISMATCH: {
    code: "KST_FIELD_TYPE_MISMATCH",
    repair: { id: "correct-write-value" },
  },
  KST_RESERVED_FIELD_WRITTEN: {
    code: "KST_RESERVED_FIELD_WRITTEN",
    repair: { id: "correct-write-value" },
  },
  KST_UNKNOWN_FIELD: { code: "KST_UNKNOWN_FIELD", repair: { id: "correct-write-value" } },
};

/** A write-value detail is cut here; `handlerRejectDiagnostic` refuses a longer one. */
const WRITE_VALUE_DETAIL_LIMIT = 240;

/**
 * The repair of a refused write value, which names the field and carries the shape message as
 * `detail`, such as `field "lastWatered" expects a valid Date`. The message names only declared
 * fields, kinds and enum members, never the value written, so it crosses to the caller.
 */
export function writeValueRepair(
  entity: string,
  diagnostic: ShapeDiagnostic,
):
  | {
      readonly id: "correct-write-value";
      readonly params: { entity: string; field: string; detail: string };
    }
  | undefined {
  if (
    diagnostic.fault !== "user" ||
    diagnostic.field === undefined ||
    diagnostic.code === "KST_DATABASE_EXECUTION_FAILED"
  )
    return undefined;
  const detail =
    diagnostic.message.length > WRITE_VALUE_DETAIL_LIMIT
      ? `${diagnostic.message.slice(0, WRITE_VALUE_DETAIL_LIMIT - 1).replace(/\p{Cs}$/u, "")}…`
      : diagnostic.message;
  return {
    id: WRITE_VALUE_REPAIRS[diagnostic.code].repair.id,
    params: { entity, field: diagnostic.field, detail },
  };
}

export type ValidationResult =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; diagnostics: readonly ShapeDiagnostic[] };

/** RFC-4122 UUID shape — the wire form of a `ref` value. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Content-addressed identity of a blob value. */
const BLOB_REF_RE = /^sha256-[0-9a-f]{64}$/;

/** Sentinel: the value failed its kind check and must not be stored. */
const INVALID = Symbol("invalid");

const diag = (code: ShapeDiagnostic["code"], message: string, field: string): ShapeDiagnostic => ({
  code,
  fault: "user",
  message,
  field,
});

const requiredMissing = (field: string): ShapeDiagnostic =>
  diag("KST_REQUIRED_FIELD_MISSING", `required field "${field}" missing`, field);

/**
 * Check one present value against its declared kind, returning the snapshotted
 * value to store or `INVALID` (a diagnostic having been pushed). `date` accepts
 * and snapshots only a valid native `Date`. Canonical numeric declaration
 * defaults are materialized by the insert-default branch before this check.
 * `enum` requires string membership; `ref` requires the UUID shape; the scalar
 * kinds check `typeof` (number additionally `isFinite`).
 */
function checkField(
  type: FieldType,
  value: unknown,
  field: string,
  diagnostics: ShapeDiagnostic[],
  // oxlint-disable-next-line typescript/no-redundant-type-constituents -- names the INVALID sentinel for readers
): unknown | typeof INVALID {
  switch (type.kind) {
    case "json": {
      const snapshot = snapshotJsonValue(value);
      if (value === null || !snapshot.ok || !storableJson(snapshot.value)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a JSON value`, field),
        );
        return INVALID;
      }
      return snapshot.value;
    }
    case "string":
      if (typeof value !== "string" || !storableText(value)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a string`, field),
        );
        return INVALID;
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a boolean`, field),
        );
        return INVALID;
      }
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a finite number`, field),
        );
        return INVALID;
      }
      return value;
    case "date": {
      if (!(value instanceof Date)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a valid Date`, field),
        );
        return INVALID;
      }
      const milliseconds = value.getTime();
      if (!Number.isFinite(milliseconds) || !storableDate(milliseconds)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a valid Date`, field),
        );
        return INVALID;
      }
      return new Date(milliseconds);
    }
    case "blob": {
      const plainObject =
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.getPrototypeOf(value) === Object.prototype;
      if (plainObject) {
        const blob = value as Record<string, unknown>;
        const keys = Object.keys(blob);
        const knownShape =
          keys.includes("ref") && keys.every((key) => key === "ref" || key === "name");
        if (
          knownShape &&
          typeof blob.ref === "string" &&
          BLOB_REF_RE.test(blob.ref) &&
          (!("name" in blob) || (typeof blob.name === "string" && storableText(blob.name)))
        ) {
          return value;
        }
      }
      diagnostics.push(
        diag(
          "KST_FIELD_TYPE_MISMATCH",
          `field "${field}" expects a sha256 blob ref with an optional string name`,
          field,
        ),
      );
      return INVALID;
    }
    case "enum":
      if (typeof value !== "string" || !type.values.includes(value)) {
        diagnostics.push(
          diag(
            "KST_ENUM_VALUE_INVALID",
            `field "${field}" is not a member of {${type.values.join(", ")}}`,
            field,
          ),
        );
        return INVALID;
      }
      return value;
    case "enum-set": {
      if (!Array.isArray(value) || value.some((member) => typeof member !== "string")) {
        diagnostics.push(
          diag(
            "KST_FIELD_TYPE_MISMATCH",
            `field "${field}" holds several values: write an array of its values, such as [${JSON.stringify(type.values[0])}], or null for none`,
            field,
          ),
        );
        return INVALID;
      }
      // The message names the element by position: a written value never crosses to the caller.
      const unlisted = (value as readonly string[]).findIndex(
        (member) => !type.values.includes(member),
      );
      if (unlisted !== -1) {
        diagnostics.push(
          diag(
            "KST_ENUM_VALUE_INVALID",
            `field "${field}" element ${unlisted} is not a member of {${type.values.join(", ")}}`,
            field,
          ),
        );
        return INVALID;
      }
      // Each value once, in `values` order; none is null.
      const set = enumSetCanonicalV1(value as readonly string[], type.values);
      return set.length === 0 ? null : set;
    }
    case "reference":
      if (typeof value !== "string" || !UUID_RE.test(value)) {
        diagnostics.push(
          diag("KST_FIELD_TYPE_MISMATCH", `field "${field}" expects a ${type.entity} uuid`, field),
        );
        return INVALID;
      }
      return value;
  }
}

/**
 * Validate a write. `insert` checks all declared fields (defaults then required);
 * `update` validates only the present fields; `delete` performs no field
 * checks.
 */
export function validate(
  entity: EntityStatement,
  op: WriteOp,
  values: Record<string, unknown>,
): ValidationResult {
  if (op === "delete") return { ok: true, row: {} };

  const diagnostics: ShapeDiagnostic[] = [];
  const row: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(values)) {
    if (key === "id" || key.startsWith("_")) {
      diagnostics.push(
        diag("KST_RESERVED_FIELD_WRITTEN", `reserved name "${key}" may not be set`, key),
      );
      continue;
    }
    const spec = entity.fields[key];
    if (!spec) {
      diagnostics.push(diag("KST_UNKNOWN_FIELD", `unknown field "${key}"`, key));
      continue;
    }
    // Clearing an optional value is distinct from omission (which preserves an
    // update or applies an insert default). Required values still use the kind
    // validator, including its ordinary null refusal.
    if (value === null && spec.optional === true) {
      row[key] = null;
      continue;
    }
    // A required set holds at least one value: an empty one is null, so it is missing.
    if (
      spec.type.kind === "enum-set" &&
      spec.optional !== true &&
      (value === null || (Array.isArray(value) && value.length === 0))
    ) {
      diagnostics.push(requiredMissing(key));
      continue;
    }
    const coerced = checkField(spec.type, value, key, diagnostics);
    if (coerced !== INVALID) row[key] = coerced;
  }

  if (op === "insert") {
    for (const [name, spec] of Object.entries(entity.fields)) {
      if (!(name in values) && spec.default !== undefined) {
        // NF declarations encode date literals canonically as epoch
        // milliseconds. Materialize that declaration-only representation once;
        // authored values must already satisfy the native Date contract.
        const defaultValue =
          spec.type.kind === "date" && typeof spec.default === "number"
            ? new Date(Math.trunc(spec.default))
            : spec.default;
        const prepared =
          defaultValue === null && spec.optional === true
            ? null
            : checkField(spec.type, defaultValue, name, diagnostics);
        if (prepared !== INVALID) row[name] = prepared;
      }
    }
    for (const [name, spec] of Object.entries(entity.fields)) {
      if (!spec.optional && !(name in values) && !(name in row)) {
        diagnostics.push(requiredMissing(name));
      }
    }
  }

  if (diagnostics.length > 0) return { ok: false, diagnostics };
  return { ok: true, row };
}

/**
 * The declared default of `field` as an insert prepares it: the value activation writes into a
 * physically new column and into the NULLs of a column made required, and the value a preview
 * view prints. Not `ok` when the field declares no default or its default does not prepare (a
 * `null` default of a required field).
 */
export function preparedDefault(
  declaration: EntityStatement,
  field: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const spec = declaration.fields[field];
  if (spec?.default === undefined) return { ok: false };
  const prepared = validate({ ...declaration, fields: { [field]: spec } }, "insert", {});
  return prepared.ok ? { ok: true, value: prepared.row[field] } : { ok: false };
}
