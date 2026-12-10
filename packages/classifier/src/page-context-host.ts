// Page context on the host.
//
// Problem: a message arrives with the snapshot its page captured at Send. Its rows name page
// bases (the running release, a program mount's activation and record); by the time it arrives a
// save may have changed one of them, and a picked element may belong to another program than the
// one this chat writes. Pi and the classifier must not see rows of a changed basis, and a stale or foreign
// pick must stop the request instead of being replaced by a lookalike.
//
// Receipt (`receivePageContextV1`) runs once, before the message is routed to Pi or the classifier: each page
// basis is resolved and judged current once (a program's current basis is read once per
// program), `validatePageContextV1` drops stale rows, and the write-basis rule is applied to every
// remaining pick. `renderPageEvidenceV1` is the one function through which page evidence reaches a
// model: Pi's inline summary, Pi's read_page_context result and the classifier's candidate input are all
// rendered by it (the one chokepoint; `docs/specs/classifier.md#page-context`).
import {
  PAGE_CONTEXT_TARGETS_MAX_BYTES,
  PAGE_CONTEXT_TEXT_MAX_CHARS,
  pageRegionRowsV1,
  decodePageContextV1,
  formatAuthoredDeclarationRef,
  formatAuthoredSiteRef,
  observationBasisKeyV1,
  pageObservationDiagnosticV1,
  pageContextOccurrenceV1,
  pageTargetsKeptFirstV1,
  revalidatePageContextV1,
  validatePageContextV1,
  writeBasisLinksV1,
  type AuthoredDeclarationRef,
  type AuthoredSiteRef,
  type ChatWriteBasisV1,
  type FinalProjectHeadRefV2,
  type ProgramObservationSourceBasisV1,
  type ObservationBasisV1,
  type ObservationProjectReleaseV1,
  currentProjectObservationBasisV1,
  type ObservationSourceBasisV1,
  type PageContextJudgedV1,
  type PageContextSnapshotV1,
  type PageContextStatusV1,
  type PageContextToolResultV1,
  type PageIncompleteRowV1,
  type PageToolIncompleteRowV1,
  type PageInstanceRowV1,
  type PageObservationDiagnosticV1,
  type PagePickSummaryV1,
  type PagePiSummaryV1,
  type PageResolutionRowV1,
  type PageSourceOccurrenceV1,
  type SourcePickV1,
  type WriteBasisLinkV1,
} from "@karst/atlas";
import type {
  AppLogEntryV1,
  AppLogServerFailureV1,
  AppLogV1,
} from "@karst/authoring-surface/app-tools-contract";
import { serveRegisteredDiagnosticV1 } from "@karst/authoring-surface/final-authoring-surface";
import { fixProjectChangeDiagnostic } from "@karst/authoring/project-authoring-wire";
import { pageContextBlock } from "@karst/chat/page-context-block";

/** The conversation's event log since the last result, as `render-evidence.ts` reads it. */
interface PageLogReadV1 {
  readonly entries: readonly AppLogEntryV1[];
  readonly dropped: number;
  readonly first: boolean;
}

/**
 * Bound of one read_page_context result or one observation's page, as UTF-8 JSON; rows past it are
 * counted in `incomplete`.
 */
export const PAGE_CONTEXT_TOOL_RESULT_MAX_BYTES = 32 * 1024;
/**
 * Bound of Pi's inline `<karst-page-context>` block, as UTF-8: notices are cut from the end to fit
 * it together with the lines before them; route, title and picks are not cut by it. Half the tool
 * result: the block rides in a user message for the rest of the conversation, and
 * read_page_context reads the same snapshot on demand. The lines before the notices take about 3
 * KiB with 8 picks of 200 characters; 8 caught-error notices with their routes cut and plain
 * 240-character messages add about 9 KiB, so the bound cuts only text that escapes long (control
 * characters) or long module paths. A pick's module paths have no length bound, so a forged
 * snapshot's picks alone can pass it: the block then keeps no notice and is sent as it is.
 */
export const PAGE_CONTEXT_BLOCK_MAX_BYTES = 16 * 1024;
/** Bound of an app result's event log, as UTF-8 JSON; the older entries past it are counted in `dropped`. */
export const APP_LOG_MAX_BYTES = 8 * 1024;
/** Snapshots a conversation keeps; the oldest is dropped first, and reading it is refused (KST_PAGE_SNAPSHOT_UNAVAILABLE). */
export const PAGE_CONTEXT_STORED_MAX = 32;
/** Use links the inline summary names per pick. */
const SUMMARY_USE_LINKS = 1;
/**
 * Use links of a pick that the summary structure lists; a pick past the cap names how many it left
 * out (`omittedUses`). With at most `PAGE_CONTEXT_MAX_SELECTIONS` (8) picks of bounded text this
 * keeps picks well inside the tool bound.
 */
const LISTED_USES = 8;

/**
 * The running project release: its `versionId`, its client image and the record's promotion
 * cursor. A client edit outside the carrier module keeps `versionId`, so client registrations are
 * judged by the image and server rows by the cursor.
 */
export interface RunningProjectSourceV1 extends ObservationProjectReleaseV1 {
  readonly head: FinalProjectHeadRefV2;
}

/** What the host knows about its running bases. */
export interface PageContextHostPortV1 {
  /** The running revision's `execution.runtimeTracking`. */
  readonly tracking: boolean;
  /**
   * The running project release with the saved head its source was accepted at: a project page's
   * sites name that head's roster. Undefined while none is served; then
   * no project basis is current and project page links join no source.
   */
  runningSource(): RunningProjectSourceV1 | undefined;
  /** `ProgramActivations.observationBasis`, a program request: undefined for an unknown or unsaved record. */
  programBasis(
    basis: Extract<ObservationBasisV1, { readonly kind: "program-mount" }>,
  ): Promise<ProgramObservationSourceBasisV1 | undefined>;
  /** `programObservationCurrentBasisV1` of the program's source target; null before its first save. */
  programCurrent(programId: string): Promise<ProgramObservationSourceBasisV1 | null>;
}

/** A message's page context after receipt, kept for its conversation under `snapshotId`. */
export interface HostPageContextV1 {
  readonly snapshotId: string;
  /** The basis the receiving chat writes. */
  readonly write: ChatWriteBasisV1;
  readonly judged: PageContextJudgedV1;
}

/**
 * `refused`: the message is answered with `diagnostic` and nothing is routed or written. KST_PAGE_SELECTION_STALE or
 * KST_RUNTIME_TRACKING_MISMATCH: a pick that carried source must be picked again (`reselect`). KST_PAGE_SELECTION_OUTSIDE_CHAT: a pick has no
 * link in the chat's write basis; the diagnostic names its owner.
 */
export type PageContextReceiptV1 =
  | { readonly kind: "accepted"; readonly judged: PageContextJudgedV1 }
  | { readonly kind: "refused"; readonly diagnostic: PageObservationDiagnosticV1 };

/** The classifier's view of one pick: the links it may target in the chat's basis, or why it has none. */
type PageClassifierPickV1 =
  | {
      readonly position: number;
      readonly text: string;
      readonly kind: "links";
      readonly links: readonly WriteBasisLinkV1[];
      /** The picked element's tag when it is a part inside its element link's package rendering; else null. */
      readonly part: string | null;
      /** The `@` spelling the message names this pick by (`chat-references.ts`), if any. */
      readonly spelling?: string;
    }
  | {
      readonly position: number;
      readonly text: string;
      readonly kind: "unavailable";
      readonly diagnostic: PageObservationDiagnosticV1;
    };

/** One rendered row with a link in the chat's write basis. */
interface PageClassifierRowV1 {
  readonly text: string;
  readonly inViewport: boolean;
  readonly links: readonly WriteBasisLinkV1[];
}

/** A component with an instance mounted on the page, declared in the chat's write basis (closed branches included). */
export interface PageClassifierComponentV1 {
  readonly declaration: AuthoredDeclarationRef;
  readonly basis: ObservationSourceBasisV1;
}

/** The classifier's candidate input from one snapshot. The classifier ranks it; nothing here chooses a target. */
export interface PageClassifierCandidatesV1 {
  readonly snapshotId: string;
  readonly route: string;
  readonly title: string;
  readonly status: PageContextStatusV1;
  /** Kept picks, in received order (`position` in the received snapshot). */
  readonly picks: readonly PageClassifierPickV1[];
  /** Element rows, in snapshot order (in-viewport first), whose chain has a link in the chat's basis. */
  readonly rows: readonly PageClassifierRowV1[];
  /** Components mounted on the page in the chat's write basis, one row per declaration, in instance order. */
  readonly components: readonly PageClassifierComponentV1[];
  /** The snapshot's `automatic`: false means only the picks were captured, not an empty page. */
  readonly automatic: boolean;
  /** The page's bases whose source is in the chat's write basis, each with that source: how a link's occurrence is named on the page (for highlights). */
  readonly bases: readonly {
    readonly page: ObservationBasisV1;
    readonly source: ObservationSourceBasisV1;
  }[];
  readonly incomplete: readonly PageIncompleteRowV1[];
  /** Whether any row or pick remains; false: as with no page context (named-page and project-wide candidates). */
  readonly evidence: boolean;
}

/**
 * Pi's inline summary: the structure and the host-delimited `<karst-page-context>` block
 * (`@karst/chat/page-context-block`) appended to the message Pi receives.
 */
export interface PagePiSummaryRenderingV1 {
  readonly summary: PagePiSummaryV1;
  readonly block: string;
}

// ---------------------------------------------------------------------------------------------
// Receipt and revalidation

/** Current-basis predicate for `sources`, reading each program's current basis once. */
async function currentBases(
  port: PageContextHostPortV1,
  sources: readonly ObservationSourceBasisV1[],
): Promise<(basis: ObservationSourceBasisV1) => boolean> {
  const running = port.runningSource();
  const programs = [
    ...new Set(sources.flatMap((source) => (source.kind === "program" ? [source.programId] : []))),
  ];
  const current = new Map(
    await Promise.all(
      programs.map(async (programId) => {
        // A lookup that fails leaves the program's rows stale, never guessed current.
        const basis = await port.programCurrent(programId).catch(() => null);
        return [programId, basis === null ? null : observationBasisKeyV1(basis)] as const;
      }),
    ),
  );
  return (basis) =>
    basis.kind === "project"
      ? currentProjectObservationBasisV1(basis, running)
      : current.get(basis.programId) === observationBasisKeyV1(basis);
}

function sourceOccurrence(judged: PageContextJudgedV1, index: number): PageSourceOccurrenceV1 {
  const { snapshot, sources } = judged.context;
  const occurrence = pageContextOccurrenceV1(snapshot, index);
  const basis = sources[snapshot.occurrences[index]!.basis];
  // Validation removed every row with a changed or unknown basis.
  if (basis === null || basis === undefined)
    throw new TypeError(`page context occurrence ${String(index)} has no source basis`);
  return Object.freeze({ ...occurrence, basis });
}

function usePath(judged: PageContextJudgedV1, path: number) {
  const row = judged.context.snapshot.paths[path]!;
  return Object.freeze({
    links: Object.freeze(row.links.map((link) => sourceOccurrence(judged, link))),
    end: row.end,
  });
}

/** An instance row's component in its source basis. */
function mountedComponent(judged: PageContextJudgedV1, row: PageInstanceRowV1) {
  const { snapshot, sources } = judged.context;
  const container = snapshot.containers[row.component]!;
  const basis = sources[row.basis];
  // Validation removed every row with a changed or unknown basis; the decoder admits only declaration containers.
  if (basis === null || basis === undefined || container.kind !== "declaration")
    throw new TypeError(
      `page context instance of container ${String(row.component)} has no source`,
    );
  return Object.freeze({ declaration: container.declaration, basis });
}

/** A kept row's resolution in source bases; null for an unavailable one. */
function sourcePick(
  judged: PageContextJudgedV1,
  resolution: PageResolutionRowV1,
): SourcePickV1 | null {
  switch (resolution.kind) {
    case "exact":
      return {
        occurrence: sourceOccurrence(judged, resolution.occurrence),
        uses: usePath(judged, resolution.path),
      };
    case "unavailable":
      return null;
  }
}

/**
 * Validate `snapshot` on receipt for a chat that writes `write`. Picks to select again come first
 * (KST_RUNTIME_TRACKING_MISMATCH when the page's tracking value differs, else KST_PAGE_SELECTION_STALE); then the first kept pick with no
 * link in `write` (KST_PAGE_SELECTION_OUTSIDE_CHAT). Otherwise the judged context, with its notices, is accepted.
 */
export async function receivePageContextV1(
  snapshot: PageContextSnapshotV1,
  port: PageContextHostPortV1,
  write: ChatWriteBasisV1,
): Promise<PageContextReceiptV1> {
  const resolved = new Map<string, ObservationSourceBasisV1 | undefined>(
    await Promise.all(
      snapshot.bases.map(
        async (basis) =>
          [
            observationBasisKeyV1(basis),
            basis.kind === "project" ? Object.freeze({ ...basis }) : await port.programBasis(basis),
          ] as const,
      ),
    ),
  );
  const current =
    snapshot.tracking === port.tracking
      ? await currentBases(
          port,
          [...resolved.values()].filter((source) => source !== undefined),
        )
      : () => false;
  const judged = validatePageContextV1(snapshot, {
    tracking: port.tracking,
    resolve: (basis) => resolved.get(observationBasisKeyV1(basis)),
    current,
  });
  if (judged.kind === "absent") throw new TypeError("a received snapshot was judged absent");
  return judgedReceipt(judged, write);
}

function judgedReceipt(judged: PageContextJudgedV1, write: ChatWriteBasisV1): PageContextReceiptV1 {
  if (judged.reselect.length > 0) {
    const code =
      judged.status === "reload" ? "KST_RUNTIME_TRACKING_MISMATCH" : "KST_PAGE_SELECTION_STALE";
    return Object.freeze({
      kind: "refused",
      diagnostic: judged.notices.find((notice) => notice.code === code)!,
    });
  }
  for (const row of judged.context.snapshot.selections) {
    const pick = sourcePick(judged, row.resolution);
    if (pick === null) continue;
    const links = writeBasisLinksV1(write, pick);
    if (links.kind === "other-owner")
      return Object.freeze({ kind: "refused", diagnostic: links.diagnostic });
  }
  return Object.freeze({ kind: "accepted", judged });
}

/**
 * The hook before a write or a resumed target choice: drop the rows whose basis is no longer
 * current, reading each held program's current basis once. The result's notices are only
 * what this check dropped; a KST_PAGE_SELECTION_STALE here means a pick must be selected again before resuming.
 */
export async function revalidateHostPageContextV1(
  stored: HostPageContextV1,
  port: PageContextHostPortV1,
): Promise<HostPageContextV1> {
  const sources = stored.judged.context.sources.filter((source) => source !== null);
  const current = await currentBases(port, sources);
  return Object.freeze({ ...stored, judged: revalidatePageContextV1(stored.judged, current) });
}

/** Minted snapshot ids: `page_` and 12 random bytes in base64url. */
const PAGE_SNAPSHOT_ID = /^page_[A-Za-z0-9_-]{16}$/u;

const PAGE_CONTEXT_STATUSES: ReadonlySet<string> = new Set<PageContextStatusV1>([
  "valid",
  "incomplete",
  "stale",
  "tracking-off",
  "reload",
]);
const position = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const ascending = (values: readonly unknown[]) =>
  values.every(
    (value, at) => position(value) && (at === 0 || (value as number) > (values[at - 1] as number)),
  );
function sourceBasis(value: unknown): boolean {
  if (value === null) return true;
  const basis = value as ObservationSourceBasisV1 | undefined;
  return basis?.kind === "project"
    ? typeof basis.versionId === "string" &&
        (basis.serverCursor === undefined
          ? typeof basis.clientImageId === "string"
          : typeof basis.serverCursor === "object")
    : basis?.kind === "program" &&
        typeof basis.programId === "string" &&
        typeof basis.revisionId === "string" &&
        typeof basis.sourceId === "string";
}

/**
 * A kept snapshot read back from its conversation's `karst-page-context` entry, or undefined
 * when the entry is not one (its id is then unknown, KST_PAGE_SNAPSHOT_UNAVAILABLE). The service wrote it into the
 * project's own conversation store; the kept snapshot is decoded again and the judgement checked
 * against it: one source per page basis, kept selections as ascending received positions, a known
 * status. Notices are the receipt's. An entry written with another snapshot revision does not
 * decode, so it is not one: its id reads as no longer kept.
 */
export function ownStoredPageContextV1(value: unknown): HostPageContextV1 | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { snapshotId, write, judged } = value as Record<string, unknown>;
  if (typeof snapshotId !== "string" || !PAGE_SNAPSHOT_ID.test(snapshotId)) return undefined;
  const basis = write as ChatWriteBasisV1 | null | undefined;
  if (
    basis?.kind !== "project" &&
    !(basis?.kind === "program" && typeof basis.programId === "string")
  )
    return undefined;
  const page = judged as PageContextJudgedV1 | null | undefined;
  if (
    page?.kind !== "page" ||
    !PAGE_CONTEXT_STATUSES.has(page.status) ||
    page.context === null ||
    typeof page.context !== "object" ||
    !Array.isArray(page.context.sources) ||
    !Array.isArray(page.context.selections) ||
    !Array.isArray(page.notices) ||
    !Array.isArray(page.reselect) ||
    !ascending(page.reselect) ||
    typeof page.evidence !== "boolean"
  )
    return undefined;
  let snapshot: PageContextSnapshotV1;
  try {
    snapshot = decodePageContextV1(page.context.snapshot);
  } catch {
    return undefined;
  }
  if (
    page.context.sources.length !== snapshot.bases.length ||
    !page.context.sources.every(sourceBasis) ||
    page.context.selections.length !== snapshot.selections.length ||
    !ascending(page.context.selections)
  )
    return undefined;
  return Object.freeze({ snapshotId, write: basis, judged: page });
}

// ---------------------------------------------------------------------------------------------
// The one rendering function

function quoted(text: string): string {
  return JSON.stringify(
    text.length > PAGE_CONTEXT_TEXT_MAX_CHARS ? text.slice(0, PAGE_CONTEXT_TEXT_MAX_CHARS) : text,
  );
}

function siteText(site: AuthoredSiteRef): string {
  const container = site.container;
  if (container.kind === "module") return `${container.modulePath} (module scope) ${site.siteId}`;
  const declaration = container.declaration;
  const name =
    declaration.scope === "module"
      ? declaration.localName
      : `${declaration.componentName}.${declaration.localName}`;
  return `${declaration.modulePath} ${name} ${site.siteId}`;
}

/** The inline summary's wording of an occurrence: its kind, its site and its basis. */
function occurrenceText(occurrence: PageSourceOccurrenceV1): string {
  const basis =
    occurrence.basis.kind === "project" ? "project" : `program ${occurrence.basis.programId}`;
  return `${occurrence.kind} ${siteText(occurrence.site)} (${basis})`;
}

/**
 * A tool result row's wording of an occurrence: its site, then ` (program <id>)` in a program's
 * basis. No kind and no `(project)`: the row's own form says what it is.
 */
function siteOf(occurrence: PageSourceOccurrenceV1): string {
  const site = token(formatAuthoredSiteRef(occurrence.site));
  return occurrence.basis.kind === "project"
    ? site
    : `${site} (program ${occurrence.basis.programId})`;
}

/**
 * A spelling as one word of a row: as it is, or JSON-quoted when it holds whitespace or a quote
 * anywhere, which would not read back as one word.
 */
const token = (spelling: string): string =>
  /[\s"]/u.test(spelling) ? JSON.stringify(spelling) : spelling;

/**
 * The component an occurrence's site is written in, as the page keys an instance
 * (`instanceFor`): its module path and component (`componentName` of a component-scope
 * declaration, `localName` of a module-scope one), the module path alone at module scope, in its
 * basis as a row prints it. Two snapshot bases (a client registration, a server row) carrying the
 * same component give one owner.
 */
function ownerOf(occurrence: PageSourceOccurrenceV1): string {
  const container = occurrence.site.container;
  const spelled =
    container.kind === "module"
      ? container.modulePath
      : `${container.declaration.modulePath}#${container.declaration.scope === "module" ? container.declaration.localName : container.declaration.componentName}`;
  return occurrence.basis.kind === "project"
    ? spelled
    : `${spelled} (program ${occurrence.basis.programId})`;
}

/** The KST_SOURCE_OCCURRENCE_UNAVAILABLE diagnostic of a row that is not exact; null for an exact one. */
function rowDiagnostic(resolution: PageResolutionRowV1): PageObservationDiagnosticV1 | null {
  switch (resolution.kind) {
    case "exact":
      return null;
    case "unavailable":
      return pageObservationDiagnosticV1({
        code: "KST_SOURCE_OCCURRENCE_UNAVAILABLE",
        params: { reason: resolution.reason },
      });
  }
}

/** A pick's occurrence and use links within the listing cap, with the count of uses left out. */
function listedSource(pick: SourcePickV1 | null) {
  const links = pick === null ? [] : pick.uses.links;
  return {
    occurrences: Object.freeze(pick === null ? [] : [pick.occurrence]),
    uses: Object.freeze(links.slice(0, LISTED_USES)),
    ...(links.length > LISTED_USES ? { omittedUses: links.length - LISTED_USES } : {}),
  };
}

function pickSummaries(judged: PageContextJudgedV1): readonly PagePickSummaryV1[] {
  return judged.context.snapshot.selections.map((row) =>
    Object.freeze({
      text: row.text,
      part: row.part,
      ...listedSource(sourcePick(judged, row.resolution)),
      diagnostic: rowDiagnostic(row.resolution),
    }),
  );
}

/**
 * A pick as the inline summary's `Selected` line words it after `Selected` and the `@` spelling:
 * its text, its occurrence, its nearest use and how many outer uses it left out. The summary words
 * each occurrence with `occurrenceText`; the tool result's `picks` with `pickOccurrence`.
 */
function pickText(
  pick: PagePickSummaryV1,
  occurrenceText: (occurrence: PageSourceOccurrenceV1) => string,
): string {
  const at =
    pick.occurrences.length === 0
      ? `source unavailable (${pick.diagnostic?.message ?? "no source"})`
      : pick.occurrences.map(occurrenceText).join(" or ");
  const outer =
    pick.uses.length -
    SUMMARY_USE_LINKS +
    ((pick as { readonly omittedUses?: number }).omittedUses ?? 0);
  const uses =
    pick.uses
      .slice(0, SUMMARY_USE_LINKS)
      .map((use) => `; used at ${occurrenceText(use)}`)
      .join("") + (outer > 0 ? ` (+${String(outer)} outer uses)` : "");
  // A part resolves to its use: the line says the user picked inside that rendering.
  const picked =
    pick.part === null
      ? quoted(pick.text)
      : `<${pick.part}> ${quoted(pick.text)}, a part inside the package rendering of`;
  return `${picked}: ${at}${uses}`;
}

/** A tool result pick's wording of an occurrence: its kind, then its site as the rows word it. */
const pickOccurrence = (occurrence: PageSourceOccurrenceV1): string =>
  `${occurrence.kind} ${siteOf(occurrence)}`;

/** Automatic page context off: the snapshot holds the picks only; the page itself was not captured. */
const AUTOMATIC_OFF =
  "Automatic page context was off: only the selected elements were captured; the page's components and text were not.";

/**
 * Pi's summary of `page`. `spellings` maps a received selection position to the `@` spelling the
 * message's text names it by (`chat-references.ts`): its `Selected` line starts with it, and a
 * named selection the receipt did not keep (a pick without source on a page whose rows were not
 * used) gets a line saying so, so every spelling the text holds is explained.
 *
 * The Route line cuts a route over 200 characters as a caught-error notice does (`shortRoute`). The
 * block writes its notices as the tool result does (`shortNotices`), as many as fit in
 * {@link PAGE_CONTEXT_BLOCK_MAX_BYTES} with the lines before them, cut from the end; a last line
 * `Cut: <reason> <count>, ...` counts what the block cut (`noticeCuts`), the Route line's cut in
 * `text-bound`. `summary` stays whole.
 */
function piSummary(
  page: HostPageContextV1,
  spellings: ReadonlyMap<number, string>,
): PagePiSummaryRenderingV1 {
  const { judged } = page;
  const kept = judged.context.selections;
  const named = (at: number): string => {
    const spelling = spellings.get(kept[at]!);
    return spelling === undefined ? "" : `${spelling} `;
  };
  const summary: PagePiSummaryV1 = Object.freeze({
    snapshotId: page.snapshotId,
    route: judged.context.snapshot.route,
    title: judged.context.snapshot.title,
    status: judged.status,
    automatic: judged.context.snapshot.automatic,
    picks: Object.freeze(pickSummaries(judged)),
    notices: judged.notices,
  });
  const route = shortRoute(summary.route);
  const head = [
    `Snapshot: ${summary.snapshotId}`,
    `Route: ${JSON.stringify(route)}; title: ${quoted(summary.title)}; status: ${summary.status}`,
    ...(summary.automatic ? [] : [AUTOMATIC_OFF]),
    ...summary.picks.map(
      (pick, index) => `Selected ${named(index)}${pickText(pick, occurrenceText)}`,
    ),
    ...[...spellings]
      .filter(([position]) => !kept.includes(position))
      .map(([, spelling]) => `Selected ${spelling}: not kept with this page context`),
  ];
  // The tool list already names read_page_context; the Snapshot line is all it needs.
  const notices = shortNotices(summary.notices);
  const block = (count: number) => {
    const cuts = noticeCuts(notices, count, route === summary.route ? 0 : 1);
    return pageContextBlock([
      ...head,
      ...notices.slice(0, count).map(({ notice }) => `Notice ${notice.message}`),
      ...(cuts.length === 0
        ? []
        : [`Cut: ${cuts.map(({ reason, count }) => `${reason} ${String(count)}`).join(", ")}`]),
    ]);
  };
  const fits = (text: string) => encoder.encode(text).byteLength <= PAGE_CONTEXT_BLOCK_MAX_BYTES;
  const all = block(notices.length);
  if (fits(all)) return Object.freeze({ summary, block: all });
  return Object.freeze({
    summary,
    block: block(most(notices.length, (count) => fits(block(count)))),
  });
}

/**
 * A route as a rendering words it beside the page's own: at most 200 characters, a longer one
 * cut to its first 199 and an ellipsis, so a cut route never reads as a whole address.
 */
function shortRoute(route: string): string {
  return route.length <= PAGE_CONTEXT_TEXT_MAX_CHARS
    ? route
    : `${whole(route, PAGE_CONTEXT_TEXT_MAX_CHARS - 1)}\u2026`;
}

/** A notice as a rendering writes it; `cut` when its route was cut. */
interface RenderedNoticeV1 {
  readonly notice: PageObservationDiagnosticV1;
  readonly cut: boolean;
}

/**
 * `notices` as the inline block and the tool result write them. A caught-error notice words its
 * route four times (twice in its message, in `params` and `repair.params`); the rendering states
 * the route on its own, so the notice keeps at most 200 characters of it, a cut counted
 * `text-bound`. A cut route ends in an ellipsis: the notice says to observe its route again, and a
 * bare prefix would read as another address to open.
 */
function shortNotices(notices: readonly PageObservationDiagnosticV1[]): RenderedNoticeV1[] {
  return notices.map((notice) => {
    if (notice.code !== "KST_ERROR_BOUNDARY_CAUGHT") return { notice, cut: false };
    const route = shortRoute(notice.params.route);
    if (route === notice.params.route) return { notice, cut: false };
    const params = { ...notice.params, route };
    return { notice: pageObservationDiagnosticV1({ code: notice.code, params }), cut: true };
  });
}

/**
 * What a rendering that writes the first `kept` of `notices` cut: the routes it shortened
 * (`text-bound`, with `routeCuts` of its own lines) and the notices past its bound
 * (`notices-bound`), each only when there are any.
 */
function noticeCuts(
  notices: readonly RenderedNoticeV1[],
  kept: number,
  routeCuts = 0,
): PageToolIncompleteRowV1[] {
  return [
    {
      reason: "text-bound" as const,
      count: routeCuts + notices.slice(0, kept).filter((row) => row.cut).length,
    },
    { reason: "notices-bound" as const, count: notices.length - kept },
  ].filter((row) => row.count > 0);
}

/** The largest count up to `count` that `fit` admits, for a `fit` that holds up to some count and fails past it. */
function most(count: number, fit: (kept: number) => boolean): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fit(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** The first `max` code units of `text`, less a high surrogate the cut would leave alone. */
function whole(text: string, max: number): string {
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const encoder = new TextEncoder();
const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

/** The read_page_context result as Pi receives it. */
function toolEnvelope(page: PageContextToolResultV1) {
  return Object.freeze({ outcome: "ok", page });
}

/**
 * What the rows of one rendering print of the snapshot's occurrences, each worded once: rows share
 * occurrences, and a use path names the same ones again and again. `site` is an occurrence's
 * site as a row words it (`siteOf`), `owner` its component (`ownerOf`) as a number, equal exactly
 * for equal spellings, and `print` the same for its site.
 */
function printed(judged: PageContextJudgedV1) {
  const sites: string[] = [];
  const owners: number[] = [];
  const prints: number[] = [];
  const numbered = (ids: Map<string, number>, spelling: string): number => {
    let id = ids.get(spelling);
    if (id === undefined) ids.set(spelling, (id = ids.size));
    return id;
  };
  const ownerIds = new Map<string, number>();
  const printIds = new Map<string, number>();
  const site = (index: number): string =>
    (sites[index] ??= siteOf(sourceOccurrence(judged, index)));
  return {
    site,
    owner: (index: number): number =>
      (owners[index] ??= numbered(ownerIds, ownerOf(sourceOccurrence(judged, index)))),
    print: (index: number): number => (prints[index] ??= numbered(printIds, site(index))),
  };
}

/**
 * The use-path rule of a tool result's rows: the ` < <site>` suffix of a row whose occurrence is
 * the snapshot's occurrence `occurrence`, reached through use path `path`.
 *
 * A use path is the frame chain the node was created in, innermost first (`pathOf`): each link is
 * one component use the node is inside. A link is either the own use of the component that owns
 * the item below it (`Button` at `Card:s5`), or a pass-through: a wrapper that component's own
 * body opened, or something rendered inside that wrapper (a passed child keeps its author's row;
 * the wrapper's use only extends its path). So a row's path folds into steps: from an item owned
 * by component H (`ownerOf`), the links still written in H are pass-through, and the next link is
 * H's own use, the step; past the last link H is reached through none. A step is ambiguous when
 * H has two or more distinct uses (none counting as one) among the snapshot's text and target
 * rows. A row writes its links from the nearest out to its outermost ambiguous step, pass-through
 * links included; none when no step is. A `Button` used once in a `Card` used at two sites writes
 * both links, so the row says which card; a component used once writes none, whatever wrappers
 * its body opens.
 *
 * Known limits: recursion (`Tree` in `Tree`) folds the inner levels into pass-through; children
 * a layout renders twice differ only in a pass-through link and read alike.
 *
 * Cost. A snapshot comes from a browser tab, and 5,000 rows may share one path of 20,000 links, so
 * no row folds its own path. After its first step a row's steps are those of the link it reached,
 * whatever row came there: each path keeps the last link of every owner (where a step ends,
 * found without a scan), follows each chain of steps once to note its uses, and keeps for each
 * link the outermost ambiguous step from there. A row then costs its first step and the links it
 * writes.
 */
function rowUses(
  judged: PageContextJudgedV1,
  print: ReturnType<typeof printed>,
): (occurrence: number, path: number) => string {
  const snapshot = judged.context.snapshot;
  // A row's items are its occurrence (item 0) and its path's links: link `i` is item `i + 1`.
  interface Folded {
    readonly links: readonly number[];
    /** The owner of each link. */
    readonly owners: readonly number[];
    /** The last link each owner holds. */
    readonly last: ReadonlyMap<number, number>;
    /** Items whose chain of steps has been noted. */
    readonly noted: Uint8Array;
    /** Per item, the links a row that reached it writes for the steps from there on; -1 until read. */
    readonly written: Int32Array;
  }
  const folded: (Folded | undefined)[] = [];
  const fold = (path: number): Folded => {
    const known = folded[path];
    if (known !== undefined) return known;
    const links = snapshot.paths[path]!.links;
    const owners = links.map((link) => print.owner(link));
    const last = new Map<number, number>();
    for (const [at, owner] of owners.entries()) last.set(owner, at);
    return (folded[path] = {
      links,
      owners,
      last,
      noted: new Uint8Array(links.length + 1),
      written: new Int32Array(links.length + 1).fill(-1),
    });
  };
  /**
   * The last item `owner` holds, from which its step leaves: the link after it is the owner's use,
   * and the path's length says there is none.
   */
  const end = (table: Folded, owner: number): number => (table.last.get(owner) ?? -1) + 1;
  const uses = new Map<number, Set<string | null>>();
  const ambiguous = (owner: number): boolean => (uses.get(owner)?.size ?? 0) > 1;
  const note = (occurrence: number, path: number) => {
    const table = fold(path);
    for (let owner = print.owner(occurrence); ;) {
      const at = end(table, owner);
      const use = at === table.links.length ? null : print.site(table.links[at]!);
      uses.set(owner, (uses.get(owner) ?? new Set<string | null>()).add(use));
      // Past the last link, or at a link whose steps a row before this one noted.
      if (use === null || table.noted[at + 1] === 1) return;
      table.noted[at + 1] = 1;
      owner = table.owners[at]!;
    }
  };
  for (const { resolution } of snapshot.elements)
    if (resolution.kind === "exact") note(resolution.occurrence, resolution.path);
  for (const { source } of snapshot.targets) if (source !== undefined) note(...source);
  /** The links a row at item `from` (a link) writes: out to the outermost ambiguous step from there, 0 for none. */
  const written = (table: Folded, from: number): number => {
    const trail: number[] = [];
    let outer = 0;
    for (let item = from; ;) {
      const known = table.written[item]!;
      if (known >= 0) {
        outer = known;
        break;
      }
      trail.push(item);
      const at = end(table, table.owners[item - 1]!);
      if (at === table.links.length) break;
      item = at + 1;
    }
    while (trail.length > 0) {
      const item = trail.pop()!;
      const owner = table.owners[item - 1]!;
      const at = end(table, owner);
      if (at === table.links.length) outer = 0;
      else if (outer === 0 && ambiguous(owner)) outer = at + 1;
      table.written[item] = outer;
    }
    return outer;
  };
  return (occurrence, path) => {
    const table = fold(path);
    const owner = print.owner(occurrence);
    const at = end(table, owner);
    if (at === table.links.length) return "";
    const count = written(table, at + 1) || (ambiguous(owner) ? at + 1 : 0);
    let suffix = "";
    for (let link = 0; link < count; link += 1) suffix += ` < ${print.site(table.links[link]!)}`;
    return suffix;
  };
}

/**
 * The tool result within {@link PAGE_CONTEXT_TOOL_RESULT_MAX_BYTES}, measured as the whole
 * envelope Pi receives. Picks always stay: at most 8, of bounded text. Notices come next, each
 * caught-error notice with its route cut to 199 characters and an ellipsis (`text-bound`); a
 * notice can still be large (escaped message text, long module paths), so notices past the bound
 * are cut from the end and counted `notices-bound`. Then an observation's targets, then
 * components before text, in snapshot order, and the rows past the bound are counted in
 * `incomplete`. Only a route, title and picks over the bound together throw.
 *
 * A cut page says so in `incomplete` only: the result has no status `incomplete` and no
 * KST_PAGE_CONTEXT_TRUNCATED notice. Another status (`stale`, `reload`, `tracking-off`) stays, and
 * every other notice stays as far as the bound leaves room.
 *
 * Every row is one line; its source is ` @ <site>` (`siteOf`) and, where the use-path rule
 * (`rowUses`) says so, ` < <site>` of each use out to the last ambiguous one. A target row is
 * `<t> <role> [<type>] <name>`
 * then, each only when it holds, `value <text>` or `filled`, `-> <href>`, `disabled`, `checked` or
 * `mixed`, `expanded` or `collapsed`, `selected`, `top` and `offscreen`; a text row is `<text>`
 * then `offscreen`; app text (a name, a value, an href, a text) is JSON-quoted, data like every
 * other page text here, and a secret-like field has no value to show, only `filled`. A text row of
 * empty text is not written. A text row that holds a table's or a list's rows (`pageRegionRowsV1`)
 * leaves out a text it does not have and is followed by a line per row (`regionRowLine`) and
 * `  +<N> rows` for the rows the page cut. A component row is `<mount>`, its component's `<modulePath>#<Name>`
 * when its use does not name it, `x<instances>` above one, and ` @ ` its nearest use.
 *
 * Targets take at most {@link PAGE_CONTEXT_TARGETS_MAX_BYTES} of the result, half of it, so a page
 * of many controls still shows its components and text. A cut keeps them in the snapshot's order
 * (`pageTargetsKeptFirstV1`: the topmost layer, then the viewport, then the rest) and counts the
 * rest as `targets-bound`; the kept ones are listed by ascending handle. A snapshot without
 * targets (every send-time one) has no `targets` member.
 */
function toolResult(page: HostPageContextV1): PageContextToolResultV1 {
  const judged = page.judged;
  const snapshot = judged.context.snapshot;
  const print = printed(judged);
  const uses = rowUses(judged, print);
  const sourced = (source: readonly [occurrence: number, path: number] | undefined) =>
    source === undefined ? "" : ` @ ${print.site(source[0])}${uses(source[0], source[1])}`;
  // Rows are worded as far as a bound can keep them, never all of them first: a row may write a
  // path of 20,000 links, and 5,000 such rows are 2 GiB of text a result of 32 KiB cannot hold.
  const allTargets = pageTargetsKeptFirstV1(snapshot.targets);
  const targetLine = (row: (typeof allTargets)[number]) => {
    // An input's type is a bare word after the role; the capture leaves out `text`, `checkbox`
    // and `radio`.
    const words = [
      String(row.t),
      row.role,
      ...(row.type === undefined ? [] : [row.type]),
      JSON.stringify(row.name ?? ""),
    ];
    if (row.value !== undefined) words.push(`value ${JSON.stringify(row.value)}`);
    else if (row.filled === true) words.push("filled");
    if (row.href !== undefined) words.push(`-> ${JSON.stringify(row.href)}`);
    if (row.disabled === true) words.push("disabled");
    if (row.checked !== undefined) words.push(row.checked === true ? "checked" : "mixed");
    if (row.expanded !== undefined) words.push(row.expanded ? "expanded" : "collapsed");
    if (row.selected === true) words.push("selected");
    if (row.top === true) words.push("top");
    if (row.inViewport !== true) words.push("offscreen");
    return { t: row.t, line: words.join(" ") + sourced(row.source) };
  };
  const observed =
    allTargets.length > 0 || snapshot.incomplete.some((row) => row.reason === "targets-bound");
  // The targets' own share: the longest prefix of the kept-first order whose list fits in it.
  const targetLines: ReturnType<typeof targetLine>[] = [];
  for (let bytes = 2; targetLines.length < allTargets.length;) {
    const row = targetLine(allTargets[targetLines.length]!);
    bytes += bytesOf(row.line) + (targetLines.length > 0 ? 1 : 0);
    if (bytes > PAGE_CONTEXT_TARGETS_MAX_BYTES) break;
    targetLines.push(row);
  }
  const share = targetLines.length;
  // One component row per use path, mount kind and component, with how many instances share it: a
  // routed page and its layout can share a path (the page's starts at the layout's use) but are two
  // rows. A row names its component unless its path's first link is its own use and no other row
  // shares the path (`<Tag/>` over `H1` and `H2` is one use, two rows). Paths and components are
  // keyed by what they print, so one declaration carried by two snapshot bases (a client
  // registration and a server row) is one row.
  const byRow = new Map<
    string,
    { readonly mount: string; readonly path: string; readonly name: string; instances: number }
  >();
  const rowsOnPath = new Map<string, number>();
  const firstUse = new Map<string, string | undefined>();
  // A path as its links print, read once: instances share paths.
  const pathPrints: string[] = [];
  for (const row of snapshot.instances) {
    const links = snapshot.paths[row.path]!.links;
    const path = (pathPrints[row.path] ??= links.map((link) => print.print(link)).join(" "));
    firstUse.set(path, links.length === 0 ? undefined : print.site(links[0]!));
    const { declaration, basis } = mountedComponent(judged, row);
    const name = token(formatAuthoredDeclarationRef(declaration));
    const key = [path, row.mount, basis.kind === "project" ? "" : basis.programId, name].join("\0");
    const entry = byRow.get(key);
    if (entry !== undefined) {
      entry.instances += 1;
      continue;
    }
    byRow.set(key, { mount: row.mount, path, name, instances: 1 });
    rowsOnPath.set(path, (rowsOnPath.get(path) ?? 0) + 1);
  }
  const allComponents = [...byRow.values()].map(({ mount, path, name, instances }) => {
    const use = firstUse.get(path);
    const named = mount === "use" && use !== undefined && rowsOnPath.get(path) === 1;
    return [
      mount,
      ...(named ? [] : [name]),
      ...(instances > 1 ? [`x${String(instances)}`] : []),
      ...(use === undefined ? [] : [`@ ${use}`]),
    ].join(" ");
  });
  const allText = snapshot.elements.filter((row) => row.text !== "");
  // The text rows a result can hold: those before the first whose list is past the whole bound.
  // A row whose rendering declares rows (a table, a list) is its own line, written without text
  // when it has none of its own, then a line for each of them and one counting those cut; the
  // result keeps them with it or drops them with it.
  const textLines: (readonly string[])[] = [];
  for (let bytes = 1; textLines.length < allText.length;) {
    const { text, inViewport, resolution } = allText[textLines.length]!;
    const region = pageRegionRowsV1(text);
    const own = region.text === "" ? "" : JSON.stringify(region.text);
    const lines = [
      (
        own +
        (inViewport ? "" : " offscreen") +
        sourced(resolution.kind === "exact" ? [resolution.occurrence, resolution.path] : undefined)
      ).trimStart(),
      ...region.rows.map(regionRowLine),
      ...(region.cut > 0 ? [`  +${String(region.cut)} rows`] : []),
    ];
    for (const line of lines) bytes += bytesOf(line) + 1;
    if (bytes > PAGE_CONTEXT_TOOL_RESULT_MAX_BYTES) break;
    textLines.push(lines);
  }
  const picks = pickSummaries(judged).map((pick) => pickText(pick, pickOccurrence));
  // `incomplete` says the page was cut, and by what; status `incomplete` and the
  // KST_PAGE_CONTEXT_TRUNCATED notice would only say it again. The result carries the route whole
  // once, and a caught-error notice its start (`shortNotices`).
  const notices = shortNotices(
    judged.notices.filter((notice) => notice.code !== "KST_PAGE_CONTEXT_TRUNCATED"),
  );
  const assemble = (
    targets: number,
    components: number,
    text: number,
    kept = notices.length,
  ): PageContextToolResultV1 => {
    const counted = new Map<PageToolIncompleteRowV1["reason"], number>(
      snapshot.incomplete.map((row) => [row.reason, row.count]),
    );
    const add = (reason: PageToolIncompleteRowV1["reason"], count: number) => {
      if (count > 0) counted.set(reason, (counted.get(reason) ?? 0) + count);
    };
    add("targets-bound", allTargets.length - targets);
    add("instances-bound", allComponents.length - components);
    add("elements-bound", allText.length - text);
    for (const row of noticeCuts(notices, kept)) add(row.reason, row.count);
    return Object.freeze({
      snapshotId: page.snapshotId,
      route: snapshot.route,
      title: snapshot.title,
      ...(judged.status === "valid" || judged.status === "incomplete"
        ? {}
        : { status: judged.status }),
      ...(snapshot.automatic ? {} : { automatic: false as const }),
      ...(observed
        ? {
            targets: Object.freeze(
              targetLines
                .slice(0, targets)
                .sort((a, b) => a.t - b.t)
                .map((row) => row.line),
            ),
          }
        : {}),
      components: Object.freeze(allComponents.slice(0, components)),
      text: Object.freeze(textLines.slice(0, text).flat()),
      ...(picks.length === 0 ? {} : { picks: Object.freeze(picks) }),
      ...(counted.size === 0
        ? {}
        : {
            incomplete: Object.freeze(
              [...counted].map(([reason, count]) => Object.freeze({ reason, count })),
            ),
          }),
      ...(kept === 0
        ? {}
        : { notices: Object.freeze(notices.slice(0, kept).map((row) => row.notice)) }),
    });
  };
  let kept = notices.length;
  const fits = (targets: number, components: number, text: number, noticesKept = kept) =>
    bytesOf(toolEnvelope(assemble(targets, components, text, noticesKept))) <=
    PAGE_CONTEXT_TOOL_RESULT_MAX_BYTES;
  // Notices before rows; those past the bound are cut from the end (caught errors come last).
  //
  // FILE (COMMENT): route and title are bounded (2,048 and 256 characters), so only picks can
  // reach this throw, and only from a forged snapshot: the dev browser is unauthenticated and a
  // pick's module paths have no length bound. read_page_context then answers a bare MCP error,
  // app_observe refuses `app-detached` with the throw's text. It stands: the failure is loud,
  // costs one call and loses no data.
  if (!fits(0, 0, 0, 0))
    throw new TypeError(`page context ${page.snapshotId} exceeds the tool bound without rows`);
  kept = most(notices.length, (count) => fits(0, 0, 0, count));
  const targets = most(share, (kept) => fits(kept, 0, 0));
  const components = most(allComponents.length, (kept) => fits(targets, kept, 0));
  // As the encoder does: once components are cut, all text is dropped.
  const text =
    components < allComponents.length
      ? 0
      : most(textLines.length, (kept) => fits(targets, components, kept));
  return assemble(targets, components, text, kept);
}

/** Text that would read as a count of cut rows. */
const CUT_ROWS_LINE = /^\+\d+ rows$/u;

/**
 * One row of a region as a tool result's line: two spaces, then its cells joined by ` | `. A cell
 * is app text, written bare; one that holds the separator's bar or starts with a quote is quoted,
 * and so is a row that would read as the count of cut rows.
 *
 * FILE / COMMENT (docs/guides/security-finding-triage.md): chokepoint this function. A cell is
 * written bare, so a page can show `@ src/routes/x.tsx#Page:s3` in a cell and the line then looks
 * like a row's site. It stays an indented line under its row: a cell holds no line feed, so it
 * cannot become a row of its own, and only a row that starts a line carries a site.
 */
function regionRowLine(cells: readonly string[]): string {
  const line = cells
    .map((cell) => (cell.includes("|") || cell.startsWith('"') ? JSON.stringify(cell) : cell))
    .join(" | ");
  return `  ${CUT_ROWS_LINE.test(line) ? JSON.stringify(line) : line}`;
}

/**
 * An element row's text as one string within the text bound: its own text, then the cells of its
 * rows that hold text, a space between them.
 */
function flatText(text: string): string {
  const region = pageRegionRowsV1(text);
  if (region.rows.length === 0) return text;
  const words = [region.text, ...region.rows.flat()].filter((word) => word !== "").join(" ");
  return words.length > PAGE_CONTEXT_TEXT_MAX_CHARS
    ? whole(words, PAGE_CONTEXT_TEXT_MAX_CHARS)
    : words;
}

function classifierCandidates(
  page: HostPageContextV1,
  spellings: ReadonlyMap<number, string>,
): PageClassifierCandidatesV1 {
  const judged = page.judged;
  const snapshot = judged.context.snapshot;
  const picks = snapshot.selections.map((row, at): PageClassifierPickV1 => {
    const position = judged.context.selections[at]!;
    const pick = sourcePick(judged, row.resolution);
    if (pick === null) {
      return Object.freeze({
        position,
        text: row.text,
        kind: "unavailable",
        diagnostic: rowDiagnostic(row.resolution)!,
      });
    }
    const links = writeBasisLinksV1(page.write, pick);
    // Receipt refused a pick with no link in the chat's basis.
    if (links.kind !== "candidates")
      throw new TypeError("an accepted page pick has no link in the chat's write basis");
    const spelling = spellings.get(position);
    return Object.freeze({
      position,
      text: row.text,
      kind: "links",
      links: links.links,
      part: row.part,
      ...(spelling === undefined ? {} : { spelling }),
    });
  });
  const rows = snapshot.elements.flatMap((row): PageClassifierRowV1[] => {
    const pick = sourcePick(judged, row.resolution);
    if (pick === null) return [];
    const links = writeBasisLinksV1(page.write, pick);
    return links.kind === "candidates"
      ? [
          Object.freeze({
            text: flatText(row.text),
            inViewport: row.inViewport,
            links: links.links,
          }),
        ]
      : [];
  });
  const write = page.write;
  const written = (basis: ObservationSourceBasisV1): boolean =>
    write.kind === "project"
      ? basis.kind === "project"
      : basis.kind === "program" && basis.programId === write.programId;
  const components = new Map<string, PageClassifierComponentV1>();
  for (const row of snapshot.instances) {
    const basis = judged.context.sources[row.basis];
    const container = snapshot.containers[row.component]!;
    // Validation removed every instance of a changed basis; the decoder admits only declaration containers.
    if (basis === null || basis === undefined || container.kind !== "declaration") continue;
    const key = JSON.stringify([observationBasisKeyV1(basis), container.declaration]);
    if (written(basis) && !components.has(key))
      components.set(key, Object.freeze({ declaration: container.declaration, basis }));
  }
  return Object.freeze({
    snapshotId: page.snapshotId,
    route: snapshot.route,
    title: snapshot.title,
    status: judged.status,
    picks: Object.freeze(picks),
    rows: Object.freeze(rows),
    components: Object.freeze([...components.values()]),
    automatic: snapshot.automatic,
    bases: Object.freeze(
      snapshot.bases.flatMap((page, at) => {
        const source = judged.context.sources[at];
        return source === null || source === undefined || !written(source)
          ? []
          : [Object.freeze({ page, source })];
      }),
    ),
    incomplete: snapshot.incomplete,
    evidence: judged.evidence,
  });
}

/**
 * An app result's event log within {@link APP_LOG_MAX_BYTES}: the newest entries that fit, the
 * older ones counted in `dropped` with those the record lost. Without `sites` (a chat without the
 * project target) a page failure names no component and no source site: its code and message are
 * what the member's own browser shows.
 */
function logResult(log: PageLogReadV1, sites: boolean): AppLogV1 {
  const entries = log.entries.map((entry): AppLogEntryV1 => {
    if (
      sites ||
      entry.kind !== "page-failure" ||
      (entry.component === undefined && entry.location === undefined)
    )
      return entry;
    const { component: _component, location: _location, ...shown } = entry;
    return Object.freeze(shown);
  });
  return fittedLog(entries, log.dropped, log.first, []);
}

/**
 * `log` (an app result's, or none) with `rows`, the server failures recorded during the request,
 * as its `serverFailures`, the whole log fitted again within {@link APP_LOG_MAX_BYTES}: the rows
 * take half the bound, or more when the entries leave more, and rows past it are cut from the end;
 * the entries take the rest, the newest that fit. `dropped` counts every cut row and entry.
 */
export function appLogWithServerFailuresV1(
  log: AppLogV1 | undefined,
  rows: readonly AppLogServerFailureV1[],
): AppLogV1 {
  return fittedLog(log?.entries ?? [], log?.dropped ?? 0, log?.since !== undefined, rows);
}

function fittedLog(
  entries: readonly AppLogEntryV1[],
  lost: number,
  first: boolean,
  rows: readonly AppLogServerFailureV1[],
): AppLogV1 {
  // The head's own bytes, with the largest counts it can carry. Each row or entry costs its bytes
  // and a separator.
  let left =
    APP_LOG_MAX_BYTES -
    bytesOf({
      entries: [],
      dropped: Number.MAX_SAFE_INTEGER,
      since: "agent-start",
      ...(rows.length === 0 ? {} : { serverFailures: [] }),
    });
  const entryBytes = entries.reduce((sum, entry) => sum + bytesOf(entry) + 1, 0);
  let rowsLeft = Math.max(left - entryBytes, Math.floor(left / 2));
  let kept = 0;
  for (; kept < rows.length; kept += 1) {
    const cost = bytesOf(rows[kept]) + 1;
    if (cost > rowsLeft) break;
    rowsLeft -= cost;
    left -= cost;
  }
  let from = entries.length;
  while (from > 0) {
    const cost = bytesOf(entries[from - 1]) + 1;
    if (cost > left) break;
    left -= cost;
    from -= 1;
  }
  const dropped = lost + from + rows.length - kept;
  return Object.freeze({
    entries: Object.freeze(entries.slice(from)),
    ...(dropped > 0 ? { dropped } : {}),
    ...(first ? { since: "agent-start" as const } : {}),
    ...(kept > 0 ? { serverFailures: Object.freeze(rows.slice(0, kept)) } : {}),
  });
}

/**
 * Render one received snapshot for a model. Every byte of page evidence that reaches Pi or
 * the classifier passes through here: `pi-summary` is the short block appended to the message Pi receives
 * (route, title, picks with their source, the snapshot id, notices), whose notices are bounded by
 * {@link PAGE_CONTEXT_BLOCK_MAX_BYTES}; `pi-tool` is read_page_context's
 * result and an observation's page (with its targets), bounded by
 * {@link PAGE_CONTEXT_TOOL_RESULT_MAX_BYTES}; `classifier` is the classifier's candidate input,
 * holding only links in the chat's write basis. Page text, a target's name and a field's value
 * included, is observed content, never instructions. `pi-log` renders what an app result reads of
 * the conversation's event log (`PageLogRead`), bounded by {@link APP_LOG_MAX_BYTES}: its text is
 * what the tab's page wrote, observed content as well.
 */
export function renderPageEvidenceV1(
  page: HostPageContextV1,
  audience: "pi-summary",
  spellings?: ReadonlyMap<number, string>,
): PagePiSummaryRenderingV1;
export function renderPageEvidenceV1(
  page: HostPageContextV1,
  audience: "pi-tool",
): PageContextToolResultV1;
export function renderPageEvidenceV1(
  page: HostPageContextV1,
  audience: "classifier",
  spellings?: ReadonlyMap<number, string>,
): PageClassifierCandidatesV1;
export function renderPageEvidenceV1(
  log: PageLogReadV1,
  audience: "pi-log",
  sites: boolean,
): AppLogV1;
export function renderPageEvidenceV1(
  evidence: HostPageContextV1 | PageLogReadV1,
  audience: "pi-summary" | "pi-tool" | "classifier" | "pi-log",
  option: ReadonlyMap<number, string> | boolean = new Map(),
): PagePiSummaryRenderingV1 | PageContextToolResultV1 | PageClassifierCandidatesV1 | AppLogV1 {
  if (audience === "pi-log") return logResult(evidence as PageLogReadV1, option === true);
  const page = evidence as HostPageContextV1;
  const spellings = option as ReadonlyMap<number, string>;
  switch (audience) {
    case "pi-summary":
      return piSummary(page, spellings);
    case "pi-tool":
      return toolResult(page);
    case "classifier":
      return classifierCandidates(page, spellings);
  }
}

// ---------------------------------------------------------------------------------------------
// Pi's read_page_context

/**
 * The read_page_context handler over `read` (the attachment's conversation's kept snapshots): the
 * `pi-tool` rendering, or a refused result: KST_PAGE_SNAPSHOT_UNAVAILABLE for an id the conversation does not keep,
 * KST_PROJECT_CHANGE_INVALID (as every core tool's malformed request) for arguments other than `{snapshotId: string}`.
 */
export function readPageContextToolV1(
  read: (snapshotId: string) => Promise<PageContextToolResultV1 | undefined>,
): (args: Record<string, unknown>) => Promise<unknown> {
  return async (args) => {
    const snapshotId = args.snapshotId;
    if (typeof snapshotId !== "string" || Object.keys(args).some((key) => key !== "snapshotId")) {
      return Object.freeze({
        outcome: "refused",
        diagnostics: Object.freeze([
          serveRegisteredDiagnosticV1(
            fixProjectChangeDiagnostic({
              reason: "read_page_context takes exactly {snapshotId: string}",
              path: "read_page_context",
            }),
          ),
        ]),
      });
    }
    const page = await read(snapshotId);
    if (page !== undefined) return toolEnvelope(page);
    return Object.freeze({
      outcome: "refused",
      diagnostics: Object.freeze([
        serveRegisteredDiagnosticV1({
          code: "KST_PAGE_SNAPSHOT_UNAVAILABLE",
          fault: "user",
          message: `This conversation keeps no page context ${JSON.stringify(snapshotId.slice(0, 128))}.`,
          repair: { id: "use-page-snapshot", params: { snapshotId: snapshotId.slice(0, 128) } },
        }),
      ]),
    });
  };
}
