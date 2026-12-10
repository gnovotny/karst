/**
 * Send-time page context: the snapshot record a page captures for one message, its strict bounded
 * codec, the host's validation and per-basis staleness, and the shapes of Pi's summary and
 * page-context tool result.
 *
 * Problem: a Tasks page shows ten rows rendered by the same few cells. Sending each row's source
 * reference per element repeats the same module paths hundreds of times, and an unbounded capture
 * can outgrow any message limit. The snapshot keeps shared definition rows (bases, occurrences,
 * use paths) in per-snapshot dictionaries and per-instance presentation (text, viewport) in rows
 * that reference them by index. It carries no raw HTML and no runtime instance identity, and a
 * send-time snapshot no form-field values.
 *
 * An observation (a capture on an app request) adds the targets table: every element a user can
 * act on, each under a handle, with a field's current value. A send-time snapshot's table is empty.
 *
 * Carriage: the snapshot travels as a JSON object field of the command that carries its message;
 * its size is the UTF-8 length of `JSON.stringify(snapshot)`, and the command body limit grows by
 * exactly that bound ({@link PAGE_CONTEXT_COMMAND_BODY_MAX_BYTES}).
 *
 * Bound: the encoded snapshot is at most {@link PAGE_CONTEXT_MAX_BYTES}. On overflow the
 * encoder keeps explicit selections, then targets (within their own share,
 * {@link PAGE_CONTEXT_TARGETS_MAX_BYTES}), then mounted components (instances with their use
 * paths), then in-viewport element rows, then other rows; what it drops is counted in
 * `incomplete`, so a cut snapshot never reads as a complete page.
 */
import {
  validateAuthoredSiteRef,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
} from "./authored-site-roster";
import { exactKeys, ownArray, ownRecord, RevisionManifestError } from "./own-walk";
import type { AuthoredDeclarationRef } from "./project-correspondence";
import {
  CAUGHT_ERROR_MESSAGE_MAX_CHARS,
  INSTANCE_MOUNTS_V1,
  OBSERVATION_UNAVAILABLE_REASONS_V1,
  PAGE_CONTEXT_INCOMPLETE_REASONS_V1,
  PAGE_CONTEXT_MEMBERSHIP_CUTS_V1,
  PageContextErrorV1,
  SOURCE_OCCURRENCE_KINDS_V1,
  observationBasisKeyV1,
  pageObservationDiagnosticV1,
  type InstanceMountV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type ObservationSourceBasisV1,
  type ObservationUnavailableReasonV1,
  type PageContextIncompleteReasonV1,
  type PageObservationDiagnosticV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
  type UsePathV1,
} from "./page-observation";

/**
 * Encoded size bound of one snapshot, in UTF-8 bytes. The baseline page (ui-demo Tasks:
 * 390 elements, 1,069 component calls) encodes at about a third of it as a full capture
 * (`page-context.test.ts`).
 */
export const PAGE_CONTEXT_MAX_BYTES = 256 * 1024;
/** Body limit of a command that may carry page context: the 32 KiB command limit plus the page bound. */
export const PAGE_CONTEXT_COMMAND_BODY_MAX_BYTES = 32 * 1024 + PAGE_CONTEXT_MAX_BYTES;
/**
 * Characters of rendered text kept per element or selection row, and per line of a region's rows;
 * longer text is cut (`text-bound`).
 */
export const PAGE_CONTEXT_TEXT_MAX_CHARS = 200;
/** Rows of a table or list one element row keeps; the rows past them are counted (`rows-bound`). */
export const PAGE_CONTEXT_REGION_MAX_ROWS = 30;
/** Characters one cell of such a row keeps; a longer cell is cut (`text-bound`). */
export const PAGE_CONTEXT_CELL_MAX_CHARS = 60;
/** Route and title are cut to these lengths; a cut counts as `text-bound`. */
export const PAGE_CONTEXT_ROUTE_MAX_CHARS = 2048;
export const PAGE_CONTEXT_TITLE_MAX_CHARS = 256;
/** Explicit selections per message; the picker enforces it. */
export const PAGE_CONTEXT_MAX_SELECTIONS = 8;
/**
 * Encoded bytes the targets of one snapshot take, the dictionary rows they add included: a
 * sixteenth of the snapshot bound and half of a page-context tool result, which is where a model
 * reads them. A page of 1,000 table rows with three controls each would otherwise fill the snapshot
 * with targets and leave no component or text row. About 200 rows of a named, resolved control
 * fit; no row is under 20 bytes (a handle and a role), so the share also bounds the row count.
 */
export const PAGE_CONTEXT_TARGETS_MAX_BYTES = 16 * 1024;
/**
 * Caught errors per snapshot (`caught`): the first the page caught. Rows past 8 appear once earlier
 * ones clear.
 */
export const PAGE_CONTEXT_MAX_CAUGHT = 8;
/** Bytes kept free for the `incomplete` markers the encoder appends last. */
const INCOMPLETE_RESERVE_BYTES = 512;

// ---------------------------------------------------------------------------------------------
// Wire record

/** One occurrence: its site is `{ container: containers[container], siteId }` (see {@link pageContextOccurrenceV1}). */
export interface PageOccurrenceRowV1 {
  readonly kind: SourceOccurrenceKindV1;
  /** Index into `bases`. */
  readonly basis: number;
  /** Index into `containers`. */
  readonly container: number;
  readonly siteId: string;
}

/** A use path: indices into `occurrences`, innermost first; `end` as in `UsePathV1`. */
export interface PageUsePathRowV1 {
  readonly links: readonly number[];
  readonly end: ObservationUnavailableReasonV1 | null;
}

/**
 * One mounted component instance: the component it runs (`containers[component]`, a declaration
 * container, declared in `bases[basis]`), how it was mounted, and its use path from where it was
 * mounted outward (`MountedInstanceV1`). `links[0]` is its own use only when `mount` is `use` and
 * the path has links; a routed page's path starts at the uses around the router's outlet, so it can
 * equal its layout's.
 */
export interface PageInstanceRowV1 {
  readonly basis: number;
  readonly component: number;
  readonly path: number;
  readonly mount: InstanceMountV1;
}

export type PageResolutionRowV1 =
  | { readonly kind: "exact"; readonly occurrence: number; readonly path: number }
  | { readonly kind: "unavailable"; readonly reason: ObservationUnavailableReasonV1 };

/**
 * One rendered element on the active page: an authored intrinsic with its own text, or package
 * output resolved to its authored use with its visible descendant text.
 */
export interface PageElementRowV1 {
  readonly resolution: PageResolutionRowV1;
  /**
   * The rendered text, whitespace collapsed. A row of package output (an exact `component-use`
   * resolution) whose markup declares rows holds them after its own text, as
   * {@link pageRegionTextV1} joins them; no other text holds a tab or a line feed.
   */
  readonly text: string;
  readonly inViewport: boolean;
}

/**
 * The text of an element row whose rendering declares rows (a table's, a list's): `text` is the
 * rendering's text outside every row, `rows` its rows in document order, each one line whose cells
 * a tab separates, and `cut` the count of rows past {@link PAGE_CONTEXT_REGION_MAX_ROWS}.
 */
export interface PageRegionTextV1 {
  readonly text: string;
  readonly rows: readonly string[];
  readonly cut: number;
}

/**
 * A region's parts as one element row's `text`: the own text, then a line feed and a line for each
 * row, then, when rows were cut, an empty line and their count. Collapsed text holds no tab or
 * line feed and a row always holds text, so the string reads back exactly ({@link pageRegionRowsV1}).
 */
export function pageRegionTextV1(region: PageRegionTextV1): string {
  if (region.rows.length === 0) return region.text;
  const cut = region.cut > 0 ? `\n\n${String(region.cut)}` : "";
  return `${region.text}\n${region.rows.join("\n")}${cut}`;
}

/** An element row's `text` as its own text, its rows as cells, and the count of rows cut. */
export function pageRegionRowsV1(text: string): {
  readonly text: string;
  readonly rows: readonly (readonly string[])[];
  readonly cut: number;
} {
  if (!text.includes("\n")) return { text, rows: [], cut: 0 };
  const lines = text.split("\n");
  const own = lines.shift()!;
  let cut = 0;
  if (lines.at(-2) === "") {
    cut = Number(lines.pop());
    lines.pop();
  }
  return { text: own, rows: lines.map((line) => line.split("\t")), cut };
}

/**
 * One explicit selection, with its resolved chain. `part` is the tag of the picked element when it
 * is package output inside its use's rendering rather than that rendering's root (the `<button>`
 * inside a catalog form): the selection resolves to the use, and `part` says the user picked a part
 * of it. Null otherwise; set only on an exact `component-use` resolution.
 */
export interface PageSelectionRowV1 {
  readonly resolution: PageResolutionRowV1;
  readonly text: string;
  readonly part: string | null;
}

/** The tag a selection's `part` holds: an element's `localName`. */
const PAGE_SELECTION_PART_PATTERN = /^[A-Za-z][A-Za-z0-9-]{0,63}$/u;

/**
 * An error an error boundary of the page shows its fallback for (`CaughtErrorV1`): the component
 * whose code threw it and the component whose boundary caught it, each a declaration container,
 * and its message (at most `CAUGHT_ERROR_MESSAGE_MAX_CHARS` characters).
 */
export interface PageCaughtRowV1 {
  readonly component: number;
  readonly boundary: number;
  readonly message: string;
}

export interface PageIncompleteRowV1 {
  readonly reason: PageContextIncompleteReasonV1;
  /** Rows (or text cuts) the reason accounts for. */
  readonly count: number;
}

/**
 * What a target is to a user. The ARIA widget roles, plus `label` (a `label` element with a
 * control) and `clickable` (an element that is a target only by its delegated press handler).
 */
export const PAGE_TARGET_ROLES_V1 = [
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "treeitem",
  "label",
  "clickable",
] as const;
export type PageTargetRoleV1 = (typeof PAGE_TARGET_ROLES_V1)[number];

/**
 * One target of an observation: an element a user can act on. Targets are not deduplicated (the
 * checkbox of each of 100 rows is its own row), so a row writes only what holds: an absent member
 * reads as false, empty or not applicable. Text members are at most
 * {@link PAGE_CONTEXT_TEXT_MAX_CHARS} characters.
 */
export interface PageTargetRowV1 {
  /** The handle a step names: 1, 2, ... in document order, unique within the observation. */
  readonly t: number;
  readonly role: PageTargetRoleV1;
  /** The accessible name. */
  readonly name?: string;
  /** An `input`'s type, unless it is `text` or the role says it (`checkbox`, `radio`). */
  readonly type?: string;
  /** A link's `href` as written. */
  readonly href?: string;
  /**
   * A field's current value: an input's or a textarea's value, editable content's text, a native
   * select's selected option labels. Never written for a secret-like field.
   */
  readonly value?: string;
  /** A secret-like field holds a value; the value itself is never captured. */
  readonly filled?: true;
  readonly disabled?: true;
  readonly checked?: true | "mixed";
  /** Written when the element states it (`aria-expanded`, a `summary`): false means collapsed. */
  readonly expanded?: boolean;
  /** `aria-selected`: the chosen option of an open list, the active tab. */
  readonly selected?: true;
  readonly inViewport?: true;
  /** In the topmost layer: the last open overlay (a dialog, a menu, a select's list) that holds targets. */
  readonly top?: true;
  /**
   * The source site and use path, as indices into `occurrences` and `paths`: the pair an exact
   * element row or selection of the same element carries. Absent when the element does not resolve.
   */
  readonly source?: readonly [occurrence: number, path: number];
}

/** A target as the page's walk hands it to the encoder: its resolution in place of table indices. */
export interface PageTargetCaptureV1 extends Omit<PageTargetRowV1, "source"> {
  readonly resolution: ObservationResolutionV1;
}

/** An `input`'s type as a target row carries it: a lower-case token (`email`, `datetime-local`). */
const PAGE_TARGET_TYPE_PATTERN = /^[a-z][a-z-]{0,31}$/u;

/**
 * `rows` in the order a cut keeps them: the topmost layer's targets (the open dialog or menu is
 * what the user faces), then the others in the viewport, then the rest; document order within
 * each. The encoder cuts the snapshot's table in this order and the host a tool result's.
 */
export function pageTargetsKeptFirstV1<T extends Pick<PageTargetRowV1, "inViewport" | "top">>(
  rows: readonly T[],
): T[] {
  const rank = (row: T): number => (row.top === true ? 0 : row.inViewport === true ? 1 : 2);
  return [0, 1, 2].flatMap((kept) => rows.filter((row) => rank(row) === kept));
}

export interface PageContextSnapshotV1 {
  readonly revision: 6;
  /** Path, search and hash of the project document. */
  readonly route: string;
  readonly title: string;
  /** The `execution.runtimeTracking` value the page runs with. */
  readonly tracking: boolean;
  /**
   * False when the user turned automatic page context off: only route, title and explicit
   * selections were captured, and the absence of instance and element rows says nothing about
   * the page.
   */
  readonly automatic: boolean;
  /**
   * The project basis, plus each program basis a kept row, selection or instance references. A
   * mounted program nothing kept references (a Helm workspace tool) is not listed.
   */
  readonly bases: readonly ObservationBasisV1[];
  /** Site containers (module or declaration), shared by the occurrences they hold. */
  readonly containers: readonly AuthoredSiteContainer[];
  readonly occurrences: readonly PageOccurrenceRowV1[];
  readonly paths: readonly PageUsePathRowV1[];
  readonly instances: readonly PageInstanceRowV1[];
  readonly elements: readonly PageElementRowV1[];
  readonly selections: readonly PageSelectionRowV1[];
  /**
   * The targets of an observation, by ascending handle (document order); empty in a send-time
   * snapshot.
   */
  readonly targets: readonly PageTargetRowV1[];
  /** The errors the page's error boundaries show a fallback for, at most {@link PAGE_CONTEXT_MAX_CAUGHT}. */
  readonly caught: readonly PageCaughtRowV1[];
  readonly incomplete: readonly PageIncompleteRowV1[];
}

// ---------------------------------------------------------------------------------------------
// Encoding (page side)

/** What the page collector hands the encoder: the live interface's records, unbounded. */
export interface PageContextCaptureV1 {
  readonly route: string;
  readonly title: string;
  readonly tracking: boolean;
  /** False when automatic page context was off: no instance or element rows. Default true. */
  readonly automatic?: boolean;
  readonly bases: readonly ObservationBasisV1[];
  /** Mounted instances of the active page, parents before children. */
  readonly instances: readonly MountedInstanceV1[];
  /** Element rows in document order. An exact row's `uses` is its path; `instance` stays local. */
  readonly elements: readonly {
    readonly resolution: ObservationResolutionV1;
    readonly text: string;
    readonly inViewport: boolean;
  }[];
  readonly selections: readonly {
    readonly resolution: ObservationResolutionV1;
    readonly text: string;
    readonly part: string | null;
  }[];
  /**
   * An observation's targets in document order, as the target walk returns them (text members
   * already cut). Default none: a send-time capture.
   */
  readonly targets?: readonly PageTargetCaptureV1[];
  /**
   * The errors the page's error boundaries show a fallback for, each with the declarations of the
   * instances `CaughtErrorV1` names; at most {@link PAGE_CONTEXT_MAX_CAUGHT}. Default none.
   */
  readonly caught?: readonly {
    readonly component: AuthoredDeclarationRef;
    readonly boundary: AuthoredDeclarationRef;
    readonly message: string;
  }[];
  /** Collector-side markers (an untracked renderer's output, unregistered nodes, the target walk's text cuts). */
  readonly incomplete: readonly PageIncompleteRowV1[];
}

const encoder = new TextEncoder();
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

function cut(text: string, max: number): { readonly text: string; readonly cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const last = text.charCodeAt(max - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return { text: text.slice(0, end), cut: true };
}

/** Dictionaries and rows under construction; every addition is measured and can be rolled back. */
function containerKey(container: AuthoredSiteContainer): string {
  if (container.kind === "module") return `m\0${container.modulePath}`;
  const declaration = container.declaration;
  return declaration.scope === "module"
    ? `d\0${declaration.modulePath}\0${declaration.localName}`
    : `c\0${declaration.modulePath}\0${declaration.componentName}\0${declaration.localName}`;
}

class Builder {
  readonly bases: ObservationBasisV1[] = [];
  readonly containers: AuthoredSiteContainer[] = [];
  readonly occurrences: PageOccurrenceRowV1[] = [];
  readonly paths: PageUsePathRowV1[] = [];
  readonly #index = new Map<string, number>();
  #added: string[] = [];
  bytes: number;

  constructor(base: number) {
    this.bytes = base;
  }

  #push<T>(list: T[], key: string, row: T): number {
    this.bytes += utf8Length(JSON.stringify(row)) + (list.length > 0 ? 1 : 0);
    list.push(row);
    this.#index.set(key, list.length - 1);
    this.#added.push(key);
    return list.length - 1;
  }

  container(container: AuthoredSiteContainer): number {
    const key = `c\0${containerKey(container)}`;
    return this.#index.get(key) ?? this.#push(this.containers, key, container);
  }

  instance(instance: MountedInstanceV1): PageInstanceRowV1 {
    return {
      basis: this.basis(instance.component.basis),
      component: this.container({
        kind: "declaration",
        declaration: instance.component.declaration,
      }),
      path: this.path(instance.uses),
      mount: instance.mount,
    };
  }

  basis(basis: ObservationBasisV1): number {
    const key = `b\0${observationBasisKeyV1(basis)}`;
    return this.#index.get(key) ?? this.#push(this.bases, key, basis);
  }

  occurrence(occurrence: SourceOccurrenceV1): number {
    const basis = this.basis(occurrence.basis);
    const container = this.container(occurrence.site.container);
    const key = `o\0${occurrence.kind}\0${basis}\0${container}\0${occurrence.site.siteId}`;
    return (
      this.#index.get(key) ??
      this.#push(this.occurrences, key, {
        kind: occurrence.kind,
        basis,
        container,
        siteId: occurrence.site.siteId,
      })
    );
  }

  path(path: UsePathV1): number {
    const links = path.links.map((link) => this.occurrence(link));
    const key = `p\0${links.join(",")}\0${path.end ?? ""}`;
    return this.#index.get(key) ?? this.#push(this.paths, key, { links, end: path.end });
  }

  resolution(resolution: ObservationResolutionV1): PageResolutionRowV1 {
    switch (resolution.kind) {
      case "exact":
        return {
          kind: "exact",
          occurrence: this.occurrence(resolution.occurrence),
          path: this.path(resolution.uses),
        };
      case "unavailable":
        return { kind: "unavailable", reason: resolution.reason };
    }
  }

  /** Adds `row` (built against the dictionaries) to `list` when it fits in `max`; otherwise undoes it. */
  row<T>(list: T[], build: () => T, max: number): boolean {
    const mark = {
      bytes: this.bytes,
      bases: this.bases.length,
      containers: this.containers.length,
      occurrences: this.occurrences.length,
      paths: this.paths.length,
    };
    this.#added = [];
    const row = build();
    this.bytes += utf8Length(JSON.stringify(row)) + (list.length > 0 ? 1 : 0);
    if (this.bytes <= max) {
      list.push(row);
      return true;
    }
    for (const key of this.#added) this.#index.delete(key);
    this.bases.length = mark.bases;
    this.containers.length = mark.containers;
    this.occurrences.length = mark.occurrences;
    this.paths.length = mark.paths;
    this.bytes = mark.bytes;
    return false;
  }
}

/**
 * Encode one capture within `maxBytes` (default {@link PAGE_CONTEXT_MAX_BYTES}), keeping explicit
 * selections, then targets, then mounted instances, then in-viewport elements, then other
 * elements, each tier in capture order up to its first row that does not fit; the tiers after it
 * are dropped whole. Every drop and every text cut of a kept row is counted in
 * `incomplete`. A capture with tracking off carries no source rows and no targets. Throws
 * `RangeError` when the selections exceed {@link PAGE_CONTEXT_MAX_SELECTIONS} or do not fit on
 * their own.
 *
 * The targets tier has its own share, {@link PAGE_CONTEXT_TARGETS_MAX_BYTES} past the selections
 * (and never past `maxBytes`). It keeps rows in
 * the order of {@link pageTargetsKeptFirstV1} up to the first that does not fit and writes the
 * kept ones by ascending handle; the rest count as `targets-bound`. A tier cut at its own share
 * leaves the later tiers open; one cut at `maxBytes` closes them as any tier does. The walk's
 * text cuts arrive counted in `capture.incomplete`, for kept and cut rows alike.
 */
export function encodePageContextV1(
  capture: PageContextCaptureV1,
  maxBytes = PAGE_CONTEXT_MAX_BYTES,
): { readonly snapshot: PageContextSnapshotV1; readonly bytes: number } {
  if (capture.selections.length > PAGE_CONTEXT_MAX_SELECTIONS) {
    throw new RangeError(`page context carries at most ${PAGE_CONTEXT_MAX_SELECTIONS} selections`);
  }
  if (
    !capture.tracking &&
    (capture.instances.length > 0 ||
      [...capture.elements, ...capture.selections].some(
        (row) => row.resolution.kind !== "unavailable",
      ))
  ) {
    throw new TypeError("a page with runtime tracking off has no source rows");
  }
  const automatic = capture.automatic ?? true;
  if (!automatic && (capture.instances.length > 0 || capture.elements.length > 0)) {
    throw new TypeError(
      "a capture with automatic page context off has no instance or element rows",
    );
  }
  const walked = capture.targets ?? [];
  const caughtRows = capture.caught ?? [];
  if (caughtRows.length > 0 && !(capture.tracking && automatic))
    throw new TypeError(
      "only an automatic capture of a page with runtime tracking has caught errors",
    );
  if (caughtRows.length > PAGE_CONTEXT_MAX_CAUGHT)
    throw new RangeError(`page context carries at most ${PAGE_CONTEXT_MAX_CAUGHT} caught errors`);
  if (walked.length > 0 && !(capture.tracking && automatic))
    throw new TypeError("only an automatic capture of a page with runtime tracking has targets");
  const incomplete = new Map<PageContextIncompleteReasonV1, number>();
  const count = (reason: PageContextIncompleteReasonV1, amount: number) => {
    if (amount > 0) incomplete.set(reason, (incomplete.get(reason) ?? 0) + amount);
  };
  for (const marker of capture.incomplete) count(marker.reason, marker.count);
  const route = cut(capture.route, PAGE_CONTEXT_ROUTE_MAX_CHARS);
  const title = cut(capture.title, PAGE_CONTEXT_TITLE_MAX_CHARS);
  count("text-bound", Number(route.cut) + Number(title.cut));
  const skeleton: PageContextSnapshotV1 = {
    revision: 6,
    route: route.text,
    title: title.text,
    tracking: capture.tracking,
    automatic,
    bases: [],
    containers: [],
    occurrences: [],
    paths: [],
    instances: [],
    elements: [],
    selections: [],
    targets: [],
    caught: [],
    incomplete: [],
  };
  const builder = new Builder(utf8Length(JSON.stringify(skeleton)) + INCOMPLETE_RESERVE_BYTES);
  for (const basis of capture.bases) builder.basis(basis);
  // Each tier keeps its rows in capture order up to the first that does not fit; once a tier is
  // cut, every later tier is dropped whole. A text cut counts only for a kept row.
  let open = true;
  let textCut = false;
  const text = (value: string) => {
    const kept = cut(value, PAGE_CONTEXT_TEXT_MAX_CHARS);
    textCut ||= kept.cut;
    return kept.text;
  };
  // An element row's own text is cut; the rows after it arrive within their bounds.
  const regionText = (value: string) => {
    const rows = value.indexOf("\n");
    return rows < 0 ? text(value) : text(value.slice(0, rows)) + value.slice(rows);
  };
  const tier = <C, R>(
    list: R[],
    rows: readonly C[],
    build: (row: C) => R,
    reason: PageContextIncompleteReasonV1,
  ) => {
    let kept = 0;
    while (open && kept < rows.length) {
      const row = rows[kept]!;
      textCut = false;
      if (!builder.row(list, () => build(row), maxBytes)) open = false;
      else {
        kept += 1;
        if (textCut) count("text-bound", 1);
      }
    }
    count(reason, rows.length - kept);
  };
  const selections: PageSelectionRowV1[] = [];
  tier(
    selections,
    capture.selections,
    (row) => {
      if (
        row.part !== null &&
        (row.resolution.kind !== "exact" ||
          row.resolution.occurrence.kind !== "component-use" ||
          !PAGE_SELECTION_PART_PATTERN.test(row.part))
      )
        throw new TypeError("a selection part is the tag of package output inside its use");
      return {
        resolution: builder.resolution(row.resolution),
        text: text(row.text),
        part: row.part,
      };
    },
    "elements-bound",
  );
  if (!open) throw new RangeError("page context selections exceed the page-context bound");
  // Caught errors are few and bounded: like selections, they fit or the capture fails.
  const caught: PageCaughtRowV1[] = [];
  for (const row of caughtRows) {
    const fits = builder.row(
      caught,
      (): PageCaughtRowV1 => ({
        component: builder.container({ kind: "declaration", declaration: row.component }),
        boundary: builder.container({ kind: "declaration", declaration: row.boundary }),
        message: cut(row.message, CAUGHT_ERROR_MESSAGE_MAX_CHARS).text,
      }),
      maxBytes,
    );
    if (!fits) throw new RangeError("page context caught errors exceed the page-context bound");
  }
  const targets: PageTargetRowV1[] = [];
  const share = Math.min(maxBytes, builder.bytes + PAGE_CONTEXT_TARGETS_MAX_BYTES);
  for (const { resolution, ...row } of pageTargetsKeptFirstV1(walked)) {
    const fits = builder.row(
      targets,
      (): PageTargetRowV1 =>
        resolution.kind === "exact"
          ? {
              ...row,
              source: [builder.occurrence(resolution.occurrence), builder.path(resolution.uses)],
            }
          : row,
      share,
    );
    if (fits) continue;
    // Cut at the whole bound, not at the tier's share: no later tier has room either.
    open = share < maxBytes;
    break;
  }
  count("targets-bound", walked.length - targets.length);
  targets.sort((a, b) => a.t - b.t);
  const instances: PageInstanceRowV1[] = [];
  tier(instances, capture.instances, (row) => builder.instance(row), "instances-bound");
  const elements: PageElementRowV1[] = [];
  for (const inViewport of [true, false]) {
    tier(
      elements,
      capture.elements.filter((row) => row.inViewport === inViewport),
      (row) => ({
        resolution: builder.resolution(row.resolution),
        text: regionText(row.text),
        inViewport,
      }),
      "elements-bound",
    );
  }
  const snapshot: PageContextSnapshotV1 = Object.freeze({
    ...skeleton,
    bases: builder.bases,
    containers: builder.containers,
    occurrences: builder.occurrences,
    paths: builder.paths,
    instances,
    elements,
    selections,
    targets,
    caught,
    incomplete: PAGE_CONTEXT_INCOMPLETE_REASONS_V1.filter((reason) => incomplete.has(reason)).map(
      (reason) => ({ reason, count: incomplete.get(reason)! }),
    ),
  });
  const bytes = encoder.encode(JSON.stringify(snapshot)).length;
  if (bytes > maxBytes) throw new RangeError("page context encoding exceeded its bound");
  return { snapshot, bytes };
}

// ---------------------------------------------------------------------------------------------
// Strict decoding (host side)

const B3 = /^b3:[0-9a-f]{32}$/u;
const PROGRAM_REVISION = /^mpr1_b3:[0-9a-f]{32}$/u;
const ACTIVATION_ID = /^[\x21-\x7e]{1,128}$/u;

function malformed(at: string): never {
  throw new PageContextErrorV1(at);
}

function oneOf<T extends string>(values: readonly T[], value: unknown, at: string): T {
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as T)
    : malformed(at);
}

function index(value: unknown, length: number, at: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < length
    ? (value as number)
    : malformed(at);
}

function boundedText(value: unknown, max: number, at: string): string {
  return typeof value === "string" && value.length <= max ? value : malformed(at);
}

const ROWS_CUT = /^[1-9]\d*$/u;

/**
 * An element row's or a selection's text. Without `rows` it holds no tab and no line feed. With
 * `rows` (an element row of package output) it may be what {@link pageRegionTextV1} joins: own
 * text, then at most {@link PAGE_CONTEXT_REGION_MAX_ROWS} lines, each within the text bound,
 * holding text, its cells within {@link PAGE_CONTEXT_CELL_MAX_CHARS} unless it is one cell (a
 * list item's text); then, only after a full region, an empty line and a positive count.
 */
function rowText(value: unknown, rows: boolean, at: string): string {
  if (typeof value !== "string") return malformed(at);
  if (!value.includes("\n"))
    return value.length <= PAGE_CONTEXT_TEXT_MAX_CHARS && !value.includes("\t")
      ? value
      : malformed(at);
  if (!rows) malformed(at);
  const lines = value.split("\n");
  const own = lines.shift()!;
  if (own.length > PAGE_CONTEXT_TEXT_MAX_CHARS || own.includes("\t")) malformed(at);
  if (lines.at(-2) === "") {
    const count = lines.pop()!;
    lines.pop();
    if (
      !ROWS_CUT.test(count) ||
      !Number.isSafeInteger(Number(count)) ||
      lines.length !== PAGE_CONTEXT_REGION_MAX_ROWS
    )
      malformed(at);
  }
  if (lines.length > PAGE_CONTEXT_REGION_MAX_ROWS) malformed(at);
  for (const line of lines) {
    const cells = line.split("\t");
    if (
      line.length > PAGE_CONTEXT_TEXT_MAX_CHARS ||
      cells.every((cell) => cell === "") ||
      (cells.length > 1 && cells.some((cell) => cell.length > PAGE_CONTEXT_CELL_MAX_CHARS))
    )
      malformed(at);
  }
  return value;
}

function exact(value: unknown, required: readonly string[], at: string): Record<string, unknown> {
  const record = ownRecord(value, at);
  exactKeys(record, required, [], at);
  return record;
}

function basisOf(value: unknown, at: string): ObservationBasisV1 {
  const kind = ownRecord(value, at).kind;
  if (kind === "project") {
    const row = ownRecord(value, at);
    exactKeys(
      row,
      ["kind", "versionId", row.serverCursor === undefined ? "clientImageId" : "serverCursor"],
      [],
      at,
    );
    if (typeof row.versionId !== "string" || !B3.test(row.versionId)) malformed(`${at}.versionId`);
    const versionId = row.versionId as `b3:${string}`;
    if (row.serverCursor === undefined) {
      if (typeof row.clientImageId !== "string" || !B3.test(row.clientImageId))
        malformed(`${at}.clientImageId`);
      return Object.freeze({ kind, versionId, clientImageId: row.clientImageId as `b3:${string}` });
    }
    const cursor = exact(row.serverCursor, ["epoch", "seq"], `${at}.serverCursor`);
    if (typeof cursor.epoch !== "string" || cursor.epoch === "" || cursor.epoch.length > 128)
      malformed(`${at}.serverCursor.epoch`);
    if (!Number.isSafeInteger(cursor.seq) || (cursor.seq as number) < 0)
      malformed(`${at}.serverCursor.seq`);
    return Object.freeze({
      kind,
      versionId,
      serverCursor: Object.freeze({ epoch: cursor.epoch, seq: cursor.seq as number }),
    });
  }
  if (kind !== "program-mount") malformed(`${at}.kind`);
  const row = exact(value, ["kind", "activationId", "programRevisionId", "siteRosterId"], at);
  if (typeof row.activationId !== "string" || !ACTIVATION_ID.test(row.activationId))
    malformed(`${at}.activationId`);
  if (typeof row.programRevisionId !== "string" || !PROGRAM_REVISION.test(row.programRevisionId))
    malformed(`${at}.programRevisionId`);
  if (typeof row.siteRosterId !== "string" || !B3.test(row.siteRosterId))
    malformed(`${at}.siteRosterId`);
  return Object.freeze({
    kind,
    activationId: row.activationId,
    programRevisionId: row.programRevisionId as `mpr1_b3:${string}`,
    siteRosterId: row.siteRosterId as `b3:${string}`,
  });
}

function siteOf(container: unknown, siteId: unknown, at: string): AuthoredSiteRef {
  try {
    return validateAuthoredSiteRef({ container, siteId });
  } catch {
    return malformed(at);
  }
}

/** Refuses a second dictionary row equal to an earlier one: shared rows are deduplicated. */
function unique(keys: Set<string>, key: string, at: string): void {
  if (keys.has(key)) malformed(at);
  keys.add(key);
}

function resolutionOf(
  value: unknown,
  occurrences: number,
  paths: number,
  at: string,
): PageResolutionRowV1 {
  const kind = ownRecord(value, at).kind;
  if (kind === "exact") {
    const row = exact(value, ["kind", "occurrence", "path"], at);
    return Object.freeze({
      kind,
      occurrence: index(row.occurrence, occurrences, `${at}.occurrence`),
      path: index(row.path, paths, `${at}.path`),
    });
  }
  if (kind !== "unavailable") malformed(`${at}.kind`);
  const row = exact(value, ["kind", "reason"], at);
  return Object.freeze({
    kind,
    reason: oneOf(OBSERVATION_UNAVAILABLE_REASONS_V1, row.reason, `${at}.reason`),
  });
}

const TARGET_OPTIONAL = [
  "name",
  "type",
  "href",
  "value",
  "filled",
  "disabled",
  "checked",
  "expanded",
  "selected",
  "inViewport",
  "top",
  "source",
] as const;

/**
 * One target row, exactly: a handle above `after` (handles ascend, so each is unique), a closed
 * role, and only members that hold. A written text member is bounded and, but for `href` (a link
 * may be written `href=""`), not empty; a flag is `true`; `source` indexes the dictionaries. A row
 * never carries both `value` and `filled`: a secret-like field's value is not captured.
 */
function targetOf(
  value: unknown,
  occurrences: number,
  paths: number,
  after: number,
  at: string,
): PageTargetRowV1 {
  const row = ownRecord(value, at);
  exactKeys(row, ["t", "role"], TARGET_OPTIONAL, at);
  const has = (key: (typeof TARGET_OPTIONAL)[number]): boolean => Object.hasOwn(row, key);
  if (!Number.isSafeInteger(row.t) || (row.t as number) <= after) malformed(`${at}.t`);
  const text = (key: "name" | "href" | "value", min: number): string => {
    const member = boundedText(row[key], PAGE_CONTEXT_TEXT_MAX_CHARS, `${at}.${key}`);
    return member.length < min ? malformed(`${at}.${key}`) : member;
  };
  const flag = (key: "filled" | "disabled" | "selected" | "inViewport" | "top"): true =>
    row[key] === true ? true : malformed(`${at}.${key}`);
  if (has("value") && has("filled")) malformed(`${at}.filled`);
  if (has("type") && !(typeof row.type === "string" && PAGE_TARGET_TYPE_PATTERN.test(row.type)))
    malformed(`${at}.type`);
  if (has("checked") && row.checked !== true && row.checked !== "mixed") malformed(`${at}.checked`);
  if (has("expanded") && typeof row.expanded !== "boolean") malformed(`${at}.expanded`);
  const source = has("source")
    ? ownArray(row.source, `${at}.source`, (member) => member)
    : undefined;
  if (source !== undefined && source.length !== 2) malformed(`${at}.source`);
  return Object.freeze({
    t: row.t as number,
    role: oneOf(PAGE_TARGET_ROLES_V1, row.role, `${at}.role`),
    ...(has("name") ? { name: text("name", 1) } : {}),
    ...(has("type") ? { type: row.type as string } : {}),
    ...(has("href") ? { href: text("href", 0) } : {}),
    ...(has("value") ? { value: text("value", 1) } : {}),
    ...(has("filled") ? { filled: flag("filled") } : {}),
    ...(has("disabled") ? { disabled: flag("disabled") } : {}),
    ...(has("checked") ? { checked: row.checked as true | "mixed" } : {}),
    ...(has("expanded") ? { expanded: row.expanded as boolean } : {}),
    ...(has("selected") ? { selected: flag("selected") } : {}),
    ...(has("inViewport") ? { inViewport: flag("inViewport") } : {}),
    ...(has("top") ? { top: flag("top") } : {}),
    ...(source === undefined
      ? {}
      : {
          source: Object.freeze([
            index(source[0], occurrences, `${at}.source[0]`),
            index(source[1], paths, `${at}.source[1]`),
          ] as const),
        }),
  });
}

/**
 * Decode one received page-context value (the command's `pageContext` field, already parsed with
 * its command) exactly: the byte bound first (UTF-8 length of `JSON.stringify(value)`), then
 * closed keys, every index in range, deduplicated dictionaries, bounded text ({@link rowText}), canonical site
 * refs and the targets table ({@link targetOf}). A
 * page with tracking off carries no occurrences, paths, instances, targets or caught errors, and
 * one with automatic capture off no caught errors. Only revision 6 is admitted. Throws {@link PageContextErrorV1} (KST_PAGE_CONTEXT_MALFORMED) naming the first malformed field.
 */
export function decodePageContextV1(value: unknown): PageContextSnapshotV1 {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return malformed("page context (JSON)");
  }
  if (text === undefined) malformed("page context");
  if (utf8Length(text) > PAGE_CONTEXT_MAX_BYTES) malformed("page context (size)");
  try {
    return ownPageContextV1(value);
  } catch (error) {
    if (error instanceof RevisionManifestError) malformed(error.message);
    throw error;
  }
}

function ownPageContextV1(value: unknown): PageContextSnapshotV1 {
  const at = "page context";
  const row = exact(
    value,
    [
      "revision",
      "route",
      "title",
      "tracking",
      "automatic",
      "bases",
      "containers",
      "occurrences",
      "paths",
      "instances",
      "elements",
      "selections",
      "targets",
      "caught",
      "incomplete",
    ],
    at,
  );
  if (row.revision !== 6) malformed(`${at}.revision`);
  if (typeof row.tracking !== "boolean") malformed(`${at}.tracking`);
  if (typeof row.automatic !== "boolean") malformed(`${at}.automatic`);
  const keys = new Set<string>();
  const bases = ownArray(row.bases, `${at}.bases`, (item, position) => {
    const basis = basisOf(item, `${at}.bases[${position}]`);
    unique(keys, `b\0${observationBasisKeyV1(basis)}`, `${at}.bases[${position}]`);
    return basis;
  });
  // A container is checked as part of a ref; `s0` stands in for its sites.
  const containers = ownArray(row.containers, `${at}.containers`, (item, position) => {
    const container = siteOf(item, "s0", `${at}.containers[${position}]`).container;
    unique(keys, `c\0${containerKey(container)}`, `${at}.containers[${position}]`);
    return container;
  });
  const occurrences = ownArray(row.occurrences, `${at}.occurrences`, (item, position) => {
    const itemAt = `${at}.occurrences[${position}]`;
    const occurrence = exact(item, ["kind", "basis", "container", "siteId"], itemAt);
    const container = index(occurrence.container, containers.length, `${itemAt}.container`);
    const parsed: PageOccurrenceRowV1 = Object.freeze({
      kind: oneOf(SOURCE_OCCURRENCE_KINDS_V1, occurrence.kind, `${itemAt}.kind`),
      basis: index(occurrence.basis, bases.length, `${itemAt}.basis`),
      container,
      siteId: siteOf(containers[container], occurrence.siteId, `${itemAt}.siteId`).siteId,
    });
    unique(keys, `o\0${parsed.kind}\0${parsed.basis}\0${container}\0${parsed.siteId}`, itemAt);
    return parsed;
  });
  const paths = ownArray(row.paths, `${at}.paths`, (item, position) => {
    const itemAt = `${at}.paths[${position}]`;
    const path = exact(item, ["links", "end"], itemAt);
    const links = ownArray(path.links, `${itemAt}.links`, (link, linkAt) =>
      index(link, occurrences.length, `${itemAt}.links[${linkAt}]`),
    );
    for (const [linkAt, link] of links.entries()) {
      if (occurrences[link]!.kind !== "component-use") malformed(`${itemAt}.links[${linkAt}]`);
    }
    const end =
      path.end === null
        ? null
        : oneOf(OBSERVATION_UNAVAILABLE_REASONS_V1, path.end, `${itemAt}.end`);
    unique(keys, `p\0${links.join(",")}\0${end ?? ""}`, itemAt);
    return Object.freeze({ links: Object.freeze(links), end });
  });
  if (!row.tracking && (containers.length > 0 || occurrences.length > 0 || paths.length > 0))
    malformed(`${at}.tracking`);
  const instances = ownArray(row.instances, `${at}.instances`, (item, position) => {
    const itemAt = `${at}.instances[${position}]`;
    const instance = exact(item, ["basis", "component", "path", "mount"], itemAt);
    const component = index(instance.component, containers.length, `${itemAt}.component`);
    if (containers[component]!.kind !== "declaration") malformed(`${itemAt}.component`);
    return Object.freeze({
      basis: index(instance.basis, bases.length, `${itemAt}.basis`),
      component,
      path: index(instance.path, paths.length, `${itemAt}.path`),
      mount: oneOf(INSTANCE_MOUNTS_V1, instance.mount, `${itemAt}.mount`),
    });
  });
  const elements = ownArray(row.elements, `${at}.elements`, (item, position) => {
    const itemAt = `${at}.elements[${position}]`;
    const element = exact(item, ["resolution", "text", "inViewport"], itemAt);
    if (typeof element.inViewport !== "boolean") malformed(`${itemAt}.inViewport`);
    const resolution = resolutionOf(
      element.resolution,
      occurrences.length,
      paths.length,
      `${itemAt}.resolution`,
    );
    const output =
      resolution.kind === "exact" && occurrences[resolution.occurrence]!.kind === "component-use";
    return Object.freeze({
      resolution,
      text: rowText(element.text, output, `${itemAt}.text`),
      inViewport: element.inViewport,
    });
  });
  const selections = ownArray(row.selections, `${at}.selections`, (item, position) => {
    const itemAt = `${at}.selections[${position}]`;
    const selection = exact(item, ["resolution", "text", "part"], itemAt);
    const resolution = resolutionOf(
      selection.resolution,
      occurrences.length,
      paths.length,
      `${itemAt}.resolution`,
    );
    const part = selection.part;
    if (
      part !== null &&
      (typeof part !== "string" ||
        !PAGE_SELECTION_PART_PATTERN.test(part) ||
        resolution.kind !== "exact" ||
        occurrences[resolution.occurrence]!.kind !== "component-use")
    )
      malformed(`${itemAt}.part`);
    return Object.freeze({
      resolution,
      text: rowText(selection.text, false, `${itemAt}.text`),
      part,
    });
  });
  if (selections.length > PAGE_CONTEXT_MAX_SELECTIONS) malformed(`${at}.selections`);
  let handle = 0;
  const targets = ownArray(row.targets, `${at}.targets`, (item, position) => {
    const target = targetOf(
      item,
      occurrences.length,
      paths.length,
      handle,
      `${at}.targets[${position}]`,
    );
    handle = target.t;
    return target;
  });
  if (!row.tracking && targets.length > 0) malformed(`${at}.tracking`);
  if (!row.automatic && (instances.length > 0 || elements.length > 0 || targets.length > 0))
    malformed(`${at}.automatic`);
  const declaration = (value: unknown, itemAt: string): number => {
    const container = index(value, containers.length, itemAt);
    return containers[container]!.kind === "declaration" ? container : malformed(itemAt);
  };
  const caught = ownArray(row.caught, `${at}.caught`, (item, position) => {
    const itemAt = `${at}.caught[${position}]`;
    const caughtRow = exact(item, ["component", "boundary", "message"], itemAt);
    return Object.freeze({
      component: declaration(caughtRow.component, `${itemAt}.component`),
      boundary: declaration(caughtRow.boundary, `${itemAt}.boundary`),
      message: boundedText(caughtRow.message, CAUGHT_ERROR_MESSAGE_MAX_CHARS, `${itemAt}.message`),
    });
  });
  if (caught.length > PAGE_CONTEXT_MAX_CAUGHT) malformed(`${at}.caught`);
  if (!(row.tracking && row.automatic) && caught.length > 0) malformed(`${at}.caught`);
  const reasons = new Set<string>();
  const incomplete = ownArray(row.incomplete, `${at}.incomplete`, (item, position) => {
    const itemAt = `${at}.incomplete[${position}]`;
    const marker = exact(item, ["reason", "count"], itemAt);
    const reason = oneOf(PAGE_CONTEXT_INCOMPLETE_REASONS_V1, marker.reason, `${itemAt}.reason`);
    if (!Number.isSafeInteger(marker.count) || (marker.count as number) < 1)
      malformed(`${itemAt}.count`);
    unique(reasons, reason, itemAt);
    return Object.freeze({ reason, count: marker.count as number });
  });
  return Object.freeze({
    revision: 6,
    route: boundedText(row.route, PAGE_CONTEXT_ROUTE_MAX_CHARS, `${at}.route`),
    title: boundedText(row.title, PAGE_CONTEXT_TITLE_MAX_CHARS, `${at}.title`),
    tracking: row.tracking,
    automatic: row.automatic,
    bases: Object.freeze(bases),
    containers: Object.freeze(containers),
    occurrences: Object.freeze(occurrences),
    paths: Object.freeze(paths),
    instances: Object.freeze(instances),
    elements: Object.freeze(elements),
    selections: Object.freeze(selections),
    targets: Object.freeze(targets),
    caught: Object.freeze(caught),
    incomplete: Object.freeze(incomplete),
  });
}

/** Occurrence `index` of a decoded snapshot as a record: its kind, page basis and site ref. */
export function pageContextOccurrenceV1(
  snapshot: PageContextSnapshotV1,
  index: number,
): SourceOccurrenceV1 {
  const row = snapshot.occurrences[index];
  if (row === undefined) throw new RangeError(`page context has no occurrence ${index}`);
  return Object.freeze({
    kind: row.kind,
    basis: snapshot.bases[row.basis]!,
    site: Object.freeze({ container: snapshot.containers[row.container]!, siteId: row.siteId }),
  });
}

/**
 * Decode one occurrence record (`{kind, basis, site}` in a page basis) received on its own, outside
 * a snapshot: closed keys, a well-formed basis and a canonical site ref. Throws
 * {@link PageContextErrorV1} naming the first malformed field.
 */
export function decodeSourceOccurrenceV1(value: unknown, at = "occurrence"): SourceOccurrenceV1 {
  try {
    const row = exact(value, ["kind", "basis", "site"], at);
    const site = exact(row.site, ["container", "siteId"], `${at}.site`);
    return Object.freeze({
      kind: oneOf(SOURCE_OCCURRENCE_KINDS_V1, row.kind, `${at}.kind`),
      basis: basisOf(row.basis, `${at}.basis`),
      site: siteOf(site.container, site.siteId, `${at}.site`),
    });
  } catch (error) {
    if (error instanceof RevisionManifestError) malformed(error.message);
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Host validation and per-basis staleness

/** What the host injects: the running revision's setting and its basis lookups. */
export interface PageContextHostV1 {
  /** The running revision's `execution.runtimeTracking`. */
  readonly tracking: boolean;
  /**
   * The exact source basis of a page basis; undefined when the host does not know it (for a
   * program mount: `ProgramActivations.observationBasis`, undefined for unsaved records).
   */
  resolve(basis: ObservationBasisV1): ObservationSourceBasisV1 | undefined;
  /**
   * Whether a source basis is current: the running project version, or for a program basis equal
   * to its program's source-target roster basis (head revision and current application context's
   * `sourceId`; project-service `programObservationCurrentBasisV1`).
   */
  current(basis: ObservationSourceBasisV1): boolean;
}

/**
 * A received snapshot after validation: rows and targets whose bases changed are removed
 * (dictionaries keep their indices); `sources[i]` is the source basis of `snapshot.bases[i]`, null
 * when it changed or is unknown; `selections[j]` is the position of kept selection `j` in the
 * received snapshot.
 */
export interface ValidatedPageContextV1 {
  readonly snapshot: PageContextSnapshotV1;
  readonly sources: readonly (ObservationSourceBasisV1 | null)[];
  readonly selections: readonly number[];
}

/**
 * `reload`: the page runs another `execution.runtimeTracking` value than the running revision
 * (KST_RUNTIME_TRACKING_MISMATCH); its source rows are not used. `tracking-off`: both are off (KST_RUNTIME_TRACKING_OFF); route and title
 * remain. `stale`: rows of a changed basis were dropped (KST_PAGE_CONTEXT_ROWS_STALE) or a selection must be picked
 * again (KST_PAGE_SELECTION_STALE). `incomplete`: the page cut or could not observe some rows (KST_PAGE_CONTEXT_TRUNCATED); a cut
 * text alone (`text-bound`) leaves the context valid.
 */
export type PageContextStatusV1 = "valid" | "incomplete" | "stale" | "tracking-off" | "reload";

export interface PageContextJudgedV1 {
  readonly kind: "page";
  readonly status: PageContextStatusV1;
  readonly context: ValidatedPageContextV1;
  /** The notices of this check only; a revalidation never repeats the receipt's notices. */
  readonly notices: readonly PageObservationDiagnosticV1[];
  /**
   * Positions, in the received snapshot, of explicit picks that carried source and can no longer
   * be used: their basis changed (KST_PAGE_SELECTION_STALE), or the page's tracking value differs from the running
   * one (KST_RUNTIME_TRACKING_MISMATCH). When non-empty the consumer asks the user to pick them again and does not
   * proceed; it never replaces such a pick with automatic rows or project-wide candidates.
   * Takes precedence over `evidence`.
   */
  readonly reselect: readonly number[];
  /**
   * Whether any source row or selection remains. When `reselect` is empty and this is false, the
   * request proceeds as with no page context (named-page and project-wide candidates), keeping
   * route and title.
   */
  readonly evidence: boolean;
}

export type PageContextValidationV1 = { readonly kind: "absent" } | PageContextJudgedV1;

/** A declaration container as `modulePath#Name`. */
function declarationSlot(container: AuthoredSiteContainer): string {
  if (container.kind === "module") return container.modulePath;
  const { declaration } = container;
  return declaration.scope === "module"
    ? `${declaration.modulePath}#${declaration.localName}`
    : `${declaration.modulePath}#${declaration.componentName}.${declaration.localName}`;
}

/**
 * Drops the rows of `context` that reference a basis whose source is null. `prior` is the result
 * this check follows (a revalidation): its status and reselections carry forward and its
 * `incomplete` and caught-error notices are not repeated. Each caught error raises one
 * KST_ERROR_BOUNDARY_CAUGHT notice, whatever basis changed: it is what the page shows.
 */
function judged(
  context: ValidatedPageContextV1,
  prior: PageContextJudgedV1 | null,
): PageContextJudgedV1 {
  const { snapshot, sources } = context;
  const notices: PageObservationDiagnosticV1[] = [];
  // Each path is judged once and its rows read the verdict: rows share paths, and a row that
  // walked its own path again would cost the host rows times links for a snapshot it was sent.
  const changed = (basis: number) => sources[basis] === null;
  const changedPath = snapshot.paths.map((path) =>
    path.links.some((link) => changed(snapshot.occurrences[link]!.basis)),
  );
  const changedSource = (occurrence: number, path: number) =>
    changed(snapshot.occurrences[occurrence]!.basis) || changedPath[path]!;
  const changedRow = (resolution: PageResolutionRowV1) =>
    resolution.kind === "exact" && changedSource(resolution.occurrence, resolution.path);
  const instances = snapshot.instances.filter(
    (row) => !(changed(row.basis) || changedPath[row.path]!),
  );
  const elements = snapshot.elements.filter((row) => !changedRow(row.resolution));
  const stale = snapshot.selections.flatMap((row, position) =>
    changedRow(row.resolution) ? [position] : [],
  );
  // A target whose source changed goes with its element row: a stale document's controls are not
  // offered as the current app's. One that resolved to no source names no basis and stays. A
  // dropped target raises KST_PAGE_CONTEXT_ROWS_STALE as a dropped row does; the notice counts instances and elements.
  const targets = snapshot.targets.filter(
    (row) => row.source === undefined || !changedSource(row.source[0], row.source[1]),
  );
  const droppedInstances = snapshot.instances.length - instances.length;
  const droppedElements = snapshot.elements.length - elements.length;
  const droppedTargets = snapshot.targets.length - targets.length;
  if (droppedInstances + droppedElements + droppedTargets > 0) {
    notices.push(
      pageObservationDiagnosticV1({
        code: "KST_PAGE_CONTEXT_ROWS_STALE",
        params: {
          bases: sources.filter((source) => source === null).length,
          instances: droppedInstances,
          elements: droppedElements,
        },
      }),
    );
  }
  const newly = stale.map((position) => context.selections[position]!);
  if (newly.length > 0)
    notices.push(
      pageObservationDiagnosticV1({
        code: "KST_PAGE_SELECTION_STALE",
        params: { selections: newly },
      }),
    );
  const cuts = snapshot.incomplete
    .map((marker) => marker.reason)
    .filter((reason) => PAGE_CONTEXT_MEMBERSHIP_CUTS_V1.has(reason));
  if (prior === null && cuts.length > 0) {
    notices.push(
      pageObservationDiagnosticV1({
        code: "KST_PAGE_CONTEXT_TRUNCATED",
        params: { reasons: cuts },
      }),
    );
  }
  // What the page shows now, whatever basis changed since: its source is the running code's.
  if (prior === null)
    for (const row of snapshot.caught)
      notices.push(
        pageObservationDiagnosticV1({
          code: "KST_ERROR_BOUNDARY_CAUGHT",
          params: {
            route: snapshot.route,
            component: declarationSlot(snapshot.containers[row.component]!),
            boundary: declarationSlot(snapshot.containers[row.boundary]!),
            message: row.message,
          },
        }),
      );
  const keep = (_: unknown, position: number) => !stale.includes(position);
  const selections = snapshot.selections.filter(keep);
  const kept: PageContextSnapshotV1 = Object.freeze({
    ...snapshot,
    instances: Object.freeze(instances),
    elements: Object.freeze(elements),
    selections: Object.freeze(selections),
    targets: Object.freeze(targets),
  });
  const dropped = droppedInstances + droppedElements + droppedTargets + stale.length > 0;
  const status: PageContextStatusV1 =
    dropped || prior?.status === "stale"
      ? "stale"
      : (prior?.status ?? (cuts.length > 0 ? "incomplete" : "valid"));
  return Object.freeze({
    kind: "page",
    status,
    context: Object.freeze({
      snapshot: kept,
      sources: Object.freeze([...sources]),
      selections: Object.freeze(context.selections.filter(keep)),
    }),
    notices: Object.freeze(notices),
    reselect: Object.freeze([...(prior?.reselect ?? []), ...newly].sort((a, b) => a - b)),
    evidence:
      instances.length > 0 ||
      selections.length > 0 ||
      elements.some((row) => row.resolution.kind !== "unavailable"),
  });
}

/** Keeps route and title only: no row of the snapshot is used; picks that carried source are reselected. */
function withoutRows(
  snapshot: PageContextSnapshotV1,
  status: "tracking-off" | "reload",
  notice: PageObservationDiagnosticV1,
): PageContextJudgedV1 {
  const context = Object.freeze({
    snapshot: Object.freeze({
      ...snapshot,
      instances: Object.freeze([]),
      elements: Object.freeze([]),
      selections: Object.freeze([]),
      targets: Object.freeze([]),
      caught: Object.freeze([]),
    }),
    sources: Object.freeze(snapshot.bases.map(() => null)),
    selections: Object.freeze([]),
  });
  const reselect = snapshot.selections.flatMap((row, position) =>
    row.resolution.kind === "unavailable" ? [] : [position],
  );
  return Object.freeze({
    kind: "page",
    status,
    context,
    notices: Object.freeze([notice]),
    reselect: Object.freeze(reselect),
    evidence: false,
  });
}

/**
 * Validate a received snapshot once, on host receipt, before routing to Pi or the classifier. Each basis is
 * resolved and judged current once; a row is stale when any basis it references changed.
 * Stale automatic rows are dropped (KST_PAGE_CONTEXT_ROWS_STALE), rows in unchanged bases stay; a stale selection is
 * dropped and listed in `reselect` (KST_PAGE_SELECTION_STALE), never replaced by a similar current element.
 */
export function validatePageContextV1(
  snapshot: PageContextSnapshotV1 | null,
  host: PageContextHostV1,
): PageContextValidationV1 {
  if (snapshot === null) return Object.freeze({ kind: "absent" });
  if (snapshot.tracking !== host.tracking) {
    return withoutRows(
      snapshot,
      "reload",
      pageObservationDiagnosticV1({
        code: "KST_RUNTIME_TRACKING_MISMATCH",
        params: {
          setting: "execution.runtimeTracking",
          page: snapshot.tracking,
          running: host.tracking,
        },
      }),
    );
  }
  if (!snapshot.tracking) {
    return withoutRows(
      snapshot,
      "tracking-off",
      pageObservationDiagnosticV1({
        code: "KST_RUNTIME_TRACKING_OFF",
        params: { setting: "execution.runtimeTracking" },
      }),
    );
  }
  const sources = snapshot.bases.map((basis) => {
    const source = host.resolve(basis);
    return source !== undefined && host.current(source) ? source : null;
  });
  return judged(
    { snapshot, sources, selections: snapshot.selections.map((_, position) => position) },
    null,
  );
}

/**
 * Check a validated result again before a write or when a pending target choice resumes: rows of
 * a basis no longer current are dropped as on receipt; unchanged bases keep their rows and nothing
 * is resolved again. A `reload` or `tracking-off` result has no rows and is returned unchanged.
 * Status and `reselect` carry forward; `notices` hold only what this check dropped.
 */
export function revalidatePageContextV1(
  prior: PageContextJudgedV1,
  current: (basis: ObservationSourceBasisV1) => boolean,
): PageContextJudgedV1 {
  if (prior.status === "reload" || prior.status === "tracking-off") return prior;
  const sources = prior.context.sources.map((source) =>
    source !== null && current(source) ? source : null,
  );
  return judged({ ...prior.context, sources }, prior);
}

// ---------------------------------------------------------------------------------------------
// Pi summary and page-context tool result. Rendered by one host function.

/** An occurrence as the host reports it: in its resolved source basis. */
export type PageSourceOccurrenceV1 = SourceOccurrenceV1<ObservationSourceBasisV1>;

/** One explicit pick with its source. */
export interface PagePickSummaryV1 {
  readonly text: string;
  /** The picked element's tag when it is a part inside its use's rendering (see `PageSelectionRowV1.part`). */
  readonly part: string | null;
  /** The picked occurrence (exact), or none (unavailable). */
  readonly occurrences: readonly PageSourceOccurrenceV1[];
  readonly uses: readonly PageSourceOccurrenceV1[];
  /** The KST_SOURCE_OCCURRENCE_UNAVAILABLE diagnostic when the pick is not exact. */
  readonly diagnostic: PageObservationDiagnosticV1 | null;
}

/** Pi's inline summary at the common dispatch boundary: short, never the page index. */
export interface PagePiSummaryV1 {
  /** Host-minted; the page-context tool reads the snapshot by it. */
  readonly snapshotId: string;
  readonly route: string;
  readonly title: string;
  readonly status: PageContextStatusV1;
  /** The snapshot's `automatic`: false means only the picks were captured, not an empty page. */
  readonly automatic: boolean;
  readonly picks: readonly PagePickSummaryV1[];
  readonly notices: readonly PageObservationDiagnosticV1[];
}

/**
 * The read-only page-context tool's result for one snapshot id, and an observation's page. Each
 * target, component, text and pick row is one line of text (`page-context-host.ts` words them). A
 * member that would hold only its default is absent: `status` when `valid`, `automatic` when true,
 * `picks`, `incomplete` and `notices` when empty. A cut page says so in `incomplete` alone: no
 * status `incomplete` and no KST_PAGE_CONTEXT_TRUNCATED notice.
 */
export interface PageContextToolResultV1 {
  readonly snapshotId: string;
  readonly route: string;
  readonly title: string;
  readonly status?: Exclude<PageContextStatusV1, "valid" | "incomplete">;
  /** The snapshot's `automatic` when false: components and text were not captured. */
  readonly automatic?: false;
  /**
   * An observation's targets by ascending handle. Absent for a snapshot that carried none and cut
   * none: every send-time snapshot.
   */
  readonly targets?: readonly string[];
  readonly components: readonly string[];
  /**
   * One line per element row with text. A row whose rendering declares rows (a table, a list) is
   * followed by a line for each of them, led by two spaces, its cells joined by ` | `, and by
   * `  +N rows` when rows were cut.
   */
  readonly text: readonly string[];
  readonly picks?: readonly string[];
  readonly incomplete?: readonly PageToolIncompleteRowV1[];
  readonly notices?: readonly PageObservationDiagnosticV1[];
}

/** A tool result's cut: the snapshot's reasons, and `notices-bound` for notices past its bound. */
export interface PageToolIncompleteRowV1 {
  readonly reason: PageContextIncompleteReasonV1 | "notices-bound";
  readonly count: number;
}
