/**
 * The page's runtime observation: DOM node →
 * authored occurrence, rendered instance and component-use path, for interpreted, compiled and
 * programs and the package output they render.
 *
 * Problem. `<InfoCard title="Orders" />` and `<InfoCard title="Customers" />` render their
 * headings from one `<h3>` in `InfoCard`. A picked heading must name that `<h3>`, the second
 * use and its basis. Text and DOM order cannot; the renderer that created the node can.
 *
 * Registration. Each node is keyed in a `WeakMap` when it is created, never stamped:
 * - an interpreted intrinsic clone (every element of its template, root or not) with its own
 *   roster row, found from the evaluator's exact occurrence (`RelaxedSourceOccurrence`) through
 *   `occurrence-rows.ts`, which attachment registration shares (`observationSitesOf` indexes each
 *   unit). Interpreter state origins never read it;
 * - a compiled intrinsic clone or claimed server node with its own row, handed over by the code
 *   that walked to it (`rowElement`; `image/compiled-observation.ts`);
 * - a package template root (`observePackageNode`, the library entry's `template` and `Dynamic`)
 *   with no row: it resolves to its authored component use. Its descendants resolve through it.
 *
 * Current use. Each registration keeps the frame current at creation: an owner-context entry
 * (the `withTrackedChain` technique) set on a component instance's run root, or on the current
 * owner for the synchronous call of a package component use. Output a package renders later (a
 * `Show` branch, a `For` row) runs under owners created inside that call, which inherit it. A
 * node's own row always wins over the use context: a passed child keeps its author's row, and the
 * wrapper's use only extends its path.
 *
 * Lifetime. A registration ends with the Solid owner run that created it (one cleanup per owner
 * run); a node created with no owner is not registered.
 * Registrations made while an update or preview attempt is open are pending: they resolve
 * `unavailable` `provisional` until the attempt settles. A reverted attempt disposes its own
 * output, so only the predecessor's records (re-created by the revert) remain. Events are
 * delivered at a microtask after the change, once per batch; never for pending output.
 *
 * Copies. A lazily loaded program runtime may bundle its own copy of this module, so the page's
 * runtime and every frame are reached through objects and `Symbol.for` keys, never `instanceof`.
 *
 * Server-rendered nodes (contract `@karst/atlas` `ssr-observation-evidence`).
 * A server `<h3>` that never hydrates has no client registration. Its HTML carries
 * `data-tro="<attempt>.<row>"`, and its attempt's table names the row's site and server instance.
 * `serverDocument` (bootstrap: tables in gateway blocks) and `serverAttempt` (a region delivery:
 * tables in record envelopes) register the attempt; one `MutationObserver` on the body adopts
 * every attributed node as it is inserted (a streamed chunk, a Frames morph), binds it to its row
 * and removes the attribute. Lookups first take the observer's pending records, so a node is
 * adopted before it is resolved or claimed.
 * - A node with no accepted row (unknown attempt, refused table, missing row) resolves
 *   `evidence-unavailable`; nothing is guessed.
 * - Hydration claims a server node through `rowElement`: equal occurrence and basis (for a project
 *   basis, the same release; the server row's promotion cursor is not compared) hand the node
 *   to the client registration and retire the server row; anything else leaves it `claim-mismatch`
 *   with neither record. A hydrated slot's client instance continues the server instance whose
 *   body holds its root row (its use path and parent come from the server render); a slot root
 *   with no accepted row ends its path `use-unavailable`.
 * - A server row retires with its node (removed from the document), when a later delivery to its
 *   region completes without re-adopting it, or when a delivery fails after it began applying.
 */
import type { RelaxedSourceOccurrence } from "@karst/nf-interpreter/evaluator";
import type { DecodedNfUnitV1 } from "@karst/nf-core";
import {
  elementKeyOf,
  indexOccurrenceUnits,
  occurrenceRowOf,
  siteKey,
  unitRowsOf,
  type ElementRow,
} from "./occurrence-rows";
import { isKarstReadFailure, readFailureCauseMessage } from "./execution-error";
import {
  CAUGHT_ERROR_MESSAGE_MAX_CHARS,
  OBSERVATION_UNAVAILABLE_REASONS_V1,
  isSsrEvidenceBlockV1,
  observationBasisKeyV1,
  parseSsrEvidenceKeyV1,
  SSR_EVIDENCE_ATTRIBUTE_V1,
  SsrEvidenceAttemptV1,
  SsrEvidenceErrorV1,
  ssrHydrationClaimV1,
  type PageObservationDiagnosticV1,
  type SsrEvidenceInstanceRefV1,
  type SsrEvidenceOccurrenceV1,
  type SsrEvidenceRowRecordV1,
  type AuthoredDeclarationRef,
  type AuthoredSiteRef,
  type CaughtErrorV1,
  type InstanceMountV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationServerCursorV1,
  type ProjectObservationBasisV1,
  type ObservationEventV1,
  type ObservationResolutionV1,
  type ObservationUnavailableReasonV1,
  type RenderedInstanceV1,
  type RenderedMatchV1,
  type RuntimeObservationV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
  type UsePathV1,
  type ObservationReleaseV1,
} from "@karst/atlas";

/** The owner-context key of the current frame. */
const FRAME = Symbol.for("karst.runtime-observation.frame");
export { FRAME as OBSERVATION_FRAME };
/** Live interpreted trackers in this document, across module copies: zero means no package observation work. */
const SHARED = Symbol.for("karst.runtime-observation.shared");
const shared = ((globalThis as Record<symbol, unknown>)[SHARED] ??= { trackers: 0 }) as {
  trackers: number;
};

/**
 * What observation reads of an element row: its site, content and head. An interpreted unit's
 * roster row is one; a compiled declaration's tracking table carries exactly these fields.
 */
export type ObservedRow = Pick<ElementRow, "ref" | "contentId" | "head">;

/** The Solid owner fields observation uses (`@karst/solid-kernel` `Owner._context`, `Owner._disposal`). */
interface ContextOwner {
  _context: Record<symbol, unknown> | undefined;
  _disposal?: (() => void) | (() => void)[] | null;
}

/** Whether `cleanup` is registered for the owner's current run. */
function cleanupPending(owner: object, cleanup: () => void): boolean {
  const disposal = (owner as ContextOwner)._disposal;
  return disposal === cleanup || (Array.isArray(disposal) && disposal.includes(cleanup));
}

// ── Site index ───────────────────────────────────────────────────────────────

/** A record view's element rows by site; separate from interpreter state origins. */
export interface ObservationSites {
  /**
   * This view's row for the element `row` names, when it has one with the same content and head
   * kind. `row` may come from another record's unit, whose site ids for the element can differ.
   */
  current(modulePath: string, row: ObservedRow): ObservedRow | undefined;
  /** The element row this view holds at `ref` in module `modulePath`. */
  row(modulePath: string, ref: AuthoredSiteRef): ObservedRow | undefined;
  /** The package specifier module `modulePath` imports `local` from, when it does. */
  importOf(modulePath: string, local: string): string | undefined;
}

const SITES = new WeakMap<ReadonlyMap<string, DecodedNfUnitV1>, ObservationSites>();

export { siteKey };
const headKind = (row: ObservedRow): SourceOccurrenceKindV1 =>
  row.head.kind === "intrinsic" ? "intrinsic" : "component-use";
const sameContent = (a: ObservedRow, b: ObservedRow): boolean =>
  a.contentId === b.contentId && headKind(a) === headKind(b);
/** Whether `a` and `b` name one occurrence: the same site, content and head kind. */
export const sameObservedRow = (a: ObservedRow, b: ObservedRow): boolean =>
  a === b || (sameContent(a, b) && siteKey(a.ref) === siteKey(b.ref));

/**
 * The site index of a prepared record's units (path → the unit as the record holds it, its node
 * being the module root the evaluator sees); each unit's rows are indexed on first use
 * (`occurrence-rows.ts`).
 */
export function observationSitesOf(units: ReadonlyMap<string, DecodedNfUnitV1>): ObservationSites {
  const known = SITES.get(units);
  if (known !== undefined) return known;
  indexOccurrenceUnits(units);
  const rowAt = (modulePath: string, ref: AuthoredSiteRef): ElementRow | undefined => {
    const unit = units.get(modulePath)?.unit;
    return unit === undefined ? undefined : unitRowsOf(unit).bySite.get(siteKey(ref));
  };
  const sites: ObservationSites = Object.freeze({
    // By element, not by site: a successor keeps a retained element's statement but may move its
    // site id (a server function body above it in its declaration grew), and a unit sharing its
    // predecessor's module root names its predecessor's rows (`occurrenceRowOf`).
    current: (modulePath: string, row: ObservedRow) => {
      const unit = units.get(modulePath)?.unit;
      const same =
        unit === undefined
          ? undefined
          : unitRowsOf(unit).byElement.get(elementKeyOf(row as ElementRow));
      return same !== undefined && sameContent(same, row) ? same : undefined;
    },
    row: rowAt,
    importOf: (modulePath: string, local: string) =>
      units.get(modulePath)?.unit.imports.find((row) => row.local === local)?.specifier,
  });
  SITES.set(units, sites);
  return sites;
}

/** The row an occurrence names (`occurrence-rows.ts`); whether the running record still has that site is checked at resolve. */
const ownRowOf = (occurrence: RelaxedSourceOccurrence): OwnRow | null =>
  occurrenceRowOf(occurrence);

// ── Records ──────────────────────────────────────────────────────────────────

/** Where a source's output resolves now: a basis, a candidate (`provisional`) or unknown. */
export interface ObservationSource {
  basis(): ObservationBasisV1 | "provisional" | undefined;
}

/**
 * The source of a client NF record installed for project `release`; without one (the page did not
 * say which release it runs) its output resolves `basis-unknown`.
 */
export function projectObservationSource(
  release: ObservationReleaseV1 | undefined,
): ObservationSource {
  const basis =
    release === undefined
      ? undefined
      : Object.freeze({
          kind: "project" as const,
          versionId: release.versionId,
          clientImageId: release.clientImageId,
        });
  return Object.freeze({ basis: () => basis });
}

/** The source of an unsaved candidate (a preview): its output stays `provisional`. */
export const PROVISIONAL_OBSERVATION_SOURCE: ObservationSource = Object.freeze({
  basis: () => "provisional" as const,
});

/** A row and the module whose record holds it. */
export interface ObservationRow {
  readonly row: ObservedRow;
  readonly modulePath: string;
}
type OwnRow = ObservationRow;

/**
 * The current use at a point of rendering. `instance`: a component instance's run; `use` is its
 * own JSX use (null for an entry, a call a package made, or a compiled instance, whose use is its
 * outer frame). `use`: a component use. `unlocated`: a use whose row is not proven. `outer` is the
 * frame current where this one opened. A use frame of an adopted library instance takes the
 * adopting use's `kind`, `use` and `outer` when the adoption commits ({@link Tracker.adopt}).
 */
export interface ObservationFrame {
  kind: "instance" | "use" | "unlocated";
  use: OwnRow | null;
  readonly instance: InstanceRecord | null;
  outer: ObservationFrame | null;
  readonly tracker: Tracker;
}

interface InstanceRecord {
  readonly handle: RenderedInstanceV1;
  readonly tracker: Tracker;
  readonly declaration: AuthoredDeclarationRef;
  /** `modulePath#localName`, as the adapter keys declarations. */
  readonly key: string;
  frame: ObservationFrame;
  /** How its current run was mounted (`MountedInstanceV1.mount`). */
  mount: InstanceMountV1;
  /** The adapter record now running it: an update's matched successor record continues it. */
  record: object;
  alive: boolean;
  state: "pending" | "live" | "gone";
  /**
   * A hydrated slot instance (no placing frame): the server instance it continues, `pending` until
   * its root is claimed, `unavailable` when that claim named no matching server instance.
   */
  server: ServerLink | undefined;
}

/** One attempt's server evidence as the page holds it. */
interface ServerAttemptState {
  readonly id: string;
  readonly evidence: SsrEvidenceAttemptV1;
  /** The carrier's project basis; undefined: its rows resolve `basis-unknown`. */
  readonly basis: ObservationBasisV1 | undefined;
  readonly report: ((diagnostic: PageObservationDiagnosticV1) => void) | undefined;
  /** The body whose gateway blocks carry this attempt's tables (a bootstrap document only). */
  readonly body: Element | undefined;
  readonly read: WeakSet<Element>;
  /**
   * `open` while its HTML can still arrive (a bootstrap document until it has loaded; a delivery
   * from its first table until it applied or failed): only then are attributed nodes adopted.
   */
  open: boolean;
  /** Its rows bound to a node now. */
  live: number;
}

/** A server node bound to its accepted row. */
interface ServerRow {
  readonly node: Element;
  readonly attempt: ServerAttemptState;
  readonly row: SsrEvidenceRowRecordV1;
}

type ServerLink =
  | { readonly attempt: ServerAttemptState; readonly instance: number }
  | "pending"
  | "unavailable";

interface Registration {
  readonly node: Node;
  readonly tracker: Tracker;
  readonly frame: ObservationFrame | null;
  /**
   * The node's own row; null for package output, which resolves to its use. Set once more by
   * `rowElement` when a compiled template root the package seam took first gets its row.
   */
  own: OwnRow | null;
  /** An interpreted element whose row is not proven. */
  readonly unlocated: boolean;
  /** The attempt it was made in; null once settled. */
  pending: object | null;
}

type QueuedEvent =
  | {
      readonly kind: "mount" | "dispose" | "successor" | "rollback";
      readonly instance: InstanceRecord;
    }
  | { readonly kind: "bases" }
  | { readonly kind: "registration"; readonly registration: Registration }
  | { readonly kind: "server"; readonly server: ServerRow };

/** What trackers write through. */
interface PageHost {
  add(registration: Registration): void;
  /** `quiet`: removed by an open attempt, whose settlement reports the change. */
  remove(registration: Registration, quiet?: boolean): void;
  get(node: Node): Registration | undefined;
  instanceAdded(instance: InstanceRecord): void;
  instanceRemoved(instance: InstanceRecord): void;
  trackerAdded(tracker: Tracker): void;
  trackerRemoved(tracker: Tracker): void;
  queue(event: QueuedEvent): void;
  /** Whether any server evidence was registered in this document. */
  serverEvidence(): boolean;
  /**
   * Hydration claimed `node` for `own` in `frame` (a compiled clone): `none` when it has no server
   * row, `mismatch` when the server row names another occurrence or basis (the node is then
   * `claim-mismatch`, registered by neither side), else `claimed` (the server row retired).
   */
  claim(
    node: Element,
    own: OwnRow,
    tracker: Tracker,
    frame: ObservationFrame | null,
  ): "none" | "claimed" | "mismatch";
}

const UNAVAILABLE = Object.freeze(
  Object.fromEntries(
    OBSERVATION_UNAVAILABLE_REASONS_V1.map((reason) => [
      reason,
      Object.freeze({ kind: "unavailable" as const, reason }),
    ]),
  ),
) as {
  readonly [R in ObservationUnavailableReasonV1]: ObservationResolutionV1 & { readonly reason: R };
};

const settledBasis = (source: ObservationSource): ObservationBasisV1 | undefined => {
  const basis = source.basis();
  return basis === "provisional" ? undefined : basis;
};

const occurrenceOf = (own: OwnRow, basis: ObservationBasisV1): SourceOccurrenceV1 =>
  Object.freeze({ kind: headKind(own.row), basis, site: own.row.ref });

const occurrenceKey = (occurrence: SourceOccurrenceV1): string =>
  `${occurrence.kind}\0${observationBasisKeyV1(occurrence.basis)}\0${siteKey(occurrence.site)}`;

/**
 * The tracker's running record's row for `own`'s element (retained output of an unchanged
 * declaration keeps its element while its site id may move); undefined when it has none.
 */
const current = (tracker: Tracker, own: OwnRow): OwnRow | undefined => {
  const row = tracker.sites().current(own.modulePath, own.row);
  return row === undefined
    ? undefined
    : row === own.row
      ? own
      : { row, modulePath: own.modulePath };
};

const serverOccurrence = (
  occurrence: SsrEvidenceOccurrenceV1,
  basis: ObservationBasisV1,
): SourceOccurrenceV1 => Object.freeze({ kind: occurrence.kind, basis, site: occurrence.site });

/** The use path from server instance `instance` outward, appended to `links`. */
function serverPathOf(
  attempt: ServerAttemptState,
  instance: SsrEvidenceInstanceRefV1,
  links: SourceOccurrenceV1[] = [],
): UsePathV1 {
  const done = (end: ObservationUnavailableReasonV1 | null): UsePathV1 =>
    Object.freeze({ links: Object.freeze(links), end });
  if (attempt.basis === undefined) return done("basis-unknown");
  const path = attempt.evidence.usePath(instance);
  for (const link of path.links) links.push(serverOccurrence(link, attempt.basis));
  return done(path.end);
}

/** The use path from `frame` outward, each link in its own basis. */
function pathOf(frame: ObservationFrame | null): UsePathV1 {
  const links: SourceOccurrenceV1[] = [];
  const done = (end: ObservationUnavailableReasonV1 | null): UsePathV1 =>
    Object.freeze({ links: Object.freeze(links), end });
  for (let at = frame; at !== null; at = at.outer) {
    if (at.kind === "unlocated") return done("use-unavailable");
    if (at.use !== null) {
      const use = current(at.tracker, at.use);
      if (use === undefined) return done("use-unavailable");
      const basis = at.tracker.source.basis();
      if (basis === undefined) return done("basis-unknown");
      if (basis === "provisional") return done("provisional");
      links.push(occurrenceOf(use, basis));
    }
    // A hydrated slot: the server render placed it, so its path continues there.
    const server = at.outer === null ? at.instance?.server : undefined;
    if (server !== undefined) {
      return typeof server === "string"
        ? done("use-unavailable")
        : serverPathOf(server.attempt, server.instance, links);
    }
  }
  return done(null);
}

/**
 * How an instance was mounted. A hydrated slot whose server instance is known was mounted as that
 * instance was, which `pathOf` continues at; one whose link is unresolved (`pending`, as for an
 * entry that owns no element, or `unavailable`) reads the client's own mount.
 */
function mountOf(instance: InstanceRecord): InstanceMountV1 {
  const server = instance.frame.outer === null ? instance.server : undefined;
  if (server === undefined || typeof server === "string") return instance.mount;
  return server.attempt.evidence.instance(server.instance)?.mount ?? instance.mount;
}

function innermostInstance(frame: ObservationFrame | null): InstanceRecord | null {
  for (let at = frame; at !== null; at = at.outer) if (at.instance !== null) return at.instance;
  return null;
}

/**
 * The instance whose evaluation created a node with `own` row: the one instance of the row's
 * declaration on the frame chain (a passed child belongs to its author), else the innermost one (a
 * module-level helper's element belongs to the instance that called it). Null at module scope, and
 * null when several instances of the declaration are on the chain (recursion): a child written in
 * an outer `Tree` and rendered by an inner one is indistinguishable there from the inner one's own.
 */
function instanceFor(
  frame: ObservationFrame | null,
  own: OwnRow,
  tracker: Tracker,
): InstanceRecord | null {
  const container = own.row.ref.container;
  const key =
    container.kind === "declaration"
      ? `${container.declaration.modulePath}#${container.declaration.scope === "module" ? container.declaration.localName : container.declaration.componentName}`
      : undefined;
  let first: InstanceRecord | null = null;
  let found: InstanceRecord | null = null;
  for (let at = frame; at !== null; at = at.outer) {
    const instance = at.instance;
    if (instance === null) continue;
    first ??= instance;
    if (
      key === undefined ||
      instance.key !== key ||
      instance.tracker !== tracker ||
      instance === found
    )
      continue;
    if (found !== null) return null;
    found = instance;
  }
  return found ?? first;
}

/**
 * What a registration names before its row is checked: its own row (or, for package output, its
 * use's row), the tracker that row is checked against, its instance and the frame its use path
 * starts at. A reason instead when no row can name it.
 */
type RegistrationTarget =
  | {
      readonly row: OwnRow;
      readonly tracker: Tracker;
      readonly instance: InstanceRecord | null;
      readonly path: ObservationFrame | null;
      readonly stale: ObservationUnavailableReasonV1;
    }
  | ObservationUnavailableReasonV1;

function targetOf(registration: Registration): RegistrationTarget {
  if (registration.pending !== null) return "provisional";
  if (registration.unlocated) return "unregistered-node";
  const own = registration.own;
  if (own !== null) {
    return {
      row: own,
      tracker: registration.tracker,
      instance: instanceFor(registration.frame, own, registration.tracker),
      path: registration.frame,
      stale: "unregistered-node",
    };
  }
  const frame = registration.frame;
  if (frame === null || frame.kind === "instance") return "unregistered-node";
  if (frame.kind === "unlocated") return "use-unavailable";
  return {
    row: frame.use!,
    tracker: frame.tracker,
    instance: innermostInstance(frame.outer),
    path: frame.outer,
    stale: "use-unavailable",
  };
}

/** The occurrence a target's row names in its tracker's running record and basis, or why it names none. */
function occurrenceAt(
  target: Exclude<RegistrationTarget, ObservationUnavailableReasonV1>,
): SourceOccurrenceV1 | ObservationUnavailableReasonV1 {
  const row = current(target.tracker, target.row);
  if (row === undefined) return target.stale;
  const basis = target.tracker.source.basis();
  if (basis === undefined) return "basis-unknown";
  if (basis === "provisional") return "provisional";
  return occurrenceOf(row, basis);
}

/** A registration's resolution, whether or not it is still registered. */
function resolveRegistration(registration: Registration): ObservationResolutionV1 {
  const target = targetOf(registration);
  if (typeof target === "string") return UNAVAILABLE[target];
  const occurrence = occurrenceAt(target);
  if (typeof occurrence === "string") return UNAVAILABLE[occurrence];
  return Object.freeze({
    kind: "exact",
    occurrence,
    instance: target.instance?.handle ?? null,
    uses: pathOf(target.path),
  });
}

/**
 * A row's head for display. A package component's head names its import binding in the using
 * module (the roster binds a project import to its declaration instead), so an import row there
 * gives the package specifier. Control-flow and fragment heads are never occurrences.
 */
function headOf(
  row: ObservedRow,
  modulePath: string,
  sites: ObservationSites,
): ObservationHeadV1 | undefined {
  const head = row.head;
  switch (head.kind) {
    case "intrinsic":
      return Object.freeze({ kind: "intrinsic", tag: head.tag });
    case "lexical":
      return Object.freeze({ kind: "lexical", name: head.name, members: head.members ?? [] });
    case "component": {
      const binding = head.binding;
      const members = head.members ?? [];
      const specifier =
        binding.scope === "module" && binding.modulePath === modulePath
          ? sites.importOf(modulePath, binding.localName)
          : undefined;
      // A relative specifier is a project import the roster did not bind: its declaration is unknown here.
      return specifier !== undefined && !specifier.startsWith(".") && !specifier.startsWith("/")
        ? Object.freeze({ kind: "package", name: binding.localName, members, specifier })
        : Object.freeze({
            kind: "component",
            name: binding.localName,
            members,
            definition: binding,
          });
    }
    case "control-flow":
    case "fragment":
      return undefined;
  }
}

// ── Caught errors ────────────────────────────────────────────────────────────

/**
 * The error boundaries that collected an error, in the order they first caught, each with the
 * nodes that threw and each one's latest error (`recordCaughtError`). Shared by every copy of this
 * module in the document, as the kernel's hook slot is.
 */
const CAUGHT = Symbol.for("karst.runtime-observation.caught");
const caughtErrors = ((globalThis as Record<symbol, unknown>)[CAUGHT] ??= new Map()) as Map<
  object,
  Map<object, unknown>
>;
/**
 * An interpreted component's run memo and its instance's frame (`Tracker.enterRun`): the memo is
 * created under its parent's frame, and its body's throw names the memo.
 */
const RUNNERS = Symbol.for("karst.runtime-observation.runners");
const runnerFrames = ((globalThis as Record<symbol, unknown>)[RUNNERS] ??=
  new WeakMap()) as WeakMap<object, ObservationFrame>;

/** The fields of a kernel error boundary (`solid-kernel` `boundaries.ts`) read here. */
interface CaughtBoundary {
  readonly _fallback?: boolean;
  readonly _owner?: object;
  readonly _output?: { readonly _flags?: number } | null;
  /** Each reader the boundary waits on, with the node that threw what it read. */
  readonly _readers?: ReadonlyMap<object, object>;
}
/** Kernel `REACTIVE_ZOMBIE | REACTIVE_DISPOSED` (`core/constants.ts`). */
const REACTIVE_GONE = (1 << 5) | (1 << 6);
const boundaryGone = (boundary: object): boolean =>
  (((boundary as CaughtBoundary)._output?._flags ?? 0) & REACTIVE_GONE) !== 0;

/**
 * Record that the app's error boundary `boundary` collected `error`, thrown by the node
 * `thrower`: the kernel's caught-error hook, installed by the client image for a page with
 * runtime tracking. Boundaries that are gone are dropped here; `caught()` reads the rest.
 */
export function recordCaughtError(boundary: object, error: unknown, thrower: object): void {
  for (const kept of caughtErrors.keys()) if (boundaryGone(kept)) caughtErrors.delete(kept);
  let thrown = caughtErrors.get(boundary);
  if (thrown === undefined) caughtErrors.set(boundary, (thrown = new Map()));
  thrown.set(thrower, error);
}

/**
 * A caught error's message, read once a capture asks: a failed managed read's cause message when
 * it names one (`readFailureCauseMessage`), else its own `message` when it is a string, a thrown
 * primitive's string form, else a placeholder. Never a `toString` an author wrote.
 */
function caughtMessage(error: unknown): string {
  let message: string;
  try {
    const cause = readFailureCauseMessage(error);
    if (cause !== undefined) message = cause;
    else if ((typeof error === "object" && error !== null) || typeof error === "function") {
      const own = (error as { readonly message?: unknown }).message;
      message = typeof own === "string" ? own : "(the thrown value has no message)";
    } else message = String(error);
  } catch {
    // A Proxy may refuse its own `message`.
    message = "(the thrown value's message could not be read)";
  }
  return message.slice(0, CAUGHT_ERROR_MESSAGE_MAX_CHARS).replace(/\p{Cs}/gu, "");
}

/** The current frame of `owner`'s context, if any. */
function frameOf(owner: unknown): ObservationFrame | undefined {
  return owner == null
    ? undefined
    : ((owner as ContextOwner)._context?.[FRAME] as ObservationFrame | undefined);
}

const documentOrder = (a: Node, b: Node): number =>
  a === b ? 0 : (a.compareDocumentPosition(b) & 4) !== 0 ? -1 : 1;

/** Nodes in document order, keeping only those with no ancestor among them. */
function topmost(nodes: readonly Node[]): readonly Node[] {
  const members = new Set(nodes);
  const top = nodes.filter((node) => {
    for (let at = node.parentNode; at !== null; at = at.parentNode)
      if (members.has(at)) return false;
    return true;
  });
  return Object.freeze(top.sort(documentOrder));
}

/** Renderings in document order of their first root. */
const inDocumentOrder = (matches: RenderedMatchV1<Node>[]): readonly RenderedMatchV1<Node>[] =>
  Object.freeze(matches.sort((a, b) => documentOrder(a.roots[0]!, b.roots[0]!)));

// ── The page runtime ─────────────────────────────────────────────────────────

/** A mount's current basis (undefined without a site roster), and whether it runs an unsaved candidate. */
export interface ProgramMountBasis {
  readonly basis: ObservationBasisV1 | undefined;
  readonly provisional: boolean;
}

/** One program mount's place in `bases()`, in mount order. */
export interface ProgramObservationMount {
  readonly source: ObservationSource;
  /** The mount's basis moved (an update committed). */
  changed(): void;
  release(): void;
}

/** What a program mount is, for display: its program (when the page knows it) and its host element. */
export interface ProgramMountInfo {
  readonly programId?: string;
  readonly container?: Node;
}

/**
 * What an occurrence names, read from the roster row its running record holds (never from the
 * DOM or a guess): an intrinsic's tag; a component use's head as written, which is a project
 * declaration (`definition`), a package import (`specifier`), or a value with no declaration
 * (`lexical`: a parameter or nested binding). `members` is a member path (`<Card.Header>`).
 */
export type ObservationHeadV1 =
  | { readonly kind: "intrinsic"; readonly tag: string }
  | {
      readonly kind: "component";
      readonly name: string;
      readonly members: readonly string[];
      readonly definition: AuthoredDeclarationRef;
    }
  | {
      readonly kind: "package";
      readonly name: string;
      readonly members: readonly string[];
      readonly specifier: string;
    }
  | { readonly kind: "lexical"; readonly name: string; readonly members: readonly string[] };

/** One region delivery's server evidence (attempt = its `deliveryId`). */
export interface ServerEvidenceAttempt {
  /**
   * Install a record envelope's table before its native record applies. A refused table (KST_SSR_EVIDENCE_MALFORMED)
   * downgrades the attempt: its earlier rows stay, its later nodes resolve `evidence-unavailable`.
   */
  accept(table: unknown): SsrEvidenceErrorV1 | undefined;
  /**
   * Every record applied under `root`: rows of earlier attempts still under it retire, except
   * under `nested` (content another delivery owns, a retained child level).
   */
  applied(root: Node, nested?: readonly Node[]): void;
  /** The delivery stopped after it began applying under `root`: every server row there (outside `nested`) retires. */
  failed(root: Node, nested?: readonly Node[]): void;
}

/**
 * The basis of rows a server render produced: a project basis names the promotion cursor the
 * render ran at (the host judges server rows by it), or a program mount's basis.
 */
export type ServerRowBasisV1 =
  | (ProjectObservationBasisV1 & { readonly serverCursor: ObservationServerCursorV1 })
  | Extract<ObservationBasisV1, { readonly kind: "program-mount" }>;

export interface PageObservationRuntime extends RuntimeObservationV1<Node> {
  /**
   * The bootstrap document's evidence: `attempt` is the grant's attempt id, `basis` its release.
   * Its tables are the gateway blocks of `body`, read in order as nodes need them. Call before
   * hydration; nodes already in the document are adopted now.
   */
  serverDocument(
    body: Element,
    attempt: string,
    basis: ServerRowBasisV1,
    report?: (diagnostic: PageObservationDiagnosticV1) => void,
  ): void;
  /** A region delivery's evidence, whose tables arrive with its record envelopes. */
  serverAttempt(
    body: Element,
    attempt: string,
    basis: ServerRowBasisV1,
    report?: (diagnostic: PageObservationDiagnosticV1) => void,
  ): ServerEvidenceAttempt;
  /** Add a program mount's basis to `bases()`, in mount order. */
  mountProgram(read: () => ProgramMountBasis, info?: ProgramMountInfo): ProgramObservationMount;
  /**
   * The head of `occurrence` in the record now running its basis; undefined when no running
   * record of that basis holds the site (a successor dropped it, the mount is gone).
   */
  head(occurrence: SourceOccurrenceV1): ObservationHeadV1 | undefined;
  /** The program mount running `basis` now, with what the page knows of it; undefined for any other basis. */
  programMount(basis: ObservationBasisV1): ProgramMountInfo | undefined;
  /**
   * The elements an open update or preview attempt rendered with `site` as their own row, in
   * document order; empty outside an attempt. Every other query reads them `provisional`; the
   * editing page's local preview port reads its candidate's output here.
   */
  pendingNodes(site: AuthoredSiteRef): readonly Node[];
  /**
   * The sites a node a tracker registered renders for, settled or pending: its own row's (none for
   * package output), then each component use on its path, innermost first, each library use an
   * open attempt adopted read as its adopting use; empty for any other node. A settled row reads at
   * the running record's site for its element, as `resolve` does. Unlike `resolve`, an
   * open attempt's output answers too: the stream indicator finds the
   * element a preview wrote here (browser-shell `preview-indicator.ts`). Page-local; never sent.
   */
  sitesOf(node: Node): readonly AuthoredSiteRef[];
  /** @internal Trackers write through it. */
  readonly host: PageHost;
  dispose(): void;
}

/**
 * Whether a client registration's basis may claim a server row's: the same basis, or the same
 * project release `versionId` (the server row names the promotion cursor it was rendered at, the
 * client registration the client image it installed; each keeps its own basis).
 */
function claimBasis(client: ObservationBasisV1, server: ObservationBasisV1): boolean {
  return client.kind === "project" && server.kind === "project"
    ? client.versionId === server.versionId
    : observationBasisKeyV1(client) === observationBasisKeyV1(server);
}

/**
 * Create a page's observation. `tracking` is the image's `execution.runtimeTracking`; off, every
 * query answers `tracking-off` and nothing registers.
 */
export function createPageObservation(input: {
  readonly tracking: boolean;
}): PageObservationRuntime {
  const { tracking } = input;
  /** Every registered node: lookups by node, and the live registrations `matches` walks. */
  const registry = new Map<Node, Registration>();
  const instances = new Set<InstanceRecord>();
  const trackers = new Set<Tracker>();
  const mounts: { readonly read: () => ProgramMountBasis; readonly info: ProgramMountInfo }[] = [];
  const listeners = new Set<(events: readonly ObservationEventV1[]) => void>();
  const handleIds = new WeakMap<RenderedInstanceV1, number>();
  let nextHandle = 0;
  let queued: QueuedEvent[] = [];
  let scheduled = false;
  let disposed = false;

  // Server evidence.
  const servers = new Map<string, ServerAttemptState>();
  const serverRows = new WeakMap<Node, ServerRow>();
  const serverLive = new Set<ServerRow>();
  /** Server nodes that resolve `unavailable` with this reason (no accepted row, a failed claim). */
  const marks = new WeakMap<Node, "evidence-unavailable" | "claim-mismatch">();
  const serverHandles = new Map<string, RenderedInstanceV1>();
  /** Server instances a hydrated client instance continues: listed as that client instance. */
  const handoff = new Map<string, InstanceRecord>();
  let observer: MutationObserver | undefined;
  /** Any attempt was ever registered: server answers (rows, marks) may exist. */
  let served = false;
  const serverKey = (attempt: ServerAttemptState, instance: number): string =>
    `${attempt.id}\0${instance}`;

  const refused = (attempt: ServerAttemptState, error: unknown): SsrEvidenceErrorV1 => {
    if (!(error instanceof SsrEvidenceErrorV1)) throw error;
    attempt.report?.(error.diagnostic);
    return error;
  };
  /** Accept `attempt`'s gateway blocks that are complete (the parser has moved past them). */
  const drain = (attempt: ServerAttemptState): void => {
    const body = attempt.body;
    if (body === undefined || attempt.evidence.refusal !== undefined) return;
    for (let child = body.firstElementChild; child !== null; child = child.nextElementSibling) {
      if (attempt.read.has(child) || !isSsrEvidenceBlockV1(child, body)) continue;
      if (child.nextSibling === null && child.ownerDocument.readyState === "loading") return;
      attempt.read.add(child);
      try {
        attempt.evidence.acceptBlock(child.textContent ?? "");
      } catch (error) {
        refused(attempt, error);
        return;
      }
    }
  };
  const retire = (server: ServerRow, mark?: "evidence-unavailable"): void => {
    if (serverRows.get(server.node) === server) serverRows.delete(server.node);
    if (serverLive.delete(server)) {
      server.attempt.live--;
      host.queue({ kind: "server", server });
      prune(server.attempt);
    }
    if (mark !== undefined) marks.set(server.node, mark);
  };
  /**
   * A closed attempt with no live row and no hydrated instance continuing one of its instances
   * is forgotten (its handles with it).
   */
  const prune = (attempt: ServerAttemptState): void => {
    if (attempt.open || attempt.live > 0 || servers.get(attempt.id) !== attempt) return;
    const prefix = `${attempt.id}\0`;
    for (const key of handoff.keys()) if (key.startsWith(prefix)) return;
    servers.delete(attempt.id);
    for (const key of serverHandles.keys()) if (key.startsWith(prefix)) serverHandles.delete(key);
  };
  /**
   * Bind an attributed node to its row and remove the attribute. Only an open attempt's key is
   * adopted: an attribute naming anything else (client code writing one, a closed attempt) stays
   * as written and is never evidence.
   */
  const adopt = (node: Element): void => {
    const value = node.getAttribute(SSR_EVIDENCE_ATTRIBUTE_V1);
    if (value === null) return;
    const key = parseSsrEvidenceKeyV1(value);
    const attempt = key === undefined ? undefined : servers.get(key.attempt);
    if (attempt === undefined || !attempt.open) return;
    node.removeAttribute(SSR_EVIDENCE_ATTRIBUTE_V1);
    const prior = serverRows.get(node);
    if (prior !== undefined) retire(prior);
    drain(attempt);
    const row = attempt.evidence.row(value);
    if (row === undefined) {
      marks.set(node, "evidence-unavailable");
      return;
    }
    marks.delete(node);
    const server: ServerRow = { node, attempt, row };
    serverRows.set(node, server);
    serverLive.add(server);
    attempt.live++;
    host.queue({ kind: "server", server });
  };
  const adoptTree = (root: Node): void => {
    if (root.nodeType !== 1) return;
    const element = root as Element;
    adopt(element);
    for (const node of element.querySelectorAll(`[${SSR_EVIDENCE_ATTRIBUTE_V1}]`)) adopt(node);
  };
  const processRecords = (records: readonly MutationRecord[]): void => {
    for (const record of records) {
      if (record.type === "attributes") adopt(record.target as Element);
      else for (const node of record.addedNodes) adoptTree(node);
    }
  };
  /** Adopt what the observer has seen but not yet delivered. */
  const sync = (): void => {
    if (observer !== undefined) processRecords(observer.takeRecords());
  };
  /** Observes `body` while any attempt is open. */
  const watch = (body: Element): void => {
    if (observer !== undefined) return;
    const Observer = (body.ownerDocument.defaultView as (Window & typeof globalThis) | null)
      ?.MutationObserver;
    if (Observer === undefined) return;
    observer = new Observer(processRecords);
    observer.observe(body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [SSR_EVIDENCE_ATTRIBUTE_V1],
    });
  };
  const register = (
    body: Element,
    attempt: string,
    basis: ObservationBasisV1 | undefined,
    report: ((diagnostic: PageObservationDiagnosticV1) => void) | undefined,
    blocks: boolean,
  ): ServerAttemptState => {
    const state: ServerAttemptState = {
      id: attempt,
      evidence: new SsrEvidenceAttemptV1(attempt),
      basis,
      report,
      body: blocks ? body : undefined,
      read: new WeakSet(),
      open: true,
      live: 0,
    };
    servers.set(attempt, state);
    served = true;
    watch(body);
    return state;
  };
  /** No more HTML of `attempt` arrives: adopt what was seen, stop observing when none is open. */
  const close = (attempt: ServerAttemptState): void => {
    if (!attempt.open) return;
    sync();
    attempt.open = false;
    let open = false;
    for (const other of servers.values()) open ||= other.open;
    if (!open && observer !== undefined) {
      observer.disconnect();
      observer = undefined;
    }
    prune(attempt);
  };
  /** Live server rows; a row whose node left the document retires with it. */
  const liveServerRows = (): ServerRow[] => {
    sync();
    const out: ServerRow[] = [];
    for (const server of serverLive) {
      if (server.node.isConnected) out.push(server);
      else retire(server);
    }
    return out;
  };
  const serverHandle = (
    attempt: ServerAttemptState,
    instance: SsrEvidenceInstanceRefV1,
  ): RenderedInstanceV1 | null => {
    if (typeof instance !== "number") return null;
    const key = serverKey(attempt, instance);
    const client = handoff.get(key);
    if (client !== undefined) return client.handle;
    let handle = serverHandles.get(key);
    if (handle === undefined) {
      serverHandles.set(key, (handle = Object.freeze({}) as RenderedInstanceV1));
      handleIds.set(handle, ++nextHandle);
    }
    return handle;
  };
  const resolveServer = (server: ServerRow): ObservationResolutionV1 => {
    const { attempt, row } = server;
    if (attempt.basis === undefined) return UNAVAILABLE["basis-unknown"];
    return Object.freeze({
      kind: "exact",
      occurrence: serverOccurrence(row.occurrence, attempt.basis),
      instance: serverHandle(attempt, row.instance),
      uses: serverPathOf(attempt, row.instance),
    });
  };

  const flush = (): void => {
    scheduled = false;
    const batch = queued;
    queued = [];
    if (listeners.size === 0) return;
    /** Instances with a lifetime event in this batch: their registrations are part of it. */
    const lifetimes = new Map<RenderedInstanceV1, Set<string>>();
    for (const event of batch) {
      if (event.kind === "bases" || event.kind === "registration" || event.kind === "server")
        continue;
      let kinds = lifetimes.get(event.instance.handle);
      if (kinds === undefined) lifetimes.set(event.instance.handle, (kinds = new Set()));
      kinds.add(event.kind);
    }
    const out: ObservationEventV1[] = [];
    const seen = new Set<string>();
    const once = (key: string): boolean => {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    };
    // A registration event carries its occurrence and instance, never its use path. Replacing a
    // table page queues thousands of registrations that name a few rows: each (row, tracker,
    // instance) is checked once, and none whose instance has a lifetime event here is checked.
    const named = new Map<OwnRow, Map<Tracker, Set<InstanceRecord | null>>>();
    const firstNaming = (
      row: OwnRow,
      tracker: Tracker,
      instance: InstanceRecord | null,
    ): boolean => {
      let trackers = named.get(row);
      if (trackers === undefined) named.set(row, (trackers = new Map()));
      let instances = trackers.get(tracker);
      if (instances === undefined) trackers.set(tracker, (instances = new Set()));
      if (instances.has(instance)) return false;
      instances.add(instance);
      return true;
    };
    const registered = (
      instance: RenderedInstanceV1 | null,
      occurrence: SourceOccurrenceV1,
    ): void => {
      const instanceId = instance === null ? "" : String(handleIds.get(instance));
      if (!once(`registration\0${occurrenceKey(occurrence)}\0${instanceId}`)) return;
      out.push(Object.freeze({ kind: "registration" as const, instance, occurrence }));
    };
    for (const event of batch) {
      if (event.kind === "bases") {
        if (once("bases")) out.push(Object.freeze({ kind: "bases" as const }));
        continue;
      }
      if (event.kind === "registration") {
        const target = targetOf(event.registration);
        if (typeof target === "string") continue;
        if (target.instance !== null && lifetimes.has(target.instance.handle)) continue;
        if (!firstNaming(target.row, target.tracker, target.instance)) continue;
        const occurrence = occurrenceAt(target);
        if (typeof occurrence !== "string") registered(target.instance?.handle ?? null, occurrence);
        continue;
      }
      if (event.kind === "server") {
        const { attempt, row } = event.server;
        if (attempt.basis === undefined) continue;
        const instance = serverHandle(attempt, row.instance);
        if (instance !== null && lifetimes.has(instance)) continue;
        registered(instance, serverOccurrence(row.occurrence, attempt.basis));
        continue;
      }
      const kinds = lifetimes.get(event.instance.handle)!;
      // Mounted and disposed in one batch: never visible.
      if (kinds.has("mount") && kinds.has("dispose")) continue;
      if (settledBasis(event.instance.tracker.source) === undefined) continue;
      if (!once(`${event.kind}\0${handleIds.get(event.instance.handle)}`)) continue;
      out.push(Object.freeze({ kind: event.kind, instance: event.instance.handle }));
    }
    if (out.length === 0) return;
    const events = Object.freeze(out);
    for (const listener of [...listeners]) listener(events);
  };

  const host: PageHost = {
    add(registration) {
      registry.set(registration.node, registration);
      if (registration.pending === null) host.queue({ kind: "registration", registration });
    },
    remove(registration, quiet = false) {
      if (registry.get(registration.node) !== registration) return;
      registry.delete(registration.node);
      if (registration.pending === null && !quiet)
        host.queue({ kind: "registration", registration });
    },
    get: (node) => registry.get(node),
    instanceAdded(instance) {
      handleIds.set(instance.handle, ++nextHandle);
      instances.add(instance);
    },
    instanceRemoved(instance) {
      instances.delete(instance);
    },
    trackerAdded(tracker) {
      trackers.add(tracker);
      if (settledBasis(tracker.source)?.kind === "project") host.queue({ kind: "bases" });
    },
    trackerRemoved(tracker) {
      trackers.delete(tracker);
      if (settledBasis(tracker.source)?.kind === "project") host.queue({ kind: "bases" });
    },
    queue(event) {
      if (disposed || listeners.size === 0) return;
      queued.push(event);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
    },
    serverEvidence: () => {
      for (const attempt of servers.values()) if (attempt.open || attempt.live > 0) return true;
      return false;
    },
    claim(node, own, claimer, frame) {
      if (servers.size === 0) return "none";
      if (node.hasAttribute(SSR_EVIDENCE_ATTRIBUTE_V1)) sync();
      const server = serverRows.get(node);
      if (server === undefined) return "none";
      retire(server);
      const basis = claimer.source.basis();
      const client = Object.freeze({ kind: headKind(own.row), site: own.row.ref });
      if (
        basis === undefined ||
        basis === "provisional" ||
        server.attempt.basis === undefined ||
        !claimBasis(basis, server.attempt.basis) ||
        ssrHydrationClaimV1(server.row.occurrence, client) !== "claimed"
      ) {
        marks.set(node, "claim-mismatch");
        return "mismatch";
      }
      // Slot handoff: the hydrated slot instance whose own root row this is continues the server
      // instance that rendered it, and that server instance retires.
      const instance = innermostInstance(frame);
      const container = own.row.ref.container;
      if (
        instance !== null &&
        instance.server === "pending" &&
        instance.frame.outer === null &&
        container.kind === "declaration" &&
        `${container.declaration.modulePath}#${container.declaration.scope === "module" ? container.declaration.localName : container.declaration.componentName}` ===
          instance.key
      ) {
        const at = server.row.instance;
        const record = typeof at === "number" ? server.attempt.evidence.instance(at) : undefined;
        if (
          typeof at === "number" &&
          record !== undefined &&
          record.component.scope === "module" &&
          `${record.component.modulePath}#${record.component.localName}` === instance.key
        ) {
          instance.server = Object.freeze({ attempt: server.attempt, instance: at });
          handoff.set(serverKey(server.attempt, at), instance);
        } else {
          instance.server = "unavailable";
        }
      }
      return "claimed";
    },
  };

  /** A server node's own answer: its row, or its mark. */
  const serverAnswer = (
    node: Node,
  ): ServerRow | "evidence-unavailable" | "claim-mismatch" | undefined => {
    const server = serverRows.get(node);
    if (server !== undefined) {
      if (server.node.isConnected) return server;
      retire(server);
      return undefined;
    }
    return marks.get(node);
  };

  const resolve = (node: Node): ObservationResolutionV1 => {
    if (!tracking) return UNAVAILABLE["tracking-off"];
    if (servers.size > 0) sync();
    const own = registry.get(node);
    if (own !== undefined) return resolveRegistration(own);
    const self = served ? serverAnswer(node) : undefined;
    if (self !== undefined)
      return typeof self === "string" ? UNAVAILABLE[self] : resolveServer(self);
    for (let at = node.parentNode; at !== null; at = at.parentNode) {
      const ancestor = registry.get(at);
      if (ancestor !== undefined) {
        // Inside package output: its use. A text or comment node: its element. Any other element
        // directly under an authored element was created outside every tracked path.
        if ((ancestor.own === null && !ancestor.unlocated) || node.nodeType !== 1)
          return resolveRegistration(ancestor);
        return UNAVAILABLE["unregistered-node"];
      }
      const server = served ? serverAnswer(at) : undefined;
      if (server === undefined) continue;
      // Under a node without an accepted row: that reason. Inside server package output (a
      // `component-use` row): its use. A text node: its element.
      if (typeof server === "string") return UNAVAILABLE[server];
      if (server.row.occurrence.kind === "component-use" || node.nodeType !== 1)
        return resolveServer(server);
      return UNAVAILABLE["unregistered-node"];
    }
    return UNAVAILABLE["unregistered-node"];
  };

  const runtime: PageObservationRuntime = {
    tracking,
    host,
    serverDocument(body, attempt, basis, report) {
      if (!tracking || disposed || servers.has(attempt)) return;
      const state = register(body, attempt, basis, report, true);
      adoptTree(body);
      host.queue({ kind: "bases" });
      // The document's HTML has all arrived once it has loaded.
      const view = body.ownerDocument.defaultView;
      if (body.ownerDocument.readyState === "complete" || view === null) close(state);
      else view.addEventListener("load", () => close(state), { once: true });
    },
    serverAttempt(body, attempt, basis, report) {
      // Registered (and open) from its first table: an attempt superseded before it applied
      // anything leaves nothing behind.
      let state: ServerAttemptState | undefined;
      let ended = false;
      // Applied or failed under `root`: no row of another attempt stays there (a delivery that sent
      // no table still replaced what they named), nor, failed, one of its own.
      const under = (root: Node, nested: readonly Node[], all: boolean): void => {
        ended = true;
        for (const server of servers.size === 0 ? [] : liveServerRows()) {
          if (
            (all || server.attempt !== state) &&
            root.contains(server.node) &&
            !nested.some((other) => other.contains(server.node))
          )
            retire(server, "evidence-unavailable");
        }
        if (state !== undefined) close(state);
        host.queue({ kind: "bases" });
      };
      return Object.freeze({
        accept(table: unknown) {
          if (ended || !tracking || disposed) return undefined;
          if (state === undefined) {
            if (servers.has(attempt)) {
              ended = true;
              return undefined;
            }
            state = register(body, attempt, basis, report, false);
          }
          try {
            state.evidence.accept(table);
            return undefined;
          } catch (error) {
            return refused(state, error);
          }
        },
        applied: (root: Node, nested: readonly Node[] = []) => under(root, nested, false),
        failed: (root: Node, nested: readonly Node[] = []) => under(root, nested, true),
      });
    },
    mountProgram(read, info = {}) {
      const entry = { read, info: Object.freeze({ ...info }) };
      if (tracking) mounts.push(entry);
      host.queue({ kind: "bases" });
      return Object.freeze({
        source: Object.freeze({
          basis: () => {
            const now = read();
            return now.basis === undefined
              ? undefined
              : now.provisional
                ? ("provisional" as const)
                : now.basis;
          },
        }),
        changed: () => host.queue({ kind: "bases" }),
        release: () => {
          const index = mounts.indexOf(entry);
          if (index < 0) return;
          mounts.splice(index, 1);
          host.queue({ kind: "bases" });
        },
      });
    },
    bases() {
      if (!tracking) return Object.freeze([]);
      // The application's release, then each program mount in mount order.
      const out: ObservationBasisV1[] = [];
      const seen = new Set<string>();
      for (const tracker of trackers) {
        const basis = settledBasis(tracker.source);
        if (basis?.kind !== "project" || seen.has(observationBasisKeyV1(basis))) continue;
        seen.add(observationBasisKeyV1(basis));
        out.push(basis);
      }
      // Server-rendered nodes that never hydrated keep the basis they were rendered in.
      for (const server of servers.size === 0 ? [] : liveServerRows()) {
        const basis = server.attempt.basis;
        if (basis === undefined || seen.has(observationBasisKeyV1(basis))) continue;
        seen.add(observationBasisKeyV1(basis));
        out.push(basis);
      }
      for (const mount of mounts) {
        const basis = mount.read().basis;
        if (basis !== undefined) out.push(basis);
      }
      return Object.freeze(out);
    },
    resolve,
    head(occurrence) {
      if (!tracking) return undefined;
      const wanted = observationBasisKeyV1(occurrence.basis);
      const container = occurrence.site.container;
      const modulePath =
        container.kind === "module" ? container.modulePath : container.declaration.modulePath;
      for (const tracker of trackers) {
        const basis = settledBasis(tracker.source);
        if (basis === undefined || observationBasisKeyV1(basis) !== wanted) continue;
        const sites = tracker.sites();
        const row = sites.row(modulePath, occurrence.site);
        if (row !== undefined && headKind(row) === occurrence.kind)
          return headOf(row, modulePath, sites);
      }
      return undefined;
    },
    programMount(basis) {
      if (basis.kind !== "program-mount") return undefined;
      const wanted = observationBasisKeyV1(basis);
      for (const mount of mounts) {
        const now = mount.read().basis;
        if (now !== undefined && observationBasisKeyV1(now) === wanted) return mount.info;
      }
      return undefined;
    },
    pendingNodes(site) {
      if (!tracking) return Object.freeze([]);
      const wanted = siteKey(site);
      const out: Node[] = [];
      for (const registration of registry.values()) {
        if (
          registration.pending !== null &&
          registration.own !== null &&
          siteKey(registration.own.row.ref) === wanted
        )
          out.push(registration.node);
      }
      return Object.freeze(out.sort(documentOrder));
    },
    sitesOf(node) {
      const registration = tracking ? registry.get(node) : undefined;
      if (registration === undefined || registration.unlocated) return Object.freeze([]);
      // Settled rows read at the running record's site for their element, as `resolve` reads them;
      // an open attempt's output and adopted uses keep the rows the attempt rendered them for.
      let settled = registration.pending === null;
      const siteOf = (tracker: Tracker, own: OwnRow): AuthoredSiteRef | undefined =>
        settled ? current(tracker, own)?.row.ref : own.row.ref;
      const out: AuthoredSiteRef[] = [];
      if (registration.own !== null) {
        const site = siteOf(registration.tracker, registration.own);
        if (site === undefined) return Object.freeze([]);
        out.push(site);
      }
      // A library instance an open attempt adopted renders for the adopting use already.
      for (let at = registration.frame; at !== null; at = at.outer) {
        const adopted = at.tracker.adoption(at);
        if (adopted !== undefined) [at, settled] = [adopted, false];
        if (at.kind === "unlocated") break;
        if (at.use === null) continue;
        const site = siteOf(at.tracker, at.use);
        if (site === undefined) break;
        out.push(site);
      }
      return Object.freeze(out);
    },
    matches(occurrence) {
      if (!tracking) return Object.freeze([]);
      const wanted = occurrenceKey(occurrence);
      const keyOf = (own: OwnRow, tracker: Tracker): string | undefined => {
        const now = current(tracker, own);
        if (now === undefined || now.row.ref.siteId !== occurrence.site.siteId) return undefined;
        const basis = settledBasis(tracker.source);
        return basis === undefined ? undefined : occurrenceKey(occurrenceOf(now, basis));
      };
      const out: RenderedMatchV1<Node>[] = [];
      const serverLiveRows = servers.size === 0 ? [] : liveServerRows();
      const serverKeyOf = (
        attempt: ServerAttemptState,
        at: SsrEvidenceOccurrenceV1,
      ): string | undefined =>
        attempt.basis === undefined
          ? undefined
          : occurrenceKey(serverOccurrence(at, attempt.basis));
      if (occurrence.kind === "intrinsic") {
        for (const registration of registry.values()) {
          const own = registration.own;
          if (
            registration.pending !== null ||
            own === null ||
            keyOf(own, registration.tracker) !== wanted
          )
            continue;
          out.push(
            Object.freeze({
              instance: instanceFor(registration.frame, own, registration.tracker)?.handle ?? null,
              roots: Object.freeze([registration.node]),
            }),
          );
        }
        for (const server of serverLiveRows) {
          if (serverKeyOf(server.attempt, server.row.occurrence) !== wanted) continue;
          out.push(
            Object.freeze({
              instance: serverHandle(server.attempt, server.row.instance),
              roots: Object.freeze([server.node]),
            }),
          );
        }
        return inDocumentOrder(out);
      }
      // A component use: every registered node rendered under one of its frames, and every server
      // node under one of its server instances (a hydrated slot continues its server chain).
      const renderings = new Map<
        unknown,
        { readonly instance: RenderedInstanceV1 | null; readonly nodes: Node[] }
      >();
      const add = (key: unknown, instance: () => RenderedInstanceV1 | null, node: Node): void => {
        let rendering = renderings.get(key);
        if (rendering === undefined)
          renderings.set(key, (rendering = { instance: instance(), nodes: [] }));
        rendering.nodes.push(node);
      };
      const serverChain = (
        attempt: ServerAttemptState,
        from: SsrEvidenceInstanceRefV1,
        node: Node,
      ): void => {
        for (let at = from; typeof at === "number";) {
          const record = attempt.evidence.instance(at);
          if (record === undefined) return;
          if (record.use !== null && serverKeyOf(attempt, record.use) === wanted) {
            add(serverKey(attempt, at), () => serverHandle(attempt, record.parent), node);
          }
          at = record.parent;
        }
      };
      for (const registration of registry.values()) {
        if (registration.pending !== null) continue;
        for (let at = registration.frame; at !== null; at = at.outer) {
          if (at.use !== null && keyOf(at.use, at.tracker) === wanted) {
            const frame = at;
            add(frame, () => innermostInstance(frame.outer)?.handle ?? null, registration.node);
          }
          const server = at.outer === null ? at.instance?.server : undefined;
          if (server !== undefined && typeof server !== "string")
            serverChain(server.attempt, server.instance, registration.node);
        }
      }
      for (const server of serverLiveRows) {
        // Server package output: its root's row is the use itself.
        if (
          server.row.occurrence.kind === "component-use" &&
          serverKeyOf(server.attempt, server.row.occurrence) === wanted
        ) {
          add(server, () => serverHandle(server.attempt, server.row.instance), server.node);
        }
        serverChain(server.attempt, server.row.instance, server.node);
      }
      for (const rendering of renderings.values()) {
        out.push(Object.freeze({ instance: rendering.instance, roots: topmost(rendering.nodes) }));
      }
      return inDocumentOrder(out);
    },
    caught() {
      if (!tracking || caughtErrors.size === 0) return Object.freeze([]);
      const live = (instance: InstanceRecord | null): instance is InstanceRecord =>
        instance !== null &&
        instance.state === "live" &&
        instances.has(instance) &&
        settledBasis(instance.tracker.source) !== undefined;
      const out: CaughtErrorV1[] = [];
      for (const [boundary, thrown] of caughtErrors) {
        // A boundary showing its content again, or gone, no longer shows the error.
        if (boundaryGone(boundary) || (boundary as CaughtBoundary)._fallback !== true) {
          caughtErrors.delete(boundary);
          continue;
        }
        // A node that threw is still an error the fallback shows while a reader waits on it.
        const waited = new Set((boundary as CaughtBoundary)._readers?.values());
        for (const thrower of thrown.keys()) if (!waited.has(thrower)) thrown.delete(thrower);
        const at = innermostInstance(frameOf((boundary as CaughtBoundary)._owner) ?? null);
        // A boundary no instance of this page created (Helm's, another page's) is not the app's.
        if (!live(at)) continue;
        for (const [thrower, error] of thrown) {
          // Karst's own state (a held release's closed server calls): no component code threw it.
          if (isKarstReadFailure(error)) continue;
          const by = innermostInstance(runnerFrames.get(thrower) ?? frameOf(thrower) ?? null);
          out.push(
            Object.freeze({
              instance: (live(by) ? by : at).handle,
              boundary: at.handle,
              message: caughtMessage(error),
            }),
          );
        }
      }
      return Object.freeze(out);
    },
    instances() {
      if (!tracking) return Object.freeze([]);
      const out: MountedInstanceV1[] = [];
      const visited = new Set<unknown>();
      const emitServer = (attempt: ServerAttemptState, at: SsrEvidenceInstanceRefV1): void => {
        if (typeof at !== "number") return;
        const key = serverKey(attempt, at);
        const client = handoff.get(key);
        if (client !== undefined) {
          emit(client);
          return;
        }
        const record = attempt.evidence.instance(at);
        if (visited.has(key) || record === undefined || attempt.basis === undefined) return;
        visited.add(key);
        // Parents before children.
        emitServer(attempt, record.parent);
        out.push(
          Object.freeze({
            instance: serverHandle(attempt, at)!,
            parent: serverHandle(attempt, record.parent),
            component: Object.freeze({ basis: attempt.basis, declaration: record.component }),
            uses: serverPathOf(attempt, at),
            mount: record.mount,
          }),
        );
      };
      const emit = (instance: InstanceRecord): void => {
        if (visited.has(instance) || instance.state !== "live" || !instances.has(instance)) return;
        visited.add(instance);
        const parent = innermostInstance(instance.frame.outer);
        const server =
          parent === null && instance.server !== undefined && typeof instance.server !== "string"
            ? instance.server
            : undefined;
        // Parents before children; a hydrated slot's parent is its server instance's.
        if (parent !== null) emit(parent);
        const serverParent =
          server === undefined
            ? undefined
            : server.attempt.evidence.instance(server.instance)?.parent;
        if (server !== undefined && serverParent !== undefined)
          emitServer(server.attempt, serverParent);
        const basis = settledBasis(instance.tracker.source);
        if (basis === undefined) return;
        out.push(
          Object.freeze({
            instance: instance.handle,
            parent:
              parent?.handle ??
              (server === undefined || serverParent === undefined
                ? null
                : serverHandle(server.attempt, serverParent)),
            component: Object.freeze({ basis, declaration: instance.declaration }),
            uses: pathOf(instance.frame),
            mount: mountOf(instance),
          }),
        );
      };
      for (const instance of instances) emit(instance);
      // A server instance is listed while a server node holds one of its rows (or a descendant's).
      for (const server of servers.size === 0 ? [] : liveServerRows())
        emitServer(server.attempt, server.row.instance);
      return Object.freeze(out);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      registry.clear();
      instances.clear();
      observer?.disconnect();
      observer = undefined;
      servers.clear();
      serverLive.clear();
      handoff.clear();
      trackers.clear();
      mounts.length = 0;
      queued = [];
    },
  };
  return Object.freeze(runtime);
}

const PAGE = Symbol.for("karst.runtime-observation.page");

/**
 * The document's page observation, created on first use with the installed image's tracking. One
 * page runs one image, so every store and mount of the document shares it.
 */
export function documentPageObservation(tracking: boolean): PageObservationRuntime {
  const slot = globalThis as Record<symbol, unknown>;
  const existing = slot[PAGE] as PageObservationRuntime | undefined;
  if (existing !== undefined) return existing;
  const created = createPageObservation({ tracking });
  slot[PAGE] = created;
  return created;
}

const PAGE_OFF = Symbol.for("karst.runtime-observation.page-off");

/**
 * Record that the document's installed image runs with `execution.runtimeTracking: false`. Nothing
 * is observed; Send-time capture reads the page as page-context-free instead of as a failure.
 */
export function documentPageObservationOff(): void {
  const slot = globalThis as Record<symbol, unknown>;
  slot[PAGE_OFF] ??= createPageObservation({ tracking: false });
}

/**
 * The document's observation as its installed image chose it: the tracking runtime, else the
 * tracking-off one; undefined while no image has installed.
 */
export function installedPageObservation(): PageObservationRuntime | undefined {
  const slot = globalThis as Record<symbol, unknown>;
  // A document whose image moved from off to on keeps both slots and reads the tracking one; a move
  // from on to off keeps reading it too. Either way the snapshot's `tracking` can differ from the
  // running value, and the host answers that with KST_RUNTIME_TRACKING_MISMATCH (reload) or drops stale rows.
  return (slot[PAGE] ?? slot[PAGE_OFF]) as PageObservationRuntime | undefined;
}

// ── Written uses across executors ────────────────────────────────────────────

/** The component handle an interpreted written use is calling, for the compiled `ClientRef` it is. */
let pendingWrittenUse: object | undefined;

/**
 * Run `call`, an interpreted written use of `component`. When `component` is a compiled slot's
 * handle, its `ClientRef` consumes the mark ({@link writtenUseOf}) and mounts as that use's own;
 * another handle called inside (`<Dynamic>`'s component) sees no mark.
 */
export function mountWrittenUse<T>(component: object, call: () => T): T {
  const previous = pendingWrittenUse;
  pendingWrittenUse = component;
  try {
    return call();
  } finally {
    pendingWrittenUse = previous;
  }
}

/** Whether an interpreted written use is calling `ref` now ({@link mountWrittenUse}); consumes it. */
export function writtenUseOf(ref: object): boolean {
  if (pendingWrittenUse !== ref) return false;
  pendingWrittenUse = undefined;
  return true;
}

// ── Package output ───────────────────────────────────────────────────────────

/**
 * The observation frame current on `owner` while a tracker is live in this document; undefined
 * otherwise. The package backend takes its observed paths only when this is defined, so a
 * tracking-off page runs Solid's own code.
 */
export function packageObservationFrame(owner: unknown): ObservationFrame | undefined {
  return shared.trackers === 0 ? undefined : frameOf(owner);
}

/**
 * Register a package template root (or `Dynamic` element) created under `owner` in `frame`
 * (`packageObservationFrame(owner)`): it resolves to that frame's authored use.
 */
export function observePackageNode(node: Node, owner: object, frame: ObservationFrame): void {
  frame.tracker.packageNode(node, owner, frame);
}

// ── Per-instance tracker ─────────────────────────────────────────────────────

/** The Solid calls a tracker makes, from the page's served library (`ClientSolidWeb`). */
export interface ObservationWeb {
  readonly getOwner: () => unknown;
  readonly onCleanup: (fn: () => void) => unknown;
}

/** An open update or preview attempt of the adapter; `reverting` while it restores the predecessor. */
export interface ObservationAttempt {
  readonly kind: "applying" | "reverting";
}

/** One owner run's registrations. */
interface OwnerList {
  readonly owner: object;
  readonly frame: ObservationFrame | null;
  readonly held: Registration[];
  /** The cleanup that ends `held`; the list is the owner's current run while it is registered. */
  readonly cleanup: () => void;
}

interface AttemptState {
  /** The target record's index; undefined for a refresh at the running revision. */
  sites: ObservationSites | undefined;
  /** The target's source; undefined keeps the running one (a program mount moves its own). */
  source: ObservationSource | undefined;
  readonly registrations: Registration[];
  /** Committed registrations the attempt's renders removed: reported when it settles. */
  readonly removed: Registration[];
  readonly created: Set<InstanceRecord>;
  readonly touched: Set<InstanceRecord>;
  /** Library use frames the attempt's re-runs adopted: each takes its adopting frame at commit. */
  readonly adopted: Map<ObservationFrame, ObservationFrame>;
}

/**
 * One interpreted instance's observation (`createClientInterpreterInstance`): its source, its running
 * record's site index and its open attempt. The adapter calls it at each clone, component use,
 * instance creation, run and disposal, and attempt boundary.
 */
export interface Tracker {
  /** The running record's source; an application update moves it with the record. */
  readonly source: ObservationSource;
  /** The running record now runs for another release that names it: `next` is its source. */
  rebase(next: ObservationSource): void;
  /** The running (committed) record's index. */
  sites(): ObservationSites;
  /** One interpreted intrinsic clone or template child. */
  element(node: Element, occurrence: RelaxedSourceOccurrence | null | undefined): void;
  /**
   * One compiled intrinsic element (a clone or a node hydration claimed) with its own row. A
   * claimed server node hands its server record over; a mismatched one registers nothing.
   */
  rowElement(node: Element, own: ObservationRow): void;
  /**
   * `record`'s instance is a slot hydration claims (no placing frame): when the document has
   * server evidence its path continues through the server instance its root row names.
   */
  serverSlot(record: object): void;
  /** One package template root or `Dynamic` element, under `frame`. */
  packageNode(node: Node, owner: object, frame: ObservationFrame): void;
  /** The frame a component use opens: undefined for a control-flow or fragment head. */
  useFrame(occurrence: RelaxedSourceOccurrence | null | undefined): ObservationFrame | undefined;
  /**
   * The frame a compiled use of `own` opens (null: its row is not proven), with `outer` current
   * where it opens; undefined for a control-flow or fragment head.
   */
  rowUseFrame(
    own: ObservationRow | null,
    outer: ObservationFrame | null,
  ): ObservationFrame | undefined;
  /** Run `run` with `frame` current on the current owner; creates no owner. */
  withFrame<T>(frame: ObservationFrame, run: () => T): T;
  /**
   * A library instance created under use frame `frame` was adopted under `next`: its output, all
   * registered under `frame`, resolves to `next`'s use and path once the open attempt commits (at
   * once outside an attempt). A revert keeps `frame`, which names the running revision's use.
   */
  adopt(frame: ObservationFrame, next: ObservationFrame): void;
  /** The frame the open attempt adopted `frame` under ({@link adopt}), not taken yet; else undefined. */
  adoption(frame: ObservationFrame): ObservationFrame | undefined;
  /**
   * Whether the open attempt's target record has `frame`'s row at its site: the attempt renders
   * that element there. False for a use of the running record whose site the target gives another
   * element or whose element it moves to another site; undefined with no attempt open, one at the
   * running revision, or a frame with no row.
   */
  targets(frame: ObservationFrame): boolean | undefined;
  /**
   * The frame of the component instance the adapter runs as `record`; it continues `predecessor`'s
   * instance when the update matched one, and `claimed` is the use frame of its own JSX use.
   * `placed`, when given, is the frame current where the instance was placed (a compiled slot node
   * runs its body after its placing call returned); its use is then that frame's. `mount`: how it
   * was mounted (default: `use` when it `claimed` a use, else `other`); `other` with no frame
   * current where it was mounted is the entry.
   */
  instance(
    record: object,
    declaration: string,
    predecessor: object | undefined,
    claimed: ObservationFrame | undefined,
    placed?: ObservationFrame | null,
    mount?: InstanceMountV1,
  ): ObservationFrame;
  /**
   * The instance's run root owner is current: make `frame` current for everything the run renders.
   * `runner`: the interpreted run memo whose child that root is, named on its first run.
   */
  enterRun(frame: ObservationFrame, runner?: object): void;
  /** `record`'s instance was disposed. */
  gone(record: object): void;
  /** An update or refresh attempt opened; `sites` is its target's index, `source` its target's source. */
  begin(
    attempt: ObservationAttempt,
    sites: ObservationSites | undefined,
    source?: ObservationSource,
  ): void;
  /** The attempt committed. */
  commit(attempt: ObservationAttempt): void;
  /** The attempt reverted: the predecessor's records stand. */
  reverted(attempt: ObservationAttempt): void;
  /**
   * `attempt` reverted without its re-runs, which `next` makes (the adapter's `displace`): what it
   * touched and removed, and what it created or registered that is still there, settles with
   * `next`, so an instance `next`'s re-run continues is never reported gone in between. Its own
   * instances and output that went with its runs are settled now, and so are its adoptions.
   */
  carry(attempt: ObservationAttempt, next: ObservationAttempt): void;
  /** The interpreted instance was disposed. */
  dispose(): void;
}

/** Create one interpreted instance's tracker; `attempt` reads the adapter's open update or preview. */
export function createObservationTracker(input: {
  readonly page: PageObservationRuntime;
  readonly source: ObservationSource;
  readonly sites: ObservationSites;
  readonly web: ObservationWeb;
  readonly attempt: () => ObservationAttempt | undefined;
}): Tracker {
  const { page, web } = input;
  const host = page.host;
  let sites = input.sites;
  let source = input.source;
  let disposed = false;
  const records = new WeakMap<object, InstanceRecord>();
  const attempts = new WeakMap<ObservationAttempt, AttemptState>();
  /** Each owner's registrations of its current run, ended together by that run's cleanup. */
  const ownerLists = new WeakMap<object, OwnerList>();
  /** The list `register` last used: a clone's elements register under one owner in a row. */
  let last: OwnerList | undefined;
  const stateOf = (attempt: ObservationAttempt): AttemptState => {
    let state = attempts.get(attempt);
    if (state === undefined) {
      attempts.set(
        attempt,
        (state = {
          sites: undefined,
          source: undefined,
          registrations: [],
          removed: [],
          created: new Set(),
          touched: new Set(),
          adopted: new Map(),
        }),
      );
    }
    return state;
  };
  const currentFrame = (): ObservationFrame | null => frameOf(web.getOwner()) ?? null;
  const retarget = (frame: ObservationFrame, next: ObservationFrame): void => {
    frame.kind = next.kind;
    frame.use = next.use;
    frame.outer = next.outer;
  };

  /** Register `node`, created under the current owner `owner`; it ends with that owner. */
  const register = (
    owner: object,
    node: Node,
    frame: ObservationFrame | null,
    own: OwnRow | null,
    unlocated: boolean,
  ): void => {
    const attempt = input.attempt();
    const registration: Registration = {
      node,
      tracker,
      frame,
      own,
      unlocated,
      pending: attempt ?? null,
    };
    if (attempt !== undefined) stateOf(attempt).registrations.push(registration);
    const list = last?.owner === owner ? last : ownerLists.get(owner);
    // A list holds one owner run under one frame. A re-run that enters a new frame (a patch reveal
    // re-running a slot body, whose previous cleanup is still registered) starts a new list; so does
    // a recomputed owner, whose previous run's cleanup Solid 2 defers to `_pendingDisposal` and runs
    // after the new run. Neither may end the new run's records.
    if (list !== undefined && list.frame === frame && cleanupPending(owner, list.cleanup)) {
      list.held.push(registration);
      last = list;
    } else {
      const held: Registration[] = [registration];
      const cleanup = (): void => {
        if (ownerLists.get(owner) === created) ownerLists.delete(owner);
        if (last === created) last = undefined;
        const removing = input.attempt();
        const state = removing === undefined ? undefined : stateOf(removing);
        for (const registration of held) {
          host.remove(registration, state !== undefined);
          if (state !== undefined && registration.pending === null)
            state.removed.push(registration);
        }
      };
      const created: OwnerList = { owner, frame, held, cleanup };
      ownerLists.set(owner, created);
      last = created;
      web.onCleanup(cleanup);
    }
    host.add(registration);
  };

  const settle = (attempt: ObservationAttempt, committed: boolean): void => {
    const state = attempts.get(attempt);
    if (state === undefined) return;
    attempts.delete(attempt);
    for (const instance of state.created) {
      if (instance.alive) {
        instance.state = "live";
        host.queue({ kind: "mount", instance });
      } else {
        instance.state = "gone";
        host.instanceRemoved(instance);
      }
    }
    for (const instance of state.touched) {
      if (state.created.has(instance) || instance.state === "gone") continue;
      if (!instance.alive) {
        instance.state = "gone";
        host.instanceRemoved(instance);
        host.queue({ kind: "dispose", instance });
      } else {
        host.queue({ kind: committed ? "successor" : "rollback", instance });
      }
    }
    for (const registration of state.removed) host.queue({ kind: "registration", registration });
    // A reverted attempt's own output was disposed with it; what is still registered rendered in
    // the running record (a revert re-run, a retained branch) and stands.
    for (const registration of state.registrations) {
      if (host.get(registration.node) !== registration) continue;
      registration.pending = null;
      host.queue({ kind: "registration", registration });
    }
  };

  const tracker: Tracker = {
    get source() {
      return source;
    },
    rebase(next) {
      if (next === source) return;
      source = next;
      host.queue({ kind: "bases" });
    },
    sites: () => sites,
    element(node, occurrence) {
      const owner = web.getOwner() as object | null;
      // No owner: nothing would end the record. Element-valued module JSX is refused (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD).
      if (owner === null) return;
      const own = occurrence == null ? null : ownRowOf(occurrence);
      const located = own !== null && own.row.head.kind === "intrinsic";
      register(owner, node, frameOf(owner) ?? null, located ? own : null, !located);
    },
    rowElement(node, own) {
      const owner = web.getOwner() as object | null;
      if (owner === null) return;
      if (host.claim(node, own, tracker, frameOf(owner) ?? null) === "mismatch") return;
      // A template root the package seam took first (the backend's `template` cannot tell an
      // authored clone from a package one): its own row replaces it. Taken in this same run and
      // attempt, the registration is completed in place; otherwise it is replaced.
      const frame = frameOf(owner) ?? null;
      const prior = host.get(node);
      if (prior !== undefined && prior.own === null) {
        if (
          prior.tracker === tracker &&
          prior.frame === frame &&
          !prior.unlocated &&
          prior.pending === (input.attempt() ?? null) &&
          ownerLists.get(owner)?.frame === frame
        ) {
          prior.own = own;
          return;
        }
        host.remove(prior, true);
      }
      register(owner, node, frame, own, false);
    },
    serverSlot(record) {
      const instance = records.get(record);
      if (
        instance !== undefined &&
        instance.server === undefined &&
        instance.frame.outer === null &&
        host.serverEvidence()
      ) {
        instance.server = "pending";
      }
    },
    packageNode(node, owner, frame) {
      if (host.get(node) === undefined) register(owner, node, frame, null, false);
    },
    useFrame(occurrence) {
      return tracker.rowUseFrame(occurrence == null ? null : ownRowOf(occurrence), currentFrame());
    },
    rowUseFrame(own, outer) {
      // Not frozen: an adoption retargets a use frame in place ({@link Tracker.adopt}).
      if (own === null) return { kind: "unlocated", use: null, instance: null, outer, tracker };
      if (own.row.head.kind !== "component" && own.row.head.kind !== "lexical") return undefined;
      return { kind: "use", use: own, instance: null, outer, tracker };
    },
    withFrame(frame, run) {
      const owner = web.getOwner() as ContextOwner | null;
      if (owner === null) return run();
      const saved = owner._context;
      const installed = { ...saved, [FRAME]: frame };
      owner._context = installed;
      try {
        return run();
      } finally {
        if (owner._context === installed) {
          owner._context = saved;
        } else {
          // `run` wrote another context entry on this same owner (`setContext`): keep it, restore only ours.
          const restored: Record<symbol, unknown> = { ...owner._context };
          if (saved !== undefined && FRAME in saved) restored[FRAME] = saved[FRAME];
          else delete restored[FRAME];
          owner._context = restored;
        }
      }
    },
    adopt(frame, next) {
      if (frame === next) return;
      const attempt = input.attempt();
      if (attempt === undefined) retarget(frame, next);
      else stateOf(attempt).adopted.set(frame, next);
    },
    adoption(frame) {
      const attempt = input.attempt();
      return attempt === undefined ? undefined : attempts.get(attempt)?.adopted.get(frame);
    },
    targets(frame) {
      const attempt = input.attempt();
      const target = attempt === undefined ? undefined : attempts.get(attempt)?.sites;
      if (target === undefined || frame.use === null) return undefined;
      // The same element at the same site: a hold names the running site id.
      const row = frame.use.row;
      const same = target.current(frame.use.modulePath, row);
      return same !== undefined && (same === row || siteKey(same.ref) === siteKey(row.ref));
    },
    instance(
      record,
      declaration,
      predecessor,
      claimed,
      placed,
      mount = claimed === undefined ? "other" : "use",
    ) {
      const attempt = input.attempt();
      // An unproven use stays on the path, so the path ends `use-unavailable` there.
      const outer =
        claimed === undefined
          ? placed === undefined
            ? currentFrame()
            : placed
          : claimed.kind === "unlocated"
            ? claimed
            : claimed.outer;
      let instance = predecessor === undefined ? undefined : records.get(predecessor);
      if (instance === undefined || instance.state === "gone") {
        const at = declaration.lastIndexOf("#");
        const created: InstanceRecord = {
          handle: Object.freeze({}) as RenderedInstanceV1,
          tracker,
          declaration: Object.freeze({
            scope: "module" as const,
            modulePath: declaration.slice(0, at),
            localName: declaration.slice(at + 1),
          }),
          key: declaration,
          frame: undefined as unknown as ObservationFrame,
          mount,
          record,
          alive: true,
          state: attempt === undefined ? "live" : "pending",
          server: undefined,
        };
        instance = created;
        host.instanceAdded(created);
        if (attempt === undefined) host.queue({ kind: "mount", instance: created });
        else stateOf(attempt).created.add(created);
      } else if (attempt !== undefined) {
        stateOf(attempt).touched.add(instance);
      }
      instance.record = record;
      instance.alive = true;
      const frame: ObservationFrame = Object.freeze({
        kind: "instance" as const,
        use: claimed?.use ?? null,
        instance,
        outer,
        tracker,
      });
      instance.frame = frame;
      instance.mount = mount === "other" && outer === null ? "entry" : mount;
      records.set(record, instance);
      return frame;
    },
    enterRun(frame, runner) {
      if (runner !== undefined) runnerFrames.set(runner, frame);
      const owner = web.getOwner() as ContextOwner | null;
      if (owner !== null) owner._context = { ...owner._context, [FRAME]: frame };
      const attempt = input.attempt();
      if (attempt !== undefined && frame.instance !== null && frame.instance.state === "live")
        stateOf(attempt).touched.add(frame.instance);
    },
    gone(record) {
      const instance = records.get(record);
      if (instance === undefined || instance.record !== record) return;
      instance.alive = false;
      const attempt = input.attempt();
      if (attempt !== undefined) {
        stateOf(attempt).touched.add(instance);
        return;
      }
      if (instance.state === "gone") return;
      const visible = instance.state === "live";
      instance.state = "gone";
      host.instanceRemoved(instance);
      if (visible) host.queue({ kind: "dispose", instance });
    },
    begin(attempt, next, nextSource) {
      const state = stateOf(attempt);
      state.sites = next;
      state.source = nextSource;
    },
    commit(attempt) {
      const state = attempts.get(attempt);
      // Instances rendered by an earlier record of this instance resolve against the new one; a
      // node whose row the successor dropped resolves `unregistered-node`.
      if (state?.sites !== undefined) sites = state.sites;
      if (state?.source !== undefined && state.source !== source) {
        source = state.source;
        host.queue({ kind: "bases" });
      }
      // The adopting run's instance has a lifetime event in this settlement, which covers the output.
      for (const [frame, next] of state?.adopted ?? []) retarget(frame, next);
      settle(attempt, true);
    },
    reverted(attempt) {
      settle(attempt, false);
    },
    carry(attempt, next) {
      const state = attempts.get(attempt);
      if (state === undefined) return;
      attempts.delete(attempt);
      const into = stateOf(next);
      // The attempt's own instances went with its runs: `next` continues none of them.
      for (const instance of state.created) {
        if (instance.alive) into.created.add(instance);
        else {
          instance.state = "gone";
          host.instanceRemoved(instance);
        }
      }
      for (const instance of state.touched) into.touched.add(instance);
      into.removed.push(...state.removed);
      // Its output was removed with its runs; what a live run rendered meanwhile stays pending.
      for (const registration of state.registrations) {
        if (host.get(registration.node) !== registration) continue;
        registration.pending = next;
        into.registrations.push(registration);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      shared.trackers -= 1;
      host.trackerRemoved(tracker);
    },
  };
  shared.trackers += 1;
  host.trackerAdded(tracker);
  return tracker;
}
