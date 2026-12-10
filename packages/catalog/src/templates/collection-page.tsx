import type { JSX } from "@solidjs/web";
import { Title } from "@solidjs/meta";
import { useLocation } from "@solidjs/router";
import { pageTitle, pluralLabel } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * A URL page listing one collection under a heading (by default its plural label), with the page's actions,
 * such as CreateRecordAction's New, at the heading's end, and an optional description line below. An optional eyebrow
 * line goes above the heading and a footer line under the list; width and headingSize set its look. The list, a RecordList or
 * a RecordKanban board, and the actions use the page's collection. Placement gives its route info: { list: collection }, so record pages
 * of the collection link back here. Its pathname binding, the current URL path, lets the list's
 * links pick this page's own record page when the collection has several.
 * @page collection
 */
export function CollectionPage() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection shown at this page's URL.",
  });
  const location = useLocation();
  const pathname: () => string = () => location.pathname;
  const width = hole<"narrow" | "normal" | "wide" | "full">("width", {
    required: false,
    pointer: true,
    doc: "The page's maximum width: narrow (max-w-3xl, one column such as a todo list), normal (max-w-screen-2xl, 96rem, the default), wide (max-w-[120rem]) or full (no maximum).",
  });
  // The fill writes these labels into the field lists of the page's templates; no code reads it.
  // oxlint-disable-next-line eslint/no-unused-vars -- a fill-time slot: the fill drops the const
  const labels = hole<Readonly<Record<string, string>>>("labels", {
    of: "collection",
    from: "field-labels",
    required: false,
    doc: "Labels by field name, such as { title: \"Todo\" }: each replaces that field's label in the list's column header and filter and in the create and edit forms, except a header or label a list or form sets itself, which stays. Defaults to a label from the field name (dueDate reads Due date).",
  });
  // The fill narrows the page's create forms to these fields; no code reads it.
  // oxlint-disable-next-line eslint/no-unused-vars -- a fill-time slot: the fill drops the const
  const askFields = hole<readonly string[]>("askFields", {
    of: "collection",
    from: "asked-fields",
    required: false,
    doc: 'The fields the page\'s create form asks for, by name and in order, such as ["title", "dueDate"]; list every required field that has no default. The others start at their defaults or empty, the edit form still shows every field, and omitting askFields asks for every field.',
  });
  const headingSize = hole<"normal" | "large" | "display">("headingSize", {
    required: false,
    pointer: true,
    doc: "The heading's text size: normal (text-2xl, the default), large (text-4xl) or display (text-5xl, a hero heading).",
  });
  return (
    <main
      class={`mx-auto grid w-full ${width === "narrow" ? "max-w-3xl" : width === "wide" ? "max-w-[120rem]" : width === "full" ? "max-w-none" : "max-w-screen-2xl"} grid-cols-1 gap-6 px-4 py-8 sm:px-6`}
    >
      <Title>
        {pageTitle(
          hole<string>("title", {
            required: false,
            pointer: true,
            doc: "The page's heading and document title, such as Customers. Defaults to the collection's plural label.",
          }) ?? pluralLabel(collection),
        )}
      </Title>
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-3">
        {hole<string>("eyebrow", {
          required: false,
          pointer: true,
          doc: "A short line of small uppercase text above the heading, such as One thing at a time; write it in normal case.",
        }) && (
          <p class="w-full text-xs font-semibold uppercase tracking-widest text-primary">
            {hole<string>("eyebrow", {
              required: false,
              pointer: true,
              doc: "A short line of small uppercase text above the heading, such as One thing at a time; write it in normal case.",
            })}
          </p>
        )}
        <h1
          class={`min-w-0 truncate ${headingSize === "large" ? "text-4xl" : headingSize === "display" ? "text-5xl" : "text-2xl"} font-semibold tracking-tight`}
        >
          {hole<string>("title", {
            required: false,
            pointer: true,
            doc: "The page's heading and document title, such as Customers. Defaults to the collection's plural label.",
          }) ?? pluralLabel(collection)}
        </h1>
        {/* A form among the actions (CreateRecordAction with dialog false) takes a full-width row after the description. */}
        <div class="flex flex-wrap items-center gap-2 empty:hidden has-[form]:order-last has-[form]:block has-[form]:w-full">
          {hole<JSX.Element[]>("actions", {
            required: false,
            provides: "collection",
            doc: "Child templates at the end of the page's heading, in order, for example CreateRecordAction; one with dialog false takes its own row below the heading and description.",
          })}
        </div>
        {hole<string>("description", {
          required: false,
          pointer: true,
          doc: "A line of text under the page's heading, such as what the records are for.",
        }) && (
          <p class="w-full text-muted-foreground">
            {hole<string>("description", {
              required: false,
              pointer: true,
              doc: "A line of text under the page's heading, such as what the records are for.",
            })}
          </p>
        )}
      </header>
      {hole<JSX.Element>("list", {
        provides: "collection",
        templates: ["RecordList", "RecordKanban"],
        doc: "The RecordList, with its pathname slot bound to pathname, or the RecordKanban board displayed by this page.",
      })}
      {hole<string>("footer", {
        required: false,
        pointer: true,
        doc: "A line of small text centred under the list, such as Your list is saved automatically.",
      }) && (
        <p class="text-center text-xs text-muted-foreground">
          {hole<string>("footer", {
            required: false,
            pointer: true,
            doc: "A line of small text centred under the list, such as Your list is saved automatically.",
          })}
        </p>
      )}
    </main>
  );
}
