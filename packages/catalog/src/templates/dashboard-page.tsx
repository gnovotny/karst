import type { JSX } from "@solidjs/web";
import { createMemo, Errored, Loading } from "solid-js";
import { Title } from "@solidjs/meta";
import { query, useLocation } from "@solidjs/router";
import {
  ErrorState,
  LoadingState,
  Statistic,
  pageTitle,
  pluralLabel,
  readableLabel,
} from "karst/catalog";
import { type CollectionName, count } from "karst/db";
import { withLiveRefresh } from "karst/reactive-data";
import { hole, instanceKey } from "karst/templates";

/**
 * A URL dashboard page for one collection: a heading with the page's actions, such as
 * CreateRecordAction's New, at its end and an optional description line; then a row of count cards,
 * each counting the records its where matches, or every record without one; then an optional chart
 * section and an optional list section, each under its own heading. Cards show two a row on a
 * narrow screen and up to four a row from lg; a page with one card gives it the whole row. The
 * actions, the chart and the list use the page's collection. Placement gives its route info:
 * { list: collection }. Its pathname binding, the current URL path, lets the list's links pick the
 * record page nearest this page.
 * @page collection
 */
export function DashboardPage() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection the dashboard summarizes.",
  });
  const location = useLocation();
  const pathname: () => string = () => location.pathname;
  const title =
    hole<string>("title", {
      required: false,
      pointer: true,
      doc: "The page's heading and document title, such as Support dashboard. Defaults to Dashboard.",
    }) ?? "Dashboard";
  // Typed where it is declared: a fill prints a literal, whose own type would lack the optional members.
  const counts:
    | readonly {
        readonly label: string;
        readonly where?: Readonly<Record<string, unknown>>;
        readonly description?: string;
        readonly href?: string;
      }[]
    | undefined = hole<
    readonly {
      readonly label: string;
      readonly where?: Readonly<Record<string, unknown>>;
      readonly description?: string;
      readonly href?: string;
    }[]
  >("counts", {
    of: "collection",
    from: "count-cards",
    required: false,
    pointer: true,
    doc: 'Count cards in order, each { label, where?, description?, href? } with where a server filter on stored fields; a date field takes { days: { from, to } } in days from today (0 is today, -6 six days ago), such as [{ label: "Open", where: { status: { equals: "open" } } }, { label: "Resolved this week", where: { resolvedAt: { days: { from: -6, to: 0 } } } }, { label: "All tickets" }]. label shows above the number of records where matches, or every record without where; description is a line under it; href, a path of this app, makes the card a link, such as to the list filtered the same way through its URL query: "/tickets?status=open". A date field\'s { days: { from?, to? } } counts whole UTC days from today and { months: { from?, to? } } whole UTC calendar months from this one, both ends inclusive, an omitted end open: { days: { from: -6, to: 0 } } is the last seven days including today, { months: { from: 0, to: 0 } } this month. Omit for no cards.',
  });
  // The router admits a query only as a declaration's initializer, so the loader is unconditional;
  // without cards the page never calls it.
  const loadCounts = withLiveRefresh(
    query(async () => {
      "use server";
      const cards: readonly {
        readonly label: string;
        readonly where?: Readonly<Record<string, unknown>>;
        readonly description?: string;
        readonly href?: string;
      }[] =
        hole<
          readonly {
            readonly label: string;
            readonly where?: Readonly<Record<string, unknown>>;
            readonly description?: string;
            readonly href?: string;
          }[]
        >("counts", {
          of: "collection",
          from: "count-cards",
          required: false,
          pointer: true,
          doc: 'Count cards in order, each { label, where?, description?, href? } with where a server filter on stored fields; a date field takes { days: { from, to } } in days from today (0 is today, -6 six days ago), such as [{ label: "Open", where: { status: { equals: "open" } } }, { label: "Resolved this week", where: { resolvedAt: { days: { from: -6, to: 0 } } } }, { label: "All tickets" }]. label shows above the number of records where matches, or every record without where; description is a line under it; href, a path of this app, makes the card a link, such as to the list filtered the same way through its URL query: "/tickets?status=open". A date field\'s { days: { from?, to? } } counts whole UTC days from today and { months: { from?, to? } } whole UTC calendar months from this one, both ends inclusive, an omitted end open: { days: { from: -6, to: 0 } } is the last seven days including today, { months: { from: 0, to: 0 } } this month. Omit for no cards.',
        }) ?? [];
      return await Promise.all(
        cards.map((card) =>
          count({
            collection: hole<CollectionName>("collection", {
              doc: "The collection the dashboard summarizes.",
            }),
            where: (card.where ?? {}) as unknown as Parameters<typeof count>[0]["where"],
          }),
        ),
      );
    }, instanceKey()),
  );
  const values = createMemo(async () => (counts === undefined ? [] : await loadCounts()));
  const chartField = hole<string>("chartField", {
    kind: "field-path",
    of: "collection",
    filter: "groupable",
    required: false,
    doc: "The field the chart child groups by: the chart section's heading defaults to the collection's plural label by that field, such as Tickets by priority. Without it the chart section has no heading.",
  });
  const chartTitle =
    chartField === undefined
      ? undefined
      : (hole<string>("chartTitle", {
          required: false,
          pointer: true,
          doc: "The chart section's heading, such as Open tickets by priority. Defaults to the collection's plural label by chartField, whatever the chart's where filters. Shown only with chartField.",
        }) ?? `${pluralLabel(collection)} by ${readableLabel(chartField).toLowerCase()}`);
  return (
    <main class="mx-auto grid w-full max-w-7xl grid-cols-1 gap-6 px-4 py-8 sm:px-6">
      <Title>{pageTitle(title)}</Title>
      <header class="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h1 class="min-w-0 truncate text-2xl font-semibold tracking-tight">{title}</h1>
        <div class="flex flex-wrap items-center gap-2 empty:hidden">
          {hole<JSX.Element[]>("actions", {
            required: false,
            provides: "collection",
            doc: "Child templates at the end of the page's heading, in order, for example CreateRecordAction.",
          })}
        </div>
        {hole<string>("description", {
          required: false,
          pointer: true,
          doc: "A line of text under the page's heading, such as what the dashboard tracks.",
        }) && (
          <p class="w-full text-muted-foreground">
            {hole<string>("description", {
              required: false,
              pointer: true,
              doc: "A line of text under the page's heading, such as what the dashboard tracks.",
            })}
          </p>
        )}
      </header>
      {counts !== undefined && (
        <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
          <Loading fallback={<LoadingState shape="cards" label="Loading counts..." />}>
            {/* Two a row below lg, up to four a row from lg; a single card takes the whole row. Read
                only here, where counts is set: left out, counts folds to undefined and reading its
                length would not type-check. */}
            <section
              class={`grid gap-4 ${["grid-cols-1", "grid-cols-2", "grid-cols-2 lg:grid-cols-3"][counts.length - 1] ?? "grid-cols-2 lg:grid-cols-4"}`}
            >
              {counts.map((card, index) => {
                const statistic = (
                  <Statistic
                    card
                    class={
                      card.href === undefined ? undefined : "transition-colors hover:bg-muted/50"
                    }
                    label={card.label}
                    value={(values()[index] ?? 0).toLocaleString(undefined, {
                      maximumFractionDigits: 0,
                    })}
                    description={card.description}
                  />
                );
                // A card with an href links to it, such as its list filtered as the card counts.
                return card.href === undefined ? (
                  statistic
                ) : (
                  <a
                    href={card.href}
                    class="rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {statistic}
                  </a>
                );
              })}
            </section>
          </Loading>
        </Errored>
      )}
      {/* An unfilled chart or list leaves its section empty, and an empty section takes no grid row. */}
      <section class="grid min-w-0 grid-cols-1 gap-3 empty:hidden">
        {chartTitle && <h2 class="text-lg font-semibold tracking-tight">{chartTitle}</h2>}
        {hole<JSX.Element>("chart", {
          required: false,
          provides: "collection",
          templates: ["CollectionChart"],
          doc: "A CollectionChart under the chart section's heading. Fill chartField with the same field as its groupField.",
        })}
      </section>
      <section class="grid min-w-0 grid-cols-1 gap-3 empty:hidden">
        {hole<string>("listTitle", {
          required: false,
          pointer: true,
          doc: "The list section's heading, such as Latest tickets. Omit for no heading.",
        }) && (
          <h2 class="text-lg font-semibold tracking-tight">
            {hole<string>("listTitle", {
              required: false,
              pointer: true,
              doc: "The list section's heading, such as Latest tickets. Omit for no heading.",
            })}
          </h2>
        )}
        {hole<JSX.Element>("list", {
          required: false,
          provides: "collection",
          templates: ["RecordList"],
          doc: "A RecordList under the list section's heading, such as the latest records: its sortField a date field the collection holds, sortDescending true and a limit. Bind its pathname slot to pathname.",
        })}
      </section>
    </main>
  );
}
