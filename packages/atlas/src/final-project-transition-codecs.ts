import { hashCanonicalId, isCanonicalId, asciiBytes, utf8Bytes, uvarint } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";

export type SourceCompleteAcceptedTransitionIdV3 = `apt3_b3:${string}`;
export type AcceptedProjectRevisionIdV2 = `apr2_b3:${string}`;

export interface FinalProjectHeadRefV2 {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: `npr2_b3:${string}`;
}

export interface AcceptedProjectTransitionEndpointV2 {
  readonly head: FinalProjectHeadRefV2;
  readonly sourceManifestId: `sm1_b3:${string}`;
  readonly projectAssetManifestId: `pam1_b3:${string}`;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
}

export interface AcceptedTransactionPinsV1 {
  readonly now?: number;
  readonly prngSeed?: string;
  readonly grants?: readonly string[];
}

export type SourceCompleteAcceptedTransitionPayloadV3 = {
  readonly revision: 3;
  readonly to: AcceptedProjectTransitionEndpointV2;
  readonly pins?: AcceptedTransactionPinsV1;
} & (
  | { readonly kind: "opening"; readonly from: null }
  | {
      readonly kind: "successor";
      readonly from: AcceptedProjectTransitionEndpointV2;
      readonly correspondenceId: `pci1_b3:${string}`;
    }
);

export type SourceCompleteAcceptedTransitionV3 = SourceCompleteAcceptedTransitionPayloadV3 & {
  readonly transitionId: SourceCompleteAcceptedTransitionIdV3;
};
export type SourceCompleteAcceptedSuccessorTransitionV3 = Extract<
  SourceCompleteAcceptedTransitionV3,
  { readonly kind: "successor" }
>;

export interface CertifiedSourceTargetV1 {
  readonly revision: 1;
  readonly head: FinalProjectHeadRefV2;
  readonly acceptedRevisionId: AcceptedProjectRevisionIdV2;
  readonly acceptedTransitionId: SourceCompleteAcceptedTransitionIdV3;
  readonly rosterId: `b3:${string}`;
  readonly correspondenceId?: `pci1_b3:${string}`;
}

export interface WorkspaceAuthorityCursorV2 {
  readonly revision: 2;
  readonly attachmentId: string;
  readonly floor: AcceptedProjectTransitionEndpointV2;
  readonly tail: AcceptedProjectTransitionEndpointV2;
  readonly generation: number;
}

export interface AcceptedWorkspaceAuthorityV3 {
  readonly revision: 3;
  readonly cursor: WorkspaceAuthorityCursorV2;
  readonly transitions: readonly SourceCompleteAcceptedSuccessorTransitionV3[];
}

const E = new TextEncoder();
const D = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const PRNG = /^[0-9a-f]{64}$/u;
const MAX = 4 * 1024 * 1024;

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 0);
  if (size > MAX) throw new RangeError("transition canonical bytes exceed 4 MiB");
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function text(value: unknown, label: string, nonempty = true): string {
  if (
    typeof value !== "string" ||
    (nonempty && value.length === 0) ||
    (asciiBytes(value) === undefined && D.decode(E.encode(value)) !== value)
  )
    throw new TypeError(`${label} must be canonical UTF-8 text`);
  return value;
}
// Short framed text (ids, keys, paths) is validated once per string; every caller copies it into a joined encoding.
const FRAMED = new Map<string, Uint8Array>();
function lp(value: string): Uint8Array {
  const known = FRAMED.get(value);
  if (known !== undefined) return known;
  const bytes = utf8Bytes(text(value, "text", false));
  const framed = join([uvarint(bytes.length), bytes]);
  if (value.length <= 256) {
    if (FRAMED.size >= 16_384) FRAMED.clear();
    FRAMED.set(value, framed);
  }
  return framed;
}
function lpBytes(value: Uint8Array): Uint8Array {
  return join([uvarint(value.length), value]);
}
function uint(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  )
    throw new TypeError(`${label} must be a nonnegative safe integer`);
  return value;
}
function id<P extends string>(prefix: P, value: unknown, label: string): `${P}${string}` {
  if (!isCanonicalId(prefix, value))
    throw new TypeError(`${label} must be a canonical ${prefix} id`);
  return value as `${P}${string}`;
}
function exact(
  value: unknown,
  label: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new TypeError(`${label} must be a plain record`);
  const allowed = new Set([...required, ...optional]);
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  )
    throw new TypeError(`${label} has missing or unexpected fields`);
  return value as Record<string, unknown>;
}
function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError(`${label} must be an array`);
  for (let i = 0; i < value.length; i += 1)
    if (!Object.hasOwn(value, i)) throw new TypeError(`${label} must be dense`);
  return value;
}
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
function compare(left: string, right: string): number {
  const a = E.encode(left);
  const b = E.encode(right);
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX)
      throw new TypeError("invalid canonical bytes");
  }
  uint(label: string): number {
    const start = this.#offset;
    let value = 0;
    let scale = 1;
    for (let i = 0; i < 8; i += 1) {
      const byte = this.bytes[this.#offset++];
      if (byte === undefined) throw new TypeError(`${label} is truncated`);
      value += (byte & 0x7f) * scale;
      if (!Number.isSafeInteger(value)) throw new TypeError(`${label} exceeds safe integer`);
      if ((byte & 0x80) === 0) {
        if (!sameBytes(uvarint(value), this.bytes.subarray(start, this.#offset)))
          throw new TypeError(`${label} is noncanonical`);
        return value;
      }
      scale *= 128;
    }
    throw new TypeError(`${label} is overlong`);
  }
  bytesValue(label: string): Uint8Array {
    const length = this.uint(`${label}.length`);
    const end = this.#offset + length;
    if (end > this.bytes.length) throw new TypeError(`${label} is truncated`);
    const value = this.bytes.slice(this.#offset, end);
    this.#offset = end;
    return value;
  }
  text(label: string): string {
    try {
      return text(D.decode(this.bytesValue(label)), label, false);
    } catch {
      throw new TypeError(`${label} is invalid UTF-8`);
    }
  }
  done(): void {
    if (this.#offset !== this.bytes.length) throw new TypeError("trailing canonical bytes");
  }
}

function head(value: unknown): FinalProjectHeadRefV2 {
  const row = exact(value, "head", ["sessionId", "walEpoch", "seq", "projectId"]);
  return Object.freeze({
    sessionId: text(row.sessionId, "head.sessionId"),
    walEpoch: text(row.walEpoch, "head.walEpoch"),
    seq: uint(row.seq, "head.seq"),
    projectId: id("npr2_b3:", row.projectId, "head.projectId"),
  });
}
function encodeHead(value: FinalProjectHeadRefV2): Uint8Array {
  const row = head(value);
  return join([lp(row.sessionId), lp(row.walEpoch), uvarint(row.seq), lp(row.projectId)]);
}
function decodeHead(bytes: Uint8Array): FinalProjectHeadRefV2 {
  const r = new Reader(bytes);
  const value = head({
    sessionId: r.text("sessionId"),
    walEpoch: r.text("walEpoch"),
    seq: r.uint("seq"),
    projectId: r.text("projectId"),
  });
  r.done();
  return value;
}

/**
 * Endpoints and transitions this module built and validated. Each is deeply frozen, so its ids
 * stay bound to its fields; validating or encoding it again uses them without re-deriving.
 */
const VALIDATED_ENDPOINTS = new WeakSet<object>();
const VALIDATED_TRANSITIONS = new WeakSet<object>();
function validated(registry: WeakSet<object>, value: unknown): boolean {
  return typeof value === "object" && value !== null && registry.has(value);
}

function endpoint(value: unknown): AcceptedProjectTransitionEndpointV2 {
  if (validated(VALIDATED_ENDPOINTS, value)) return value as AcceptedProjectTransitionEndpointV2;
  const row = exact(value, "transition endpoint", [
    "head",
    "sourceManifestId",
    "projectAssetManifestId",
    "normalizedProjectRevisionId",
    "acceptedRevisionId",
  ]);
  const result = Object.freeze({
    head: head(row.head),
    sourceManifestId: id("sm1_b3:", row.sourceManifestId, "sourceManifestId"),
    projectAssetManifestId: id("pam1_b3:", row.projectAssetManifestId, "projectAssetManifestId"),
    normalizedProjectRevisionId: id(
      "npr2_b3:",
      row.normalizedProjectRevisionId,
      "normalizedProjectRevisionId",
    ),
    acceptedRevisionId: id("apr2_b3:", row.acceptedRevisionId, "acceptedRevisionId"),
  });
  if (
    result.head.projectId !== result.normalizedProjectRevisionId ||
    acceptedProjectRevisionIdV2(result) !== result.acceptedRevisionId
  )
    throw new TypeError("transition endpoint cross-reference mismatch");
  VALIDATED_ENDPOINTS.add(result);
  return result;
}
export function encodeAcceptedProjectTransitionEndpointV2(
  value: AcceptedProjectTransitionEndpointV2,
): Uint8Array {
  const row = endpoint(value);
  return join([
    lpBytes(encodeHead(row.head)),
    lp(row.sourceManifestId),
    lp(row.projectAssetManifestId),
    lp(row.normalizedProjectRevisionId),
    lp(row.acceptedRevisionId),
  ]);
}
export function decodeAcceptedProjectTransitionEndpointV2(
  bytes: Uint8Array,
): AcceptedProjectTransitionEndpointV2 {
  const r = new Reader(bytes);
  const value = endpoint({
    head: decodeHead(r.bytesValue("head")),
    sourceManifestId: r.text("sourceManifestId"),
    projectAssetManifestId: r.text("projectAssetManifestId"),
    normalizedProjectRevisionId: r.text("normalizedProjectRevisionId"),
    acceptedRevisionId: r.text("acceptedRevisionId"),
  });
  r.done();
  if (!sameBytes(encodeAcceptedProjectTransitionEndpointV2(value), bytes))
    throw new TypeError("noncanonical transition endpoint");
  return value;
}

export function acceptedProjectRevisionIdV2(
  value: Omit<AcceptedProjectTransitionEndpointV2, "acceptedRevisionId">,
): AcceptedProjectRevisionIdV2 {
  const h = head(value.head);
  const sourceManifestId = id("sm1_b3:", value.sourceManifestId, "sourceManifestId");
  const projectAssetManifestId = id(
    "pam1_b3:",
    value.projectAssetManifestId,
    "projectAssetManifestId",
  );
  const normalized = id(
    "npr2_b3:",
    value.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  if (h.projectId !== normalized) throw new TypeError("head project must equal normalized project");
  return hashCanonicalId(
    "apr2_b3:",
    join([
      lp("accepted-project-revision-v2"),
      uvarint(2),
      lpBytes(encodeHead(h)),
      lp(sourceManifestId),
      lp(projectAssetManifestId),
      lp(normalized),
    ]),
  ) as AcceptedProjectRevisionIdV2;
}

function pins(value: unknown): AcceptedTransactionPinsV1 | undefined {
  if (value === undefined) return undefined;
  const row = exact(value, "pins", [], ["now", "prngSeed", "grants"]);
  const now = row.now === undefined ? undefined : uint(row.now, "pins.now");
  const prngSeed = row.prngSeed === undefined ? undefined : text(row.prngSeed, "pins.prngSeed");
  if (prngSeed !== undefined && !PRNG.test(prngSeed))
    throw new TypeError("pins.prngSeed must be 32-byte lowercase hex");
  let grants: readonly string[] | undefined;
  if (row.grants !== undefined) {
    grants = Object.freeze(array(row.grants, "pins.grants").map((grant) => text(grant, "grant")));
    if (grants.length === 0) throw new TypeError("empty grants must be absent");
    const sorted = [...grants].sort(compare);
    if (grants.some((grant, i) => grant !== sorted[i]) || new Set(grants).size !== grants.length)
      throw new TypeError("grants must be sorted and unique");
  }
  if (now === undefined && prngSeed === undefined && grants === undefined)
    throw new TypeError("empty pins must be absent");
  return Object.freeze({
    ...(now === undefined ? {} : { now }),
    ...(prngSeed === undefined ? {} : { prngSeed }),
    ...(grants === undefined ? {} : { grants }),
  });
}
function encodeOptional(value: Uint8Array | undefined): Uint8Array {
  return value === undefined ? uvarint(0) : join([uvarint(1), value]);
}
function encodePins(value: AcceptedTransactionPinsV1 | undefined): Uint8Array {
  const row = pins(value);
  if (row === undefined) return uvarint(0);
  return join([
    uvarint(1),
    encodeOptional(row.now === undefined ? undefined : uvarint(row.now)),
    encodeOptional(row.prngSeed === undefined ? undefined : lp(row.prngSeed)),
    encodeOptional(
      row.grants === undefined
        ? undefined
        : join([uvarint(row.grants.length), ...row.grants.map(lp)]),
    ),
  ]);
}
function decodeOptional(r: Reader, label: string, read: () => unknown): unknown {
  const tag = r.uint(`${label}.presence`);
  if (tag === 0) return undefined;
  if (tag !== 1) throw new TypeError(`${label} has invalid presence tag`);
  return read();
}
function decodePins(r: Reader): AcceptedTransactionPinsV1 | undefined {
  const present = r.uint("pins.presence");
  if (present === 0) return undefined;
  if (present !== 1) throw new TypeError("invalid pins presence");
  const now = decodeOptional(r, "now", () => r.uint("now"));
  const prngSeed = decodeOptional(r, "prngSeed", () => r.text("prngSeed"));
  const grants = decodeOptional(r, "grants", () =>
    Array.from({ length: r.uint("grants") }, (_, i) => r.text(`grants.${i}`)),
  );
  return pins({
    ...(now === undefined ? {} : { now }),
    ...(prngSeed === undefined ? {} : { prngSeed }),
    ...(grants === undefined ? {} : { grants }),
  });
}

function payload(value: SourceCompleteAcceptedTransitionPayloadV3): Uint8Array {
  const required =
    value.kind === "opening"
      ? ["revision", "kind", "from", "to"]
      : ["revision", "kind", "from", "to", "correspondenceId"];
  const row = exact(value, "transition", required, ["pins"]);
  if (row.revision !== 3) throw new TypeError("transition revision must be 3");
  const to = endpoint(row.to);
  const canonicalPins = pins(row.pins);
  if (row.kind === "opening") {
    if (row.from !== null || to.head.seq !== 0)
      throw new TypeError("opening must have null predecessor and sequence zero");
    return join([
      lp("source-complete-accepted-transition-v3"),
      uvarint(3),
      uvarint(0),
      lpBytes(encodeAcceptedProjectTransitionEndpointV2(to)),
      encodePins(canonicalPins),
    ]);
  }
  if (row.kind !== "successor") throw new TypeError("invalid transition kind");
  const from = endpoint(row.from);
  const correspondenceId = id("pci1_b3:", row.correspondenceId, "correspondenceId");
  if (
    from.head.sessionId !== to.head.sessionId ||
    from.head.walEpoch !== to.head.walEpoch ||
    to.head.seq !== from.head.seq + 1
  )
    throw new TypeError("transition is not an exact successor");
  return join([
    lp("source-complete-accepted-transition-v3"),
    uvarint(3),
    uvarint(1),
    lpBytes(encodeAcceptedProjectTransitionEndpointV2(from)),
    lpBytes(encodeAcceptedProjectTransitionEndpointV2(to)),
    lp(correspondenceId),
    encodePins(canonicalPins),
  ]);
}
export function sourceCompleteAcceptedTransitionV3(
  value: SourceCompleteAcceptedTransitionPayloadV3,
): SourceCompleteAcceptedTransitionV3 {
  const canonicalPayload = payload(value);
  const to = endpoint(value.to);
  const canonicalPins = pins(value.pins);
  const transitionId = hashCanonicalId(
    "apt3_b3:",
    canonicalPayload,
  ) as SourceCompleteAcceptedTransitionIdV3;
  const result: SourceCompleteAcceptedTransitionV3 =
    value.kind === "opening"
      ? Object.freeze({
          revision: 3,
          kind: "opening",
          from: null,
          to,
          ...(canonicalPins === undefined ? {} : { pins: canonicalPins }),
          transitionId,
        })
      : Object.freeze({
          revision: 3,
          kind: "successor",
          from: endpoint(value.from),
          to,
          correspondenceId: id("pci1_b3:", value.correspondenceId, "correspondenceId"),
          ...(canonicalPins === undefined ? {} : { pins: canonicalPins }),
          transitionId,
        });
  VALIDATED_TRANSITIONS.add(result);
  return result;
}
export function encodeSourceCompleteAcceptedTransitionV3(
  value: SourceCompleteAcceptedTransitionV3,
): Uint8Array {
  if (validated(VALIDATED_TRANSITIONS, value)) {
    const { transitionId, ...input } = value;
    return join([
      lp(transitionId),
      lpBytes(payload(input as SourceCompleteAcceptedTransitionPayloadV3)),
    ]);
  }
  const row = exact(
    value,
    "transition",
    value.kind === "opening"
      ? ["revision", "transitionId", "kind", "from", "to"]
      : ["revision", "transitionId", "kind", "from", "to", "correspondenceId"],
    ["pins"],
  );
  const common = {
    revision: row.revision as 3,
    to: row.to as AcceptedProjectTransitionEndpointV2,
    ...(row.pins === undefined ? {} : { pins: row.pins as AcceptedTransactionPinsV1 }),
  };
  const input =
    row.kind === "opening"
      ? { ...common, kind: "opening" as const, from: null }
      : {
          ...common,
          kind: "successor" as const,
          from: row.from as AcceptedProjectTransitionEndpointV2,
          correspondenceId: row.correspondenceId as `pci1_b3:${string}`,
        };
  const canonical = sourceCompleteAcceptedTransitionV3(input);
  if (canonical.transitionId !== value.transitionId) throw new TypeError("transition id mismatch");
  return join([lp(canonical.transitionId), lpBytes(payload(input))]);
}
export function decodeSourceCompleteAcceptedTransitionV3(
  bytes: Uint8Array,
): SourceCompleteAcceptedTransitionV3 {
  const outer = new Reader(bytes);
  const recorded = outer.text("transitionId");
  const body = outer.bytesValue("payload");
  outer.done();
  const r = new Reader(body);
  if (r.text("domain") !== "source-complete-accepted-transition-v3" || r.uint("revision") !== 3)
    throw new TypeError("invalid transition domain");
  const tag = r.uint("kind");
  let draft: SourceCompleteAcceptedTransitionPayloadV3;
  if (tag === 0)
    draft = {
      revision: 3,
      kind: "opening",
      from: null,
      to: decodeAcceptedProjectTransitionEndpointV2(r.bytesValue("to")),
      ...(() => {
        const value = decodePins(r);
        return value === undefined ? {} : { pins: value };
      })(),
    };
  else if (tag === 1)
    draft = {
      revision: 3,
      kind: "successor",
      from: decodeAcceptedProjectTransitionEndpointV2(r.bytesValue("from")),
      to: decodeAcceptedProjectTransitionEndpointV2(r.bytesValue("to")),
      correspondenceId: r.text("correspondenceId") as `pci1_b3:${string}`,
      ...(() => {
        const value = decodePins(r);
        return value === undefined ? {} : { pins: value };
      })(),
    };
  else throw new TypeError("invalid transition tag");
  r.done();
  const result = sourceCompleteAcceptedTransitionV3(draft);
  if (
    result.transitionId !== recorded ||
    !sameBytes(encodeSourceCompleteAcceptedTransitionV3(result), bytes)
  )
    throw new TypeError("transition id or bytes mismatch");
  return result;
}

export function certifiedSourceTargetV1(value: CertifiedSourceTargetV1): CertifiedSourceTargetV1 {
  workCount("program.normalize-source-target");
  const row = exact(
    value,
    "certified source target",
    ["revision", "head", "acceptedRevisionId", "acceptedTransitionId", "rosterId"],
    ["correspondenceId"],
  );
  if (row.revision !== 1) throw new TypeError("certified source target revision must be 1");
  const canonicalHead = head(row.head);
  const correspondenceId =
    row.correspondenceId === undefined
      ? undefined
      : id("pci1_b3:", row.correspondenceId, "correspondenceId");
  if ((canonicalHead.seq === 0) !== (correspondenceId === undefined)) {
    throw new TypeError("certified source target correspondence arm mismatch");
  }
  return Object.freeze({
    revision: 1,
    head: canonicalHead,
    acceptedRevisionId: id("apr2_b3:", row.acceptedRevisionId, "acceptedRevisionId"),
    acceptedTransitionId: id("apt3_b3:", row.acceptedTransitionId, "acceptedTransitionId"),
    rosterId: id("b3:", row.rosterId, "rosterId"),
    ...(correspondenceId === undefined ? {} : { correspondenceId }),
  });
}

export function validateCertifiedSourceTargetV1(
  value: CertifiedSourceTargetV1,
  transitionValue: SourceCompleteAcceptedTransitionV3,
): CertifiedSourceTargetV1 {
  const target = certifiedSourceTargetV1(value);
  const transition = decodeSourceCompleteAcceptedTransitionV3(
    encodeSourceCompleteAcceptedTransitionV3(transitionValue),
  );
  if (
    target.acceptedTransitionId !== transition.transitionId ||
    target.acceptedRevisionId !== transition.to.acceptedRevisionId ||
    !sameBytes(encodeHead(target.head), encodeHead(transition.to.head)) ||
    (transition.kind === "opening"
      ? target.correspondenceId !== undefined
      : target.correspondenceId !== transition.correspondenceId)
  )
    throw new TypeError("certified source target does not bind the exact transition");
  return target;
}

export function encodeCertifiedSourceTargetV1(value: CertifiedSourceTargetV1): Uint8Array {
  const target = certifiedSourceTargetV1(value);
  return join([
    lp("certified-source-target-v1"),
    uvarint(1),
    lpBytes(encodeHead(target.head)),
    lp(target.acceptedRevisionId),
    lp(target.acceptedTransitionId),
    lp(target.rosterId),
    encodeOptional(target.correspondenceId === undefined ? undefined : lp(target.correspondenceId)),
  ]);
}

export function decodeCertifiedSourceTargetV1(bytes: Uint8Array): CertifiedSourceTargetV1 {
  const reader = new Reader(bytes);
  if (reader.text("domain") !== "certified-source-target-v1" || reader.uint("revision") !== 1) {
    throw new TypeError("invalid certified source target domain");
  }
  const headValue = decodeHead(reader.bytesValue("head"));
  const acceptedRevisionId = reader.text("acceptedRevisionId") as AcceptedProjectRevisionIdV2;
  const acceptedTransitionId = reader.text(
    "acceptedTransitionId",
  ) as SourceCompleteAcceptedTransitionIdV3;
  const rosterId = reader.text("rosterId") as `b3:${string}`;
  const correspondenceId = decodeOptional(reader, "correspondence", () =>
    reader.text("correspondenceId"),
  ) as `pci1_b3:${string}` | undefined;
  reader.done();
  const target = certifiedSourceTargetV1({
    revision: 1,
    head: headValue,
    acceptedRevisionId,
    acceptedTransitionId,
    rosterId,
    ...(correspondenceId === undefined ? {} : { correspondenceId }),
  });
  if (!sameBytes(encodeCertifiedSourceTargetV1(target), bytes))
    throw new TypeError("noncanonical certified source target");
  return target;
}

export function encodeWorkspaceAuthorityCursorV2(value: WorkspaceAuthorityCursorV2): Uint8Array {
  const row = exact(value, "workspace cursor", [
    "revision",
    "attachmentId",
    "floor",
    "tail",
    "generation",
  ]);
  if (row.revision !== 2) throw new TypeError("cursor revision must be 2");
  const floor = endpoint(row.floor);
  const tail = endpoint(row.tail);
  if (
    floor.head.sessionId !== tail.head.sessionId ||
    floor.head.walEpoch !== tail.head.walEpoch ||
    floor.head.seq > tail.head.seq
  )
    throw new TypeError("cursor interval is invalid");
  return join([
    lp("workspace-authority-cursor-v2"),
    uvarint(2),
    lp(text(row.attachmentId, "attachmentId")),
    lpBytes(encodeAcceptedProjectTransitionEndpointV2(floor)),
    lpBytes(encodeAcceptedProjectTransitionEndpointV2(tail)),
    uvarint(uint(row.generation, "generation")),
  ]);
}
export function decodeWorkspaceAuthorityCursorV2(bytes: Uint8Array): WorkspaceAuthorityCursorV2 {
  const r = new Reader(bytes);
  if (r.text("domain") !== "workspace-authority-cursor-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid cursor domain");
  const result = Object.freeze({
    revision: 2 as const,
    attachmentId: r.text("attachmentId"),
    floor: decodeAcceptedProjectTransitionEndpointV2(r.bytesValue("floor")),
    tail: decodeAcceptedProjectTransitionEndpointV2(r.bytesValue("tail")),
    generation: r.uint("generation"),
  });
  r.done();
  if (!sameBytes(encodeWorkspaceAuthorityCursorV2(result), bytes))
    throw new TypeError("noncanonical cursor");
  return result;
}

export function encodeAcceptedWorkspaceAuthorityV3(
  value: AcceptedWorkspaceAuthorityV3,
): Uint8Array {
  const row = exact(value, "workspace authority", ["revision", "cursor", "transitions"]);
  if (row.revision !== 3) throw new TypeError("workspace authority revision must be 3");
  const cursor = decodeWorkspaceAuthorityCursorV2(
    encodeWorkspaceAuthorityCursorV2(row.cursor as WorkspaceAuthorityCursorV2),
  );
  const transitions = array(row.transitions, "transitions").map((item) =>
    validated(VALIDATED_TRANSITIONS, item)
      ? (item as SourceCompleteAcceptedTransitionV3)
      : decodeSourceCompleteAcceptedTransitionV3(
          encodeSourceCompleteAcceptedTransitionV3(item as SourceCompleteAcceptedTransitionV3),
        ),
  );
  if (transitions.some((item) => item.kind !== "successor"))
    throw new TypeError("workspace authority contains an opening");
  const successors = transitions as readonly SourceCompleteAcceptedSuccessorTransitionV3[];
  let prior = cursor.floor;
  for (const transition of successors) {
    if (
      !sameBytes(
        encodeAcceptedProjectTransitionEndpointV2(transition.from),
        encodeAcceptedProjectTransitionEndpointV2(prior),
      )
    )
      throw new TypeError("workspace authority transition gap");
    prior = transition.to;
  }
  if (
    !sameBytes(
      encodeAcceptedProjectTransitionEndpointV2(prior),
      encodeAcceptedProjectTransitionEndpointV2(cursor.tail),
    ) ||
    (successors.length === 0) !==
      sameBytes(
        encodeAcceptedProjectTransitionEndpointV2(cursor.floor),
        encodeAcceptedProjectTransitionEndpointV2(cursor.tail),
      )
  )
    throw new TypeError("workspace authority interval mismatch");
  return join([
    lp("accepted-workspace-authority-v3"),
    uvarint(3),
    lpBytes(encodeWorkspaceAuthorityCursorV2(cursor)),
    uvarint(successors.length),
    ...successors.map((item) => lpBytes(encodeSourceCompleteAcceptedTransitionV3(item))),
  ]);
}
export function decodeAcceptedWorkspaceAuthorityV3(
  bytes: Uint8Array,
): AcceptedWorkspaceAuthorityV3 {
  const r = new Reader(bytes);
  if (r.text("domain") !== "accepted-workspace-authority-v3" || r.uint("revision") !== 3)
    throw new TypeError("invalid workspace authority domain");
  const value = Object.freeze({
    revision: 3 as const,
    cursor: decodeWorkspaceAuthorityCursorV2(r.bytesValue("cursor")),
    transitions: Object.freeze(
      Array.from(
        { length: r.uint("transitions") },
        (_, i) =>
          decodeSourceCompleteAcceptedTransitionV3(
            r.bytesValue(`transitions.${i}`),
          ) as SourceCompleteAcceptedSuccessorTransitionV3,
      ),
    ),
  });
  r.done();
  if (!sameBytes(encodeAcceptedWorkspaceAuthorityV3(value), bytes))
    throw new TypeError("noncanonical workspace authority");
  return value;
}
