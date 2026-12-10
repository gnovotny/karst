/**
 * Attachment Execution Selection and its composition witness.
 *
 * The composition witness binds the unchanged base executable witnesses of one accepted project
 * occurrence to qualified program revisions and their placement/scope-dependency contracts, under
 * one hook ABI. It is host-independent. The execution selection places one composition in one
 * project scope, host incarnation and epoch, with its expected predecessor.
 *
 * Host admission against owned program and accepted-history evidence lives in
 * `@karst/project-service` `attachment-selection-admission.ts`. A page installs only a
 * host-delivered selection through `installAttachmentSelectionV1`, whose opaque result is the only
 * value runtime code may install. Decoded ids or hand-built records cannot execute.
 */
import {
  canonicalBytewiseCompare,
  hashCanonicalId,
  isCanonicalId,
  lengthPrefixedBytes,
  lengthPrefixedUtf8,
  uvarint,
} from "@karst/crypto";

import {
  AuthoredSiteRosterError,
  authoredSiteRefKey,
  decodeAuthoredSiteRef,
  encodeAuthoredSiteRef,
  type AuthoredSiteRef,
} from "./authored-site-roster";

// ---------------------------------------------------------------------------------------------
// Closed vocabularies

/** Compiler hook ABI. A change to emitted hook shape or runtime dispatch mints a new version. */
export const ATTACHMENT_HOOK_ABI_VERSION = 1 as const;
/** The project setting the hook ABI records. */
export const ATTACHMENT_HOOKS_SETTING = "execution.attachmentHooks" as const;

export const ATTACHMENT_COMPOSITION_WITNESS_ID_PREFIX = "acw3_b3:" as const;
export const ATTACHMENT_EXECUTION_SELECTION_ID_PREFIX = "aes1_b3:" as const;
const COMPOSITION_DOMAIN = "attachment-composition-v3";
const SELECTION_DOMAIN = "attachment-execution-selection-v1";

/** V1 operations, in tag order. */
export const ATTACHMENT_OPERATION_KINDS_V1 = Object.freeze([
  "insert-before",
  "insert-after",
  "replace-handler",
] as const);
/** Selectable operation kinds that V1 refuses; follow-up work owns them. */
export const ATTACHMENT_FOLLOW_UP_OPERATION_KINDS = Object.freeze([
  "replace-value",
  "before-statement",
  "after-statement",
  "skip-statement",
  "before-server-entry",
  "after-server-success",
] as const);
/** Placement rule cases, in tag order. */
export const ATTACHMENT_PLACEMENT_CASES = Object.freeze(["static-sibling", "parent-tail"] as const);
/**
 * Syntactic binding kinds, in tag order. Tuple-returning callees name each element's
 * role; `derived-*` is the function-literal first-argument form of the same callee.
 */
export const ATTACHMENT_BINDING_KINDS = Object.freeze([
  "let",
  "const-value",
  "function",
  "parameter",
  "signal-getter",
  "signal-setter",
  "derived-signal-getter",
  "derived-signal-setter",
  "store",
  "store-setter",
  "derived-store",
  "derived-store-setter",
  "memo",
  "projection",
  "optimistic-signal-getter",
  "optimistic-signal-setter",
  "derived-optimistic-signal-getter",
  "derived-optimistic-signal-setter",
  "optimistic-store",
  "optimistic-store-setter",
  "derived-optimistic-store",
  "derived-optimistic-store-setter",
  "context-value",
  "opaque",
] as const);
/** Only these kinds take `assign`; the compiler supplies setters for them alone. */
export const ATTACHMENT_ASSIGNABLE_BINDING_KINDS = Object.freeze(["let"] as const);
/** Binding uses, in bit order. */
export const ATTACHMENT_BINDING_USES = Object.freeze(["read", "call", "assign"] as const);
export const ATTACHMENT_INTERPRETER_PROFILES = Object.freeze(["relaxed", "strict"] as const);

export type AttachmentOperationKindV1 = (typeof ATTACHMENT_OPERATION_KINDS_V1)[number];
export type AttachmentPlacementCase = (typeof ATTACHMENT_PLACEMENT_CASES)[number];
export type AttachmentBindingKind = (typeof ATTACHMENT_BINDING_KINDS)[number];
export type AttachmentBindingUse = (typeof ATTACHMENT_BINDING_USES)[number];
export type AttachmentInterpreterProfile = (typeof ATTACHMENT_INTERPRETER_PROFILES)[number];

export type AttachmentCompositionWitnessId = `acw3_b3:${string}`;
export type AttachmentExecutionSelectionId = `aes1_b3:${string}`;

// ---------------------------------------------------------------------------------------------
// Values

export interface AttachmentHookAbiV1 {
  readonly version: typeof ATTACHMENT_HOOK_ABI_VERSION;
  readonly attachmentHooks: boolean;
}

/**
 * The accepted base: its durable selector and authored-site roster. `acceptedRecordId` hashes the
 * record's authority baseline, so no separate gate witness ids are carried.
 */
export interface AttachmentSelectionBaseV1 {
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly rosterId: `b3:${string}`;
}

/** One exact native binding: the authored site that introduces it and its bound local name. */
export interface AttachmentBindingTargetV1 {
  readonly site: AuthoredSiteRef;
  readonly name: string;
}

/** Scope dependency contract row: one binding used at one anchor. */
export interface AttachmentScopeDependencyV1 {
  readonly binding: AttachmentBindingTargetV1;
  readonly kind: AttachmentBindingKind;
  /** Nonempty, in `ATTACHMENT_BINDING_USES` order. */
  readonly uses: readonly AttachmentBindingUse[];
}

/**
 * The interpreted function an operation runs: an export of one of its program's modules.
 * Insert entries are components, replace-handler entries are handlers. Each receives the anchor
 * host's scope as its first parameter.
 */
export interface AttachmentEntryRefV1 {
  readonly modulePath: string;
  /** A JavaScript identifier. */
  readonly exportName: string;
}

interface AttachmentOperationCommonV1 {
  readonly operationId: string;
  /** Additive order key; lower runs first. */
  readonly priority: number;
  readonly anchor: AuthoredSiteRef;
  readonly entry: AttachmentEntryRefV1;
  /** Sorted by binding; unique per binding. */
  readonly dependencies: readonly AttachmentScopeDependencyV1[];
}

export type AttachmentOperationV1 =
  | (AttachmentOperationCommonV1 & {
      readonly kind: "insert-before" | "insert-after";
      readonly placement: AttachmentPlacementCase;
    })
  | (AttachmentOperationCommonV1 & {
      readonly kind: "replace-handler";
      /** JSX event attribute, e.g. `onClick`. */
      readonly event: string;
    });

export interface AttachmentProgramProfileV1 {
  readonly interpreter: AttachmentInterpreterProfile;
  /** Admitted host binding table, e.g. `relaxed/v10`. */
  readonly hostProfileId: string;
}

export interface AttachmentEntryV1 {
  readonly programId: string;
  readonly revisionId: `mpr1_b3:${string}`;
  /** Qualified program compatibility of `revisionId` at the base selector. */
  readonly compatibilityId: `mpc1_b3:${string}`;
  readonly profile: AttachmentProgramProfileV1;
  /**
   * The site of the one host every operation's anchor resolves to: the component declaration's
   * row, or the native control-flow element's row for a row callback.
   */
  readonly host: AuthoredSiteRef;
  /** Sorted by operation id; unique. */
  readonly operations: readonly AttachmentOperationV1[];
}

export interface AttachmentOperationRefV1 {
  readonly programId: string;
  readonly operationId: string;
}

export interface AttachmentCompositionPayloadV1 {
  readonly revision: 1;
  readonly base: AttachmentSelectionBaseV1;
  readonly hookAbi: AttachmentHookAbiV1;
  readonly entries: readonly AttachmentEntryV1[];
}

export interface AttachmentCompositionWitnessV1 extends AttachmentCompositionPayloadV1 {
  readonly witnessId: AttachmentCompositionWitnessId;
  /** Derived canonical operation order: priority, Program ID, operation ID. */
  readonly order: readonly AttachmentOperationRefV1[];
}

export interface AttachmentSelectionScopeV1 {
  readonly projectInstanceId: string;
  readonly scope: "project";
  readonly hostIncarnation: string;
  /** 0 exactly when `predecessorId` is null. */
  readonly epoch: number;
  readonly predecessorId: AttachmentExecutionSelectionId | null;
}

export interface AttachmentExecutionSelectionV1 {
  readonly revision: 1;
  readonly selectionId: AttachmentExecutionSelectionId;
  readonly scope: AttachmentSelectionScopeV1;
  readonly composition: AttachmentCompositionWitnessV1;
}

// ---------------------------------------------------------------------------------------------
// Coded refusals (docs/specs/diagnostics.md KST_ATTACHMENT_SELECTION_MALFORMED–KST_PAGE_REFUSED_ATTACHMENT_SELECTION)

export type AttachmentSelectionDiagnosticV1 =
  | {
      readonly code: "KST_ATTACHMENT_SELECTION_MALFORMED";
      readonly fault: "system";
      readonly params: {
        readonly reason: "shape" | "identity" | "noncanonical" | "duplicate";
        readonly field: string;
      };
      readonly repairId: "report-system-fault";
    }
  | {
      readonly code: "KST_ATTACHMENT_SELECTION_STALE";
      readonly fault: "system";
      readonly params: {
        readonly reason: "stale-base" | "foreign-base" | "foreign-project";
        readonly expected: string;
        readonly actual: string;
      };
      readonly repairId: "refresh-attachment-selection";
    }
  | {
      readonly code: "KST_ATTACHMENT_SELECTION_HOST_MISMATCH";
      readonly fault: "system";
      readonly params: {
        readonly reason: "host-incarnation" | "hook-abi" | "profile";
        readonly expected: string;
        readonly actual: string;
      };
      readonly repairId: "report-system-fault";
    }
  | {
      readonly code: "KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH";
      readonly fault: "system";
      readonly params: {
        readonly reason: "predecessor" | "epoch";
        readonly expected: string;
        readonly actual: string;
      };
      readonly repairId: "refresh-attachment-selection";
    }
  | {
      readonly code: "KST_ATTACHMENT_HANDLER_CONFLICT";
      readonly fault: "user";
      readonly params: {
        readonly anchor: AuthoredSiteRef;
        readonly event: string;
        readonly first: AttachmentOperationRefV1;
        readonly second: AttachmentOperationRefV1;
      };
      readonly repairId: "resolve-attachment-conflict";
    }
  | {
      readonly code: "KST_ATTACHMENT_OPERATION_UNSUPPORTED";
      readonly fault: "user";
      readonly params: {
        readonly reason:
          | "follow-up-operation"
          | "unknown-operation"
          | "unsupported-placement"
          | "strict-live-scope"
          | "non-assignable-binding";
        readonly programId: string;
        readonly operationId: string;
        readonly operation: string;
      };
      readonly repairId: "use-supported-attachment-operation";
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_UNQUALIFIED";
      readonly fault: "system";
      readonly params: {
        readonly reason: "missing" | "identity" | "project" | "program" | "selector" | "suspended";
        readonly programId: string;
        readonly compatibilityId: string;
      };
      readonly repairId: "requalify-attached-program";
    }
  | {
      readonly code: "KST_PAGE_REFUSED_ATTACHMENT_SELECTION";
      readonly fault: "system";
      readonly params: {
        readonly reason: "host-incarnation" | "stale-base" | "foreign-base" | "stale-epoch";
        readonly expected: string;
        readonly actual: string;
      };
      readonly repairId: "refetch-attachment-selection";
    };

type DiagnosticOf<C extends AttachmentSelectionDiagnosticV1["code"]> = Extract<
  AttachmentSelectionDiagnosticV1,
  { code: C }
>;

export class AttachmentSelectionErrorV1 extends Error {
  readonly code: AttachmentSelectionDiagnosticV1["code"];
  readonly fault: AttachmentSelectionDiagnosticV1["fault"];
  readonly params: AttachmentSelectionDiagnosticV1["params"];
  readonly repair: Readonly<{
    id: AttachmentSelectionDiagnosticV1["repairId"];
    params: AttachmentSelectionDiagnosticV1["params"];
  }>;

  constructor(diagnostic: AttachmentSelectionDiagnosticV1) {
    super(`${diagnostic.code}: ${describe(diagnostic)}`);
    this.name = "AttachmentSelectionErrorV1";
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.params = Object.freeze(diagnostic.params);
    this.repair = Object.freeze({ id: diagnostic.repairId, params: this.params });
  }
}

function describe(diagnostic: AttachmentSelectionDiagnosticV1): string {
  switch (diagnostic.code) {
    case "KST_ATTACHMENT_SELECTION_MALFORMED":
      return `attachment selection ${diagnostic.params.reason} at ${diagnostic.params.field}`;
    case "KST_ATTACHMENT_SELECTION_STALE":
      return `attachment selection is ${diagnostic.params.reason}`;
    case "KST_ATTACHMENT_SELECTION_HOST_MISMATCH":
      return `attachment selection ${diagnostic.params.reason} does not match this host`;
    case "KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH":
      return `attachment selection ${diagnostic.params.reason} does not succeed the current selection`;
    case "KST_ATTACHMENT_HANDLER_CONFLICT":
      return (
        `${diagnostic.params.first.programId}/${diagnostic.params.first.operationId} and ` +
        `${diagnostic.params.second.programId}/${diagnostic.params.second.operationId} both replace ${diagnostic.params.event}`
      );
    case "KST_ATTACHMENT_OPERATION_UNSUPPORTED":
      return `attachment operation ${diagnostic.params.operation} is unsupported (${diagnostic.params.reason})`;
    case "KST_ATTACHED_PROGRAM_UNQUALIFIED":
      return `Program evidence for ${diagnostic.params.programId} does not qualify it (${diagnostic.params.reason})`;
    case "KST_PAGE_REFUSED_ATTACHMENT_SELECTION":
      return `page refused a delivered attachment selection (${diagnostic.params.reason})`;
  }
}

/** Throw one coded attachment-selection refusal; shared with host admission. */
export function refuseAttachmentSelectionV1(diagnostic: AttachmentSelectionDiagnosticV1): never {
  throw new AttachmentSelectionErrorV1(diagnostic);
}

const refuse = refuseAttachmentSelectionV1;

function malformed(
  field: string,
  reason: DiagnosticOf<"KST_ATTACHMENT_SELECTION_MALFORMED">["params"]["reason"] = "shape",
): never {
  return refuse({
    code: "KST_ATTACHMENT_SELECTION_MALFORMED",
    fault: "system",
    params: { reason, field },
    repairId: "report-system-fault",
  });
}

// ---------------------------------------------------------------------------------------------
// Structural owning

const MAX_CANONICAL_BYTES = 4 * 1024 * 1024;
const MAX_TEXT = 256;
const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PROJECT_INSTANCE_ID = /^local-app:[a-z0-9][a-z0-9_-]{0,127}$/u;
const EVENT = /^on(?:[A-Z][A-Za-z0-9]*|:[a-z][a-z0-9-]*)$/u;
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function record(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return malformed(at);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return malformed(at);
  const owned = Reflect.ownKeys(value);
  if (owned.length !== keys.length) return malformed(at);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor))
      return malformed(`${at}.${key}`);
    out[key] = descriptor.value;
  }
  return out;
}

function array(value: unknown, at: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    return malformed(at);
  const out: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor))
      return malformed(`${at}[${index}]`);
    out.push(descriptor.value);
  }
  if (Reflect.ownKeys(value).length !== value.length + 1) return malformed(at);
  return out;
}

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TEXT)
    return malformed(at);
  if (DECODER.decode(ENCODER.encode(value)) !== value) return malformed(at);
  return value;
}

function slug(value: unknown, at: string): string {
  const result = text(value, at);
  if (result.length > 64 || !SLUG.test(result)) return malformed(at);
  return result;
}

function uint(value: unknown, at: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  )
    return malformed(at);
  return value;
}

function id<P extends string>(prefix: P, value: unknown, at: string): `${P}${string}` {
  if (!isCanonicalId(prefix, value)) return malformed(at);
  return value as `${P}${string}`;
}

function oneOf<T extends string>(values: readonly T[], value: unknown, at: string): T {
  if (typeof value !== "string" || !(values as readonly string[]).includes(value))
    return malformed(at);
  return value as T;
}

function siteRef(value: unknown, at: string): AuthoredSiteRef {
  try {
    return decodeAuthoredSiteRef(encodeAuthoredSiteRef(value as AuthoredSiteRef));
  } catch (error) {
    if (error instanceof AuthoredSiteRosterError) return malformed(at);
    throw error;
  }
}

function base(value: unknown): AttachmentSelectionBaseV1 {
  const at = "composition.base";
  const row = record(value, ["acceptedRevisionId", "acceptedRecordId", "rosterId"], at);
  return Object.freeze({
    acceptedRevisionId: id("apr2_b3:", row.acceptedRevisionId, `${at}.acceptedRevisionId`),
    acceptedRecordId: id("aprr3_b3:", row.acceptedRecordId, `${at}.acceptedRecordId`),
    rosterId: id("b3:", row.rosterId, `${at}.rosterId`),
  });
}

function hookAbi(value: unknown, at: string): AttachmentHookAbiV1 {
  const row = record(value, ["version", "attachmentHooks"], at);
  if (row.version !== ATTACHMENT_HOOK_ABI_VERSION) return malformed(`${at}.version`);
  if (typeof row.attachmentHooks !== "boolean") return malformed(`${at}.attachmentHooks`);
  return Object.freeze({
    version: ATTACHMENT_HOOK_ABI_VERSION,
    attachmentHooks: row.attachmentHooks,
  });
}

function bindingKey(binding: AttachmentBindingTargetV1): string {
  return `${authoredSiteRefKey(binding.site)}\u0000${binding.name}`;
}

function dependency(
  value: unknown,
  at: string,
  unsupported: (reason: "non-assignable-binding") => never,
): AttachmentScopeDependencyV1 {
  const row = record(value, ["binding", "kind", "uses"], at);
  const target = record(row.binding, ["site", "name"], `${at}.binding`);
  const name = text(target.name, `${at}.binding.name`);
  if (!IDENTIFIER.test(name)) return malformed(`${at}.binding.name`);
  const binding = Object.freeze({ site: siteRef(target.site, `${at}.binding.site`), name });
  const kind = oneOf(ATTACHMENT_BINDING_KINDS, row.kind, `${at}.kind`);
  const listed = array(row.uses, `${at}.uses`).map((use, index) =>
    oneOf(ATTACHMENT_BINDING_USES, use, `${at}.uses[${index}]`),
  );
  if (listed.length === 0 || new Set(listed).size !== listed.length) return malformed(`${at}.uses`);
  const uses = ATTACHMENT_BINDING_USES.filter((use) => listed.includes(use));
  if (
    uses.includes("assign") &&
    !(ATTACHMENT_ASSIGNABLE_BINDING_KINDS as readonly string[]).includes(kind)
  ) {
    return unsupported("non-assignable-binding");
  }
  return Object.freeze({ binding, kind, uses: Object.freeze(uses) });
}

/** An own data property's value, without invoking accessors. */
function peek(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}

function operation(
  value: unknown,
  at: string,
  programId: string,
  profile: AttachmentProgramProfileV1,
): AttachmentOperationV1 {
  const kindValue = peek(value, "kind");
  const operationId = slug(peek(value, "operationId"), `${at}.operationId`);
  const unsupported = (
    reason: DiagnosticOf<"KST_ATTACHMENT_OPERATION_UNSUPPORTED">["params"]["reason"],
  ): never =>
    refuse({
      code: "KST_ATTACHMENT_OPERATION_UNSUPPORTED",
      fault: "user",
      params: {
        reason,
        programId,
        operationId,
        operation: typeof kindValue === "string" ? kindValue : "",
      },
      repairId: "use-supported-attachment-operation",
    });
  if (!(ATTACHMENT_OPERATION_KINDS_V1 as readonly unknown[]).includes(kindValue)) {
    return unsupported(
      (ATTACHMENT_FOLLOW_UP_OPERATION_KINDS as readonly unknown[]).includes(kindValue)
        ? "follow-up-operation"
        : "unknown-operation",
    );
  }
  const kind = kindValue as AttachmentOperationKindV1;
  const variant = kind === "replace-handler" ? "event" : "placement";
  const row = record(
    value,
    ["kind", "operationId", "priority", "anchor", "entry", variant, "dependencies"],
    at,
  );
  const dependencies = array(row.dependencies, `${at}.dependencies`)
    .map((item, index) => dependency(item, `${at}.dependencies[${index}]`, unsupported))
    .sort((left, right) =>
      canonicalBytewiseCompare(bindingKey(left.binding), bindingKey(right.binding)),
    );
  for (let index = 1; index < dependencies.length; index += 1) {
    if (bindingKey(dependencies[index - 1]!.binding) === bindingKey(dependencies[index]!.binding)) {
      return malformed(`${at}.dependencies`, "duplicate");
    }
  }
  if (profile.interpreter === "strict" && dependencies.length > 0)
    return unsupported("strict-live-scope");
  const entryRow = record(row.entry, ["modulePath", "exportName"], `${at}.entry`);
  const exportName = text(entryRow.exportName, `${at}.entry.exportName`);
  if (!IDENTIFIER.test(exportName)) return malformed(`${at}.entry.exportName`);
  const common = {
    operationId,
    priority: uint(row.priority, `${at}.priority`),
    anchor: siteRef(row.anchor, `${at}.anchor`),
    entry: Object.freeze({
      modulePath: text(entryRow.modulePath, `${at}.entry.modulePath`),
      exportName,
    }),
    dependencies: Object.freeze(dependencies),
  };
  if (kind === "replace-handler") {
    const event = text(row.event, `${at}.event`);
    if (!EVENT.test(event)) return malformed(`${at}.event`);
    return Object.freeze({ kind, ...common, event });
  }
  const placement = oneOf(ATTACHMENT_PLACEMENT_CASES, row.placement, `${at}.placement`);
  // A parent tail lies after the anchor's last sibling; nothing can be inserted before it there.
  if (placement === "parent-tail" && kind !== "insert-after")
    return unsupported("unsupported-placement");
  return Object.freeze({ kind, ...common, placement });
}

/**
 * Own one relaxed operation outside a composition (a program revision's recorded contract, a
 * durable last-qualified contract); throws the same coded refusals as a composition entry's.
 */
export function ownAttachmentOperationV1(
  value: unknown,
  at = "attachment operation",
): AttachmentOperationV1 {
  return operation(value, at, "", { interpreter: "relaxed", hostProfileId: "" });
}

function entry(value: unknown, at: string): AttachmentEntryV1 {
  const row = record(
    value,
    ["programId", "revisionId", "compatibilityId", "profile", "host", "operations"],
    at,
  );
  const programId = slug(row.programId, `${at}.programId`);
  const profileRow = record(row.profile, ["interpreter", "hostProfileId"], `${at}.profile`);
  const profile = Object.freeze({
    interpreter: oneOf(
      ATTACHMENT_INTERPRETER_PROFILES,
      profileRow.interpreter,
      `${at}.profile.interpreter`,
    ),
    hostProfileId: text(profileRow.hostProfileId, `${at}.profile.hostProfileId`),
  });
  const operations = array(row.operations, `${at}.operations`)
    .map((item, index) => operation(item, `${at}.operations[${index}]`, programId, profile))
    .sort((left, right) => canonicalBytewiseCompare(left.operationId, right.operationId));
  if (operations.length === 0) return malformed(`${at}.operations`);
  for (let index = 1; index < operations.length; index += 1) {
    if (operations[index - 1]!.operationId === operations[index]!.operationId)
      return malformed(`${at}.operations`, "duplicate");
  }
  return Object.freeze({
    programId,
    revisionId: id("mpr1_b3:", row.revisionId, `${at}.revisionId`),
    compatibilityId: id("mpc1_b3:", row.compatibilityId, `${at}.compatibilityId`),
    profile,
    host: siteRef(row.host, `${at}.host`),
    operations: Object.freeze(operations),
  });
}

/** Canonical order rule V1: priority ascending, then Program ID, then operation ID (bytewise). */
function canonicalOrder(
  entries: readonly AttachmentEntryV1[],
): readonly AttachmentOperationRefV1[] {
  const rows = entries.flatMap((item) =>
    item.operations.map((op) => ({
      priority: op.priority,
      programId: item.programId,
      operationId: op.operationId,
    })),
  );
  rows.sort(
    (left, right) =>
      left.priority - right.priority ||
      canonicalBytewiseCompare(left.programId, right.programId) ||
      canonicalBytewiseCompare(left.operationId, right.operationId),
  );
  return Object.freeze(
    rows.map((row) => Object.freeze({ programId: row.programId, operationId: row.operationId })),
  );
}

function refuseReplacementConflicts(
  entries: readonly AttachmentEntryV1[],
  order: readonly AttachmentOperationRefV1[],
): void {
  const replacements = new Map<
    string,
    {
      readonly anchor: AuthoredSiteRef;
      readonly event: string;
      readonly ref: AttachmentOperationRefV1;
    }
  >();
  const byRef = new Map(
    entries.flatMap((item) =>
      item.operations.map((op) => [`${item.programId}\u0000${op.operationId}`, op] as const),
    ),
  );
  for (const ref of order) {
    const op = byRef.get(`${ref.programId}\u0000${ref.operationId}`)!;
    if (op.kind !== "replace-handler") continue;
    const slot = `${authoredSiteRefKey(op.anchor)}\u0000${op.event}`;
    const prior = replacements.get(slot);
    if (prior !== undefined) {
      refuse({
        code: "KST_ATTACHMENT_HANDLER_CONFLICT",
        fault: "user",
        params: { anchor: prior.anchor, event: prior.event, first: prior.ref, second: ref },
        repairId: "resolve-attachment-conflict",
      });
    }
    replacements.set(slot, { anchor: op.anchor, event: op.event, ref });
  }
}

function compositionPayload(value: unknown): AttachmentCompositionPayloadV1 {
  const row = record(value, ["revision", "base", "hookAbi", "entries"], "composition");
  if (row.revision !== 1) return malformed("composition.revision");
  const abi = hookAbi(row.hookAbi, "composition.hookAbi");
  const entries = array(row.entries, "composition.entries")
    .map((item, index) => entry(item, `composition.entries[${index}]`))
    .sort((left, right) => canonicalBytewiseCompare(left.programId, right.programId));
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1]!.programId === entries[index]!.programId)
      return malformed("composition.entries", "duplicate");
  }
  return Object.freeze({
    revision: 1,
    base: base(row.base),
    hookAbi: abi,
    entries: Object.freeze(entries),
  });
}

// ---------------------------------------------------------------------------------------------
// Canonical bytes

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  if (size > MAX_CANONICAL_BYTES) return malformed("bytes");
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const lp = lengthPrefixedUtf8;
const lpBytes = lengthPrefixedBytes;
const tag = <T extends string>(values: readonly T[], value: T): Uint8Array =>
  uvarint(values.indexOf(value));

function usesMask(uses: readonly AttachmentBindingUse[]): number {
  return uses.reduce((mask, use) => mask | (1 << ATTACHMENT_BINDING_USES.indexOf(use)), 0);
}

function encodeDependency(row: AttachmentScopeDependencyV1): Uint8Array {
  return join([
    lpBytes(encodeAuthoredSiteRef(row.binding.site)),
    lp(row.binding.name),
    tag(ATTACHMENT_BINDING_KINDS, row.kind),
    uvarint(usesMask(row.uses)),
  ]);
}

function encodeOperation(row: AttachmentOperationV1): Uint8Array {
  return join([
    tag(ATTACHMENT_OPERATION_KINDS_V1, row.kind),
    lp(row.operationId),
    uvarint(row.priority),
    lpBytes(encodeAuthoredSiteRef(row.anchor)),
    lp(row.entry.modulePath),
    lp(row.entry.exportName),
    row.kind === "replace-handler" ? lp(row.event) : tag(ATTACHMENT_PLACEMENT_CASES, row.placement),
    uvarint(row.dependencies.length),
    ...row.dependencies.map((item) => lpBytes(encodeDependency(item))),
  ]);
}

function encodeEntry(row: AttachmentEntryV1): Uint8Array {
  return join([
    lp(row.programId),
    lp(row.revisionId),
    lp(row.compatibilityId),
    tag(ATTACHMENT_INTERPRETER_PROFILES, row.profile.interpreter),
    lp(row.profile.hostProfileId),
    lpBytes(encodeAuthoredSiteRef(row.host)),
    uvarint(row.operations.length),
    ...row.operations.map((item) => lpBytes(encodeOperation(item))),
  ]);
}

function encodeCompositionPayload(row: AttachmentCompositionPayloadV1): Uint8Array {
  const b = row.base;
  return join([
    lp(COMPOSITION_DOMAIN),
    uvarint(1),
    lp(b.acceptedRevisionId),
    lp(b.acceptedRecordId),
    lp(b.rosterId),
    uvarint(row.hookAbi.version),
    uvarint(row.hookAbi.attachmentHooks ? 1 : 0),
    uvarint(row.entries.length),
    ...row.entries.map((item) => lpBytes(encodeEntry(item))),
  ]);
}

function scope(value: unknown): AttachmentSelectionScopeV1 {
  const at = "selection.scope";
  const row = record(
    value,
    ["projectInstanceId", "scope", "hostIncarnation", "epoch", "predecessorId"],
    at,
  );
  const projectInstanceId = text(row.projectInstanceId, `${at}.projectInstanceId`);
  if (!PROJECT_INSTANCE_ID.test(projectInstanceId)) return malformed(`${at}.projectInstanceId`);
  if (row.scope !== "project") return malformed(`${at}.scope`);
  const epoch = uint(row.epoch, `${at}.epoch`);
  const predecessorId =
    row.predecessorId === null
      ? null
      : id(ATTACHMENT_EXECUTION_SELECTION_ID_PREFIX, row.predecessorId, `${at}.predecessorId`);
  if ((epoch === 0) !== (predecessorId === null)) return malformed(`${at}.epoch`);
  return Object.freeze({
    projectInstanceId,
    scope: "project",
    hostIncarnation: text(row.hostIncarnation, `${at}.hostIncarnation`),
    epoch,
    predecessorId,
  });
}

function encodeSelectionPayload(
  row: AttachmentSelectionScopeV1,
  witnessId: AttachmentCompositionWitnessId,
): Uint8Array {
  return join([
    lp(SELECTION_DOMAIN),
    uvarint(1),
    lp(row.projectInstanceId),
    lp(row.scope),
    lp(row.hostIncarnation),
    uvarint(row.epoch),
    row.predecessorId === null ? uvarint(0) : join([uvarint(1), lp(row.predecessorId)]),
    lp(witnessId),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Public construction

/**
 * Canonicalize a composition and mint its witness. Refuses malformed input (KST_ATTACHMENT_SELECTION_MALFORMED), V1-unsupported
 * operations (KST_ATTACHMENT_OPERATION_UNSUPPORTED) and two replacements of one handler slot (KST_ATTACHMENT_HANDLER_CONFLICT).
 */
export function attachmentCompositionWitnessV1(
  value: AttachmentCompositionPayloadV1,
): AttachmentCompositionWitnessV1 {
  const payload = compositionPayload(value);
  const order = canonicalOrder(payload.entries);
  refuseReplacementConflicts(payload.entries, order);
  const witnessId = hashCanonicalId(
    ATTACHMENT_COMPOSITION_WITNESS_ID_PREFIX,
    encodeCompositionPayload(payload),
  ) as AttachmentCompositionWitnessId;
  const witness: AttachmentCompositionWitnessV1 = Object.freeze({ ...payload, witnessId, order });
  OWNED.add(witness);
  return witness;
}

/**
 * Values this module minted. They are deeply frozen, so re-owning one returns it without
 * re-canonicalizing or rehashing.
 */
const OWNED = new WeakSet<object>();

/** Validate a composition witness value and its id; returns the canonical frozen value. */
export function ownAttachmentCompositionWitnessV1(value: unknown): AttachmentCompositionWitnessV1 {
  if (typeof value === "object" && value !== null && OWNED.has(value))
    return value as AttachmentCompositionWitnessV1;
  const row = record(
    value,
    ["revision", "base", "hookAbi", "entries", "witnessId", "order"],
    "composition",
  );
  const witness = attachmentCompositionWitnessV1({
    revision: row.revision,
    base: row.base,
    hookAbi: row.hookAbi,
    entries: row.entries,
  } as AttachmentCompositionPayloadV1);
  if (witness.witnessId !== row.witnessId) return malformed("composition.witnessId", "identity");
  return witness;
}

const ownComposition = ownAttachmentCompositionWitnessV1;

/** Place one composition in a project scope, host incarnation and epoch. */
export function attachmentExecutionSelectionV1(value: {
  readonly scope: AttachmentSelectionScopeV1;
  readonly composition: AttachmentCompositionWitnessV1;
}): AttachmentExecutionSelectionV1 {
  const row = record(value, ["scope", "composition"], "selection");
  const owned = scope(row.scope);
  const composition = ownComposition(row.composition);
  const selectionId = hashCanonicalId(
    ATTACHMENT_EXECUTION_SELECTION_ID_PREFIX,
    encodeSelectionPayload(owned, composition.witnessId),
  ) as AttachmentExecutionSelectionId;
  const selection: AttachmentExecutionSelectionV1 = Object.freeze({
    revision: 1,
    selectionId,
    scope: owned,
    composition,
  });
  OWNED.add(selection);
  return selection;
}

/** Validate an execution selection value and its ids; returns the canonical frozen value. */
export function ownAttachmentExecutionSelectionV1(value: unknown): AttachmentExecutionSelectionV1 {
  if (typeof value === "object" && value !== null && OWNED.has(value))
    return value as AttachmentExecutionSelectionV1;
  const row = record(value, ["revision", "selectionId", "scope", "composition"], "selection");
  if (row.revision !== 1) return malformed("selection.revision");
  const selection = attachmentExecutionSelectionV1({
    scope: row.scope as AttachmentSelectionScopeV1,
    composition: row.composition as AttachmentCompositionWitnessV1,
  });
  if (selection.selectionId !== row.selectionId)
    return malformed("selection.selectionId", "identity");
  return selection;
}

const ownSelection = ownAttachmentExecutionSelectionV1;

// ---------------------------------------------------------------------------------------------
// Base comparison and page installation

const BASE_FIELDS = [
  "acceptedRevisionId",
  "acceptedRecordId",
  "rosterId",
] as const satisfies readonly (keyof AttachmentSelectionBaseV1)[];

/**
 * Null when `actual` is exactly `expected`. Otherwise `stale-base` for another accepted revision, or
 * `foreign-base` for the same revision with any other bound field, with the first differing values.
 */
export function attachmentSelectionBaseMismatchV1(
  expected: AttachmentSelectionBaseV1,
  actual: AttachmentSelectionBaseV1,
): {
  readonly reason: "stale-base" | "foreign-base";
  readonly expected: string;
  readonly actual: string;
} | null {
  if (expected.acceptedRevisionId !== actual.acceptedRevisionId) {
    return {
      reason: "stale-base",
      expected: expected.acceptedRevisionId,
      actual: actual.acceptedRevisionId,
    };
  }
  for (const field of BASE_FIELDS) {
    if (expected[field] !== actual[field])
      return { reason: "foreign-base", expected: expected[field], actual: actual[field] };
  }
  return null;
}

/** What a page knows about itself: the host that served it, its running base and its installed selection. */
export interface AttachmentSelectionPageV1 {
  readonly hostIncarnation: string;
  readonly base: AttachmentSelectionBaseV1;
  readonly installed: InstallableAttachmentSelectionV1 | null;
}

const MINT = Symbol("installable-attachment-selection");
let mintInstallable: (
  selection: AttachmentExecutionSelectionV1,
) => InstallableAttachmentSelectionV1;

/**
 * The only selection value runtime code may install. Constructed solely by
 * `installAttachmentSelectionV1`; it cannot be fabricated from decoded ids.
 */
export class InstallableAttachmentSelectionV1 {
  readonly #selection: AttachmentExecutionSelectionV1;

  private constructor(selection: AttachmentExecutionSelectionV1, mint: symbol) {
    if (mint !== MINT)
      throw new TypeError("an installable attachment selection is minted only by installation");
    this.#selection = selection;
    Object.freeze(this);
  }

  get selection(): AttachmentExecutionSelectionV1 {
    return this.#selection;
  }

  static {
    mintInstallable = (selection) => new InstallableAttachmentSelectionV1(selection, MINT);
  }

  /** True only for values minted by installation (a private-field brand check). */
  static is(value: unknown): value is InstallableAttachmentSelectionV1 {
    return typeof value === "object" && value !== null && #selection in value;
  }
}

/**
 * Page-side check of a host-delivered selection. Accepts when the selection's host
 * incarnation and base equal the page's and its epoch is newer than the installed one; skipped
 * epochs are fine because the host already admitted the exact succession. Every other case refuses
 * KST_PAGE_REFUSED_ATTACHMENT_SELECTION so the page refetches the current selection.
 */
export function installAttachmentSelectionV1(
  candidate: AttachmentExecutionSelectionV1,
  page: AttachmentSelectionPageV1,
): InstallableAttachmentSelectionV1 {
  const selection = ownSelection(candidate);
  if (page.installed !== null && !InstallableAttachmentSelectionV1.is(page.installed))
    return malformed("installed");
  const refetch = (
    reason: DiagnosticOf<"KST_PAGE_REFUSED_ATTACHMENT_SELECTION">["params"]["reason"],
    expected: string,
    actual: string,
  ): never =>
    refuse({
      code: "KST_PAGE_REFUSED_ATTACHMENT_SELECTION",
      fault: "system",
      params: { reason, expected, actual },
      repairId: "refetch-attachment-selection",
    });
  if (selection.scope.hostIncarnation !== page.hostIncarnation) {
    refetch("host-incarnation", page.hostIncarnation, selection.scope.hostIncarnation);
  }
  const mismatch = attachmentSelectionBaseMismatchV1(page.base, selection.composition.base);
  if (mismatch !== null) refetch(mismatch.reason, mismatch.expected, mismatch.actual);
  const installedEpoch = page.installed?.selection.scope.epoch;
  if (installedEpoch !== undefined && selection.scope.epoch <= installedEpoch) {
    refetch("stale-epoch", `>${installedEpoch}`, String(selection.scope.epoch));
  }
  return mintInstallable(selection);
}
