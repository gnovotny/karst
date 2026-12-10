import type { JSX } from "@solidjs/web";
import { createMemo, Errored, isPending, Loading, Show } from "solid-js";
import { query } from "@solidjs/router";
import { type CollectionName, type Where, find } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { ErrorState, LoadingState } from "karst/catalog";
import { filterBarWhere } from "karst/catalog/logic";
import { hole, instanceKey } from "karst/templates";

/**
 * Loads one collection for several views. Children bind rows and loading; collection is
 * provided for their field slots. Optional query and filters accessors reload a text search and
 * per-field filters on the server.
 */
export function DataSource() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection shared by the views.",
  });
  const load = withLiveRefresh(
    query(async (search: string, filters: Readonly<Record<string, unknown>>) => {
      "use server";
      // filters crosses from the client: only FilterBar's shape reaches find.
      const barWhere = filterBarWhere(filters);
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
      });
      const user = owner === undefined ? null : currentUser();
      const searchField = hole<string>("searchField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "The text field searched by query. Omit to disable search.",
      });
      const sortField = hole<string>("sortField", {
        kind: "field-path",
        of: "collection",
        filter: "sortable",
        required: false,
        doc: "The field sorted on the server before limiting. Omit to use the server's default order.",
      });
      return find({
        collection: hole<CollectionName>("collection", {
          doc: "The collection shared by the views.",
        }),
        where: {
          and: [
            hole<Where<CollectionName>>("where", {
              of: "collection",
              from: "where",
              required: false,
              doc: "Fixed server filter as JSON. Defaults to every record.",
            }) ?? {},
            searchField === undefined || search === ""
              ? {}
              : { [searchField]: { contains: search } },
            owner === undefined || user === null ? {} : { [owner]: { equals: user.id } },
            barWhere,
          ],
        } as unknown as Parameters<typeof find>[0]["where"],
        sort: (sortField === undefined
          ? []
          : [
              {
                [sortField]:
                  (hole<boolean>("sortDescending", {
                    required: false,
                    doc: "True sorts from the largest value down. Defaults to ascending.",
                  }) ?? false)
                    ? "desc"
                    : "asc",
              },
            ]) as unknown as Parameters<typeof find>[0]["sort"],
        limit:
          hole<number>("limit", {
            required: false,
            doc: "Maximum records loaded after filtering and sorting. Defaults to every matching record.",
          }) ?? null,
        labels: true,
      });
    }, instanceKey()),
  );
  const searchQuery =
    hole<() => string>("query", {
      kind: "scope-binding",
      required: false,
      doc: "A search text accessor, such as Filter's query binding.",
    }) ?? (() => "");
  const filterQuery =
    hole<() => Readonly<Record<string, unknown>>>("filters", {
      kind: "scope-binding",
      required: false,
      doc: "A per-field filter accessor, such as FieldFilter's filters binding.",
    }) ?? (() => ({}));
  const rows: () => readonly Readonly<Record<string, unknown>>[] | undefined = createMemo(
    async () => await load(searchQuery(), filterQuery()),
  );
  const loading: () => boolean = () => isPending(rows);
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="rows" />}>
        <Show when={rows() !== undefined}>
          {hole<JSX.Element[]>("views", {
            provides: "collection",
            rows: "rows",
            doc: "Views sharing these rows, in order. Bind each view's rows slot to rows.",
          })}
        </Show>
      </Loading>
    </Errored>
  );
}
