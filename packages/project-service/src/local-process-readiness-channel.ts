import {
  ownProjectServiceHostChildFailureDiagnostic,
  projectServiceHostChildFailureRow,
  type ProjectServiceHostChildFailureDiagnostic,
} from "@karst/app-host/project-service-child-channels";

const TOKEN = /^[0-9a-f]{32}$/u;

export interface LocalProcessChildFailureV1 {
  readonly revision: 1;
  readonly kind: "failure";
  readonly token: string;
  readonly processId: number;
  readonly generation: number;
  readonly manifestDigest: string;
  readonly versionId: string;
  readonly diagnostic: ProjectServiceHostChildFailureDiagnostic;
}

export interface LocalProcessChildFailureIdentity {
  readonly token: string;
  readonly processId: number;
  readonly generation: number;
  readonly manifestDigest: string;
  readonly versionId: string;
}

export function localProcessChildFailure(
  identity: LocalProcessChildFailureIdentity,
  error: unknown,
): LocalProcessChildFailureV1 {
  // Preserve the real listen failure across the coded child channel. The parent also checks
  // this endpoint against its recorded candidate before considering another internal port.
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "EADDRINUSE" &&
    "syscall" in error &&
    error.syscall === "listen" &&
    "address" in error &&
    error.address === "127.0.0.1" &&
    "port" in error &&
    Number.isInteger(error.port)
  ) {
    error = Object.assign(new Error(error.message), {
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "transition",
          reason: "application-port-in-use",
          port: String(error.port),
        },
      },
      ...("shapeActivated" in error && error.shapeActivated === true
        ? { shapeActivated: true }
        : {}),
    });
  }
  return projectServiceHostChildFailureRow(
    { revision: 1 as const, kind: "failure" as const, ...identity },
    error,
  );
}

/** A host child's coded failure, as the parent received it on readiness or on the activation reply. */
export class LocalProcessChildFailureError extends Error {
  readonly name = "LocalProcessChildFailureError";

  constructor(
    readonly code: string,
    readonly fault: "user" | "system",
    message: string,
    readonly candidateDisposition?: ProjectServiceHostChildFailureDiagnostic["candidateDisposition"],
    readonly repair?: ProjectServiceHostChildFailureDiagnostic["repair"],
    /** The refusing host's serving state has stopped; it ends its process after the refusal. */
    readonly hostStopped = false,
    /** The child committed its shape activation before it failed (`shapeActivated` on the row). */
    readonly shapeActivated = false,
  ) {
    super(message.startsWith(`${code}:`) ? message : `${code}: ${message}`);
    Object.freeze(this);
  }
}

function childFailure(
  value: unknown,
  authenticated = true,
  hostStopped = false,
): LocalProcessChildFailureError {
  const diagnostic = ownProjectServiceHostChildFailureDiagnostic(value);
  return new LocalProcessChildFailureError(
    diagnostic.code,
    diagnostic.fault,
    diagnostic.message,
    // A disposition judges the candidate. A host that authenticated nothing about it cannot
    // make one, and a permanent one would durably permit the candidate's supersession.
    authenticated ? diagnostic.candidateDisposition : undefined,
    diagnostic.repair,
    hostStopped,
    diagnostic.shapeActivated === true,
  );
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(record, key)) ||
    Object.keys(record).some((key) => !keys.includes(key))
  ) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return record;
}

export function childFailureFromReadiness(
  value: unknown,
  expected: LocalProcessChildFailureIdentity,
): LocalProcessChildFailureError | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value) || value.kind !== "failure")
    return undefined;
  const row = exactRecord(
    value,
    [
      "revision",
      "kind",
      "token",
      "processId",
      "generation",
      "manifestDigest",
      "versionId",
      "diagnostic",
    ],
    "local process child failure",
  );
  if (
    row.revision !== 1 ||
    row.kind !== "failure" ||
    typeof row.token !== "string" ||
    !TOKEN.test(row.token) ||
    !Number.isSafeInteger(row.processId) ||
    (row.processId as number) < 1 ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    typeof row.manifestDigest !== "string" ||
    row.manifestDigest.length === 0 ||
    typeof row.versionId !== "string" ||
    row.versionId.length === 0 ||
    row.token !== expected.token ||
    row.processId !== expected.processId ||
    row.generation !== expected.generation ||
    row.manifestDigest !== expected.manifestDigest ||
    row.versionId !== expected.versionId
  ) {
    throw new TypeError("local process child failure differs from the exact launch");
  }
  return childFailure(row.diagnostic);
}

/** The successor a running host was asked to activate, as the parent bound and commanded it. */
interface LocalProcessActivationRefusalAuthority {
  readonly token: string;
  readonly generation: number;
  readonly manifestDigest: string;
  readonly activationDigest: string;
}

/**
 * The running host's coded refusal of a successor, read from its activation reply. Any reply
 * that carries a receipt, or is not a refusal, is `undefined`: the receipt decides it.
 *
 * A refusal has one of two forms. After the host authenticated the successor it names the
 * candidate's token, generation, manifest digest and activation digest. Before that the host has
 * accepted nothing about the candidate, so it names the generation and manifest of the command
 * it read. A late reply to an earlier command differs. A refusal that matches neither form is thrown as a `TypeError` and decides
 * nothing.
 *
 * The first form carries `hostStopped: true` when the host's serving state has stopped (a prior
 * version's disposal failed): that host serves nothing more and ends its process after the reply.
 */
export function childFailureFromActivationRefusal(
  value: unknown,
  expected: LocalProcessActivationRefusalAuthority,
): LocalProcessChildFailureError | undefined {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("ok" in value) ||
    value.ok !== false ||
    "receipt" in value
  )
    return undefined;
  if ("command" in value) {
    const row = exactRecord(
      value,
      ["revision", "ok", "token", "command", "processId", "diagnostic"],
      "runtime successor command refusal",
    );
    if (row.command === null)
      throw new TypeError("runtime successor command refusal differs from the command sent");
    const command = exactRecord(
      row.command,
      ["generation", "manifestDigest"],
      "runtime successor refused command",
    );
    if (
      row.revision !== 1 ||
      row.token !== expected.token ||
      command.generation !== expected.generation ||
      command.manifestDigest !== expected.manifestDigest ||
      !Number.isSafeInteger(row.processId) ||
      (row.processId as number) < 1
    ) {
      throw new TypeError("runtime successor command refusal differs from the command sent");
    }
    return childFailure(row.diagnostic, false);
  }
  const hostStopped = "hostStopped" in value;
  const row = exactRecord(
    value,
    [
      "revision",
      "ok",
      "token",
      "generation",
      "manifestDigest",
      "activationDigest",
      "processId",
      "diagnostic",
      ...(hostStopped ? ["hostStopped"] : []),
    ],
    "runtime successor activation refusal",
  );
  if (
    row.revision !== 1 ||
    row.token !== expected.token ||
    row.generation !== expected.generation ||
    row.manifestDigest !== expected.manifestDigest ||
    row.activationDigest !== expected.activationDigest ||
    !Number.isSafeInteger(row.processId) ||
    (row.processId as number) < 1 ||
    (hostStopped && row.hostStopped !== true)
  ) {
    throw new TypeError(
      "runtime successor activation refusal differs from the candidate authority",
    );
  }
  return childFailure(row.diagnostic, true, hostStopped);
}
