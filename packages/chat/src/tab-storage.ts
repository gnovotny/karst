// Per-tab memory: values kept in `sessionStorage` for this tab only, such as
// unsent composer text. Every access is guarded: storage can be absent, blocked or throw on access,
// and a view renders the same without it. Plain TS: the Helm panel bundles share it with chat.
//
// An opener-created tab starts with a copy of its opener's sessionStorage, so per-tab values copied
// from the opener must not be read as this tab's. The first access of a page compares this tab's
// id with the opener's: matching ids prove a copy, and the tab gets a fresh id. Each owner names
// its per-tab keys; they are removed at its first access in a copied tab, whichever owner initialized
// first. The page marker is shared by every bundle on the page (the embedded and standalone panels).

/** This tab's id; a copied tab shares its opener's until it gets its own. */
export const TAB_ID_STORAGE_KEY = "karst.tab-id.v1";

const TAB_STORAGE = Symbol.for("karst.tab-storage.v2");

interface TabStorageMarker {
  /** This page's storage was copied from its opener's. */
  readonly cloned: boolean;
  /** Per-tab keys already removed from the copy. */
  readonly cleared: Set<string>;
}

type TabStorageHolder = { [TAB_STORAGE]?: TabStorageMarker };

function openerTabId(): string | null | undefined {
  try {
    if (typeof window === "undefined" || window.opener === null || window.opener === undefined)
      return undefined;
    return (window.opener as Window).sessionStorage.getItem(TAB_ID_STORAGE_KEY);
  } catch {
    // A cross-origin or closed opener cannot supply a comparable tab identity.
    return undefined;
  }
}

function freshTabId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${String(Date.now())}-${String(Math.random())}`;
}

/** This tab's storage with `perTabKeys` removed when it was copied from the opener; null when unavailable. */
function tabStorage(perTabKeys: readonly string[]): Storage | null {
  try {
    const target = globalThis.sessionStorage ?? null;
    if (target === null) return null;
    const holder = globalThis as TabStorageHolder;
    let marker = holder[TAB_STORAGE];
    if (marker === undefined) {
      const ownId = target.getItem(TAB_ID_STORAGE_KEY);
      const openerId = openerTabId();
      // Two matching, established tab identities prove this is a copy. A missing identity may
      // belong to a tab that has its own unsent input, so leave that input intact.
      const cloned =
        ownId !== null && openerId !== null && openerId !== undefined && ownId === openerId;
      if (ownId === null || cloned) target.setItem(TAB_ID_STORAGE_KEY, freshTabId());
      marker = { cloned, cleared: new Set() };
      holder[TAB_STORAGE] = marker;
    }
    if (marker.cloned) {
      for (const key of perTabKeys) {
        if (marker.cleared.has(key)) continue;
        // A refusal returns null: the copied value is never read, and the next access retries.
        target.removeItem(key);
        marker.cleared.add(key);
      }
    }
    return target;
  } catch {
    return null;
  }
}

export interface TabStorage {
  /** Whether `key` can be read now (storage present and not throwing). */
  readable(key: string): boolean;
  read(key: string): string | null;
  /** Writes or, with null, removes `key`. A refusal (quota, privacy mode) keeps the value nowhere. */
  write(key: string, value: string | null): void;
}

/** Tab storage for one owner; `perTabKeys` are its values that belong to this tab only. */
export function createTabStorage(perTabKeys: readonly string[]): TabStorage {
  const keys = Object.freeze([...perTabKeys]);
  return Object.freeze({
    readable(key: string): boolean {
      try {
        return tabStorage(keys)?.getItem(key) !== undefined;
      } catch {
        return false;
      }
    },
    read(key: string): string | null {
      try {
        return tabStorage(keys)?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    write(key: string, value: string | null): void {
      try {
        const target = tabStorage(keys);
        if (target === null) return;
        if (value === null) target.removeItem(key);
        else target.setItem(key, value);
      } catch {
        // Quota, privacy mode or a blocked origin: the value is kept in memory only.
      }
    },
  });
}
