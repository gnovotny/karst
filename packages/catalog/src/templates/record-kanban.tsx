import type { JSX } from "@solidjs/web";
import { createMemo, Errored, Loading, Show } from "solid-js";
import { query, revalidate } from "@solidjs/router";
import {
  ErrorState,
  KanbanBoard,
  LoadingState,
  readableLabel,
  type RecordColors,
} from "karst/catalog";
import { type CollectionName, type Where, find, update } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

// Rows come from a generated `"use server"` loader keyed per instance, as in RecordList; a drop
// writes the one field through `update` on the server and then reloads the rows.
/**
 * A kanban board: the records of one collection as cards in a column per value of an enum field
 * such as status, in the schema's order, so a value added to the field adds its column. Each card
 * shows its title and the chosen cardFields. Dragging a card to another column, with the pointer
 * or the keyboard, or choosing Move to <column> in its "⋯" menu sets that field on that record. The
 * card stays in its new column while the update saves, and goes back with an alert when it fails.
 * Records without a value get their own column when there are any. Below the sm width the columns
 * stack. Card actions act on this board's collection and are items of the card's "⋯" menu after
 * the moves; the host binds a card action's `rowId` to its card, so an OpenRecordAction there
 * selects the record; its `row` binding is the card's record, for an OpenRecordPageAction whose
 * record page holds a slug. A CollectionPage takes the board as its list, under its heading and New.
 * The board reloads after a committed write to its collection, from this tab or another.
 */
export function RecordKanban() {
  const load = withLiveRefresh(
    query(async () => {
      "use server";
      return find({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose records are shown as cards.",
        }),
        where:
          hole<Where<CollectionName>>("where", {
            of: "collection",
            from: "where",
            required: false,
            doc: "Fixed server filter as JSON, for example { archived: { equals: false } }. Defaults to every record.",
          }) ?? {},
        sort: [
          {
            [hole<string>("sortField", {
              kind: "field-path",
              of: "collection",
              filter: "sortable",
              required: false,
              doc: "The field cards are sorted by within each column. Defaults to titleField.",
            }) ??
            hole<string>("titleField", {
              kind: "field-path",
              of: "collection",
              filter: "sortable",
              from: "collection-title",
              doc: "The field shown as each card's title. Defaults to the collection's declared title; required when it declares none.",
            })]: "asc" as const,
          },
        ],
        limit:
          hole<number>("limit", {
            required: false,
            doc: "Maximum records loaded after server filtering and sorting. Defaults to every matching record.",
          }) ?? null,
        labels: true,
      });
    }, instanceKey()),
  );
  const rows = createMemo(
    async () => (await load()) as (Readonly<Record<string, unknown>> & { readonly id: string })[],
  );
  const statusField = hole<string>("statusField", {
    kind: "field-path",
    of: "collection",
    filter: "enum",
    doc: "The enum field whose values are the board's columns; a drop sets it.",
  });
  const statusLabel =
    hole<string>("statusLabel", {
      of: "statusField",
      from: "field-label",
      required: false,
      doc: "The statusField's label, lowercased in the no-value column's heading (No status). Defaults to the page's label for the field, else one from its name.",
    }) ?? readableLabel(statusField);
  const columnOrder = hole<readonly string[]>("columnOrder", {
    of: "statusField",
    from: "group-order",
    doc: "The columns: the enum's values in schema order, filled from the schema.",
  });
  const titleField = hole<string>("titleField", {
    kind: "field-path",
    of: "collection",
    filter: "sortable",
    from: "collection-title",
    doc: "The field shown as each card's title. Defaults to the collection's declared title; required when it declares none.",
  });
  const colors: RecordColors | undefined = hole<
    readonly {
      readonly key: string;
      readonly value: string;
      readonly color:
        | "blue"
        | "green"
        | "amber"
        | "purple"
        | "teal"
        | "orange"
        | "pink"
        | "red"
        | "gray";
    }[]
  >("colors", {
    of: "collection",
    from: "field-colors",
    required: false,
    doc: "Each enum value's palette color as { key, value, color }, filled from the schema: the columns' and the cards' enum values.",
  });
  const cardFields: readonly { readonly key: string; readonly header: string }[] =
    hole<readonly { readonly key: string; readonly header: string }[]>("cardFields", {
      of: "collection",
      from: "row-keys",
      required: false,
      pointer: true,
      doc: 'Fields shown on each card under its title, as { key, header } with stored field keys, such as [{ key: "assignee", header: "Assignee" }]; the title and statusField entries are left out. Omit for title-only cards.',
    }) ?? [];
  // A card's column already shows its statusField value.
  const shownFields = cardFields.filter((field) => field.key !== statusField);
  // Records without a value sit in a column of their own; a drop there clears the field.
  const none = "\u0000none";
  const valueOf = (row: Readonly<Record<string, unknown>>): string => {
    const value = row[statusField];
    return typeof value === "string" ? value : none;
  };
  const columns = () => [
    ...columnOrder.map((value) => ({
      id: value,
      label: readableLabel(value),
      color: colors?.find((entry) => entry.key === statusField && entry.value === value)?.color,
    })),
    ...((rows() ?? []).some((row) => valueOf(row) === none)
      ? [{ id: none, label: `No ${statusLabel.toLowerCase()}` }]
      : []),
  ];
  const cardActions = (rowId: string, row: Readonly<Record<string, unknown>>): JSX.Element => (
    <>
      {hole<JSX.Element[]>("cardActions", {
        required: false,
        provides: "collection",
        doc: 'Child templates that act on each card, shown in order as the items of the card\'s "⋯" menu after its moves, for example EditRecordAction, RemoveRecordAction or OpenRecordPageAction.',
      })}
    </>
  );
  return (
    <section class="grid gap-3">
      <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
        <Loading fallback={<LoadingState shape="board" />}>
          <Show when={rows() !== undefined}>
            <KanbanBoard
              columns={columns()}
              data={rows()}
              getRowId={(row) => row.id}
              getColumnId={valueOf}
              titleKey={titleField}
              fields={shownFields}
              colors={colors}
              decimals={hole<Readonly<Record<string, number>>>("decimals", {
                of: "collection",
                from: "field-decimals",
                required: false,
                doc: "Filled from the field's decimals; set them on the field.",
              })}
              actions={(row) => cardActions(row.id, row)}
              onMove={async (id, column) => {
                await (async (id: string, value: string | null) => {
                  "use server";
                  await update({
                    collection: hole<CollectionName>("collection", {
                      doc: "The collection whose records are shown as cards.",
                    }),
                    id,
                    data: {
                      [hole<string>("statusField", {
                        kind: "field-path",
                        of: "collection",
                        filter: "enum",
                        doc: "The enum field whose values are the board's columns; a drop sets it.",
                      })]: value,
                    } as never,
                  });
                })(id, column === none ? null : column);
                return revalidate(load.key);
              }}
            />
          </Show>
        </Loading>
      </Errored>
    </section>
  );
}
