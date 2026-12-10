import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import {
  authoredSiteTransitionModulesV1,
  deriveAuthoredSiteCorrespondence,
  rebindAuthoredSiteCorrespondenceEvidence,
  type AuthoredSiteTransitionModuleV1,
  type AuthoredSiteCorrespondenceInput,
  type AuthoredSiteCorrespondenceResult,
  type DirectAuthoredSiteTransitionRow,
  type VerifiedAuthoredSiteEvidenceEdge,
} from "./authored-site-correspondence";
import {
  verifyAuthoredSiteLineageWitness,
  type AuthoredSiteLineageWitnessV1,
  type AuthoredSiteLineageVerificationBasisV1,
} from "./authored-site-lineage";
import {
  isAuthoredSiteRefSnapshot,
  validateAuthoredSiteRef,
  type AuthoredSiteRef,
} from "./authored-site-roster";
import type { FinalProjectHeadRefV2 } from "./final-project-transition-codecs";
import {
  parsePartTreeRefV1,
  partTreeRefJsonV1,
  partTreeRefV1,
  partTreeV1,
  readPartTreeV1,
  requireCanonicalPartTreeV1,
  type PartTreeNodeIdV1,
  type PartTreeRefV1,
  type PartTreeV1,
} from "./part-tree";
import type { DeclarationCorrespondence } from "./project-correspondence";

export type AcceptedProjectCorrespondenceId = `pci1_b3:${string}`;
export type ProjectCorrespondencePartId = `pcp1_b3:${string}`;
interface ProjectCorrespondencePartEntryV1 {
  readonly side: "previous" | "next";
  readonly path: string;
  readonly partId: ProjectCorrespondencePartId;
}
export interface ProjectCorrespondenceIndexV1 {
  readonly revision: 1;
  readonly kind: "direct";
  readonly correspondenceId: AcceptedProjectCorrespondenceId;
  readonly fromHead: FinalProjectHeadRefV2;
  readonly toHead: FinalProjectHeadRefV2;
  readonly previousRosterId: `b3:${string}`;
  readonly nextRosterId: `b3:${string}`;
  /** The part tree over `entries`, keyed `side:path`; the id hashes it in place of the entries. */
  readonly root: PartTreeRefV1;
  readonly entries: readonly ProjectCorrespondencePartEntryV1[];
}
export type StoredAuthoredSiteTransitionRowV1 =
  | {
      readonly kind: "preserve" | "break";
      readonly previous: AuthoredSiteRef;
      readonly next: AuthoredSiteRef;
      readonly evidence:
        | { readonly kind: "lineage"; readonly witnessId: `aslw1_b3:${string}` }
        | { readonly kind: "carried" | "structural" | "declaration" | "operation" };
    }
  | {
      readonly kind: "remove";
      readonly previous: AuthoredSiteRef;
      readonly evidence?: { readonly kind: "operation" };
    }
  | {
      readonly kind: "add";
      readonly next: AuthoredSiteRef;
      readonly evidence?: { readonly kind: "operation" };
    };
export interface ProjectCorrespondencePartV1 extends ProjectCorrespondencePartEntryV1 {
  readonly rows: readonly StoredAuthoredSiteTransitionRowV1[];
}
/** Frozen matcher output. The index alone is durable; declarations, pins and full evidence are edit-local. */
export interface DirectProjectCorrespondenceV3 extends ProjectCorrespondenceIndexV1 {
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly authoredSites: readonly DirectAuthoredSiteTransitionRow[];
  readonly parts: readonly ProjectCorrespondencePartV1[];
}
export type RetainedAuthoredSiteEvidenceVerification = {
  readonly kind: "lineage";
  readonly witness: AuthoredSiteLineageWitnessV1;
  readonly basis: AuthoredSiteLineageVerificationBasisV1;
};
export type DirectProjectCorrespondenceInputV3 = Omit<
  AuthoredSiteCorrespondenceInput,
  "evidence"
> & {
  readonly retainedEvidence: readonly RetainedAuthoredSiteEvidenceVerification[];
  /**
   * The matcher's result for this input with evidence of the same endpoints in the same order and
   * other ids (a preparer's selection run): the verified ids are rebound into it instead of
   * matching again (`rebindAuthoredSiteCorrespondenceEvidence`).
   */
  readonly derived?: AuthoredSiteCorrespondenceResult;
};

export class AcceptedProjectCorrespondenceError extends Error {
  readonly code = "KST_HISTORY_INTEGRITY_FAILED";
  readonly fault = "system";
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(`accepted correspondence: ${message}`);
    this.name = "AcceptedProjectCorrespondenceError";
  }
}
function fail(reason: string, message: string): never {
  throw new AcceptedProjectCorrespondenceError(reason, message);
}
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const INDEX_DOMAIN = "project-correspondence-index-v2";
const PART_DOMAIN = "project-correspondence-part-v5";
const BY_BATCH = Object.freeze({ kind: "operation" as const });
const encodedParts = new WeakMap<ProjectCorrespondencePartV1, Uint8Array>();
const encodedIndexes = new WeakMap<ProjectCorrespondenceIndexV1, Uint8Array>();
const correspondenceTrees = new WeakMap<object, PartTreeV1<ProjectCorrespondencePartV1>>();
const predecessorParts = new Map<string, readonly ProjectCorrespondencePartV1[]>();
function bytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}
function headTuple(head: FinalProjectHeadRefV2): readonly unknown[] {
  return [head.sessionId, head.walEpoch, head.seq, head.projectId];
}
function indexTuple(value: ProjectCorrespondenceIndexV1): readonly unknown[] {
  return [
    INDEX_DOMAIN,
    headTuple(value.fromHead),
    headTuple(value.toHead),
    value.previousRosterId,
    value.nextRosterId,
    partTreeRefJsonV1(value.root),
  ];
}
function entryKey(entry: Omit<ProjectCorrespondencePartEntryV1, "partId">): string {
  return `${entry.side}:${entry.path}`;
}
function partTree(
  parts: readonly ProjectCorrespondencePartV1[],
): PartTreeV1<ProjectCorrespondencePartV1> {
  return partTreeV1(parts, (part) => ({ key: entryKey(part), partId: part.partId }));
}
function partTuple(value: Omit<ProjectCorrespondencePartV1, "partId">): readonly unknown[] {
  return [PART_DOMAIN, value.side, value.path, value.rows.map(wireRow)];
}
/**
 * A stored row as a part holds it: a preserve or break row whose endpoints are equal (most rows
 * of an edit) leaves `next` out, and decoding gives it the `previous` reference again.
 */
function wireRow(row: StoredAuthoredSiteTransitionRowV1): unknown {
  return (row.kind === "preserve" || row.kind === "break") && equal(row.previous, row.next)
    ? { kind: row.kind, previous: row.previous, evidence: row.evidence }
    : row;
}
function rowOfWire(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Object.hasOwn(value, "next")) return value;
  const row = value as { readonly kind?: unknown; readonly previous?: unknown };
  return row.kind === "preserve" || row.kind === "break" ? { ...row, next: row.previous } : value;
}
/** Deep equality of own enumerable keys, in any order; allocates nothing (no key arrays). */
function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    const rightArray = right as readonly unknown[];
    if (left.length !== rightArray.length) return false;
    for (let index = 0; index < left.length; index += 1)
      if (!equal(left[index], rightArray[index])) return false;
    return true;
  }
  const leftRecord = left as Record<string, unknown>,
    rightRecord = right as Record<string, unknown>;
  let count = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(leftRecord, key)) continue;
    count += 1;
    if (!Object.hasOwn(rightRecord, key) || !equal(leftRecord[key], rightRecord[key])) return false;
  }
  for (const key in rightRecord) if (Object.hasOwn(rightRecord, key)) count -= 1;
  return count === 0;
}
function path(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.startsWith("/") ||
    value.includes("\\") ||
    value.includes("\0") ||
    value.includes(":") ||
    value.split("/").some((p) => !p || p === "." || p === "..")
  )
    fail("malformed-correspondence", "invalid module path");
  return value;
}
function modulePath(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}
function storedRow(
  row: DirectAuthoredSiteTransitionRow | StoredAuthoredSiteTransitionRowV1,
): StoredAuthoredSiteTransitionRowV1 {
  if (row.kind === "remove" || row.kind === "add") {
    const side =
      row.kind === "remove"
        ? { kind: row.kind, previous: validateAuthoredSiteRef(row.previous) }
        : { kind: row.kind, next: validateAuthoredSiteRef(row.next) };
    if (row.evidence === undefined) return Object.freeze(side);
    if (row.evidence.kind !== "operation")
      fail("malformed-correspondence", "invalid evidence kind");
    return Object.freeze({ ...side, evidence: BY_BATCH });
  }
  if (row.kind !== "preserve" && row.kind !== "break")
    fail("malformed-correspondence", "invalid row kind");
  // A part row whose refs are equal decodes with one ref object for both: it is validated once.
  const previous = validateAuthoredSiteRef(row.previous),
    next = row.next === row.previous ? previous : validateAuthoredSiteRef(row.next);
  const kind = row.evidence.kind;
  if (kind === "lineage") {
    const witnessId = "witnessId" in row.evidence ? row.evidence.witnessId : "";
    if (!isCanonicalId("aslw1_b3:", witnessId))
      fail("malformed-correspondence", "invalid evidence id");
    return Object.freeze({
      kind: row.kind,
      previous,
      next,
      evidence: Object.freeze({ kind, witnessId }),
    }) as StoredAuthoredSiteTransitionRowV1;
  }
  if (kind !== "carried" && kind !== "structural" && kind !== "declaration" && kind !== "operation")
    fail("malformed-correspondence", "invalid evidence kind");
  return Object.freeze({ kind: row.kind, previous, next, evidence: Object.freeze({ kind }) });
}
/**
 * Stored rows of frozen matcher rows, which cannot change: a module the matcher reused hands back
 * the same rows, so its part compares equal to the predecessor's by identity.
 */
const STORED_ROWS = new WeakMap<
  DirectAuthoredSiteTransitionRow,
  StoredAuthoredSiteTransitionRowV1
>();
function storedTransitionRow(
  row: DirectAuthoredSiteTransitionRow,
): StoredAuthoredSiteTransitionRowV1 {
  let stored = STORED_ROWS.get(row);
  if (stored === undefined) {
    stored = storedRow(row);
    const frozen =
      Object.isFrozen(row) &&
      (row.kind === "add" || isAuthoredSiteRefSnapshot(row.previous)) &&
      (row.kind === "remove" || isAuthoredSiteRefSnapshot(row.next)) &&
      (row.evidence === undefined || Object.isFrozen(row.evidence));
    if (frozen) STORED_ROWS.set(row, stored);
  }
  return stored;
}
function compareEntry(
  a: ProjectCorrespondencePartEntryV1,
  b: ProjectCorrespondencePartEntryV1,
): number {
  const x = `${a.side}\0${a.path}`,
    y = `${b.side}\0${b.path}`;
  return x < y ? -1 : x > y ? 1 : 0;
}
/** The rows of each side and module, for rows the matcher did not group. */
function groupRows(
  rows: readonly DirectAuthoredSiteTransitionRow[],
): ReadonlyMap<string, AuthoredSiteTransitionModuleV1> {
  const groups = new Map<
    string,
    { side: "previous" | "next"; path: string; rows: DirectAuthoredSiteTransitionRow[] }
  >();
  for (const row of rows) {
    const side = row.kind === "add" ? "next" : "previous";
    const ownerPath = row.kind === "add" ? modulePath(row.next) : modulePath(row.previous);
    const key = `${side}\0${ownerPath}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { side, path: ownerPath, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return groups;
}
/**
 * The part of each module rows array the matcher grouped (`authoredSiteTransitionModulesV1`). A
 * part is a function of its rows, and a module the matcher wrote directly keeps its array while
 * its roster parts stay, so an edit encodes and compares only the modules it changed.
 */
const MODULE_PARTS = new WeakMap<
  readonly DirectAuthoredSiteTransitionRow[],
  ProjectCorrespondencePartV1
>();
/** Build only the small index; compare row content before encoding a changed module part. */
export function acceptedProjectCorrespondence(input: {
  readonly fromHead: FinalProjectHeadRefV2;
  readonly toHead: FinalProjectHeadRefV2;
  readonly previousRosterId: `b3:${string}`;
  readonly nextRosterId: `b3:${string}`;
  readonly declarations: readonly DeclarationCorrespondence[];
  readonly authoredSites: readonly DirectAuthoredSiteTransitionRow[];
}): DirectProjectCorrespondenceV3 {
  const prior = new Map(
    (predecessorParts.get(input.previousRosterId) ?? []).map((part) => [
      `${part.side}\0${part.path}`,
      part,
    ]),
  );
  const build = (
    modules: ReadonlyMap<string, AuthoredSiteTransitionModuleV1>,
    reuse: boolean,
  ): readonly ProjectCorrespondencePartV1[] =>
    Object.freeze(
      [...modules]
        .map(([key, module]) => {
          const known = reuse ? MODULE_PARTS.get(module.rows) : undefined;
          if (known !== undefined) return known;
          const rows = module.rows.map(storedTransitionRow);
          const previous = prior.get(key);
          let part: ProjectCorrespondencePartV1;
          if (previous !== undefined && equal(previous.rows, rows)) part = previous;
          else {
            const group = { side: module.side, path: module.path, rows };
            const body = bytes(partTuple(group));
            part = Object.freeze({
              side: group.side,
              path: group.path,
              partId: hashCanonicalId("pcp1_b3:", body) as ProjectCorrespondencePartId,
              rows: Object.freeze(rows),
            });
            encodedParts.set(part, body);
          }
          if (reuse) MODULE_PARTS.set(module.rows, part);
          return part;
        })
        .sort(compareEntry),
    );
  const modules = authoredSiteTransitionModulesV1(input.authoredSites);
  if (modules === undefined) workCount("atlas.authored-site-correspondence.by-change.fallbacks", 1);
  const parts = build(modules ?? groupRows(input.authoredSites), modules !== undefined);
  if (modules !== undefined && reuseAssertEnabled()) {
    const whole = build(groupRows(input.authoredSites), false);
    if (
      JSON.stringify(whole.map(({ side, path, partId }) => [side, path, partId])) !==
      JSON.stringify(parts.map(({ side, path, partId }) => [side, path, partId]))
    )
      throw new Error(
        "correspondence parts read by module differ from the parts of the grouped rows (KARST_REUSE_ASSERT)",
      );
  }
  const tree = partTree(parts);
  const index = {
    revision: 1 as const,
    kind: "direct" as const,
    fromHead: input.fromHead,
    toHead: input.toHead,
    previousRosterId: input.previousRosterId,
    nextRosterId: input.nextRosterId,
    root: partTreeRefV1(tree),
    entries: Object.freeze(
      parts.map(({ side, path, partId }) => Object.freeze({ side, path, partId })),
    ),
  };
  const body = bytes(indexTuple(index as ProjectCorrespondenceIndexV1));
  const result = Object.freeze({
    ...index,
    correspondenceId: hashCanonicalId("pci1_b3:", body) as AcceptedProjectCorrespondenceId,
    declarations: input.declarations,
    authoredSites: input.authoredSites,
    parts,
  });
  encodedIndexes.set(result, body);
  correspondenceTrees.set(result, tree);
  predecessorParts.set(input.nextRosterId, parts);
  if (predecessorParts.size > 128) predecessorParts.delete(predecessorParts.keys().next().value!);
  return result;
}
/**
 * The part tree of a correspondence's parts, whose leaves are its part objects: a successor that
 * keeps a module's part keeps that leaf, and one that keeps a subtree's parts keeps its nodes.
 */
export function projectCorrespondenceTreeV1(
  value: DirectProjectCorrespondenceV3,
): PartTreeV1<ProjectCorrespondencePartV1> {
  let tree = correspondenceTrees.get(value);
  if (tree === undefined && !correspondenceTrees.has(value)) {
    tree = partTree(value.parts);
    if (
      JSON.stringify(partTreeRefJsonV1(partTreeRefV1(tree))) !==
      JSON.stringify(partTreeRefJsonV1(value.root))
    )
      fail("accepted-correspondence-id-mismatch", "parts do not form the index's part tree");
    correspondenceTrees.set(value, tree);
  }
  return tree!;
}
export function encodeAcceptedProjectCorrespondence(
  value: ProjectCorrespondenceIndexV1,
): Uint8Array {
  return new Uint8Array(encodedIndexes.get(value) ?? bytes(indexTuple(value)));
}
export function encodeProjectCorrespondencePartV1(value: ProjectCorrespondencePartV1): Uint8Array {
  return new Uint8Array(encodedParts.get(value) ?? bytes(partTuple(value)));
}
function readHead(value: unknown): FinalProjectHeadRefV2 {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    typeof value[0] !== "string" ||
    !value[0] ||
    typeof value[1] !== "string" ||
    !value[1] ||
    !Number.isSafeInteger(value[2]) ||
    value[2] < 0 ||
    typeof value[3] !== "string" ||
    !value[3]
  )
    fail("malformed-correspondence", "invalid head");
  return Object.freeze({
    sessionId: value[0],
    walEpoch: value[1],
    seq: value[2],
    projectId: value[3] as FinalProjectHeadRefV2["projectId"],
  });
}
function readJson(input: Uint8Array): unknown[] {
  try {
    const value: unknown = JSON.parse(decoder.decode(input));
    if (Array.isArray(value)) return value;
  } catch {
    /* coded below */
  }
  return fail("malformed-correspondence", "invalid canonical encoding");
}
function canonical(actual: Uint8Array, expected: Uint8Array): void {
  if (actual.length !== expected.length || actual.some((b, i) => b !== expected[i]))
    fail("malformed-correspondence", "noncanonical encoding");
}
function readIndex(input: Uint8Array): Omit<ProjectCorrespondenceIndexV1, "entries"> {
  workCount("program.correspondence-index-decode.bytes", input.length);
  const v = readJson(input);
  if (
    v.length !== 6 ||
    v[0] !== INDEX_DOMAIN ||
    !isCanonicalId("b3:", v[3]) ||
    !isCanonicalId("b3:", v[4])
  )
    fail("malformed-correspondence", "invalid index");
  let root: PartTreeRefV1;
  try {
    root = parsePartTreeRefV1(v[5]);
  } catch {
    return fail("malformed-correspondence", "invalid part tree root");
  }
  const value = Object.freeze({
    revision: 1 as const,
    kind: "direct" as const,
    correspondenceId: hashCanonicalId("pci1_b3:", input) as AcceptedProjectCorrespondenceId,
    fromHead: readHead(v[1]),
    toHead: readHead(v[2]),
    previousRosterId: v[3] as `b3:${string}`,
    nextRosterId: v[4] as `b3:${string}`,
    root,
  });
  canonical(input, bytes(indexTuple(value as ProjectCorrespondenceIndexV1)));
  return value;
}
/** The id of canonical index bytes, without reading its part tree. */
export function acceptedProjectCorrespondenceIdOfV1(
  input: Uint8Array,
): AcceptedProjectCorrespondenceId {
  return readIndex(input).correspondenceId;
}
/** An index from its bytes and its part tree's nodes, each read by id through `loadNode`. */
export function decodeAcceptedProjectCorrespondence(
  input: Uint8Array,
  loadNode: (id: PartTreeNodeIdV1) => Uint8Array | undefined,
): ProjectCorrespondenceIndexV1 {
  const header = readIndex(input);
  let tree: ReturnType<typeof readPartTreeV1>;
  try {
    tree = readPartTreeV1(header.root, loadNode);
    // The id hashes the root; rebuilding binds each node read to it.
    requireCanonicalPartTreeV1(header.root, tree.entries);
  } catch (error) {
    // A malformed tree throws a TypeError; any other error is the loader's own.
    if (!(error instanceof TypeError)) throw error;
    return fail("malformed-correspondence", error.message);
  }
  const entries = Object.freeze(
    tree.entries
      .map((entry) => {
        const at = entry.key.indexOf(":");
        const side = entry.key.slice(0, at);
        if ((side !== "previous" && side !== "next") || !isCanonicalId("pcp1_b3:", entry.partId))
          fail("malformed-correspondence", "invalid part entry");
        return Object.freeze({
          side,
          path: path(entry.key.slice(at + 1)),
          partId: entry.partId,
        }) as ProjectCorrespondencePartEntryV1;
      })
      .sort(compareEntry),
  );
  const value: ProjectCorrespondenceIndexV1 = Object.freeze({ ...header, entries });
  encodedIndexes.set(value, new Uint8Array(input));
  return value;
}
export function decodeProjectCorrespondencePartV1(input: Uint8Array): ProjectCorrespondencePartV1 {
  workCount("program.correspondence-part-decode.bytes", input.length);
  const v = readJson(input);
  if (
    v.length !== 4 ||
    v[0] !== PART_DOMAIN ||
    (v[1] !== "previous" && v[1] !== "next") ||
    !Array.isArray(v[3])
  )
    fail("malformed-correspondence", "invalid part");
  let rows: readonly StoredAuthoredSiteTransitionRowV1[];
  try {
    rows = Object.freeze(
      v[3].map((row) => storedRow(rowOfWire(row) as StoredAuthoredSiteTransitionRowV1)),
    );
  } catch (error) {
    if (error instanceof AcceptedProjectCorrespondenceError) throw error;
    return fail("malformed-correspondence", "invalid row");
  }
  const value: ProjectCorrespondencePartV1 = Object.freeze({
    side: v[1],
    path: path(v[2]),
    partId: hashCanonicalId("pcp1_b3:", input) as ProjectCorrespondencePartId,
    rows,
  });
  if (
    rows.some(
      (row) =>
        (row.kind === "add" ? "next" : "previous") !== value.side ||
        (row.kind === "add" ? modulePath(row.next) : modulePath(row.previous)) !== value.path,
    )
  )
    fail("malformed-correspondence", "row held by wrong module");
  canonical(input, bytes(partTuple(value)));
  encodedParts.set(value, new Uint8Array(input));
  return value;
}
export function validateAcceptedProjectCorrespondence(
  value: ProjectCorrespondenceIndexV1,
): ProjectCorrespondenceIndexV1 {
  if (encodedIndexes.has(value)) return value;
  const encoded = encodeAcceptedProjectCorrespondence(value);
  const header = readIndex(encoded);
  if (header.correspondenceId !== value.correspondenceId)
    fail("accepted-correspondence-id-mismatch", "index digest mismatch");
  const entries = value.entries.map((entry) =>
    Object.freeze({ key: entryKey(entry), partId: entry.partId }),
  );
  if (
    JSON.stringify(partTreeRefJsonV1(partTreeRefV1(partTreeV1(entries, (entry) => entry)))) !==
    JSON.stringify(partTreeRefJsonV1(header.root))
  )
    fail("accepted-correspondence-id-mismatch", "entries do not form the index's part tree");
  const decoded: ProjectCorrespondenceIndexV1 = Object.freeze({
    ...header,
    entries: Object.freeze(
      value.entries
        .map((entry) =>
          Object.freeze({ side: entry.side, path: path(entry.path), partId: entry.partId }),
        )
        .sort(compareEntry),
    ),
  });
  encodedIndexes.set(decoded, encoded);
  return decoded;
}
export function readProjectCorrespondenceRowsV1(
  index: ProjectCorrespondenceIndexV1,
  load: (id: ProjectCorrespondencePartId) => Uint8Array | undefined,
): readonly StoredAuthoredSiteTransitionRowV1[] {
  return readProjectCorrespondencePartRowsV1(index, (id) => {
    const body = load(id);
    return body === undefined ? undefined : decodeProjectCorrespondencePartV1(body);
  });
}
/** {@link readProjectCorrespondenceRowsV1} over parts already decoded from their bytes. */
export function readProjectCorrespondencePartRowsV1(
  index: ProjectCorrespondenceIndexV1,
  load: (id: ProjectCorrespondencePartId) => ProjectCorrespondencePartV1 | undefined,
): readonly StoredAuthoredSiteTransitionRowV1[] {
  return Object.freeze(
    index.entries.flatMap((entry) => {
      const part = load(entry.partId);
      if (part === undefined) fail("missing-correspondence-part", `missing part ${entry.partId}`);
      if (part.partId !== entry.partId || part.side !== entry.side || part.path !== entry.path)
        fail("correspondence-part-mismatch", `part mismatch ${entry.partId}`);
      return part.rows;
    }),
  );
}
/**
 * The bare index of a correspondence: `value` itself when it is one, else a frozen copy of its
 * index fields that shares `value`'s encoding, so neither is encoded or hashed again.
 */
export function projectCorrespondenceIndexOfV1(
  value: ProjectCorrespondenceIndexV1,
): ProjectCorrespondenceIndexV1 {
  if (!("parts" in value)) return value;
  const index: ProjectCorrespondenceIndexV1 = Object.freeze({
    revision: value.revision,
    kind: value.kind,
    correspondenceId: value.correspondenceId,
    fromHead: value.fromHead,
    toHead: value.toHead,
    previousRosterId: value.previousRosterId,
    nextRosterId: value.nextRosterId,
    root: value.root,
    entries: value.entries,
  });
  const body = encodedIndexes.get(value);
  if (body !== undefined) encodedIndexes.set(index, body);
  return index;
}
export function acceptedCorrespondenceEndpointsAgree(
  value: ProjectCorrespondenceIndexV1,
  from: FinalProjectHeadRefV2,
  to: FinalProjectHeadRefV2,
): boolean {
  return equal(value.fromHead, from) && equal(value.toHead, to);
}
async function resolveVerifiedEvidence(
  retained: readonly RetainedAuthoredSiteEvidenceVerification[],
): Promise<readonly VerifiedAuthoredSiteEvidenceEdge[]> {
  const edges: VerifiedAuthoredSiteEvidenceEdge[] = [];
  for (const witness of await Promise.all(
    retained.map((request) => verifyAuthoredSiteLineageWitness(request.witness, request.basis)),
  )) {
    edges.push(
      Object.freeze({
        kind: "lineage" as const,
        previous: witness.previous,
        next: witness.next,
        witnessId: witness.witnessId,
      }),
    );
  }
  return Object.freeze(edges);
}

export async function deriveDirectProjectCorrespondenceV3(
  basis: DirectProjectCorrespondenceInputV3,
) {
  const evidence = await resolveVerifiedEvidence(basis.retainedEvidence);
  const input: AuthoredSiteCorrespondenceInput = {
    previousRoster: basis.previousRoster,
    nextRoster: basis.nextRoster,
    declarations: basis.declarations,
    declarationCandidates: basis.declarationCandidates,
    carriedModulePaths: basis.carriedModulePaths,
    evidence,
    ...(basis.keptNodes === undefined ? {} : { keptNodes: basis.keptNodes }),
  };
  const derived =
    basis.derived === undefined
      ? deriveAuthoredSiteCorrespondence(input)
      : rebindAuthoredSiteCorrespondenceEvidence(basis.derived, input);
  return Object.freeze({
    correspondence: acceptedProjectCorrespondence({
      fromHead: basis.previousRoster.head,
      toHead: basis.nextRoster.head,
      previousRosterId: basis.previousRoster.rosterId,
      nextRosterId: basis.nextRoster.rosterId,
      declarations: basis.declarations,
      authoredSites: derived.rows,
    }),
    ambiguity: derived.ambiguity,
  });
}
