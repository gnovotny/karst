/**
 * Library swaps: `karst-source start --watch` rebuilds the `karst/helm` and
 * `karst/catalog` exports into an overlay, and the running service adopts it. The swap prepares
 * every candidate owner first, then adopts and admits under the authoring gate's exclusive section
 * as a `library` revision, and delivers it after that section like any accepted revision.
 * A failure before the commit keeps the serving owners. Nothing about the overlay persists: a
 * restart rebuilds the runtime from the checkout.
 */
import type { ProjectInspectDiagnostic, ProjectInspectRepairParam } from "./control-protocol.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import type { SwappedLibraryV1 } from "./library-partition-store.js";

/** The overlay's regenerated UI stylesheet, beside `dist/` (`gen-ui-style.mts`). */
export const LIBRARY_SWAP_UI_STYLESHEET = "ui-style.gen.css";

export interface InstalledLibrarySwapInputV1 {
  /**
   * Holds `dist/helm/**` and `dist/catalog/**` (with `theme.css` and `themes/`), which replace
   * the `karst` package's, and optionally {@link LIBRARY_SWAP_UI_STYLESHEET}. Absolute.
   */
  readonly overlayRoot: string;
  /**
   * The regenerated catalog values as received (`closeSessionCatalogValuesV1` closes them); omitted
   * keeps the serving ones.
   */
  readonly catalogValues?: unknown;
}

type LibrarySwapOutcomeV1 =
  /** A `library` revision was accepted and delivered (or its delivery hold reported as usual). */
  | {
      readonly outcome: "accepted";
      readonly acceptedRevisionId: string;
      readonly libraries: readonly SwappedLibraryV1[];
    }
  /** Only the shell's UI stylesheet changed: served without a revision. */
  | { readonly outcome: "shell-replaced" }
  | { readonly outcome: "unchanged" }
  /**
   * A historical view is selected or a service conversation's turn holds the agent writer: the
   * swap runs once neither does; a later swap replaces it.
   */
  | { readonly outcome: "deferred" }
  /** KST_SWAP_ADOPTION_REFUSED or KST_SWAP_ADOPTION_FAILED first; the serving owners are kept. */
  | { readonly outcome: "refused"; readonly diagnostics: readonly ProjectInspectDiagnostic[] };

export type InstalledLibrarySwapResultV1 = LibrarySwapOutcomeV1 & {
  /**
   * The overlay the serving owners read after this call, `null` for the installed package. The
   * service reads it for its lifetime: a dependency change carries it forward, so it stays on disk.
   */
  readonly servingOverlayRoot: string | null;
};

/** What a prepared candidate changes against the serving owners. */
export interface LibrarySwapChangesV1 {
  /** The libraries whose trees differ: they title the revision only. */
  readonly libraries: readonly SwappedLibraryV1[];
  /** The installed-authority identity differs: the swap needs a revision. */
  readonly authority: boolean;
  /** The shell's assets differ. */
  readonly shell: boolean;
}

type LibrarySwapAdmissionV1 =
  | { readonly kind: "accepted"; readonly acceptedRevisionId: string; deliver(): Promise<void> }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProjectInspectDiagnostic[] }
  /** The swap had to wait when the exclusive section started (`waiting`); nothing was adopted. */
  | { readonly kind: "waiting" };

export interface LibrarySwapPortsV1<Candidate> {
  /**
   * Whether a swap waits: a historical view is selected, or a service conversation's turn holds
   * the agent writer, as a human save waits (a revision inside a turn would end its streaming
   * previews and reload the page).
   */
  waiting(): Promise<boolean>;
  /** Hears every change `waiting` reads: view selection and writer holds. */
  subscribeWaiting(listener: () => void): () => void;
  /** Build the candidate owners beside the serving ones. Throws on failure. */
  prepare(input: InstalledLibrarySwapInputV1): Promise<Candidate>;
  changes(candidate: Candidate): Promise<LibrarySwapChangesV1>;
  /**
   * Under the exclusive section: serve the candidate, admit the accepted source as a `library`
   * revision, and keep the candidate once the revision is durable, or serve the prior owners again.
   */
  admit(
    candidate: Candidate,
    libraries: readonly SwappedLibraryV1[],
  ): Promise<LibrarySwapAdmissionV1>;
  /** Serve the candidate's shell assets without a revision. */
  replaceShell(candidate: Candidate): void;
  /** Release a candidate that is not served. Idempotent. */
  release(candidate: Candidate): Promise<void>;
  /** The serving owners' overlay, `null` for the installed package. */
  servingOverlayRoot(): string | null;
  /** The outcome of a deferred swap, run after its call returned. */
  settled(result: InstalledLibrarySwapResultV1): void;
  /** Every prepared candidate's outcome, once its swap ends (timings and the like). */
  finished?(candidate: Candidate, outcome: LibrarySwapOutcomeV1): void;
}

type Fault = ProjectInspectDiagnostic["fault"];
type RepairParams = Readonly<Record<string, ProjectInspectRepairParam>>;

function stringParams(value: unknown): RepairParams | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every(([, member]) => typeof member === "string")
    ? (Object.freeze(Object.fromEntries(entries)) as RepairParams)
    : undefined;
}

/**
 * A failure's own diagnostic: a coded one (a `KST_` code with a fault) as it is, its repair params kept
 * when they are a string record; a file read under the overlay (`ENOENT` and the like, with a path)
 * as the build's fault; anything else as a system fault.
 */
function causeOf(error: unknown): {
  readonly fault: Fault;
  readonly path?: string;
  readonly coded?: ProjectInspectDiagnostic;
} {
  const row =
    typeof error === "object" && error !== null ? (error as Readonly<Record<string, unknown>>) : {};
  const path = typeof row.path === "string" ? row.path : undefined;
  const at = path === undefined ? {} : { path };
  if (
    typeof row.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(row.code) &&
    (row.fault === "user" || row.fault === "system")
  ) {
    const repair =
      typeof row.repair === "object" && row.repair !== null
        ? (row.repair as Readonly<Record<string, unknown>>)
        : {};
    const coded: ProjectInspectDiagnostic = Object.freeze({
      code: row.code,
      fault: row.fault,
      message: errorDetail(error).slice(0, 1024),
      repair:
        typeof repair.id === "string"
          ? Object.freeze({
              id: repair.id,
              params: stringParams(repair.params) ?? Object.freeze({}),
            })
          : Object.freeze({
              id: row.fault === "user" ? "fix-build" : "report-system-fault",
              params: Object.freeze(row.fault === "user" ? at : { component: "library-swap" }),
            }),
    });
    return { fault: row.fault, ...at, coded };
  }
  if (typeof row.code === "string" && /^E[A-Z]+$/u.test(row.code) && path !== undefined)
    return { fault: "user", path };
  return { fault: "system", ...at };
}

/** KST_SWAP_ADOPTION_REFUSED when the cause is the build's to fix, KST_SWAP_ADOPTION_FAILED when it is Karst's. */
function refusal(fault: Fault, message: string, path?: string): ProjectInspectDiagnostic {
  return Object.freeze({
    code: fault === "user" ? "KST_SWAP_ADOPTION_REFUSED" : "KST_SWAP_ADOPTION_FAILED",
    fault,
    message: `swap adoption refused: ${message}`.slice(0, 1024),
    repair:
      fault === "user"
        ? Object.freeze({
            id: "fix-build",
            params: Object.freeze<RepairParams>(path === undefined ? {} : { path }),
          })
        : Object.freeze({
            id: "report-system-fault",
            params: Object.freeze({ component: "library-swap" }),
          }),
  });
}

/**
 * KST_SWAP_ADOPTION_REFUSED or KST_SWAP_ADOPTION_FAILED: a library swap was refused before its commit; the serving
 * owners are kept. Its fault, and with it the code, follows the cause, whose own diagnostic follows it.
 */
export function librarySwapRefusedV1(error: unknown): readonly ProjectInspectDiagnostic[] {
  const cause = causeOf(error);
  const first = refusal(cause.fault, errorDetail(error), cause.path);
  return Object.freeze(cause.coded === undefined ? [first] : [first, cause.coded]);
}

/** KST_SWAP_ADOPTION_REFUSED (or _FAILED) before an admission's own refusal rows; its fault follows the first row's. */
function admissionRefused(
  rows: readonly ProjectInspectDiagnostic[],
): readonly ProjectInspectDiagnostic[] {
  const first = rows[0];
  const path = first?.repair?.params?.path;
  return Object.freeze([
    refusal(
      first?.fault ?? "system",
      first === undefined ? "the admission was refused" : `${first.code}: ${first.message}`,
      typeof path === "string" ? path : undefined,
    ),
    ...rows,
  ]);
}

/** One swap at a time, in call order; a deferred swap runs once it no longer waits. */
export function createLibrarySwapsV1<Candidate>(ports: LibrarySwapPortsV1<Candidate>): {
  swap(input: InstalledLibrarySwapInputV1): Promise<InstalledLibrarySwapResultV1>;
  /** Refuses new swaps; resolves once the running one ends. */
  close(): Promise<void>;
} {
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = tail.then(operation, operation);
    tail = run.catch(() => undefined);
    return run;
  };
  const stamped = (outcome: LibrarySwapOutcomeV1): InstalledLibrarySwapResultV1 =>
    Object.freeze({ ...outcome, servingOverlayRoot: ports.servingOverlayRoot() });
  let deferred: InstalledLibrarySwapInputV1 | undefined;
  let closed = false;
  // Every change queues a check behind the running swap, so a deferral recorded while the wait
  // ended still runs.
  const unsubscribe = ports.subscribeWaiting(() => {
    if (closed) return;
    void serial(async () => {
      const pending = deferred;
      if (pending === undefined || closed || (await ports.waiting())) return;
      deferred = undefined;
      ports.settled(stamped(await run(pending)));
    }).catch(() => undefined);
  });
  const defer = (input: InstalledLibrarySwapInputV1): LibrarySwapOutcomeV1 => {
    deferred = input;
    return Object.freeze({ outcome: "deferred" as const });
  };
  const refused = (error: unknown): LibrarySwapOutcomeV1 =>
    Object.freeze({ outcome: "refused" as const, diagnostics: librarySwapRefusedV1(error) });
  const run = async (input: InstalledLibrarySwapInputV1): Promise<LibrarySwapOutcomeV1> => {
    let candidate: Candidate;
    try {
      candidate = await ports.prepare(input);
    } catch (error) {
      return refused(error);
    }
    let admitted: LibrarySwapAdmissionV1 | undefined;
    const outcome = await (async (): Promise<LibrarySwapOutcomeV1> => {
      try {
        const changes = await ports.changes(candidate);
        if (!changes.authority) {
          if (!changes.shell) return Object.freeze({ outcome: "unchanged" as const });
          ports.replaceShell(candidate);
          return Object.freeze({ outcome: "shell-replaced" as const });
        }
        const libraries =
          changes.libraries.length === 0 ? (["helm", "catalog"] as const) : changes.libraries;
        admitted = await ports.admit(candidate, libraries);
        if (admitted.kind === "waiting") return defer(input);
        if (admitted.kind === "refused") {
          return Object.freeze({
            outcome: "refused" as const,
            diagnostics: admissionRefused(admitted.diagnostics),
          });
        }
        // The revision is accepted and its owners serve; a delivery hold is reported as for any revision.
        await admitted.deliver().catch(() => undefined);
        return Object.freeze({
          outcome: "accepted" as const,
          acceptedRevisionId: admitted.acceptedRevisionId,
          libraries: Object.freeze([...libraries]),
        });
      } catch (error) {
        return refused(error);
      } finally {
        if (admitted?.kind !== "accepted") await ports.release(candidate);
      }
    })();
    ports.finished?.(candidate, outcome);
    return outcome;
  };
  return Object.freeze({
    swap: (input: InstalledLibrarySwapInputV1) =>
      serial(async () => {
        if (closed) return stamped(refused(new TypeError("the project service is closing")));
        if (await ports.waiting()) return stamped(defer(input));
        deferred = undefined;
        return stamped(await run(input));
      }),
    close() {
      closed = true;
      deferred = undefined;
      unsubscribe();
      return tail.then(() => undefined);
    },
  });
}

/**
 * The owners a prepared swap adopts: the prepared ones while their basis still serves, else ones
 * prepared again on the serving owners (a dependency change was kept in between), after releasing
 * the stale candidate.
 */
export async function librarySwapAdoptionV1<
  Owner,
  Prepared extends { readonly owner: Owner; readonly basis: Owner },
>(input: {
  readonly prepared: Prepared;
  readonly serving: Owner;
  readonly release: (prepared: Prepared) => Promise<void>;
  readonly prepareAgain: (serving: Owner) => Promise<Owner>;
}): Promise<Owner> {
  if (input.prepared.basis === input.serving) return input.prepared.owner;
  await input.release(input.prepared);
  return input.prepareAgain(input.serving);
}
