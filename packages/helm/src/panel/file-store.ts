// Port of pim-agent's `packages/web/src/files/FileStore.ts` (MIT, `pim-agent-upstream/`): folders,
// open state, the filter, the selection and the one file being read, behind a per-request
// latest-ticket guard. Karst's changes (docs/specs/projection.md#structure-tab):
//
// - The accepted source is listed once, every page, through `FilesSourcePort` (`source_list`), with
//   the project assets beside it (`assets`), and the folders are built from the paths
//   (`FileTree.listings`) instead of listed one at a time. Past `FILES_PATH_CAP` source paths the
//   listing stops and the root ends with "Some files not shown" (R10); every asset is listed.
// - An asset opens as its type and size; an image also reads its bytes and shows them through an
//   object URL, revoked when the view moves on.
// - The filter runs over the listed paths with no request, folding case and diacritics and ranking
//   as `source_list`'s `match` does (`matchingSourceFilesV1`).
// - A file is read through the port (`source_read`) in ranges of `readMaximumLineCount` lines from
//   line 1; `more` reads the next range from where the last one stopped. A range over the result
//   size limit is refused and retried with half the lines, down to `FILES_RANGE_FLOOR` (R18).
// - No repository watch: the caller calls `refresh` when the accepted basis changes. Open folders,
//   the selection, the read extent and the filter stay; a selected file that is gone (unlisted, or
//   refused as missing past the cap) clears with a note (`gone`).
// - A file restored after a reload (`restored`) is read once the first listing lands, which says
//   whether it is an asset or gone.
// - The keyboard cursor (R3) is kept here, beside the selection.
// - `src` starts open: it holds the project's modules.
// - `reveal` opens a file at a line (a Structure row's Open source, R8): it clears the filter so the
//   file shows in the tree, reads ranges from line 1 until the line is covered (R14), and keeps the
//   line for the viewer to mark. Every later read of the file (a listing that lands, `retry`) reads
//   through the line too. The mark clears when the file is picked in the tree, or a read brings it
//   changed.

import {
  matchingSourceFilesV1,
  PATCH_LIMITS_V1,
  type ListSourceRequestV1,
  type ListSourceResultV1,
  type ListSourceRowV1,
  type PatchSourceContentHashV1,
  type ReadSourceResultV1,
  type ReadSourceRowV1,
  type ReadSourceSelectionV1,
} from "@karst/authoring-surface/agent-protocol-patch";
import {
  createMemo,
  createSignal,
  createStore,
  onCleanup,
  untrack,
  type Accessor,
  type Setter,
  type Store,
  type StoreSetter,
} from "solid-js";

import type {
  ApplicationSourceAssetV1,
  ApplicationSourceAssetsReplyV1,
} from "../projection-protocol";
import { FileTree, type Folder, type Loaded, type TreeRow } from "./file-tree";

/**
 * A refusal as the routes answer: the tool's, or the route's own, whose diagnostics may carry no
 * repair. A tool's `SourceObservationRefusedV1` is one.
 */
export interface FilesSourceRefusal {
  readonly outcome: "refused" | "stale";
  readonly diagnostics: {
    readonly items: readonly {
      readonly code: string;
      readonly message: string;
      readonly repair?: { readonly params?: object };
    }[];
  };
}

/**
 * The list and read routes (§4.1): the accepted `source_list` and `source_read` results, unchanged.
 * A request that gets no answer (no service, a failed fetch) rejects.
 */
export interface FilesSourcePort {
  list(
    request: Omit<ListSourceRequestV1, "match">,
  ): Promise<Extract<ListSourceResultV1, { outcome: "listed" }> | FilesSourceRefusal>;
  read(
    request: ReadSourceSelectionV1,
  ): Promise<Extract<ReadSourceResultV1, { outcome: "read" }> | FilesSourceRefusal>;
  /** Every project asset at the accepted head. */
  assets(): Promise<ApplicationSourceAssetsReplyV1 | FilesSourceRefusal>;
  /** One asset's bytes; a path that is no asset refuses `missing-source`. */
  asset(path: string): Promise<Blob | FilesSourceRefusal>;
}

/** What a person reads for a range refused as too large at `FILES_RANGE_FLOOR` lines (R18). */
export const FILES_TOO_WIDE = "This file has lines too long to show here.";
/** What a person reads for a read that got no answer. */
export const FILES_UNREADABLE = "The file could not be read.";
/** What a person reads for a listing that got no answer. */
export const FILES_UNLISTED = "The files could not be listed.";

/** The most paths listed (R10). */
export const FILES_PATH_CAP = 5_000;

/** The fewest lines a range refused as too large retries with before its refusal shows (R18). */
export const FILES_RANGE_FLOOR = 25;

const PAGE = PATCH_LIMITS_V1.listMaximumLimit;
const RANGE = PATCH_LIMITS_V1.readMaximumLineCount;

export type FileView =
  | { readonly kind: "loading"; readonly path: string }
  | {
      readonly kind: "ready";
      readonly path: string;
      /** Lines 1 to `endLine`, each with its line break. */
      readonly text: string;
      readonly endLine: number;
      readonly endOfFile: boolean;
      readonly contentHash: PatchSourceContentHashV1;
      /** The next range's read. */
      readonly more: "idle" | "loading" | { readonly failed: string };
    }
  | {
      readonly kind: "asset";
      readonly path: string;
      readonly mimeType: string;
      readonly byteLength: number;
      readonly contentId: string;
      /** An image's object URL. */
      readonly url: string | undefined;
    }
  | { readonly kind: "error"; readonly path: string; readonly message: string };

/** A listed path: a source file by its content hash, or an asset by its content id. */
interface Listed {
  readonly path: string;
  readonly hash: string;
  readonly asset?: ApplicationSourceAssetV1;
}

/** The hash of what `view` shows, to tell whether a listing brings it changed. */
function shownHash(view: FileView | undefined): string | undefined {
  if (view?.kind === "ready") return view.contentHash;
  if (view?.kind === "asset") return view.contentId;
  return undefined;
}

export type FilesState = {
  selected: string | undefined;
  filter: string;
  /** The keyboard cursor's row (R3). */
  cursor: string | undefined;
  /** The selected file a refresh no longer listed, or a read found missing. */
  gone: string | undefined;
  /** The selected file's line to mark, from `reveal`; none once it is picked in the tree or read changed. */
  line: number | undefined;
};

function clear(draft: Record<string, unknown>): void {
  for (const key of Object.keys(draft)) {
    delete draft[key];
  }
}

async function settled<T>(pending: Promise<T>): Promise<Loaded<T>> {
  try {
    return { kind: "ready", value: await pending };
  } catch (error) {
    return { kind: "error", message: (error as Error).message };
  }
}

function refusal(result: FilesSourceRefusal): Error {
  return new Error(result.diagnostics.items[0]?.message ?? result.outcome);
}

/** A read refused because the accepted source has no such file. */
class MissingFile extends Error {}

function missing(result: FilesSourceRefusal): boolean {
  const [diagnostic] = result.diagnostics.items;
  const params = diagnostic?.repair?.params;
  return (
    diagnostic?.code === "KST_SOURCE_PATH_CONFLICT" &&
    params !== undefined &&
    "reason" in params &&
    params.reason === "missing-source"
  );
}

/**
 * One range of `path` from `startLine`: `readMaximumLineCount` lines, halved while the read is
 * refused as too large, down to `FILES_RANGE_FLOOR` (R18). The floor's refusal and a read that got
 * no answer fail in words a person can act on.
 */
async function range(
  port: FilesSourcePort,
  path: string,
  startLine: number,
): Promise<ReadSourceRowV1> {
  for (
    let lineCount: number = RANGE;
    ;
    lineCount = Math.max(FILES_RANGE_FLOOR, Math.floor(lineCount / 2))
  ) {
    const result = await port.read({ path, startLine, lineCount }).catch(() => {
      throw new Error(FILES_UNREADABLE);
    });
    if (result.outcome === "read") return result.rows[0]!;
    if (missing(result)) throw new MissingFile(path);
    if (result.diagnostics.items[0]?.code !== "KST_SOURCE_READ_TOO_LARGE") throw refusal(result);
    if (lineCount === FILES_RANGE_FLOOR) throw new Error(FILES_TOO_WIDE);
  }
}

/** The accepted source, listed and built into folders; the filter's hits; the one file being read. */
export class FileStore {
  public readonly state: Store<FilesState>;
  private readonly setState: StoreSetter<FilesState>;
  /** Listings by root-relative folder path, `""` for the root. */
  public readonly folders: Store<Record<string, Folder>>;
  private readonly setFolders: StoreSetter<Record<string, Folder>>;
  public readonly rows: Accessor<readonly TreeRow[]>;
  /** The paths the filter matches, best first. */
  public readonly found: Accessor<Loaded<readonly string[]> | undefined>;
  public readonly view: Accessor<FileView | undefined>;
  private readonly setView: (view: FileView | undefined) => void;
  private readonly listed: Accessor<readonly Listed[]>;
  private readonly setListed: Setter<readonly Listed[]>;
  private readonly opened: Store<Record<string, boolean>>;
  private readonly setOpened: StoreSetter<Record<string, boolean>>;
  private readonly port: FilesSourcePort;
  /** The latest request's ticket per `list` and `read`. */
  private readonly latest = new Map<string, number>();
  private tickets = 0;
  private watching = false;
  /** A `refresh` arrived while not watched. */
  private behind = false;

  public constructor(port: FilesSourcePort, restored?: string) {
    this.port = port;
    const [state, setState] = createStore<FilesState>({
      selected: restored,
      filter: "",
      cursor: restored,
      gone: undefined,
      line: undefined,
    });
    const [folders, setFolders] = createStore<Record<string, Folder>>({});
    const [view, setView] = createSignal<FileView | undefined>(
      restored === undefined ? undefined : { kind: "loading", path: restored },
    );
    const [listed, setListed] = createSignal<readonly Listed[]>([]);
    const [opened, setOpened] = createStore<Record<string, boolean>>({
      src: true,
      ...Object.fromEntries(
        (restored === undefined ? [] : FileTree.ancestors(restored)).map((path) => [path, true]),
      ),
    });
    this.state = state;
    this.setState = setState;
    this.folders = folders;
    this.setFolders = setFolders;
    this.view = view;
    // An image's object URL lives while its view shows.
    const revoke = (): void => {
      const held = untrack(view);
      if (held?.kind === "asset" && held.url !== undefined) URL.revokeObjectURL(held.url);
    };
    this.setView = (next) => {
      revoke();
      setView(next);
    };
    onCleanup(revoke);
    this.listed = listed;
    this.setListed = setListed;
    this.opened = opened;
    this.setOpened = setOpened;
    this.rows = createMemo(() => FileTree.rows(folders, (path) => this.isOpen(path)));
    this.found = createMemo(() => {
      const query = this.state.filter.trim();
      if (query === "") return undefined;
      const root = this.folders[""];
      if (root?.kind !== "ready") return root ?? { kind: "loading" };
      return {
        kind: "ready",
        value: matchingSourceFilesV1(this.listed(), query).map((file) => file.path),
      };
    });
  }

  /** Only a watched store lists; the first watch lists, and a later one catches up on a missed `refresh`. */
  public watch(active: boolean): void {
    this.watching = active;
    if (!active) {
      return;
    }
    const root = untrack(() => this.folders[""]);
    if (root === undefined || root.kind === "error") {
      // The first listing, or one that failed.
      this.behind = false;
      void this.list(false);
    } else if (this.behind) {
      void this.refresh();
    }
  }

  /** The accepted basis changed: list again, and read the selected file again if it changed. */
  public async refresh(): Promise<void> {
    if (!this.watching || untrack(() => this.folders[""]) === undefined) {
      this.behind = true;
      return;
    }
    this.behind = false;
    await this.list(true);
  }

  public isOpen(path: string): boolean {
    return this.opened[path] === true;
  }

  public toggle(path: string): void {
    const open = !untrack(() => this.isOpen(path));
    this.setOpened((draft) => {
      draft[path] = open;
    });
  }

  public setFilter(filter: string): void {
    this.setState((draft) => {
      draft.filter = filter;
    });
  }

  public setCursor(path: string | undefined): void {
    this.setState((draft) => {
      draft.cursor = path;
    });
  }

  /**
   * Opens the folders above `path`, clears the filter, and reads the file from the top through
   * `line`, which the viewer marks; 0 marks none. The file reads again even when it is the one shown.
   */
  public reveal(path: string, line = 0): void {
    this.setFilter("");
    this.setOpened((draft) => {
      for (const folder of FileTree.ancestors(path)) {
        draft[folder] = true;
      }
    });
    this.open(path, line);
  }

  public select(path: string | undefined): void {
    if (path !== undefined && untrack(() => this.state.selected) === path) {
      this.setState((draft) => {
        draft.gone = undefined;
        draft.cursor = path;
        draft.line = undefined;
      });
      // Picking the file whose read failed reads it again.
      this.retry();
      return;
    }
    this.open(path, 0);
  }

  /** Selects `path` and reads it through `line`. */
  private open(path: string | undefined, line: number): void {
    // A read or `more` still in flight for the previous file must not land.
    this.latest.delete("read");
    this.setState((draft) => {
      draft.gone = undefined;
      if (path !== undefined) draft.cursor = path;
      draft.selected = path;
      draft.line = line > 0 ? line : undefined;
    });
    this.setView(path === undefined ? undefined : { kind: "loading", path });
    if (path !== undefined) {
      void this.read(path, Math.max(1, line));
    }
  }

  /** Reads the selected file again after its read failed. */
  public retry(): void {
    const held = untrack(this.view);
    if (held?.kind !== "error") return;
    this.setView({ kind: "loading", path: held.path });
    // A restored file whose listing failed was never read: it waits for the listing again.
    if (this.latest.has("read")) void this.read(held.path, this.through(1));
    else void this.list(false);
  }

  /** How far a read again of the selected file goes: `endLine`, or the marked line when deeper. */
  private through(endLine: number): number {
    return Math.max(endLine, untrack(() => this.state.line) ?? 1);
  }

  /** Reads the next range of the file shown. */
  public async more(): Promise<void> {
    const held = untrack(this.view);
    if (held?.kind !== "ready" || held.endOfFile || held.more === "loading") {
      return;
    }
    const latest = this.claim("read");
    this.setView({ ...held, more: "loading" });
    const next = await settled(range(this.port, held.path, held.endLine + 1));
    if (!latest()) {
      return;
    }
    this.setView(
      next.kind === "ready" && next.value.contentHash === held.contentHash
        ? {
            ...held,
            text: held.text + next.value.text,
            endLine: next.value.endLine,
            endOfFile: next.value.endOfFile,
          }
        : {
            ...held,
            // A changed file is read again by the `refresh` its new basis brings.
            more: { failed: next.kind === "error" ? next.message : "The file changed." },
          },
    );
  }

  /** Makes this request the latest for `key`; the check answers whether it still is. */
  private claim(key: string): () => boolean {
    const ticket = ++this.tickets;
    this.latest.set(key, ticket);
    return () => this.latest.get(key) === ticket;
  }

  /** The source, every page up to the cap, and every asset, in path order. */
  private async listAll(): Promise<{ rows: Listed[]; truncated: boolean }> {
    const [source, assets] = await Promise.all([this.listSource(), this.listAssets()]);
    const rows: Listed[] = [
      ...source.rows.map((file) => ({ path: file.path, hash: file.contentHash })),
      ...assets.map((asset) => ({ path: asset.path, hash: asset.contentId, asset })),
    ];
    rows.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    return { rows, truncated: source.truncated };
  }

  private async listAssets(): Promise<readonly ApplicationSourceAssetV1[]> {
    const result = await this.port.assets().catch(() => {
      throw new Error(FILES_UNLISTED);
    });
    if (result.outcome !== "assets") throw refusal(result);
    return result.assets;
  }

  private async listSource(): Promise<{ rows: ListSourceRowV1[]; truncated: boolean }> {
    const rows: ListSourceRowV1[] = [];
    let cursor: string | undefined;
    for (;;) {
      const result = await this.port
        .list({ limit: PAGE, ...(cursor === undefined ? {} : { cursor }) })
        .catch(() => {
          throw new Error(FILES_UNLISTED);
        });
      if (result.outcome !== "listed") throw refusal(result);
      rows.push(...result.files);
      if (rows.length >= FILES_PATH_CAP) {
        return {
          rows: rows.slice(0, FILES_PATH_CAP),
          truncated: rows.length > FILES_PATH_CAP || result.nextCursor !== null,
        };
      }
      if (result.nextCursor === null) return { rows, truncated: false };
      cursor = result.nextCursor;
    }
  }

  /** Lists every page; a quiet list keeps the folders shown until the new ones land. */
  private async list(quiet: boolean): Promise<void> {
    const latest = this.claim("list");
    if (!quiet) {
      this.setFolders((draft) => {
        draft[""] = { kind: "loading" };
      });
    }
    const listed = await settled(this.listAll());
    if (!latest()) {
      return;
    }
    const files = listed.kind === "ready" ? listed.value.rows : [];
    this.setListed(files);
    this.setFolders((draft) => {
      clear(draft);
      if (listed.kind === "ready") {
        Object.assign(
          draft,
          FileTree.listings(
            files.map((file) => file.path),
            listed.value.truncated,
          ),
        );
      } else {
        draft[""] = listed;
      }
    });
    if (listed.kind === "ready") {
      this.follow(files, listed.value.truncated);
      return;
    }
    const held = untrack(this.view);
    if (listed.kind === "error" && held?.kind === "loading" && !this.latest.has("read"))
      this.setView({ kind: "error", path: held.path, message: listed.message });
  }

  /** After a listing: clears a selected file that is gone, and reads one that changed again. */
  private follow(files: readonly Listed[], truncated: boolean): void {
    const selected = untrack(() => this.state.selected);
    if (selected === undefined) {
      return;
    }
    const file = files.find((candidate) => candidate.path === selected);
    const held = untrack(this.view);
    if (file === undefined && !truncated) {
      this.forget(selected);
      return;
    }
    // Past the cap a selected file may still exist unlisted: read it again, and a missing-file
    // refusal clears it.
    if (file !== undefined && shownHash(held) === file.hash) {
      return;
    }
    // A reveal's read still loading reads again through its line.
    // The listing just set is not flushed, so its asset is passed on.
    void this.read(selected, this.through(held?.kind === "ready" ? held.endLine : 1), file?.asset);
  }

  /** Clears the selected `path`, which is gone, with a note. */
  private forget(path: string): void {
    this.latest.delete("read");
    this.setState((draft) => {
      draft.selected = undefined;
      draft.gone = path;
      draft.line = undefined;
    });
    this.setView(undefined);
  }

  /** Reads `path` in ranges from line 1 until `through` is covered; the view stays until it lands. */
  private async read(
    path: string,
    through: number,
    asset = untrack(this.listed).find((file) => file.path === path)?.asset,
  ): Promise<void> {
    const latest = this.claim("read");
    const current = (): boolean => latest() && untrack(() => this.state.selected) === path;
    if (asset !== undefined) {
      await this.readAsset(asset, current);
      return;
    }
    try {
      let text = "";
      let row = await range(this.port, path, 1);
      text += row.text;
      while (!row.endOfFile && row.endLine < through) {
        const next = await range(this.port, path, row.endLine + 1);
        if (next.contentHash !== row.contentHash) throw new Error("The file changed.");
        text += next.text;
        row = next;
      }
      if (!current()) {
        return;
      }
      const held = untrack(this.view);
      if (held?.kind === "ready" && held.path === path && held.contentHash !== row.contentHash) {
        // The marked line was the old text's.
        this.setState((draft) => {
          draft.line = undefined;
        });
      }
      this.setView({
        kind: "ready",
        path,
        text,
        endLine: row.endLine,
        endOfFile: row.endOfFile,
        contentHash: row.contentHash,
        more: "idle",
      });
    } catch (error) {
      if (!current()) {
        return;
      }
      if (error instanceof MissingFile) {
        this.forget(path);
        return;
      }
      this.setView({
        kind: "error",
        path,
        message: (error as Error).message,
      });
    }
  }

  /** Shows `asset`'s type and size, and an image's bytes through an object URL. */
  private async readAsset(asset: ApplicationSourceAssetV1, current: () => boolean): Promise<void> {
    const { path, mimeType, byteLength, contentId } = asset;
    try {
      let url: string | undefined;
      if (mimeType.startsWith("image/")) {
        const bytes = await this.port.asset(path).catch(() => {
          throw new Error(FILES_UNREADABLE);
        });
        if (!(bytes instanceof Blob)) throw missing(bytes) ? new MissingFile(path) : refusal(bytes);
        if (!current()) return;
        url = URL.createObjectURL(bytes);
      }
      // With nothing awaited, this read is the latest: the selection it set is not flushed yet.
      this.setView({ kind: "asset", path, mimeType, byteLength, contentId, url });
    } catch (error) {
      if (!current()) return;
      if (error instanceof MissingFile) {
        this.forget(path);
        return;
      }
      this.setView({ kind: "error", path, message: (error as Error).message });
    }
  }
}
