// Page evidence for the classifier's target selection.
//
// Problem: `<InfoCard title="Orders" />` and `<InfoCard title="Customers" />` render their headings
// from one `<h3>`. The page tells which use the user selected and which texts it shows; the target
// question offers candidates by key (`e<n>`, an instance id). This module joins the page's rows to
// those keys and builds the page question; the controller decides what to ask with them.
//
// The join is by authored site in the chat's write basis: a link names an occurrence, and the
// facts hold the same occurrence or the link is not joined. A pick with an unjoined link is never
// replaced by a similar candidate: the caller asks for it to be selected again.
import { HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES } from "@karst/chat/protocol";
import {
  PAGE_CONTEXT_MEMBERSHIP_CUTS_V1,
  observationBasisKeyV1,
  type AuthoredSiteRef,
  type ObservationBasisV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
  type WriteBasisLinkV1,
} from "@karst/atlas";

import type { PageClassifierCandidatesV1, PageClassifierComponentV1 } from "./page-context-host.js";
import {
  matchRoutePageV1,
  type RoutePageTableV1,
  type RoutePageV1,
} from "@karst/authoring-surface/route-pages";
import type { ClassifierChoiceQuestion } from "./client.js";
import type { CandidateShownV1 } from "./target-candidates.js";

/**
 * A link's candidate key: `{key}` for a joined occurrence, `undefined` when the facts do not hold
 * it in the chat's basis (another basis or source, or another occurrence kind).
 */
export type PageLinkJoinV1 = (occurrence: {
  readonly kind: SourceOccurrenceKindV1;
  readonly site: AuthoredSiteRef;
  readonly basis: WriteBasisLinkV1["occurrence"]["basis"];
}) => { readonly key: string } | undefined;

/** One kept pick with source: its links' candidate keys, element links first, then uses innermost first. */
interface PagePickKeysV1 {
  readonly position: number;
  readonly text: string;
  readonly keys: readonly string[];
  /**
   * The tag of a part the user picked inside a package component's rendering (the `<button>` of a
   * catalog form); null otherwise. No link of such a pick is the part itself.
   */
  readonly part: string | null;
}

export interface PageEvidenceV1 {
  readonly snapshotId: string;
  /** The page's route as captured (path, search and hash). */
  readonly route: string;
  /** Picks whose every link joined. */
  readonly picks: readonly PagePickKeysV1[];
  /** Received positions of picks with a link the facts do not hold: they are selected again (KST_PAGE_SELECTION_STALE). */
  readonly unjoined: readonly number[];
  /** What the page showed of each candidate key: rendered text, viewport, selection. */
  readonly shown: ReadonlyMap<string, CandidateShownV1>;
  /** Components mounted on the page: `modulePath` and module-scope component name. */
  readonly mounted: ReadonlySet<string>;
  /**
   * Per candidate key, the page occurrences of its rendered rows and picks, in the page's bases, at
   * most {@link HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES}: what the panel highlights for its option.
   */
  readonly occurrences: ReadonlyMap<string, readonly SourceOccurrenceV1[]>;
  /**
   * The page's rows may miss mounted source: only picks were captured, capture cut instances or
   * rows, a renderer or node was not tracked or resolved, or a row names source the facts do not
   * hold. The on-page tier then only ranks.
   */
  readonly partial: boolean;
}

/** The key of a module-scope component in {@link PageEvidenceV1.mounted}. */
export const mountedComponentKeyV1 = (modulePath: string, name: string): string =>
  JSON.stringify([modulePath, name]);

const componentKey = (row: PageClassifierComponentV1): string =>
  mountedComponentKeyV1(
    row.declaration.modulePath,
    row.declaration.scope === "module" ? row.declaration.localName : row.declaration.componentName,
  );

/** A link the page attributes its row's text and selection to: the element itself and the use that placed it. */
const own = (link: WriteBasisLinkV1): boolean => link.role === "element" || link.use === 0;

/**
 * Join the classifier's page input to candidate keys. `holds` says whether a mounted component's basis is the
 * facts' basis; `join` maps a link's occurrence to its key.
 */
export function joinPageEvidenceV1(
  page: PageClassifierCandidatesV1,
  join: PageLinkJoinV1,
  holds: (component: PageClassifierComponentV1) => boolean,
): PageEvidenceV1 {
  const shown = new Map<
    string,
    { texts: string[]; inViewport: boolean; selected: boolean; spellings: string[] }
  >();
  const at = (key: string) => {
    let row = shown.get(key);
    if (row === undefined)
      shown.set(key, (row = { texts: [], inViewport: false, selected: false, spellings: [] }));
    return row;
  };
  // A capture with automatic page context off holds the picks alone.
  let partial =
    !page.automatic ||
    page.incomplete.some((row) => PAGE_CONTEXT_MEMBERSHIP_CUTS_V1.has(row.reason));
  const pageBases = new Map<string, ObservationBasisV1[]>();
  const occurrences = new Map<string, Map<string, SourceOccurrenceV1>>();
  for (const { page: basis, source } of page.bases) {
    const key = observationBasisKeyV1(source);
    pageBases.set(key, [...(pageBases.get(key) ?? []), basis]);
  }
  /** A joined link's occurrence as the page names it, once per page basis of its source. */
  const shows = (key: string, link: WriteBasisLinkV1): void => {
    let held = occurrences.get(key);
    if (held === undefined) occurrences.set(key, (held = new Map()));
    for (const basis of pageBases.get(observationBasisKeyV1(link.occurrence.basis)) ?? []) {
      const occurrence: SourceOccurrenceV1 = Object.freeze({
        kind: link.occurrence.kind,
        basis,
        site: link.occurrence.site,
      });
      const id = JSON.stringify(occurrence);
      if (held.size < HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES && !held.has(id))
        held.set(id, occurrence);
    }
  };
  for (const row of page.rows) {
    const joined = row.links.map((link) => ({ link, key: join(link.occurrence)?.key }));
    if (joined.some((entry) => entry.key === undefined)) partial = true;
    for (const { link, key } of joined) {
      if (key === undefined || !own(link)) continue;
      const held = at(key);
      if (row.text !== "" && !held.texts.includes(row.text)) held.texts.push(row.text);
      held.inViewport ||= row.inViewport;
      shows(key, link);
    }
  }
  const picks: PagePickKeysV1[] = [];
  const unjoined: number[] = [];
  for (const pick of page.picks) {
    if (pick.kind !== "links") continue;
    const joined = pick.links.map((link) => ({ link, key: join(link.occurrence)?.key }));
    if (joined.some((entry) => entry.key === undefined)) {
      unjoined.push(pick.position);
      continue;
    }
    for (const { link, key } of joined)
      if (own(link)) {
        const held = at(key!);
        held.selected = true;
        if (pick.spelling !== undefined && !held.spellings.includes(pick.spelling))
          held.spellings.push(pick.spelling);
        shows(key!, link);
      }
    picks.push(
      Object.freeze({
        position: pick.position,
        text: pick.text,
        keys: Object.freeze([...new Set(joined.map((entry) => entry.key!))]),
        part: pick.part,
      }),
    );
  }
  const mounted = new Set(page.components.filter(holds).map(componentKey));
  return Object.freeze({
    snapshotId: page.snapshotId,
    route: page.route,
    picks: Object.freeze(picks),
    unjoined: Object.freeze(unjoined),
    shown: new Map(
      [...shown].map(([key, row]) => [
        key,
        Object.freeze({
          texts: Object.freeze(row.texts),
          inViewport: row.inViewport,
          selected: row.selected,
          ...(row.spellings.length === 0 ? {} : { spellings: Object.freeze(row.spellings) }),
          mounted: true,
        }),
      ]),
    ),
    mounted,
    partial,
    occurrences: new Map(
      [...occurrences].flatMap(([key, held]) =>
        held.size === 0 ? [] : [[key, Object.freeze([...held.values()])]],
      ),
    ),
  });
}

/** The page question's id: asked beside the first target question. */
export const EDIT_PAGE_ID = "edit-page";
export const PAGE_LOADED = "loaded";
const PAGE_NOT_LISTED = "none";

/** What the page question's answer names. */
export type PageAnswerV1 =
  | { readonly kind: "loaded" }
  | { readonly kind: "page"; readonly page: RoutePageV1 }
  | { readonly kind: "not-listed" };

export interface PageQuestionV1 {
  readonly question: ClassifierChoiceQuestion;
  readonly labels: Readonly<Record<string, string>>;
  /** The page an option key names. */
  answer(key: string): PageAnswerV1 | undefined;
}

const pageText = (page: RoutePageV1): string =>
  [
    page.fullPath,
    page.label === undefined ? "" : `, shown in the menu as ${JSON.stringify(page.label)}`,
    page.component === undefined
      ? ""
      : `, component ${page.component.name} in ${page.component.path}`,
  ].join("");

/**
 * Which page a request is about: the page the user is on (`route`,
 * absent without page context), every other page of the Router table with its menu label, and a
 * page not listed. Option keys follow the table's order (`r<n>`), so a replay names the same page.
 * Undefined without page context and pages, or when its options do not fit one Choice
 * or read alike.
 */
export function pageQuestionV1(
  table: RoutePageTableV1,
  route: string | undefined,
  maxOptions: number,
): PageQuestionV1 | undefined {
  if (table.pages.length === 0 && route === undefined) return undefined;
  const match = route === undefined ? undefined : matchRoutePageV1(table, route);
  const loaded = match?.kind === "matched" ? match.page : undefined;
  const others = table.pages.flatMap((page, index) =>
    page === loaded ? [] : [[`r${index}`, page] as const],
  );
  const criteria: Record<string, string> = {};
  const labels: Record<string, string> = {};
  if (route !== undefined) {
    criteria[PAGE_LOADED] =
      `The page the user is on: ${loaded === undefined ? JSON.stringify(route) : pageText(loaded)}. ` +
      "It is the page a request is about when it names no page";
    labels[PAGE_LOADED] = `the page you are on (${loaded?.label ?? loaded?.fullPath ?? route})`;
  }
  for (const [key, page] of others) {
    criteria[key] = `The page ${pageText(page)}`;
    labels[key] = page.label === undefined ? page.fullPath : `${page.label} (${page.fullPath})`;
  }
  criteria[PAGE_NOT_LISTED] =
    route === undefined
      ? "No listed page: the request names a page not listed, or names no page"
      : "A page not listed here";
  labels[PAGE_NOT_LISTED] = "a page not listed";
  const texts = Object.values(criteria);
  if (texts.length > maxOptions || new Set(texts).size !== texts.length) return undefined;
  const pages = new Map<string, RoutePageV1>(others);
  const question: ClassifierChoiceQuestion = {
    type: "choice",
    instructions: "Which page of the application is the latest request about?",
    criteria,
  };
  return Object.freeze({
    question,
    labels,
    answer: (key: string): PageAnswerV1 | undefined =>
      key === PAGE_LOADED && route !== undefined
        ? { kind: "loaded" }
        : key === PAGE_NOT_LISTED
          ? { kind: "not-listed" }
          : pages.has(key)
            ? { kind: "page", page: pages.get(key)! }
            : undefined,
  });
}
