import {
  admitNativeServerIdentitiesV1,
  ownProgramClientLibrariesV1,
  type ListRouteV1,
  type NativeServerIdentitiesV1,
  type ProgramClientLibrariesV1,
  type RecordRouteV1,
} from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { ownPreviewFocusV1, previewCallIdV1, type PreviewFocusV1 } from "./preview-focus";
import {
  ownProjectBrowserServerSideV1,
  type ProjectBrowserReleaseV1,
} from "./project-browser-protocol";

export const PREVIEW_PATH_V1 = "/__karst/preview";
/**
 * The open preview's stylesheet bytes (`text/css`): a GET with the preview route's release headers
 * and `PREVIEW_STYLE_HEADER_V1` naming the CSS content id the preview answer's `style` names; 404
 * when the open preview's style has another id or none.
 */
export const PREVIEW_STYLE_PATH_V1 = "/__karst/preview/style";
export const PREVIEW_STYLE_HEADER_V1 = "x-karst-preview-style";
/** The page's bound on the preview stylesheet's bytes; a larger answer refuses the preview. */
export const PREVIEW_STYLE_MAX_BYTES = 8 * 1024 * 1024;
export const PREVIEW_EVENT_V1 = "preview";
/** The service's bound on one preview successor message (the units the page's basis lacks). */
export const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** The service's bound on what one preview carries beside its successor (`carried`, as JSON). */
export const PREVIEW_CARRIED_MAX_BYTES = 1024 * 1024;
/** The service's bound on a preview's `focus` (as JSON); a larger one is left out. */
export const PREVIEW_FOCUS_MAX_BYTES = 8 * 1024;
/**
 * The page's bound on the preview response: the message, carried and focus bounds plus the fixed
 * head the service splices them into (`{"revision":1,"kind":"preview","carried":` , the `style`
 * and `focus` members' names, `"successor":` and `}`, under 192 bytes), so both sides bound the
 * same bytes.
 */
export const PREVIEW_RESPONSE_MAX_BYTES =
  PREVIEW_MAX_BYTES + PREVIEW_CARRIED_MAX_BYTES + PREVIEW_FOCUS_MAX_BYTES + 192;
const CSS_CONTENT_ID = new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`);
const EPOCH = /^[A-Za-z0-9_-]{1,128}$/;

/** One unsaved preview the gateway holds for its active release. */
export interface PreviewV1 {
  readonly revision: 1;
  readonly kind: "preview";
  readonly epoch: string;
  readonly callId: string;
  readonly release: ProjectBrowserReleaseV1;
  readonly partialProjectionId?: string;
}

/** Validate a preview's identity before the gateway binds a successor message to it. */
export function ownPreviewV1(
  value: Readonly<{ epoch: unknown; callId: unknown; partialProjectionId?: unknown }>,
): void {
  if (
    typeof value.epoch !== "string" ||
    !EPOCH.test(value.epoch) ||
    typeof value.callId !== "string" ||
    !previewCallIdV1(value.callId)
  )
    throw new TypeError("preview identity is invalid");
  if (
    value.partialProjectionId !== undefined &&
    (typeof value.partialProjectionId !== "string" ||
      !/^pcp1_b3:[0-9a-f]{32}$/.test(value.partialProjectionId))
  )
    throw new TypeError("partial projection identity is invalid");
}

/**
 * What a preview carries beside its successor message: candidate values the page installs with
 * the candidate's code and restores to the saved ones when the preview ends, except at the release
 * that replaces it, which installs its own. Each member is absent when the saved value stays.
 */
export interface PreviewCarriedV1 {
  /** The candidate's server identity table: the page sends the candidate's reference ids. */
  readonly serverIdentities?: NativeServerIdentitiesV1;
  /**
   * The candidate's record and list routes (`recordHref`, `listHref`), as a release manifest's
   * `recordRoutes` and `listRoutes`: both present, possibly empty, when either differs from the
   * saved release's.
   */
  readonly recordRoutes?: readonly RecordRouteV1[];
  readonly listRoutes?: readonly ListRouteV1[];
  /**
   * The candidate's library link, when it binds a library the saved link lacks under the saved
   * link's binding: the page loads it (`prepareProgramLibraries`, every module's hash verified)
   * before it installs the candidate, which binds the namespaces its saved libraries lack.
   */
  readonly libraries?: ProgramClientLibrariesV1;
  /**
   * An opaque server-side value no release had, present when the candidate's server side differs
   * from the saved release's: after the preview's apply and its end the page then reads its
   * queries with no live binding again. Absent: the saved server side answers the preview.
   */
  readonly serverSide?: string;
}

const NOTHING_CARRIED: PreviewCarriedV1 = Object.freeze({});
const CARRIED_MEMBERS = new Set([
  "serverIdentities",
  "recordRoutes",
  "listRoutes",
  "libraries",
  "serverSide",
]);

/** A carried route list: `{collection, path}` rows, a non-empty collection and a full path each. */
function ownPageRoutes(value: unknown): readonly Readonly<{ collection: string; path: string }>[] {
  if (!Array.isArray(value)) throw new TypeError("preview carried routes must be a list");
  return Object.freeze(
    value.map((raw: unknown) => {
      const row = raw as Record<string, unknown> | null;
      if (
        row === null ||
        typeof row !== "object" ||
        Object.keys(row).length !== 2 ||
        typeof row.collection !== "string" ||
        row.collection.length === 0 ||
        typeof row.path !== "string" ||
        !row.path.startsWith("/")
      )
        throw new TypeError("preview carried route is malformed");
      return Object.freeze({ collection: row.collection, path: row.path });
    }),
  );
}

/** Admit a preview's `carried` member; exactly the known members, the two route lists together. */
export function ownPreviewCarriedV1(value: unknown): PreviewCarriedV1 {
  if (value === undefined) return NOTHING_CARRIED;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("preview carried values must be an object");
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).some((key) => !CARRIED_MEMBERS.has(key)) ||
    (row.recordRoutes === undefined) !== (row.listRoutes === undefined)
  )
    throw new TypeError("preview carried values are malformed");
  return Object.freeze({
    ...(row.serverIdentities === undefined
      ? {}
      : { serverIdentities: admitNativeServerIdentitiesV1(row.serverIdentities) }),
    ...(row.recordRoutes === undefined
      ? {}
      : {
          recordRoutes: ownPageRoutes(row.recordRoutes) as readonly RecordRouteV1[],
          listRoutes: ownPageRoutes(row.listRoutes) as readonly ListRouteV1[],
        }),
    ...(row.libraries === undefined
      ? {}
      : { libraries: ownProgramClientLibrariesV1(row.libraries) }),
    ...(row.serverSide === undefined
      ? {}
      : {
          serverSide: ownProjectBrowserServerSideV1(row.serverSide, "preview carried serverSide"),
        }),
  });
}

/**
 * The candidate's stylesheet when its CSS differs from the saved release's: its final CSS content
 * id. The page fetches the bytes (`PREVIEW_STYLE_PATH_V1`) and adopts them in place of the release's
 * sheet with the candidate's code, never committed; every end restores the saved sheets.
 */
export interface PreviewStyleV1 {
  readonly cssContentId: `b3:${string}`;
}

/**
 * The preview route's answer: the candidate NF record as a successor message against the record the
 * page named in `x-karst-interpreted-have` (its binding carries epoch, call id and release), with
 * what the preview carries beside it (`carried`, absent when nothing), the candidate's
 * stylesheet (`style`, absent when the saved one stays) and its `focus` (absent when none), or
 * `saved` when no preview is open.
 */
export type PreviewResponseV1 =
  | Readonly<{
      revision: 1;
      kind: "preview";
      carried: PreviewCarriedV1;
      style?: PreviewStyleV1;
      focus?: PreviewFocusV1;
      successor: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{ revision: 1; kind: "saved" }>;

export function ownPreviewResponseV1(value: unknown): PreviewResponseV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("preview response must be an object");
  const row = value as Record<string, unknown>;
  if (row.revision !== 1) throw new TypeError("preview revision is invalid");
  if (row.kind === "saved" && Object.keys(row).length === 2)
    return Object.freeze({ revision: 1, kind: "saved" });
  const style = row.style as Record<string, unknown> | null | undefined;
  if (
    row.kind !== "preview" ||
    Object.keys(row).length !==
      3 +
        (Object.hasOwn(row, "carried") ? 1 : 0) +
        (Object.hasOwn(row, "style") ? 1 : 0) +
        (Object.hasOwn(row, "focus") ? 1 : 0) ||
    row.successor === null ||
    typeof row.successor !== "object" ||
    Array.isArray(row.successor) ||
    (Object.hasOwn(row, "style") &&
      (style === null ||
        typeof style !== "object" ||
        Object.keys(style).length !== 1 ||
        typeof style.cssContentId !== "string" ||
        !CSS_CONTENT_ID.test(style.cssContentId)))
  )
    throw new TypeError("preview response is malformed");
  return Object.freeze({
    revision: 1,
    kind: "preview",
    carried: ownPreviewCarriedV1(row.carried),
    ...(style === undefined
      ? {}
      : { style: Object.freeze({ cssContentId: style!.cssContentId as `b3:${string}` }) }),
    ...(Object.hasOwn(row, "focus") ? { focus: ownPreviewFocusV1(row.focus) } : {}),
    successor: row.successor as Readonly<Record<string, unknown>>,
  });
}
