import type { NormKind } from "./kinds";
import type { NormNode } from "./node";
import { CANONICAL_DIGEST_BYTES, canonicalDigestInto, digestToIdAt } from "@karst/crypto";
import { isDigest, payloadScratch, writeIdPayloadHead } from "./payload";
import type { NormNodeFields } from "./generated/kinds.gen";
import { nodeOf } from "./schema/build";

/**
 * The one merkle walk behind every `b3:` content id.
 * @karst/nf-core owns the payload bytes AND the walk, and hashes with the
 * canonical BLAKE3 of `@karst/crypto` (WASM-free in the browser), so no
 * consumer has to reach through another package's compiler surface or
 * mirror this logic.
 */

/**
 * Exportedness is identity-bearing: a stable
 * synthetic atom folds into the merkle payload when `exported: true`. Hash
 * only — output atoms stay the grammar atoms.
 */
export const EXPORT_HASH_ATOM = "export";
export const DEFAULT_EXPORT_HASH_ATOM = "export-default";

/** Structural input — any pre-existing content ids are ignored and recomputed. */
export interface ContentAddressable {
  readonly kind: NormKind;
  readonly atoms: readonly string[];
  readonly children: readonly ContentAddressable[];
  readonly exported?: true;
  readonly defaultExport?: true;
}

/**
 * A stand-in for the canonical BLAKE3 identity over payload bytes → fixed-width digest.
 *
 * It must be a function of the payload alone: the walk hashes a repeated leaf payload once. The
 * payload is a view of a buffer the walk reuses, valid only during the call. The walk copies the
 * returned bytes before the next call, so an implementation may hand back a view its next call
 * overwrites.
 */
export type HashBytes = (payload: Uint8Array) => Uint8Array;

/** Returns its argument from `new`, so a subclass's private field lands on that object. */
class Stamp {
  constructor(target: object) {
    return target;
  }
}

/**
 * The mark on nodes built by {@link assignContentIds}; each is frozen, as is everything below
 * it. A private field, added before the node is frozen: like a `WeakSet` entry it cannot be
 * forged (only this class adds it, reflection does not reveal it, a Proxy does not carry it),
 * but it costs one property add instead of an ephemeron-table insertion per node and adds no
 * GC tracing work.
 */
class IssuedMark extends Stamp {
  // oxlint-disable-next-line eslint/no-unused-private-class-members -- read by the `#issued in node` brand check
  #issued = true;

  static mark<T extends object>(node: T): T {
    new IssuedMark(node);
    return node;
  }

  static has(node: object): boolean {
    return #issued in node;
  }
}

/** Marks and freezes a node object this module just built. */
function issued<K extends NormKind>(fields: NormNodeFields<K>): NormNode {
  return nodeOf(Object.freeze(IssuedMark.mark(fields)));
}

/**
 * True when `node` was built by {@link assignContentIds}. Its tree is deeply immutable, so a
 * check that passed on it once still holds. Its ids came from the caller's hash; this says
 * nothing about their correctness.
 */
export function isIssuedContentAddressedNode(node: unknown): boolean {
  return typeof node === "object" && node !== null && IssuedMark.has(node);
}

/** Frozen nodes found deeply immutable, and frozen nodes found not to be (yet). */
const immutableFrozenNodes = new WeakSet<object>();
const notImmutableFrozenNodes = new WeakSet<object>();

/**
 * True when `node` is deeply immutable: issued ({@link isIssuedContentAddressedNode}), or frozen
 * with frozen atoms and children arrays and deeply immutable children, such as
 * `Object.freeze({ ...issued, kind: "FuncDecl" })`, a frozen module that keeps issued statements,
 * or a proto tree frozen as it was built. A fact derived from its structure holds for the node's
 * lifetime, so a cache keyed by the node stays valid. Each frozen node is judged once; a "no" is
 * kept too, which can only miss a child frozen later.
 */
export function isImmutableNfNode(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  if (IssuedMark.has(node) || immutableFrozenNodes.has(node)) return true;
  if (!Object.isFrozen(node) || notImmutableFrozenNodes.has(node)) return false;
  const { atoms, children } = node as { readonly atoms?: unknown; readonly children?: unknown };
  let immutable =
    Array.isArray(atoms) &&
    Object.isFrozen(atoms) &&
    Array.isArray(children) &&
    Object.isFrozen(children);
  if (immutable) {
    for (const child of children as readonly unknown[]) {
      if (!isImmutableNfNode(child)) {
        immutable = false;
        break;
      }
    }
  }
  (immutable ? immutableFrozenNodes : notImmutableFrozenNodes).add(node);
  return immutable;
}

/**
 * The shared `Missing` node. Every absent fixed field
 * stores `Missing`, about a third of all nodes, and its payload has no atoms and no children, so
 * its digest depends only on the hash. {@link assignContentIds} hashes it once per call and
 * reuses this node, frozen and issued, whenever that call's id equals its id; a different hash
 * replaces it.
 */
let sharedMissing: NormNode | undefined;

/** The shared `Missing` node when `id` is its id (codec decode reuses it). */
export function sharedMissingNode(id: string): NormNode | undefined {
  return sharedMissing !== undefined && sharedMissing.id === id ? sharedMissing : undefined;
}

/** True for the shared `Missing` node, which is well formed and carries a canonical id. */
export function isSharedMissingNode(node: object): boolean {
  return sharedMissing !== undefined && sharedMissing === node;
}

const NO_STRINGS: readonly string[] = Object.freeze([]);
const NO_NODES: readonly NormNode[] = Object.freeze([]);
const EXPORT_ATOMS: readonly string[] = Object.freeze([EXPORT_HASH_ATOM]);
const DEFAULT_EXPORT_ATOMS: readonly string[] = Object.freeze([DEFAULT_EXPORT_HASH_ATOM]);
const BOTH_EXPORT_ATOMS: readonly string[] = Object.freeze([
  EXPORT_HASH_ATOM,
  DEFAULT_EXPORT_HASH_ATOM,
]);

/** A childless, unexported node's digest, id and frozen atoms, which its kind and atoms determine. */
interface LeafEntry {
  readonly digest: Uint8Array;
  readonly id: string;
  readonly atoms: readonly string[];
}

/** Leaves of one kind by atoms: `none` for no atoms, `byAtom` for exactly one. */
interface KindLeaves {
  none: LeafEntry | undefined;
  readonly byAtom: Map<string, LeafEntry>;
}

/**
 * Post-order merkle id assignment: child digests fold into the parent
 * payload; `exported` appends {@link EXPORT_HASH_ATOM} to the hashed atoms
 * and is preserved on the output node.
 *
 * `hash` defaults to the canonical BLAKE3 of `@karst/crypto`, which every production caller
 * uses; tests inject stand-ins.
 *
 * Per node the walk allocates only what it issues. Each payload is written into one scratch
 * buffer, and digests live on a byte stack: a node's children leave their digests as the top
 * `childCount` entries, consecutive in child order, so the parent's payload copies them in one
 * run, pops them and pushes its own. A digest is never recovered from the hex id (profiling put
 * that round trip at ~28% of the walk).
 *
 * A childless, unexported node with no atoms or one atom is hashed once per call per distinct
 * kind and atom: its payload, hence its digest and id, depends on nothing else. Every position
 * still gets its own node object; equal leaves share the frozen atoms array.
 */
export function assignContentIds(root: ContentAddressable, hash?: HashBytes): NormNode {
  const scratch = payloadScratch();
  let digests = new Uint8Array(64 * CANONICAL_DIGEST_BYTES);
  /** Byte offset of the free end of the digest stack. */
  let top = 0;
  const leaves = new Map<string, KindLeaves>();
  let missing: { readonly node: NormNode; readonly digest: Uint8Array } | undefined;

  /** Hashes the `length`-byte payload in `scratch` and pushes its digest. Returns its id. */
  const pushDigest = (length: number): string => {
    if (top + CANONICAL_DIGEST_BYTES > digests.length) {
      const grown = new Uint8Array(digests.length * 2);
      grown.set(digests.subarray(0, top));
      digests = grown;
    }
    if (hash === undefined) {
      canonicalDigestInto(scratch.bytes, digests, top, length);
    } else {
      const digest = hash(scratch.bytes.subarray(0, length));
      // Copied before the next hash: `hash` may return a buffer it reuses. Checked against
      // the intrinsic slots, as `idPayload` checks a child digest, so `set` writes exactly
      // the canonical width.
      if (!isDigest(digest))
        throw new RangeError(`hash must return ${CANONICAL_DIGEST_BYTES} bytes`);
      digests.set(digest, top);
    }
    const id = digestToIdAt(digests, top);
    top += CANONICAL_DIGEST_BYTES;
    return id;
  };

  const pushMissing = (): NormNode => {
    if (missing === undefined) {
      const id = pushDigest(
        writeIdPayloadHead(scratch, "Missing", NO_STRINGS, NO_STRINGS, 0, false),
      );
      top -= CANONICAL_DIGEST_BYTES;
      const digest = digests.slice(top, top + CANONICAL_DIGEST_BYTES);
      if (sharedMissing?.id !== id) {
        sharedMissing = issued({ kind: "Missing", atoms: NO_STRINGS, children: NO_NODES, id });
      }
      missing = { node: sharedMissing, digest };
    }
    pushCopy(missing.digest);
    return missing.node;
  };

  const pushCopy = (digest: Uint8Array): void => {
    if (top + CANONICAL_DIGEST_BYTES > digests.length) {
      const grown = new Uint8Array(digests.length * 2);
      grown.set(digests.subarray(0, top));
      digests = grown;
    }
    digests.set(digest, top);
    top += CANONICAL_DIGEST_BYTES;
  };

  /**
   * Hashes a node over the top `childCount` digests, replaces them with its own and returns the
   * issued node. The caller reads the node's `kind`, `atoms` and export flags once and passes
   * them, so the values hashed, issued and (for a leaf) used as the cache key are one read. The
   * atoms' elements are read once, by the payload write; the issued copy holds those values.
   */
  const issue = (
    kind: NormKind,
    nodeAtoms: readonly string[],
    exported: boolean,
    defaultExport: boolean,
    children: readonly NormNode[],
    childCount: number,
  ): NormNode => {
    let offset = writeIdPayloadHead(
      scratch,
      kind,
      nodeAtoms,
      exported
        ? defaultExport
          ? BOTH_EXPORT_ATOMS
          : EXPORT_ATOMS
        : defaultExport
          ? DEFAULT_EXPORT_ATOMS
          : NO_STRINGS,
      childCount,
      true,
    );
    const atoms = scratch.atomCopy.length === 0 ? NO_STRINGS : Object.freeze(scratch.atomCopy);
    const out = scratch.bytes;
    top -= childCount * CANONICAL_DIGEST_BYTES;
    for (let at = top, end = top + childCount * CANONICAL_DIGEST_BYTES; at < end; at++)
      out[offset++] = digests[at]!;
    const id = pushDigest(offset);
    // Unchecked: this only assigns ids; admission validates the issued tree.
    return issued(
      !exported && !defaultExport
        ? { kind, atoms, children, id }
        : exported && defaultExport
          ? { kind, atoms, children, id, exported: true as const, defaultExport: true as const }
          : exported
            ? { kind, atoms, children, id, exported: true as const }
            : { kind, atoms, children, id, defaultExport: true as const },
    );
  };

  /** A node with children: its fields read once, here. */
  const branch = (
    node: ContentAddressable,
    children: readonly NormNode[],
    childCount: number,
  ): NormNode =>
    issue(
      node.kind,
      node.atoms,
      node.exported === true,
      node.defaultExport === true,
      children,
      childCount,
    );

  const leaf = (node: ContentAddressable): NormNode => {
    const kind = node.kind;
    const atoms = node.atoms;
    const exported = node.exported === true;
    const defaultExport = node.defaultExport === true;
    if (
      typeof kind !== "string" ||
      !Array.isArray(atoms) ||
      atoms.length > 1 ||
      exported ||
      defaultExport
    ) {
      return issue(kind, atoms, exported, defaultExport, NO_NODES, 0);
    }
    let byKind = leaves.get(kind);
    let cached: LeafEntry | undefined;
    if (atoms.length === 0) {
      if (kind === "Missing") return pushMissing();
      cached = byKind?.none;
    } else {
      const atom: unknown = atoms[0];
      // A non-string atom is refused by the payload write.
      if (typeof atom !== "string") return issue(kind, atoms, false, false, NO_NODES, 0);
      cached = byKind?.byAtom.get(atom);
    }
    if (cached !== undefined) {
      pushCopy(cached.digest);
      return issued({ kind, atoms: cached.atoms, children: NO_NODES, id: cached.id });
    }
    const fresh = issue(kind, atoms, false, false, NO_NODES, 0);
    // Keyed by this read of `kind` (the one hashed) and by the atoms the payload write read, so
    // the entry maps the hashed values even if an element getter answers differently twice.
    const entry: LeafEntry = {
      digest: digests.slice(top - CANONICAL_DIGEST_BYTES, top),
      id: fresh.id,
      atoms: fresh.atoms,
    };
    if (byKind === undefined) leaves.set(kind, (byKind = { none: undefined, byAtom: new Map() }));
    if (fresh.atoms.length === 0) byKind.none = entry;
    else if (fresh.atoms.length === 1) byKind.byAtom.set(fresh.atoms[0]!, entry);
    return fresh;
  };

  const walk = (node: ContentAddressable): NormNode => {
    const children = node.children;
    const childCount = children.length;
    if (childCount === 0) return leaf(node);
    const childNodes: NormNode[] = new Array(childCount);
    for (let i = 0; i < childCount; i++) childNodes[i] = walk(children[i]!);
    return branch(node, Object.freeze(childNodes), childCount);
  };

  return walk(root);
}
