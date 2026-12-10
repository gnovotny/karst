/** UI carrier: a small index of independently content-addressed plan, roster and module pieces. */
import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  authoredSiteRosterIndexEntriesV1,
  authoredSiteRosterTreeV1,
  decodeAuthoredSiteRosterIndexV1,
  decodeSourceAuthoredSiteRosterV1,
  encodeAuthoredSiteRosterIndexV1,
  validateAuthoredSiteRoster,
  type AuthoredSiteRoster,
} from "./authored-site-roster";
import { partTreeNodeBytesV1, partTreeObjectsV1 } from "./part-tree";
import { admitUiPlanV1, UI_PLAN_ENTRY_KEY, UiPlanError, type UiPlanV1 } from "./ui-plan";
import { exactKeys, ownRecord } from "./own-walk";
import {
  localPlanValue,
  uiPlanPartGroupsV1,
  uiPlanPartsV1,
  retainUiPlanPartsV1,
  type UiPlanPartGroupV1,
} from "./ui-plan-parts";

export const UI_ARTIFACT_ENTRY_KEY = "native-solid/ui-artifact.bin";
export const UI_ARTIFACT_PIECE_PREFIX = "native-solid/ui-parts/";
export function uiArtifactPieceEntryKeyV1(id: string): string {
  if (!/^b3:[0-9a-f]{32}$/u.test(id)) throw new UiPlanError("shape", "artifact.piece-id");
  return `${UI_ARTIFACT_PIECE_PREFIX}${id.slice(3)}.bin`;
}
const DOMAIN = "native-ui-artifact-v5";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
type UiImageEntry = {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly digest: `b3:${string}`;
};
export interface UiArtifactPieceV1 {
  readonly id: `b3:${string}`;
  readonly bytes: Uint8Array;
}
export interface UiArtifactV1 {
  readonly plan: UiPlanV1;
  readonly sourceRoster: AuthoredSiteRoster;
  readonly serverModules: Readonly<Record<string, string>>;
}
/** An image entry whose bytes are read from its owned piece, or from the carrier when `null`. */
type RetainedImageEntry = {
  readonly key: string;
  readonly piece: UiArtifactPieceV1 | null;
  readonly digest: `b3:${string}`;
};
type Retained = {
  readonly bytes: Uint8Array;
  readonly pieces: readonly UiArtifactPieceV1[];
  artifact?: UiArtifactV1;
  entries?: readonly RetainedImageEntry[];
};
const CARRIERS = new WeakMap<Uint8Array, Retained>();
// Copies may use an already admitted carrier; durable readers explicitly supply its pieces.
const RECENT = new Map<string, Retained>();
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}
function remember(bytes: Uint8Array, retained: Retained): void {
  CARRIERS.set(bytes, retained);
  const id = hashCanonicalId("b3:", bytes);
  RECENT.delete(id);
  RECENT.set(id, retained);
  if (RECENT.size > 16) RECENT.delete(RECENT.keys().next().value!);
}
function retainedOf(bytes: Uint8Array): Retained | undefined {
  const exact = CARRIERS.get(bytes);
  if (exact !== undefined && sameBytes(exact.bytes, bytes)) return exact;
  const copied = RECENT.get(hashCanonicalId("b3:", bytes));
  if (copied !== undefined && sameBytes(copied.bytes, bytes)) {
    CARRIERS.set(bytes, copied);
    return copied;
  }
  return undefined;
}
const TEXT_PIECES = new Map<string, UiArtifactPieceV1>();
const OWNED_PIECES = new WeakSet<UiArtifactPieceV1>();
const PIECE_TEXT = new WeakMap<UiArtifactPieceV1, string>();
const PIECE_JSON = new WeakMap<UiArtifactPieceV1, unknown>();
function textPiece(text: string): UiArtifactPieceV1 {
  let retained = TEXT_PIECES.get(text);
  if (retained !== undefined) return retained;
  const bytes = encoder.encode(text);
  if (decoder.decode(bytes) !== text) throw new UiPlanError("shape", "artifact.module-text");
  retained = piece(bytes);
  TEXT_PIECES.set(text, retained);
  if (TEXT_PIECES.size > 2048) TEXT_PIECES.delete(TEXT_PIECES.keys().next().value!);
  return retained;
}
function piece(bytes: Uint8Array): UiArtifactPieceV1 {
  workCount("program.ui-artifact.piece-encoded");
  workCount("program.ui-artifact.piece-bytes", bytes.byteLength);
  const owned = bytes.slice();
  const result = Object.freeze({
    id: hashCanonicalId("b3:", owned),
    get bytes() {
      return owned.slice();
    },
  });
  OWNED_PIECES.add(result);
  return result;
}
/** Own and authenticate a piece once. Issued pieces expose only detached byte copies. */
export function admitUiArtifactPieceV1(value: UiArtifactPieceV1): UiArtifactPieceV1 {
  if (OWNED_PIECES.has(value)) return value;
  const owned = piece(value.bytes);
  if (owned.id !== value.id) throw new UiPlanError("reference", `artifact.piece:${value.id}`);
  return owned;
}
function pieceText(value: UiArtifactPieceV1): string {
  let text = PIECE_TEXT.get(value);
  if (text === undefined) {
    workCount("program.ui-artifact.piece-decoded");
    text = decoder.decode(value.bytes);
    PIECE_TEXT.set(value, text);
  }
  return text;
}
function pieceJson(value: UiArtifactPieceV1): unknown {
  if (PIECE_JSON.has(value)) return PIECE_JSON.get(value);
  const parsed: unknown = JSON.parse(pieceText(value));
  PIECE_JSON.set(value, parsed);
  return parsed;
}
/** Enumerate owner ids from an authenticated index before fetching their bodies. */
export function uiPlanPartIdsV1(index: UiArtifactPieceV1): readonly `b3:${string}`[] {
  try {
    const [domain, , rowIds] = pieceJson(admitUiArtifactPieceV1(index)) as [
      string,
      unknown,
      unknown,
    ];
    if (
      domain !== "ui-plan-index-v1" ||
      !Array.isArray(rowIds) ||
      rowIds.some((id) => typeof id !== "string" || !/^b3:[0-9a-f]{32}$/u.test(id))
    ) {
      throw new UiPlanError("shape", "artifact.plan");
    }
    return Object.freeze([...rowIds]) as readonly `b3:${string}`[];
  } catch (error) {
    if (error instanceof UiPlanError) throw error;
    throw new UiPlanError("shape", "artifact.plan");
  }
}
/**
 * The admitted rows a plan part decoded to under one browser entry key. A piece's bytes are
 * authenticated by its id, so a later plan with the same piece reuses them; `admitUiPlanV1` then
 * checks only their bindings to that plan.
 */
const PART_GROUPS = new WeakMap<
  UiArtifactPieceV1,
  { readonly browserEntryKey: unknown; readonly group: UiPlanPartGroupV1 }
>();
/** Reconstruct the same canonical admitted plan used by UI artifact and browser readers. */
export function decodeUiPlanPartsV1(
  supplied: UiArtifactPieceV1,
  load: (id: `b3:${string}`) => UiArtifactPieceV1 | undefined,
): UiPlanV1 {
  try {
    const index = admitUiArtifactPieceV1(supplied);
    const [, metadata] = pieceJson(index) as [string, UiPlanV1];
    const rowIds = uiPlanPartIdsV1(index);
    const pieces = rowIds.map((id) => {
      const value = load(id);
      if (value === undefined || value.id !== id)
        throw new UiPlanError("reference", `artifact.piece:${id}`);
      return admitUiArtifactPieceV1(value);
    });
    const groups = pieces.map((part) => {
      const retained = PART_GROUPS.get(part);
      if (retained !== undefined && retained.browserEntryKey === metadata.browserEntryKey) {
        return retained.group as {
          sites: unknown[];
          slots: unknown[];
          regions: unknown[];
          routes: unknown[];
        };
      }
      const [partDomain, _path, rows] = pieceJson(part) as [string, string, unknown];
      if (partDomain !== "ui-plan-module-v1") throw new UiPlanError("shape", "artifact.plan-part");
      return localPlanValue(rows, "$browser", metadata.browserEntryKey) as {
        sites: unknown[];
        slots: unknown[];
        regions: unknown[];
        routes: unknown[];
      };
    });
    if (
      (metadata.routes !== undefined &&
        (!Array.isArray(metadata.routes) || metadata.routes.length !== 0)) ||
      groups.some(
        (group) =>
          !Array.isArray(group.routes) ||
          (metadata.routes === undefined && group.routes.length !== 0),
      )
    ) {
      throw new UiPlanError("shape", "artifact.route-parts");
    }
    const plan = admitUiPlanV1({
      ...metadata,
      sites: groups.flatMap((group: { sites: unknown[] }) => group.sites),
      slots: groups.flatMap((group: { slots: unknown[] }) => group.slots),
      regions: groups.flatMap((group: { regions: unknown[] }) => group.regions),
      ...(metadata.routes === undefined ? {} : { routes: groups.flatMap((group) => group.routes) }),
    });
    const canonicalPlan = uiPlanPartsV1(plan);
    if (
      canonicalPlan.index.id !== index.id ||
      canonicalPlan.rows.length !== rowIds.length ||
      canonicalPlan.rows.some((part, index) => part.id !== rowIds[index])
    ) {
      throw new UiPlanError("shape", "artifact.noncanonical-plan");
    }
    const admitted = uiPlanPartGroupsV1(plan);
    if (admitted !== undefined) {
      pieces.forEach((part, at) =>
        PART_GROUPS.set(part, { browserEntryKey: plan.browserEntryKey, group: admitted[at]! }),
      );
    }
    retainUiPlanPartsV1(plan, index, pieces);
    return plan;
  } catch (error) {
    if (error instanceof UiPlanError) throw error;
    throw new UiPlanError("shape", "artifact");
  }
}
export function admitUiArtifactV1(value: UiArtifactV1): UiArtifactV1 {
  const plan = admitUiPlanV1(value.plan);
  const sourceRoster = validateAuthoredSiteRoster(value.sourceRoster);
  if (sourceRoster.rosterId !== plan.sourceRosterId)
    throw new UiPlanError("reference", "artifact.sourceRoster");
  return Object.freeze({
    plan,
    sourceRoster,
    serverModules: admitServerModules(plan, value.serverModules),
  });
}
function admitServerModules(plan: UiPlanV1, value: unknown): Readonly<Record<string, string>> {
  const modules = ownRecord(value, "ui.serverModules");
  const required = plan.modules.filter((row) => row.side === "server");
  const requiredKeys = new Set(required.map((row) => row.entryKey));
  const extra = Object.keys(modules).filter((key) => !requiredKeys.has(key));
  exactKeys(modules, [...requiredKeys], extra, "ui.serverModules");
  const entry = modules[plan.entry.server.entryKey];
  // The digests the server entry imports by default-import lines ending in `from "./<digest>.js";`.
  const imported = new Set(
    typeof entry !== "string"
      ? []
      : entry.split("\n").flatMap((line) => {
          const target = /^import [A-Za-z_$][A-Za-z0-9_$]* from /u.test(line)
            ? /from "\.\/([0-9a-f]{32})\.js";$/u.exec(line)
            : null;
          return target === null ? [] : [target[1]!];
        }),
  );
  for (const key of extra) {
    const name = /^uiModules\/([0-9a-f]{32})\.js$/u.exec(key);
    const source = modules[key];
    if (
      name === null ||
      typeof source !== "string" ||
      textPiece(source).id !== `b3:${name[1]}` ||
      !imported.has(name[1]!)
    ) {
      throw new UiPlanError("reference", `artifact.module:${key}`);
    }
  }
  for (const row of required) {
    if (
      !/^uiModules\/[A-Za-z0-9_-]+\.js$/u.test(row.entryKey) ||
      typeof modules[row.entryKey] !== "string" ||
      textPiece(modules[row.entryKey] as string).id !== row.digest
    ) {
      throw new UiPlanError("reference", `artifact.module:${row.entryKey}`);
    }
  }
  return Object.freeze(
    Object.fromEntries(Object.entries(modules).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  ) as Readonly<Record<string, string>>;
}

const ROSTER_PARTS = new Map<string, UiArtifactPieceV1>();
function encodeAdmitted(artifact: UiArtifactV1): Retained {
  const { index: plan, rows } = uiPlanPartsV1(artifact.plan);
  for (const part of [plan, ...rows]) OWNED_PIECES.add(part);
  const roster = piece(encodeAuthoredSiteRosterIndexV1(artifact.sourceRoster));
  const tree = partTreeObjectsV1(authoredSiteRosterTreeV1(artifact.sourceRoster));
  // The roster's part tree nodes and module parts, each by its id.
  const rosterParts = [
    ...tree.nodes.map((node) => ({ partId: node.id, bytes: () => partTreeNodeBytesV1(node) })),
    ...tree.parts.map((part) => ({ partId: part.partId, bytes: () => part.bytes })),
  ].map(({ partId, bytes }) => {
    // The roster boundary already authenticated these immutable ids and bytes.
    let retained = ROSTER_PARTS.get(partId);
    if (retained === undefined) {
      retained = piece(bytes());
      ROSTER_PARTS.set(partId, retained);
      if (ROSTER_PARTS.size > 2048) ROSTER_PARTS.delete(ROSTER_PARTS.keys().next().value!);
    }
    return { partId, piece: retained };
  });
  const modules = Object.entries(artifact.serverModules).map(([key, source]) => ({
    key,
    piece: textPiece(source),
  }));
  const bytes = encoder.encode(
    JSON.stringify([
      DOMAIN,
      plan.id,
      artifact.sourceRoster.rosterId,
      roster.id,
      rosterParts.map((part) => [part.partId, part.piece.id]),
      modules.map((module) => [module.key, module.piece.id]),
    ]),
  );
  return {
    bytes,
    artifact,
    pieces: Object.freeze([
      ...new Map(
        [
          plan,
          ...rows,
          roster,
          ...rosterParts.map((part) => part.piece),
          ...modules.map((module) => module.piece),
        ].map((part) => [part.id, part]),
      ).values(),
    ]),
  };
}
export function encodeUiArtifactV1(value: UiArtifactV1): Uint8Array {
  const retained = encodeAdmitted(admitUiArtifactV1(value));
  const bytes = retained.bytes.slice();
  remember(bytes, retained);
  return bytes;
}
/** Pieces travel beside the carrier, including through accepted-history storage and recovery. */
export function uiArtifactPiecesV1(bytes: Uint8Array): readonly UiArtifactPieceV1[] {
  const retained = retainedOf(bytes);
  if (retained === undefined) throw new UiPlanError("reference", "artifact.pieces");
  return retained.pieces;
}
/** Bind a freshly loaded carrier to its explicitly loaded pieces before any layout or plan reader. */
export function bindUiArtifactPiecesV1(
  bytes: Uint8Array,
  pieces: readonly UiArtifactPieceV1[],
): void {
  if (!(bytes instanceof Uint8Array)) throw new UiPlanError("shape", "artifact.bytes");
  if (new Set(pieces.map((part) => part.id)).size !== pieces.length)
    throw new UiPlanError("shape", "artifact.pieces");
  const owned = pieces.map(admitUiArtifactPieceV1);
  // Do not use an older admitted value: this binding must prove these supplied bytes are complete.
  const retained: Retained = { bytes: bytes.slice(), pieces: Object.freeze(owned) };
  CARRIERS.set(bytes, retained);
  decodeRetained(retained);
  remember(bytes, retained);
}
function decodeRetained(retained: Retained): UiArtifactV1 {
  if (retained.artifact !== undefined) return retained.artifact;
  try {
    const [domain, planId, rosterId, rosterIndexId, rosterParts, modules] = JSON.parse(
      decoder.decode(retained.bytes),
    );
    if (domain !== DOMAIN) throw new UiPlanError("shape", "artifact.domain");
    const byId = new Map(retained.pieces.map((part) => [part.id, part]));
    const read = new Set<string>();
    const loadPiece = (id: string): UiArtifactPieceV1 => {
      read.add(id);
      const value = byId.get(id as `b3:${string}`);
      if (value === undefined) throw new UiPlanError("reference", `artifact.piece:${id}`);
      return value;
    };
    const load = (id: string): Uint8Array => loadPiece(id).bytes;
    const plan = decodeUiPlanPartsV1(loadPiece(planId), loadPiece);
    const indexBytes = load(rosterIndexId);
    const index = decodeAuthoredSiteRosterIndexV1(indexBytes);
    if (
      index.rosterId !== rosterId ||
      rosterId !== plan.sourceRosterId ||
      index.kind !== "project"
    ) {
      throw new UiPlanError("reference", "artifact.sourceRoster");
    }
    const rosterIds = new Map<string, string>(rosterParts);
    if (
      rosterParts.length !== rosterIds.size ||
      modules.length !== new Set(modules.map(([key]: [string, string]) => key)).size
    ) {
      throw new UiPlanError("shape", "artifact.noncanonical");
    }
    const named = authoredSiteRosterIndexEntriesV1(index, (id) => {
      const pieceId = rosterIds.get(id);
      return pieceId === undefined ? undefined : load(pieceId);
    });
    if (
      named.entries.length + named.nodeIds.length !== rosterIds.size ||
      named.entries.some((part) => !rosterIds.has(part.partId))
    ) {
      throw new UiPlanError("reference", "artifact.roster-parts");
    }
    // Resolve existence at admission; decode rows only when a renderer needs them.
    for (const id of rosterIds.values()) loadPiece(id);
    let roster: AuthoredSiteRoster | undefined;
    const artifact = Object.freeze({
      plan,
      get sourceRoster(): AuthoredSiteRoster {
        roster ??= validateAuthoredSiteRoster(
          decodeSourceAuthoredSiteRosterV1(indexBytes, (id) => load(rosterIds.get(id)!)),
        );
        return roster;
      },
      serverModules: admitServerModules(
        plan,
        Object.fromEntries(
          modules.map(([key, id]: [string, string]) => [key, pieceText(loadPiece(id))]),
        ),
      ),
    });
    if (read.size !== byId.size) throw new UiPlanError("shape", "artifact.unreferenced-piece");
    // Canonical metadata and module order are structural; roster row validation remains lazy.
    const canonical = encoder.encode(
      JSON.stringify([DOMAIN, planId, rosterId, rosterIndexId, rosterParts, modules]),
    );
    if (!sameBytes(canonical, retained.bytes))
      throw new UiPlanError("shape", "artifact.noncanonical");
    retained.artifact = artifact;
    return artifact;
  } catch (error) {
    if (error instanceof UiPlanError) throw error;
    throw new UiPlanError("shape", "artifact");
  }
}
export function decodeUiArtifactV1(bytes: Uint8Array): UiArtifactV1 {
  if (!(bytes instanceof Uint8Array)) throw new UiPlanError("shape", "artifact.bytes");
  const retained = retainedOf(bytes);
  if (retained === undefined) throw new UiPlanError("reference", "artifact.pieces");
  workCount(
    retained.artifact === undefined
      ? "program.ui-artifact-decode"
      : "program.ui-artifact-decode.reused",
  );
  return decodeRetained(retained);
}
export function uiArtifactImageEntriesV1(value: UiArtifactV1): readonly UiImageEntry[] {
  return uiArtifactImageEntriesFromBytesV1(encodeUiArtifactV1(value));
}
export function uiArtifactImageEntriesFromBytesV1(bytes: Uint8Array): readonly UiImageEntry[] {
  decodeUiArtifactV1(bytes);
  const retained = retainedOf(bytes)!;
  if (retained.entries === undefined) {
    const [, planId, , , , modules] = JSON.parse(decoder.decode(retained.bytes));
    // Entries name their owned pieces instead of holding byte copies: a retained carrier would
    // otherwise keep a second copy of every piece, which pieces shared across artifacts multiply.
    const parts = new Map(retained.pieces.map((piece) => [piece.id, piece]));
    retained.entries = [
      { key: UI_PLAN_ENTRY_KEY, piece: parts.get(planId)!, digest: planId },
      {
        key: UI_ARTIFACT_ENTRY_KEY,
        piece: null,
        digest: hashCanonicalId("b3:", retained.bytes),
      },
      ...retained.pieces.map((piece) => ({
        key: uiArtifactPieceEntryKeyV1(piece.id),
        piece,
        digest: piece.id,
      })),
      ...modules.map(([key, id]: [string, `b3:${string}`]) => ({
        key,
        piece: parts.get(id)!,
        digest: id,
      })),
    ];
  }
  // An owned piece's `bytes` is a detached copy, so each caller receives its own bytes.
  return retained.entries.map(({ key, piece, digest }) => ({
    key,
    bytes: piece === null ? retained.bytes.slice() : piece.bytes,
    digest,
  }));
}
