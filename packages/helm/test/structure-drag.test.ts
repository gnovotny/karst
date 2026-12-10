import { describe, expect, it } from "vitest";
import { formatAuthoredSiteHandle, type ObservationResolutionV1 } from "@karst/atlas";
import type {
  ApplicationElementSiteV1,
  ApplicationGraphV1,
  ApplicationNodeDetailV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  ApplicationElementFactsV1,
  ApplicationProjectionCheckReplyV1,
  ApplicationProjectionCheckRequestV1,
} from "../src/projection-protocol";
import type { ApplicationReply } from "../src/panel/application-channel";
import { indexProjectionGraph } from "../src/panel/projection-model";
import {
  buildProjectionStructureV1,
  type ProjectionStructureRowV1,
} from "../src/panel/projection-structure";
import type { ProjectionRowJoinV1 } from "../src/panel/projection-structure-page";
import {
  startStructureDragV1,
  structureDragContextOfV1,
  structureDragNoticeShownV1,
  structureDragNoticeV1,
  structureDragNoticeSettledV1,
  structureDragStartRefusedTextV1,
  structureDragPastThresholdV1,
  structureDragPressedRootV1,
  structureDragSendableV1,
  structureDragHitV1,
  structureDragRowOfV1,
  structureDropPositionV1,
  type StructureDragCandidateV1,
  type StructureDragContextV1,
  type StructureDragV1,
} from "../src/panel/structure-drag";
import {
  planStructureMoveV1,
  structureMoveRefusalTextV1,
  type StructureMoveIntentV1,
} from "../src/panel/structure-move-plan";
import {
  startStructurePressV1,
  type StructurePressTargetV1,
} from "../src/panel/structure-drag-press";
import { basisOf } from "./projection-fixture";
import { declaration, el, keyOf, PAGE, ref, tag } from "./projection-structure-fixture";

/** App: <main> s1 › <header> s2, <div> s3 › <p> s4, <footer> s5, <ul> s6 › <li> s7. */
const APP = declaration("src/app.tsx", "App");
const ROWS: readonly ApplicationRowV1[] = [{ id: "decl:app#App", kind: "screen", name: "App" }];
const GRAPH: ApplicationGraphV1 = {
  basis: basisOf(1),
  rows: ROWS,
  edges: [],
  modules: { app: "src/app.tsx" },
};
/** The fixture's sites under a roster id that element handles accept; a revision has another. */
const ROSTER = `b3:${"a".repeat(32)}` as const;
const RENUMBERED = `b3:${"b".repeat(32)}` as const;
function treeAt(roster: `b3:${string}`) {
  const site = (...args: Parameters<typeof el>): ApplicationElementSiteV1 => {
    const made = el(...args);
    return {
      ...made,
      address: { ...made.address, rosterId: roster },
      ...(made.parent === undefined ? {} : { parent: { ...made.parent, rosterId: roster } }),
    };
  };
  const detail: ApplicationNodeDetailV1 = {
    outcome: "read",
    node: ROWS[0]!,
    edges: [],
    elements: [
      site(APP, "s1", tag("main")),
      site(APP, "s2", tag("header"), "s1"),
      site(APP, "s3", tag("div"), "s1"),
      site(APP, "s4", tag("p"), "s3"),
      site(APP, "s5", tag("footer"), "s1"),
      site(APP, "s6", tag("ul"), "s1"),
      site(APP, "s7", tag("li"), "s6"),
    ],
    sites: [],
  };
  return buildProjectionStructureV1({
    index: indexProjectionGraph(GRAPH),
    roots: ["decl:app#App"],
    read: () => ({ phase: "ready", detail, more: "idle" }),
    expanded: new Set(),
  });
}
const STRUCTURE = treeAt(ROSTER);
const LATER = treeAt(RENUMBERED);
const rowIn = (tree: typeof STRUCTURE, siteId: string): ProjectionStructureRowV1 => {
  const siteKey = keyOf(APP, siteId);
  const found = [...tree.rows.values()].find((row) => row.siteKey === siteKey);
  if (found === undefined) throw new Error(`no row ${siteKey}`);
  return found;
};
const rowOf = (siteId: string) => rowIn(STRUCTURE, siteId);
const HEADER = rowOf("s2");
const DIV = rowOf("s3");
const FOOTER = rowOf("s5");
const UL = rowOf("s6");

const factsOf = (row: ProjectionStructureRowV1): ApplicationElementFactsV1 => ({
  address: row.site.address,
  tag: { kind: "intrinsic", tag: row.site.head.kind === "intrinsic" ? row.site.head.tag : "x" },
  attributes: [],
  spread: false,
  content: { kind: "none" },
  holder:
    row.site.parent !== undefined && row.site.direct
      ? { kind: "element", parent: row.site.parent }
      : { kind: "other" },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
  slots: [],
});

const OWNER = 7;
const READY: StructureDragContextV1 = {
  blocked: null,
  owner: OWNER,
  basis: basisOf(1),
  graph: "g1",
};

/** The session's planner over the tree `at` holds: every row's facts read except `unread`'s. */
function planner(
  unread: Set<string> = new Set(),
  at: { tree: typeof STRUCTURE } = { tree: STRUCTURE },
) {
  return (intent: StructureMoveIntentV1) =>
    planStructureMoveV1({
      // The session plans the selected row of its current tree.
      source: rowIn(at.tree, "s5"),
      intent,
      rows: at.tree.rows,
      facts: (row) =>
        unread.has(row.key) ? { state: "unread" } : { state: "read", facts: factsOf(row) },
      catalogRoots: {},
    });
}

function started(plan = planner(), context = READY): StructureDragV1 {
  const start = startStructureDragV1({ source: FOOTER, selected: FOOTER.key, context, plan });
  if (start.kind !== "started") throw new Error(`not started: ${start.reason}`);
  return start.drag;
}

const at = (
  destination: ProjectionStructureRowV1,
  position: StructureDragCandidateV1["position"],
): StructureDragCandidateV1 => ({ destination, position });
const ok = (request: ApplicationProjectionCheckRequestV1) =>
  ({
    kind: "served",
    value: { revision: 1, outcome: "ok", basis: request.basis },
  }) satisfies ApplicationReply<ApplicationProjectionCheckReplyV1>;
const capture = {
  kind: "refused",
  diagnostics: [{ code: "KST_EDIT_OPERATION_REFUSED", fault: "user", message: "capture" }],
} satisfies ApplicationReply<ApplicationProjectionCheckReplyV1>;
const sent = (step: { readonly check: ApplicationProjectionCheckRequestV1 | null }) => {
  if (step.check === null) throw new Error("expected a check");
  return step.check;
};

describe("position from a point against a box", () => {
  const box = { top: 100, height: 40 };
  it("takes the outer quarters before and after, the middle inside by half", () => {
    expect(
      [100, 109.9, 110, 119.9, 120, 129.9, 130, 140].map((y) => structureDropPositionV1(y, box)),
    ).toEqual(["before", "before", "first", "first", "last", "last", "after", "after"]);
  });
  it("puts a point outside the box, or any point of an empty box, before or after", () => {
    expect(structureDropPositionV1(90, box)).toBe("before");
    expect(structureDropPositionV1(150, box)).toBe("after");
    expect(structureDropPositionV1(99, { top: 100, height: 0 })).toBe("before");
    expect(structureDropPositionV1(100, { top: 100, height: 0 })).toBe("after");
  });
});

describe("hit to row", () => {
  interface Fake {
    readonly name: string;
    readonly helm?: boolean;
  }
  const element = (name: string, helm = false) => ({
    name,
    helm,
    closest: (selectors: string) => (helm && selectors.includes("[data-helm") ? {} : null),
  });
  const exact = (siteId: string): ObservationResolutionV1 => ({
    kind: "exact",
    occurrence: { kind: "intrinsic", basis: PAGE, site: ref(APP, siteId) },
    instance: null,
    uses: { links: [], end: null },
  });
  const OVERLAY = element("overlay", true);
  const FOREIGN = element("foreign");
  const P = element("p");
  const DIV_NODE = element("div");
  const resolutions = new Map<Fake, ObservationResolutionV1>([
    [OVERLAY, exact("s4")],
    [FOREIGN, { kind: "unavailable", reason: "unregistered-node" }],
    [P, exact("s4")],
    [DIV_NODE, exact("s3")],
  ]);
  const resolve = (node: Fake) => resolutions.get(node)!;
  const rows = new Map<Fake, string>([
    [P, rowOf("s4").key],
    [DIV_NODE, DIV.key],
  ]);

  it("skips an unresolved element and keeps the first resolved one", () => {
    expect(
      structureDragHitV1({
        elements: [FOREIGN, P, DIV_NODE],
        resolve,
        rowOf: (node) => rows.get(node),
      }),
    ).toEqual({ kind: "row", row: rowOf("s4").key, element: P });
  });
  it("hits nothing where Helm covers the page, whatever lies under it", () => {
    expect(
      structureDragHitV1({
        elements: [FOREIGN, OVERLAY, P, DIV_NODE],
        resolve,
        rowOf: (node) => rows.get(node),
      }),
    ).toEqual({ kind: "none", reason: "excluded" });
  });
  it("does not try the elements under a resolved one that maps to no row", () => {
    expect(
      structureDragHitV1({
        elements: [P, DIV_NODE],
        resolve,
        rowOf: (node) => (node === P ? undefined : rows.get(node)),
      }),
    ).toEqual({ kind: "none", reason: "no-row" });
  });
  it("passes over an element the caller does not admit, and reports nothing resolved", () => {
    expect(
      structureDragHitV1({
        elements: [P, DIV_NODE],
        resolve,
        admit: (node) => node !== P,
        rowOf: (node) => rows.get(node),
      }),
    ).toEqual({ kind: "row", row: DIV.key, element: DIV_NODE });
    expect(structureDragHitV1({ elements: [FOREIGN], resolve, rowOf: () => DIV.key })).toEqual({
      kind: "none",
      reason: "unresolved",
    });
  });
  it("maps a rendered node to the row of its own site, else the first row it roots", () => {
    const rendered = (roots: readonly string[], unplaced: readonly string[] = []) =>
      ({
        kind: "occurrence",
        count: { kind: "rendered", rendered: 1, unplaced: unplaced.length, otherRevision: false },
        renderings: [{ instance: null, roots }],
        unplaced: unplaced.map((root) => ({ instance: null, roots: [root] })),
      }) satisfies ProjectionRowJoinV1<string>;
    const join = new Map<string, ProjectionRowJoinV1<string>>([
      [HEADER.key, rendered(["n1"])],
      [DIV.key, rendered(["n1"], ["n2"])],
    ]);
    const lookup = structureDragRowOfV1(join, STRUCTURE.rows);
    const resolved = (siteId: string) =>
      exact(siteId) as Extract<ObservationResolutionV1, { kind: "exact" }>;
    expect(lookup("n1", resolved("s3"))).toBe(DIV.key);
    expect(lookup("n1", resolved("s7"))).toBe(HEADER.key);
    expect(lookup("n2", resolved("s3"))).toBeUndefined();
  });
});

describe("start", () => {
  it("starts no drag while a write is out, the agent holds the lock, or the facts are unread", () => {
    for (const blocked of ["pending", "unknown", "confirming", "locked", "facts"] as const)
      expect(
        startStructureDragV1({
          source: FOOTER,
          selected: FOOTER.key,
          context: { ...READY, blocked },
          plan: planner(),
        }),
      ).toEqual({ kind: "refused", reason: blocked });
  });
  it("starts only from the selected row", () => {
    expect(
      startStructureDragV1({ source: FOOTER, selected: DIV.key, context: READY, plan: planner() }),
    ).toEqual({ kind: "refused", reason: "not-selected" });
    expect(
      startStructureDragV1({
        source: FOOTER,
        selected: FOOTER.key,
        context: READY,
        plan: planner(),
      }).kind,
    ).toBe("started");
  });
});

describe("checks", () => {
  it("sends the planned entry at the move's basis, and a release before the reply saves nothing", () => {
    const drag = started();
    const request = sent(drag.hover(at(DIV, "before")));
    expect(request.basis).toEqual(basisOf(1));
    const up = planner()({ kind: "up" });
    expect(request.operation).toEqual(up.kind === "move" ? up.operation : null);
    expect(drag.indicator()).toMatchObject({
      status: "checking",
      tone: "candidate",
      line: "before",
    });
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "checking" });
    // The reply after the drag ended changes nothing.
    expect(drag.reply(request, ok(request))).toEqual({ check: null, stale: false });
    expect(drag.indicator()).toBeNull();
  });

  it("keeps a reply for a candidate the pointer has left off the hovered one", () => {
    const drag = started();
    const first = sent(drag.hover(at(DIV, "before")));
    expect(drag.hover(at(DIV, "last")).check).toBeNull();
    const second = sent(drag.reply(first, ok(first)));
    const into = planner()({ kind: "to", destination: DIV, position: "last" });
    expect(second.operation).toEqual(into.kind === "move" ? into.operation : null);
    expect(drag.indicator()).toMatchObject({ row: DIV.key, position: "last", status: "checking" });
    // Back on the left candidate its verdict stands, with nothing sent again.
    expect(drag.hover(at(DIV, "before")).check).toBeNull();
    expect(drag.indicator()).toMatchObject({ row: DIV.key, position: "before", status: "ok" });
    expect(drag.hover(at(DIV, "last")).check).toBeNull();
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "checking" });
  });

  it("ignores a reply for another basis, and a reply to a request it did not send", () => {
    const drag = started();
    const first = sent(drag.hover(at(DIV, "before")));
    expect(drag.reply({ ...first }, ok(first))).toEqual({ check: null, stale: false });
    expect(drag.indicator()).toMatchObject({ status: "checking" });
    // An `ok` naming another basis than the request's is no verdict on it.
    const other = {
      kind: "served",
      value: { revision: 1, outcome: "ok", basis: basisOf(9) },
    } as const;
    drag.reply(first, other);
    expect(drag.indicator()).toMatchObject({ status: "failed", tone: "candidate" });
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "failed" });

    const again = started();
    const stale = sent(again.hover(at(DIV, "before")));
    // The basis moves while the check is out: the candidate waits for it, at the new basis.
    expect(again.context({ ...READY, basis: basisOf(2) }).check).toBeNull();
    const fresh = sent(again.reply(stale, ok(stale)));
    expect(fresh.basis).toEqual(basisOf(2));
    expect(again.indicator()).toMatchObject({ status: "checking" });
    again.reply(fresh, ok(fresh));
    expect(again.indicator()).toMatchObject({ status: "ok", tone: "target" });
  });

  it("replaces a waiting candidate with a newer one", () => {
    const drag = started();
    const first = sent(drag.hover(at(DIV, "before")));
    expect(drag.hover(at(DIV, "last")).check).toBeNull();
    expect(drag.hover(at(HEADER, "after")).check).toBeNull();
    const next = sent(drag.reply(first, ok(first)));
    const planned = planner()({ kind: "to", destination: HEADER, position: "after" });
    expect(planned.kind === "move" ? planned.operation : null).toEqual(next.operation);
    expect(drag.counts().checks).toBe(2);
  });

  it("clears verdicts when the basis, the owner or the lock changes", () => {
    const drag = started();
    const first = sent(drag.hover(at(DIV, "before")));
    drag.reply(first, ok(first));
    expect(drag.indicator()).toMatchObject({ status: "ok" });
    const rebased = sent(drag.context({ ...READY, basis: basisOf(2) }));
    expect(rebased.basis).toEqual(basisOf(2));
    expect(drag.indicator()).toMatchObject({ status: "checking" });
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "checking" });

    const locked = started();
    const check = sent(locked.hover(at(DIV, "before")));
    locked.reply(check, ok(check));
    expect(locked.context({ ...READY, blocked: "locked" }).check).toBeNull();
    expect(locked.indicator()).toMatchObject({ status: "blocked", tone: "candidate" });
    // Unlocked, the verdict is asked again.
    sent(locked.context(READY));

    const left = started();
    const own = sent(left.hover(at(DIV, "before")));
    left.reply(own, ok(own));
    expect(left.context({ ...READY, owner: OWNER + 1 }).check).toBeNull();
    expect(left.indicator()).toMatchObject({ status: "left" });
    expect(left.drop()).toMatchObject({ kind: "nothing-saved", why: "left" });
  });

  it("sends one check per distinct candidate", () => {
    const drag = started();
    const first = sent(drag.hover(at(DIV, "before")));
    expect(drag.hover(at(DIV, "before")).check).toBeNull();
    expect(drag.hover(at(DIV, "last")).check).toBeNull();
    const second = sent(drag.reply(first, ok(first)));
    drag.reply(second, capture);
    for (const candidate of [at(DIV, "before"), at(DIV, "last"), at(DIV, "before")])
      expect(drag.hover(candidate)).toEqual({ check: null, stale: false });
    expect(drag.counts()).toEqual({ candidates: 2, checks: 2 });
  });

  it("checks a candidate whose facts were unread once the session's next change plans it again", () => {
    const unread = new Set([DIV.key]);
    const drag = started(planner(unread));
    expect(drag.hover(at(DIV, "first"))).toEqual({ check: null, stale: false });
    expect(drag.indicator()).toMatchObject({ status: "checking" });
    unread.clear();
    sent(drag.context(READY));
    expect(drag.counts()).toEqual({ candidates: 1, checks: 1 });
  });

  it("drops the hovered candidate when the tree is rebuilt at another graph, and a drop saves nothing", () => {
    const held = { tree: STRUCTURE };
    const drag = started(planner(new Set(), held));
    const request = sent(drag.hover(at(DIV, "before")));
    drag.reply(request, ok(request));
    expect(drag.indicator()).toMatchObject({ status: "ok" });
    // A revision renumbers the roster: the rows keep their keys with other addresses.
    held.tree = LATER;
    expect(drag.context({ ...READY, graph: "g2", basis: basisOf(2) }).check).toBeNull();
    expect(drag.indicator()).toBeNull();
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "nothing" });
  });

  it("tells a row of the new tree from the old row of its key, which the planner refuses", () => {
    const held = { tree: STRUCTURE };
    const drag = started(planner(new Set(), held));
    held.tree = LATER;
    drag.context({ ...READY, graph: "g2", basis: basisOf(2) });
    // The old row object of the same key: the planner's `current` refuses it (another roster).
    expect(drag.hover(at(DIV, "before")).check).toBeNull();
    expect(drag.indicator()).toMatchObject({ status: "not-offered" });
    // The new tree's row of the same key is another candidate, checked at the new basis.
    const fresh = sent(drag.hover(at(rowIn(LATER, "s3"), "before")));
    expect(fresh.basis).toEqual(basisOf(2));
    expect(fresh.operation.parent).toBe(formatAuthoredSiteHandle(rowIn(LATER, "s1").site.address));
  });

  it("keeps no stale-basis refusal or unanswered check, and asks for the graph on a stale one", () => {
    const stale = {
      kind: "refused",
      diagnostics: [{ code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "stale basis" }],
    } as const;
    const unanswered = { kind: "unknown", message: "fetch failed" } as const;
    for (const [reply, step, status] of [
      [stale, { check: null, stale: true }, "refused"],
      [unanswered, { check: null, stale: false }, "failed"],
    ] as const) {
      const drag = started();
      const first = sent(drag.hover(at(DIV, "before")));
      expect(drag.reply(first, reply)).toEqual(step);
      expect(drag.indicator()).toMatchObject({ status });
      // Still hovered: the session's changes send nothing again.
      expect(drag.context(READY).check).toBeNull();
      // Back after leaving: checked again.
      const other = sent(drag.hover(at(HEADER, "after")));
      drag.reply(other, ok(other));
      expect(sent(drag.hover(at(DIV, "before"))).operation).toEqual(first.operation);
    }
  });
});

describe("indicator and drop", () => {
  it("drops over an ok candidate as the keyboard's entry", () => {
    const drag = started();
    const request = sent(drag.hover(at(DIV, "before")));
    drag.reply(request, ok(request));
    expect(drag.indicator()).toEqual({
      row: DIV.key,
      position: "before",
      line: "before",
      tone: "target",
      status: "ok",
      label: "Before <div>",
    });
    const up = planner()({ kind: "up" });
    const end = drag.drop();
    expect(end).toEqual({
      kind: "send",
      intent: { kind: "to", destination: DIV, position: "before" },
      operation: up.kind === "move" ? up.operation : null,
      basis: basisOf(1),
    });
    // The session's `move(intent)` plans the same entry again.
    const again = end.kind === "send" ? planner()(end.intent) : null;
    expect(again?.kind === "move" ? again.operation : null).toEqual(request.operation);
  });

  it("says why a refused or not offered candidate saves nothing", () => {
    const drag = started();
    const request = sent(drag.hover(at(DIV, "last")));
    drag.reply(request, capture);
    expect(drag.indicator()).toMatchObject({
      row: DIV.key,
      position: "last",
      tone: "candidate",
      status: "refused",
      label: "Not here: KST_EDIT_OPERATION_REFUSED: capture",
    });
    expect(drag.indicator()).not.toHaveProperty("line");
    drag.hover(at(FOOTER, "first"));
    const self = planner()({ kind: "to", destination: FOOTER, position: "first" });
    expect(self.kind).toBe("not-offered");
    expect(drag.indicator()).toMatchObject({
      status: "not-offered",
      label: self.kind === "not-offered" ? structureMoveRefusalTextV1(self) : "",
    });
    // A footer inside a `ul` is not offered (HTML nesting), and nothing is checked for it.
    expect(drag.hover(at(UL, "first")).check).toBeNull();
    expect(drag.indicator()).toMatchObject({ row: UL.key, status: "not-offered" });
    expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "not-offered" });
    expect(drag.counts()).toEqual({ candidates: 1, checks: 1 });
  });

  it("saves nothing on a release over no row", () => {
    const drag = started();
    sent(drag.hover(at(DIV, "before")));
    drag.hover(null);
    expect(drag.indicator()).toBeNull();
    expect(drag.drop()).toEqual({
      kind: "nothing-saved",
      why: "nothing",
      text: "Nothing was saved. Not over an element of the structure.",
    });
  });

  it("saves nothing on any cancel, and ignores what arrives after it", () => {
    for (const reason of ["escape", "pointercancel", "lost-capture", "stopped"] as const) {
      const drag = started();
      const request = sent(drag.hover(at(DIV, "before")));
      expect(drag.cancel(reason)).toEqual({ kind: "cancelled", reason });
      expect(drag.reply(request, ok(request))).toEqual({ check: null, stale: false });
      expect(drag.hover(at(DIV, "last"))).toEqual({ check: null, stale: false });
      expect(drag.drop()).toMatchObject({ kind: "nothing-saved", why: "ended" });
    }
  });
});

describe("wiring helpers", () => {
  it("moves past the threshold beyond 4px", () => {
    expect(structureDragPastThresholdV1(4, 0)).toBe(false);
    expect(structureDragPastThresholdV1(3, 3)).toBe(true);
  });
  it("binds the drag to the facts reply's basis, the one a move writes at", () => {
    const reply = {
      revision: 1,
      outcome: "element",
      basis: basisOf(3),
      element: factsOf(DIV),
    } as const;
    expect(
      structureDragContextOfV1({
        blocked: null,
        owner: 2,
        facts: { phase: "ready", reply },
        graph: "g2",
      }),
    ).toEqual({ blocked: null, owner: 2, basis: basisOf(3), graph: "g2" });
    expect(
      structureDragContextOfV1({
        blocked: "facts",
        owner: 2,
        facts: { phase: "loading" },
        graph: null,
      }),
    ).toEqual({ blocked: "facts", owner: 2, basis: null, graph: null });
  });
  it("writes a drop only when the intent plans to the checked entry at the checked basis", () => {
    const plan = planner()({ kind: "up" });
    if (plan.kind !== "move") throw new Error("expected a move");
    const checked = { operation: plan.operation, basis: basisOf(1) };
    expect(structureDragSendableV1(checked, { plan, basis: basisOf(1) })).toBe(true);
    expect(structureDragSendableV1(checked, { plan, basis: basisOf(2) })).toBe(false);
    expect(
      structureDragSendableV1(checked, {
        plan: { ...plan, operation: { ...plan.operation, scope: "all" } },
        basis: basisOf(1),
      }),
    ).toBe(false);
    expect(
      structureDragSendableV1(checked, { plan: { kind: "checking", rows: [] }, basis: basisOf(1) }),
    ).toBe(false);
  });
  it("says nothing was saved unless the drop was sent", () => {
    const drop = started();
    const request = sent(drop.hover(at(DIV, "before")));
    drop.reply(request, ok(request));
    const end = drop.drop();
    expect(structureDragNoticeV1(end, "sent")).toBeNull();
    expect(structureDragNoticeV1(end, "changed")).toBe(
      "Nothing was saved. The move changed after it was checked; drag it again.",
    );
    expect(structureDragNoticeV1({ kind: "cancelled", reason: "escape" })).toBe(
      "Nothing was saved. The drag was cancelled.",
    );
    expect(end).toMatchObject({ kind: "send", basis: basisOf(1) });
  });
  it("keeps a notice until another selection, a later graph or a gesture", () => {
    const at = { owner: 3, graph: "g1", gesture: "r1" };
    const notice = { text: "Nothing was saved. The drag was cancelled.", at };
    expect(structureDragNoticeShownV1(notice, { ...at })).toBe(notice.text);
    // A later save or an Undo moves the tree's graph; a keyboard move starts a gesture.
    expect(structureDragNoticeShownV1(notice, { ...at, graph: "g2" })).toBeNull();
    expect(structureDragNoticeShownV1(notice, { ...at, gesture: "r2" })).toBeNull();
    expect(structureDragNoticeShownV1(notice, { ...at, owner: 4 })).toBeNull();
    expect(structureDragNoticeShownV1(null, at)).toBeNull();
  });

  it("binds why a drag could not start to the graph the blocking save left", () => {
    const at = { owner: 3, graph: "g1", gesture: "r1" };
    const notice = { text: "Not dragged", at, start: true as const };
    // Blocked still, or the graph not moved yet: kept as it is.
    expect(structureDragNoticeSettledV1(notice, { ...at, graph: "g2" }, "following")).toBe(notice);
    expect(structureDragNoticeSettledV1(notice, { ...at, gesture: null }, null)).toBe(notice);
    // Free on a new graph: an ordinary notice from there, which a later graph clears.
    const settled = structureDragNoticeSettledV1(
      notice,
      { ...at, graph: "g2", gesture: null },
      null,
    );
    expect(settled).toEqual({
      text: "Not dragged",
      at: { owner: 3, graph: "g2", gesture: null },
      settled: true,
    });
    expect(
      structureDragNoticeShownV1(settled, { owner: 3, graph: "g3", gesture: null }),
    ).toBeNull();
    // The save clearing the selection after its graph is read is the save's doing too.
    expect(structureDragNoticeShownV1(settled, { owner: null, graph: "g2", gesture: null })).toBe(
      "Not dragged",
    );
    expect(
      structureDragNoticeShownV1(settled, { owner: 5, graph: "g2", gesture: null }),
    ).toBeNull();
    // Settled while the saved gesture was still `done`: leaving the selection ends it idle.
    const done = structureDragNoticeSettledV1(notice, { ...at, graph: "g2" }, null)!;
    expect(structureDragNoticeShownV1(done, { owner: null, graph: "g2", gesture: null })).toBe(
      "Not dragged",
    );
    expect(structureDragNoticeShownV1(done, { owner: 3, graph: "g2", gesture: "r2" })).toBeNull();
    expect(structureDragNoticeSettledV1(settled, { ...at, graph: "g9" }, null)).toBe(settled);
  });

  it("keeps why a drag could not start while the save that blocked it arrives", () => {
    const at = { owner: 3, graph: "g1", gesture: "r1" };
    const notice = { text: structureDragStartRefusedTextV1("pending"), at, start: true as const };
    expect(notice.text).toBe("Not dragged: the last change was still being saved. Drag again.");
    // The save's graph, its end, and a selection it cleared are not the person's doing.
    for (const now of [{ graph: "g2" }, { gesture: null }, { owner: null, graph: "g2" }])
      expect(structureDragNoticeShownV1(notice, { ...at, ...now })).toBe(notice.text);
    expect(structureDragNoticeShownV1(notice, { ...at, gesture: "r2" })).toBeNull();
    expect(structureDragNoticeShownV1(notice, { ...at, owner: 4 })).toBeNull();
    expect(structureDragStartRefusedTextV1("locked")).toMatch(/^An agent is editing/u);
  });
});

describe("press on the selected element (D20)", () => {
  // Nodes as paths: `b/span` is inside `b`.
  const contains = (outer: string, inner: string) => inner.startsWith(`${outer}/`);
  const join = (
    renderings: readonly (readonly string[])[],
    unplaced: readonly string[] = [],
  ): ProjectionRowJoinV1<string> => ({
    kind: "occurrence",
    count: {
      kind: "rendered",
      rendered: renderings.length,
      unplaced: unplaced.length,
      otherRevision: false,
    },
    renderings: renderings.map((roots) => ({ instance: null, roots })),
    unplaced: unplaced.map((root) => ({ instance: null, roots: [root] })),
  });
  const pressed = (node: string, rendered: readonly string[] | null, at = join([["a"], ["b"]])) =>
    structureDragPressedRootV1({ pressed: node, rendered, join: at, contains });

  it("drags from the selected rendering's root, pressed on it or inside it", () => {
    expect(pressed("b", ["b"])).toBe("b");
    expect(pressed("b/span/em", ["b"])).toBe("b");
    // Another rendering of the row is not the selected one.
    expect(pressed("a/span", ["b"])).toBeUndefined();
    expect(pressed("bb", ["b"])).toBeUndefined();
  });
  it("takes any placed rendering when the selection has none, and no unplaced one", () => {
    expect(pressed("a/span", null)).toBe("a");
    expect(pressed("c", null, join([["a"]], ["c"]))).toBeUndefined();
    expect(pressed("a", null, { kind: "region", roots: ["a"] })).toBeUndefined();
    expect(
      structureDragPressedRootV1({ pressed: "a", rendered: null, join: undefined, contains }),
    ).toBeUndefined();
  });
});

describe("tree press", () => {
  /** An event target that records listeners by type and phase and fires them in order. */
  class Target implements StructurePressTargetV1 {
    readonly listeners: { type: string; listener: (event: Event) => void; capture: boolean }[] = [];
    captured: number | null = null;
    addEventListener(type: string, listener: (event: Event) => void, capture: boolean) {
      this.listeners.push({ type, listener, capture });
    }
    removeEventListener(type: string, listener: (event: Event) => void, capture: boolean) {
      const at = this.listeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (at >= 0) this.listeners.splice(at, 1);
    }
    setPointerCapture(pointerId: number) {
      this.captured = pointerId;
    }
    releasePointerCapture() {
      this.captured = null;
    }
    /** Fire `type` at this target's capture listeners; false when one stopped it. */
    fire(
      type: string,
      fields: Record<string, unknown> = {},
    ): { prevented: boolean; stopped: boolean } {
      const state = { prevented: false, stopped: false };
      const event = {
        type,
        pointerId: 1,
        clientX: 0,
        clientY: 0,
        ...fields,
        preventDefault: () => {
          state.prevented = true;
        },
        stopImmediatePropagation: () => {
          state.stopped = true;
        },
      } as unknown as Event;
      for (const entry of this.listeners.filter((item) => item.type === type)) {
        if (state.stopped) break;
        entry.listener(event);
      }
      return state;
    }
  }
  function pressed(begin = true) {
    const window = new Target();
    const document = new Target();
    const element = new Target();
    const ends: string[] = [];
    const moves: number[] = [];
    let done = 0;
    const stop = startStructurePressV1({
      window,
      document,
      element,
      pointerId: 1,
      x: 0,
      y: 0,
      begin: () => begin,
      move: (event) => moves.push(event.clientX),
      end: (how) => ends.push(how),
      done: () => (done += 1),
    });
    return { window, document, element, ends, moves, stop, done: () => done };
  }

  it("drags past 4px with pointer capture on the row, and drops on release with the click swallowed", () => {
    const press = pressed();
    press.document.fire("pointermove", { clientX: 3 });
    expect(press.element.captured).toBeNull();
    press.document.fire("pointermove", { clientX: 5 });
    expect(press.element.captured).toBe(1);
    expect(press.moves).toEqual([5]);
    press.document.fire("pointerup");
    expect(press.ends).toEqual(["drop"]);
    expect(press.document.fire("click")).toEqual({ prevented: true, stopped: true });
    // One click only, and every press listener is gone.
    expect(press.document.fire("click")).toEqual({ prevented: false, stopped: false });
    expect(press.done()).toBe(1);
    expect(press.window.listeners).toHaveLength(0);
  });

  it("cancels on Esc at window capture and blocks it, so Pick's document listener does not stop", () => {
    const press = pressed();
    // The picker's document-capture keydown, registered first.
    let pickStopped = false;
    press.document.addEventListener("keydown", () => (pickStopped = true), true);
    press.document.fire("pointermove", { clientX: 9 });
    // Window capture runs before document capture: the press's listener is on the window.
    expect(press.window.listeners.map((entry) => [entry.type, entry.capture])).toEqual([
      ["keydown", true],
    ]);
    const esc = press.window.fire("keydown", { key: "Escape" });
    expect(esc).toEqual({ prevented: true, stopped: true });
    if (!esc.stopped) press.document.fire("keydown", { key: "Escape" });
    expect(pickStopped).toBe(false);
    expect(press.ends).toEqual(["escape"]);
    expect(press.element.captured).toBeNull();
    // The release still to come neither drops nor clicks.
    press.document.fire("pointerup");
    expect(press.ends).toEqual(["escape"]);
    expect(press.document.fire("click").prevented).toBe(true);
  });

  it("leaves Esc to Pick while the press is not a drag", () => {
    const press = pressed();
    expect(press.window.fire("keydown", { key: "Escape" })).toEqual({
      prevented: false,
      stopped: false,
    });
    press.document.fire("pointerup");
    expect(press.ends).toEqual([]);
    // A plain click selects as usual.
    expect(press.document.fire("click").prevented).toBe(false);
  });

  it("ends on pointercancel and lost capture, a refused start leaves a click, and stop removes all", () => {
    const cancelled = pressed();
    cancelled.document.fire("pointermove", { clientX: 9 });
    cancelled.document.fire("pointercancel");
    expect(cancelled.ends).toEqual(["pointercancel"]);
    const lost = pressed();
    lost.document.fire("pointermove", { clientX: 9 });
    lost.element.fire("lostpointercapture");
    expect(lost.ends).toEqual(["lost-capture"]);
    const refused = pressed(false);
    refused.document.fire("pointermove", { clientX: 9 });
    expect(refused.element.captured).toBeNull();
    expect(refused.document.listeners).toHaveLength(0);
    const stopped = pressed();
    stopped.stop();
    expect(
      [stopped.document, stopped.window, stopped.element].map((t) => t.listeners.length),
    ).toEqual([0, 0, 0]);
    expect(stopped.ends).toEqual([]);
  });
});
