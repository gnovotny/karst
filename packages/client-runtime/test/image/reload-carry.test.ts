/**
 * The reload identity handoff — the import transaction in `runtime/reload-carry.ts`, over an
 * in-memory slot that clears only the exact capsule it holds, as the host-backed port does.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { ReloadStateCapsule, ReloadStateNote } from "@karst/atlas";

import {
  beginReloadImport,
  buildReloadCapsule as buildReloadCapsuleResult,
  RELOAD_CONTINUITY_POLICY_ID,
} from "../../src/image/reload-carry";
import { reloadSlot, type ReloadSlot } from "./reload-slot";

const PROJECT = "prj_reload".padEnd(20, "r");
const IMG_V3 = "img_v3";
const IMG_V4 = "img_v4";
const INTEGRITY_CODE = "KST_RELOAD_STATE_REFUSED";

let notes: ReloadStateNote[] = [];
let slot: ReloadSlot;

function report(note: ReloadStateNote): void {
  notes.push(note);
}

/** The import arguments a certified patch activation supplies. */
function activation(overrides: Partial<Parameters<typeof beginReloadImport>[0]> = {}) {
  return {
    port: slot,
    projectId: PROJECT,
    predecessorImageId: IMG_V3,
    report,
    ...overrides,
  };
}

function cleanLineage(predecessorImageId: string = IMG_V3) {
  return {
    installedImageId: predecessorImageId,
    failedSuccessorId: null,
    failedSlots: [] as const,
    lastObservedImageId: predecessorImageId,
  };
}

function buildReloadCapsule(
  input: Parameters<typeof buildReloadCapsuleResult>[0],
): ReloadStateCapsule {
  const built = buildReloadCapsuleResult(input);
  if (!built.ok)
    throw new Error(`unexpected capsule refusal: ${String(built.diagnostic.params.reason)}`);
  return built.capsule;
}

function identityCapsule(
  overrides: Partial<Parameters<typeof buildReloadCapsuleResult>[0]> = {},
): ReloadStateCapsule {
  const predecessorImageId = overrides.predecessorImageId ?? IMG_V3;
  return buildReloadCapsule({
    projectId: PROJECT,
    predecessorImageId,
    lineage: overrides.lineage ?? cleanLineage(predecessorImageId),
    ...overrides,
  });
}

beforeEach(() => {
  slot = reloadSlot(PROJECT);
  notes = [];
});

describe("reload identity import", () => {
  it("builds an identity capsule with no primitive payload and clears it on success", () => {
    const capsule = identityCapsule();
    expect(capsule).toEqual({
      projectId: PROJECT,
      predecessorImageId: IMG_V3,
      continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
      lineage: cleanLineage(),
    });
    slot.put(capsule);

    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("imported");
    expect(slot.held()).toBe(capsule);
    expect(session.commit()).toEqual({ outcome: "committed" });
    expect(slot.held()).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("retains the capsule when the document dies between import and commit, and the retry imports it", () => {
    slot.put(identityCapsule());
    expect(beginReloadImport(activation()).outcome).toBe("imported");
    expect(slot.held()).toBeDefined();

    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("imported");
    session.commit();
    expect(slot.held()).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it("boots clean and silently from an empty slot", () => {
    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("clean");
    session.commit();
    session.abort();
    expect(notes).toEqual([]);
  });

  it("retains the capsule and reports failed-installation when the activation fails after import", () => {
    slot.put(identityCapsule());
    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("imported");
    session.abort("mount-failed");

    expect(slot.held()).toBeDefined();
    const note = notes.at(-1);
    expect(note?.code).toBe(INTEGRITY_CODE);
    expect(note?.fault).toBe("system");
    expect(note?.params.reason).toBe("failed-installation");
    expect(note?.params.detail).toBe("mount-failed");
    expect(beginReloadImport(activation()).outcome).toBe("imported");
  });

  it("stops on a capsule written against another predecessor and retains it", () => {
    const capsule = identityCapsule();
    slot.put(capsule);

    const session = beginReloadImport(activation({ predecessorImageId: IMG_V4 }));
    expect(session.outcome).toBe("stop");
    expect(session.reason).toBe("predecessor-mismatch");
    expect(slot.held()).toBe(capsule);
    expect(notes.at(-1)).toMatchObject({
      code: INTEGRITY_CODE,
      fault: "system",
      repairId: "report-system-fault",
      params: { reason: "predecessor-mismatch", at: "reload-import" },
    });
  });

  it("retains the capsule and stops when the successor speaks a different carry policy", () => {
    slot.put(identityCapsule({ continuityPolicyId: "client-executor.reload-carry.v0" }));
    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("stop");
    expect(session.reason).toBe("non-crossable");
    expect(slot.held()).toBeDefined();
    expect(notes.at(-1)?.params).toMatchObject({
      reason: "non-crossable",
      expected: RELOAD_CONTINUITY_POLICY_ID,
      found: "client-executor.reload-carry.v0",
    });
  });

  it("stops on a port-reported integrity fault", () => {
    slot = reloadSlot(PROJECT, { fault: "malformed" });
    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("stop");
    expect(notes.at(-1)?.params).toMatchObject({ reason: "malformed", at: "activation-stopped" });
  });

  it("commits through compare-and-clear, so it cannot delete a capsule it never imported", () => {
    slot.put(identityCapsule());
    const session = beginReloadImport(activation());
    expect(session.outcome).toBe("imported");

    const later = identityCapsule({ predecessorImageId: IMG_V4 });
    slot.put(later);
    expect(session.commit()).toEqual({ outcome: "refused", reason: "stale-clear" });
    expect(slot.held()).toBe(later);
    expect(notes.at(-1)?.params).toMatchObject({
      reason: "failed-installation",
      at: "commit-clear",
      detail: "stale-clear",
    });
  });

  it("lineage without partial failure admits only the installed image, never lastObserved", () => {
    const observed = "img_v5_refused";
    const lineage = {
      installedImageId: IMG_V3,
      failedSuccessorId: null,
      failedSlots: [] as const,
      lastObservedImageId: observed,
    };
    slot.put(buildReloadCapsule({ projectId: PROJECT, predecessorImageId: IMG_V3, lineage }));
    const byObserved = beginReloadImport(activation({ predecessorImageId: observed }));
    expect(byObserved.outcome).toBe("stop");
    expect(notes.at(-1)?.params.reason).toBe("predecessor-mismatch");

    const byInstalled = beginReloadImport(activation({ predecessorImageId: IMG_V3 }));
    expect(byInstalled.outcome).toBe("imported");
  });

  it("partial-failure lineage admits only a covering write set, and failedSlots changes the decision", () => {
    const failed = "app/main.tsx#App";
    const extra = "app/main.tsx#Sidebar";
    const lineage = {
      installedImageId: IMG_V3,
      failedSuccessorId: IMG_V4,
      failedSlots: [failed],
      lastObservedImageId: "img_v5_refused",
    };
    slot.put(buildReloadCapsule({ projectId: PROJECT, predecessorImageId: IMG_V4, lineage }));
    const decide = (predecessorImageId: string, writeSlots: readonly string[]) =>
      beginReloadImport(activation({ predecessorImageId, writeSlots })).outcome;

    expect(decide(IMG_V4, [failed])).toBe("imported");
    expect(decide(IMG_V4, [extra])).toBe("stop");
    expect(decide(IMG_V3, [failed])).toBe("stop");
    expect(decide("img_v5_refused", [failed])).toBe("stop");
    expect(notes.map((note) => note.params.reason)).toEqual([
      "predecessor-mismatch",
      "predecessor-mismatch",
      "predecessor-mismatch",
    ]);

    slot.put(
      buildReloadCapsule({
        projectId: PROJECT,
        predecessorImageId: IMG_V4,
        lineage: { ...lineage, failedSlots: [failed, extra] },
      }),
    );
    expect(decide(IMG_V4, [failed])).toBe("stop");
    expect(decide(IMG_V4, [failed, extra])).toBe("imported");
  });

  it("stops on structurally inconsistent lineage rather than importing", () => {
    slot.put({
      projectId: PROJECT,
      predecessorImageId: IMG_V4,
      continuityPolicyId: RELOAD_CONTINUITY_POLICY_ID,
      lineage: {
        installedImageId: IMG_V3,
        failedSuccessorId: IMG_V4,
        failedSlots: [],
        lastObservedImageId: IMG_V4,
      },
    });
    const session = beginReloadImport(
      activation({ predecessorImageId: IMG_V4, writeSlots: ["app/main.tsx#App"] }),
    );
    expect(session.outcome).toBe("stop");
    expect(session.reason).toBe("malformed");
    expect(slot.held()).toBeDefined();
  });

  it("stops on a clean lineage whose predecessorImageId contradicts installedImageId", () => {
    slot.put({ ...identityCapsule(), predecessorImageId: "img_v5_refused" });
    const session = beginReloadImport(activation({ predecessorImageId: IMG_V3 }));
    expect(session.outcome).toBe("stop");
    expect(session.reason).toBe("malformed");
    expect(slot.held()).toBeDefined();
  });

  it("stops on a partial lineage whose predecessorImageId contradicts failedSuccessorId", () => {
    const failed = "app/main.tsx#App";
    slot.put({
      ...buildReloadCapsule({
        projectId: PROJECT,
        predecessorImageId: IMG_V4,
        lineage: {
          installedImageId: IMG_V3,
          failedSuccessorId: IMG_V4,
          failedSlots: [failed],
          lastObservedImageId: IMG_V4,
        },
      }),
      predecessorImageId: IMG_V3,
    });
    const session = beginReloadImport(
      activation({ predecessorImageId: IMG_V4, writeSlots: [failed] }),
    );
    expect(session.outcome).toBe("stop");
    expect(session.reason).toBe("malformed");
    expect(slot.held()).toBeDefined();
  });
});
