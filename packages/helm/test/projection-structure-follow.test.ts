import { describe, expect, it } from "vitest";
import { authoredSiteRefKey, type AuthoredSiteAddress } from "@karst/atlas";
import type {
  ApplicationProjectionRebaseReplyV1,
  ApplicationSiteRebaseV1,
} from "../src/projection-protocol";
import type { ApplicationReply } from "../src/panel/application-channel";
import {
  buildProjectionStructureV1,
  projectionStructureRowKeyV1,
} from "../src/panel/projection-structure";
import {
  advanceProjectionRevealV1,
  beginProjectionRevealV1,
  projectionRebaseToSendV1,
  projectionSelectionClearedTextV1,
  projectionSelectionMoveEventV1,
  projectionSelectionSerialV1,
  projectionStructureBasesV1,
  refreshProjectionStructureSelectionV1,
  selectProjectionStructureRowV1,
  settleProjectionMovedSelectionV1,
  settleProjectionSelectionRebaseV1,
  type ProjectionSelectionMoveEventV1,
  type ProjectionStructureContextV1,
  type ProjectionStructureSelectionStateV1,
} from "../src/panel/projection-structure-selection";
import {
  CARD_DECL,
  contains,
  fakePage,
  handle,
  INDEX,
  keyOf,
  mounted,
  occurrence,
  PAGE_DECL,
  readOf,
  ref,
  SERVED,
  type FakePage,
} from "./projection-structure-fixture";
import { basisOf, selectorOf } from "./projection-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const STRUCTURE = buildProjectionStructureV1({
  index: INDEX,
  roots: [PAGE_NODE],
  read: readOf(),
  expanded: new Set([projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s6"))]),
});
// The Card's button under the For's Card use (s6): the selection's chain is [button, use].
const BUTTON_ROW = STRUCTURE.rows.get(
  projectionStructureRowKeyV1(
    PAGE_NODE,
    [{ siteKey: keyOf(PAGE_DECL, "s6") }],
    keyOf(CARD_DECL, "s2"),
  ),
)!;
const ROSTER = BUTTON_ROW.site.address.rosterId;
const NEXT_ROSTER = `b3:${"f".repeat(64)}` as AuthoredSiteAddress["rosterId"];
const address = (
  rosterId: AuthoredSiteAddress["rosterId"],
  owner: typeof PAGE_DECL,
  siteId: string,
): AuthoredSiteAddress => ({ rosterId, ref: ref(owner, siteId) });

const graphAt = (seq: number) => ({ ...INDEX, graph: { ...INDEX.graph, basis: basisOf(seq) } });
/** The graph at revision `seq`, served once promoted (the same release otherwise). */
const context = (page: FakePage | undefined, seq = 1): ProjectionStructureContextV1<string> => ({
  index: graphAt(seq),
  read: readOf(),
  roots: [PAGE_NODE],
  served: { ...SERVED, selector: selectorOf(seq) as typeof SERVED.selector },
  observation: page,
  contains,
});
const served = (
  sites: readonly ApplicationSiteRebaseV1[],
  seq = 2,
): ApplicationReply<ApplicationProjectionRebaseReplyV1> => ({
  kind: "served",
  value: { revision: 1, outcome: "rebased", basis: basisOf(seq), sites },
});
const preserve = (
  from: AuthoredSiteAddress,
  next: AuthoredSiteAddress,
): ApplicationSiteRebaseV1 => ({ address: from, outcome: "preserve", next });

/** A selection of the For's Card button made at graph 1, then the graph moved to 2 (a save). */
function moved() {
  const selected = selectProjectionStructureRowV1<string>(
    BUTTON_ROW,
    projectionStructureBasesV1(context(undefined)),
  );
  const following = refreshProjectionStructureSelectionV1(selected, context(undefined, 2));
  return { selected, following, request: following.rebase!.request };
}

describe("selection across saves", () => {
  it("a graph move sends the whole chain to the rebase route, and selects nothing until it answers", () => {
    const { selected, following, request } = moved();
    expect(following.selection).toBeNull();
    expect(request).toEqual({
      to: basisOf(2),
      addresses: [address(ROSTER, CARD_DECL, "s2"), address(ROSTER, PAGE_DECL, "s6")],
    });
    // Another batch at the same basis sends nothing new.
    expect(refreshProjectionStructureSelectionV1(following, context(undefined, 2))).toBe(following);
    expect(following.rebase?.selection).toBe(selected.selection);
  });

  it("follows the rebase: the row moves with its site and its use, keeps its serial, and expands the moved use", () => {
    const { selected, following, request } = moved();
    // An insert before both renumbered them.
    const step = settleProjectionSelectionRebaseV1(
      following,
      context(undefined, 2),
      request,
      served([
        preserve(request.addresses[0]!, address(NEXT_ROSTER, CARD_DECL, "s3")),
        preserve(request.addresses[1]!, address(NEXT_ROSTER, PAGE_DECL, "s7")),
      ]),
    );
    const selection = step.state.selection!;
    const useKey = authoredSiteRefKey(ref(PAGE_DECL, "s7"));
    expect(selection.row.key).toBe(
      projectionStructureRowKeyV1(
        PAGE_NODE,
        [{ siteKey: useKey }],
        authoredSiteRefKey(ref(CARD_DECL, "s3")),
      ),
    );
    expect(selection.row.site).toEqual({
      address: address(NEXT_ROSTER, CARD_DECL, "s3"),
      head: BUTTON_ROW.site.head,
      direct: BUTTON_ROW.site.direct,
      // The line it was read with; Open source takes the shown row's (projection-structure.test.ts).
      line: BUTTON_ROW.site.line,
    });
    expect(selection.row.chain).toEqual([
      { ...BUTTON_ROW.chain[0], site: ref(PAGE_DECL, "s7"), siteKey: useKey },
    ]);
    expect(selection.serial).toBe(selected.selection!.serial);
    expect(selection.bases.graph).toBe(projectionStructureBasesV1(context(undefined, 2)).graph);
    expect(step.expand).toEqual([projectionStructureRowKeyV1(PAGE_NODE, [], useKey)]);
    expect(step.state.rebase).toBeNull();
    expect(step.state.cleared).toBeNull();
  });

  it("clears the whole selection with the reason when one chain row is not preserve", () => {
    const { following, request } = moved();
    const removed: ApplicationSiteRebaseV1 = { address: request.addresses[1]!, outcome: "remove" };
    const step = settleProjectionSelectionRebaseV1(
      following,
      context(undefined, 2),
      request,
      served([preserve(request.addresses[0]!, address(NEXT_ROSTER, CARD_DECL, "s2")), removed]),
    );
    expect(step.state).toMatchObject({
      selection: null,
      rebase: null,
      cleared: { kind: "clear", reason: "remove", site: removed },
    });
    expect(projectionSelectionClearedTextV1(step.state.cleared!)).toContain(
      "removed the selected element, or a use on its way",
    );
    for (const outcome of ["break", "ambiguous", "missing"] as const) {
      const site = { address: request.addresses[0]!, outcome };
      expect(
        settleProjectionSelectionRebaseV1(
          following,
          context(undefined, 2),
          request,
          served([site, preserve(request.addresses[1]!, request.addresses[1]!)]),
        ).state.cleared,
      ).toMatchObject({ reason: outcome });
    }
    expect(
      settleProjectionSelectionRebaseV1(following, context(undefined, 2), request, {
        kind: "unknown",
        message: "fetch failed",
      }).state.cleared,
    ).toMatchObject({ reason: "unknown", message: "fetch failed" });
  });

  it("drops a reply after the person selected another row, or after the graph moved again", () => {
    const { following, request } = moved();
    const reply = served([
      preserve(request.addresses[0]!, address(NEXT_ROSTER, CARD_DECL, "s2")),
      preserve(request.addresses[1]!, address(NEXT_ROSTER, PAGE_DECL, "s6")),
    ]);
    const other = selectProjectionStructureRowV1<string>(
      STRUCTURE.rows.get(projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s2")))!,
      projectionStructureBasesV1(context(undefined, 2)),
    );
    expect(
      settleProjectionSelectionRebaseV1(other, context(undefined, 2), request, reply).state,
    ).toBe(other);
    // An agent saved again while the reply was out: the original chain goes to the newest basis instead.
    const again = refreshProjectionStructureSelectionV1(following, context(undefined, 3));
    expect(again.rebase?.request).toEqual({ to: basisOf(3), addresses: request.addresses });
    expect(
      settleProjectionSelectionRebaseV1(again, context(undefined, 3), request, reply).state,
    ).toBe(again);
  });

  it("sends each rebase request once: a batch at the same basis sends nothing, a further move sends the new request", () => {
    const { following, request } = moved();
    expect(projectionRebaseToSendV1(following, null)).toBe(request);
    expect(
      projectionRebaseToSendV1(
        refreshProjectionStructureSelectionV1(following, context(undefined, 2)),
        request,
      ),
    ).toBeNull();
    const again = refreshProjectionStructureSelectionV1(following, context(undefined, 3));
    expect(projectionRebaseToSendV1(again, request)).toBe(again.rebase!.request);
    // Nothing to send without a rebase waiting.
    expect(
      projectionRebaseToSendV1(
        settleProjectionSelectionRebaseV1(
          following,
          context(undefined, 2),
          request,
          served([
            preserve(request.addresses[0]!, request.addresses[0]!),
            preserve(request.addresses[1]!, request.addresses[1]!),
          ]),
        ).state,
        request,
      ),
    ).toBeNull();
  });

  it("keeps the clicked rendering through the save while the page still has it, by the Stage 1 rule", () => {
    const page = handle();
    const item = handle();
    const fake = fakePage({
      instancesList: [
        mounted(page, null, PAGE_DECL, []),
        mounted(item, page, CARD_DECL, [occurrence("component-use", ref(PAGE_DECL, "s6"))]),
      ],
      renderings: [
        {
          kind: "intrinsic",
          site: ref(CARD_DECL, "s2"),
          instance: item,
          roots: ["main/c1/button"],
        },
      ],
    });
    fake.resolutions.set("main/c1/button", {
      kind: "exact",
      occurrence: occurrence("intrinsic", ref(CARD_DECL, "s2")),
      instance: item,
      uses: { links: [occurrence("component-use", ref(PAGE_DECL, "s6"))], end: null },
    });
    const at1 = context(fake);
    const revealed: ProjectionStructureSelectionStateV1<string> = advanceProjectionRevealV1(
      beginProjectionRevealV1({
        node: "main/c1/button",
        resolution: fake.resolve("main/c1/button"),
        bases: projectionStructureBasesV1(at1),
      }),
      at1,
    ).state;
    expect(revealed.selection?.rendered).toEqual(["main/c1/button"]);
    const following = refreshProjectionStructureSelectionV1(revealed, context(fake, 2));
    const request = following.rebase!.request;
    const followed = settleProjectionSelectionRebaseV1(
      following,
      context(fake, 2),
      request,
      served([
        preserve(request.addresses[0]!, address(NEXT_ROSTER, CARD_DECL, "s2")),
        preserve(request.addresses[1]!, address(NEXT_ROSTER, PAGE_DECL, "s6")),
      ]),
    ).state;
    expect(followed.selection?.rendered).toEqual(["main/c1/button"]);
    // The page still renders that button at the row's site: the rendered part stays.
    expect(
      refreshProjectionStructureSelectionV1(followed, context(fake, 2)).selection?.rendered,
    ).toEqual(["main/c1/button"]);
    // It went: the row stays selected without a distinguished rendering.
    fake.renderings = [];
    const dropped = refreshProjectionStructureSelectionV1(followed, context(fake, 2));
    expect(dropped.selection?.rendered).toBeNull();
    expect(dropped.selection?.row).toBe(followed.selection?.row);
  });
});

// ---------------------------------------------------------------------------------------------
// After a saved move (D19)

/** The tree with both Card uses expanded: the sidebar Card's (s7) rows have the chain [s7]. */
const EXPANDED = buildProjectionStructureV1({
  index: INDEX,
  roots: [PAGE_NODE],
  read: readOf(),
  expanded: new Set(
    ["s6", "s7"].map((id) => projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, id))),
  ),
});
const H1_ROW = EXPANDED.rows.get(
  projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s2")),
)!;
const LI_ROW = EXPANDED.rows.get(
  projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s3")),
)!;
/** The sidebar Card's `div`, shown under its use s7. */
const SIDEBAR_DIV = EXPANDED.rows.get(
  projectionStructureRowKeyV1(
    PAGE_NODE,
    [{ siteKey: keyOf(PAGE_DECL, "s7") }],
    keyOf(CARD_DECL, "s1"),
  ),
)!;
/**
 * The `h1` moved into the sidebar Card's `div`, first: it is now Card's `s2`, and Page's sites
 * after it moved down one, so the sidebar Card's use is `s6` and `s7` names the next use.
 */
const MOVED_H1 = address(NEXT_ROSTER, CARD_DECL, "s2");
const SIDEBAR_USE = address(ROSTER, PAGE_DECL, "s7");
const savedInto = (
  serial: number,
  to = 2,
): Extract<ProjectionSelectionMoveEventV1, { kind: "saved" }> => ({
  kind: "saved",
  serial,
  from: projectionStructureBasesV1(context(undefined)).graph,
  to: basisOf(to),
  address: MOVED_H1,
  source: H1_ROW,
  place: SIDEBAR_DIV,
});
const step = (
  state: ProjectionStructureSelectionStateV1<string>,
  event: ProjectionSelectionMoveEventV1,
  seq: number,
) => projectionSelectionMoveEventV1(state, event, context(undefined, seq));

/** The h1 selected at graph 1, with its move out. */
function heldH1() {
  const selected = selectProjectionStructureRowV1<string>(
    H1_ROW,
    projectionStructureBasesV1(context(undefined)),
  );
  const serial = selected.selection!.serial;
  return { selected, serial, held: step(selected, { kind: "held", serial }, 1).state };
}

describe("selection after a saved move", () => {
  it("selects the reported address with the place row's rebased chain, the same instance's row and not its renumbered neighbour", () => {
    const { held, serial } = heldH1();
    // The graph read reached the saved basis first: the automatic rebase waits for the move.
    const at2 = refreshProjectionStructureSelectionV1(held, context(undefined, 2));
    expect(at2.selection).toBeNull();
    expect(at2.rebase).toBeNull();
    expect(projectionRebaseToSendV1(at2, null)).toBeNull();
    expect(projectionSelectionSerialV1(at2)).toBe(serial);

    const following = step(at2, savedInto(serial), 2).state;
    const request = projectionRebaseToSendV1(following, null)!;
    // One request: the chain's use sites to the saved basis, the moved site given by the reply.
    expect(request).toEqual({ to: basisOf(2), addresses: [SIDEBAR_USE] });
    const settled = settleProjectionMovedSelectionV1(
      following,
      context(undefined, 2),
      request,
      served([preserve(SIDEBAR_USE, address(NEXT_ROSTER, PAGE_DECL, "s6"))]),
    );
    const selection = settled.state.selection!;
    const useKey = keyOf(PAGE_DECL, "s6");
    expect(selection.row.key).toBe(
      projectionStructureRowKeyV1(PAGE_NODE, [{ siteKey: useKey }], keyOf(CARD_DECL, "s2")),
    );
    expect(selection.row.chain).toEqual([
      { ...SIDEBAR_DIV.chain[0], site: ref(PAGE_DECL, "s6"), siteKey: useKey },
    ]);
    expect(selection.row.site).toEqual({
      address: MOVED_H1,
      head: H1_ROW.site.head,
      direct: H1_ROW.site.direct,
      line: H1_ROW.site.line,
    });
    expect(selection.serial).toBe(serial);
    expect(selection.bases.graph).toBe(projectionStructureBasesV1(context(undefined, 2)).graph);
    expect(settled.expand).toEqual([projectionStructureRowKeyV1(PAGE_NODE, [], useKey)]);
    expect(settled.state.moved).toBeNull();
    expect(settled.state.rebase).toBeNull();
  });

  it("wins over an automatic rebase already out for the selection", () => {
    const { selected, serial } = heldH1();
    // No hold: the graph moved and the automatic rebase went out before the reply.
    const automatic = refreshProjectionStructureSelectionV1(selected, context(undefined, 2));
    const auto = automatic.rebase!.request;
    const following = step(automatic, savedInto(serial), 2).state;
    expect(following.rebase).toBeNull();
    expect(projectionRebaseToSendV1(following, auto)).toEqual({
      to: basisOf(2),
      addresses: [SIDEBAR_USE],
    });
    // The automatic rebase's reply, which would clear the selection (the h1 left Page), is dropped.
    expect(
      settleProjectionSelectionRebaseV1(following, context(undefined, 2), auto, {
        kind: "served",
        value: {
          revision: 1,
          outcome: "rebased",
          basis: basisOf(2),
          sites: [{ address: auto.addresses[0]!, outcome: "remove" }],
        },
      }).state,
    ).toBe(following);
  });

  it("a move within one parent with an empty chain selects the reported address with no rebase", () => {
    const { held, serial } = heldH1();
    const moved = address(NEXT_ROSTER, PAGE_DECL, "s3");
    const event: ProjectionSelectionMoveEventV1 = {
      ...savedInto(serial),
      address: moved,
      place: H1_ROW,
    };
    const waiting = step(held, event, 1).state;
    expect(projectionRebaseToSendV1(waiting, null)).toBeNull();
    // The graph is still at the move's basis: nothing is selected until it reads the saved one.
    expect(waiting.selection).toBeNull();
    const at2 = refreshProjectionStructureSelectionV1(waiting, context(undefined, 2));
    expect(at2.selection?.row.key).toBe(
      projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, "s3")),
    );
    expect(at2.selection?.serial).toBe(serial);
    expect(at2.moved).toBeNull();
  });

  it("clears the selection with the reason when a chain use does not preserve", () => {
    const { held, serial } = heldH1();
    const following = step(held, savedInto(serial), 2).state;
    const request = projectionRebaseToSendV1(following, null)!;
    const removed = { address: SIDEBAR_USE, outcome: "remove" } as const;
    const cleared = settleProjectionMovedSelectionV1(
      following,
      context(undefined, 2),
      request,
      served([removed]),
    ).state;
    expect(cleared).toMatchObject({
      selection: null,
      moved: null,
      cleared: { kind: "clear", reason: "remove", site: removed },
    });
    expect(projectionSelectionClearedTextV1(cleared.cleared!)).toContain("removed");
  });

  it("applies the moved selection when the graph reaches the saved basis, not before", () => {
    const { held, serial } = heldH1();
    // The reply arrives before the graph read.
    const following = step(held, savedInto(serial), 1).state;
    const request = projectionRebaseToSendV1(following, null)!;
    const settled = settleProjectionMovedSelectionV1(
      following,
      context(undefined, 1),
      request,
      served([preserve(SIDEBAR_USE, address(NEXT_ROSTER, PAGE_DECL, "s6"))]),
    ).state;
    expect(settled.selection).toBeNull();
    expect(projectionSelectionSerialV1(settled)).toBe(serial);
    expect(refreshProjectionStructureSelectionV1(settled, context(undefined, 1))).toBe(settled);
    const at2 = refreshProjectionStructureSelectionV1(settled, context(undefined, 2));
    expect(at2.selection?.row.site.address).toEqual(MOVED_H1);
    expect(at2.rebase).toBeNull();
  });

  it("a later revision before the reply rebases the moved selection from the saved basis", () => {
    const { held, serial } = heldH1();
    // An agent saved again: the graph reads revision 3 before the move's reply (saved at 2).
    const at3 = refreshProjectionStructureSelectionV1(held, context(undefined, 3));
    const following = step(at3, savedInto(serial, 2), 3).state;
    const request = projectionRebaseToSendV1(following, null)!;
    expect(request.to).toEqual(basisOf(2));
    const settled = settleProjectionMovedSelectionV1(
      following,
      context(undefined, 3),
      request,
      served([preserve(SIDEBAR_USE, address(NEXT_ROSTER, PAGE_DECL, "s6"))]),
    ).state;
    // Followed from revision 2 to 3 as any selection: the moved site and its rebased chain.
    expect(settled.selection).toBeNull();
    expect(settled.rebase?.selection.serial).toBe(serial);
    expect(settled.rebase?.request).toEqual({
      to: basisOf(3),
      addresses: [MOVED_H1, address(NEXT_ROSTER, PAGE_DECL, "s6")],
    });
  });

  it("without moved the automatic rebase stands", () => {
    const { held, serial } = heldH1();
    const at2 = refreshProjectionStructureSelectionV1(held, context(undefined, 2));
    const released = step(at2, { kind: "settled", serial }, 2).state;
    expect(released.moved).toBeNull();
    expect(released.rebase?.request).toEqual({
      to: basisOf(2),
      addresses: [H1_ROW.site.address],
    });
    expect(released.rebase?.selection.serial).toBe(serial);
  });

  it("a refused move keeps the selection", () => {
    const { selected, held, serial } = heldH1();
    const released = step(held, { kind: "settled", serial }, 1).state;
    expect(released.selection).toEqual(selected.selection);
    expect(released.moved).toBeNull();
    expect(released.rebase).toBeNull();
  });

  it("applies move events while the view is hidden; the next refresh settles and follows", () => {
    const { selected, held, serial } = heldH1();
    // Hidden: no context. A refused move releases the hold.
    expect(projectionSelectionMoveEventV1(held, { kind: "settled", serial }, null).state).toEqual({
      ...held,
      moved: null,
    });
    // A saved one is kept, its chain sent; the reply and the graph read settle it once shown.
    const following = projectionSelectionMoveEventV1(held, savedInto(serial), null).state;
    expect(following.moved).toMatchObject({ phase: "following", settled: null });
    const request = projectionRebaseToSendV1(following, null)!;
    expect(request).toEqual({ to: basisOf(2), addresses: [SIDEBAR_USE] });
    const settled = settleProjectionMovedSelectionV1(
      following,
      context(undefined, 2),
      request,
      served([preserve(SIDEBAR_USE, address(NEXT_ROSTER, PAGE_DECL, "s6"))]),
    ).state;
    expect(settled.selection?.row.site.address).toEqual(MOVED_H1);
    expect(settled.selection?.serial).toBe(selected.selection!.serial);
    // An empty chain settles without a context, and applies at the next refresh.
    const empty = projectionSelectionMoveEventV1(
      held,
      { ...savedInto(serial), place: H1_ROW, address: address(NEXT_ROSTER, PAGE_DECL, "s3") },
      null,
    ).state;
    expect(empty.selection).toBeNull();
    const shown = refreshProjectionStructureSelectionV1(empty, context(undefined, 2));
    expect(shown.selection?.row.site.address).toEqual(address(NEXT_ROSTER, PAGE_DECL, "s3"));
    expect(shown.selection?.bases).toEqual(projectionStructureBasesV1(context(undefined, 2)));
  });

  it("a reply after the person selected elsewhere changes nothing", () => {
    const { held, serial } = heldH1();
    const other = selectProjectionStructureRowV1<string>(
      LI_ROW,
      projectionStructureBasesV1(context(undefined)),
    );
    expect(step(other, savedInto(serial), 2).state).toBe(other);
    expect(step(other, { kind: "settled", serial }, 2).state).toBe(other);
    // A rebase reply for the move answered after the person left is dropped too.
    const following = step(held, savedInto(serial), 2).state;
    const request = projectionRebaseToSendV1(following, null)!;
    expect(
      settleProjectionMovedSelectionV1(
        other,
        context(undefined, 2),
        request,
        served([preserve(SIDEBAR_USE, SIDEBAR_USE)]),
      ).state,
    ).toBe(other);
  });
});
