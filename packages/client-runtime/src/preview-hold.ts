/**
 * Preview holds: the catalog dialog sites a streamed preview holds open on this page.
 *
 * One realm record, `Symbol.for("karst.preview-hold.v1")`, installed by the shell before the
 * application mounts (the shell, the installed client runtime and the catalog are separate
 * bundles). The shell writes the held sites of the call it paints (`set`, `release`). A catalog
 * dialog root asks once, in its body, for its own use (`use`: the observation frame current on its
 * owner, the authored element it is rendered for), reads `holds(use)` wherever it decides what to
 * show, and follows `listeners`; the dialog's content asks for the use of the root it is rendered
 * in (`enclosing`). A hold is an override the component reads; nothing is written to its props,
 * its state or the app's.
 *
 * A site is named as the page observation names it: the module, the module-scope component and
 * the element's site id in the record the element runs. A retained library instance a candidate
 * re-run adopted is read at the candidate's site ({@link Tracker.adoption}), since site ids are
 * positions in their revision; for the same reason a use of the saved revision that the candidate
 * does not render (its instance waits for a revert) names no site ({@link Tracker.targets}),
 * although the candidate may have another element at its position. A page that tracks no sites
 * has no uses, so nothing is held there.
 *
 * One element per site: a component mounted many times (a row with its own dialog) has many uses
 * of one site, and each `set` grants the site to the first use that asks; the others are not held.
 *
 * `failed(use)`: the held element threw when shown (a dialog body reading state that is null while
 * closed). Its site is released and stays released for the rest of the call.
 *
 * `host(element)`: whether the element is the host's, not the app's: in a page-capture excluded
 * root (Helm, a chat, the agent frame; `inPageCaptureExcludedRoot`). An app's modal surface takes
 * input there as no interaction with the app, so using Helm leaves the app's dialog open.
 */
import { inPageCaptureExcludedRoot } from "./page-capture";
import type { ObservationFrame } from "./page-observation";

const RECORD = Symbol.for("karst.preview-hold.v1");
/** The owner-context key of the current observation frame (`page-observation.ts`). */
const FRAME = Symbol.for("karst.runtime-observation.frame");

export interface PreviewHoldRecordV1 {
  readonly revision: 1;
  /**
   * The component use current on `owner`, for a catalog component to ask about; undefined when it
   * is rendered for no authored element the page tracks.
   */
  use(owner: unknown): object | undefined;
  /**
   * The nearest use handed out by `use` that the component current on `owner` is rendered in: a
   * dialog's content finds its root by it. Undefined when there is none.
   */
  enclosing(owner: unknown): object | undefined;
  /** Whether a preview holds `use`'s element open now: its site is held and granted to it. */
  holds(use: object): boolean;
  /** `use`'s held element threw: its site is released for the rest of the call. */
  failed(use: object): void;
  /** Called after the held sites changed. */
  readonly listeners: Set<() => void>;
  /** Whether `element` is the host's (Helm, a chat, the agent frame), not the app's. */
  host(element: Element): boolean;
  /**
   * Hold exactly `sites` (see {@link previewHoldSiteV1}) for call `callId`, less those that failed
   * in it. Answers whether an element of this page is held once its readers have run.
   */
  set(callId: string, sites: readonly string[]): boolean;
  /** Hold nothing; the call's failed sites stay failed. */
  release(): void;
}

/**
 * The name of element site `siteId` of module-scope component `component` in module `path`. The id
 * is a position in its revision, so a call's failed site names whatever element a later prefix puts
 * at that position: one that inherits a failed id is not held, which errs towards showing nothing.
 */
export const previewHoldSiteV1 = (path: string, component: string, siteId: string): string =>
  `${path}\0${component}\0${siteId}`;

/** The site a use frame renders for now, as the open attempt has it. */
function siteOf(frame: ObservationFrame): string | undefined {
  const at = frame.tracker.adoption(frame) ?? frame;
  if (at.tracker.targets(at) === false) return undefined;
  const container = at.kind === "use" ? at.use?.row.ref.container : undefined;
  return container?.kind === "declaration" && container.declaration.scope === "module"
    ? previewHoldSiteV1(
        container.declaration.modulePath,
        container.declaration.localName,
        at.use!.row.ref.siteId,
      )
    : undefined;
}

/** This realm's hold record, created at first use. */
export function previewHoldsV1(): PreviewHoldRecordV1 {
  const realm = globalThis as Record<symbol, unknown>;
  const existing = realm[RECORD] as PreviewHoldRecordV1 | undefined;
  if (existing !== undefined) return existing;
  /** Each held site and the use it is granted to, once one asked. */
  let held = new Map<string, object | undefined>();
  let call: string | undefined;
  const failed = new Set<string>();
  const listeners = new Set<() => void>();
  /** The uses `use` handed out. */
  const asked = new WeakSet<object>();
  const frameOf = (owner: unknown): ObservationFrame | undefined =>
    (owner as { readonly _context?: Record<symbol, unknown> } | null | undefined)?._context?.[
      FRAME
    ] as ObservationFrame | undefined;
  const changed = (): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* a reader's failure stays its own; the shell's install goes on */
      }
    }
  };
  const created: PreviewHoldRecordV1 = Object.freeze({
    revision: 1,
    use(owner: unknown) {
      const frame = frameOf(owner);
      if (frame?.kind !== "use") return undefined;
      asked.add(frame);
      return frame;
    },
    enclosing(owner: unknown) {
      for (let at = frameOf(owner) ?? null; at !== null; at = at.outer)
        if (asked.has(at)) return at;
      return undefined;
    },
    holds(use: object) {
      if (held.size === 0) return false;
      const site = siteOf(use as ObservationFrame);
      if (site === undefined || !held.has(site)) return false;
      const granted = held.get(site);
      if (granted === undefined) held.set(site, use);
      return granted === undefined || granted === use;
    },
    failed(use: object) {
      const site = siteOf(use as ObservationFrame);
      if (site === undefined || held.get(site) !== use) return;
      failed.add(site);
      held.delete(site);
      // The caller is rendering: its readers are told once it has returned.
      queueMicrotask(changed);
    },
    listeners,
    host: inPageCaptureExcludedRoot,
    set(callId: string, sites: readonly string[]) {
      if (callId !== call) {
        call = callId;
        failed.clear();
      }
      const idle = held.size === 0;
      // Granted anew: a re-run may have adopted an instance under another site, or replaced it.
      held = new Map();
      for (const site of sites) if (!failed.has(site)) held.set(site, undefined);
      if (!idle || held.size > 0) changed();
      for (const granted of held.values()) if (granted !== undefined) return true;
      return false;
    },
    release() {
      if (held.size === 0) return;
      held = new Map();
      changed();
    },
  });
  realm[RECORD] = created;
  return created;
}
