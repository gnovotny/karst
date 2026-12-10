import { describe, expect, it } from "vitest";

import {
  bindResolutionIndexV1,
  constructResolutionQueryV1,
  emptyResolutionWork,
  incomingResolutionEdges,
  outgoingResolutionEdges,
  queriesForCandidate,
  resolutionIndexMatchesAuthority,
  resolutionIndexSnapshotV1,
  resolutionQueryKey,
  resolutionTargetIdentityV1,
  updateResolutionIndexV1,
  type ResolutionQueryV1,
  type ResolutionWork,
  type ResolutionWorkObserver,
} from "../src/project-resolution-index.js";

const AUTHORITY = "import-resolution-a";

function observe(work: { -readonly [K in keyof ResolutionWork]: number }): ResolutionWorkObserver {
  return (operation) => {
    work[operation] += 1;
  };
}

function query(index: number, status: "resolved" | "missing"): ResolutionQueryV1 {
  const sourcePath = `app/f${String(index).padStart(4, "0")}.ts`;
  const target = `app/t${String(index).padStart(4, "0")}.ts`;
  const twin = `app/t${String(index).padStart(4, "0")}.tsx`;
  return Object.freeze({
    sourcePath,
    specifier: `./t${String(index).padStart(4, "0")}`,
    imported: "value",
    local: "value",
    domain: "project-module",
    status,
    candidates: status === "resolved" ? Object.freeze(["value"]) : Object.freeze([target, twin]),
    candidateDomain: Object.freeze([target, twin]),
    targetPath: status === "resolved" ? target : null,
    targetId:
      status === "resolved"
        ? resolutionTargetIdentityV1({
            path: target,
            kind: "module",
            exports: ["value"],
            publicSummaries: [{ name: "value", kind: "FuncDecl", publicSummaryId: "b3:pub" }],
            moduleAtoms: [],
          })
        : null,
  });
}

function ids() {
  return {
    snapshotId: "b3:snapshot-a",
    derivationContextId: "dc1_b3:context-a",
    importResolution: AUTHORITY,
  };
}

describe("project-resolution-index", () => {
  it("updates one query in a 1000-query index without 1000 candidate writes or edge scans", () => {
    const rows = Array.from({ length: 1000 }, (_, index) => query(index, "missing"));
    const bindWork = { ...emptyResolutionWork() };
    const before = bindResolutionIndexV1({ ...ids(), queries: rows }, observe(bindWork));
    expect(bindWork.candidateDomainWrites).toBeGreaterThan(100);
    const next = { ...query(500, "resolved") };
    const updateWork = { ...emptyResolutionWork() };
    const iteratorDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)!;
    const sliceDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, "slice")!;
    const iterator = Array.prototype[Symbol.iterator];
    const slice = Array.prototype.slice;
    Object.defineProperty(Array.prototype, Symbol.iterator, {
      ...iteratorDescriptor,
      value: function (this: unknown[]) {
        if (this === before.bound.queries) throw new Error("retained query roster was enumerated");
        return Reflect.apply(iterator, this, []);
      },
    });
    Object.defineProperty(Array.prototype, "slice", {
      ...sliceDescriptor,
      value: function (this: unknown[], ...args: unknown[]) {
        if (this === before.bound.queries) throw new Error("retained query roster was copied");
        return Reflect.apply(slice, this, args);
      },
    });
    let after: ReturnType<typeof updateResolutionIndexV1>;
    try {
      after = updateResolutionIndexV1(
        before,
        [{ after: next, before: rows[500] }],
        observe(updateWork),
      );
    } finally {
      Object.defineProperty(Array.prototype, Symbol.iterator, iteratorDescriptor);
      Object.defineProperty(Array.prototype, "slice", sliceDescriptor);
    }
    expect(updateWork.candidateDomainWrites).toBeLessThan(8);
    expect(updateWork.candidateDomainWrites).toBeLessThan(bindWork.candidateDomainWrites / 20);
    expect(updateWork.resolutionQueriesWritten).toBe(1);
    expect(updateWork.reverseEdgesWritten).toBeLessThan(8);
    expect(updateWork.resolutionFallbacks).toBe(0);
    expect(after.bound.queries).toHaveLength(1000);
    expect(after.bound.queries[500]).toMatchObject({
      status: "resolved",
      targetPath: "app/t0500.ts",
    });
    expect(after.bound.queries[0]).toBe(before.bound.queries[0]);
    expect(after.bound.queries[999]).toBe(before.bound.queries[999]);
    expect(updateWork.resolutionQueriesRead).toBe(1);
    expect(updateWork.resolutionQueriesWritten).toBe(1);
    expect(updateWork.resolutionQueryRosterReads).toBeGreaterThan(0);
    expect(updateWork.resolutionQueryRosterReads).toBeLessThan(64);
    expect(updateWork.resolutionQueryRosterWrites).toBe(2);
    expect(updateWork.resolutionEdgeRosterReads).toBeLessThan(64);
    expect(updateWork.resolutionEdgeRosterWrites).toBe(1);
    expect(updateWork.resolutionTreeNodesWritten).toBeLessThan(
      bindWork.resolutionTreeNodesWritten / 10,
    );
    expect(after.byKey).not.toBe(before.byKey);
    expect(after.bySource).not.toBe(before.bySource);
    expect(before.byKey?.kind).toBe("branch");
    expect(after.byKey?.kind).toBe("branch");
    expect(before.bySource?.kind).toBe("branch");
    expect(after.bySource?.kind).toBe("branch");
    const beforeKey = before.byKey;
    const afterKey = after.byKey;
    if (beforeKey?.kind === "branch" && afterKey?.kind === "branch") {
      expect(
        beforeKey.children.some(
          (child, slot) => child !== undefined && child === afterKey.children[slot],
        ),
      ).toBe(true);
    }
    const beforeSource = before.bySource;
    const afterSource = after.bySource;
    if (beforeSource?.kind === "branch" && afterSource?.kind === "branch") {
      expect(
        beforeSource.children.some(
          (child, slot) => child !== undefined && child === afterSource.children[slot],
        ),
      ).toBe(true);
    }
    expect(
      incomingResolutionEdges(after, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual(
      incomingResolutionEdges(before, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    );
  });

  it("shares unchanged candidate-tree subtrees after a one-path successor write", () => {
    const rows = Array.from({ length: 256 }, (_, index) => query(index, "missing"));
    const ignore = { ...emptyResolutionWork() };
    const before = bindResolutionIndexV1({ ...ids(), queries: rows }, observe(ignore));
    const statusOnly = updateResolutionIndexV1(
      before,
      [{ after: query(1, "resolved"), before: rows[1] }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(statusOnly.candidateTree).toBe(before.candidateTree);
    const expanded = Object.freeze({
      ...query(1, "missing"),
      candidateDomain: Object.freeze(["app/t0001.ts", "app/t0001.tsx", "app/other.ts"]),
    });
    const after = updateResolutionIndexV1(
      before,
      [{ after: expanded, before: rows[1] }],
      observe({ ...emptyResolutionWork() }),
    );
    const left = before.candidateTree;
    const right = after.candidateTree;
    expect(left).not.toBe(right);
    expect(left?.kind).toBe("branch");
    expect(right?.kind).toBe("branch");
    if (left?.kind !== "branch" || right?.kind !== "branch") return;
    expect(
      left.children.some((child, slot) => child !== undefined && child === right.children[slot]),
    ).toBe(true);
  });

  it("constructs create/delete/move edges only for the mutated query", () => {
    const resolved = query(0, "resolved");
    const ignore = { ...emptyResolutionWork() };
    const empty = bindResolutionIndexV1({ ...ids(), queries: [] }, observe(ignore));
    const created = updateResolutionIndexV1(
      empty,
      [{ after: resolved }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(created.bound.edges).toEqual([
      { from: "app/f0000.ts", to: "app/t0000.ts", kind: "module" },
    ]);
    const deletedWork = { ...emptyResolutionWork() };
    const deleted = updateResolutionIndexV1(
      created,
      [{ after: null, before: resolved }],
      observe(deletedWork),
    );
    expect(deleted.bound.edges).toEqual([]);
    expect(deletedWork.reverseEdgesWritten).toBeLessThan(8);
    const movedTo = Object.freeze({
      ...resolved,
      targetPath: "app/t0000.tsx",
      candidateDomain: Object.freeze(["app/t0000.ts", "app/t0000.tsx"]),
    });
    const moved = updateResolutionIndexV1(
      created,
      [{ after: movedTo, before: resolved }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(moved.bound.edges).toEqual([
      { from: "app/f0000.ts", to: "app/t0000.tsx", kind: "module" },
    ]);
    expect(
      incomingResolutionEdges(moved, "app/t0000.tsx", observe({ ...emptyResolutionWork() })),
    ).toHaveLength(1);
    expect(
      incomingResolutionEdges(moved, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toHaveLength(0);
    expect(
      incomingResolutionEdges(created, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toHaveLength(1);
  });

  it("treats an extensionless specifier's .ts and .tsx paths as one candidate domain and CSS as a stylesheet query", () => {
    const exists = (path: string) => path === "app/foo.tsx" || path === "app/theme.css";
    const identities = new Map([
      ["app/foo.ts", "b3:foo-ts"],
      ["app/foo.tsx", "b3:foo-tsx"],
      [
        "app/theme.css",
        resolutionTargetIdentityV1({
          path: "app/theme.css",
          kind: "stylesheet",
          exports: [],
          publicSummaries: [],
          moduleAtoms: [],
        }),
      ],
    ]);
    const module = constructResolutionQueryV1(
      {
        sourcePath: "app/main.ts",
        specifier: "./foo",
        imported: "value",
        local: "value",
        exists,
        exportNames: () => ["value"],
        targetIdentity: (path) => identities.get(path) ?? null,
      },
      observe({ ...emptyResolutionWork() }),
    );
    expect(module).toMatchObject({
      domain: "project-module",
      status: "resolved",
      candidateDomain: ["app/foo.ts", "app/foo.tsx"],
      targetPath: "app/foo.tsx",
    });
    const css = constructResolutionQueryV1(
      {
        sourcePath: "app/main.ts",
        specifier: "./theme.css",
        imported: null,
        local: null,
        exists,
        exportNames: () => [],
        targetIdentity: (path) => identities.get(path) ?? null,
      },
      observe({ ...emptyResolutionWork() }),
    );
    expect(css).toMatchObject({
      domain: "stylesheet",
      status: "resolved",
      targetPath: "app/theme.css",
    });
    expect(css.targetId).toMatch(/^b3:/u);
  });

  it("keeps resolver authority immutable and matches only its own authority", () => {
    const rows = [query(0, "resolved")];
    const index = bindResolutionIndexV1(
      { ...ids(), queries: rows },
      observe({ ...emptyResolutionWork() }),
    );
    expect(resolutionIndexMatchesAuthority(index, ids())).toBe(true);
    expect(
      resolutionIndexMatchesAuthority(index, { ...ids(), importResolution: "import-resolution-b" }),
    ).toBe(false);
    expect(
      queriesForCandidate(index, "app/t0000.ts", observe({ ...emptyResolutionWork() }))[0]
        ?.sourcePath,
    ).toBe("app/f0000.ts");
    expect(index.bound.importResolution).toBe(AUTHORITY);
    expect(index.bound.snapshotId).toBe(ids().snapshotId);
    expect(index.bound.derivationContextId).toBe(ids().derivationContextId);
    expect(
      incomingResolutionEdges(index, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toHaveLength(1);
  });

  it("refuses stale, same-key foreign, and cross-snapshot predecessors without corrupting reverse edges", () => {
    const resolved = query(0, "resolved");
    const missing = query(0, "missing");
    const ignore = { ...emptyResolutionWork() };
    const index = bindResolutionIndexV1({ ...ids(), queries: [resolved] }, observe(ignore));
    const edges = incomingResolutionEdges(
      index,
      "app/t0000.ts",
      observe({ ...emptyResolutionWork() }),
    );
    expect(edges).toHaveLength(1);
    const stale = Object.freeze({ ...resolved, targetPath: "app/stale.ts" });
    expect(() =>
      updateResolutionIndexV1(
        index,
        [{ after: missing, before: stale }],
        observe({ ...emptyResolutionWork() }),
      ),
    ).toThrow(/predecessor does not match the retained index/u);
    const foreign = Object.freeze({ ...resolved });
    expect(foreign).not.toBe(resolved);
    expect(() =>
      updateResolutionIndexV1(
        index,
        [{ after: missing, before: foreign }],
        observe({ ...emptyResolutionWork() }),
      ),
    ).toThrow(/predecessor does not match the retained index/u);
    const other = bindResolutionIndexV1(
      {
        snapshotId: ids().snapshotId,
        derivationContextId: ids().derivationContextId,
        importResolution: AUTHORITY,
        queries: [Object.freeze({ ...resolved })],
      },
      observe({ ...emptyResolutionWork() }),
    );
    const foreignRow = other.bound.queries[0]!;
    expect(foreignRow).not.toBe(resolved);
    expect(() =>
      updateResolutionIndexV1(
        index,
        [{ after: missing, before: foreignRow }],
        observe({ ...emptyResolutionWork() }),
      ),
    ).toThrow(/predecessor does not match the retained index/u);
    expect(
      incomingResolutionEdges(index, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual(edges);
    expect(
      outgoingResolutionEdges(index, "app/f0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual([{ from: "app/f0000.ts", to: "app/t0000.ts", kind: "module" }]);
    expect(index.bound.queries[0]).toBe(resolved);
    const substitute = updateResolutionIndexV1 as unknown as (
      ...args: readonly unknown[]
    ) => unknown;
    expect(() =>
      substitute(
        index,
        [{ after: missing, before: resolved }],
        observe({ ...emptyResolutionWork() }),
        {
          snapshotId: "b3:cccccccccccccccccccccccccccccccc",
          derivationContextId: "dc1_b3:cccccccccccccccccccccccccccccccc",
          importResolution: "import-resolution-b",
        },
      ),
    ).toThrow(/do not accept caller-supplied successor authority/u);
    expect(index.bound.queries[0]).toBe(resolved);
    expect(
      incomingResolutionEdges(index, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual(edges);
    const after = updateResolutionIndexV1(
      index,
      [{ after: missing, before: resolved }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(after.bound.queries[0]).toMatchObject({ status: "missing", targetPath: null });
    expect(
      incomingResolutionEdges(after, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual([{ from: "app/f0000.ts", to: "app/t0000.ts", kind: "module" }]);
    expect(
      incomingResolutionEdges(after, "app/t0000.tsx", observe({ ...emptyResolutionWork() })),
    ).toEqual([{ from: "app/f0000.ts", to: "app/t0000.tsx", kind: "module" }]);
    expect(
      incomingResolutionEdges(index, "app/t0000.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual(edges);
    expect(
      incomingResolutionEdges(index, "app/t0000.tsx", observe({ ...emptyResolutionWork() })),
    ).toEqual([]);
  });

  it("adds and removes a re-export query with exact reverse edges", () => {
    const reexport = constructResolutionQueryV1(
      {
        sourcePath: "app/barrel.ts",
        specifier: "./value",
        imported: "value",
        local: "relayed",
        exists: (path) => path === "app/value.ts",
        exportNames: () => ["value"],
        targetIdentity: () => "b3:value-public-contract",
      },
      observe({ ...emptyResolutionWork() }),
    );
    const empty = bindResolutionIndexV1(
      { ...ids(), queries: [] },
      observe({ ...emptyResolutionWork() }),
    );
    const added = updateResolutionIndexV1(
      empty,
      [{ after: reexport }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(added.bound.queries).toEqual([reexport]);
    expect(
      incomingResolutionEdges(added, "app/value.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual([{ from: "app/barrel.ts", to: "app/value.ts", kind: "module" }]);
    const removed = updateResolutionIndexV1(
      added,
      [{ before: reexport, after: null }],
      observe({ ...emptyResolutionWork() }),
    );
    expect(removed.bound.queries).toEqual([]);
    expect(
      incomingResolutionEdges(removed, "app/value.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual([]);
    expect(
      outgoingResolutionEdges(removed, "app/barrel.ts", observe({ ...emptyResolutionWork() })),
    ).toEqual([]);
  });

  it("reuses an unchanged successor query without rewriting its candidate domain", () => {
    const row = query(0, "resolved");
    const before = bindResolutionIndexV1(
      { ...ids(), queries: [row] },
      observe({ ...emptyResolutionWork() }),
    );
    const work = { ...emptyResolutionWork() };
    const after = updateResolutionIndexV1(
      before,
      [{ after: { ...row }, before: row }],
      observe(work),
    );
    expect(after).toBe(before);
    expect(work.resolutionQueriesWritten).toBe(0);
    expect(work.candidateDomainWrites).toBe(0);
    expect(work.resolutionQueriesReused).toBe(1);
    expect(resolutionQueryKey(row)).toContain("app/f0000.ts");
  });
});

describe("resolution index snapshot", () => {
  it("returns retained snapshot nodes for unchanged subtrees and equals a cold snapshot", () => {
    const ignore = { ...emptyResolutionWork() };
    const rows = Array.from({ length: 300 }, (_, index) => query(index, "missing"));
    const before = bindResolutionIndexV1({ ...ids(), queries: rows }, observe(ignore));
    const first = resolutionIndexSnapshotV1(before);
    const again = resolutionIndexSnapshotV1(before);
    for (const tree of ["bySource", "byKey", "incoming", "outgoing", "candidateTree"] as const)
      expect(again[tree]).toBe(first[tree]);

    const after = updateResolutionIndexV1(
      before,
      [{ after: query(150, "resolved"), before: rows[150] }],
      observe(ignore),
    );
    const warm = resolutionIndexSnapshotV1(after);
    const cold = resolutionIndexSnapshotV1(
      bindResolutionIndexV1({ ...ids(), queries: [...after.bound.queries] }, observe(ignore)),
    );
    expect(warm).toEqual(cold);
    // The edit touched one source path: the root changed, and some subtree was kept.
    const root = warm.bySource!;
    const prior = first.bySource!;
    expect(root).not.toBe(prior);
    if (root.kind !== "branch" || prior.kind !== "branch") throw new Error("expected branches");
    expect(root.children.some((child, at) => child !== null && child === prior.children[at])).toBe(
      true,
    );

    // A row inserted early shifts the roster positions that kept leaves name: their values change.
    const extra = Object.freeze({ ...query(75, "missing"), imported: "other", local: "other" });
    const inserted = updateResolutionIndexV1(after, [{ after: extra }], observe(ignore));
    expect(inserted.bound.queries).toHaveLength(301);
    expect(resolutionIndexSnapshotV1(inserted)).toEqual(
      resolutionIndexSnapshotV1(
        bindResolutionIndexV1({ ...ids(), queries: [...inserted.bound.queries] }, observe(ignore)),
      ),
    );
  });
});
