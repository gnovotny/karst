import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

import { dateText, dayLabel, shownDay, timeText } from "../lib/dates";
import { cn } from "../lib/utils";
import { EmptyState } from "./empty-state";
import { createListEntry, LIST_ENTRY_CLASS } from "./list-entry";
import { compareRecordValues } from "./record-values";
import {
  createDateOnlyFields,
  DateOnlyFields,
  RecordFieldValue,
  RecordValue,
} from "./record-value";

type RecordTimelineProps<T extends object> = {
  /** The rows shown, one item each. */
  readonly data: readonly T[];
  /** Stable row identity; keys the items and breaks date ties. */
  readonly getRowId: (row: T) => string;
  /** The row property that dates and orders each item. Rows without a value are listed last. */
  readonly dateKey: keyof T & string;
  /** The row property shown as each item's title. */
  readonly titleKey: keyof T & string;
  /** The row property shown under each title. */
  readonly descriptionKey?: keyof T & string;
  /** Newest or oldest first. Defaults to newest. */
  readonly order?: "newest" | "oldest";
  /** Text shown when there are no rows. Defaults to "No entries." */
  readonly emptyText?: string;
  readonly class?: string;
};

/** Consecutive rows under one heading: a day (`day` set), "No date", or none for non-date values. */
type DayGroup<T> = {
  readonly key: string;
  readonly day: string | undefined;
  readonly label: string | undefined;
  readonly rows: T[];
};

const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const groupBase = (value: unknown, dateOnly: boolean): string =>
  value instanceof Date
    ? shownDay(value, dateOnly)
    : value === null || value === undefined
      ? "none"
      : "other";

// Consecutive rows of one day under a 13 px muted medium heading, each row showing only its time.
// The rail is a 1 px border line through 8 px filled dots (composites redesign Q8).
/** Rows as a dated vertical timeline under day headings, keyed by row id. */
const RecordTimeline = <T extends object>(props: RecordTimelineProps<T>): JSX.Element => {
  const dateOnly = createDateOnlyFields(() => props.data);
  const rows = createMemo(() => {
    const key = props.dateKey;
    const direction = props.order === "oldest" ? 1 : -1;
    const byId = (left: T, right: T) => compareIds(props.getRowId(left), props.getRowId(right));
    const dated = props.data.filter((row) => row[key] !== null && row[key] !== undefined);
    const undated = props.data.filter((row) => row[key] === null || row[key] === undefined);
    return [
      ...dated.sort(
        (left, right) =>
          direction * compareRecordValues(left[key], right[key]) || byId(left, right),
      ),
      ...undated.sort(byId),
    ];
  });
  const groups = createMemo(() => {
    const now = new Date();
    const seen = new Map<string, number>();
    const result: DayGroup<T>[] = [];
    let last: string | undefined;
    for (const row of rows()) {
      const value: unknown = row[props.dateKey];
      const base = groupBase(value, dateOnly(props.dateKey));
      if (base === last) {
        result.at(-1)!.rows.push(row);
        continue;
      }
      last = base;
      // A heading that recurs further down (a non-date value between days) gets its own key.
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      const day = value instanceof Date ? base : undefined;
      result.push({
        key: count === 0 ? base : `${base}#${count}`,
        day,
        label: day !== undefined ? dayLabel(day, now) : base === "none" ? "No date" : undefined,
        rows: [row],
      });
    }
    return result;
  });
  const enter = createListEntry();
  return (
    <DateOnlyFields value={dateOnly}>
      <Show
        when={rows().length > 0}
        fallback={<EmptyState title={props.emptyText ?? "No entries."} />}
      >
        <div class={cn("flex flex-col gap-5", props.class)}>
          <For each={groups()} keyed={(group) => group.key}>
            {(group) => (
              <div class="flex flex-col gap-2">
                <Show when={group().label}>
                  {(label) => (
                    <h3 class="text-xs font-medium text-muted-foreground">
                      <Show when={group().day} fallback={label()}>
                        {(day) => <time datetime={day()}>{label()}</time>}
                      </Show>
                    </h3>
                  )}
                </Show>
                <ol>
                  <For each={group().rows} keyed={(row) => props.getRowId(row)}>
                    {(row, index) => {
                      const date = () => row()[props.dateKey];
                      const entry = enter();
                      return (
                        <li
                          data-row-id={props.getRowId(row())}
                          class={cn("relative pb-5 pl-6 last:pb-0", entry && LIST_ENTRY_CLASS)}
                          style={entry}
                        >
                          <Show when={index() < group().rows.length - 1}>
                            <span
                              aria-hidden="true"
                              class="absolute -bottom-2.5 left-1 top-2.5 w-px -translate-x-1/2 bg-border"
                            />
                          </Show>
                          <span
                            aria-hidden="true"
                            class="absolute left-0 top-1.5 size-2 rounded-full bg-muted-foreground"
                          />
                          <div class="text-sm font-medium">
                            <RecordFieldValue row={row()} field={props.titleKey} />
                          </div>
                          <Show
                            when={date() instanceof Date ? (date() as Date) : undefined}
                            fallback={
                              <Show when={date() !== null && date() !== undefined}>
                                <span class="block text-xs text-muted-foreground">
                                  <RecordValue value={date()} />
                                </span>
                              </Show>
                            }
                          >
                            {(value) => (
                              // A date-only value is its heading's day; an instant adds its time.
                              <Show when={!dateOnly(props.dateKey)}>
                                <time
                                  class="block text-xs tabular-nums text-muted-foreground"
                                  datetime={value().toISOString()}
                                  title={dateText(value(), false)}
                                >
                                  {timeText(value())}
                                </time>
                              </Show>
                            )}
                          </Show>
                          <Show when={props.descriptionKey}>
                            {(key) => (
                              <p class="mt-1 text-sm text-muted-foreground">
                                <RecordFieldValue row={row()} field={key()} />
                              </p>
                            )}
                          </Show>
                        </li>
                      );
                    }}
                  </For>
                </ol>
              </div>
            )}
          </For>
        </div>
      </Show>
    </DateOnlyFields>
  );
};

export { RecordTimeline };
export type { RecordTimelineProps };
