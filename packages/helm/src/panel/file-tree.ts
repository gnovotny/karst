// Port of pim-agent's `packages/web/src/files/FileTree.ts` (MIT, `pim-agent-upstream/`): the rows
// from listed folders and their open state, note rows, filter hits led by their folder path, and
// `ancestors`. Karst's changes (docs/specs/projection.md#structure-tab):
//
// - Folder listings are built here from the flat accepted path list (`listings`, R2): each path's
//   folders become folder entries in their parent, folders sort before files, then by name with
//   `localeCompare`. One folder level per row; single-child chains are not merged (R13).
// - The keyboard (`key`, R3): the shared tree keys (`tree-keys.ts`, R30) over the entry rows, where
//   Right opens a closed folder or moves into an open one and Left closes an open folder or moves to
//   its parent; Enter opens a file and toggles a folder (R21).

import { isTreeKey, type TreeKeyRows, treeKeyAction } from "./tree-keys";

export type Loaded<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly value: T }
  | { readonly kind: "error"; readonly message: string };

/** pim-agent's `FolderEntry` (`packages/core/src/shared/RepoFiles.ts`): one name in a folder. */
export interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "folder";
}

/** pim-agent's `FolderListing` (`RepoFiles.ts`); `truncated` when some paths were not listed. */
interface FolderListing {
  readonly path: string;
  readonly entries: readonly FolderEntry[];
  readonly truncated?: boolean;
}

export type Folder = Loaded<FolderListing>;

export type TreeRow =
  | {
      readonly kind: "entry";
      readonly entry: FolderEntry;
      readonly depth: number;
      /** Set on a filter hit, which shows its whole path. */
      readonly lead?: string;
    }
  | {
      readonly kind: "note";
      readonly folder: string;
      readonly depth: number;
      readonly text: string;
      readonly failed: boolean;
    };

/** pim-agent's `baseName` (`packages/web/src/format.ts`). */
function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1) || path;
}

/** Folders before files, then by name. */
function order(left: FolderEntry, right: FolderEntry): number {
  if (left.kind !== right.kind) return left.kind === "folder" ? -1 : 1;
  return left.name.localeCompare(right.name);
}

/**
 * Every folder's listing, by root-relative folder path (`""` for the root), from the flat list of
 * file paths. `truncated` marks the root: the list stopped before every path (R10).
 */
function listings(paths: readonly string[], truncated: boolean): Record<string, Folder> {
  const folders = new Map<string, FolderEntry[]>([["", []]]);
  for (const path of paths) {
    const segments = path.split("/");
    let parent = "";
    for (let at = 0; at < segments.length - 1; at += 1) {
      const name = segments[at]!;
      const folder = parent === "" ? name : `${parent}/${name}`;
      if (!folders.has(folder)) {
        folders.get(parent)!.push({ name, path: folder, kind: "folder" });
        folders.set(folder, []);
      }
      parent = folder;
    }
    folders.get(parent)!.push({ name: segments.at(-1)!, path, kind: "file" });
  }
  const out: Record<string, Folder> = {};
  for (const [path, entries] of folders) {
    out[path] = {
      kind: "ready",
      value: {
        path,
        entries: entries.sort(order),
        ...(truncated && path === "" ? { truncated: true } : {}),
      },
    };
  }
  return out;
}

/** The rows on screen: the root's entries, and those of every open folder listed so far. */
function rows(
  folders: Readonly<Record<string, Folder>>,
  isOpen: (path: string) => boolean,
): readonly TreeRow[] {
  const out: TreeRow[] = [];
  const walk = (path: string, depth: number): void => {
    const folder = folders[path];
    if (folder?.kind === "error") {
      out.push({
        kind: "note",
        folder: path,
        depth,
        text: folder.message,
        failed: true,
      });
    }
    if (folder?.kind !== "ready") {
      return;
    }
    for (const entry of folder.value.entries) {
      out.push({ kind: "entry", entry, depth });
      if (entry.kind === "folder" && isOpen(entry.path)) {
        walk(entry.path, depth + 1);
      }
    }
    if (folder.value.truncated === true) {
      out.push({
        kind: "note",
        folder: path,
        depth,
        text: "Some files not shown",
        failed: false,
      });
    }
  };
  walk("", 0);
  return out;
}

/** The filter's hits as flat rows, each led by the folders above it. */
function hits(paths: readonly string[]): readonly TreeRow[] {
  return paths.map((path) => {
    const name = baseName(path);
    return {
      kind: "entry",
      entry: { name, path, kind: "file" },
      depth: 0,
      lead: path.slice(0, path.length - name.length),
    };
  });
}

/** Every folder above `path`, shallowest first. */
function ancestors(path: string): readonly string[] {
  const segments = path.split("/").slice(0, -1);
  return segments.map((_, at) => segments.slice(0, at + 1).join("/"));
}

/** What a key does: move the cursor to a path, open or close a folder, or open a file. */
interface TreeKeyAction {
  readonly kind: "cursor" | "toggle" | "pick";
  readonly path: string;
}

type EntryRow = Extract<TreeRow, { kind: "entry" }>;

/**
 * What `key` does over the rows shown, with the cursor on `cursor`; null when it does nothing (Up
 * on the first row, Right on a file) or is not a tree key. Without the cursor on a shown row every
 * key moves it to the first row, as the Structure view's keys do.
 */
function key(
  shown: readonly TreeRow[],
  cursor: string | undefined,
  isOpen: (path: string) => boolean,
  pressed: string,
): TreeKeyAction | null {
  const entries = shown.filter((row): row is EntryRow => row.kind === "entry");
  if (pressed === "Enter") {
    // On a folder Enter toggles it, as pressing upstream's row button did; off a shown row it
    // moves the cursor to the first row, as the shared keys do.
    const row = entries.find((candidate) => candidate.entry.path === cursor) ?? entries[0];
    if (row === undefined) return null;
    if (row.entry.path !== cursor) return { kind: "cursor", path: row.entry.path };
    return { kind: row.entry.kind === "folder" ? "toggle" : "pick", path: row.entry.path };
  }
  if (!isTreeKey(pressed)) return null;
  const tree: TreeKeyRows<EntryRow> = {
    rows: entries,
    id: (row) => row.entry.path,
    // A filter hit (`lead`) stands alone: its folders are not rows.
    parent: (row) => (row.lead === undefined ? (ancestors(row.entry.path).at(-1) ?? null) : null),
    fold: ({ entry }) =>
      entry.kind === "folder" ? (isOpen(entry.path) ? "open" : "closed") : undefined,
  };
  const action = treeKeyAction(tree, cursor, pressed);
  if (action === null) return null;
  return { kind: action.kind === "cursor" ? "cursor" : "toggle", path: action.row.entry.path };
}

export const FileTree = { listings, rows, hits, ancestors, key };
