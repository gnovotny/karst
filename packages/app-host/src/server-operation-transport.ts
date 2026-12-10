/**
 * Pre-acceptance boundary for server-operation invocation.
 * Turns an untrusted `{ref, args}` into an {@link AcceptedInvocation}
 * (host-minted InvocationId, frozen authority, canonical args, validated
 * contract). Never journals, opens a txn, or runs a body. Three unmixable
 * channels: construction (tenant/image), branded trusted ctx
 * ({@link mintTrustedInvocationContext}), closed client envelope. Extra client
 * keys → KST_SERVER_OPERATION_INPUT_REFUSED (KST_SERVER_OPERATION_IDENTITY_REFUSED for attachment material); extra trusted authority → KST_SERVER_TRANSPORT_UNAVAILABLE (`phase:"pre-accept"`);
 * `systemReason` stays off the wire. Version is read from a frozen catalog
 * snapshot. `accept` is sync; bind `{ isExotic: types.isProxy }` on every
 * portable call. This module cannot prove trusted fields were not laundered
 * from a request body.
 */

import { types } from "node:util";

import {
  encodeTransportTuple,
  validateCallableContract,
  validateTransportTuple,
  type ServerCallableContract,
} from "@karst/server-operation";
import {
  systemFault4724,
  type HostRefValidation,
  type InvocationId,
  type SanitizedFault,
} from "@karst/server-operation/host";

/**
 * The mandatory transparent-Proxy detector. The trusted host refuses every
 * Proxy identity before durable acceptance (`host-surface.ts`'s doc comment);
 * this is that same posture, bound at every portable-primitive call site here.
 * Deliberately not configurable — a caller-supplied detector is a way to turn
 * the refusal off.
 */
const WALK = Object.freeze({ isExotic: types.isProxy });

// ── attachment shapes ───────────────────────────────────────────────────────

/**
 * The session incarnation. It carries no user: the verified user travels separately as
 * `RequestCtx.me` (`pipeline.ts`). The incarnation distinguishes successive
 * sessions so a stale client cannot present itself as a live one.
 */
export interface AnonymousSessionIncarnation {
  readonly sessionId: string;
  /** Non-negative integer, monotonic per session id. Host-owned. */
  readonly incarnation: number;
}

/** The current release image: the serving artifact's operation pins. */
export interface ReleaseImage {
  readonly programId: string;
  readonly activationId: string;
}

/** The exact runtime owner an invocation is bound to. */
export interface RuntimeOwner {
  readonly ownerId: string;
}

/** The call occurrence within that owner. */
export interface CallOccurrence {
  readonly occurrenceId: string;
  /** Non-negative integer. Host-owned. */
  readonly sequence: number;
}

/** The callable identity the attachment pins, read off the validated contract. */
export interface AttachedCallable {
  readonly callableId: string;
  readonly version: string;
}

/**
 * The unbranded shape of channel-2 material — what a host assembles from its
 * own session/owner state before minting a {@link TrustedInvocationContext}.
 * A request body can satisfy THIS type; it cannot satisfy the branded one.
 */
export interface TrustedInvocationMaterial {
  readonly session: AnonymousSessionIncarnation;
  readonly owner: RuntimeOwner;
  readonly occurrence: CallOccurrence;
}

declare const trustedInvocationBrand: unique symbol;

/**
 * Host-derived per-request material. Channel 2 — never the client's, never
 * merged with the envelope. Its key set is closed: an extra key is a second
 * authority source and refuses.
 *
 * Structural half: this module **validates rather than mints**
 * session/owner/occurrence, which means a host that laundered client-chosen
 * values into this bag would be believed. The runtime cannot tell the
 * difference — provenance is not a property of a value — so the guarantee is
 * moved into the TYPE: the brand is `declare`d and never assigned, so no object
 * literal and no `JSON.parse` result satisfies `TrustedInvocationContext`. The
 * only way to obtain one is {@link mintTrustedInvocationContext}, which takes
 * three separately-typed fields rather than one bag, so a whole request body
 * cannot be poured through it either.
 *
 * HONEST LIMIT, stated so it is not mistaken for more than it is: an explicit
 * `as` cast or an `any`-typed value still defeats this, exactly as a changed
 * `buildAttachment` signature would. It converts a wiring discipline into a
 * typing property whose violation is *visible in review*; it does not make
 * laundering impossible. The proving test that no request-body field reaches
 * the construction site is still owed at that construction site.
 *
 * The brand costs nothing at runtime — it is a type-only symbol, so a minted
 * context still carries exactly the three own string keys `readTrusted`
 * requires, and `accept` still re-validates whatever it is handed.
 */
export interface TrustedInvocationContext extends TrustedInvocationMaterial {
  readonly [trustedInvocationBrand]: true;
}

export type TrustedInvocationMint =
  | { readonly ok: true; readonly trusted: TrustedInvocationContext }
  | { readonly ok: false };

/**
 * Mint a trusted invocation context from host-owned material. Returns a typed
 * refusal (never throws, never `undefined`-falls-through) so the caller must
 * branch; a `{ok:false}` is the host's own KST_SERVER_TRANSPORT_UNAVAILABLE `pre-accept` condition.
 *
 * Validation is `readTrusted` — the same code `accept` runs — so there is one
 * rule, applied at both ends, and the branded value is a frozen copy.
 */
export function mintTrustedInvocationContext(
  session: AnonymousSessionIncarnation,
  owner: RuntimeOwner,
  occurrence: CallOccurrence,
): TrustedInvocationMint {
  const read = readTrusted({ session, owner, occurrence });
  return read.ok ? { ok: true, trusted: read.value as TrustedInvocationContext } : { ok: false };
}

/** Everything the trusted host attached. Deeply frozen; nothing later widens it. */
export interface InvocationAttachment {
  readonly invocationId: InvocationId;
  readonly tenantId: string;
  readonly session: AnonymousSessionIncarnation;
  readonly program: ReleaseImage;
  readonly callable: AttachedCallable;
  readonly owner: RuntimeOwner;
  readonly occurrence: CallOccurrence;
}

/**
 * The material a durable acceptance needs. `encodedArgs` and `frozenArgs` line
 * up with `ExecutionAcceptInput`; the caller supplies the `domainOp`.
 */
export interface AcceptedInvocation {
  readonly attachment: InvocationAttachment;
  readonly contract: ServerCallableContract;
  readonly encodedArgs: string;
  readonly frozenArgs: readonly unknown[];
}

// ── refusals ────────────────────────────────────────────────────────────────

/**
 * Reason tokens this module owns. Argument refusals instead pass the port's own
 * `ValidationFailure.reason` through unchanged — KST_SERVER_OPERATION_INPUT_REFUSED's `{reason, path?}`
 * repair payload and `ValidationFailure` were designed to line up, so the token
 * space is deliberately shared rather than re-encoded.
 */
export const ENVELOPE_REFUSAL_REASONS = Object.freeze([
  "envelope-not-object",
  "envelope-exotic",
  "envelope-accessor",
  "envelope-missing-field",
  "envelope-unknown-field",
  "envelope-attachment-material",
] as const);

export type EnvelopeRefusalReason = (typeof ENVELOPE_REFUSAL_REASONS)[number];

/**
 * A KST_SERVER_OPERATION_INPUT_REFUSED refusal, or KST_SERVER_OPERATION_IDENTITY_REFUSED for identity or attachment material. `fault: "user"`, so the
 * message crosses to the client intact — it is built from constants and the reason token only.
 */
export type OperationEnvelopeRefusal =
  | {
      readonly code: "KST_SERVER_OPERATION_INPUT_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "correct-server-operation-input";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    }
  | {
      readonly code: "KST_SERVER_OPERATION_IDENTITY_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "use-opaque-operation-ref";
        readonly params: {
          readonly reason: string;
          readonly path?: readonly string[];
        };
      };
    };

/**
 * Why a KST_SERVER_TRANSPORT_UNAVAILABLE fired. SERVER-SIDE ONLY — the fault itself is detail-free by
 * contract, and this token must never be copied into a response body.
 */
export type TransportSystemReason =
  | "trusted-context-invalid"
  | "ref-validation-failed"
  | "ref-not-cataloged"
  | "ref-contract-unusable"
  | "mint-failed"
  | "mint-invalid"
  | "mint-duplicate"
  /** The totality net fired — a host exception escaped a guard. Never `ok:true`. */
  | "transport-internal";

export type TransportAcceptResult =
  | { readonly ok: true; readonly accepted: AcceptedInvocation }
  | { readonly ok: false; readonly refusal: OperationEnvelopeRefusal }
  | {
      readonly ok: false;
      readonly fault: SanitizedFault;
      readonly systemReason: TransportSystemReason;
    };

// ── the transport ───────────────────────────────────────────────────────────

export interface ServerOperationTransportOptions {
  /** The fixed tenant. Host configuration — never request input. */
  readonly tenantId: string;
  /** The current release image (the applied serving pin). */
  readonly program: ReleaseImage;
  /**
   * The host's admitted-catalog ref validator — the `OperationHost.validateRef`
   * shape. The catalog itself is the runtime's; this module only consumes
   * the verdict, so there is no second dispatch authority here.
   */
  readonly validateRef: (ref: unknown) => HostRefValidation;
  /** The host's identity minter. App code cannot mint. */
  readonly mintInvocationId: () => InvocationId;
}

export interface ServerOperationTransport {
  /**
   * Validate an untrusted envelope and attach authority. Synchronous, total
   * (never throws), and pre-accept in its entirety.
   */
  accept(envelope: unknown, trusted: TrustedInvocationContext): TransportAcceptResult;
}

/** Own keys an envelope may carry. Anything else refuses. */
const ENVELOPE_KEYS: ReadonlySet<string> = new Set(["ref", "args"]);
/** Own keys the trusted context may carry. Anything else is a second authority source. */
const TRUSTED_KEYS: ReadonlySet<string> = new Set(["session", "owner", "occurrence"]);

/**
 * Diagnostic-only classifier: does an extra envelope key LOOK like one of the
 * nine kinds names? It selects the reason token and the repair id;
 * it never decides whether the request refuses. That decision belongs entirely
 * to {@link ENVELOPE_KEYS}, so deleting this table degrades a message and
 * nothing else. It is not a hostile-spelling enumeration and is not a control.
 */
const ATTACHMENT_ROOTS: readonly string[] = [
  "tenant",
  "principal",
  "user",
  "subject",
  "credential",
  "token",
  "secret",
  "password",
  "auth",
  "cookie",
  "callable",
  "selector",
  "route",
  "program",
  "activation",
  "version",
  "owner",
  "occurrence",
  "invocation",
];

function looksLikeAttachmentMaterial(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z]/g, "");
  return ATTACHMENT_ROOTS.some((root) => normalized.includes(root));
}

/** Keep an echoed client key bounded; it rides the repair path back to its author. */
function boundedToken(key: string): string {
  return key.length <= 64 ? key : `${key.slice(0, 61)}...`;
}

function refuse(
  reason: string,
  path?: readonly string[],
  repairId:
    | "correct-server-operation-input"
    | "use-opaque-operation-ref" = "correct-server-operation-input",
): TransportAcceptResult {
  const params = Object.freeze(
    path === undefined ? { reason } : { reason, path: Object.freeze([...path]) },
  );
  return {
    ok: false,
    refusal: Object.freeze({
      code:
        repairId === "use-opaque-operation-ref"
          ? "KST_SERVER_OPERATION_IDENTITY_REFUSED"
          : "KST_SERVER_OPERATION_INPUT_REFUSED",
      fault: "user" as const,
      // Constants + the reason token. No value, no provider text, no secret.
      message: `server-operation invocation refused before acceptance: ${reason}`,
      repair: Object.freeze({ id: repairId, params }),
    }) as OperationEnvelopeRefusal,
  };
}

function systemRefuse(reason: TransportSystemReason): TransportAcceptResult {
  return {
    ok: false,
    fault: systemFault4724({ phase: "pre-accept" }),
    systemReason: reason,
  };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCounter(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

type KeyInventory =
  | { readonly ok: true; readonly keys: readonly string[] }
  | { readonly ok: false; readonly reason: EnvelopeRefusalReason; readonly key?: string };

/**
 * Own-key inventory for a plain data object: refuses non-plain prototypes,
 * Proxies, symbol keys, accessors and non-enumerable keys, then reports the own
 * string keys. The `contracts.ts` `inspectContractObject` discipline, applied to
 * both authority-bearing inputs (the client envelope and the trusted context —
 * the `reason` tokens are named for the former and are discarded for the
 * latter, which refuses uniformly as KST_SERVER_TRANSPORT_UNAVAILABLE).
 *
 * Its post-condition is what lets callers read fields with plain `[]` access
 * afterwards: every own key is a DATA property of a non-Proxy plain object, so
 * a second read cannot answer differently from the first.
 */
function inventory(value: unknown): KeyInventory {
  try {
    return inventoryInner(value);
  } catch {
    // A revoked Proxy throws from `Array.isArray`, `getPrototypeOf` and every
    // own-key read; a hostile trap can throw from any of them too. The walker
    // takes the same posture (`walkTransportValue`'s catch → `exotic`): the
    // trap's exception and its payload never cross, and the refusal stays coded.
    return { ok: false, reason: "envelope-exotic" };
  }
}

function inventoryInner(value: unknown): KeyInventory {
  if (value === null || typeof value !== "object") {
    return { ok: false, reason: "envelope-not-object" };
  }
  // The detector runs before ANY reflective read — `Array.isArray` included,
  // because it throws on a revoked Proxy — and traps can answer twice.
  if (types.isProxy(value)) {
    return { ok: false, reason: "envelope-exotic" };
  }
  if (Array.isArray(value)) {
    return { ok: false, reason: "envelope-not-object" };
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, reason: "envelope-not-object" };
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return { ok: false, reason: "envelope-exotic" };
  }
  const keys: string[] = [];
  for (const name of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor || !("value" in descriptor)) {
      // An accessor can answer the guard and the effect differently. Refuse the
      // shape rather than reading it once and hoping.
      return { ok: false, reason: "envelope-accessor", key: name };
    }
    if (!descriptor.enumerable) {
      return { ok: false, reason: "envelope-exotic", key: name };
    }
    keys.push(name);
  }
  return { ok: true, keys };
}

/** Frozen structural copy of the host's per-request material. */
type TrustedRead =
  | { readonly ok: true; readonly value: TrustedInvocationMaterial }
  | { readonly ok: false };

function readTrusted(raw: unknown): TrustedRead {
  const top = inventory(raw);
  if (!top.ok) return { ok: false };
  for (const key of top.keys) {
    if (!TRUSTED_KEYS.has(key)) return { ok: false };
  }
  if (top.keys.length !== TRUSTED_KEYS.size) return { ok: false };

  const t = raw as Record<string, unknown>;

  const session = inventory(t["session"]);
  const owner = inventory(t["owner"]);
  const occurrence = inventory(t["occurrence"]);
  if (!session.ok || !owner.ok || !occurrence.ok) return { ok: false };

  const s = t["session"] as Record<string, unknown>;
  const o = t["owner"] as Record<string, unknown>;
  const c = t["occurrence"] as Record<string, unknown>;

  if (
    session.keys.length !== 2 ||
    !isNonEmptyString(s["sessionId"]) ||
    !isCounter(s["incarnation"])
  ) {
    return { ok: false };
  }
  if (owner.keys.length !== 1 || !isNonEmptyString(o["ownerId"])) {
    return { ok: false };
  }
  if (
    occurrence.keys.length !== 2 ||
    !isNonEmptyString(c["occurrenceId"]) ||
    !isCounter(c["sequence"])
  ) {
    return { ok: false };
  }

  // Copy, never alias: a later mutation of the caller's object cannot widen
  // what was attached.
  return {
    ok: true,
    value: Object.freeze({
      session: Object.freeze({
        sessionId: s["sessionId"],
        incarnation: s["incarnation"],
      }),
      owner: Object.freeze({ ownerId: o["ownerId"] }),
      occurrence: Object.freeze({
        occurrenceId: c["occurrenceId"],
        sequence: c["sequence"],
      }),
    }),
  };
}

/**
 * Snapshot the contract the catalog handed back.
 *
 * `validateRef` returns a REFERENCE into the host's
 * catalog. Freezing the `accepted` wrapper is shallow, so without this the
 * contract stayed a live alias: a post-accept write to
 * `contract.execution.vehicle` (or to its identity) made `accepted.contract`
 * and the frozen `attachment` disagree — two authorities on one acceptance, and
 * the vehicle re-check defeated by a later write. Reproduced before fixing:
 * `attachment.callable` stayed `app.todo.half` while the contract read
 * `app.EVIL` / `v-EVIL` / `vehicle: compiled`.
 *
 * `validateCallableContract` is the package's ONE authority for contract shape
 * — the same call `artifact.ts` admission and `createMemoryOperationHost`'s
 * catalog builder make — and it already does everything this seam needs:
 * deep-copies, deeply freezes, refuses Proxies and accessors, requires
 * `result`, and pins `execution.vehicle` to `"interpreted-rpc-shell"`.
 * So the fix DELETES the hand-rolled accept-side shape check rather than adding
 * a second validator beside it — no second normalization (`CLAUDE.md`).
 *
 * The snapshot is what the attachment, the accepted record and every later
 * stage read; the catalog's own object is never retained.
 */
function snapshotContract(contract: unknown): ServerCallableContract | undefined {
  const checked = validateCallableContract(contract, WALK);
  return checked.ok ? checked.contract : undefined;
}

/**
 * Build the attachment. THE CLIENT ENVELOPE IS NOT A PARAMETER — that is the
 * point of this function existing at all. "Client material cannot widen the
 * attachment" is enforced twice: the envelope allow-list refuses it on the way
 * in, and here there is simply nothing to read. A future edit that wanted to
 * consult the envelope would have to change this signature, which is visible in
 * review in a way that an inline `?? envelope.tenantId` is not.
 */
function buildAttachment(
  invocationId: InvocationId,
  tenantId: string,
  program: ReleaseImage,
  callable: { readonly callableId: string; readonly version: string },
  host: TrustedInvocationMaterial,
): InvocationAttachment {
  return Object.freeze({
    invocationId,
    tenantId,
    session: host.session,
    program,
    callable: Object.freeze({
      callableId: callable.callableId,
      version: callable.version,
    }),
    owner: host.owner,
    occurrence: host.occurrence,
  });
}

export function createServerOperationTransport(
  options: ServerOperationTransportOptions,
): ServerOperationTransport {
  // Host configuration errors are configuration errors, not request refusals —
  // the `createMemoryOperationHost` precedent. Nothing raw is echoed.
  if (
    !isNonEmptyString(options.tenantId) ||
    typeof options.program !== "object" ||
    options.program === null ||
    !isNonEmptyString(options.program.programId) ||
    !isNonEmptyString(options.program.activationId) ||
    typeof options.validateRef !== "function" ||
    typeof options.mintInvocationId !== "function"
  ) {
    throw new Error("createServerOperationTransport: invalid host configuration");
  }

  // Channel 1 — captured once, frozen, unreachable from any request.
  const tenantId = options.tenantId;
  const program: ReleaseImage = Object.freeze({
    programId: options.program.programId,
    activationId: options.program.activationId,
  });

  /**
   * Per-transport identity uniqueness. `mintInvocationId`'s own doc puts
   * uniqueness on the host, in-closure, with no process-global registry
   * (`identity.ts`). Reusing an identity would silently join two invocations to
   * one durable record, so a repeat is a refusal. Scale debt, recorded rather
   * than hidden: the set is unbounded and belongs to a `disposable-local`
   * process; a long-lived host wants a bounded structure here.
   */
  const minted = new Set<string>();

  const transport: ServerOperationTransport = {
    accept(envelope, trusted) {
      // TOTALITY NET. Nothing below ever *throws* a refusal — every refusal is
      // a returned value — so this can only catch a genuine host exception
      // (a Proxy trap, an injected callback's bug). It therefore cannot flatten
      // a coded refusal, which is the failure mode `#serveStorage*`'s bare
      // `catch` has. It codes what it catches; it never
      // returns `ok:true`, and it never lets a bare throw reach a `faultOf`
      // that would fold KST_SERVER_OPERATION_INPUT_REFUSED/KST_SERVER_OPERATION_IDENTITY_REFUSED/KST_SERVER_TRANSPORT_UNAVAILABLE into KST_UNCODED_INTERNAL_ERROR.
      try {
        return acceptInner(envelope, trusted);
      } catch {
        return systemRefuse("transport-internal");
      }
    },
  };

  function acceptInner(
    envelope: unknown,
    trusted: TrustedInvocationContext,
  ): TransportAcceptResult {
    // (0) The HOST's own material first, so a host-side defect is never
    // masked by — or misattributed to — a client refusal.
    const host = readTrusted(trusted);
    if (!host.ok) return systemRefuse("trusted-context-invalid");

    // (1) The client envelope is closed: exactly {ref, args}, data properties
    // only. Every one of the nine forbidden kinds fails here, and so does a
    // key nobody enumerated.
    const shape = inventory(envelope);
    if (!shape.ok) {
      return refuse(shape.reason, shape.key === undefined ? undefined : [boundedToken(shape.key)]);
    }
    for (const key of shape.keys) {
      if (ENVELOPE_KEYS.has(key)) continue;
      const attachment = looksLikeAttachmentMaterial(key);
      return refuse(
        attachment ? "envelope-attachment-material" : "envelope-unknown-field",
        [boundedToken(key)],
        attachment ? "use-opaque-operation-ref" : "correct-server-operation-input",
      );
    }
    for (const required of ENVELOPE_KEYS) {
      if (!shape.keys.includes(required)) {
        return refuse("envelope-missing-field", [required]);
      }
    }
    // Read both fields ONCE, into locals. Nothing below re-reads the envelope.
    const raw = envelope as { ref: unknown; args: unknown };
    const ref = raw.ref;
    const args = raw.args;

    // (2) Validate the ref against the host's admitted catalog.
    let verdict: HostRefValidation;
    try {
      verdict = options.validateRef(ref);
    } catch {
      return systemRefuse("ref-validation-failed");
    }
    if (verdict === null || typeof verdict !== "object") {
      return systemRefuse("ref-validation-failed");
    }
    if (!verdict.ok) {
      if ("validation" in verdict) {
        // A typed user refusal keeps its own code — never laundered through
        // the KST_SERVER_TRANSPORT_UNAVAILABLE fallback (`diagnostics.md` KST_SERVER_TRANSPORT_UNAVAILABLE row).
        const reason = isNonEmptyString(verdict.validation?.reason)
          ? verdict.validation.reason
          : "not-opaque-ref";
        return refuse(reason, ["ref"], "use-opaque-operation-ref");
      }
      // The catalog miss the port already codes KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept. Passed
      // through, not re-minted, and not upgraded to a user refusal.
      return systemRefuse("ref-not-cataloged");
    }
    // (3) Snapshot the catalog's contract into a deeply-frozen copy. From
    // here on `contract` is that copy — the catalog's own object is never
    // retained, so nothing that happens to it later can change what was
    // accepted. This also re-pins `execution.vehicle` and requires `result`.
    const contract = snapshotContract(verdict.contract);
    if (contract === undefined) {
      return systemRefuse("ref-contract-unusable");
    }

    // (4) Arguments: validate against the contract (which deep-copies and
    // deep-freezes), then encode FROM THE COPY. The caller's array is never
    // the encoder's input, so mutating it afterwards changes nothing.
    let validated: ReturnType<typeof validateTransportTuple>;
    try {
      validated = validateTransportTuple(args, contract.args, WALK);
    } catch {
      return refuse("mutable-host-object", ["args"]);
    }
    if (!validated.ok) {
      return refuse(validated.failure.reason, validated.failure.path);
    }
    const frozenArgs = validated.value as readonly unknown[];

    let encoded: ReturnType<typeof encodeTransportTuple>;
    try {
      encoded = encodeTransportTuple(frozenArgs, WALK);
    } catch {
      return refuse("mutable-host-object", ["args"]);
    }
    if (!encoded.ok) {
      return refuse(encoded.failure.reason, encoded.failure.path);
    }

    // (5) Only now is an identity minted: a refused request burns none.
    let invocationId: InvocationId;
    try {
      invocationId = options.mintInvocationId();
    } catch {
      return systemRefuse("mint-failed");
    }
    if (!isNonEmptyString(invocationId)) {
      return systemRefuse("mint-invalid");
    }
    if (minted.has(invocationId)) {
      return systemRefuse("mint-duplicate");
    }
    minted.add(invocationId);

    // (6) Attach. Every field comes from channel 1, channel 2, or the
    // contract — the envelope contributes nothing but `args`, which is why
    // `buildAttachment` cannot see it.
    return {
      ok: true,
      accepted: Object.freeze({
        attachment: buildAttachment(invocationId, tenantId, program, contract, host.value),
        contract,
        encodedArgs: encoded.encoded,
        frozenArgs,
      }),
    };
  }

  return Object.freeze(transport);
}
