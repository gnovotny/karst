import { hashCanonicalId, isCanonicalId, asciiBytes, utf8Bytes, uvarint } from "@karst/crypto";

import { isPortableLogicalPath } from "./style-dependency.js";
import {
  isProjectAssetMimeV2,
  projectAssetMimeForPathV2,
  type ProjectAssetMimeV2,
} from "./project-asset-roster.js";

export type NormalizedProjectLeafIdV2 = `nprl3_b3:${string}`;
export type NormalizedProjectBranchIdV2 = `nprb2_b3:${string}`;
export type NormalizedProjectRootIdV2 = `nprr2_b3:${string}`;
export type NormalizedProjectRevisionIdV2 = `npr2_b3:${string}`;
export type DerivedProjectManifestIdV2 = `dm2_b3:${string}`;

export type DerivedResolutionKindV1 =
  | "project-module"
  | "installed-module"
  | "reserved-capability"
  /** A module Karst generates under file pages (`virtual:file-routes`). */
  | "generated-module";

export interface DerivedImportBindingV1 {
  readonly local: string;
  readonly imported: string;
  readonly specifier: string;
  readonly resolution: {
    readonly kind: DerivedResolutionKindV1;
    readonly targetId: string;
  };
}

export type NormalizedProjectLeafV2 =
  | {
      readonly kind: "module";
      readonly path: string;
      readonly nfId: `b3:${string}`;
      readonly imports: readonly DerivedImportBindingV1[];
      readonly exports: readonly string[];
    }
  | {
      readonly kind: "stylesheet";
      readonly path: string;
      readonly normalizedId: `b3:${string}`;
    }
  | {
      readonly kind: "asset";
      readonly path: string;
      readonly contentId: `pa1_b3:${string}`;
      readonly byteLength: number;
      readonly mimeType: ProjectAssetMimeV2;
    };

export interface NormalizedProjectTreeLeafV2 {
  readonly kind: "leaf";
  readonly id: NormalizedProjectLeafIdV2;
  readonly value: NormalizedProjectLeafV2;
}

export interface NormalizedProjectTreeChildV2 {
  readonly firstPath: string;
  readonly lastPath: string;
  readonly leafCount: number;
  readonly nodeId: NormalizedProjectLeafIdV2 | NormalizedProjectBranchIdV2;
}

export interface NormalizedProjectTreeBranchV2 {
  readonly kind: "branch";
  readonly id: NormalizedProjectBranchIdV2;
  readonly splitBit: number;
  readonly leafCount: number;
  readonly children: readonly NormalizedProjectTreeChildV2[];
}

export interface NormalizedProjectRevisionV2 {
  readonly revision: 2;
  readonly normalizedProjectRevisionId: NormalizedProjectRevisionIdV2;
  readonly normalizationRevision: string;
  readonly identityCodecRevision: "normalized-project-persistent/3";
  readonly leafCount: number;
  readonly root: NormalizedProjectRootIdV2 | null;
}

export interface DerivedProjectManifestV2 extends NormalizedProjectRevisionV2 {
  readonly manifestId: DerivedProjectManifestIdV2;
}

const E = new TextEncoder();
const D = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const MAX = 32_000_000;
const RESOLUTION = [
  "project-module",
  "installed-module",
  "reserved-capability",
  "generated-module",
] as const;

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((n, p) => n + p.byteLength, 0);
  if (size > MAX) throw new RangeError("normalized project canonical bytes exceed 32 MB");
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
function lpBytes(value: Uint8Array): Uint8Array {
  return join([uvarint(value.byteLength), value]);
}
function text(value: unknown, label: string, nonempty = true): string {
  if (
    typeof value !== "string" ||
    (nonempty && value.length === 0) ||
    (asciiBytes(value) === undefined && D.decode(E.encode(value)) !== value)
  ) {
    throw new TypeError(`${label} must be canonical${nonempty ? " nonempty" : ""} UTF-8 text`);
  }
  return value;
}
function lp(value: string): Uint8Array {
  return lpBytes(utf8Bytes(text(value, "text", false)));
}
function exact(value: unknown, label: string, keys: readonly string[]): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${label} must be a plain record`);
  }
  const actual = Reflect.ownKeys(value);
  if (
    actual.some((key) => typeof key !== "string" || !keys.includes(key)) ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError(`${label} has a missing or unexpected field`);
  }
  return value as Record<string, unknown>;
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
function path(value: unknown, label: string): string {
  const result = text(value, label);
  if (!isPortableLogicalPath(result))
    throw new TypeError(`${label} must be a canonical project path`);
  return result;
}
function requireLeafPath(
  kind: NormalizedProjectLeafV2["kind"],
  value: unknown,
  label: string,
): string {
  const result = path(value, label);
  if (kind === "module" && (!/\.tsx?$/.test(result) || result.endsWith(".d.ts")))
    throw new TypeError("module path must end in .ts or .tsx and must not be a declaration file");
  if (kind === "stylesheet" && (!result.endsWith(".css") || result.endsWith(".module.css")))
    throw new TypeError("stylesheet path must be non-module .css");
  return result;
}
function requireAssetPath(value: unknown, mimeType: ProjectAssetMimeV2, label: string): string {
  const result = path(value, label);
  if (projectAssetMimeForPathV2(result) !== mimeType)
    throw new TypeError("asset path suffix and MIME must agree");
  return result;
}
function compare(left: string, right: string): number {
  const a = E.encode(left);
  const b = E.encode(right);
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const n = Math.min(left.length, right.length);
  for (let i = 0; i < n; i += 1) if (left[i] !== right[i]) return left[i]! - right[i]!;
  return left.length - right.length;
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX)
      throw new TypeError("canonical bytes are invalid");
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
    const n = this.uint(`${label}.length`);
    const end = this.#offset + n;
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
    if (this.#offset !== this.bytes.length)
      throw new TypeError("canonical bytes have trailing data");
  }
}

function canonicalImport(value: unknown): DerivedImportBindingV1 {
  const row = exact(value, "import", ["local", "imported", "specifier", "resolution"]);
  const resolution = exact(row.resolution, "import.resolution", ["kind", "targetId"]);
  if (!RESOLUTION.includes(resolution.kind as never))
    throw new TypeError("invalid import resolution kind");
  return Object.freeze({
    local: text(row.local, "import.local"),
    imported: text(row.imported, "import.imported"),
    specifier: text(row.specifier, "import.specifier"),
    resolution: Object.freeze({
      kind: resolution.kind as DerivedResolutionKindV1,
      targetId: text(resolution.targetId, "import.targetId"),
    }),
  });
}
function encodeImport(row: DerivedImportBindingV1): Uint8Array {
  const value = canonicalImport(row);
  return join([
    lp(value.specifier),
    lp(value.imported),
    lp(value.local),
    uvarint(RESOLUTION.indexOf(value.resolution.kind)),
    lp(value.resolution.targetId),
  ]);
}

/** Byte order used by the final module-leaf encoder. */
export function compareDerivedImportBindingsV1(
  left: DerivedImportBindingV1,
  right: DerivedImportBindingV1,
): number {
  return compareBytes(encodeImport(left), encodeImport(right));
}
function decodeImport(bytes: Uint8Array): DerivedImportBindingV1 {
  const r = new Reader(bytes);
  const specifier = r.text("specifier");
  const imported = r.text("imported");
  const local = r.text("local");
  const kind = RESOLUTION[r.uint("kind")];
  if (kind === undefined) throw new TypeError("invalid import resolution kind");
  const value = canonicalImport({
    specifier,
    imported,
    local,
    resolution: { kind, targetId: r.text("targetId") },
  });
  r.done();
  if (!same(encodeImport(value), bytes)) throw new TypeError("noncanonical import");
  return value;
}
export function canonicalNormalizedProjectLeafV2(value: unknown): NormalizedProjectLeafV2 {
  if (typeof value !== "object" || value === null)
    throw new TypeError("normalized leaf must be a record");
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "module") {
    const row = exact(value, "module leaf", ["kind", "path", "nfId", "imports", "exports"]);
    const imports = array(row.imports, "imports").map(canonicalImport);
    const importBytes = imports.map(encodeImport);
    const sortedImportBytes = [...importBytes].sort(compareBytes);
    if (importBytes.some((item, i) => !same(item, sortedImportBytes[i]!)))
      throw new TypeError("module imports must be in canonical order");
    for (let i = 1; i < importBytes.length; i += 1)
      if (same(importBytes[i - 1]!, importBytes[i]!))
        throw new TypeError("duplicate module import");
    const exports = array(row.exports, "exports").map((item) => text(item, "export"));
    const sortedExports = [...exports].sort(compare);
    if (
      exports.some((item, i) => item !== sortedExports[i]) ||
      new Set(exports).size !== exports.length
    )
      throw new TypeError("exports must be sorted and unique");
    return Object.freeze({
      kind,
      path: requireLeafPath(kind, row.path, "module.path"),
      nfId: id("b3:", row.nfId, "module.nfId"),
      imports: Object.freeze(imports),
      exports: Object.freeze(exports),
    });
  }
  if (kind === "stylesheet") {
    const row = exact(value, "stylesheet leaf", ["kind", "path", "normalizedId"]);
    return Object.freeze({
      kind,
      path: requireLeafPath(kind, row.path, "stylesheet.path"),
      normalizedId: id("b3:", row.normalizedId, "stylesheet.normalizedId"),
    });
  }
  if (kind === "asset") {
    const row = exact(value, "asset leaf", ["kind", "path", "contentId", "byteLength", "mimeType"]);
    if (!isProjectAssetMimeV2(row.mimeType)) throw new TypeError("invalid project asset MIME");
    const mimeType = row.mimeType;
    return Object.freeze({
      kind,
      path: requireAssetPath(row.path, mimeType, "asset.path"),
      contentId: id("pa1_b3:", row.contentId, "asset.contentId"),
      byteLength: (() => {
        const value = uint(row.byteLength, "asset.byteLength");
        if (value === 0) throw new TypeError("asset byte length must be positive");
        return value;
      })(),
      mimeType,
    });
  }
  throw new TypeError("invalid normalized leaf kind");
}

function leafPayload(value: NormalizedProjectLeafV2): Uint8Array {
  const leaf = canonicalNormalizedProjectLeafV2(value);
  if (leaf.kind === "module")
    return join([
      lp("normalized-project-leaf-v3"),
      uvarint(3),
      uvarint(0),
      lp(leaf.path),
      lp(leaf.nfId),
      uvarint(leaf.imports.length),
      ...leaf.imports.map((row) => lpBytes(encodeImport(row))),
      uvarint(leaf.exports.length),
      ...leaf.exports.map(lp),
    ]);
  if (leaf.kind === "stylesheet")
    return join([
      lp("normalized-project-leaf-v3"),
      uvarint(3),
      uvarint(1),
      lp(leaf.path),
      lp(leaf.normalizedId),
    ]);
  return join([
    lp("normalized-project-leaf-v3"),
    uvarint(3),
    uvarint(2),
    lp(leaf.path),
    lp(leaf.contentId),
    uvarint(leaf.byteLength),
    lp(leaf.mimeType),
  ]);
}

/**
 * Tree nodes the constructors below built, with the payload their id hashes. A node they built is
 * canonical by construction, so it is encoded from that payload without being rebuilt.
 */
const ISSUED_TREE_NODE_PAYLOADS = new WeakMap<object, Uint8Array>();

/** Whether `node` is a tree node this module's constructors built, so it is canonical. */
export function isIssuedNormalizedProjectTreeNodeV2(
  node: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
): boolean {
  return ISSUED_TREE_NODE_PAYLOADS.has(node);
}

export function normalizedProjectTreeLeafV2(
  value: NormalizedProjectLeafV2,
): NormalizedProjectTreeLeafV2 {
  const canonical = canonicalNormalizedProjectLeafV2(value);
  const payload = leafPayload(canonical);
  const node = Object.freeze({
    kind: "leaf" as const,
    id: hashCanonicalId("nprl3_b3:", payload) as NormalizedProjectLeafIdV2,
    value: canonical,
  });
  ISSUED_TREE_NODE_PAYLOADS.set(node, payload);
  return node;
}
export function encodeNormalizedProjectTreeLeafV2(value: NormalizedProjectTreeLeafV2): Uint8Array {
  const issued = ISSUED_TREE_NODE_PAYLOADS.get(value);
  if (issued !== undefined) return join([lp(value.id), lpBytes(issued)]);
  const row = exact(value, "normalized tree leaf", ["kind", "id", "value"]);
  if (row.kind !== "leaf") throw new TypeError("invalid normalized tree leaf kind");
  const canonical = normalizedProjectTreeLeafV2(row.value as NormalizedProjectLeafV2);
  if (canonical.id !== value.id) throw new TypeError("normalized leaf id mismatch");
  return join([lp(canonical.id), lpBytes(leafPayload(canonical.value))]);
}
export function decodeNormalizedProjectTreeLeafV2(bytes: Uint8Array): NormalizedProjectTreeLeafV2 {
  const outer = new Reader(bytes);
  const recorded = outer.text("id");
  const payload = outer.bytesValue("payload");
  outer.done();
  const r = new Reader(payload);
  if (r.text("domain") !== "normalized-project-leaf-v3" || r.uint("revision") !== 3)
    throw new TypeError("invalid normalized leaf domain");
  const tag = r.uint("kind");
  let value: NormalizedProjectLeafV2;
  if (tag === 0) {
    const leafPath = r.text("path");
    const nfId = r.text("nfId");
    const imports = Array.from({ length: r.uint("imports") }, (_, i) =>
      decodeImport(r.bytesValue(`imports.${i}`)),
    );
    const exports = Array.from({ length: r.uint("exports") }, (_, i) => r.text(`exports.${i}`));
    value = canonicalNormalizedProjectLeafV2({
      kind: "module",
      path: leafPath,
      nfId,
      imports,
      exports,
    });
  } else if (tag === 1)
    value = canonicalNormalizedProjectLeafV2({
      kind: "stylesheet",
      path: r.text("path"),
      normalizedId: r.text("normalizedId"),
    });
  else if (tag === 2)
    value = canonicalNormalizedProjectLeafV2({
      kind: "asset",
      path: r.text("path"),
      contentId: r.text("contentId"),
      byteLength: r.uint("byteLength"),
      mimeType: r.text("mimeType"),
    });
  else throw new TypeError("invalid normalized leaf tag");
  r.done();
  const result = normalizedProjectTreeLeafV2(value);
  if (result.id !== recorded || !same(encodeNormalizedProjectTreeLeafV2(result), bytes))
    throw new TypeError("normalized leaf id or bytes mismatch");
  return result;
}

function canonicalChildren(values: unknown): readonly NormalizedProjectTreeChildV2[] {
  const children = array(values, "children").map((value) => {
    const row = exact(value, "child", ["firstPath", "lastPath", "leafCount", "nodeId"]);
    const firstPath = path(row.firstPath, "child.firstPath");
    const lastPath = path(row.lastPath, "child.lastPath");
    const nodeId = isCanonicalId("nprl3_b3:", row.nodeId)
      ? (row.nodeId as NormalizedProjectLeafIdV2)
      : id("nprb2_b3:", row.nodeId, "child.nodeId");
    const leafCount = uint(row.leafCount, "child.leafCount");
    if (leafCount === 0) throw new TypeError("child leaf count must be positive");
    return Object.freeze({ firstPath, lastPath, leafCount, nodeId });
  });
  if (children.length !== 2) throw new TypeError("a normalized branch needs exactly two children");
  return Object.freeze(children);
}
/** Recent paths' tree keys; every caller only reads a key. */
const TREE_KEYS = new Map<string, Uint8Array>();
function treeKey(projectPath: string): Uint8Array {
  const known = TREE_KEYS.get(projectPath);
  if (known !== undefined) return known;
  const key = E.encode(
    hashCanonicalId(
      "b3:",
      join([lp("normalized-project-tree-key-v2"), uvarint(2), lp(projectPath)]),
    ),
  );
  TREE_KEYS.set(projectPath, key);
  if (TREE_KEYS.size > 16_384) TREE_KEYS.delete(TREE_KEYS.keys().next().value!);
  return key;
}
function bit(key: Uint8Array, index: number): number {
  if (index >= key.length * 8) throw new TypeError("tree split exceeds key width");
  return (key[Math.floor(index / 8)]! >>> (7 - (index % 8))) & 1;
}
function firstDifferingBit(a: Uint8Array, b: Uint8Array): number {
  const width = Math.min(a.length, b.length) * 8;
  for (let i = 0; i < width; i += 1) if (bit(a, i) !== bit(b, i)) return i;
  throw new TypeError("normalized project tree key collision");
}
function branchPayload(input: Omit<NormalizedProjectTreeBranchV2, "kind" | "id">): Uint8Array {
  const splitBit = uint(input.splitBit, "branch.splitBit");
  const children = canonicalChildren(input.children);
  const leafCount = uint(input.leafCount, "branch.leafCount");
  const leftMin = treeKey(children[0]!.firstPath),
    leftMax = treeKey(children[0]!.lastPath),
    rightMin = treeKey(children[1]!.firstPath),
    rightMax = treeKey(children[1]!.lastPath);
  if (
    leafCount !== children.reduce((n, child) => n + child.leafCount, 0) ||
    compareBytes(leftMin, leftMax) > 0 ||
    compareBytes(leftMax, rightMin) >= 0 ||
    compareBytes(rightMin, rightMax) > 0 ||
    firstDifferingBit(leftMin, rightMax) !== splitBit ||
    bit(leftMin, splitBit) !== 0 ||
    bit(leftMax, splitBit) !== 0 ||
    bit(rightMin, splitBit) !== 1 ||
    bit(rightMax, splitBit) !== 1
  )
    throw new TypeError("branch aggregate or radix split mismatch");
  return join([
    lp("normalized-project-branch-v2"),
    uvarint(2),
    uvarint(splitBit),
    uvarint(leafCount),
    ...children.map((child) =>
      lpBytes(
        join([lp(child.firstPath), lp(child.lastPath), uvarint(child.leafCount), lp(child.nodeId)]),
      ),
    ),
  ]);
}
export function normalizedProjectTreeBranchV2(
  input: Omit<NormalizedProjectTreeBranchV2, "kind" | "id">,
): NormalizedProjectTreeBranchV2 {
  const payload = branchPayload(input);
  const children = canonicalChildren(input.children);
  const node = Object.freeze({
    kind: "branch" as const,
    id: hashCanonicalId("nprb2_b3:", payload) as NormalizedProjectBranchIdV2,
    splitBit: input.splitBit,
    leafCount: input.leafCount,
    children,
  });
  ISSUED_TREE_NODE_PAYLOADS.set(node, payload);
  return node;
}
export function encodeNormalizedProjectTreeBranchV2(
  value: NormalizedProjectTreeBranchV2,
): Uint8Array {
  const issued = ISSUED_TREE_NODE_PAYLOADS.get(value);
  if (issued !== undefined) return join([lp(value.id), lpBytes(issued)]);
  const row = exact(value, "normalized tree branch", [
    "kind",
    "id",
    "splitBit",
    "leafCount",
    "children",
  ]);
  if (row.kind !== "branch") throw new TypeError("invalid normalized tree branch kind");
  const canonical = normalizedProjectTreeBranchV2({
    splitBit: row.splitBit as number,
    leafCount: row.leafCount as number,
    children: row.children as readonly NormalizedProjectTreeChildV2[],
  });
  if (canonical.id !== value.id) throw new TypeError("normalized branch id mismatch");
  return join([lp(canonical.id), lpBytes(branchPayload(canonical))]);
}
export function decodeNormalizedProjectTreeBranchV2(
  bytes: Uint8Array,
): NormalizedProjectTreeBranchV2 {
  const outer = new Reader(bytes);
  const recorded = outer.text("id");
  const payload = outer.bytesValue("payload");
  outer.done();
  const r = new Reader(payload);
  if (r.text("domain") !== "normalized-project-branch-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid normalized branch domain");
  const splitBit = r.uint("splitBit");
  const leafCount = r.uint("leafCount");
  const children = Array.from({ length: 2 }, (_, index) => {
    const childReader = new Reader(r.bytesValue(`children.${index}`));
    const value = {
      firstPath: childReader.text("firstPath"),
      lastPath: childReader.text("lastPath"),
      leafCount: childReader.uint("leafCount"),
      nodeId: childReader.text("nodeId"),
    };
    childReader.done();
    return value;
  });
  r.done();
  const result = normalizedProjectTreeBranchV2({
    splitBit,
    leafCount,
    children: children as readonly NormalizedProjectTreeChildV2[],
  });
  if (result.id !== recorded || !same(encodeNormalizedProjectTreeBranchV2(result), bytes))
    throw new TypeError("normalized branch id or bytes mismatch");
  return result;
}
export function normalizedProjectTreeChildV2(
  node: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
): NormalizedProjectTreeChildV2 {
  return node.kind === "leaf"
    ? Object.freeze({
        firstPath: node.value.path,
        lastPath: node.value.path,
        leafCount: 1,
        nodeId: node.id,
      })
    : Object.freeze({
        firstPath: node.children[0]!.firstPath,
        lastPath: node.children[1]!.lastPath,
        leafCount: node.leafCount,
        nodeId: node.id,
      });
}

/** Update only the canonical Patricia paths named by normalized leaf mutations. */
export function updateNormalizedProjectTreeV2(
  priorRoot: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null,
  resolvePrior: (
    id: NormalizedProjectLeafIdV2 | NormalizedProjectBranchIdV2,
  ) => NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
  mutations: readonly {
    readonly path: string;
    readonly after: NormalizedProjectTreeLeafV2 | null;
  }[],
  observe: (operation: {
    readonly kind: "normalized-project-tree-node-read";
    readonly nodeId: NormalizedProjectLeafIdV2 | NormalizedProjectBranchIdV2;
  }) => void = () => {},
): {
  readonly root: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null;
  readonly changedNodes: readonly (NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2)[];
  readonly nodesRead: number;
  readonly leavesRead: number;
} {
  const installed = new Map<string, NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2>();
  const changed = new Map<string, NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2>();
  let nodesRead = 0;
  let leavesRead = 0;
  const remember = <T extends NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2>(
    node: T,
  ): T => {
    installed.set(node.id, node);
    changed.set(node.id, node);
    return node;
  };
  const resolve = (id: NormalizedProjectLeafIdV2 | NormalizedProjectBranchIdV2) => {
    nodesRead += 1;
    observe({ kind: "normalized-project-tree-node-read", nodeId: id });
    const node = installed.get(id) ?? resolvePrior(id);
    if (node.kind === "leaf") leavesRead += 1;
    return node;
  };
  const firstPath = (node: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2): string =>
    node.kind === "leaf" ? node.value.path : node.children[0]!.firstPath;
  const branch = (
    splitBit: number,
    left: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
    right: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
  ) =>
    remember(
      normalizedProjectTreeBranchV2({
        splitBit,
        leafCount:
          (left.kind === "leaf" ? 1 : left.leafCount) +
          (right.kind === "leaf" ? 1 : right.leafCount),
        children: [normalizedProjectTreeChildV2(left), normalizedProjectTreeChildV2(right)],
      }),
    );
  const update = (
    node: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
    projectPath: string,
    key: Uint8Array,
    after: NormalizedProjectTreeLeafV2 | null,
  ): NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null => {
    if (node.kind === "leaf") {
      if (node.value.path === projectPath) return after;
      if (after === null) throw new TypeError("normalized leaf deletion path is absent");
      const splitBit = firstDifferingBit(treeKey(node.value.path), key);
      return bit(key, splitBit) === 0
        ? branch(splitBit, after, node)
        : branch(splitBit, node, after);
    }
    const representativeKey = treeKey(firstPath(node));
    const outerSplit =
      compareBytes(representativeKey, key) === 0
        ? Number.POSITIVE_INFINITY
        : firstDifferingBit(representativeKey, key);
    if (outerSplit < node.splitBit) {
      if (after === null) throw new TypeError("normalized leaf deletion path is absent");
      return bit(key, outerSplit) === 0
        ? branch(outerSplit, after, node)
        : branch(outerSplit, node, after);
    }
    const side = bit(key, node.splitBit);
    const replacement = update(resolve(node.children[side]!.nodeId), projectPath, key, after);
    if (replacement === null) return resolve(node.children[1 - side]!.nodeId);
    const other = resolve(node.children[1 - side]!.nodeId);
    return side === 0
      ? branch(node.splitBit, replacement, other)
      : branch(node.splitBit, other, replacement);
  };
  let root = priorRoot;
  for (const mutation of mutations) {
    if (mutation.after !== null && mutation.after.value.path !== mutation.path) {
      throw new TypeError("normalized mutation path does not match its after leaf");
    }
    const after = mutation.after === null ? null : remember(mutation.after);
    if (root === null) {
      if (after === null) throw new TypeError("normalized leaf deletion path is absent");
      root = after;
    } else {
      nodesRead += 1;
      observe({ kind: "normalized-project-tree-node-read", nodeId: root.id });
      if (root.kind === "leaf") leavesRead += 1;
      root = update(root, mutation.path, treeKey(mutation.path), after);
    }
  }
  return Object.freeze({
    root,
    changedNodes: Object.freeze([...changed.values()].sort((a, b) => a.id.localeCompare(b.id))),
    nodesRead,
    leavesRead,
  });
}

/** Resolves only the canonical radix route for one path in an admitted tree. */
export async function lookupNormalizedProjectLeafV2(
  root: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null,
  resolveNode: (
    id: NormalizedProjectLeafIdV2 | NormalizedProjectBranchIdV2,
  ) =>
    | NormalizedProjectTreeLeafV2
    | NormalizedProjectTreeBranchV2
    | undefined
    | Promise<NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | undefined>,
  projectPath: string,
): Promise<NormalizedProjectLeafV2 | undefined> {
  const key = treeKey(path(projectPath, "lookup path"));
  let node = root;
  while (node !== null && node.kind === "branch") {
    const reference = node.children[bit(key, node.splitBit)]!;
    const child = await resolveNode(reference.nodeId);
    if (child === undefined) throw new TypeError("normalized lookup child is unavailable");
    const actual = normalizedProjectTreeChildV2(child);
    if (
      reference.nodeId !== actual.nodeId ||
      reference.firstPath !== actual.firstPath ||
      reference.lastPath !== actual.lastPath ||
      reference.leafCount !== actual.leafCount ||
      (child.kind === "branch" && child.splitBit <= node.splitBit)
    ) {
      throw new TypeError("normalized lookup child cross-reference mismatch");
    }
    node = child;
  }
  return node?.value.path === projectPath ? node.value : undefined;
}

export function validateNormalizedProjectTreeBranchV2(
  value: NormalizedProjectTreeBranchV2,
  left: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
  right: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
): NormalizedProjectTreeBranchV2 {
  const branch = ISSUED_TREE_NODE_PAYLOADS.has(value)
    ? value
    : decodeNormalizedProjectTreeBranchV2(encodeNormalizedProjectTreeBranchV2(value));
  const expected = [normalizedProjectTreeChildV2(left), normalizedProjectTreeChildV2(right)];
  if (
    branch.children.some(
      (child, i) =>
        child.firstPath !== expected[i]!.firstPath ||
        child.lastPath !== expected[i]!.lastPath ||
        child.leafCount !== expected[i]!.leafCount ||
        child.nodeId !== expected[i]!.nodeId,
    ) ||
    (left.kind === "branch" && left.splitBit <= branch.splitBit) ||
    (right.kind === "branch" && right.splitBit <= branch.splitBit)
  )
    throw new TypeError("normalized branch child cross-reference mismatch");
  return branch;
}

export function buildNormalizedProjectTreeV2(values: readonly NormalizedProjectLeafV2[]): {
  readonly root: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null;
  readonly nodes: readonly (NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2)[];
} {
  const keyed = values
    .map((value) => {
      const node = normalizedProjectTreeLeafV2(value);
      return { key: treeKey(node.value.path), node };
    })
    .sort((a, b) => compareBytes(a.key, b.key));
  for (let i = 1; i < keyed.length; i += 1)
    if (compareBytes(keyed[i - 1]!.key, keyed[i]!.key) === 0)
      throw new TypeError("duplicate or colliding normalized project path");
  const nodes: (NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2)[] = keyed.map(
    ({ node }) => node,
  );
  const build = (
    rows: typeof keyed,
  ): NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 => {
    if (rows.length === 1) return rows[0]!.node;
    const splitBit = firstDifferingBit(rows[0]!.key, rows[rows.length - 1]!.key);
    const at = rows.findIndex((row) => bit(row.key, splitBit) === 1);
    if (at <= 0) throw new TypeError("noncanonical normalized radix split");
    const left = build(rows.slice(0, at));
    const right = build(rows.slice(at));
    const branch = normalizedProjectTreeBranchV2({
      splitBit,
      leafCount: rows.length,
      children: [normalizedProjectTreeChildV2(left), normalizedProjectTreeChildV2(right)],
    });
    nodes.push(branch);
    return branch;
  };
  const root = keyed.length === 0 ? null : build(keyed);
  return Object.freeze({ root, nodes: Object.freeze(nodes.sort((a, b) => compare(a.id, b.id))) });
}

export function normalizedProjectRootIdV2(
  root: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2,
): NormalizedProjectRootIdV2 {
  const nodeBytes =
    root.kind === "leaf"
      ? encodeNormalizedProjectTreeLeafV2(root)
      : encodeNormalizedProjectTreeBranchV2(root);
  return hashCanonicalId(
    "nprr2_b3:",
    join([lp("normalized-project-root-v2"), uvarint(2), lp(root.id), lpBytes(nodeBytes)]),
  ) as NormalizedProjectRootIdV2;
}

function revisionPayload(
  input: Omit<NormalizedProjectRevisionV2, "normalizedProjectRevisionId">,
): Uint8Array {
  const row = exact(input, "normalized project revision", [
    "revision",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  if (row.revision !== 2 || row.identityCodecRevision !== "normalized-project-persistent/3")
    throw new TypeError("invalid normalized revision literal");
  const leafCount = uint(row.leafCount, "leafCount");
  const root = row.root === null ? null : id("nprr2_b3:", row.root, "root");
  if ((leafCount === 0) !== (root === null)) throw new TypeError("normalized root/count mismatch");
  return join([
    lp("normalized-project-revision-v2"),
    uvarint(2),
    lp(text(row.normalizationRevision, "normalizationRevision")),
    lp("normalized-project-persistent/3"),
    uvarint(leafCount),
    root === null ? uvarint(0) : join([uvarint(1), lp(root)]),
  ]);
}
export function normalizedProjectRevisionV2(
  input: Omit<NormalizedProjectRevisionV2, "normalizedProjectRevisionId">,
): NormalizedProjectRevisionV2 {
  const payload = revisionPayload(input);
  return Object.freeze({
    ...input,
    normalizedProjectRevisionId: hashCanonicalId(
      "npr2_b3:",
      payload,
    ) as NormalizedProjectRevisionIdV2,
  });
}
export function encodeNormalizedProjectRevisionV2(value: NormalizedProjectRevisionV2): Uint8Array {
  const row = exact(value, "normalized project revision", [
    "revision",
    "normalizedProjectRevisionId",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  const input = {
    revision: row.revision as 2,
    normalizationRevision: row.normalizationRevision as string,
    identityCodecRevision: row.identityCodecRevision as "normalized-project-persistent/3",
    leafCount: row.leafCount as number,
    root: row.root as NormalizedProjectRootIdV2 | null,
  };
  const canonical = normalizedProjectRevisionV2(input);
  if (canonical.normalizedProjectRevisionId !== value.normalizedProjectRevisionId)
    throw new TypeError("normalized revision id mismatch");
  return join([lp(value.normalizedProjectRevisionId), lpBytes(revisionPayload(input))]);
}
export function decodeNormalizedProjectRevisionV2(bytes: Uint8Array): NormalizedProjectRevisionV2 {
  const outer = new Reader(bytes);
  const recorded = outer.text("id");
  const payload = outer.bytesValue("payload");
  outer.done();
  const r = new Reader(payload);
  if (r.text("domain") !== "normalized-project-revision-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid normalized revision domain");
  const normalizationRevision = r.text("normalizationRevision");
  const identityCodecRevision = r.text("identityCodecRevision");
  const leafCount = r.uint("leafCount");
  const presence = r.uint("root.presence");
  const root =
    presence === 0
      ? null
      : presence === 1
        ? r.text("root")
        : (() => {
            throw new TypeError("invalid root presence");
          })();
  r.done();
  const result = normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision,
    identityCodecRevision: identityCodecRevision as "normalized-project-persistent/3",
    leafCount,
    root: root as NormalizedProjectRootIdV2 | null,
  });
  if (
    result.normalizedProjectRevisionId !== recorded ||
    !same(encodeNormalizedProjectRevisionV2(result), bytes)
  )
    throw new TypeError("normalized revision id or bytes mismatch");
  return result;
}
export function validateNormalizedProjectRevisionV2(
  value: NormalizedProjectRevisionV2,
  root: NormalizedProjectTreeLeafV2 | NormalizedProjectTreeBranchV2 | null,
): NormalizedProjectRevisionV2 {
  const revision = decodeNormalizedProjectRevisionV2(encodeNormalizedProjectRevisionV2(value));
  if (root === null) {
    if (revision.root !== null) throw new TypeError("normalized project root is unavailable");
    return revision;
  }
  const rootId = normalizedProjectRootIdV2(root);
  const leafCount = root.kind === "leaf" ? 1 : root.leafCount;
  if (revision.root !== rootId || revision.leafCount !== leafCount)
    throw new TypeError("normalized project root cross-reference mismatch");
  return revision;
}

function manifestPayload(input: Omit<DerivedProjectManifestV2, "manifestId">): Uint8Array {
  const row = exact(input, "derived project manifest", [
    "revision",
    "normalizedProjectRevisionId",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  const normalizedProjectRevisionId = id(
    "npr2_b3:",
    row.normalizedProjectRevisionId,
    "normalizedProjectRevisionId",
  );
  const normalizedInput = {
    revision: row.revision as 2,
    normalizationRevision: row.normalizationRevision as string,
    identityCodecRevision: row.identityCodecRevision as "normalized-project-persistent/3",
    leafCount: row.leafCount as number,
    root: row.root as NormalizedProjectRootIdV2 | null,
  };
  const canonical = normalizedProjectRevisionV2(normalizedInput);
  if (canonical.normalizedProjectRevisionId !== normalizedProjectRevisionId)
    throw new TypeError("derived manifest normalized id mismatch");
  return join([
    lp("derived-project-manifest-v2"),
    uvarint(2),
    lp(normalizedProjectRevisionId),
    lp(canonical.normalizationRevision),
    lp(canonical.identityCodecRevision),
    uvarint(canonical.leafCount),
    canonical.root === null ? uvarint(0) : join([uvarint(1), lp(canonical.root)]),
  ]);
}
export function derivedProjectManifestV2(
  input: Omit<DerivedProjectManifestV2, "manifestId">,
): DerivedProjectManifestV2 {
  const payload = manifestPayload(input);
  return Object.freeze({
    ...input,
    manifestId: hashCanonicalId("dm2_b3:", payload) as DerivedProjectManifestIdV2,
  });
}
export function encodeDerivedProjectManifestV2(value: DerivedProjectManifestV2): Uint8Array {
  const row = exact(value, "derived project manifest", [
    "revision",
    "manifestId",
    "normalizedProjectRevisionId",
    "normalizationRevision",
    "identityCodecRevision",
    "leafCount",
    "root",
  ]);
  const input = {
    revision: row.revision as 2,
    normalizedProjectRevisionId: row.normalizedProjectRevisionId as NormalizedProjectRevisionIdV2,
    normalizationRevision: row.normalizationRevision as string,
    identityCodecRevision: row.identityCodecRevision as "normalized-project-persistent/3",
    leafCount: row.leafCount as number,
    root: row.root as NormalizedProjectRootIdV2 | null,
  };
  const canonical = derivedProjectManifestV2(input);
  if (canonical.manifestId !== value.manifestId)
    throw new TypeError("derived manifest id mismatch");
  return join([lp(value.manifestId), lpBytes(manifestPayload(input))]);
}
export function decodeDerivedProjectManifestV2(bytes: Uint8Array): DerivedProjectManifestV2 {
  const outer = new Reader(bytes);
  const recorded = outer.text("id");
  const payload = outer.bytesValue("payload");
  outer.done();
  const r = new Reader(payload);
  if (r.text("domain") !== "derived-project-manifest-v2" || r.uint("revision") !== 2)
    throw new TypeError("invalid derived manifest domain");
  const normalizedProjectRevisionId = r.text("normalizedProjectRevisionId");
  const normalizationRevision = r.text("normalizationRevision");
  const identityCodecRevision = r.text("identityCodecRevision");
  const leafCount = r.uint("leafCount");
  const presence = r.uint("root.presence");
  const root =
    presence === 0
      ? null
      : presence === 1
        ? r.text("root")
        : (() => {
            throw new TypeError("invalid root presence");
          })();
  r.done();
  const result = derivedProjectManifestV2({
    revision: 2,
    normalizedProjectRevisionId: normalizedProjectRevisionId as NormalizedProjectRevisionIdV2,
    normalizationRevision,
    identityCodecRevision: identityCodecRevision as "normalized-project-persistent/3",
    leafCount,
    root: root as NormalizedProjectRootIdV2 | null,
  });
  if (result.manifestId !== recorded || !same(encodeDerivedProjectManifestV2(result), bytes))
    throw new TypeError("derived manifest id or bytes mismatch");
  return result;
}
export function validateDerivedProjectManifestV2(
  value: DerivedProjectManifestV2,
  revision: NormalizedProjectRevisionV2,
): DerivedProjectManifestV2 {
  const manifest = decodeDerivedProjectManifestV2(encodeDerivedProjectManifestV2(value));
  const normalized = decodeNormalizedProjectRevisionV2(encodeNormalizedProjectRevisionV2(revision));
  if (
    manifest.normalizedProjectRevisionId !== normalized.normalizedProjectRevisionId ||
    manifest.normalizationRevision !== normalized.normalizationRevision ||
    manifest.identityCodecRevision !== normalized.identityCodecRevision ||
    manifest.leafCount !== normalized.leafCount ||
    manifest.root !== normalized.root
  )
    throw new TypeError("derived manifest cross-reference mismatch");
  return manifest;
}
