/**
 * The page's program mount host. The
 * served runtime carries only this contract and the mount component; the
 * project browser shell installs the host at boot. The host owns the
 * lifecycle controller: it fetches successor messages through the project gateway,
 * lazily loads the program runtime (never part of the served library),
 * mounts, routes cross-host calls, follows the saved head and reports
 * status. Helm presents this status; it does not re-implement it.
 */

/** A coded diagnostic as the gateway and program runtime report it. */
export interface ProgramHostDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message?: string;
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

export interface ProgramMountStatus {
  /** "starting" until the first render; "running"; "stopped" after a stop or first-load failure. */
  readonly phase: "starting" | "running" | "stopped";
  /**
   * The program's settled head as last read (saved for a durable program, in memory for an
   * unsaved one), or null before the first read.
   */
  readonly settledHead: string | null;
  /** The settled head's compatibility with the current source occurrence. */
  readonly compatibility: "eligible" | "pending" | "suspended" | "missing" | null;
  /** The revision this instance actually runs, or null before it runs. */
  readonly runningRevision: string | null;
  /** Streamed, unsaved declarations are running. */
  readonly streaming: boolean;
  /**
   * The first-load failure, the stop cause, or the last failed in-place update. While running, a
   * KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE here means the host mounted `runningRevision` fresh instead: all its state is new.
   */
  readonly error: readonly ProgramHostDiagnostic[] | null;
  /** Signals the last in-place update reset, by binding name. */
  readonly resetSignals: readonly string[];
}

export interface ProgramMountRequest {
  readonly programId?: string;
  readonly name?: string;
  /** The client entry to render; the program's default entry when absent. */
  readonly entryId?: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly container: Element;
  /** The Solid owner of the mount position, so the program sees its providers. */
  readonly owner: unknown;
}

export interface ProgramMountHandle {
  status(): ProgramMountStatus;
  /**
   * The program shown: fixed for an ID mount. A named mount answers null when its name has no
   * program and undefined until its first name resolution answered.
   */
  programId?(): string | null | undefined;
  /** False: this caller cannot write the program shown, so its conversation is not theirs. */
  writable?(): boolean;
  shownSettledHead?(): string | null;
  /** Called on every status change. Returns the unsubscribe function. */
  subscribe(listener: (status: ProgramMountStatus) => void): () => void;
  /** Idempotent. Releases the activation. */
  dispose(): void;
}

/**
 * Stops a model repair can address and a newly saved revision can clear: the saved
 * head's compatibility with the current source (KST_PROGRAM_ACTIVATION_NOT_READY settled without qualifying, KST_PROGRAM_IMAGE_NOT_CURRENT
 * against a release that is not current, KST_PROGRAM_SUSPENDED suspended; a source-edit stop names these as its reasons) and the program's own client faults
 * (KST_PROGRAM_CLIENT_JSX_UNSUPPORTED unsupported JSX form, KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED resources, KST_PROGRAM_CLIENT_INSTANCE_STOPPED startup or runtime failure, KST_PROGRAM_CLIENT_ENTRY_INVALID
 * entry refused). Host, gateway and image faults are not the program's: no Repair, no reopen.
 * The browser shell's controller and Helm workspace restate it; their tests assert it.
 */
export const REPAIRABLE_STOP_CODES: ReadonlySet<string> = new Set([
  "KST_PROGRAM_CLIENT_JSX_UNSUPPORTED",
  "KST_PROGRAM_CLIENT_RESOURCES_EXHAUSTED",
  "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
  "KST_PROGRAM_CLIENT_ENTRY_INVALID",
  "KST_PROGRAM_ACTIVATION_NOT_READY",
  "KST_PROGRAM_SUSPENDED",
  "KST_PROGRAM_IMAGE_NOT_CURRENT",
]);

/** An explicit Repair request from a stopped mount. */
export interface ProgramRepairRequest {
  readonly programId: string;
  /** The saved head the stopped mount reported; another head refuses KST_PROGRAM_HEAD_CONFLICT. */
  readonly expectedHead: string;
  /** The stop's diagnostics as text, for the repair run. */
  readonly problem?: string;
}

/** A started repair run, or the service's coded refusal (KST_PROGRAM_HEAD_CONFLICT, KST_PROGRAM_GENERATION_REFUSED, ...) or a host fault. */
export type ProgramRepairResult =
  | { readonly ok: true; readonly runId: string }
  | { readonly ok: false; readonly diagnostic: ProgramHostDiagnostic };

export interface ProgramHost {
  mount(request: ProgramMountRequest): ProgramMountHandle;
  /**
   * Starts one `application`-origin repair run for the program at `expectedHead`. Called only
   * when a person clicks the stopped notice's Repair button; nothing repairs automatically.
   * Absent: the notice offers no Repair.
   */
  repair?(request: ProgramRepairRequest): Promise<ProgramRepairResult>;
}

let installed: ProgramHost | undefined;

/** Installed once by the project browser shell at boot. */
export function installProgramHost(host: ProgramHost): void {
  if (installed !== undefined && installed !== host) {
    throw new TypeError("a program host is already installed in this document");
  }
  installed = host;
}

/** The installed host, or undefined when the page has none (for example, outside a Karst project page). */
export function currentProgramHost(): ProgramHost | undefined {
  return installed;
}
