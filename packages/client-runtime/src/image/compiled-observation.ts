/**
 * Compiled client runtime tracking: the compiled half of the page observation
 * `@karst/client-runtime/page-observation` defines.
 *
 * Problem. `<InfoCard title="Orders" />` and `<InfoCard title="Customers" />` render their `<h3>`
 * from one hoisted `_tmpl$`, and the JSX backend shares that template with any equal element in
 * another declaration. The template cannot say which authored element a clone is; the code that
 * walked to it can.
 *
 * Emission (`compile/tracking-hooks.ts`). With `execution.runtimeTracking` on, each compiled
 * declaration evaluates `const _track$ = _$track(slot, containers, rows, imports, __SITES)` once
 * per module evaluation and defines its body as `_$define(slot, _track$.d(Component))`. `rows` are
 * its own roster rows, `[container index, site id, content id, head]`; every intrinsic element's
 * walk variable is handed over once per clone or claim, `_track$.e(_el$, 0, _el$2, 1)`, with the
 * owner current at that point.
 *
 * Validity. A table belongs to the definition it wrapped. A row holds while its slot's current
 * definition is that table's, or the current one has the same site with the same content and head
 * kind; a patch that changed the site, or a rollback to a predecessor without it, drops it.
 *
 * Instances and uses. Each slot node's body run is one instance of its declaration, continued by
 * the node's later runs (an accepted patch is a successor). `_$at(..., "site")` makes its row's
 * use frame current on the placing link root; a compiled instance's use is the frame current
 * where its `ClientRef` was called, so the use of a slot an interpreted component placed is that
 * component's use, and a call with no use (a module-scope helper's `<Badge/>`, a direct handle
 * call) ends its path `use-unavailable`. The registry's placement says how the call mounted the
 * node (`SlotPlacement.mount`): its own `_$at` site or a module-scope unit's JSX head (`use`), a
 * Router's route level (`route`) or anything else (`<Dynamic>`, `lazy()`); `run` hands it to the
 * tracker, which reads another call with no placing frame as the entry.
 */
import { getOwner, omit, onCleanup } from "solid-js";
import { sharedConfig } from "solid-js/internal";
import {
  createObservationTracker,
  documentPageObservation,
  projectObservationSource,
  sameObservedRow,
  siteKey,
  type ObservationAttempt,
  type ObservationFrame,
  type ObservationRow,
  type ObservationSites,
  type ObservationSource,
  type ObservedRow,
  type Tracker,
} from "../page-observation";
import {
  withoutSsrEvidenceAttributesV1,
  type AuthoredSiteRef,
  type ObservationReleaseV1,
  type SiteRecord,
  type SiteTable,
  type SlotId,
} from "@karst/atlas";

import { isModuleScopeSlot } from "../image-shared/module-scope-slot";

/** The owner-context key `page-observation.ts` reads frames from. */
const FRAME = Symbol.for("karst.runtime-observation.frame");

/** One emitted row: `[container index, site id, content id, head]`. */
type TrackedRowV1 = readonly [number, string, `b3:${string}`, ObservedRow["head"]];

/** What `_$track` returns to emitted code. */
interface TrackingTable {
  /** Mark `definition` as this table's; returns it unchanged. */
  d<T>(definition: T): T;
  /** Register element `i` of each `(element, row index)` pair under the current owner. */
  e(...pairs: unknown[]): void;
  /** An intrinsic spread's props without the evidence attributes (never set by client code). */
  s<T>(props: T): T;
}

interface TableState {
  readonly slot: SlotId;
  readonly modulePath: string;
  readonly rows: readonly ObservationRow[];
  readonly bySite: ReadonlyMap<string, ObservedRow>;
  readonly imports: Readonly<Record<string, string>>;
}

/** A use row, `none` for a head that opens no frame (control flow, fragment), null when not proven. */
type UseRow = ObservationRow | "none" | null;

const TABLE_OF = new WeakMap<object, TableState>();
const TABLE_OF_ROW = new WeakMap<ObservedRow, TableState>();
const USE_ROWS = new WeakMap<SiteRecord, UseRow>();

export interface CompiledObservation {
  readonly tracker: Tracker;
  /** `_$track`: one declaration's table. */
  table(
    slot: SlotId,
    containers: readonly AuthoredSiteRef["container"][],
    rows: readonly TrackedRowV1[],
    imports: Readonly<Record<string, string>>,
    sites: SiteTable | undefined,
  ): TrackingTable;
  /** `_$at(..., "site")`: make `site`'s use frame current on the link root that places it. */
  enterUse(site: SiteRecord): void;
  /**
   * The frame a `ClientRef` call is placed in: null at an entry, `unlocated` for a call with no use.
   * `unproven`: the call is a written use whose row is not proven (a module-scope unit's JSX head),
   * placed `unlocated` even with no frame current, so its path ends `use-unavailable`.
   */
  placing(unproven: boolean): ObservationFrame | null;
  /** The slot node a `ClientRef` call created; `at` is what `placing()` returned in that call. */
  place(node: object, at: ObservationFrame | null): void;
  /** A slot node's body is about to run, with the node current; `mount` is its placement's. */
  run(node: object, slot: SlotId, mount: "use" | "route" | "other" | undefined): void;
  /** A slot node was disposed. */
  gone(node: object): void;
  /**
   * Run `reveal` with `release` as the release a `begin()` inside it installs (`undefined`: the
   * page does not know it). Nothing outlives the call, so a refused or aborted reveal leaks no
   * version into the next one.
   */
  staging<T>(release: ObservationReleaseV1 | undefined, reveal: () => T): T;
  /** A reveal opened: registrations stay pending until it settles. */
  begin(): ObservationAttempt;
  commit(attempt: ObservationAttempt): void;
  reverted(attempt: ObservationAttempt): void;
  dispose(): void;
}

const OBSERVATIONS = new WeakMap<object, CompiledObservation>();

/** The compiled observation of `store`; undefined when its image runs with tracking off. */
export function compiledObservationOf(store: object | undefined): CompiledObservation | undefined {
  return store === undefined ? undefined : OBSERVATIONS.get(store);
}

const frameOf = (owner: unknown): ObservationFrame | undefined =>
  owner == null
    ? undefined
    : ((owner as { _context?: Record<symbol, unknown> })._context?.[FRAME] as
        | ObservationFrame
        | undefined);

function modulePathOf(slot: SlotId): string {
  return slot.slice(0, slot.lastIndexOf("#"));
}

/**
 * Attach the compiled observation of `store`. `definition` reads a slot's current definition from
 * its registry; `release` is the release the store installs.
 */
export function attachCompiledObservation(
  store: object,
  definition: (slot: SlotId) => unknown,
  release: ObservationReleaseV1 | undefined,
): CompiledObservation {
  const slotsByModule = new Map<string, Set<SlotId>>();
  let open: ObservationAttempt | undefined;
  let staged: ObservationSource | undefined;
  const placed = new WeakMap<object, ObservationFrame | null>();

  const currentTable = (slot: SlotId): TableState | undefined => {
    const current = definition(slot);
    return current === undefined || current === null ? undefined : TABLE_OF.get(current as object);
  };
  const sites: ObservationSites = Object.freeze({
    current: (_modulePath: string, row: ObservedRow) => {
      const table = TABLE_OF_ROW.get(row);
      if (table === undefined) return undefined;
      const current = currentTable(table.slot);
      if (current === table) return row;
      const same = current?.bySite.get(siteKey(row.ref));
      return same !== undefined && sameObservedRow(same, row) ? same : undefined;
    },
    row: (modulePath: string, ref: ObservationRow["row"]["ref"]) => {
      for (const slot of slotsByModule.get(modulePath) ?? []) {
        const row = currentTable(slot)?.bySite.get(siteKey(ref));
        if (row !== undefined) return row;
      }
      return undefined;
    },
    importOf: (modulePath: string, local: string) => {
      for (const slot of slotsByModule.get(modulePath) ?? []) {
        const specifier = currentTable(slot)?.imports[local];
        if (specifier !== undefined) return specifier;
      }
      return undefined;
    },
  });
  const tracker = createObservationTracker({
    page: documentPageObservation(true),
    source: projectObservationSource(release),
    sites,
    web: { getOwner, onCleanup },
    attempt: () => open,
  });

  const observation: CompiledObservation = {
    tracker,
    table(slot, containers, emitted, imports, siteTable) {
      const modulePath = modulePathOf(slot);
      const rows = emitted.map(([container, siteId, contentId, head]): ObservedRow =>
        Object.freeze({
          ref: Object.freeze({ container: containers[container]!, siteId }),
          contentId,
          head,
        }),
      );
      let slots = slotsByModule.get(modulePath);
      if (slots === undefined) slotsByModule.set(modulePath, (slots = new Set()));
      slots.add(slot);
      const bySite = new Map<string, ObservedRow>();
      const own = rows.map((row) => Object.freeze({ row, modulePath }));
      const state: TableState = { slot, modulePath, rows: own, bySite, imports };
      for (const row of rows) {
        bySite.set(siteKey(row.ref), row);
        TABLE_OF_ROW.set(row, state);
      }
      if (siteTable !== undefined) {
        for (const record of Object.values(siteTable)) {
          const matching = own.filter(
            (entry) => entry.row.ref.siteId === record.id && entry.row.contentId === record.nfId,
          );
          const head = matching.length === 1 ? matching[0]!.row.head.kind : undefined;
          USE_ROWS.set(
            record,
            head === "component" || head === "lexical"
              ? matching[0]!
              : head === "control-flow" || head === "fragment"
                ? "none"
                : null,
          );
        }
      }
      return Object.freeze({
        d<T>(defined: T): T {
          if (typeof defined === "function") TABLE_OF.set(defined, state);
          return defined;
        },
        e(...pairs: unknown[]): void {
          for (let index = 0; index < pairs.length; index += 2) {
            tracker.rowElement(pairs[index] as Element, own[pairs[index + 1] as number]!);
          }
        },
        s: <T>(props: T): T => withoutSsrEvidenceAttributesV1(props, omit as never),
      });
    },
    enterUse(site) {
      const own = USE_ROWS.get(site);
      if (own === "none") return;
      const frame = tracker.rowUseFrame(own ?? null, frameOf(getOwner()) ?? null);
      if (frame !== undefined) tracker.enterRun(frame);
    },
    placing(unproven) {
      const frame = frameOf(getOwner());
      if (frame === undefined) return unproven ? tracker.rowUseFrame(null, null)! : null;
      // Placed with no use site: every compiled JSX use in a declaration goes through `_$at`.
      return frame.kind === "instance" ? tracker.rowUseFrame(null, frame)! : frame;
    },
    place(node, at) {
      placed.set(node, at);
    },
    run(node, slot, mount) {
      if (isModuleScopeSlot(slot)) return;
      // A slot whose definition has no table runs interpreted: a compiled instance of this node
      // (a compiled-to-interpreted handover) ends here, and the interpreter tracks what follows.
      if (currentTable(slot) === undefined) {
        tracker.gone(node);
        return;
      }
      const at = placed.get(node) ?? null;
      const frame = tracker.instance(node, slot, node, undefined, at, mount ?? "other");
      // A slot hydration claims with no placing frame was placed by the server render.
      if (at === null && sharedConfig.hydrating === true) tracker.serverSlot(node);
      tracker.enterRun(frame);
    },
    gone(node) {
      tracker.gone(node);
    },
    staging(next, reveal) {
      staged = projectObservationSource(next);
      try {
        return reveal();
      } finally {
        staged = undefined;
      }
    },
    begin() {
      const attempt: ObservationAttempt = Object.freeze({ kind: "applying" as const });
      open = attempt;
      tracker.begin(attempt, undefined, staged);
      staged = undefined;
      return attempt;
    },
    commit(attempt) {
      if (open === attempt) open = undefined;
      tracker.commit(attempt);
    },
    reverted(attempt) {
      if (open === attempt) open = undefined;
      tracker.reverted(attempt);
    },
    dispose() {
      open = undefined;
      tracker.dispose();
    },
  };
  OBSERVATIONS.set(store, observation);
  return observation;
}
