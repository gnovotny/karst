// The project-service host child's launch channels and the protocol both ends speak over them.
//
// The parent (project-service `local-process-lifecycle.ts`) and the child entry
// (`project-service-host-child.ts` with `runProjectServiceHostChild`) import this one layout; only
// a `ProcessLauncher`/`ChildChannels` implementation maps names to transport slots. The protocol
// steps below are written over `ChildChannels` (child) and plain streams taken from a
// `LaunchedProcess` (parent), so the same code runs over inherited descriptors on Node and over
// shared memory in the in-process launcher.
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ShapeRename, ShapeRowRule } from "@karst/db/shape";
import type { ChildChannels, LaunchChannelLayout, LaunchedProcess } from "@karst/os";

/**
 * Order is the Node descriptor order (channel i is descriptor 3 + i): readiness 3, credential 4,
 * gate 5, lifeline 6, progress 7, progress acknowledgement 8, managed-database credential 9,
 * activation command 10, activation reply 11, handler failures 12.
 */
export const PROJECT_SERVICE_HOST_CHILD_CHANNELS = Object.freeze([
  { name: "readiness", direction: "from-child" },
  { name: "credential", direction: "to-child" },
  { name: "gate", direction: "to-child" },
  { name: "lifeline", direction: "to-child" },
  { name: "progress", direction: "from-child" },
  { name: "progress-acknowledgement", direction: "to-child" },
  { name: "database-credential", direction: "to-child" },
  { name: "activation-command", direction: "to-child" },
  { name: "activation-reply", direction: "from-child" },
  { name: "handler-failures", direction: "from-child" },
] as const) satisfies LaunchChannelLayout;

/** A server function's uncoded failure, on its way to the project's log and authoring agent. */
export interface HandlerFailureRow {
  /** A server function's name, or an HTTP entry's method and route. */
  readonly entry: string;
  /** A server function's; an HTTP request has none. */
  readonly invocationId?: string;
  readonly text: string;
}

/**
 * Layout channels a launch opens: `database-credential` only with a managed database (its password)
 * or PGlite (the launch token, once the worker is ready).
 */
export function projectServiceHostChildOmittedChannels(
  databaseChannel: boolean,
): readonly string[] {
  return databaseChannel ? [] : ["database-credential"];
}

export interface ProjectServiceHostChildParentChannels {
  readonly readiness: Readable;
  readonly credential: Writable;
  readonly databaseCredential?: Writable;
  readonly gate: Writable;
  readonly lifeline: Writable;
  readonly progress: Readable;
  readonly progressAcknowledgement: Writable;
  readonly activationCommand: Writable;
  readonly activationReply: Readable;
  readonly handlerFailures: Readable;
}

/** The parent ends of a launched host child's channels. */
export function projectServiceHostChildParentChannels(
  launched: LaunchedProcess,
  databaseChannel: boolean,
): ProjectServiceHostChildParentChannels {
  return Object.freeze({
    readiness: launched.readable("readiness"),
    credential: launched.writable("credential"),
    ...(databaseChannel ? { databaseCredential: launched.writable("database-credential") } : {}),
    gate: launched.writable("gate"),
    lifeline: launched.writable("lifeline"),
    progress: launched.readable("progress"),
    progressAcknowledgement: launched.writable("progress-acknowledgement"),
    activationCommand: launched.writable("activation-command"),
    activationReply: launched.readable("activation-reply"),
    handlerFailures: launched.readable("handler-failures"),
  });
}

// ---------------------------------------------------------------------------------------------
// Failure diagnostic: both sides.

/**
 * The longest line, newline included, that `readChildJsonLine` accepts. A failure row is sized to
 * it where it is built (`projectServiceHostChildFailureRow`).
 */
export const PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT = 8_192;

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;
const MAX_FAILURE_MESSAGE_LENGTH = 2_000;

/** Repair parameter values that cross: a string, or a list of strings (KST_EXISTING_ROWS_VIOLATE_SHAPE `values`). */
type ProjectServiceHostChildRepairParam = string | readonly string[];

interface ProjectServiceHostChildRepair {
  readonly id: string;
  readonly params: Readonly<Record<string, ProjectServiceHostChildRepairParam>>;
}

/**
 * A child failure as it crosses to the parent: on `readiness` for a starting child, and on
 * `activation-reply` for a successor the running host refused. Both carry this one form, so a
 * coded refusal keeps its code, fault, repair and candidate disposition on either path.
 */
export interface ProjectServiceHostChildFailureDiagnostic {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly candidateDisposition?: "transient" | "permanent";
  readonly repair?: ProjectServiceHostChildRepair;
  /**
   * The child committed its shape activation before this failure: the database
   * holds the candidate's shape, so the prior image's writes refuse KST_SHAPE_CHANGED_DURING_WRITE until a host of the
   * candidate starts.
   */
  readonly shapeActivated?: true;
}

function property(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

/** A repair in the crossing form, copied and frozen. Any other shape is no repair. */
function ownRepair(id: unknown, params: unknown): ProjectServiceHostChildRepair | undefined {
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof params !== "object" ||
    params === null ||
    Array.isArray(params)
  )
    return undefined;
  const owned: Array<readonly [string, ProjectServiceHostChildRepairParam]> = [];
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") owned.push([key, value]);
    // The copy turns a hole into `undefined`, so a sparse list is no repair on either side.
    else if (Array.isArray(value)) {
      const list: unknown[] = [...value];
      if (!list.every((entry) => typeof entry === "string")) return undefined;
      owned.push([key, Object.freeze(list as string[])]);
    } else return undefined;
  }
  return Object.freeze({ id, params: Object.freeze(Object.fromEntries(owned)) });
}

/** The diagnostic of a thrown failure. An uncoded one is a KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN system fault. */
function failureDiagnostic(error: unknown): ProjectServiceHostChildFailureDiagnostic {
  const selectedCode = property(error, "code");
  const selectedFault = property(error, "fault");
  const selectedDisposition = property(error, "candidateDisposition");
  const shapeActivated = property(error, "shapeActivated") === true;
  const thrownMessage = error instanceof Error ? error.message : error;
  const message = typeof thrownMessage === "string" ? thrownMessage : "";
  const repair = ownRepair(
    property(property(error, "repair"), "id"),
    property(property(error, "repair"), "params"),
  );
  return Object.freeze({
    code:
      typeof selectedCode === "string" && DIAGNOSTIC_CODE.test(selectedCode)
        ? selectedCode
        : "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
    fault: selectedFault === "user" || selectedFault === "system" ? selectedFault : "system",
    message: message.slice(0, MAX_FAILURE_MESSAGE_LENGTH) || "project-service host child refused",
    ...(selectedDisposition === "transient" || selectedDisposition === "permanent"
      ? { candidateDisposition: selectedDisposition }
      : {}),
    ...(repair === undefined ? {} : { repair }),
    ...(shapeActivated ? { shapeActivated: true as const } : {}),
  });
}

/**
 * Child side: `error`, marked as thrown after the child committed its shape activation. The mark
 * crosses on the failure row (`shapeActivated`); the error's own fields cross unchanged.
 */
export function shapeActivatedFailure(error: unknown): unknown {
  if (typeof error === "object" && error !== null && Object.isExtensible(error)) {
    Object.defineProperty(error, "shapeActivated", { value: true });
    return error;
  }
  const copy = new Error(error instanceof Error ? error.message : String(error));
  if (typeof error === "object" && error !== null) Object.assign(copy, error);
  return Object.defineProperty(copy, "shapeActivated", { value: true });
}

/**
 * Child side: `identity` plus the diagnostic of a thrown failure, as the one JSON line the parent
 * reads. A row longer than `PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT` is shortened here: the repair
 * is left out whole (never cut, so a list is never partial), then the message is cut to the
 * longest prefix that fits. Code, fault, candidate disposition and the shape-activated mark always cross.
 */
export function projectServiceHostChildFailureRow<
  Identity extends Readonly<Record<string, unknown>>,
>(
  identity: Identity,
  error: unknown,
): Readonly<Identity & { readonly diagnostic: ProjectServiceHostChildFailureDiagnostic }> {
  const row = (diagnostic: ProjectServiceHostChildFailureDiagnostic) =>
    Object.freeze({ ...identity, diagnostic });
  // Characters past the limit, counting the newline the writer appends.
  const excess = (diagnostic: ProjectServiceHostChildFailureDiagnostic): number =>
    JSON.stringify(row(diagnostic)).length + 1 - PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT;
  const complete = failureDiagnostic(error);
  if (excess(complete) <= 0) return row(complete);
  const { repair: _repair, ...unrepaired } = complete;
  if (excess(unrepaired) <= 0) return row(Object.freeze(unrepaired));
  // JSON escapes some characters to as many as six, so the cut counts each one's escaped length.
  let room = -excess({ ...unrepaired, message: "" });
  let message = "";
  for (const character of unrepaired.message) {
    room -= JSON.stringify(character).length - 2;
    // The parent requires a message, so the first character stays.
    if (room < 0 && message.length > 0) break;
    message += character;
  }
  return row(Object.freeze({ ...unrepaired, message }));
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(record, key))
  ) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return record;
}

/** Parent side: the exact diagnostic a child wrote. Anything else is refused. */
export function ownProjectServiceHostChildFailureDiagnostic(
  value: unknown,
): ProjectServiceHostChildFailureDiagnostic {
  const at = "project-service host child failure diagnostic";
  const row = exactRecord(
    value,
    [
      "code",
      "fault",
      "message",
      ...(property(value, "candidateDisposition") === undefined ? [] : ["candidateDisposition"]),
      ...(property(value, "repair") === undefined ? [] : ["repair"]),
      ...(property(value, "shapeActivated") === undefined ? [] : ["shapeActivated"]),
    ],
    at,
  );
  const { code, fault, message, candidateDisposition, shapeActivated } = row;
  if (
    typeof code !== "string" ||
    !DIAGNOSTIC_CODE.test(code) ||
    (fault !== "user" && fault !== "system") ||
    typeof message !== "string" ||
    message.length === 0 ||
    message.length > MAX_FAILURE_MESSAGE_LENGTH ||
    (candidateDisposition !== undefined &&
      candidateDisposition !== "transient" &&
      candidateDisposition !== "permanent") ||
    (shapeActivated !== undefined && shapeActivated !== true)
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  let repair: ProjectServiceHostChildRepair | undefined;
  if (row.repair !== undefined) {
    const encoded = exactRecord(row.repair, ["id", "params"], `${at} repair`);
    repair = ownRepair(encoded.id, encoded.params);
    if (repair === undefined) throw new TypeError(`${at} repair is invalid`);
  }
  return Object.freeze({
    code,
    fault,
    message,
    ...(candidateDisposition === undefined ? {} : { candidateDisposition }),
    ...(repair === undefined ? {} : { repair }),
    ...(shapeActivated === undefined ? {} : { shapeActivated: true as const }),
  });
}

/** What the running host authenticated of a successor before it refused it. */
interface ProjectServiceHostChildActivationRefusalAuthority {
  readonly token: string;
  readonly generation: number;
  readonly manifestDigest: string;
  readonly activationDigest: string;
  readonly processId: number;
  /** The host's serving state has stopped: it serves nothing and ends its process after this reply. */
  readonly hostStopped?: boolean;
}

/** Child side: the activation reply for an authenticated successor refused before the host commit. */
export function projectServiceHostChildActivationRefusal(
  authority: ProjectServiceHostChildActivationRefusalAuthority,
  error: unknown,
): Readonly<Record<string, unknown>> {
  return projectServiceHostChildFailureRow(
    {
      revision: 1,
      ok: false,
      token: authority.token,
      generation: authority.generation,
      manifestDigest: authority.manifestDigest,
      activationDigest: authority.activationDigest,
      processId: authority.processId,
      ...(authority.hostStopped === true ? { hostStopped: true } : {}),
    },
    error,
  );
}

/**
 * The activation command a running host refused before it authenticated the successor: the
 * host's launch token and the generation/manifest the command named, `null` when it did not parse.
 */
interface ProjectServiceHostChildCommandRefusalIdentity {
  readonly token: string;
  readonly command: Readonly<{ generation: number; manifestDigest: string }> | null;
  readonly processId: number;
}

/**
 * Child side: the activation reply for a command refused before the host authenticated its
 * successor (malformed issuer data, the host-static boundary, KST_SERVER_ACTIVATION_HANDOFF_REFUSED). The host has no manifest or
 * activation digest it could vouch for at that point, so the reply names the command instead.
 */
export function projectServiceHostChildCommandRefusal(
  command: ProjectServiceHostChildCommandRefusalIdentity,
  error: unknown,
): Readonly<Record<string, unknown>> {
  return projectServiceHostChildFailureRow(
    {
      revision: 1,
      ok: false,
      token: command.token,
      command: command.command,
      processId: command.processId,
    },
    error,
  );
}

// ---------------------------------------------------------------------------------------------
// Preview lines: both sides.

/** The preview a provisional update belongs to, and the saved state its candidate was computed on. */
export interface ProjectServiceHostChildPreviewBinding {
  readonly epoch: string;
  readonly callId: string;
  /** `recordId` null: the saved image runs no interpreted record. */
  readonly basis: { readonly recordId: string | null; readonly releaseImageId: string };
}

/**
 * A preview candidate's data shape transition inputs, as activation takes them: its declared and
 * answered renames and its answered row rules, each list in its canonical order; both empty when
 * it has none. The host's preview views lower them as activation does.
 */
export interface ProjectServiceHostChildPreviewShape {
  readonly renames: readonly ShapeRename[];
  readonly rowRules: readonly ShapeRowRule[];
}

/** No renames and no row rules. */
export const NO_PREVIEW_SHAPE: ProjectServiceHostChildPreviewShape = Object.freeze({
  renames: Object.freeze([]),
  rowRules: Object.freeze([]),
});

/**
 * The executor's refusals of a provisional update that a held preview names as its own `reason`: the
 * candidate's server difference against the saved state (`#continuityOf`, purpose `preview`), the
 * Worker's in-place refusals and the apply's drain bound.
 */
export const PREVIEW_EXECUTOR_HELD_REASONS = [
  "package",
  "http-entry",
  "route",
  "esm-module",
  "bridge",
  "schema-import",
  "strict-record",
  "record-unchanged",
  "executor",
  "modules-changed",
  "module-statement-changed",
  "module-state-written",
  "class-changed",
  "roster-changed",
  "drain-timeout",
  "initialization-threw",
] as const;

/**
 * A held preview's closed `reason` (`ServerHost.applyPreview`): why the host held a provisional update
 * with nothing applied. `not-in-place` carries an executor reason this list does not name.
 */
export const PREVIEW_HELD_REASONS = [
  "activation-pending",
  "preview-applied",
  "pin-policy",
  "basis-moved",
  "database-unprovisioned",
  ...PREVIEW_EXECUTOR_HELD_REASONS,
  "not-in-place",
] as const;
export type PreviewHeldReason = (typeof PREVIEW_HELD_REASONS)[number];

/**
 * A held server preview (`ServerHost.applyPreview`): the running server did not apply the change
 * provisionally and nothing of it ran; the change shows at its save. `detail` carries the
 * executor's reason (`not-in-place`), KST_SERVER_MODULE_INIT_FAILED (`initialization-threw`) or what
 * differs. Not a diagnostic: the project service counts it by `reason`, and it reaches neither the
 * agent nor a page.
 */
export class ServerPreviewHeld extends Error {
  readonly reason: PreviewHeldReason;
  readonly detail?: string;
  constructor(reason: PreviewHeldReason, message: string, detail?: string, cause?: unknown) {
    super(
      `the server preview is held (${reason}): ${message}`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "ServerPreviewHeld";
    this.reason = reason;
    if (detail !== undefined) this.detail = detail;
  }
}

/**
 * Why the host ended an applied preview on its own (`ServerHost.onPreviewEnded`): a release
 * activation, an environment apply or the loss of its Worker.
 */
export type ProjectServiceHostChildPreviewEndReason = "activation" | "environment" | "worker-lost";

/**
 * A preview line on `activation-reply`, beside the successor replies: the answer to a
 * `preview-apply` or `preview-abort` command, in command order, or an end the host started.
 */
export type ProjectServiceHostChildPreviewLine =
  | Readonly<{
      revision: 1;
      kind: "preview-result";
      epoch: string;
      op: "apply" | "abort";
      ok: true;
      /** An apply whose candidate the server already ran (the saved one, or the epoch's applied preview). */
      unchanged?: true;
      /** An apply that replaced its epoch's preview and applied nothing: the saved server runs. */
      reverted?: true;
    }>
  | Readonly<{
      revision: 1;
      kind: "preview-result";
      epoch: string;
      op: "apply";
      ok: false;
      /** The apply held the preview ({@link ServerPreviewHeld}): nothing changed. */
      held: PreviewHeldReason;
    }>
  | Readonly<{
      revision: 1;
      kind: "preview-result";
      epoch: string;
      op: "apply" | "abort";
      ok: false;
      /** The stopped host's own fault; false for any other failure. */
      refused: boolean;
      failure: ProjectServiceHostChildFailureDiagnostic;
    }>
  | Readonly<{
      revision: 1;
      kind: "preview-ended";
      epoch: string;
      reason: ProjectServiceHostChildPreviewEndReason;
    }>
  /** The answer to a `database-attach` command: attached, or its coded failure. */
  | Readonly<{ revision: 1; kind: "database-attached"; ok: true }>
  | Readonly<{
      revision: 1;
      kind: "database-attached";
      ok: false;
      failure: ProjectServiceHostChildFailureDiagnostic;
    }>
  /** The answer to an `environment-apply` command. */
  | Readonly<
      { revision: 1; kind: "environment-applied" } & ProjectServiceHostChildEnvironmentApplied
    >
  /**
   * The answer to a `resources` command `id` (Helm's Resources tab): the child's
   * `process.cpuUsage()` user and system microseconds together, and its resident set size.
   */
  | Readonly<{ revision: 1; kind: "resources"; id: number; cpuMicros: number; rssBytes: number }>;

/**
 * An `environment-apply` command's content (`ServerHost.applyEnvironment`): each name whose
 * effective value changed with its new value, or null where it is now absent, and the project
 * `.env` entry names after the change.
 */
export interface ProjectServiceHostChildEnvironmentApply {
  readonly changes: readonly (readonly [name: string, value: string | null])[];
  readonly names: readonly string[];
}

/**
 * How an `environment-apply` command ended (`ServerHost.applyEnvironment`'s answer), with the
 * serving image's renewed opaque `serverSide` value when it has one. A failure carries a
 * diagnostic code and a reason token: never a message or other free text, so no value of the
 * environment can cross in it.
 */
export type ProjectServiceHostChildEnvironmentApplied =
  | {
      readonly outcome: "in-place" | "generation" | "no-server-code";
      readonly serverSide?: string;
    }
  | { readonly outcome: "failed"; readonly code: string; readonly reason: string };

/** At most this many changed names, and this many `.env` names, in one `environment-apply` line. */
export const PROJECT_SERVICE_HOST_CHILD_ENVIRONMENT_NAMES_LIMIT = 16_384;

const ENVIRONMENT_FAILURE_CODE = /^KST_[A-Z0-9_]+$/u;
const ENVIRONMENT_FAILURE_REASON = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const ENVIRONMENT_SERVER_SIDE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/**
 * The names a launch sets last in the child's environment (`launchProjectServiceHostChild`): the
 * project's package root, its runtime-only packages and the `.env` name list. No effective
 * environment holds them and no apply command names them (the executor derives
 * `KARST_PROJECT_ENVIRONMENT_NAMES` from the command's name list).
 */
export const PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES = Object.freeze([
  "KARST_PROJECT_PACKAGE_ROOT",
  "KARST_RUNTIME_ONLY_PACKAGES",
  "KARST_PROJECT_ENVIRONMENT_NAMES",
] as const);
const ENVIRONMENT_LAUNCH_NAMES: readonly string[] = PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES;

/** A name a process environment can hold: not empty, and without `=` or NUL. */
function environmentName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[=\0]/u.test(value);
}

/**
 * Child side: the exact content of an `environment-apply` command line. A malformed line throws a
 * `TypeError` whose message names no name and no value: changed names are distinct, none is a name
 * the launch sets, a value is a string without NUL or null, and the `.env` names are distinct.
 */
export function ownProjectServiceHostChildEnvironmentApply(
  value: unknown,
): ProjectServiceHostChildEnvironmentApply {
  const invalid = (): TypeError => new TypeError("project-service environment apply is invalid");
  let row: Record<string, unknown>;
  try {
    row = exactRecord(
      value,
      ["revision", "kind", "changes", "names"],
      "project-service environment apply",
    );
  } catch {
    throw invalid();
  }
  const { changes, names } = row;
  if (
    row.revision !== 1 ||
    row.kind !== "environment-apply" ||
    !Array.isArray(changes) ||
    !Array.isArray(names) ||
    changes.length > PROJECT_SERVICE_HOST_CHILD_ENVIRONMENT_NAMES_LIMIT ||
    names.length > PROJECT_SERVICE_HOST_CHILD_ENVIRONMENT_NAMES_LIMIT ||
    !names.every(environmentName) ||
    new Set(names).size !== names.length
  )
    throw invalid();
  const changed = new Set<string>();
  const owned = changes.map((change: unknown): readonly [string, string | null] => {
    if (!Array.isArray(change) || change.length !== 2) throw invalid();
    const [name, next] = change as readonly unknown[];
    if (
      !environmentName(name) ||
      changed.has(name) ||
      ENVIRONMENT_LAUNCH_NAMES.includes(name) ||
      (next !== null && (typeof next !== "string" || next.includes("\0")))
    )
      throw invalid();
    changed.add(name);
    return Object.freeze([name, next] as const);
  });
  return Object.freeze({
    changes: Object.freeze(owned),
    names: Object.freeze([...(names as readonly string[])]),
  });
}

/**
 * The exact answer of an environment apply; anything else throws a `TypeError`.
 *
 * Security (FILE, COMMENT): the renewed `serverSide` reaches pages (`servedFactsOfRecord`), so
 * every save of an image with server code, a secret-only one too, is visible as a new value and
 * cursor to an unauthenticated page; no value crosses, since only a UUID passes here. Reassess
 * before admitting external users.
 */
function ownEnvironmentApplied(
  row: Readonly<Record<string, unknown>>,
  at: string,
): ProjectServiceHostChildEnvironmentApplied {
  const { outcome, code, reason, serverSide } = row;
  if (outcome === "in-place" || outcome === "generation" || outcome === "no-server-code") {
    if (serverSide === undefined) return Object.freeze({ outcome });
    // The host's value is a random UUID; anything else is refused, never passed on.
    if (typeof serverSide !== "string" || !ENVIRONMENT_SERVER_SIDE.test(serverSide))
      throw new TypeError(`${at} is invalid`);
    return Object.freeze({ outcome, serverSide });
  }
  if (
    outcome !== "failed" ||
    typeof code !== "string" ||
    !ENVIRONMENT_FAILURE_CODE.test(code) ||
    typeof reason !== "string" ||
    reason.length > 128 ||
    !ENVIRONMENT_FAILURE_REASON.test(reason)
  )
    throw new TypeError(`${at} is invalid`);
  return Object.freeze({ outcome, code, reason });
}

/** The longest preview epoch either side accepts. */
export const PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT = 256;

function previewEpoch(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= PROJECT_SERVICE_HOST_CHILD_PREVIEW_EPOCH_LIMIT
  );
}

/**
 * Child side: one preview command's answer; with `failure`, its coded error and whether it is a
 * refusal; `held`, an apply the host held; `unchanged` or `reverted`, an apply that applied
 * nothing. A gone parent loses it.
 */
export function writeProjectServiceHostChildPreviewResult(
  channels: ChildChannels,
  epoch: string,
  op: "apply" | "abort",
  failure?:
    | { readonly error: unknown; readonly refused: boolean }
    | { readonly held: PreviewHeldReason }
    | { readonly unchanged: true }
    | { readonly reverted: true },
): void {
  const identity = { revision: 1, kind: "preview-result", epoch, op } as const;
  const line =
    failure !== undefined && "held" in failure
      ? { ...identity, ok: false, held: failure.held }
      : failure === undefined || !("error" in failure)
        ? { ...identity, ok: true, ...failure }
        : (() => {
            // The failure row's size cut; `failure` is a shorter key than `diagnostic`.
            const { diagnostic, ...row } = projectServiceHostChildFailureRow(
              { ...identity, ok: false, refused: failure.refused },
              failure.error,
            );
            return { ...row, failure: diagnostic };
          })();
  try {
    writeProjectServiceHostChildActivationReply(channels, line);
  } catch {
    // The parent is gone: no one waits for the answer.
  }
}

/** Child side: the host ended the applied preview `epoch` on its own. A gone parent loses it. */
export function writeProjectServiceHostChildPreviewEnded(
  channels: ChildChannels,
  epoch: string,
  reason: ProjectServiceHostChildPreviewEndReason,
): void {
  try {
    writeProjectServiceHostChildActivationReply(channels, {
      revision: 1,
      kind: "preview-ended",
      epoch,
      reason,
    });
  } catch {
    // The parent is gone, and with it every preview it owned.
  }
}

/**
 * Child side: the answer to a `database-attach` command; with `error`, the attach failed and
 * changed nothing. A gone parent loses it.
 */
export function writeProjectServiceHostChildDatabaseAttached(
  channels: ChildChannels,
  error?: unknown,
): void {
  const identity = { revision: 1, kind: "database-attached" } as const;
  const line =
    error === undefined
      ? { ...identity, ok: true }
      : (() => {
          const { diagnostic, ...row } = projectServiceHostChildFailureRow(
            { ...identity, ok: false },
            error,
          );
          return { ...row, failure: diagnostic };
        })();
  try {
    writeProjectServiceHostChildActivationReply(channels, line);
  } catch {
    // The parent is gone: no one waits for the answer.
  }
}

/**
 * Child side: the answer to an `environment-apply` command: its outcome and, of a failure, its
 * code and reason token alone (any other member of `applied` stays here). An answer that is not
 * exact (a failure whose code or reason is not a code or a token) crosses as a KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN
 * `environment-answer-invalid` failure. A gone parent loses it.
 */
export function writeProjectServiceHostChildEnvironmentApplied(
  channels: ChildChannels,
  applied: ProjectServiceHostChildEnvironmentApplied,
): void {
  let answer: ProjectServiceHostChildEnvironmentApplied;
  try {
    answer = ownEnvironmentApplied(
      applied as Readonly<Record<string, unknown>>,
      "project-service environment apply answer",
    );
  } catch {
    answer = {
      outcome: "failed",
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      reason: "environment-answer-invalid",
    };
  }
  try {
    writeProjectServiceHostChildActivationReply(channels, {
      revision: 1,
      kind: "environment-applied",
      ...answer,
    });
  } catch {
    // The parent is gone: no one waits for the answer.
  }
}

/**
 * Child side: the answer to the `resources` command `id`, written at once, beside any activation
 * in progress. A gone parent loses it.
 */
export function writeProjectServiceHostChildResources(channels: ChildChannels, id: number): void {
  const cpu = process.cpuUsage();
  try {
    writeProjectServiceHostChildActivationReply(channels, {
      revision: 1,
      kind: "resources",
      id,
      cpuMicros: cpu.user + cpu.system,
      rssBytes: process.memoryUsage.rss(),
    });
  } catch {
    // The parent is gone: no one waits for the answer.
  }
}

/** Parent side: whether a reply line is a preview line, routed apart from successor replies. */
function isPreviewLine(value: unknown): boolean {
  const kind = property(value, "kind");
  return (
    kind === "preview-result" ||
    kind === "preview-ended" ||
    kind === "database-attached" ||
    kind === "environment-applied" ||
    kind === "resources"
  );
}

/** Parent side: the exact preview line a child wrote. Anything else is refused. */
export function ownProjectServiceHostChildPreviewLine(
  value: unknown,
): ProjectServiceHostChildPreviewLine {
  const at = "project-service host child preview line";
  if (property(value, "kind") === "resources") {
    const row = exactRecord(value, ["revision", "kind", "id", "cpuMicros", "rssBytes"], at);
    if (
      row.revision !== 1 ||
      !Number.isSafeInteger(row.id) ||
      (row.id as number) < 1 ||
      typeof row.cpuMicros !== "number" ||
      !Number.isFinite(row.cpuMicros) ||
      row.cpuMicros < 0 ||
      !Number.isSafeInteger(row.rssBytes) ||
      (row.rssBytes as number) < 0
    )
      throw new TypeError(`${at} is invalid`);
    return Object.freeze({
      revision: 1,
      kind: "resources",
      id: row.id as number,
      cpuMicros: row.cpuMicros,
      rssBytes: row.rssBytes as number,
    });
  }
  if (property(value, "kind") === "environment-applied") {
    const failed = property(value, "outcome") === "failed";
    const renewed = !failed && property(value, "serverSide") !== undefined;
    const row = exactRecord(
      value,
      [
        "revision",
        "kind",
        "outcome",
        ...(failed ? ["code", "reason"] : []),
        ...(renewed ? ["serverSide"] : []),
      ],
      at,
    );
    if (row.revision !== 1) throw new TypeError(`${at} is invalid`);
    return Object.freeze({
      revision: 1,
      kind: "environment-applied",
      ...ownEnvironmentApplied(row, at),
    });
  }
  if (property(value, "kind") === "database-attached") {
    const ok = property(value, "ok");
    const row = exactRecord(
      value,
      ["revision", "kind", "ok", ...(ok === false ? ["failure"] : [])],
      at,
    );
    if (row.revision !== 1 || typeof row.ok !== "boolean") throw new TypeError(`${at} is invalid`);
    return row.ok
      ? Object.freeze({ revision: 1, kind: "database-attached", ok: true })
      : Object.freeze({
          revision: 1,
          kind: "database-attached",
          ok: false,
          failure: ownProjectServiceHostChildFailureDiagnostic(row.failure),
        });
  }
  if (property(value, "kind") === "preview-ended") {
    const row = exactRecord(value, ["revision", "kind", "epoch", "reason"], at);
    if (
      row.revision !== 1 ||
      !previewEpoch(row.epoch) ||
      (row.reason !== "activation" && row.reason !== "environment" && row.reason !== "worker-lost")
    )
      throw new TypeError(`${at} is invalid`);
    return Object.freeze({
      revision: 1,
      kind: "preview-ended",
      epoch: row.epoch,
      reason: row.reason,
    });
  }
  const ok = property(value, "ok");
  // At most one of them, on an apply's answer.
  const answer = (["unchanged", "reverted"] as const).filter(
    (name) => ok === true && property(value, name) !== undefined,
  );
  const held = ok === false && property(value, "held") !== undefined;
  const row = exactRecord(
    value,
    [
      "revision",
      "kind",
      "epoch",
      "op",
      "ok",
      ...(held ? ["held"] : ok === false ? ["refused", "failure"] : []),
      ...answer,
    ],
    at,
  );
  if (
    row.revision !== 1 ||
    row.kind !== "preview-result" ||
    !previewEpoch(row.epoch) ||
    (row.op !== "apply" && row.op !== "abort") ||
    typeof row.ok !== "boolean" ||
    (held
      ? row.op !== "apply" || !(PREVIEW_HELD_REASONS as readonly unknown[]).includes(row.held)
      : !row.ok && typeof row.refused !== "boolean") ||
    (answer.length > 0 && (answer.length > 1 || row[answer[0]!] !== true || row.op !== "apply"))
  )
    throw new TypeError(`${at} is invalid`);
  if (held)
    return Object.freeze({
      revision: 1,
      kind: "preview-result",
      epoch: row.epoch as string,
      op: "apply",
      ok: false,
      held: row.held as PreviewHeldReason,
    });
  const identity = { revision: 1, kind: "preview-result", epoch: row.epoch, op: row.op } as const;
  return row.ok
    ? Object.freeze({
        ...identity,
        ok: true,
        ...(answer[0] === "unchanged"
          ? { unchanged: true as const }
          : answer[0] === "reverted"
            ? { reverted: true as const }
            : {}),
      })
    : Object.freeze({
        ...identity,
        ok: false,
        refused: row.refused as boolean,
        failure: ownProjectServiceHostChildFailureDiagnostic(row.failure),
      });
}

/** Parent side: where a launch's reply reader routes preview lines. */
export interface ProjectServiceHostChildPreviewSink {
  line(line: ProjectServiceHostChildPreviewLine): void;
  /** The reply channel failed or ended: no line follows. Called once. */
  ended(error: Error): void;
}

// ---------------------------------------------------------------------------------------------
// Parent side.

/** Writes one line and ends the channel (gate, credentials). */
export async function endChannelWithLine(stream: Writable, value: string): Promise<void> {
  await new Promise<void>((resolveWrite, reject) => {
    stream.once("error", reject);
    stream.end(`${value}\n`, () => resolveWrite());
  });
}

/**
 * `value` as one line of JSON text, without its newline. JSON leaves U+2028 and U+2029 raw inside
 * a string and `readline`, which reads the command and handler-failure channels, ends a line at
 * either: escaped here, every line crosses whole, whatever source text or value it carries.
 */
export function jsonLine(value: unknown): string {
  return JSON.stringify(value).replace(/[\u2028\u2029]/gu, unicodeEscape);
}

/** Writes one JSON line ({@link jsonLine}) and keeps the channel open (activation commands). */
export async function writeJsonLine(stream: Writable, value: unknown): Promise<void> {
  await new Promise<void>((resolveWrite, reject) => {
    const onError = (error: Error): void => reject(error);
    stream.once("error", onError);
    stream.write(`${jsonLine(value)}\n`, (error) => {
      stream.off("error", onError);
      if (error === null || error === undefined) resolveWrite();
      else reject(error);
    });
  });
}

/** Reads exactly one bounded JSON line (launch readiness). */
export function readChildJsonLine(stream: Readable, timeoutMs: number): Promise<unknown> {
  return new Promise((resolveReadiness, reject) => {
    let bytes = "";
    const finish = (error?: Error, value?: unknown): void => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("error", onError);
      stream.off("end", onEnd);
      stream.off("close", onClose);
      if (error !== undefined) reject(error);
      else resolveReadiness(value);
    };
    const onError = (error: Error): void => finish(error);
    const onEnd = (): void =>
      finish(new Error("local process readiness channel ended without evidence"));
    const onClose = (): void =>
      finish(new Error("local process readiness channel closed without evidence"));
    const onData = (chunk: Buffer | string): void => {
      bytes += chunk.toString();
      if (bytes.length > PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT) {
        finish(new Error("local process readiness evidence exceeded its bound"));
        return;
      }
      const newline = bytes.indexOf("\n");
      if (newline === -1) return;
      if (bytes.slice(newline + 1).length !== 0) {
        finish(new Error("local process readiness channel returned trailing bytes"));
        return;
      }
      try {
        finish(undefined, JSON.parse(bytes.slice(0, newline)) as unknown);
      } catch (error) {
        finish(
          new Error("local process readiness channel returned malformed JSON", { cause: error }),
        );
      }
    };
    const timer = setTimeout(
      () => finish(new Error(`local process readiness channel timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
    stream.setEncoding("utf8");
    stream.on("data", onData);
    stream.once("error", onError);
    stream.once("end", onEnd);
    stream.once("close", onClose);
    if (stream.destroyed || stream.readableEnded) onClose();
  });
}

/**
 * One launch-scoped reader preserves coalesced and partial activation messages. With `previews`,
 * preview lines go to it in order and every other line to `read`, so neither stream of replies
 * can take the other's; a malformed preview line fails the channel.
 */
export function createChildJsonLineReader(
  stream: Readable,
  previews?: ProjectServiceHostChildPreviewSink,
): {
  read(timeoutMs?: number): Promise<unknown>;
} {
  const lines: unknown[] = [];
  let pending = "";
  let failure: Error | undefined;
  let waiter: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
  const fail = (error: Error): void => {
    if (failure === undefined) {
      failure = error;
      previews?.ended(error);
    }
    waiter?.reject(failure);
    waiter = undefined;
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    if (failure !== undefined) return;
    pending += chunk;
    for (let newline = pending.indexOf("\n"); newline !== -1; newline = pending.indexOf("\n")) {
      if (newline + 1 > PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT) {
        fail(new Error("activation message exceeded its bound"));
        return;
      }
      let value: unknown;
      try {
        value = JSON.parse(pending.slice(0, newline)) as unknown;
      } catch (cause) {
        fail(new Error("activation channel returned malformed JSON", { cause }));
        return;
      }
      pending = pending.slice(newline + 1);
      if (previews !== undefined && isPreviewLine(value)) {
        let line: ProjectServiceHostChildPreviewLine;
        try {
          line = ownProjectServiceHostChildPreviewLine(value);
        } catch (cause) {
          fail(new Error("activation channel returned a malformed preview line", { cause }));
          return;
        }
        previews.line(line);
      } else if (waiter === undefined) lines.push(value);
      else {
        const current = waiter;
        waiter = undefined;
        current.resolve(value);
      }
    }
    if (pending.length >= PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT) {
      fail(new Error("activation message exceeded its bound"));
    }
  });
  stream.on("error", fail);
  stream.once("end", () => fail(new Error("activation channel ended without evidence")));
  stream.once("close", () => fail(new Error("activation channel closed without evidence")));
  if (stream.destroyed || stream.readableEnded) fail(new Error("activation channel is closed"));
  return Object.freeze({
    read(timeoutMs?: number): Promise<unknown> {
      if (lines.length > 0) return Promise.resolve(lines.shift());
      if (failure !== undefined) return Promise.reject(failure);
      if (waiter !== undefined)
        return Promise.reject(new Error("activation channel already has a reader"));
      return new Promise((resolve, reject) => {
        const timer =
          timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                fail(new Error(`activation reply timed out after ${timeoutMs}ms`));
              }, timeoutMs);
        waiter = {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
      });
    },
  });
}

/** The acknowledgement that releases a child blocked at `point`. */
export function projectServiceHostChildCheckpointChallenge(token: string, point: string): string {
  return `${token}:${point}\n`;
}

async function acknowledgeCheckpoint(stream: Writable, challenge: string): Promise<void> {
  await new Promise<void>((resolveWrite, reject) => {
    const onError = (error: Error): void => finish(error);
    const finish = (error?: Error | null): void => {
      stream.off("error", onError);
      if (error === null || error === undefined) resolveWrite();
      else reject(error);
    };
    stream.once("error", onError);
    stream.write(challenge, finish);
  });
}

/**
 * Serves every checkpoint the child reports on `progress`. `answer` validates one evidence row,
 * does the parent's work for that point and returns the acknowledgement; the child stays blocked
 * until it is written. Resolves when the child closes `progress`.
 */
export async function serveProjectServiceHostChildCheckpoints(
  progress: Readable,
  acknowledgement: Writable,
  answer: (evidence: unknown) => Promise<string>,
): Promise<void> {
  let pending = "";
  progress.setEncoding("utf8");
  for await (const chunk of progress) {
    pending += String(chunk);
    if (pending.length > 32_768)
      throw new TypeError("local process checkpoint evidence exceeded its bound");
    for (let newline = pending.indexOf("\n"); newline !== -1; newline = pending.indexOf("\n")) {
      const encoded = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      await acknowledgeCheckpoint(acknowledgement, await answer(JSON.parse(encoded) as unknown));
    }
  }
  if (pending.length !== 0)
    throw new TypeError("local process checkpoint channel ended with partial evidence");
}

// ---------------------------------------------------------------------------------------------
// Child side.

/**
 * Waits for the parent to open the launch gate with `token`, while watching the lifeline. Before
 * admission a lost lifeline rejects; after admission it calls `onParentLost` (the Node child
 * signals itself). Returns the function that releases the lifeline.
 */
export async function admitProjectServiceHostChild(
  channels: ChildChannels,
  token: string,
  onParentLost: () => void,
): Promise<() => void> {
  const gate = channels.readable("gate");
  const lifeline = channels.readable("lifeline");
  gate.setEncoding("utf8");
  lifeline.resume();
  let gateBytes = "";
  const admitted = new Promise<void>((resolveGate, rejectGate) => {
    gate.on("data", (chunk: string | Buffer) => {
      gateBytes += String(chunk);
      if (gateBytes.length > token.length + 1) {
        gate.destroy();
        rejectGate(new TypeError("project-service launch gate is invalid"));
      }
    });
    gate.once("end", () => {
      if (gateBytes === `${token}\n`) resolveGate();
      else rejectGate(new TypeError("project-service launch gate is invalid"));
    });
    gate.once("error", rejectGate);
  });
  let admittedByParent = false;
  const orphaned = new Promise<never>((_resolve, rejectOrphan) => {
    const refuse = (): void => {
      gate.destroy();
      if (admittedByParent) onParentLost();
      else rejectOrphan(new Error("project-service launch parent disappeared before admission"));
    };
    lifeline.once("end", refuse);
    lifeline.once("error", refuse);
  });
  try {
    await Promise.race([admitted, orphaned]);
  } catch (error) {
    gate.destroy();
    lifeline.destroy();
    throw error;
  }
  admittedByParent = true;
  if (lifeline.readableEnded || lifeline.destroyed) {
    throw new Error("project-service launch parent disappeared during admission");
  }
  return () => lifeline.destroy();
}

export interface ProjectServiceHostChildCheckpointEvidence {
  readonly point: string;
  readonly token: string;
  readonly manifestDigest: string;
  readonly versionId: string;
  readonly generation: number;
  readonly processId: number;
}

/**
 * Reports a checkpoint and blocks this thread until the parent acknowledges it. Synchronous on
 * purpose: nothing else in the child (successor activation included) runs before the reply.
 */
export function projectServiceHostChildCheckpoint(
  channels: ChildChannels,
  evidence: ProjectServiceHostChildCheckpointEvidence,
): void {
  const challenge = projectServiceHostChildCheckpointChallenge(evidence.token, evidence.point);
  channels.writeSync(
    "progress",
    `${JSON.stringify({
      revision: 1,
      point: evidence.point,
      token: evidence.token,
      manifestDigest: evidence.manifestDigest,
      versionId: evidence.versionId,
      generation: evidence.generation,
      processId: evidence.processId,
    })}\n`,
  );
  let response = "";
  const byte = Buffer.allocUnsafe(1);
  while (!response.endsWith("\n") && response.length <= challenge.length) {
    const count = channels.receiveSync("progress-acknowledgement", byte);
    if (count === 0) throw new Error("project-service launch checkpoint parent disappeared");
    response += byte.toString("utf8", 0, count);
  }
  if (response !== challenge)
    throw new TypeError("project-service launch checkpoint response is invalid");
}

export function readProjectServiceHostChildCredential(
  channels: ChildChannels,
  name: "credential" | "database-credential",
): string {
  return Buffer.from(channels.readAllSync(name)).toString("utf8");
}

/** Readiness, or the child's authenticated failure, as one JSON line. */
export function writeProjectServiceHostChildReadiness(
  channels: ChildChannels,
  value: unknown,
): void {
  channels.writeSync("readiness", `${jsonLine(value)}\n`);
}

/** One failure per line. A line that cannot be written is lost: reporting never fails the request. */
export function writeProjectServiceHostChildHandlerFailure(
  channels: ChildChannels,
  failure: HandlerFailureRow,
): void {
  try {
    channels.writeSync("handler-failures", `${jsonLine(failure)}\n`);
  } catch {
    // The parent is gone; the caller already has its coded answer.
  }
}

function unicodeEscape(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

/** A failure's text can hold what any visitor sent, so it reaches a terminal escaped. */
export function escapeHandlerFailureText(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, unicodeEscape);
}

/** Reads handler failures until the child ends the channel; a malformed line is dropped. */
export async function serveProjectServiceHostChildHandlerFailures(
  failures: Readable,
  report: (failure: HandlerFailureRow) => void,
): Promise<void> {
  for await (const line of createInterface({ input: failures, crlfDelay: Infinity })) {
    let row: Partial<HandlerFailureRow> | null;
    try {
      row = JSON.parse(line) as Partial<HandlerFailureRow> | null;
    } catch {
      continue;
    }
    if (
      typeof row?.entry === "string" &&
      (row.invocationId === undefined || typeof row.invocationId === "string") &&
      typeof row.text === "string"
    ) {
      report(
        Object.freeze({
          entry: row.entry,
          ...(row.invocationId === undefined ? {} : { invocationId: row.invocationId }),
          text: row.text,
        }),
      );
    }
  }
}

/** Successor activation commands, one per line, until the parent ends the channel. */
export function projectServiceHostChildActivationCommands(
  channels: ChildChannels,
): AsyncIterable<string> {
  return createInterface({ input: channels.readable("activation-command"), crlfDelay: Infinity });
}

export function writeProjectServiceHostChildActivationReply(
  channels: ChildChannels,
  value: unknown,
): void {
  channels.writeSync("activation-reply", `${jsonLine(value)}\n`);
}
