// A month or a week of events: a list of events per day, in a month three to a cell and the rest
// behind "+N more", in a week every one; Monday weeks, past days without a fill, and a narrow
// container turning the period into a list of its own days. The header takes DatePicker's look
// (`../ui/date-picker-impl` `CalendarPanel`): outline chevrons at half opacity around the period's
// name, small muted weekday heads. Deliberately no day view, no time grid, no Upcoming aside, no run
// statuses or avatars; a day is a heading, not a button.
import ChevronLeftIcon from "@lucide/solid/icons/chevron-left";
import ChevronRightIcon from "@lucide/solid/icons/chevron-right";
import { Dynamic, type JSX } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  Errored,
  For,
  isPending,
  Loading,
  Show,
  untrack,
} from "solid-js";

import {
  addDays,
  bucketText,
  DATE_LOCALE,
  dateOnlyValues,
  isoDayToUtcDate,
  localDateToIsoDay,
  monthGrid,
  navButtonClass,
  shownDay,
  timeText,
  WEEKDAY_NAMES,
  weekdayHeadClass,
  weekStart,
} from "../lib/dates";
import { cn } from "../lib/utils";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { EmptyState } from "./empty-state";
import { ErrorState } from "./error-state";
import { LoadingState } from "./loading-state";
import { recordSortValue } from "./record-value";
import { shownText } from "./record-values";

/** A month grid, or the seven days of one Monday week. */
type CalendarView = "month" | "week";

/** The days a calendar shows: the first and the last, `YYYY-MM-DD`, at most 42. */
type CalendarRange = { readonly from: string; readonly to: string };

type EventCalendarProps<T extends object> = {
  /** The events, every one passed at once; or `load`. */
  readonly data?: readonly T[];
  /**
   * The events of the shown days, read again when the person moves to other days, such as a
   * server read of that range; shown under a loading state while the first answer is pending.
   */
  readonly load?: (range: CalendarRange) => Promise<readonly T[]> | readonly T[];
  readonly getRowId: (row: T) => string;
  /** The event's day: a `Date`, an ISO instant or an ISO day. */
  readonly dateKey: keyof T & string;
  readonly titleKey: keyof T & string;
  /**
   * The dates are days, not instants: each shows on its own day in every time zone, without a time.
   * Default: decided over the column, days when every date is UTC midnight.
   */
  readonly dateOnly?: boolean;
  /** An event's link target; the event is a link when it returns a string. */
  readonly eventHref?: (row: T) => string | undefined;
  /** Clicking an event without a link, such as selecting its record. */
  readonly onOpen?: (rowId: string) => void;
  /** The event marked as selected. */
  readonly selectedId?: string;
  /** The view shown first; default month. The person switches between month and week. */
  readonly initialView?: CalendarView;
  /** A day `YYYY-MM-DD` (or a month `YYYY-MM`, its first day) whose month or week shows first; default today. */
  readonly initialDate?: string;
  /** Shown over a month or week none of whose days has an event; default "No events this month." or "No events this week." */
  readonly emptyText?: string;
  readonly class?: string;
};

/** A month's day cell lists this many events; the rest are behind "+N more". A week's lists all. */
const DAY_CELL_LIMIT = 3;

const longDayText = new Intl.DateTimeFormat(DATE_LOCALE, {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});
const shortWeekday = new Intl.DateTimeFormat(DATE_LOCALE, { weekday: "short", timeZone: "UTC" });
const utc = (day: string) => isoDayToUtcDate(day) ?? new Date(0);
/** The month `YYYY-MM` before or after `month`. */
const stepMonth = (month: string, by: -1 | 1) =>
  addDays(`${month}-01`, by === 1 ? 32 : -1).slice(0, 7);

/** A date value as a `Date`: an ISO day is UTC midnight, its stored form. */
function eventDate(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value !== "string") return undefined;
  const day = isoDayToUtcDate(value);
  if (day !== undefined) return day;
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? undefined : instant;
}

type CalendarEvent<T> = {
  readonly id: string;
  readonly row: T;
  readonly title: string;
  readonly at: Date;
};

/** The day `initialDate` names: a real day, or the first of a real month; else undefined. */
function initialDay(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const day = /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? `${value}-01` : value;
  return isoDayToUtcDate(day) === undefined ? undefined : day;
}

/**
 * A read-only month or week of events from records, with a Month and Week switch, previous, next
 * and Today.
 */
const EventCalendar = <T extends object>(props: EventCalendarProps<T>): JSX.Element => {
  const today = () => localDateToIsoDay(new Date());
  // The props only seed the view and the day: after that, the person moves them. The day is any
  // day of the shown period.
  const [view, setView] = createSignal<CalendarView>(
    untrack(() => (props.initialView === "week" ? "week" : "month")),
  );
  const [day, setDay] = createSignal(untrack(() => initialDay(props.initialDate)) ?? today());
  const month = () => day().slice(0, 7);
  const days = createMemo(() =>
    view() === "month"
      ? monthGrid(month()).flat()
      : Array.from({ length: 7 }, (_, i) => addDays(weekStart(day()), i)),
  );
  const range = createMemo(
    (): CalendarRange => ({ from: days()[0]!, to: days()[days().length - 1]! }),
    { equals: (left, right) => left.from === right.from && left.to === right.to },
  );
  // An undefined load shows no days.
  const rows = createMemo((): readonly T[] | undefined | Promise<readonly T[]> =>
    props.load === undefined ? (props.data ?? []) : props.load(range()),
  );
  const events = createMemo(() => {
    const dated = (rows() ?? []).flatMap((row) => {
      const at = eventDate(row[props.dateKey]);
      return at === undefined ? [] : [{ row, at }];
    });
    const dateOnly = props.dateOnly ?? dateOnlyValues(dated.map((entry) => entry.at));
    const byDay = new Map<string, CalendarEvent<T>[]>();
    for (const { row, at } of dated) {
      const event = {
        id: props.getRowId(row),
        row,
        title: shownText(recordSortValue(row, props.titleKey)),
        at,
      };
      const day = shownDay(at, dateOnly);
      const list = byDay.get(day);
      if (list) list.push(event);
      else byDay.set(day, [event]);
    }
    for (const list of byDay.values())
      list.sort((left, right) => +left.at - +right.at || left.title.localeCompare(right.title));
    return { byDay, dateOnly };
  });
  const outside = (shown: string) => view() === "month" && !shown.startsWith(month());
  const periodEmpty = () => !days().some((shown) => !outside(shown) && events().byDay.has(shown));
  const cellLimit = () => (view() === "month" ? DAY_CELL_LIMIT : Number.POSITIVE_INFINITY);

  const showsToday = () =>
    view() === "month" ? month() === today().slice(0, 7) : weekStart(day()) === weekStart(today());
  const periodName = () =>
    view() === "month" ? bucketText(month(), "month") : bucketText(weekStart(day()), "week");
  // A week steps from its Monday, so the day stays in the shown week's first month for Month.
  const step = (by: -1 | 1) =>
    setDay((current) =>
      view() === "month"
        ? `${stepMonth(current.slice(0, 7), by)}-01`
        : addDays(weekStart(current), 7 * by),
    );
  // A month that holds today opens on today's week.
  const switchTo = (next: CalendarView) => {
    if (next === view()) return;
    if (next === "week" && showsToday()) setDay(today());
    setView(next);
  };
  let heading: HTMLHeadingElement | undefined;

  const chip = (event: CalendarEvent<T>) => (
    <EventChip
      event={event}
      dateOnly={events().dateOnly}
      href={props.eventHref?.(event.row)}
      selected={props.selectedId === event.id}
      onOpen={props.onOpen}
    />
  );

  return (
    <section
      data-slot="event-calendar"
      data-view={view()}
      aria-label={periodName()}
      class={cn("@container grid min-w-0 gap-3", props.class)}
    >
      <div class="flex flex-wrap items-center gap-2">
        <IconButton
          variant="outline"
          class={navButtonClass}
          label={`Previous ${view()}`}
          onClick={() => step(-1)}
        >
          <ChevronLeftIcon />
        </IconButton>
        <h2
          ref={heading}
          tabindex={-1}
          class="m-0 min-w-36 text-center text-sm font-medium tabular-nums outline-none"
          aria-live="polite"
        >
          {periodName()}
        </h2>
        <IconButton
          variant="outline"
          class={navButtonClass}
          label={`Next ${view()}`}
          onClick={() => step(1)}
        >
          <ChevronRightIcon />
        </IconButton>
        <Button
          variant="outline"
          size="xs"
          class="ms-1"
          disabled={showsToday()}
          onClick={() => {
            setDay(today());
            // Today disables itself: focus goes to the period's name, not to the page.
            heading?.focus();
          }}
        >
          Today
        </Button>
        <ToggleGroup
          multiple={false}
          size="sm"
          variant="outline"
          class="ms-auto"
          aria-label="View"
          value={view()}
          onChange={(next: string | null) => {
            if (next === "month" || next === "week") switchTo(next);
          }}
        >
          <ToggleGroupItem value="month">Month</ToggleGroupItem>
          <ToggleGroupItem value="week">Week</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {/* A failed load replaces the days, under the header; Try again reads them again. */}
      <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
        <Loading fallback={<LoadingState shape="month" />}>
          {/* Busy while a move's days load: the frame holds the days shown before it. */}
          <Show when={rows() !== undefined}>
            <div
              class="relative grid min-w-0 gap-1"
              aria-busy={isPending(() => rows()) ? "true" : undefined}
            >
              {/* Each head starts where its day's number starts: the cell's border and padding. */}
              <div
                class={cn("hidden grid-cols-7 gap-1 @[40rem]:grid", weekdayHeadClass)}
                aria-hidden="true"
              >
                <For each={WEEKDAY_NAMES}>{(name) => <span class="px-2">{name}</span>}</For>
              </div>
              {/* A narrow container lists the period's own days, each naming its weekday again. */}
              <ol class="m-0 grid list-none grid-cols-1 gap-1 p-0 @[40rem]:grid-cols-7">
                <For each={days()}>
                  {(day) => {
                    const dayEvents = () => events().byDay.get(day) ?? [];
                    const hidden = () => Math.max(0, dayEvents().length - cellLimit());
                    const isToday = () => day === today();
                    return (
                      <li
                        data-day={day}
                        aria-current={isToday() ? "date" : undefined}
                        class={cn(
                          "grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] content-start items-start gap-1 rounded-lg border bg-card p-1.5 @[40rem]:min-h-28 @[40rem]:grid-cols-1",
                          day < today() && "bg-transparent",
                          outside(day) && "hidden border-border/60 bg-transparent @[40rem]:grid",
                          isToday() && "border-primary",
                        )}
                      >
                        <h3
                          class={cn(
                            "m-0 flex items-center gap-1.5 px-0.5 text-sm font-normal text-muted-foreground",
                            outside(day) && "opacity-50",
                          )}
                        >
                          <span class="sr-only">{longDayText.format(utc(day))}</span>
                          <span class="@[40rem]:hidden" aria-hidden="true">
                            {shortWeekday.format(utc(day))}
                          </span>
                          <span
                            aria-hidden="true"
                            class={cn(
                              "grid h-6 min-w-6 place-items-center rounded-md px-1 font-semibold text-foreground tabular-nums",
                              outside(day) && "font-normal text-muted-foreground",
                              isToday() && "bg-accent text-accent-foreground",
                            )}
                          >
                            {Number(day.slice(8))}
                          </span>
                        </h3>
                        <div class="col-start-2 grid min-w-0 gap-0.5 @[40rem]:col-start-1">
                          <Show when={dayEvents().length > 0}>
                            <ul class="m-0 grid min-w-0 list-none grid-cols-[minmax(0,1fr)] gap-0.5 p-0">
                              <For each={dayEvents().slice(0, cellLimit())}>
                                {(event) => <li class="min-w-0">{chip(event)}</li>}
                              </For>
                            </ul>
                          </Show>
                          <Show when={hidden() > 0}>
                            <Popover>
                              <PopoverTrigger
                                as={Button}
                                variant="ghost"
                                size="xs"
                                class="justify-self-start text-muted-foreground"
                                aria-label={`+${hidden()} more: all ${dayEvents().length} events on ${longDayText.format(utc(day))}`}
                              >
                                +{hidden()} more
                              </PopoverTrigger>
                              <PopoverContent class="grid w-64 gap-2">
                                <PopoverTitle class="text-sm font-medium">
                                  {longDayText.format(utc(day))}
                                </PopoverTitle>
                                <ul class="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-0.5 p-0">
                                  <For each={dayEvents()}>
                                    {(event) => <li class="min-w-0">{chip(event)}</li>}
                                  </For>
                                </ul>
                              </PopoverContent>
                            </Popover>
                          </Show>
                        </div>
                      </li>
                    );
                  }}
                </For>
              </ol>
              {/* An empty period keeps its days on screen under the message. */}
              <Show when={periodEmpty()}>
                <div class="pointer-events-none absolute inset-0 grid place-items-center p-4">
                  <EmptyState
                    title={props.emptyText ?? `No events this ${view()}.`}
                    class="rounded-xl border bg-card px-6 py-4 shadow-sm"
                  />
                </div>
              </Show>
            </div>
          </Show>
        </Loading>
      </Errored>
    </section>
  );
};

/**
 * One event on one line: a dot, its time (instants only) and its title. A wide cell shows the time;
 * a narrow one keeps the title and drops the time, and the list of days shows it again.
 */
function EventChip<T>(props: {
  event: CalendarEvent<T>;
  dateOnly: boolean;
  href: string | undefined;
  selected: boolean;
  onOpen: ((rowId: string) => void) | undefined;
}): JSX.Element {
  const label = () =>
    props.dateOnly ? props.event.title : `${timeText(props.event.at)} ${props.event.title}`;
  const onOpen = props.onOpen;
  // A link, a button that opens the event, or plain text.
  const kind = props.href !== undefined ? "a" : onOpen !== undefined ? "button" : "span";
  return (
    <Dynamic
      component={kind === "button" ? Button : kind}
      {...(kind === "button" ? { variant: "unstyled", size: null } : {})}
      href={props.href}
      data-event={props.event.id}
      aria-label={kind === "span" ? undefined : label()}
      title={kind === "span" ? label() : undefined}
      aria-current={kind !== "span" && props.selected ? "true" : undefined}
      onClick={onOpen === undefined ? undefined : () => onOpen(props.event.id)}
      class={cn(
        "flex w-full min-w-0 items-center justify-start gap-1.5 rounded-sm bg-secondary px-1.5 py-1 text-start text-sm font-normal transition-colors duration-120 ease-out",
        kind !== "span" &&
          "hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        props.selected && "bg-accent text-accent-foreground ring-1 ring-ring",
      )}
    >
      <span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
      <Show when={!props.dateOnly}>
        <span class="hidden shrink-0 text-muted-foreground tabular-nums @max-[40rem]:inline @[80rem]:inline">
          {timeText(props.event.at)}
        </span>
      </Show>
      <span class="min-w-0 truncate">{props.event.title}</span>
    </Dynamic>
  );
}

export { EventCalendar };
export type { CalendarRange, CalendarView, EventCalendarProps };
