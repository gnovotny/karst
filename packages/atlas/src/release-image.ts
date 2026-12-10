import { hashCanonicalId, isCanonicalId, canonicalBytewiseCompare, uvarint } from "@karst/crypto";

declare const releaseImageIdBrand: unique symbol;
export type ReleaseImageId = string & { readonly [releaseImageIdBrand]: true };

export const RELEASE_IMAGE_DOMAIN = "release-image-v2";

const ENC = new TextEncoder();
const ID_RE = (value: unknown): value is string => isCanonicalId("b3:", value);

export interface ReleaseImageEntryDigest {
  readonly key: string;
  readonly digest: string;
}

export interface ReleaseImageAbi {
  readonly emitter: string;
  readonly loader: string;
  readonly layout: string;
}

export interface ReleaseImageManifest {
  readonly tenantId: string;
  readonly v: string;
  readonly carrierPath: string;
  readonly carrierModuleId: string;
  readonly abi: ReleaseImageAbi;
  readonly entries: readonly ReleaseImageEntryDigest[];
}

/** Coded refusal for a ReleaseImageManifest that is not a well-typed encode input. */
export class ReleaseImageError extends Error {
  readonly code = "KST_SERVED_IMAGE_IDENTITY_MISMATCH" as const;
  readonly fault = "system" as const;
  constructor(
    message: string,
    readonly params: Record<string, string>,
  ) {
    super(`KST_SERVED_IMAGE_IDENTITY_MISMATCH: ${message}`);
    this.name = "ReleaseImageError";
  }
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function hasUnpairedSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
      continue;
    }
    if (cu >= 0xdc00 && cu <= 0xdfff) return true;
  }
  return false;
}

/**
 * Entry keys persist across images and few digests change, so their framed bytes are reused.
 * Every caller copies an `lp` result into a concatenated encoding; none may return or mutate it.
 */
const FRAMED = new Map<string, Uint8Array>();

function lp(s: string): Uint8Array {
  const known = FRAMED.get(s);
  if (known !== undefined) return known;
  // TextEncoder maps an unpaired surrogate and U+FFFD to the same bytes.
  if (hasUnpairedSurrogate(s)) {
    throw new ReleaseImageError("release image manifest field contains an unpaired surrogate", {
      reason: "manifest-shape",
    });
  }
  const b = ENC.encode(s);
  const framed = concat([uvarint(b.length), b]);
  if (s.length <= 256) {
    if (FRAMED.size >= 16_384) FRAMED.clear();
    FRAMED.set(s, framed);
  }
  return framed;
}

/**
 * Canonical bytes of one served release image. Domain-separated,
 * length-prefixed, entries sorted bytewise by key, own id excluded — the same framing as
 * the accepted-history transition codecs, never JSON (doc 64).
 */
export function encodeReleaseImageManifest(m: ReleaseImageManifest): Uint8Array {
  const keys = new Set<string>();
  for (const e of m.entries) {
    if (keys.has(e.key)) throw new RangeError(`duplicate release image entry key: ${e.key}`);
    keys.add(e.key);
    if (!ID_RE(e.digest)) throw new RangeError(`entry digest is not a b3 id: ${e.key}`);
  }
  const entries = [...m.entries].sort((a, b) => canonicalBytewiseCompare(a.key, b.key));
  return concat([
    lp(RELEASE_IMAGE_DOMAIN),
    lp(m.tenantId),
    lp(m.v),
    lp(m.carrierPath),
    lp(m.carrierModuleId),
    lp(m.abi.emitter),
    lp(m.abi.loader),
    lp(m.abi.layout),
    uvarint(entries.length),
    ...entries.flatMap((e) => [lp(e.key), lp(e.digest)]),
  ]);
}

/**
 * Ids of deeply frozen manifests. A frozen manifest cannot change, so the process that produced it
 * hashes it once however many binders check it against their image id.
 */
const frozenManifestIds = new WeakMap<ReleaseImageManifest, ReleaseImageId>();

function isDeeplyFrozenManifest(m: ReleaseImageManifest): boolean {
  return (
    Object.isFrozen(m) &&
    Object.isFrozen(m.abi) &&
    Object.isFrozen(m.entries) &&
    m.entries.every((entry) => Object.isFrozen(entry))
  );
}

export async function releaseImageIdOf(m: ReleaseImageManifest): Promise<ReleaseImageId> {
  const known = frozenManifestIds.get(m);
  if (known !== undefined) return known;
  const id = asReleaseImageId(hashCanonicalId("b3:", encodeReleaseImageManifest(m)));
  if (isDeeplyFrozenManifest(m)) frozenManifestIds.set(m, id);
  return id;
}

export function isReleaseImageId(x: unknown): x is ReleaseImageId {
  return ID_RE(x);
}

export function asReleaseImageId(x: string): ReleaseImageId {
  if (!ID_RE(x)) throw new RangeError(`not a ReleaseImageId: ${String(x)}`);
  return x as ReleaseImageId;
}
