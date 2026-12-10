import type { JSX } from "@solidjs/web";
import { createMemo, Show } from "solid-js";
import { query, useLocation, useNavigate, useParams } from "@solidjs/router";
import { Callout, CalloutContent, listHref } from "karst/catalog";
import { recordSlug } from "karst/catalog/logic";
import { type CollectionName, find } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

/**
 * A URL page showing one record. Its listPath binding is the collection's list page in the running
 * revision (`listHref`: a route declaring info: { list: collection } without parameters, the one
 * sharing the most leading path segments with this page when there are several), or undefined
 * without one; the RecordDetail child shows it as the path before the title, its listPath bound to
 * it unless given. Its toList binding goes there, for an action that removes the record. The
 * RecordDetail child uses this collection and binds id to id.
 * The URL addresses the record by its id (/:id), or with slugField by the recordSlug of that
 * unique text field's value (/:title, /recipes/banana-bread for "Banana bread"): the page reads
 * which record's value has that slug and binds id to its id. A slug no record has shows the
 * detail's empty state; a slug two records' values share shows an alert and no record. A page
 * open on a record whose value changes keeps showing that record.
 * A URL without the parameter shows a KST_ROUTE_PARAM_MISSING alert instead of the detail.
 * @page record
 */
export function RecordPage() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection whose record this URL shows.",
  });
  // The fill writes these labels into the field lists of the page's templates; no code reads it.
  // oxlint-disable-next-line eslint/no-unused-vars -- a fill-time slot: the fill drops the const
  const labels = hole<Readonly<Record<string, string>>>("labels", {
    of: "collection",
    from: "field-labels",
    required: false,
    doc: "Labels by field name, such as { title: \"Todo\" }: each replaces that field's label in the record's details and in the edit form, except a header or label a list or form sets itself, which stays. Defaults to a label from the field name (dueDate reads Due date).",
  });
  const slugField = hole<string>("slugField", {
    kind: "field-path",
    of: "collection",
    filter: "text",
    required: false,
    doc: 'A required text field declared unique: true whose slug addresses the record in the URL in place of its id: with slugField "title" the page is at /recipes/:title, and /recipes/banana-bread shows the recipe titled "Banana bread" (a slug is lowercase, without accents, with - between words). Name the title field to follow the title, or a dedicated field such as slug. Omit to address records by id (/:id).',
  });
  // With slugField, the ids of the records whose slug is the URL's value (two at most); the fill
  // keeps one branch, so an :id page reads nothing more.
  const bySlug =
    slugField === undefined
      ? undefined
      : withLiveRefresh(
          query(async (value: string) => {
            "use server";
            // This branch is kept only with slugField filled.
            const field = hole<string>("slugField", {
              kind: "field-path",
              of: "collection",
              filter: "text",
              required: false,
            }) as string;
            const rows = await find({
              collection: hole<CollectionName>("collection", {
                doc: "The collection whose record this URL shows.",
              }),
              select: { id: true, [field]: true } as never,
              limit: null,
            });
            return rows
              .filter((row) => {
                const text = (row as Readonly<Record<string, unknown>>)[field];
                return typeof text === "string" && recordSlug(text) === value;
              })
              .slice(0, 2)
              .map((row) => row.id);
          }, instanceKey()),
        );
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const param = slugField ?? "id";
  const resolved =
    bySlug === undefined
      ? undefined
      : (() => {
          // The record this page last showed for the URL's value, so a title edited here keeps
          // its record.
          let shown: { readonly value: string; readonly id: string } | undefined;
          return createMemo(
            async (): Promise<{ readonly id?: string; readonly ambiguous: boolean }> => {
              const value = params[param];
              if (value === undefined) return { ambiguous: false };
              const ids = await bySlug(value);
              if (ids.length > 1) return { ambiguous: true };
              const found = ids[0];
              if (found !== undefined) shown = { value, id: found };
              return {
                id: found ?? (shown?.value === value ? shown.id : undefined),
                ambiguous: false,
              };
            },
          );
        })();
  const id: () => string | undefined =
    resolved === undefined ? () => params[param] : () => resolved().id;
  const listPath: () => string | undefined = () => listHref(collection, location.pathname);
  const toList: () => void = () => {
    const href = listPath();
    if (href !== undefined) navigate(href);
  };
  return (
    <main class="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 px-4 py-8 sm:px-6">
      {resolved === undefined ? undefined : (
        <Show when={resolved().ambiguous}>
          <Callout variant="error" role="alert">
            <CalloutContent>
              Several records share this address. Rename one to show it here.
            </CalloutContent>
          </Callout>
        </Show>
      )}
      <Show
        when={params[param] !== undefined}
        fallback={
          <Callout variant="error" role="alert">
            <CalloutContent>
              {`KST_ROUTE_PARAM_MISSING: This URL has no ${param} parameter. End the route path with /:${param}.`}
            </CalloutContent>
          </Callout>
        }
      >
        {hole<JSX.Element>("detail", {
          provides: "collection",
          templates: ["RecordDetail"],
          doc: "The RecordDetail displayed by this page. Bind its id slot to id; its listPath, left out, is bound to listPath. Bind a RemoveRecordAction's after slot to toList.",
        })}
      </Show>
    </main>
  );
}
