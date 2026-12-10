// @vitest-environment jsdom
/**
 * The reveal's decisions (`preview-reveal.ts`): which disclosure sites of a painted focus are held,
 * and when nothing is; the follower's `following`, which gates them, and its bar while an element
 * is held (`revealing`). The record is the runtime's own (`@karst/client-runtime`
 * `preview-hold.ts`), read here as a catalog component reads it, through a stand-in observation
 * frame.
 */
import { afterEach, describe, expect, it } from "vitest";

import { previewHoldsV1, previewHoldSiteV1 } from "@karst/client-runtime/preview-hold";
import { createPreviewFollower, PROJECT_AGENT_FOLLOW_ATTRIBUTE } from "../src/preview-follow";
import type { PreviewFocusV1 } from "../src/preview-focus";
import { createPreviewReveal } from "../src/preview-reveal";

const PATH = "src/routes/index.tsx";
const focusAt = (ids: readonly string[], reveal?: readonly string[]): PreviewFocusV1 => ({
  kind: "route",
  address: "/",
  path: PATH,
  site: { component: "Home", ids, ...(reveal === undefined ? {} : { reveal }) },
});

/** An owner whose current use is element `siteId` of `Home`, as the page observation sets it. */
function ownerAt(
  siteId: string,
  adoptedBy?: () => string | undefined,
  targeted?: () => boolean | undefined,
) {
  const frameOf = (id: string): Record<string, unknown> => ({
    kind: "use",
    use: {
      modulePath: PATH,
      row: {
        ref: {
          siteId: id,
          container: {
            kind: "declaration",
            declaration: { scope: "module", modulePath: PATH, localName: "Home" },
          },
        },
      },
    },
    outer: null,
    tracker: {
      adoption: () => {
        const next = adoptedBy?.();
        return next === undefined ? undefined : frameOf(next);
      },
      targets: () => targeted?.(),
    },
  });
  return { _context: { [Symbol.for("karst.runtime-observation.frame")]: frameOf(siteId) } };
}

const holds = previewHoldsV1();
afterEach(() => holds.release());

/** A reveal over the realm's record, whose page follows unless `following` says otherwise. */
function reveal(following: () => boolean = () => true) {
  const writes: unknown[][] = [];
  const created = createPreviewReveal({
    holds: {
      set: (callId, sites) => {
        writes.push(["set", callId, sites]);
        return holds.set(callId, sites);
      },
      release: () => {
        writes.push(["release"]);
        holds.release();
      },
    },
    following,
    shown: (held) => writes.push(["shown", held]),
  });
  return { reveal: created, writes };
}
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
/**
 * Reads `uses` at each of the record's writes, as mounted catalog roots do in the flush their
 * listener runs; `failing` throws when held, as a dialog body reading null state does.
 */
function mounted(uses: readonly object[], failing: readonly object[] = []) {
  const listener = (): void => {
    for (const use of uses) if (holds.holds(use) && failing.includes(use)) holds.failed(use);
  };
  holds.listeners.add(listener);
  cleanups.push(() => holds.listeners.delete(listener));
}

describe("holding a focus's disclosure sites", () => {
  it("holds exactly the sites `reveal` names, in the focus file's component, until the focus moves", () => {
    const { reveal: held, writes } = reveal();
    const dialog = holds.use(ownerAt("s4"))!;
    const sheet = holds.use(ownerAt("s7"))!;
    const section = holds.use(ownerAt("s1"))!;
    held.painted("call-1", focusAt(["s9", "s7", "s4", "s1"], ["s7", "s4"]));
    expect(writes[0]).toEqual([
      "set",
      "call-1",
      [previewHoldSiteV1(PATH, "Home", "s7"), previewHoldSiteV1(PATH, "Home", "s4")],
    ]);
    expect([holds.holds(dialog), holds.holds(sheet), holds.holds(section)]).toEqual([
      true,
      true,
      false,
    ]);
    // The stream left the sheet and is still inside the dialog.
    held.painted("call-1", focusAt(["s5", "s4", "s1"], ["s4"]));
    expect([holds.holds(dialog), holds.holds(sheet)]).toEqual([true, false]);
    // It left the dialog: a site with no disclosure, a step with no site, a file with no component.
    for (const focus of [focusAt(["s12", "s1"]), { kind: "route", address: "/", path: PATH }]) {
      held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
      held.painted("call-1", focus as PreviewFocusV1);
      expect(holds.holds(dialog)).toBe(false);
    }
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    held.painted("call-1", undefined);
    expect(holds.holds(dialog)).toBe(false);
  });

  it("names a site by file and component: the same id elsewhere is not held", () => {
    const { reveal: held } = reveal();
    held.painted("call-1", focusAt(["s4"], ["s4"]));
    const other = ownerAt("s4");
    const frame = other._context[Symbol.for("karst.runtime-observation.frame")] as {
      use: { row: { ref: { container: { declaration: { localName: string } } } } };
    };
    frame.use.row.ref.container.declaration.localName = "Sidebar";
    expect(holds.holds(holds.use(other)!)).toBe(false);
    expect(holds.holds(holds.use(ownerAt("s4"))!)).toBe(true);
  });

  it("reads a retained element at the site the open attempt adopted it under", () => {
    const { reveal: held } = reveal();
    let adopted: string | undefined;
    // Created at the saved revision's s2; the candidate's re-run adopted it at s4.
    const dialog = holds.use(ownerAt("s2", () => adopted))!;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(holds.holds(dialog)).toBe(false);
    adopted = "s4";
    expect(holds.holds(dialog)).toBe(true);
  });

  it("gives a use of the saved revision that the candidate does not render no site", () => {
    const { reveal: held } = reveal();
    // The saved page's dialog at s4, kept for a revert; the candidate has another dialog there.
    let rendered: boolean | undefined = false;
    const saved = holds.use(ownerAt("s4", undefined, () => rendered))!;
    const written = holds.use(ownerAt("s4", undefined, () => true))!;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    // It asks first and takes no grant.
    expect([holds.holds(saved), holds.holds(written)]).toEqual([false, true]);
    // Its throw is no failure of the site.
    holds.failed(saved);
    expect(holds.holds(written)).toBe(true);
    // With no target to compare (no attempt open, or one at the running revision) it has its site.
    rendered = undefined;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect([holds.holds(saved), holds.holds(written)]).toEqual([true, false]);
  });

  it("holds nothing while the page does not follow, and releases before an install and on a revert", () => {
    let following = false;
    const { reveal: held, writes } = reveal(() => following);
    const dialog = holds.use(ownerAt("s4"))!;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(writes).toEqual([["release"], ["shown", false]]);
    expect(holds.holds(dialog)).toBe(false);
    following = true;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(holds.holds(dialog)).toBe(true);
    held.release();
    expect(holds.holds(dialog)).toBe(false);
    // The person pressed Stay here: the next paint holds nothing.
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    following = false;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(holds.holds(dialog)).toBe(false);
  });

  it("holds nothing while an app request's frame is shown, and again after it hides", () => {
    const { reveal: held } = reveal();
    const dialog = holds.use(ownerAt("s4"))!;
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    held.observing(true);
    expect(holds.holds(dialog)).toBe(false);
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(holds.holds(dialog)).toBe(false);
    held.observing(false);
    expect(holds.holds(dialog)).toBe(false);
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(holds.holds(dialog)).toBe(true);
  });

  it("keeps a site whose held element threw released for the rest of the call, and tells readers", async () => {
    const { reveal: held } = reveal();
    const dialog = holds.use(ownerAt("s4"))!;
    const sheet = holds.use(ownerAt("s7"))!;
    let told = 0;
    const listener = (): void => {
      told += 1;
    };
    holds.listeners.add(listener);
    try {
      held.painted("call-1", focusAt(["s9", "s7", "s4"], ["s7", "s4"]));
      expect(told).toBe(1);
      expect(holds.holds(dialog)).toBe(true);
      holds.failed(dialog);
      expect([holds.holds(dialog), holds.holds(sheet)]).toEqual([false, true]);
      // Readers are told once the failing render has returned.
      expect(told).toBe(1);
      await Promise.resolve();
      expect(told).toBe(2);
      held.painted("call-1", focusAt(["s9", "s7", "s4"], ["s7", "s4"]));
      expect([holds.holds(dialog), holds.holds(sheet)]).toEqual([false, true]);
      // Another call holds it again.
      held.painted("call-2", focusAt(["s5", "s4"], ["s4"]));
      expect(holds.holds(dialog)).toBe(true);
    } finally {
      holds.listeners.delete(listener);
    }
  });

  it("holds one element of a site: the first use that asks at each paint, of a component mounted many times", () => {
    const { reveal: held } = reveal();
    // Three rows, each with its own dialog at the row component's site s4.
    const rows = [0, 1, 2].map(() => holds.use(ownerAt("s4"))!);
    const focus = focusAt(["s5", "s4"], ["s4"]);
    held.painted("call-1", focus);
    expect(rows.map((row) => holds.holds(row))).toEqual([true, false, false]);
    // Asked again in any order within the paint, the same one.
    expect([holds.holds(rows[2]!), holds.holds(rows[0]!)]).toEqual([false, true]);
    // A throw in a row that is not held changes nothing.
    holds.failed(rows[1]!);
    expect(holds.holds(rows[0]!)).toBe(true);
    // Granted anew at the next paint: the first row may be gone by then.
    held.painted("call-1", focus);
    expect([holds.holds(rows[1]!), holds.holds(rows[0]!), holds.holds(rows[2]!)]).toEqual([
      true,
      false,
      false,
    ]);
    held.release();
    expect(rows.map((row) => holds.holds(row))).toEqual([false, false, false]);
  });

  it("tells whether an element of this page is held after each paint, and false when an app request takes the page", () => {
    const { reveal: held, writes } = reveal();
    const shown = () =>
      writes
        .splice(0)
        .filter(([kind]) => kind === "shown")
        .map(([, on]) => on);
    const dialog = holds.use(ownerAt("s4"))!;
    const broken = holds.use(ownerAt("s7"))!;
    mounted([dialog, broken], [broken]);
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(shown()).toEqual([true]);
    // A release before the next install tells nothing: the bar does not flicker between paints.
    held.release();
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    expect(shown()).toEqual([true]);
    // The stream left the dialog.
    held.painted("call-1", focusAt(["s12"]));
    expect(shown()).toEqual([false]);
    // A site no element of this page renders, and one whose element threw when shown.
    held.painted("call-1", focusAt(["s30", "s29"], ["s29"]));
    held.painted("call-1", focusAt(["s8", "s7"], ["s7"]));
    expect(shown()).toEqual([false, false]);
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    held.observing(true);
    expect(shown()).toEqual([true, false]);
    expect(holds.holds(dialog)).toBe(false);
    // A revert tells too: a refused paint is followed by no end of the preview.
    held.observing(false);
    held.painted("call-1", focusAt(["s5", "s4"], ["s4"]));
    held.reverted();
    expect(shown()).toEqual([true, false]);
    expect(holds.holds(dialog)).toBe(false);
  });

  it("finds the root a dialog's content is rendered in: the nearest use a root asked for", () => {
    const frame = (owner: object): { outer: unknown } =>
      (owner as { _context: Record<symbol, { outer: unknown }> })._context[
        Symbol.for("karst.runtime-observation.frame")
      ]!;
    const within = (siteId: string, outer: object) => {
      const owner = ownerAt(siteId);
      frame(owner).outer = frame(outer);
      return owner;
    };
    const outerRoot = ownerAt("s2");
    const outerContent = within("s3", outerRoot);
    // An authored wrapper between the inner root and its content, which asks for no use.
    const innerRoot = within("s5", outerContent);
    const wrapper = within("s6", innerRoot);
    const innerContent = within("s7", wrapper);
    // Nothing asked yet: a content outside every dialog root.
    expect(holds.enclosing(outerContent)).toBeUndefined();
    const outer = holds.use(outerRoot)!;
    const inner = holds.use(innerRoot)!;
    expect(holds.enclosing(outerContent)).toBe(outer);
    expect(holds.enclosing(innerContent)).toBe(inner);
    expect(holds.enclosing(wrapper)).toBe(inner);
    expect(holds.enclosing({ _context: {} })).toBeUndefined();
    expect(holds.enclosing(null)).toBeUndefined();
  });

  it("gives a component no use where the page tracks no site for it", () => {
    expect(holds.use(null)).toBeUndefined();
    expect(holds.use({ _context: {} })).toBeUndefined();
    const instance = ownerAt("s4");
    (instance._context[Symbol.for("karst.runtime-observation.frame")] as { kind: string }).kind =
      "instance";
    expect(holds.use(instance)).toBeUndefined();
  });
});

describe("whether the page follows", () => {
  // An edited form control needs a trusted `input` event: `route-preview-browser.test.ts`.
  it("is false before a call paints, after Stay here and after the call ends, and true for the next call", () => {
    history.replaceState(null, "", "/");
    const layer = document.createElement("div");
    document.body.append(layer);
    let stops = 0;
    const follow = createPreviewFollower({
      view: window,
      document,
      navigate: (url) => history.pushState(null, "", url),
      layer: () => layer,
      stopped: () => {
        stops += 1;
      },
    });
    try {
      expect(follow.following()).toBe(false);
      follow.painted("call-1", { kind: "route", address: "/contacts", path: "src/routes/c.tsx" });
      expect(follow.following()).toBe(true);
      layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_FOLLOW_ATTRIBUTE}] button`)!.click();
      expect(follow.following()).toBe(false);
      // The reveal is told in that task, and releases what it holds.
      expect(stops).toBe(1);
      // The next call follows again.
      follow.painted("call-2", { kind: "route", address: "/contacts", path: "src/routes/c.tsx" });
      expect(follow.following()).toBe(true);
      follow.ended(false);
      expect(follow.following()).toBe(false);
    } finally {
      follow.dispose();
      document.body.replaceChildren();
      history.replaceState(null, "", "/");
    }
  });

  it("shows its bar while an element is held and no navigation was followed, and Stay here releases it", () => {
    history.replaceState(null, "", "/");
    const layer = document.createElement("div");
    document.body.append(layer);
    let stops = 0;
    const follow = createPreviewFollower({
      view: window,
      document,
      navigate: (url) => history.pushState(null, "", url),
      layer: () => layer,
      stopped: () => {
        stops += 1;
      },
    });
    const bar = () => layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_FOLLOW_ATTRIBUTE}]`);
    const here: PreviewFocusV1 = { kind: "route", address: "/", path: "src/routes/index.tsx" };
    try {
      // No call painted: nothing to stop.
      follow.revealing(true);
      expect(bar()).toBeNull();
      // The stream writes this page: no navigation, so no bar until an element is held.
      follow.painted("call-1", here);
      expect(bar()).toBeNull();
      follow.revealing(true);
      const shown = bar()!;
      expect(shown.textContent).toBe("Showing what the agent is writingStay here");
      follow.revealing(true);
      expect(bar()).toBe(shown);
      // Nothing held any more: the bar was up only for that.
      follow.revealing(false);
      expect(bar()).toBeNull();
      // Stay here stops following, which releases the held element, for the rest of the call.
      follow.revealing(true);
      bar()!.querySelector("button")!.click();
      expect([stops, follow.following(), bar()]).toEqual([1, false, null]);
      follow.revealing(true);
      expect(bar()).toBeNull();

      // A bar a followed navigation shows stays as it is, held element or not.
      follow.painted("call-2", { kind: "route", address: "/contacts", path: "src/routes/c.tsx" });
      const following = bar()!;
      expect(following.textContent).toContain("Following the agent to /contacts");
      follow.revealing(true);
      follow.revealing(false);
      expect(bar()).toBe(following);
      expect(following.textContent).toContain("Following the agent to /contacts");
      follow.ended(false);
      // A navigation followed after the bar showed for a held element takes the bar over.
      history.replaceState(null, "", "/");
      follow.painted("call-3", here);
      follow.revealing(true);
      follow.painted("call-3", { kind: "route", address: "/contacts", path: "src/routes/c.tsx" });
      expect(bar()!.textContent).toContain("Following the agent to /contacts");
      follow.revealing(false);
      expect(bar()).not.toBeNull();
    } finally {
      follow.dispose();
      document.body.replaceChildren();
      history.replaceState(null, "", "/");
    }
  });
});
