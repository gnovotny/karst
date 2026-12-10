// The Files tree model: pim-agent's FileTree tests (MIT, `src/panel/pim-agent-upstream/`), adapted,
// with the path-to-folder builder (R2, R10, R13) and the keyboard (R3).

import { expect, test } from "vitest";

import { type Folder, type FolderEntry, FileTree, type TreeRow } from "../src/panel/file-tree";

function folder(name: string, path = name): FolderEntry {
  return { name, path, kind: "folder" };
}

function file(path: string): FolderEntry {
  return { name: path.slice(path.lastIndexOf("/") + 1), path, kind: "file" };
}

function ready(path: string, entries: readonly FolderEntry[], truncated?: true): Folder {
  return { kind: "ready", value: { path, entries, truncated } };
}

function shape(row: TreeRow): readonly [string, number] {
  return [row.kind === "entry" ? row.entry.path : row.failed ? "failed" : "truncated", row.depth];
}

test("rows descend only into open folders that have a listing", () => {
  const folders: Record<string, Folder> = {
    "": ready("", [folder("src"), folder("lib"), file("top.ts")]),
    src: ready("src", [folder("a", "src/a"), file("src/b.ts")]),
    "src/a": ready("src/a", [file("src/a/one.ts")]),
    lib: { kind: "loading" },
  };
  const open = new Set(["src", "lib"]);

  const rows = FileTree.rows(folders, (path) => open.has(path));

  expect(rows.map(shape)).toEqual([
    ["src", 0],
    ["src/a", 1],
    ["src/b.ts", 1],
    ["lib", 0],
    ["top.ts", 0],
  ]);
});

test("rows close a truncated folder with a note and stand a failed one in for its entries", () => {
  const folders: Record<string, Folder> = {
    "": ready("", [folder("big"), folder("gone")], true),
    big: ready("big", [file("big/a.ts")], true),
    gone: { kind: "error", message: "gone is not a folder" },
  };

  const rows = FileTree.rows(folders, () => true);

  expect(rows.map(shape)).toEqual([
    ["big", 0],
    ["big/a.ts", 1],
    ["truncated", 1],
    ["gone", 0],
    ["failed", 1],
    ["truncated", 0],
  ]);
  expect(rows[4]).toMatchObject({
    folder: "gone",
    text: "gone is not a folder",
  });
});

test("hits lead each path with the folders above it", () => {
  expect(FileTree.hits(["src/a.ts", "top.ts"])).toEqual([
    {
      kind: "entry",
      entry: { name: "a.ts", path: "src/a.ts", kind: "file" },
      depth: 0,
      lead: "src/",
    },
    {
      kind: "entry",
      entry: { name: "top.ts", path: "top.ts", kind: "file" },
      depth: 0,
      lead: "",
    },
  ]);
});

test("ancestors lists every folder above a path", () => {
  expect(FileTree.ancestors("a/b/c.ts")).toEqual(["a", "a/b"]);
  expect(FileTree.ancestors("c.ts")).toEqual([]);
});

// The path-to-folder builder (R2, R10, R13).

const names = (folders: Record<string, Folder>, path: string): readonly string[] => {
  const listing = folders[path];
  return listing?.kind === "ready" ? listing.value.entries.map((entry) => entry.name) : [];
};

test("listings put folders before files, then order by name with localeCompare", () => {
  const folders = FileTree.listings(
    ["src/b.ts", "zeta.ts", "src/a.ts", "Alpha.ts", "lib/x.ts", "src/ui/c.tsx", "émile.ts"],
    false,
  );

  expect(names(folders, "")).toEqual(["lib", "src", "Alpha.ts", "émile.ts", "zeta.ts"]);
  expect(names(folders, "src")).toEqual(["ui", "a.ts", "b.ts"]);
  expect(folders["src/ui"]).toEqual(
    ready("src/ui", [{ name: "c.tsx", path: "src/ui/c.tsx", kind: "file" }]),
  );
  expect(Object.keys(folders).sort()).toEqual(["", "lib", "src", "src/ui"]);
});

test("listings keep one folder level per row: a single-child chain is not merged", () => {
  const folders = FileTree.listings(["a/b/c.ts", "a/b/d.ts"], false);

  expect(FileTree.rows(folders, () => false).map(shape)).toEqual([["a", 0]]);
  expect(FileTree.rows(folders, () => true).map(shape)).toEqual([
    ["a", 0],
    ["a/b", 1],
    ["a/b/c.ts", 2],
    ["a/b/d.ts", 2],
  ]);
});

test("a truncated listing ends the root with the note", () => {
  const folders = FileTree.listings(["src/a.ts", "top.ts"], true);

  const rows = FileTree.rows(folders, () => true);

  expect(rows.map(shape)).toEqual([
    ["src", 0],
    ["src/a.ts", 1],
    ["top.ts", 0],
    ["truncated", 0],
  ]);
  expect(rows.at(-1)).toMatchObject({ text: "Some files not shown", failed: false });
  expect(FileTree.listings(["top.ts"], false)[""]).toEqual(ready("", [file("top.ts")]));
});

// The keyboard (R3).

const TREE = FileTree.listings(["src/ui/a.tsx", "src/b.ts", "top.ts"], false);

function press(key: string, cursor: string | undefined, open: readonly string[] = []) {
  const opened = new Set(open);
  const isOpen = (path: string) => opened.has(path);
  return FileTree.key(FileTree.rows(TREE, isOpen), cursor, isOpen, key);
}

test("Down and Up move the cursor over the rows shown", () => {
  expect(press("ArrowDown", "src", ["src"])).toEqual({ kind: "cursor", path: "src/ui" });
  expect(press("ArrowDown", "src")).toEqual({ kind: "cursor", path: "top.ts" });
  expect(press("ArrowUp", "top.ts", ["src"])).toEqual({ kind: "cursor", path: "src/b.ts" });
  expect(press("ArrowUp", "src")).toBeNull();
  expect(press("ArrowDown", "top.ts")).toBeNull();
});

test("without the cursor on a shown row a key moves it to the first row", () => {
  expect(press("ArrowDown", undefined)).toEqual({ kind: "cursor", path: "src" });
  expect(press("ArrowUp", "src/b.ts")).toEqual({ kind: "cursor", path: "src" });
  expect(press("Enter", undefined)).toEqual({ kind: "cursor", path: "src" });
});

test("Home and End move to the first and last row", () => {
  expect(press("Home", "top.ts")).toEqual({ kind: "cursor", path: "src" });
  expect(press("End", "src", ["src", "src/ui"])).toEqual({ kind: "cursor", path: "top.ts" });
});

test("Right opens a closed folder, moves into an open one, and does nothing on a file", () => {
  expect(press("ArrowRight", "src")).toEqual({ kind: "toggle", path: "src" });
  expect(press("ArrowRight", "src", ["src"])).toEqual({ kind: "cursor", path: "src/ui" });
  expect(press("ArrowRight", "top.ts")).toBeNull();
});

test("Left closes an open folder, or moves to the parent", () => {
  expect(press("ArrowLeft", "src/ui", ["src", "src/ui"])).toEqual({
    kind: "toggle",
    path: "src/ui",
  });
  expect(press("ArrowLeft", "src/ui/a.tsx", ["src", "src/ui"])).toEqual({
    kind: "cursor",
    path: "src/ui",
  });
  expect(press("ArrowLeft", "src/ui", ["src"])).toEqual({ kind: "cursor", path: "src" });
  expect(press("ArrowLeft", "top.ts")).toBeNull();
});

test("Enter opens a file and toggles a folder", () => {
  expect(press("Enter", "src/b.ts", ["src"])).toEqual({ kind: "pick", path: "src/b.ts" });
  expect(press("Enter", "src")).toEqual({ kind: "toggle", path: "src" });
  expect(press("Enter", "src", ["src"])).toEqual({ kind: "toggle", path: "src" });
});

test("filter hits stand alone: Left has no parent row, and other keys are not tree keys", () => {
  const hits = FileTree.hits(["src/b.ts", "src/ui/a.tsx"]);
  const never = () => false;

  expect(FileTree.key(hits, "src/ui/a.tsx", never, "ArrowLeft")).toBeNull();
  expect(FileTree.key(hits, "src/b.ts", never, "ArrowDown")).toEqual({
    kind: "cursor",
    path: "src/ui/a.tsx",
  });
  expect(FileTree.key(hits, "src/b.ts", never, "Enter")).toEqual({
    kind: "pick",
    path: "src/b.ts",
  });
  expect(FileTree.key(hits, "src/b.ts", never, "a")).toBeNull();
  expect(FileTree.key(hits, "src/b.ts", never, "Tab")).toBeNull();
});

test("note rows are not cursor stops", () => {
  const folders = FileTree.listings(["a.ts"], true);
  const rows = FileTree.rows(folders, () => false);

  expect(FileTree.key(rows, "a.ts", () => false, "ArrowDown")).toBeNull();
  expect(FileTree.key(rows, undefined, () => false, "End")).toEqual({
    kind: "cursor",
    path: "a.ts",
  });
});
