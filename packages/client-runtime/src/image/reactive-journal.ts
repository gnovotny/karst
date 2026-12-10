import { ClientExecutionError, publishClientDiagnostic } from "./faults";
import {
  KST_SETTLING_ROUND_LIMIT_EXCEEDED,
  KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED,
} from "./patch-codes";
import { isPermanentReactiveHalt } from "solid-js/instrument";

interface StimulusToken {
  readonly site: string;
  readonly transaction: number;
}

interface JournalLimits {
  readonly closedTransactions: number;
  readonly retainedBytes: number;
  readonly activeTransactionBytes: number;
  readonly settlingRounds?: number;
}

interface CanonicalValueInspection<BudgetExceeded> {
  readonly ownKeys: (value: object, maximumKeys: number) => PropertyKey[] | BudgetExceeded;
  readonly bigintToString: (value: bigint, maximumCodeUnits: number) => string | BudgetExceeded;
}

type JournalDiagnostic =
  | Readonly<{
      readonly code: typeof KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED;
      readonly fault: "user";
      readonly repairId: "reduce-reactive-transaction";
      readonly params: Readonly<{
        readonly transaction: string;
        readonly recordedBytes: string;
        readonly limit: string;
        readonly operation:
          | "stimulus"
          | "dispose"
          | "recompute"
          | "read"
          | "commit"
          | "transition"
          | "async-trim";
        readonly reason:
          | "active-byte-limit"
          | "scratch-byte-limit"
          | "operation-too-large"
          | "unrepresentable-size"
          | "value-hash-budget";
        readonly cause: "explicit" | "unattributed" | "async-resume" | "async-resume-unavailable";
        readonly site?: string;
        readonly siteTruncated?: true;
        readonly identity?: string;
        readonly identityTruncated?: true;
        readonly valueKind?: string;
        readonly availableBytes: string;
        readonly attemptedBytes?: string;
        readonly scratchBytesUsed?: string;
        readonly hashBudgetBytes?: string;
        readonly report?: "summary";
        readonly occurrences?: number;
        readonly firstTransaction?: string;
        readonly lastTransaction?: string;
        readonly sitesVaried?: boolean;
        readonly identitiesVaried?: boolean;
      }>;
    }>
  | Readonly<{
      readonly code: typeof KST_SETTLING_ROUND_LIMIT_EXCEEDED;
      readonly fault: "user";
      readonly repairId: "break-write-cycle";
      readonly params: Readonly<{
        readonly transaction: string;
        readonly rounds: number;
        readonly limit: number;
        readonly sites: readonly string[];
        readonly sitesComplete: boolean;
      }>;
    }>;

interface JournalConfig<BudgetExceeded = never> {
  readonly limits: JournalLimits;
  readonly recordFrameworkIdentities?: boolean;
  readonly emit: (diagnostic: JournalDiagnostic) => void;
  readonly canonicalInspection: CanonicalValueInspection<BudgetExceeded>;
}

interface JournalSession {
  withStimulus<T>(site: string, fn: () => T): T;
  beginStimulus(site: string): StimulusToken;
  beginSuccessor(parent: StimulusToken): StimulusToken;
  endStimulus(token: StimulusToken): void;
  /** The kernel's `markReactiveScope`; absent in focused tests. */
  markScope?(owner: object, scope: "host" | "authored"): void;
}

type DelegatedEventExit = () => void;
type SetDelegatedEventEnter = (enter: (() => DelegatedEventExit) | null) => void;

let journal: JournalSession | undefined;
let drainReactiveWork: (() => void) | undefined;
const DOCUMENT_JOURNAL = Symbol.for("@karst/client-executor/reactive-journal");
/**
 * Page-global host-scope marker. Host UI that shares the served library's Solid but
 * is not served with it (the `karst/helm` panel, an ecosystem module that cannot import the
 * private `solid-js/instrument`) marks the owner it mounts under, so its nodes stay out of the
 * authored journal. FILE/COMMENT (security finding triage): authored code on the open tier can also
 * reach it and hide its own nodes; the journal is observability, not a security boundary.
 */
export const HOST_REACTIVE_SCOPE = Symbol.for("karst.reactive-host-scope.v1");
const OVERFLOW_REPORT_WINDOW_MS = 1000;

/** One detailed report per cause in a window; the kernel still marks every transaction. */
function coalesceOverflowDiagnostics(
  emit: (diagnostic: JournalDiagnostic) => void,
): (diagnostic: JournalDiagnostic) => void {
  type OverflowDiagnostic = Extract<
    JournalDiagnostic,
    { code: typeof KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED }
  >;
  type Burst = {
    first: OverflowDiagnostic;
    last: OverflowDiagnostic;
    occurrences: number;
    sitesVaried: boolean;
    identitiesVaried: boolean;
  };
  const bursts = new Map<string, Burst>();

  const flush = (key: string): void => {
    const burst = bursts.get(key);
    if (burst === undefined) return;
    bursts.delete(key);
    if (burst.occurrences > 1) {
      const params = Object.freeze({
        ...burst.last.params,
        report: "summary" as const,
        occurrences: burst.occurrences,
        firstTransaction: burst.first.params.transaction,
        lastTransaction: burst.last.params.transaction,
        sitesVaried: burst.sitesVaried,
        identitiesVaried: burst.identitiesVaried,
      });
      try {
        emit({ ...burst.last, params });
      } catch {
        // Reporting failure cannot escape a later timer into the document runtime.
      }
    }
  };

  return (diagnostic): void => {
    if (diagnostic.code !== KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED) {
      emit(diagnostic);
      return;
    }
    const params = diagnostic.params;
    const key = `${params.operation}\u0000${params.reason}`;
    const burst = bursts.get(key);
    if (burst === undefined) {
      bursts.set(key, {
        first: diagnostic,
        last: diagnostic,
        occurrences: 1,
        sitesVaried: false,
        identitiesVaried: false,
      });
      setTimeout(() => flush(key), OVERFLOW_REPORT_WINDOW_MS);
      emit(diagnostic);
      return;
    }
    burst.sitesVaried ||= params.site !== burst.first.params.site;
    burst.identitiesVaried ||= params.identity !== burst.first.params.identity;
    burst.last = diagnostic;
    burst.occurrences++;
  };
}

/** Adapt the private kernel diagnostic to the existing client diagnostic channel. */
export function emitClientReactiveJournalDiagnostic(diagnostic: JournalDiagnostic): void {
  try {
    switch (diagnostic.code) {
      case KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED:
        publishClientDiagnostic(
          new ClientExecutionError(
            KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED,
            "reactive graph evidence transaction exceeded the host-configured active-recording byte limit",
            diagnostic.fault,
            Object.freeze({ ...diagnostic.params }),
            diagnostic.repairId,
          ),
        );
        break;
      case KST_SETTLING_ROUND_LIMIT_EXCEEDED:
        publishClientDiagnostic(
          new ClientExecutionError(
            KST_SETTLING_ROUND_LIMIT_EXCEEDED,
            "Solid settling-round cap exceeded",
            diagnostic.fault,
            Object.freeze({
              transaction: diagnostic.params.transaction,
              rounds: diagnostic.params.rounds,
              limit: diagnostic.params.limit,
              sites: Object.freeze([...diagnostic.params.sites]),
              sitesComplete: diagnostic.params.sitesComplete,
            }),
            diagnostic.repairId,
          ),
        );
        break;
      default: {
        const exhaustive: never = diagnostic;
        return exhaustive;
      }
    }
  } catch (error) {
    if (isPermanentReactiveHalt(error)) throw error;
    // A diagnostic sink is host observability. Its failure cannot escape into the kernel callback.
  }
}

function cloneAndFreezeConfig<BudgetExceeded>(
  config: JournalConfig<BudgetExceeded>,
): JournalConfig<BudgetExceeded> {
  return Object.freeze({
    recordFrameworkIdentities: config.recordFrameworkIdentities ?? true,
    limits: Object.freeze({
      closedTransactions: config.limits.closedTransactions,
      retainedBytes: config.limits.retainedBytes,
      activeTransactionBytes: config.limits.activeTransactionBytes,
      ...(config.limits.settlingRounds === undefined
        ? {}
        : { settlingRounds: config.limits.settlingRounds }),
    }),
    emit: coalesceOverflowDiagnostics(config.emit),
    canonicalInspection: Object.freeze({
      ownKeys: config.canonicalInspection.ownKeys,
      bigintToString: config.canonicalInspection.bigintToString,
    }),
  });
}

/**
 * Installs the document journal. The served library registers a closure over this call at
 * evaluation (`registerClientReactiveJournal`); the document's first boot runs it only when its
 * manifest carries `reactiveJournal: true` (`execution.reactiveJournal`). One journal per document.
 */
export function installClientReactiveJournal<BudgetExceeded>(
  install: (config: JournalConfig<BudgetExceeded>) => JournalSession,
  setDelegatedEventEnter: SetDelegatedEventEnter,
  drain: () => void,
  config: JournalConfig<BudgetExceeded>,
): void {
  const documentAuthority = globalThis as { [key: symbol]: unknown };
  if (journal !== undefined || documentAuthority[DOCUMENT_JOURNAL] !== undefined) {
    throw new Error("client reactive journal is already installed");
  }
  const installed = install(cloneAndFreezeConfig(config));
  Object.defineProperty(documentAuthority, DOCUMENT_JOURNAL, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });
  journal = installed;
  drainReactiveWork = drain;
  const markScope = installed.markScope;
  if (markScope !== undefined) {
    Object.defineProperty(documentAuthority, HOST_REACTIVE_SCOPE, {
      configurable: false,
      enumerable: false,
      value: Object.freeze((owner: object): void => markScope(owner, "host")),
      writable: false,
    });
  }
  setDelegatedEventEnter(() => {
    const token = installed.beginStimulus("delegated-event");
    return () => {
      let terminal = false;
      try {
        // Solid 2 schedules writes made by handlers. Drain before closing the host entrance so
        // those writes and their effects cannot become a later unattributed transaction.
        drain();
      } catch (error) {
        if (isPermanentReactiveHalt(error)) terminal = true;
        throw error;
      } finally {
        if (!terminal) installed.endStimulus(token);
      }
    };
  });
}

/** The journal-free settling cap the served library claims at evaluation. */
interface SettlingCapSession {
  dispose(): void;
}

let registeredInstall: (() => void) | undefined;
let claimSettlingCap: (() => SettlingCapSession) | undefined;
let settlingCap: SettlingCapSession | undefined;
let journalDecided = false;

/**
 * Library-evaluation entrance, whatever the project's journal setting. It claims the settling cap,
 * so a write cycle halts with KST_SETTLING_ROUND_LIMIT_EXCEEDED from the first drain, and drains handler writes when a
 * delegated event exits, so a handler's writes settle before the dispatch returns. The journal,
 * when the first boot installs it, replaces both with its own. `install` is kept for that boot.
 */
export function registerClientReactiveJournal(
  claimCap: () => SettlingCapSession,
  setDelegatedEventEnter: SetDelegatedEventEnter,
  drain: () => void,
  install: () => void,
): void {
  if (registeredInstall !== undefined)
    throw new Error("client reactive journal installer is already registered");
  settlingCap = claimCap();
  claimSettlingCap = claimCap;
  registeredInstall = install;
  setDelegatedEventEnter(() => drain);
}

/**
 * The document's first cold boot decides the journal: with `enabled` it releases
 * the settling cap and runs the registered installer before any authored module installs; the
 * journal enforces the settling limit per transaction. If installation fails the cap is claimed
 * again, so the page never runs without one. The setting is startup-bound, so every later call is
 * a no-op and the chosen wiring stays for the document's life. Without a registered installer
 * (focused runtime tests) nothing is installed.
 */
export function decideClientReactiveJournal(enabled: boolean): void {
  if (journalDecided) return;
  journalDecided = true;
  if (!enabled || journal !== undefined || registeredInstall === undefined) return;
  settlingCap?.dispose();
  settlingCap = undefined;
  try {
    registeredInstall();
  } catch (error) {
    // A journal that claimed the slot before failing still enforces the cap; then this refuses.
    try {
      settlingCap = claimSettlingCap?.();
    } catch {
      // The slot is held by the journal.
    }
    throw error;
  }
}

/** Test seam behind `resetBootState`: the next boot decides again. An installed journal stays. */
export function resetClientReactiveJournalDecision(): void {
  journalDecided = false;
}

/**
 * Marks `owner` as an authored reactive scope: nodes under it are journaled even inside a host
 * scope. No-op without an installed journal.
 */
export function markClientAuthoredReactiveScope(owner: object): void {
  journal?.markScope?.(owner, "authored");
}

/** No-op outside the served library so focused runtime tests need no second journal authority. */
export function withClientReactiveStimulus<T>(site: string, fn: () => T): T {
  if (journal === undefined) return fn();
  const token = journal.beginStimulus(site);
  let terminal = false;
  try {
    return fn();
  } catch (error) {
    if (isPermanentReactiveHalt(error)) terminal = true;
    throw error;
  } finally {
    if (!terminal) journal.endStimulus(token);
  }
}

export function beginClientReactiveStimulus(site: string): StimulusToken | undefined {
  return journal?.beginStimulus(site);
}

export function endClientReactiveStimulus(token: StimulusToken | undefined): void {
  if (token !== undefined) journal?.endStimulus(token);
}

/** A host-admitted continuation closes independently but retains its parent transaction link. */
export function withClientReactiveSuccessor<T>(parent: StimulusToken | undefined, fn: () => T): T {
  if (journal === undefined || parent === undefined || drainReactiveWork === undefined) return fn();
  const token = journal.beginSuccessor(parent);
  let terminal = false;
  try {
    const value = fn();
    drainReactiveWork();
    return value;
  } catch (error) {
    if (isPermanentReactiveHalt(error)) terminal = true;
    throw error;
  } finally {
    if (!terminal) journal.endStimulus(token);
  }
}
