/**
 * An aggregate entry sent on a link collection's own record page belongs on the page of the
 * collection its `parentField` links to (`aggregateEntryElsewhereV1`). On a project, the refusal
 * names that page's instance and prints the update that adds the entry there.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";
import type { JsonValue } from "@karst/nf-core";
import type { ApplicationProjectionV1 } from "./application-projection.js";
import { aggregateEntryElsewhereV1 } from "./library-templates.js";

type Json = { readonly [key: string]: JsonValue };
const object = (value: unknown): value is Json =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The `aggregateFields` literal entries of a sent `instance.update`'s fills, at any depth. */
function sentEntries(fills: JsonValue | undefined): readonly JsonValue[] | undefined {
  if (!object(fills)) return undefined;
  const own = fills.aggregateFields;
  if (object(own) && own.kind === "literal" && Array.isArray(own.value)) return own.value;
  for (const fill of Object.values(fills))
    if (object(fill) && fill.kind === "child-template") {
      const found = sentEntries(fill.fills);
      if (found !== undefined) return found;
    }
  return undefined;
}

/**
 * The record page instance of `collection`: the one whose root is a RecordDetail of it, or a
 * RecordPage of it holding a RecordDetail child; the update that adds `entry` after its entries.
 */
function holderOf(
  projection: ApplicationProjectionV1,
  collection: string,
  entry: JsonValue,
): { readonly id: string; readonly changes: Json } | undefined {
  const found = new Map<string, Json>();
  for (const detail of Object.values(projection.details)) {
    const by = detail.generatedBy;
    if (by === undefined || found.has(by.instance)) continue;
    const fills = by.fills as Json;
    const literal = (fill: JsonValue | undefined) =>
      object(fill) && fill.kind === "literal" ? fill.value : undefined;
    if (literal(fills.collection) !== collection) continue;
    const add = (held: Json): JsonValue => ({
      kind: "literal",
      value: [...((literal(held.aggregateFields) as JsonValue[] | undefined) ?? []), entry],
    });
    if (by.item === "library:RecordDetail")
      found.set(by.instance, { fills: { aggregateFields: add(fills) } });
    const child = fills.detail;
    if (
      by.item === "library:RecordPage" &&
      object(child) &&
      child.item === "library:RecordDetail" &&
      typeof child.key === "string" &&
      object(child.fills)
    )
      found.set(by.instance, {
        fills: {
          detail: {
            kind: "child-template",
            key: child.key,
            template: { library: "RecordDetail" },
            fills: { aggregateFields: add(child.fills) },
          },
        },
      });
  }
  if (found.size !== 1) return undefined;
  const [[id, changes]] = [...found];
  return { id: id!, changes: changes! };
}

/** A RecordDetail entry's `belongsOn` (`aggregateEntryElsewhereV1`), with the entry's index. */
function belongsOnOf(
  row: GateDiagnostic,
):
  | { readonly collection: string; readonly parentField: string; readonly index: number }
  | undefined {
  if (row.code !== "KST_TEMPLATE_FILL_COMBINATION_UNLISTED") return undefined;
  const params = row.repair?.params as Json | undefined;
  const belongsOn = params?.belongsOn;
  const at =
    typeof params?.slot === "string" ? /aggregateFields\.(\d+)\./u.exec(params.slot) : null;
  return object(belongsOn) &&
    typeof belongsOn.collection === "string" &&
    typeof belongsOn.parentField === "string" &&
    at !== null
    ? { collection: belongsOn.collection, parentField: belongsOn.parentField, index: Number(at[1]) }
    : undefined;
}

/**
 * Each `refused` diagnostic of a RecordDetail aggregate entry carrying `belongsOn`, with the
 * record page instance of that collection and the `instance.update` that adds the entry there in
 * place of the generic sentence; `entries` the refused request indexes, `operations` the request
 * as sent, and `projectionOf` the basis's projection, read only for such a diagnostic. A
 * collection with no record page, or several, keeps the generic sentence.
 */
export async function aggregateEntryHolderV1(
  refused: readonly GateDiagnostic[],
  entries: readonly (number | { readonly index: number; readonly outcome: string })[] | undefined,
  operations: readonly ApplicationOperationV1[],
  projectionOf: () => Promise<ApplicationProjectionV1 | undefined>,
): Promise<readonly GateDiagnostic[]> {
  const indexes = (entries ?? []).flatMap((row) =>
    typeof row === "number" ? [row] : row.outcome === "refused" ? [row.index] : [],
  );
  if (indexes.length !== 1 || !refused.some((row) => belongsOnOf(row) !== undefined))
    return refused;
  const operation = operations[indexes[0]!] as Json | undefined;
  if (operation?.kind !== "instance.update" || !object(operation.changes)) return refused;
  const projection = await projectionOf();
  if (projection === undefined) return refused;
  return refused.map((row) => {
    const belongsOn = belongsOnOf(row);
    if (belongsOn === undefined) return row;
    const { collection, parentField, index } = belongsOn;
    const sent = sentEntries((operation.changes as Json).fills)?.[index];
    if (!object(sent)) return row;
    const holder = holderOf(projection, collection, { ...sent, parentField });
    if (holder === undefined) return row;
    const write = { kind: "instance.update", id: holder.id, changes: holder.changes };
    // The sentence the refusal printed in place of naming the page (`aggregateEntryElsewhereV1`).
    const generic = aggregateEntryElsewhereV1("", collection, parentField, "aggregateFields").send;
    return {
      ...row,
      // A function replacement: a header's `$$` or `$&` is no replacement pattern.
      message: row.message.replace(
        generic,
        () =>
          `The ${collection} record page is instance ${holder.id}: in place of this instance.update, application_write the operation ${JSON.stringify(write)}.`,
      ),
    };
  });
}
