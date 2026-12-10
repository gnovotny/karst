// The Projection tab's Structure view: the element tree under the tree's roots, each row's
// per-use count or why it has none, definition boundaries and stopped expansions, the selection
// and select mode's caveat. State and page bindings are `projection-structure-actions.ts`.
//
// The selected row's actions sit in the bar above the tree: Parent, and Open source, which opens
// the row's file in Files at the element's start line. Rows have no menu (the tree is one Tab stop,
// `aria-activedescendant`), so Open source sits beside Parent and reaches the keyboard there (R27).
//
// Alt+Arrow is a move (D22), handed to the inspector, and always consumed. While the inspector's
// "Move to…" chooses, a row click names the destination instead of selecting, the tree keys move a
// cursor instead of the selection, Enter names the cursor's row, and Esc cancels.
//
// A press on the selected row past 4px drags it (`structure-drag-binding.ts`); the hovered row shows
// the drop: a line before or after it, or a ring for inside, in the target colour when a release
// saves, and the indicator's label above the tree.
//
// The look: Settings's chevron turning as it does, a branch that slides open and closed (grid rows
// and opacity, 200 ms) with its closed rows `inert`, a hover and focus tint; and the drop marks:
// inside is an `info` tint with a 1px outline, before and after a 2px pill line inset to the label,
// the dragged row at 0.4, and a drop that saves nothing in the muted tone. The tree keeps
// `role="tree"` with `aria-activedescendant` (one Tab stop) rather than moving focus over buttons.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Portal, type JSX } from "@solidjs/web";
import { Badge, Button, Spinner } from "@karst/catalog";
import { createEffect, createMemo, createSignal, For, Show, type Accessor } from "solid-js";

import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { ListFailure, ListLoading } from "./list-status";
import { FoldChevron } from "./settings-layout";
import type { ProjectionStore } from "./projection-store";
import {
  projectionStructureLabelV1,
  projectionStructureSourceV1,
  PROJECTION_STRUCTURE_ROOT_OMITTED_TEXT,
  PROJECTION_STRUCTURE_ROOT_REASON_TEXT,
  PROJECTION_STRUCTURE_STOP_TEXT,
  type ProjectionStructureExpansionV1,
  type ProjectionStructureRowV1,
  type ProjectionStructureStopV1,
  type ProjectionStructureTreeV1,
} from "./projection-structure";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import { projectionStructureMoveKeyV1 } from "./projection-structure-keys";
import {
  projectionRowCountTextV1,
  PROJECTION_STRUCTURE_SOURCE_ONLY_TEXT,
} from "./projection-structure-page";
import {
  projectionRevealStopTextV1,
  projectionSelectionClearedTextV1,
} from "./projection-structure-selection";
import type { StructureInspectorSession } from "./structure-inspector-session";
import type { StructureDragIndicatorV1 } from "./structure-drag";
import type { StructureDragBinding, StructureDragPointerV1 } from "./structure-drag-binding";

/** What the tree hands the inspector: its moves, and "Move to…"'s destination click. */
export type StructureViewMovesV1 = Pick<
  StructureInspectorSession,
  "move" | "moveTo" | "chooseDestination" | "cancelMoveTo"
>;

/**
 * What select mode does not stop (§3.6): at document capture the picker blocks `pointerdown` with
 * that press's `pointerup`, `click`, `dragstart` and `selectstart` on pickable targets, and a drag's
 * own pointer events.
 */
const INPUT_LIMIT_TEXT =
  "While Pick is on, a click on the page selects instead of acting: links do not navigate and buttons do not submit " +
  "on click, and dragging the selected element moves it. Keyboard input, right-click menus, pointer-move and touch " +
  "handlers outside a drag, and window-level handlers the page registered earlier still reach the application.";

const STOP_LABEL: Readonly<Record<ProjectionStructureStopV1, string>> = Object.freeze({
  recursive: "recursive",
  package: "package",
  "not-component": "not a component",
  dynamic: "dynamic",
});

interface RowContext {
  readonly store: ProjectionStore;
  readonly actions: ProjectionStructureActions;
  /** The tree item id of each shown row, for `aria-activedescendant`. */
  readonly ids: Accessor<ReadonlyMap<string, string>>;
  readonly moves: StructureViewMovesV1 | undefined;
  /** The row "Move to…"'s keyboard cursor is on; null when not choosing. */
  readonly cursor: Accessor<string | null>;
  readonly drag: StructureViewDragV1 | undefined;
}

/** What the tree takes of the drag: its rows' presses, the indicator and the pointer. */
export type StructureViewDragV1 = Pick<StructureDragBinding, "treePress" | "indicator" | "pointer">;

/**
 * The dragged row following the pointer; the drag's status line above the tree stays what assistive
 * technology reads (Q5).
 */
export function StructureDragChip(props: { readonly at: StructureDragPointerV1 }): JSX.Element {
  return (
    <Portal>
      <div
        {...HELM_OVERLAY_MARKS}
        aria-hidden="true"
        data-projection-structure-drag-chip=""
        class="pointer-events-none fixed left-0 top-0 z-50 flex h-7 max-w-60 items-center gap-1.5 rounded-md border border-border bg-popover px-2 text-sm text-popover-foreground shadow-md"
        style={{ transform: `translate(${props.at.x + 12}px, ${props.at.y + 14}px)` }}
      >
        <HelmIcon name="move" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="truncate font-mono">{props.at.label}</span>
      </div>
    </Portal>
  );
}

/** The hovered row's drop indicator classes (static literals for the stylesheet generator). */
function dropClass(shown: StructureDragIndicatorV1 | null): string {
  if (shown === null) return "";
  const target = shown.tone === "target";
  if (shown.line === "before")
    return target
      ? "before:absolute before:-top-px before:left-6 before:right-1 before:h-0.5 before:rounded-full before:bg-info"
      : "before:absolute before:-top-px before:left-6 before:right-1 before:h-0.5 before:rounded-full before:bg-muted-foreground";
  if (shown.line === "after")
    return target
      ? "after:absolute after:-bottom-px after:left-6 after:right-1 after:h-0.5 after:rounded-full after:bg-info"
      : "after:absolute after:-bottom-px after:left-6 after:right-1 after:h-0.5 after:rounded-full after:bg-muted-foreground";
  return target
    ? "bg-info/10 ring-1 ring-inset ring-info"
    : "bg-muted ring-1 ring-inset ring-muted-foreground";
}

/** A row's count, join reason or expansion state, beside its label. */
function RowFacts(props: {
  readonly context: RowContext;
  readonly row: ProjectionStructureRowV1;
}): JSX.Element {
  const join = () => props.context.actions.join()?.get(props.row.key);
  const expansion = () => props.row.expansion;
  return (
    <>
      <Show when={join()} keyed>
        {(value) => {
          if (value.kind === "source-only")
            return (
              <span
                class="ml-auto shrink-0 text-xs text-muted-foreground"
                title={PROJECTION_STRUCTURE_SOURCE_ONLY_TEXT[value.reason]}
              >
                source only
              </span>
            );
          if (value.kind === "region") return null;
          return (
            <span
              class={
                value.count.kind === "basis-differs"
                  ? "ml-auto shrink-0 text-xs text-warning-foreground"
                  : "ml-auto shrink-0 text-xs text-muted-foreground"
              }
              data-projection-structure-count={value.count.kind}
            >
              {projectionRowCountTextV1(value.count)}
            </span>
          );
        }}
      </Show>
      <Show when={expansion()} keyed>
        {(value) => {
          if (value.state === "stopped")
            return (
              <Badge
                variant="outline"
                class="shrink-0 text-muted-foreground"
                title={PROJECTION_STRUCTURE_STOP_TEXT[value.reason]}
                data-projection-structure-stop={value.reason}
              >
                {STOP_LABEL[value.reason]}
              </Badge>
            );
          if (value.state === "loading")
            return (
              <span
                class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
                role="status"
              >
                <Spinner class="size-3" />
                Loading…
              </span>
            );
          if (value.state === "failed")
            return (
              <span class="flex min-w-0 items-center gap-1 text-xs text-destructive" role="alert">
                <span class="min-w-0 break-words">{value.message}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={(event: MouseEvent) => {
                    event.stopPropagation();
                    props.context.store.retryDetail(value.node);
                  }}
                >
                  Retry
                </Button>
              </span>
            );
          return null;
        }}
      </Show>
    </>
  );
}

const openable = (expansion: ProjectionStructureExpansionV1 | undefined): boolean =>
  expansion !== undefined && expansion.state !== "stopped";

function StructureRow(props: {
  readonly context: RowContext;
  readonly row: ProjectionStructureRowV1;
  readonly level: number;
}): JSX.Element {
  const actions = props.context.actions;
  const selected = () => actions.selection().selection?.row.key === props.row.key;
  const open = () => openable(props.row.expansion) && actions.isExpanded(props.row.key);
  // The definition stays drawn while it slides closed: a collapsed expansion has no rows of its own.
  let lastExpansion: Extract<ProjectionStructureExpansionV1, { state: "expanded" }> | null = null;
  const expandedRows = createMemo(() => {
    const now = props.row.expansion?.state === "expanded" ? props.row.expansion : null;
    if (now !== null) lastExpansion = now;
    return now ?? (openable(props.row.expansion) ? lastExpansion : null);
  });
  const drop = () => {
    const shown = props.context.drag?.indicator() ?? null;
    return dropClass(shown?.row === props.row.key ? shown : null);
  };
  // The dragged row is the selected one (a drag starts on it) while a drop is shown.
  const dragged = () => selected() && (props.context.drag?.indicator() ?? null) !== null;
  const base = () =>
    props.context.cursor() === props.row.key
      ? "relative flex h-7 min-w-0 cursor-default items-center gap-1 rounded-md pr-1 ring-1 ring-inset ring-muted-foreground hover:bg-accent"
      : selected()
        ? "relative flex h-7 min-w-0 cursor-default items-center gap-1 rounded-md bg-accent pr-1 text-accent-foreground"
        : "relative flex h-7 min-w-0 cursor-default items-center gap-1 rounded-md pr-1 hover:bg-accent";
  return (
    <li role="none">
      <div
        role="treeitem"
        id={props.context.ids().get(props.row.key)}
        aria-level={String(props.level)}
        aria-selected={selected() ? "true" : "false"}
        aria-expanded={openable(props.row.expansion) ? (open() ? "true" : "false") : undefined}
        data-projection-structure-row=""
        data-projection-structure-key={props.row.key}
        class={[base(), drop(), dragged() ? "opacity-40" : ""]}
        onPointerDown={(event: PointerEvent) =>
          props.context.drag?.treePress(props.row, event.currentTarget as HTMLElement, event)
        }
        onClick={() => {
          if (props.context.moves?.chooseDestination(props.row) !== true) actions.select(props.row);
        }}
      >
        <Show when={openable(props.row.expansion)} fallback={<span class="w-5 shrink-0" />}>
          <button
            type="button"
            tabindex={-1}
            class="group/trigger flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
            aria-label={`${open() ? "Collapse" : "Expand"} ${props.row.label.text}`}
            data-expanded={open() ? "" : undefined}
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              actions.toggle(props.row.key);
            }}
          >
            <FoldChevron tree />
          </button>
        </Show>
        <span
          class={
            props.row.label.dynamic
              ? "min-w-0 truncate font-mono text-xs italic"
              : "min-w-0 truncate font-mono text-xs"
          }
        >
          {props.row.label.text}
        </span>
        <RowFacts context={props.context} row={props.row} />
      </div>
      <Show when={props.row.children.length > 0}>
        <ul role="group" class="ml-2.5 border-l border-border pl-2">
          <For each={props.row.children} keyed={(row) => row.key}>
            {(child) => (
              <StructureRow context={props.context} row={child()} level={props.level + 1} />
            )}
          </For>
        </ul>
      </Show>
      {/* The definition boundary: the used component's own elements, counted for this use only. */}
      {/* The definition boundary (Q7): a dashed start rule, its label a 13 px muted heading; the
          branch slides as TraceWaterfall's does and is inert while closed. */}
      <Show when={expandedRows()}>
        {(expansion) => (
          <div
            class="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out data-[collapsed]:grid-rows-[0fr] data-[collapsed]:opacity-0 motion-reduce:transition-none"
            data-collapsed={open() ? undefined : ""}
            aria-hidden={open() ? undefined : "true"}
            inert={!open()}
          >
            <div
              class="ml-2.5 min-h-0 overflow-hidden border-l border-dashed border-border pl-2"
              data-projection-structure-definition=""
            >
              <h4
                class="truncate pb-0.5 pt-1 text-xs font-medium text-muted-foreground"
                title={expansion().definition.declaration.modulePath}
              >
                Definition of {expansion().definition.declaration.localName} ·{" "}
                <span class="font-mono font-normal">
                  {expansion().definition.declaration.modulePath}
                </span>
              </h4>
              <Show
                when={expansion().rows.length > 0}
                fallback={<p class="text-xs text-muted-foreground">No elements.</p>}
              >
                <ul role="group">
                  <For each={expansion().rows} keyed={(row) => row.key}>
                    {(inner) => (
                      <StructureRow context={props.context} row={inner()} level={props.level + 1} />
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </li>
  );
}

function StructureTree(props: {
  readonly context: RowContext;
  readonly tree: ProjectionStructureTreeV1;
}): JSX.Element {
  // Rows are keyed by their key and the tree is not keyed by its object, so a rebuilt structure
  // keeps its rows mounted and a closing definition can slide.
  const ready = () => (props.tree.phase === "ready" ? props.tree : null);
  const failed = () => (props.tree.phase === "failed" ? props.tree : null);
  return (
    <Show
      when={ready()}
      fallback={
        <Show when={failed()} fallback={<ListLoading label="Loading the structure" size="sm" />}>
          {(tree) => (
            <ListFailure
              title="The structure could not load"
              message={tree().message}
              onRetry={() => props.context.store.retryDetail(tree().node)}
            />
          )}
        </Show>
      }
    >
      {(tree) => (
        <For each={tree().groups} keyed={false}>
          {(group) => (
            <div class="space-y-0.5" data-projection-structure-group="">
              <h4
                class={
                  group().own
                    ? "text-xs font-medium text-foreground"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {group().label}
              </h4>
              <Show
                when={group().rows.length > 0}
                fallback={<p class="text-xs text-muted-foreground">No elements.</p>}
              >
                <ul role="group">
                  <For each={group().rows} keyed={(row) => row.key}>
                    {(row) => <StructureRow context={props.context} row={row()} level={1} />}
                  </For>
                </ul>
              </Show>
            </div>
          )}
        </For>
      )}
    </Show>
  );
}

/** Opens a row's file at its line (Open source, R8). */
export type StructureOpenSourceV1 = (source: {
  readonly path: string;
  readonly line: number;
}) => void;

/** The selection, a reveal in flight or why the last one stopped, one following a save or why it cleared, and the selected row's actions. */
function SelectionBar(props: {
  readonly actions: ProjectionStructureActions;
  readonly openSource: StructureOpenSourceV1 | undefined;
}): JSX.Element {
  const state = () => props.actions.selection();
  return (
    <>
      <Show when={state().reveal !== null}>
        <p class="text-xs text-muted-foreground" role="status">
          Finding the clicked element…
        </p>
      </Show>
      <Show
        when={state().rebase !== null || (state().moved !== null && state().selection === null)}
      >
        <p
          class="text-xs text-muted-foreground"
          role="status"
          data-projection-structure-following=""
        >
          Following the selection to the new revision…
        </p>
      </Show>
      <Show when={state().cleared}>
        {(cleared) => (
          <p
            class="break-words text-xs text-warning-foreground"
            role="status"
            data-projection-structure-cleared={cleared().reason}
          >
            {projectionSelectionClearedTextV1(cleared())}
          </p>
        )}
      </Show>
      <Show when={state().stopped}>
        {(stop) => (
          <p
            class="break-words text-xs text-warning-foreground"
            role="status"
            data-projection-structure-stop-reason={stop().reason}
          >
            {projectionRevealStopTextV1(stop())}
          </p>
        )}
      </Show>
      <Show when={state().selection}>
        {(selection) => (
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="min-w-0 truncate">
              Selected{" "}
              <span class="font-mono">
                {projectionStructureLabelV1(selection().row.site.head).text}
              </span>
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              title="Select the element or use this row is inside (Left)"
              disabled={props.actions.parent() === undefined}
              onClick={() => props.actions.selectParent()}
            >
              Parent
            </Button>
            <Show when={props.openSource}>
              {(open) => (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  title="Show this element's file in Files, at its line"
                  data-projection-structure-open-source=""
                  onClick={() =>
                    open()(
                      projectionStructureSourceV1(
                        selection().row,
                        props.actions.structure() ?? undefined,
                      ),
                    )
                  }
                >
                  Open source
                </Button>
              )}
            </Show>
          </div>
        )}
      </Show>
    </>
  );
}

export function StructureView(props: {
  readonly store: ProjectionStore;
  readonly actions: ProjectionStructureActions;
  readonly moves?: StructureViewMovesV1;
  readonly drag?: StructureViewDragV1;
  /** Open source on the selected row; absent, the action is not offered. */
  readonly openSource?: StructureOpenSourceV1;
}): JSX.Element {
  const actions = props.actions;
  let tree: HTMLDivElement | undefined;
  const ids = createMemo(
    () =>
      new Map(
        actions.visible().map((row, at) => [row.key, `projection-structure-row-${String(at)}`]),
      ),
  );
  const choosing = () => props.moves?.moveTo()?.phase === "choosing";
  const [cursorAt, setCursor] = createSignal<string | null>(null, { ownedWrite: true });
  const cursor = () => (choosing() ? cursorAt() : null);
  // Each "Move to…" starts its cursor at the selection and takes focus, so Esc and the keys reach
  // the tree: the button that started it is gone.
  createEffect(choosing, (on) => {
    setCursor(null);
    if (on) tree?.focus({ preventScroll: true });
  });
  const active = () => {
    const key = cursor() ?? actions.selection().selection?.row.key;
    return key === undefined ? undefined : ids().get(key);
  };
  createEffect(active, (id) => {
    if (id !== undefined) tree?.querySelector(`#${id}`)?.scrollIntoView({ block: "nearest" });
  });
  const context: RowContext = {
    store: props.store,
    actions,
    ids,
    moves: props.moves,
    cursor,
    drag: props.drag,
  };
  const roots = () => actions.roots();
  const hasRows = (): boolean => (actions.structure()?.rows.size ?? 0) > 0;
  return (
    <section aria-label="Structure" class="space-y-2" data-projection-structure="">
      <h3 class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        Structure
      </h3>
      <Show
        when={
          roots()?.source === "outline"
            ? (roots() as Extract<ReturnType<typeof roots>, { source: "outline" }>)
            : null
        }
      >
        {(outline) => (
          <p
            class="break-words text-xs text-muted-foreground"
            role="status"
            data-projection-structure-roots={outline().reason}
          >
            {PROJECTION_STRUCTURE_ROOT_REASON_TEXT[outline().reason]}
          </p>
        )}
      </Show>
      <For
        each={
          roots()?.source === "page"
            ? ((roots() as Extract<ReturnType<typeof roots>, { source: "page" }>).omitted ?? [])
            : []
        }
      >
        {(reason) => (
          <p
            class="break-words text-xs text-muted-foreground"
            role="status"
            data-projection-structure-roots-omitted={reason}
          >
            {PROJECTION_STRUCTURE_ROOT_OMITTED_TEXT[reason]}
          </p>
        )}
      </For>
      <Show when={actions.selecting()}>
        <p
          class="break-words text-xs text-muted-foreground"
          role="note"
          data-projection-structure-input-limit=""
        >
          {INPUT_LIMIT_TEXT}
        </p>
      </Show>
      <SelectionBar actions={actions} openSource={props.openSource} />
      <Show when={props.moves?.moveTo()?.phase === "choosing"}>
        <p
          class="text-xs text-muted-foreground"
          role="status"
          data-projection-structure-choosing=""
        >
          Click the row to move the selected element to, or pick it with the arrow keys and Enter.
          Esc cancels.
        </p>
      </Show>
      <Show when={props.drag?.indicator()}>
        {(shown) => (
          <p
            class="break-words text-xs text-muted-foreground"
            role="status"
            data-projection-structure-drag={shown().status}
          >
            {shown().label}
          </p>
        )}
      </Show>
      <Show when={props.drag?.pointer()}>{(at) => <StructureDragChip at={at()} />}</Show>
      <Show
        when={(roots()?.nodes.length ?? 0) > 0}
        fallback={
          <p class="text-xs text-muted-foreground">
            Select a component in the outline, or pick an element on the page.
          </p>
        }
      >
        {/* A tree with no rows yet (loading, failed, or no elements) is no tree: ARIA's tree needs
            its tree items, so the box takes the role, the label and the focus only once it has rows. */}
        <div
          ref={tree}
          role={hasRows() ? "tree" : undefined}
          tabindex={hasRows() ? 0 : undefined}
          aria-label={hasRows() ? "Elements" : undefined}
          aria-activedescendant={hasRows() ? active() : undefined}
          data-projection-structure-tree=""
          class="space-y-2 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => tree?.focus({ preventScroll: true })}
          onKeyDown={(event: KeyboardEvent) => {
            const move = projectionStructureMoveKeyV1(event);
            if (move !== null) {
              // Consumed offered or not: Alt+Left and Alt+Right are the browser's Back and Forward.
              event.preventDefault();
              props.moves?.move({ kind: move });
              return;
            }
            if (event.key === "Escape" && props.moves?.cancelMoveTo() === true) {
              event.preventDefault();
              return;
            }
            if (choosing()) {
              const at = cursor() ?? actions.selection().selection?.row.key ?? null;
              if (event.key === "Enter") {
                const row = actions.visible().find((candidate) => candidate.key === at);
                if (row !== undefined) props.moves?.chooseDestination(row);
                event.preventDefault();
                return;
              }
              if (actions.key(event.key, { at, to: (row) => setCursor(row.key) }))
                event.preventDefault();
              return;
            }
            if (actions.key(event.key)) event.preventDefault();
          }}
        >
          <For each={actions.structure()?.trees ?? []} keyed={(tree) => tree.node}>
            {(item) => <StructureTree context={context} tree={item()} />}
          </For>
        </div>
      </Show>
    </section>
  );
}
