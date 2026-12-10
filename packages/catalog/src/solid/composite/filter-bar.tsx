import type { JSX } from "@solidjs/web";
import {
  Errored,
  For,
  Loading,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  flush,
  onSettled,
  untrack,
} from "solid-js";
import CheckIcon from "@lucide/solid/icons/check";
import ChevronDownIcon from "@lucide/solid/icons/chevron-down";
import SearchIcon from "@lucide/solid/icons/search";

import { valueColor, type TagHue, type ValueColors } from "../../tag-palette";
import {
  addDays,
  dayRangeText,
  isoDayToLocalDate,
  isoDayToUtcDate,
  localDateToIsoDay,
} from "../lib/dates";
import { LIST_OVER } from "../lib/choice-list";
import { focusLost } from "../lib/focus-return";
import { cn } from "../lib/utils";
import { badgeVariants } from "../ui/badge";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import {
  NumberField,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldLabel,
} from "../ui/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { TextField, TextFieldInput } from "../ui/text-field";
import { Toggle } from "../ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { ErrorState } from "./error-state";

/**
 * One condition of a preset: one field in the bar's own vocabulary. `days` bounds a date field by
 * whole days from the viewer's today, both ends inclusive, as the date chip's From and To; `exists`
 * keeps a relationship's records with no linked record (false) or with one (true); `includes_any`
 * keeps a multiple enum's records holding any of its values.
 */
type FilterPresetCondition = Readonly<
  Record<
    string,
    | { readonly in: readonly string[] }
    | { readonly includes_any: readonly string[] }
    | { readonly equals: boolean }
    | { readonly greater_than_equal?: number; readonly less_than_equal?: number }
    | { readonly days: { readonly from?: number; readonly to?: number } }
    | { readonly exists: boolean }
  >
>;

type FilterBarField = {
  readonly name: string;
  readonly label: string;
} & (
  | {
      readonly kind: "enum" | "boolean" | "date" | "number";
      readonly options?: readonly string[];
      /** Enum option hues as `{ value, color }`, from field metadata: an option shows as a badge in its hue. */
      readonly colors?: ValueColors;
      /** A multiple enum, which holds several values: its picks give `{ includes_any }`, not `{ in }`. */
      readonly multiple?: boolean;
    }
  | {
      readonly kind: "relationship";
      readonly loadOptions: () => Promise<
        readonly { readonly value: string; readonly label: string }[]
      >;
    }
  | {
      /** A named one-click filter: a toggle pill that, pressed, adds its conditions. */
      readonly kind: "preset";
      readonly conditions: readonly FilterPresetCondition[];
    }
);

/** A URL query as the Router's `useSearchParams` reads it: a repeated key holds a list. */
type FilterBarQuery = Readonly<Record<string, string | readonly string[] | undefined>>;

/** The bar's keys of a URL query, for the Router's `setSearchParams`: null removes a key. */
type FilterBarQueryChange = Record<string, string | string[] | null>;

/** How a URL write of a FilterBar change goes into the history. */
type FilterBarHistory = { readonly replace: boolean };

type FilterBarProps = {
  /** The filterable fields, one input each. */
  readonly fields: readonly FilterBarField[];
  /**
   * Receives a `where` object: `{}` when no field is active, else `{ and: [...] }`; then the picks
   * as URL query keys, as `query` reads them, with null for each key nothing sets; then whether a
   * URL write replaces the current history entry: a date or number field's change right after a
   * change of its own with `query`'s other keys unchanged, as typing reports every keystroke.
   */
  readonly onChange: (
    where: Readonly<Record<string, unknown>>,
    query: FilterBarQueryChange,
    history: FilterBarHistory,
  ) => void;
  /**
   * The picks as a URL query: one key per field, `preset` for the pressed presets' labels. An
   * unknown key or a value the field cannot take is left out. A later query whose picks are not
   * the bar's own (Back, Forward, a link, a cleared query) makes the bar again from it, and the
   * new bar takes the focus if it was lost.
   */
  readonly query?: FilterBarQuery;
  /**
   * Focus the first control once settled, unless focus has moved on since the bar was made: for a
   * bar made again by a Clear filters that goes with its empty state.
   */
  readonly autofocus?: boolean;
  /**
   * Date fields whose values are instants with a time: they filter by the viewer's local day. Every
   * other date field holds date-only values and filters by the stored UTC day.
   */
  readonly dateTime?: readonly string[];
};

// min and max hold NumberField's raw value: NaN is partial input such as `-`, and undefined is
// untouched; both leave the bound inactive.
type FieldState = {
  readonly values: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly min: number | undefined;
  readonly max: number | undefined;
};
const EMPTY: FieldState = { values: [], from: "", to: "", min: undefined, max: undefined };

/** A bound is active only while it is a finite number. */
const bound = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) ? value : undefined;

/**
 * The start of a `YYYY-MM-DD` day `offset` days later. A date-only value is stored as UTC midnight
 * of its day, so it is bounded there and keeps its day in every viewer's zone; an instant (`local`)
 * is bounded at the viewer's local midnight.
 */
const dayStart = (text: string, offset: number, local: boolean): Date | undefined => {
  if (isoDayToUtcDate(text) === undefined) return undefined;
  // The ISO day steps first: stepping a local Date keeps its hour, which is 01:00 after a
  // midnight daylight-time start.
  const day = addDays(text, offset);
  return local ? isoDayToLocalDate(day) : isoDayToUtcDate(day);
};

/** Anything entered, even partial number text that sets no bound yet. */
const entered = (state: FieldState): boolean =>
  state.values.length > 0 ||
  state.from !== "" ||
  state.to !== "" ||
  state.min !== undefined ||
  state.max !== undefined;

/** A number filter's bounds as its chip shows them: "3 – 10", "≥ 3", "≤ 10". */
function boundsText(state: FieldState): string {
  const min = bound(state.min);
  const max = bound(state.max);
  if (min !== undefined && max !== undefined) return `${min} – ${max}`;
  return min !== undefined ? `≥ ${min}` : max !== undefined ? `≤ ${max}` : "";
}

/**
 * A pressed preset's entries. `days` resolve to the viewer's local today, then bound like the date
 * chip's From and To: at the stored UTC midnights, or local ones for a `dateTime` field.
 */
function presetEntries(
  conditions: readonly FilterPresetCondition[],
  dateTime: readonly string[] | undefined,
): Record<string, unknown>[] {
  const today = localDateToIsoDay(new Date());
  return conditions.flatMap((condition) =>
    Object.entries(condition).map(([name, operators]) => {
      if (!("days" in operators)) return { [name]: operators };
      const local = dateTime?.includes(name) ?? false;
      const { from, to } = operators.days;
      return {
        [name]: {
          ...(from === undefined ? {} : { greater_than_equal: dayStart(today, from, local) }),
          ...(to === undefined ? {} : { less_than: dayStart(today, to + 1, local) }),
        },
      };
    }),
  );
}

function entryFor(
  field: Exclude<FilterBarField, { readonly kind: "preset" }>,
  state: FieldState,
  dateTime: boolean,
): Record<string, unknown> | undefined {
  if (field.kind === "enum" || field.kind === "relationship")
    return state.values.length > 0
      ? {
          [field.name]: {
            [field.kind === "enum" && field.multiple === true ? "includes_any" : "in"]: [
              ...state.values,
            ],
          },
        }
      : undefined;
  if (field.kind === "boolean") {
    const value = state.values[0];
    return value === "yes" || value === "no"
      ? { [field.name]: { equals: value === "yes" } }
      : undefined;
  }
  if (field.kind === "number") {
    const min = bound(state.min);
    const max = bound(state.max);
    if (min === undefined && max === undefined) return undefined;
    return {
      [field.name]: {
        ...(min === undefined ? {} : { greater_than_equal: min }),
        ...(max === undefined ? {} : { less_than_equal: max }),
      },
    };
  }
  const from = dayStart(state.from, 0, dateTime);
  const to = dayStart(state.to, 1, dateTime);
  if (from === undefined && to === undefined) return undefined;
  return {
    [field.name]: {
      ...(from === undefined ? {} : { greater_than_equal: from }),
      ...(to === undefined ? {} : { less_than: to }),
    },
  };
}

/** The `where` of every active field and pressed preset: `{}` when none is. */
function whereOf(
  fields: readonly FilterBarField[],
  state: Readonly<Record<string, FieldState>>,
  dateTime: readonly string[] | undefined,
): Readonly<Record<string, unknown>> {
  const entries = fields.flatMap((field) => {
    const picked = state[field.name] ?? EMPTY;
    if (field.kind === "preset")
      return picked.values.length > 0 ? presetEntries(field.conditions, dateTime) : [];
    const entry = entryFor(field, picked, dateTime?.includes(field.name) ?? false);
    return entry === undefined ? [] : [entry];
  });
  return entries.length === 0 ? {} : { and: entries };
}

// URL query keys: one per field, by its name, and `preset` for the pressed presets' labels. `q` is
// a list's search text, so a field named `q` or `preset` stays out of the URL.
const PRESET_KEY = "preset";
const RESERVED_KEYS: ReadonlySet<string> = new Set(["q", PRESET_KEY]);

const queryValues = (value: string | readonly string[] | undefined): readonly string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : value;

/** A range value `from..to`, either end empty; a value without `..` is both ends. */
function queryRange(value: string | readonly string[] | undefined): readonly [string, string] {
  const text = queryValues(value)[0] ?? "";
  const ends = text.split("..");
  if (ends.length === 1) return [text, text];
  return ends.length === 2 ? [ends[0]!, ends[1]!] : ["", ""];
}

/** A finite number's text, else undefined. */
const queryNumber = (text: string): number | undefined =>
  text.trim() === "" || !Number.isFinite(Number(text)) ? undefined : Number(text);

/** The picks a URL query holds, field by field; a value the field cannot take is left out. */
function stateOfQuery(
  fields: readonly FilterBarField[],
  query: FilterBarQuery,
): Record<string, FieldState> {
  const state: Record<string, FieldState> = {};
  const pressed = queryValues(query[PRESET_KEY]);
  for (const field of fields) {
    if (field.kind === "preset") {
      if (pressed.includes(field.label)) state[field.name] = { ...EMPTY, values: ["pressed"] };
      continue;
    }
    if (RESERVED_KEYS.has(field.name) || query[field.name] === undefined) continue;
    const value = query[field.name];
    let picked: FieldState = EMPTY;
    if (field.kind === "enum" || field.kind === "relationship") {
      const allowed = (option: string): boolean =>
        field.kind === "enum" ? (field.options ?? []).includes(option) : option !== "";
      picked = { ...EMPTY, values: [...new Set(queryValues(value).filter(allowed))] };
    } else if (field.kind === "boolean") {
      const flag = queryValues(value)[0];
      picked = { ...EMPTY, values: flag === "true" ? ["yes"] : flag === "false" ? ["no"] : [] };
    } else if (field.kind === "date") {
      const [from, to] = queryRange(value).map((day) =>
        isoDayToUtcDate(day) === undefined ? "" : day,
      );
      picked = { ...EMPTY, from: from!, to: to! };
    } else {
      const [min, max] = queryRange(value).map(queryNumber);
      picked = { ...EMPTY, min, max };
    }
    if (entered(picked)) state[field.name] = picked;
  }
  return state;
}

/** The picks as URL query keys: each field's key, null when it has no pick. */
function queryOfState(
  fields: readonly FilterBarField[],
  state: Readonly<Record<string, FieldState>>,
): FilterBarQueryChange {
  const query: FilterBarQueryChange = {};
  const pressed: string[] = [];
  for (const field of fields) {
    const picked = state[field.name] ?? EMPTY;
    if (field.kind === "preset") {
      if (picked.values.length > 0) pressed.push(field.label);
      query[PRESET_KEY] = pressed.length > 0 ? [...pressed] : null;
      continue;
    }
    if (RESERVED_KEYS.has(field.name)) continue;
    if (field.kind === "enum" || field.kind === "relationship")
      query[field.name] = picked.values.length > 0 ? [...picked.values] : null;
    else if (field.kind === "boolean") {
      const flag = picked.values[0];
      query[field.name] = flag === "yes" ? "true" : flag === "no" ? "false" : null;
    } else if (field.kind === "date")
      query[field.name] =
        picked.from === "" && picked.to === "" ? null : `${picked.from}..${picked.to}`;
    else {
      const min = bound(picked.min);
      const max = bound(picked.max);
      query[field.name] =
        min === undefined && max === undefined ? null : `${min ?? ""}..${max ?? ""}`;
    }
  }
  return query;
}

/**
 * The `where` a FilterBar started from `query` emits: the same picks, so a list can read the URL's
 * filters before the bar renders, on the server too.
 */
function filterBarQueryWhere(
  fields: readonly FilterBarField[],
  query: FilterBarQuery,
  dateTime?: readonly string[],
): Readonly<Record<string, unknown>> {
  return whereOf(fields, stateOfQuery(fields, query), dateTime);
}

// Filter pills: ghost and extra small, fully round, muted, pressed on the secondary fill.
const PILL =
  "h-6 rounded-full px-2.5 text-xs data-[pressed]:bg-secondary data-[pressed]:shadow-none dark:data-[pressed]:bg-secondary dark:data-[pressed]:shadow-none";
// A hued enum option is a badge, and the badge is the whole control: the toggle around it keeps no
// fill, padding or shape of its own, so hover and pressed draw on one shape. Released it is an
// outline badge with a dot in its hue; hovered, the outline takes the hue; pressed, it is the Badge
// of that color, dot kept, so pressing does not move the row.
const HUED_PILL =
  "group/filter-option h-auto rounded-md border-0 p-0 hover:bg-transparent data-[pressed]:bg-transparent data-[pressed]:shadow-none dark:data-[pressed]:bg-transparent dark:data-[pressed]:shadow-none";
// Whole class names per hue, so the catalog's style scan finds each one.
const HUE_DOT: Readonly<Record<TagHue, string>> = {
  blue: "bg-tag-blue-foreground",
  green: "bg-tag-green-foreground",
  amber: "bg-tag-amber-foreground",
  purple: "bg-tag-purple-foreground",
  teal: "bg-tag-teal-foreground",
  orange: "bg-tag-orange-foreground",
  pink: "bg-tag-pink-foreground",
  red: "bg-tag-red-foreground",
  gray: "bg-tag-gray-foreground",
};
const HUE_HOVER: Readonly<Record<TagHue, string>> = {
  blue: "group-hover/filter-option:border-tag-blue-foreground",
  green: "group-hover/filter-option:border-tag-green-foreground",
  amber: "group-hover/filter-option:border-tag-amber-foreground",
  purple: "group-hover/filter-option:border-tag-purple-foreground",
  teal: "group-hover/filter-option:border-tag-teal-foreground",
  orange: "group-hover/filter-option:border-tag-orange-foreground",
  pink: "group-hover/filter-option:border-tag-pink-foreground",
  red: "group-hover/filter-option:border-tag-red-foreground",
  gray: "group-hover/filter-option:border-tag-gray-foreground",
};
const OPTION =
  "group/filter-option h-7 w-full justify-start gap-2 px-2 text-xs data-[pressed]:bg-secondary data-[pressed]:shadow-none dark:data-[pressed]:bg-secondary dark:data-[pressed]:shadow-none";

/** A field's muted label, then its pills. */
const Pills = (props: {
  readonly field: FilterBarField;
  readonly children: JSX.Element;
}): JSX.Element => (
  <div class="flex flex-wrap items-center gap-1.5" data-filter-field={props.field.name}>
    <span class="text-xs font-medium text-muted-foreground">{props.field.label}</span>
    {props.children}
  </div>
);

/**
 * Kobalte's toggle group clears its selection on Escape and marks the key handled, which also keeps
 * the popover around it open. In a chip Escape only closes: the group leaves the key alone and the
 * chip closes itself.
 */
const keepOnEscape = (event: KeyboardEvent): void => {
  if (event.key === "Escape") event.preventDefault();
};

/**
 * A chip's options: a vertical multiple-choice list, each picked option checked and a hued one led
 * by its dot. Past LIST_OVER options a search above narrows the list by text, case aside; a pick it
 * hides stays picked.
 */
const OptionList = (props: {
  readonly label: string;
  readonly options: readonly {
    readonly value: string;
    readonly label: string;
    readonly hue?: TagHue | undefined;
  }[];
  readonly values: readonly string[];
  readonly onChange: (values: string[]) => void;
}): JSX.Element => {
  const [search, setSearch] = createSignal("");
  const shown = () => {
    const query = search().trim().toLowerCase();
    return query === ""
      ? props.options
      : props.options.filter((option) => option.label.toLowerCase().includes(query));
  };
  return (
    <div class="grid min-w-48 gap-2">
      <Show when={props.options.length > LIST_OVER}>
        <TextField class="relative" value={search()} onChange={setSearch}>
          <SearchIcon class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <TextFieldInput
            type="search"
            aria-label={`Search ${props.label}`}
            placeholder={props.label}
            class="h-8 ps-8 text-xs"
          />
        </TextField>
      </Show>
      <ToggleGroup
        multiple
        orientation="vertical"
        aria-label={props.label}
        value={[...props.values]}
        onChange={props.onChange}
        onKeyDown={keepOnEscape}
        class="max-h-72 flex-col items-stretch overflow-y-auto"
      >
        <For each={shown()}>
          {(option) => (
            <ToggleGroupItem value={option.value} class={OPTION}>
              <Show when={option.hue}>
                {(hue) => (
                  <span
                    aria-hidden="true"
                    class={cn("size-1.5 shrink-0 rounded-full", HUE_DOT[hue()])}
                  />
                )}
              </Show>
              <span class="min-w-0 flex-1 truncate text-start">{option.label}</span>
              <CheckIcon
                aria-hidden="true"
                class="size-3.5 opacity-0 group-data-[pressed]/filter-option:opacity-100"
              />
            </ToggleGroupItem>
          )}
        </For>
      </ToggleGroup>
      <Show when={shown().length === 0}>
        <p class="px-2 text-xs text-muted-foreground">No matches.</p>
      </Show>
    </div>
  );
};

/** The first picked value's label, and how many more: "Won +1". */
const pickedText = (
  options: readonly { readonly value: string; readonly label: string }[],
  values: readonly string[],
): string => {
  const first = options.find((option) => option.value === values[0])?.label;
  if (first === undefined) return "";
  return values.length > 1 ? `${first} +${values.length - 1}` : first;
};

/** A pill that names its field and value ("Due: Nov 1 – Nov 30") and opens its inputs. */
const Chip = (props: {
  readonly field: FilterBarField;
  readonly value: string;
  readonly children: JSX.Element;
}): JSX.Element => {
  const [open, setOpen] = createSignal(false);
  // Non-modal, so a click on the next chip opens it directly. The nested calendar or select renders
  // in its own portal; a press or focus there stays inside the chip.
  const nested = (event: Event): void => {
    const target = (event as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent?.target;
    if (target instanceof Element && target.closest("[data-kb-top-layer]") !== null)
      event.preventDefault();
  };
  return (
    <Popover open={open()} onOpenChange={setOpen}>
      <PopoverTrigger
        as={Button}
        variant="ghost"
        size="xs"
        data-filter-field={props.field.name}
        class={cn("rounded-full px-2.5", props.value !== "" && "bg-secondary text-foreground")}
      >
        <span>
          {props.field.label}
          <Show when={props.value}>{(value) => <span class="font-normal">: {value()}</span>}</Show>
        </span>
        <ChevronDownIcon class="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        data-filter-panel={props.field.name}
        aria-label={props.field.label}
        class="grid w-auto gap-3"
        onEscapeKeyDown={() => setOpen(false)}
        onPointerDownOutside={nested}
        onFocusOutside={nested}
      >
        {props.children}
      </PopoverContent>
    </Popover>
  );
};

/** An inverted range's message, under the inputs that make it. */
const RangeError = (props: { readonly when: boolean; readonly text: string }): JSX.Element => (
  <Show when={props.when}>
    <p class="text-xs text-destructive" role="alert">
      {props.text}
    </p>
  </Show>
);

/** One number input; NumberField reports NaN for empty or partial text such as `-`. */
const NumberBound = (props: {
  readonly label: string;
  readonly initial: number | undefined;
  readonly onChange: (value: number) => void;
}): JSX.Element => (
  <NumberField
    class="grid w-28 gap-1.5"
    defaultValue={bound(props.initial)}
    onRawValueChange={props.onChange}
  >
    <NumberFieldLabel>{props.label}</NumberFieldLabel>
    <NumberFieldGroup>
      <NumberFieldInput />
    </NumberFieldGroup>
  </NumberField>
);

/**
 * Relationship choices load once per mounted field, under a spinner. A failed load shows ErrorState
 * in the chip's place, with no option control, and Try again loads them again.
 */
const RelationshipChip = (props: {
  readonly field: Extract<FilterBarField, { kind: "relationship" }>;
  readonly values: readonly string[];
  readonly onChange: (values: string[]) => void;
}): JSX.Element => {
  // Untracked: an equal field the bar passes again keeps the loaded options.
  const options = createMemo(() => untrack(() => props.field.loadOptions()));
  return (
    <Errored
      fallback={(error, reset) => (
        <div class="flex items-center gap-1.5 text-xs" data-filter-field={props.field.name}>
          <span class="text-muted-foreground">{props.field.label}:</span>
          <ErrorState
            error={error()}
            onRetry={reset}
            class="flex-row gap-1.5 p-0 text-start [&_p]:text-xs [&_svg]:size-3.5"
          />
        </div>
      )}
    >
      <Loading
        fallback={
          <span
            class="flex items-center gap-1.5 text-xs text-muted-foreground"
            data-filter-field={props.field.name}
          >
            <Spinner aria-hidden="true" class="size-3.5" />
            {props.field.label}: Loading options...
          </span>
        }
      >
        <Chip field={props.field} value={pickedText(options(), props.values)}>
          <OptionList
            label={props.field.label}
            options={options()}
            values={props.values}
            onChange={props.onChange}
          />
        </Chip>
      </Loading>
    </Errored>
  );
};

/** Where focus was when a later query made the bar's controls again. */
type Refocus = { readonly inside: boolean; readonly from: Element | null };

/**
 * The bar's controls in `root`, from `query`'s picks. Made again for a later query, they take a
 * lost focus once settled if it was on the bar's controls or on an element since removed.
 */
const Bar = (
  props: FilterBarProps & {
    readonly refocus: Refocus | undefined;
    readonly root: () => HTMLElement | undefined;
  },
): JSX.Element => {
  // Handlers read `latest`, not the signal: a signal read before the next flush returns the
  // previous value, and an input would drop the other inputs' selections.
  let latest: Readonly<Record<string, FieldState>> = untrack(() =>
    props.query === undefined ? {} : stateOfQuery(props.fields, props.query),
  );
  const [state, setState] = createSignal(latest);
  // The consumer starts from the picks `query` holds, as if their where had been emitted.
  let emitted = JSON.stringify(untrack(() => whereOf(props.fields, latest, props.dateTime)));
  const of = (name: string): FieldState => state()[name] ?? EMPTY;

  // The query's keys the bar does not write, such as a search's `q`, as JSON.
  const others = (): string => {
    const query = untrack(() => props.query) ?? {};
    const own = queryOfState(props.fields, {});
    return JSON.stringify(
      Object.keys(query)
        .filter((key) => !(key in own))
        .sort()
        .map((key) => [key, query[key]]),
    );
  };
  // The date or number field the last change was to, and the other keys then: a change outside
  // the bar since (a search) is an entry of its own, which the field's next change must not replace.
  let lastRange: string | undefined;
  let lastOthers = "";
  const emit = (next: Readonly<Record<string, FieldState>>, name?: string): void => {
    const previous = latest;
    latest = next;
    setState(next);
    const where = whereOf(props.fields, next, props.dateTime);
    // Unchanged filters (Any on Any) would only reload the same rows.
    const key = JSON.stringify(where);
    if (key === emitted) return;
    emitted = key;
    const query = queryOfState(props.fields, next);
    const kind = props.fields.find((field) => field.name === name)?.kind;
    const range = kind === "date" || kind === "number" ? name : undefined;
    const outside = others();
    const history = {
      replace:
        range !== undefined &&
        range === lastRange &&
        outside === lastOthers &&
        entered(previous[range] ?? EMPTY),
    };
    lastRange = range;
    lastOthers = outside;
    // After this flush: the consumer's reload would otherwise hold the inputs' own writes in its
    // transition, and NumberField's change handler would read its previous text (NaN) and clear the bound.
    queueMicrotask(() => props.onChange(where, query, history));
  };
  const patch = (name: string, change: Partial<FieldState>): void =>
    emit({ ...latest, [name]: { ...(latest[name] ?? EMPTY), ...change } }, name);
  // Both number bounds are inclusive, so Min equal to Max is a valid single value.
  const numberInverted = (name: string): boolean => {
    const min = bound(of(name).min);
    const max = bound(of(name).max);
    return min !== undefined && max !== undefined && min > max;
  };
  const inverted = (name: string): boolean => {
    // Only the days count, so either bound form compares them.
    const from = dayStart(of(name).from, 0, false);
    const to = dayStart(of(name).to, 1, false);
    return from !== undefined && to !== undefined && from.getTime() >= to.getTime();
  };
  const options = (field: FilterBarField): readonly string[] =>
    (field as Extract<FilterBarField, { options?: readonly string[] }>).options ?? [];
  const colors = (field: FilterBarField): ValueColors | undefined =>
    (field as Extract<FilterBarField, { colors?: ValueColors }>).colors;

  // The first field's first button: a pill, which Kobalte's group adopts as its focused item, or
  // a chip.
  const focusFirst = (): void =>
    props
      .root()
      ?.querySelector<HTMLElement>(
        "button[data-filter-field]:not(:disabled), [data-filter-field] button:not(:disabled)",
      )
      ?.focus();
  // Focus where it was when the bar was made; autofocus takes it only from there or from nowhere.
  const before = globalThis.document?.activeElement ?? null;
  onSettled(() => {
    const owner = props.root()?.ownerDocument;
    if (owner === undefined) return;
    if (
      props.autofocus === true
        ? focusLost(owner) || owner.activeElement === before
        : props.refocus !== undefined &&
          focusLost(owner) &&
          (props.refocus.inside || props.refocus.from?.isConnected === false)
    )
      // After this flush: a pill's group handles the focus with its own flush(), which Solid
      // refuses inside onSettled.
      queueMicrotask(focusFirst);
  });
  // Clear goes once nothing is set; focus on it moves to the bar's first control.
  const clear = (event: MouseEvent & { currentTarget: HTMLElement }): void => {
    const owner = event.currentTarget.ownerDocument;
    const focused = owner.activeElement === event.currentTarget;
    emit({});
    flush();
    if (focused && focusLost(owner)) focusFirst();
  };

  return (
    <>
      <For each={props.fields}>
        {(field) => (
          <Switch>
            <Match when={field.kind === "enum" && options(field).length > LIST_OVER}>
              <Chip
                field={field}
                value={pickedText(
                  options(field).map((option) => ({ value: option, label: option })),
                  of(field.name).values,
                )}
              >
                <OptionList
                  label={field.label}
                  options={options(field).map((option) => ({
                    value: option,
                    label: option,
                    hue: valueColor(colors(field), option),
                  }))}
                  values={of(field.name).values}
                  onChange={(values) => patch(field.name, { values })}
                />
              </Chip>
            </Match>
            <Match when={field.kind === "enum"}>
              <Pills field={field}>
                <ToggleGroup
                  multiple
                  aria-label={field.label}
                  value={[...of(field.name).values]}
                  onChange={(values: string[]) => patch(field.name, { values })}
                  class="flex-wrap justify-start"
                >
                  <For each={options(field)}>
                    {(option) => (
                      <Show
                        when={valueColor(colors(field), option)}
                        fallback={
                          <ToggleGroupItem value={option} class={PILL}>
                            {option}
                          </ToggleGroupItem>
                        }
                      >
                        {(hue) => (
                          <ToggleGroupItem value={option} class={HUED_PILL}>
                            <span
                              data-slot="filter-badge"
                              class={cn(
                                "gap-1.5",
                                of(field.name).values.includes(option)
                                  ? badgeVariants({ color: hue() })
                                  : cn(
                                      badgeVariants({ variant: "outline" }),
                                      "text-muted-foreground group-hover/filter-option:text-foreground",
                                      HUE_HOVER[hue()],
                                    ),
                              )}
                            >
                              <span
                                aria-hidden="true"
                                class={cn("size-1.5 shrink-0 rounded-full", HUE_DOT[hue()])}
                              />
                              <span class="min-w-0 truncate">{option}</span>
                            </span>
                          </ToggleGroupItem>
                        )}
                      </Show>
                    )}
                  </For>
                </ToggleGroup>
              </Pills>
            </Match>
            <Match when={field.kind === "boolean"}>
              <Pills field={field}>
                <ToggleGroup
                  aria-label={field.label}
                  value={of(field.name).values[0] ?? "any"}
                  onChange={(value: string | null) =>
                    patch(field.name, { values: value === null || value === "any" ? [] : [value] })
                  }
                >
                  <ToggleGroupItem value="any" class={PILL}>
                    Any
                  </ToggleGroupItem>
                  <ToggleGroupItem value="yes" class={PILL}>
                    Yes
                  </ToggleGroupItem>
                  <ToggleGroupItem value="no" class={PILL}>
                    No
                  </ToggleGroupItem>
                </ToggleGroup>
              </Pills>
            </Match>
            <Match when={field.kind === "relationship"}>
              <RelationshipChip
                field={field as Extract<FilterBarField, { kind: "relationship" }>}
                values={of(field.name).values}
                onChange={(values) => patch(field.name, { values })}
              />
            </Match>
            <Match when={field.kind === "date"}>
              <Chip field={field} value={dayRangeText(of(field.name).from, of(field.name).to)}>
                <div class="flex gap-2">
                  <DatePicker
                    label="From"
                    class="w-40"
                    value={of(field.name).from || null}
                    onChange={(from: string | null) => patch(field.name, { from: from ?? "" })}
                  />
                  <DatePicker
                    label="To"
                    class="w-40"
                    value={of(field.name).to || null}
                    onChange={(to: string | null) => patch(field.name, { to: to ?? "" })}
                  />
                </div>
                <RangeError when={inverted(field.name)} text="From is after To" />
              </Chip>
            </Match>
            <Match when={field.kind === "number"}>
              <Chip field={field} value={boundsText(of(field.name))}>
                <div class="flex gap-2">
                  <NumberBound
                    label="Min"
                    initial={of(field.name).min}
                    onChange={(min) => patch(field.name, { min })}
                  />
                  <NumberBound
                    label="Max"
                    initial={of(field.name).max}
                    onChange={(max) => patch(field.name, { max })}
                  />
                </div>
                <RangeError when={numberInverted(field.name)} text="Min is greater than Max" />
              </Chip>
            </Match>
            <Match when={field.kind === "preset"}>
              <Toggle
                class={PILL}
                data-filter-field={field.name}
                pressed={of(field.name).values.length > 0}
                onChange={(pressed: boolean) =>
                  patch(field.name, { values: pressed ? ["pressed"] : [] })
                }
              >
                {field.label}
              </Toggle>
            </Match>
          </Switch>
        )}
      </For>
      <Show when={Object.values(state()).some(entered)}>
        <Button variant="ghost" size="xs" class="rounded-full px-2.5" onClick={clear}>
          Clear
        </Button>
      </Show>
    </>
  );
};

/**
 * One row of filters: enum and boolean fields as pills, date,
 * number and relationship fields as chips that open their inputs, presets as toggle pills. Emits a
 * `where` object over the active fields and pressed presets.
 */
const FilterBar = (props: FilterBarProps): JSX.Element => {
  // The where of the picks the mounted bar shows. A query with another makes the bar again from
  // it; the bar's own picks keep it.
  let shown: string | undefined;
  let made = 0;
  let refocus: Refocus | undefined;
  let root: HTMLDivElement | undefined;
  const generation = createMemo(() => {
    if (props.query !== undefined) {
      const text = JSON.stringify(filterBarQueryWhere(props.fields, props.query, props.dateTime));
      if (text !== shown) {
        shown = text;
        made += 1;
        // Where focus was: the new controls take it only from controls of this bar or from an
        // element the change removes (a list's Clear filters), not from the page (Back from body).
        const focused = globalThis.document?.activeElement ?? null;
        refocus = { inside: root?.contains(focused) === true, from: focused };
      }
    }
    return made;
  });
  const onChange = (
    where: Readonly<Record<string, unknown>>,
    query: FilterBarQueryChange,
    history: FilterBarHistory,
  ): void => {
    shown = JSON.stringify(where);
    props.onChange(where, query, history);
  };
  return (
    <div ref={root} class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Show when={generation() + 1} keyed>
        {(_generation: number) => {
          const again = made > 1 ? refocus : undefined;
          return (
            <Bar
              fields={props.fields}
              dateTime={props.dateTime}
              query={untrack(() => props.query)}
              onChange={onChange}
              autofocus={again === undefined ? props.autofocus : undefined}
              refocus={again}
              root={() => root}
            />
          );
        }}
      </Show>
    </div>
  );
};

export { FilterBar, filterBarQueryWhere };
export type {
  FilterBarField,
  FilterBarHistory,
  FilterBarProps,
  FilterBarQuery,
  FilterBarQueryChange,
  FilterPresetCondition,
};
