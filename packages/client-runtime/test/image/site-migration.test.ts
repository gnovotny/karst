import { describe, expect, it } from "vitest";

import {
  siteOccupancyKey,
  type CurrentClientApplicationPlanV1,
  type SiteOccupancyKey,
  type SlotId,
} from "@karst/atlas";

import {
  createMigrationJournal,
  matchSiteLink,
  planSiteMigration,
  rewriteChain,
  rewriteSiteOccupancyKey,
} from "../../src/image/site-migration";

type PlanOps = Pick<CurrentClientApplicationPlanV1, "renames" | "disposals">;

const DECL: SlotId = "app/main.tsx#App";
const ROW: SlotId = "app/main.tsx#Row";

function roster(parts: Partial<PlanOps> = {}): PlanOps {
  return { renames: [], disposals: [], ...parts };
}

describe("site link matching", () => {
  it("matches each link kind by shape and never by string prefix", () => {
    // `s3` string-prefixes `s31` and `s3o1`, and that is exactly the
    // confusion a naive prefix replacement would make.
    expect(matchSiteLink("s3", { kind: "site", site: "s3" })).toBe(true);
    expect(matchSiteLink("s31", { kind: "site", site: "s3" })).toBe(false);
    expect(matchSiteLink("s3o1", { kind: "site", site: "s3" })).toBe(false);

    expect(matchSiteLink("show:s3:t", { kind: "show", site: "s3", branch: true })).toBe(true);
    expect(matchSiteLink("show:s3:t", { kind: "show", site: "s3", branch: false })).toBe(false);
    expect(matchSiteLink("show:s31:t", { kind: "show", site: "s3", branch: true })).toBe(false);

    expect(matchSiteLink("s3[42]", { kind: "for", site: "s3" })).toBe(true);
    expect(matchSiteLink("s3[%o7]", { kind: "for", site: "s3" })).toBe(true);
    expect(matchSiteLink("s3", { kind: "for", site: "s3" })).toBe(false);
    expect(matchSiteLink("s31[42]", { kind: "for", site: "s3" })).toBe(false);

    expect(matchSiteLink("s3#7", { kind: "index", site: "s3" })).toBe(true);
    expect(matchSiteLink("s3#", { kind: "index", site: "s3" })).toBe(false);
    expect(matchSiteLink("s3#x", { kind: "index", site: "s3" })).toBe(false);
    // A `for` link is not an `index` link and vice versa: a kind change is a remount.
    expect(matchSiteLink("s3[7]", { kind: "index", site: "s3" })).toBe(false);
  });
});

describe("chain rewriting", () => {
  it("swaps the site token, keeps every runtime tail, and copies the suffix verbatim", () => {
    const r = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [
            { kind: "site", site: "s0" },
            { kind: "for", site: "s1" },
          ],
          to: [
            { kind: "site", site: "s0" },
            { kind: "for", site: "s2" },
          ],
        },
      ],
    });
    const next = rewriteChain(["s0", "s1[42]", "show:s9:t"], r);
    expect(next).toEqual(["s0", "s2[42]", "show:s9:t"]);
    expect(Object.isFrozen(next)).toBe(true);
  });

  it("returns undefined when the path is not anchored at index 0 or the kind differs", () => {
    const r = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [{ kind: "for", site: "s1" }],
          to: [{ kind: "for", site: "s2" }],
        },
      ],
    });
    // The same segment text one level in belongs to a DIFFERENT declaration's ordinal space.
    expect(rewriteChain(["s0", "s1[42]"], r)).toBeUndefined();
    // Right site, wrong kind.
    expect(rewriteChain(["s1#3"], r)).toBeUndefined();
    // Shorter than the path.
    expect(rewriteChain([], r)).toBeUndefined();
    // No rename at all is the ordinary case and must stay allocation-free.
    expect(rewriteChain(["s1[42]"], roster())).toBeUndefined();
  });

  it("applies the LONGEST matching rename when renames nest", () => {
    // Nested renames are ordinary, not malformed. Inserting one element above a component
    // renumbers the component's own site AND every site inside it, so an outer and an inner rename
    // are both required and the outer `from` necessarily prefixes the inner one. Both chains are
    // live: body-level occupancy keys on the parent site link alone; a `<For>` row's occupancy is one deeper.
    const rows: PlanOps["renames"] = [
      {
        declarationSlot: DECL,
        from: [{ kind: "site", site: "s0" }],
        to: [{ kind: "site", site: "s1" }],
      },
      {
        declarationSlot: DECL,
        from: [
          { kind: "site", site: "s0" },
          { kind: "for", site: "s1" },
        ],
        to: [
          { kind: "site", site: "s1" },
          { kind: "for", site: "s2" },
        ],
      },
    ];
    const r = roster({ renames: rows });

    // The shallow chain takes the outer rule; the deep one takes the inner. Taking the FIRST match
    // would rewrite the deep chain as `["s1", "s1[42]"]` and land it on a key nothing claims.
    expect(rewriteChain(["s0"], r)).toEqual(["s1"]);
    expect(rewriteChain(["s0", "s1[42]"], r)).toEqual(["s1", "s2[42]"]);
    // ...and the answer does not depend on the roster's array order.
    expect(rewriteChain(["s0", "s1[42]"], roster({ renames: [...rows].reverse() }))).toEqual([
      "s1",
      "s2[42]",
    ]);
  });

  it("agrees with rewriting outer-then-inner, which is the producer's nesting guarantee", () => {
    // The producer guarantees an outer rename's `to` is the matching prefix of the inner rename's
    // `to`. That is what makes one longest-match pass equivalent to composing the two, so it is
    // asserted here rather than assumed silently.
    const outer: PlanOps["renames"][number] = {
      declarationSlot: DECL,
      from: [{ kind: "site", site: "s0" }],
      to: [{ kind: "site", site: "s1" }],
    };
    const inner: PlanOps["renames"][number] = {
      declarationSlot: DECL,
      from: [
        { kind: "site", site: "s0" },
        { kind: "show", site: "s3", branch: true },
      ],
      to: [
        { kind: "site", site: "s1" },
        { kind: "show", site: "s4", branch: true },
      ],
    };
    expect(inner.to.slice(0, outer.to.length)).toEqual(outer.to);

    const chain = ["s0", "show:s3:t", "s9[x]"];
    const oneShot = rewriteChain(chain, roster({ renames: [outer, inner] }));

    // Outer first, then the inner rule restated against the chain the outer pass produced. It only
    // still matches because `inner.to` starts with `outer.to`.
    const afterOuter = rewriteChain(chain, roster({ renames: [outer] }))!;
    const stepByStep = rewriteChain(
      afterOuter,
      roster({
        renames: [
          {
            declarationSlot: DECL,
            from: [...outer.to, ...inner.from.slice(outer.from.length)],
            to: inner.to,
          },
        ],
      }),
    );

    expect(afterOuter).toEqual(["s1", "show:s3:t", "s9[x]"]);
    expect(oneShot).toEqual(["s1", "show:s4:t", "s9[x]"]);
    expect(stepByStep).toEqual(oneShot);
  });

  it("maps a minted row-identity link with the ordinary `for` pattern, not a fifth kind", () => {
    // `forItemLink(site, { identity })` is a `for` link with a `%o`-marked tail (#928); it is NOT
    // a fifth link spelling and needs no fifth `SiteLinkPattern` kind. The producer mints
    // `{ kind: "for" }` for that site - `identity-transform.ts`'s `forKind` returns "for" when
    // `keyed` is absent - and the tail travels through untouched like any other row key. A
    // spelling no pattern matched would be a silent correspondence gap: the subtree would quietly
    // reset on the first insertion above it.
    const r = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [{ kind: "for", site: "s4" }],
          to: [{ kind: "for", site: "s5" }],
        },
      ],
    });
    expect(matchSiteLink("s4[%o7]", { kind: "for", site: "s4" })).toBe(true);
    expect(rewriteChain(["s4[%o7]", "s9"], r)).toEqual(["s5[%o7]", "s9"]);
    expect(rewriteSiteOccupancyKey(siteOccupancyKey(ROW, "draft", ["s4[%o7]"]), r)).toBe(
      siteOccupancyKey(ROW, "draft", ["s5[%o7]"]),
    );
  });

  it("splits occupancy at the first @, so a row key containing @ survives", () => {
    // Host/child occupancy still uses `def#binder@chain`. `escapeForItemKey` escapes only `%`,
    // `]`, `[` and `/`, so `@` reaches the chain tail intact.
    const r = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [
            { kind: "site", site: "s0" },
            { kind: "for", site: "s1" },
          ],
          to: [
            { kind: "site", site: "s0" },
            { kind: "for", site: "s2" },
          ],
        },
      ],
    });
    expect(
      rewriteSiteOccupancyKey(siteOccupancyKey(ROW, "draft", ["s0", "s1[ada@example.com]"]), r),
    ).toBe(siteOccupancyKey(ROW, "draft", ["s0", "s2[ada@example.com]"]));
    // A body-level occupancy key has an empty chain and matches nothing.
    expect(rewriteSiteOccupancyKey(siteOccupancyKey(ROW, "draft", []), r)).toBeUndefined();
    expect(rewriteSiteOccupancyKey("not-an-occupancy-key" as SiteOccupancyKey, r)).toBeUndefined();
  });

  it("gives host and child owners the same chain rewrite without a second traversal", () => {
    const r = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [{ kind: "show", site: "s1", branch: true }],
          to: [{ kind: "show", site: "s4", branch: true }],
        },
      ],
    });
    const chain = ["show:s1:t", "s7[x]"];
    expect(rewriteChain(chain, r)).toEqual(["show:s4:t", "s7[x]"]);
    expect(rewriteSiteOccupancyKey(siteOccupancyKey(ROW, "draft", chain), r)).toBe(
      siteOccupancyKey(ROW, "draft", ["show:s4:t", "s7[x]"]),
    );
    // An untouched chain is allocation-free; occupancy keeps the original key.
    expect(rewriteChain(["s9"], r)).toBeUndefined();
    expect(siteOccupancyKey(ROW, "draft", ["s9"])).toBe(`${ROW}#draft@s9`);
  });
});

describe("planSiteMigration", () => {
  const draft42 = siteOccupancyKey(ROW, "draft", ["s0", "s1[42]"]);
  const draft7 = siteOccupancyKey(ROW, "draft", ["s0", "s1[7]"]);
  const note = siteOccupancyKey(ROW, "note", ["s4"]);
  const gone = siteOccupancyKey(ROW, "gone", ["show:s6:t"]);
  const occupancy = (): readonly SiteOccupancyKey[] => [draft42, draft7, note, gone];

  const migrating = roster({
    renames: [
      {
        declarationSlot: DECL,
        from: [
          { kind: "site", site: "s0" },
          { kind: "for", site: "s1" },
        ],
        to: [
          { kind: "site", site: "s0" },
          { kind: "for", site: "s2" },
        ],
      },
    ],
    disposals: [{ declarationSlot: DECL, path: [{ kind: "show", site: "s6", branch: true }] }],
  });

  it("moves renamed occupancy, drops disposed keys, and leaves untouched keys unmoved", () => {
    const plan = planSiteMigration(migrating, occupancy());

    expect(plan.moves).toEqual([
      { from: draft42, to: siteOccupancyKey(ROW, "draft", ["s0", "s2[42]"]) },
      { from: draft7, to: siteOccupancyKey(ROW, "draft", ["s0", "s2[7]"]) },
    ]);
    expect(plan.disposed).toEqual([gone]);
    expect(plan.refusals).toEqual([]);
    expect(plan.collisions).toEqual([]);
    expect(plan.moves.some((move) => move.from === note || move.to === note)).toBe(false);
  });

  it("sorts moves and disposals so the producer comparison is an equality", () => {
    const plan = planSiteMigration(migrating, occupancy());
    expect(plan.moves).toEqual([
      { from: draft42, to: siteOccupancyKey(ROW, "draft", ["s0", "s2[42]"]) },
      { from: draft7, to: siteOccupancyKey(ROW, "draft", ["s0", "s2[7]"]) },
    ]);
    expect([...plan.moves].map((m) => m.from)).toEqual([...plan.moves].map((m) => m.from).sort());
    expect(Object.isFrozen(plan.moves)).toBe(true);
    expect(Object.isFrozen(plan.disposed)).toBe(true);
  });

  it("disposes a whole subtree from one prefix path, not just the chain equal to it", () => {
    // A removed `<For>` emits `s4` and `s4[]` and emits NOTHING for the sites written inside it.
    // The prefix is the coverage: occupancy nested three links under a removed row must go with
    // it, or the patch keeps identity for a subtree that no longer exists.
    const deep = siteOccupancyKey(ROW, "draft", ["s4[7]", "show:s5:t", "s6"]);
    const fallback = siteOccupancyKey(ROW, "empty", ["s4"]);
    const unrelated = siteOccupancyKey(ROW, "other", ["s40[7]"]);
    const plan = planSiteMigration(
      roster({
        disposals: [
          { declarationSlot: DECL, path: [{ kind: "for", site: "s4" }] },
          { declarationSlot: DECL, path: [{ kind: "site", site: "s4" }] },
        ],
      }),
      [deep, fallback, unrelated],
    );

    expect(plan.disposed).toEqual([deep, fallback]);
    expect(plan.moves).toEqual([]);
    // `s40` is a different site that `s4` merely string-prefixes.
    expect(plan.disposed.includes(unrelated)).toBe(false);
  });

  it("refuses to merge two live occupancy keys onto one destination", () => {
    // A second write to one destination would keep one occupant and drop the other, while
    // `moves` still reported both migrations as having succeeded. The collision list is the
    // no-data-loss guard host and child apply also consult.
    const first = siteOccupancyKey(ROW, "draft", ["s1"]);
    const second = siteOccupancyKey(ROW, "draft", ["s2"]);
    const convergent = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s3" }],
        },
        {
          declarationSlot: DECL,
          from: [{ kind: "site", site: "s2" }],
          to: [{ kind: "site", site: "s3" }],
        },
      ],
    });
    const plan = planSiteMigration(convergent, [first, second]);

    expect(plan.collisions).toEqual([
      { from: first, to: siteOccupancyKey(ROW, "draft", ["s3"]) },
      { from: second, to: siteOccupancyKey(ROW, "draft", ["s3"]) },
    ]);
    expect(Object.isFrozen(plan.collisions)).toBe(true);
    expect(plan.collisions.map((row) => row.from)).toEqual(
      [...plan.collisions].map((row) => row.from).sort(),
    );
  });

  it("flags a rename onto a live key that is not itself renamed away, and only that", () => {
    const moving = siteOccupancyKey(ROW, "draft", ["s1"]);
    const sitting = siteOccupancyKey(ROW, "draft", ["s2"]);
    const live = [moving, sitting];
    // `s1 -> s2` while `s2` stays put: two occupants would claim one identity.
    expect(
      planSiteMigration(
        roster({
          renames: [
            {
              declarationSlot: DECL,
              from: [{ kind: "site", site: "s1" }],
              to: [{ kind: "site", site: "s2" }],
            },
          ],
        }),
        live,
      ).collisions,
    ).toEqual([{ from: moving, to: sitting }]);

    // A CHAIN of renames is not a collision: `s2` has moved away by the time `s1` arrives. Without
    // the `movedAway` half, every ordinary renumbering shift would refuse.
    const chained = planSiteMigration(
      roster({
        renames: [
          {
            declarationSlot: DECL,
            from: [{ kind: "site", site: "s1" }],
            to: [{ kind: "site", site: "s2" }],
          },
          {
            declarationSlot: DECL,
            from: [{ kind: "site", site: "s2" }],
            to: [{ kind: "site", site: "s3" }],
          },
        ],
      }),
      live,
    );
    expect(chained.collisions).toEqual([]);
    expect(chained.moves).toEqual([
      { from: moving, to: sitting },
      { from: sitting, to: siteOccupancyKey(ROW, "draft", ["s3"]) },
    ]);
  });

  it("treats extra occupancy at the destination as a live collision", () => {
    const moving = siteOccupancyKey(ROW, "draft", ["s1"]);
    const heldTarget = siteOccupancyKey(ROW, "draft", ["s2"]);
    const rename = roster({
      renames: [
        {
          declarationSlot: DECL,
          from: [{ kind: "site", site: "s1" }],
          to: [{ kind: "site", site: "s2" }],
        },
      ],
    });
    expect(planSiteMigration(rename, [moving]).collisions).toEqual([]);
    expect(planSiteMigration(rename, [moving, heldTarget]).collisions).toEqual([
      { from: moving, to: heldTarget },
    ]);
  });

  it("does not treat a rename onto a key this plan disposes as a collision", () => {
    const leaving = siteOccupancyKey(ROW, "draft", ["s1"]);
    const shifting = siteOccupancyKey(ROW, "draft", ["s2"]);
    const plan = planSiteMigration(
      roster({
        disposals: [{ declarationSlot: DECL, path: [{ kind: "site", site: "s1" }] }],
        renames: [
          {
            declarationSlot: DECL,
            from: [{ kind: "site", site: "s2" }],
            to: [{ kind: "site", site: "s1" }],
          },
        ],
      }),
      [leaving, shifting],
    );
    expect(plan.collisions).toEqual([]);
    expect(plan.disposed).toEqual([leaving]);
    expect(plan.moves).toEqual([{ from: shifting, to: leaving }]);
  });

  it("is a no-op on an empty roster and on rows that match nothing live", () => {
    const live = occupancy();
    const plan = planSiteMigration(
      roster({
        renames: [
          {
            declarationSlot: DECL,
            from: [{ kind: "index", site: "s99" }],
            to: [{ kind: "index", site: "s98" }],
          },
        ],
      }),
      live,
    );
    // A roster row matching nothing live is not an error - it has no subtree to lose.
    expect(plan.moves).toEqual([]);
    expect(plan.disposed).toEqual([]);
    expect(plan.refusals).toEqual([]);
    expect(plan.collisions).toEqual([]);
  });
});

describe("migration journal rollback", () => {
  it("attempts every revert and park restore even if one throws, then refuses a second close", () => {
    const journal = createMigrationJournal();
    const log: string[] = [];
    journal.move(() => {
      log.push("revert-m1");
    });
    journal.move(() => {
      log.push("revert-m2");
      throw new Error("revert-m2 boom");
    });
    journal.park(
      () => {
        log.push("restore-p");
      },
      () => {
        log.push("commit-p");
      },
    );
    journal.move(() => {
      log.push("revert-m3");
    });
    let thrown: unknown;
    try {
      journal.rollback();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("revert-m2 boom");
    expect(log).toEqual(["revert-m3", "restore-p", "revert-m2", "revert-m1"]);
    expect(() => journal.rollback()).toThrow("revert-m2 boom");
    journal.commit();
    expect(log).toEqual(["revert-m3", "restore-p", "revert-m2", "revert-m1"]);
  });

  it("does not swallow a failed rollback on a later restoreLastGood retry", () => {
    const journal = createMigrationJournal();
    const log: string[] = [];
    journal.park(
      () => {
        log.push("restore-early");
        throw new Error("restore-early boom");
      },
      () => {
        log.push("commit-early");
      },
    );
    journal.park(
      () => {
        log.push("restore-later");
      },
      () => {
        log.push("commit-later");
      },
    );
    expect(() => journal.rollback()).toThrow("restore-early boom");
    expect(log).toEqual(["restore-later", "restore-early"]);
    expect(() => journal.rollback()).toThrow("restore-early boom");
    journal.commit();
    expect(log).toEqual(["restore-later", "restore-early"]);
  });
});

describe("migration journal commit", () => {
  it("attempts every parked commit even if one throws, then refuses a second close", () => {
    const journal = createMigrationJournal();
    const log: string[] = [];
    journal.park(
      () => {
        log.push("restore-p1");
      },
      () => {
        log.push("commit-p1");
        throw new Error("commit-p1 boom");
      },
    );
    journal.move(() => {
      log.push("revert-m");
    });
    journal.park(
      () => {
        log.push("restore-p2");
      },
      () => {
        log.push("commit-p2");
      },
    );
    let thrown: unknown;
    try {
      journal.commit();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("commit-p1 boom");
    expect(log).toEqual(["commit-p1", "commit-p2"]);
    journal.commit();
    journal.rollback();
    expect(log).toEqual(["commit-p1", "commit-p2"]);
  });
});
