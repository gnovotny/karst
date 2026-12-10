import { canonicalBytewiseCompare, hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { canonicalJsonText } from "@karst/crypto/canonical-json";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";

import { STYLE_GRAPH_LIMITS } from "./identity.js";

export type StyleAccumulatorEpochId = `sae1_b3:${string}`;
export type StyleCandidateAccumulatorId = `sca1_b3:${string}`;
export type StyledProjectIdV3 = `sp3_b3:${string}`;
export type FinalStyleCompileInputId = `sci2_b3:${string}`;
export type FinalStyleEvidenceId = `se2_b3:${string}`;
export type AcceptedStyleStateId = `ass1_b3:${string}`;
export type AcceptedStyleCheckpointId = `asc1_b3:${string}`;
export type CandidateDiscoveryMode = "nf" | "tailwind-scanner";
export type StyleAssetMime = "image/png" | "image/jpeg" | "font/woff" | "font/woff2";

export interface StyleAccumulatorEpochV1 {
  readonly revision: 1;
  readonly epochId: StyleAccumulatorEpochId;
  readonly selectedCssGraphId: `b3:${string}`;
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly sourceSelectionId: `b3:${string}`;
  readonly projectAssetGraphId: `b3:${string}`;
  readonly catalogAuthorityId: `b3:${string}`;
  readonly scannerAuthorityId: `b3:${string}`;
  readonly harvesterAuthorityId: `b3:${string}`;
  readonly canonicalPrinterId: `b3:${string}`;
  readonly tailwindAuthorityId: `b3:${string}`;
  readonly lightningAuthorityId: `b3:${string}`;
  readonly nativeBindingAuthorityId: `b3:${string}`;
  readonly resolverPolicyId: `b3:${string}`;
  readonly optimizerPolicyId: `b3:${string}`;
  readonly safetyPolicyId: `b3:${string}`;
  readonly limitsId: `b3:${string}`;
  readonly accumulatorAlgorithm: "style-candidate-accumulator/1";
}

export interface StyleCandidateAccumulatorV1 {
  readonly revision: 1;
  readonly accumulatorId: StyleCandidateAccumulatorId;
  readonly epochId: StyleAccumulatorEpochId;
  readonly candidates: readonly string[];
}

export interface StyleProjectAssetProjectionV1 {
  readonly path: string;
  readonly contentId: `pa1_b3:${string}`;
  readonly byteLength: number;
  readonly mimeType: StyleAssetMime;
}

export interface StyledProjectProjectionV3 {
  readonly revision: 3;
  readonly styledProjectId: StyledProjectIdV3;
  readonly epochId: StyleAccumulatorEpochId;
  readonly selectedCssGraphId: `b3:${string}`;
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly selectedAssets: readonly StyleProjectAssetProjectionV1[];
  readonly accumulatorId: StyleCandidateAccumulatorId;
}

export interface FinalStyleCompileInputV2 {
  readonly revision: 2;
  readonly compileInputId: FinalStyleCompileInputId;
  readonly styledProjectId: StyledProjectIdV3;
  readonly accumulatorId: StyleCandidateAccumulatorId;
  readonly catalogAuthorityId: `b3:${string}`;
  readonly toolchainAuthorityId: `b3:${string}`;
  readonly nativeBindingAuthorityId: `b3:${string}`;
  readonly resolverPolicyId: `b3:${string}`;
  readonly optimizerPolicyId: `b3:${string}`;
  readonly safetyPolicyId: `b3:${string}`;
}

export interface FinalStyleEvidenceV2 {
  readonly revision: 2;
  readonly evidenceId: FinalStyleEvidenceId;
  readonly occurrenceRoot: `b3:${string}`;
  readonly importChainRoot: `b3:${string}`;
  readonly catalogEvidenceRoot: `b3:${string}`;
  readonly preservedMappingRoot: `b3:${string}`;
}

export interface FinalStyleArtifactV1 {
  readonly revision: 1;
  readonly artifactId: `b3:${string}`;
  readonly cssContentId: `b3:${string}`;
  readonly emittedAssetManifestId: `b3:${string}`;
  readonly urlRewritePolicyId: `b3:${string}`;
  readonly css: FinalStyleCssV1;
  readonly emittedAssets: FinalStyleEmittedAssetManifestV1;
}

export interface FinalStyleCssV1 {
  readonly revision: 1;
  readonly cssContentId: `b3:${string}`;
  readonly bytes: Uint8Array;
}
/**
 * A project asset a stylesheet `url()` reaches, by reference: its bytes are the project asset's,
 * which accepted history holds once, in that asset's `asset` object.
 */
export type FinalStyleEmittedAssetV1 = StyleProjectAssetProjectionV1;
export interface FinalStyleEmittedAssetManifestV1 {
  readonly revision: 1;
  readonly manifestId: `b3:${string}`;
  readonly assets: readonly FinalStyleEmittedAssetV1[];
}

export interface FinalStyleSafetyCertificateV1 {
  readonly revision: 1;
  readonly certificateId: `b3:${string}`;
  readonly compileInputId: FinalStyleCompileInputId;
  readonly artifactId: `b3:${string}`;
  readonly safetyPolicyId: `b3:${string}`;
  readonly inputTrustClasses: readonly ("open-workspace" | "pinned-package" | "catalog-owned")[];
  /**
   * The compiler's warnings for this output (KST_PREBUILT_CATALOG_CSS_STALE, KST_CATALOG_THEME_MISSING), in compile order; absent when
   * there are none. Stored here so a restart reports them without building a compiler.
   */
  readonly warnings?: readonly FinalStyleWarningV1[];
}

/** A compile warning as the gate reports it. `params` holds JSON values only. */
export interface FinalStyleWarningV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: Readonly<{
    readonly id: string;
    readonly params: Readonly<Record<string, unknown>>;
  }>;
}

export interface AcceptedStyleStateV1 {
  readonly revision: 1;
  readonly acceptedStyleStateId: AcceptedStyleStateId;
  readonly normalizedProjectRevisionId: `npr2_b3:${string}`;
  readonly epochId: StyleAccumulatorEpochId;
  readonly accumulatorId: StyleCandidateAccumulatorId;
  readonly styledProjectId: StyledProjectIdV3;
  readonly evidenceId: FinalStyleEvidenceId;
  readonly compileInputId: FinalStyleCompileInputId;
  readonly artifactId: `b3:${string}`;
  readonly emittedAssetManifestId: `b3:${string}`;
  readonly safetyCertificateId: `b3:${string}`;
}

export interface AcceptedStyleCheckpointV1 {
  readonly revision: 1;
  readonly checkpointId: AcceptedStyleCheckpointId;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedStyleState: AcceptedStyleStateV1;
  readonly accumulator: StyleCandidateAccumulatorV1;
  readonly compileInput: FinalStyleCompileInputV2;
  readonly artifact: FinalStyleArtifactV1;
  readonly safetyCertificate: FinalStyleSafetyCertificateV1;
}

const E = new TextEncoder();
const D = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX_ASSET_PATH_BYTES = 512;
const MAX_CSS_CODEC_BYTES = STYLE_GRAPH_LIMITS.outputBytes + 1_024;
const MAX_EMITTED_ASSET_ROW_CODEC_BYTES = 1_024;
const MAX_EMITTED_ASSET_MANIFEST_CODEC_BYTES =
  STYLE_GRAPH_LIMITS.assetCount * MAX_EMITTED_ASSET_ROW_CODEC_BYTES + 4_096;
const MAX = MAX_CSS_CODEC_BYTES + MAX_EMITTED_ASSET_MANIFEST_CODEC_BYTES + 16_384;
const MIME = ["image/png", "image/jpeg", "font/woff", "font/woff2"] as const;
const TRUST = ["open-workspace", "pinned-package", "catalog-owned"] as const;
export type RetainedFinalStyleObjectKindV1 =
  | "accepted-state"
  | "epoch"
  | "accumulator"
  | "styled-project"
  | "evidence"
  | "compile-input"
  | "artifact"
  | "safety-certificate";
export interface FinalStyleCanonicalConstructionV1 {
  readonly kind: RetainedFinalStyleObjectKindV1;
  readonly id: string;
  readonly encodedByteLength: number;
}
export type FinalStyleCanonicalConstructionObserverV1 = (
  construction: FinalStyleCanonicalConstructionV1,
) => void;
const privateBytes = new WeakMap<object, Uint8Array>();
/**
 * CSS carriers, emitted assets and asset manifests this module built, one set per kind: each id was
 * hashed from the value's private bytes, which never change, so encoding or nesting the value
 * derives no id again. A value of one kind is never taken as another.
 */
const derivedCssValues = new WeakSet<object>();
const derivedAssets = new WeakSet<object>();
const derivedManifests = new WeakSet<object>();
const canonicalObjectBytes = new WeakMap<
  object,
  Readonly<{
    kind: RetainedFinalStyleObjectKindV1;
    bytes: Uint8Array;
  }>
>();
const accumulatorCandidateSets = new WeakMap<StyleCandidateAccumulatorV1, ReadonlySet<string>>();
let canonicalConstructionObserver: FinalStyleCanonicalConstructionObserverV1 | undefined;

/** Narrow conformance observation around actual canonical object construction. */
export async function observeFinalStyleCanonicalConstructionsV1<T>(
  observer: FinalStyleCanonicalConstructionObserverV1,
  operation: () => Promise<T>,
): Promise<T> {
  if (canonicalConstructionObserver !== undefined) {
    throw new TypeError("nested final style canonical construction observation");
  }
  canonicalConstructionObserver = observer;
  try {
    return await operation();
  } finally {
    canonicalConstructionObserver = undefined;
  }
}
function byteCarrier<T extends object>(
  fields: T,
  bytes: Uint8Array,
): T & { readonly bytes: Uint8Array } {
  const owned = new Uint8Array(bytes);
  const out = {
    ...fields,
    get bytes() {
      return new Uint8Array(privateBytes.get(out)!);
    },
  };
  privateBytes.set(out, owned);
  return Object.freeze(out);
}

function uvarint(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError("uvarint requires a nonnegative safe integer");
  const out: number[] = [];
  let remaining = value;
  do {
    let byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    out.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(out);
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.length, 0);
  if (size > MAX) throw new RangeError("style canonical bytes exceed 32 MB");
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function canonicalText(value: unknown, label: string, nonempty = true): string {
  if (typeof value !== "string" || (nonempty && value.length === 0) || !wellFormedText(value))
    throw new TypeError(`${label} must be canonical UTF-8 text`);
  return value;
}
/** Whether `value` has no lone surrogate, so it round-trips through UTF-8 unchanged. */
function wellFormedText(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    if (unit > 0xdbff) return false;
    const next = value.charCodeAt(i + 1);
    if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    i += 1;
  }
  return true;
}
// Short framed text (ids, keys, paths) is validated once per string; every caller copies it into a joined encoding.
const FRAMED = new Map<string, Uint8Array>();
function lp(value: string): Uint8Array {
  const known = FRAMED.get(value);
  if (known !== undefined) return known;
  const bytes = E.encode(canonicalText(value, "text", false));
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
function exact(
  value: unknown,
  label: string,
  required: readonly string[],
): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new TypeError(`${label} must be a plain record`);
  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) => typeof key !== "string" || !required.includes(key)) ||
    required.some((key) => !Object.hasOwn(value, key))
  )
    throw new TypeError(`${label} has missing or unexpected fields`);
  return value as Record<string, unknown>;
}
function withoutIdentity(
  value: unknown,
  label: string,
  identity: string,
  members: readonly string[],
): Record<string, unknown> {
  const row = exact(value, label, ["revision", identity, ...members]);
  const copy = { ...row };
  delete copy[identity];
  return copy;
}
function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype)
    throw new TypeError(`${label} must be an array`);
  for (let i = 0; i < value.length; i += 1)
    if (!Object.hasOwn(value, i)) throw new TypeError(`${label} must be dense`);
  return value;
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
function compare(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}
function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX)
      throw new TypeError("invalid style canonical bytes");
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
        if (!same(uvarint(value), this.bytes.subarray(start, this.#offset)))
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
      return canonicalText(D.decode(this.bytesValue(label)), label, false);
    } catch {
      throw new TypeError(`${label} is invalid UTF-8`);
    }
  }
  done(): void {
    if (this.#offset !== this.bytes.length)
      throw new TypeError("style canonical bytes have trailing data");
  }
}

function retainCanonicalObjectBytes<T extends object>(
  kind: RetainedFinalStyleObjectKindV1,
  identity: string,
  value: T,
  bytes: Uint8Array,
): T {
  canonicalObjectBytes.set(value, Object.freeze({ kind, bytes: new Uint8Array(bytes) }));
  canonicalConstructionObserver?.(
    Object.freeze({
      kind,
      id: identity,
      encodedByteLength: bytes.byteLength,
    }),
  );
  return value;
}

/**
 * Returns a defensive copy only for a value constructed or decoded by this codec.
 * A structurally similar caller object receives no retained-byte authority.
 */
export function retainedFinalStyleCanonicalBytesV1(
  value: object,
  expectedKind: RetainedFinalStyleObjectKindV1,
): Uint8Array | undefined {
  const retained = canonicalObjectBytes.get(value);
  return retained === undefined || retained.kind !== expectedKind
    ? undefined
    : new Uint8Array(retained.bytes);
}

/** True only for an immutable value carrying this exact codec family's private authority. */
export function isRetainedFinalStyleCanonicalValueV1(
  value: object,
  expectedKind: RetainedFinalStyleObjectKindV1,
): boolean {
  return canonicalObjectBytes.get(value)?.kind === expectedKind;
}

/**
 * Answers membership without rebuilding the accepted accumulator's candidate set.
 * Undefined means the value does not carry this codec's private authority.
 */
export function retainedStyleCandidateAccumulatorHasV1(
  value: StyleCandidateAccumulatorV1,
  candidate: string,
): boolean | undefined {
  return accumulatorCandidateSets.get(value)?.has(candidate);
}

function retainedEncoding(
  kind: RetainedFinalStyleObjectKindV1,
  value: object,
): Uint8Array | undefined {
  return retainedFinalStyleCanonicalBytesV1(value, kind);
}

function wrap<V extends object>(
  kind: RetainedFinalStyleObjectKindV1,
  prefix: string,
  payload: Uint8Array,
  build: (identity: string) => V,
): V {
  const identity = hashCanonicalId(prefix, payload);
  return retainCanonicalObjectBytes(kind, identity, build(identity), encoded(identity, payload));
}
function encoded<I extends string>(identity: I, payload: Uint8Array): Uint8Array {
  return join([lp(identity), lpBytes(payload)]);
}
function unwrap(bytes: Uint8Array): { identity: string; payload: Uint8Array } {
  const r = new Reader(bytes);
  const identity = r.text("identity");
  const payload = r.bytesValue("payload");
  r.done();
  return { identity, payload };
}

function epochPayload(input: Omit<StyleAccumulatorEpochV1, "epochId">): Uint8Array {
  const keys = [
    "revision",
    "selectedCssGraphId",
    "candidateDiscovery",
    "sourceSelectionId",
    "projectAssetGraphId",
    "catalogAuthorityId",
    "scannerAuthorityId",
    "harvesterAuthorityId",
    "canonicalPrinterId",
    "tailwindAuthorityId",
    "lightningAuthorityId",
    "nativeBindingAuthorityId",
    "resolverPolicyId",
    "optimizerPolicyId",
    "safetyPolicyId",
    "limitsId",
    "accumulatorAlgorithm",
  ] as const;
  const row = exact(input, "style epoch", keys);
  if (
    row.revision !== 1 ||
    (row.candidateDiscovery !== "nf" && row.candidateDiscovery !== "tailwind-scanner") ||
    row.accumulatorAlgorithm !== "style-candidate-accumulator/1"
  )
    throw new TypeError("invalid style epoch literal");
  return join([
    lp("style-accumulator-epoch-v1"),
    uvarint(1),
    ...keys
      .slice(1, -1)
      .map((key) =>
        lp(
          key === "candidateDiscovery" ? (row[key] as string) : id("b3:", row[key], `epoch.${key}`),
        ),
      ),
    lp("style-candidate-accumulator/1"),
  ]);
}
export function styleAccumulatorEpochV1(
  input: Omit<StyleAccumulatorEpochV1, "epochId">,
): StyleAccumulatorEpochV1 {
  const payload = epochPayload(input);
  return wrap("epoch", "sae1_b3:", payload, (epochId) =>
    Object.freeze({ ...input, epochId: epochId as StyleAccumulatorEpochId }),
  );
}
export function encodeStyleAccumulatorEpochV1(value: StyleAccumulatorEpochV1): Uint8Array {
  const retained = retainedEncoding("epoch", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(value, "style epoch", "epochId", [
    "selectedCssGraphId",
    "candidateDiscovery",
    "sourceSelectionId",
    "projectAssetGraphId",
    "catalogAuthorityId",
    "scannerAuthorityId",
    "harvesterAuthorityId",
    "canonicalPrinterId",
    "tailwindAuthorityId",
    "lightningAuthorityId",
    "nativeBindingAuthorityId",
    "resolverPolicyId",
    "optimizerPolicyId",
    "safetyPolicyId",
    "limitsId",
    "accumulatorAlgorithm",
  ]) as unknown as Omit<StyleAccumulatorEpochV1, "epochId">;
  const canonical = styleAccumulatorEpochV1(input);
  if (canonical.epochId !== value.epochId) throw new TypeError("style epoch id mismatch");
  return encoded(canonical.epochId, epochPayload(input));
}
export function decodeStyleAccumulatorEpochV1(bytes: Uint8Array): StyleAccumulatorEpochV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-accumulator-epoch-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid style epoch domain");
  const values = Array.from({ length: 15 }, (_, i) => r.text(`member.${i}`));
  const accumulatorAlgorithm = r.text("algorithm");
  r.done();
  const result = styleAccumulatorEpochV1({
    revision: 1,
    selectedCssGraphId: values[0] as `b3:${string}`,
    candidateDiscovery: values[1] as CandidateDiscoveryMode,
    sourceSelectionId: values[2] as `b3:${string}`,
    projectAssetGraphId: values[3] as `b3:${string}`,
    catalogAuthorityId: values[4] as `b3:${string}`,
    scannerAuthorityId: values[5] as `b3:${string}`,
    harvesterAuthorityId: values[6] as `b3:${string}`,
    canonicalPrinterId: values[7] as `b3:${string}`,
    tailwindAuthorityId: values[8] as `b3:${string}`,
    lightningAuthorityId: values[9] as `b3:${string}`,
    nativeBindingAuthorityId: values[10] as `b3:${string}`,
    resolverPolicyId: values[11] as `b3:${string}`,
    optimizerPolicyId: values[12] as `b3:${string}`,
    safetyPolicyId: values[13] as `b3:${string}`,
    limitsId: values[14] as `b3:${string}`,
    accumulatorAlgorithm: accumulatorAlgorithm as "style-candidate-accumulator/1",
  });
  if (result.epochId !== identity || !same(encodeStyleAccumulatorEpochV1(result), bytes))
    throw new TypeError("style epoch id or bytes mismatch");
  return result;
}

function accumulatorPayload(input: Omit<StyleCandidateAccumulatorV1, "accumulatorId">): Uint8Array {
  const row = exact(input, "style accumulator", ["revision", "epochId", "candidates"]);
  if (row.revision !== 1) throw new TypeError("style accumulator revision must be 1");
  const candidates = array(row.candidates, "candidates").map((value) =>
    canonicalText(value, "candidate"),
  );
  const sorted = [...candidates].sort(compare);
  if (
    candidates.some((value, i) => value !== sorted[i]) ||
    new Set(candidates).size !== candidates.length
  )
    throw new TypeError("style candidates must be sorted and unique");
  return join([
    lp("style-candidate-accumulator-v1"),
    uvarint(1),
    lp(id("sae1_b3:", row.epochId, "epochId")),
    uvarint(candidates.length),
    ...candidates.map(lp),
  ]);
}
export function styleCandidateAccumulatorV1(
  input: Omit<StyleCandidateAccumulatorV1, "accumulatorId">,
): StyleCandidateAccumulatorV1 {
  const payload = accumulatorPayload(input);
  const accumulator = wrap("accumulator", "sca1_b3:", payload, (accumulatorId) =>
    Object.freeze({
      ...input,
      candidates: Object.freeze([...input.candidates]),
      accumulatorId: accumulatorId as StyleCandidateAccumulatorId,
    }),
  );
  accumulatorCandidateSets.set(accumulator, new Set(accumulator.candidates));
  return accumulator;
}
export function encodeStyleCandidateAccumulatorV1(value: StyleCandidateAccumulatorV1): Uint8Array {
  const retained = retainedEncoding("accumulator", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(value, "style accumulator", "accumulatorId", [
    "epochId",
    "candidates",
  ]) as unknown as Omit<StyleCandidateAccumulatorV1, "accumulatorId">;
  const canonical = styleCandidateAccumulatorV1(input);
  if (canonical.accumulatorId !== value.accumulatorId)
    throw new TypeError("style accumulator id mismatch");
  return encoded(canonical.accumulatorId, accumulatorPayload(input));
}
export function decodeStyleCandidateAccumulatorV1(bytes: Uint8Array): StyleCandidateAccumulatorV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-candidate-accumulator-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid accumulator domain");
  const epochId = r.text("epochId");
  const candidates = Array.from({ length: r.uint("candidateCount") }, (_, i) =>
    r.text(`candidate.${i}`),
  );
  r.done();
  const result = styleCandidateAccumulatorV1({
    revision: 1,
    epochId: epochId as StyleAccumulatorEpochId,
    candidates,
  });
  if (result.accumulatorId !== identity || !same(encodeStyleCandidateAccumulatorV1(result), bytes))
    throw new TypeError("style accumulator id or bytes mismatch");
  return result;
}

function asset(value: unknown): StyleProjectAssetProjectionV1 {
  const row = exact(value, "style asset", ["path", "contentId", "byteLength", "mimeType"]);
  if (!MIME.includes(row.mimeType as never)) throw new TypeError("invalid style asset MIME");
  const path = canonicalText(row.path, "asset.path");
  if (!isPortableLogicalPath(path) || E.encode(path).length > MAX_ASSET_PATH_BYTES)
    throw new TypeError("style asset path must be canonical and bounded");
  const mimeType = row.mimeType as StyleAssetMime;
  // A suffix names its type in any letter case, as the project asset roster reads it.
  const suffix = path.toLowerCase();
  const expected = suffix.endsWith(".png")
    ? "image/png"
    : /\.jpe?g$/.test(suffix)
      ? "image/jpeg"
      : suffix.endsWith(".woff2")
        ? "font/woff2"
        : suffix.endsWith(".woff")
          ? "font/woff"
          : null;
  if (expected === null || expected !== mimeType)
    throw new TypeError("style asset path suffix and MIME must agree");
  return Object.freeze({
    path,
    contentId: id("pa1_b3:", row.contentId, "asset.contentId"),
    byteLength: (() => {
      const value = uint(row.byteLength, "asset.byteLength");
      if (value === 0) throw new TypeError("style asset byte length must be positive");
      return value;
    })(),
    mimeType,
  });
}
function encodeAsset(value: StyleProjectAssetProjectionV1): Uint8Array {
  const row = asset(value);
  return join([lp(row.path), lp(row.contentId), uvarint(row.byteLength), lp(row.mimeType)]);
}
function projectionPayload(input: Omit<StyledProjectProjectionV3, "styledProjectId">): Uint8Array {
  const row = exact(input, "styled project", [
    "revision",
    "epochId",
    "selectedCssGraphId",
    "candidateDiscovery",
    "selectedAssets",
    "accumulatorId",
  ]);
  if (
    row.revision !== 3 ||
    (row.candidateDiscovery !== "nf" && row.candidateDiscovery !== "tailwind-scanner")
  )
    throw new TypeError("invalid styled project literal");
  const assets = array(row.selectedAssets, "selectedAssets").map(asset);
  const sorted = [...assets].sort((a, b) => compare(a.path, b.path));
  if (
    assets.some((value, i) => value.path !== sorted[i]!.path) ||
    new Set(assets.map((value) => value.path)).size !== assets.length
  )
    throw new TypeError("style assets must be sorted and unique");
  return join([
    lp("styled-project-v3"),
    uvarint(3),
    lp(id("sae1_b3:", row.epochId, "epochId")),
    lp(id("b3:", row.selectedCssGraphId, "selectedCssGraphId")),
    lp(row.candidateDiscovery),
    uvarint(assets.length),
    ...assets.map((item) => lpBytes(encodeAsset(item))),
    lp(id("sca1_b3:", row.accumulatorId, "accumulatorId")),
  ]);
}
export function styledProjectProjectionV3(
  input: Omit<StyledProjectProjectionV3, "styledProjectId">,
): StyledProjectProjectionV3 {
  const payload = projectionPayload(input);
  return wrap("styled-project", "sp3_b3:", payload, (styledProjectId) =>
    Object.freeze({
      ...input,
      selectedAssets: Object.freeze(input.selectedAssets.map(asset)),
      styledProjectId: styledProjectId as StyledProjectIdV3,
    }),
  );
}
export function encodeStyledProjectProjectionV3(value: StyledProjectProjectionV3): Uint8Array {
  const retained = retainedEncoding("styled-project", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(value, "styled project", "styledProjectId", [
    "epochId",
    "selectedCssGraphId",
    "candidateDiscovery",
    "selectedAssets",
    "accumulatorId",
  ]) as unknown as Omit<StyledProjectProjectionV3, "styledProjectId">;
  const canonical = styledProjectProjectionV3(input);
  if (canonical.styledProjectId !== value.styledProjectId)
    throw new TypeError("styled project id mismatch");
  return encoded(canonical.styledProjectId, projectionPayload(input));
}
export function decodeStyledProjectProjectionV3(bytes: Uint8Array): StyledProjectProjectionV3 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "styled-project-v3" || r.uint("revision") !== 3)
    throw new TypeError("invalid styled project domain");
  const epochId = r.text("epochId");
  const selectedCssGraphId = r.text("selectedCssGraphId");
  const candidateDiscovery = r.text("candidateDiscovery");
  const selectedAssets = Array.from({ length: r.uint("assets") }, (_, i) => {
    const a = new Reader(r.bytesValue(`asset.${i}`));
    const value = asset({
      path: a.text("path"),
      contentId: a.text("contentId"),
      byteLength: a.uint("byteLength"),
      mimeType: a.text("mimeType"),
    });
    a.done();
    return value;
  });
  const accumulatorId = r.text("accumulatorId");
  r.done();
  const result = styledProjectProjectionV3({
    revision: 3,
    epochId: epochId as StyleAccumulatorEpochId,
    selectedCssGraphId: selectedCssGraphId as `b3:${string}`,
    candidateDiscovery: candidateDiscovery as CandidateDiscoveryMode,
    selectedAssets,
    accumulatorId: accumulatorId as StyleCandidateAccumulatorId,
  });
  if (result.styledProjectId !== identity || !same(encodeStyledProjectProjectionV3(result), bytes))
    throw new TypeError("styled project id or bytes mismatch");
  return result;
}

function fixedPayload(
  domain: string,
  revision: number,
  keys: readonly string[],
  prefixes: Readonly<Record<string, string>>,
  input: unknown,
): Uint8Array {
  const row = exact(input, domain, ["revision", ...keys]);
  if (row.revision !== revision) throw new TypeError(`${domain} revision mismatch`);
  return join([
    lp(domain),
    uvarint(revision),
    ...keys.map((key) =>
      lp(
        prefixes[key] === undefined
          ? canonicalText(row[key], key)
          : id(prefixes[key]!, row[key], key),
      ),
    ),
  ]);
}

const COMPILE_KEYS = [
  "styledProjectId",
  "accumulatorId",
  "catalogAuthorityId",
  "toolchainAuthorityId",
  "nativeBindingAuthorityId",
  "resolverPolicyId",
  "optimizerPolicyId",
  "safetyPolicyId",
] as const;
const COMPILE_PREFIX = {
  styledProjectId: "sp3_b3:",
  accumulatorId: "sca1_b3:",
  catalogAuthorityId: "b3:",
  toolchainAuthorityId: "b3:",
  nativeBindingAuthorityId: "b3:",
  resolverPolicyId: "b3:",
  optimizerPolicyId: "b3:",
  safetyPolicyId: "b3:",
};
export function finalStyleCompileInputV2(
  input: Omit<FinalStyleCompileInputV2, "compileInputId">,
): FinalStyleCompileInputV2 {
  const payload = fixedPayload("style-compile-input-v2", 2, COMPILE_KEYS, COMPILE_PREFIX, input);
  return wrap("compile-input", "sci2_b3:", payload, (compileInputId) =>
    Object.freeze({ ...input, compileInputId: compileInputId as FinalStyleCompileInputId }),
  );
}
export function encodeFinalStyleCompileInputV2(value: FinalStyleCompileInputV2): Uint8Array {
  const retained = retainedEncoding("compile-input", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(
    value,
    "style compile input",
    "compileInputId",
    COMPILE_KEYS,
  ) as unknown as Omit<FinalStyleCompileInputV2, "compileInputId">;
  const canonical = finalStyleCompileInputV2(input);
  if (canonical.compileInputId !== value.compileInputId)
    throw new TypeError("style compile input id mismatch");
  return encoded(
    canonical.compileInputId,
    fixedPayload("style-compile-input-v2", 2, COMPILE_KEYS, COMPILE_PREFIX, input),
  );
}
export function decodeFinalStyleCompileInputV2(bytes: Uint8Array): FinalStyleCompileInputV2 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-compile-input-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid compile input domain");
  const values = COMPILE_KEYS.map((key) => r.text(key));
  r.done();
  const result = finalStyleCompileInputV2({
    revision: 2,
    ...Object.fromEntries(COMPILE_KEYS.map((key, i) => [key, values[i]])),
  } as unknown as Omit<FinalStyleCompileInputV2, "compileInputId">);
  if (result.compileInputId !== identity || !same(encodeFinalStyleCompileInputV2(result), bytes))
    throw new TypeError("compile input id or bytes mismatch");
  return result;
}

const EVIDENCE_KEYS = [
  "occurrenceRoot",
  "importChainRoot",
  "catalogEvidenceRoot",
  "preservedMappingRoot",
] as const;
const B3_PREFIXES = Object.fromEntries(EVIDENCE_KEYS.map((key) => [key, "b3:"])) as Record<
  (typeof EVIDENCE_KEYS)[number],
  string
>;
export function finalStyleEvidenceV2(
  input: Omit<FinalStyleEvidenceV2, "evidenceId">,
): FinalStyleEvidenceV2 {
  const payload = fixedPayload("style-evidence-v2", 2, EVIDENCE_KEYS, B3_PREFIXES, input);
  return wrap("evidence", "se2_b3:", payload, (evidenceId) =>
    Object.freeze({ ...input, evidenceId: evidenceId as FinalStyleEvidenceId }),
  );
}
export function encodeFinalStyleEvidenceV2(value: FinalStyleEvidenceV2): Uint8Array {
  const retained = retainedEncoding("evidence", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(
    value,
    "style evidence",
    "evidenceId",
    EVIDENCE_KEYS,
  ) as unknown as Omit<FinalStyleEvidenceV2, "evidenceId">;
  const canonical = finalStyleEvidenceV2(input);
  if (canonical.evidenceId !== value.evidenceId) throw new TypeError("style evidence id mismatch");
  return encoded(
    canonical.evidenceId,
    fixedPayload("style-evidence-v2", 2, EVIDENCE_KEYS, B3_PREFIXES, input),
  );
}
export function decodeFinalStyleEvidenceV2(bytes: Uint8Array): FinalStyleEvidenceV2 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-evidence-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid style evidence domain");
  const values = EVIDENCE_KEYS.map((key) => r.text(key));
  r.done();
  const result = finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: values[0] as `b3:${string}`,
    importChainRoot: values[1] as `b3:${string}`,
    catalogEvidenceRoot: values[2] as `b3:${string}`,
    preservedMappingRoot: values[3] as `b3:${string}`,
  });
  if (result.evidenceId !== identity || !same(encodeFinalStyleEvidenceV2(result), bytes))
    throw new TypeError("style evidence id or bytes mismatch");
  return result;
}

function cssPayload(bytes: Uint8Array): Uint8Array {
  const owned = new Uint8Array(bytes);
  if (owned.length > STYLE_GRAPH_LIMITS.outputBytes)
    throw new RangeError("final CSS exceeds selected output limit");
  D.decode(owned);
  return join([lp("style-css-v1"), uvarint(1), lpBytes(owned)]);
}
export function finalStyleCssV1(input: {
  readonly revision: 1;
  readonly bytes: Uint8Array;
}): FinalStyleCssV1 {
  if (input.revision !== 1 || !(input.bytes instanceof Uint8Array))
    throw new TypeError("invalid final CSS");
  if (input.bytes.length > STYLE_GRAPH_LIMITS.outputBytes)
    throw new RangeError("final CSS exceeds selected output limit");
  const bytes = new Uint8Array(input.bytes);
  const cssContentId = hashCanonicalId("b3:", cssPayload(bytes)) as `b3:${string}`;
  const carrier = byteCarrier({ revision: 1 as const, cssContentId }, bytes);
  derivedCssValues.add(carrier);
  return carrier;
}
/** `value` itself when this module built it, else the canonical CSS its fields derive. */
function derivedCss(value: FinalStyleCssV1): FinalStyleCssV1 {
  return derivedCssValues.has(value) ? value : decodeFinalStyleCssV1(encodeFinalStyleCssV1(value));
}
export function encodeFinalStyleCssV1(value: FinalStyleCssV1): Uint8Array {
  let canonical = value;
  if (!derivedCssValues.has(value)) {
    const row = exact(value, "final CSS", ["revision", "cssContentId", "bytes"]);
    canonical = finalStyleCssV1({ revision: row.revision as 1, bytes: row.bytes as Uint8Array });
    if (canonical.cssContentId !== value.cssContentId)
      throw new TypeError("CSS content id mismatch");
  }
  const result = encoded(canonical.cssContentId, cssPayload(privateBytes.get(canonical)!));
  if (result.length > MAX_CSS_CODEC_BYTES) throw new RangeError("final CSS codec exceeds bound");
  return result;
}
export function decodeFinalStyleCssV1(bytes: Uint8Array): FinalStyleCssV1 {
  if (bytes.length > MAX_CSS_CODEC_BYTES) throw new RangeError("final CSS codec exceeds bound");
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-css-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid CSS domain");
  const result = finalStyleCssV1({ revision: 1, bytes: r.bytesValue("bytes") });
  r.done();
  if (result.cssContentId !== identity || !same(encodeFinalStyleCssV1(result), bytes))
    throw new TypeError("CSS id or bytes mismatch");
  return result;
}
function emittedAsset(value: unknown): FinalStyleEmittedAssetV1 {
  if (typeof value === "object" && value !== null && derivedAssets.has(value))
    return value as FinalStyleEmittedAssetV1;
  const carrier = asset(value);
  derivedAssets.add(carrier);
  return carrier;
}
function emittedAssetRow(a: FinalStyleEmittedAssetV1): Uint8Array {
  return join([lp(a.path), lp(a.contentId), uvarint(a.byteLength), lp(a.mimeType)]);
}
function manifestPayload(assets: readonly FinalStyleEmittedAssetV1[]): Uint8Array {
  const payload = join([
    lp("style-emitted-asset-manifest-v2"),
    uvarint(2),
    uvarint(assets.length),
    ...assets.map((a) => lpBytes(emittedAssetRow(a))),
  ]);
  if (payload.length > MAX_EMITTED_ASSET_MANIFEST_CODEC_BYTES)
    throw new RangeError("emitted asset manifest codec exceeds bound");
  return payload;
}
export function finalStyleEmittedAssetManifestV1(input: {
  readonly revision: 1;
  readonly assets: readonly FinalStyleEmittedAssetV1[];
}): FinalStyleEmittedAssetManifestV1 {
  if (input.revision !== 1) throw new TypeError("invalid emitted asset manifest revision");
  const assets = input.assets.map(emittedAsset).sort((a, b) => compare(a.path, b.path));
  if (
    assets.length > STYLE_GRAPH_LIMITS.assetCount ||
    assets.reduce((sum, a) => sum + a.byteLength, 0) > STYLE_GRAPH_LIMITS.assetBytes
  )
    throw new RangeError("emitted asset manifest exceeds selected limits");
  for (let i = 1; i < assets.length; i += 1)
    if (assets[i - 1]!.path === assets[i]!.path)
      throw new TypeError("duplicate emitted asset path");
  const frozen = Object.freeze(assets);
  const manifest = Object.freeze({
    revision: 1 as const,
    manifestId: hashCanonicalId("b3:", manifestPayload(frozen)) as `b3:${string}`,
    assets: frozen,
  });
  derivedManifests.add(manifest);
  return manifest;
}
/** `value` itself when this module built it, else the canonical manifest its fields derive. */
function derivedManifest(
  value: FinalStyleEmittedAssetManifestV1,
): FinalStyleEmittedAssetManifestV1 {
  return derivedManifests.has(value)
    ? value
    : decodeFinalStyleEmittedAssetManifestV1(encodeFinalStyleEmittedAssetManifestV1(value));
}
export function encodeFinalStyleEmittedAssetManifestV1(
  value: FinalStyleEmittedAssetManifestV1,
): Uint8Array {
  let canonical = value;
  if (!derivedManifests.has(value)) {
    const row = exact(value, "emitted asset manifest", ["revision", "manifestId", "assets"]);
    const assets = array(row.assets, "assets").map(emittedAsset);
    canonical = finalStyleEmittedAssetManifestV1({ revision: row.revision as 1, assets });
    if (canonical.manifestId !== value.manifestId)
      throw new TypeError("emitted asset manifest id mismatch");
  }
  const result = encoded(canonical.manifestId, manifestPayload(canonical.assets));
  if (result.length > MAX_EMITTED_ASSET_MANIFEST_CODEC_BYTES)
    throw new RangeError("emitted asset manifest codec exceeds bound");
  return result;
}
export function decodeFinalStyleEmittedAssetManifestV1(
  bytes: Uint8Array,
): FinalStyleEmittedAssetManifestV1 {
  if (bytes.length > MAX_EMITTED_ASSET_MANIFEST_CODEC_BYTES)
    throw new RangeError("emitted asset manifest codec exceeds bound");
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-emitted-asset-manifest-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid emitted asset manifest domain");
  const count = r.uint("assets");
  if (count > STYLE_GRAPH_LIMITS.assetCount)
    throw new RangeError("emitted asset count exceeds selected limit");
  const assets = Array.from({ length: count }, (_, i) => {
    const rowBytes = r.bytesValue(`asset.${i}`);
    if (rowBytes.length > MAX_EMITTED_ASSET_ROW_CODEC_BYTES)
      throw new RangeError("emitted asset row codec exceeds bound");
    const a = new Reader(rowBytes);
    const value = emittedAsset({
      path: a.text("path"),
      contentId: a.text("contentId"),
      byteLength: a.uint("byteLength"),
      mimeType: a.text("mimeType"),
    });
    a.done();
    return value;
  });
  r.done();
  const result = finalStyleEmittedAssetManifestV1({ revision: 1, assets });
  if (
    result.manifestId !== identity ||
    !same(encodeFinalStyleEmittedAssetManifestV1(result), bytes)
  )
    throw new TypeError("emitted asset manifest id or bytes mismatch");
  return result;
}
function artifactPayload(input: Omit<FinalStyleArtifactV1, "artifactId">): Uint8Array {
  const row = exact(input, "style artifact", [
    "revision",
    "cssContentId",
    "emittedAssetManifestId",
    "urlRewritePolicyId",
    "css",
    "emittedAssets",
  ]);
  if (row.revision !== 1) throw new TypeError("style artifact revision mismatch");
  const css = derivedCss(row.css as FinalStyleCssV1);
  const emittedAssets = derivedManifest(row.emittedAssets as FinalStyleEmittedAssetManifestV1);
  if (
    row.cssContentId !== css.cssContentId ||
    row.emittedAssetManifestId !== emittedAssets.manifestId
  )
    throw new TypeError("style artifact content cross-reference mismatch");
  return join([
    lp("style-artifact-v1"),
    uvarint(1),
    lp(css.cssContentId),
    lp(emittedAssets.manifestId),
    lp(id("b3:", row.urlRewritePolicyId, "urlRewritePolicyId")),
    lpBytes(encodeFinalStyleCssV1(css)),
    lpBytes(encodeFinalStyleEmittedAssetManifestV1(emittedAssets)),
  ]);
}
export function finalStyleArtifactV1(
  input: Omit<FinalStyleArtifactV1, "artifactId">,
): FinalStyleArtifactV1 {
  const payload = artifactPayload(input);
  const css = derivedCss(input.css);
  const emittedAssets = derivedManifest(input.emittedAssets);
  const artifact = Object.freeze({
    revision: 1 as const,
    artifactId: hashCanonicalId("b3:", payload) as `b3:${string}`,
    cssContentId: css.cssContentId,
    emittedAssetManifestId: emittedAssets.manifestId,
    urlRewritePolicyId: id("b3:", input.urlRewritePolicyId, "urlRewritePolicyId"),
    css,
    emittedAssets,
  });
  return retainCanonicalObjectBytes(
    "artifact",
    artifact.artifactId,
    artifact,
    encoded(artifact.artifactId, payload),
  );
}
export function encodeFinalStyleArtifactV1(value: FinalStyleArtifactV1): Uint8Array {
  const retained = retainedEncoding("artifact", value);
  if (retained !== undefined) return retained;
  const row = exact(value, "style artifact", [
    "revision",
    "artifactId",
    "cssContentId",
    "emittedAssetManifestId",
    "urlRewritePolicyId",
    "css",
    "emittedAssets",
  ]);
  const input = {
    revision: row.revision as 1,
    cssContentId: row.cssContentId as `b3:${string}`,
    emittedAssetManifestId: row.emittedAssetManifestId as `b3:${string}`,
    urlRewritePolicyId: row.urlRewritePolicyId as `b3:${string}`,
    css: row.css as FinalStyleCssV1,
    emittedAssets: row.emittedAssets as FinalStyleEmittedAssetManifestV1,
  };
  const canonical = finalStyleArtifactV1(input);
  if (canonical.artifactId !== value.artifactId) throw new TypeError("style artifact id mismatch");
  return encoded(canonical.artifactId, artifactPayload(input));
}
export function decodeFinalStyleArtifactV1(bytes: Uint8Array): FinalStyleArtifactV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-artifact-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid style artifact domain");
  const cssContentId = r.text("cssContentId"),
    emittedAssetManifestId = r.text("emittedAssetManifestId"),
    urlRewritePolicyId = r.text("urlRewritePolicyId");
  const css = decodeFinalStyleCssV1(r.bytesValue("css"));
  const emittedAssets = decodeFinalStyleEmittedAssetManifestV1(r.bytesValue("emittedAssets"));
  r.done();
  const result = finalStyleArtifactV1({
    revision: 1,
    cssContentId: cssContentId as `b3:${string}`,
    emittedAssetManifestId: emittedAssetManifestId as `b3:${string}`,
    urlRewritePolicyId: urlRewritePolicyId as `b3:${string}`,
    css,
    emittedAssets,
  });
  if (result.artifactId !== identity || !same(encodeFinalStyleArtifactV1(result), bytes))
    throw new TypeError("style artifact id or bytes mismatch");
  return result;
}

/** Canonical JSON text of a warning list; refuses rows outside the warning shape. */
function canonicalWarningsText(value: unknown): string {
  if (value === undefined) return "[]";
  const rows = array(value, "warnings").map((item) => {
    const row = exact(item, "style warning", ["code", "fault", "message", "repair"]);
    if (row.fault !== "user" && row.fault !== "system")
      throw new TypeError("style warning fault is invalid");
    const repair = exact(row.repair, "style warning repair", ["id", "params"]);
    exact(repair.params, "style warning params", Object.keys(repair.params as object));
    return {
      code: canonicalText(row.code, "warning code"),
      fault: row.fault,
      message: canonicalText(row.message, "warning message", false),
      repair: { id: canonicalText(repair.id, "warning repair id"), params: repair.params },
    };
  });
  return canonicalJsonText(rows);
}
function deepFrozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) deepFrozen(entry);
    Object.freeze(value);
  }
  return value;
}
function safetyPayload(input: Omit<FinalStyleSafetyCertificateV1, "certificateId">): Uint8Array {
  const { warnings, ...plain } = input;
  const row = exact(plain, "style safety certificate", [
    "revision",
    "compileInputId",
    "artifactId",
    "safetyPolicyId",
    "inputTrustClasses",
  ]);
  if (row.revision !== 1) throw new TypeError("style safety revision must be 1");
  const classes = array(row.inputTrustClasses, "inputTrustClasses").map((item) =>
    canonicalText(item, "trust class"),
  );
  const selected = TRUST.filter((item) => classes.includes(item));
  if (
    classes.length === 0 ||
    classes.length !== selected.length ||
    classes.some((item, i) => item !== selected[i])
  )
    throw new TypeError("trust classes must be a canonical nonempty subset");
  return join([
    lp("style-safety-certificate-v2"),
    uvarint(1),
    lp(id("sci2_b3:", row.compileInputId, "compileInputId")),
    lp(id("b3:", row.artifactId, "artifactId")),
    lp(id("b3:", row.safetyPolicyId, "safetyPolicyId")),
    uvarint(classes.length),
    ...classes.map(lp),
    lp(canonicalWarningsText(warnings)),
  ]);
}
export function finalStyleSafetyCertificateV1(
  input: Omit<FinalStyleSafetyCertificateV1, "certificateId">,
): FinalStyleSafetyCertificateV1 {
  const payload = safetyPayload(input);
  const { warnings, ...plain } = input;
  const stored =
    warnings === undefined || warnings.length === 0
      ? undefined
      : deepFrozen(JSON.parse(canonicalWarningsText(warnings)) as FinalStyleWarningV1[]);
  return wrap("safety-certificate", "b3:", payload, (certificateId) =>
    Object.freeze({
      ...plain,
      inputTrustClasses: Object.freeze([...input.inputTrustClasses]),
      ...(stored === undefined ? {} : { warnings: stored }),
      certificateId: certificateId as `b3:${string}`,
    }),
  );
}
export function encodeFinalStyleSafetyCertificateV1(
  value: FinalStyleSafetyCertificateV1,
): Uint8Array {
  const retained = retainedEncoding("safety-certificate", value);
  if (retained !== undefined) return retained;
  const { warnings, ...plain } = value;
  const input = {
    ...(withoutIdentity(plain, "style safety certificate", "certificateId", [
      "compileInputId",
      "artifactId",
      "safetyPolicyId",
      "inputTrustClasses",
    ]) as unknown as Omit<FinalStyleSafetyCertificateV1, "certificateId">),
    ...(warnings === undefined ? {} : { warnings }),
  };
  const canonical = finalStyleSafetyCertificateV1(input);
  if (canonical.certificateId !== value.certificateId)
    throw new TypeError("style safety certificate id mismatch");
  return encoded(canonical.certificateId, safetyPayload(input));
}
export function decodeFinalStyleSafetyCertificateV1(
  bytes: Uint8Array,
): FinalStyleSafetyCertificateV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "style-safety-certificate-v2" || r.uint("revision") !== 1)
    throw new TypeError("invalid style safety domain");
  const compileInputId = r.text("compileInputId");
  const artifactId = r.text("artifactId");
  const safetyPolicyId = r.text("safetyPolicyId");
  const inputTrustClasses = Array.from({ length: r.uint("trustClasses") }, (_, i) =>
    r.text(`trustClass.${i}`),
  ) as FinalStyleSafetyCertificateV1["inputTrustClasses"];
  const warnings = JSON.parse(r.text("warnings")) as FinalStyleWarningV1[];
  r.done();
  const result = finalStyleSafetyCertificateV1({
    revision: 1,
    compileInputId: compileInputId as FinalStyleCompileInputId,
    artifactId: artifactId as `b3:${string}`,
    safetyPolicyId: safetyPolicyId as `b3:${string}`,
    inputTrustClasses,
    warnings,
  });
  if (
    result.certificateId !== identity ||
    !same(encodeFinalStyleSafetyCertificateV1(result), bytes)
  )
    throw new TypeError("style safety id or bytes mismatch");
  return result;
}

const STATE_KEYS = [
  "normalizedProjectRevisionId",
  "epochId",
  "accumulatorId",
  "styledProjectId",
  "evidenceId",
  "compileInputId",
  "artifactId",
  "emittedAssetManifestId",
  "safetyCertificateId",
] as const;
const STATE_PREFIXES = {
  normalizedProjectRevisionId: "npr2_b3:",
  epochId: "sae1_b3:",
  accumulatorId: "sca1_b3:",
  styledProjectId: "sp3_b3:",
  evidenceId: "se2_b3:",
  compileInputId: "sci2_b3:",
  artifactId: "b3:",
  emittedAssetManifestId: "b3:",
  safetyCertificateId: "b3:",
};
export function acceptedStyleStateV1(
  input: Omit<AcceptedStyleStateV1, "acceptedStyleStateId">,
): AcceptedStyleStateV1 {
  const payload = fixedPayload("accepted-style-state-v1", 1, STATE_KEYS, STATE_PREFIXES, input);
  return wrap("accepted-state", "ass1_b3:", payload, (acceptedStyleStateId) =>
    Object.freeze({ ...input, acceptedStyleStateId: acceptedStyleStateId as AcceptedStyleStateId }),
  );
}
export function encodeAcceptedStyleStateV1(value: AcceptedStyleStateV1): Uint8Array {
  const retained = retainedEncoding("accepted-state", value);
  if (retained !== undefined) return retained;
  const input = withoutIdentity(
    value,
    "accepted style state",
    "acceptedStyleStateId",
    STATE_KEYS,
  ) as unknown as Omit<AcceptedStyleStateV1, "acceptedStyleStateId">;
  const canonical = acceptedStyleStateV1(input);
  if (canonical.acceptedStyleStateId !== value.acceptedStyleStateId)
    throw new TypeError("accepted style state id mismatch");
  return encoded(
    canonical.acceptedStyleStateId,
    fixedPayload("accepted-style-state-v1", 1, STATE_KEYS, STATE_PREFIXES, input),
  );
}
export function decodeAcceptedStyleStateV1(bytes: Uint8Array): AcceptedStyleStateV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "accepted-style-state-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid accepted style state domain");
  const values = STATE_KEYS.map((key) => r.text(key));
  r.done();
  const result = acceptedStyleStateV1({
    revision: 1,
    ...Object.fromEntries(STATE_KEYS.map((key, i) => [key, values[i]])),
  } as unknown as Omit<AcceptedStyleStateV1, "acceptedStyleStateId">);
  if (result.acceptedStyleStateId !== identity || !same(encodeAcceptedStyleStateV1(result), bytes))
    throw new TypeError("accepted style state id or bytes mismatch");
  return result;
}

function checkpointPayload(value: Omit<AcceptedStyleCheckpointV1, "checkpointId">): Uint8Array {
  return join([
    lp("accepted-style-checkpoint-v1"),
    uvarint(1),
    lp(id("apr2_b3:", value.acceptedRevisionId, "acceptedRevisionId")),
    lpBytes(encodeAcceptedStyleStateV1(value.acceptedStyleState)),
    lpBytes(encodeStyleCandidateAccumulatorV1(value.accumulator)),
    lpBytes(encodeFinalStyleCompileInputV2(value.compileInput)),
    lpBytes(encodeFinalStyleArtifactV1(value.artifact)),
    lpBytes(encodeFinalStyleSafetyCertificateV1(value.safetyCertificate)),
  ]);
}
export function acceptedStyleCheckpointV1(
  input: Omit<AcceptedStyleCheckpointV1, "checkpointId">,
): AcceptedStyleCheckpointV1 {
  const draft = { ...input, checkpointId: "asc1_b3:" } as AcceptedStyleCheckpointV1;
  const state = validateAcceptedStyleCheckpointV1(draft, false);
  const checkpointId = hashCanonicalId(
    "asc1_b3:",
    checkpointPayload(state),
  ) as AcceptedStyleCheckpointId;
  return Object.freeze({ ...state, checkpointId });
}
export function validateAcceptedStyleCheckpointV1(
  value: AcceptedStyleCheckpointV1,
  requireId = true,
): AcceptedStyleCheckpointV1 {
  const row = exact(value, "style checkpoint", [
    "revision",
    "checkpointId",
    "acceptedRevisionId",
    "acceptedStyleState",
    "accumulator",
    "compileInput",
    "artifact",
    "safetyCertificate",
  ]);
  if (row.revision !== 1) throw new TypeError("style checkpoint revision must be 1");
  const state = decodeAcceptedStyleStateV1(
    encodeAcceptedStyleStateV1(row.acceptedStyleState as AcceptedStyleStateV1),
  );
  const accumulator = decodeStyleCandidateAccumulatorV1(
    encodeStyleCandidateAccumulatorV1(row.accumulator as StyleCandidateAccumulatorV1),
  );
  const compileInput = decodeFinalStyleCompileInputV2(
    encodeFinalStyleCompileInputV2(row.compileInput as FinalStyleCompileInputV2),
  );
  const artifact = decodeFinalStyleArtifactV1(
    encodeFinalStyleArtifactV1(row.artifact as FinalStyleArtifactV1),
  );
  const safety = decodeFinalStyleSafetyCertificateV1(
    encodeFinalStyleSafetyCertificateV1(row.safetyCertificate as FinalStyleSafetyCertificateV1),
  );
  if (
    state.accumulatorId !== accumulator.accumulatorId ||
    state.epochId !== accumulator.epochId ||
    state.compileInputId !== compileInput.compileInputId ||
    state.styledProjectId !== compileInput.styledProjectId ||
    state.accumulatorId !== compileInput.accumulatorId ||
    state.artifactId !== artifact.artifactId ||
    state.emittedAssetManifestId !== artifact.emittedAssetManifestId ||
    state.safetyCertificateId !== safety.certificateId ||
    safety.compileInputId !== compileInput.compileInputId ||
    safety.artifactId !== artifact.artifactId ||
    safety.safetyPolicyId !== compileInput.safetyPolicyId
  )
    throw new TypeError("style checkpoint cross-reference mismatch");
  const provisional = Object.freeze({
    revision: 1 as const,
    checkpointId: row.checkpointId as AcceptedStyleCheckpointId,
    acceptedRevisionId: id("apr2_b3:", row.acceptedRevisionId, "acceptedRevisionId"),
    acceptedStyleState: state,
    accumulator,
    compileInput,
    artifact,
    safetyCertificate: safety,
  });
  const checkpointId = hashCanonicalId(
    "asc1_b3:",
    checkpointPayload(provisional),
  ) as AcceptedStyleCheckpointId;
  if (requireId && row.checkpointId !== checkpointId)
    throw new TypeError("style checkpoint id mismatch");
  return Object.freeze({ ...provisional, checkpointId });
}
export function encodeAcceptedStyleCheckpointV1(value: AcceptedStyleCheckpointV1): Uint8Array {
  const canonical = validateAcceptedStyleCheckpointV1(value);
  return encoded(canonical.checkpointId, checkpointPayload(canonical));
}
export function decodeAcceptedStyleCheckpointV1(bytes: Uint8Array): AcceptedStyleCheckpointV1 {
  const { identity, payload } = unwrap(bytes);
  const r = new Reader(payload);
  if (r.text("domain") !== "accepted-style-checkpoint-v1" || r.uint("revision") !== 1)
    throw new TypeError("invalid style checkpoint domain");
  const result = acceptedStyleCheckpointV1({
    revision: 1,
    acceptedRevisionId: r.text("acceptedRevisionId") as `apr2_b3:${string}`,
    acceptedStyleState: decodeAcceptedStyleStateV1(r.bytesValue("acceptedStyleState")),
    accumulator: decodeStyleCandidateAccumulatorV1(r.bytesValue("accumulator")),
    compileInput: decodeFinalStyleCompileInputV2(r.bytesValue("compileInput")),
    artifact: decodeFinalStyleArtifactV1(r.bytesValue("artifact")),
    safetyCertificate: decodeFinalStyleSafetyCertificateV1(r.bytesValue("safetyCertificate")),
  });
  r.done();
  if (result.checkpointId !== identity || !same(encodeAcceptedStyleCheckpointV1(result), bytes))
    throw new TypeError("style checkpoint id or bytes mismatch");
  return result;
}
