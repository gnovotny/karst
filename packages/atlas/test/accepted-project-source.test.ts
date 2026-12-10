import { describe, expect, test, vi } from "vitest";

import {
  ACCEPTED_DEPENDENCY_FILE_LIMITS_V1,
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1,
  ProjectSourceError,
  admitCanonicalProjectSourceDelta,
  admitCompleteCanonicalProjectSource,
  applyCanonicalProjectSourceDelta,
  buildCanonicalProjectSource,
  carriedProjectSourcePathsV1,
  decodeCanonicalProjectSourceDelta,
  decodeProjectSourceManifest,
  decodeProjectSourceTreeBranch,
  encodeProjectSourceTreeBranch,
  decodeCompleteCanonicalProjectSource,
  encodeCompleteCanonicalProjectSource,
  encodeCanonicalProjectSourceDelta,
  encodeProjectSourceManifest,
  projectSourceLeafId,
  projectSourceManifestId,
  projectSourceRootId,
  enumerateProjectSource,
  lookupProjectSource,
  observeProjectSourceViewV1,
  proveProjectSourcePath,
  readProjectSourceBytes,
  decodeProjectSourceBlob,
  encodeProjectSourceBlob,
  projectSourceContentId,
  verifyProjectSourceClosure,
  type CanonicalProjectSourceDeltaV1,
  type CompleteCanonicalProjectSourceV1,
  type ProjectSourceFileRefV1,
  type ProjectSourceOperationV1,
  type ProjectSourceTreeV1,
} from "../src/accepted-project-source";

const encoder = new TextEncoder();

function bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function source(
  files: readonly { path: string; kind?: "module" | "stylesheet"; text: string }[],
): CompleteCanonicalProjectSourceV1 {
  return {
    revision: 1,
    files: files.map((file) => ({
      path: file.path,
      kind: file.kind ?? "module",
      bytes: bytes(file.text),
    })),
  };
}

function beforeOf(ref: ProjectSourceFileRefV1 | null): Omit<ProjectSourceFileRefV1, "path"> {
  if (ref === null) throw new Error("expected a source ref");
  const { path: _path, ...before } = ref;
  return before;
}

describe("accepted canonical project source", () => {
  test("owns bytes, freezes the admitted value, and refuses invalid paths/kinds", () => {
    const inputBytes = bytes("export const answer = 42;\n");
    const admitted = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: [{ path: "src/app.tsx", kind: "module", bytes: inputBytes }],
    });
    inputBytes[0] = 0;
    expect(admitted.files[0]!.bytes).toEqual(bytes("export const answer = 42;\n"));
    expect(Object.isFrozen(admitted)).toBe(true);
    expect(Object.isFrozen(admitted.files)).toBe(true);
    expect(() =>
      admitCompleteCanonicalProjectSource(source([{ path: "../app.tsx", text: "" }])),
    ).toThrow(/path/);
    expect(() =>
      admitCompleteCanonicalProjectSource(
        source([{ path: "styles.css", kind: "module", text: "" }]),
      ),
    ).toThrow(/kind/);
  });

  test("represents the empty tree and looks up/enumerates a one-file tree", async () => {
    const empty = await buildCanonicalProjectSource(source([]));
    expect(empty.manifest.root).toBeNull();
    expect(empty.manifest.fileCount).toBe(0);
    expect(empty.manifest.totalByteLength).toBe(0);
    expect(lookupProjectSource(empty, "src/app.tsx")).toBeNull();
    expect(enumerateProjectSource(empty)).toEqual([]);

    const one = await buildCanonicalProjectSource(
      source([{ path: "src/app.tsx", text: "export const App = 1;\n" }]),
    );
    expect(one.manifest.root).toMatch(/^smr1_b3:[0-9a-f]{32}$/);
    expect(lookupProjectSource(one, "src/app.tsx")).toMatchObject({
      path: "src/app.tsx",
      kind: "module",
      byteLength: bytes("export const App = 1;\n").byteLength,
    });
    expect(enumerateProjectSource(one).map((file) => file.path)).toEqual(["src/app.tsx"]);
  });

  test("admits a stylesheet-only project without inventing a module or default stylesheet", async () => {
    const stylesheetOnly = await buildCanonicalProjectSource(
      source([{ path: "styles/global.css", kind: "stylesheet", text: "" }]),
    );

    expect(stylesheetOnly.manifest.fileCount).toBe(1);
    expect(stylesheetOnly.manifest.totalByteLength).toBe(0);
    expect(enumerateProjectSource(stylesheetOnly)).toEqual([
      {
        path: "styles/global.css",
        kind: "stylesheet",
        contentId: expect.stringMatching(/^src1_b3:[0-9a-f]{32}$/),
        byteLength: 0,
      },
    ]);
    expect(readProjectSourceBytes(stylesheetOnly, "styles/global.css")).toEqual(new Uint8Array());
    expect(lookupProjectSource(stylesheetOnly, "src/main.tsx")).toBeNull();
  });

  test("gives equal source sets equal identities independent of insertion order", async () => {
    const files = [
      { path: "src/app.tsx", text: "export const App = 1;\n" },
      { path: "src/theme.css", kind: "stylesheet" as const, text: ".app { color: red; }\n" },
      { path: "src/lib.ts", text: "export const lib = 2;\n" },
    ];
    const forward = await buildCanonicalProjectSource(source(files));
    const reverse = await buildCanonicalProjectSource(source([...files].reverse()));
    expect(reverse.manifest).toEqual(forward.manifest);
    expect(reverse.nodes).toEqual(forward.nodes);
  });

  test("carries exactly the paths with equal content in both trees, in byte order", async () => {
    const previous = await buildCanonicalProjectSource(
      source([
        { path: "src/z.tsx", text: "z" },
        { path: "src/a.tsx", text: "a" },
        { path: "src/b.tsx", text: "b" },
        { path: "src/c.tsx", text: "c" },
        { path: "src/s.css", kind: "stylesheet", text: "s" },
      ]),
    );
    const next = await buildCanonicalProjectSource(
      source([
        { path: "src/z.tsx", text: "z" },
        { path: "src/a.tsx", text: "a" },
        { path: "src/b.tsx", text: "b2" },
        { path: "src/d.tsx", text: "c" },
        { path: "src/s.css", kind: "stylesheet", text: "s" },
      ]),
    );
    // A changed file, a move and a stylesheet are not carried; equal module bytes rebuilt
    // independently are.
    expect(carriedProjectSourcePathsV1(previous, next)).toEqual(["src/a.tsx", "src/z.tsx"]);
    expect(Object.isFrozen(carriedProjectSourcePathsV1(previous, next))).toBe(true);
  });

  test("binds BOM, newline spelling, comments, side-effect imports, declaration order, and empty bytes", async () => {
    const variants = [
      "",
      '\uFEFF// retained comment\r\nimport "./side-effect";\r\nexport const answer = 42;\r\n',
      '// retained comment\nimport "./side-effect";\nexport const answer = 42;\n',
      '// retained comment\nimport "./other-effect";\nexport const answer = 42;\n',
      "export const second = 2;\nexport const first = 1;\n",
      "export const first = 1;\nexport const second = 2;\n",
    ];
    const ids = await Promise.all(variants.map((text) => projectSourceContentId(bytes(text))));

    expect(new Set(ids).size).toBe(variants.length);
    const exact = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: variants[1]! },
        { path: "src/empty.ts", text: variants[0]! },
      ]),
    );
    expect(readProjectSourceBytes(exact, "src/app.tsx")).toEqual(bytes(variants[1]!));
    expect(readProjectSourceBytes(exact, "src/empty.ts")).toEqual(new Uint8Array());
    expect(lookupProjectSource(exact, "src/app.tsx")?.byteLength).toBe(
      bytes(variants[1]!).byteLength,
    );
  });

  test("round-trips the manifest codec and rejects mutation of an authenticated field", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: "export const App = 1;\n" },
        { path: "src/theme.css", kind: "stylesheet", text: ".app{}\n" },
      ]),
    );
    const encoded = encodeProjectSourceManifest(built.manifest);
    expect(decodeProjectSourceManifest(encoded)).toEqual({
      revision: built.manifest.revision,
      fileCount: built.manifest.fileCount,
      totalByteLength: built.manifest.totalByteLength,
      root: built.manifest.root,
    });
    const changed = { ...built.manifest, totalByteLength: built.manifest.totalByteLength + 1 };
    expect(encodeProjectSourceManifest(changed)).not.toEqual(encoded);
    expect(() => decodeProjectSourceManifest(new Uint8Array([...encoded, 0]))).toThrow(
      /trailing|canonical/i,
    );
  });

  test("applies create, replace, delete, and move deltas with exact before rows", async () => {
    const initial = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: "a\n" },
        { path: "src/old.ts", text: "old\n" },
      ]),
    );
    const delta: CanonicalProjectSourceDeltaV1 = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: initial.manifest.manifestId,
      mutations: [
        {
          path: "src/app.tsx",
          before: beforeOf(lookupProjectSource(initial, "src/app.tsx")),
          after: { kind: "module", bytes: bytes("b\n") },
        },
        { path: "src/new.ts", before: null, after: { kind: "module", bytes: bytes("new\n") } },
        {
          path: "src/old.ts",
          before: beforeOf(lookupProjectSource(initial, "src/old.ts")),
          after: null,
        },
      ],
    });
    const updated = await applyCanonicalProjectSourceDelta(initial, delta);
    expect(enumerateProjectSource(updated.tree).map((file) => file.path)).toEqual([
      "src/app.tsx",
      "src/new.ts",
    ]);
    expect(lookupProjectSource(updated.tree, "src/app.tsx")?.contentId).not.toBe(
      lookupProjectSource(initial, "src/app.tsx")?.contentId,
    );

    const moved = await applyCanonicalProjectSourceDelta(
      updated.tree,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: updated.tree.manifest.manifestId,
        mutations: [
          { path: "src/moved.ts", before: null, after: { kind: "module", bytes: bytes("new\n") } },
          {
            path: "src/new.ts",
            before: beforeOf(lookupProjectSource(updated.tree, "src/new.ts")),
            after: null,
          },
        ],
      }),
    );
    expect(lookupProjectSource(moved.tree, "src/new.ts")).toBeNull();
    expect(lookupProjectSource(moved.tree, "src/moved.ts")?.byteLength).toBe(4);
    expect(lookupProjectSource(moved.tree, "src/moved.ts")?.contentId).toBe(
      lookupProjectSource(updated.tree, "src/new.ts")?.contentId,
    );
  });

  test("accepts an exact empty resave, but refuses stale, mismatched, unsorted, and no-op deltas", async () => {
    const built = await buildCanonicalProjectSource(source([{ path: "src/app.tsx", text: "a\n" }]));
    const empty = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [],
    });
    const same = await applyCanonicalProjectSourceDelta(built, empty);
    expect(same.tree).toBe(built);
    expect(same.evidence.nodesWritten).toEqual([]);

    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: ("sm1_b3:" + "0".repeat(32)) as `sm1_b3:${string}`,
        mutations: [],
      }),
    ).not.toThrow();
    await expect(
      applyCanonicalProjectSourceDelta(built, {
        revision: 1,
        fromSourceManifestId: ("sm1_b3:" + "0".repeat(32)) as `sm1_b3:${string}`,
        mutations: [],
      }),
    ).rejects.toThrow(/stale/);

    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: null,
            after: { kind: "module", bytes: bytes("b\n") },
          },
        ],
      }),
    ).not.toThrow();
    await expect(
      applyCanonicalProjectSourceDelta(built, {
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: null,
            after: { kind: "module", bytes: bytes("b\n") },
          },
        ],
      }),
    ).rejects.toThrow(/before/);
    await expect(
      applyCanonicalProjectSourceDelta(built, {
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: beforeOf(lookupProjectSource(built, "src/app.tsx")),
            after: { kind: "module", bytes: bytes("a\n") },
          },
        ],
      }),
    ).rejects.toThrow(/canonical|same|no-op/i);
  });

  test("reports changed proof paths and reuses unchanged subtrees", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: "a\n" },
        { path: "src/other.ts", text: "other\n" },
        { path: "styles/theme.css", kind: "stylesheet", text: "body{}\n" },
      ]),
    );
    const unchanged = lookupProjectSource(built, "src/other.ts")!;
    const unchangedNode = built.nodes.find(
      (node) => node.nodeKind === "leaf" && node.path === unchanged.path,
    )!;
    const updated = await applyCanonicalProjectSourceDelta(
      built,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: beforeOf(lookupProjectSource(built, "src/app.tsx")),
            after: { kind: "module", bytes: bytes("changed\n") },
          },
        ],
      }),
    );
    expect(updated.evidence.sourceBlobsRead).toEqual([]);
    expect(updated.evidence.sourceBlobsHashed).toHaveLength(1);
    expect(updated.evidence.nodesRead.length).toBeGreaterThan(0);
    expect(updated.evidence.nodesWritten.length).toBeGreaterThan(0);
    expect(updated.evidence.nodesReused).toContain(unchangedNode.id);
    expect(updated.evidence.bytesRead).toBe(0);
    expect(updated.tree.manifest.manifestId).not.toBe(built.manifest.manifestId);
  });

  test("applies a delta to a tree from elsewhere as to the same tree built here, and verifies its proof path", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: "a\n" },
        { path: "src/other.ts", text: "other\n" },
        { path: "styles/theme.css", kind: "stylesheet", text: "body{}\n" },
      ]),
    );
    const delta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [
        {
          path: "src/app.tsx",
          before: beforeOf(lookupProjectSource(built, "src/app.tsx")),
          after: { kind: "module", bytes: bytes("changed\n") },
        },
      ],
    });
    // Fresh copies of every node: the same tree as it would arrive from storage.
    type Row = { readonly segment: string; readonly childId: string };
    const copied = (change: (children: readonly Row[]) => readonly Row[]) =>
      ({
        ...built,
        nodes: built.nodes.map((node) =>
          node.nodeKind === "branch" ? { ...node, children: change(node.children) } : { ...node },
        ),
      }) as ProjectSourceTreeV1;
    const local = await applyCanonicalProjectSourceDelta(built, delta);
    const foreign = await applyCanonicalProjectSourceDelta(
      copied((children) => children.map((child) => ({ ...child }))),
      delta,
    );
    expect(foreign.tree.manifest.manifestId).toBe(local.tree.manifest.manifestId);
    expect(foreign.evidence.nodeBytesRead).toBe(local.evidence.nodeBytesRead);
    expect(foreign.evidence.nodeBytesWritten).toBe(local.evidence.nodeBytesWritten);
    expect(local.evidence.nodeBytesRead).toBeGreaterThan(0);

    // A copied branch whose rows no longer hash to its id is refused on the proof path.
    const app = built.nodes.find(
      (node) => node.nodeKind === "leaf" && node.path === "src/app.tsx",
    )!;
    const tampered = copied((children) =>
      children.map((child) =>
        child.segment === "other.ts" ? { ...child, childId: app.id } : { ...child },
      ),
    );
    await expect(applyCanonicalProjectSourceDelta(tampered, delta)).rejects.toMatchObject({
      reason: "integrity",
    });
  });

  test("republishes ancestor nodes when A to B to A reuses history absent from the immediate predecessor", async () => {
    const initial = await buildCanonicalProjectSource(
      source([
        { path: "src/app.tsx", text: "a\n" },
        { path: "src/other.ts", text: "other\n" },
      ]),
    );
    const changed = await applyCanonicalProjectSourceDelta(
      initial,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: initial.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: beforeOf(lookupProjectSource(initial, "src/app.tsx")),
            after: { kind: "module", bytes: bytes("b\n") },
          },
        ],
      }),
    );
    const reverted = await applyCanonicalProjectSourceDelta(
      changed.tree,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: changed.tree.manifest.manifestId,
        mutations: [
          {
            path: "src/app.tsx",
            before: beforeOf(lookupProjectSource(changed.tree, "src/app.tsx")),
            after: { kind: "module", bytes: bytes("a\n") },
          },
        ],
      }),
    );

    expect(reverted.tree.manifest).toEqual(initial.manifest);
    expect(reverted.evidence.nodesWritten).toContain(initial.root);
    expect(reverted.changedNodes.map((node) => node.id)).toEqual(
      expect.arrayContaining([...reverted.evidence.nodesWritten]),
    );
    expect(reverted.changedNodes).toHaveLength(reverted.evidence.nodesWritten.length);
    expect(
      reverted.changedNodes.every((node) =>
        reverted.tree.nodes.some((retained) => retained.id === node.id),
      ),
    ).toBe(true);
    await expect(verifyProjectSourceClosure(reverted.tree)).resolves.toBe(true);
  });

  test("does not read unrelated source blob bytes during a warm update", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.ts", text: "old\n" },
        { path: "src/large-a.ts", text: "a".repeat(2_000) },
        { path: "src/large-b.ts", text: "b".repeat(2_000) },
      ]),
    );
    const before = beforeOf(lookupProjectSource(built, "src/app.ts"));
    const delta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [
        {
          path: "src/app.ts",
          before,
          after: { kind: "module", bytes: bytes("new\n") },
        },
      ],
    });
    const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype);
    const byteLengthDescriptor = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength");
    if (byteLengthDescriptor === undefined || typeof byteLengthDescriptor.get !== "function") {
      throw new Error("TypedArray.prototype.byteLength must be an accessor");
    }
    let unrelatedReads = 0;
    Object.defineProperty(typedArrayPrototype, "byteLength", {
      configurable: byteLengthDescriptor.configurable,
      enumerable: byteLengthDescriptor.enumerable,
      get(this: Uint8Array) {
        const length = byteLengthDescriptor.get!.call(this);
        if (length >= 1_000) unrelatedReads += 1;
        return length;
      },
    });
    try {
      await applyCanonicalProjectSourceDelta(built, delta);
    } finally {
      Object.defineProperty(typedArrayPrototype, "byteLength", byteLengthDescriptor);
    }
    expect(unrelatedReads).toBe(0);
  });

  test("does not enumerate the complete predecessor source during a one-file warm update", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.ts", text: "old\n" },
        { path: "src/large-a.ts", text: "a" },
        { path: "src/large-b.ts", text: "b" },
      ]),
    );
    const delta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [
        {
          path: "src/app.ts",
          before: beforeOf(lookupProjectSource(built, "src/app.ts")),
          after: { kind: "module", bytes: bytes("new\n") },
        },
      ],
    });
    const predecessorFiles = built.source.files;
    const iteratorDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
    if (iteratorDescriptor === undefined || typeof iteratorDescriptor.value !== "function") {
      throw new Error("Array.prototype iterator must be a data property");
    }
    const originalIterator = iteratorDescriptor.value as (
      this: readonly unknown[],
    ) => ArrayIterator<unknown>;
    let completeSourceEnumerations = 0;
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      ...iteratorDescriptor,
      value(this: readonly unknown[]) {
        if (this === predecessorFiles) completeSourceEnumerations += 1;
        return originalIterator.call(this);
      },
    });
    try {
      await applyCanonicalProjectSourceDelta(built, delta);
    } finally {
      Object.defineProperty(Array.prototype, Symbol.iterator, iteratorDescriptor);
    }
    expect(completeSourceEnumerations).toBe(0);
  });

  test("does not resolve unrelated sibling nodes during a warm update", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.ts", text: "old\n" },
        { path: "src/other.ts", text: "other\n" },
        { path: "styles/theme.css", kind: "stylesheet", text: "body{}\n" },
      ]),
    );
    const unrelatedNodeId = built.nodes.find(
      (node) => node.nodeKind === "leaf" && node.path === "src/other.ts",
    )!.id;
    const before = beforeOf(lookupProjectSource(built, "src/app.ts"));
    const delta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [
        {
          path: "src/app.ts",
          before,
          after: { kind: "module", bytes: bytes("new\n") },
        },
      ],
    });
    const mapGetDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, "get");
    if (mapGetDescriptor === undefined || typeof mapGetDescriptor.value !== "function") {
      throw new Error("Map.prototype.get must be a data property");
    }
    const originalGet = mapGetDescriptor.value as (
      this: Map<unknown, unknown>,
      key: unknown,
    ) => unknown;
    let unrelatedResolutions = 0;
    Object.defineProperty(Map.prototype, "get", {
      configurable: mapGetDescriptor.configurable,
      enumerable: mapGetDescriptor.enumerable,
      writable: mapGetDescriptor.writable,
      value(this: Map<unknown, unknown>, key: unknown) {
        if (key === unrelatedNodeId) unrelatedResolutions += 1;
        return originalGet.call(this, key);
      },
    });
    try {
      await applyCanonicalProjectSourceDelta(built, delta);
    } finally {
      Object.defineProperty(Map.prototype, "get", mapGetDescriptor);
    }
    expect(unrelatedResolutions).toBe(0);
  });

  test("creates from empty, deletes to empty, and preserves valid file-directory transitions", async () => {
    const empty = await buildCanonicalProjectSource(source([]));
    const created = await applyCanonicalProjectSourceDelta(
      empty,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: empty.manifest.manifestId,
        mutations: [
          { path: "src/nested.ts", before: null, after: { kind: "module", bytes: bytes("n\n") } },
        ],
      }),
    );
    expect(created.tree.manifest.fileCount).toBe(1);
    const deleted = await applyCanonicalProjectSourceDelta(
      created.tree,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: created.tree.manifest.manifestId,
        mutations: [
          {
            path: "src/nested.ts",
            before: beforeOf(lookupProjectSource(created.tree, "src/nested.ts")),
            after: null,
          },
        ],
      }),
    );
    expect(deleted.tree.manifest.root).toBeNull();

    const file = await buildCanonicalProjectSource(
      source([{ path: "src/item.ts", text: "item\n" }]),
    );
    const directory = await applyCanonicalProjectSourceDelta(
      file,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: file.manifest.manifestId,
        mutations: [
          {
            path: "src/item.ts",
            before: beforeOf(lookupProjectSource(file, "src/item.ts")),
            after: null,
          },
          {
            path: "src/item.ts/child.ts",
            before: null,
            after: { kind: "module", bytes: bytes("child\n") },
          },
        ],
      }),
    );
    expect(lookupProjectSource(directory.tree, "src/item.ts")).toBeNull();
    expect(lookupProjectSource(directory.tree, "src/item.ts/child.ts")).not.toBeNull();
    await expect(
      applyCanonicalProjectSourceDelta(
        directory.tree,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: directory.tree.manifest.manifestId,
          mutations: [
            {
              path: "src/item.ts",
              before: null,
              after: { kind: "module", bytes: bytes("replacement\n") },
            },
          ],
        }),
      ),
    ).rejects.toThrow(/prefix/);
    const fileAgain = await applyCanonicalProjectSourceDelta(
      directory.tree,
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: directory.tree.manifest.manifestId,
        mutations: [
          { path: "src/item.ts", before: null, after: { kind: "module", bytes: bytes("again\n") } },
          {
            path: "src/item.ts/child.ts",
            before: beforeOf(lookupProjectSource(directory.tree, "src/item.ts/child.ts")),
            after: null,
          },
        ],
      }),
    );
    expect(lookupProjectSource(fileAgain.tree, "src/item.ts")?.byteLength).toBe(6);
    expect(enumerateProjectSource(fileAgain.tree).map((row) => row.path)).toEqual(["src/item.ts"]);
  });

  test("enforces exact file, path, blob, and aggregate-byte limits", async () => {
    const limit = ACCEPTED_PROJECT_SOURCE_LIMITS_V1;
    const exactFiles = Array.from({ length: limit.maxFiles }, (_, index) => ({
      path: `src/f${index}.ts`,
      text: "",
    }));
    await expect(buildCanonicalProjectSource(source(exactFiles))).resolves.toBeDefined();
    await expect(
      buildCanonicalProjectSource(source([...exactFiles, { path: "src/over.ts", text: "" }])),
    ).rejects.toThrow(/files|limit/i);

    const exactPath = `${"a".repeat(limit.maxPathUtf8Bytes - ".ts".length)}.ts`;
    expect(() =>
      admitCompleteCanonicalProjectSource(source([{ path: exactPath, text: "" }])),
    ).not.toThrow();
    const longSegment = "a".repeat(limit.maxPathUtf8Bytes);
    expect(() =>
      admitCompleteCanonicalProjectSource(source([{ path: `${longSegment}.ts`, text: "" }])),
    ).toThrow(/path|limit/i);
    const exactBytes = new Uint8Array(limit.maxSourceBlobBytes);
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [{ path: "src/exact.ts", kind: "module", bytes: exactBytes }],
      }),
    ).not.toThrow();
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [
          {
            path: "src/app.tsx",
            kind: "module",
            bytes: new Uint8Array(limit.maxSourceBlobBytes + 1),
          },
        ],
      }),
    ).toThrow(/blob|bytes|limit/i);
    await expect(
      buildCanonicalProjectSource(
        source([
          { path: "src/app.tsx", text: "a".repeat(limit.maxAggregateSourceBytes) },
          { path: "src/other.ts", text: "b" },
        ]),
      ),
    ).rejects.toThrow(/aggregate|bytes|limit/i);
  });

  test("delta encoding is canonical and owns after bytes", () => {
    const inputBytes = bytes("new\n");
    const ownedDelta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: "sm1_b3:" + "1".repeat(32),
      mutations: [
        {
          path: "src/new.ts",
          before: null,
          after: { kind: "module", bytes: inputBytes },
        },
      ],
    });
    inputBytes[0] = 0;
    expect(ownedDelta.mutations[0]!.after!.bytes).toEqual(bytes("new\n"));
    const encoded = encodeCanonicalProjectSourceDelta(ownedDelta);
    expect(encoded.byteLength).toBeGreaterThan(0);
  });

  test("round-trips a delta and refuses omitted, extra, duplicate, wrong-before, and wrong-root variants", async () => {
    const built = await buildCanonicalProjectSource(
      source([{ path: "src/app.ts", text: "old\n" }]),
    );
    const before = beforeOf(lookupProjectSource(built, "src/app.ts"));
    const replacement = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: built.manifest.manifestId,
      mutations: [
        {
          path: "src/app.ts",
          before,
          after: { kind: "module", bytes: bytes("new\n") },
        },
      ],
    });
    expect(
      decodeCanonicalProjectSourceDelta(encodeCanonicalProjectSourceDelta(replacement)),
    ).toEqual(replacement);

    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [{ path: "src/app.ts", before }],
      } as never),
    ).toThrow(/after|missing/i);
    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          {
            path: "src/app.ts",
            before,
            after: { kind: "module", bytes: bytes("new\n") },
            extra: true,
          },
        ],
      } as never),
    ).toThrow(/unknown field|extra/i);
    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: [
          { path: "src/new.ts", before: null, after: { kind: "module", bytes: bytes("new\n") } },
          { path: "src/new.ts", before: null, after: { kind: "module", bytes: bytes("new\n") } },
        ],
      }),
    ).toThrow(/duplicate|canonical|sorted/i);

    await expect(
      applyCanonicalProjectSourceDelta(
        built,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: built.manifest.manifestId,
          mutations: [
            {
              path: "src/app.ts",
              before: { ...before, contentId: `src1_b3:${"f".repeat(32)}` },
              after: { kind: "module", bytes: bytes("new\n") },
            },
          ],
        }),
      ),
    ).rejects.toThrow(/before/i);
    await expect(
      applyCanonicalProjectSourceDelta(
        built,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: built.manifest.manifestId,
          mutations: [{ path: "src/missing.ts", before: null, after: null }],
        }),
      ),
    ).rejects.toThrow(/before|absent/i);

    const wrongRoot = {
      ...built,
      root: `smr1_b3:${"0".repeat(32)}`,
    } as typeof built;
    await expect(applyCanonicalProjectSourceDelta(wrongRoot, replacement)).rejects.toThrow(
      /root|integrity|manifest/i,
    );
  });

  test("encodes and decodes the strict source-blob preimage and binds its id to bytes", async () => {
    const original = bytes("// BOM and newline remain exact\n");
    const encoded = encodeProjectSourceBlob(original);
    expect(decodeProjectSourceBlob(encoded)).toEqual(original);
    expect(await projectSourceContentId(original)).not.toBe(
      await projectSourceContentId(bytes("// BOM and newline remain exact")),
    );
    expect(() => decodeProjectSourceBlob(new Uint8Array([...encoded, 0]))).toThrow(
      /trailing|canonical/i,
    );
  });

  test("round-trips the complete source codec and refuses trailing bytes", () => {
    const complete = source([
      { path: "src/app.tsx", text: "export const App = 1;\n" },
      { path: "styles/global.css", kind: "stylesheet", text: ".app{}\n" },
    ]);
    const encoded = encodeCompleteCanonicalProjectSource(complete);
    expect(decodeCompleteCanonicalProjectSource(encoded)).toEqual(
      admitCompleteCanonicalProjectSource(complete),
    );
    expect(() => decodeCompleteCanonicalProjectSource(new Uint8Array([...encoded, 0]))).toThrow(
      /trailing|canonical/i,
    );
    // The revision (1) after the domain string, spelled in two bytes: one value, one encoding.
    const revisionAt = 1 + encoded[0]!;
    expect(encoded[revisionAt]).toBe(1);
    const overlong = new Uint8Array([
      ...encoded.subarray(0, revisionAt),
      0x81,
      0x00,
      ...encoded.subarray(revisionAt + 1),
    ]);
    expect(() => decodeCompleteCanonicalProjectSource(overlong)).toThrow(/overlong uvarint/);
  });

  test("refuses a malformed closure with a coded source error", async () => {
    const built = await buildCanonicalProjectSource(
      source([{ path: "src/app.tsx", text: "export const App = 1;\n" }]),
    );
    const malformed = { ...built, nodes: undefined as never };
    await expect(verifyProjectSourceClosure(malformed)).rejects.toBeInstanceOf(ProjectSourceError);
  });

  test("binds tree child totals and source leaves, then refuses mutated closure members", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.ts", text: "app\n" },
        { path: "src/other.ts", text: "other\n" },
        { path: "styles/global.css", kind: "stylesheet", text: "body{}\n" },
      ]),
    );
    const root = built.nodes.find(
      (node): node is Extract<typeof node, { nodeKind: "branch" }> =>
        node.nodeKind === "branch" && node.isRoot,
    );
    if (root === undefined) throw new Error("expected a source root");
    expect(await projectSourceRootId(root.children)).toBe(root.id);

    const childMutations = [
      root.children.map((child, index) => (index === 0 ? { ...child, segment: "renamed" } : child)),
      root.children.map((child, index) =>
        index === 0 ? { ...child, subtreeFileCount: child.subtreeFileCount + 1 } : child,
      ),
      root.children.map((child, index) =>
        index === 0 ? { ...child, subtreeByteLength: child.subtreeByteLength + 1 } : child,
      ),
    ];
    for (const children of childMutations) {
      expect(await projectSourceRootId(children)).not.toBe(root.id);
    }

    const leaf = built.nodes.find((node) => node.nodeKind === "leaf");
    if (leaf === undefined) throw new Error("expected a source leaf");
    expect(await projectSourceLeafId(leaf)).toBe(leaf.id);
    expect(await projectSourceLeafId({ ...leaf, path: "src/renamed.ts" })).not.toBe(leaf.id);
    expect(
      await projectSourceManifestId({
        ...built.manifest,
        fileCount: built.manifest.fileCount + 1,
      }),
    ).not.toBe(built.manifest.manifestId);
    expect(
      await projectSourceManifestId({
        ...built.manifest,
        totalByteLength: built.manifest.totalByteLength + 1,
      }),
    ).not.toBe(built.manifest.manifestId);

    const mutatedNodes = built.nodes.map((node) =>
      node.id === root.id ? { ...node, byteLength: node.byteLength + 1 } : node,
    );
    await expect(
      verifyProjectSourceClosure({ ...built, nodes: mutatedNodes }),
    ).rejects.toMatchObject({
      reason: "integrity",
    });
    const mutatedSource = built.source.files.map((file, index) =>
      index === 0 ? { ...file, bytes: Uint8Array.from([...file.bytes, 0]) } : file,
    );
    await expect(
      verifyProjectSourceClosure({
        ...built,
        source: { ...built.source, files: mutatedSource },
      }),
    ).rejects.toMatchObject({ reason: "integrity" });
  });

  test("observes every opening source hash even when equal bytes share an identity", async () => {
    const operations: ProjectSourceOperationV1[] = [];
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/a.ts", text: "same\n" },
        { path: "src/b.ts", text: "same\n" },
      ]),
      (operation) => operations.push(operation),
    );

    expect(lookupProjectSource(built, "src/a.ts")?.contentId).toBe(
      lookupProjectSource(built, "src/b.ts")?.contentId,
    );
    expect(operations.filter((operation) => operation.kind === "source-blob-hash")).toEqual([
      { kind: "source-blob-hash", byteLength: 5 },
      { kind: "source-blob-hash", byteLength: 5 },
    ]);
  });

  test("observes repeated proof-path reads and hashes separately from identity evidence", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/a.ts", text: "old a\n" },
        { path: "src/b.ts", text: "old b\n" },
        { path: "unrelated/stable.ts", text: "stable\n" },
      ]),
    );
    const operations: ProjectSourceOperationV1[] = [];
    const updated = await applyCanonicalProjectSourceDelta(
      built,
      {
        revision: 1,
        fromSourceManifestId: built.manifest.manifestId,
        mutations: ["src/a.ts", "src/b.ts"].map((path) => ({
          path,
          before: beforeOf(lookupProjectSource(built, path)),
          after: { kind: "module", bytes: bytes("same\n") },
        })),
      },
      (operation) => operations.push(operation),
    );

    expect(updated.evidence.sourceBlobsHashed).toHaveLength(1);
    expect(operations.filter((operation) => operation.kind === "source-blob-hash")).toHaveLength(2);
    const reads = operations.filter((operation) => operation.kind === "source-manifest-node-read");
    expect(reads).toHaveLength(31);
    expect(reads.filter((operation) => operation.nodeId === built.root)).toHaveLength(6);
    expect(reads.length).toBeGreaterThan(new Set(reads.map((operation) => operation.nodeId)).size);
    const unrelatedLeafId = proveProjectSourcePath(built, "unrelated/stable.ts").nodeIds.at(-1);
    expect(reads.some((operation) => operation.nodeId === unrelatedLeafId)).toBe(false);
    expect(operations.some((operation) => operation.kind === "source-blob-read")).toBe(false);
    await expect(verifyProjectSourceClosure(updated.tree)).resolves.toBe(true);
  });

  test("retains observed work when a later before row refuses the delta", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/a.ts", text: "old a\n" },
        { path: "src/z.ts", text: "old z\n" },
      ]),
    );
    const operations: ProjectSourceOperationV1[] = [];
    await expect(
      applyCanonicalProjectSourceDelta(
        built,
        {
          revision: 1,
          fromSourceManifestId: built.manifest.manifestId,
          mutations: [
            {
              path: "src/a.ts",
              before: beforeOf(lookupProjectSource(built, "src/a.ts")),
              after: { kind: "module", bytes: bytes("new\n") },
            },
            {
              path: "src/z.ts",
              before: null,
              after: { kind: "module", bytes: bytes("not hashed\n") },
            },
          ],
        },
        (operation) => operations.push(operation),
      ),
    ).rejects.toMatchObject({ reason: "before-mismatch" });

    expect(operations.filter((operation) => operation.kind === "source-blob-hash")).toEqual([
      { kind: "source-blob-hash", byteLength: 4 },
    ]);
    expect(
      operations.filter(
        (operation) =>
          operation.kind === "source-manifest-node-read" && operation.nodeId === built.root,
      ),
    ).toHaveLength(2);
    expect(readProjectSourceBytes(built, "src/a.ts")).toEqual(bytes("old a\n"));
  });

  test("records the hash that discovers an unchanged leaf before refusing it", async () => {
    const built = await buildCanonicalProjectSource(source([{ path: "app.ts", text: "same\n" }]));
    const operations: ProjectSourceOperationV1[] = [];
    await expect(
      applyCanonicalProjectSourceDelta(
        built,
        {
          revision: 1,
          fromSourceManifestId: built.manifest.manifestId,
          mutations: [
            {
              path: "app.ts",
              before: beforeOf(lookupProjectSource(built, "app.ts")),
              after: { kind: "module", bytes: bytes("same\n") },
            },
          ],
        },
        (operation) => operations.push(operation),
      ),
    ).rejects.toMatchObject({ reason: "noncanonical" });

    expect(operations.filter((operation) => operation.kind === "source-blob-hash")).toEqual([
      { kind: "source-blob-hash", byteLength: 5 },
    ]);
    expect(
      operations.filter((operation) => operation.kind === "source-manifest-node-read"),
    ).toHaveLength(2);
  });

  test("observes repeated explicit source-byte reads without counting an absent blob", async () => {
    const built = await buildCanonicalProjectSource(source([{ path: "app.ts", text: "exact\n" }]));
    const operations: ProjectSourceOperationV1[] = [];
    const observe = (operation: ProjectSourceOperationV1) => {
      operations.push(operation);
    };
    expect(readProjectSourceBytes(built, "app.ts", observe)).toEqual(bytes("exact\n"));
    expect(readProjectSourceBytes(built, "app.ts", observe)).toEqual(bytes("exact\n"));
    expect(readProjectSourceBytes(built, "absent.ts", observe)).toBeNull();
    expect(operations.filter((operation) => operation.kind === "source-blob-read")).toEqual(
      Array.from({ length: 2 }, () => ({
        kind: "source-blob-read",
        contentId: lookupProjectSource(built, "app.ts")!.contentId,
        byteLength: 6,
      })),
    );
    expect(operations.filter((operation) => operation.kind === "source-view-row-read")).toEqual([
      { kind: "source-view-row-read", path: "app.ts" },
      { kind: "source-view-row-read", path: "app.ts" },
      { kind: "source-view-row-read", path: "absent.ts" },
    ]);
  });

  test("observes a missing child lookup before the source integrity refusal", async () => {
    const built = await buildCanonicalProjectSource(source([{ path: "app.ts", text: "exact\n" }]));
    const missingId = `sml1_b3:${"0".repeat(32)}` as const;
    const malformed = {
      ...built,
      nodes: built.nodes.map((node) =>
        node.nodeKind === "branch" && node.isRoot
          ? { ...node, children: node.children.map((child) => ({ ...child, childId: missingId })) }
          : node,
      ),
    };
    const operations: ProjectSourceOperationV1[] = [];
    expect(() =>
      lookupProjectSource(malformed, "app.ts", (operation) => operations.push(operation)),
    ).toThrow(/tree child .* is missing/);
    expect(operations.at(-1)).toEqual({ kind: "source-manifest-node-read", nodeId: missingId });
  });

  test("does not force the lazy predecessor node closure across successive deltas", async () => {
    const built = await buildCanonicalProjectSource(
      source([
        { path: "src/app.ts", text: "a\n" },
        { path: "src/unrelated.ts", text: "unrelated\n" },
      ]),
    );
    const replace = async (tree: typeof built, text: string) =>
      applyCanonicalProjectSourceDelta(tree, {
        revision: 1,
        fromSourceManifestId: tree.manifest.manifestId,
        mutations: [
          {
            path: "src/app.ts",
            before: beforeOf(lookupProjectSource(tree, "src/app.ts")),
            after: { kind: "module", bytes: bytes(text) },
          },
        ],
      });
    const first = await replace(built, "b\n");
    expect(Object.getOwnPropertyDescriptor(first.tree, "nodes")?.get).toBeTypeOf("function");
    const openingNodes = built.nodes;
    const filterDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, "filter")!;
    const originalFilter = Array.prototype.filter;
    // Evaluating the first successor's lazy nodes getter reaches this predecessor
    // array. Trap that work without evaluating or replacing the frozen getter.
    Object.defineProperty(Array.prototype, "filter", {
      ...filterDescriptor,
      value(this: unknown[], ...args: Parameters<typeof originalFilter>) {
        if (this === openingNodes) throw new Error("complete predecessor node closure was read");
        return Reflect.apply(originalFilter, this, args);
      },
    });
    let finalTree: typeof built;
    try {
      const second = await replace(first.tree, "c\n");
      finalTree = (await replace(second.tree, "a\n")).tree;
    } finally {
      Object.defineProperty(Array.prototype, "filter", filterDescriptor);
    }
    expect(finalTree.manifest).toEqual(built.manifest);
    await expect(verifyProjectSourceClosure(finalTree)).resolves.toBe(true);
  });
});

describe("accepted dependency files", () => {
  const dependency = (path: string, content: string | Uint8Array) => ({
    path,
    kind: "dependency" as const,
    bytes: typeof content === "string" ? bytes(content) : content,
  });
  // Exact bytes: a BOM, CRLF line ends and a missing final newline are kept.
  const manifestBytes = '\uFEFF{\r\n  "name": "app"\r\n}';
  const withDependencies = (): CompleteCanonicalProjectSourceV1 => ({
    ...source([{ path: "src/app.tsx", text: "export const App = 1;\n" }]),
    dependencies: [
      dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\n"),
      dependency("package.json", manifestBytes),
      dependency(".karst/vendor/lock.json", "{}\n"),
      dependency(".karst/vendor/deno.land/std/path.ts", "export const sep = '/';\n"),
    ],
  });

  test("keeps exact dependency bytes in the source manifest and out of the authored view", async () => {
    const authoredOnly = source([{ path: "src/app.tsx", text: "export const App = 1;\n" }]);
    const tree = await buildCanonicalProjectSource(withDependencies());
    expect(tree.source.files.map((file) => file.path)).toEqual(["src/app.tsx"]);
    expect(tree.source.dependencies!.map((file) => [file.path, file.kind])).toEqual([
      [".karst/vendor/deno.land/std/path.ts", "dependency"],
      [".karst/vendor/lock.json", "dependency"],
      ["package.json", "dependency"],
      ["pnpm-lock.yaml", "dependency"],
    ]);
    expect(tree.source.dependencies![2]!.bytes).toEqual(bytes(manifestBytes));
    expect(tree.manifest.fileCount).toBe(5);
    expect(tree.manifest.manifestId).not.toBe(
      (await buildCanonicalProjectSource(authoredOnly)).manifest.manifestId,
    );
    expect(lookupProjectSource(tree, "package.json")?.kind).toBe("dependency");
    expect(readProjectSourceBytes(tree, "package.json")).toEqual(bytes(manifestBytes));
    expect(enumerateProjectSource(tree).map((file) => file.path)).toEqual(["src/app.tsx"]);
    await expect(verifyProjectSourceClosure(tree)).resolves.toBe(true);
    // A tree from elsewhere admits the same two populations.
    const copied = {
      revision: 1 as const,
      source: tree.source,
      manifest: tree.manifest,
      root: tree.root,
      nodes: tree.nodes,
    };
    expect(lookupProjectSource(copied, "pnpm-lock.yaml")?.kind).toBe("dependency");

    const encoded = encodeCompleteCanonicalProjectSource(withDependencies());
    expect(decodeCompleteCanonicalProjectSource(encoded)).toEqual(
      admitCompleteCanonicalProjectSource(withDependencies()),
    );
    // A source without dependency files keeps its encoding; an empty dependency section is not canonical.
    const plain = encodeCompleteCanonicalProjectSource(authoredOnly);
    expect(encodeCompleteCanonicalProjectSource({ ...authoredOnly, dependencies: [] })).toEqual(
      plain,
    );
    expect(() => decodeCompleteCanonicalProjectSource(new Uint8Array([...plain, 0]))).toThrow(
      /canonical/,
    );
  });

  test("refuses dependency kinds outside dependency paths and authored kinds inside them", () => {
    const refusal = (value: unknown) => {
      try {
        admitCompleteCanonicalProjectSource(value);
      } catch (error) {
        return error instanceof ProjectSourceError ? error.reason : "other";
      }
      return "admitted";
    };
    const authored = source([]);
    expect(refusal({ ...authored, dependencies: [dependency("src/app.ts", "")] })).toBe(
      "invalid-kind",
    );
    expect(refusal({ ...authored, dependencies: [dependency("lib/package.json", "")] })).toBe(
      "invalid-kind",
    );
    expect(refusal({ ...authored, dependencies: [dependency(".karst/state.json", "")] })).toBe(
      "invalid-kind",
    );
    expect(refusal({ revision: 1, files: [dependency("package.json", "{}")] })).toBe(
      "invalid-kind",
    );
    expect(refusal(source([{ path: ".karst/vendor/x.ts", text: "" }]))).toBe("invalid-kind");
    expect(refusal(source([{ path: ".karst/x.css", kind: "stylesheet", text: "" }]))).toBe(
      "invalid-kind",
    );
    expect(
      refusal({ ...authored, dependencies: [dependency("package.json", Uint8Array.of(0xff))] }),
    ).toBe("invalid-utf8");
    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: "sm1_b3:" + "1".repeat(32),
        mutations: [
          {
            path: ".karst/vendor/x.js",
            before: null,
            after: { kind: "module", bytes: bytes("") },
          },
        ],
      }),
    ).toThrow(/kind/);
    expect(() =>
      admitCanonicalProjectSourceDelta({
        revision: 1,
        fromSourceManifestId: "sm1_b3:" + "1".repeat(32),
        mutations: [
          { path: "src/x.ts", before: null, after: { kind: "dependency", bytes: bytes("") } },
        ],
      }),
    ).toThrow(/kind/);
  });

  test("applies a dependency delta without touching the authored view and round-trips its codec", async () => {
    const tree = await buildCanonicalProjectSource(withDependencies());
    const lock = lookupProjectSource(tree, "pnpm-lock.yaml");
    const delta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: tree.manifest.manifestId,
      mutations: [
        {
          path: ".karst/vendor/deno.land/std/path.ts",
          before: beforeOf(lookupProjectSource(tree, ".karst/vendor/deno.land/std/path.ts")),
          after: null,
        },
        {
          path: "pnpm-lock.yaml",
          before: beforeOf(lock),
          after: { kind: "dependency", bytes: bytes("lockfileVersion: '9.0'\r\n") },
        },
      ],
    });
    expect(decodeCanonicalProjectSourceDelta(encodeCanonicalProjectSourceDelta(delta))).toEqual(
      delta,
    );
    const updated = await applyCanonicalProjectSourceDelta(tree, delta);
    expect(updated.tree.source.files.map((file) => [file.path, file.bytes])).toEqual(
      tree.source.files.map((file) => [file.path, file.bytes]),
    );
    expect(updated.tree.source.dependencies!.map((file) => file.path)).toEqual([
      ".karst/vendor/lock.json",
      "package.json",
      "pnpm-lock.yaml",
    ]);
    expect(updated.changedSourceFiles.map((file) => [file.path, file.kind])).toEqual([
      ["pnpm-lock.yaml", "dependency"],
    ]);
    const expected = await buildCanonicalProjectSource({
      ...source([{ path: "src/app.tsx", text: "export const App = 1;\n" }]),
      dependencies: [
        dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\r\n"),
        dependency("package.json", manifestBytes),
        dependency(".karst/vendor/lock.json", "{}\n"),
      ],
    });
    expect(updated.manifest).toEqual(expected.manifest);
  });

  test("enforces dependency limits beside the authored source limits", async () => {
    const limit = ACCEPTED_DEPENDENCY_FILE_LIMITS_V1;
    const fullAuthored = source(
      Array.from({ length: ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles }, (_, index) => ({
        path: `src/f${index}.ts`,
        text: "",
      })),
    );
    // Dependency files do not count against the authored file limit.
    await expect(
      buildCanonicalProjectSource({
        ...fullAuthored,
        dependencies: [dependency("package.json", "{}")],
      }),
    ).resolves.toBeDefined();
    const vendored = (count: number) =>
      Array.from({ length: count }, (_, index) => dependency(`.karst/vendor/m${index}.js`, ""));
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [],
        dependencies: vendored(limit.maxFiles),
      }),
    ).not.toThrow();
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [],
        dependencies: vendored(limit.maxFiles + 1),
      }),
    ).toThrow(/dependency file count/);

    const overSource = new Uint8Array(ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxSourceBlobBytes + 1);
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [],
        dependencies: [dependency("package-lock.json", overSource)],
      }),
    ).not.toThrow();
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [{ path: "src/a.ts", kind: "module", bytes: overSource }],
      }),
    ).toThrow(/exceeds/);
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [],
        dependencies: [dependency("package-lock.json", new Uint8Array(limit.maxFileBytes + 1))],
      }),
    ).toThrow(/exceeds/);

    // The aggregate binds the complete input and every successor.
    const third = new Uint8Array(Math.floor(limit.maxAggregateBytes / 3) + 1);
    expect(() =>
      admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [],
        dependencies: [
          dependency("package.json", third),
          dependency("package-lock.json", third),
          dependency(".karst/vendor/a.js", third),
        ],
      }),
    ).toThrow(/aggregate/);
    const tree = await buildCanonicalProjectSource({
      revision: 1,
      files: [],
      dependencies: [dependency("package.json", third), dependency("package-lock.json", third)],
    });
    await expect(
      applyCanonicalProjectSourceDelta(
        tree,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: tree.manifest.manifestId,
          mutations: [
            {
              path: ".karst/vendor/a.js",
              before: null,
              after: { kind: "dependency", bytes: third },
            },
          ],
        }),
      ),
    ).rejects.toThrow(/dependency aggregate/);
  });
});

describe("persistent canonical source views", () => {
  async function change(
    tree: ProjectSourceTreeV1,
    path: string,
    text: string | null,
    observe?: (operation: ProjectSourceOperationV1) => void,
  ) {
    const before = lookupProjectSource(tree, path);
    return applyCanonicalProjectSourceDelta(
      tree,
      {
        revision: 1,
        fromSourceManifestId: tree.manifest.manifestId,
        mutations: [
          {
            path,
            before: before === null ? null : beforeOf(before),
            after: text === null ? null : { kind: "module", bytes: bytes(text) },
          },
        ],
      },
      observe,
    );
  }

  test("observes direct backing reads through retained layers and stops at a tombstone", async () => {
    const initial = await buildCanonicalProjectSource(
      source([
        { path: "a.ts", text: "a" },
        { path: "b.ts", text: "b" },
        { path: "c.ts", text: "c" },
      ]),
    );
    const deleted = await change(initial, "a.ts", null);
    const updated = await change(deleted.tree, "b.ts", "changed");
    const operations: ProjectSourceOperationV1[] = [];
    const actualRows: string[] = [];
    const getDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, "get")!;
    const originalGet = Map.prototype.get;
    Object.defineProperty(Map.prototype, "get", {
      ...getDescriptor,
      value(this: Map<unknown, unknown>, key: unknown) {
        if (key === "a.ts" || key === "c.ts") actualRows.push(key);
        return originalGet.call(this, key);
      },
    });
    try {
      const observe = (operation: ProjectSourceOperationV1) => {
        operations.push(operation);
      };
      expect(readProjectSourceBytes(updated.tree, "a.ts", observe)).toBeNull();
      expect(readProjectSourceBytes(updated.tree, "c.ts", observe)).toEqual(bytes("c"));
    } finally {
      Object.defineProperty(Map.prototype, "get", getDescriptor);
    }
    expect(actualRows).toEqual(["a.ts", "a.ts", "c.ts", "c.ts", "c.ts"]);
    expect(
      operations
        .filter((operation) => operation.kind === "source-view-row-read")
        .map((operation) => operation.path),
    ).toEqual(actualRows);
    expect(operations.filter((operation) => operation.kind === "source-blob-read")).toEqual([
      {
        kind: "source-blob-read",
        contentId: lookupProjectSource(initial, "c.ts")!.contentId,
        byteLength: 1,
      },
    ]);
    expect(readProjectSourceBytes(initial, "a.ts")).toEqual(bytes("a"));
  });

  test("a long lineage of successors answers like a tree built from its source", async () => {
    let tree = await buildCanonicalProjectSource(
      source([
        { path: "src/a.ts", text: "a" },
        { path: "src/b.ts", text: "b" },
        { path: "src/deep/c.ts", text: "c" },
      ]),
    );
    const expected = new Map([
      ["src/a.ts", "a"],
      ["src/b.ts", "b"],
      ["src/deep/c.ts", "c"],
    ]);
    const firstBlob = lookupProjectSource(tree, "src/a.ts")!.contentId;
    for (let step = 1; step <= 40; step += 1) {
      // Edit one file, and alternately add and remove another, so removed rows cross a copy.
      const edits: [string, string | null][] = [
        ["src/a.ts", `a${step}`],
        step % 2 === 1 ? ["src/deep/extra.ts", `extra${step}`] : ["src/deep/extra.ts", null],
      ];
      for (const [path, text] of edits) {
        tree = (await change(tree, path, text)).tree;
        if (text === null) expected.delete(path);
        else expected.set(path, text);
      }
      const cold = await buildCanonicalProjectSource(
        source([...expected].map(([path, text]) => ({ path, text }))),
      );
      expect(tree.manifest).toEqual(cold.manifest);
      expect(tree.nodes).toEqual(cold.nodes);
      expect(
        tree.source.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)]),
      ).toEqual(cold.source.files.map((file) => [file.path, new TextDecoder().decode(file.bytes)]));
      expect(lookupProjectSource(tree, "src/deep/extra.ts")).toEqual(
        lookupProjectSource(cold, "src/deep/extra.ts"),
      );
      expect(readProjectSourceBytes(tree, "src/b.ts")).toEqual(bytes("b"));
    }
    // An untouched row is read from one layer, not from one per successor.
    const rows: string[] = [];
    readProjectSourceBytes(tree, "src/b.ts", (operation) => {
      if (operation.kind === "source-view-row-read") rows.push(operation.path);
    });
    expect(rows.length).toBeLessThanOrEqual(16);
    // Content written by the first revision is still known after the index was copied.
    const restored = await change(tree, "src/a.ts", "a");
    expect(restored.evidence.sourceBlobsReused).toEqual([firstBlob]);
    expect(restored.evidence.sourceBlobsWritten).toEqual([]);
  });

  test("retains direct-read validation work on refusal and restores the caller's scope", async () => {
    const initial = await buildCanonicalProjectSource(
      source([
        { path: "a.ts", text: "a" },
        { path: "b.ts", text: "b" },
      ]),
    );
    const malformed = { ...initial, manifest: { ...initial.manifest, fileCount: 3 } };
    const refused: ProjectSourceOperationV1[] = [];
    const outer: ProjectSourceOperationV1[] = [];
    observeProjectSourceViewV1(
      (operation) => outer.push(operation),
      () => {
        expect(() =>
          readProjectSourceBytes(malformed, "a.ts", (operation) => refused.push(operation)),
        ).toThrow(/manifest does not match/);
        expect(initial.source.files[0]!.bytes).toEqual(bytes("a"));
      },
    );
    expect(refused.filter((operation) => operation.kind === "source-view-read")).toHaveLength(3);
    expect(
      refused
        .filter((operation) => operation.kind === "source-view-row-read")
        .map((operation) => operation.path),
    ).toEqual(["a.ts", "b.ts"]);
    expect(refused.some((operation) => operation.kind === "source-blob-read")).toBe(false);
    expect(
      outer
        .filter((operation) => operation.kind === "source-view-row-read")
        .map((operation) => operation.path),
    ).toEqual(["a.ts"]);
    const refusalLength = refused.length;
    const outerLength = outer.length;
    expect(readProjectSourceBytes(initial, "a.ts")).toEqual(bytes("a"));
    expect(refused).toHaveLength(refusalLength);
    expect(outer).toHaveLength(outerLength);
  });

  test.each([
    { path: "src/b.ts", text: "new", expected: ["src/a.ts", "src/b.ts", "src/c.ts"] },
    { path: "src/a.ts", text: "edited", expected: ["src/a.ts", "src/c.ts"] },
    { path: "src/a.ts", text: null, expected: ["src/c.ts"] },
  ])(
    "projects add, edit, and delete at $path with after $text",
    async ({ path, text, expected }) => {
      const initial = await buildCanonicalProjectSource(
        source([
          { path: "src/a.ts", text: "a" },
          { path: "src/c.ts", text: "c" },
        ]),
      );
      const oldFiles = initial.source.files;
      const updated = await change(initial, path, text);
      expect(updated.source).toBe(updated.tree.source);
      expect(updated.source.files).toBe(updated.source.files);
      expect(updated.source.files.map((row) => row.path)).toEqual(expected);
      expect(oldFiles.map((row) => row.path)).toEqual(["src/a.ts", "src/c.ts"]);
      expect(oldFiles[0]!.bytes).toEqual(bytes("a"));
      if (text !== null) {
        const row = updated.source.files.find((file) => file.path === path)!;
        expect(row.bytes).toEqual(bytes(text));
        expect(await projectSourceContentId(row.bytes)).toBe(
          lookupProjectSource(updated.tree, path)?.contentId,
        );
      }
      await expect(verifyProjectSourceClosure(updated.tree)).resolves.toBe(true);
    },
  );

  test("orders full UTF-8 paths across directory prefixes and supplementary Unicode", async () => {
    const paths = [
      "src/a.ts/child.ts",
      "src/a.ts-old.ts",
      "src/a.tsx.ts",
      "src/a.ts!leaf.ts",
      "src/\u{10000}.ts",
      "src/\uE000.ts",
      "src/é.ts",
      "src/z.ts",
    ];
    const initial = await buildCanonicalProjectSource(
      source(paths.map((path) => ({ path, text: path }))),
    );
    const updated = await change(initial, "src/a.ts/child.ts", "edited");
    const expected = [...paths].sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );
    expect(initial.source.files.map((file) => file.path)).toEqual(expected);
    expect(updated.source.files.map((file) => file.path)).toEqual(expected);
    const cold = await buildCanonicalProjectSource(
      source(
        paths.map((path) => ({
          path,
          text: path === "src/a.ts/child.ts" ? "edited" : path,
        })),
      ),
    );
    expect(updated.manifest).toEqual(cold.manifest);
    expect(encodeCompleteCanonicalProjectSource(updated.source)).toEqual(
      encodeCompleteCanonicalProjectSource(cold.source),
    );
  });

  test("preserves array consumers and rejects mutations without exposing identity bytes", async () => {
    const initial = await buildCanonicalProjectSource(source([{ path: "a.ts", text: "before" }]));
    const afterBytes = bytes("after");
    const updated = await applyCanonicalProjectSourceDelta(initial, {
      revision: 1,
      fromSourceManifestId: initial.manifest.manifestId,
      mutations: [
        {
          path: "a.ts",
          before: beforeOf(lookupProjectSource(initial, "a.ts")),
          after: { kind: "module", bytes: afterBytes },
        },
      ],
    });
    afterBytes.fill(0);
    const files = updated.source.files;
    const identity = updated.manifest.manifestId;
    expect(Array.isArray(files)).toBe(true);
    expect(Object.keys(files)).toEqual(["0"]);
    expect(Object.hasOwn(files, "0")).toBe(true);
    expect([...files]).toEqual(files.slice());
    expect(files.reduce((sum, file) => sum + file.bytes.byteLength, 0)).toBe(5);
    expect(files.at(-1)).toBe(files[0]);
    expect(files[1]).toBeUndefined();
    expect(Reflect.set(files, "0", initial.source.files[0])).toBe(false);
    expect(Reflect.set(files, "length", 0)).toBe(false);
    expect(Reflect.deleteProperty(files, "0")).toBe(false);
    expect(Reflect.defineProperty(files, "0", { value: initial.source.files[0] })).toBe(false);
    expect(Reflect.setPrototypeOf(files, null)).toBe(false);
    expect(Reflect.preventExtensions(files)).toBe(false);
    files[0]!.bytes.fill(0);
    expect(files[0]!.bytes).toEqual(bytes("after"));
    expect(updated.manifest.manifestId).toBe(identity);
    await expect(verifyProjectSourceClosure(updated.tree)).resolves.toBe(true);
  });

  test("resolves the latest successor directly and preserves every retained view", async () => {
    const initial = await buildCanonicalProjectSource(
      source([
        { path: "app/main.ts", text: "0" },
        { path: "stable/other.ts", text: "stable" },
      ]),
    );
    let current = initial;
    const retained = [initial.source];
    for (let index = 1; index <= 16; index += 1) {
      current = (await change(current, "app/main.ts", String(index))).tree;
      retained.push(current.source);
    }
    const operations: ProjectSourceOperationV1[] = [];
    const observed = observeProjectSourceViewV1(
      (operation) => operations.push(operation),
      () => current.source.files[0],
    );
    expect(observed?.bytes).toEqual(bytes("16"));
    expect(operations.filter((operation) => operation.kind === "source-view-row-read")).toEqual([
      { kind: "source-view-row-read", path: "app/main.ts" },
    ]);
    expect(operations.some((operation) => operation.kind === "source-view-sort-compare")).toBe(
      false,
    );
    for (let index = 0; index < retained.length; index += 1) {
      expect(retained[index]!.files[0]!.bytes).toEqual(bytes(String(index)));
    }
    const cleared = await change(
      (await change(current, "app/main.ts", null)).tree,
      "stable/other.ts",
      null,
    );
    const emptyOperations: ProjectSourceOperationV1[] = [];
    expect(
      observeProjectSourceViewV1(
        (operation) => emptyOperations.push(operation),
        () => [...cleared.source.files],
      ),
    ).toEqual([]);
    expect(emptyOperations).toEqual([{ kind: "source-view-read" }]);
    expect(initial.source.files).toHaveLength(2);
  });

  test("reads only the addressed backing row in a full roster, with exact repeated access counts", async () => {
    const inputs = Array.from(
      { length: ACCEPTED_PROJECT_SOURCE_LIMITS_V1.maxFiles },
      (_, index) => ({
        path: `src/f${String(index).padStart(3, "0")}.ts`,
        text: String(index),
      }),
    );
    const initial = await buildCanonicalProjectSource(source(inputs));
    const path = inputs[255]!.path;
    const updated = await change(initial, path, "changed");
    const predecessorFiles = initial.source.files;
    const paths = new Set(inputs.map((input) => input.path));
    const actualRows: string[] = [];
    const operations: ProjectSourceOperationV1[] = [];
    const originalGet = Map.prototype.get;
    const getDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, "get")!;
    Object.defineProperty(Map.prototype, "get", {
      ...getDescriptor,
      value(this: Map<unknown, unknown>, key: unknown) {
        if (typeof key === "string" && paths.has(key)) {
          actualRows.push(key);
          if (key !== path) throw new Error(`unrelated backing row read: ${key}`);
        }
        return originalGet.call(this, key);
      },
    });
    const originalIterator = Array.prototype[Symbol.iterator];
    const iteratorDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)!;
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      ...iteratorDescriptor,
      value(this: unknown[]) {
        if (this === predecessorFiles) throw new Error("complete predecessor source enumeration");
        return originalIterator.call(this);
      },
    });
    try {
      observeProjectSourceViewV1(
        (operation) => operations.push(operation),
        () => {
          expect(updated.source.files[255]!.path).toBe(path);
          expect(updated.source.files[255]!.path).toBe(path);
        },
      );
    } finally {
      Object.defineProperty(Array.prototype, Symbol.iterator, iteratorDescriptor);
      Object.defineProperty(Map.prototype, "get", getDescriptor);
    }
    expect(actualRows).toEqual([path, path]);
    expect(
      operations
        .filter((operation) => operation.kind === "source-view-row-read")
        .map((operation) => operation.path),
    ).toEqual(actualRows);
    expect(operations.filter((operation) => operation.kind === "source-view-read")).toHaveLength(2);
    expect(
      operations.filter((operation) => operation.kind === "source-view-index-read").length,
    ).toBeLessThan(40);
    expect(
      operations.some(
        (operation) =>
          operation.kind === "source-view-path-compare" ||
          operation.kind === "source-view-sort-compare",
      ),
    ).toBe(false);
  });

  test("restores nested and throwing consumer scopes without retaining attempt callbacks", async () => {
    const initial = await buildCanonicalProjectSource(source([{ path: "app.ts", text: "old" }]));
    const attempt: ProjectSourceOperationV1[] = [];
    const updated = await change(initial, "app.ts", "new", (operation) => attempt.push(operation));
    const attemptLength = attempt.length;
    const outer: ProjectSourceOperationV1[] = [];
    const inner: ProjectSourceOperationV1[] = [];
    observeProjectSourceViewV1(
      (operation) => outer.push(operation),
      () => {
        updated.source.files[0];
        expect(() =>
          observeProjectSourceViewV1(
            (operation) => inner.push(operation),
            () => {
              updated.source.files[0];
              throw new Error("consumer failed");
            },
          ),
        ).toThrow("consumer failed");
        observeProjectSourceViewV1(undefined, () => updated.source.files[0]);
      },
    );
    expect(() =>
      observeProjectSourceViewV1(
        () => {
          throw new Error("observer failed");
        },
        () => updated.source.files[0],
      ),
    ).toThrow("observer failed");
    const outerLength = outer.length;
    const innerLength = inner.length;
    expect(updated.source.files[0]!.bytes).toEqual(bytes("new"));
    expect(attempt).toHaveLength(attemptLength);
    expect(outer).toHaveLength(outerLength);
    expect(inner).toHaveLength(innerLength);
    expect(outer.filter((operation) => operation.kind === "source-view-row-read")).toHaveLength(2);
    expect(inner.filter((operation) => operation.kind === "source-view-row-read")).toHaveLength(1);
  });

  test("charges rebuilding an existing view to its current opening observer", async () => {
    const first: ProjectSourceOperationV1[] = [];
    const initial = await buildCanonicalProjectSource(
      source([{ path: "app.ts", text: "a" }]),
      (operation) => first.push(operation),
    );
    const second: ProjectSourceOperationV1[] = [];
    const firstLength = first.length;
    const rebuilt = await buildCanonicalProjectSource(initial.source, (operation) =>
      second.push(operation),
    );
    expect(rebuilt.manifest).toEqual(initial.manifest);
    expect(first).toHaveLength(firstLength);
    expect(second.filter((operation) => operation.kind === "source-view-read")).toHaveLength(3);
    expect(second.filter((operation) => operation.kind === "source-view-row-read")).toEqual([
      { kind: "source-view-row-read", path: "app.ts" },
    ]);
    const recorded = second.length;
    rebuilt.source.files[0];
    expect(second).toHaveLength(recorded);
  });

  test("reports actual path sort comparator calls during opening and affected branch construction", async () => {
    const operations: ProjectSourceOperationV1[] = [];
    let comparisons = 0;
    const originalSort = Array.prototype.sort;
    const isPath = (value: unknown): boolean =>
      typeof value === "string"
        ? !/^[a-z0-9]+_b3:/u.test(value)
        : value !== null &&
          typeof value === "object" &&
          ("segment" in value || ("path" in value && "bytes" in value));
    const sortSpy = vi.spyOn(Array.prototype, "sort").mockImplementation(function (
      this: unknown[],
      compare,
    ) {
      return originalSort.call(
        this,
        compare === undefined
          ? undefined
          : (left, right) => {
              if (isPath(left) && isPath(right)) comparisons += 1;
              return compare(left, right);
            },
      );
    });
    try {
      const initial = await buildCanonicalProjectSource(
        source([
          { path: "z/a.ts", text: "a" },
          { path: "a/a.ts", text: "a" },
          { path: "a/z.ts", text: "z" },
        ]),
        (operation) => operations.push(operation),
      );
      await change(initial, "a/a.ts", "changed", (operation) => operations.push(operation));
    } finally {
      sortSpy.mockRestore();
    }
    const sorts = operations.filter((operation) => operation.kind === "source-view-sort-compare");
    expect(sorts).toHaveLength(comparisons);
    expect(comparisons).toBeGreaterThan(5);
    expect(
      operations.filter((operation) => operation.kind === "source-view-path-compare").length,
    ).toBeGreaterThan(comparisons);
    const admission: ProjectSourceOperationV1[] = [];
    observeProjectSourceViewV1(
      (operation) => admission.push(operation),
      () =>
        admitCompleteCanonicalProjectSource(
          source([
            { path: "b.ts", text: "b" },
            { path: "a.ts", text: "a" },
          ]),
        ),
    );
    expect(
      admission.filter((operation) => operation.kind === "source-view-sort-compare"),
    ).toHaveLength(1);
    expect(
      admission.filter((operation) => operation.kind === "source-view-path-compare"),
    ).toHaveLength(2);
  });

  describe("successor nodes nobody reads", () => {
    type ModelFile = { path: string; text: string };
    /** Replaces `src/app.tsx`, adds `src/add<step>.ts` and removes the previous step's file. */
    async function step(tree: ProjectSourceTreeV1, files: readonly ModelFile[], at: number) {
      const next: ModelFile[] = files
        .filter((file) => file.path !== `src/add${at - 1}.ts`)
        .map((file) => (file.path === "src/app.tsx" ? { ...file, text: `app ${at}\n` } : file));
      next.push({ path: `src/add${at}.ts`, text: `add ${at}\n` });
      const mutations = [
        {
          path: "src/app.tsx",
          before: beforeOf(lookupProjectSource(tree, "src/app.tsx")),
          after: { kind: "module" as const, bytes: bytes(`app ${at}\n`) },
        },
        ...(at > 0
          ? [
              {
                path: `src/add${at - 1}.ts`,
                before: beforeOf(lookupProjectSource(tree, `src/add${at - 1}.ts`)),
                after: null,
              },
            ]
          : []),
        {
          path: `src/add${at}.ts`,
          before: null,
          after: { kind: "module" as const, bytes: bytes(`add ${at}\n`) },
        },
      ].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
      const updated = await applyCanonicalProjectSourceDelta(
        tree,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: tree.manifest.manifestId,
          mutations,
        }),
      );
      return { tree: updated.tree, files: next };
    }
    async function expectFreshNodes(tree: ProjectSourceTreeV1, files: readonly ModelFile[]) {
      const fresh = await buildCanonicalProjectSource(source(files));
      expect(tree.manifest.manifestId).toBe(fresh.manifest.manifestId);
      expect(tree.nodes).toEqual(fresh.nodes);
      expect(Object.isFrozen(tree.nodes)).toBe(true);
    }
    const initialFiles: ModelFile[] = [
      { path: "src/app.tsx", text: "app\n" },
      { path: "src/lib/a.ts", text: "a\n" },
      { path: "src/lib/b.ts", text: "b\n" },
      { path: "src/lib/c.ts", text: "c\n" },
    ];

    test("a lineage longer than the store layer limit derives the nodes of a fresh build", async () => {
      let tree = await buildCanonicalProjectSource(source(initialFiles));
      let files: readonly ModelFile[] = initialFiles;
      for (let at = 0; at < 20; at += 1) ({ tree, files } = await step(tree, files, at));
      await expectFreshNodes(tree, files);
    });

    test("two successors of one unread tree at depth 15 each derive a fresh build's nodes", async () => {
      let tree = await buildCanonicalProjectSource(source(initialFiles));
      let files: readonly ModelFile[] = initialFiles;
      for (let at = 0; at < 15; at += 1) ({ tree, files } = await step(tree, files, at));
      const left = await step(tree, files, 15);
      const right = await applyCanonicalProjectSourceDelta(
        tree,
        admitCanonicalProjectSourceDelta({
          revision: 1,
          fromSourceManifestId: tree.manifest.manifestId,
          mutations: [
            {
              path: "src/lib/a.ts",
              before: beforeOf(lookupProjectSource(tree, "src/lib/a.ts")),
              after: null,
            },
            { path: "src/right.ts", before: null, after: { kind: "module", bytes: bytes("r\n") } },
          ],
        }),
      );
      await expectFreshNodes(left.tree, left.files);
      await expectFreshNodes(right.tree, [
        ...files.filter((file) => file.path !== "src/lib/a.ts"),
        { path: "src/right.ts", text: "r\n" },
      ]);
    });
  });
});

describe("source-tree branch encoding", () => {
  test("writes each row as its length-prefixed segment and id, kind tag and counts", () => {
    const uvarint = (value: number) => {
      const bytes: number[] = [];
      do {
        bytes.push(value >= 128 ? (value % 128) + 0x80 : value);
        value = Math.floor(value / 128);
      } while (value !== 0);
      return bytes;
    };
    const text = (value: string) => {
      const bytes = [...new TextEncoder().encode(value)];
      return [...uvarint(bytes.length), ...bytes];
    };
    const leaf = `sml1_b3:${"a".repeat(32)}` as const;
    const branch = `smb1_b3:${"b".repeat(32)}` as const;
    const children = [
      {
        segment: "a.ts",
        nodeKind: "leaf",
        childId: leaf,
        subtreeFileCount: 1,
        subtreeByteLength: 5,
      },
      {
        segment: "caf\u00e9.ts",
        nodeKind: "leaf",
        childId: leaf,
        subtreeFileCount: 1,
        subtreeByteLength: 300,
      },
      {
        segment: "z".repeat(150),
        nodeKind: "branch",
        childId: branch,
        subtreeFileCount: 200,
        subtreeByteLength: 70_000,
      },
    ] as const;
    const expected = [
      ...text("project-source-tree-branch-v1"),
      ...uvarint(1),
      ...uvarint(children.length),
      ...children.flatMap((child) => [
        ...text(child.segment),
        ...uvarint(child.nodeKind === "leaf" ? 0 : 1),
        ...text(child.childId),
        ...uvarint(child.subtreeFileCount),
        ...uvarint(child.subtreeByteLength),
      ]),
    ];
    const encoded = encodeProjectSourceTreeBranch(children);
    expect([...encoded]).toEqual(expected);
    expect(decodeProjectSourceTreeBranch(encoded).children).toEqual(children);
  });
});
