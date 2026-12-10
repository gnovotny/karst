import { describe, expect, it } from "vitest";

import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  decodeCurrentClientApplicationPlanV1,
  encodeCurrentClientApplicationPlanV1,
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

const address = {
  rosterId: target.rosterId,
  ref: {
    container: { kind: "module" as const, modulePath: "src/App.tsx" },
    siteId: "s0",
  },
};

describe("current client application plan", () => {
  it("owns canonical addresses and actual runtime paths without an ambiguity arm", () => {
    const plan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget: target,
      imageId: asReleaseImageId(`b3:${hex("5")}`),
      predecessorImageId: null,
      bindings: [
        {
          address,
          declarationSlot: "src/App.tsx#App",
          runtimePath: [{ kind: "site", site: "s0" }],
        },
      ],
      renames: [],
      disposals: [],
    });

    expect(plan.bindings[0]?.address).toEqual(address);
    expect(Object.hasOwn(plan, "ambiguity")).toBe(false);
    expect(Object.hasOwn(plan, "sites")).toBe(false);
    expect(Object.isFrozen(plan.bindings[0]?.runtimePath)).toBe(true);
    expect(
      decodeCurrentClientApplicationPlanV1(encodeCurrentClientApplicationPlanV1(plan)),
    ).toEqual(plan);
  });

  it("refuses a stale roster address and a noncanonical runtime token", () => {
    expect(() =>
      currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId: asReleaseImageId(`b3:${hex("5")}`),
        predecessorImageId: null,
        bindings: [
          {
            address: { ...address, rosterId: `b3:${hex("6")}` },
            declarationSlot: "src/App.tsx#App",
            runtimePath: [{ kind: "site", site: "s0" }],
          },
        ],
        renames: [],
        disposals: [],
      }),
    ).toThrow(/binding.*malformed/);
    expect(() =>
      currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId: asReleaseImageId(`b3:${hex("5")}`),
        predecessorImageId: null,
        bindings: [
          {
            address,
            declarationSlot: "src/App.tsx#App",
            runtimePath: [{ kind: "site", site: "s0o1" }],
          },
        ],
        renames: [],
        disposals: [],
      }),
    ).toThrow(/canonical site token/);
  });

  it.each([
    [
      "unequal depth",
      [{ kind: "site" as const, site: "s0" }],
      [
        { kind: "site" as const, site: "s0" },
        { kind: "site" as const, site: "s1" },
      ],
    ],
    [
      "different link kind",
      [{ kind: "site" as const, site: "s0" }],
      [{ kind: "for" as const, site: "s0" }],
    ],
    [
      "different Show branch",
      [{ kind: "show" as const, site: "s0", branch: true }],
      [{ kind: "show" as const, site: "s0", branch: false }],
    ],
  ])("refuses a structurally incompatible rename: %s", (_label, from, to) => {
    expect(() =>
      currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget: successorTarget,
        imageId: asReleaseImageId(`b3:${hex("5")}`),
        predecessorImageId: asReleaseImageId(`b3:${hex("6")}`),
        bindings: [],
        renames: [{ from, to, declarationSlot: "src/App.tsx#App" }],
        disposals: [],
      }),
    ).toThrow(/structurally incompatible/);
  });

  it("refuses an opening target with a predecessor image", () => {
    expect(() =>
      currentClientApplicationPlanV1({
        revision: 1,
        sourceTarget: target,
        imageId: asReleaseImageId(`b3:${hex("5")}`),
        predecessorImageId: asReleaseImageId(`b3:${hex("6")}`),
        bindings: [],
        renames: [],
        disposals: [],
      }),
    ).toThrow(/predecessor differs from source target/);
  });
});
