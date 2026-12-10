/**
 * The project diagnostic classes and their guards, one class identity for every package. The
 * constructor brands each instance, so a guard checks class and brand. Project-service checks a
 * code's repair once, where `decodeBoundaryError` rebuilds an error from Worker data.
 */

type ProjectLifecycleFailureReason =
  | "lease-mismatch"
  | "record-conflict"
  | "freshness-unproved"
  | "profile-evidence-invalid"
  | "candidate-failed"
  | "candidate-failed-after-shape-activation"
  | "candidate-cleanup-failed"
  | "runtime-unproved";

interface ProjectLifecycleFailureDiagnostic {
  readonly code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly message: string;
  readonly reason: ProjectLifecycleFailureReason;
  readonly detail: string;
  readonly priorActiveRetained: boolean;
  readonly candidateDisposition?: "transient" | "permanent";
  readonly sourceDiagnostic?: Readonly<{
    readonly code: string;
    readonly fault: "user" | "system";
    readonly message: string;
    readonly repair?: Readonly<{
      readonly id: string;
      readonly params: Readonly<Record<string, string | readonly string[]>>;
    }>;
  }>;
  readonly repair:
    | {
        readonly id: "report-system-fault";
        readonly params: {
          readonly phase:
            | "identity"
            | "inventory"
            | "freshness"
            | "control-read"
            | "control-write"
            | "control-remove"
            | "lock"
            | "transition";
          readonly reason: ProjectLifecycleFailureReason;
          readonly evidence: string;
        };
      }
    | {
        readonly id: "retry-candidate-start";
        readonly params: {
          readonly phase: "transition";
          readonly reason: "candidate-failed-after-shape-activation";
          readonly evidence: string;
          readonly acceptedVersionId: string;
        };
      };
}

/** A repair as the base class holds it: a frozen id and frozen params. */
export interface ProjectDiagnosticRepair {
  readonly id: string;
  readonly params: Readonly<Record<string, unknown>>;
}

const projectDiagnosticInstances = new WeakSet<ProjectDiagnosticError>();
const lifecycleDiagnosticInstances = new WeakSet<ProjectLifecycleDiagnosticError>();

export class ProjectDiagnosticError<
  Code extends string = string,
  Repair extends ProjectDiagnosticRepair = ProjectDiagnosticRepair,
> extends Error {
  readonly repair: Repair;
  /**
   * Present when the error reports other rows with it: this error first, then those rows. Status
   * shows them all; an authoring request refused with this error answers with its own code.
   */
  declare readonly diagnostics?: readonly unknown[];

  constructor(
    readonly code: Code,
    readonly fault: "user" | "system",
    message: string,
    repair: Repair,
    options?: { readonly cause?: unknown; readonly diagnostics?: readonly unknown[] },
  ) {
    super(`${code}: ${message}`, options);
    this.name = "ProjectDiagnosticError";
    this.repair = Object.freeze({
      ...repair,
      params: Object.freeze({ ...repair.params }),
    }) as Repair;
    if (options?.diagnostics !== undefined)
      this.diagnostics = Object.freeze([this, ...options.diagnostics]);
    projectDiagnosticInstances.add(this);
    Object.freeze(this);
  }
}

/** Nominal Error transport for a lifecycle failure and its authenticated source diagnostic. */
export class ProjectLifecycleDiagnosticError extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly reason: ProjectLifecycleFailureReason;
  readonly detail: string;
  readonly priorActiveRetained: boolean;
  readonly candidateDisposition?: "transient" | "permanent";
  readonly repair: Readonly<{
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  }>;

  constructor(failure: ProjectLifecycleFailureDiagnostic) {
    const source = failure.sourceDiagnostic;
    // A source diagnostic's message is the user-facing one. Without it, the reason and detail name
    // the failed step, so a report that keeps only the message (a test report) keeps them too.
    super(
      source?.message ??
        `${failure.code}: ${failure.message} (${failure.reason}): ${failure.detail}`,
    );
    this.name = "ProjectLifecycleDiagnosticError";
    this.code = source?.code ?? failure.code;
    this.fault = source?.fault ?? failure.fault;
    this.reason = failure.reason;
    this.detail = failure.detail;
    this.priorActiveRetained = failure.priorActiveRetained;
    this.candidateDisposition = failure.candidateDisposition;
    // The source diagnostic names why the candidate failed; its repair cannot name the retry
    // that lifts the prior's KST_SHAPE_CHANGED_DURING_WRITE write refusals, so the lifecycle's repair wins.
    const repair =
      failure.repair.id === "retry-candidate-start"
        ? failure.repair
        : (source?.repair ?? failure.repair);
    this.repair = Object.freeze({ id: repair.id, params: Object.freeze({ ...repair.params }) });
    lifecycleDiagnosticInstances.add(this);
    Object.freeze(this);
  }
}

export function lifecycleDiagnosticError(
  failure: ProjectLifecycleFailureDiagnostic,
): ProjectLifecycleDiagnosticError {
  return new ProjectLifecycleDiagnosticError(failure);
}

export function isProjectLifecycleDiagnosticError(
  error: unknown,
): error is ProjectLifecycleDiagnosticError {
  return (
    error instanceof ProjectLifecycleDiagnosticError &&
    lifecycleDiagnosticInstances.has(error) &&
    /^KST_[A-Z0-9_]+$/u.test(error.code) &&
    (error.fault === "user" || error.fault === "system") &&
    typeof error.repair.id === "string" &&
    error.repair.id.length > 0 &&
    (error.candidateDisposition === undefined ||
      error.candidateDisposition === "transient" ||
      error.candidateDisposition === "permanent") &&
    Object.isFrozen(error.repair) &&
    Object.isFrozen(error.repair.params)
  );
}

export function isProjectBoundaryDiagnosticError(
  error: unknown,
): error is ProjectDiagnosticError | ProjectLifecycleDiagnosticError {
  return isProjectDiagnosticError(error) || isProjectLifecycleDiagnosticError(error);
}

/**
 * Nominal boundary guard. A caller-controlled object with a `KST_*` string is
 * not a Karst diagnostic and must be wrapped as the boundary's own KST_PROJECT_HOST_OPERATION_FAILED.
 * An instance is trusted from construction: the typed constructors and `lint-diagnostics` check
 * local codes and repairs, and Worker data is checked before it is rebuilt.
 */
export function isProjectDiagnosticError(error: unknown): error is ProjectDiagnosticError {
  return (
    error instanceof ProjectDiagnosticError &&
    projectDiagnosticInstances.has(error) &&
    Object.isFrozen(error.repair) &&
    Object.isFrozen(error.repair.params)
  );
}

/**
 * Human-facing detail for a caught value. Coded plain objects, such as a
 * returned lifecycle failure that was thrown, keep their code and message
 * instead of collapsing to `[object Object]`. So do attempt results such as a
 * held readiness attempt (`{ kind, diagnostics }`), which readiness milestones
 * carry as their rejection reason.
 */
export function errorDetail(error: unknown): string {
  if (error instanceof ProjectLifecycleDiagnosticError) {
    const step = ` (${error.reason}): ${error.detail}`;
    return error.message.endsWith(step) ? error.message : `${error.message}${step}`;
  }
  if (error instanceof AggregateError) {
    return `${error.message}: ${error.errors.map(errorDetail).join("; ")}`;
  }
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const { code, message, reason, detail, kind, diagnostics } = error as Readonly<
      Record<string, unknown>
    >;
    if (typeof code === "string" && typeof message === "string") {
      return (
        `${code}: ${message}` +
        (typeof reason === "string" ? ` (${reason})` : "") +
        (typeof detail === "string" ? `: ${detail}` : "")
      );
    }
    if (typeof message === "string") return message;
    if (typeof kind === "string") {
      const details = Array.isArray(diagnostics) ? diagnostics.map(errorDetail) : [];
      return details.length === 0 ? kind : `${kind} (${details.join("; ")})`;
    }
    // A plain object without a message renders its data, bounded, never "[object Object]".
    try {
      const json = JSON.stringify(error);
      if (typeof json === "string") return json.length > 500 ? `${json.slice(0, 499)}…` : json;
    } catch {
      /* cyclic or throwing: fall through */
    }
  }
  return String(error);
}

export function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}
