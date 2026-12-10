import { describe, expect, test } from "vitest";
import {
  acceptedProjectCorrespondence,
  decodeProjectCorrespondencePartV1,
  encodeProjectCorrespondencePartV1,
  projectCorrespondenceIndexOfV1,
  type AuthoredSiteRef,
  type DirectAuthoredSiteTransitionRow,
  type DirectProjectCorrespondenceV3,
} from "@karst/atlas";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import {
  createAttachmentSiteRebaserV1,
  type AttachmentCorrespondenceHistoryV1,
} from "../src/attachment-correspondence";
import {
  rebaseApplicationSitesV1,
  type ApplicationSiteRebaseRequestV1,
} from "../src/application-site-rebase";

const id = (prefix: string, digit: string) => `${prefix}${digit.repeat(32)}`;
const head = (seq: number) => ({
  sessionId: "rebase",
  walEpoch: "epoch",
  seq,
  projectId: id("npr2_b3:", String(seq + 1)) as `npr2_b3:${string}`,
});
const ref = (path: string): AuthoredSiteRef => ({
  container: {
    kind: "declaration",
    declaration: { scope: "module", modulePath: path, localName: "Card" },
  },
  siteId: "s0",
});
const previous = ref("src/card.tsx"),
  moved = ref("src/components/card.tsx");

const structural = { kind: "structural", rung: "equal-head" } as const;
const MOVE_THEN_DELETE: readonly (readonly DirectAuthoredSiteTransitionRow[])[] = [
  [{ kind: "preserve", previous, next: moved, evidence: structural }],
  [{ kind: "remove", previous: moved }],
];

/** Accepted revisions linked by `steps` (each link's site rows), retained as stored bytes. */
function fixture(omitPart = false, steps = MOVE_THEN_DELETE) {
  const rosters = Array.from(
    { length: steps.length + 1 },
    (_, seq) => id("b3:", String(seq + 1)) as `b3:${string}`,
  );
  const mappings = steps.map((authoredSites, seq) =>
    acceptedProjectCorrespondence({
      fromHead: head(seq),
      toHead: head(seq + 1),
      previousRosterId: rosters[seq]!,
      nextRosterId: rosters[seq + 1]!,
      declarations: [],
      authoredSites,
    }),
  );
  const records = rosters.map((rosterId, seq) => ({
    acceptedRevisionId: id("apr2_b3:", String(seq + 1)),
    acceptedRecordId: id("ar3_b3:", String(seq + 1)),
    head: head(seq),
    authoredSites: {
      rosterId,
      ...(seq === 0 ? {} : { correspondenceId: mappings[seq - 1]!.correspondenceId }),
    },
  })) as unknown as AcceptedProjectRevisionV3[];
  // History decodes the stored index and parts once and hands the values over; the reader keeps
  // no matcher objects.
  const saved = mappings.map((mapping: DirectProjectCorrespondenceV3) => ({
    index: projectCorrespondenceIndexOfV1(mapping),
    parts: omitPart
      ? []
      : mapping.parts.map((part) =>
          decodeProjectCorrespondencePartV1(encodeProjectCorrespondencePartV1(part)),
        ),
  }));
  const history = {
    async loadAcceptedRevision(selector: { acceptedRecordId: string }) {
      const seq = records.findIndex((row) => row.acceptedRecordId === selector.acceptedRecordId);
      return {
        kind: "loaded",
        value: records[seq],
        material: { sidecars: [], correspondence: saved[seq - 1] },
      };
    },
    async loadAuthoredSiteRoster(rosterId: string) {
      return {
        kind: "loaded",
        value: records.find((row) => row.authoredSites.rosterId === rosterId),
      };
    },
  } as unknown as AttachmentCorrespondenceHistoryV1;
  const rebase = createAttachmentSiteRebaserV1(history);
  /** Helm's selection rebase of `site`, read at the first revision, to revision `to`. */
  const select = async (to: number, site: AuthoredSiteRef) =>
    (
      await rebaseApplicationSitesV1(
        { history, rebase },
        {
          to: {
            kind: "project",
            snapshot: { accepted: records[to]! },
          } as unknown as ApplicationSiteRebaseRequestV1["to"],
          addresses: [{ rosterId: records[0]!.authoredSites.rosterId, ref: site }],
        },
      )
    )[0]!.outcome;
  return { records, rebase, select };
}

describe("attachment rebasing from stored module parts", () => {
  test("follows a cross-module declaration move after constructing a new reader", async () => {
    const { records, rebase } = fixture();
    await expect(rebase({ from: records[0]!, to: records[1]!, refs: [previous] })).resolves.toEqual(
      {
        kind: "paired",
        correspondence: {
          authoredSites: [{ kind: "preserve", previous, next: moved }],
        },
      },
    );
  });
  test("follows the moved declaration into a deleted module", async () => {
    const { records, rebase } = fixture();
    await expect(rebase({ from: records[0]!, to: records[2]!, refs: [previous] })).resolves.toEqual(
      {
        kind: "paired",
        correspondence: {
          authoredSites: [{ kind: "remove", previous }],
        },
      },
    );
  });
  test("a site that passed a break link pairs break, though a later link preserves it", async () => {
    const { records, rebase } = fixture(false, [
      [{ kind: "break", previous, next: moved, evidence: structural }],
      [{ kind: "preserve", previous: moved, next: moved, evidence: structural }],
    ]);
    await expect(rebase({ from: records[0]!, to: records[2]!, refs: [previous] })).resolves.toEqual(
      {
        kind: "paired",
        correspondence: {
          authoredSites: [{ kind: "break", previous, next: moved }],
        },
      },
    );
    await expect(rebase({ from: records[1]!, to: records[2]!, refs: [moved] })).resolves.toEqual({
      kind: "paired",
      correspondence: {
        authoredSites: [{ kind: "preserve", previous: moved, next: moved }],
      },
    });
  });
  test("identical next rows of one site are one pairing, across links too", async () => {
    // One declaring site with two binders pairs once per binder.
    const twice: DirectAuthoredSiteTransitionRow = {
      kind: "preserve",
      previous,
      next: moved,
      evidence: structural,
    };
    const { records, rebase } = fixture(false, [
      [twice, twice],
      [
        { kind: "preserve", previous: moved, next: moved, evidence: structural },
        { kind: "preserve", previous: moved, next: moved, evidence: structural },
      ],
    ]);
    await expect(rebase({ from: records[0]!, to: records[2]!, refs: [previous] })).resolves.toEqual(
      {
        kind: "paired",
        correspondence: {
          authoredSites: [{ kind: "preserve", previous, next: moved }],
        },
      },
    );
  });
  test("paths that converge on one site are two rows, and the selection rebase reads them as ambiguous", async () => {
    const [a, b, c] = [ref("src/a.tsx"), ref("src/b.tsx"), ref("src/c.tsx")];
    const { records, rebase, select } = fixture(false, [
      [
        { kind: "preserve", previous, next: a, evidence: structural },
        { kind: "preserve", previous, next: b, evidence: structural },
      ],
      [
        { kind: "preserve", previous: a, next: c, evidence: structural },
        { kind: "preserve", previous: b, next: c, evidence: structural },
      ],
    ]);
    await expect(rebase({ from: records[0]!, to: records[2]!, refs: [previous] })).resolves.toEqual(
      {
        kind: "paired",
        correspondence: {
          authoredSites: [
            { kind: "preserve", previous, next: c },
            { kind: "preserve", previous, next: c },
          ],
        },
      },
    );
    expect(await select(2, previous)).toBe("ambiguous");
  });
  test("a split whose one branch ends without a row is not a clean preserve of the other", async () => {
    const [a, b, c] = [ref("src/a.tsx"), ref("src/b.tsx"), ref("src/c.tsx")];
    const split = [
      { kind: "preserve", previous, next: a, evidence: structural },
      { kind: "preserve", previous, next: b, evidence: structural },
    ] as const;
    const vanished = fixture(false, [
      split,
      [{ kind: "preserve", previous: a, next: c, evidence: structural }],
    ]);
    await expect(
      vanished.rebase({ from: vanished.records[0]!, to: vanished.records[2]!, refs: [previous] }),
    ).resolves.toEqual({
      kind: "paired",
      correspondence: {
        authoredSites: [
          { kind: "preserve", previous, next: c },
          { kind: "remove", previous },
        ],
      },
    });
    expect(await vanished.select(2, previous)).toBe("ambiguous");
    const removed = fixture(false, [
      split,
      [
        { kind: "preserve", previous: a, next: c, evidence: structural },
        { kind: "remove", previous: b },
      ],
    ]);
    expect(await removed.select(2, previous)).toBe("ambiguous");
    // A site that is not in the first roster has no row at all.
    expect(await vanished.select(2, c)).toBe("missing");
  });
  test("a missing part is a coded integrity refusal, never a removal", async () => {
    const { records, rebase } = fixture(true);
    await expect(
      rebase({ from: records[0]!, to: records[1]!, refs: [previous] }),
    ).rejects.toMatchObject({
      code: "KST_HISTORY_INTEGRITY_FAILED",
      reason: "missing-correspondence-part",
    });
  });
});
