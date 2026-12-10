import { createMemo, Errored, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { ErrorState, LoadingState, Statistic } from "karst/catalog";
import { type CollectionName, type Where, aggregate } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

/** Aggregates one numeric field over server-filtered records. Null values are skipped. */
export function AggregateCard() {
  const load = withLiveRefresh(
    query(async () => {
      "use server";
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
      });
      const user = owner === undefined ? null : currentUser();
      const field = hole<string>("valueField", {
        kind: "field-path",
        of: "collection",
        filter: "number",
        doc: "The numeric field to aggregate. Null values are skipped.",
      });
      // The cast keeps the union: a fill prints one literal, which would narrow each comparison below.
      const operation = (hole<"sum" | "average" | "min" | "max">("aggregate", {
        of: "valueField",
        from: "number-aggregate",
        required: false,
        doc: "Sum, average, min or max. Defaults to sum.",
      }) ?? "sum") as "sum" | "average" | "min" | "max";
      const [row] = await aggregate({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose numeric field is aggregated.",
        }),
        where: {
          and: [
            hole<Where<CollectionName>>("where", {
              of: "collection",
              from: "where",
              required: false,
              doc: "Fixed server filter. A date field also takes { days: { from?, to? } }, whole UTC days from today, or { months: { from?, to? } }, whole UTC calendar months from this one: both ends inclusive, an omitted end open ({ days: { from: -6 } } is the last seven days including today, { months: { from: 0, to: 0 } } this month, { months: { from: -1, to: -1 } } last month). Defaults to every record.",
            }) ?? {},
            owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
          ],
        } as unknown as Parameters<typeof aggregate>[0]["where"],
        measures: { value: { [operation]: field } } as unknown as Parameters<
          typeof aggregate
        >[0]["measures"],
      });
      const result = row.value as number | null;
      return operation === "sum" ? (result ?? 0) : result;
    }, instanceKey()),
  );
  const operation = (hole<"sum" | "average" | "min" | "max">("aggregate", {
    of: "valueField",
    from: "number-aggregate",
    required: false,
    doc: "Sum, average, min or max. Defaults to sum.",
  }) ?? "sum") as "sum" | "average" | "min" | "max";
  // The aggregated field's declared digits after the decimal point, if any.
  const field = hole<string>("valueField", {
    kind: "field-path",
    of: "collection",
    filter: "number",
    doc: "The numeric field to aggregate. Null values are skipped.",
  });
  const digits = hole<Readonly<Record<string, number>>>("decimals", {
    of: "collection",
    from: "field-decimals",
    required: false,
    doc: "Filled from the field's decimals; set them on the field.",
  });
  const decimals = digits === undefined ? undefined : digits[field];
  const value = createMemo(async () => await load());
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="stat" />}>
        <Statistic
          card
          label={hole<string>("label", { doc: "The label shown above the value." })}
          value={
            value() === null
              ? "—"
              : new Intl.NumberFormat(
                  undefined,
                  decimals === undefined
                    ? { maximumFractionDigits: operation === "average" ? 2 : 20 }
                    : {
                        minimumFractionDigits: decimals,
                        // An average keeps up to two digits: one of whole numbers, 2.5, is not 3.
                        maximumFractionDigits:
                          operation === "average" ? Math.max(decimals, 2) : decimals,
                      },
                ).format(value()!)
          }
          description={hole<string>("description", {
            required: false,
            doc: "An optional explanation shown below the label.",
          })}
        />
      </Loading>
    </Errored>
  );
}
