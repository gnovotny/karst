import { describe, expect, it } from "vitest";

import {
  RUNTIME_SIGNAL_PLAN_MAX_MOVES,
  asReleaseImageId,
  certifiedSourceTargetV1,
  emptyRuntimeSignalPlanV1,
  isSingleShotLink,
  runtimeSignalPlanV1,
  type ChainLinkFactV1,
  type ChainMoveV1,
  type RuntimeSignalPlanV1,
  type SignalOriginV1,
  type UntaggedCreationV1,
} from "../src/index";

const hex = (byte: string) => byte.repeat(32);
const target = certifiedSourceTargetV1({
  revision: 1,
  head: {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${hex("1")}`,
  },
  acceptedRevisionId: `apr2_b3:${hex("2")}`,
  acceptedTransitionId: `apt3_b3:${hex("3")}`,
  rosterId: `b3:${hex("4")}`,
});
const successorTarget = certifiedSourceTargetV1({
  ...target,
  head: { ...target.head, seq: 1 },
  correspondenceId: `pci1_b3:${hex("7")}`,
});

const declaration = {
  rosterId: successorTarget.rosterId,
  ref: {
    container: { kind: "module" as const, modulePath: "src/App.tsx" },
    siteId: "s0",
  },
};

const imageId = asReleaseImageId(`b3:${hex("5")}`);
const predecessorImageId = asReleaseImageId(`b3:${hex("6")}`);

function baseOrigin(): SignalOriginV1 {
  return {
    originId: "count",
    declarationSlot: "src/App.tsx#App",
    declaration,
    fingerprint: `b3:${hex("f")}`,
    transferable: true,
    predecessor: {
      kind: "preserved",
      originId: "count",
      declarationSlot: "src/App.tsx#App",
    },
  };
}

function baseLink(): ChainLinkFactV1 {
  return {
    declarationSlot: "src/App.tsx#App",
    site: "s0",
    kind: "site",
    placement: { kind: "body" },
  };
}

function basePlan(overrides: Partial<RuntimeSignalPlanV1> = {}): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: successorTarget,
    imageId,
    predecessorImageId,
    origins: [baseOrigin()],
    links: [baseLink()],
    untagged: [{ declarationSlot: "src/App.tsx#App", site: null }],
    moves: [],
    ...overrides,
  });
}

describe("runtime signal plan normalization", () => {
  it("normalizes into canonical order regardless of input order and freezes the result", () => {
    const originA: SignalOriginV1 = { ...baseOrigin(), originId: "a" };
    const originB: SignalOriginV1 = { ...baseOrigin(), originId: "b" };
    const linkA: ChainLinkFactV1 = { ...baseLink(), site: "s0" };
    const linkB: ChainLinkFactV1 = { ...baseLink(), site: "s1" };
    const untaggedA: UntaggedCreationV1 = { declarationSlot: "src/App.tsx#App", site: null };
    const untaggedB: UntaggedCreationV1 = { declarationSlot: "src/Other.tsx#Other", site: null };

    const forward = basePlan({
      origins: [originA, originB],
      links: [linkA, linkB],
      untagged: [untaggedA, untaggedB],
    });
    const backward = basePlan({
      origins: [originB, originA],
      links: [linkB, linkA],
      untagged: [untaggedB, untaggedA],
    });

    expect(forward).toEqual(backward);
    expect(forward.origins.map((row) => row.originId)).toEqual(["a", "b"]);
    expect(forward.links.map((row) => row.site)).toEqual(["s0", "s1"]);
    expect(forward.untagged.map((row) => row.declarationSlot)).toEqual([
      "src/App.tsx#App",
      "src/Other.tsx#Other",
    ]);
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward.origins)).toBe(true);
    expect(Object.isFrozen(forward.origins[0])).toBe(true);
    expect(Object.isFrozen(forward.links)).toBe(true);
    expect(Object.isFrozen(forward.untagged)).toBe(true);
  });
});

describe("runtime signal plan refusals", () => {
  it("refuses a malformed revision or a non-array field", () => {
    expect(() => runtimeSignalPlanV1({ ...basePlan(), revision: 2 as 1 })).toThrow(/malformed/);
    expect(() => runtimeSignalPlanV1({ ...basePlan(), origins: null as unknown as [] })).toThrow(
      /malformed/,
    );
  });

  it("refuses a predecessor that disagrees with the source target's cold arm", () => {
    expect(() =>
      runtimeSignalPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId,
        predecessorImageId,
        origins: [],
        links: [],
        untagged: [],
        moves: [],
      }),
    ).toThrow(/predecessor differs from source target/);
  });

  it("refuses an origin id that is empty, too long, or contains NUL", () => {
    for (const originId of ["", "x".repeat(65), "bad\0id"]) {
      expect(() => basePlan({ origins: [{ ...baseOrigin(), originId }] })).toThrow(/originId/);
    }
  });

  it("refuses an empty declaration slot", () => {
    expect(() => basePlan({ origins: [{ ...baseOrigin(), declarationSlot: "" }] })).toThrow();
  });

  it("refuses a declaration whose roster does not match the source target", () => {
    const foreign = { ...declaration, rosterId: `b3:${hex("8")}` as const };
    expect(() => basePlan({ origins: [{ ...baseOrigin(), declaration: foreign }] })).toThrow(
      /roster/,
    );
  });

  it("refuses a fingerprint that is neither null nor a canonical b3 id", () => {
    expect(() =>
      basePlan({
        origins: [{ ...baseOrigin(), fingerprint: "not-canonical" as `b3:${string}` }],
      }),
    ).toThrow(/fingerprint/);
  });

  it("refuses a non-boolean transferable flag", () => {
    expect(() =>
      basePlan({
        origins: [{ ...baseOrigin(), transferable: "yes" as unknown as boolean }],
      }),
    ).toThrow(/transferable/);
  });

  it("refuses an invalid predecessor reason", () => {
    expect(() =>
      basePlan({
        origins: [
          {
            ...baseOrigin(),
            predecessor: {
              kind: "none",
              reason: "made-up",
            } as unknown as SignalOriginV1["predecessor"],
          },
        ],
      }),
    ).toThrow(/reason/);
  });

  it("refuses a preserved predecessor when the plan is cold", () => {
    expect(() =>
      runtimeSignalPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId,
        predecessorImageId: null,
        origins: [baseOrigin()],
        links: [],
        untagged: [],
        moves: [],
      }),
    ).toThrow(/preserved but predecessorImageId is null/);
  });

  it("refuses a preserved predecessor with a null fingerprint", () => {
    expect(() => basePlan({ origins: [{ ...baseOrigin(), fingerprint: null }] })).toThrow(
      /preserved but fingerprint is null/,
    );
  });

  it("refuses a duplicate (declarationSlot, originId) origin", () => {
    expect(() => basePlan({ origins: [baseOrigin(), baseOrigin()] })).toThrow(
      /origin is duplicated/,
    );
  });

  it("refuses a link with a noncanonical site token", () => {
    expect(() => basePlan({ links: [{ ...baseLink(), site: "s0o1" }] })).toThrow(
      /canonical sN token/,
    );
  });

  it("refuses a link with an invalid kind", () => {
    expect(() =>
      basePlan({
        links: [{ ...baseLink(), kind: "bogus" as ChainLinkFactV1["kind"] }],
      }),
    ).toThrow(/kind is invalid/);
  });

  it("refuses an unproved placement with an invalid why", () => {
    expect(() =>
      basePlan({
        links: [
          {
            ...baseLink(),
            placement: {
              kind: "unproved",
              why: "made-up",
            } as unknown as ChainLinkFactV1["placement"],
          },
        ],
      }),
    ).toThrow(/why is invalid/);
  });

  it("refuses a duplicate (declarationSlot, site) link", () => {
    expect(() => basePlan({ links: [baseLink(), baseLink()] })).toThrow(/link is duplicated/);
  });

  it("refuses an untagged creation whose site roster does not match", () => {
    const foreign = { ...declaration, rosterId: `b3:${hex("8")}` as const };
    expect(() =>
      basePlan({
        untagged: [{ declarationSlot: "src/App.tsx#App", site: foreign }],
      }),
    ).toThrow(/roster/);
  });

  it("refuses a duplicate untagged creation row", () => {
    const row: UntaggedCreationV1 = { declarationSlot: "src/App.tsx#App", site: null };
    expect(() => basePlan({ untagged: [row, { ...row }] })).toThrow(
      /untagged creation is duplicated/,
    );
  });
});

describe("emptyRuntimeSignalPlanV1", () => {
  it("returns a normalized plan with four empty arrays", () => {
    const plan = emptyRuntimeSignalPlanV1(successorTarget, imageId, predecessorImageId);
    expect(plan).toEqual({
      revision: 1,
      sourceTarget: successorTarget,
      imageId,
      predecessorImageId,
      origins: [],
      links: [],
      untagged: [],
      moves: [],
    });
    expect(Object.isFrozen(plan)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Chain moves.
// ---------------------------------------------------------------------------

const site = (id: string) => ({ kind: "site" as const, site: id });
const forLink = (id: string) => ({ kind: "for" as const, site: id });
const showLink = (id: string, branch: boolean) => ({ kind: "show" as const, site: id, branch });

/** The wrapper case: `<Editor />` becomes `<Card><Editor /></Card>`. */
const WRAP: ChainMoveV1 = { from: [site("s3")], to: [site("s3"), site("s4")] };

describe("runtime signal plan chain moves", () => {
  it("orders moves by from, then to, and freezes them", () => {
    const a: ChainMoveV1 = { from: [site("s1")], to: [site("s1"), site("s2")] };
    const b: ChainMoveV1 = { from: [site("s3")], to: [site("s3"), site("s4")] };
    const c: ChainMoveV1 = { from: [site("s3"), site("s9")], to: [site("s9")] };

    const forward = basePlan({ moves: [a, b, c] });
    const backward = basePlan({ moves: [c, b, a] });

    expect(forward).toEqual(backward);
    expect(forward.moves.map((row) => row.from.map((link) => link.site).join("/")))
      // Bytewise on the rendered path, so a longer path whose prefix is equal sorts first.
      .toEqual(["s1", "s3/s9", "s3"]);
    expect(Object.isFrozen(forward.moves)).toBe(true);
    expect(Object.isFrozen(forward.moves[0])).toBe(true);
    expect(Object.isFrozen(forward.moves[0]!.to)).toBe(true);
  });

  it("admits an unwrap and a move through a keyed row", () => {
    const plan = basePlan({
      moves: [
        { from: [site("s3"), site("s4")], to: [site("s4")] },
        { from: [forLink("s5"), site("s6")], to: [forLink("s5"), site("s6"), site("s7")] },
        { from: [showLink("s8", true)], to: [site("s2"), showLink("s8", true)] },
      ],
    });
    expect(plan.moves).toHaveLength(3);
  });

  it("refuses two moves of one predecessor path", () => {
    expect(() =>
      basePlan({
        moves: [WRAP, { from: [site("s3")], to: [site("s3"), site("s5")] }],
      }),
    ).toThrow(/chain move source is duplicated/u);
  });

  it("admits explicit unchanged For placement evidence for native list reuse", () => {
    const path = [site("s1"), forLink("s3")];
    expect(basePlan({ moves: [{ from: path, to: path }] }).moves).toEqual([
      { from: path, to: path },
    ]);
  });

  it("refuses a move that does not move", () => {
    expect(() => basePlan({ moves: [{ from: [site("s3")], to: [site("s3")] }] })).toThrow(
      /does not move its path/u,
    );
  });

  it("refuses a move that adds, drops or retypes a dynamic link", () => {
    // Inserting a `show` link: the successor chain would need a branch the
    // predecessor chain never carried.
    expect(() =>
      basePlan({
        moves: [{ from: [site("s3")], to: [showLink("s3", true), site("s4")] }],
      }),
    ).toThrow(/changes a dynamic chain link/u);
    // Dropping the `for` link would throw away the row key.
    expect(() =>
      basePlan({
        moves: [{ from: [forLink("s5"), site("s6")], to: [site("s6")] }],
      }),
    ).toThrow(/changes a dynamic chain link/u);
    // Same count, different kind: an ordinal is not a key.
    expect(() =>
      basePlan({
        moves: [{ from: [forLink("s5"), site("s6")], to: [{ kind: "index", site: "s5" }] }],
      }),
    ).toThrow(/changes a dynamic chain link/u);
    // Same count and kind, other branch.
    expect(() =>
      basePlan({
        moves: [{ from: [showLink("s8", true), site("s9")], to: [showLink("s8", false)] }],
      }),
    ).toThrow(/changes a dynamic chain link/u);
  });

  it("refuses a malformed path on either side", () => {
    expect(() => basePlan({ moves: [{ from: [], to: [site("s4")] }] })).toThrow(/from is empty/u);
    expect(() => basePlan({ moves: [{ from: [site("s3")], to: [site("s0o1")] }] })).toThrow(
      /canonical site token/u,
    );
  });

  it("admits a retirement, and keeps it in canonical order beside a translation", () => {
    // `to: null` says the predecessor placement has no successor at all. Its `from` still has to be
    // well formed and still has to be unique, because the client selects ONE row per live chain.
    const retired: ChainMoveV1 = { from: [site("s3"), site("s4")], to: null };
    const plan = basePlan({ moves: [WRAP, retired] });
    expect(plan.moves).toEqual([
      { from: [site("s3"), site("s4")], to: null },
      { from: [site("s3")], to: [site("s3"), site("s4")] },
    ]);
    expect(Object.isFrozen(plan.moves[0])).toBe(true);
    expect(basePlan({ moves: [retired, WRAP] })).toEqual(plan);
    // The shape constraint is about translating a chain, so it does not apply to a row that
    // translates nothing: a retirement may name a path with any dynamic links at all.
    expect(
      basePlan({ moves: [{ from: [forLink("s5"), showLink("s8", true)], to: null }] }).moves,
    ).toHaveLength(1);
    expect(() => basePlan({ moves: [{ from: [], to: null }] })).toThrow(/from is empty/u);
    expect(() => basePlan({ moves: [WRAP, { from: [site("s3")], to: null }] })).toThrow(
      /chain move source is duplicated/u,
    );
  });

  it("admits an EQUAL-LENGTH translation, which the application plan does not always cover", () => {
    // Site ids are positional per declaration, so inserting one element above a placement
    // renumbers it without changing its shape. `applicationPlan.renames` carries such a pair only
    // for a certified `preserve` row, and the edit that renumbered it is the edit that broke the
    // declaration holding it, so the codec must not refuse the shape.
    expect(basePlan({ moves: [{ from: [site("s3")], to: [site("s4")] }] }).moves).toEqual([
      { from: [site("s3")], to: [site("s4")] },
    ]);
    expect(
      basePlan({
        moves: [{ from: [forLink("s3"), site("s6")], to: [forLink("s4"), site("s7")] }],
      }).moves,
    ).toHaveLength(1);
  });

  it("refuses more moves than the bound allows", () => {
    const moves = Array.from({ length: RUNTIME_SIGNAL_PLAN_MAX_MOVES + 1 }, (_, index) => ({
      from: [site(`s${index}`)],
      to: null,
    }));
    expect(() => basePlan({ moves })).toThrow(/chain moves exceed their bound/u);
    expect(basePlan({ moves: moves.slice(0, RUNTIME_SIGNAL_PLAN_MAX_MOVES) }).moves).toHaveLength(
      RUNTIME_SIGNAL_PLAN_MAX_MOVES,
    );
  });

  it("refuses moves on a cold plan", () => {
    expect(() =>
      runtimeSignalPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId,
        predecessorImageId: null,
        origins: [],
        links: [],
        untagged: [],
        moves: [WRAP],
      }),
    ).toThrow(/opening runtime signal plan carries chain moves/u);
  });
});

describe("isSingleShotLink", () => {
  it.each([
    [
      "site body",
      { declarationSlot: "s", site: "s0", kind: "site", placement: { kind: "body" } },
      true,
    ],
    [
      "show body",
      { declarationSlot: "s", site: "s0", kind: "show", placement: { kind: "body" } },
      true,
    ],
    [
      "for body",
      { declarationSlot: "s", site: "s0", kind: "for", placement: { kind: "body" } },
      true,
    ],
    [
      "index body",
      { declarationSlot: "s", site: "s0", kind: "index", placement: { kind: "body" } },
      false,
    ],
    [
      "passed-children single-shot",
      {
        declarationSlot: "s",
        site: "s0",
        kind: "site",
        placement: { kind: "passed-children", receiversSingleShot: true },
      },
      true,
    ],
    [
      "passed-children not single-shot",
      {
        declarationSlot: "s",
        site: "s0",
        kind: "site",
        placement: { kind: "passed-children", receiversSingleShot: false },
      },
      false,
    ],
    [
      "index passed-children single-shot",
      {
        declarationSlot: "s",
        site: "s0",
        kind: "index",
        placement: { kind: "passed-children", receiversSingleShot: true },
      },
      false,
    ],
    [
      "unproved",
      {
        declarationSlot: "s",
        site: "s0",
        kind: "site",
        placement: { kind: "unproved", why: "callback" },
      },
      false,
    ],
  ] as const)("%s -> %s", (_label, link, expected) => {
    expect(isSingleShotLink(link as ChainLinkFactV1)).toBe(expected);
  });
});
