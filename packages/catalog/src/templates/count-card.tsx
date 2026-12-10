import { createMemo, Errored, Loading } from "solid-js";
import { query } from "@solidjs/router";
import { ErrorState, LoadingState, Statistic } from "karst/catalog";
import { type CollectionName, type Where, count } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

/**
 * Counts matching records in one collection and shows a locale-formatted statistic.
 */
export function CountCard() {
  const loadCount = withLiveRefresh(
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
      return count({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose records are counted.",
        }),
        where: {
          and: [
            hole<Where<CollectionName>>("where", {
              of: "collection",
              from: "where",
              required: false,
              doc: 'Fixed server filter as JSON, for example { status: { equals: "active" } }. A date field also takes { days: { from?, to? } }, whole UTC days from today, or { months: { from?, to? } }, whole UTC calendar months from this one: both ends inclusive, an omitted end open, so { resolvedAt: { days: { from: -6 } } } is the last seven days including today and { resolvedAt: { months: { from: 0, to: 0 } } } this month; a record with no date matches no window. Defaults to every record.',
            }) ?? {},
            owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
          ],
        } as unknown as Parameters<typeof count>[0]["where"],
      });
    }, instanceKey()),
  );
  const value = createMemo(async () => await loadCount());
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="stat" />}>
        <Statistic
          card
          label={hole<string>("label", { doc: "The label shown above the count." })}
          value={new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value())}
          description={hole<string>("description", {
            required: false,
            doc: "An optional explanation shown below the label.",
          })}
        />
      </Loading>
    </Errored>
  );
}
