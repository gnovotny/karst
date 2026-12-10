import { describe, expect, it } from "vitest";

import { createProjectAnalysisCacheOwnerV1 } from "../src/project-analysis-cache.js";

function retainAll(
  cache: ReturnType<typeof createProjectAnalysisCacheOwnerV1>,
  keys: readonly string[],
  bytes: number,
  evicted: string[],
): void {
  for (const key of keys) {
    cache.retain({ key, class: "raw", bytes, evict: () => evicted.push(key) });
  }
}

describe("project analysis cache eviction", () => {
  it("evicts least recently used unpinned entries until the budget holds", () => {
    const cache = createProjectAnalysisCacheOwnerV1(300);
    const evicted: string[] = [];
    retainAll(cache, ["a", "b", "c"], 100, evicted);
    cache.pin("a");
    cache.touch("b");
    // c is now the oldest unpinned entry, then b.
    retainAll(cache, ["d"], 150, evicted);
    expect(evicted).toEqual(["c", "b"]);
    expect(cache.status()).toMatchObject({
      entries: 2,
      retainedBytes: 250,
      pinnedEntries: 1,
      evictions: 2,
    });
  });

  it("counts pinned entries through pin, repeated pin, unpin, re-retain and release", () => {
    const cache = createProjectAnalysisCacheOwnerV1(1_000);
    const evicted: string[] = [];
    retainAll(cache, ["a", "b"], 10, evicted);
    cache.retain({
      key: "c",
      class: "decoded",
      bytes: 10,
      pinned: true,
      evict: () => evicted.push("c"),
    });
    cache.pin("a");
    cache.pin("a");
    cache.pin("missing");
    expect(cache.status().pinnedEntries).toBe(2);
    cache.unpin("a");
    cache.unpin("b");
    expect(cache.status().pinnedEntries).toBe(1);
    // Re-retaining replaces the pinned entry with an unpinned one; releasing drops it.
    retainAll(cache, ["c"], 10, evicted);
    expect(cache.status().pinnedEntries).toBe(0);
    cache.pin("b");
    cache.release("b");
    cache.clearClass("raw");
    expect(cache.status()).toMatchObject({ entries: 0, pinnedEntries: 0 });
  });

  it("lets one insert evict many entries in order and evicts an entry larger than the budget", () => {
    const cache = createProjectAnalysisCacheOwnerV1(1_000);
    const evicted: string[] = [];
    const small = Array.from({ length: 100 }, (_, index) => `s${index}`);
    retainAll(cache, small, 10, evicted);
    retainAll(cache, ["big"], 950, evicted);
    // 1,950 bytes against a 1,000-byte budget: the 95 oldest go.
    expect(evicted).toEqual(small.slice(0, 95));
    retainAll(cache, ["huge"], 2_000, evicted);
    expect(evicted.slice(95)).toEqual(["s95", "s96", "s97", "s98", "s99", "big", "huge"]);
    expect(cache.status()).toMatchObject({ entries: 0, retainedBytes: 0 });
  });

  it("evicts 100,000 entries for one insert in one pass", () => {
    // Restarting the scan per eviction walked the holes earlier deletions left: 1.6 s here.
    const cache = createProjectAnalysisCacheOwnerV1(100_000);
    const evicted: string[] = [];
    retainAll(
      cache,
      Array.from({ length: 100_000 }, (_, index) => `k${index}`),
      1,
      evicted,
    );
    const started = performance.now();
    retainAll(cache, ["big"], 100_000, evicted);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(evicted).toHaveLength(100_000);
    expect(cache.status()).toMatchObject({ entries: 1, retainedBytes: 100_000 });
  });
});
