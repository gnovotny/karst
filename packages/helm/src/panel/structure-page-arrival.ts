/**
 * When Edit on the page (`structure-page-edit.ts`) may select the picked element. After a save the
 * page, the history status and the graph reach the new revision one after another; between them no
 * page element joins the graph, and a reveal stops.
 *
 * - **Here**: no write of the inspector is out, the graph has left the last saved write's basis, the
 *   graph is at the served release, and the element and its uses run it. Output the projection does
 *   not hold is here too: the reveal says why.
 * - **Replaced.** A release can replace the element's node. The new one is taken only when proven:
 *   the element was its site's one rendering when Edit was asked for, the rebase route preserves the
 *   site and every use on its path, and that site has one rendering now, under those uses. Anything
 *   else is `gone`: the person picks again.
 * - **Ends** with a deadline, another selection, Pick or an agent's turn. When the person typed
 *   somewhere meanwhile, the element is selected only: typing on it would take their keys.
 *
 * Example: Enter on the heading, then Edit on a button at once. The interpreter's release replaces
 * the button, then the graph is read; the new button is found through its rebased site and selected.
 */
import {
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  type AuthoredSiteAddress,
  type ObservationProjectReleaseV1,
  type ObservationResolutionV1,
} from "@karst/atlas";
import { installedPageObservation } from "@karst/client-runtime/page-observation";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import {
  APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1,
  type ApplicationProjectionRebaseRequestV1,
} from "../projection-protocol";
import { projectionBasisKey } from "./projection-model";
import type { ProjectionPageEnvironment } from "./projection-page-actions";
import { projectionReleaseOfBasisV1 } from "./projection-page-links";
import type { ProjectionStore } from "./projection-store";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import {
  projectionStructurePageV1,
  type ProjectionStructureObservationV1,
  type ProjectionStructurePageV1,
} from "./projection-structure-page";
import { projectionSelectionSerialV1 } from "./projection-structure-selection";
import { decideSelectionRebaseV1 } from "./selection-rebase";
import { structureGestureBusyV1 } from "./structure-gesture";
import {
  STRUCTURE_INSPECTOR_BLOCK_TEXT,
  type StructureInspectorSession,
} from "./structure-inspector-session";

/** How long an Edit waits for a release before the reveal says what is wrong. */
const DEADLINE_MS = 10_000;
const WAITING = "Waiting for the page to update…";
export const STRUCTURE_PICK_AGAIN_TEXT = "The page changed. Pick the element again.";

type Exact = Extract<ObservationResolutionV1, { readonly kind: "exact" }>;

/** The release a roster's site ids were read for, as an element read named both. */
interface KnownRosterV1 {
  readonly release: ObservationProjectReleaseV1;
  readonly rosterId: AuthoredSiteAddress["rosterId"];
}

/** A picked element and what finds it again: its site, then its uses innermost first. */
export interface StructurePagePickV1<N> {
  readonly node: N;
  /** Null when a replaced node could not be proven. */
  readonly proof: {
    readonly resolution: Exact;
    readonly addresses: readonly AuthoredSiteAddress[];
  } | null;
}

/** Take `node`'s proof while it is on the page. */
export function structurePagePickV1<N>(
  node: N,
  observation: ProjectionStructureObservationV1<N> | undefined,
  known: KnownRosterV1 | null,
): StructurePagePickV1<N> {
  const none = { node, proof: null };
  if (observation === undefined || known === null) return none;
  const resolution = observation.resolve(node);
  if (resolution.kind !== "exact") return none;
  const links = [resolution.occurrence, ...resolution.uses.links];
  const matches = observation.matches(resolution.occurrence);
  return links.length <= APPLICATION_PROJECTION_REBASE_MAX_ADDRESSES_V1 &&
    links.every(
      ({ basis }) =>
        basis.kind === "project" && currentProjectObservationBasisV1(basis, known.release),
    ) &&
    matches.length === 1 &&
    matches[0]!.roots.length === 1 &&
    matches[0]!.roots[0] === node
    ? {
        node,
        proof: {
          resolution,
          addresses: links.map(({ site }) => ({ rosterId: known.rosterId, ref: site })),
        },
      }
    : none;
}

/**
 * Whether `pick`'s node can be selected on `page`. `waiting`: the graph is not at the served
 * release, or the node's output is not at it yet. `replaced`: it left the page with its release.
 */
export function structurePagePickPhaseV1<N>(
  pick: StructurePagePickV1<N>,
  page: ProjectionStructurePageV1<N>,
  /** The page's observation while the node is on the page, else undefined. */
  observation: ProjectionStructureObservationV1<N> | undefined,
): "here" | "waiting" | "replaced" | "gone" {
  const runs = (resolution: Exact, release: ObservationProjectReleaseV1 | undefined): boolean =>
    [resolution.occurrence, ...resolution.uses.links].every(
      ({ basis }) => basis.kind !== "project" || currentProjectObservationBasisV1(basis, release),
    );
  if (observation !== undefined) {
    const resolution = observation.resolve(pick.node);
    return resolution.kind !== "exact" ||
      resolution.occurrence.basis.kind !== "project" ||
      (page.kind === "source-only"
        ? page.reason !== "basis-differs"
        : runs(resolution, page.release))
      ? "here"
      : "waiting";
  }
  if (pick.proof === null) return "gone";
  if (page.kind === "source-only") return page.reason === "basis-differs" ? "waiting" : "gone";
  if (!runs(pick.proof.resolution, page.release)) return "replaced";
  // Of the served release: the page still runs it and removed the node itself, or is ahead of it.
  return page.current.length > 0 ? "gone" : "waiting";
}

/** The node at the pick's rebased addresses: `none` rendered yet, or not proven to be the one picked. */
export function structurePagePickFoundV1<N>(
  proof: NonNullable<StructurePagePickV1<N>["proof"]>,
  addresses: readonly AuthoredSiteAddress[],
  page: Extract<ProjectionStructurePageV1<N>, { kind: "page" }>,
): { readonly node: N } | "none" | "unproven" {
  const { occurrence, uses } = proof.resolution;
  const [site, ...links] = addresses as [AuthoredSiteAddress, ...AuthoredSiteAddress[]];
  const matches = page.current.flatMap((basis) => [
    ...page.observation.matches({ kind: occurrence.kind, basis, site: site.ref }),
  ]);
  if (matches.length === 0) return "none";
  const node = matches[0]!.roots[0];
  if (matches.length > 1 || matches[0]!.roots.length !== 1 || node === undefined) return "unproven";
  const now = page.observation.resolve(node);
  return now.kind === "exact" &&
    authoredSiteRefKey(now.occurrence.site) === authoredSiteRefKey(site.ref) &&
    now.uses.end === uses.end &&
    now.uses.links.length === links.length &&
    now.uses.links.every(
      (link, at) => authoredSiteRefKey(link.site) === authoredSiteRefKey(links[at]!.ref),
    )
    ? { node }
    : "unproven";
}

interface Wait {
  readonly pick: StructurePagePickV1<Node>;
  /** The selection and reveal when it began: another one ends it. */
  readonly serial: number | null;
  readonly reveal: object | null;
}

export interface StructurePageArrival {
  /** Wait for `element`; replaces another wait. */
  begin(element: Element): void;
  /** Wait for the last element again: a release arrived while it was being selected. */
  again(): void;
  cancel(): void;
}

/**
 * Call under the tab's reactive owner. `arrived` gets the element to select, once per wait, and
 * `typed` when the person typed somewhere during it.
 */
export function useStructurePageArrival(input: {
  readonly store: ProjectionStore;
  readonly page: ProjectionPageEnvironment;
  readonly actions: ProjectionStructureActions;
  readonly inspector: StructureInspectorSession;
  readonly arrived: (element: Element, typed?: true) => void;
  readonly notice: (text: string | null) => void;
}): StructurePageArrival {
  const { store, page, actions, inspector } = input;
  const [wait, setWait] = createSignal<Wait | null>(null, { ownedWrite: true });
  const [expired, setExpired] = createSignal(false, { ownedWrite: true });
  const [batch, setBatch] = createSignal(0, { ownedWrite: true });
  const [rebased, setRebased] = createSignal<{
    readonly request: ApplicationProjectionRebaseRequestV1;
    readonly pick: object;
    readonly key: string | null;
    /** Undefined while the reply is out; null when the element does not follow. */
    readonly chain: readonly AuthoredSiteAddress[] | null | undefined;
  } | null>(null, { ownedWrite: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: StructurePagePickV1<Node> | undefined;
  let typed = false;

  const known: Accessor<KnownRosterV1 | null> = createMemo(
    (before: KnownRosterV1 | null = null) => {
      const facts = inspector.facts();
      if (facts.phase !== "ready") return before;
      const release = projectionReleaseOfBasisV1(facts.reply.basis, page.served());
      return release === undefined
        ? before
        : { release, rosterId: facts.reply.element.address.rosterId };
    },
  );
  /** The basis the last saved write left; the graph is read again after it. */
  const left = createMemo(() => {
    const saved = inspector.savedWrite();
    return saved === null ? null : projectionBasisKey(saved.basis);
  });

  const stopTimer = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  onCleanup(stopTimer);
  const start = (pick: StructurePagePickV1<Node>): void => {
    stopTimer();
    typed = false;
    setExpired(false);
    const state = untrack(actions.selection);
    setWait({ pick, serial: projectionSelectionSerialV1(state), reveal: state.reveal });
  };

  createEffect(
    () => wait() !== null,
    (waiting) => {
      if (!waiting) return;
      const input = (): void => {
        typed = true;
      };
      window.addEventListener("input", input, true);
      const stop = installedPageObservation()?.subscribe(() => {
        setBatch((value) => value + 1);
      });
      return () => {
        window.removeEventListener("input", input, true);
        stop?.();
      };
    },
  );

  const step = () => {
    const current = wait();
    const view = store.view();
    if (current === null || view === null || !page.visible()) return null;
    const { pick } = current;
    if (actions.selecting()) return { kind: "end", text: null } as const;
    const state = actions.selection();
    const serial = projectionSelectionSerialV1(state);
    if (
      (state.reveal !== null && state.reveal !== current.reveal) ||
      (serial !== null && serial !== current.serial)
    )
      return {
        kind: "end",
        text: "Editing stopped: another element was selected.",
      } as const;
    // Read again on every batch: what the page renders is no signal.
    batch();
    const late = expired();
    const connected = pick.node.isConnected;
    const observation = installedPageObservation();
    const waits = (): { kind: "go" } | { kind: "end"; text: string } | { kind: "wait" } =>
      inspector.locked()
        ? { kind: "end", text: STRUCTURE_INSPECTOR_BLOCK_TEXT.locked }
        : !late
          ? { kind: "wait" }
          : connected
            ? { kind: "go" }
            : { kind: "end", text: STRUCTURE_PICK_AGAIN_TEXT };
    const served = page.served();
    if (structureGestureBusyV1(inspector.gesture())) return waits();
    if (observation === undefined) return { kind: "go" } as const;
    if (left() !== null && view.key === left()) return waits();
    const now = projectionStructurePageV1<Node>({
      graph: view.reply.graph,
      served,
      observation,
      contains: (outer, inner) => outer !== inner && outer.contains(inner),
    });
    const phase = structurePagePickPhaseV1(pick, now, connected ? observation : undefined);
    if (phase === "here") return { kind: "go" } as const;
    if (phase === "gone") return { kind: "end", text: STRUCTURE_PICK_AGAIN_TEXT } as const;
    if (phase === "waiting" || now.kind !== "page" || pick.proof === null) return waits();
    const sent = rebased();
    if (sent === null || sent.pick !== pick || sent.key !== view.key)
      return late || inspector.locked()
        ? waits()
        : ({ kind: "rebase", pick, key: view.key, to: view.reply.graph.basis } as const);
    if (sent.chain === undefined) return waits();
    const found =
      sent.chain === null ? "unproven" : structurePagePickFoundV1(pick.proof, sent.chain, now);
    if (found === "none") return waits();
    return found === "unproven"
      ? ({ kind: "end", text: STRUCTURE_PICK_AGAIN_TEXT } as const)
      : ({ kind: "go", element: found.node as Element } as const);
  };
  createEffect(step, (next) => {
    const current = untrack(wait);
    if (next === null || current === null) return;
    if (next.kind === "wait" || next.kind === "rebase") {
      timer ??= setTimeout(() => {
        setExpired(true);
      }, DEADLINE_MS);
      input.notice(WAITING);
      if (next.kind === "rebase") rebase(next);
      return;
    }
    stopTimer();
    setWait(null);
    input.notice(next.kind === "end" ? next.text : null);
    if (next.kind !== "go") return;
    const element = ("element" in next ? next.element : current.pick.node) as Element;
    if (typed) input.arrived(element, true);
    else input.arrived(element);
  });

  const rebase = (next: Extract<ReturnType<typeof step>, { readonly kind: "rebase" }>): void => {
    const request = { to: next.to, addresses: next.pick.proof!.addresses };
    setRebased({ request, pick: next.pick, key: next.key, chain: undefined });
    void store.channel.rebase(request).then((reply) => {
      const decision = decideSelectionRebaseV1({
        current: request.to,
        chain: request.addresses,
        sent: request,
        reply,
      });
      setRebased((sent) =>
        sent?.request === request
          ? { ...sent, chain: decision.kind === "rebased" ? decision.chain : null }
          : sent,
      );
    });
  };

  return {
    begin(element) {
      last = structurePagePickV1<Node>(element, installedPageObservation(), untrack(known));
      start(last);
    },
    again() {
      if (last !== undefined) start(last);
    },
    cancel() {
      stopTimer();
      if (untrack(wait) === null) return;
      setWait(null);
      input.notice(null);
    },
  };
}
