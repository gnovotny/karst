/**
 * Retained per-module server-analysis contributions: a part is reused only while
 * its complete key (context, explicit key, NF ids of the modules read) holds.
 * Retention is byte-accounted and evictable.
 */
import { createClientRestoreGuardV1 } from "@karst/client-compiler/session-compile";
import { afterEach, describe, expect, it } from "vitest";

import { createProjectAnalysisCacheOwnerV1 } from "../src/project-analysis-cache.js";
import {
  censusPartsFallbackV1,
  createServerAnalysisRetentionV1,
  type ServerAnalysisFrameV1,
} from "../src/server-analysis-retention.js";

const counts = new Map<string, number>();
function observeWork(): void {
  counts.clear();
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
}
afterEach(() => {
  delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
});

const modules = (ids: Readonly<Record<string, string>>) => new Map(Object.entries(ids));

/** Derive part "p" of every module (each reading `reads[path]`), returning the derived paths. */
function run(
  frame: ServerAnalysisFrameV1,
  paths: readonly string[],
  reads: Readonly<Record<string, readonly string[]>> = {},
): readonly string[] {
  const derived: string[] = [];
  for (const path of paths) {
    frame.part(path, "p", "", () => {
      derived.push(path);
      return { value: path, reads: reads[path] ?? [] };
    });
  }
  observeWork();
  frame.finish(paths);
  return derived;
}

const tally = () => ({
  reused: counts.get("service.server-analysis.modules.reused") ?? 0,
  rederived: counts.get("service.server-analysis.modules.rederived") ?? 0,
  cold: counts.get("service.server-analysis.modules.cold") ?? 0,
});

describe("server-analysis retention", () => {
  const ids = { "a.ts": "nf:a1", "b.ts": "nf:b1", "c.ts": "nf:c1" };
  const reads = { "a.ts": ["b.ts"] };

  it("derives cold first, then reuses affected modules whose complete inputs stayed equal", () => {
    const retention = createServerAnalysisRetentionV1();
    const paths = Object.keys(ids);
    expect(
      run(
        retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }),
        paths,
        reads,
      ),
    ).toEqual(paths);
    expect(tally()).toEqual({ reused: 0, rederived: 0, cold: 3 });

    // `c.ts` is affected; `b.ts` changed, so `a.ts`, which read it, is re-derived as well.
    const next = { ...ids, "b.ts": "nf:b2" };
    expect(
      run(
        retention.frame({
          modules: modules(next),
          affected: new Set(["b.ts", "c.ts"]),
          context: "ctx",
        }),
        paths,
        reads,
      ),
    ).toEqual(["a.ts", "b.ts"]);
    expect(tally()).toEqual({ reused: 1, rederived: 2, cold: 0 });

    // A changed read outside the affected set still invalidates its reader by key.
    const third = { ...next, "b.ts": "nf:b3" };
    expect(
      run(
        retention.frame({ modules: modules(third), affected: new Set(), context: "ctx" }),
        paths,
        reads,
      ),
    ).toEqual(["a.ts", "b.ts"]);
    expect(tally()).toEqual({ reused: 1, rederived: 2, cold: 0 });
  });

  it("re-derives every part when the configuration context changes", () => {
    const retention = createServerAnalysisRetentionV1();
    const paths = Object.keys(ids);
    run(retention.frame({ modules: modules(ids), affected: "all", context: "ctx" }), paths, reads);
    expect(
      run(
        retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }),
        paths,
        reads,
      ),
    ).toEqual([]);
    expect(tally()).toEqual({ reused: 3, rederived: 0, cold: 0 });
    expect(
      run(
        retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx-2" }),
        paths,
        reads,
      ),
    ).toEqual(paths);
    expect(tally()).toEqual({ reused: 0, rederived: 3, cold: 0 });
  });

  it("counts a fresh retention (a restarted process) cold and drops removed modules", () => {
    const cache = createProjectAnalysisCacheOwnerV1();
    const retention = createServerAnalysisRetentionV1();
    retention.useCache(cache);
    run(
      retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }),
      Object.keys(ids),
      reads,
    );
    expect(tally()).toEqual({ reused: 0, rederived: 0, cold: 3 });
    expect(cache.status().entries).toBe(3);
    const { ["c.ts"]: _removed, ...rest } = ids;
    run(
      retention.frame({ modules: modules(rest), affected: new Set(), context: "ctx" }),
      Object.keys(rest),
      reads,
    );
    expect(tally()).toEqual({ reused: 2, rederived: 0, cold: 0 });
    expect(cache.status().entries).toBe(2);
  });

  it("counts a restart value retained under the current key restored, and reuses it later", () => {
    const retention = createServerAnalysisRetentionV1();
    const paths = Object.keys(ids);
    const frame = retention.frame({
      modules: modules(ids),
      affected: "all",
      context: "ctx",
      restored: new Map([["a.ts", "stored a"]]),
    });
    const derived: string[] = [];
    for (const path of paths) {
      const stored = frame.restored(path);
      if (stored !== undefined) {
        frame.retain(path, "p", "", {
          value: stored,
          reads: reads[path as "a.ts"],
          restored: true,
        });
      } else {
        frame.part(path, "p", "", () => {
          derived.push(path);
          return { value: path };
        });
      }
    }
    observeWork();
    frame.finish(paths);
    expect(derived).toEqual(["b.ts", "c.ts"]);
    expect({
      ...tally(),
      restored: counts.get("service.server-analysis.modules.restored"),
    }).toEqual({
      reused: 0,
      rederived: 0,
      cold: 2,
      restored: 1,
    });
    const next = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    expect(next.reuse("a.ts", "p", "")).toBe("stored a");
    expect(run(next, paths, reads)).toEqual([]);
  });

  it("counts stored, assembled and lazy parts apart, and a lazy part's first read", () => {
    const retention = createServerAnalysisRetentionV1();
    const guard = createClientRestoreGuardV1();
    const frame = retention.frame({
      modules: modules(ids),
      affected: "all",
      context: "ctx",
      guard,
    });
    observeWork();
    let derivations = 0;
    frame.adopt("a.ts", "stored", "", { value: "stored a" });
    frame.adoptLazy("a.ts", "lazy", "", () => (derivations += 1));
    frame.adoptLazy("b.ts", "lazy", "", () => (derivations += 1));
    expect(frame.assembled("c.ts", "assembled", "", { value: "assembled c" })).toBe("assembled c");
    frame.finish(Object.keys(ids));
    expect(Object.fromEntries(counts)).toEqual({
      "service.server-analysis.parts.adopted-lazy": 2,
      "service.server-analysis.parts.assembled": 1,
      "service.server-analysis.modules.restored": 1,
      "service.server-analysis.modules.adopted": 2,
    });
    guard.settle(true);
    expect(derivations).toBe(0);

    observeWork();
    const next = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    expect(next.reuse("a.ts", "stored", "")).toBe("stored a");
    expect(next.reuse("b.ts", "lazy", "")).toBe(1);
    expect(next.reuse("b.ts", "lazy", "")).toBe(1);
    expect(next.reuse("c.ts", "assembled", "")).toBe("assembled c");
    expect(derivations).toBe(1);
    next.finish(Object.keys(ids));
    expect(Object.fromEntries(counts)).toEqual({
      "service.server-analysis.parts.materialized": 1,
      "service.server-analysis.modules.materialized": 1,
      "service.server-analysis.modules.reused": 2,
    });
  });

  it("materializes unread lazy parts once, so a later read derives nothing", () => {
    const retention = createServerAnalysisRetentionV1();
    const guard = createClientRestoreGuardV1();
    const frame = retention.frame({
      modules: modules(ids),
      affected: "all",
      context: "ctx",
      guard,
    });
    let derivations = 0;
    frame.adoptLazy("a.ts", "lazy", "", () => (derivations += 1));
    frame.adoptLazy("b.ts", "lazy", "", () => (derivations += 1));
    expect(retention.lazyModules()).toEqual([]);
    guard.settle(true);
    expect(retention.lazyModules()).toEqual(["a.ts", "b.ts"]);
    observeWork();
    retention.materializeLazyParts("a.ts");
    retention.materializeLazyParts("a.ts");
    expect(counts.get("service.server-analysis.parts.materialized")).toBe(1);
    expect(retention.lazyModules()).toEqual(["b.ts"]);
    const next = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    observeWork();
    expect(next.reuse("a.ts", "lazy", "")).toBe(1);
    expect(counts.get("service.server-analysis.parts.materialized")).toBeUndefined();
    expect(derivations).toBe(1);
  });

  it("evicts least recently used modules over the shared budget and re-derives them cold", () => {
    const cache = createProjectAnalysisCacheOwnerV1(2_000);
    const retention = createServerAnalysisRetentionV1();
    retention.useCache(cache);
    const paths = Object.keys(ids);
    run(retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }), paths);
    // Each module accounts 512 + 256 bytes; the third exceeds the budget and evicts the first.
    expect(cache.status()).toMatchObject({ entries: 2, decodedBytes: 1_536, evictions: 1 });
    // Reused modules are touched; the re-derived one evicts the least recently used.
    expect(
      run(retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }), [
        "b.ts",
        "c.ts",
        "a.ts",
      ]),
    ).toEqual(["a.ts"]);
    expect(tally()).toEqual({ reused: 2, rederived: 0, cold: 1 });
    expect(
      run(retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }), [
        "c.ts",
        "a.ts",
      ]),
    ).toEqual([]);
  });

  it("charges each part and the module tree when retained, even when the frame never finishes", () => {
    const cache = createProjectAnalysisCacheOwnerV1();
    const retention = createServerAnalysisRetentionV1();
    retention.useCache(cache);
    const frame = retention.frame({
      modules: modules(ids),
      affected: new Set(),
      context: "ctx",
      treeBytes: new Map([["a.ts", 1_000]]),
    });
    frame.part("a.ts", "p", "", () => ({ value: 1, bytes: 100 }));
    frame.part("a.ts", "q", "", () => ({ value: 2, bytes: 50 }));
    expect(cache.status().decodedBytes).toBe(512 + 1_000 + 150);
    // Eviction drops the module's current contribution.
    cache.clearClass("decoded");
    expect(
      retention
        .frame({ modules: modules(ids), affected: new Set(), context: "ctx" })
        .reuse("a.ts", "p", ""),
    ).toBeUndefined();
  });

  it("charges held provider-wide values, re-homes them and drops them on eviction or release", () => {
    const retention = createServerAnalysisRetentionV1();
    const evicted: string[] = [];
    retention.hold("x", 300, () => evicted.push("x"));
    retention.hold("y", 200, () => evicted.push("y"));
    const cache = createProjectAnalysisCacheOwnerV1();
    retention.useCache(cache);
    expect(cache.status()).toMatchObject({ entries: 2, decodedBytes: 500 });
    retention.release("y");
    expect(cache.status()).toMatchObject({ entries: 1, decodedBytes: 300 });
    retention.useCache(createProjectAnalysisCacheOwnerV1(100));
    expect(evicted).toEqual(["x"]);
    // An evicted value is no longer held: re-homing again charges nothing.
    const next = createProjectAnalysisCacheOwnerV1();
    retention.useCache(next);
    expect(next.status().entries).toBe(0);
  });

  it("refreshes a reused part's value without re-deriving it", () => {
    const retention = createServerAnalysisRetentionV1();
    run(retention.frame({ modules: modules(ids), affected: "all", context: "ctx" }), ["a.ts"]);
    const frame = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    expect(frame.reuse("a.ts", "p", "")).toBe("a.ts");
    frame.refresh("a.ts", "p", "rebound");
    expect(run(frame, ["a.ts"])).toEqual([]);
    expect(tally()).toEqual({ reused: 1, rederived: 0, cold: 0 });
    expect(
      retention
        .frame({ modules: modules(ids), affected: new Set(), context: "ctx" })
        .reuse("a.ts", "p", ""),
    ).toBe("rebound");
  });

  it("replaces one changed explicit key without discarding another equal part", () => {
    const retention = createServerAnalysisRetentionV1();
    const first = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    const independent = Object.freeze({ value: 1 });
    first.part("a.ts", "p", "before", () => ({ value: 1 }));
    first.part("a.ts", "q", "", () => ({ value: independent }));
    const next = retention.frame({
      modules: modules(ids),
      affected: new Set(["a.ts"]),
      context: "ctx",
    });
    expect(next.part("a.ts", "p", "after", () => ({ value: 2 }))).toBe(2);
    expect(next.reuse("a.ts", "q", "")).toBe(independent);
  });

  it("drops a part that read a module outside the analyzed project", () => {
    const retention = createServerAnalysisRetentionV1();
    run(retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }), ["a.ts"], {
      "a.ts": ["gone.ts"],
    });
    expect(
      run(
        retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" }),
        ["a.ts"],
        { "a.ts": ["gone.ts"] },
      ),
    ).toEqual(["a.ts"]);
  });
});

describe("census parts in a frame", () => {
  it("retains and reuses an auxiliary part without counting its module as derived", () => {
    const retention = createServerAnalysisRetentionV1();
    const ids = { "a.ts": "nf:a1", "b.ts": "nf:b1" };
    const frame = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    frame.retain("a.ts", "census", "k", { value: 1, auxiliary: true });
    frame.part("b.ts", "p", "", () => ({ value: 2 }));
    const reported: string[] = [];
    observeWork();
    frame.finish(["a.ts", "b.ts"], (path) => reported.push(path));
    expect(reported).toEqual(["b.ts"]);
    expect(tally()).toEqual({ reused: 1, rederived: 0, cold: 1 });
    const next = retention.frame({ modules: modules(ids), affected: new Set(), context: "ctx" });
    expect(next.reuse("a.ts", "census", "k")).toBe(1);
  });

  it("falls back to the whole derivation on a refusal and rethrows any other error", async () => {
    observeWork();
    const refusal = Object.assign(new Error("refused"), {
      code: "KST_ACTION_TRANSFER_UNSUPPORTED",
    });
    await expect(
      Promise.reject(refusal).catch(censusPartsFallbackV1(() => Promise.resolve("whole"))),
    ).resolves.toBe("whole");
    expect(counts.get("service.server-analysis.census-parts.fallback")).toBe(1);
    const fault = new TypeError("a broken parts path");
    await expect(
      Promise.reject(fault).catch(censusPartsFallbackV1(() => Promise.resolve("whole"))),
    ).rejects.toBe(fault);
  });
});
