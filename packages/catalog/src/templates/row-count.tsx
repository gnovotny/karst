import { Statistic } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** A statistic over DataSource's rows. Defaults to their count; value can compute another number. */
export function RowCount() {
  return (
    <Statistic
      card
      label={hole<string>("label", { doc: "The label shown above the statistic." })}
      value={new Intl.NumberFormat(undefined, { maximumFractionDigits: 20 }).format(
        (
          hole<(rows: readonly Readonly<Record<string, unknown>>[]) => number>("value", {
            kind: "expression",
            required: false,
            doc: "Compute a number from the loaded rows. Defaults to rows.length.",
          }) ?? ((rows: readonly Readonly<Record<string, unknown>>[]) => rows.length)
        )(
          hole<() => readonly Readonly<Record<string, unknown>>[] | undefined>("rows", {
            kind: "scope-binding",
            doc: "The enclosing DataSource's rows accessor.",
          })() ?? [],
        ),
      )}
      description={hole<string>("description", {
        required: false,
        doc: "An optional explanation below the label.",
      })}
      data-collection={hole<CollectionName>("collection", {
        doc: "The collection provided by DataSource.",
      })}
    />
  );
}
