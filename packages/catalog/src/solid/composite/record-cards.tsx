import type { JSX } from "@solidjs/web";
import { createMemo, For, Show, untrack } from "solid-js";

import { cn } from "../lib/utils";
import { Badge, type BadgeProps } from "../ui/badge";
import { Card, CardDescription, CardTitle } from "../ui/card";
import { EmptyState } from "./empty-state";
import { createListEntry, LIST_ENTRY_CLASS } from "./list-entry";
import {
  compareRecordGroups,
  compareRecordValues,
  createRecordGroupResolver,
  liveRecord,
  recordText,
  type RecordGroupBy,
  type RecordInitialSort,
} from "./record-values";
import {
  createDateOnlyFields,
  DateOnlyFields,
  RecordFieldValue,
  recordSortValue,
  type RecordColors,
  type RecordDecimals,
} from "./record-value";

type RecordCardsProps<T extends object> = {
  readonly data: readonly T[];
  readonly getRowId: (row: T) => string;
  readonly titleKey: keyof T & string;
  /** The title's link target per row; the title is plain text when it returns undefined. */
  readonly titleHref?: (row: T) => string | undefined;
  /** Omit for cards without a description. */
  readonly descriptionKey?: keyof T & string;
  /**
   * Lines under the title and description, in order: each field's header, then its value. A field
   * the card already shows has none: the title, the description, a badge's field, and the group
   * field unless its value is a date, whose heading names only the day, week or month. An empty
   * value has none either, unless the field gives `emptyText`, which its line then shows.
   */
  readonly fields?: readonly {
    readonly key: keyof T & string;
    readonly header: string;
    readonly emptyText?: string;
  }[];
  /** A small label beside the title for each entry whose boolean `field` is true on the row, in order. */
  readonly badges?: readonly { readonly field: keyof T & string; readonly label: string }[];
  /** Initial ordering; defaults to the supplied row order. */
  readonly initialSort?: RecordInitialSort<T>;
  /** Derived templates group enum values by label; schema order is supplied by authored list templates. Date buckets use the viewer's time zone, default day; weeks start Monday. */
  readonly groupBy?: RecordGroupBy<T>;
  /** Badge tones for matching title and description values; booleans use "true" and "false".
   * @templateOnly
   */
  readonly tones?: readonly {
    readonly key: keyof T & string;
    readonly value: string;
    readonly tone: NonNullable<BadgeProps["variant"]>;
  }[];
  /** Enum value colors as [{ key, value, color }], from field metadata: a title or description value shows as a Badge in its hue. A matching tone wins.
   * @templateOnly
   */
  readonly colors?: RecordColors<T>;
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: 5.2 shows "5.20".
   * @templateOnly
   */
  readonly decimals?: RecordDecimals<T>;
  readonly content?: (row: T) => JSX.Element;
  readonly emptyText?: string;
  /** Shown instead of emptyText when there are no rows, such as an EmptyState with Clear filters. */
  readonly empty?: JSX.Element;
  readonly class?: string;
};

const filled = (value: unknown) => value !== null && value !== undefined && value !== "";

/** Record cards with shared value formatting and optional row content. */
const RecordCards = <T extends object>(props: RecordCardsProps<T>): JSX.Element => {
  const dateOnly = createDateOnlyFields(() => props.data);
  const initialSort = props.initialSort;
  const rows = createMemo(() =>
    initialSort === undefined
      ? props.data
      : [...props.data].sort(
          (left, right) =>
            (initialSort.descending ? -1 : 1) *
            compareRecordValues(
              recordSortValue(left, initialSort.key),
              recordSortValue(right, initialSort.key),
            ),
        ),
  );
  const sections = createMemo(() => {
    if (props.groupBy === undefined)
      return new Map<string, { label: string; rows: readonly T[] }>();
    const groupOf = createRecordGroupResolver({
      ...props.groupBy,
      dateOnly: dateOnly(props.groupBy.key),
    });
    const groups = new Map<string, { group: ReturnType<typeof groupOf>; rows: T[] }>();
    for (const row of rows()) {
      const group = groupOf(row[props.groupBy.key]);
      const existing = groups.get(group.key);
      if (existing) existing.rows.push(row);
      else groups.set(group.key, { group, rows: [row] });
    }
    return new Map(
      [...groups.values()]
        .sort((left, right) => compareRecordGroups(left.group, right.group))
        .map(({ group, rows }) => [group.key, { label: group.label, rows }]),
    );
  });
  // `linked: false` inside the title link: a relationship title keeps its label without a nested link.
  // With `titleHref` given, a title it does not link is plain text (no relationship link either).
  const value = (row: T, key: keyof T & string, linked?: boolean) => (
    <Show
      when={props.tones?.find(
        (rule) => rule.key === key && rule.value === recordText(row[key], dateOnly(key)),
      )}
      fallback={
        <RecordFieldValue
          row={row}
          field={key}
          linked={linked}
          colors={props.colors}
          decimals={props.decimals}
        />
      }
    >
      {(rule) => (
        <Badge variant={rule().tone}>
          <RecordFieldValue row={row} field={key} linked={linked} />
        </Badge>
      )}
    </Show>
  );
  // Keyed by row id: a refetch's new row objects keep their cards, and `content` (with its local
  // state, such as an open Edit dialog) stays mounted while reads through `row` follow the update.
  // A grid of at least 18 rem columns; a linked title's hit area covers the card, the card's
  // content sits above
  // it, and the card tints on hover over 120 ms.
  const enter = createListEntry();
  // The row's lines: each field the card shows nowhere else, with a value.
  const lines = (row: T) =>
    (props.fields ?? []).filter(
      (field) =>
        field.key !== props.titleKey &&
        field.key !== props.descriptionKey &&
        props.badges?.some((badge) => badge.field === field.key) !== true &&
        (field.key !== props.groupBy?.key || row[field.key] instanceof Date) &&
        (filled(row[field.key]) || field.emptyText !== undefined),
    );
  const cards = (readRows: () => readonly T[]) => (
    <div class="grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-3">
      <For each={readRows()} keyed={(row) => props.getRowId(row)}>
        {(current) => {
          const row = liveRecord(current);
          const entry = enter();
          const shown = createMemo(() => lines(row));
          return (
            <Card
              data-row-id={props.getRowId(row)}
              class={cn(
                "relative flex flex-col gap-3 p-4 transition-colors duration-120 ease-out has-[a[data-card-link]:hover]:bg-secondary",
                entry && LIST_ENTRY_CLASS,
              )}
              style={entry}
            >
              <div class="flex items-start gap-2">
                <div class="grid min-w-0 flex-1 gap-1">
                  <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <CardTitle class="min-w-0 text-base font-medium leading-snug tracking-normal">
                      <Show
                        when={props.titleHref?.(row)}
                        fallback={value(row, props.titleKey, props.titleHref === undefined)}
                      >
                        {(href) => (
                          <a
                            href={href()}
                            data-card-link=""
                            class="rounded-xs outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-1 focus-visible:after:ring-ring"
                          >
                            {value(row, props.titleKey, false)}
                          </a>
                        )}
                      </Show>
                    </CardTitle>
                    <For each={props.badges?.filter((badge) => row[badge.field] === true)}>
                      {(badge) => (
                        <Badge variant="secondary" data-slot="record-badge">
                          {badge.label}
                        </Badge>
                      )}
                    </For>
                  </div>
                  <Show when={props.descriptionKey}>
                    {(key) => (
                      // Above the title link's overlay, so a relationship or file link in it works.
                      <CardDescription class="relative z-10 w-fit max-w-full">
                        {value(row, key())}
                      </CardDescription>
                    )}
                  </Show>
                  <Show when={shown().length > 0}>
                    {/* Above the title link's overlay too, so a link in a value works; plain text
                        lets a click through to the title link. Each header beside its value. */}
                    <dl class="pointer-events-none relative z-10 mt-1 grid gap-1 text-sm [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
                      <For each={shown()}>
                        {(field) => (
                          <div class="flex min-w-0 flex-wrap gap-x-2">
                            <dt class="text-muted-foreground">{field.header}</dt>
                            <dd class="min-w-0 break-words">
                              <Show when={filled(row[field.key])} fallback={field.emptyText}>
                                {value(row, field.key)}
                              </Show>
                            </dd>
                          </div>
                        )}
                      </For>
                    </dl>
                  </Show>
                </div>
                {/* At the card's top end, above the title link's overlay, such as an actions menu. */}
                <Show when={props.content}>
                  <div class="relative z-10 flex shrink-0 items-center gap-2">
                    {untrack(() => props.content!(row))}
                  </div>
                </Show>
              </div>
            </Card>
          );
        }}
      </For>
    </div>
  );
  const empty = () => props.empty ?? <EmptyState title={props.emptyText ?? "No results."} />;
  return (
    <DateOnlyFields value={dateOnly}>
      <div class={cn("grid gap-4", props.class)}>
        <Show
          when={props.groupBy}
          fallback={
            <Show when={rows().length > 0} fallback={empty()}>
              {cards(rows)}
            </Show>
          }
        >
          <For each={[...sections().keys()]} fallback={empty()}>
            {(key) => (
              <section data-group={key} class="grid gap-2">
                <h2 class="text-xs font-medium text-muted-foreground">
                  {sections().get(key)!.label}{" "}
                  <span class="tabular-nums">({sections().get(key)!.rows.length})</span>
                </h2>
                {cards(() => sections().get(key)!.rows)}
              </section>
            )}
          </For>
        </Show>
      </div>
    </DateOnlyFields>
  );
};

export { RecordCards };
export type { RecordCardsProps };
