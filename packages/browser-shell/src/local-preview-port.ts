/**
 * The shell's local preview port (visual editor Stage 4, plan §9.4–§9.5, D23–D25): Helm's one
 * channel to preview a literal edit in the editing page. The contract is
 * `@karst/client-runtime/local-preview-port`; this module implements it over the store the
 * shell's bound client library runs.
 *
 * Install. The runtime builds and installs each candidate (`previewLocalCandidateV1`),
 * reached through the bound library namespace, as the agent preview controller reaches its
 * install. Values are coalesced to one install per animation frame, the latest winning (D24); each
 * install is synchronous and bracketed with `change`, as agent previews are. A refused value, a
 * KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE or a thrown install shows the saved page and keeps the session usable; none is a
 * mismatch (LP6).
 *
 * Reconcile (D23). Example: the person commits "Quarterly results" (candidate module `b3:m1`).
 * Release A (another writer's revision) installs, then the reply names release B, then B
 * installs. `commit` records `b3:m1`; A is kept with its unit's module id; the reply matches no
 * kept release, so A is dropped uncompared and the port waits; B matches the reply and its unit's
 * module id is compared: equal is `reconciled`, unequal is `mismatch` (KST_LOCAL_PREVIEW_MISMATCH) and the port is
 * off for the page's lifetime. Matching is `currentProjectObservationBasisV1` of each release's
 * client basis (`versionId`, client image) against the release the reply's saved revision is
 * served as, the Stage 1 join's rule.
 *
 * Comparisons wait in commit order. Helm sends one write at a time, and one outcome per commit,
 * so each outcome belongs to the oldest comparison that has none yet; a comparison waits for its
 * own release after later commits, opens and ends. Example: commit A, its reply names release RA,
 * commit AB, then RA installs: RA is compared with A's candidate, and AB keeps waiting.
 *
 * Order. The runtime tells a candidate's owner it ended from a microtask; a release's
 * notification (`releaseInstalled`) is a later microtask, so `ended` `release` precedes the
 * comparison it allows.
 */
import {
  currentProjectObservationBasisV1,
  type ClientRevisionBootDiagnostic,
  type ObservationProjectReleaseV1,
  type ProjectObservationBasisV1,
} from "@karst/atlas";
import type {
  ClientStore,
  LocalCandidateInputV1,
  LocalCandidateResultV1,
} from "@karst/client-runtime/application-client";
import {
  LOCAL_PREVIEW_PORT_KEY,
  type LocalPreviewEndReasonV1,
  type LocalPreviewEventV1,
  type LocalPreviewPortV1,
  type LocalPreviewRefusalV1,
} from "@karst/client-runtime/local-preview-port";
import type { PageObservationRuntime } from "@karst/client-runtime/page-observation";
import type { LocalLiteralSlotV1, LocalLiteralValueV1 } from "@karst/nf-core";
import type { LocalPreviewStyleReleaseV1, LocalPreviewStylesV1 } from "./local-preview-styles";
import { previewRefusalDiagnosticV1 } from "./preview-controller";

/** What the port uses of the bound client library namespace. */
interface LocalPreviewLibrary {
  readonly installedClientImagePort: {
    current():
      | {
          readonly releaseImageId: string;
          readonly installation: { readonly _$clientStore: ClientStore };
        }
      | undefined;
  };
  interpretedRecordOf(store: ClientStore): string | null;
  previewLocalCandidateV1(store: ClientStore, input: LocalCandidateInputV1): LocalCandidateResultV1;
  endLocalCandidateV1(store: ClientStore): void;
  runningUnitV1(store: ClientStore, modulePath: string): { readonly moduleId: string } | undefined;
}

export interface LocalPreviewPortOptionsV1 {
  /** Run `callback` at the next animation frame; returns its cancel. */
  readonly frame: (callback: () => void) => () => void;
  /** The installed release's `versionId`; undefined while none is installed. */
  readonly versionId: () => `b3:${string}` | undefined;
  /** Brackets each candidate install, which changes the mounted application's DOM. */
  readonly change?: (
    change: { readonly phase: "begin" } | { readonly phase: "end"; readonly committed: boolean },
  ) => void;
  /** Rules for `class` candidates (VE22), against the installed release; absent: unstyled. */
  readonly styles?: {
    readonly styles: LocalPreviewStylesV1;
    readonly release: () => LocalPreviewStyleReleaseV1 | undefined;
  };
  /** The page observation, whose pending output is the candidate's (`nodes`). */
  readonly observation: () => Pick<PageObservationRuntime, "pendingNodes"> | undefined;
  /** Receives a mismatch's diagnostic, for the host. */
  readonly report?: (diagnostic: ClientRevisionBootDiagnostic) => void;
  /** Ending a candidate failed: the store's state is unknown. */
  readonly stopped: (error: unknown) => void;
  /** Where the port is installed; `globalThis` by default. */
  readonly target?: object;
}

export interface LocalPreviewPortControllerV1 {
  readonly port: LocalPreviewPortV1;
  /** A served client library the page bound (`onLibrary`); returns the unbind. */
  bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void;
  /** A release installed (`onReleaseInstalled`): it is kept or compared, and the port follows it. */
  releaseInstalled(): void;
  dispose(): void;
}

/** The mismatch code: the saved release's unit differs from the committed candidate's. */
const LOCAL_PREVIEW_MISMATCH_CODE = "KST_LOCAL_PREVIEW_MISMATCH";

const sameValue = (a: LocalLiteralValueV1, b: LocalLiteralValueV1): boolean =>
  a.kind === b.kind &&
  (a.kind === "number"
    ? Object.is(a.number, (b as typeof a).number)
    : a.kind === "boolean"
      ? a.boolean === (b as typeof a).boolean
      : a.text === (b as typeof a).text);

const isClassSlot = (slot: LocalLiteralSlotV1): boolean =>
  slot.target.kind === "attribute" && slot.target.name === "class";

export function createLocalPreviewPortV1(
  options: LocalPreviewPortOptionsV1,
): LocalPreviewPortControllerV1 {
  const target = (options.target ?? globalThis) as Record<symbol, unknown>;
  const libraries = new Map<LocalPreviewLibrary, number>();
  const listeners = new Set<(event: LocalPreviewEventV1) => void>();
  /** Set by a mismatch: open refuses with it for the rest of the page's lifetime. */
  let off: ClientRevisionBootDiagnostic | undefined;
  let session: { readonly slot: LocalLiteralSlotV1; readonly modulePath: string } | undefined;
  /** The latest value not yet installed, and its frame's cancel. */
  let pending: { readonly value: LocalLiteralValueV1 | null } | undefined;
  let cancelFrame: (() => void) | undefined;
  let candidate:
    | {
        readonly token: object;
        readonly value: LocalLiteralValueV1;
        readonly moduleId: string;
        readonly library: LocalPreviewLibrary;
        readonly store: ClientStore;
      }
    | undefined;
  /** The style registry key of the candidates since the last end; their rules go when it ends. */
  let styleKey: object | undefined;
  /**
   * Committed candidates awaiting comparison, oldest first. Each keeps every release installed
   * since its commit until its outcome names the saved one (`awaiting`), then waits for that one.
   * `moduleId` is undefined when the commit installed nothing: its outcome is consumed, nothing
   * is compared. `token` names the committed candidate, which a non-saved outcome ends.
   */
  interface Comparison {
    readonly modulePath: string;
    readonly moduleId: string | undefined;
    readonly token: object | undefined;
    replied: boolean;
    kept: { readonly basis: ProjectObservationBasisV1; readonly moduleId?: string }[];
    awaiting?: ObservationProjectReleaseV1;
  }
  let comparisons: Comparison[] = [];
  let epoch = 0;
  let disposed = false;

  const emit = (event: LocalPreviewEventV1): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        /* a listener's failure stays its own */
      }
    }
  };
  /** The bound library whose store runs an application NF record, and that store. */
  const running = ():
    | {
        readonly library: LocalPreviewLibrary;
        readonly store: ClientStore;
        readonly releaseImageId: string;
      }
    | undefined => {
    for (const library of libraries.keys()) {
      const installed = library.installedClientImagePort.current();
      if (installed === undefined) continue;
      const store = installed.installation._$clientStore;
      if (library.interpretedRecordOf(store) !== null)
        return { library, store, releaseImageId: installed.releaseImageId };
    }
    return undefined;
  };
  /** The port is on the page exactly while it runs an application NF record. */
  const sync = (): void => {
    if (!disposed && running() !== undefined) target[LOCAL_PREVIEW_PORT_KEY] = port;
    else if (target[LOCAL_PREVIEW_PORT_KEY] === port) delete target[LOCAL_PREVIEW_PORT_KEY];
  };
  const unstyle = (): void => {
    if (styleKey === undefined) return;
    const key = styleKey;
    styleKey = undefined;
    options.styles?.styles.end(key);
  };
  const cancelPending = (): void => {
    pending = undefined;
    cancelFrame?.();
    cancelFrame = undefined;
  };
  /** End the open candidate on the port's own account (the runtime's listener ignores `ended`). */
  const dropCandidate = (): boolean => {
    if (candidate === undefined) return false;
    const { library, store } = candidate;
    candidate = undefined;
    unstyle();
    try {
      library.endLocalCandidateV1(store);
    } catch (error) {
      options.stopped(error);
    }
    return true;
  };
  const endCandidate = (reason: LocalPreviewEndReasonV1): void => {
    if (dropCandidate()) emit({ kind: "ended", reason });
  };
  const install = (value: LocalLiteralValueV1): void => {
    const open = session!;
    const now = running();
    if (now === undefined) {
      // The store it was installed in may still paint it: end it there.
      dropCandidate();
      const refusal: LocalPreviewRefusalV1 = {
        reason: "not-running",
        detail: "the page runs no saved NF record",
      };
      emit({ kind: "ended", reason: "refused", refusal });
      return;
    }
    const token = {};
    const onAbort = (reason: string): void => {
      // `replaced` and `ended` are this port's own installs and ends, already accounted for. The
      // runtime calls this from a microtask, after the release or install that aborted it.
      if (reason === "replaced" || reason === "ended" || candidate?.token !== token) return;
      candidate = undefined;
      unstyle();
      emit({ kind: "ended", reason: reason as LocalPreviewEndReasonV1 });
    };
    let result: LocalCandidateResultV1 | undefined;
    let failure: unknown;
    options.change?.({ phase: "begin" });
    try {
      result = now.library.previewLocalCandidateV1(now.store, {
        epoch: `local-${++epoch}`,
        modulePath: open.modulePath,
        slot: open.slot,
        value,
        onAbort,
      });
    } catch (error) {
      failure = error;
    } finally {
      options.change?.({ phase: "end", committed: result?.kind === "installed" });
    }
    if (result?.kind === "installed") {
      candidate = { token, value, moduleId: result.moduleId, ...now };
      emit({ kind: "installed", moduleId: result.moduleId });
      const release = options.styles?.release();
      if (isClassSlot(open.slot) && value.kind === "string" && release !== undefined) {
        styleKey ??= {};
        void options.styles!.styles.style(styleKey, value.text.split(/\s+/u), release);
      }
      return;
    }
    // Every other outcome leaves no local candidate open: the runtime ended it first.
    candidate = undefined;
    unstyle();
    if (result === undefined) {
      emit({ kind: "failed", diagnostic: previewRefusalDiagnosticV1(failure) });
    } else if (result.kind === "unsupported") {
      const { code, fault, reason, repair } = result.diagnostic;
      emit({
        kind: "failed",
        diagnostic: Object.freeze({
          code,
          fault,
          repairId: repair.id,
          message: `${code} ${reason}: ${(repair.params as { readonly detail?: string }).detail ?? ""}`,
          params: Object.freeze({ ...repair.params }) as ClientRevisionBootDiagnostic["params"],
        }),
      });
    } else {
      emit({
        kind: "ended",
        reason: "refused",
        refusal: { reason: result.reason, detail: result.detail },
      });
    }
  };
  const flush = (): void => {
    cancelFrame = undefined;
    const next = pending;
    pending = undefined;
    if (next === undefined || session === undefined || off !== undefined) return;
    if (next.value === null) endCandidate("no-value");
    else if (candidate === undefined || !sameValue(candidate.value, next.value))
      install(next.value);
  };
  const compare = (comparison: Comparison, savedModuleId: string | undefined): void => {
    const { modulePath } = comparison;
    const moduleId = comparison.moduleId!;
    comparisons = comparisons.filter((other) => other !== comparison);
    if (savedModuleId === moduleId) {
      emit({ kind: "reconciled", moduleId });
      return;
    }
    const diagnostic: ClientRevisionBootDiagnostic = Object.freeze({
      code: LOCAL_PREVIEW_MISMATCH_CODE,
      fault: "system",
      repairId: "report-system-fault",
      message: `local preview of ${modulePath} built module ${moduleId}; the saved release runs ${savedModuleId ?? "no unit there"}`,
      params: Object.freeze({
        modulePath,
        candidateModuleId: moduleId,
        savedModuleId: savedModuleId ?? "absent",
      }),
    });
    off = diagnostic;
    comparisons = [];
    cancelPending();
    endCandidate("ended");
    session = undefined;
    try {
      options.report?.(diagnostic);
    } catch {
      /* reporting never fails the page */
    }
    emit({ kind: "mismatch", diagnostic });
  };

  const port: LocalPreviewPortV1 = {
    open(slot: LocalLiteralSlotV1, modulePath: string) {
      if (off !== undefined) return Object.freeze({ opened: false as const, diagnostic: off });
      cancelPending();
      endCandidate("ended");
      session = { slot, modulePath };
      return Object.freeze({ opened: true as const });
    },
    value(value: LocalLiteralValueV1 | null) {
      if (off !== undefined || session === undefined) return;
      pending = { value };
      cancelFrame ??= options.frame(flush);
    },
    commit(value: LocalLiteralValueV1) {
      if (off !== undefined) return;
      cancelPending();
      if (session !== undefined && (candidate === undefined || !sameValue(candidate.value, value)))
        install(value);
      // Every commit waits for its outcome, so later outcomes pair with their own commits.
      const shown = candidate !== undefined && sameValue(candidate.value, value);
      comparisons.push({
        modulePath: session?.modulePath ?? "",
        moduleId: shown ? candidate!.moduleId : undefined,
        token: shown ? candidate!.token : undefined,
        replied: false,
        kept: [],
      });
    },
    outcome(outcome) {
      if (off !== undefined) return;
      const comparison = comparisons.find((row) => !row.replied);
      if (outcome.outcome !== "saved") {
        if (comparison !== undefined)
          comparisons = comparisons.filter((other) => other !== comparison);
        // The write did not save: its candidate must not stay on screen.
        if (comparison === undefined || candidate?.token === comparison.token)
          endCandidate("outcome");
        return;
      }
      if (comparison === undefined) return;
      comparison.replied = true;
      if (comparison.moduleId === undefined) {
        comparisons = comparisons.filter((other) => other !== comparison);
        return;
      }
      const saved = comparison.kept.find((kept) =>
        currentProjectObservationBasisV1(kept.basis, outcome.release),
      );
      if (saved !== undefined) compare(comparison, saved.moduleId);
      else {
        comparison.kept = [];
        comparison.awaiting = outcome.release;
      }
    },
    end() {
      cancelPending();
      endCandidate("ended");
      session = undefined;
    },
    nodes(site) {
      if (candidate === undefined) return Object.freeze([]);
      return options.observation()?.pendingNodes(site) ?? Object.freeze([]);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  Object.freeze(port);

  return Object.freeze({
    port,
    bindLibrary(namespace: Readonly<Record<string, unknown>>): () => void {
      if (
        typeof namespace.previewLocalCandidateV1 !== "function" ||
        typeof namespace.endLocalCandidateV1 !== "function" ||
        typeof namespace.runningUnitV1 !== "function" ||
        typeof namespace.interpretedRecordOf !== "function" ||
        namespace.installedClientImagePort === undefined
      )
        return () => undefined;
      const library = namespace as unknown as LocalPreviewLibrary;
      libraries.set(library, (libraries.get(library) ?? 0) + 1);
      sync();
      let bound = true;
      return () => {
        if (!bound) return;
        bound = false;
        const count = libraries.get(library)!;
        if (count > 1) {
          libraries.set(library, count - 1);
          return;
        }
        if (candidate?.library === library) endCandidate("ended");
        libraries.delete(library);
        sync();
      };
    },
    releaseInstalled() {
      sync();
      if (comparisons.length === 0) return;
      const now = running();
      const versionId = options.versionId();
      if (now === undefined || versionId === undefined) return;
      const basis: ProjectObservationBasisV1 = Object.freeze({
        kind: "project",
        versionId,
        clientImageId: now.releaseImageId as `b3:${string}`,
      });
      // A fresh release (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE) re-renders its slots in its commit, before this notification,
      // so the running unit is the release's: undefined means it runs no unit at the path.
      for (const comparison of [...comparisons]) {
        if (comparison.moduleId === undefined) continue;
        const moduleId = now.library.runningUnitV1(now.store, comparison.modulePath)?.moduleId;
        if (comparison.awaiting === undefined)
          comparison.kept.push(moduleId === undefined ? { basis } : { basis, moduleId });
        else if (currentProjectObservationBasisV1(basis, comparison.awaiting))
          compare(comparison, moduleId);
        if (off !== undefined) return;
      }
    },
    dispose() {
      disposed = true;
      cancelPending();
      endCandidate("disposed");
      session = undefined;
      comparisons = [];
      sync();
    },
  });
}
