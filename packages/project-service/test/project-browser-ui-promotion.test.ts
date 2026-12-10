import { describe, expect, test } from "vitest";

import { correspondingServerSitePairs, publicationUiHandoffV1 } from "../src/publication-store.js";

const ref = (siteId: string) => ({
  container: { kind: "module" as const, modulePath: "app/main.tsx" },
  siteId,
});
const aRoot = ref("s1");
const aSummary = ref("s2");
const bRoot = ref("s3");
const bSummary = ref("s4");
const unrelated = ref("s5");
const previous = {
  sites: [
    { placement: "server", site: aRoot },
    { placement: "server", site: aSummary },
  ],
};
const next = {
  sites: [
    { placement: "server", site: bRoot },
    { placement: "server", site: bSummary },
  ],
};
const root = { kind: "preserve" as const, previous: aRoot, next: bRoot };
const changedSummary = { kind: "break" as const, previous: aSummary, next: bSummary };

describe("certified server site correspondence", () => {
  test("accepts an explicit break for a repainted server site", () => {
    expect(correspondingServerSitePairs(previous, next, [root, changedSummary])).toEqual([
      { previous: aRoot, next: bRoot },
      { previous: aSummary, next: bSummary },
    ]);
  });

  test("refuses missing, duplicate, and unrelated server mappings", () => {
    expect(correspondingServerSitePairs(previous, next, [root])).toBeNull();
    expect(
      correspondingServerSitePairs(previous, next, [root, changedSummary, changedSummary]),
    ).toBeNull();
    expect(
      correspondingServerSitePairs(previous, next, [
        root,
        { kind: "break", previous: aSummary, next: unrelated },
      ]),
    ).toBeNull();
    expect(
      correspondingServerSitePairs(previous, next, [
        root,
        { kind: "break", previous: aSummary, next: bRoot },
      ]),
    ).toBeNull();
    expect(
      correspondingServerSitePairs(previous, next, [
        root,
        { kind: "remove", previous: aSummary },
        { kind: "add", next: bSummary },
      ]),
    ).toBeNull();
  });

  // Warm = cold: the pairs a build stores are the pairs the gateway derived at handoff from both
  // plans and the correspondence, for exactly the release the build followed.
  test("a build's UI handoff holds the pairs of the release it follows, and nothing for any other", () => {
    const plan = (sourceRosterId: `b3:${string}`, sites: typeof previous.sites) =>
      ({ sourceRosterId, entry: { client: null }, sites }) as unknown as Parameters<
        typeof publicationUiHandoffV1
      >[1] & {};
    const head = { projectId: "p", sessionId: "s", walEpoch: 1, seq: 4 };
    const index = {
      previousRosterId: `b3:${"a".repeat(32)}`,
      nextRosterId: `b3:${"b".repeat(32)}`,
      fromHead: head,
    } as unknown as Parameters<typeof publicationUiHandoffV1>[2];
    const before = {
      publicationDigest: `b3:${"c".repeat(32)}` as const,
      acceptedHead: head,
      plan: plan(`b3:${"a".repeat(32)}`, previous.sites),
    };
    const after = plan(`b3:${"b".repeat(32)}`, next.sites);
    const rows = [root, changedSummary];
    expect(publicationUiHandoffV1(before, after, index, rows)).toEqual({
      previous: before.publicationDigest,
      previousRosterId: index.previousRosterId,
      nextRosterId: index.nextRosterId,
      correspondingServerSites: correspondingServerSitePairs(previous, next, rows),
    });
    // A gap in the pairs, another head or roster, or a plan that is not server-owned: no handoff.
    expect(publicationUiHandoffV1(before, after, index, [root])).toBeUndefined();
    expect(
      publicationUiHandoffV1({ ...before, acceptedHead: { ...head, seq: 3 } }, after, index, rows),
    ).toBeUndefined();
    expect(
      publicationUiHandoffV1(before, plan(`b3:${"d".repeat(32)}`, next.sites), index, rows),
    ).toBeUndefined();
    expect(publicationUiHandoffV1({ ...before, plan: null }, after, index, rows)).toBeUndefined();
  });
});
