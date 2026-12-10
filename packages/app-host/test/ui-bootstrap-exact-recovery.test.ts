import { expect, test } from "vitest";

import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";

import type { PinnedVersion } from "../src/serving-state.js";
import { UiBootstrapHost } from "../src/ui-bootstrap.js";

test("recovery reserves a retained A image when the same version now selects B", () => {
  const image = (name: string) =>
    asReleaseImageId(hashCanonicalId("b3:", new TextEncoder().encode(name)));
  const a = image("recovery A");
  const b = image("recovery B");
  const versionId = "same-client-version";
  const releases: string[] = [];
  const host = new UiBootstrapHost({
    tenantId: "test-tenant",
    serving: {
      releaseImageIdFor: () => b,
      currentReleaseImageId: () => b,
      pinImage: (releaseImageId) => {
        if (releaseImageId !== a && releaseImageId !== b) throw new Error("image retired");
        return {
          v: versionId,
          releaseImageId,
          artifact: {} as PinnedVersion["artifact"],
          release: () => {
            releases.push(releaseImageId);
          },
        };
      },
    },
    currentSession: () => undefined,
    scopeSource: () => ({ kind: "none" }),
    retainPending: () => () => undefined,
  });
  const ordinary = host.reserve({
    revision: 1,
    kind: "reserve",
    attemptId: `pba1_${"a".repeat(32)}`,
    versionId,
  });
  expect(ordinary).toMatchObject({ kind: "reserved", releaseImageId: b });
  const exact = host.reserveExactImage(
    { revision: 1, kind: "reserve", attemptId: `pba1_${"b".repeat(32)}`, versionId },
    a,
    null,
  );
  expect(exact).toMatchObject({ kind: "reserved", releaseImageId: a });
  const wrongVersion = host.reserveExactImage(
    {
      revision: 1,
      kind: "reserve",
      attemptId: `pba1_${"c".repeat(32)}`,
      versionId: "wrong-version",
    },
    a,
    null,
  );
  expect(wrongVersion.kind).toBe("unavailable");
  expect(releases).toEqual([a]);
  host.closeAll();
  expect(releases).toContain(a);
  expect(releases).toContain(b);
});
