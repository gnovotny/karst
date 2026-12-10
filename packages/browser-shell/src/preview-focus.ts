/**
 * What a preview's or a save's release's newest bytes were written to (the page a following page
 * opens), and a release's `follow`: shared by the preview answer (`preview-protocol.ts`) and the
 * release event (`project-browser-protocol.ts`), and importing neither.
 */
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

/** At most this many importing pages a `component` focus names. */
export const PREVIEW_FOCUS_ROUTES_MAX = 4;
/** At most this many element sites a focus's `site` names. */
export const PREVIEW_FOCUS_SITES_MAX = 32;
/** At most this many UTF-16 code units in a focus site's `component`. */
export const PREVIEW_FOCUS_COMPONENT_MAX = 256;
const CALL_ID = new RegExp(`^ati1_b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`);

/** Whether `value` is a tool call id a preview or a release's `follow` names. */
export function previewCallIdV1(value: string): boolean {
  return CALL_ID.test(value);
}

/**
 * Where in the focus file a partial step's newest bytes render (the stream indicator): the
 * element site covering where they end, then its enclosing element sites, innermost first, at most
 * {@link PREVIEW_FOCUS_SITES_MAX} (`ids`), all in the focus file's top-level component `component`.
 */
export type PreviewFocusSiteV1 = Readonly<{
  component: string;
  ids: readonly string[];
  /**
   * The members of `ids`, innermost first, that are catalog disclosure elements (`Dialog`, `Sheet`,
   * `Drawer`, `AlertDialog`): a following page holds them open (`preview-reveal.ts`).
   */
  reveal?: readonly string[];
}>;

/**
 * What the candidate's newest bytes were written to, the file a page may follow (follow the stream):
 * `route`, a page with one static address (a file page, or the module declaring the components of
 * Router table rows that share one address; no parameter or catch-all; not a layout); else
 * `component`, a module declaring a top-level component, with `routes`, at most
 * {@link PREVIEW_FOCUS_ROUTES_MAX} static addresses: its own table rows', then those of the
 * candidate's pages that import it, nearest first. Every address passes
 * {@link previewFocusAddressV1}. Absent when that file declares no component: the page keeps
 * following the previous focus.
 * `site`: on a partial step whose newest bytes end inside a component's element.
 *
 * A `component` whose module exports a top-level component and is no page or layout file also
 * names `slot`, the entry slot (`<path>#<name>`) of its default export, else of its first exported
 * component, and that component's `name`. `props`, only when the focus carries no address and
 * every required prop has an empty value: the props a page with no use of the component shows it
 * with, in its overlay ({@link previewPropsOfV1}).
 */
export type PreviewFocusV1 =
  | Readonly<{ kind: "route"; address: string; path: string; site?: PreviewFocusSiteV1 }>
  | Readonly<{
      kind: "component";
      path: string;
      routes: readonly string[];
      slot?: string;
      name?: string;
      props?: PreviewPropsV1;
      site?: PreviewFocusSiteV1;
    }>;

/**
 * A component's empty props as JSON: each value is itself, except {@link PREVIEW_PROPS_FUNCTION_V1},
 * which stands for a function that does nothing. A prop that reads `undefined` has no key.
 */
export type PreviewPropsV1 = Readonly<Record<string, unknown>>;
/** In a {@link PreviewPropsV1}: a function that takes anything and returns `undefined`. */
export const PREVIEW_PROPS_FUNCTION_V1: Readonly<Record<string, string>> = Object.freeze({
  $karst: "fn",
});
/** The service's bound on a focus's `props` (as JSON); a component whose props exceed it gets none. */
export const PREVIEW_FOCUS_PROPS_MAX_BYTES = 4 * 1024;

/** The props object a {@link PreviewPropsV1} stands for, a fresh one per call. */
export function previewPropsOfV1(props: PreviewPropsV1): Record<string, unknown> {
  const nothing = (): undefined => undefined;
  const decode = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(decode);
    if (value === null || typeof value !== "object") return value;
    const row = value as Record<string, unknown>;
    const keys = Object.keys(row);
    if (keys.length === 1 && row.$karst === PREVIEW_PROPS_FUNCTION_V1.$karst) return nothing;
    return Object.fromEntries(keys.map((key) => [key, decode(row[key])]));
  };
  return decode(props) as Record<string, unknown>;
}

/** A served path: one leading slash, no query or hash. */
const ADDRESS = /^\/(?!\/)[^?#\s]*$/;

/**
 * Whether a host may send `address` in a focus: the page admits it (a served path) and the browser
 * keeps it as written (`/café`, `/a/../b` and `/a\b` it rewrites, so the follower would read its own
 * navigation as the person's).
 */
export function previewFocusAddressV1(address: string): boolean {
  return ADDRESS.test(address) && new URL(address, "http://x").pathname === address;
}
const SITE_ID = /^s\d{1,9}$/u;
/**
 * Each focus kind's members, optional ones included: a member outside its kind's set refuses the
 * focus, so a new member is admitted only once it is listed here.
 */
const FOCUS_MEMBERS: Readonly<Record<PreviewFocusV1["kind"], ReadonlySet<string>>> = {
  route: new Set(["kind", "address", "path", "site"]),
  component: new Set(["kind", "path", "routes", "slot", "name", "props", "site"]),
};

/** A focus's `site` member; throws when it is malformed. */
function ownFocusSite(value: unknown): PreviewFocusSiteV1 {
  const row = value as Record<string, unknown> | null;
  const revealing = row !== null && typeof row === "object" && Object.hasOwn(row, "reveal");
  // `component` is only compared and shown as text: any name, bounded.
  if (
    row === null ||
    typeof row !== "object" ||
    Object.keys(row).length !== (revealing ? 3 : 2) ||
    typeof row.component !== "string" ||
    row.component === "" ||
    row.component.length > PREVIEW_FOCUS_COMPONENT_MAX ||
    !Array.isArray(row.ids) ||
    row.ids.length === 0 ||
    row.ids.length > PREVIEW_FOCUS_SITES_MAX ||
    !row.ids.every((id) => typeof id === "string" && SITE_ID.test(id))
  )
    throw new TypeError("preview focus site is malformed");
  const ids = row.ids as string[];
  const reveal = row.reveal;
  // Distinct members of `ids`.
  if (
    revealing &&
    (!Array.isArray(reveal) ||
      reveal.length === 0 ||
      !reveal.every((id, at) => ids.includes(id) && reveal.indexOf(id) === at))
  )
    throw new TypeError("preview focus site is malformed");
  return Object.freeze({
    component: row.component,
    ids: Object.freeze([...ids]),
    ...(revealing ? { reveal: Object.freeze([...(reveal as string[])]) } : {}),
  });
}

/** Admit a preview's `focus` member. */
export function ownPreviewFocusV1(value: unknown): PreviewFocusV1 {
  const row = (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const members =
    row.kind === "route" || row.kind === "component" ? FOCUS_MEMBERS[row.kind] : undefined;
  if (
    members !== undefined &&
    Object.keys(row).every((key) => members.has(key)) &&
    typeof row.path === "string" &&
    row.path !== ""
  ) {
    const sited = Object.hasOwn(row, "site") ? { site: ownFocusSite(row.site) } : {};
    if (row.kind === "route" && typeof row.address === "string" && ADDRESS.test(row.address))
      return Object.freeze({ kind: "route", address: row.address, path: row.path, ...sited });
    if (
      row.kind === "component" &&
      Array.isArray(row.routes) &&
      row.routes.length <= PREVIEW_FOCUS_ROUTES_MAX &&
      row.routes.every((route) => typeof route === "string" && ADDRESS.test(route)) &&
      // The chosen export: its slot and name together, and props only with them.
      (row.slot === undefined
        ? row.name === undefined && row.props === undefined
        : typeof row.name === "string" &&
          row.name !== "" &&
          row.slot === `${row.path}#${row.name}`) &&
      (row.props === undefined ||
        (row.props !== null && typeof row.props === "object" && !Array.isArray(row.props)))
    )
      return Object.freeze({
        kind: "component",
        path: row.path,
        routes: Object.freeze([...(row.routes as string[])]),
        ...(row.slot === undefined ? {} : { slot: row.slot as string, name: row.name as string }),
        ...(row.props === undefined ? {} : { props: row.props as PreviewPropsV1 }),
        ...sited,
      });
  }
  throw new TypeError("preview focus is malformed");
}

/**
 * A release's `follow` member: the call whose save it is, which the release ends on a following
 * page, and, when the save has one, where its change shows (the focus `previewFocusOfPathsV1` gives
 * the files it wrote, with no `site` and no `props`). A page that holds no follow state of the call
 * follows it as a paint of that focus would.
 */
export interface PreviewReleaseFollowV1 {
  readonly callId: string;
  readonly focus?: PreviewFocusV1;
}

/** Admit a release's `follow` member: a preview call id, and a focus with no site or props. */
export function ownPreviewReleaseFollowV1(value: unknown): PreviewReleaseFollowV1 {
  const row = value as Record<string, unknown> | null;
  if (
    row === null ||
    typeof row !== "object" ||
    Array.isArray(row) ||
    !Object.keys(row).every((key) => key === "callId" || key === "focus") ||
    typeof row.callId !== "string" ||
    !CALL_ID.test(row.callId)
  )
    throw new TypeError("release follow is malformed");
  if (!Object.hasOwn(row, "focus")) return Object.freeze({ callId: row.callId });
  const focus = ownPreviewFocusV1(row.focus);
  if (Object.hasOwn(focus, "site") || Object.hasOwn(focus, "props"))
    throw new TypeError("release follow is malformed");
  return Object.freeze({ callId: row.callId, focus });
}
