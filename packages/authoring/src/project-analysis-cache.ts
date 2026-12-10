type ProjectAnalysisCacheClassV1 = "raw" | "decoded";

interface ProjectAnalysisCacheStatusV1 {
  readonly budgetBytes: number;
  readonly retainedBytes: number;
  readonly rawBytes: number;
  readonly decodedBytes: number;
  readonly entries: number;
  readonly pinnedEntries: number;
  readonly evictions: number;
}

export interface ProjectAnalysisCacheOwnerV1 {
  retain(
    input: Readonly<{
      key: string;
      class: ProjectAnalysisCacheClassV1;
      bytes: number;
      pinned?: boolean;
      evict: () => void;
    }>,
  ): void;
  touch(key: string): void;
  pin(key: string): void;
  unpin(key: string): void;
  release(key: string): void;
  clearClass(cacheClass: ProjectAnalysisCacheClassV1): void;
  status(): ProjectAnalysisCacheStatusV1;
}

interface CacheEntryV1 {
  readonly class: ProjectAnalysisCacheClassV1;
  readonly bytes: number;
  readonly evict: () => void;
  pinned: boolean;
}

const DEFAULT_PROJECT_ANALYSIS_CACHE_BYTES = 128 * 1024 * 1024;

/** One LRU and byte ledger for all disposable analysis retained by one project. */
export function createProjectAnalysisCacheOwnerV1(
  budgetBytes = DEFAULT_PROJECT_ANALYSIS_CACHE_BYTES,
): ProjectAnalysisCacheOwnerV1 {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1) {
    throw new TypeError("project analysis cache budget must be a positive safe integer");
  }
  const entries = new Map<string, CacheEntryV1>();
  let retainedBytes = 0;
  let rawBytes = 0;
  let decodedBytes = 0;
  let evictions = 0;
  let pinnedEntries = 0;
  const addBytes = (entry: CacheEntryV1, direction: 1 | -1): void => {
    retainedBytes += direction * entry.bytes;
    if (entry.pinned) pinnedEntries += direction;
    if (entry.class === "raw") rawBytes += direction * entry.bytes;
    else decodedBytes += direction * entry.bytes;
  };
  const remove = (key: string, evict: boolean): void => {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    addBytes(entry, -1);
    if (evict) {
      evictions += 1;
      entry.evict();
    }
  };
  // One pass in LRU order. Restarting the scan per eviction walks the holes that earlier deletions
  // leave at the front of the Map, which is quadratic in the evictions one insert causes.
  const prune = (): void => {
    if (retainedBytes <= budgetBytes) return;
    for (const [key, entry] of entries) {
      if (!entry.pinned) remove(key, true);
      if (retainedBytes <= budgetBytes) return;
    }
  };
  const owner: ProjectAnalysisCacheOwnerV1 = {
    retain(input): void {
      if (!Number.isSafeInteger(input.bytes) || input.bytes < 0) {
        throw new TypeError("project analysis cache entry bytes are invalid");
      }
      remove(input.key, false);
      const entry: CacheEntryV1 = {
        class: input.class,
        bytes: input.bytes,
        evict: input.evict,
        pinned: input.pinned === true,
      };
      entries.set(input.key, entry);
      addBytes(entry, 1);
      prune();
    },
    touch(key): void {
      const entry = entries.get(key);
      if (entry === undefined) return;
      entries.delete(key);
      entries.set(key, entry);
    },
    pin(key): void {
      const entry = entries.get(key);
      if (entry === undefined || entry.pinned) return;
      entry.pinned = true;
      pinnedEntries += 1;
    },
    unpin(key): void {
      const entry = entries.get(key);
      if (entry === undefined) return;
      if (entry.pinned) pinnedEntries -= 1;
      entry.pinned = false;
      prune();
    },
    release(key): void {
      remove(key, false);
    },
    clearClass(cacheClass): void {
      for (const [key, entry] of [...entries]) {
        if (entry.class === cacheClass) remove(key, true);
      }
    },
    status(): ProjectAnalysisCacheStatusV1 {
      return Object.freeze({
        budgetBytes,
        retainedBytes,
        rawBytes,
        decodedBytes,
        entries: entries.size,
        pinnedEntries,
        evictions,
      });
    },
  };
  return Object.freeze(owner);
}
