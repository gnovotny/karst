/**
 * SSR bootstrap protocol (`docs/specs/client-delivery.md#server-rendering`).
 * Closed records exchanged between the gateway/host and the browser to hand off a rendered
 * document to hydration. It also owns the document bootstrap `ProjectBrowserBootstrapV1`
 * (revision 2), whose optional `selection` names the exact release a document was issued for, and
 * the host-authorized exact reload-target exchange.
 *
 * These types describe the shell grant a host issues before rendering, the terminal witness (or
 * refusal) it issues after, and the pre-render failure record. A witness/refusal binds to its
 * grant only through `grantDigest`, never by re-sending scope material, so possessing an
 * `attemptId` or `releaseImageId` grants nothing on its own.
 */
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import {
  copyClientDiagnosticParams,
  isReleaseImageId,
  type ClientDiagnosticParams,
  type ReleaseImageId,
} from "@karst/atlas";

import {
  ownProjectBrowserBoundsV1,
  ownProjectBrowserClientIdV1,
  ownProjectBrowserCursorV1,
  ownProjectBrowserOriginV1,
  ownProjectBrowserPathsV1,
  ownProjectBrowserPublicEnvironmentV1,
  ownProjectBrowserReleaseV1,
  ownProjectBrowserServerSideV1,
  type ProjectBrowserBoundsV1,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserPathsV1,
  type ProjectBrowserPublicEnvironmentV1,
  type ProjectBrowserReleaseV1,
} from "./project-browser-protocol";

export type BootstrapAttemptIdV1 = `pba1_${string}`;

export const PROJECT_BOOTSTRAP_ATTEMPT_HEADER = "x-karst-bootstrap-attempt";

/**
 * The browser hydrates the whole root once, from one native render — the grant schema
 * spells `renderId` as the closed literal `"t"`, not an arbitrary per-render tag. Exported so
 * producers/tests share the one legal value instead of repeating the literal.
 */
export const BOOTSTRAP_RENDER_ID_V1 = "t";

/** Exact declaration/occurrence reference for a boundary — never derived from DOM position. */
export interface BootstrapBoundaryV1 {
  readonly declarationSlot: string;
  readonly siteId: string;
}

export interface BootstrapRouteV1 {
  readonly pathname: string;
  readonly search: string;
  readonly routeId: string | null;
}

export interface BootstrapHydrationV1 {
  readonly renderId: typeof BOOTSTRAP_RENDER_ID_V1;
  readonly clientOnlySlots: readonly string[];
  readonly derivedRegions: readonly BootstrapBoundaryV1[];
}

export interface BootstrapShellGrantV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-shell-grant";
  readonly attemptId: BootstrapAttemptIdV1;
  readonly browserClientId: ProjectBrowserClientIdV1;
  readonly release: ProjectBrowserReleaseV1;
  readonly cursor: ProjectBrowserCursorV1;
  /**
   * The server release image the host pinned for `release.versionId`. It is not the client
   * revision's image (the cold module hash); the browser binds its install to `release`.
   */
  readonly releaseImageId: ReleaseImageId;
  readonly uiPlanDigest: `b3:${string}`;
  /** Opaque digest; carries no scope material. */
  readonly clientScopeEpoch: `cse1_b3:${string}`;
  readonly route: BootstrapRouteV1;
  readonly hydration: BootstrapHydrationV1;
}

/**
 * What the terminal witness completes. Either is document completion (the gateway's retention starts).
 *
 *  - `complete`: every section was written; `failedBoundaries` are the failed fragments.
 *  - `deadline` (render deadline after the shell): the host abandoned the render. `failedBoundaries` are
 *    the failed fragments and every section still pending; the browser's terminal guard
 *    rejects each pending record (`_$HY.fr.reject`), so those sections take the ordinary
 *    failed-fragment path, and the browser reports their recovery.
 */
export type BootstrapWitnessOutcomeV1 = "complete" | "deadline";

export interface BootstrapTerminalWitnessV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-terminal-witness";
  readonly attemptId: BootstrapAttemptIdV1;
  readonly grantDigest: `b3:${string}`;
  readonly outcome: BootstrapWitnessOutcomeV1;
  readonly failedBoundaries: readonly BootstrapBoundaryV1[];
}

/**
 * Refusal record (`data-bootstrap-refusal`): the host stopped the render after the
 * shell, and the streamed document ends with this record in place of a witness. It is never a
 * completion witness. `diagnostic` is KST_SSR_REFUSED_AFTER_SHELL with the refusing code as its `cause` param;
 * `boundary` is the refused section's plan region when known.
 */
export interface BootstrapRefusalRecordV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-refusal";
  readonly attemptId: BootstrapAttemptIdV1;
  readonly grantDigest: `b3:${string}`;
  readonly diagnostic: BootstrapDiagnosticV1;
  readonly boundary: BootstrapBoundaryV1 | null;
}

/** Pre-render failure: no grant/witness exist yet, so it carries selection directly. */
export interface BootstrapFailureV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-failure";
  readonly attemptId: BootstrapAttemptIdV1;
  readonly cursor: ProjectBrowserCursorV1;
  readonly release: ProjectBrowserReleaseV1;
  readonly diagnostic: BootstrapDiagnosticV1;
}

export interface BootstrapDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repairId: string;
  readonly params: ClientDiagnosticParams;
}

const ATTEMPT_ID = /^pba1_[0-9a-f]{32}$/;
const BROWSER_CLIENT_ID = /^pbc1_[0-9a-f]{32}$/;
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;
const HEX = "0123456789abcdef";

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += HEX[byte >> 4]! + HEX[byte & 15]!;
  return out;
}

/**
 * Mint a fresh attempt id from an injected 16-byte random source — the browser's
 * `crypto.getRandomValues` or node's `randomBytes`, supplied by the caller so this browser-safe
 * module never imports `node:crypto` itself. Same shape as the `pbc1_` client-id mint
 * (`project-browser-service.ts`).
 */
export function mintBootstrapAttemptId(
  randomBytes: (length: number) => Uint8Array,
): BootstrapAttemptIdV1 {
  const bytes = randomBytes(16);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 16) {
    throw new RangeError("bootstrap attempt id random source must return 16 bytes");
  }
  return `pba1_${toHex(bytes)}` as BootstrapAttemptIdV1;
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  const allowed = new Set(required);
  for (const key of Object.keys(record))
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  for (const key of required)
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  return record;
}

function ownNonEmptyString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} must be a non-empty string`);
  return value;
}

export function ownBootstrapAttemptIdV1(value: unknown): BootstrapAttemptIdV1 {
  if (typeof value !== "string" || !ATTEMPT_ID.test(value))
    throw new TypeError("bootstrap attempt id is invalid");
  return value as BootstrapAttemptIdV1;
}

function ownBrowserClientId(value: unknown, at: string): ProjectBrowserClientIdV1 {
  if (typeof value !== "string" || !BROWSER_CLIENT_ID.test(value))
    throw new TypeError(`${at} is invalid`);
  return value as ProjectBrowserClientIdV1;
}

function ownReleaseImageId(value: unknown, at: string): ReleaseImageId {
  if (!isReleaseImageId(value)) throw new TypeError(`${at} is invalid`);
  return value;
}

function ownDigest(value: unknown, at: string): `b3:${string}` {
  if (typeof value !== "string" || !isCanonicalId("b3:", value))
    throw new TypeError(`${at} is invalid`);
  return value as `b3:${string}`;
}

function ownClientScopeEpoch(value: unknown, at: string): `cse1_b3:${string}` {
  if (typeof value !== "string" || !isCanonicalId("cse1_b3:", value))
    throw new TypeError(`${at} is invalid`);
  return value as `cse1_b3:${string}`;
}

export function ownBootstrapBoundaryV1(
  value: unknown,
  at = "bootstrap boundary",
): BootstrapBoundaryV1 {
  const record = exactRecord(value, ["declarationSlot", "siteId"], at);
  return Object.freeze({
    declarationSlot: ownNonEmptyString(record.declarationSlot, `${at}.declarationSlot`),
    siteId: ownNonEmptyString(record.siteId, `${at}.siteId`),
  });
}

function ownBoundaryList(value: unknown, at: string): readonly BootstrapBoundaryV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  const boundaries = value.map((entry, index) => ownBootstrapBoundaryV1(entry, `${at}[${index}]`));
  const seen = new Set<string>();
  for (const boundary of boundaries) {
    const key = `${boundary.declarationSlot}\u0000${boundary.siteId}`;
    if (seen.has(key)) throw new TypeError(`${at} contains a duplicate boundary`);
    seen.add(key);
  }
  return Object.freeze(boundaries);
}

function ownRoute(value: unknown): BootstrapRouteV1 {
  const at = "bootstrap shell grant.route";
  const record = exactRecord(value, ["pathname", "search", "routeId"], at);
  if (
    typeof record.pathname !== "string" ||
    !record.pathname.startsWith("/") ||
    record.pathname.includes("?") ||
    record.pathname.includes("#")
  ) {
    throw new TypeError(`${at}.pathname is invalid`);
  }
  if (
    typeof record.search !== "string" ||
    (record.search !== "" && !record.search.startsWith("?")) ||
    record.search.includes("#")
  ) {
    throw new TypeError(`${at}.search is invalid`);
  }
  if (
    record.routeId !== null &&
    (typeof record.routeId !== "string" || record.routeId.length === 0)
  ) {
    throw new TypeError(`${at}.routeId is invalid`);
  }
  return Object.freeze({
    pathname: record.pathname,
    search: record.search,
    routeId: record.routeId as string | null,
  });
}

function ownHydration(value: unknown): BootstrapHydrationV1 {
  const at = "bootstrap shell grant.hydration";
  const record = exactRecord(value, ["renderId", "clientOnlySlots", "derivedRegions"], at);
  if (record.renderId !== BOOTSTRAP_RENDER_ID_V1) throw new TypeError(`${at}.renderId is invalid`);
  if (!Array.isArray(record.clientOnlySlots))
    throw new TypeError(`${at}.clientOnlySlots must be an array`);
  const seenSlots = new Set<string>();
  const clientOnlySlots = Object.freeze(
    record.clientOnlySlots.map((slot, index) => {
      const owned = ownNonEmptyString(slot, `${at}.clientOnlySlots[${index}]`);
      if (seenSlots.has(owned))
        throw new TypeError(`${at}.clientOnlySlots contains a duplicate slot`);
      seenSlots.add(owned);
      return owned;
    }),
  );
  const derivedRegions = ownBoundaryList(record.derivedRegions, `${at}.derivedRegions`);
  return Object.freeze({ renderId: BOOTSTRAP_RENDER_ID_V1, clientOnlySlots, derivedRegions });
}

export function ownBootstrapShellGrantV1(value: unknown): BootstrapShellGrantV1 {
  const at = "bootstrap shell grant";
  const record = exactRecord(
    value,
    [
      "revision",
      "kind",
      "attemptId",
      "browserClientId",
      "release",
      "cursor",
      "releaseImageId",
      "uiPlanDigest",
      "clientScopeEpoch",
      "route",
      "hydration",
    ],
    at,
  );
  if (record.revision !== 1 || record.kind !== "bootstrap-shell-grant")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-shell-grant",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    browserClientId: ownBrowserClientId(record.browserClientId, `${at}.browserClientId`),
    release: ownProjectBrowserReleaseV1(record.release),
    cursor: ownProjectBrowserCursorV1(record.cursor),
    releaseImageId: ownReleaseImageId(record.releaseImageId, `${at}.releaseImageId`),
    uiPlanDigest: ownDigest(record.uiPlanDigest, `${at}.uiPlanDigest`),
    clientScopeEpoch: ownClientScopeEpoch(record.clientScopeEpoch, `${at}.clientScopeEpoch`),
    route: ownRoute(record.route),
    hydration: ownHydration(record.hydration),
  });
}

export function ownBootstrapTerminalWitnessV1(value: unknown): BootstrapTerminalWitnessV1 {
  const at = "bootstrap terminal witness";
  const record = exactRecord(
    value,
    ["revision", "kind", "attemptId", "grantDigest", "outcome", "failedBoundaries"],
    at,
  );
  if (
    record.revision !== 1 ||
    record.kind !== "bootstrap-terminal-witness" ||
    (record.outcome !== "complete" && record.outcome !== "deadline")
  ) {
    throw new TypeError(`${at} identity is invalid`);
  }
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-terminal-witness",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    grantDigest: ownDigest(record.grantDigest, `${at}.grantDigest`),
    outcome: record.outcome,
    failedBoundaries: ownBoundaryList(record.failedBoundaries, `${at}.failedBoundaries`),
  });
}

function ownBootstrapDiagnosticV1(value: unknown, at: string): BootstrapDiagnosticV1 {
  const record = exactRecord(value, ["code", "fault", "repairId", "params"], at);
  const params = copyClientDiagnosticParams(record.params);
  if (
    typeof record.code !== "string" ||
    !DIAGNOSTIC_CODE.test(record.code) ||
    (record.fault !== "user" && record.fault !== "system") ||
    typeof record.repairId !== "string" ||
    record.repairId.length === 0 ||
    params === undefined
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    code: record.code,
    fault: record.fault,
    repairId: record.repairId,
    params,
  });
}

export function ownBootstrapRefusalRecordV1(value: unknown): BootstrapRefusalRecordV1 {
  const at = "bootstrap refusal record";
  const record = exactRecord(
    value,
    ["revision", "kind", "attemptId", "grantDigest", "diagnostic", "boundary"],
    at,
  );
  if (record.revision !== 1 || record.kind !== "bootstrap-refusal")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-refusal",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    grantDigest: ownDigest(record.grantDigest, `${at}.grantDigest`),
    diagnostic: ownBootstrapDiagnosticV1(record.diagnostic, `${at}.diagnostic`),
    boundary:
      record.boundary === null ? null : ownBootstrapBoundaryV1(record.boundary, `${at}.boundary`),
  });
}

export function ownBootstrapFailureV1(value: unknown): BootstrapFailureV1 {
  const at = "bootstrap failure";
  const record = exactRecord(
    value,
    ["revision", "kind", "attemptId", "cursor", "release", "diagnostic"],
    at,
  );
  if (record.revision !== 1 || record.kind !== "bootstrap-failure")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-failure",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    cursor: ownProjectBrowserCursorV1(record.cursor),
    release: ownProjectBrowserReleaseV1(record.release),
    diagnostic: ownBootstrapDiagnosticV1(record.diagnostic, `${at}.diagnostic`),
  });
}

const encoder = new TextEncoder();

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * Canonical digest binding a witness or refusal to the exact shell grant it answers: key-sorted
 * JSON over the grant, hashed with the browser-safe BLAKE3 binding (no WebAssembly) — same recipe
 * as `pin-policy.ts`'s `canonicalPolicyJson`/`policyRefOf`. Synchronous so callers on either side
 * of the wire can compute it inline.
 *
 * Re-validates through {@link ownBootstrapShellGrantV1} first, so the digest is always taken over
 * a structurally closed grant — a caller cannot smuggle an extra key or a malformed field into the
 * hashed bytes merely by constructing (rather than parsing) its argument, which would otherwise
 * let two callers agree on a digest neither side's validator would accept off the wire.
 */
export function grantDigest(grant: BootstrapShellGrantV1): `b3:${string}` {
  const owned = ownBootstrapShellGrantV1(grant);
  return hashCanonicalId("b3:", encoder.encode(JSON.stringify(canonicalize(owned))));
}

/**
 * The exact release a document was issued for. Absent on an ordinary CSR
 * document, which selects its release through the snapshot as before.
 *
 *  - `ssr`: a server-rendered document; the grant correlates release, cursor and image.
 *  - `csr-exact`: a CSR document pinned to one issued release: an eligible SSR failure outside
 *    every recoverable boundary, an unmatched route, or a host-authorized reload target.
 *  - `failure`: the pre-render failure document; it runs no authored code.
 */
export type ProjectBrowserBootstrapSelectionV1 =
  | { readonly kind: "ssr"; readonly grant: BootstrapShellGrantV1 }
  | {
      readonly kind: "csr-exact";
      readonly attemptId: BootstrapAttemptIdV1;
      readonly cursor: ProjectBrowserCursorV1;
      readonly release: ProjectBrowserReleaseV1;
    }
  | { readonly kind: "failure"; readonly failure: BootstrapFailureV1 };

/** Document bootstrap. Revision 2 adds the optional exact `selection`; revision 1 is refused. */
export interface ProjectBrowserBootstrapV1 {
  readonly revision: 2;
  readonly browserOrigin: string;
  readonly browserClientId: ProjectBrowserClientIdV1;
  readonly paths: ProjectBrowserPathsV1;
  readonly bounds: ProjectBrowserBoundsV1;
  readonly selection?: ProjectBrowserBootstrapSelectionV1;
  /**
   * Present only under the `browser-runtime` runtime profile; absent means a local project.
   * `pageOrigin` is the karstbox page's (sandbox) origin: the only origin the editor bridge posts
   * to and accepts messages from.
   */
  readonly karstbox?: {
    readonly pageOrigin: string;
    readonly browserClientId: ProjectBrowserClientIdV1;
  };
  /**
   * The `PUBLIC_` environment of the host serving the release the document selects
   * ({@link ProjectBrowserPublicEnvironmentV1}). The shell
   * installs it under `PUBLIC_ENVIRONMENT_GLOBAL` at start. Absent means unknown: no release is
   * selected yet, or the selected record's host child is gone; the shell installs nothing until a
   * release with known values arrives. Every release the feed or a snapshot delivers carries its
   * own, admitted before that release's first import (`installPublicEnvironment`).
   */
  readonly publicEnvironment?: ProjectBrowserPublicEnvironmentV1;
  /**
   * The server-side value of the selected release's record (`ProjectBrowserReleaseEventV1`'s
   * `serverSide`); absent: unknown.
   */
  readonly serverSide?: string;
  /**
   * Present only on an auth-enabled document served to a signed-out visitor or a no-role account: the document
   * offers no Helm. Presentation only; the gateway's route gate holds every route Helm calls.
   */
  readonly helmWithheld?: true;
  /**
   * Present only when the project sets `execution.partialPreviewFence`: the document makes the
   * application inert while a partial component preview is shown.
   */
  readonly partialPreviewFence?: true;
  /**
   * Present only on an auth-enabled document: an opaque tag of the user it was served to. A response
   * naming another tag ({@link PROJECT_USER_TAG_HEADER}) means the cookie's user changed.
   * {@link PROJECT_SIGNED_OUT_USER_TAG} is the tag of a signed-out visitor.
   */
  readonly userTag?: string;
}

function ownSelection(
  value: unknown,
  browserClientId: ProjectBrowserClientIdV1,
): ProjectBrowserBootstrapSelectionV1 {
  const at = "project browser bootstrap.selection";
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "ssr") {
    const record = exactRecord(value, ["kind", "grant"], at);
    const grant = ownBootstrapShellGrantV1(record.grant);
    if (grant.browserClientId !== browserClientId)
      throw new TypeError(`${at}.grant names another browser client`);
    return Object.freeze({ kind: "ssr", grant });
  }
  if (kind === "csr-exact") {
    const record = exactRecord(value, ["kind", "attemptId", "cursor", "release"], at);
    return Object.freeze({
      kind: "csr-exact",
      attemptId: ownBootstrapAttemptIdV1(record.attemptId),
      cursor: ownProjectBrowserCursorV1(record.cursor),
      release: ownProjectBrowserReleaseV1(record.release),
    });
  }
  if (kind === "failure") {
    const record = exactRecord(value, ["kind", "failure"], at);
    return Object.freeze({ kind: "failure", failure: ownBootstrapFailureV1(record.failure) });
  }
  throw new TypeError(`${at}.kind is invalid`);
}

export function ownProjectBrowserBootstrapV1(value: unknown): ProjectBrowserBootstrapV1 {
  const hasSelection =
    value !== null && typeof value === "object" && Object.hasOwn(value, "selection");
  const hasKarstbox =
    value !== null && typeof value === "object" && Object.hasOwn(value, "karstbox");
  const hasPublicEnvironment =
    value !== null && typeof value === "object" && Object.hasOwn(value, "publicEnvironment");
  const hasServerSide =
    value !== null && typeof value === "object" && Object.hasOwn(value, "serverSide");
  const hasHelmWithheld =
    value !== null && typeof value === "object" && Object.hasOwn(value, "helmWithheld");
  const hasPartialPreviewFence =
    value !== null && typeof value === "object" && Object.hasOwn(value, "partialPreviewFence");
  const hasUserTag = value !== null && typeof value === "object" && Object.hasOwn(value, "userTag");
  const record = exactRecord(
    value,
    [
      "revision",
      "browserOrigin",
      "browserClientId",
      "paths",
      "bounds",
      ...(hasSelection ? ["selection"] : []),
      ...(hasKarstbox ? ["karstbox"] : []),
      ...(hasPublicEnvironment ? ["publicEnvironment"] : []),
      ...(hasServerSide ? ["serverSide"] : []),
      ...(hasHelmWithheld ? ["helmWithheld"] : []),
      ...(hasPartialPreviewFence ? ["partialPreviewFence"] : []),
      ...(hasUserTag ? ["userTag"] : []),
    ],
    "project browser bootstrap",
  );
  const karstbox = hasKarstbox
    ? exactRecord(
        record.karstbox,
        ["pageOrigin", "browserClientId"],
        "project browser bootstrap.karstbox",
      )
    : undefined;
  if (record.revision !== 2) throw new TypeError("project browser bootstrap identity is invalid");
  if (hasHelmWithheld && record.helmWithheld !== true)
    throw new TypeError("project browser bootstrap.helmWithheld must be true when present");
  if (hasPartialPreviewFence && record.partialPreviewFence !== true)
    throw new TypeError("project browser bootstrap.partialPreviewFence must be true when present");
  if (hasUserTag && (typeof record.userTag !== "string" || record.userTag.length === 0))
    throw new TypeError("project browser bootstrap.userTag must be a string when present");
  const browserClientId = ownProjectBrowserClientIdV1(
    record.browserClientId,
    "project browser bootstrap identity",
  );
  if (
    karstbox !== undefined &&
    ownProjectBrowserClientIdV1(
      karstbox.browserClientId,
      "project browser bootstrap.karstbox.browserClientId",
    ) !== browserClientId
  ) {
    throw new TypeError("project browser bootstrap.karstbox names another browser client");
  }
  return Object.freeze({
    revision: 2,
    browserOrigin: ownProjectBrowserOriginV1(
      record.browserOrigin,
      "project browser bootstrap.browserOrigin",
    ),
    browserClientId,
    paths: ownProjectBrowserPathsV1(record.paths),
    bounds: ownProjectBrowserBoundsV1(record.bounds),
    ...(hasSelection ? { selection: ownSelection(record.selection, browserClientId) } : {}),
    ...(karstbox === undefined
      ? {}
      : {
          karstbox: Object.freeze({
            browserClientId,
            pageOrigin: ownProjectBrowserOriginV1(
              karstbox.pageOrigin,
              "project browser bootstrap.karstbox.pageOrigin",
            ),
          }),
        }),
    ...(hasPublicEnvironment
      ? {
          publicEnvironment: ownProjectBrowserPublicEnvironmentV1(
            record.publicEnvironment,
            "project browser bootstrap.publicEnvironment",
          ),
        }
      : {}),
    ...(hasServerSide
      ? {
          serverSide: ownProjectBrowserServerSideV1(
            record.serverSide,
            "project browser bootstrap.serverSide",
          ),
        }
      : {}),
    ...(hasHelmWithheld ? { helmWithheld: true as const } : {}),
    ...(hasPartialPreviewFence ? { partialPreviewFence: true as const } : {}),
    ...(hasUserTag ? { userTag: record.userTag as string } : {}),
  });
}

/**
 * Coded refusal body for an attempt-scoped exchange (HTTP 410) and for an unavailable reload
 * target. The browser answers an attempt refusal with an exact reload to the current active
 * release.
 */
export interface ProjectBootstrapRefusalV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-refused";
  readonly diagnostic: BootstrapDiagnosticV1;
}

export function ownProjectBootstrapRefusalV1(value: unknown): ProjectBootstrapRefusalV1 {
  const at = "project bootstrap refusal";
  const record = exactRecord(value, ["revision", "kind", "diagnostic"], at);
  if (record.revision !== 1 || record.kind !== "bootstrap-refused")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-refused",
    diagnostic: ownBootstrapDiagnosticV1(record.diagnostic, `${at}.diagnostic`),
  });
}

/**
 * Browser recovery report for one failed fragment. After the issued release
 * hydrated, every failed server fragment renders fresh at its native boundary; the browser reports
 * each fragment's outcome once. `boundary` is Solid's hydration id exactly as
 * `failedHydrationBoundaries` lists it (`_$HY.r["<id>_fr"]`), which the host recorded at render
 * time; the gateway maps it to the plan region.
 *
 * Exchange: `POST PROJECT_BOOTSTRAP_RECOVERY_PATH` with the browser-client header, the attempt
 * header (`PROJECT_BOOTSTRAP_ATTEMPT_HEADER`, equal to `attemptId`) and this JSON body. Release
 * headers are not required: the issued attempt selects the release, also after a promotion and
 * after the attempt was installed. Answers:
 *
 *  - 200 `ProjectBootstrapRecoveryRecordedV1`: recorded exactly once for this attempt and fragment.
 *  - 409 `ProjectBootstrapRefusalV1`: not recorded. KST_BOOTSTRAP_EXCHANGE_REFUSED (not issued, another client, ended),
 *    the attempt's own terminal code (KST_SSR_RENDER_TIMEOUT/KST_BOOTSTRAP_RETENTION_EXPIRED), or KST_BOOTSTRAP_RECOVERY_REPORT_REFUSED (not a failed fragment of the
 *    attempt, already reported, recovery window closed 60 s after document completion).
 *
 * A refused report is never an HTTP 410 and never reloads the page. Report `recovered` only after
 * the fresh render settled. An unconfirmed fragment sends nothing; the gateway reports it
 * `unconfirmed` when its recovery window closes.
 */
export const PROJECT_BOOTSTRAP_RECOVERY_PATH = "/__karst/project/bootstrap-recovery";
export const PROJECT_BOOTSTRAP_RECOVERY_MAX_BYTES = 16 * 1024;

export interface ProjectBootstrapRecoveryReportV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-recovery";
  readonly attemptId: BootstrapAttemptIdV1;
  /** Solid hydration id of the failed fragment. */
  readonly boundary: string;
  readonly outcome: "recovered";
}

export interface ProjectBootstrapRecoveryRecordedV1 {
  readonly revision: 1;
  readonly kind: "bootstrap-recovery-recorded";
  readonly attemptId: BootstrapAttemptIdV1;
  readonly boundary: string;
  readonly outcome: "recovered";
}

/** Solid hydration id: render id plus child indices. */
const HYDRATION_ID = /^[A-Za-z0-9_-]{1,256}$/;

export function ownProjectBootstrapRecoveryReportV1(
  value: unknown,
): ProjectBootstrapRecoveryReportV1 {
  const at = "project bootstrap recovery report";
  const record = exactRecord(value, ["revision", "kind", "attemptId", "boundary", "outcome"], at);
  if (record.revision !== 1 || record.kind !== "bootstrap-recovery")
    throw new TypeError(`${at} identity is invalid`);
  if (typeof record.boundary !== "string" || !HYDRATION_ID.test(record.boundary)) {
    throw new TypeError(`${at}.boundary is invalid`);
  }
  if (record.outcome !== "recovered") throw new TypeError(`${at}.outcome is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-recovery",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    boundary: record.boundary,
    outcome: record.outcome,
  });
}

export function ownProjectBootstrapRecoveryRecordedV1(
  value: unknown,
): ProjectBootstrapRecoveryRecordedV1 {
  const at = "project bootstrap recovery recorded";
  const record = exactRecord(value, ["revision", "kind", "attemptId", "boundary", "outcome"], at);
  if (record.revision !== 1 || record.kind !== "bootstrap-recovery-recorded")
    throw new TypeError(`${at} identity is invalid`);
  if (typeof record.boundary !== "string" || !HYDRATION_ID.test(record.boundary)) {
    throw new TypeError(`${at}.boundary is invalid`);
  }
  if (record.outcome !== "recovered") throw new TypeError(`${at}.outcome is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "bootstrap-recovery-recorded",
    attemptId: ownBootstrapAttemptIdV1(record.attemptId),
    boundary: record.boundary,
    outcome: record.outcome,
  });
}

/** Host-authorized exact reload target. The browser names only a cursor it was issued. */
export const PROJECT_RELOAD_TARGET_PATH = "/__karst/project/reload-target";
export const PROJECT_RELOAD_TARGET_CANCEL_PATH = "/__karst/project/reload-target/cancel";

/** With auth enabled, names the user a `/_server` answer or a {@link PROJECT_USER_TAG_PATH} read is for. */
export const PROJECT_USER_TAG_HEADER = "x-karst-user-tag";
export const PROJECT_SIGNED_OUT_USER_TAG = "signed-out";
/** With auth enabled, answers 204 with {@link PROJECT_USER_TAG_HEADER}. It extends no session. */
export const PROJECT_USER_TAG_PATH = "/__karst/auth/user-tag";

/** Cookie carrying the reserved target id into the next document request; one per browser port. */
export function projectReloadTargetCookieName(port: number): string {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
    throw new RangeError("reload target cookie port is invalid");
  return `host-reload-${String(port)}`;
}

export interface ProjectReloadTargetRequestV1 {
  readonly revision: 1;
  readonly kind: "reload-target";
  readonly cursor: ProjectBrowserCursorV1;
  readonly versionId: ProjectBrowserReleaseV1["versionId"];
}

export interface ProjectReloadTargetGrantV1 {
  readonly revision: 1;
  readonly kind: "reload-target-reserved";
  readonly reloadTargetId: BootstrapAttemptIdV1;
  readonly cursor: ProjectBrowserCursorV1;
  readonly release: ProjectBrowserReleaseV1;
}

export interface ProjectReloadTargetCancelRequestV1 {
  readonly revision: 1;
  readonly kind: "reload-target-cancel";
  readonly reloadTargetId: BootstrapAttemptIdV1;
}

export function ownProjectReloadTargetRequestV1(value: unknown): ProjectReloadTargetRequestV1 {
  const at = "project reload target request";
  const record = exactRecord(value, ["revision", "kind", "cursor", "versionId"], at);
  if (record.revision !== 1 || record.kind !== "reload-target")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "reload-target",
    cursor: ownProjectBrowserCursorV1(record.cursor),
    versionId: ownDigest(record.versionId, `${at}.versionId`),
  });
}

export function ownProjectReloadTargetGrantV1(value: unknown): ProjectReloadTargetGrantV1 {
  const at = "project reload target grant";
  const record = exactRecord(
    value,
    ["revision", "kind", "reloadTargetId", "cursor", "release"],
    at,
  );
  if (record.revision !== 1 || record.kind !== "reload-target-reserved")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "reload-target-reserved",
    reloadTargetId: ownBootstrapAttemptIdV1(record.reloadTargetId),
    cursor: ownProjectBrowserCursorV1(record.cursor),
    release: ownProjectBrowserReleaseV1(record.release),
  });
}

export function ownProjectReloadTargetCancelRequestV1(
  value: unknown,
): ProjectReloadTargetCancelRequestV1 {
  const at = "project reload target cancel request";
  const record = exactRecord(value, ["revision", "kind", "reloadTargetId"], at);
  if (record.revision !== 1 || record.kind !== "reload-target-cancel")
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    revision: 1,
    kind: "reload-target-cancel",
    reloadTargetId: ownBootstrapAttemptIdV1(record.reloadTargetId),
  });
}
