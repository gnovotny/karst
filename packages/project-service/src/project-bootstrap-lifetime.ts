/**
 * Gateway half of one issued bootstrap lifetime (`docs/specs/client-delivery.md#server-rendering`).
 *
 * Problem: gateway handlers used to read the mutable `active` release per request. The agent
 * promotes on almost every edit, so a document issued for A routinely sees B promote before A's
 * first module fetch, query attachment or installation report; those exchanges then resolved
 * against B (or were refused), stranding the page.
 *
 * A lifetime binds one attempt to the browser client it was issued to, the exact release and
 * promotion cursor selected for it, and the host lease that retains A's resources. Handlers resolve
 * an attempt-scoped exchange to the lifetime's release instead of `active`. Promotion never retires
 * a lifetime; `reset()`, a deadline, a failure, cancellation or host loss does.
 *
 * ```text
 * issued ─render→ rendering ─shell→ streaming ─terminal→ document-complete ─installed@cursor→ transferred
 *   │               └───────────────document────────────────┘
 *   └───────────────┴──────────────┴─────────────────────────┴── failed | cancelled | expired | retired
 * ```
 *
 * Deadlines (host constants, injected clock): the render deadline, 30 s from issue until document
 * completion. The host enforces it from the remaining budget the gateway sends (`renderBudgetMs`);
 * the gateway's own timer is a backstop a grace after it, which also bounds a slow reader of a
 * streamed document. The retention deadline, 60 s from document completion until transfer. An
 * unclaimed reload target waits the retention deadline for its document. Terminal lifetimes are remembered (bounded) so a late exchange refuses with
 * its own code rather than `not-issued`.
 *
 * Recovery correlation: an SSR document's failed fragments are recorded at document
 * completion. Each accepts exactly one browser recovery report until the retention deadline, measured
 * from document completion, also after the attempt transferred and after a promotion. A terminal
 * lifetime accepts none. When the window closes (deadline, terminal transition or reset) every
 * fragment still without a report is handed to `unconfirmed` once.
 */
import type {
  ProjectBrowserClientIdV1,
  ProjectBrowserCursorV1,
  ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  ownBootstrapAttemptIdV1,
  type BootstrapAttemptIdV1,
  type BootstrapDiagnosticV1,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  UI_BOOTSTRAP_RENDER_DEADLINE_MS,
  UI_BOOTSTRAP_RETENTION_MS,
  uiBootstrapAttemptRefused,
  uiBootstrapRecoveryRefused,
  uiBootstrapReloadTargetUnavailable,
  uiBootstrapRenderDeadline,
  uiBootstrapRetentionExpired,
  type UiBootstrapFailedFragmentV1,
} from "@karst/app-host/ui-bootstrap-protocol";

import type { ProjectPromotionRecord } from "./project-promotion.js";
import type { BoundProjectPublication } from "./publication-store.js";

/** The gateway's exact release selection (its `ActiveRelease`). */
export interface ProjectBootstrapRelease {
  readonly record: ProjectPromotionRecord;
  readonly publication: BoundProjectPublication;
  readonly release: ProjectBrowserReleaseV1;
}

export interface ProjectBootstrapClock {
  now(): number;
  /** Run `callback` after `delayMs`; returns a cancel function. */
  schedule(delayMs: number, callback: () => void): () => void;
}

export const systemProjectBootstrapClock: ProjectBootstrapClock = Object.freeze({
  now: () => Date.now(),
  schedule(delayMs: number, callback: () => void): () => void {
    const timer = setTimeout(callback, delayMs);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
});

export type ProjectBootstrapLifetimeState =
  | "issued"
  | "rendering"
  /** The shell was sent; the response streams until its terminal carrier. */
  | "streaming"
  | "document-complete"
  | "transferred"
  | "failed"
  | "cancelled"
  | "expired"
  | "retired";

export type ProjectBootstrapLifetimeKind = "document" | "reload-target";

const TERMINAL = new Set<ProjectBootstrapLifetimeState>([
  "failed",
  "cancelled",
  "expired",
  "retired",
]);
const REMEMBERED = 1024;
const PROJECT_RELOAD_TARGETS_MAX = 8;
/**
 * The gateway's render-deadline backstop runs this long after the deadline, so the host's own
 * deadline answer (KST_SSR_RENDER_TIMEOUT before
 * the shell, the `deadline` terminal after it) arrives first. A document still not complete at the
 * backstop (a host that stopped answering, or a reader too slow to take the streamed bytes) is
 * closed and its lifetime expires with KST_SSR_RENDER_TIMEOUT.
 */
const PROJECT_BOOTSTRAP_RENDER_GRACE_MS = 5_000;

/** One failed fragment awaiting (or holding) its browser recovery report. */
interface RecoveryEntry {
  readonly fragment: UiBootstrapFailedFragmentV1;
  outcome: "outstanding" | "recovered";
}

export class ProjectBootstrapLifetime {
  readonly attemptId: BootstrapAttemptIdV1;
  /** The user it was issued to, null signed out. */
  readonly userId: string | null;
  readonly kind: ProjectBootstrapLifetimeKind;
  readonly selected: ProjectBootstrapRelease;
  readonly cursor: ProjectBrowserCursorV1;
  /** The browser client the attempt is issued to; a reload target rebinds once, to its document. */
  clientId: ProjectBrowserClientIdV1;
  /** Programme image the host lease pinned, when the host reported it (reload targets). */
  readonly releaseImageId: string | undefined;
  /** The exact document URL a UI recovery or handoff reservation is bound to. */
  readonly url: Readonly<{ pathname: string; search: string }> | undefined;
  #state: ProjectBootstrapLifetimeState = "issued";
  #claimed = false;
  /** Clock time at which the render deadline ends; set when the render deadline is armed. */
  #renderDeadlineAt: number | undefined;
  #refusal: BootstrapDiagnosticV1 | undefined;
  #cancelTimer: (() => void) | undefined;
  readonly #abort = new AbortController();
  readonly #recoveries = new Map<string, RecoveryEntry>();
  #recoveryOpen = false;
  #cancelRecoveryTimer: (() => void) | undefined;

  constructor(input: {
    readonly attemptId: BootstrapAttemptIdV1;
    readonly kind: ProjectBootstrapLifetimeKind;
    readonly clientId: ProjectBrowserClientIdV1;
    readonly selected: ProjectBootstrapRelease;
    readonly cursor: ProjectBrowserCursorV1;
    readonly userId: string | null;
    readonly releaseImageId?: string;
    readonly url?: Readonly<{ pathname: string; search: string }>;
  }) {
    this.userId = input.userId;
    this.attemptId = input.attemptId;
    this.kind = input.kind;
    this.clientId = input.clientId;
    this.selected = input.selected;
    this.cursor = input.cursor;
    this.releaseImageId = input.releaseImageId;
    this.url = input.url;
  }

  get state(): ProjectBootstrapLifetimeState {
    return this.#state;
  }
  get release(): ProjectBrowserReleaseV1 {
    return this.selected.release;
  }
  get record(): ProjectPromotionRecord {
    return this.selected.record;
  }
  /** Holds A's resources: not terminal and not yet transferred to the installed browser. */
  get live(): boolean {
    return !TERMINAL.has(this.#state) && this.#state !== "transferred";
  }
  get terminal(): boolean {
    return TERMINAL.has(this.#state);
  }
  /** A reload target whose document has been issued. */
  get claimed(): boolean {
    return this.#claimed;
  }
  /** Aborted on every terminal transition (render-deadline expiry cancels the host render). */
  get signal(): AbortSignal {
    return this.#abort.signal;
  }
  /** The code a late exchange of a terminal lifetime refuses with. */
  get refusal(): BootstrapDiagnosticV1 | undefined {
    return this.#refusal;
  }
  /** Failed fragments still accept a browser recovery report. */
  get recoveryOpen(): boolean {
    return this.#recoveryOpen;
  }
  /** @internal */ get _renderDeadlineAt(): number | undefined {
    return this.#renderDeadlineAt;
  }
  /** @internal */ _armRender(at: number, cancel: () => void): void {
    this.#renderDeadlineAt = at;
    this._arm(cancel);
  }

  /** @internal */ _openRecovery(
    fragments: readonly UiBootstrapFailedFragmentV1[],
    cancelTimer: () => void,
  ): void {
    for (const fragment of fragments)
      this.#recoveries.set(fragment.hydrationId, { fragment, outcome: "outstanding" });
    this.#recoveryOpen = true;
    this.#cancelRecoveryTimer = cancelTimer;
  }
  /** @internal */ _closeRecovery(): void {
    this.#recoveryOpen = false;
    this.#cancelRecoveryTimer?.();
    this.#cancelRecoveryTimer = undefined;
  }
  /** @internal */ _recovery(hydrationId: string): RecoveryEntry | undefined {
    return this.#recoveries.get(hydrationId);
  }
  /** @internal */ _outstandingRecoveries(): readonly UiBootstrapFailedFragmentV1[] {
    return [...this.#recoveries.values()]
      .filter((entry) => entry.outcome === "outstanding")
      .map((entry) => entry.fragment);
  }

  /** @internal */ _arm(cancel: (() => void) | undefined): void {
    this.#cancelTimer?.();
    this.#cancelTimer = cancel;
  }
  /** @internal */ _move(
    state: ProjectBootstrapLifetimeState,
    refusal?: BootstrapDiagnosticV1,
  ): void {
    this.#state = state;
    if (TERMINAL.has(state) || state === "transferred") {
      this._arm(undefined);
      if (TERMINAL.has(state)) {
        this.#refusal = refusal ?? uiBootstrapAttemptRefused("terminal");
        this._closeRecovery();
        this.#abort.abort();
      }
    }
  }
  /** @internal */ _claim(clientId: ProjectBrowserClientIdV1): void {
    this.#claimed = true;
    this.clientId = clientId;
  }
}

/** A browser recovery report's resolution. */
export type ProjectBootstrapRecoveryReport =
  | {
      readonly kind: "accepted";
      readonly lifetime: ProjectBootstrapLifetime;
      readonly fragment: UiBootstrapFailedFragmentV1;
    }
  | { readonly kind: "refused"; readonly diagnostic: BootstrapDiagnosticV1 };

export type ProjectBootstrapExchange =
  /** No attempt header, or the attempt already transferred: ordinary `active` resolution. */
  | { readonly kind: "ordinary" }
  | { readonly kind: "attempt"; readonly lifetime: ProjectBootstrapLifetime }
  | { readonly kind: "refused"; readonly diagnostic: BootstrapDiagnosticV1 };

export class ProjectBootstrapLifetimes {
  readonly #clock: ProjectBootstrapClock;
  readonly #settle: (
    lifetime: ProjectBootstrapLifetime,
    outcome: "transferred" | "released",
  ) => void;
  readonly #unconfirmed:
    | ((
        lifetime: ProjectBootstrapLifetime,
        fragments: readonly UiBootstrapFailedFragmentV1[],
      ) => void)
    | undefined;
  readonly #renderDeadlineMs: number;
  readonly #renderGraceMs: number;
  readonly #retentionMs: number;
  readonly #byAttempt = new Map<BootstrapAttemptIdV1, ProjectBootstrapLifetime>();

  constructor(options: {
    readonly clock?: ProjectBootstrapClock;
    /** Ends the host lease. Must not throw; the gateway treats host loss as already released. */
    readonly settle: (
      lifetime: ProjectBootstrapLifetime,
      outcome: "transferred" | "released",
    ) => void;
    /** Failed fragments whose recovery window closed without a browser report. Must not throw. */
    readonly unconfirmed?: (
      lifetime: ProjectBootstrapLifetime,
      fragments: readonly UiBootstrapFailedFragmentV1[],
    ) => void;
    readonly renderDeadlineMs?: number;
    /** The render-deadline backstop grace ({@link PROJECT_BOOTSTRAP_RENDER_GRACE_MS}). */
    readonly renderGraceMs?: number;
    readonly retentionMs?: number;
  }) {
    this.#clock = options.clock ?? systemProjectBootstrapClock;
    this.#settle = options.settle;
    this.#unconfirmed = options.unconfirmed;
    this.#renderDeadlineMs = options.renderDeadlineMs ?? UI_BOOTSTRAP_RENDER_DEADLINE_MS;
    this.#renderGraceMs = options.renderGraceMs ?? PROJECT_BOOTSTRAP_RENDER_GRACE_MS;
    this.#retentionMs = options.retentionMs ?? UI_BOOTSTRAP_RETENTION_MS;
  }

  get(attemptId: string): ProjectBootstrapLifetime | undefined {
    return this.#byAttempt.get(attemptId as BootstrapAttemptIdV1);
  }

  /** Releases whose content-addressed files an issued, untransferred attempt may still fetch. */
  liveSelections(): readonly ProjectBootstrapRelease[] {
    return Object.freeze(
      [...this.#byAttempt.values()]
        .filter((lifetime) => lifetime.live)
        .map((lifetime) => lifetime.selected),
    );
  }

  #remember(lifetime: ProjectBootstrapLifetime): void {
    if (this.#byAttempt.has(lifetime.attemptId))
      throw new TypeError("bootstrap attempt id is already issued");
    this.#byAttempt.set(lifetime.attemptId, lifetime);
    if (this.#byAttempt.size <= REMEMBERED) return;
    for (const [attemptId, remembered] of this.#byAttempt) {
      if (this.#byAttempt.size <= REMEMBERED) break;
      if (!remembered.live && !remembered.recoveryOpen) this.#byAttempt.delete(attemptId);
    }
  }

  /** A document attempt: the render deadline runs from issue until the document completes. */
  issueDocument(input: {
    readonly attemptId: BootstrapAttemptIdV1;
    readonly clientId: ProjectBrowserClientIdV1;
    readonly selected: ProjectBootstrapRelease;
    readonly cursor: ProjectBrowserCursorV1;
    readonly userId: string | null;
  }): ProjectBootstrapLifetime {
    const lifetime = new ProjectBootstrapLifetime({ ...input, kind: "document" });
    this.#remember(lifetime);
    this.#armRender(lifetime);
    return lifetime;
  }

  /**
   * A host-authorized exact reload target, issued to the client that asked for it. It waits the
   * retention deadline for its document; the document claims it for a new client id.
   */
  issueReloadTarget(input: {
    readonly attemptId: BootstrapAttemptIdV1;
    readonly clientId: ProjectBrowserClientIdV1;
    readonly selected: ProjectBootstrapRelease;
    readonly cursor: ProjectBrowserCursorV1;
    readonly userId: string | null;
    readonly releaseImageId: string;
    readonly url?: Readonly<{ pathname: string; search: string }>;
  }): ProjectBootstrapLifetime {
    const pending = [...this.#byAttempt.values()].filter(
      (lifetime) => lifetime.kind === "reload-target" && lifetime.live && !lifetime.claimed,
    );
    if (pending.length >= PROJECT_RELOAD_TARGETS_MAX) {
      // Bounded: the oldest unclaimed target is cancelled; its document then fails coded.
      this.cancel(pending[0]!);
    }
    const lifetime = new ProjectBootstrapLifetime({ ...input, kind: "reload-target" });
    this.#remember(lifetime);
    lifetime._arm(
      this.#clock.schedule(this.#retentionMs, () => {
        this.#terminate(lifetime, "expired", uiBootstrapReloadTargetUnavailable("expired"));
      }),
    );
    return lifetime;
  }

  /**
   * Resolve a reload-target document. Only an issued, unclaimed target resolves; it is rebound to
   * the document's new client id and its render deadline starts.
   */
  claimReloadTarget(
    attemptId: string,
    clientId: ProjectBrowserClientIdV1,
  ):
    | { readonly ok: true; readonly lifetime: ProjectBootstrapLifetime }
    | { readonly ok: false; readonly diagnostic: BootstrapDiagnosticV1 } {
    const lifetime = this.get(attemptId);
    if (lifetime === undefined || lifetime.kind !== "reload-target") {
      return { ok: false, diagnostic: uiBootstrapReloadTargetUnavailable("missing") };
    }
    if (lifetime.state === "expired" && !lifetime.claimed) {
      return { ok: false, diagnostic: uiBootstrapReloadTargetUnavailable("expired") };
    }
    if (!lifetime.live || lifetime.claimed || lifetime.state !== "issued") {
      return { ok: false, diagnostic: uiBootstrapReloadTargetUnavailable("terminal") };
    }
    lifetime._claim(clientId);
    this.#armRender(lifetime);
    return { ok: true, lifetime };
  }

  #armRender(lifetime: ProjectBootstrapLifetime): void {
    const at = this.#clock.now() + this.#renderDeadlineMs;
    lifetime._armRender(
      at,
      this.#clock.schedule(this.#renderDeadlineMs + this.#renderGraceMs, () => {
        if (
          lifetime.state === "issued" ||
          lifetime.state === "rendering" ||
          lifetime.state === "streaming"
        ) {
          this.#terminate(lifetime, "expired", uiBootstrapRenderDeadline());
        }
      }),
    );
  }

  rendering(lifetime: ProjectBootstrapLifetime): void {
    if (lifetime.state === "issued") lifetime._move("rendering");
  }

  /** What remains of the render deadline for the host's own deadline (whole milliseconds, never negative). */
  renderBudgetMs(lifetime: ProjectBootstrapLifetime): number {
    const at = lifetime._renderDeadlineAt;
    if (at === undefined) return 0;
    return Math.min(this.#renderDeadlineMs, Math.max(0, Math.floor(at - this.#clock.now())));
  }

  /** The shell was sent with HTTP 200; the response now streams (the render-deadline backstop still runs). */
  shellSent(lifetime: ProjectBootstrapLifetime): boolean {
    if (lifetime.state !== "rendering") return false;
    lifetime._move("streaming");
    return true;
  }

  /**
   * The streamed document ended with the refusal record. The attempt never completes: no
   * recovery report, installation or exchange of it is accepted; later exchanges refuse with the
   * refusal's own code.
   */
  refusedAfterShell(lifetime: ProjectBootstrapLifetime, diagnostic: BootstrapDiagnosticV1): void {
    this.#terminate(lifetime, "failed", diagnostic);
  }

  /**
   * The document is complete (a CSR document was answered, or a streamed SSR document wrote its
   * terminal witness, `complete` or `deadline`): the render deadline stops and the retention deadline
   * starts. `failedFragments` are the SSR document's failed fragments and, after a render deadline,
   * every section still pending; each then awaits one browser recovery report until the retention
   * deadline, which transfer does not cancel.
   */
  documentComplete(
    lifetime: ProjectBootstrapLifetime,
    failedFragments: readonly UiBootstrapFailedFragmentV1[] = [],
  ): boolean {
    if (
      lifetime.state !== "issued" &&
      lifetime.state !== "rendering" &&
      lifetime.state !== "streaming"
    )
      return false;
    lifetime._move("document-complete");
    lifetime._arm(
      this.#clock.schedule(this.#retentionMs, () => {
        if (lifetime.state === "document-complete")
          this.#terminate(lifetime, "expired", uiBootstrapRetentionExpired());
      }),
    );
    if (failedFragments.length > 0) {
      lifetime._openRecovery(
        failedFragments,
        this.#clock.schedule(this.#retentionMs, () => this.#closeRecovery(lifetime)),
      );
    }
    return true;
  }

  /**
   * Record one browser recovery report for `hydrationId` of the attempt named by `header`. Only
   * the client the attempt was issued to, only a failed fragment of that attempt, only once, and
   * only while its recovery window is open; a terminal lifetime refuses with its own code.
   */
  reportRecovery(
    header: string,
    clientId: ProjectBrowserClientIdV1,
    hydrationId: string,
    outcome: "recovered",
  ): ProjectBootstrapRecoveryReport {
    let attemptId: BootstrapAttemptIdV1;
    try {
      attemptId = ownBootstrapAttemptIdV1(header);
    } catch {
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("not-issued") };
    }
    const lifetime = this.#byAttempt.get(attemptId);
    if (lifetime === undefined)
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("not-issued") };
    if (lifetime.clientId !== clientId)
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("foreign-client") };
    if (lifetime.terminal) return { kind: "refused", diagnostic: lifetime.refusal! };
    const entry = lifetime._recovery(hydrationId);
    if (entry === undefined)
      return { kind: "refused", diagnostic: uiBootstrapRecoveryRefused("not-failed-fragment") };
    if (entry.outcome !== "outstanding")
      return { kind: "refused", diagnostic: uiBootstrapRecoveryRefused("already-reported") };
    if (!lifetime.recoveryOpen)
      return { kind: "refused", diagnostic: uiBootstrapRecoveryRefused("window-closed") };
    entry.outcome = outcome;
    if (lifetime._outstandingRecoveries().length === 0) lifetime._closeRecovery();
    return { kind: "accepted", lifetime, fragment: entry.fragment };
  }

  /** Browser installed the attempt's release at its cursor: ownership moves to the browser. */
  transfer(lifetime: ProjectBootstrapLifetime): boolean {
    if (lifetime.state !== "document-complete") return false;
    lifetime._move("transferred");
    this.#settle(lifetime, "transferred");
    return true;
  }

  fail(lifetime: ProjectBootstrapLifetime, refusal?: BootstrapDiagnosticV1): void {
    this.#terminate(lifetime, "failed", refusal);
  }

  cancel(lifetime: ProjectBootstrapLifetime): void {
    this.#terminate(lifetime, "cancelled");
  }

  /** The host lost the lease (child replaced, shed, closed). */
  retire(lifetime: ProjectBootstrapLifetime, refusal: BootstrapDiagnosticV1): void {
    this.#terminate(lifetime, "retired", refusal);
  }

  /** Gateway reset: every issued attempt retires and every recovery window closes. */
  retireAll(): void {
    for (const lifetime of this.#byAttempt.values()) {
      if (lifetime.live)
        this.#terminate(lifetime, "retired", uiBootstrapAttemptRefused("terminal"));
      this.#closeRecovery(lifetime);
    }
  }

  /** Close an open recovery window; fragments still without a report become unconfirmed, once. */
  #closeRecovery(lifetime: ProjectBootstrapLifetime): void {
    if (!lifetime.recoveryOpen) return;
    const outstanding = lifetime._outstandingRecoveries();
    lifetime._closeRecovery();
    if (outstanding.length > 0) this.#unconfirmed?.(lifetime, outstanding);
  }

  #terminate(
    lifetime: ProjectBootstrapLifetime,
    state: "failed" | "cancelled" | "expired" | "retired",
    refusal?: BootstrapDiagnosticV1,
  ): void {
    if (!lifetime.live) return;
    this.#closeRecovery(lifetime);
    lifetime._move(state, refusal);
    this.#settle(lifetime, "released");
  }

  /**
   * Resolve an exchange's attempt header for `clientId`. A live attempt selects its own release;
   * a transferred one is ordinary; anything else refuses with a code — never the active release.
   */
  resolveExchange(
    header: string | null,
    clientId: ProjectBrowserClientIdV1,
  ): ProjectBootstrapExchange {
    if (header === null) return { kind: "ordinary" };
    let attemptId: BootstrapAttemptIdV1;
    try {
      attemptId = ownBootstrapAttemptIdV1(header);
    } catch {
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("not-issued") };
    }
    const lifetime = this.#byAttempt.get(attemptId);
    if (lifetime === undefined)
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("not-issued") };
    if (lifetime.clientId !== clientId)
      return { kind: "refused", diagnostic: uiBootstrapAttemptRefused("foreign-client") };
    if (lifetime.state === "transferred") return { kind: "ordinary" };
    if (lifetime.terminal) return { kind: "refused", diagnostic: lifetime.refusal! };
    return { kind: "attempt", lifetime };
  }
}
