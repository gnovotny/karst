// The Projection tab: a fixed header (filter, Tree | Graph | Files, Pick) over area problems with
// their repairs and the outline (area tree, members by group, the unassigned nodes). A selected
// node's page replaces the outline until Back; under a graph shown in the tab it sits below the
// graph. Files replaces the outline with the accepted source's tree (`file-tree-view.tsx`) and its
// viewer (`file-viewer.tsx`).
// The shell mounts the tab on its first show (`browser-shell/src/project-browser-settings.ts`).
//
// Its state is a `ProjectionStore` (`projection-store.ts`), which the graph view shares: one
// selection, one graph, one set of repairs. Its page actions (Ask about this, navigate, highlight)
// are `projection-page-actions.ts`; the Structure view on a component's page, with the pick
// button's select mode, is `projection-structure-view.tsx`; the inspector and palette below it are
// `structure-inspector-view.tsx` over `structure-inspector-session.ts`. The graph and an open file
// show in the side panel when there is room, else in the tab (`projection-graph-placement.ts`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { helmPageChannel } from "@karst/chat/binding";
import { confirmOperationCommand } from "@karst/chat/operation-confirmation";
import type { ElementPickerDrag } from "@karst/chat/element-picker";
import {
  Badge,
  Button,
  Callout,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextField,
  TextFieldInput,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@karst/catalog";
import type {
  ApplicationAreaNodeV1,
  ApplicationEdgeV1,
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  createEffect,
  createMemo,
  createSignal,
  Errored,
  For,
  onCleanup,
  Show,
  untrack,
} from "solid-js";

import { copyText } from "./accounts-model";
import { studioStripPaths } from "./dock-outline";
import { SectionSheet } from "./section-sheet";
import { FileStore, type FilesSourcePort } from "./file-store";
import { FileTreeView } from "./file-tree-view";
import { FileViewer } from "./file-viewer";
import { helmHistoryStatusSource, type HistoryStatusSource } from "./history-channel";
import { ListFailure, ListLoading, ListMessage } from "./list-status";
import { HELM_SHELL_CHANGED_EVENT, helmShellHost, helmTabVisible } from "./helm-shell";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { filesSourcePageChannel } from "./files-source-channel";
import { projectionPageChannel, type ProjectionChannel } from "./projection-channel";
import {
  ProjectionGraphView,
  projectionGraphRuntimeLoader,
  type ProjectionGraphRuntime,
} from "./projection-graph";
import { PROJECTION_NODE_TOKENS, type ProjectionGraphToken } from "./projection-graph-data";
import {
  encodeProjectionSide,
  initialProjectionGraphPlacement,
  nextProjectionGraphPlacement,
  PROJECTION_FILES_OWNER,
  PROJECTION_GRAPH_OWNER,
  projectionSideHolder,
  restoreProjectionSide,
  type ProjectionGraphMode,
  type ProjectionGraphPlacement,
  type ProjectionGraphPlacementEvent,
  type ProjectionViewerMode,
} from "./projection-graph-placement";
import {
  acceptKey,
  acceptOperations,
  filterProjectionOutline,
  inferredText,
  projectionBasisKey,
  projectionChipNodes,
  projectionModulePath,
  PROJECTION_GROUP_LABELS,
  PROJECTION_KIND_LABELS,
  projectionKindOf,
  projectionRelationshipStartsOpen,
  projectionRelationships,
  PROJECTION_TOP_FOLD,
  PROJECTION_UNASSIGNED_FOLD,
  projectionGroupFold,
  foldProjectionBranch,
  NO_PROJECTION_FOLDS,
  projectionBranchOpen,
  type ProjectionFolds,
  type ProjectionAreaBranch,
  type ProjectionGroup,
  type ProjectionRepairOption,
  type ProjectionRepairRow,
} from "./projection-model";
import {
  useProjectionPage,
  type ProjectionPageActions,
  type ProjectionPageEnvironment,
} from "./projection-page-actions";
import { projectionRoutePathV1, type ProjectionServedReleaseV1 } from "./projection-page-links";
import {
  createProjectionStore,
  type ProjectionStore,
  type ProjectionView,
} from "./projection-store";
import { useProjectionStructure } from "./projection-structure-actions";
import { projectionRowBasisDiffersV1 } from "./projection-structure-page";
import { useStructureDrag } from "./structure-drag-binding";
import { useStructurePageEdit } from "./structure-page-edit";
import { StructurePageHandle } from "./structure-page-handle";
import { StructureView } from "./projection-structure-view";
import { helmPageSelection } from "./selection";
import { FoldChevron, RowCard, TitledSection } from "./settings-layout";
import { helmSidePanel } from "./side-panel";
import { HELM_STORAGE_KEYS, readStored, writeStored } from "./storage";
import { structureConfirmOutcomeV1 } from "./structure-gesture";
import {
  createStructureInspectorSession,
  type StructureConfirmV1,
  type StructureInspectorSession,
  type StructureMoveTreeV1,
} from "./structure-inspector-session";
import { StructureInspector } from "./structure-inspector-view";
import { structurePreviewObservedV1 } from "./structure-local-preview";

// ---------------------------------------------------------------------------------------------
// Repairs
// ---------------------------------------------------------------------------------------------

/** A save's progress and outcome, in the row it belongs to. */
function RepairStatus(props: {
  readonly store: ProjectionStore;
  readonly stateKey: string;
}): JSX.Element {
  const state = () => props.store.repairState(props.stateKey);
  // Keyed: each state renders afresh (a non-keyed callback body is untracked).
  return (
    <Show when={state()} keyed>
      {(value) => {
        if (value.phase === "saving")
          return (
            <span class="text-xs text-muted-foreground" role="status">
              Saving…
            </span>
          );
        if (value.phase === "unchanged")
          return (
            <span class="text-xs text-muted-foreground" role="status">
              Already so; nothing was saved.
            </span>
          );
        if (value.phase === "stale")
          return (
            <span class="text-xs text-warning-foreground" role="status">
              The application changed; this shows it now. Save again to apply.
            </span>
          );
        if (value.phase === "unknown")
          return (
            <span class="flex flex-wrap items-center gap-2 text-xs text-destructive" role="alert">
              <span class="min-w-0 break-words">{value.message}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={props.store.saving()}
                onClick={() => props.store.retryRepair(props.stateKey)}
              >
                Retry
              </Button>
            </span>
          );
        if (value.phase === "confirm")
          return (
            <span
              class="flex flex-wrap items-center gap-2 text-xs text-warning-foreground"
              role="alert"
            >
              <span class="min-w-0 break-words">{value.message}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={props.store.saving()}
                onClick={() => props.store.confirmRepair(props.stateKey)}
              >
                Confirm and save
              </Button>
            </span>
          );
        return (
          <span class="min-w-0 break-words text-xs text-destructive" role="alert">
            {value.message}
          </span>
        );
      }}
    </Show>
  );
}

/** Whether repair row `key` is being saved: its button shows `loading`, the others wait. */
const savingRow = (store: ProjectionStore, key: string): boolean =>
  store.repairState(key)?.phase === "saving";

/** The area select of a repair that needs a choice: candidates first; choosing one saves. */
function RepairChoice(props: {
  readonly store: ProjectionStore;
  readonly row: ProjectionRepairRow;
  readonly label: string;
  readonly options: readonly ProjectionRepairOption[];
}): JSX.Element {
  const state = () => props.store.repairState(props.row.key);
  const kept = createMemo(() => {
    const current = state();
    const choice = current !== undefined && "choice" in current ? current.choice : undefined;
    return props.options.find((option) => option.value === choice) ?? null;
  });
  const choose = (option: ProjectionRepairOption) =>
    props.store.repair(props.row.key, option.operations, option.value);
  return (
    <div class="flex flex-wrap items-center gap-2">
      <Select<ProjectionRepairOption>
        options={[...props.options]}
        optionValue="value"
        optionTextValue="label"
        value={kept()}
        placeholder={props.label}
        disabled={props.store.saving()}
        onChange={(option) => {
          if (option) choose(option);
        }}
        itemComponent={(item) => (
          <SelectItem item={item.item}>
            {item.item.rawValue.label}
            <Show when={item.item.rawValue.candidate}>
              <span class="ml-2 text-xs text-muted-foreground">suggested</span>
            </Show>
          </SelectItem>
        )}
      >
        <SelectTrigger aria-label={props.label} class="h-8 min-w-40 text-xs">
          <SelectValue<ProjectionRepairOption>>
            {(selection) => selection.selectedOption()?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent data-helm-overlay="" class="max-h-60 overflow-y-auto" />
      </Select>
      {/* A stale basis or a refusal keeps the choice; the select cannot choose it again, so Save sends it. */}
      <Show when={state()?.phase === "stale" || state()?.phase === "refused" ? kept() : null}>
        {(option) => (
          <Button
            type="button"
            size="sm"
            disabled={props.store.saving()}
            onClick={() => choose(option())}
          >
            Save
          </Button>
        )}
      </Show>
    </div>
  );
}

/** One area problem: what it says, its repair, and asking the chat about its nodes. */
function RepairRow(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly row: ProjectionRepairRow;
}): JSX.Element {
  const repair = () => props.row.repair;
  const chips = () => projectionChipNodes(props.view.index, props.row.diagnostic.nodes);
  return (
    <li
      class="relative grid gap-2 border-border px-4 py-3 not-first:border-t"
      data-projection-repair={props.row.diagnostic.reason}
    >
      <p class="break-words text-sm">{props.row.text}</p>
      <div class="flex flex-wrap items-center justify-end gap-2">
        <Show
          when={
            repair().kind === "save"
              ? (repair() as Extract<ProjectionRepairRow["repair"], { kind: "save" }>)
              : null
          }
        >
          {(save) => (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={props.store.saving() && !savingRow(props.store, props.row.key)}
              loading={savingRow(props.store, props.row.key)}
              onClick={() => props.store.repair(props.row.key, save().operations)}
            >
              {save().label}
            </Button>
          )}
        </Show>
        <Show
          when={
            repair().kind === "choose"
              ? (repair() as Extract<ProjectionRepairRow["repair"], { kind: "choose" }>)
              : null
          }
        >
          {(choose) => (
            <RepairChoice
              store={props.store}
              row={props.row}
              label={choose().label}
              options={choose().options}
            />
          )}
        </Show>
        <Show
          when={
            repair().kind === "by-hand"
              ? (repair() as Extract<ProjectionRepairRow["repair"], { kind: "by-hand" }>)
              : null
          }
        >
          {(byHand) => (
            <span
              class="min-w-0 break-words text-xs text-muted-foreground"
              data-projection-by-hand=""
            >
              Edit by hand{byHand().paths.length === 0 ? "." : ": "}
              <For each={byHand().paths}>
                {(path, index) => (
                  <>
                    <Show when={index() > 0}>{", "}</Show>
                    <span class="font-mono">{path}</span>
                  </>
                )}
              </For>
            </span>
          )}
        </Show>
        <Show when={chips().length > 0}>
          <Button type="button" size="sm" variant="ghost" onClick={() => props.page.ask(chips())}>
            {repair().kind === "by-hand" ? "Ask in chat" : "Ask about this"}
          </Button>
        </Show>
        <RepairStatus store={props.store} stateKey={props.row.key} />
      </div>
    </li>
  );
}

function DiagnosticsList(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly rows: readonly ProjectionRepairRow[];
}): JSX.Element {
  return (
    <Show when={props.rows.length > 0}>
      {/* A group heading with a count, over one card of rows. */}
      <TitledSection
        data-projection-diagnostics=""
        title={
          <span class="inline-flex items-center gap-1.5">
            Area problems
            <Badge variant="warning">{String(props.rows.length)}</Badge>
          </span>
        }
      >
        <RowCard>
          <ul>
            <For each={props.rows}>
              {(row) => (
                <RepairRow store={props.store} view={props.view} page={props.page} row={row} />
              )}
            </For>
          </ul>
        </RowCard>
      </TitledSection>
    </Show>
  );
}

// ---------------------------------------------------------------------------------------------
// Outline
// ---------------------------------------------------------------------------------------------

/** An inferred member's mark and its Accept button (`member.tag` into the inferred area). */
function InferredMark(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly row: ApplicationRowV1;
}): JSX.Element {
  const accept = () => acceptOperations(props.row);
  return (
    <Show when={inferredText(props.view.index, props.row)}>
      {(text) => (
        <>
          <span
            class="text-xs italic text-muted-foreground"
            title={text()}
            data-projection-inferred={props.row.areaInferred?.rule}
          >
            {props.row.areaInferred?.rule}
          </span>
          <Show when={accept()}>
            {(operations) => (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="h-6 px-2"
                disabled={props.store.saving() && !savingRow(props.store, acceptKey(props.row.id))}
                loading={savingRow(props.store, acceptKey(props.row.id))}
                title={`Tag into ${props.row.area ?? ""}`}
                onClick={() => props.store.repair(acceptKey(props.row.id), operations())}
              >
                Accept
              </Button>
            )}
          </Show>
          <RepairStatus store={props.store} stateKey={acceptKey(props.row.id)} />
        </>
      )}
    </Show>
  );
}

// The outline: 32 px rows indented 20 px per level, each branch led by the settings chevron
// (`FoldChevron`). A closing branch shrinks its grid row to zero and fades over 160 ms, and is
// `inert` while closed. The current row sits on `bg-card`; a row's "…" menu shows while the row
// has the pointer or the focus.

/** The fold state the outline reads, kept by the tab for its lifetime. */
interface OutlineFolds {
  readonly open: (key: string) => boolean;
  readonly set: (key: string, open: boolean) => void;
}

/** Which way an arrow key folds a branch: Right opens it and Left closes it, as in a file tree. */
const ARROW_OPENS: ReadonlyMap<string, boolean> = new Map([
  ["ArrowRight", true],
  ["ArrowLeft", false],
]);

/** The keydown handler of the row that leads the branch `key`. */
const arrowFolds =
  (folds: OutlineFolds, key: string) =>
  (event: KeyboardEvent): void => {
    const open = ARROW_OPENS.get(event.key);
    if (open === undefined) return;
    event.preventDefault();
    folds.set(key, open);
  };

/** The row's chevron: absolute in the 20 px column of its level, its hit area the row's start. */
function BranchToggle(props: {
  readonly name: string;
  readonly open: boolean;
  readonly controls: string;
  readonly depth: number;
  readonly onToggle: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      class="group/trigger absolute top-1.5 z-10 flex size-5 items-center justify-center rounded-sm text-muted-foreground before:absolute before:-inset-y-1.5 before:-left-1.5 before:-right-0.5 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      style={{ left: `${6 + props.depth * 20}px` }}
      aria-label={`Members of ${props.name}`}
      aria-expanded={props.open ? "true" : "false"}
      data-expanded={props.open ? "" : undefined}
      aria-controls={props.controls}
      onClick={() => props.onToggle()}
    >
      <FoldChevron tree />
    </button>
  );
}

/** A branch's members; it closes as its grid row goes to zero, `inert` while closed. */
function Branch(props: {
  readonly id: string;
  readonly open: boolean;
  readonly label: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <div
      id={props.id}
      class="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-160 ease-out data-[collapsed]:grid-rows-[0fr] data-[collapsed]:opacity-0 motion-reduce:transition-none"
      data-collapsed={props.open ? undefined : ""}
      aria-hidden={props.open ? undefined : "true"}
      inert={!props.open}
    >
      <div class="min-h-0 overflow-hidden" aria-label={props.label} role="group">
        {props.children}
      </div>
    </div>
  );
}

/** A row's "…" menu: Ask about this, and Go to page on a route. */
function RowMenu(props: {
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly row: ApplicationRowV1;
}): JSX.Element {
  return (
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger
        as={Button}
        size="icon-xs"
        variant="ghost"
        class="absolute right-1 top-1 size-6 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 data-[expanded]:text-foreground data-[expanded]:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
        aria-label={`More actions for ${props.row.name}`}
        data-projection-row-menu=""
      >
        <HelmIcon name="ellipsis" />
      </DropdownMenuTrigger>
      <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
        <DropdownMenuItem
          onSelect={() => props.page.ask(projectionChipNodes(props.view.index, [props.row.id]))}
        >
          Ask about this
        </DropdownMenuItem>
        <Show when={projectionRoutePathV1(props.row)}>
          {(path) => (
            <DropdownMenuItem onSelect={() => props.page.navigate(path())}>
              Go to {path()}
            </DropdownMenuItem>
          )}
        </Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One row: the chevron when it has a branch, the name across the row (a second click deselects),
 * trailing meta, and the menu. `meta` may hold buttons, so it sits beside the name, not inside it.
 */
function OutlineRow(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly row: ApplicationRowV1;
  readonly depth: number;
  readonly strong?: boolean;
  readonly toggle?: JSX.Element;
  readonly meta?: JSX.Element;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}): JSX.Element {
  const selected = () => props.store.selected() === props.row.id;
  return (
    <div class="group/row relative flex min-w-0 items-center rounded-md pr-8 hover:bg-accent has-[>button[aria-current]]:bg-card">
      {props.toggle}
      <button
        type="button"
        class={[
          "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md pr-2 text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring aria-[current]:text-foreground",
          props.strong ? "font-medium text-foreground" : "text-foreground/80",
        ]}
        style={{ "padding-left": `${7 + 20 + props.depth * 20}px` }}
        aria-current={selected() ? "true" : undefined}
        title={props.row.id}
        onClick={() => props.store.select(selected() ? null : props.row.id)}
        onKeyDown={(event) => props.onKeyDown?.(event)}
      >
        <span class="min-w-0 truncate">{props.row.name}</span>
      </button>
      <span class="flex shrink-0 items-center gap-1 text-xs text-muted-foreground empty:hidden">
        {props.meta}
      </span>
      <RowMenu view={props.view} page={props.page} row={props.row} />
    </div>
  );
}

/**
 * A fold's heading: one button over the row, Settings's chevron in its level's column, the label
 * in small capitals so it does not read as a node, and a count. Outline groups and the detail's
 * relationship groups use it.
 */
function FoldHeading(props: {
  readonly label: string;
  readonly count: number;
  readonly open: boolean;
  readonly controls: string;
  readonly depth: number;
  readonly onToggle: () => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}): JSX.Element {
  return (
    <Button
      variant="unstyled"
      class="group/trigger flex h-7 w-full items-center justify-start gap-px rounded-md pl-0 pr-8 text-left text-[length:inherit] font-normal text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      style={{ "padding-left": `${6 + props.depth * 20}px` }}
      aria-expanded={props.open ? "true" : "false"}
      data-expanded={props.open ? "" : undefined}
      aria-controls={props.controls}
      onClick={() => props.onToggle()}
      onKeyDown={(event) => props.onKeyDown(event)}
    >
      <span class="flex size-5 shrink-0 items-center justify-center">
        <FoldChevron tree />
      </span>
      <span class="min-w-0 flex-1 truncate text-[11px] font-medium uppercase tracking-wider">
        {props.label}
      </span>
      <span class="shrink-0 text-xs tabular-nums">{String(props.count)}</span>
    </Button>
  );
}

/** A branch's groups, each a fold of its rows one level in. `branch` names the branch in fold keys. */
function Groups(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly groups: readonly ProjectionGroup[];
  readonly branch: string;
  readonly folds: OutlineFolds;
  readonly depth: number;
}): JSX.Element {
  return (
    <For each={props.groups}>
      {(group) => {
        const key = () => projectionGroupFold(props.branch, group.kind);
        const open = () => props.folds.open(key());
        const id = () => `projection-group-${key().replace(":", "-")}`;
        return (
          <div data-projection-kind={group.kind}>
            <FoldHeading
              label={PROJECTION_GROUP_LABELS[group.kind]}
              count={group.rows.length}
              open={open()}
              controls={id()}
              depth={props.depth}
              onToggle={() => props.folds.set(key(), !open())}
              onKeyDown={arrowFolds(props.folds, key())}
            />
            <Branch id={id()} open={open()} label={PROJECTION_GROUP_LABELS[group.kind]}>
              <ul class="grid gap-0.5">
                <For each={group.rows}>
                  {(row) => (
                    <li data-projection-node={row.id}>
                      <OutlineRow
                        store={props.store}
                        view={props.view}
                        page={props.page}
                        row={row}
                        depth={props.depth + 1}
                        meta={<InferredMark store={props.store} view={props.view} row={row} />}
                      />
                    </li>
                  )}
                </For>
              </ul>
            </Branch>
          </div>
        );
      }}
    </For>
  );
}

function AreaBranch(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly branch: ProjectionAreaBranch;
  readonly folds: OutlineFolds;
  readonly depth: number;
}): JSX.Element {
  const area = (): ApplicationAreaNodeV1 => props.branch.area;
  const open = () => props.folds.open(props.branch.slug);
  const id = () => `projection-area-${props.branch.slug}`;
  return (
    <li data-projection-area={props.branch.slug}>
      <OutlineRow
        store={props.store}
        view={props.view}
        page={props.page}
        row={area()}
        depth={props.depth}
        strong
        toggle={
          <BranchToggle
            name={area().name}
            open={open()}
            controls={id()}
            depth={props.depth}
            onToggle={() => props.folds.set(props.branch.slug, !open())}
          />
        }
        meta={String(area().memberCount)}
        onKeyDown={arrowFolds(props.folds, props.branch.slug)}
      />
      <Branch id={id()} open={open()} label={`Members of ${area().name}`}>
        <Groups
          store={props.store}
          view={props.view}
          page={props.page}
          groups={props.branch.groups}
          branch={props.branch.slug}
          folds={props.folds}
          depth={props.depth + 1}
        />
        <Show when={props.branch.children.length > 0}>
          <ul class="grid gap-0.5">
            <For each={props.branch.children}>
              {(child) => (
                <AreaBranch
                  store={props.store}
                  view={props.view}
                  page={props.page}
                  branch={child}
                  folds={props.folds}
                  depth={props.depth + 1}
                />
              )}
            </For>
          </ul>
        </Show>
      </Branch>
    </li>
  );
}

function Outline(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly query: string;
  readonly folds: ProjectionFolds;
  readonly onFold: (folds: ProjectionFolds) => void;
  readonly onClearQuery: () => void;
}): JSX.Element {
  const outline = createMemo(() => filterProjectionOutline(props.view.outline, props.query));
  const folds: OutlineFolds = {
    open: (key) => projectionBranchOpen(props.folds, key, props.query),
    set: (key, open) => props.onFold(foldProjectionBranch(props.folds, key, open, props.query)),
  };
  const unassignedOpen = () => folds.open(PROJECTION_UNASSIGNED_FOLD);
  return (
    <section aria-label="Outline" class="-mx-2" data-projection-outline="">
      <Show
        when={outline().areas.length > 0 || outline().unassigned.length > 0}
        fallback={
          <Show
            when={props.query.trim() !== ""}
            fallback={<ListMessage title="The application has no nodes." />}
          >
            <ListMessage title="No matches">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => props.onClearQuery()}
              >
                Clear filter
              </Button>
            </ListMessage>
          </Show>
        }
      >
        <ul class="grid gap-0.5">
          <For each={outline().areas}>
            {(branch) => (
              <AreaBranch
                store={props.store}
                view={props.view}
                page={props.page}
                branch={branch}
                folds={folds}
                depth={0}
              />
            )}
          </For>
        </ul>
        <Show
          when={outline().hasAreas}
          fallback={
            <Groups
              store={props.store}
              view={props.view}
              page={props.page}
              groups={outline().unassigned}
              branch={PROJECTION_TOP_FOLD}
              folds={folds}
              depth={0}
            />
          }
        >
          <Show when={outline().unassigned.length > 0}>
            <div data-projection-unassigned="">
              <div class="relative flex items-center">
                <BranchToggle
                  name="Unassigned"
                  open={unassignedOpen()}
                  controls="projection-area-unassigned"
                  depth={0}
                  onToggle={() => folds.set(PROJECTION_UNASSIGNED_FOLD, !unassignedOpen())}
                />
                <p class="flex h-8 items-center pl-[27px] text-sm font-medium">Unassigned</p>
              </div>
              <Branch id="projection-area-unassigned" open={unassignedOpen()} label="Unassigned">
                <Groups
                  store={props.store}
                  view={props.view}
                  page={props.page}
                  groups={outline().unassigned}
                  branch={PROJECTION_UNASSIGNED_FOLD}
                  folds={folds}
                  depth={1}
                />
              </Branch>
            </div>
          </Show>
        </Show>
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Node detail
// ---------------------------------------------------------------------------------------------

/** The kind dot by graph colour token; static literals, which the stylesheet generator reads. */
const TOKEN_DOT: Readonly<Record<ProjectionGraphToken, string>> = Object.freeze({
  "tag-blue": "border-tag-blue-foreground bg-tag-blue",
  "tag-green": "border-tag-green-foreground bg-tag-green",
  "tag-amber": "border-tag-amber-foreground bg-tag-amber",
  "tag-orange": "border-tag-orange-foreground bg-tag-orange",
  "tag-pink": "border-tag-pink-foreground bg-tag-pink",
  "tag-purple": "border-tag-purple-foreground bg-tag-purple",
  "tag-red": "border-tag-red-foreground bg-tag-red",
  "tag-teal": "border-tag-teal-foreground bg-tag-teal",
  "tag-gray": "border-tag-gray-foreground bg-tag-gray",
});

/** A node's kind as the graph colours it; an id the graph does not hold is an empty ring. */
function KindDot(props: { readonly row: ApplicationRowV1 | undefined }): JSX.Element {
  const colour = (): string => {
    const row = props.row;
    if (row === undefined) return "border-muted-foreground";
    return row.kind === "area"
      ? "border-muted-foreground bg-muted"
      : TOKEN_DOT[PROJECTION_NODE_TOKENS[row.kind]];
  };
  return <span aria-hidden="true" class={["size-2.5 shrink-0 rounded-full border", colour()]} />;
}

/** What an edge adds to its other end's row: a relation's name and cardinality, or a gap. */
const edgeNote = (edge: ApplicationEdgeV1): string | undefined =>
  edge.kind === "relates"
    ? `${edge.name} · ${edge.cardinality}${edge.join === undefined ? "" : ` · join ${edge.join}`}`
    : edge.note === "non-provided"
      ? "not provided"
      : undefined;

/** A related node: a row that opens its detail. */
function RelatedNode(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly id: ApplicationNodeIdV1;
  readonly note?: string | undefined;
}): JSX.Element {
  const row = () => props.view.index.rows.get(props.id);
  return (
    <button
      type="button"
      class="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground/80 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:text-muted-foreground"
      title={props.id}
      disabled={row() === undefined}
      onClick={() => props.store.select(props.id)}
    >
      <KindDot row={row()} />
      <span class="min-w-0 truncate">{row()?.name ?? props.id}</span>
      <Show when={props.note}>
        {(note) => (
          <span class="ml-auto min-w-0 shrink-[2] truncate text-xs text-muted-foreground">
            {note()}
          </span>
        )}
      </Show>
    </button>
  );
}

/** A node named in running text: its dot and name, a link that opens its detail. */
function InlineNode(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly id: ApplicationNodeIdV1;
}): JSX.Element {
  const row = () => props.view.index.rows.get(props.id);
  return (
    <Button
      variant="unstyled"
      class="inline-flex h-auto min-w-0 max-w-full items-center justify-start gap-1.5 px-0 text-left text-[length:inherit] font-normal text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline disabled:opacity-100"
      title={props.id}
      disabled={row() === undefined}
      onClick={() => props.store.select(props.id)}
    >
      <KindDot row={row()} />
      <span class="min-w-0 truncate">{row()?.name ?? props.id}</span>
    </Button>
  );
}

const SECTION_HEADING = "text-[11px] font-medium uppercase tracking-wider text-muted-foreground";

function DetailSection(props: {
  readonly title: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <section aria-label={props.title} class="space-y-1.5">
      <h4 class={SECTION_HEADING}>{props.title}</h4>
      {props.children}
    </section>
  );
}

function InfoRow(props: { readonly label: string; readonly children: JSX.Element }): JSX.Element {
  return (
    <>
      <dt class="text-muted-foreground">{props.label}</dt>
      <dd class="min-w-0 break-words">{props.children}</dd>
    </>
  );
}

const fillText = (value: unknown): string => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
};

/** The node's facts, label beside value: where it sits, then what its declaration says. */
function Information(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly row: ApplicationRowV1 | undefined;
  readonly detail: ApplicationNodeDetailV1;
}): JSX.Element {
  const row = () => props.row;
  const showsArea = () =>
    row() !== undefined && row()!.kind !== "area" && props.view.outline.hasAreas;
  const incomplete = () => row()?.incomplete ?? [];
  const detail = () => props.detail;
  const any = () =>
    showsArea() ||
    incomplete().length > 0 ||
    detail().signature !== undefined ||
    detail().doc !== undefined ||
    detail().fields !== undefined ||
    detail().generatedBy !== undefined ||
    detail().node.assembly !== undefined ||
    detail().record !== undefined ||
    (detail().values?.length ?? 0) > 0;
  return (
    <Show when={any()}>
      <DetailSection title="Information">
        <dl class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
          <Show when={showsArea() ? row() : undefined}>
            {(current) => (
              <InfoRow label="Area">
                <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Show when={current().area} fallback="Unassigned">
                    {(slug) => (
                      <InlineNode
                        store={props.store}
                        view={props.view}
                        id={`area:${slug()}` as ApplicationNodeIdV1}
                      />
                    )}
                  </Show>
                  <InferredMark store={props.store} view={props.view} row={current()} />
                </span>
                <Show when={(current().areaCandidates?.length ?? 0) > 0}>
                  <span class="block text-muted-foreground">
                    Candidates: {(current().areaCandidates ?? []).join(", ")}
                  </span>
                </Show>
              </InfoRow>
            )}
          </Show>
          <Show when={incomplete().length > 0}>
            <InfoRow label="Edges">
              <span class="text-warning-foreground">may be missing: {incomplete().join(", ")}</span>
            </InfoRow>
          </Show>
          <Show when={detail().signature}>
            {(fact) => (
              <InfoRow label="Signature">
                <span class="font-mono" data-projection-signature="">
                  {fact().exported ? "export " : ""}
                  {fact().async ? "async " : ""}
                  {detail().node.name}({fact().parameters.join(", ")})
                  {fact().returnType === undefined ? "" : `: ${fact().returnType ?? ""}`}
                </span>
              </InfoRow>
            )}
          </Show>
          <Show when={detail().doc}>
            {(doc) => (
              <InfoRow label="Doc">
                <span class="whitespace-pre-wrap" data-projection-doc="">
                  {doc()}
                </span>
              </InfoRow>
            )}
          </Show>
          <Show when={(detail().values?.length ?? 0) > 0}>
            <InfoRow label="Value">
              <ul class="space-y-0.5 font-mono">
                <For each={detail().values ?? []}>
                  {(value) => (
                    <li>
                      {value.form === "signal" ? "signal " : "const "}
                      {value.names.join(", ")} = {JSON.stringify(value.value)}
                    </li>
                  )}
                </For>
              </ul>
            </InfoRow>
          </Show>
          <Show when={detail().fields}>
            {(fields) => (
              <InfoRow label="Fields">
                <ul class="space-y-0.5 font-mono">
                  <For each={fields()}>
                    {(field) => (
                      <li>
                        {field.name}
                        {"required" in field ? "" : "?"}: {field.type}
                        {"collection" in field ? ` → ${field.collection}` : ""}
                        {"values" in field ? ` (${field.values.join(" | ")})` : ""}
                      </li>
                    )}
                  </For>
                </ul>
              </InfoRow>
            )}
          </Show>
          <Show when={detail().record}>
            {(record) => (
              <InfoRow label="Record">
                <span class="font-mono">{record()}</span>
              </InfoRow>
            )}
          </Show>
          <Show when={detail().node.assembly}>
            {(assembly) => (
              <InfoRow label="Assembly">
                <InlineNode
                  store={props.store}
                  view={props.view}
                  id={assembly() as ApplicationNodeIdV1}
                />
              </InfoRow>
            )}
          </Show>
          <Show when={detail().generatedBy}>
            {(made) => (
              <InfoRow label="Generated by">
                <span data-projection-provenance="">
                  {made().item} {made().version} · instance{" "}
                  <span class="font-mono">{made().instance}</span> · {made().status.integrity}
                </span>
                <ul class="mt-0.5 space-y-0.5 font-mono">
                  <For each={Object.entries(made().fills)}>
                    {([slot, value]) => (
                      <li>
                        {slot} = {fillText(value)}
                      </li>
                    )}
                  </For>
                </ul>
              </InfoRow>
            )}
          </Show>
        </dl>
      </DetailSection>
    </Show>
  );
}

/** The node's edges by kind and direction, each a fold of related-node rows. */
function Relationships(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly id: ApplicationNodeIdV1;
  readonly edges: readonly ApplicationEdgeV1[];
  /** Group keys toggled from where they start (`projectionRelationshipStartsOpen`). */
  readonly toggled: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
}): JSX.Element {
  const groups = createMemo(() => projectionRelationships(props.id, props.edges));
  const startsOpen = createMemo(
    () => new Map(groups().map((group) => [group.key, projectionRelationshipStartsOpen(group)])),
  );
  const folds: OutlineFolds = {
    open: (key) => (startsOpen().get(key) ?? true) !== props.toggled.has(key),
    set: (key, open) => {
      if (folds.open(key) !== open) props.onToggle(key);
    },
  };
  return (
    <DetailSection title="Relationships">
      <Show
        when={groups().length > 0}
        fallback={<p class="text-xs text-muted-foreground">No edges in or out.</p>}
      >
        <div class="-mx-2">
          <For each={groups()}>
            {(group) => {
              const open = () => folds.open(group.key);
              const id = () => `projection-relationship-${group.key.replace(":", "-")}`;
              return (
                <div data-projection-relationship={group.key}>
                  <FoldHeading
                    label={group.label}
                    count={group.edges.length}
                    open={open()}
                    controls={id()}
                    depth={0}
                    onToggle={() => folds.set(group.key, !open())}
                    onKeyDown={arrowFolds(folds, group.key)}
                  />
                  <Branch id={id()} open={open()} label={group.label}>
                    <ul class="grid gap-0.5 pl-[19px]">
                      <For each={group.edges}>
                        {(edge) => (
                          <li>
                            <RelatedNode
                              store={props.store}
                              view={props.view}
                              id={group.end === "to" ? edge.to : edge.from}
                              note={edgeNote(edge)}
                            />
                          </li>
                        )}
                      </For>
                    </ul>
                  </Branch>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </DetailSection>
  );
}

/** The detail's "…" menu: copy the node's id or module path. */
function DetailMenu(props: {
  readonly id: ApplicationNodeIdV1;
  readonly module: string | undefined;
  readonly onCopyFailed: () => void;
}): JSX.Element {
  const copy = (text: string): void => {
    copyText(navigator.clipboard, text).catch(() => props.onCopyFailed());
  };
  return (
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger
        as={Button}
        size="icon-xs"
        variant="ghost"
        class="text-muted-foreground hover:text-foreground data-[expanded]:text-foreground"
        aria-label="More actions"
      >
        <HelmIcon name="ellipsis" />
      </DropdownMenuTrigger>
      <DropdownMenuContent {...HELM_OVERLAY_MARKS}>
        <DropdownMenuItem onSelect={() => copy(props.id)}>Copy ID</DropdownMenuItem>
        <Show when={props.module}>
          {(path) => (
            <DropdownMenuItem onSelect={() => copy(path())}>Copy module path</DropdownMenuItem>
          )}
        </Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Outline the selected node on the page; disabled with the reason as its tooltip. */
function HighlightToggle(props: { readonly page: ProjectionPageActions }): JSX.Element {
  const on = () => props.page.highlighting();
  const reason = () => {
    const value = props.page.highlight();
    return value?.kind === "unavailable" ? value.text : undefined;
  };
  return (
    <>
      <ToolbarToggle
        label="Highlight on page"
        text="Highlight"
        variant="secondary"
        hint={reason() ?? "Outline this node's elements on the page"}
        pressed={on()}
        disabled={!on() && reason() !== undefined}
        onClick={() => props.page.toggleHighlight()}
        icon="highlighter"
      />
      <Show when={on() ? reason() : undefined}>
        {(text) => (
          <span class="min-w-0 basis-full break-words text-xs text-muted-foreground" role="status">
            {text()}
          </span>
        )}
      </Show>
    </>
  );
}

/**
 * The selected node's page: kind and name with the module path,
 * the actions, area problems, Information, Relationships. `leave` is Back in the outline's place,
 * or Close where the detail sits under the graph.
 */
function NodeDetail(props: {
  readonly store: ProjectionStore;
  readonly view: ProjectionView;
  readonly page: ProjectionPageActions;
  readonly id: ApplicationNodeIdV1;
  readonly leave: "back" | "close";
  readonly onLeave: () => void;
}): JSX.Element {
  const row = () => props.view.index.rows.get(props.id);
  const entry = () => props.store.detail(props.id);
  const module = () => projectionModulePath(props.view.reply.graph, props.id);
  const repairs = () =>
    props.view.repairs.filter((repair) => repair.diagnostic.nodes.includes(props.id));
  const [copyFailed, setCopyFailed] = createSignal(false, { ownedWrite: true });
  // Relationship groups (`out:renders`) the person opened or closed; kept across Load more, reset
  // for the next node.
  const [toggled, setToggled] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
  const toggle = (key: string): void => {
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  createEffect(
    () => props.id,
    () => {
      setCopyFailed(false);
      setToggled(new Set<string>());
    },
  );
  return (
    <section aria-label="Node detail" class="space-y-4" data-projection-detail={props.id}>
      <header class="space-y-1">
        <div class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Show when={props.leave === "back"}>
            <IconButton
              variant="ghost"
              size="icon-xs"
              class="-ml-1 mr-0.5"
              label="Back to the outline"
              tooltipMarks={HELM_OVERLAY_MARKS}
              onClick={() => props.onLeave()}
            >
              <HelmIcon name="arrow-left" />
            </IconButton>
          </Show>
          <KindDot row={row()} />
          <span>
            {row() === undefined ? "Node" : PROJECTION_KIND_LABELS[projectionKindOf(row()!)]}
          </span>
          <span class="ml-auto flex items-center gap-0.5">
            <DetailMenu id={props.id} module={module()} onCopyFailed={() => setCopyFailed(true)} />
            <Show when={props.leave === "close"}>
              <IconButton
                variant="ghost"
                size="icon-xs"
                label="Close detail"
                tooltipMarks={HELM_OVERLAY_MARKS}
                onClick={() => props.onLeave()}
              >
                <HelmIcon name="x" />
              </IconButton>
            </Show>
          </span>
        </div>
        <h3 class="break-words text-base font-medium leading-snug" title={props.id}>
          {row()?.name ?? props.id}
        </h3>
        <Show when={module()}>
          {(path) => (
            <p class="truncate font-mono text-xs text-muted-foreground" title={path()}>
              {path()}
            </p>
          )}
        </Show>
        <Show when={copyFailed()}>
          <p class="text-xs text-destructive" role="alert">
            Could not copy: the page has no clipboard.
          </p>
        </Show>
      </header>
      {/* The page can change without an event (an in-app navigation): read it again before a choice. */}
      <div
        class="flex flex-wrap items-center gap-2"
        data-projection-node-actions=""
        onPointerEnter={() => props.page.refreshPage()}
        onFocusIn={() => props.page.refreshPage()}
      >
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => props.page.ask(projectionChipNodes(props.view.index, [props.id]))}
        >
          Ask about this
        </Button>
        <Show when={row() === undefined ? undefined : projectionRoutePathV1(row()!)}>
          {(path) => (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              title={`Go to ${path()} in the application`}
              onClick={() => props.page.navigate(path())}
            >
              Go to page
            </Button>
          )}
        </Show>
        <HighlightToggle page={props.page} />
      </div>
      <Show when={repairs().length > 0}>
        <DetailSection title="Area problems">
          <RowCard>
            <ul>
              <For each={repairs()}>
                {(repair) => (
                  <RepairRow store={props.store} view={props.view} page={props.page} row={repair} />
                )}
              </For>
            </ul>
          </RowCard>
        </DetailSection>
      </Show>
      <Show when={entry()} keyed>
        {(value) => {
          if (value.phase === "loading")
            return <ListLoading label="Loading node detail" rows={2} />;
          if (value.phase === "failed")
            return (
              <ListFailure
                title="The detail could not load"
                message={value.message}
                onRetry={() => props.store.retryDetail(props.id)}
              />
            );
          const more = value.more;
          return (
            <>
              <Information
                store={props.store}
                view={props.view}
                row={row()}
                detail={value.detail}
              />
              <Relationships
                store={props.store}
                view={props.view}
                id={props.id}
                edges={value.detail.edges}
                toggled={toggled()}
                onToggle={toggle}
              />
              <Show when={value.detail.continuation}>
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={more === "loading"}
                    loadingLabel="Loading…"
                    onClick={() => props.store.loadMoreDetail(props.id)}
                  >
                    Load more
                  </Button>
                  <Show when={typeof more === "object" ? more.failed : null}>
                    {(text) => (
                      <span class="break-words text-xs text-destructive" role="alert">
                        {text()}
                      </span>
                    )}
                  </Show>
                </div>
              </Show>
            </>
          );
        }}
      </Show>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------------------------

/**
 * The tab's Tree | Graph | Files controls and where the graph and the open file show; the side
 * panel content runs under the side panel's owner.
 */
function useProjectionGraph(
  store: ProjectionStore,
  page: ProjectionPageEnvironment,
  load: (() => Promise<ProjectionGraphRuntime>) | undefined,
  revealDetail: () => void,
  files: FileStore,
  viewerContent: () => JSX.Element,
  restored: ProjectionGraphPlacement,
) {
  const side = helmSidePanel(page.document);
  const available = (): boolean => side?.available() ?? false;
  const [mode, setMode] = createSignal<ProjectionGraphMode>(restored.mode, {
    ownedWrite: true,
  });
  const [filesShown, setFilesShown] = createSignal(restored.files, { ownedWrite: true });
  const [viewerMode, setViewerMode] = createSignal<ProjectionViewerMode>(restored.viewer, {
    ownedWrite: true,
  });
  const [neighbours, setNeighbours] = createSignal(false, { ownedWrite: true });
  let placement = restored;
  const [kept, setKept] = createSignal(placement, { ownedWrite: true });
  // The content threw since it opened: a reload must not reopen it.
  let failed = false;
  const guarded = (show: () => JSX.Element) => (): JSX.Element => (
    <Errored
      fallback={(error) => {
        failed = true;
        writeStored(HELM_STORAGE_KEYS.projectionSide, null);
        console.error("The side panel's content stopped:", error());
        return (
          <p role="alert" class="p-4">
            This panel stopped. Close it and open it again.
          </p>
        );
      }}
    >
      {show()}
    </Errored>
  );
  // The closed areas and assemblies outlive each graph view: a tab switch, hiding Helm or Tree | Graph | Files
  // remounts it.
  const closedCombos = new Set<string>();
  // The detail shows beside the graph; in the tab it is below it.
  const openDetail = (id: ApplicationNodeIdV1): void => {
    if (store.select(id) && placement.mode === "tab") revealDetail();
  };
  // Until the projection loads, or after it fails, the graph's place says so (R25).
  const content = (): JSX.Element => (
    <Show when={load !== undefined}>
      <Show
        when={store.view() !== null}
        fallback={
          <div class="p-4">
            <ProjectionLoadState store={store} />
          </div>
        }
      >
        <ProjectionGraphView
          store={store}
          index={() => store.view()!.index}
          closed={closedCombos}
          load={load!}
          onOpen={openDetail}
          neighbours={neighbours}
          onNeighbours={() => setNeighbours((value) => !value)}
        />
      </Show>
    </Show>
  );
  const sideGraph = guarded(content);
  const sideViewer = guarded(viewerContent);
  const apply = (event: ProjectionGraphPlacementEvent): void => {
    const held = projectionSideHolder(placement);
    const next = nextProjectionGraphPlacement(placement, event);
    placement = next.state;
    setKept(next.state);
    setMode(next.state.mode);
    setFilesShown(next.state.files);
    setViewerMode(next.state.viewer);
    if (next.command === "close") {
      if (held !== null) side?.close(held);
    } else if (next.command !== undefined) {
      failed = false;
      if (projectionSideHolder(next.state) === PROJECTION_FILES_OWNER)
        side?.open(PROJECTION_FILES_OWNER, "File", sideViewer, undefined, { fill: true });
      else
        side?.open(PROJECTION_GRAPH_OWNER, "Graph", sideGraph, undefined, {
          fill: true,
          wide: true,
        });
      if (next.command === "open-collapsed") side?.collapse();
    }
    // R23: the viewer's side panel closed by the person or taken by another owner closes the file.
    if (next.state.viewer === "none" && untrack(() => files.state.selected) !== undefined)
      files.select(undefined);
  };
  if (side !== null) {
    createEffect(
      () => ({ available: side.available(), view: side.state(), owner: side.owner() }),
      (observed) => apply({ kind: "panel", ...observed }),
    );
  }
  createEffect(page.visible, (visible) =>
    apply(visible ? { kind: "show", available: available() } : { kind: "hide" }),
  );
  // A reload reopens what the tab holds in the side panel.
  createEffect(
    () => encodeProjectionSide(kept(), files.state.selected),
    (stored) => writeStored(HELM_STORAGE_KEYS.projectionSide, failed ? null : stored),
  );
  // A file the store closed (gone from the project) leaves the side panel.
  createEffect(
    () => files.state.selected === undefined,
    (none) => {
      if (none) apply({ kind: "unfile" });
    },
  );
  // A node opened while Files shows (from the graph beside it) needs the outline's place (R24).
  createEffect(store.selected, (id) => {
    if (id !== null) apply({ kind: "outline" });
  });
  onCleanup(() => {
    side?.close(PROJECTION_GRAPH_OWNER);
    side?.close(PROJECTION_FILES_OWNER);
  });
  return {
    mode,
    files: filesShown,
    viewer: viewerMode,
    available,
    content,
    loadable: load !== undefined,
    graph: () => apply({ kind: "graph", available: available() }),
    tree: () => apply({ kind: "tree" }),
    showFiles: () => apply({ kind: "files" }),
    /** Gives the outline's place back from Files; the side panel stays (R24). */
    outline: () => apply({ kind: "outline" }),
    /** Opens `path` in the viewer, in the side panel when there is room. */
    open: (path: string) => {
      files.select(path);
      apply({ kind: "file", available: available() });
    },
    /** Open source (R8): Files, with the folders above `path` open and `path` shown at `line` (0: the top, unmarked). */
    openSource: ({ path, line }: { readonly path: string; readonly line: number }) => {
      files.reveal(path, line);
      apply({ kind: "file", available: available() });
    },
  };
}

type ProjectionGraphControls = ReturnType<typeof useProjectionGraph>;

const NO_GRAPH_ASSET = "This project shell serves no graph module";

/**
 * A labelled pressed-state toggle, pressed on `bg-control-active` (carried as the colour mix,
 * `ui-redesign.md` 7.2). The tooltip says what it does, or why it is off; its trigger is a span, so
 * a disabled toggle still explains itself.
 */
function ToolbarToggle(props: {
  readonly label: string;
  readonly icon: HelmIconName;
  /** The words beside the icon: Pick says Picking… while it picks. */
  readonly text: string;
  readonly variant?: "ghost" | "secondary";
  readonly pressed: boolean;
  readonly disabled?: boolean;
  /** Tooltip text; the label when absent. */
  readonly hint?: string | undefined;
  readonly onClick: () => void;
}): JSX.Element {
  return (
    <Tooltip placement="bottom">
      <TooltipTrigger as="span" class="inline-flex">
        <Button
          type="button"
          size="sm"
          variant={props.variant ?? "ghost"}
          class="aria-pressed:bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_8%)] aria-pressed:text-foreground"
          aria-pressed={props.pressed ? "true" : "false"}
          disabled={props.disabled}
          onClick={() => props.onClick()}
        >
          <HelmIcon name={props.icon} />
          {props.text}
        </Button>
      </TooltipTrigger>
      <TooltipContent {...HELM_OVERLAY_MARKS}>{props.hint ?? props.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Tree | Graph | Files. Graph shows beside Helm when there is room, else in this tab; Files shows
 * the source tree in this tab and an opened file beside Helm when there is room, else below it.
 */
function ViewSwitch(props: { readonly graph: ProjectionGraphControls }): JSX.Element {
  const graph = props.graph;
  const value = (): "tree" | "graph" | "files" =>
    graph.files() ? "files" : graph.mode() === "tree" ? "tree" : "graph";
  return (
    <ToggleGroup
      aria-label="View"
      size="sm"
      variant="outline"
      value={value()}
      onChange={(next) => {
        if (next === value()) return;
        if (next === "tree") graph.tree();
        else if (next === "graph") graph.graph();
        else if (next === "files") graph.showFiles();
      }}
    >
      <ToggleGroupItem value="tree" class="gap-1.5" title="Show the outline">
        <HelmIcon name="list-tree" />
        Tree
      </ToggleGroupItem>
      <ToggleGroupItem
        value="graph"
        class="gap-1.5"
        disabled={!graph.loadable}
        title={
          !graph.loadable
            ? NO_GRAPH_ASSET
            : graph.available()
              ? "Show the graph beside Studio"
              : "Show the graph in this tab"
        }
      >
        <HelmIcon name="network" />
        Graph
      </ToggleGroupItem>
      <ToggleGroupItem value="files" class="gap-1.5" title="Show the project's source files">
        <HelmIcon name="folder" />
        Files
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function ProjectionPanel(props: {
  readonly store: ProjectionStore;
  readonly page: ProjectionPageEnvironment;
  /** The Structure selection's inspector; its gesture outlives a remount (`mountProjectionPanel`). */
  readonly inspector: StructureInspectorSession;
  /** The shell's G6 loader from the tab's own host (`projectionGraphRuntimeLoader`); the side panel is outside it. */
  readonly loadGraph?: () => Promise<ProjectionGraphRuntime>;
  /** Files' source list and read routes. */
  readonly files: FilesSourcePort;
}): JSX.Element {
  const stored = restoreProjectionSide(readStored(HELM_STORAGE_KEYS.projectionSide));
  // A shell without the graph module has no graph to reopen.
  const restored =
    stored.placement.mode === "side" && untrack(() => props.loadGraph) === undefined
      ? { placement: initialProjectionGraphPlacement }
      : stored;
  const files = new FileStore(props.files, restored.path);
  // One filter for the outline and Files: the header's field edits `files.state.filter`.
  const query = (): string => files.state.filter;
  const setQuery = (value: string): void => files.setFilter(value);
  // The outline's folds, for the tab's lifetime; Types start folded, the rest open (`ProjectionFolds`).
  const [folds, setFolds] = createSignal<ProjectionFolds>(NO_PROJECTION_FOLDS);
  const store = props.store;
  const page = useProjectionPage(store, props.page);
  const inspector = props.inspector;
  // The picker reads the drag when select mode starts, after both exist.
  let pickerDrag: ElementPickerDrag | undefined;
  // The shown candidate's install count, 0 without one: the tree and the outline follow it, not
  // every inspector change.
  const candidate = createMemo(() => {
    const preview = inspector.preview();
    return preview.live ? preview.installs : 0;
  });
  const structure = useProjectionStructure(store, props.page, {
    drag: () => pickerDrag,
    preview: {
      live: () => candidate() !== 0,
      nodes: (site) => {
        candidate();
        return inspector.previewNodes(site);
      },
    },
  });
  const drag = useStructureDrag({
    document: props.page.document,
    actions: structure,
    inspector,
    refresh: () => store.refresh(),
  });
  pickerDrag = drag.picker;
  createEffect(structure.target, (target) => inspector.setTarget(target));
  // The tree moves are planned over; a batch that leaves it as it was sets nothing.
  const moveTree = createMemo(
    (): StructureMoveTreeV1 | null => {
      const built = structure.structure();
      const view = store.view();
      if (built === null || view === null) return null;
      const key = structure.selection().selection?.row.key;
      const source = key === undefined ? undefined : built.rows.get(key);
      const join = source === undefined ? undefined : structure.join()?.get(source.key);
      return {
        rows: built.rows,
        source,
        basisDiffers: projectionRowBasisDiffersV1(join),
        graph: projectionBasisKey(view.index.graph.basis),
      };
    },
    {
      equals: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.rows === right.rows &&
          left.source === right.source &&
          left.basisDiffers === right.basisDiffers &&
          left.graph === right.graph),
    },
  );
  createEffect(moveTree, (tree) => inspector.setTree(tree));
  onCleanup(inspector.watchMoves((event) => structure.moveEvent(event)));
  createEffect(props.page.agentEditing, (editing) => inspector.setLocked(editing));
  createEffect(props.page.served, (served) => inspector.setServed(served));
  // A local preview opens only on a selected row whose output is at the served release.
  createEffect(
    () => {
      const key = structure.selection().selection?.row.key;
      return key !== undefined && structurePreviewObservedV1(structure.join()?.get(key));
    },
    (current) => inspector.setObserved(current),
  );
  let detailPane: HTMLDivElement | undefined;
  let outline: HTMLDivElement | undefined;
  let nodePage: HTMLDivElement | undefined;
  // A selected node, or picking, shows the node's page in the outline's place. The outline is only
  // hidden, but a hidden scroller loses its offset, and Files or the graph in the tab remount it:
  // the offset is kept here.
  const drilled = (): boolean => store.selected() !== null || structure.selecting();
  let outlineTop = 0;
  // Each node's page starts at its top.
  // A block body: `scrollTo` returns a promise in current browsers, and an effect's return is its cleanup.
  createEffect(store.selected, () => {
    nodePage?.scrollTo({ top: 0 });
  });
  const back = (): void => {
    if (structure.selecting()) structure.toggleSelect();
    store.select(null);
  };
  const graph = useProjectionGraph(
    store,
    props.page,
    props.loadGraph,
    () => detailPane?.scrollIntoView({ block: "nearest" }),
    files,
    () => <FileViewer files={files} placement="side" />,
    restored.placement,
  );
  // The outline back in place (Back, a return from Files or from the graph in the tab) takes its
  // offset again.
  createEffect(
    () => drilled() || graph.files() || graph.mode() === "tab" || store.view() === null,
    (away) => {
      if (outline !== undefined && !away) outline.scrollTop = outlineTop;
    },
  );
  // Files lists only while it shows; the accepted basis moving (a save, a restore) lists it again.
  const listing = createMemo(() => graph.files() && props.page.visible());
  createEffect(listing, (shown) => {
    files.watch(shown);
  });
  // Entering Files stops a pick: its node's page would show behind Files (R24).
  createEffect(graph.files, (shown) => {
    if (shown && structure.selecting()) structure.toggleSelect();
  });
  let basis: string | null | undefined;
  createEffect(
    () => store.view()?.key,
    (key) => {
      if (key === undefined || key === basis) return;
      if (basis !== undefined) void files.refresh();
      basis = key;
    },
  );
  const pageEdit = useStructurePageEdit({
    store,
    page: props.page,
    actions: structure,
    inspector,
    outline: () => graph.outline(),
  });
  return (
    <section
      data-projection-panel=""
      aria-label="Structure"
      class="flex min-h-0 flex-1 flex-col bg-sidebar font-sans text-sm text-sidebar-foreground"
    >
      <StructurePageHandle
        page={props.page}
        actions={structure}
        inspector={inspector}
        drag={drag}
        edit={pageEdit}
      />
      {/* Stays in place while the content below it scrolls. It shows while the projection loads or
        after it fails, so Files works without it (R25). */}
      <header class="relative z-10 shrink-0 space-y-2 p-3" data-projection-header="">
        {/* Behind the content, whose top edge ends in the footer's top-right curve (`studioStripPaths`). */}
        <SectionSheet paths={studioStripPaths} />
        <div class="flex flex-wrap items-center gap-2">
          {/* The outline's and Files' one filter; it keeps its text across Tree | Graph | Files.
              Files works without the projection (R25), so its filter does too. */}
          <Show when={graph.files() || store.view() !== null}>
            <TextField value={query()} onChange={setQuery} class="relative min-w-32 flex-1">
              <HelmIcon
                name="search"
                class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <TextFieldInput
                type="search"
                aria-label={graph.files() ? "Filter files" : "Filter nodes"}
                placeholder={graph.files() ? "Filter files" : "Filter by name or id"}
                autocomplete="off"
                spellcheck={false}
                class="h-8 px-7 text-xs"
                onKeyDown={(event: KeyboardEvent) => {
                  if (event.key === "Escape") setQuery("");
                }}
              />
            </TextField>
          </Show>
          <ViewSwitch graph={graph} />
          <ToolbarToggle
            label="Pick"
            icon="crosshair"
            text={structure.selecting() ? "Picking…" : "Pick"}
            hint={
              structure.selecting()
                ? "Stop picking (Esc)"
                : (structure.selectUnavailable() ??
                  "Pick an element on the page to open its node and structure row (Esc stops)")
            }
            pressed={structure.selecting()}
            disabled={!structure.selecting() && structure.selectUnavailable() !== null}
            // R24: Pick from Files gives the outline's place back, where the picked node's page shows.
            onClick={() => {
              graph.outline();
              structure.toggleSelect();
            }}
          />
        </div>
        <Show when={store.notice()}>
          {(text) => (
            <Callout variant="warning" role="status" data-projection-notice="">
              {text()}
            </Callout>
          )}
        </Show>
        <Show when={page.notice()}>
          {(text) => (
            <Callout role="status" data-projection-page-notice="">
              {text()}
            </Callout>
          )}
        </Show>
        <Show when={structure.notice()}>
          {(text) => (
            <Callout role="status" data-projection-structure-notice="">
              {text()}
            </Callout>
          )}
        </Show>
        <Show when={pageEdit.notice()}>
          {(text) => (
            <Callout role="status" data-projection-page-edit-notice="">
              {text()}
            </Callout>
          )}
        </Show>
        <Show when={drag.notice()}>
          {(text) => (
            <Callout role="status" data-projection-structure-drag-notice="">
              {text()}
            </Callout>
          )}
        </Show>
      </header>
      <Show
        when={!graph.files()}
        fallback={
          <div class="flex min-h-0 flex-1 flex-col" data-projection-files="">
            <div class="min-h-0 flex-1">
              <FileTreeView files={files} inset={0} onPick={graph.open} />
            </div>
            <Show when={graph.viewer() === "below"}>
              <FileViewer files={files} placement="below" />
            </Show>
          </div>
        }
      >
        <Show
          when={store.view()}
          fallback={
            <div class="p-4">
              <ProjectionLoadState store={store} />
            </div>
          }
        >
          {(view) => (
            <Show
              when={graph.mode() === "tab"}
              fallback={
                <>
                  {/* Kept while a node's page shows, so Back returns to the same folds. */}
                  <div
                    ref={outline}
                    class="chat-messages-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-3 [scrollbar-gutter:stable]"
                    hidden={drilled()}
                    onScroll={(event) => {
                      if (!drilled()) outlineTop = event.currentTarget.scrollTop;
                    }}
                  >
                    <DiagnosticsList
                      store={store}
                      view={view()}
                      page={page}
                      rows={view().repairs}
                    />
                    <Outline
                      store={store}
                      view={view()}
                      page={page}
                      query={query()}
                      folds={folds()}
                      onFold={setFolds}
                      onClearQuery={() => setQuery("")}
                    />
                  </div>
                  <Show when={drilled()}>
                    <div
                      ref={nodePage}
                      class="chat-messages-scroll min-h-0 flex-1 space-y-6 overflow-y-auto p-3 [scrollbar-gutter:stable]"
                      data-projection-node-page=""
                    >
                      <Show when={store.selected()}>
                        {(id) => (
                          <NodeDetail
                            store={store}
                            view={view()}
                            page={page}
                            id={id()}
                            leave="back"
                            onLeave={back}
                          />
                        )}
                      </Show>
                      <Show when={structure.shown()}>
                        <div class="space-y-3">
                          <StructureView
                            store={store}
                            actions={structure}
                            moves={inspector}
                            drag={drag}
                            openSource={graph.openSource}
                          />
                          <StructureInspector session={inspector} />
                        </div>
                      </Show>
                    </div>
                  </Show>
                </>
              }
            >
              <div class="min-h-0 flex-1" data-projection-graph-host="">
                {graph.content()}
              </div>
              <Show when={store.selected() !== null || structure.shown()}>
                <div
                  ref={detailPane}
                  class="chat-messages-scroll max-h-[55%] min-h-0 space-y-6 overflow-y-auto border-t border-sidebar-border p-3 [scrollbar-gutter:stable]"
                >
                  <Show when={store.selected()}>
                    {(id) => (
                      <NodeDetail
                        store={store}
                        view={view()}
                        page={page}
                        id={id()}
                        leave="close"
                        onLeave={() => store.select(null)}
                      />
                    )}
                  </Show>
                  <Show when={structure.shown()}>
                    <div class="space-y-3">
                      <StructureView
                        store={store}
                        actions={structure}
                        moves={inspector}
                        drag={drag}
                        openSource={graph.openSource}
                      />
                      <StructureInspector session={inspector} />
                    </div>
                  </Show>
                </div>
              </Show>
            </Show>
          )}
        </Show>
      </Show>
    </section>
  );
}

/** The projection loading, failed (with Retry) or not served: Tree's and Graph's place until it loads. */
function ProjectionLoadState(props: { readonly store: ProjectionStore }): JSX.Element {
  const failure = (): string | null => {
    const load = props.store.load();
    return load.phase === "failed" ? load.message : null;
  };
  return (
    <Show
      when={props.store.load().phase !== "loading"}
      fallback={<ListLoading label="Loading the projection" />}
    >
      <Show
        when={failure()}
        fallback={
          <ListMessage
            title="No projection"
            description="This project serves no application projection."
          />
        }
      >
        {(message) => (
          <ListFailure
            title="The projection could not load"
            message={message()}
            marks={{ "data-projection-read-error": "" }}
            onRetry={() => props.store.refresh()}
          />
        )}
      </Show>
    </Show>
  );
}

export interface ProjectionPanelMount {
  dispose(): void;
  prepareReload(): boolean;
}

interface ProjectionPanelOptions {
  readonly channel?: ProjectionChannel;
  /** Files' source routes; the page's by default. */
  readonly files?: FilesSourcePort;
  /** History status: the graph's refresh and the served release. */
  readonly history?: HistoryStatusSource;
}

const sameServed = (
  left: ProjectionServedReleaseV1 | null,
  right: ProjectionServedReleaseV1 | null,
): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.versionId === right.versionId &&
    left.clientImageId === right.clientImageId &&
    left.promotionCursor.epoch === right.promotionCursor.epoch &&
    left.promotionCursor.seq === right.promotionCursor.seq &&
    left.selector.acceptedRevisionId === right.selector.acceptedRevisionId &&
    left.selector.acceptedRecordId === right.selector.acceptedRecordId);

/** `confirm_operation` on the conversation Helm shows, as its tool cards send it; null with none selected. */
function pageConfirmOperation(): StructureConfirmV1 | null {
  const conversationId = helmPageSelection().current();
  if (conversationId === null) return null;
  return async (operationId, choices, renames) =>
    structureConfirmOutcomeV1(
      await helmPageChannel().command(
        conversationId,
        confirmOperationCommand(operationId, choices, renames),
      ),
      (failure) =>
        failure.kind === "diagnostic"
          ? `${failure.diagnostic.code}: ${failure.diagnostic.message}`
          : failure.kind === "pi"
            ? failure.error
            : failure.message,
    );
}

/** A shell mount. Across a reload it keeps the inspector's unsettled gesture, which is asked for again. */
export function mountProjectionPanel(
  element: HTMLElement,
  options: ProjectionPanelOptions = {},
): ProjectionPanelMount {
  const integrated = helmShellHost(document) !== null;
  const visible = (): boolean => !integrated || helmTabVisible(document, "projection");
  const history = options.history ?? helmHistoryStatusSource();
  const store = createProjectionStore({
    channel: options.channel ?? projectionPageChannel(),
    status: history,
    visible: visible(),
  });
  const inspector = createStructureInspectorSession({
    channel: store.channel,
    refresh: () => store.refresh(),
    graph: () => store.view()?.reply.graph ?? null,
    confirm: pageConfirmOperation,
  });
  const [shown, setShown] = createSignal(visible());
  const [served, setServed] = createSignal<ProjectionServedReleaseV1 | null>(null, {
    equals: sameServed,
  });
  const [agentEditing, setAgentEditing] = createSignal(false);
  const unsubscribe = history.subscribe((status) => {
    setServed(status.served);
    setAgentEditing(status.agentEditing);
  });
  const onShell = (): void => {
    const now = visible();
    store.setVisible(now);
    setShown(now);
  };
  if (integrated) document.addEventListener(HELM_SHELL_CHANGED_EVENT, onShell);
  const page: ProjectionPageEnvironment = { document, visible: shown, served, agentEditing };
  const dispose = render(() => {
    onCleanup(() => {
      if (integrated) document.removeEventListener(HELM_SHELL_CHANGED_EVENT, onShell);
    });
    return (
      <ProjectionPanel
        store={store}
        page={page}
        inspector={inspector}
        loadGraph={projectionGraphRuntimeLoader(element)}
        files={options.files ?? filesSourcePageChannel()}
      />
    );
  }, element);
  return {
    dispose() {
      dispose();
      unsubscribe();
      inspector.dispose();
      store.dispose();
    },
    prepareReload: () => inspector.prepareReload(),
  };
}
