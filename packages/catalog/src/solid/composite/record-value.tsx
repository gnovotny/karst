import type { JSX } from "@solidjs/web";
import { createContext, createMemo, For, Match, Show, Switch, useContext } from "solid-js";
import { dateOnlyValues, dateText } from "../lib/dates";
import { valueColor, type TagHue, type ValueColors } from "../../tag-palette";
import { recordHref } from "../record-routes";
import { Badge } from "../ui/badge";
import { FileView } from "./file-view";
import { isBlobValue, isTextList, numberText, shownText } from "./record-values";

/**
 * Enum value colors as `{ key, value, color }` entries, like `tones`: a stored key, one of its
 * values and that value's palette hue, as field metadata supplies them (a schema's enum `colors`
 * resolved for every value).
 */
export type RecordColors<T extends object = Readonly<Record<string, unknown>>> = readonly {
  readonly key: keyof T & string;
  readonly value: string;
  readonly color: TagHue;
}[];

/**
 * Each number field's digits after the decimal point by stored key, as field metadata supplies
 * them (a schema's number `decimals`), such as `{ price: 2 }`.
 */
export type RecordDecimals<T extends object = Readonly<Record<string, unknown>>> = {
  readonly [K in keyof T & string]?: number;
};

/** The hue `colors` gives `value` of field `key`; undefined for a value without one. */
export const recordValueColor = <T extends object>(
  colors: RecordColors<T> | undefined,
  key: keyof T & string,
  value: unknown,
): TagHue | undefined =>
  typeof value === "string"
    ? colors?.find((entry) => entry.key === key && entry.value === value)?.color
    : undefined;

/**
 * A list's values in the order of `colors`, which lists a multiple enum's values as declared; a
 * value it does not list (no hue) follows, in its stored order (the sort is stable).
 */
const declaredOrder = (values: readonly string[], colors: ValueColors | undefined): string[] => {
  const position = (value: string): number => {
    const index = colors?.findIndex((entry) => entry.value === value) ?? -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...values].sort((left, right) => position(left) - position(right));
};

/**
 * Shared record rendering; a boolean shows "Yes" or "No" (`shownText`), sorting and tones read
 * `recordText` instead. A `label` replaces the value's
 * text (a relationship id shows its related record's title); an `href` wraps the content in a link;
 * a `color` shows a present value as a Badge in that hue. An array of text, such as a multiple
 * enum's values or a json field's list, shows as a row of Badges, each in its hue from `colors`
 * and in their order, and an empty one as nothing; the row wraps, except in a `DataTable` cell,
 * which keeps it on one line.
 */
export const RecordValue = (props: {
  readonly value: unknown;
  /** Text shown instead of the value, such as a `labels: true` read's `_labels[key].label`. */
  readonly label?: unknown;
  /** Wraps the value in a link, such as `recordHref(entry.collection, { [entry.field ?? "id"]: entry.label, id: value })`. */
  readonly href?: string;
  /** Shows a present value as a Badge in this palette hue, such as an enum value's color. */
  readonly color?: TagHue;
  /**
   * Hues as `{ value, color }` for an array of text, such as a multiple enum's in declared order:
   * each item shows as a Badge in its hue, in this order, unlisted items last.
   */
  readonly colors?: ValueColors;
  /** A number's digits after the decimal point, such as a price's 2: 5.2 shows "5.20". */
  readonly decimals?: number;
}): JSX.Element => {
  const text = () =>
    props.label !== undefined ? (
      shownText(props.label)
    ) : isBlobValue(props.value) ? (
      <FileView value={props.value} />
    ) : typeof props.value === "number" ? (
      numberText(props.value, props.decimals)
    ) : (
      shownText(props.value)
    );
  const list = (): readonly string[] | undefined =>
    props.label === undefined && isTextList(props.value) && props.value.length > 0
      ? props.value
      : undefined;
  const content = () => (
    <Switch fallback={text()}>
      <Match when={list()}>
        {(values) => (
          <span
            data-slot="record-value-badges"
            class="inline-flex max-w-full flex-wrap gap-1 align-middle"
          >
            <For each={declaredOrder(values(), props.colors)}>
              {(value) => (
                <Badge variant="secondary" color={valueColor(props.colors, value)} class="shrink-0">
                  {value}
                </Badge>
              )}
            </For>
          </span>
        )}
      </Match>
      <Match when={props.color !== undefined && props.value !== null && props.value !== undefined}>
        <Badge color={props.color}>{text()}</Badge>
      </Match>
    </Switch>
  );
  return (
    <Show when={props.href} fallback={content()}>
      {(href) => (
        <a
          href={href()}
          class="rounded-xs underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {content()}
        </a>
      )}
    </Show>
  );
};

/** One relationship's entry in a `labels: true` read's `_labels`, keyed by stored key. */
type RecordLabelEntry = {
  readonly label: unknown;
  readonly collection: string;
  /** The related record's title field, when the label is its value. */
  readonly field?: string;
};

/** `row._labels[key]`; undefined for rows read without labels, such as optimistic rows before refetch. */
const recordLabelEntry = (
  row: object | null | undefined,
  key: string,
): RecordLabelEntry | undefined =>
  (
    row as
      | { readonly _labels?: Readonly<Record<string, RecordLabelEntry | undefined>> }
      | null
      | undefined
  )?._labels?.[key];

/**
 * Internal: whether a field of the surrounding list holds days (`dateOnlyValues` over its column),
 * so an instant at UTC midnight among others keeps its time.
 */
export const DateOnlyFields = createContext<((field: string) => boolean) | null>(null);

/** Per-field `dateOnlyValues` over `rows`, each field decided once per data change. */
export function createDateOnlyFields<T extends object>(
  rows: () => readonly T[],
): (field: string) => boolean {
  const decided = createMemo(() => (rows(), new Map<string, boolean>()));
  return (field) => {
    const cache = decided();
    let dateOnly = cache.get(field);
    if (dateOnly === undefined) {
      dateOnly = dateOnlyValues(rows().map((row) => (row as Record<string, unknown>)[field]));
      cache.set(field, dateOnly);
    }
    return dateOnly;
  };
}

/** The value record composites sort and search `row[key]` by: its label when the row carries one. */
export const recordSortValue = <T extends object>(row: T, key: keyof T & string): unknown =>
  recordLabelEntry(row, key)?.label ?? row[key];

/**
 * `row[field]` through RecordValue, labelled from the row's `_labels[field]` entry and linked to the
 * related record's page when its collection has one. Without an entry it renders the raw value,
 * as a colored Badge when `colors` holds a hue for it (a multiple enum's values as Badges in the
 * order `colors` lists its field's values), and a number with the digits `decimals` gives its
 * field. `linked: false` keeps the label but drops the link (content already inside a link).
 */
export const RecordFieldValue = <T extends object>(props: {
  readonly row: T | null | undefined;
  readonly field: keyof T & string;
  readonly linked?: boolean;
  readonly colors?: RecordColors<T>;
  readonly decimals?: RecordDecimals<T>;
}): JSX.Element => {
  const entry = () => recordLabelEntry(props.row, props.field);
  const dateOnly = useContext(DateOnlyFields);
  const value = (): unknown => props.row?.[props.field];
  // A date in a list reads as its column decides.
  const label = (): unknown => {
    const shown = value();
    return (
      entry()?.label ??
      (dateOnly !== null && shown instanceof Date
        ? dateText(shown, dateOnly(props.field))
        : undefined)
    );
  };
  return (
    <RecordValue
      value={value()}
      label={label()}
      href={
        props.linked === false || entry() === undefined
          ? undefined
          : recordHref(entry()!.collection, {
              [entry()!.field ?? "id"]: entry()!.label,
              id: props.row![props.field],
            })
      }
      color={
        entry() === undefined
          ? recordValueColor(props.colors, props.field, props.row?.[props.field])
          : undefined
      }
      colors={
        isTextList(value())
          ? props.colors?.flatMap((entry) =>
              entry.key === props.field ? [{ value: entry.value, color: entry.color }] : [],
            )
          : undefined
      }
      decimals={props.decimals?.[props.field]}
    />
  );
};
