/** Canonical owner parts of an admitted, deeply immutable UI plan. */
import { hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import type { AuthoredSiteRef } from "./authored-site-roster";
import type { UiPlanV1, UiRegionV1, UiRouteV1, UiSiteV1, UiSlotV1 } from "./ui-plan";

type UiArtifactPieceV1 = Readonly<{ id: `b3:${string}`; bytes: Uint8Array }>;
const encoder = new TextEncoder();
const JSON_PIECES = new Map<string, UiArtifactPieceV1>();
/**
 * Plan index pieces, kept apart from the module parts: an index names every row, so nearly every
 * plan has a new one, and each is about as large as the plan's row ids. Under the module parts'
 * bound of 2048 they would accumulate one per edit.
 */
const INDEX_PIECES = new Map<string, UiArtifactPieceV1>();
const INDEX_PIECE_LIMIT = 16;
const INDEXES = new WeakMap<
  UiPlanV1,
  Readonly<{ index: UiArtifactPieceV1; rows: readonly UiArtifactPieceV1[] }>
>();
function jsonPiece(value: unknown, pieces = JSON_PIECES, limit = 2048): UiArtifactPieceV1 {
  const text = JSON.stringify(value);
  const known = pieces.get(text);
  if (known !== undefined) return known;
  const bytes = encoder.encode(text);
  workCount("program.ui-artifact.piece-encoded");
  workCount("program.ui-artifact.piece-bytes", bytes.length);
  const piece = Object.freeze({
    id: hashCanonicalId("b3:", bytes),
    get bytes() {
      return bytes.slice();
    },
  });
  pieces.set(text, piece);
  if (pieces.size > limit) pieces.delete(pieces.keys().next().value!);
  return piece;
}
function modulePath(ref: AuthoredSiteRef): string {
  return ref.container.kind === "module"
    ? ref.container.modulePath
    : ref.container.declaration.modulePath;
}
const PLAN_PARTS = new Map<string, { rows: unknown; piece: UiArtifactPieceV1 }>();
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && sameValue(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}
export function localPlanValue(
  value: unknown,
  browserEntryKey: string | undefined,
  replacement: unknown,
): unknown {
  if (Array.isArray(value))
    return value.map((item) => localPlanValue(item, browserEntryKey, replacement));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "entryKey" && item === browserEntryKey
        ? replacement
        : localPlanValue(item, browserEntryKey, replacement),
    ]),
  );
}
/** The admitted rows of one plan part, in plan order. */
export interface UiPlanPartGroupV1 {
  readonly sites: readonly UiSiteV1[];
  readonly slots: readonly UiSlotV1[];
  readonly regions: readonly UiRegionV1[];
  readonly routes: readonly UiRouteV1[];
}
const GROUPS = new WeakMap<UiPlanV1, readonly UiPlanPartGroupV1[]>();
/** Admitted rows are deeply frozen; each keeps its part value for the browser entry key it was taken under. */
const NORMALIZED = new WeakMap<
  object,
  { readonly browserEntryKey: string | undefined; readonly value: unknown }
>();
/** Only changing a browser module URL must not rewrite every client site's plan part. */
function planRows(plan: UiPlanV1): readonly UiArtifactPieceV1[] {
  const groups = new Map<
    string,
    {
      sites: unknown[];
      slots: unknown[];
      regions: unknown[];
      routes: unknown[];
      admitted: {
        sites: UiSiteV1[];
        slots: UiSlotV1[];
        regions: UiRegionV1[];
        routes: UiRouteV1[];
      };
    }
  >();
  const group = (path: string) => {
    let value = groups.get(path);
    if (value === undefined)
      groups.set(
        path,
        (value = {
          sites: [],
          slots: [],
          regions: [],
          routes: [],
          admitted: { sites: [], slots: [], regions: [], routes: [] },
        }),
      );
    return value;
  };
  const normalize = (value: object): unknown => {
    const known = NORMALIZED.get(value);
    if (known !== undefined && known.browserEntryKey === plan.browserEntryKey) return known.value;
    const normalized = localPlanValue(value, plan.browserEntryKey, "$browser");
    NORMALIZED.set(value, { browserEntryKey: plan.browserEntryKey, value: normalized });
    return normalized;
  };
  for (const row of plan.sites) {
    const part = group(modulePath(row.site));
    part.sites.push(normalize(row));
    part.admitted.sites.push(row);
  }
  for (const row of plan.slots) {
    const part = group(modulePath(row.site));
    part.slots.push(normalize(row));
    part.admitted.slots.push(row);
  }
  for (const row of plan.regions) {
    const part = group(modulePath(row.site));
    part.regions.push(normalize(row));
    part.admitted.regions.push(row);
  }
  // Component-less route levels belong to the entry owner; their complete values still
  // invalidate that owner's part when Router metadata changes independently of source sites.
  const entryOwner = plan.entry.server.declarationSlot.slice(
    0,
    plan.entry.server.declarationSlot.lastIndexOf("#"),
  );
  for (const row of plan.routes ?? []) {
    const part = group(row.component === null ? entryOwner : modulePath(row.component));
    part.routes.push(row);
    part.admitted.routes.push(row);
  }
  const sorted = [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  GROUPS.set(
    plan,
    Object.freeze(
      sorted.map(([, { admitted }]) =>
        Object.freeze({
          sites: Object.freeze(admitted.sites),
          slots: Object.freeze(admitted.slots),
          regions: Object.freeze(admitted.regions),
          routes: Object.freeze(admitted.routes),
        }),
      ),
    ),
  );
  return sorted.map(([path, { admitted: _admitted, ...rows }]) => {
    const prior = PLAN_PARTS.get(path);
    if (prior !== undefined && sameValue(prior.rows, rows)) return prior.piece;
    const part = jsonPiece(["ui-plan-module-v1", path, rows]);
    PLAN_PARTS.delete(path);
    PLAN_PARTS.set(path, { rows, piece: part });
    if (PLAN_PARTS.size > 2048) PLAN_PARTS.delete(PLAN_PARTS.keys().next().value!);
    return part;
  });
}
/** Callers must pass the program owner's admitted immutable plan. */
export function uiPlanPartsV1(
  plan: UiPlanV1,
): Readonly<{ index: UiArtifactPieceV1; rows: readonly UiArtifactPieceV1[] }> {
  const known = INDEXES.get(plan);
  if (known !== undefined) return known;
  const { sites: _sites, slots: _slots, regions: _regions, routes, ...fields } = plan;
  const metadata = { ...fields, ...(routes === undefined ? {} : { routes: [] }) };
  const rows = Object.freeze(planRows(plan));
  const value = Object.freeze({
    index: jsonPiece(
      ["ui-plan-index-v1", metadata, rows.map((row) => row.id)],
      INDEX_PIECES,
      INDEX_PIECE_LIMIT,
    ),
    rows,
  });
  INDEXES.set(plan, value);
  return value;
}

/** The admitted rows of each part of `uiPlanPartsV1(plan).rows`, when this module derived them. */
export function uiPlanPartGroupsV1(plan: UiPlanV1): readonly UiPlanPartGroupV1[] | undefined {
  return GROUPS.get(plan);
}

/** The UI carrier decoder already owns these exact pieces and their admitted plan. */
export function retainUiPlanPartsV1(
  plan: UiPlanV1,
  index: UiArtifactPieceV1,
  rows: readonly UiArtifactPieceV1[],
): void {
  INDEXES.set(plan, Object.freeze({ index, rows: Object.freeze([...rows]) }));
}
