// A board of record cards on the Solid 2 port of @dnd-kit/solid (`../vendor/dnd-kit-solid`; ENVIRONMENT
// D47). A column head is a muted medium label with its card count; the cards take the catalog card
// look of RecordCards.
import { CollisionPriority } from "@dnd-kit/abstract";
import { Accessibility, defaultPreset } from "@dnd-kit/dom";
import { move } from "@dnd-kit/helpers";
import type { JSX } from "@solidjs/web";
import {
  action,
  createMemo,
  createSignal,
  createUniqueId,
  flush,
  For,
  Show,
  untrack,
} from "solid-js";

import type { TagHue } from "../../tag-palette";
import { cn } from "../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DragDropProvider, isSortable, useDroppable, useSortable } from "../vendor/dnd-kit-solid";
import type { Events } from "../vendor/dnd-kit-solid/drag-drop-provider";
import { ActionMenu } from "./action-menu";
import { ActionFailure } from "./action-failure";
import { liveRecord, shownText } from "./record-values";
import {
  RecordFieldValue,
  recordSortValue,
  type RecordColors,
  type RecordDecimals,
} from "./record-value";

type EventOf<K extends keyof Events> = Parameters<NonNullable<Events[K]>>[0];

type KanbanColumn = {
  readonly id: string;
  readonly label: string;
  /** Shows the label as a Badge in this palette hue, such as an enum value's color. */
  readonly color?: TagHue;
};

type KanbanBoardProps<T extends object> = {
  /** The columns, in order. */
  readonly columns: readonly KanbanColumn[];
  readonly data: readonly T[];
  readonly getRowId: (row: T) => string;
  /** The id of the column a row is in; a row in no listed column is not shown. */
  readonly getColumnId: (row: T) => string;
  readonly titleKey: keyof T & string;
  /** A field shown under each card's title. */
  readonly descriptionKey?: keyof T & string;
  /** Fields shown under each card's title, each a line of its header and value; an empty value and titleKey's entry are left out. */
  readonly fields?: readonly { readonly key: keyof T & string; readonly header: string }[];
  /** Enum value colors as [{ key, value, color }]: a description or field value shows as a Badge in its hue. */
  readonly colors?: RecordColors<T>;
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: 5.2 shows "5.20". */
  readonly decimals?: RecordDecimals<T>;
  /**
   * A card dropped in another column. The card stays there while a returned promise is pending and
   * until the rows show the move; a rejection moves it back and shows the error above the board.
   * Without it the cards do not drag.
   */
  readonly onMove?: (rowId: string, columnId: string) => void | PromiseLike<unknown>;
  /** Card content at the card's top end, before its "⋯" menu; it sits outside the card's drag button. */
  readonly content?: (row: T) => JSX.Element;
  /**
   * Actions that become the items of each card's "⋯" menu, named "Actions for <title>", such as
   * ConfirmedAction or a RecordFormButton's button. With onMove the menu leads with "Move to
   * <column>" for every other column, which moves the card as a drop does, so a card moves without
   * dragging.
   */
  readonly actions?: (row: T) => JSX.Element;
  readonly class?: string;
};

type Layout = Record<string, string[]>;

/**
 * A move the board shows before the rows do: held while the update is pending; once it settles,
 * until the rows show the card in that column or have changed twice (a refetch already on its way
 * when the update landed would otherwise put the card back).
 */
type HeldMove = { readonly column: string; readonly settledAt?: number };

/** Whether a card shows a field: a value other than null, undefined or empty text. */
const filled = (value: unknown) => value !== null && value !== undefined && value !== "";

const columnOf = (current: Layout, id: string) =>
  Object.keys(current).find((column) => current[column]!.includes(id));

/**
 * Columns of record cards; a card drags to another column with the pointer or the keyboard, or
 * moves from its "⋯" menu.
 */
const KanbanBoard = <T extends object>(props: KanbanBoardProps<T>): JSX.Element => {
  const ids = createUniqueId();
  const rowsById = createMemo(() => new Map(props.data.map((row) => [props.getRowId(row), row])));
  // Counts the row lists the board has seen, so a settled move knows how many came after it.
  const version = createMemo((count?: number) => {
    void props.data;
    return (count ?? 0) + 1;
  });
  const [held, setHeld] = createSignal<ReadonlyMap<string, HeldMove>>(new Map());
  const holds = (entry: HeldMove, row: T, seen: number) =>
    entry.settledAt === undefined ||
    (seen - entry.settledAt < 2 && props.getColumnId(row) !== entry.column);
  // The host's layout with the held moves applied: a dropped card stays where it was dropped while
  // the update is on its way, instead of snapping back for a round trip.
  const layout = createMemo(() => {
    const result: Layout = Object.fromEntries(props.columns.map((column) => [column.id, []]));
    const moves = held();
    const seen = version();
    for (const row of props.data) {
      const id = props.getRowId(row);
      const entry = moves.get(id);
      const column =
        entry !== undefined && holds(entry, row, seen) ? entry.column : props.getColumnId(row);
      if (Object.hasOwn(result, column)) result[column]!.push(id);
    }
    return result;
  });
  // While a drag is on, the board shows its own layout, moved with each dragover.
  const [dragLayout, setDragLayout] = createSignal<Layout>();
  const shown = () => dragLayout() ?? layout();
  const [failure, setFailure] = createSignal<string>();
  const columnLabel = (id: string) => props.columns.find((column) => column.id === id)?.label ?? id;
  const title = (id: unknown) => {
    const row = rowsById().get(String(id));
    return row === undefined ? String(id) : shownText(recordSortValue(row, props.titleKey));
  };

  // Writes the move of `id` (none: undefined) and forgets the moves the rows have since replaced.
  const hold = (id: string, entry: HeldMove | undefined) =>
    setHeld((current) => {
      const seen = untrack(version);
      const rows = untrack(rowsById);
      const next = new Map(
        [...current].filter(([key, other]) => {
          const row = rows.get(key);
          return row !== undefined && untrack(() => holds(other, row, seen));
        }),
      );
      if (entry === undefined) next.delete(id);
      else next.set(id, entry);
      return next;
    });
  // The write runs inside a core action, so an exported app's Router refreshes from its answer.
  // A synchronous onMove settles at the row list before its own, which the action holds: it answers
  // that version. A thenable, not only this realm's Promise: a program's handler may return another's.
  const write = action(function* (id: string, column: string) {
    const before = untrack(version);
    const result = props.onMove?.(id, column);
    if (typeof (result as PromiseLike<unknown> | undefined)?.then !== "function") return before;
    yield result;
    return undefined;
  });
  const drop = (id: string, column: string) => {
    setFailure(undefined);
    hold(id, { column });
    // The action adopts this tick's writes until it settles: show the card in its new column now.
    flush();
    // A later move of the same card holds instead.
    const current = () => {
      const entry = untrack(held).get(id);
      return entry?.column === column && entry.settledAt === undefined;
    };
    write(id, column).then(
      (settledAt) => {
        if (current()) hold(id, { column, settledAt: settledAt ?? untrack(version) });
      },
      (error: unknown) => {
        if (!current()) return;
        hold(id, undefined);
        const reason = error instanceof Error ? error.message : String(error);
        setFailure(`${title(id)} could not move to ${columnLabel(column)}: ${reason}`);
      },
    );
  };

  const accessibility = Accessibility.configure({
    announcements: {
      dragstart: ({ operation: { source } }: EventOf<"dragstart">) =>
        source ? `Picked up ${title(source.id)}.` : undefined,
      // The plugin hears dragover before the board moves the card: name the target's column.
      dragover: ({ operation: { source, target } }: EventOf<"dragover">) => {
        // A drag starts over the card itself; that says nothing new.
        if (!source || !target || target.id === source.id) return;
        const column = isSortable(target) ? target.group : target.id;
        return column === undefined
          ? undefined
          : `${title(source.id)} is over ${columnLabel(String(column))}.`;
      },
      dragend: ({ operation: { source }, canceled }: EventOf<"dragend">) => {
        if (!source) return;
        if (canceled) return `Move cancelled. ${title(source.id)} is back in place.`;
        const column = columnOf(shown(), String(source.id));
        return `${title(source.id)} dropped in ${columnLabel(column ?? "")}.`;
      },
    },
    screenReaderInstructions: {
      draggable:
        "To move a card, press space. Use the arrow keys to move it to another column, then press space to drop it, or escape to cancel.",
    },
  });
  const plugins = defaultPreset.plugins.map((plugin) =>
    plugin === Accessibility ? accessibility : plugin,
  );

  return (
    <div data-slot="kanban-board" class={cn("grid min-w-0 gap-3", props.class)}>
      <Show when={failure()}>{(message) => <ActionFailure message={message()} />}</Show>
      <DragDropProvider
        plugins={plugins}
        onDragStart={() => setDragLayout(structuredClone(layout()))}
        onDragOver={(event) => {
          // The board keeps the order of the rows: a card moves between columns, never within one.
          event.preventDefault();
          const { source, target } = event.operation;
          if (!source || !target) return;
          const current = dragLayout() ?? layout();
          const to = String(isSortable(target) ? target.group : target.id);
          if (to !== columnOf(current, String(source.id))) setDragLayout(move(current, event));
        }}
        onDragEnd={(event) => {
          const source = event.operation.source;
          const moved = dragLayout();
          setDragLayout(undefined);
          if (event.canceled || source === null || moved === undefined) return;
          const id = String(source.id);
          const to = columnOf(moved, id);
          if (to !== undefined && to !== columnOf(layout(), id)) drop(id, to);
        }}
      >
        {/* Below sm the columns stack at full width; from sm they sit side by side and share the
            board's width, each at least 14 rem, and the row scrolls sideways only when the columns at
            that minimum are wider than the board. */}
        <div class="flex min-w-0 flex-col gap-3 pb-2 sm:flex-row sm:overflow-x-auto">
          <For each={props.columns} keyed={(column) => column.id}>
            {(column, index) => (
              <KanbanColumnView
                column={column()}
                headingId={`${ids}-${index()}`}
                ids={shown()[column().id] ?? []}
              >
                {(id, position) => (
                  <Show when={rowsById().get(id)}>
                    {(current) => {
                      // Rendered once per card: a refetch keeps the card and its content mounted.
                      const row = liveRecord(current);
                      const description = (
                        <>
                          <Show when={props.descriptionKey}>
                            {(key) => (
                              <RecordFieldValue
                                row={row}
                                field={key()}
                                colors={props.colors}
                                decimals={props.decimals}
                              />
                            )}
                          </Show>
                          <For
                            each={(props.fields ?? []).filter(
                              (field) => field.key !== props.titleKey,
                            )}
                          >
                            {(field) => (
                              <Show when={filled(row[field.key])}>
                                <span data-field={field.key} class="flex min-w-0 gap-1">
                                  <span>{field.header}</span>
                                  {/* A long word (a URL) breaks, so a 14 rem column holds the card. */}
                                  <span class="min-w-0 text-foreground [overflow-wrap:anywhere]">
                                    <RecordFieldValue
                                      row={row}
                                      field={field.key}
                                      colors={props.colors}
                                      decimals={props.decimals}
                                    />
                                  </span>
                                </span>
                              </Show>
                            )}
                          </For>
                        </>
                      );
                      // A move to each other column leads the menu, in column order.
                      const moves = () =>
                        props.onMove === undefined
                          ? []
                          : props.columns
                              .filter((other) => other.id !== column().id)
                              .map((other) => ({
                                content: () => `Move to ${other.label}`,
                                onSelect: () => drop(id, other.id),
                              }));
                      const menu = (
                        <Show when={props.onMove !== undefined || props.actions !== undefined}>
                          <ActionMenu
                            label={`Actions for ${title(id) || "record"}`}
                            leading={moves()}
                          >
                            {props.actions?.(row)}
                          </ActionMenu>
                        </Show>
                      );
                      return (
                        <KanbanCard
                          id={id}
                          column={column().id}
                          index={position()}
                          draggable={props.onMove !== undefined}
                          title={
                            <RecordFieldValue row={row} field={props.titleKey} linked={false} />
                          }
                          description={description}
                          content={untrack(() => (
                            <>
                              {props.content?.(row)}
                              {menu}
                            </>
                          ))}
                        />
                      );
                    }}
                  </Show>
                )}
              </KanbanColumnView>
            )}
          </For>
        </div>
      </DragDropProvider>
    </div>
  );
};

function KanbanColumnView(props: {
  column: KanbanColumn;
  headingId: string;
  ids: readonly string[];
  children: (id: string, index: () => number) => JSX.Element;
}): JSX.Element {
  const droppable = useDroppable({
    get id() {
      return props.column.id;
    },
    type: "column",
    accept: "item",
    // Below the cards: a drop on a card takes the card's place, a drop elsewhere in the column
    // (an empty one included) takes the column.
    collisionPriority: CollisionPriority.Low,
  });
  return (
    <section
      ref={droppable.ref}
      data-column={props.column.id}
      class={cn(
        "flex w-full flex-col rounded-xl border bg-secondary/40 transition-colors duration-120 ease-out sm:w-auto sm:min-w-56 sm:flex-1 sm:basis-0",
        droppable.isDropTarget() && "border-ring",
      )}
    >
      <h2
        id={props.headingId}
        class="flex min-w-0 items-center gap-1.5 px-3 pt-3 pb-2 text-sm font-medium text-muted-foreground"
      >
        <Show
          when={props.column.color}
          fallback={<span class="truncate">{props.column.label}</span>}
        >
          {(color) => <Badge color={color()}>{props.column.label}</Badge>}
        </Show>
        <span class="font-normal tabular-nums">{props.ids.length}</span>
      </h2>
      {/* Quieter than the cards: an empty column is not news. */}
      <Show
        when={props.ids.length > 0}
        fallback={
          <p
            data-slot="kanban-empty"
            class="m-0 px-3 py-6 text-center text-xs text-muted-foreground"
          >
            No cards.
          </p>
        }
      >
        <ul
          aria-labelledby={props.headingId}
          class="m-0 flex min-h-16 flex-1 list-none flex-col gap-2 px-2 pb-2"
        >
          <For each={props.ids}>{(id, index) => props.children(id, index)}</For>
        </ul>
      </Show>
    </section>
  );
}

function KanbanCard(props: {
  id: string;
  column: string;
  index: number;
  draggable: boolean;
  title: JSX.Element;
  description: JSX.Element;
  content: JSX.Element;
}): JSX.Element {
  const sortable = useSortable({
    get id() {
      return props.id;
    },
    get index() {
      return props.index;
    },
    get group() {
      return props.column;
    },
    get disabled() {
      return !props.draggable;
    },
    type: "item",
    accept: "item",
  });
  // The list item moves; its button is the drag handle, which dnd-kit names a draggable and describes
  // with the keyboard instructions, so the list keeps its semantics. The button's hit area covers the
  // card and the content sits above it at the top end, so a control in it still takes its own clicks.
  return (
    <li
      ref={sortable.ref}
      data-card={props.id}
      class={cn(
        "relative grid gap-2 rounded-xl border bg-card p-3 text-card-foreground transition-[background-color,box-shadow] duration-120 ease-out has-[[data-card-handle]:hover]:bg-secondary",
        sortable.isDragging() && "shadow-lg ring-1 ring-ring",
      )}
    >
      <div class="flex items-start gap-2">
        <Button
          ref={sortable.handleRef}
          variant="unstyled"
          size={null}
          data-card-handle=""
          class={cn(
            "block min-w-0 flex-1 whitespace-normal text-start text-sm leading-snug [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-xl focus-visible:ring-0 focus-visible:after:ring-1 focus-visible:after:ring-ring",
            props.draggable ? "cursor-grab active:cursor-grabbing" : "cursor-default",
          )}
        >
          {props.title}
        </Button>
        <div class="relative z-10 flex shrink-0 items-center gap-2 empty:hidden">
          {props.content}
        </div>
      </div>
      <div class="relative z-10 flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-1 empty:hidden text-xs text-muted-foreground">
        {props.description}
      </div>
    </li>
  );
}

export { KanbanBoard };
export type { KanbanBoardProps, KanbanColumn };
