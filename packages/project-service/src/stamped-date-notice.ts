/**
 * KST_STAMPED_DATE_LEFT_EMPTY: a saved project write added a date's `stampWhen` rule over a
 * collection that held records, and the rule fills none of them (sweep17 terra bike: `usedAt`
 * with `stampWhen: "create"` added to a collection with one record, which every month filter then
 * left out). The save's database read counts them (`ShapeTransitionAssessment.stamped`); the
 * notice names the count and the backfill the `data` guidance gives. A conditional rule's date is
 * writable, so `data_update` fills it at once; the data tools refuse a `"create"` date, so that
 * field is declared without its rule while the records are filled, then the rule goes back.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ShapeStampedV1 } from "@karst/app-host/shape-activation";

/** One notice per stamp rule the save added that left existing records without a date. */
export function stampedDateNoticesV1(
  stamped: readonly ShapeStampedV1[],
): readonly GateDiagnostic[] {
  return stamped.map(({ entity: collection, field, when, rows }) => {
    // The rule as the declaration writes it: `"create"` or `{ <field>: <value> }`.
    const rule = when === "create" ? when : { [when.field]: when.value };
    const written = JSON.stringify(rule);
    const records = rows === 1 ? `1 ${collection} record` : `${rows} ${collection} records`;
    const has = rows === 1 ? "has" : "have";
    const them = rows === 1 ? "it" : "them";
    const where = JSON.stringify({
      ...(when === "create" ? {} : { [when.field]: { equals: when.value } }),
      [field]: { exists: false },
    });
    const head =
      when === "create"
        ? `Saved. ${field} of collection ${collection} has stampWhen ${written}, which dates only the records created from now on: ${records} ${has} no ${field}`
        : `Saved. ${field} of collection ${collection} has stampWhen ${written}, which dates a record only when ${when.field} changes to ${JSON.stringify(when.value)} from now on: ${records} whose ${when.field} is already ${JSON.stringify(when.value)} ${has} no ${field}`;
    const fill = `call data_find with collection ${JSON.stringify(collection)} and where ${where}, and set ${field} on each record it lists with data_update by id; when one date suits every record, one data_update with that where sets them all (up to 50 records)`;
    const steps =
      when === "create"
        ? `If ${them === "it" ? "that record needs" : "those records need"} a date (data_update refuses a "create" date): ` +
          `1. Edit the collection's declaration with source_edit so ${field} has no stampWhen. ` +
          `2. Then ${fill}. ` +
          `3. Edit the declaration again to put back stampWhen: ${written}; the records keep their dates.`
        : `If ${them === "it" ? "that record needs" : "those records need"} a date, ${fill}. Filling an empty date runs at once.`;
    return {
      code: "KST_STAMPED_DATE_LEFT_EMPTY",
      fault: "user",
      message: `${head}, and a where on ${field} (a days or months window) leaves ${them} out. ${steps} Check: data_find with that where lists no record.`,
      repair: {
        id: "backfill-stamped-date",
        params: { collection, field, stampWhen: rule, rows },
      },
    };
  });
}
