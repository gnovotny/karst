import { describe, expect, test } from "vitest";
import type { AuthoredSiteAddress } from "@karst/atlas";
import type {
  ApplicationProjectionRebaseReplyV1,
  ApplicationSiteRebaseV1,
} from "../src/projection-protocol";
import type { ApplicationReply } from "../src/panel/application-channel";
import { decideSelectionRebaseV1 } from "../src/panel/selection-rebase";
import { basisOf } from "./projection-fixture";

const roster = (seq: number) => `b3:${String(seq).repeat(32)}` as const;
const at = (seq: number, siteId: string): AuthoredSiteAddress =>
  ({
    rosterId: roster(seq),
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/card.tsx", localName: "Card" },
      },
      siteId,
    },
  }) as AuthoredSiteAddress;

// The selected Button inside Card, then the Card use inside the page's For that expanded it.
const chain = [at(1, "s4"), at(1, "s1")];
const sent = { to: basisOf(2), addresses: chain };
const preserve = (
  address: AuthoredSiteAddress,
  next: AuthoredSiteAddress,
): ApplicationSiteRebaseV1 => ({ address, outcome: "preserve", next });
const served = (
  sites: readonly ApplicationSiteRebaseV1[],
  basis = basisOf(2),
): ApplicationReply<ApplicationProjectionRebaseReplyV1> => ({
  kind: "served",
  value: { revision: 1, outcome: "rebased", basis, sites },
});
const decide = (
  reply: ApplicationReply<ApplicationProjectionRebaseReplyV1>,
  current = basisOf(2),
  selection = chain,
) => decideSelectionRebaseV1({ current, chain: selection, sent, reply });

describe("selection rebase decision", () => {
  test("the chain moves as one when every row is preserve to one site", () => {
    expect(
      decide(served([preserve(chain[0]!, at(2, "s5")), preserve(chain[1]!, at(2, "s1"))])),
    ).toEqual({ kind: "rebased", basis: basisOf(2), chain: [at(2, "s5"), at(2, "s1")] });
  });

  test("one failing row clears the whole selection with its outcome", () => {
    const removed: ApplicationSiteRebaseV1 = { address: chain[1]!, outcome: "remove" };
    expect(decide(served([preserve(chain[0]!, at(2, "s4")), removed]))).toEqual({
      kind: "clear",
      reason: "remove",
      site: removed,
    });
    for (const site of [
      { address: chain[0]!, outcome: "break" },
      { address: chain[0]!, outcome: "ambiguous" },
      { address: chain[0]!, outcome: "missing" },
      { address: chain[0]!, outcome: "unavailable" },
      { address: chain[0]!, outcome: "disconnected", reason: "not-ancestor" },
    ] as const) {
      expect(decide(served([site, preserve(chain[1]!, at(2, "s1"))]))).toEqual({
        kind: "clear",
        reason: site.outcome,
        site,
      });
    }
  });

  test("a refused, unavailable or unknown reply clears; one that answers other addresses or another basis clears as unknown", () => {
    const diagnostics = [
      { code: "KST_SOURCE_REQUEST_INVALID", fault: "user", message: "bad request" },
    ] as const;
    expect(decide({ kind: "refused", diagnostics })).toEqual({
      kind: "clear",
      reason: "refused",
      diagnostics,
    });
    expect(decide({ kind: "unavailable" })).toEqual({ kind: "clear", reason: "unavailable" });
    expect(decide({ kind: "unknown", message: "offline" })).toEqual({
      kind: "clear",
      reason: "unknown",
      message: "offline",
    });
    expect(decide(served([preserve(chain[0]!, at(2, "s4"))]))).toMatchObject({
      kind: "clear",
      reason: "unknown",
    });
    expect(
      decide(served([preserve(chain[1]!, at(2, "s1")), preserve(chain[0]!, at(2, "s4"))])),
    ).toMatchObject({ kind: "clear", reason: "unknown" });
    expect(
      decide(
        served([preserve(chain[0]!, at(2, "s4")), preserve(chain[1]!, at(2, "s1"))], basisOf(3)),
      ),
    ).toMatchObject({ kind: "clear", reason: "unknown" });
  });

  test("a reply for an older basis than the current one, or for another selection, is dropped", () => {
    const moved = served([preserve(chain[0]!, at(2, "s4")), preserve(chain[1]!, at(2, "s1"))]);
    expect(decide(moved, basisOf(3))).toEqual({ kind: "dropped" });
    expect(decide({ kind: "refused", diagnostics: [] }, basisOf(3))).toEqual({ kind: "dropped" });
    expect(decide(moved, basisOf(2), [at(1, "s7")])).toEqual({ kind: "dropped" });
    expect(decide(moved, basisOf(2), [chain[0]!])).toEqual({ kind: "dropped" });
  });
});
