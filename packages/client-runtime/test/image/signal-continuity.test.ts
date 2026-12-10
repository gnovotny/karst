// The pure matcher. Hand-built plans are correct
// here: that a supplier really emits these facts was proved by the authoring join and seam
// suites, both on really compiled revisions. What is under test is the decision the
// client makes from them, which no supplier test reaches.
//
// Mutation notes live beside the cases they protect: each identity, uniqueness and single-shot
// check names the case that fails without it.

import {
  forItemLink,
  indexLink,
  showLink,
  type AuthoredSiteAddress,
  type ChainLinkFactV1,
  type ChainMoveV1,
  type CurrentClientApplicationPlanV1,
  type SignalOriginV1,
  type SiteId,
  type SlotId,
} from "@karst/atlas";
import { describe, expect, it } from "vitest";

import {
  capturedSourceKey,
  capturedSourceOf,
  decideSignalContinuity,
  translateSourceChain,
  type CapturedSignalSource,
  type SignalContinuityDecision,
  type SignalContinuityPlan,
  type SignalContinuityTarget,
} from "../../src/image/signal-continuity";
import type { ResolvedChainLink } from "../../src/image/signal-origin";

const APP: SlotId = "App";
const PANEL: SlotId = "Panel";
const EDITOR: SlotId = "Editor";

const BODY = { kind: "body" } as const;
const UNPROVED = { kind: "unproved", why: "helper-function" } as const;
const children = (receiversSingleShot: boolean) =>
  ({ kind: "passed-children", receiversSingleShot }) as const;

const address = (siteId: string): AuthoredSiteAddress => ({
  rosterId: "b3:roster",
  ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId },
});

function origin(row: {
  readonly slot: SlotId;
  readonly id: string;
  readonly transferable?: boolean;
  readonly predecessor?: SignalOriginV1["predecessor"];
}): SignalOriginV1 {
  return {
    originId: row.id,
    declarationSlot: row.slot,
    declaration: address(row.id),
    fingerprint: "b3:shape",
    transferable: row.transferable ?? true,
    predecessor: row.predecessor ?? {
      kind: "preserved",
      originId: row.id,
      declarationSlot: row.slot,
    },
  };
}

const fact = (
  declarationSlot: SlotId,
  site: SiteId,
  kind: ChainLinkFactV1["kind"],
  placement: ChainLinkFactV1["placement"],
): ChainLinkFactV1 => ({ declarationSlot, site, kind, placement });

/** One live chain link. `record` is the side-table row that built it; `null` is unresolved. */
const at = (text: string, record?: { slot: SlotId; site: SiteId }): ResolvedChainLink => ({
  text,
  record: record === undefined ? null : { declarationSlot: record.slot, site: record.site },
});

const target = (
  slot: SlotId,
  id: string,
  chain: readonly ResolvedChainLink[],
): SignalContinuityTarget => ({ declarationSlot: slot, originId: id, chain });

const source = (slot: SlotId, id: string, chain: readonly string[]): CapturedSignalSource => ({
  declarationSlot: slot,
  originId: id,
  chain,
});

const decide = (
  plan: SignalContinuityPlan,
  live: SignalContinuityTarget,
  sources: readonly CapturedSignalSource[],
  claimed: ReadonlySet<string> = new Set(),
): SignalContinuityDecision => decideSignalContinuity({ plan, target: live, sources, claimed });

const transferred = (sourceKey: string) => ({ kind: "transfer", sourceKey });
const resetTo = (reason: string) => ({ kind: "reset", reason });

// ---------------------------------------------------------------------------
// Required useful preservation
// ---------------------------------------------------------------------------

describe("required preservation", () => {
  it("transfers an ordinary body edit", () => {
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY)],
    };
    const live = target(EDITOR, "o0", [at("s3", { slot: APP, site: "s3" })]);
    const sources = [source(EDITOR, "o0", ["s3"])];

    expect(decide(plan, live, sources)).toEqual(transferred(capturedSourceKey(sources[0]!)));
  });

  it("transfers through a wrapper whose receivers are proved single-shot", () => {
    // `<Editor />` became `<Card><Editor /></Card>`: the Editor site is authored in App and
    // received by Card, which reads `props.children` exactly once.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s4", "site", BODY), fact(APP, "s5", "site", children(true))],
    };
    const live = target(EDITOR, "o0", [
      at("s4", { slot: APP, site: "s4" }),
      at("s5", { slot: APP, site: "s5" }),
    ]);
    const sources = [source(EDITOR, "o0", ["s4", "s5"])];

    expect(decide(plan, live, sources)).toEqual(transferred(capturedSourceKey(sources[0]!)));
  });

  it("resets an unproved wrapper from its first target even with exactly one source", () => {
    // MUTATION: drop the single-shot check and this case transfers - the forbidden speculative
    // first claim.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s4", "site", BODY), fact(APP, "s5", "site", children(false))],
    };
    const live = target(EDITOR, "o0", [
      at("s4", { slot: APP, site: "s4" }),
      at("s5", { slot: APP, site: "s5" }),
    ]);

    expect(decide(plan, live, [source(EDITOR, "o0", ["s4", "s5"])])).toEqual(
      resetTo("ambiguous-origin"),
    );
  });

  it("keeps an eventually-unique group reset for the whole attempt", () => {
    // The second target proves nothing about the first: one pass, one decision each.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s5", "site", UNPROVED)],
    };
    const live = target(EDITOR, "o0", [at("s5", { slot: APP, site: "s5" })]);
    const sources = [source(EDITOR, "o0", ["s5"])];

    expect(decide(plan, live, sources)).toEqual(resetTo("ambiguous-origin"));
    expect(decide(plan, live, sources)).toEqual(resetTo("ambiguous-origin"));
  });

  it("separates duplicated children by the placement fact, never by the chain", () => {
    // Both reads of one `props.children` produce the IDENTICAL chain, so the
    // chain is never a fallback for an unproved placement. With the placement unproved both reads
    // reset; with it proved single-shot the second read is a contradiction, not a second transfer.
    const chain = [at("s5", { slot: APP, site: "s5" }), at("s6", { slot: APP, site: "s6" })];
    const live = target(EDITOR, "o0", chain);
    const sources = [source(EDITOR, "o0", ["s5", "s6"])];
    const links = (proved: boolean) => [
      fact(APP, "s5", "site", BODY),
      fact(APP, "s6", "site", children(proved)),
    ];

    const unproved: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: links(false),
    };
    expect(decide(unproved, live, sources)).toEqual(resetTo("ambiguous-origin"));
    expect(decide(unproved, live, sources)).toEqual(resetTo("ambiguous-origin"));

    const proved: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: links(true),
    };
    const key = capturedSourceKey(sources[0]!);
    expect(decide(proved, live, sources)).toEqual(transferred(key));
    expect(decide(proved, live, sources, new Set([key]))).toEqual({
      kind: "contradiction",
      sourceKey: key,
    });
  });
});

// ---------------------------------------------------------------------------
// Keyed lists. The row key lives inside the chain text.
// ---------------------------------------------------------------------------

describe("keyed list rows", () => {
  const plan: SignalContinuityPlan = {
    origins: [origin({ slot: EDITOR, id: "o0" })],
    links: [fact(APP, "s3", "for", BODY), fact(APP, "s4", "site", BODY)],
  };
  const row = (key: string) => [
    at(forItemLink("s3", key), { slot: APP, site: "s3" }),
    at("s4", { slot: APP, site: "s4" }),
  ];
  const rowChain = (key: string) => [forItemLink("s3", key), "s4"];
  const live = (key: string) => target(EDITOR, "o0", row(key));
  const rows = (...keys: readonly string[]) =>
    keys.map((key) => source(EDITOR, "o0", rowChain(key)));

  it("gives every surviving key its own value across a reorder", () => {
    // MUTATION: strip the `for` tail when building the join key and both rows claim one source.
    const sources = [...rows("b", "a", "c")];
    expect(decide(plan, live("a"), sources)).toEqual(
      transferred(capturedSourceKey(source(EDITOR, "o0", rowChain("a")))),
    );
    expect(decide(plan, live("c"), sources)).toEqual(
      transferred(capturedSourceKey(source(EDITOR, "o0", rowChain("c")))),
    );
  });

  it("keeps distinct keys separate although the matcher never sees a value", () => {
    // "Equal values with different keys stay separate" is structural here: values are not part of
    // the join at all, so two rows can only be told apart by their keys.
    const sources = rows("a", "b");
    const first = decide(plan, live("a"), sources);
    const second = decide(plan, live("b"), sources);
    expect(first).toEqual(transferred(capturedSourceKey(sources[0]!)));
    expect(second).toEqual(transferred(capturedSourceKey(sources[1]!)));
    expect((first as { sourceKey: string }).sourceKey).not.toBe(
      (second as { sourceKey: string }).sourceKey,
    );
  });

  it("resets a duplicated row key as non-bijective", () => {
    // MUTATION: take the first of several sources instead of refusing, and this transfers one of
    // two indistinguishable drafts.
    expect(decide(plan, live("a"), rows("a", "a", "b"))).toEqual(resetTo("non-bijective-origin"));
  });

  it("reports an added key as an unmatched source while other rows keep theirs", () => {
    expect(decide(plan, live("d"), rows("a", "b", "c"))).toEqual(resetTo("unmatched-source"));
  });

  it("reports an added key as unmatched once the surviving row has claimed its value", () => {
    // One row, then two. The survivor is decided first and claims its key, so the addition is an
    // addition and not a changed key.
    const sources = rows("a");
    const claimed = new Set([capturedSourceKey(sources[0]!)]);
    expect(decide(plan, live("b"), sources, claimed)).toEqual(resetTo("unmatched-source"));
  });

  it("reports a changed row key as dynamic-key-changed", () => {
    // Exactly one unclaimed source of this predecessor origin sits at the same place with another
    // key. That is the one shape the runtime can call a key change rather than an addition.
    expect(decide(plan, live("b"), rows("a"))).toEqual(resetTo("dynamic-key-changed"));
  });

  it("leaves a removed row's value unclaimed", () => {
    const sources = rows("a", "b");
    const survivor = decide(plan, live("a"), sources);
    expect(survivor).toEqual(transferred(capturedSourceKey(sources[0]!)));
    expect((survivor as { sourceKey: string }).sourceKey).not.toBe(capturedSourceKey(sources[1]!));
  });

  it("never transfers through an index link", () => {
    // `index` is never single-shot: its discriminator is a position.
    const indexed: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "index", BODY)],
    };
    const chain = [at(indexLink("s3", 0), { slot: APP, site: "s3" })];
    const sources = [source(EDITOR, "o0", [indexLink("s3", 0)])];
    expect(decide(indexed, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("ambiguous-origin"),
    );
  });
});

describe("dynamic-key-changed is only a key change", () => {
  const plan: SignalContinuityPlan = {
    origins: [origin({ slot: EDITOR, id: "o0" })],
    links: [fact(APP, "s3", "for", BODY), fact(APP, "s4", "show", BODY)],
  };
  const live = (key: string, branch: boolean) =>
    target(EDITOR, "o0", [
      at(forItemLink("s3", key), { slot: APP, site: "s3" }),
      at(showLink("s4", branch), { slot: APP, site: "s4" }),
    ]);

  it("does not fire when a non-for link differs", () => {
    const sources = [source(EDITOR, "o0", [forItemLink("s3", "a"), showLink("s4", false)])];
    expect(decide(plan, live("a", true), sources)).toEqual(resetTo("unmatched-source"));
  });

  it("does not fire when the chain has another length", () => {
    const sources = [source(EDITOR, "o0", [forItemLink("s3", "a")])];
    expect(decide(plan, live("b", true), sources)).toEqual(resetTo("unmatched-source"));
  });

  it("does not fire when the differing link is a for link of another site", () => {
    const siblings: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "for", BODY), fact(APP, "s7", "for", BODY)],
    };
    const sources = [source(EDITOR, "o0", [forItemLink("s7", "a")])];
    const row = target(EDITOR, "o0", [at(forItemLink("s3", "b"), { slot: APP, site: "s3" })]);
    expect(decide(siblings, row, sources)).toEqual(resetTo("unmatched-source"));
  });

  it("does not fire for a source of another predecessor origin", () => {
    const sources = [source(PANEL, "o9", [forItemLink("s3", "a"), showLink("s4", true)])];
    expect(decide(plan, live("b", true), sources)).toEqual(resetTo("unmatched-source"));
  });

  it("fires when several for links change together", () => {
    const nested: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "for", BODY), fact(APP, "s7", "for", BODY)],
    };
    const chain = [
      at(forItemLink("s3", "b"), { slot: APP, site: "s3" }),
      at(forItemLink("s7", "y"), { slot: APP, site: "s7" }),
    ];
    const sources = [source(EDITOR, "o0", [forItemLink("s3", "a"), forItemLink("s7", "x")])];
    expect(decide(nested, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("dynamic-key-changed"),
    );
  });
});

// ---------------------------------------------------------------------------
// Link resolution: the side-table record, the group rule, and `show` branches
// ---------------------------------------------------------------------------

describe("chain link resolution", () => {
  // Two declarations of one module both hold `s3`: App's is single-shot,
  // Panel's is not. Only the side-table record can tell them apart.
  const sharedSite = (panelPlacement: ChainLinkFactV1["placement"]): SignalContinuityPlan => ({
    origins: [origin({ slot: EDITOR, id: "o0" })],
    links: [fact(APP, "s3", "site", BODY), fact(PANEL, "s3", "site", panelPlacement)],
  });
  const sources = [source(EDITOR, "o0", ["s3"])];

  it("resolves a shared site id through the record that built the link", () => {
    // MUTATION: resolve by site id alone and this pair of cases collapses into one answer.
    expect(
      decide(
        sharedSite(UNPROVED),
        target(EDITOR, "o0", [at("s3", { slot: APP, site: "s3" })]),
        sources,
      ),
    ).toEqual(transferred(capturedSourceKey(sources[0]!)));
    expect(
      decide(
        sharedSite(UNPROVED),
        target(EDITOR, "o0", [at("s3", { slot: PANEL, site: "s3" })]),
        sources,
      ),
    ).toEqual(resetTo("ambiguous-origin"));
  });

  it("treats an unresolved link as the whole same-site group and fails closed", () => {
    expect(decide(sharedSite(UNPROVED), target(EDITOR, "o0", [at("s3")]), sources)).toEqual(
      resetTo("ambiguous-origin"),
    );
    expect(decide(sharedSite(BODY), target(EDITOR, "o0", [at("s3")]), sources)).toEqual(
      transferred(capturedSourceKey(sources[0]!)),
    );
  });

  it("fails closed when the record names a site the plan has no fact for", () => {
    expect(
      decide(
        sharedSite(BODY),
        target(EDITOR, "o0", [at("s3", { slot: APP, site: "s9" })]),
        sources,
      ),
    ).toEqual(resetTo("ambiguous-origin"));
  });

  it("fails closed when no fact denotes an unresolved link", () => {
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s4", "site", BODY)],
    };
    expect(decide(plan, target(EDITOR, "o0", [at("s3")]), sources)).toEqual(
      resetTo("ambiguous-origin"),
    );
  });

  it("fails closed when the record's fact does not denote the live link text", () => {
    // The fact says a bare site; the live link is a `For` row. Kinds disagree, so nothing is proved.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY)],
    };
    const chain = [at(forItemLink("s3", "a"), { slot: APP, site: "s3" })];
    expect(
      decide(plan, target(EDITOR, "o0", chain), [source(EDITOR, "o0", [forItemLink("s3", "a")])]),
    ).toEqual(resetTo("ambiguous-origin"));
  });

  it("matches a show fact on either branch", () => {
    // `ChainLinkFactV1` carries no branch, so one fact serves both.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "show", BODY)],
    };
    for (const branch of [true, false]) {
      const text = showLink("s3", branch);
      const chain = [at(text, { slot: APP, site: "s3" })];
      const live = [source(EDITOR, "o0", [text])];
      expect(decide(plan, target(EDITOR, "o0", chain), live)).toEqual(
        transferred(capturedSourceKey(live[0]!)),
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The join key's remapping half
// ---------------------------------------------------------------------------

describe("join key remapping", () => {
  const plan: SignalContinuityPlan = {
    origins: [
      origin({
        slot: EDITOR,
        id: "o1",
        predecessor: { kind: "preserved", originId: "o0", declarationSlot: PANEL },
      }),
    ],
    links: [fact(APP, "s3", "site", BODY)],
  };
  const live = target(EDITOR, "o1", [at("s3", { slot: APP, site: "s3" })]);

  it("joins on the predecessor's own slot and token, not the target's", () => {
    // MUTATION: key by the target's own coordinates and the first case resets while the second
    // wrongly transfers.
    const predecessorSide = [source(PANEL, "o0", ["s3"])];
    expect(decide(plan, live, predecessorSide)).toEqual(
      transferred(capturedSourceKey(predecessorSide[0]!)),
    );
    expect(decide(plan, live, [source(EDITOR, "o1", ["s3"])])).toEqual(resetTo("unmatched-source"));
  });

  it("finds a renamed site only after the captured chain is translated", () => {
    const renames: Pick<CurrentClientApplicationPlanV1, "renames"> = {
      renames: [
        {
          from: [{ kind: "site", site: "s3" }],
          to: [{ kind: "site", site: "s7" }],
          declarationSlot: APP,
        },
      ],
    };
    const liveOrigin = { declarationSlot: PANEL, originId: "o0", chain: [at("s3")] };
    const translated = capturedSourceOf(liveOrigin, renames, [])!;
    expect(translated.chain).toEqual(["s7"]);

    const successor: SignalContinuityPlan = {
      origins: plan.origins,
      links: [fact(APP, "s7", "site", BODY)],
    };
    const renamedTarget = target(EDITOR, "o1", [at("s7", { slot: APP, site: "s7" })]);
    expect(decide(successor, renamedTarget, [translated])).toEqual(
      transferred(capturedSourceKey(translated)),
    );
    expect(
      decide(successor, renamedTarget, [capturedSourceOf(liveOrigin, undefined, [])!]),
    ).toEqual(resetTo("unmatched-source"));
  });

  it("keeps a row key when a for site is renamed", () => {
    const renames: Pick<CurrentClientApplicationPlanV1, "renames"> = {
      renames: [
        {
          from: [{ kind: "for", site: "s3" }],
          to: [{ kind: "for", site: "s8" }],
          declarationSlot: APP,
        },
      ],
    };
    const liveOrigin = {
      declarationSlot: PANEL,
      originId: "o0",
      chain: [at(forItemLink("s3", "a"))],
    };
    expect(capturedSourceOf(liveOrigin, renames, [])!.chain).toEqual([forItemLink("s8", "a")]);
  });

  it("keeps an unaffected chain as it is", () => {
    const liveOrigin = { declarationSlot: PANEL, originId: "o0", chain: [at("s3")] };
    expect(capturedSourceOf(liveOrigin, { renames: [] }, [])!.chain).toEqual(["s3"]);
    expect(capturedSourceOf(liveOrigin, undefined, [])!.chain).toEqual(["s3"]);
  });
});

// ---------------------------------------------------------------------------
// Signal-plan chain moves: the translation a rename cannot express
// ---------------------------------------------------------------------------

describe("chain move translation", () => {
  const sitePattern = (id: string) => ({ kind: "site" as const, site: id });
  const forPattern = (id: string) => ({ kind: "for" as const, site: id });
  const showPattern = (id: string, branch: boolean) => ({
    kind: "show" as const,
    site: id,
    branch,
  });
  const rename = (
    from: CurrentClientApplicationPlanV1["renames"][number]["from"],
    to: CurrentClientApplicationPlanV1["renames"][number]["to"],
  ): CurrentClientApplicationPlanV1["renames"][number] => ({ from, to, declarationSlot: APP });

  it("translates a wrap by appending the wrapped placement's own link", () => {
    const move: ChainMoveV1 = {
      from: [sitePattern("s3")],
      to: [sitePattern("s3"), sitePattern("s4")],
    };
    expect(translateSourceChain(["s3"], [], [move])).toEqual(["s3", "s4"]);
    // Links past the matched prefix are copied verbatim, so a chain that continues
    // BELOW the moved placement moves with it.
    expect(translateSourceChain(["s3", "s9"], [], [move])).toEqual(["s3", "s4", "s9"]);
  });

  it("translates an unwrap by dropping the removed site link", () => {
    const move: ChainMoveV1 = {
      from: [sitePattern("s3"), sitePattern("s4")],
      to: [sitePattern("s4")],
    };
    expect(translateSourceChain(["s3", "s4"], [], [move])).toEqual(["s4"]);
  });

  it("carries each row key to the k-th dynamic link of the successor path", () => {
    // A wrap INSIDE a keyed row: the `for` link keeps `[row-a]`, and the inserted
    // `site` link is spelled from the plan alone.
    const move: ChainMoveV1 = {
      from: [forPattern("s4"), sitePattern("s6")],
      to: [forPattern("s4"), sitePattern("s6"), sitePattern("s7")],
    };
    expect(translateSourceChain([forItemLink("s4", "row-a"), "s6"], [], [move])).toEqual([
      forItemLink("s4", "row-a"),
      "s6",
      "s7",
    ]);

    // Two dynamic links, and a plain `site` link removed between them: the k-th
    // key stays with the k-th dynamic link even though the positions shifted.
    const nested: ChainMoveV1 = {
      from: [forPattern("s1"), sitePattern("s2"), forPattern("s3")],
      to: [forPattern("s1"), forPattern("s3")],
    };
    expect(
      translateSourceChain(
        [forItemLink("s1", "outer"), "s2", forItemLink("s3", "inner")],
        [],
        [nested],
      ),
    ).toEqual([forItemLink("s1", "outer"), forItemLink("s3", "inner")]);

    // An ordinal is carried the same way, and a `show` link is spelled from the
    // plan's own branch bit rather than from the live text.
    const ordinal: ChainMoveV1 = {
      from: [{ kind: "index", site: "s1" }, sitePattern("s5")],
      to: [showPattern("s0", true), { kind: "index", site: "s1" }, sitePattern("s5")],
    };
    expect(translateSourceChain([indexLink("s1" as SiteId, 2), "s5"], [], [ordinal])).toEqual([
      showLink("s0" as SiteId, true),
      indexLink("s1" as SiteId, 2),
      "s5",
    ]);
  });

  it("applies the longest matching prefix whether it is a rename or a move", () => {
    const outerMove: ChainMoveV1 = {
      from: [sitePattern("s3")],
      to: [sitePattern("s2"), sitePattern("s3")],
    };
    const innerRename = rename(
      [sitePattern("s3"), sitePattern("s4")],
      [sitePattern("s3"), sitePattern("s7")],
    );
    // The rename's `from` is longer, so it wins over the move for this chain...
    expect(translateSourceChain(["s3", "s4"], [innerRename], [outerMove])).toEqual(["s3", "s7"]);
    // ...and the move still owns the chain the rename does not match.
    expect(translateSourceChain(["s3", "s8"], [innerRename], [outerMove])).toEqual([
      "s2",
      "s3",
      "s8",
    ]);
    // The reverse nesting: the move is longer and wins over the rename.
    const outerRename = rename([sitePattern("s3")], [sitePattern("s5")]);
    const innerMove: ChainMoveV1 = {
      from: [sitePattern("s3"), sitePattern("s4")],
      to: [sitePattern("s3"), sitePattern("s4"), sitePattern("s6")],
    };
    expect(translateSourceChain(["s3", "s4"], [outerRename], [innerMove])).toEqual([
      "s3",
      "s4",
      "s6",
    ]);
  });

  it("leaves a chain no row matches exactly as it is", () => {
    const move: ChainMoveV1 = {
      from: [sitePattern("s3")],
      to: [sitePattern("s3"), sitePattern("s4")],
    };
    const chain = ["s9", "s3"];
    // A move is a PREFIX pattern: `s3` deeper in the chain is a different place.
    expect(translateSourceChain(chain, [], [move])).toBe(chain);
    expect(translateSourceChain(chain, [], [])).toBe(chain);
  });

  it("transfers the wrapped editor once the move is applied", () => {
    // The wrapper case end to end: `<Editor />` at `s3` becomes `<Card><Editor /></Card>`
    // at `s3/s4`, and Card is proved read-once.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY), fact(APP, "s4", "site", children(true))],
    };
    const moves: readonly ChainMoveV1[] = [
      { from: [sitePattern("s3")], to: [sitePattern("s3"), sitePattern("s4")] },
    ];
    const live = target(EDITOR, "o0", [
      at("s3", { slot: APP, site: "s3" }),
      at("s4", { slot: APP, site: "s4" }),
    ]);
    const captured = capturedSourceOf(
      { declarationSlot: EDITOR, originId: "o0", chain: [at("s3")] },
      undefined,
      moves,
    )!;
    expect(captured.chain).toEqual(["s3", "s4"]);
    expect(decide(plan, live, [captured])).toEqual(transferred(capturedSourceKey(captured)));

    // MUTATION: without the move the same source is filed under `s3` and nothing joins.
    const untranslated = capturedSourceOf(
      { declarationSlot: EDITOR, originId: "o0", chain: [at("s3")] },
      undefined,
      [],
    )!;
    expect(decide(plan, live, [untranslated])).toEqual(resetTo("unmatched-source"));
  });

  it("still resets when the move lands in an unproved receiver", () => {
    // The single-shot check runs on the TARGET chain, so wrapping into a receiver
    // that reads `props.children` twice resets even though the chain translated.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY), fact(APP, "s4", "site", children(false))],
    };
    const moves: readonly ChainMoveV1[] = [
      { from: [sitePattern("s3")], to: [sitePattern("s3"), sitePattern("s4")] },
    ];
    const live = target(EDITOR, "o0", [
      at("s3", { slot: APP, site: "s3" }),
      at("s4", { slot: APP, site: "s4" }),
    ]);
    const captured = capturedSourceOf(
      { declarationSlot: EDITOR, originId: "o0", chain: [at("s3")] },
      undefined,
      moves,
    )!;
    expect(captured.chain).toEqual(["s3", "s4"]);
    expect(decide(plan, live, [captured])).toEqual(resetTo("ambiguous-origin"));
  });

  it("drops a retired source instead of leaving it under its own chain text", () => {
    // WHY RETIREMENT EXISTS. One editor at `s3`; the edit adds a second bare one above it, so the
    // successor's `s3` is the NEW editor. Nothing pairs, and an untranslated source would sit under
    // `s3` and be handed straight to it.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY)],
    };
    const retired: readonly ChainMoveV1[] = [{ from: [sitePattern("s3")], to: null }];
    const live = target(EDITOR, "o0", [at("s3", { slot: APP, site: "s3" })]);
    const liveOrigin = { declarationSlot: EDITOR, originId: "o0", chain: [at("s3")] };

    expect(translateSourceChain(["s3"], [], retired)).toBeNull();
    expect(capturedSourceOf(liveOrigin, undefined, retired)).toBeNull();
    // A retired prefix retires everything beneath it, because the row is a PREFIX pattern.
    expect(translateSourceChain(["s3", "s7"], [], retired)).toBeNull();
    // MUTATION: without the retirement the captured value is filed under `s3` and transfers into
    // the successor placement that happens to be spelled `s3`.
    const untranslated = capturedSourceOf(liveOrigin, undefined, [])!;
    expect(decide(plan, live, [untranslated])).toEqual(
      transferred(capturedSourceKey(untranslated)),
    );
  });

  it("decides a retirement against a translation by the same longest-prefix rule", () => {
    const retireOuter: ChainMoveV1 = { from: [sitePattern("s3")], to: null };
    const moveInner: ChainMoveV1 = {
      from: [sitePattern("s3"), sitePattern("s4")],
      to: [sitePattern("s3"), sitePattern("s4"), sitePattern("s5")],
    };
    // The longer row wins, whichever kind it is: the inner placement survived the edit that
    // retired its outer sibling...
    expect(translateSourceChain(["s3", "s4"], [], [retireOuter, moveInner])).toEqual([
      "s3",
      "s4",
      "s5",
    ]);
    // ...and a chain the inner row does not match still falls to the retirement.
    expect(translateSourceChain(["s3", "s9"], [], [retireOuter, moveInner])).toBeNull();

    // The reverse nesting, and against a rename too: a more specific retirement beats both.
    const moveOuter: ChainMoveV1 = {
      from: [sitePattern("s3")],
      to: [sitePattern("s2"), sitePattern("s3")],
    };
    const retireInner: ChainMoveV1 = { from: [sitePattern("s3"), sitePattern("s4")], to: null };
    expect(translateSourceChain(["s3", "s4"], [], [moveOuter, retireInner])).toBeNull();
    expect(translateSourceChain(["s3", "s8"], [], [moveOuter, retireInner])).toEqual([
      "s2",
      "s3",
      "s8",
    ]);
    expect(
      translateSourceChain(
        ["s3", "s4"],
        [rename([sitePattern("s3")], [sitePattern("s5")])],
        [retireInner],
      ),
    ).toBeNull();
  });

  it("collapses two sources translated onto one target chain", () => {
    // Two live editors under two predecessor placements that both move onto the
    // successor's one chain: the matcher counts two and refuses, as it already does.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0" })],
      links: [fact(APP, "s3", "site", BODY), fact(APP, "s4", "site", children(true))],
    };
    const moves: readonly ChainMoveV1[] = [
      { from: [sitePattern("s3")], to: [sitePattern("s3"), sitePattern("s4")] },
      { from: [sitePattern("s8")], to: [sitePattern("s3"), sitePattern("s4")] },
    ];
    const live = target(EDITOR, "o0", [
      at("s3", { slot: APP, site: "s3" }),
      at("s4", { slot: APP, site: "s4" }),
    ]);
    const sources = [["s3"], ["s8"]].map((chain) =>
      capturedSourceOf(
        { declarationSlot: EDITOR, originId: "o0", chain: chain.map((t) => at(t)) },
        undefined,
        moves,
      )!,
    );
    expect(sources.map((row) => row.chain)).toEqual([
      ["s3", "s4"],
      ["s3", "s4"],
    ]);
    expect(decide(plan, live, sources)).toEqual(resetTo("non-bijective-origin"));
  });
});

// ---------------------------------------------------------------------------
// The closed KST_SIGNAL_STATE_REINITIALIZED reason list and the R5 contradiction
// ---------------------------------------------------------------------------

describe("reset reasons", () => {
  const links = [fact(APP, "s3", "site", BODY)];
  const chain = [at("s3", { slot: APP, site: "s3" })];
  const sources = [source(EDITOR, "o0", ["s3"])];

  it("reports a token absent from the plan as an untagged creation", () => {
    expect(decide({ origins: [], links }, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("untagged-creation"),
    );
  });

  it("reports a token from another declaration slot as an untagged creation", () => {
    // MUTATION: look the origin up by token alone and this becomes a transfer of Panel's draft
    // into Editor's signal.
    const plan: SignalContinuityPlan = { origins: [origin({ slot: PANEL, id: "o0" })], links };
    expect(decide(plan, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("untagged-creation"),
    );
  });

  it("returns the daemon's own reason unchanged", () => {
    // All five `predecessor.kind: "none"` reasons pass through. `retained-chain-reset` has no
    // producer today - the derivation is direct-only, so no composed link can break - but the
    // matcher must not rewrite it if one ever arrives.
    const reasons = [
      "unmatched-target",
      "explicit-policy-reset",
      "kind-incompatible",
      "state-incompatible",
      "retained-chain-reset",
    ] as const;
    for (const reason of reasons) {
      const plan: SignalContinuityPlan = {
        origins: [origin({ slot: EDITOR, id: "o0", predecessor: { kind: "none", reason } })],
        links,
      };
      expect(decide(plan, target(EDITOR, "o0", chain), sources)).toEqual(resetTo(reason));
    }
  });

  it("resets a non-transferable origin as kind-incompatible", () => {
    // MUTATION: drop the `transferable` gate and a writable computed's argument receives a value.
    const plan: SignalContinuityPlan = {
      origins: [origin({ slot: EDITOR, id: "o0", transferable: false })],
      links,
    };
    expect(decide(plan, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("kind-incompatible"),
    );
  });

  it("prefers the daemon's reason over the transferable gate", () => {
    const plan: SignalContinuityPlan = {
      origins: [
        origin({
          slot: EDITOR,
          id: "o0",
          transferable: false,
          predecessor: { kind: "none", reason: "state-incompatible" },
        }),
      ],
      links,
    };
    expect(decide(plan, target(EDITOR, "o0", chain), sources)).toEqual(
      resetTo("state-incompatible"),
    );
  });

  it("reports a second claimant of a claimed key as a contradiction, never a reset", () => {
    // MUTATION: drop the claimed check and the twin receives the same draft a second time.
    const plan: SignalContinuityPlan = { origins: [origin({ slot: EDITOR, id: "o0" })], links };
    const key = capturedSourceKey(sources[0]!);
    expect(decide(plan, target(EDITOR, "o0", chain), sources, new Set([key]))).toEqual({
      kind: "contradiction",
      sourceKey: key,
    });
  });
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe("determinism", () => {
  const plan: SignalContinuityPlan = {
    origins: [origin({ slot: EDITOR, id: "o0" })],
    links: [fact(APP, "s3", "for", BODY), fact(APP, "s4", "site", BODY)],
  };
  const chainFor = (key: string) => [forItemLink("s3", key), "s4"];
  const live = (key: string) =>
    target(EDITOR, "o0", [
      at(forItemLink("s3", key), { slot: APP, site: "s3" }),
      at("s4", { slot: APP, site: "s4" }),
    ]);

  const permutations = <T>(items: readonly T[]): readonly (readonly T[])[] => {
    if (items.length <= 1) return [items];
    return items.flatMap((item, index) =>
      permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
        item,
        ...rest,
      ]),
    );
  };

  it("does not depend on the order of the captured sources", () => {
    const sources = ["a", "b", "c"].map((key) => source(EDITOR, "o0", chainFor(key)));
    const expected = decide(plan, live("b"), sources);
    expect(expected).toEqual(transferred(capturedSourceKey(sources[1]!)));
    for (const order of permutations(sources)) {
      expect(decide(plan, live("b"), order)).toEqual(expected);
    }
  });

  it("refuses a duplicated key in every order, with no positional tie-break", () => {
    const sources = [
      source(EDITOR, "o0", chainFor("a")),
      source(EDITOR, "o0", chainFor("a")),
      source(EDITOR, "o0", chainFor("b")),
    ];
    for (const order of permutations(sources)) {
      expect(decide(plan, live("a"), order)).toEqual(resetTo("non-bijective-origin"));
    }
  });
});
