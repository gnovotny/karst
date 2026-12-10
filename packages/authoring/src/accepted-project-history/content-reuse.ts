/**
 * Exact-content reuse across successive commits. Library and ecosystem artifacts are identical
 * from edit to edit; these caches let history skip re-hashing and re-encoding them. Every reuse
 * compares the caller's bytes with a private copy of bytes this history verified or encoded.
 */

import {
  formatCanonicalId,
  hashCanonical,
  hashCanonicalId,
  type CanonicalDigest,
} from "@karst/crypto";
import {
  contentIdBoundTo,
  nfRecordIdBoundTo,
  nfRecordIdOf,
  nfUnitIdBoundTo,
  nfUnitIdOf,
} from "@karst/atlas";

/** Native comparison for large payloads. */
function largeBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength &&
    Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
      Buffer.from(right.buffer, right.byteOffset, right.byteLength),
    )
  );
}

/**
 * Ids used in the current generation or the one before it. Membership caches what storage holds:
 * a reader that misses asks storage, so a dropped id costs one read and never answers that the
 * object is absent. History starts a generation at each durable commit, so these are the ids the
 * latest two commits wrote or looked up, however large the project. A generation that reaches
 * `limit` ids starts the next one early, so reads without commits hold at most `2 × limit`.
 */
export class GenerationIds {
  #current = new Set<string>();
  #previous = new Set<string>();
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Whether `id` is remembered; a remembered id joins the current generation. */
  has(id: string): boolean {
    if (this.#current.has(id)) return true;
    if (!this.#previous.has(id)) return false;
    this.add(id);
    return true;
  }

  add(id: string): void {
    this.#current.add(id);
    if (this.#current.size >= this.#limit) this.advance();
  }

  /** Forget `id`: storage no longer counts as holding it. */
  delete(id: string): void {
    this.#current.delete(id);
    this.#previous.delete(id);
  }

  /** Start a generation: ids not used since the previous call are forgotten. */
  advance(): void {
    this.#previous = this.#current;
    this.#current = new Set();
  }
}

/** The `limit` most recently used entries; reading or writing an entry makes it the most recent. */
export class RecentEntries<V> {
  readonly #entries = new Map<string, V>();
  /**
   * Walks `#entries` once, oldest first. A deleted key leaves a hole until the map is rebuilt, and
   * a new iterator starts again at the first hole; this one resumes after the key it last
   * returned. It never finishes: it is advanced only while a key it has not returned remains. It
   * is created when the bound is first exceeded: V8 keeps every table a map outgrows or compacts
   * alive until an iterator over the map advances, so an idle iterator would pin one table per
   * rebuild.
   */
  #oldest: MapIterator<string> | undefined;
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get(key: string): V | undefined {
    const value = this.#entries.get(key);
    if (value === undefined) return undefined;
    this.#entries.delete(key);
    this.#entries.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    this.#entries.delete(key);
    this.#entries.set(key, value);
    if (this.#entries.size > this.#limit)
      this.#entries.delete((this.#oldest ??= this.#entries.keys()).next().value!);
  }

  clear(): void {
    this.#entries.clear();
    this.#oldest = undefined;
  }
}

/** Content ids verified by hashing, for the artifacts of the most recent commit. */
export class VerifiedArtifactIds {
  #verified = new Map<string, Uint8Array>();
  /** Arrays `retainedBytes` returned, which `verify` keeps instead of copying. */
  readonly #retainable = new WeakSet<Uint8Array>();
  /** Arrays this object copied; every other kept array is an issuer's bound array. */
  readonly #copies = new WeakSet<Uint8Array>();

  #copy(bytes: Uint8Array): Uint8Array {
    const copy = Uint8Array.from(bytes);
    this.#copies.add(copy);
    return copy;
  }

  /**
   * The array history keeps for the artifact `id`, which no code writes. `boundToId` says this
   * process's issuer bound `id` to exactly `bytes`. A bound array is never written while reachable
   * (the contract of `bindContentIdToBytes` and the NF id functions), so history keeps that
   * array by reference and holds no second copy of bytes its producer retains. A bound array kept under `id` by the
   * previous `verify` is returned instead: a content id names one byte sequence, so it equals
   * `bytes`, and an unchanged artifact keeps one array, and the records and rows keyed by it,
   * across commits even when its producer encodes it again. Any other array is copied, unless its
   * bytes equal the array kept under `id`, which is returned.
   */
  retainedBytes(id: string, bytes: Uint8Array, boundToId = false): Uint8Array {
    const prior = this.#verified.get(id);
    if (
      prior !== undefined &&
      (boundToId ? !this.#copies.has(prior) : largeBytesEqual(prior, bytes))
    )
      return prior;
    const retained = boundToId ? bytes : this.#copy(bytes);
    this.#retainable.add(retained);
    return retained;
  }

  /**
   * Verify each artifact's bytes against its id, hashing only bytes that differ from the array
   * verified under the same id by the previous call. The retained set becomes this call's. An array
   * that `retainedBytes` returned is kept as it is; any other array is replaced by the previous
   * array when equal to it, else copied.
   */
  verify(
    artifacts: readonly { readonly id: string; readonly bytes: Uint8Array }[],
    hashMatches: (artifact: { readonly id: string; readonly bytes: Uint8Array }) => boolean,
  ): boolean {
    const verified = new Map<string, Uint8Array>();
    for (const artifact of artifacts) {
      const bytes = artifact.bytes;
      const prior = this.#verified.get(artifact.id);
      const known = prior !== undefined && (prior === bytes || largeBytesEqual(prior, bytes));
      if (!known && !hashMatches(artifact)) return false;
      verified.set(
        artifact.id,
        this.#retainable.has(bytes) ? bytes : known ? prior : this.#copy(bytes),
      );
    }
    this.#verified = verified;
    return true;
  }

  /**
   * Retain artifacts whose ids the caller just computed from their bytes, as `verify` would. They
   * are copies, so the next commit replaces each with its issuer's bound array.
   */
  remember(artifacts: readonly { readonly id: string; readonly bytes: Uint8Array }[]): void {
    this.#verified = new Map(
      artifacts.map((artifact) => [artifact.id, this.#copy(artifact.bytes)]),
    );
  }
}

/** Objects at least this large are reused by exact content. */
export const LARGE_OBJECT_BYTES = 64 * 1024;

/** Recently encoded large objects by kind, roots and length, each with its retained payload. */
export class LargeObjectReuse<T> {
  readonly #entries = new Map<string, Readonly<{ bytes: Uint8Array; value: T }>>();
  readonly #limit: number;

  constructor(limit = 32) {
    this.#limit = limit;
  }

  #key(input: {
    readonly kind: string;
    readonly roots: readonly string[];
    readonly bytes: Uint8Array;
  }) {
    return input.bytes.byteLength < LARGE_OBJECT_BYTES
      ? undefined
      : `${input.kind}\0${input.roots.join("\0")}\0${input.bytes.byteLength}`;
  }

  /** The value encoded for an equal large payload, or undefined. */
  get(input: {
    readonly kind: string;
    readonly roots: readonly string[];
    readonly bytes: Uint8Array;
  }): T | undefined {
    const key = this.#key(input);
    const entry = key === undefined ? undefined : this.#entries.get(key);
    return entry !== undefined && largeBytesEqual(entry.bytes, input.bytes)
      ? entry.value
      : undefined;
  }

  /**
   * `retained` holds the bytes of `input.bytes` and never changes: the payload `value` already
   * keeps, so an entry adds no copy of it.
   */
  remember(
    input: { readonly kind: string; readonly roots: readonly string[]; readonly bytes: Uint8Array },
    value: T,
    retained: Uint8Array,
  ): void {
    const key = this.#key(input);
    if (key === undefined) return;
    this.#entries.delete(key);
    this.#entries.set(key, Object.freeze({ bytes: retained, value }));
    if (this.#entries.size > this.#limit) this.#entries.delete(this.#entries.keys().next().value!);
  }
}

/**
 * How an artifact id names its bytes. `content` ids are the content hash under the id's own
 * prefix; NF units and records are `b3:` ids of their
 * bytes under an NF domain, so they are hashed under that domain.
 */
export type ArtifactIdScheme = "content" | "nf-unit" | "nf-record";

function prefixOf(id: string): string {
  return id.slice(0, id.lastIndexOf(":") + 1);
}

/** The id `bytes` have under `scheme`, for an id of the shape of `id`. */
export function artifactIdOfBytes(id: string, scheme: ArtifactIdScheme, bytes: Uint8Array): string {
  if (scheme === "nf-unit") return nfUnitIdOf(bytes);
  if (scheme === "nf-record") return nfRecordIdOf(bytes);
  return hashCanonicalId(prefixOf(id), bytes);
}

/**
 * `artifactIdOfBytes` for one byte array under several ids. A content id is the same digest under
 * any prefix, so the bytes are hashed once for every content prefix and once per NF scheme.
 */
export function artifactIdsOfBytes(
  bytes: Uint8Array,
): (id: string, scheme: ArtifactIdScheme) => string {
  let digest: CanonicalDigest | undefined;
  return (id, scheme) => {
    if (scheme !== "content") return artifactIdOfBytes(id, scheme, bytes);
    digest ??= hashCanonical(bytes);
    return formatCanonicalId(prefixOf(id), digest);
  };
}

/**
 * Whether this process's issuer hashed exactly this byte array to `id` under `scheme`: its
 * interpreted units and records, and the content-addressed delivery artifacts it encoded or
 * verified (`contentIdBoundTo`), arrive at commit as the arrays it hashed, so the id binds
 * without hashing them again. Any other array (a copy, or bytes decoded or received) is
 * not bound and must be hashed.
 */
export function artifactIdIssuedFor(
  id: string,
  scheme: ArtifactIdScheme,
  bytes: Uint8Array,
): boolean {
  if (scheme === "nf-unit") return nfUnitIdBoundTo(bytes) === id;
  if (scheme === "nf-record") return nfRecordIdBoundTo(bytes) === id;
  return contentIdBoundTo(bytes) === id;
}

/** One hash function per scheme and content prefix. */
function hashKeyOf(id: string, scheme: ArtifactIdScheme): string {
  return scheme === "content" ? prefixOf(id) : scheme;
}

/**
 * Pair each required artifact id with its retained object; `missing` lists, sorted, the ids with
 * none. Artifact objects carry only their bytes and each id names them (see
 * {@link ArtifactIdScheme}), so pairing hashes them, smallest first, once per NF scheme and
 * once for all content prefixes. One object serves every id its bytes match (equal bytes under two
 * ids are stored once). Loads trust stored history ids, so this hash is what detects a
 * damaged artifact: every object is hashed. `payloadOf` returns an object's bytes without a copy
 * when the caller can; the pairing only reads them.
 */
export function pairRetainedArtifacts<T extends { readonly bytes: Uint8Array }>(
  ids: ReadonlyMap<string, ArtifactIdScheme>,
  objects: readonly T[],
  payloadOf: (object: T) => Uint8Array = (object) => object.bytes,
): { readonly paired: Map<string, T>; readonly missing: readonly string[] } {
  const unresolved = new Map(ids);
  const paired = new Map<string, T>();
  // Each hash function with the number of unresolved ids it can still name, and one such id.
  const hashers = new Map<
    string,
    { readonly id: string; readonly scheme: ArtifactIdScheme; remaining: number }
  >();
  for (const [id, scheme] of unresolved) {
    const key = hashKeyOf(id, scheme);
    const hasher = hashers.get(key);
    if (hasher === undefined) hashers.set(key, { id, scheme, remaining: 1 });
    else hasher.remaining += 1;
  }
  const pending = objects
    .map((object) => ({ object, bytes: payloadOf(object) }))
    .sort((left, right) => left.bytes.byteLength - right.bytes.byteLength);
  for (let index = 0; index < pending.length && unresolved.size > 0; index += 1) {
    const { object, bytes } = pending[index]!;
    const idOf = artifactIdsOfBytes(bytes);
    for (const hasher of hashers.values()) {
      if (hasher.remaining === 0) continue;
      const computed = idOf(hasher.id, hasher.scheme);
      if (unresolved.get(computed) === hasher.scheme) {
        unresolved.delete(computed);
        paired.set(computed, object);
        hasher.remaining -= 1;
      }
    }
  }
  return { paired, missing: Object.freeze([...unresolved.keys()].sort()) };
}
