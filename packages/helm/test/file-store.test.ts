// The Files store over a fake list and read port: pim-agent's FilesView cases (MIT,
// `src/panel/pim-agent-upstream/`) that still apply, adapted to one listing, a local filter, ranged
// reads and a caller's refresh (docs/specs/projection.md#structure-tab), the path cap (R10), reads that
// retry smaller (R18), and project assets beside the source.

import { createRoot, flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import {
  FILES_PATH_CAP,
  FILES_RANGE_FLOOR,
  FILES_TOO_WIDE,
  FILES_UNLISTED,
  FILES_UNREADABLE,
  FileStore,
} from "../src/panel/file-store";
import { FileTree } from "../src/panel/file-tree";
import { FakeSource, settle } from "./files-fixture";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
});

async function shown(
  files: Record<string, string>,
  assets: Record<string, { mimeType: string; bytes: Uint8Array }> = {},
) {
  const source = new FakeSource(files, assets);
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  store.watch(true);
  await settle();
  return { source, store };
}

function treeRows(store: FileStore): readonly string[] {
  return store.rows().map((row) => (row.kind === "entry" ? row.entry.path : `(${row.text})`));
}

function act(run: () => void): void {
  run();
  flush();
}

const SEED = {
  "src/alpha.ts": "one\ntwo\nthree\n",
  "README.css": "body {}\n",
};

test("nothing is listed until the store is watched", () => {
  const source = new FakeSource(SEED);
  createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  expect(source.asked.list).toEqual([]);
});

test("the tree lists folders first with src open, and reads a file once picked, in a 1,000-line range", async () => {
  const { source, store } = await shown(SEED);

  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css"]);
  act(() => store.toggle("src"));
  expect(treeRows(store)).toEqual(["src", "README.css"]);
  act(() => store.toggle("src"));
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css"]);

  act(() => store.select("src/alpha.ts"));
  expect(store.view()).toEqual({ kind: "loading", path: "src/alpha.ts" });
  await settle();
  expect(store.view()).toMatchObject({
    kind: "ready",
    path: "src/alpha.ts",
    text: "one\ntwo\nthree\n",
    endLine: 3,
    endOfFile: true,
  });
  expect(source.asked.read).toEqual([{ path: "src/alpha.ts", startLine: 1, lineCount: 1_000 }]);
  expect(store.state.cursor).toBe("src/alpha.ts");
});

test("the listing is read once, every page, and a folder keeps its rows while closed", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 450 }, (_, at) => [`lib/f${String(at).padStart(3, "0")}.ts`, "x\n"]),
  );
  const { source, store } = await shown({ ...files, "src/alpha.ts": "a\n" });

  expect(source.asked.list).toEqual(["", "200", "400"]);
  act(() => store.toggle("lib"));
  expect(treeRows(store)).toHaveLength(453);
  act(() => store.toggle("lib"));
  expect(treeRows(store)).toEqual(["lib", "src", "src/alpha.ts"]);
  act(() => store.toggle("lib"));
  expect(treeRows(store)).toHaveLength(453);
  expect(source.asked.list).toHaveLength(3);
});

test("a folder chain is one row per folder level (R13)", async () => {
  const { store } = await shown({ "a/b/c.ts": "c\n", "a/b/d.ts": "d\n", ...SEED });

  expect(treeRows(store)).toEqual(["a", "src", "src/alpha.ts", "README.css"]);
  act(() => store.toggle("a"));
  expect(treeRows(store)).toEqual(["a", "a/b", "src", "src/alpha.ts", "README.css"]);
  act(() => store.toggle("a/b"));
  expect(treeRows(store)).toEqual([
    "a",
    "a/b",
    "a/b/c.ts",
    "a/b/d.ts",
    "src",
    "src/alpha.ts",
    "README.css",
  ]);
});

test("reveal opens every folder above a deep file and selects it", async () => {
  const { store } = await shown({
    "pkg/web/other.ts": "other\n",
    "pkg/web/src/files/deep.ts": "deep\n",
    ...SEED,
  });
  expect(treeRows(store)).toEqual(["pkg", "src", "src/alpha.ts", "README.css"]);

  act(() => store.reveal("pkg/web/src/files/deep.ts"));

  expect(treeRows(store)).toEqual([
    "pkg",
    "pkg/web",
    "pkg/web/src",
    "pkg/web/src/files",
    "pkg/web/src/files/deep.ts",
    "pkg/web/other.ts",
    "src",
    "src/alpha.ts",
    "README.css",
  ]);
  expect(store.state.selected).toBe("pkg/web/src/files/deep.ts");
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: "deep\n" });
});

test("the filter runs over the listed paths with no request, folding case and diacritics, best first", async () => {
  const { source, store } = await shown({
    "src/Éclair.tsx": "e\n",
    "src/styles/brand.css": "b\n",
    "src/eclair-old.ts": "o\n",
    "src/x/eclair.ts": "x\n",
    ...SEED,
  });
  const lists = source.asked.list.length;

  act(() => store.setFilter("ECLAIR"));
  expect(store.found()).toEqual({
    kind: "ready",
    // Names equal to it first, then those starting with it, each in listed (bytewise) order.
    value: ["src/x/eclair.ts", "src/Éclair.tsx", "src/eclair-old.ts"],
  });
  expect(FileTree.hits(["src/Éclair.tsx"])[0]).toMatchObject({ lead: "src/" });

  act(() => store.setFilter("nothing-matches"));
  expect(store.found()).toEqual({ kind: "ready", value: [] });

  act(() => store.setFilter(""));
  expect(store.found()).toBeUndefined();
  expect(source.asked.list).toHaveLength(lists);
});

test("past the cap the listing stops and the root says some files are not shown (R10)", async () => {
  const files = Object.fromEntries(
    Array.from({ length: FILES_PATH_CAP + 1 }, (_, at) => [
      `src/m${String(Math.floor(at / 100))}/f${String(at)}.ts`,
      "x\n",
    ]),
  );
  const { source, store } = await shown(files);

  expect(source.asked.list).toHaveLength(Math.ceil(FILES_PATH_CAP / 200));
  expect(treeRows(store).at(-1)).toBe("(Some files not shown)");
  act(() => store.setFilter(".ts"));
  const found = store.found();
  expect(found?.kind === "ready" ? found.value.length : 0).toBe(FILES_PATH_CAP);

  const exact = await shown(
    Object.fromEntries(
      Array.from({ length: FILES_PATH_CAP }, (_, at) => [`f${String(at)}.ts`, ""]),
    ),
  );
  expect(treeRows(exact.store)).toHaveLength(FILES_PATH_CAP);
  expect(treeRows(exact.store)).not.toContain("(Some files not shown)");
});

test("a refused listing shows its message at the root", async () => {
  const source = new FakeSource(SEED);
  source.list = () =>
    Promise.resolve({
      protocolRevision: 2,
      outcome: "refused",
      diagnostics: { items: [{ message: "no accepted source" }], omittedCount: 0 } as never,
    });
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  store.watch(true);
  await settle();

  expect(treeRows(store)).toEqual(["(no accepted source)"]);
});

test("a refresh lists again, keeps open folders, the filter and the selection, and reads a changed file", async () => {
  const { source, store } = await shown({ ...SEED, "lib/one.ts": "one\n" });
  act(() => store.select("src/alpha.ts"));
  act(() => store.setFilter("alp"));
  await settle();
  source.asked.read.length = 0;

  source.set({ ...SEED, "src/alpha.ts": "ONE\n", "src/beta.ts": "beta\n", "lib/one.ts": "one\n" });
  await store.refresh();
  await settle();

  act(() => store.setFilter(""));
  expect(treeRows(store)).toEqual(["lib", "src", "src/alpha.ts", "src/beta.ts", "README.css"]);
  expect(store.state.selected).toBe("src/alpha.ts");
  expect(store.view()).toMatchObject({ kind: "ready", text: "ONE\n" });
  expect(source.asked.read).toEqual([{ path: "src/alpha.ts", startLine: 1, lineCount: 1_000 }]);
});

test("a refresh leaves an unchanged selected file unread", async () => {
  const { source, store } = await shown(SEED);
  act(() => store.select("src/alpha.ts"));
  await settle();
  source.asked.read.length = 0;
  source.set({ ...SEED, "lib/new.ts": "n\n" });
  // The fake's hash moves with every version; keep this file's.
  const hold = store.view();
  source.list = ((list) => async (request) => {
    const result = await list(request);
    if (result.outcome !== "listed" || hold?.kind !== "ready") return result;
    return {
      ...result,
      files: result.files.map((file) =>
        file.path === "src/alpha.ts" ? { ...file, contentHash: hold.contentHash } : file,
      ),
    };
  })(source.list.bind(source));

  await store.refresh();
  await settle();

  expect(source.asked.read).toEqual([]);
  expect(treeRows(store)).toEqual(["lib", "src", "src/alpha.ts", "README.css"]);
});

test("a refresh clears a selected file that is gone, with a note", async () => {
  const { source, store } = await shown(SEED);
  act(() => store.select("src/alpha.ts"));
  await settle();

  source.set({ "README.css": "body {}\n" });
  await store.refresh();
  await settle();

  expect(store.state.selected).toBeUndefined();
  expect(store.state.gone).toBe("src/alpha.ts");
  expect(store.view()).toBeUndefined();
  act(() => store.select("README.css"));
  expect(store.state.gone).toBeUndefined();
});

test("a refresh while not watched waits for the next watch", async () => {
  const { source, store } = await shown(SEED);
  store.watch(false);
  source.set({ ...SEED, "new.ts": "n\n" });
  await store.refresh();
  await settle();
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css"]);

  store.watch(true);
  await settle();
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "new.ts", "README.css"]);
});

test("reveal at a line reads 1,000-line ranges from line 1 until the line is covered, and marks it (R14)", async () => {
  const text = Array.from({ length: 2_500 }, (_, at) => `line ${String(at + 1)}\n`).join("");
  const { source, store } = await shown({ "src/big.ts": text, ...SEED });

  act(() => store.reveal("src/big.ts", 1_500));
  expect(store.state).toMatchObject({ selected: "src/big.ts", cursor: "src/big.ts", line: 1_500 });
  await settle();

  expect(store.view()).toMatchObject({ kind: "ready", endLine: 2_000, endOfFile: false });
  expect(source.asked.read.map((read) => read.startLine)).toEqual([1, 1_001]);
  // A file picked in the tree is shown unmarked.
  act(() => store.select("src/alpha.ts"));
  expect(store.state.line).toBeUndefined();
});

test("reveal of the open file reads it again from the top; line 0 marks nothing", async () => {
  const { source, store } = await shown(SEED);
  act(() => store.reveal("src/alpha.ts", 2));
  await settle();
  expect(store.state.line).toBe(2);

  act(() => store.reveal("src/alpha.ts", 0));
  expect(store.view()).toMatchObject({ kind: "loading", path: "src/alpha.ts" });
  expect(store.state.line).toBeUndefined();
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: "one\ntwo\nthree\n" });
  expect(source.asked.read).toHaveLength(2);
});

const BIG = Array.from({ length: 2_500 }, (_, at) => `line ${String(at + 1)}\n`).join("");

test("reveal before the first listing keeps its depth and mark when the listing lands", async () => {
  const source = new FakeSource({ "src/big.ts": BIG, ...SEED });
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  act(() => store.reveal("src/big.ts", 1_500));
  store.watch(true);
  await settle();

  expect(store.view()).toMatchObject({ kind: "ready", path: "src/big.ts", endLine: 2_000 });
  expect(store.state.line).toBe(1_500);
});

test("reveal during a refresh keeps its depth and mark when the listing lands", async () => {
  const { source, store } = await shown({ "src/big.ts": BIG, ...SEED });
  act(() => store.select("src/alpha.ts"));
  await settle();
  source.hold = true;
  const refreshed = store.refresh();
  act(() => store.reveal("src/big.ts", 1_500));
  // The listing lands first, then the reads.
  await source.release(0);
  source.hold = false;
  while (source.held.length > 0) await source.release(0);
  await refreshed;
  await settle();

  expect(store.view()).toMatchObject({ kind: "ready", path: "src/big.ts", endLine: 2_000 });
  expect(store.state.line).toBe(1_500);
});

test("retry after a deep reveal reads through the line again", async () => {
  const { source, store } = await shown({ "src/big.ts": BIG, ...SEED });
  const read = source.read.bind(source);
  source.read = () => Promise.reject(new Error("offline"));
  act(() => store.reveal("src/big.ts", 1_500));
  await settle();
  expect(store.view()).toMatchObject({ kind: "error", path: "src/big.ts" });

  source.read = read;
  act(() => store.retry());
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", endLine: 2_000 });
  expect(store.state.line).toBe(1_500);
});

test("revealing the shown file at another line moves the mark", async () => {
  const { store } = await shown({ "src/big.ts": BIG, ...SEED });
  act(() => store.reveal("src/big.ts", 1_500));
  await settle();
  act(() => store.reveal("src/big.ts", 12));
  expect(store.state.line).toBe(12);
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", path: "src/big.ts", endLine: 1_000 });
  expect(store.state.line).toBe(12);
});

test("a revealed mark clears when a refresh brings the file changed, and when the file is picked in the tree", async () => {
  const { source, store } = await shown({ "src/big.ts": BIG, ...SEED });
  act(() => store.reveal("src/big.ts", 12));
  await settle();
  // An unchanged file keeps its mark across a refresh.
  const held = store.view();
  source.list = ((list) => async (request) => {
    const result = await list(request);
    if (result.outcome !== "listed" || held?.kind !== "ready") return result;
    return {
      ...result,
      files: result.files.map((file) =>
        file.path === "src/big.ts" ? { ...file, contentHash: held.contentHash } : file,
      ),
    };
  })(source.list.bind(source));
  await store.refresh();
  await settle();
  expect(store.state.line).toBe(12);

  source.list = FakeSource.prototype.list.bind(source);
  source.set({ "src/big.ts": `// new first line\n${BIG}`, ...SEED });
  await store.refresh();
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: expect.stringMatching(/^\/\/ new/u) });
  expect(store.state.line).toBeUndefined();

  act(() => store.reveal("src/big.ts", 12));
  await settle();
  // Picking the shown file in the tree reads nothing and clears its mark.
  source.asked.read.length = 0;
  act(() => store.select("src/big.ts"));
  expect(store.state.line).toBeUndefined();
  await settle();
  expect(source.asked.read).toEqual([]);
});

test("reveal clears an active filter, so the revealed file shows in the tree", async () => {
  const { store } = await shown({ "pkg/deep.ts": "deep\n", ...SEED });
  act(() => store.setFilter("alpha"));
  expect(store.found()).toMatchObject({ value: ["src/alpha.ts"] });

  act(() => store.reveal("pkg/deep.ts", 1));
  expect(store.state.filter).toBe("");
  expect(store.found()).toBeUndefined();
  expect(treeRows(store)).toContain("pkg/deep.ts");
});

test("more reads the next 1,000-line range and appends it", async () => {
  const text = Array.from({ length: 2_500 }, (_, at) => `line ${String(at + 1)}\n`).join("");
  const { source, store } = await shown({ "big.ts": text });
  act(() => store.select("big.ts"));
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", endLine: 1_000, endOfFile: false });

  void store.more();
  flush();
  expect(store.view()).toMatchObject({ more: "loading" });
  await settle();
  void store.more();
  await settle();

  expect(store.view()).toMatchObject({ endLine: 2_500, endOfFile: true, more: "idle", text });
  expect(source.asked.read.map((read) => read.startLine)).toEqual([1, 1_001, 2_001]);
  await store.more();
  expect(source.asked.read).toHaveLength(3);
});

const lines = (count: number): string =>
  Array.from({ length: count }, (_, at) => `line ${String(at + 1)}\n`).join("");

test("a missing file is gone, with the note", async () => {
  const { store } = await shown(SEED);
  act(() => store.select("missing.ts"));
  await settle();
  expect(store.state.selected).toBeUndefined();
  expect(store.state.gone).toBe("missing.ts");
  expect(store.view()).toBeUndefined();
});

test("an empty file reads as no lines to its end", async () => {
  const { source, store } = await shown({ ...SEED, "empty.css": "" });
  act(() => store.select("empty.css"));
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: "", endLine: 0, endOfFile: true });
  await store.more();
  expect(source.asked.read).toHaveLength(1);
});

test("only the latest selection's read lands, whatever order the replies come in", async () => {
  const { source, store } = await shown(SEED);
  source.hold = true;
  act(() => store.select("src/alpha.ts"));
  act(() => store.select("README.css"));

  await source.release(1);
  expect(store.view()).toMatchObject({ kind: "ready", path: "README.css" });
  await source.release(0);
  expect(store.view()).toMatchObject({ kind: "ready", path: "README.css" });
});

test("only the latest listing lands when two overlap", async () => {
  const { source, store } = await shown(SEED);
  source.hold = true;
  source.set({ ...SEED, "first.ts": "1\n" });
  void store.refresh();
  source.set({ ...SEED, "second.ts": "2\n" });
  void store.refresh();

  await source.release(1);
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css", "second.ts"]);
  await source.release(0);
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css", "second.ts"]);
});

test("a deselect or another selection while more is in flight keeps the old file away", async () => {
  const { source, store } = await shown({ "big.ts": lines(1_500), ...SEED });
  act(() => store.select("big.ts"));
  await settle();
  source.hold = true;

  void store.more();
  act(() => store.select(undefined));
  await source.release(0);
  expect(store.view()).toBeUndefined();

  source.hold = false;
  act(() => store.select("big.ts"));
  await settle();
  source.hold = true;
  void store.more();
  act(() => store.select("README.css"));
  await source.release(1);
  expect(store.view()).toMatchObject({ kind: "ready", path: "README.css" });
  await source.release(0);
  expect(store.view()).toMatchObject({ kind: "ready", path: "README.css", text: "body {}\n" });
});

test("a refresh of a changed file while more is in flight drops the stale range", async () => {
  const { source, store } = await shown({ "big.ts": lines(1_500) });
  act(() => store.select("big.ts"));
  await settle();
  source.hold = true;
  void store.more();
  source.set({ "big.ts": lines(1_200) });
  void store.refresh();

  // The refresh's listing and read reply first, then the old basis's range.
  await source.release(1);
  await source.release(1);
  await source.release(0);
  expect(store.view()).toMatchObject({
    endLine: 1_000,
    endOfFile: false,
    more: "idle",
    text: lines(1_000),
  });
});

test("a refresh after Load more reads the changed file again as far as it was read", async () => {
  const { source, store } = await shown({ "big.ts": lines(2_500) });
  act(() => store.select("big.ts"));
  await settle();
  await store.more();
  await settle();
  source.asked.read.length = 0;

  source.set({ "big.ts": lines(2_600) });
  await store.refresh();
  await settle();

  expect(store.view()).toMatchObject({ endLine: 2_000, endOfFile: false, text: lines(2_000) });
  expect(source.asked.read.map((read) => read.startLine)).toEqual([1, 1_001]);
});

test("a read refused as too large retries with half the lines, and Load more goes on from where it stopped (R18)", async () => {
  const { source, store } = await shown({ "wide.ts": lines(1_000) });
  // Lines 1 to 250 take 2,142 characters, and 500 lines take more than 3,000.
  source.maxReadChars = 3_000;
  act(() => store.select("wide.ts"));
  await settle();

  expect(source.asked.read.map((read) => read.lineCount)).toEqual([1_000, 500, 250]);
  expect(store.view()).toMatchObject({ kind: "ready", endLine: 250, endOfFile: false });

  source.asked.read.length = 0;
  await store.more();
  expect(source.asked.read.map((read) => [read.startLine, read.lineCount])).toEqual([
    [251, 1_000],
    [251, 500],
    [251, 250],
  ]);
  expect(store.view()).toMatchObject({ endLine: 500, text: lines(500) });
});

test("a range still too large at the floor says the file's lines are too long (R18)", async () => {
  const { source, store } = await shown({ "dense.ts": lines(100) });
  source.maxReadChars = 10;
  act(() => store.select("dense.ts"));
  await settle();

  expect(source.asked.read.map((read) => read.lineCount)).toEqual([
    1_000,
    500,
    250,
    125,
    62,
    31,
    FILES_RANGE_FLOOR,
  ]);
  expect(store.view()).toEqual({ kind: "error", path: "dense.ts", message: FILES_TOO_WIDE });
});

test("a read that gets no answer says so, and retry or picking the file again reads it again", async () => {
  const { source, store } = await shown(SEED);
  const read = source.read.bind(source);
  source.read = () => Promise.reject(new Error("Karst did not answer: fetch failed"));
  act(() => store.select("src/alpha.ts"));
  await settle();
  expect(store.view()).toEqual({ kind: "error", path: "src/alpha.ts", message: FILES_UNREADABLE });

  source.read = read;
  act(() => store.retry());
  expect(store.view()).toEqual({ kind: "loading", path: "src/alpha.ts" });
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: SEED["src/alpha.ts"] });

  // A ready file is not read again by retry or by picking it again.
  source.asked.read.length = 0;
  act(() => store.retry());
  act(() => store.select("src/alpha.ts"));
  await settle();
  expect(source.asked.read).toEqual([]);

  source.read = () => Promise.reject(new Error("offline"));
  act(() => store.select("README.css"));
  await settle();
  source.read = read;
  act(() => store.select("README.css"));
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: SEED["README.css"] });
});

test("a listing that gets no answer says so", async () => {
  const source = new FakeSource(SEED);
  source.list = () => Promise.reject(new Error("This project serves no source"));
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  store.watch(true);
  await settle();
  expect(treeRows(store)).toEqual([`(${FILES_UNLISTED})`]);
});

test("a failed first listing is listed again on the next watch", async () => {
  const source = new FakeSource(SEED);
  const list = source.list.bind(source);
  source.list = () =>
    Promise.resolve({
      protocolRevision: 2,
      outcome: "refused",
      diagnostics: { items: [{ message: "not ready" }], omittedCount: 0 } as never,
    });
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source);
  });
  store.watch(true);
  await settle();
  expect(treeRows(store)).toEqual(["(not ready)"]);

  source.list = list;
  store.watch(true);
  await settle();
  expect(treeRows(store)).toEqual(["src", "src/alpha.ts", "README.css"]);
});

test("past the cap a selected file is read again on refresh when it changed, and is gone when missing", async () => {
  const files = Object.fromEntries(
    Array.from({ length: FILES_PATH_CAP }, (_, at) => [
      `f${String(at).padStart(4, "0")}.ts`,
      "x\n",
    ]),
  );
  // `z.ts` sorts after the cap: never listed.
  const { source, store } = await shown({ ...files, "z.ts": "z\n" });
  act(() => store.select("z.ts"));
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: "z\n" });

  source.set({ ...files, "z.ts": "zz\n" });
  await store.refresh();
  await settle();
  expect(store.view()).toMatchObject({ kind: "ready", text: "zz\n" });

  source.set({ ...files, "zz.ts": "other\n" });
  await store.refresh();
  await settle();
  expect(store.state.selected).toBeUndefined();
  expect(store.state.gone).toBe("z.ts");
});

test("assets list beside the source; an image opens through an object URL, another asset as its type and size", async () => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
  const { source, store } = await shown(SEED, {
    "public/logo.png": { mimeType: "image/png", bytes: png },
    "public/clip.ogg": { mimeType: "audio/ogg", bytes: Uint8Array.of(1, 2) },
    "src/font.woff2": { mimeType: "font/woff2", bytes: Uint8Array.of(3) },
  });
  expect(treeRows(store)).toEqual([
    "public",
    "src",
    "src/alpha.ts",
    "src/font.woff2",
    "README.css",
  ]);
  act(() => store.setFilter("logo"));
  expect(store.found()).toEqual({ kind: "ready", value: ["public/logo.png"] });
  act(() => store.setFilter(""));

  act(() => store.select("public/logo.png"));
  await settle();
  const image = store.view();
  expect(image).toMatchObject({
    kind: "asset",
    path: "public/logo.png",
    mimeType: "image/png",
    byteLength: 4,
  });
  const url = image?.kind === "asset" ? image.url : undefined;
  expect(url).toMatch(/^blob:/u);
  expect(new Uint8Array(await (await fetch(url!)).arrayBuffer())).toEqual(png);
  expect(source.asked.read).toEqual([]);

  // Another asset reads no bytes; the image's URL is revoked when its view moves on.
  act(() => store.select("public/clip.ogg"));
  await settle();
  expect(store.view()).toEqual({
    kind: "asset",
    path: "public/clip.ogg",
    mimeType: "audio/ogg",
    byteLength: 2,
    contentId: expect.any(String),
    url: undefined,
  });
  expect(source.asked.asset).toEqual(["public/logo.png"]);
  await expect(fetch(url!)).rejects.toThrow();
});

test("a refresh reads a changed image again and clears a gone asset with a note", async () => {
  const png = { mimeType: "image/png", bytes: Uint8Array.of(1) };
  const { source, store } = await shown(SEED, { "public/a.png": png });
  act(() => store.select("public/a.png"));
  await settle();
  expect(source.asked.asset).toEqual(["public/a.png"]);

  // Every content id moves with the fake's version: the image reads again.
  source.set(SEED, { "public/a.png": { mimeType: "image/png", bytes: Uint8Array.of(2) } });
  await store.refresh();
  await settle();
  expect(source.asked.asset).toEqual(["public/a.png", "public/a.png"]);
  expect(store.view()).toMatchObject({ kind: "asset", byteLength: 1 });

  source.set(SEED);
  await store.refresh();
  await settle();
  expect(store.state.selected).toBeUndefined();
  expect(store.state.gone).toBe("public/a.png");
  expect(store.view()).toBeUndefined();
});

test("a restored file waits for the listing: an image reads as an asset, and a failed listing retries", async () => {
  const source = new FakeSource(SEED, {
    "public/logo.png": { mimeType: "image/png", bytes: new Uint8Array([1]) },
  });
  const list = source.list.bind(source);
  source.list = () => Promise.reject(new Error("offline"));
  const store = createRoot((done) => {
    dispose = done;
    return new FileStore(source, "public/logo.png");
  });
  store.watch(true);
  await settle();
  expect(store.view()).toMatchObject({ kind: "error", path: "public/logo.png" });
  source.list = list;
  store.retry();
  await settle();
  expect(store.view()).toMatchObject({ kind: "asset", path: "public/logo.png" });
  expect(source.asked.read).toEqual([]);
  expect(store.isOpen("public")).toBe(true);
});
