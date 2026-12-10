// Port of pim-agent's `packages/web/src/files/FileTreeView.tsx` (MIT, `pim-agent-upstream/`): indent
// guides, the icon column, the lead path on a filter hit, scrolling to the cursor, and the empty and
// failure text. Karst's changes
// (docs/specs/projection.md#structure-tab):
//
// - The keyboard is Helm's tree's (R3), as the Structure view's: the list keeps `role="tree"` with
//   `aria-activedescendant` (one Tab stop) instead of a button per row, the cursor row is the active
//   descendant (`FileTree.key`, ids stable per row key), and a click moves the cursor and acts. Keys
//   with Alt, Ctrl or Meta pass by: Alt+Left and Alt+Right are the browser's Back and Forward. The
//   focused tree rings as the Structure view's does. Notes (the gone file, a failure, "No files.",
//   "Some files not shown") sit outside the tree: a tree holds only its items.
// - Helm's theme tokens instead of `neutral-*`, and Helm's icons instead of the `griddy-icons` set.
// - No filter field: the tab header's filter is the tree's and Files' one field (`FileStore.setFilter`).
// - No change letters, "holds changes" dots or review-comment badges: Karst has no working-tree
//   status or review comments in the tree.
// - A selected file a refresh no longer lists leaves a note (§4.2).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, For, Show } from "solid-js";

import { FileIcon } from "./file-icon";
import type { FileStore } from "./file-store";
import { FileTree, type FolderEntry, type TreeRow } from "./file-tree";
import { HelmIcon } from "./helm-icons";

const COLUMN = "flex w-[3ch] shrink-0 justify-center";

function keyOf(row: TreeRow): string {
  if (row.kind === "note") {
    return `!${row.folder}`;
  }
  return `${row.lead === undefined ? "" : "?"}${row.entry.path}`;
}

function indent(depth: number): string {
  return `calc(${depth * 3}ch + 8px)`;
}

function Guides(props: { readonly depth: number }) {
  return (
    <>
      {Array.from({ length: props.depth }, (_, level) => (
        <span
          class={`${COLUMN} absolute inset-y-0`}
          style={{ left: indent(level) }}
          aria-hidden="true"
        >
          <span class="w-px bg-border" />
        </span>
      ))}
    </>
  );
}

/** Tree item ids are unique per mounted tree. */
let trees = 0;

type EntryRow = Extract<TreeRow, { kind: "entry" }>;

export function FileTreeView(props: {
  readonly files: FileStore;
  readonly inset: number;
  readonly onPick: (path: string) => void;
}): JSX.Element {
  let tree: HTMLDivElement | undefined;
  const prefix = `helm-files-${String(++trees)}`;
  /** A row's tree item id, stable while the row is shown: its key, which never holds whitespace. */
  const idOf = (row: EntryRow): string => `${prefix}-${encodeURIComponent(keyOf(row))}`;

  const filtering = createMemo(() => props.files.state.filter.trim() !== "");

  const found = createMemo(() => (filtering() ? props.files.found() : undefined));

  const failure = createMemo(() => {
    const hits = found();
    return hits?.kind === "error" ? hits.message : undefined;
  });

  const rows = createMemo<readonly TreeRow[]>(() => {
    if (!filtering()) {
      return props.files.rows();
    }
    const hits = found();
    return hits?.kind === "ready" ? FileTree.hits(hits.value) : [];
  });

  /** The tree's items; note rows ("Some files not shown", a failed listing) follow the tree. */
  const entries = createMemo(() => rows().flatMap((row) => (row.kind === "entry" ? [row] : [])));
  const notes = createMemo(() => rows().flatMap((row) => (row.kind === "note" ? [row] : [])));

  const empty = createMemo(() =>
    filtering()
      ? found()?.kind === "ready" && rows().length === 0
      : props.files.folders[""]?.kind === "ready" && rows().length === 0,
  );

  /** The cursor row's tree item id, when the cursor is on a shown row. */
  const active = createMemo(() => {
    const cursor = props.files.state.cursor;
    const row = entries().find((candidate) => candidate.entry.path === cursor);
    return row === undefined ? undefined : idOf(row);
  });

  createEffect(active, (id) => {
    if (id !== undefined)
      tree?.ownerDocument.getElementById(id)?.scrollIntoView({ block: "nearest" });
  });

  const act = (entry: FolderEntry): void => {
    if (entry.kind === "folder") {
      props.files.toggle(entry.path);
    } else {
      props.onPick(entry.path);
    }
  };

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div class="isolate min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col" style={{ "padding-bottom": `${props.inset}px` }}>
          <Show when={props.files.state.gone}>
            {(path) => (
              <p class="px-3 py-1 text-sm text-muted-foreground" role="status">
                {path()} is no longer in the project.
              </p>
            )}
          </Show>
          <Show when={failure()}>
            {(message) => (
              <p class="whitespace-pre-wrap px-3 py-1 text-sm text-destructive">{message()}</p>
            )}
          </Show>
          <Show when={empty()}>
            <p class="px-3 py-1 text-sm text-muted-foreground">
              {filtering() ? "No file matches." : "No files."}
            </p>
          </Show>
          {/* A tree with no rows is no tree: ARIA's tree needs its tree items, so the box takes the
              role, the label and the focus only once it has rows. Focused, it rings as the
              Structure view's tree does; the cursor row rings too. */}
          <Show when={entries().length > 0}>
            <div
              ref={(element: HTMLDivElement) => {
                tree = element;
              }}
              role="tree"
              tabindex={0}
              aria-label="Files"
              aria-activedescendant={active()}
              class="group/tree flex flex-col rounded-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => tree?.focus({ preventScroll: true })}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                const action = FileTree.key(
                  rows(),
                  props.files.state.cursor,
                  (path) => props.files.isOpen(path),
                  event.key,
                );
                if (action === null) return;
                event.preventDefault();
                if (action.kind === "cursor") {
                  props.files.setCursor(action.path);
                } else if (action.kind === "toggle") {
                  props.files.toggle(action.path);
                } else {
                  props.onPick(action.path);
                }
              }}
            >
              <For each={entries()} keyed={keyOf}>
                {(entryRow) => {
                  const entry = (): FolderEntry => entryRow().entry;
                  const folder = (): boolean => entry().kind === "folder";
                  const open = (): boolean => props.files.isOpen(entry().path);
                  const selected = (): boolean => props.files.state.selected === entry().path;
                  const cursor = (): boolean => props.files.state.cursor === entry().path;
                  return (
                    <div
                      role="treeitem"
                      id={idOf(entryRow())}
                      data-path={entry().path}
                      data-cursor={cursor() ? "" : undefined}
                      title={entry().path}
                      aria-level={String(entryRow().depth + 1)}
                      aria-expanded={folder() ? (open() ? "true" : "false") : undefined}
                      aria-selected={selected() ? "true" : "false"}
                      class={
                        selected()
                          ? "relative flex h-7 w-full min-w-0 shrink-0 cursor-default items-center bg-accent pr-3 text-left text-sm text-accent-foreground data-[cursor]:group-focus-visible/tree:ring-1 data-[cursor]:group-focus-visible/tree:ring-inset data-[cursor]:group-focus-visible/tree:ring-muted-foreground"
                          : "relative flex h-7 w-full min-w-0 shrink-0 cursor-default items-center pr-3 text-left text-sm text-foreground hover:bg-accent data-[cursor]:group-focus-visible/tree:ring-1 data-[cursor]:group-focus-visible/tree:ring-inset data-[cursor]:group-focus-visible/tree:ring-muted-foreground"
                      }
                      style={{ "padding-left": indent(entryRow().depth) }}
                      onClick={() => {
                        props.files.setCursor(entry().path);
                        act(entry());
                      }}
                    >
                      <Guides depth={entryRow().depth} />
                      <span class={`${COLUMN} items-center`} aria-hidden="true">
                        <HelmIcon
                          name={folder() ? FileIcon.folder(open()) : FileIcon.file(entry().name)}
                          class="size-3.5 text-muted-foreground"
                        />
                      </span>
                      <span class="flex min-w-0 flex-1">
                        <Show when={entryRow().lead}>
                          {(lead) => <span class="truncate text-muted-foreground">{lead()}</span>}
                        </Show>
                        <span
                          class={
                            entryRow().lead === undefined
                              ? "truncate whitespace-pre"
                              : "shrink-0 whitespace-pre"
                          }
                        >
                          {entry().name}
                        </span>
                      </span>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
          <For each={notes()} keyed={keyOf}>
            {(note) => (
              <p
                class={
                  note().failed
                    ? "relative flex min-h-7 shrink-0 items-center pr-3 text-sm text-destructive"
                    : "relative flex min-h-7 shrink-0 items-center pr-3 text-sm text-muted-foreground"
                }
                style={{ "padding-left": indent(note().depth) }}
              >
                <Guides depth={note().depth} />
                <span class={COLUMN} aria-hidden="true" />
                <span class="min-w-0 flex-1 whitespace-pre-wrap py-1">{note().text}</span>
              </p>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
