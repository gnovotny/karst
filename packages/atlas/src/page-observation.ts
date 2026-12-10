/**
 * Runtime tracking records and the live page interface, with the coded diagnostics of page
 * targeting.
 *
 * Problem: two `<InfoCard title="Orders" />` and `<InfoCard title="Customers" />` uses render
 * their headings from one `<h3>` in `InfoCard`. A picked heading must name that `<h3>`
 * occurrence, the second `InfoCard` use, and the basis each was authored in; text and DOM order
 * cannot. These records name authored occurrences in an exact basis. Rendered instances are
 * page-local handles: no record here is a Solid owner, a prop or state, and no instance is
 * serialized (the page-context snapshot carries use paths, never instance identities).
 *
 * The interface is generic over the page's node type so this neutral package holds no DOM types;
 * the client runtime implements it and Helm consumes it.
 */
import type { AuthoredSiteRef, ProgramAuthoredSiteBasisV1 } from "./authored-site-roster";
import type { AuthoredDeclarationRef } from "./project-correspondence";

// ---------------------------------------------------------------------------------------------
// Bases

/**
 * The promotion cursor of the accepted record a server render ran for (the bootstrap grant's or
 * the delivery open's `cursor`). A server-only edit keeps the browser release `versionId` while
 * server source, and so the positional site ids of server rows, changes: rows rendered on the
 * server name this cursor beside the release.
 */
export interface ObservationServerCursorV1 {
  readonly epoch: string;
  readonly seq: number;
}

/**
 * The release a client registration names: its `versionId` and the client image it installed.
 * `versionId` is the release's carrier module id, which a client edit outside that module keeps;
 * the client image changes with any client byte, so client sites change only with it.
 */
export interface ObservationReleaseV1 {
  readonly versionId: `b3:${string}`;
  readonly clientImageId: `b3:${string}`;
}

/**
 * A project basis: the browser release (`versionId`), and either the client image a client
 * registration installed or the promotion cursor a server render ran at.
 */
export type ProjectObservationBasisV1 =
  | {
      readonly kind: "project";
      readonly versionId: `b3:${string}`;
      readonly clientImageId: `b3:${string}`;
      readonly serverCursor?: undefined;
    }
  | {
      readonly kind: "project";
      readonly versionId: `b3:${string}`;
      readonly serverCursor: ObservationServerCursorV1;
      readonly clientImageId?: undefined;
    };

/**
 * A basis as the page names it. `project` is the running project release (`versionId`, plus
 * `clientImageId` for client registrations and `serverCursor` for server rows). `program` is one
 * program mount: the page knows its activation and the record it runs, never the roster
 * `sourceId`; the host resolves it to an {@link ObservationSourceBasisV1}.
 */
export type ObservationBasisV1 =
  | ProjectObservationBasisV1
  | {
      readonly kind: "program-mount";
      readonly activationId: string;
      readonly programRevisionId: `mpr1_b3:${string}`;
      readonly siteRosterId: `b3:${string}`;
    };

/**
 * A program source basis: the roster basis of a saved revision (`ProgramAuthoredSiteBasisV1` with a
 * non-null `revisionId`). Program, revision and `sourceId`: an unchanged revision resolves
 * differently once the application context changes, so program and revision alone never identify
 * it. An unsaved candidate or first preview has no source basis (`provisional`).
 */
export interface ProgramObservationSourceBasisV1 extends ProgramAuthoredSiteBasisV1 {
  readonly revisionId: `mpr1_b3:${string}`;
}

/**
 * The exact source basis the host resolves a page basis to: the running
 * project version, or a program roster basis.
 *
 * Current: a project basis is current while its `versionId` is the running version and its
 * `clientImageId` the running client image (a client registration) or its `serverCursor` the
 * running record's promotion cursor (a server row). A program
 * basis is current while it equals the program's source-target roster basis, which names the saved
 * head revision and the `sourceId` of the current application context
 * (`programObservationCurrentBasisV1` in project-service).
 */
export type ObservationSourceBasisV1 = ProjectObservationBasisV1 | ProgramObservationSourceBasisV1;

/**
 * A release as a project basis is judged against: the browser release of one promotion record and
 * that record's promotion cursor.
 */
export interface ObservationProjectReleaseV1 {
  readonly versionId: string;
  readonly clientImageId: string;
  readonly serverCursor: ObservationServerCursorV1;
}

/**
 * Whether a project basis names `release`. `versionId` alone does not name the running code: a
 * client edit outside the carrier module keeps it while the client image changes, and a
 * server-only edit keeps it while server site ids change. So a client registration is judged by
 * its image and a server row by its cursor.
 */
export function currentProjectObservationBasisV1(
  basis: ProjectObservationBasisV1,
  release: ObservationProjectReleaseV1 | undefined,
): boolean {
  return (
    release !== undefined &&
    basis.versionId === release.versionId &&
    (basis.serverCursor === undefined
      ? basis.clientImageId === release.clientImageId
      : basis.serverCursor.epoch === release.serverCursor.epoch &&
        basis.serverCursor.seq === release.serverCursor.seq)
  );
}

/** One string per basis; equal exactly when the bases are equal. */
export function observationBasisKeyV1(
  basis: ObservationBasisV1 | ObservationSourceBasisV1,
): string {
  switch (basis.kind) {
    case "project":
      return basis.serverCursor === undefined
        ? `project\0${basis.versionId}\0${basis.clientImageId}`
        : `project\0${basis.versionId}\0${basis.serverCursor.epoch}\0${String(basis.serverCursor.seq)}`;
    case "program-mount":
      return `program-mount\0${basis.activationId}\0${basis.programRevisionId}\0${basis.siteRosterId}`;
    case "program":
      return `program\0${basis.programId}\0${basis.revisionId}\0${basis.sourceId}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Records

/**
 * Occurrence kinds now, following the roster element row's head: `intrinsic` for an
 * intrinsic head, `component-use` for a component head. Later kinds (a loop or expression region)
 * extend this list.
 */
export const SOURCE_OCCURRENCE_KINDS_V1 = Object.freeze(["intrinsic", "component-use"] as const);
export type SourceOccurrenceKindV1 = (typeof SOURCE_OCCURRENCE_KINDS_V1)[number];

/**
 * One authored occurrence in an exact basis. `intrinsic` is an authored intrinsic element row;
 * `component-use` the element row that invoked a component (package components included: package
 * output resolves to its authored use, never to a package-internal element). Module scope is not a
 * kind: an element rendered outside any component instance is an intrinsic or use whose container
 * is the module or a module-level declaration.
 */
export interface SourceOccurrenceV1<B = ObservationBasisV1> {
  readonly kind: SourceOccurrenceKindV1;
  readonly basis: B;
  readonly site: AuthoredSiteRef;
}

/**
 * Why an occurrence or a use-path link is unavailable. Closed (KST_SOURCE_OCCURRENCE_UNAVAILABLE).
 * - `tracking-off`: the project runs with `execution.runtimeTracking: false`.
 * - `unregistered-node`: a node with no registration and no registered ancestor in its use
 *   context (a library calling `document.createElement` itself, foreign DOM), or server output
 *   with no evidence attribute (a cacheable region artifact, untracked SSR, past the bounds).
 * - `provisional`: output that is not a saved revision: an uncommitted render, or a program mount
 *   running a streamed candidate or a first preview. The host resolves no source basis for
 *   such a record; it is never a durable edit target.
 * - `use-unavailable`: the use that placed the output is not known (a server use resolved after
 *   the shell).
 * - `basis-unknown`: the host cannot resolve the named basis (an unissued or evicted activation).
 * - `evidence-unavailable`: a server-rendered node whose evidence row is not usable: its
 *   attempt's evidence was refused (KST_SSR_EVIDENCE_MALFORMED), or a delivery replacing its region failed after it
 *   began applying.
 * - `claim-mismatch`: hydration claimed a server-rendered node for a client occurrence other than
 *   the server row's.
 */
export const OBSERVATION_UNAVAILABLE_REASONS_V1 = Object.freeze([
  "tracking-off",
  "unregistered-node",
  "provisional",
  "use-unavailable",
  "basis-unknown",
  "evidence-unavailable",
  "claim-mismatch",
] as const);
export type ObservationUnavailableReasonV1 = (typeof OBSERVATION_UNAVAILABLE_REASONS_V1)[number];

/**
 * The component uses from an output to its root, innermost first. Each link carries its own basis:
 * a program `<InfoCard>` use can render a project `<h3>`. `end` is null when the path reaches
 * the root; otherwise the reason the next link is unknown.
 */
export interface UsePathV1<B = ObservationBasisV1> {
  readonly links: readonly SourceOccurrenceV1<B>[];
  readonly end: ObservationUnavailableReasonV1 | null;
}

declare const RENDERED_INSTANCE: unique symbol;
/**
 * A rendered component instance: a runtime-lifetime, page-local handle (a compiled registry slot
 * or an interpreted record). Opaque, never derived from DOM order and never sent to the host.
 */
export interface RenderedInstanceV1 {
  readonly [RENDERED_INSTANCE]: true;
}

/**
 * A node's resolution. An exact result names the instance whose
 * evaluation created the node (null at module scope) and the use path that placed it. A passed
 * child keeps its own occurrence; the wrapper's use only extends its path.
 */
export type ObservationResolutionV1<B = ObservationBasisV1> =
  | {
      readonly kind: "exact";
      readonly occurrence: SourceOccurrenceV1<B>;
      readonly instance: RenderedInstanceV1 | null;
      readonly uses: UsePathV1<B>;
    }
  | { readonly kind: "unavailable"; readonly reason: ObservationUnavailableReasonV1 };

/**
 * How a mounted instance was mounted. `use`: a written JSX use of its own (`uses.links[0]`, or,
 * when its row is not proven, `links` is empty and `end` is `use-unavailable`). `route`: a router
 * mounted it as a route level. `entry`: the application entry. `other`: anything else (`<Dynamic>`,
 * `as=`, `lazy()`). A direct `Comp(props)` call mounts no instance: it runs in its caller's.
 */
export const INSTANCE_MOUNTS_V1 = Object.freeze(["use", "route", "entry", "other"] as const);
export type InstanceMountV1 = (typeof INSTANCE_MOUNTS_V1)[number];

/**
 * A mounted component instance on the active page: the authored component it runs (in the basis
 * that declares it), how it was mounted, and its use path from where it was mounted outward. A
 * `use` instance's path starts at its own use. Any other starts at the frame current where it was
 * mounted: empty for an entry; for a route level, the uses around the router's outlet when the
 * interpreter runs it (`[layout use, <Router> use]`), and `[]` ending `use-unavailable` when a
 * compiled level renders inside a layout instance's body. Package components have no instances:
 * their output resolves to their authored use.
 */
export interface MountedInstanceV1<B = ObservationBasisV1> {
  readonly instance: RenderedInstanceV1;
  readonly parent: RenderedInstanceV1 | null;
  readonly component: { readonly basis: B; readonly declaration: AuthoredDeclarationRef };
  readonly uses: UsePathV1<B>;
  readonly mount: InstanceMountV1;
}

/**
 * An error an error boundary of the page collected and shows its fallback for now: an authored
 * `Errored`, or one a package renders. Karst's own component boundary is none: an error it contains
 * is a page failure. `instance` ran the code that threw (the boundary's when no instance ran it),
 * `boundary` is the instance whose run created the boundary, and `message` is the error's message,
 * at most {@link CAUGHT_ERROR_MESSAGE_MAX_CHARS} characters.
 */
export interface CaughtErrorV1 {
  readonly instance: RenderedInstanceV1;
  readonly boundary: RenderedInstanceV1;
  readonly message: string;
}

/** Characters of a caught error's message the page keeps. */
export const CAUGHT_ERROR_MESSAGE_MAX_CHARS = 240;

/** One current rendering of an occurrence: the instance it renders in and every root node it has. */
export interface RenderedMatchV1<N> {
  readonly instance: RenderedInstanceV1 | null;
  /** Each root node (fragments, portals and several roots give several), in document order. */
  readonly roots: readonly N[];
}

// ---------------------------------------------------------------------------------------------
// Live interface

/**
 * A committed change. `mount` and `dispose` follow instance lifetimes. `successor`: an accepted
 * update moved the instance's retained output to the successor's proven correspondence.
 * `rollback`: a refused or reverted update restored the predecessor's records. `registration`:
 * inside a surviving instance (null at module scope) an occurrence's rendered roots changed, such
 * as a conditional intrinsic appearing or a portal root moving.
 */
export type ObservationEventV1<B = ObservationBasisV1> =
  | {
      readonly kind: "mount" | "dispose" | "successor" | "rollback";
      readonly instance: RenderedInstanceV1;
    }
  /** The mounted bases changed (a program mount attached, detached or moved to another record). */
  | { readonly kind: "bases" }
  | {
      readonly kind: "registration";
      readonly instance: RenderedInstanceV1 | null;
      readonly occurrence: SourceOccurrenceV1<B>;
    };

/**
 * One local interface per page, with no host traffic of its own.
 *
 * Visibility: queries see committed output only. A provisional render (an aborted render, a
 * pending preview) is invisible until it commits and leaves no records if it does not; a node it
 * created resolves `unavailable` `provisional`. Disposed instances leave no records. Retained
 * inactive routes are not on the active page: their instances are not listed and their nodes
 * resolve `unavailable` `unregistered-node`. Server-rendered nodes resolve through their attempt's
 * evidence rows; hydration hands such a node to the client record in place, without a second
 * active registration (`ssr-observation-evidence.ts`: attempts, claim rule, retirement).
 */
export interface RuntimeObservationV1<N, B = ObservationBasisV1> {
  /** The `execution.runtimeTracking` value the page runs with; fixed for the page's lifetime. */
  readonly tracking: boolean;
  /**
   * Every basis mounted on the active page: the project release, then each program mount in mount
   * order, including a mount with no instances. A mount running a candidate or first preview is
   * listed; its nodes resolve `unavailable` `provisional`.
   */
  bases(): readonly B[];
  /** The node's resolution; a node inside package output resolves to its authored use. */
  resolve(node: N): ObservationResolutionV1<B>;
  /** The occurrence's current renderings, each with every root node; empty when not rendered. */
  matches(occurrence: SourceOccurrenceV1<B>): readonly RenderedMatchV1<N>[];
  /** The mounted instances of the active page, parents before children. */
  instances(): readonly MountedInstanceV1<B>[];
  /**
   * The errors the page's error boundaries show a fallback for now, of instances `instances()`
   * lists, in the order they were caught; empty with tracking off. A boundary that shows its
   * content again, or is gone, is not listed.
   */
  caught(): readonly CaughtErrorV1[];
  /**
   * Called once per committed change with its events, in commit order, after commit and never for
   * provisional output. Returns the unsubscribe function.
   */
  subscribe(listener: (events: readonly ObservationEventV1<B>[]) => void): () => void;
}

// ---------------------------------------------------------------------------------------------
// Write basis

/** The basis a chat writes: the project, or one program. */
export type ChatWriteBasisV1 =
  | { readonly kind: "project" }
  | { readonly kind: "program"; readonly programId: string };

/** A pick's chain in source bases, as the host holds it after validation (no runtime instance). */
export interface SourcePickV1 {
  readonly occurrence: SourceOccurrenceV1<ObservationSourceBasisV1>;
  readonly uses: UsePathV1<ObservationSourceBasisV1>;
}

/**
 * One writable link of a pick's chain and its role: `element` the occurrence the pick resolved to,
 * `use` a component use on its use path (`use` is the link's position, innermost first).
 */
export type WriteBasisLinkV1 =
  | { readonly role: "element"; readonly occurrence: SourceOccurrenceV1<ObservationSourceBasisV1> }
  | {
      readonly role: "use";
      readonly use: number;
      readonly occurrence: SourceOccurrenceV1<ObservationSourceBasisV1>;
    };

export type WriteBasisLinksV1 =
  | { readonly kind: "candidates"; readonly links: readonly WriteBasisLinkV1[] }
  | {
      readonly kind: "other-owner";
      readonly diagnostic: PageObservationDiagnosticV1 & {
        readonly code: "KST_PAGE_SELECTION_OUTSIDE_CHAT";
      };
    };

function writes(write: ChatWriteBasisV1, basis: ObservationSourceBasisV1): boolean {
  return write.kind === "project"
    ? basis.kind === "project"
    : basis.kind === "program" && basis.programId === write.programId;
}

/**
 * The links of a pick's chain that the chat may target: those in the chat's write basis, each with
 * its role, elements first, then uses innermost first. With none, the coded reply naming the owner
 * of the innermost link (the first element), whose chat can edit it; nothing is written. An
 * unavailable pick has no chain: the caller reports its KST_SOURCE_OCCURRENCE_UNAVAILABLE instead.
 */
export function writeBasisLinksV1(write: ChatWriteBasisV1, pick: SourcePickV1): WriteBasisLinksV1 {
  const chain: WriteBasisLinkV1[] = [
    Object.freeze({ role: "element" as const, occurrence: pick.occurrence }),
    ...pick.uses.links.map((occurrence, use) =>
      Object.freeze({ role: "use" as const, use, occurrence }),
    ),
  ];
  const links = chain.filter((link) => writes(write, link.occurrence.basis));
  if (links.length > 0) return Object.freeze({ kind: "candidates", links: Object.freeze(links) });
  const owner = pick.occurrence.basis;
  return Object.freeze({
    kind: "other-owner",
    diagnostic: pageObservationDiagnosticV1({
      code: "KST_PAGE_SELECTION_OUTSIDE_CHAT",
      params:
        owner.kind === "project"
          ? { owner: "project" }
          : { owner: "program", programId: owner.programId },
    }),
  });
}

// ---------------------------------------------------------------------------------------------
// Diagnostics (docs/specs/diagnostics.md KST_SOURCE_OCCURRENCE_UNAVAILABLE–KST_PAGE_CONTEXT_MALFORMED, KST_SSR_EVIDENCE_MALFORMED–KST_RESERVED_ATTRIBUTE)

/** Automatic page context that cannot be used, why it was cut, and what the host did with it. */
export const PAGE_CONTEXT_INCOMPLETE_REASONS_V1 = Object.freeze([
  "instances-bound",
  "elements-bound",
  "targets-bound",
  "rows-bound",
  "text-bound",
  "unregistered-node",
  "unresolved-node",
] as const);
export type PageContextIncompleteReasonV1 = (typeof PAGE_CONTEXT_INCOMPLETE_REASONS_V1)[number];

/**
 * The reasons that leave mounted source unlisted: they make a page context incomplete (KST_PAGE_CONTEXT_TRUNCATED)
 * and the classifier's mounted list partial. A cut text (`text-bound`) and the rows of a table or
 * list past its bound (`rows-bound`) keep every row of the capture, so they do neither; their
 * markers stay in the snapshot.
 */
export const PAGE_CONTEXT_MEMBERSHIP_CUTS_V1: ReadonlySet<PageContextIncompleteReasonV1> = new Set([
  "instances-bound",
  "elements-bound",
  "unregistered-node",
  "unresolved-node",
]);

export type PageObservationDiagnosticInputV1 =
  | {
      readonly code: "KST_SOURCE_OCCURRENCE_UNAVAILABLE";
      readonly params: { readonly reason: ObservationUnavailableReasonV1 };
    }
  | {
      readonly code: "KST_PAGE_CONTEXT_ROWS_STALE";
      readonly params: {
        readonly bases: number;
        readonly instances: number;
        readonly elements: number;
      };
    }
  | {
      readonly code: "KST_PAGE_SELECTION_STALE";
      readonly params: { readonly selections: readonly number[] };
    }
  | {
      readonly code: "KST_PAGE_CONTEXT_TRUNCATED";
      readonly params: { readonly reasons: readonly PageContextIncompleteReasonV1[] };
    }
  | {
      readonly code: "KST_RUNTIME_TRACKING_OFF";
      readonly params: { readonly setting: "execution.runtimeTracking" };
    }
  | {
      readonly code: "KST_PAGE_SELECTION_OUTSIDE_CHAT";
      readonly params:
        | { readonly owner: "project" }
        | { readonly owner: "program"; readonly programId: string };
    }
  | {
      readonly code: "KST_RUNTIME_TRACKING_MISMATCH";
      readonly params: {
        readonly setting: "execution.runtimeTracking";
        readonly page: boolean;
        readonly running: boolean;
      };
    }
  | {
      readonly code: "KST_ERROR_BOUNDARY_CAUGHT";
      readonly params: {
        readonly route: string;
        /** `modulePath#Name` of the component whose code threw. */
        readonly component: string;
        /** `modulePath#Name` of the component whose error boundary caught it. */
        readonly boundary: string;
        readonly message: string;
      };
    }
  | { readonly code: "KST_PAGE_CONTEXT_MALFORMED"; readonly params: { readonly field: string } }
  | { readonly code: "KST_SSR_EVIDENCE_MALFORMED"; readonly params: { readonly field: string } }
  | {
      readonly code: "KST_RESERVED_ATTRIBUTE";
      readonly params: { readonly name: "data-tro" | "data-tro-table" };
    };

export type PageObservationDiagnosticV1 = PageObservationDiagnosticInputV1 & {
  readonly fault: "user" | "system";
  readonly message: string;
  /** Absent on notices that need no action: the request continues with what remains. */
  readonly repair?: {
    readonly id: string;
    readonly params: PageObservationDiagnosticInputV1["params"];
  };
};

const DIAGNOSTICS: {
  readonly [C in PageObservationDiagnosticInputV1["code"]]: {
    readonly fault: "user" | "system";
    readonly repairId: string | null;
    readonly message: (
      params: Extract<PageObservationDiagnosticInputV1, { code: C }>["params"],
    ) => string;
  };
} = {
  KST_SOURCE_OCCURRENCE_UNAVAILABLE: {
    fault: "system",
    repairId: "choose-source-target",
    message: (p) => `The page element's source is unavailable (${p.reason}).`,
  },
  KST_PAGE_CONTEXT_ROWS_STALE: {
    fault: "system",
    repairId: null,
    message: (p) =>
      `Page context from ${p.bases} changed source basis(es) was dropped ` +
      `(${p.instances} component(s), ${p.elements} element(s)).`,
  },
  KST_PAGE_SELECTION_STALE: {
    fault: "user",
    repairId: "reselect-page-element",
    message: (p) =>
      `${p.selections.length} selected element(s) changed since they were picked; select them again.`,
  },
  KST_PAGE_CONTEXT_TRUNCATED: {
    fault: "system",
    repairId: null,
    message: (p) => `Page context is incomplete (${p.reasons.join(", ")}).`,
  },
  KST_RUNTIME_TRACKING_OFF: {
    fault: "user",
    repairId: "enable-runtime-tracking",
    message: () => "Page source links are unavailable because execution.runtimeTracking is off.",
  },
  KST_PAGE_SELECTION_OUTSIDE_CHAT: {
    fault: "user",
    repairId: "open-program-chat",
    message: (p) =>
      p.owner === "project"
        ? "The selected element belongs to the project, not this program; edit it from the project chat."
        : `The selected element belongs to program ${p.programId}; edit it from that program's chat.`,
  },
  KST_RUNTIME_TRACKING_MISMATCH: {
    fault: "user",
    repairId: "reload-current-release",
    message: (p) =>
      `The page runs with execution.runtimeTracking ${String(p.page)}, the project with ${String(p.running)}; reload the page.`,
  },
  KST_ERROR_BOUNDARY_CAUGHT: {
    fault: "user",
    repairId: "fix-caught-error",
    message: (p) => caughtErrorText(p),
  },
  KST_PAGE_CONTEXT_MALFORMED: {
    fault: "system",
    repairId: "report-system-fault",
    message: (p) => `The page context is malformed at ${p.field}.`,
  },
  KST_SSR_EVIDENCE_MALFORMED: {
    fault: "system",
    repairId: "report-system-fault",
    message: (p) =>
      `Server-rendered page evidence is malformed at ${p.field}; its elements resolve unavailable.`,
  },
  KST_RESERVED_ATTRIBUTE: {
    fault: "user",
    repairId: "rename-reserved-attribute",
    message: (p) =>
      `The attribute ${p.name} is reserved for server-rendered page evidence; rename it.`,
  },
};

/** `modulePath#Name` as the notice words it: `Name (modulePath)`. */
function componentWords(slot: string): string {
  const split = slot.lastIndexOf("#");
  return split < 0 ? slot : `${slot.slice(split + 1)} (${slot.slice(0, split)})`;
}

/** The KST_ERROR_BOUNDARY_CAUGHT notice: where, what, and what to do. */
function caughtErrorText(p: {
  readonly route: string;
  readonly component: string;
  readonly boundary: string;
  readonly message: string;
}): string {
  const boundary =
    p.component === p.boundary
      ? "its own error boundary"
      : `the error boundary in ${componentWords(p.boundary)}`;
  return (
    `On ${p.route}, ${componentWords(p.component)} threw ${JSON.stringify(p.message)}, and ` +
    `${boundary} shows its fallback instead of its content. That part of the page is broken ` +
    `although no save or tool call failed. Read ${componentWords(p.component)}, fix the code ` +
    `that throws, save, and call app_observe on ${p.route} again: this notice is gone when the ` +
    `content renders. If the fallback is intended (empty, not found), render that state without ` +
    `throwing.`
  );
}

/** The coded diagnostic of one page-observation outcome (fault, message and repair from the registry row). */
export function pageObservationDiagnosticV1<D extends PageObservationDiagnosticInputV1>(
  input: D,
): D & PageObservationDiagnosticV1 {
  const row = DIAGNOSTICS[input.code] as {
    readonly fault: "user" | "system";
    readonly repairId: string | null;
    readonly message: (params: D["params"]) => string;
  };
  return Object.freeze({
    ...input,
    fault: row.fault,
    message: `${input.code}: ${row.message(input.params)}`,
    ...(row.repairId === null
      ? {}
      : { repair: Object.freeze({ id: row.repairId, params: input.params }) }),
  }) as unknown as D & PageObservationDiagnosticV1;
}

/** The KST_SOURCE_OCCURRENCE_UNAVAILABLE diagnostic of a resolution that is not exact; null for an exact one. */
export function observationResolutionDiagnosticV1(
  resolution: ObservationResolutionV1<unknown>,
): PageObservationDiagnosticV1 | null {
  return resolution.kind === "exact"
    ? null
    : pageObservationDiagnosticV1({
        code: "KST_SOURCE_OCCURRENCE_UNAVAILABLE",
        params: { reason: resolution.reason },
      });
}

/** A malformed page-context or observation record (KST_PAGE_CONTEXT_MALFORMED, fault system). */
export class PageContextErrorV1 extends Error {
  readonly code = "KST_PAGE_CONTEXT_MALFORMED" as const;
  readonly fault = "system" as const;
  readonly diagnostic: PageObservationDiagnosticV1;
  constructor(readonly field: string) {
    const diagnostic = pageObservationDiagnosticV1({
      code: "KST_PAGE_CONTEXT_MALFORMED",
      params: { field },
    });
    super(diagnostic.message);
    this.name = "PageContextErrorV1";
    this.diagnostic = diagnostic;
  }
}
