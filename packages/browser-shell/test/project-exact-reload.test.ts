import {
  asReleaseImageId,
  type ExactReloadIntent,
  type ExactReloadPreparationId,
  type PatchManifest,
  type ReloadScopeId,
  type ReloadStateCapsule,
} from "@karst/atlas";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it, vi } from "vitest";

import {
  createProjectExactReload,
  PROJECT_EXACT_RELOAD_DISPLACED_KEY,
  PROJECT_EXACT_RELOAD_KEY,
  PROJECT_EXACT_RELOAD_REPORT_SETTLE_MS,
  PROJECT_EXACT_RELOAD_TARGET_KEY,
  projectReloadScope,
} from "../src/project-exact-reload";
import { ProjectUiRecoveryUnavailableErrorV1 } from "../src/project-browser-transport";

const SCOPE = "project-document:http://example.test/app" as ReloadScopeId;
const PREDECESSOR = asReleaseImageId(`b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const SUCCESSOR = asReleaseImageId(`b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const OTHER_SUCCESSOR = asReleaseImageId(`b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

function storage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> & {
  readonly values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    },
  };
}

function capsule(): ReloadStateCapsule {
  return Object.freeze({
    projectId: SCOPE,
    predecessorImageId: PREDECESSOR,
    continuityPolicyId: "client-executor.reload-carry.v2-native",
    lineage: Object.freeze({
      installedImageId: PREDECESSOR,
      failedSuccessorId: null,
      failedSlots: Object.freeze([]),
      lastObservedImageId: PREDECESSOR,
    }),
  });
}

function intent(successorImageId = SUCCESSOR): ExactReloadIntent {
  return Object.freeze({
    reloadScopeId: SCOPE,
    predecessorImageId: PREDECESSOR,
    successorImageId,
  });
}

function manifest(imageId: typeof SUCCESSOR, predecessorImageId = PREDECESSOR): PatchManifest {
  return Object.freeze({ imageId, predecessorImageId }) as PatchManifest;
}

function owner(
  medium: ReturnType<typeof storage>,
  verifyTarget: (value: ExactReloadIntent) => Promise<boolean> = async () => true,
  replaceDocument: () => void = () => {},
) {
  return createProjectExactReload({
    scope: SCOPE,
    storage: medium,
    verifyTarget,
    replaceDocument,
    preparationId: () => "erp:project-test" as ExactReloadPreparationId,
  });
}

describe("project exact reload", () => {
  it("carries one identity capsule across replacement and clears it after the new owner begins", async () => {
    const medium = storage();
    let replacements = 0;
    const first = owner(
      medium,
      async (value) => value.successorImageId === SUCCESSOR,
      () => {
        replacements += 1;
      },
    );
    const prepared = await first.port.prepareExactReload({ intent: intent(), capsule: capsule() });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(replacements).toBe(0);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).not.toBeNull();

    const stored = JSON.parse(medium.getItem(PROJECT_EXACT_RELOAD_KEY)!) as {
      capsule: Record<string, unknown>;
    };
    expect(Object.keys(stored.capsule).sort()).toEqual([
      "continuityPolicyId",
      "lineage",
      "predecessorImageId",
      "projectId",
    ]);
    expect(stored.capsule).not.toHaveProperty("cells");
    expect(stored.capsule).not.toHaveProperty("cellRoster");

    first.port.replaceDocument(prepared.preparation);
    expect(replacements).toBe(1);

    const next = owner(medium, async (value) => value.successorImageId === SUCCESSOR);
    const carry = next.begin(manifest(SUCCESSOR));
    expect(carry?.port.inspect()).toEqual({ outcome: "capsule", capsule: capsule() });
    next.complete();
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBeNull();
  });

  it("rejects a forged preparation without touching the record", async () => {
    const medium = storage();
    const first = owner(medium);
    const prepared = await first.port.prepareExactReload({ intent: intent(), capsule: capsule() });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const encoded = medium.getItem(PROJECT_EXACT_RELOAD_KEY);
    const forged = Object.freeze({
      ...prepared.preparation,
      preparationId: "erp:forged" as typeof prepared.preparation.preparationId,
    });
    expect(() => first.port.replaceDocument(forged)).toThrow(/preparation mismatch/);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBe(encoded);
  });

  it("keys the scope by origin, so a record written before client navigation reaches the reloaded path", async () => {
    const scope = projectReloadScope(new URL("http://example.test/"));
    expect(projectReloadScope(new URL("http://example.test/people/2?tab=a#x"))).toBe(scope);
    expect(projectReloadScope(new URL("http://other.test/"))).not.toBe(scope);

    const medium = storage();
    const at = (s: ReloadScopeId) =>
      createProjectExactReload({
        scope: s,
        storage: medium,
        verifyTarget: async () => true,
        replaceDocument: () => {},
        preparationId: () => "erp:project-test" as ExactReloadPreparationId,
      });
    const scopedIntent = Object.freeze({ ...intent(), reloadScopeId: scope });
    const scopedCapsule = Object.freeze({ ...capsule(), projectId: scope });
    const written = at(scope);
    const prepared = await written.port.prepareExactReload({
      intent: scopedIntent,
      capsule: scopedCapsule,
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    written.port.replaceDocument(prepared.preparation);

    const reloaded = at(projectReloadScope(new URL("http://example.test/people/2")));
    expect(reloaded.begin(manifest(SUCCESSOR))?.port.inspect()).toEqual({
      outcome: "capsule",
      capsule: scopedCapsule,
    });
    reloaded.complete();
    expect(medium.values.size).toBe(0);
  });

  it("displaces a record the reloaded document rejects, so later preparations in the tab proceed", async () => {
    const medium = storage();
    const first = createProjectExactReload({
      scope: SCOPE,
      storage: medium,
      verifyTarget: async () => true,
      reserveTarget: async () => ({ versionId: "pbv_b", cancel() {} }),
      replaceDocument: () => {},
      preparationId: () => "erp:project-test" as ExactReloadPreparationId,
    });
    expect((await first.port.prepareExactReload({ intent: intent(), capsule: capsule() })).ok).toBe(
      true,
    );
    const encoded = medium.getItem(PROJECT_EXACT_RELOAD_KEY);

    // The reloaded document runs another successor: refused, and the record leaves the slot.
    const reloaded = owner(medium);
    expect(reloaded.reconcileServed("pbv_b")).toBeUndefined();
    expect(() => reloaded.begin(manifest(OTHER_SUCCESSOR))).toThrow(
      /KST_RELOAD_STATE_REFUSED: .*successor mismatch; record displaced/,
    );
    expect(medium.getItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY)).toBe(encoded);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBeNull();
    expect(medium.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY)).toBeNull();

    // The next reload in the tab prepares instead of refusing `slot-occupied`.
    const next = await reloaded.port.prepareExactReload({
      intent: intent(OTHER_SUCCESSOR),
      capsule: capsule(),
    });
    expect(next.ok).toBe(true);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).not.toBeNull();
  });

  it("keeps a record begin accepted out of the slot, so a boot that fails before completing does not block later preparations", async () => {
    const medium = storage();
    const first = createProjectExactReload({
      scope: SCOPE,
      storage: medium,
      verifyTarget: async () => true,
      reserveTarget: async () => ({ versionId: "pbv_b", cancel() {} }),
      replaceDocument: () => {},
      preparationId: () => "erp:project-test" as ExactReloadPreparationId,
    });
    expect((await first.port.prepareExactReload({ intent: intent(), capsule: capsule() })).ok).toBe(
      true,
    );
    const encoded = medium.getItem(PROJECT_EXACT_RELOAD_KEY);

    // The reloaded document accepts the record; its boot then refuses the capsule (no `complete`).
    const reloaded = owner(medium);
    expect(reloaded.reconcileServed("pbv_b")).toBeUndefined();
    expect(reloaded.begin(manifest(SUCCESSOR))?.port.inspect()).toEqual({
      outcome: "capsule",
      capsule: capsule(),
    });
    expect(medium.getItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY)).toBe(encoded);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBeNull();
    expect(medium.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY)).toBeNull();

    // The next reload in the tab prepares instead of refusing `slot-occupied`.
    const next = await reloaded.port.prepareExactReload({
      intent: intent(OTHER_SUCCESSOR),
      capsule: capsule(),
    });
    expect(next.ok).toBe(true);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).not.toBeNull();

    // A boot that commits drops its displaced copy: nothing remains.
    const committed = owner(medium);
    expect(committed.begin(manifest(OTHER_SUCCESSOR))).toBeDefined();
    committed.complete();
    expect(medium.values.size).toBe(0);
  });

  it("refuses a stale target before writing a reload record", async () => {
    const medium = storage();
    const stale = owner(medium, async () => false);
    await expect(stale.port.resolveExactReload(intent())).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_RELOAD_STATE_REFUSED", params: { reason: "preparation-mismatch" } },
    });
    await expect(
      stale.port.prepareExactReload({ intent: intent(), capsule: capsule() }),
    ).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_RELOAD_STATE_REFUSED", params: { reason: "preparation-mismatch" } },
    });
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBeNull();
  });

  it("writes the reserved target with the record and cancels the reservation when the write fails", async () => {
    const medium = storage();
    const cancelled: string[] = [];
    const reserving = (write = true) =>
      createProjectExactReload({
        scope: SCOPE,
        storage: write
          ? medium
          : {
              ...medium,
              setItem() {
                throw new Error("quota");
              },
            },
        verifyTarget: async () => {
          throw new Error("reservation replaces verification");
        },
        reserveTarget: async () => ({
          versionId: "pbv_b",
          cancel: () => {
            cancelled.push("pbv_b");
          },
        }),
        replaceDocument: () => {},
        preparationId: () => "erp:project-test" as ExactReloadPreparationId,
      });
    await expect(
      reserving(false).port.prepareExactReload({ intent: intent(), capsule: capsule() }),
    ).resolves.toMatchObject({ ok: false, diagnostic: { params: { reason: "storage-refused" } } });
    expect(cancelled).toEqual(["pbv_b"]);
    expect(medium.values.size).toBe(0);

    const prepared = await reserving().port.prepareExactReload({
      intent: intent(),
      capsule: capsule(),
    });
    expect(prepared.ok).toBe(true);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY)).toBe("pbv_b");
    expect(cancelled).toEqual(["pbv_b"]);
  });

  it("refuses without writing when no target can be reserved", async () => {
    const medium = storage();
    const refused = createProjectExactReload({
      scope: SCOPE,
      storage: medium,
      verifyTarget: async () => true,
      reserveTarget: async () => undefined,
      replaceDocument: () => {},
      preparationId: () => "erp:project-test" as ExactReloadPreparationId,
    });
    await expect(
      refused.port.prepareExactReload({ intent: intent(), capsule: capsule() }),
    ).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_RELOAD_STATE_REFUSED", params: { reason: "preparation-mismatch" } },
    });
    expect(medium.values.size).toBe(0);
  });

  it("marks a refusal superseded when a later release took the target's place", async () => {
    // BUGS #6620: the host refuses a target no longer selected (`selection-moved`) or out of its
    // window (`missing`); the page must not treat that release as a failed successor.
    const refusedWith = async (reason: string) => {
      const medium = storage();
      const result = await createProjectExactReload({
        scope: SCOPE,
        storage: medium,
        verifyTarget: async () => true,
        reserveTarget: async () => Promise.reject(new ProjectUiRecoveryUnavailableErrorV1(reason)),
        replaceDocument: () => {},
        preparationId: () => "erp:project-test" as ExactReloadPreparationId,
      }).port.prepareExactReload({ intent: intent(), capsule: capsule() });
      expect(medium.values.size).toBe(0);
      return result;
    };
    for (const reason of ["selection-moved", "missing"])
      expect(await refusedWith(reason)).toMatchObject({
        ok: false,
        superseded: true,
        diagnostic: { code: "KST_RELOAD_TARGET_UNAVAILABLE", params: { reason } },
      });
    for (const reason of ["host-unavailable", "not-issued"])
      expect(await refusedWith(reason)).not.toHaveProperty("superseded");
  });

  it("displaces a record whose document was served another release than its reserved target", async () => {
    const medium = storage();
    const first = createProjectExactReload({
      scope: SCOPE,
      storage: medium,
      verifyTarget: async () => true,
      reserveTarget: async () => ({ versionId: "pbv_b", cancel() {} }),
      replaceDocument: () => {},
      preparationId: () => "erp:project-test" as ExactReloadPreparationId,
    });
    expect((await first.port.prepareExactReload({ intent: intent(), capsule: capsule() })).ok).toBe(
      true,
    );
    const encoded = medium.getItem(PROJECT_EXACT_RELOAD_KEY);

    // Served the reserved release: the record stays for `begin`.
    expect(owner(medium).reconcileServed("pbv_b")).toBeUndefined();
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBe(encoded);

    // Served C (another tab consumed the target): kept in the displaced slot, never applied.
    expect(owner(medium).reconcileServed("pbv_c")).toMatchObject({
      code: "KST_RELOAD_RELEASE_MISMATCH",
      params: {
        reason: "served-another-release",
        expectedVersionId: "pbv_b",
        servedVersionId: "pbv_c",
      },
    });
    expect(medium.getItem(PROJECT_EXACT_RELOAD_DISPLACED_KEY)).toBe(encoded);
    expect(medium.getItem(PROJECT_EXACT_RELOAD_KEY)).toBeNull();
    expect(medium.getItem(PROJECT_EXACT_RELOAD_TARGET_KEY)).toBeNull();
    expect(owner(medium).begin(manifest(SUCCESSOR))).toBeUndefined();
  });

  it("replaces the document without a record when the successor does not follow this document", async () => {
    const medium = storage();
    let replacements = 0;
    const MISSED = asReleaseImageId(`b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
    const catchUp = createProjectExactReload({
      scope: SCOPE,
      storage: medium,
      verifyTarget: async () => false,
      targetPredecessor: (value) => (value.successorImageId === SUCCESSOR ? MISSED : undefined),
      replaceDocument: () => {
        replacements += 1;
      },
      preparationId: () => "erp:project-test" as ExactReloadPreparationId,
    });
    await expect(catchUp.port.resolveExactReload(intent())).resolves.toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_CLIENT_REVISION_DELIVERY_REFUSED",
        params: { kind: "inapplicable", imageId: SUCCESSOR, expected: PREDECESSOR, found: MISSED },
      },
    });
    expect(replacements).toBe(1);
    expect(medium.values.size).toBe(0);
    // An exact successor still takes the verified path and never replaces plainly.
    await expect(catchUp.port.resolveExactReload(intent(OTHER_SUCCESSOR))).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_RELOAD_STATE_REFUSED" },
    });
    expect(replacements).toBe(1);
  });

  it("posts the inapplicable-successor report and lets it settle before replacing the document", async () => {
    const MISSED = asReleaseImageId(`b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
    const run = (post: () => Promise<unknown>) => {
      const events: string[] = [];
      const catchUp = createProjectExactReload({
        scope: SCOPE,
        storage: storage(),
        verifyTarget: async () => false,
        targetPredecessor: () => MISSED,
        replaceDocument: () => {
          events.push("replace");
        },
        postDiagnostic: (diagnostic) => {
          events.push(`post:${diagnostic.code}`);
          return post();
        },
        preparationId: () => "erp:project-test" as ExactReloadPreparationId,
      });
      return { events, resolved: catchUp.port.resolveExactReload(intent()) };
    };

    // Settled post: the reload follows it.
    let settle!: () => void;
    const held = run(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(held.events).toEqual(["post:KST_CLIENT_REVISION_DELIVERY_REFUSED"]);
    settle();
    await expect(held.resolved).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" },
    });
    expect(held.events).toEqual(["post:KST_CLIENT_REVISION_DELIVERY_REFUSED", "replace"]);

    // A failed post is tolerated.
    const failed = run(() => Promise.reject(new Error("offline")));
    await expect(failed.resolved).resolves.toMatchObject({
      ok: false,
      diagnostic: { code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" },
    });
    expect(failed.events).toEqual(["post:KST_CLIENT_REVISION_DELIVERY_REFUSED", "replace"]);

    // A post that never settles delays the reload only by the bound.
    vi.useFakeTimers();
    try {
      const hung = run(() => new Promise<never>(() => {}));
      await vi.advanceTimersByTimeAsync(PROJECT_EXACT_RELOAD_REPORT_SETTLE_MS - 1);
      expect(hung.events).toEqual(["post:KST_CLIENT_REVISION_DELIVERY_REFUSED"]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(hung.resolved).resolves.toMatchObject({
        ok: false,
        diagnostic: { code: "KST_CLIENT_REVISION_DELIVERY_REFUSED" },
      });
      expect(hung.events).toEqual(["post:KST_CLIENT_REVISION_DELIVERY_REFUSED", "replace"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
