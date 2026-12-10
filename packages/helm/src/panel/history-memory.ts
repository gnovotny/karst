import {
  parseBrowserHistoryRequestV1,
  type BrowserHistoryRequestV1,
} from "@karst/authoring-surface/project-history-browser";

const HISTORY_MEMORY_KEY = "karst.history.panel.v1";

export interface HistoryEditBuffer {
  readonly title: string;
  readonly description: string;
  readonly milestoneId?: string | null;
  /** Version observed when editing began; refresh never silently rebases the edit. */
  readonly baseVersion?: number;
}

export interface HistoryPanelMemory {
  readonly section: "revisions" | "milestones";
  readonly edits: Readonly<Record<string, HistoryEditBuffer>>;
  /** The original request survives an unknown outcome and is replayed with its original ID. */
  readonly pending: BrowserHistoryRequestV1 | null;
  /** Corrupt saved request bytes stay available for copying until the person explicitly discards them. */
  readonly invalidPending: string | null;
}

const emptyHistoryPanelMemory: HistoryPanelMemory = Object.freeze({
  section: "revisions",
  edits: {},
  pending: null,
  invalidPending: null,
});

function storage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function readHistoryPanelMemory(): HistoryPanelMemory {
  try {
    const raw = storage()?.getItem(HISTORY_MEMORY_KEY);
    if (!raw) return emptyHistoryPanelMemory;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return emptyHistoryPanelMemory;
    const row = value as Record<string, unknown>;
    const edits: Record<string, HistoryEditBuffer> = {};
    if (row.edits !== null && typeof row.edits === "object" && !Array.isArray(row.edits)) {
      for (const [key, candidate] of Object.entries(row.edits)) {
        if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
          continue;
        const edit = candidate as Record<string, unknown>;
        if (typeof edit.title !== "string" || typeof edit.description !== "string") continue;
        if (
          edit.milestoneId !== undefined &&
          edit.milestoneId !== null &&
          typeof edit.milestoneId !== "string"
        )
          continue;
        if (
          edit.baseVersion !== undefined &&
          (!Number.isSafeInteger(edit.baseVersion) || (edit.baseVersion as number) < 0)
        )
          continue;
        edits[key] = {
          title: edit.title,
          description: edit.description,
          ...(Object.hasOwn(edit, "milestoneId")
            ? { milestoneId: edit.milestoneId as string | null }
            : {}),
          ...(Object.hasOwn(edit, "baseVersion")
            ? { baseVersion: edit.baseVersion as number }
            : {}),
        };
      }
    }
    let pending: BrowserHistoryRequestV1 | null = null;
    let invalidPending: string | null = null;
    if (row.pending !== null && row.pending !== undefined) {
      try {
        pending = parseBrowserHistoryRequestV1(row.pending);
      } catch {
        invalidPending = JSON.stringify(row.pending);
      }
    }
    if (typeof row.invalidPending === "string") invalidPending = row.invalidPending;
    return {
      section: row.section === "milestones" ? "milestones" : "revisions",
      edits,
      pending,
      invalidPending,
    };
  } catch {
    return emptyHistoryPanelMemory;
  }
}

/** Returns false when a browser refuses persistence, allowing the shell to retain this document. */
export function writeHistoryPanelMemory(memory: HistoryPanelMemory): boolean {
  try {
    const target = storage();
    if (target === null)
      return (
        Object.keys(memory.edits).length === 0 &&
        memory.pending === null &&
        memory.invalidPending === null
      );
    const encoded = JSON.stringify(memory);
    target.setItem(HISTORY_MEMORY_KEY, encoded);
    return target.getItem(HISTORY_MEMORY_KEY) === encoded;
  } catch {
    return (
      Object.keys(memory.edits).length === 0 &&
      memory.pending === null &&
      memory.invalidPending === null
    );
  }
}
