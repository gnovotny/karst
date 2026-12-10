import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { query } from "@solidjs/router";
import { RecordDetailView } from "karst/catalog";
import { type CollectionName, findById } from "karst/db";
import { currentUser } from "karst/auth";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey, optionalMember } from "karst/templates";

/**
 * Shows the selected record: its title as a heading, its actions and action menu, then its fields.
 * Bind id to the enclosing Selection's selectedId accessor, or to a RecordPage's id. Directly under
 * a RecordPage, listPath is bound to the page's list link, so the head reads as one path, Contacts ›
 * Alex Rivera, with the title as the page's h1. No selection or a missing record shows the empty
 * state.
 */
export function RecordDetail() {
  const load = withLiveRefresh(
    query(async (id: string) => {
      "use server";
      const owner = hole<string>("ownerField", {
        kind: "field-path",
        of: "collection",
        filter: "text",
        required: false,
        doc: "Shows only the current user's records, matched on this text field (\"my rows\"); signed out or auth off shows every record. A view filter, not a boundary: the collection's access rule decides who may read a record.",
      });
      const user = owner === undefined ? null : currentUser();
      const record = await findById({
        collection: hole<CollectionName>("collection", {
          doc: "The collection whose record is shown.",
        }),
        id,
        labels: true,
        // Each aggregate field's measure over the records linking to this one, in the same read.
        // As RecordList's: a literal the fill computes from aggregateFields.
        rollups: optionalMember(
          hole<boolean>("aggregated", {
            of: "collection",
            from: "has-rollups",
            required: false,
            doc: "Set from aggregateFields: true when it has entries.",
          }),
          hole<object>("rollups", {
            of: "collection",
            from: "rollups",
            required: false,
            doc: "Set from aggregateFields: one rollup per field, by its key.",
          }),
        ),
      });
      return owner === undefined ||
        user === null ||
        record === null ||
        (record as Readonly<Record<string, unknown>>)[owner] === user.id
        ? record
        : null;
    }, instanceKey()),
  );
  const id = hole<() => string | undefined>("id", {
    kind: "scope-binding",
    doc: "The selected record id accessor, such as Selection's selectedId binding.",
  });
  // Once-called arrows: an action created here keeps its state across an update of the page.
  const actions = (rowId: string): JSX.Element => (
    <>
      {hole<JSX.Element[]>("actions", {
        required: false,
        provides: "collection",
        doc: "Child templates beside the record's title, in order, for example EditRecordAction.",
      })}
    </>
  );
  // Small actions, then a "⋯" menu at the end holding the rest, Delete last.
  const menuActions = (rowId: string): JSX.Element => (
    <>
      {hole<JSX.Element[]>("menuActions", {
        required: false,
        provides: "collection",
        doc: 'Child templates in the "⋯" menu at the end of the head, after actions, for example RemoveRecordAction; a destructive one sits last.',
      })}
    </>
  );
  // An if, not a conditional expression: the render census reads a query call under `?:` as no
  // component use.
  const record: () => Readonly<Record<string, unknown>> | null | undefined = createMemo(
    async () => {
      const current = id();
      if (current === undefined) return undefined;
      return await load(current);
    },
  );
  return (
    <RecordDetailView
      collection={hole<CollectionName>("collection", {
        doc: "The collection whose record is shown.",
      })}
      id={id}
      record={record}
      decimals={hole<Readonly<Record<string, number>>>("decimals", {
        of: "collection",
        from: "field-decimals",
        required: false,
        doc: "Filled from the field's decimals; set them on the field.",
      })}
      colors={hole<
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
        doc: "Each enum value's palette color as { key, value, color }, filled from the schema.",
      })}
      fields={hole<readonly { readonly key: string; readonly header: string }[]>("fields", {
        of: "collection",
        from: "row-keys",
        required: false,
        doc: "The fields shown, in order, as stored keys with labels. Omit for every field except id and reserved _ keys, each with its readable label.",
      })}
      aggregateFields={hole<
        readonly {
          readonly key: string;
          readonly header: string;
          readonly relatedCollection: string;
          readonly parentField: string;
          readonly aggregate:
            | "count"
            | "sum"
            | "average"
            | "min"
            | "max"
            | "latest"
            | "earliest"
            | "remaining";
          readonly valueField?: string;
          readonly orderField?: string;
          readonly totalField?: string;
          readonly where?: Readonly<Record<string, unknown>>;
          readonly emptyText?: string;
        }[]
      >("aggregateFields", {
        of: "collection",
        from: "aggregate-columns",
        required: false,
        pointer: true,
        doc: 'Fields after fields, each computed from the records that link to this one: a count or total, a field of the latest or earliest linked record, or with aggregate "remaining" a number field of this record (totalField) less their count, such as spots left of a capacity; entries as RecordList\'s aggregateColumns (template_read RecordList): totalField a number field of this collection, valueField, orderField and where fields of relatedCollection. Such as [{ key: "spotsLeft", header: "Spots left", relatedCollection: "bookings", parentField: "classId", aggregate: "remaining", totalField: "capacity" }]: the class\'s capacity less the count of all its bookings, including those the access rule hides from the viewer.',
      })}
      listPath={hole<() => string | undefined>("listPath", {
        kind: "scope-binding",
        required: false,
        doc: "The collection's list page accessor. Directly under a RecordPage the host binds it to the page's listPath. The head then shows the collection as a link before the title, which becomes the page's h1; without it the title is an h2 alone.",
      })}
      actions={actions(id()!)}
      menuActions={menuActions(id()!)}
      sections={
        <>
          {hole<JSX.Element[]>("sections", {
            required: false,
            provides: "collection",
            doc: "Sections under the selected record, with id and record bindings. RelatedRecordList and InlineEditField use these bindings.",
          })}
        </>
      }
    />
  );
}
