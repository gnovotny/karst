import type { EntityStatement, FieldSpec, FieldType } from "@karst/nf-core";

/**
 * The field a declaration names `name`, or undefined. Names are data: a name
 * like `constructor` must not find an `Object.prototype` member.
 */
export function fieldOf(fields: EntityStatement["fields"], name: string): FieldSpec | undefined {
  return Object.hasOwn(fields, name) ? fields[name] : undefined;
}

/** Set a field by name as an own property, whatever the name (`__proto__` included). */
export function putField(fields: Record<string, FieldSpec>, name: string, spec: FieldSpec): void {
  Object.defineProperty(fields, name, {
    value: spec,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Shape-change classification. `classifyShapeChange` is a **pure** function of two
 * `EntityStatement`s — no IO, no policy, deterministic output (changes sorted by
 * field name). It computes the field-spec diff and buckets it into the shape-change classes:
 * **compatible** and **destructive** changes both apply synchronously at
 * activation (`transition.ts` derives row checks and retained fields from this
 * classification). `docs/specs/data.md#data-shape` holds the class table.
 *
 * Scope notes:
 *  - Table identity is stable across shape versions; the two arguments are the
 *    SAME entity at two versions, so only `fields` are compared (entity rename is a
 *    higher-level plan, not a field-diff class).
 *  - `default` value changes and validation-semantics changes are validator-owned,
 *    zero-DDL meaning — NOT classified here (no change entry emitted).
 *  - Enum `colors` and number `decimals` are display metadata: a change of only
 *    them is no shape change.
 *  - Field renames are not classified here: a declared rename renames the
 *    prior field before classification (`transition.ts`), and an undeclared
 *    remove+add stays two changes.
 */

export type CompatibleChange =
  | { kind: "add-optional-field" | "add-defaulted-field" | "required-to-optional"; field: string }
  | { kind: "enum-append"; field: string; added: readonly string[] };

export type DestructiveChange =
  | {
      kind: "remove-field" | "add-required-field" | "unique-ify" | "optional-to-required";
      field: string;
    }
  | { kind: "retype-field"; field: string; from: FieldType; to: FieldType }
  | { kind: "enum-narrow"; field: string; removed: readonly string[] }
  | { kind: "ref-retarget"; field: string; from: string; to: string };

export type ShapeChange = CompatibleChange | DestructiveChange;

export type ShapeClassification =
  | { class: "identical" }
  | { class: "compatible"; changes: readonly CompatibleChange[] }
  | {
      class: "destructive";
      changes: readonly (CompatibleChange | DestructiveChange)[];
      needsMigrationFn: boolean;
    };

const DESTRUCTIVE_KINDS: ReadonlySet<string> = new Set([
  "remove-field",
  "add-required-field",
  "unique-ify",
  "optional-to-required",
  "retype-field",
  "enum-narrow",
  "ref-retarget",
]);
const isDestructive = (c: ShapeChange): boolean => DESTRUCTIVE_KINDS.has(c.kind);

/**
 * The one per-change projection behind `needsMigrationFn`. Consumers that need
 * repair metadata use this projection instead of reconstructing the value-
 * mapping classes from a second kind list. A remove-plus-add is not one: a
 * rename is declared, and without one the two fields are unrelated.
 */
export function valueMappingChanges(changes: readonly ShapeChange[]): readonly ShapeChange[] {
  return changes.filter(
    (change) =>
      change.kind === "retype-field" ||
      change.kind === "enum-narrow" ||
      change.kind === "ref-retarget",
  );
}

/** Physical type equality; enum `colors` and number `decimals` do not take part. */
const typeEqual = (a: FieldType, b: FieldType): boolean => {
  if (a.kind !== b.kind) return false;
  if ((a.kind === "enum" || a.kind === "enum-set") && (b.kind === "enum" || b.kind === "enum-set"))
    return a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
  if (a.kind === "reference" && b.kind === "reference") return a.entity === b.entity;
  return true;
};

const specEqual = (a: FieldSpec, b: FieldSpec): boolean =>
  typeEqual(a.type, b.type) &&
  (a.optional === true) === (b.optional === true) &&
  (a.unique === true) === (b.unique === true) &&
  (a.default === b.default ||
    (a.type.kind === b.type.kind &&
      (a.type.kind === "json" || a.type.kind === "enum-set") &&
      JSON.stringify(a.default, canonicalJsonDefault) ===
        JSON.stringify(b.default, canonicalJsonDefault)));

/** JSON object order has no document meaning; array order remains exact. */
const canonicalJsonDefault = (_key: string, value: unknown): unknown =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;

export function classifyShapeChange(
  prev: EntityStatement,
  next: EntityStatement,
): ShapeClassification {
  const prevKeys = Object.keys(prev.fields);
  const nextKeys = Object.keys(next.fields);

  // Identical is byte-equal fields only (same names, structurally equal specs).
  const identical =
    prevKeys.length === nextKeys.length &&
    prevKeys.every((k) => {
      const n = fieldOf(next.fields, k);
      return n !== undefined && specEqual(fieldOf(prev.fields, k)!, n);
    });
  if (identical) return { class: "identical" };

  const names = [...new Set([...prevKeys, ...nextKeys])].sort();
  const changes: ShapeChange[] = [];

  for (const name of names) {
    const p = fieldOf(prev.fields, name);
    const n = fieldOf(next.fields, name);

    if (p && !n) {
      changes.push({ kind: "remove-field", field: name });
      continue;
    }
    if (!p && n) {
      const addKind =
        n.optional === true
          ? "add-optional-field"
          : n.default !== undefined
            ? "add-defaulted-field"
            : "add-required-field";
      changes.push({ kind: addKind, field: name });
      // A newly-added unique field is conservatively destructive (edge call):
      // the unique index is not metadata-only in the same sense as a bare ADD COLUMN.
      if (n.unique === true) changes.push({ kind: "unique-ify", field: name });
      continue;
    }
    if (p === undefined || n === undefined) continue;
    // Field present in both: compare type, optionality, unique. `default` changes
    // are validator-owned meaning and intentionally not classified.
    // Type axis. (Hoist to locals so narrowing survives the closures below.)
    const pt = p.type;
    const nt = n.type;
    if (pt.kind !== nt.kind) {
      changes.push({ kind: "retype-field", field: name, from: pt, to: nt });
    } else if (pt.kind === "reference" && nt.kind === "reference" && pt.entity !== nt.entity) {
      changes.push({ kind: "ref-retarget", field: name, from: pt.entity, to: nt.entity });
    } else if (
      (pt.kind === "enum" || pt.kind === "enum-set") &&
      (nt.kind === "enum" || nt.kind === "enum-set")
    ) {
      const pvals = pt.values;
      const nvals = nt.values;
      const removed = pvals.filter((v) => !nvals.includes(v));
      const added = nvals.filter((v) => !pvals.includes(v));
      if (removed.length > 0) changes.push({ kind: "enum-narrow", field: name, removed });
      else if (added.length > 0) changes.push({ kind: "enum-append", field: name, added });
    }
    // Optionality axis.
    const po = p.optional === true;
    const no = n.optional === true;
    if (po && !no) changes.push({ kind: "optional-to-required", field: name });
    else if (!po && no) changes.push({ kind: "required-to-optional", field: name });
    // Unique axis. Unique-ification is destructive; un-unique-ification is not in
    // the shape-change vocabulary (loosening, metadata-only) and emits no change entry.
    if (p.unique !== true && n.unique === true) changes.push({ kind: "unique-ify", field: name });
  }

  // Only unclassified diffs remained (default value / un-unique): compatible, no DDL.
  if (changes.length === 0) return { class: "compatible", changes: [] };

  if (!changes.some(isDestructive)) {
    return { class: "compatible", changes: changes as CompatibleChange[] };
  }

  // needsMigrationFn is true exactly for the value-mapping classes: retype, enum
  // narrow and ref-retarget (stored ids point at the OLD target entity and
  // cannot be mechanically remapped).
  const needsMigrationFn = valueMappingChanges(changes).length > 0;

  return { class: "destructive", changes, needsMigrationFn };
}
