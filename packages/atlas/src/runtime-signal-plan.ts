import { isCanonicalId } from "@karst/crypto";
import { workCount, workObserved, workTimed } from "@karst/crypto/work";

import {
  refKey,
  validateCurrentClientRuntimePathV1,
  type CurrentClientRuntimePathV1,
} from "./current-client-application-plan";
import {
  certifiedSourceTargetV1,
  type CertifiedSourceTargetV1,
} from "./final-project-transition-codecs";
import { asReleaseImageId, type ReleaseImageId } from "./release-image";
import { validateAuthoredSiteAddress, type AuthoredSiteAddress } from "./authored-site-roster";
import type { SiteId, SlotId } from "./site-table";

export interface SignalOriginV1 {
  readonly originId: string; // image-local token, the first argument of `_$origin`
  readonly declarationSlot: SlotId; // slot body containing the call
  readonly declaration: AuthoredSiteAddress; // the declaration's roster row in this head
  readonly fingerprint: `b3:${string}` | null; // see below; null never transfers
  readonly transferable: boolean; // false for a function-argument (writable computed) signal
  readonly predecessor: // static half of the match, derived by the project service
    | { readonly kind: "preserved"; readonly originId: string; readonly declarationSlot: SlotId }
    | {
        readonly kind: "none";
        readonly reason:
          | "unmatched-target"
          | "explicit-policy-reset"
          | "kind-incompatible"
          | "state-incompatible"
          | "retained-chain-reset";
      };
}

export interface ChainLinkFactV1 {
  readonly declarationSlot: SlotId;
  readonly site: SiteId;
  readonly kind: "site" | "show" | "for" | "index";
  readonly placement: // the link's single-shot evidence
    | { readonly kind: "body" }
    | { readonly kind: "passed-children"; readonly receiversSingleShot: boolean }
    | {
        readonly kind: "unproved";
        readonly why:
          | "helper-function"
          | "callback"
          | "render-prop"
          | "children-helper"
          | "foreign-receiver";
      };
}

export interface UntaggedCreationV1 {
  readonly declarationSlot: SlotId;
  readonly site: AuthoredSiteAddress | null;
}

/**
 * What became of one predecessor placement's runtime path.
 *
 * THE PROBLEM IT SOLVES. `<Editor />` becomes `<Card><Editor /></Card>`. The
 * signal plan says the editor's origin is preserved and the new
 * `passed-children` placement is proved read-once, so nothing about the static
 * facts refuses the transfer — but the live chain moved from `s3` to `s3/s4`,
 * and the join key is (predecessor origin, TRANSLATED chain).
 * `applicationPlan.renames` cannot carry it: a rename pairs two runtime paths of
 * EQUAL length, because a DOM host that gains or loses a link really did move
 * under a new parent and must be disposed. A signal is not a DOM host; the
 * editor's state is the same state wherever the wrapper put it.
 *
 * RETIREMENT (`to: null`). A predecessor placement with no successor must not
 * keep its chain text either, because that text can coincide with a DIFFERENT
 * successor placement. App holds `<Editor />` at `s3`; the edit inserts a second
 * bare `<Editor />` above it, so the new `s3` is the NEW editor and `s4` the old
 * one. One-versus-two is ambiguous and nothing pairs, so without a retirement
 * row the draft filed under `s3` would transfer into the editor the author just
 * created. A retired `from` drops its captured source, and every chain beneath
 * it with it.
 *
 * SHAPE CONSTRAINT on a translation, enforced here so a malformed move cannot
 * decode. The subsequence of NON-`site` links (`show`, `for`, `index`) of `from`
 * and of `to` must agree in count and, pairwise in order, in kind and (for
 * `show`) branch. Inserted or removed links may therefore only be plain `site`
 * links, which carry no runtime tail: every dynamic link in `to` gets its key or
 * ordinal from the matching dynamic link of the predecessor chain, and none is
 * invented. A translation MAY be equal-length (`s3` -> `s4`): the application
 * plan carries such a pair only for a certified `preserve` row, and an ordinary
 * edit preserves no row inside the edited declaration.
 *
 * The plan also permits an identity translation ending in `for`: it positively
 * certifies a corresponding list placement. Missing observations produce no
 * such row and must never authorize native list reuse.
 */
export interface ChainMoveV1 {
  /** Root-anchored predecessor path. */
  readonly from: CurrentClientRuntimePathV1;
  /** Root-anchored successor path, or `null` when the placement is retired. */
  readonly to: CurrentClientRuntimePathV1 | null;
}

/**
 * One row per predecessor binding path at most. The linker bounds the walk that
 * mints those paths at 4096 site nodes and a node emits at most two patterns,
 * so 8192 paths can exist. A larger table is a producer defect rather than a
 * bigger project, so it fails closed here.
 */
export const RUNTIME_SIGNAL_PLAN_MAX_MOVES = 8192;

/**
 * The project service derives this from verified accepted history and the actual
 * emitted output; raw V2 correspondence never reaches the client.
 */
export interface RuntimeSignalPlanV1 {
  readonly revision: 1;
  readonly sourceTarget: CertifiedSourceTargetV1; // equals manifest.sourceTarget
  readonly imageId: ReleaseImageId; // equals manifest.imageId
  readonly predecessorImageId: ReleaseImageId | null; // equals the patch manifest's; null when cold
  readonly origins: readonly SignalOriginV1[]; // one per tagged createSignal, canonical order
  readonly links: readonly ChainLinkFactV1[]; // one per emitted site
  readonly untagged: readonly UntaggedCreationV1[]; // feeds the `untagged-creation` reset reason
  /** Chain-move translations and retirements, canonical order; empty when cold. */
  readonly moves: readonly ChainMoveV1[];
}

const B3_HASH = (value: unknown): value is `b3:${string}` => isCanonicalId("b3:", value);
const SITE_ID = /^s(?:0|[1-9][0-9]*)$/;
const PREDECESSOR_NONE_REASONS = new Set([
  "unmatched-target",
  "explicit-policy-reset",
  "kind-incompatible",
  "state-incompatible",
  "retained-chain-reset",
]);
const LINK_KINDS = new Set(["site", "show", "for", "index"]);
const UNPROVED_WHY = new Set([
  "helper-function",
  "callback",
  "render-prop",
  "children-helper",
  "foreign-receiver",
]);

function ownSlot(value: unknown, at: string): SlotId {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${at} is invalid`);
  return value;
}

function ownOriginId(value: unknown, at: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 64 ||
    value.includes("\0")
  ) {
    throw new TypeError(`${at} must be a non-empty string of at most 64 characters with no NUL`);
  }
  return value;
}

function ownOptionalSite(
  value: AuthoredSiteAddress | null,
  at: string,
  rosterId: string,
): AuthoredSiteAddress | null {
  if (value === null) return null;
  const site = validateAuthoredSiteAddress(value);
  if (site.rosterId !== rosterId) {
    throw new TypeError(`${at} does not belong to the source target roster`);
  }
  return site;
}

function ownPredecessor(
  value: SignalOriginV1["predecessor"],
  at: string,
  predecessorImageId: ReleaseImageId | null,
  fingerprint: `b3:${string}` | null,
): SignalOriginV1["predecessor"] {
  if (value === null || typeof value !== "object") throw new TypeError(`${at} must be an object`);
  if (value.kind === "preserved") {
    if (predecessorImageId === null) {
      throw new TypeError(`${at} is preserved but predecessorImageId is null`);
    }
    if (fingerprint === null) {
      throw new TypeError(`${at} is preserved but fingerprint is null`);
    }
    return Object.freeze({
      kind: "preserved" as const,
      originId: ownOriginId(value.originId, `${at}.originId`),
      declarationSlot: ownSlot(value.declarationSlot, `${at}.declarationSlot`),
    });
  }
  if (value.kind === "none") {
    if (typeof value.reason !== "string" || !PREDECESSOR_NONE_REASONS.has(value.reason)) {
      throw new TypeError(`${at}.reason is invalid`);
    }
    return Object.freeze({
      kind: "none" as const,
      reason: value.reason as (SignalOriginV1["predecessor"] & { readonly kind: "none" })["reason"],
    });
  }
  throw new TypeError(`${at}.kind must be preserved or none`);
}

function ownOrigin(
  value: SignalOriginV1,
  index: number,
  sourceTarget: CertifiedSourceTargetV1,
  predecessorImageId: ReleaseImageId | null,
): SignalOriginV1 {
  const at = `origins[${index}]`;
  const originId = ownOriginId(value.originId, `${at}.originId`);
  const declarationSlot = ownSlot(value.declarationSlot, `${at}.declarationSlot`);
  const declaration = validateAuthoredSiteAddress(value.declaration);
  if (declaration.rosterId !== sourceTarget.rosterId) {
    throw new TypeError(`${at}.declaration does not belong to the source target roster`);
  }
  if (value.fingerprint !== null && !B3_HASH(value.fingerprint)) {
    throw new TypeError(`${at}.fingerprint must be null or a canonical b3 id`);
  }
  const fingerprint = value.fingerprint;
  if (typeof value.transferable !== "boolean") {
    throw new TypeError(`${at}.transferable must be a boolean`);
  }
  const predecessor = ownPredecessor(
    value.predecessor,
    `${at}.predecessor`,
    predecessorImageId,
    fingerprint,
  );
  return Object.freeze({
    originId,
    declarationSlot,
    declaration,
    fingerprint,
    transferable: value.transferable,
    predecessor,
  });
}

function ownPlacement(
  value: ChainLinkFactV1["placement"],
  at: string,
): ChainLinkFactV1["placement"] {
  if (value === null || typeof value !== "object") throw new TypeError(`${at} must be an object`);
  if (value.kind === "body") return Object.freeze({ kind: "body" as const });
  if (value.kind === "passed-children") {
    if (typeof value.receiversSingleShot !== "boolean") {
      throw new TypeError(`${at}.receiversSingleShot must be a boolean`);
    }
    return Object.freeze({
      kind: "passed-children" as const,
      receiversSingleShot: value.receiversSingleShot,
    });
  }
  if (value.kind === "unproved") {
    if (typeof value.why !== "string" || !UNPROVED_WHY.has(value.why)) {
      throw new TypeError(`${at}.why is invalid`);
    }
    return Object.freeze({
      kind: "unproved" as const,
      why: value.why as (ChainLinkFactV1["placement"] & { readonly kind: "unproved" })["why"],
    });
  }
  throw new TypeError(`${at}.kind must be body, passed-children, or unproved`);
}

function ownLink(value: ChainLinkFactV1, index: number): ChainLinkFactV1 {
  const at = `links[${index}]`;
  const declarationSlot = ownSlot(value.declarationSlot, `${at}.declarationSlot`);
  if (typeof value.site !== "string" || !SITE_ID.test(value.site)) {
    throw new TypeError(`${at}.site must be a canonical sN token`);
  }
  if (typeof value.kind !== "string" || !LINK_KINDS.has(value.kind)) {
    throw new TypeError(`${at}.kind is invalid`);
  }
  const placement = ownPlacement(value.placement, `${at}.placement`);
  return Object.freeze({
    declarationSlot,
    site: value.site,
    kind: value.kind as ChainLinkFactV1["kind"],
    placement,
  });
}

function ownUntagged(
  value: UntaggedCreationV1,
  index: number,
  rosterId: string,
): UntaggedCreationV1 {
  const at = `untagged[${index}]`;
  return Object.freeze({
    declarationSlot: ownSlot(value.declarationSlot, `${at}.declarationSlot`),
    site: ownOptionalSite(value.site, `${at}.site`, rosterId),
  });
}

/** The `show`/`for`/`index` links of a path, in order. `site` links carry no runtime tail. */
function dynamicLinks(
  path: CurrentClientRuntimePathV1,
): readonly CurrentClientRuntimePathV1[number][] {
  return path.filter((link) => link.kind !== "site");
}

function ownMove(value: ChainMoveV1, index: number): ChainMoveV1 {
  const at = `moves[${index}]`;
  const from = validateCurrentClientRuntimePathV1(value.from, `${at}.from`);
  // A retirement names no successor path, so neither the shape constraint nor
  // the identical-path refusal applies to it.
  if (value.to === null) return Object.freeze({ from, to: null });
  const to = validateCurrentClientRuntimePathV1(value.to, `${at}.to`);
  if (JSON.stringify(from) === JSON.stringify(to) && from.at(-1)?.kind !== "for") {
    throw new TypeError(`${at} does not move its path`);
  }
  const before = dynamicLinks(from);
  const after = dynamicLinks(to);
  if (
    before.length !== after.length ||
    before.some((link, at2) => {
      const next = after[at2]!;
      return (
        link.kind !== next.kind ||
        (link.kind === "show" && next.kind === "show" && link.branch !== next.branch)
      );
    })
  ) {
    throw new TypeError(`${at} changes a dynamic chain link`);
  }
  return Object.freeze({ from, to });
}

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const siteKeyOrEmpty = (site: AuthoredSiteAddress | null): string =>
  site === null ? "" : refKey(site);
const originKey = (row: SignalOriginV1): string => `${row.declarationSlot}\0${row.originId}`;
const linkKey = (row: ChainLinkFactV1): string => `${row.declarationSlot}\0${row.site}`;
const untaggedKey = (row: UntaggedCreationV1): string =>
  `${row.declarationSlot}\0${siteKeyOrEmpty(row.site)}`;
const moveKey = (row: ChainMoveV1): string =>
  `${JSON.stringify(row.from)}\0${row.to === null ? "" : JSON.stringify(row.to)}`;

/** Normalizes a runtime signal plan; counted per call with its row total. */
export function runtimeSignalPlanV1(value: RuntimeSignalPlanV1): RuntimeSignalPlanV1 {
  const plan = workTimed("program.normalize-signal-plan", () => ownRuntimeSignalPlanV1(value));
  if (workObserved()) {
    workCount(
      "program.normalize-signal-plan.rows",
      plan.origins.length + plan.links.length + plan.untagged.length + plan.moves.length,
    );
  }
  return plan;
}

function ownRuntimeSignalPlanV1(value: RuntimeSignalPlanV1): RuntimeSignalPlanV1 {
  if (
    value.revision !== 1 ||
    !Array.isArray(value.origins) ||
    !Array.isArray(value.links) ||
    !Array.isArray(value.untagged) ||
    !Array.isArray(value.moves)
  ) {
    throw new TypeError("runtime signal plan is malformed");
  }
  const sourceTarget = certifiedSourceTargetV1(value.sourceTarget);
  const imageId = asReleaseImageId(value.imageId);
  const predecessorImageId =
    value.predecessorImageId === null ? null : asReleaseImageId(value.predecessorImageId);
  if ((sourceTarget.correspondenceId === undefined) !== (predecessorImageId === null)) {
    throw new TypeError("runtime signal plan predecessor differs from source target");
  }

  const origins = value.origins.map((row, index) =>
    ownOrigin(row, index, sourceTarget, predecessorImageId),
  );
  origins.sort((left, right) => compare(originKey(left), originKey(right)));
  if (
    origins.some((row, index) => index > 0 && originKey(row) === originKey(origins[index - 1]!))
  ) {
    throw new TypeError("runtime signal plan origin is duplicated");
  }

  const links = value.links.map((row, index) => ownLink(row, index));
  links.sort((left, right) => compare(linkKey(left), linkKey(right)));
  if (links.some((row, index) => index > 0 && linkKey(row) === linkKey(links[index - 1]!))) {
    throw new TypeError("runtime signal plan link is duplicated");
  }

  const untagged = value.untagged.map((row, index) =>
    ownUntagged(row, index, sourceTarget.rosterId),
  );
  untagged.sort((left, right) => compare(untaggedKey(left), untaggedKey(right)));
  if (
    untagged.some(
      (row, index) => index > 0 && untaggedKey(row) === untaggedKey(untagged[index - 1]!),
    )
  ) {
    throw new TypeError("runtime signal plan untagged creation is duplicated");
  }

  // A cold plan has no predecessor chain to translate, so a move on one is a
  // wiring contradiction rather than a harmless extra row.
  if (predecessorImageId === null && value.moves.length > 0) {
    throw new TypeError("opening runtime signal plan carries chain moves");
  }
  if (value.moves.length > RUNTIME_SIGNAL_PLAN_MAX_MOVES) {
    throw new TypeError("runtime signal plan chain moves exceed their bound");
  }
  const moves = value.moves.map((row, index) => ownMove(row, index));
  moves.sort((left, right) => compare(moveKey(left), moveKey(right)));
  // One predecessor path translates ONE way. Two rows sharing a `from` would
  // make the client's longest-prefix selection depend on row order.
  if (
    moves.some(
      (row, index) =>
        index > 0 && JSON.stringify(row.from) === JSON.stringify(moves[index - 1]!.from),
    )
  ) {
    throw new TypeError("runtime signal plan chain move source is duplicated");
  }

  return Object.freeze({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    origins: Object.freeze(origins),
    links: Object.freeze(links),
    untagged: Object.freeze(untagged),
    moves: Object.freeze(moves),
  });
}

/**
 * A plan with no origins, links or facts. No production producer uses it: the
 * service derives every delivered plan (`deriveRuntimeSignalPlanV1`). It builds
 * a valid manifest field for fixtures whose subject is not signal continuity.
 */
export function emptyRuntimeSignalPlanV1(
  sourceTarget: CertifiedSourceTargetV1,
  imageId: ReleaseImageId,
  predecessorImageId: ReleaseImageId | null,
): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId,
    predecessorImageId,
    origins: [],
    links: [],
    untagged: [],
    moves: [],
  });
}

/**
 * Static half of the single-shot rule
 * (`docs/specs/client-delivery.md#runtime-signal-continuity`): `index` links are never single-shot
 * because their discriminator is a position. The `for` link's native occurrence
 * lifetime is established at runtime and is not decided here.
 */
export function isSingleShotLink(link: ChainLinkFactV1): boolean {
  if (link.kind === "index") return false;
  return (
    link.placement.kind === "body" ||
    (link.placement.kind === "passed-children" && link.placement.receiversSingleShot)
  );
}
