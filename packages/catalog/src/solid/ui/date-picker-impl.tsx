import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  untrack,
} from "solid-js";

import * as CalendarPrimitive from "@kobalte/core/calendar";
import * as DateFieldPrimitive from "@kobalte/core/date-field";
import * as DatePickerPrimitive from "@kobalte/core/date-picker";
import { I18nProvider } from "@kobalte/core/i18n";
import * as SelectPrimitive from "@kobalte/core/select";

import {
  DATE_LOCALE,
  isoDayToLocalDate,
  localDateToIsoDay,
  navButtonClass,
  weekdayHeadClass,
} from "../lib/dates";
import { cn, TOP_LAYER } from "../lib/utils";
import { buttonVariants } from "./button";
import { Select, SelectItem, SelectTrigger, SelectValue } from "./select";

/** An inclusive day range; both ends are ISO days (`YYYY-MM-DD`). */
export interface DateRange {
  readonly start: string;
  readonly end: string;
}

/** What a calendar selects and how it reports it. Days are ISO day strings (`YYYY-MM-DD`). */
export type DateSelectionProps =
  | {
      mode?: "single";
      value?: string | null;
      defaultValue?: string | null;
      onChange?: (value: string | null) => void;
    }
  | {
      mode: "multiple";
      value?: readonly string[];
      defaultValue?: readonly string[];
      onChange?: (value: string[]) => void;
    }
  | {
      mode: "range";
      value?: DateRange | null;
      defaultValue?: DateRange | null;
      onChange?: (value: DateRange | null) => void;
    };

type Mode = "single" | "multiple" | "range";
type LocalRange = { start: Date; end: Date };
type LocalSelection = Date | Date[] | LocalRange | null;
type DaySelection = string | string[] | DateRange | null;

export type CalendarProps = DateSelectionProps & {
  /** Months shown side by side; defaults to 1. */
  months?: number;
  /** Earliest selectable day (`YYYY-MM-DD`). */
  min?: string;
  /** Latest selectable day (`YYYY-MM-DD`). */
  max?: string;
  disabled?: boolean;
  readOnly?: boolean;
  "aria-label"?: string;
  class?: string;
};

export type DatePickerProps = DateSelectionProps & {
  label?: string;
  /** Text shown in multiple mode while no day is selected. */
  placeholder?: string;
  months?: number;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  /** Submits the selection with an owning form: `YYYY-MM-DD`, comma-joined days, or `start/end`. */
  name?: string;
  class?: string;
};

function localDay(day: string, owner: string): Date {
  const date = isoDayToLocalDate(day);
  if (date === undefined) throw new Error(`${owner}: "${day}" is not a YYYY-MM-DD calendar day`);
  return date;
}

function toLocal(
  mode: Mode,
  value: DaySelection | readonly string[] | undefined,
  owner: string,
): LocalSelection | undefined {
  if (value === undefined || value === null) return value;
  if (mode === "multiple") return (value as readonly string[]).map((day) => localDay(day, owner));
  if (mode === "range") {
    const range = value as DateRange;
    return { start: localDay(range.start, owner), end: localDay(range.end, owner) };
  }
  return localDay(value as string, owner);
}

function toDays(mode: Mode, value: LocalSelection | undefined): DaySelection {
  if (value === undefined || value === null) return mode === "multiple" ? [] : null;
  if (mode === "multiple") return (value as Date[]).map(localDateToIsoDay);
  if (mode === "range") {
    const range = value as Partial<LocalRange>;
    return range.start && range.end
      ? { start: localDateToIsoDay(range.start), end: localDateToIsoDay(range.end) }
      : null;
  }
  return localDateToIsoDay(value as Date);
}

function firstSelected(value: LocalSelection | undefined): Date | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value[0];
  return value.start;
}

function today(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function clampDate(date: Date, min: Date | undefined, max: Date | undefined): Date {
  if (min !== undefined && date < min) return min;
  if (max !== undefined && date > max) return max;
  return date;
}

/** `date` moved to `year`/`month`, keeping its day where the month has it. */
function withMonth(date: Date, year: number, month: number): Date {
  const last = new Date(year, month + 1, 0).getDate();
  const next = new Date(date);
  next.setFullYear(year, month, Math.min(date.getDate(), last));
  return next;
}

/**
 * Controlled-or-uncontrolled selection in Kobalte's local `Date`s. A controlled `value` wins; an
 * omitted one leaves the selection to the component, seeded from `defaultValue`.
 */
function createSelection(props: DateSelectionProps, owner: string) {
  const mode = (): Mode => props.mode ?? "single";
  const [own, setOwn] = createSignal<LocalSelection | undefined>(
    untrack(() => toLocal(mode(), props.defaultValue, owner)),
  );
  const controlled = createMemo(() => toLocal(mode(), props.value, owner));
  const value = () => (props.value !== undefined ? controlled() : own()) ?? null;
  const change = (next: LocalSelection | undefined) => {
    setOwn(next ?? null);
    (props.onChange as ((value: DaySelection) => void) | undefined)?.(toDays(mode(), next));
  };
  return { mode, value, change };
}

function ChevronIcon(props: { direction: "left" | "right" }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4"
      aria-hidden="true"
    >
      <path d={props.direction === "left" ? "M15 6l-6 6l6 6" : "M9 6l6 6l-6 6"} />
    </svg>
  );
}

export function CalendarIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4"
      aria-hidden="true"
    >
      <path d="M4 7a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12z" />
      <path d="M16 3v4" />
      <path d="M8 3v4" />
      <path d="M4 11h16" />
    </svg>
  );
}

/**
 * One header Select. Its listbox renders inside the calendar instead of a portal: Kobalte's range
 * calendar commits a half-picked range on any interaction outside its root, which a portalled
 * listbox would be.
 */
function JumpSelect(props: {
  label: string;
  options: string[];
  value: string;
  text: (option: string) => string;
  onChange: (option: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select<string>
      options={props.options}
      value={props.value}
      onChange={(option) => {
        if (option !== null) props.onChange(option);
      }}
      disabled={props.disabled}
      disallowEmptySelection
      gutter={4}
      itemComponent={(item) => (
        <SelectItem item={item.item}>{props.text(item.item.rawValue)}</SelectItem>
      )}
    >
      <SelectTrigger aria-label={props.label} class="h-7 w-auto gap-1 px-2 text-sm font-medium">
        <SelectValue<string>>{(state) => props.text(state.selectedOption())}</SelectValue>
      </SelectTrigger>
      <SelectPrimitive.Content
        class="relative z-50 min-w-32 overflow-hidden rounded-[calc(var(--radius)-1px)] bg-popover text-popover-foreground ring-1 ring-input dark:shadow-md outline-none origin-[var(--kb-select-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] slide-in-from-top-[6px] duration-120 ease-out"
        {...TOP_LAYER}
      >
        <SelectPrimitive.Listbox class="m-0 max-h-64 overflow-y-auto p-1" />
      </SelectPrimitive.Content>
    </Select>
  );
}

interface CalendarPanelProps {
  months: number;
  range: boolean;
  focused: Date;
  onFocus: (date: Date) => void;
  min?: Date;
  max?: Date;
  disabled?: boolean;
}

/** Header (prev, month and year Selects, next) and month grids; renders inside a Kobalte calendar root. */
function CalendarPanel(props: CalendarPanelProps) {
  const monthName = new Intl.DateTimeFormat(DATE_LOCALE, { month: "long" });
  const months = Array.from({ length: 12 }, (_, month) => String(month));
  const focusedYear = createMemo(() => props.focused.getFullYear());
  const focusedMonth = createMemo(() => props.focused.getMonth());
  const years = createMemo(() => {
    const current = new Date().getFullYear();
    const first = Math.min(props.min?.getFullYear() ?? current - 100, focusedYear());
    const last = Math.max(props.max?.getFullYear() ?? current + 50, focusedYear());
    return Array.from({ length: last - first + 1 }, (_, index) => String(first + index));
  });
  const jump = (year: number, month: number) => {
    if (year === focusedYear() && month === focusedMonth()) return;
    props.onFocus(clampDate(withMonth(props.focused, year, month), props.min, props.max));
  };
  const offsets = () =>
    Array.from({ length: Math.max(1, Math.floor(props.months)) }, (_, index) => index);
  return (
    <div class="space-y-3">
      <CalendarPrimitive.Header class="flex items-center justify-between gap-2">
        <CalendarPrimitive.PrevTrigger
          class={cn(buttonVariants({ variant: "outline" }), navButtonClass)}
        >
          <ChevronIcon direction="left" />
        </CalendarPrimitive.PrevTrigger>
        <div class="flex items-center gap-1">
          <JumpSelect
            label="Month"
            options={months}
            value={String(focusedMonth())}
            disabled={props.disabled}
            text={(month) => monthName.format(new Date(2000, Number(month), 1))}
            onChange={(month) => jump(focusedYear(), Number(month))}
          />
          <JumpSelect
            label="Year"
            options={years()}
            value={String(focusedYear())}
            disabled={props.disabled}
            text={(year) => year}
            onChange={(year) => jump(Number(year), focusedMonth())}
          />
        </div>
        <CalendarPrimitive.NextTrigger
          class={cn(buttonVariants({ variant: "outline" }), navButtonClass)}
        >
          <ChevronIcon direction="right" />
        </CalendarPrimitive.NextTrigger>
      </CalendarPrimitive.Header>
      <Show when={offsets().length > 1}>
        <CalendarPrimitive.Heading class="text-center text-sm font-medium" />
      </Show>
      <div class="flex flex-col gap-4 sm:flex-row">
        <For each={offsets()}>
          {(offset) => (
            <CalendarPrimitive.Grid class="w-full border-collapse" offset={{ months: offset }}>
              <CalendarPrimitive.GridHeader>
                <CalendarPrimitive.GridHeaderRow class="flex">
                  {(weekDay) => (
                    <CalendarPrimitive.GridHeaderCell class={cn("w-8 flex-1", weekdayHeadClass)}>
                      {weekDay()}
                    </CalendarPrimitive.GridHeaderCell>
                  )}
                </CalendarPrimitive.GridHeaderRow>
              </CalendarPrimitive.GridHeader>
              <CalendarPrimitive.GridBody>
                {(weekIndex) => (
                  <CalendarPrimitive.GridBodyRow weekIndex={weekIndex()} class="mt-2 flex w-full">
                    {(date) => (
                      <CalendarPrimitive.GridBodyCell
                        date={date()!}
                        class="flex-1 p-0 text-center text-sm"
                      >
                        <CalendarPrimitive.GridBodyCellTrigger
                          class={cn(
                            buttonVariants({ variant: "ghost" }),
                            "size-8 w-full cursor-pointer select-none p-0 font-normal",
                            "data-[today]:bg-accent data-[today]:text-accent-foreground",
                            "data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[selected]:hover:bg-primary data-[selected]:hover:text-primary-foreground",
                            props.range &&
                              "[&[data-selected]:not([data-selection-start]):not([data-selection-end])]:bg-accent [&[data-selected]:not([data-selection-start]):not([data-selection-end])]:text-accent-foreground",
                            "data-[outside-month]:text-muted-foreground data-[outside-month]:opacity-50",
                            "data-[disabled]:pointer-events-none data-[disabled]:text-muted-foreground data-[disabled]:opacity-50",
                            "data-[unavailable]:line-through",
                          )}
                        />
                      </CalendarPrimitive.GridBodyCell>
                    )}
                  </CalendarPrimitive.GridBodyRow>
                )}
              </CalendarPrimitive.GridBody>
            </CalendarPrimitive.Grid>
          )}
        </For>
      </div>
    </div>
  );
}

/** The calendar's focused day, which the month and year Selects move; starts at the selection or today. */
function createFocus(
  selected: () => Date | undefined,
  min: () => Date | undefined,
  max: () => Date | undefined,
) {
  const [focused, setFocused] = createSignal(
    untrack(() => clampDate(selected() ?? today(), min(), max())),
  );
  return [focused, setFocused] as const;
}

/**
 * Moves the focused day to a selection set from outside the calendar. Focus controls the visible
 * months, so without this a value set after mount could stay out of view. Kobalte keeps the view
 * while focus stays inside it, so a selection already shown does not scroll.
 */
function followSelection(
  selection: { mode: () => Mode; value: () => LocalSelection },
  emitted: () => string | undefined,
  focus: (date: Date) => void,
  min: () => Date | undefined,
  max: () => Date | undefined,
) {
  createEffect(
    () => ({
      key: JSON.stringify(toDays(selection.mode(), selection.value())),
      first: firstSelected(selection.value()),
    }),
    ({ key, first }) => {
      if (first !== undefined && key !== emitted())
        focus(clampDate(first, untrack(min), untrack(max)));
    },
  );
}

/** Selects one day, several days or a range in an always-visible calendar (Kobalte Calendar). */
function Calendar(props: CalendarProps) {
  const selection = createSelection(props, "Calendar");
  const min = createMemo(() =>
    props.min === undefined ? undefined : localDay(props.min, "Calendar min"),
  );
  const max = createMemo(() =>
    props.max === undefined ? undefined : localDay(props.max, "Calendar max"),
  );
  const [focused, setFocused] = createFocus(() => firstSelected(selection.value()), min, max);
  // The last selection this calendar reported; picks made here are already in view.
  let emitted: string | undefined;
  const change = (next: LocalSelection | undefined) => {
    emitted = JSON.stringify(toDays(selection.mode(), next));
    selection.change(next);
  };
  followSelection(selection, () => emitted, setFocused, min, max);
  return (
    <I18nProvider locale={DATE_LOCALE}>
      <CalendarPrimitive.Root
        selectionMode={selection.mode() as "single"}
        value={selection.value() as Date | null}
        onChange={change as (value: Date) => void}
        visibleDuration={{ months: Math.max(1, Math.floor(props.months ?? 1)) }}
        minValue={min()}
        maxValue={max()}
        disabled={props.disabled}
        readOnly={props.readOnly}
        focusedValue={focused()}
        onFocusChange={setFocused}
        aria-label={props["aria-label"]}
        class={cn("w-fit rounded-md border p-3", props.class)}
      >
        <CalendarPanel
          months={props.months ?? 1}
          range={selection.mode() === "range"}
          focused={focused()}
          onFocus={setFocused}
          min={min()}
          max={max()}
          disabled={props.disabled}
        />
      </CalendarPrimitive.Root>
    </I18nProvider>
  );
}

/** The popover calendar of a Kobalte DatePicker; each open starts focused on the selection. */
export function DatePickerCalendar(props: {
  months: number;
  range: boolean;
  selected: Date | undefined;
  min?: Date;
  max?: Date;
}) {
  const [focused, setFocused] = createFocus(
    () => props.selected,
    () => props.min,
    () => props.max,
  );
  const KobalteCalendar = DatePickerPrimitive.Calendar as (props: {
    focusedValue: Date;
    onFocusChange: (date: Date) => void;
    children: JSX.Element;
  }) => JSX.Element;
  return (
    <KobalteCalendar focusedValue={focused()} onFocusChange={setFocused}>
      <CalendarPanel
        months={props.months}
        range={props.range}
        focused={focused()}
        onFocus={setFocused}
        min={props.min}
        max={props.max}
      />
    </KobalteCalendar>
  );
}

export const dateControlClass =
  "flex min-h-8 w-full items-center gap-2 rounded-md border border-input bg-card px-3 py-0.5 text-sm focus-within:border-ring data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42 data-[invalid]:border-destructive data-[invalid]:focus-within:ring-1 data-[invalid]:focus-within:ring-ring group-data-[invalid=true]/field:border-destructive group-data-[invalid=true]/field:focus-within:border-destructive group-data-[invalid=true]/field:focus-within:ring-1 group-data-[invalid=true]/field:focus-within:ring-ring";

export const dateTriggerClass =
  "ml-auto flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-42";

// The calendar enters as Popover does, and its month list as Select's. No exit animation: Kobalte
// unmounts both.
export const datePopoverClass =
  "z-50 w-auto origin-[var(--kb-popover-content-transform-origin)] rounded-[calc(var(--radius)-1px)] bg-popover p-3 text-popover-foreground ring-1 ring-input dark:shadow-md outline-none animate-in fade-in-0 zoom-in-[0.96] slide-in-from-top-[6px] duration-120 ease-out";

/** Renders one Kobalte DateField segment (day, month, year, hour, minute, or a separator). */
export function DateSegment(props: {
  segment: DateFieldPrimitive.DateSegment;
  register?: (element: HTMLElement) => void;
  autofocus?: boolean;
  errorMessageId?: string;
}) {
  return (
    <DateFieldPrimitive.Segment
      segment={props.segment}
      ref={(element: HTMLElement) => props.register?.(element)}
      autofocus={props.autofocus}
      aria-errormessage={props.segment.isEditable ? props.errorMessageId : undefined}
      class="rounded-sm px-0.5 tabular-nums outline-none focus:bg-accent focus:text-accent-foreground data-[placeholder]:text-muted-foreground"
    />
  );
}

/** Typed day entry as DateField segments, bound to one local `Date`. */
function DayField(props: {
  label: string;
  value: Date | undefined;
  onChange: (value: Date | undefined) => void;
  min?: Date;
  max?: Date;
  disabled?: boolean;
  required?: boolean;
}) {
  return (
    <DateFieldPrimitive.Root
      value={props.value}
      onChange={props.onChange as (value: Date) => void}
      minValue={props.min}
      maxValue={props.max}
      disabled={props.disabled}
      required={props.required}
      class="flex"
    >
      <DateFieldPrimitive.Input aria-label={props.label} class="flex items-center">
        {(segment) => <DateSegment segment={segment()} />}
      </DateFieldPrimitive.Input>
    </DateFieldPrimitive.Root>
  );
}

/** A field with a popover calendar (Kobalte DatePicker). Single and range modes take typed day segments. */
function DatePicker(props: DatePickerProps) {
  const selection = createSelection(props, "DatePicker");
  const min = createMemo(() =>
    props.min === undefined ? undefined : localDay(props.min, "DatePicker min"),
  );
  const max = createMemo(() =>
    props.max === undefined ? undefined : localDay(props.max, "DatePicker max"),
  );
  const label = () => props.label ?? "Date";
  const labelId = `${createUniqueId()}-label`;
  // Range ends are typed one at a time; a lone end stays here until the range is complete.
  const [rangeDraft, setRangeDraft] = createSignal<{ start?: Date; end?: Date }>({});
  const rangeEnd = (end: "start" | "end") => {
    const value = selection.value() as LocalRange | null;
    return value ? value[end] : rangeDraft()[end];
  };
  createEffect(selection.value, (value) => {
    if (value !== null) setRangeDraft({});
  });
  const typeRangeEnd = (end: "start" | "end", date: Date | undefined) => {
    const value = selection.value() as LocalRange | null;
    const draft = { ...(value ?? rangeDraft()), [end]: date };
    setRangeDraft(draft);
    if (draft.start && draft.end && draft.start <= draft.end)
      selection.change({ start: draft.start, end: draft.end });
    else if (value !== null) selection.change(null);
  };
  return (
    <I18nProvider locale={DATE_LOCALE}>
      <DatePickerPrimitive.Root
        selectionMode={selection.mode() as "single"}
        value={selection.value() as Date | null}
        onChange={selection.change as (value: Date) => void}
        visibleDuration={{ months: Math.max(1, Math.floor(props.months ?? 1)) }}
        minValue={min()}
        maxValue={max()}
        disabled={props.disabled}
        required={props.required}
        name={props.name}
        aria-labelledby={props.label ? labelId : undefined}
        class={cn("grid gap-2", props.class)}
      >
        {/* A plain label, not Kobalte's: Kobalte prepends its label to the trigger's name ("Due Open Due calendar"). */}
        <Show when={props.label}>
          <span id={labelId} class="text-xs font-medium">
            {props.label}
          </span>
        </Show>
        <DatePickerPrimitive.Anchor
          class={dateControlClass}
          data-disabled={props.disabled ? "" : undefined}
        >
          <Show when={selection.mode() === "single"}>
            <DayField
              label={label()}
              value={(selection.value() as Date | null) ?? undefined}
              onChange={(date) => selection.change(date ?? null)}
              min={min()}
              max={max()}
              disabled={props.disabled}
              required={props.required}
            />
          </Show>
          <Show when={selection.mode() === "range"}>
            <DayField
              label={`${label()} start`}
              value={rangeEnd("start")}
              onChange={(date) => typeRangeEnd("start", date)}
              min={min()}
              max={max()}
              disabled={props.disabled}
              required={props.required}
            />
            <span aria-hidden="true" class="text-muted-foreground">
              –
            </span>
            <DayField
              label={`${label()} end`}
              value={rangeEnd("end")}
              onChange={(date) => typeRangeEnd("end", date)}
              min={min()}
              max={max()}
              disabled={props.disabled}
              required={props.required}
            />
          </Show>
          <Show when={selection.mode() === "multiple"}>
            <DatePickerPrimitive.Value class="truncate data-[placeholder-shown]:text-muted-foreground">
              {props.placeholder ?? "Pick dates"}
            </DatePickerPrimitive.Value>
          </Show>
          <DatePickerPrimitive.Trigger
            class={dateTriggerClass}
            aria-label={`Open ${label()} calendar`}
          >
            <CalendarIcon />
          </DatePickerPrimitive.Trigger>
        </DatePickerPrimitive.Anchor>
        <DatePickerPrimitive.Portal>
          <DatePickerPrimitive.Content
            class={datePopoverClass}
            aria-label={`${label()} calendar`}
            {...TOP_LAYER}
          >
            <DatePickerCalendar
              months={props.months ?? 1}
              range={selection.mode() === "range"}
              selected={firstSelected(selection.value())}
              min={min()}
              max={max()}
            />
          </DatePickerPrimitive.Content>
        </DatePickerPrimitive.Portal>
      </DatePickerPrimitive.Root>
    </I18nProvider>
  );
}

export { Calendar, DatePicker };
