/**
 * The Projection tab's state: the graph at the accepted head, the one selection the outline and the
 * graph view share, node detail per node, and the repairs being saved. The outline and the graph
 * view read and write the same store.
 *
 * State lives in plain fields; one version signal tells readers it changed, so every decision reads
 * the current value even before Solid flushes a write. The selection has its own signal, so a graph
 * view that reads it reruns only when the selection changes.
 *
 * - **Refresh.** A history status whose `latest` differs from the graph's basis reads the graph
 *   again while the tab is visible; a hidden tab reads on its next show. A save, a stale basis and an
 *   unknown write outcome read it at once. A reload keeps the selection while the node exists.
 * - **Detail** is read per node at the accepted head and cleared when the graph's basis moves. A
 *   read answered at another basis than the graph's, or refused KST_SOURCE_TARGET_STALE (a cursor from an older
 *   basis), reads the graph again, which clears the detail and reads it at the new basis. The
 *   selected node's later pages are read on request (`loadMoreDetail`); a node asked for with
 *   `readFully` (the Structure view's nodes) reads every page. Clearing drops every pending page,
 *   so a page of the old basis never joins a node read at the new one; the reader asks again.
 * - **Repairs.** One save at a time. Each click is a new `requestId`; Retry after an unknown outcome
 *   resends the same request, so the service answers the stored result instead of saving twice. A
 *   stale basis (KST_SOURCE_TARGET_STALE) reads the graph again and keeps the row's choice. A save that asks for
 *   confirmation saved nothing and shows what it asks. A reasons-only one is confirmed by sending
 *   the same basis and operations again with `confirmation` under a new `requestId`; misfits or
 *   rename questions show as a refusal.
 */
import type {
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import { createSignal, type Accessor } from "solid-js";

import type {
  ApplicationProjectionConfirmationV1,
  ApplicationProjectionGraphReplyV1,
  ApplicationProjectionWriteRequestV1,
} from "../projection-protocol";
import type { AcceptedStatusSource } from "@karst/client-runtime/karstbox-bridge";
import { applicationDiagnosticsText } from "./application-channel";
import { projectionConfirmationText, type ProjectionChannel } from "./projection-channel";
import {
  acceptKey,
  buildProjectionOutline,
  indexProjectionGraph,
  keptSelection,
  projectionBasisKey,
  projectionRepairRows,
  PROJECTION_STALE_CODE,
  type ProjectionIndex,
  type ProjectionOperation,
  type ProjectionOutline,
  type ProjectionRepairRow,
} from "./projection-model";
import { structureConfirmationReasonsOnlyV1 } from "./structure-gesture";

/** One graph read and what both views derive from it. */
export interface ProjectionView {
  readonly reply: ApplicationProjectionGraphReplyV1;
  /** `acceptedRevisionId/acceptedRecordId` of the basis, as history status names it. */
  readonly key: string | null;
  readonly index: ProjectionIndex;
  readonly outline: ProjectionOutline;
  readonly repairs: readonly ProjectionRepairRow[];
}

type ProjectionLoad =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly view: ProjectionView }
  | { readonly phase: "unavailable" }
  | { readonly phase: "failed"; readonly message: string };

export type ProjectionDetail =
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly message: string }
  | {
      readonly phase: "ready";
      readonly detail: ApplicationNodeDetailV1;
      readonly more: "idle" | "loading" | { readonly failed: string };
    };

/** A repair row's save. `choice` is the select's value, kept through a refusal or a stale basis. */
type ProjectionRepairState =
  | { readonly phase: "saving"; readonly choice?: string }
  | { readonly phase: "refused"; readonly message: string; readonly choice?: string }
  | { readonly phase: "stale"; readonly choice?: string }
  | {
      readonly phase: "unknown";
      readonly message: string;
      readonly choice?: string;
      readonly request: ApplicationProjectionWriteRequestV1;
    }
  /** Nothing saved: a reasons-only confirmation of `request`, answered by `confirmRepair`. */
  | {
      readonly phase: "confirm";
      readonly message: string;
      readonly choice?: string;
      readonly request: ApplicationProjectionWriteRequestV1;
      readonly confirmation: ApplicationProjectionConfirmationV1;
    }
  | { readonly phase: "unchanged" };

export interface ProjectionStore {
  /** The transport the store reads and saves through; the Structure view and inspector share it. */
  readonly channel: ProjectionChannel;
  readonly load: Accessor<ProjectionLoad>;
  /** The graph shown, kept while a later read fails. */
  readonly view: Accessor<ProjectionView | null>;
  /** Why the shown graph may be out of date: a later read failed. */
  readonly notice: Accessor<string | null>;
  /** The one selection of the outline and the graph view. */
  readonly selected: Accessor<ApplicationNodeIdV1 | null>;
  /**
   * Select a node (its detail is read), or nothing with null. A node the graph does not hold, or any
   * node before the graph is read, keeps the current selection and returns false: the caller says so.
   */
  select(node: ApplicationNodeIdV1 | null): boolean;
  detail(node: ApplicationNodeIdV1): ProjectionDetail | undefined;
  /** Read the next page of a node's edges, elements and values. */
  loadMoreDetail(node: ApplicationNodeIdV1): void;
  /**
   * Read a node's detail to its last page without selecting it. A node the graph does not hold, or
   * any node before the graph is read, returns false. A failed read stays failed until `retryDetail`.
   * Asking again for a node being read, or read, does nothing.
   */
  readFully(node: ApplicationNodeIdV1): boolean;
  /** Read a failed node, or its failed page, again. */
  retryDetail(node: ApplicationNodeIdV1): void;
  repairState(key: string): ProjectionRepairState | undefined;
  /** Whether a repair is being saved: the others wait. */
  readonly saving: Accessor<boolean>;
  /** Save `operations` for repair row `key` (a diagnostic's key, or `acceptKey`) against the shown basis. */
  repair(key: string, operations: readonly ProjectionOperation[], choice?: string): void;
  /** Resend a repair whose outcome is unknown, with the same request. */
  retryRepair(key: string): void;
  /** Confirm a repair's reasons: its basis and operations again with `confirmation`, under a new request id. */
  confirmRepair(key: string): void;
  /** Read the graph now. */
  refresh(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

export interface ProjectionStoreOptions {
  readonly channel: ProjectionChannel;
  /** History status; without one the graph is read on creation, a save and a show. */
  readonly status?: AcceptedStatusSource;
  readonly visible?: boolean;
  readonly requestId?: () => string;
}

const randomRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ??
  `projection-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function createProjectionStore(options: ProjectionStoreOptions): ProjectionStore {
  const { channel } = options;
  const requestId = options.requestId ?? randomRequestId;
  const [version, setVersion] = createSignal(0);
  const changed = (): void => {
    setVersion((value) => value + 1);
  };
  const tracked =
    <T>(read: () => T): Accessor<T> =>
    () => {
      version();
      return read();
    };

  let load: ProjectionLoad = { phase: "loading" };
  let view: ProjectionView | null = null;
  let notice: string | null = null;
  let selected: ApplicationNodeIdV1 | null = null;
  const [selectedSignal, setSelectedSignal] = createSignal<ApplicationNodeIdV1 | null>(null);
  const setSelected = (next: ApplicationNodeIdV1 | null): void => {
    selected = next;
    setSelectedSignal(next);
  };
  /** A detail read answered at another basis: the next graph read clears and rereads detail even if the basis did not move. */
  let detailStale = false;
  let details = new Map<ApplicationNodeIdV1, ProjectionDetail>();
  /** Nodes whose every page is read (`readFully`); cleared with the detail. */
  let full = new Set<ApplicationNodeIdV1>();
  /** Nodes left loading by a read at another basis, until the graph is read again. */
  let awaitingGraph = new Set<ApplicationNodeIdV1>();
  const repairs = new Map<string, ProjectionRepairState>();
  let visible = options.visible ?? true;
  let disposed = false;
  /** The latest accepted revision history status named; undefined before the first status. */
  let latest: string | null | undefined;
  /** A read is wanted regardless of status: the first one, a save, a stale basis, `refresh()`. */
  let forced = true;
  let reading: Promise<void> | null = null;

  const viewKey = (): string | null | undefined => (view === null ? undefined : view.key);
  const behind = (): boolean =>
    forced || view === null || (latest !== undefined && latest !== viewKey());

  const apply = (reply: ApplicationProjectionGraphReplyV1): void => {
    const index = indexProjectionGraph(reply.graph);
    const key = projectionBasisKey(reply.basis);
    const moved = view === null || view.key !== key;
    const repairRows = projectionRepairRows(index, reply.areaDiagnostics);
    view = { reply, key, index, outline: buildProjectionOutline(index), repairs: repairRows };
    load = { phase: "ready", view };
    notice = null;
    const kept = keptSelection(index, selected);
    if (kept !== selected) setSelected(kept);
    // A row's state lasts while its row does. A save in flight stays to settle; one of unknown outcome
    // stays until the basis moves, since its save may be what removed the row.
    const keys = new Set<string>([
      ...repairRows.map((row) => row.key),
      ...reply.graph.rows
        .filter((row) => row.areaInferred !== undefined)
        .map((row) => acceptKey(row.id)),
    ]);
    for (const [key, state] of [...repairs]) {
      if (state.phase === "saving") continue;
      if (!keys.has(key) && (state.phase !== "unknown" || moved)) repairs.delete(key);
      else if (state.phase === "unchanged" && moved) repairs.delete(key);
    }
    awaitingGraph = new Set();
    if (moved || detailStale) {
      detailStale = false;
      clearDetails();
      if (selected !== null) void readDetail(selected);
    }
  };

  const readGraph = async (): Promise<boolean> => {
    const reply = await channel.graph();
    if (disposed) return false;
    if (reply.kind === "served") {
      apply(reply.value);
      changed();
      return true;
    }
    const text =
      reply.kind === "unavailable"
        ? null
        : reply.kind === "refused"
          ? applicationDiagnosticsText(reply.diagnostics)
          : reply.message;
    if (view === null)
      load = text === null ? { phase: "unavailable" } : { phase: "failed", message: text };
    else
      notice =
        text === null
          ? "The projection service is not available; the graph shown may be out of date."
          : `The graph shown may be out of date: ${text}`;
    // A detail waiting on this read fails, so Retry can read it again.
    for (const node of awaitingGraph) {
      if (details.get(node)?.phase === "loading")
        details.set(node, {
          phase: "failed",
          message: text ?? "The projection service is not available.",
        });
    }
    awaitingGraph = new Set();
    changed();
    return false;
  };

  /** Reads until the graph is at the latest status seen during the read, or a forced read is done. */
  const kick = (): void => {
    if (reading !== null || disposed || !visible || !behind()) return;
    reading = (async () => {
      try {
        let again: boolean;
        do {
          const before = latest;
          forced = false;
          const ok = await readGraph();
          again = ok && !disposed && (forced || (latest !== before && latest !== viewKey()));
        } while (again);
      } finally {
        reading = null;
      }
    })();
  };

  let detailEpoch = 0;
  const readDetail = async (node: ApplicationNodeIdV1, more = false): Promise<void> => {
    const epoch = detailEpoch;
    const current = details.get(node);
    const continuation =
      more && current?.phase === "ready" ? current.detail.continuation : undefined;
    if (more && continuation === undefined) return;
    details.set(
      node,
      current?.phase === "ready" && more ? { ...current, more: "loading" } : { phase: "loading" },
    );
    changed();
    // The Structure and Information panels show every list and the instance's fills.
    const reply = await channel.read(
      continuation ?? { node, elements: true, values: true, locals: true, fills: true },
    );
    if (disposed || epoch !== detailEpoch || details.get(node) === undefined) return;
    const otherBasis =
      reply.kind === "served"
        ? projectionBasisKey(reply.value.basis) !== viewKey()
        : reply.kind === "refused" &&
          reply.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE);
    if (otherBasis) {
      details.set(node, { phase: "loading" });
      awaitingGraph.add(node);
      detailStale = true;
      forced = true;
      changed();
      kick();
      return;
    }
    const failure =
      reply.kind === "served"
        ? reply.value.result.outcome === "read"
          ? null
          : `the read answered ${reply.value.result.outcome}`
        : reply.kind === "refused"
          ? applicationDiagnosticsText(reply.diagnostics)
          : reply.kind === "unknown"
            ? reply.message
            : "The projection service is not available.";
    const before = details.get(node);
    if (failure !== null || reply.kind !== "served") {
      details.set(
        node,
        more && before?.phase === "ready"
          ? { ...before, more: { failed: failure! } }
          : { phase: "failed", message: failure! },
      );
    } else {
      const page = reply.value.result as ApplicationNodeDetailV1;
      if (more && before?.phase === "ready") {
        const { continuation: _done, ...prior } = before.detail;
        details.set(node, {
          phase: "ready",
          more: "idle",
          detail: {
            ...prior,
            edges: [...prior.edges, ...page.edges],
            ...(prior.elements === undefined && page.elements === undefined
              ? {}
              : { elements: [...(prior.elements ?? []), ...(page.elements ?? [])] }),
            ...(prior.values === undefined && page.values === undefined
              ? {}
              : { values: [...(prior.values ?? []), ...(page.values ?? [])] }),
            ...(prior.locals === undefined && page.locals === undefined
              ? {}
              : { locals: [...(prior.locals ?? []), ...(page.locals ?? [])] }),
            ...(page.continuation === undefined ? {} : { continuation: page.continuation }),
          },
        });
      } else details.set(node, { phase: "ready", detail: page, more: "idle" });
      if (full.has(node) && page.continuation !== undefined) {
        changed();
        void readDetail(node, true);
        return;
      }
    }
    changed();
  };
  const clearDetails = (): void => {
    detailEpoch += 1;
    details = new Map();
    full = new Set();
    awaitingGraph = new Set();
  };

  const send = async (
    key: string,
    request: ApplicationProjectionWriteRequestV1,
    choice: string | undefined,
  ): Promise<void> => {
    const kept = choice === undefined ? {} : { choice };
    repairs.set(key, { phase: "saving", ...kept });
    changed();
    const reply = await channel.write(request);
    if (disposed) return;
    if (reply.kind === "served") {
      if (reply.value.outcome === "unchanged") repairs.set(key, { phase: "unchanged" });
      else if (reply.value.outcome === "confirmation-required") {
        const { confirmation } = reply.value;
        const message = projectionConfirmationText(confirmation);
        repairs.set(
          key,
          structureConfirmationReasonsOnlyV1(confirmation)
            ? { phase: "confirm", message, request, confirmation, ...kept }
            : { phase: "refused", message, ...kept },
        );
      } else {
        repairs.delete(key);
        forced = true;
      }
    } else if (
      reply.kind === "refused" &&
      reply.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE)
    ) {
      repairs.set(key, { phase: "stale", ...kept });
      forced = true;
    } else if (reply.kind === "refused") {
      repairs.set(key, {
        phase: "refused",
        message: applicationDiagnosticsText(reply.diagnostics),
        ...kept,
      });
    } else if (reply.kind === "unknown") {
      repairs.set(key, { phase: "unknown", message: reply.message, request, ...kept });
      forced = true;
    } else
      repairs.set(key, {
        phase: "refused",
        message: "The projection service is not available.",
        ...kept,
      });
    changed();
    kick();
  };
  const saving = (): boolean => [...repairs.values()].some((state) => state.phase === "saving");

  const unsubscribe =
    options.status?.subscribe((status) => {
      latest =
        status.latest === null
          ? null
          : `${status.latest.acceptedRevisionId}/${status.latest.acceptedRecordId}`;
      kick();
    }) ?? (() => {});
  kick();

  return {
    channel,
    load: tracked(() => load),
    view: tracked(() => view),
    notice: tracked(() => notice),
    selected: selectedSignal,
    select(node) {
      if (node !== null && view?.index.rows.has(node) !== true) return false;
      if (node === selected) return true;
      setSelected(node);
      if (node !== null && details.get(node) === undefined) void readDetail(node);
      return true;
    },
    detail: (node) => {
      version();
      return details.get(node);
    },
    loadMoreDetail(node) {
      const entry = details.get(node);
      if (entry?.phase === "ready" && entry.more !== "loading") void readDetail(node, true);
    },
    readFully(node) {
      if (view?.index.rows.has(node) !== true) return false;
      if (full.has(node)) return true;
      full.add(node);
      const entry = details.get(node);
      if (entry === undefined) void readDetail(node);
      else if (
        entry.phase === "ready" &&
        entry.more === "idle" &&
        entry.detail.continuation !== undefined
      )
        void readDetail(node, true);
      return true;
    },
    retryDetail(node) {
      const entry = details.get(node);
      if (entry?.phase === "failed") void readDetail(node);
      else if (entry?.phase === "ready" && typeof entry.more === "object")
        void readDetail(node, true);
    },
    repairState: (key) => {
      version();
      return repairs.get(key);
    },
    saving: tracked(saving),
    repair(key, operations, choice) {
      if (disposed || view === null || operations.length === 0 || saving()) return;
      void send(key, { requestId: requestId(), basis: view.reply.basis, operations }, choice);
    },
    retryRepair(key) {
      const state = repairs.get(key);
      if (disposed || state?.phase !== "unknown" || saving()) return;
      void send(key, state.request, state.choice);
    },
    confirmRepair(key) {
      const state = repairs.get(key);
      if (disposed || state?.phase !== "confirm" || saving()) return;
      const { basis, operations } = state.request;
      const { assessmentId, reasons } = state.confirmation;
      void send(
        key,
        {
          requestId: requestId(),
          basis,
          operations,
          confirmation: { assessmentId, reasons: reasons as readonly [string, ...string[]] },
        },
        state.choice,
      );
    },
    refresh() {
      forced = true;
      kick();
    },
    setVisible(next) {
      visible = next;
      kick();
    },
    dispose() {
      disposed = true;
      unsubscribe();
      clearDetails();
    },
  };
}
