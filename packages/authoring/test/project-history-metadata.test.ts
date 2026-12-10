import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import type { CanonicalProjectSourceMutationV1 } from "@karst/atlas";
import type {
  AcceptedProjectRevisionSelectorV2,
  CanonicalProjectAssetDeltaV1,
} from "../src/project-revision-values.js";
import {
  captureMilestoneAssignmentV1,
  formatRevisionTitleV1,
  mergePendingRevisionMetadataV1,
  nextProjectViewSelectionV1,
  parseAcceptedProjectRevisionSelectorV2,
  parseProjectMilestoneV1,
  parseProjectViewSelectionV1,
  parseRestoreDeliveryObservationV1,
  parseRevisionAnnotationV1,
  parseRevisionMetadataInputV1,
  parseStoredRevisionAnnotationV1,
  REDO_OPERATION_PREFIX,
  resolveRevisionMetadataV1,
  helmRestoreOriginV1,
  revisionShortLengthOf,
  shortRevisionId,
  UNCHANGED_RESTORE_DELIVERY_V1,
  UNKNOWN_RESTORE_DELIVERY_V1,
  UNDO_OPERATION_PREFIX,
  sameAcceptedProjectRevisionSelectorV2,
  type ProjectViewSelectionV1,
} from "../src/project-history-metadata.js";

const bytes = new TextEncoder();
const id = <Prefix extends string>(prefix: Prefix, label: string) =>
  hashCanonicalId(prefix, bytes.encode(label));
const selector = (label: string): AcceptedProjectRevisionSelectorV2 => ({
  acceptedRevisionId: id("apr2_b3:", label),
  acceptedRecordId: id("aprr3_b3:", label),
});

function source(
  path: string,
  kind: "added" | "removed" | "updated",
): CanonicalProjectSourceMutationV1 {
  return {
    path,
    before:
      kind === "added"
        ? null
        : {
            kind: "module",
            contentId: id("src1_b3:", path),
            byteLength: 1,
          },
    after: kind === "removed" ? null : { kind: "module", bytes: bytes.encode("x") },
  };
}

function asset(
  path: string,
  kind: "added" | "removed" | "updated",
): CanonicalProjectAssetDeltaV1["mutations"][number] {
  return {
    path,
    before:
      kind === "added"
        ? null
        : {
            contentId: id("pa1_b3:", path),
            byteLength: 1,
            mimeType: "image/png",
          },
    after:
      kind === "removed"
        ? null
        : { contentId: id("pa1_b3:", `${path}:after`), byteLength: 1, mimeType: "image/png" },
  };
}

describe("revision metadata intent", () => {
  it("preserves omitted pending values and distinguishes explicit clearing from a new default", () => {
    const bound = captureMilestoneAssignmentV1({ title: "  Add filters  " }, "milestone-a");
    expect(bound).toEqual({ title: "Add filters", milestoneId: "milestone-a" });
    expect(mergePendingRevisionMetadataV1(bound, { description: "why" })).toEqual({
      title: "Add filters",
      description: "why",
      milestoneId: "milestone-a",
    });
    expect(mergePendingRevisionMetadataV1(bound, { title: null, milestoneId: null })).toEqual({
      title: null,
      milestoneId: null,
    });
    expect(
      captureMilestoneAssignmentV1({ milestoneId: null }, "milestone-a").milestoneId,
    ).toBeNull();
    expect(
      resolveRevisionMetadataV1({ title: null, milestoneId: null }, { kind: "opening" }),
    ).toEqual({
      title: "Initialize project",
      description: null,
      milestoneId: null,
      titleSource: "generated",
      titleFormatVersion: 1,
    });
  });

  it("rejects blank titles, unknown fields, and over-limit UTF-8 input without truncation", () => {
    expect(() => parseRevisionMetadataInputV1({ title: " \n " })).toThrow();
    expect(() => parseRevisionMetadataInputV1({ title: "x", surprise: true })).toThrow();
    expect(() => parseRevisionMetadataInputV1({ description: "é".repeat(2049) })).toThrow();
    expect(() => parseRevisionMetadataInputV1({ milestoneId: "x".repeat(129) })).toThrow();
    expect(() => parseRevisionMetadataInputV1({ milestoneId: " m-1 " })).toThrow();
    expect(parseRevisionMetadataInputV1({ description: "  why\n" }).description).toBe("  why\n");
  });
});

describe("final-delta title formatting", () => {
  it("covers opening, each single-path action, mixed source/assets, and host successors", () => {
    expect(formatRevisionTitleV1({ kind: "opening" })).toBe("Initialize project");
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("src/new.tsx", "added")] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Add src/new.tsx");
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("src/old.tsx", "removed")] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Remove src/old.tsx");
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("src/app.tsx", "updated")] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Update src/app.tsx");
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Update project revision");
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("z.tsx", "updated")] },
        assetDelta: { mutations: [asset("a.png", "added")] },
      }),
    ).toBe("Update a.png and 1 other files");
  });

  it("counts uniform changes and sorts mixed paths by UTF-8 bytes, independent of input order", () => {
    const changes = [source("z.tsx", "added"), source("a.tsx", "added")];
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: changes },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Add 2 files");
    const mixed = (mutations: readonly CanonicalProjectSourceMutationV1[]) =>
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations },
        assetDelta: { mutations: [] },
      });
    expect(mixed([source("é.tsx", "removed"), source("z.tsx", "updated")])).toBe(
      "Update z.tsx and 1 other files",
    );
    expect(mixed([source("z.tsx", "updated"), source("é.tsx", "removed")])).toBe(
      "Update z.tsx and 1 other files",
    );
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [] },
        assetDelta: { mutations: [asset("a.png", "removed"), asset("b.png", "removed")] },
      }),
    ).toBe("Remove 2 files");
  });

  it("titles a successor of Karst's derivation context alone as Karst updated", () => {
    expect(formatRevisionTitleV1({ kind: "startup" })).toBe("Karst updated");
    // The same empty delta from any other cause keeps the generic title.
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Update project revision");
    expect(resolveRevisionMetadataV1({}, { kind: "startup" })).toMatchObject({
      title: "Karst updated",
      titleSource: "generated",
      titleFormatVersion: 1,
    });
  });

  it("names Helm's undo and redo restores by their operation id prefix", () => {
    expect(helmRestoreOriginV1(`${UNDO_OPERATION_PREFIX}1`)).toBe("undo");
    expect(helmRestoreOriginV1(`${REDO_OPERATION_PREFIX}1`)).toBe("redo");
    expect(helmRestoreOriginV1("history-panel-1")).toBe("restore");
    expect(helmRestoreOriginV1(undefined)).toBe("restore");
  });

  it("titles a library swap by the libraries it replaced", () => {
    expect(formatRevisionTitleV1({ kind: "library", libraries: ["helm"] })).toBe(
      "Helm library updated",
    );
    expect(formatRevisionTitleV1({ kind: "library", libraries: ["catalog"] })).toBe(
      "Catalog library updated",
    );
    expect(formatRevisionTitleV1({ kind: "library", libraries: ["catalog", "helm"] })).toBe(
      "Helm and catalog libraries updated",
    );
    expect(() => formatRevisionTitleV1({ kind: "library", libraries: [] })).toThrow();
    expect(() => formatRevisionTitleV1({ kind: "library", libraries: ["helm", "helm"] })).toThrow();
  });

  it("uses captured restore titles and a bounded factual fallback for long paths", () => {
    expect(
      formatRevisionTitleV1({ kind: "restore-milestone", milestoneTitle: "Filter tasks" }),
    ).toBe("Restore milestone: Filter tasks");
    expect(formatRevisionTitleV1({ kind: "restore-revision", targetTitle: "Initial view" })).toBe(
      "Restore revision: Initial view",
    );
    expect(
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("x".repeat(1100), "added")] },
        assetDelta: { mutations: [] },
      }),
    ).toBe("Add 1 file");
    expect(() =>
      formatRevisionTitleV1({
        kind: "successor",
        sourceDelta: { mutations: [source("a.tsx", "added"), source("a.tsx", "removed")] },
        assetDelta: { mutations: [] },
      }),
    ).toThrow();
  });
});

describe("short revision ids", () => {
  const id = (digits: string) => `apr2_b3:${digits.padEnd(32, "0")}`;

  it("cuts the hex digits after the prefix and refuses another id kind", () => {
    expect(shortRevisionId(id("a49aeaf12"), 7)).toBe("a49aeaf");
    expect(shortRevisionId(id("a49aeaf12"), 9)).toBe("a49aeaf12");
    expect(() => shortRevisionId("aprr3_b3:a49aeaf", 7)).toThrow();
  });

  it("is the smallest length of at least seven that separates sorted neighbours", () => {
    expect(revisionShortLengthOf([])).toBe(7);
    expect(revisionShortLengthOf([id("1"), id("2")])).toBe(7);
    expect(revisionShortLengthOf([id("a49aeaf0"), id("a49aeaf1"), id("b")])).toBe(8);
    expect(revisionShortLengthOf([id("a49aeaf1c"), id("a49aeaf1d")])).toBe(9);
  });
});

describe("persisted metadata and viewing identity", () => {
  it("checks exact accepted identities and immutable restore provenance", () => {
    const old = selector("old");
    const newer = selector("newer");
    expect(
      sameAcceptedProjectRevisionSelectorV2(old, {
        ...old,
        acceptedRecordId: newer.acceptedRecordId,
      }),
    ).toBe(false);
    expect(() =>
      parseAcceptedProjectRevisionSelectorV2({
        ...old,
        acceptedRecordId: "aprr3_b3:wrong",
      }),
    ).toThrow();
    const annotation = parseStoredRevisionAnnotationV1({
      revision: 1,
      accepted: newer,
      version: 2,
      title: "Restore milestone: Old work",
      description: "  original note\n",
      milestoneId: null,
      titleSource: "generated",
      titleFormatVersion: 1,
      restoreProvenance: {
        kind: "milestone",
        milestoneId: "m-1",
        milestoneTitle: "Old work",
        target: old,
      },
    });
    expect(annotation.restoreProvenance).toEqual({
      kind: "milestone",
      milestoneId: "m-1",
      milestoneTitle: "Old work",
      target: old,
    });
    expect(annotation.description).toBe("  original note\n");
    expect(() =>
      parseStoredRevisionAnnotationV1({ ...annotation, titleFormatVersion: null }),
    ).toThrow();
    expect(() =>
      parseStoredRevisionAnnotationV1({
        ...annotation,
        restoreProvenance: { kind: "milestone", milestoneId: "m-1", target: old },
      }),
    ).toThrow();
    // The stored form carries no sequence, time or origin; the reported form names both
    // revisions' `#N`, when the revision was accepted and what made it.
    expect(() => parseStoredRevisionAnnotationV1({ ...annotation, sequence: 4 })).toThrow();
    expect(() => parseStoredRevisionAnnotationV1({ ...annotation, origin: "restore" })).toThrow();
    expect(() => parseRevisionAnnotationV1(annotation)).toThrow();
    const facts = {
      sequence: 4,
      acceptedAt: Date.UTC(2026, 10, 30, 13, 12),
      origin: "restore",
      restoreProvenance: { ...annotation.restoreProvenance, targetSequence: 1 },
    };
    const reported = parseRevisionAnnotationV1({ ...annotation, ...facts });
    expect([
      reported.sequence,
      reported.restoreProvenance?.targetSequence,
      reported.acceptedAt,
      reported.origin,
    ]).toEqual([4, 1, Date.UTC(2026, 10, 30, 13, 12), "restore"]);
    expect(() => parseRevisionAnnotationV1({ ...annotation, ...facts, origin: "helm" })).toThrow();
    expect(() => parseRevisionAnnotationV1({ ...annotation, ...facts, acceptedAt: -1 })).toThrow();
    const { origin: _origin, ...withoutOrigin } = facts;
    expect(() => parseRevisionAnnotationV1({ ...annotation, ...withoutOrigin })).toThrow();
    expect(
      parseProjectMilestoneV1({
        revision: 1,
        id: "m-1",
        title: "Old work",
        description: "  milestone note\n",
        status: "completed",
        returnTarget: old,
        version: 3,
      }),
    ).toMatchObject({ returnTarget: old, description: "  milestone note\n" });
    expect(() =>
      parseProjectMilestoneV1({
        revision: 1,
        id: "m-1",
        title: "Old work",
        description: null,
        status: "completed",
        returnTarget: null,
        version: 3,
      }),
    ).toThrow();
  });

  it("advances generation for fresh switches even when an older sequence is selected again", () => {
    const old = selector("old");
    const recent = selector("recent");
    let view: ProjectViewSelectionV1 = { mode: "latest", generation: 0 };
    view = nextProjectViewSelectionV1(view, {
      mode: "historical",
      target: recent,
      origin: { kind: "revision" },
    });
    view = nextProjectViewSelectionV1(view, {
      mode: "historical",
      target: old,
      origin: {
        kind: "milestone",
        milestoneId: "m-1",
        milestoneTitle: "Old work",
      },
    });
    expect(view).toMatchObject({ mode: "historical", generation: 2, target: old });
    view = nextProjectViewSelectionV1(view, { mode: "latest" });
    expect(view).toEqual({ mode: "latest", generation: 3 });
    expect(() =>
      parseProjectViewSelectionV1({ mode: "latest", generation: 3, target: old }),
    ).toThrow();
    expect(() =>
      parseProjectViewSelectionV1({
        mode: "historical",
        generation: 4,
        target: { ...old, acceptedRecordId: "bad" },
        origin: { kind: "revision" },
      }),
    ).toThrow();
  });
});

describe("restore delivery observation", () => {
  const phases = { application: { kind: "unknown" }, servedPromotion: { kind: "unknown" } };

  it("accepts the no-source-folder kind and keeps existing receipts decoding unchanged", () => {
    expect(
      parseRestoreDeliveryObservationV1({
        sourceSynchronization: { kind: "not-applicable" },
        ...phases,
      }),
    ).toEqual({ sourceSynchronization: { kind: "not-applicable" }, ...phases });
    for (const known of [UNKNOWN_RESTORE_DELIVERY_V1, UNCHANGED_RESTORE_DELIVERY_V1]) {
      expect(parseRestoreDeliveryObservationV1(JSON.parse(JSON.stringify(known)))).toEqual(known);
    }
    for (const kind of ["pending", "synchronized", "held", "unknown"]) {
      expect(
        parseRestoreDeliveryObservationV1({ sourceSynchronization: { kind }, ...phases })
          .sourceSynchronization.kind,
      ).toBe(kind);
    }
  });

  it("refuses unknown kinds and extra keys on the new kind", () => {
    expect(() =>
      parseRestoreDeliveryObservationV1({
        sourceSynchronization: { kind: "elsewhere" },
        ...phases,
      }),
    ).toThrow(/kind is invalid/u);
    expect(() =>
      parseRestoreDeliveryObservationV1({
        sourceSynchronization: { kind: "not-applicable", acceptedHead: {} },
        ...phases,
      }),
    ).toThrow();
  });
});
