import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({
  abandon: vi.fn(),
  dispose: vi.fn(),
  /** Whether a fake host's attempts can be kept between turns (a save adopts them). */
  keeps: false,
}));

vi.mock("@karst/authoring/project-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@karst/authoring/project-session")>();
  return {
    ...original,
    abandonProjectAuthoringAttemptV1: lifecycle.abandon,
    disposeProjectAuthoringAttemptsV1: lifecycle.dispose,
    keepProjectAuthoringAttemptV1: (
      ...args: Parameters<typeof original.keepProjectAuthoringAttemptV1>
    ) => lifecycle.keeps || original.keepProjectAuthoringAttemptV1(...args),
    takeKeptProjectAuthoringAttemptV1: (
      ...args: Parameters<typeof original.takeKeptProjectAuthoringAttemptV1>
    ) => lifecycle.keeps || original.takeKeptProjectAuthoringAttemptV1(...args),
  };
});

import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  admissionAssessmentV2,
  type AdmissionAssessmentV2,
  type ProjectSnapshotV3,
  type ResolvedDerivationContextV1,
} from "@karst/authoring";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { browserStorageQuotaExceeded } from "../src/diagnostics.js";
import { createFinalAuthoringInvocationEngineV1 } from "../src/project-authoring-invocation.js";
import { HistoryStateError } from "../src/project-history-diagnostics.js";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import type { ProjectAuthoringHostV2 } from "../src/project-authoring-host.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  SourceTargetBasisGoneErrorV1,
  sourceTargetDraftChangesV1,
} from "../src/source-target-authoring.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { authoredSiteRoster } from "@karst/atlas";
import { offerCallStep } from "./helpers/scripted-call-sessions.js";

const named = <P extends string>(prefix: P, value: number): `${P}${string}` =>
  `${prefix}${value.toString(16).padStart(2, "0").repeat(16)}`;
const b3 = (value: number): `b3:${string}` => named("b3:", value);
const INVOCATION = named("ati1_b3:", 1);
const REQUEST = new TextEncoder().encode("lifecycle exception window");
const SOURCE = new TextEncoder().encode("export const value = 1;\n");
const TARGET = new TextEncoder().encode("export const value = 2;\n");

function fixture(policyId = 11, outcome: "allow" | "confirmation-required" = "allow") {
  const snapshot: ProjectSnapshotV3 = Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: named("apr2_b3:", 2),
      acceptedRecordId: named("aprr3_b3:", 3),
    }),
    head: Object.freeze({
      sessionId: "invocation-lifecycle",
      walEpoch: "invocation-lifecycle-epoch",
      seq: 0,
      projectId: named("npr2_b3:", 4),
    }),
    derivationContextId: named("dc1_b3:", 5),
  });
  const head = Object.freeze({ ...snapshot.head, seq: 1, projectId: named("npr2_b3:", 6) });
  const sourceManifestId = named("sm1_b3:", 7);
  const projectAssetManifestId = named("pam1_b3:", 8);
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const occurrence = Object.freeze({
    revision: 2 as const,
    kind: "successor" as const,
    requestId: named("paor2_b3:", 9),
    head,
    acceptedRevisionId,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
    headProjectId: head.projectId,
    from: Object.freeze({
      head: snapshot.head,
      acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
    }),
  });
  const assessment = admissionAssessmentV2({
    revision: 2,
    preparedId: named("prep3_b3:", 10),
    occurrence,
    policy: Object.freeze({
      revision: 1,
      gateRuleEpoch: "gate/lifecycle",
      policyContextId: b3(policyId),
    }),
    outcome,
    ...(outcome === "allow" ? {} : { reasons: Object.freeze(["removes-authored-objects"]) }),
    diagnostics: Object.freeze([]),
  } as never) as Exclude<AdmissionAssessmentV2, { readonly outcome: "refuse" }>;
  const candidate = Object.freeze({ gate: Object.freeze({ assessment }) });
  let current = snapshot;
  const host = Object.freeze({
    acceptedSnapshot: () => current,
    authoring: Object.freeze({
      assess: vi.fn(
        async () => Object.freeze({ kind: "ready", candidate, work: Object.freeze({}) }) as never,
      ),
      commit: vi.fn(async (..._args: unknown[]): Promise<never> => {
        throw new Error("this case must not commit");
      }),
    }),
    recovery: Object.freeze({
      recoverAccepted: vi.fn(async () => {
        throw new Error("recovery must not run");
      }),
      recoverNative: vi.fn(async () => {
        throw new Error("recovery must not run");
      }),
    }),
  });
  const history = Object.freeze({
    lookupInvocation: vi.fn(() => Object.freeze({ kind: "absent" }) as never),
    loadAcceptedRevision: vi.fn(
      async (_selector: { acceptedRevisionId: string }): Promise<never> => {
        throw new Error("history loads must not run");
      },
    ),
  });
  const input = {
    host: host as never,
    history: history as never,
    derivationContext: async () =>
      ({ id: snapshot.derivationContextId }) as ResolvedDerivationContextV1,
    delivery: Object.freeze({
      deliver: vi.fn(async () => {
        throw new Error("delivery must not run");
      }),
    }),
  };
  const change = Object.freeze({
    kind: "source-change" as const,
    version: 1 as const,
    basis: snapshot,
    changes: Object.freeze([
      Object.freeze({
        operation: "replace-source-unit" as const,
        path: "src/app.tsx",
        expectedContentHash: hashCanonicalId("b3:", SOURCE),
        source: TARGET,
      }),
    ]),
  });
  const moveHead = (to: ProjectSnapshotV3) => {
    current = to;
  };
  return { input, host, history, candidate, assessment, change, snapshot, moveHead };
}

type Engine = ReturnType<typeof createFinalAuthoringInvocationEngineV1>;

/** One `reprint`-shaped call whose plan returns `change`. */
function call(
  engine: Engine,
  change: ReturnType<typeof fixture>["change"],
  overrides: Partial<Parameters<Engine["run"]>[0]> = {},
) {
  return engine.run({
    toolName: "reprint",
    transport: "mcp",
    invocationId: INVOCATION,
    requestBytes: REQUEST,
    plan: async () => ({ kind: "changes", changes: change.changes as never }),
    ...overrides,
  });
}

async function runOnce(
  input: ReturnType<typeof fixture>["input"],
  change: ReturnType<typeof fixture>["change"],
  additions: Partial<Parameters<typeof createFinalAuthoringInvocationEngineV1>[0]> = {},
) {
  const engine = createFinalAuthoringInvocationEngineV1({ ...input, ...additions } as never);
  return { engine, result: await call(engine, change) };
}

describe("final authoring invocation attempt lifecycle", () => {
  beforeEach(() => {
    lifecycle.abandon
      .mockReset()
      .mockResolvedValue(Object.freeze({ kind: "released", work: Object.freeze({}) }));
    lifecycle.dispose.mockReset().mockResolvedValue(Object.freeze([]));
  });

  it("abandons the exact ready candidate when work observation throws", async () => {
    const h = fixture();
    const { result } = await runOnce(h.input, h.change, {
      observeWork() {
        throw new Error("observer failed");
      },
    });
    expect(result).toMatchObject({ kind: "held" });
    expect(lifecycle.abandon).toHaveBeenCalledExactlyOnceWith(h.host.authoring, h.candidate);
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
  });

  it("answers a failed COMMIT held and keeps nothing, so a retry runs again", async () => {
    const h = fixture();
    const quota = {
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      message: "browser storage quota exceeded",
    };
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [quota],
      work: {},
    } as never);
    const { engine, result } = await runOnce(h.input, h.change);
    expect(result).toMatchObject({ kind: "held", diagnostics: [quota] });
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "refused",
      diagnostics: [quota],
      work: {},
    } as never);
    expect(await call(engine, h.change)).toMatchObject({ kind: "refused" });
    expect(h.history.lookupInvocation).toHaveBeenCalledTimes(2);
    expect(h.host.authoring.commit).toHaveBeenCalledTimes(2);
  });

  it("holds on a browser storage-folder failure with its code and typed repair", async () => {
    const h = fixture();
    const { result } = await runOnce(h.input, h.change, {
      observeWork() {
        throw browserStorageQuotaExceeded("storage-folder");
      },
    });
    expect(result).toMatchObject({
      kind: "held",
      diagnostics: [
        {
          code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
          fault: "user",
          repair: { id: "free-browser-storage", params: { component: "storage-folder" } },
        },
      ],
    });
  });

  it("answers a confirmation-required assessment without parking or committing, and replays it", async () => {
    const h = fixture(11, "confirmation-required");
    h.host.authoring.assess.mockResolvedValue(
      Object.freeze({
        kind: "confirmation-required",
        candidate: h.candidate,
        work: Object.freeze({}),
      }) as never,
    );
    const { engine, result } = await runOnce(h.input, h.change);
    expect(result).toMatchObject({
      kind: "confirmation-required",
      snapshot: h.snapshot,
      assessment: { reasons: ["removes-authored-objects"] },
    });
    // The candidate is released as soon as it is assessed: nothing holds a later writer.
    expect(lifecycle.abandon).toHaveBeenCalledExactlyOnceWith(h.host.authoring, h.candidate);
    expect(await call(engine, h.change)).toBe(result);
    expect(h.host.authoring.assess).toHaveBeenCalledOnce();
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
  });

  it("answers stale when the head moves while the call plans", async () => {
    const h = fixture();
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    const moved = { ...h.snapshot, head: { ...h.snapshot.head, seq: 7 } };
    const result = await call(engine, h.change, {
      plan: async () => {
        const changes = h.change.changes;
        // Another writer commits after the call bound its head.
        h.moveHead(moved);
        return { kind: "changes", changes: changes as never };
      },
    });
    expect(result).toMatchObject({
      kind: "stale",
      diagnostics: [{ code: "KST_ACCEPTED_HEAD_CHANGED" }],
    });
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
  });

  it("retains one successful disposal result for concurrent callers", async () => {
    const h = fixture();
    const releases = Object.freeze([
      Object.freeze({ kind: "released" as const, work: Object.freeze({}) }),
    ]);
    lifecycle.dispose.mockResolvedValueOnce(releases);
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    if (engine.dispose === undefined) throw new Error("authoring disposal is unavailable");

    const first = engine.dispose();
    const second = engine.dispose();
    expect(second).toBe(first);
    await expect(first).resolves.toBe(releases);
    await expect(second).resolves.toBe(releases);
    expect(lifecycle.dispose).toHaveBeenCalledExactlyOnceWith(h.host.authoring);
  });

  it("retains one held disposal error for sequential callers", async () => {
    const h = fixture();
    const diagnostic = Object.freeze({
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system",
      message: "settlement held",
    });
    const releases = Object.freeze([
      Object.freeze({ kind: "released", work: Object.freeze({}) }),
      Object.freeze({
        kind: "held",
        diagnostics: Object.freeze([diagnostic]),
        work: Object.freeze({}),
      }),
    ]);
    lifecycle.dispose.mockResolvedValueOnce(releases);
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    if (engine.dispose === undefined) throw new Error("authoring disposal is unavailable");

    const first = engine.dispose();
    const failure = await first.catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "FinalAuthoringAttemptDisposalError",
      releases,
      diagnostics: [diagnostic],
    });
    const second = engine.dispose();
    expect(second).toBe(first);
    await expect(second).rejects.toBe(failure);
    expect(lifecycle.dispose).toHaveBeenCalledExactlyOnceWith(h.host.authoring);
  });
});

/** A committing invocation over stubbed gate and history. */
function committingFixture() {
  const h = fixture();
  const { assessment, snapshot } = h;
  const occurrence = assessment.occurrence;
  const candidate = Object.freeze({
    prepared: Object.freeze({
      preparedId: assessment.preparedId,
      occurrenceRequest: Object.freeze({ requestId: occurrence.requestId }),
      derivationContextId: snapshot.derivationContextId,
    }),
    occurrence,
    gate: Object.freeze({ assessment }),
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
    },
    acceptedRevisionId: occurrence.acceptedRevisionId,
    head: occurrence.head,
    sourceManifestId: occurrence.sourceManifestId,
    projectAssetManifestId: occurrence.projectAssetManifestId,
    normalizedProjectRevisionId: occurrence.normalizedProjectRevisionId,
    derivedManifestId: named("dm2_b3:", 63),
    derivationAuthority: {
      kind: "derivation-context",
      derivationContextId: snapshot.derivationContextId,
    },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: assessment.preparedId,
      assessment: { kind: "admission-assessment", admissionAssessmentId: assessment.assessmentId },
    }),
    authoredSites: {
      rosterId: b3(64),
      correspondenceId: named("pci1_b3:", 67),
      lineageWitnessIds: [],
    },
    clientArtifactAuthorityId: b3(65),
    serverArtifactAuthorityId: b3(66),
  });
  h.host.authoring.assess.mockResolvedValue(
    Object.freeze({ kind: "ready", candidate, work: Object.freeze({}) }) as never,
  );
  h.host.authoring.commit.mockResolvedValue(
    Object.freeze({ kind: "accepted", accepted, work: Object.freeze({}) }) as never,
  );
  h.input.delivery.deliver.mockResolvedValue(
    Object.freeze({
      sourceSynchronization: { kind: "synchronized", acceptedHead: accepted.head },
      application: { kind: "active", acceptedHead: accepted.head },
      servedPromotion: { kind: "served", acceptedHead: accepted.head },
    }) as never,
  );
  /** History as it reads once the call's COMMIT recorded `key`. */
  /** The committed revision as head, as it reads after a restart. */
  const head = Object.freeze({
    ...snapshot,
    accepted: Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    }),
    head: accepted.head,
  });
  /**
   * History as it reads once the call's COMMIT recorded `key` and the revision became the head;
   * `changed` holds the module bytes the revision wrote over its predecessor's.
   */
  const committed = (
    key: unknown,
    changed: Readonly<Record<string, Uint8Array>> = { "src/app.tsx": TARGET },
  ) => {
    h.moveHead(head);
    h.history.lookupInvocation.mockReturnValue({
      kind: "committed",
      accepted,
      previous: snapshot.accepted,
      key,
    } as never);
    const before: Record<string, Uint8Array> = { "src/app.tsx": SOURCE };
    const after = { ...before, ...changed };
    h.history.loadAcceptedRevision.mockImplementation(
      async (selector: { acceptedRevisionId: string }) =>
        ({
          kind: "loaded",
          material: {
            source: {
              files: [
                ...Object.entries(
                  selector.acceptedRevisionId === accepted.acceptedRevisionId ? after : before,
                ).map(([path, bytes]) => ({ path, kind: "module", bytes })),
                { path: "src/app.css", kind: "stylesheet", bytes: SOURCE },
              ],
            },
          },
          work: {},
        }) as never,
    );
  };
  return { ...h, candidate, accepted, committed, head };
}

describe("final authoring invocation commit", () => {
  beforeEach(() => {
    lifecycle.abandon
      .mockReset()
      .mockResolvedValue(Object.freeze({ kind: "released", work: Object.freeze({}) }));
    lifecycle.dispose.mockReset().mockResolvedValue(Object.freeze([]));
  });
  const KEY = {
    invocationId: INVOCATION,
    attachment: "engine:reprint/mcp",
    fingerprint: expect.stringMatching(/^atr1_b3:[0-9a-f]{32}$/u),
  };

  it("commits under the invocation key; a retry replays in process and answers from history after a restart", async () => {
    const h = committingFixture();
    const { engine, result } = await runOnce(h.input, h.change);
    expect(result).toMatchObject({
      kind: "accepted",
      accepted: { acceptedRecordId: h.accepted.acceptedRecordId },
      paths: ["src/app.tsx"],
      delivery: { application: { kind: "active" }, servedPromotion: { kind: "served" } },
      diagnostics: [],
    });
    // An MCP call is the agent's.
    expect(h.host.authoring.commit).toHaveBeenCalledExactlyOnceWith(
      h.candidate,
      undefined,
      expect.anything(),
      "agent",
      undefined,
      KEY,
    );
    expect(await call(engine, h.change)).toBe(result);
    expect(h.history.lookupInvocation).toHaveBeenCalledOnce();

    // A fresh engine (a restart) finds the key in history and never plans or commits again.
    const key = h.host.authoring.commit.mock.calls[0]![5];
    h.committed(key);
    const plan = vi.fn();
    const restarted = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(restarted, h.change, { plan })).toMatchObject({
      kind: "accepted",
      accepted: { acceptedRecordId: h.accepted.acceptedRecordId },
      paths: ["src/app.tsx"],
      delivery: { application: { kind: "active" } },
      diagnostics: [],
    });
    expect(plan).not.toHaveBeenCalled();
    expect(h.host.authoring.commit).toHaveBeenCalledOnce();
    expect(h.input.delivery.deliver).toHaveBeenCalledTimes(2);
  });

  it("commits a program-direct call, such as `karst reprint`, as a Studio edit", async () => {
    const h = committingFixture();
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(engine, h.change, { transport: "program-direct" })).toMatchObject({
      kind: "accepted",
    });
    expect(h.host.authoring.commit.mock.calls[0]![3]).toBe("studio");
  });

  it("refuses an id bound to other request bytes or another caller, keeping the owner's answer", async () => {
    const h = committingFixture();
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    const accepted = await call(engine, h.change);
    expect(accepted).toMatchObject({ kind: "accepted" });
    expect(
      await call(engine, h.change, { requestBytes: new TextEncoder().encode("other bytes") }),
    ).toMatchObject({ kind: "refused", diagnostics: [{ code: "KST_TOOL_INVOCATION_ID_REUSED" }] });
    expect(await call(engine, h.change, { toolName: "program-promote" })).toMatchObject({
      kind: "refused",
      diagnostics: [{ repair: { params: { reason: "identity-conflict" } } }],
    });
    expect(await call(engine, h.change)).toBe(accepted);

    // History's key binds the id the same way after a restart; a source target's key differs.
    h.committed({ invocationId: INVOCATION, attachment: "b3:conversation", fingerprint: "b3:x" });
    const restarted = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(restarted, h.change)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TOOL_INVOCATION_ID_REUSED" }],
    });
    expect(h.host.authoring.commit).toHaveBeenCalledOnce();
  });

  it("answers an indeterminate COMMIT reconciling, keeping nothing; the retry's lookup finds the commit", async () => {
    const h = committingFixture();
    const ambiguity = {
      code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
      fault: "system",
      message: "commit outcome unknown",
    };
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [ambiguity],
      work: {},
    } as never);
    const { engine, result } = await runOnce(h.input, h.change);
    expect(result).toMatchObject({ kind: "reconciling", diagnostics: [ambiguity] });
    expect(h.input.delivery.deliver).not.toHaveBeenCalled();
    h.committed(h.host.authoring.commit.mock.calls[0]![5]);
    expect(await call(engine, h.change)).toMatchObject({
      kind: "accepted",
      paths: ["src/app.tsx"],
    });
    expect(h.host.authoring.commit).toHaveBeenCalledOnce();
  });

  it("answers from history only the request's paths; a commit that changed none of them answers no paths", async () => {
    const h = committingFixture();
    const key = { invocationId: INVOCATION, attachment: "engine:reprint/mcp", fingerprint: "" };
    const { result } = await runOnce(h.input, h.change);
    key.fingerprint = (h.host.authoring.commit.mock.calls[0]![5] as typeof key).fingerprint;
    expect(result).toMatchObject({ kind: "accepted", paths: ["src/app.tsx"] });
    const requested = (path: string) => path === "src/app.tsx";
    // Auto-repair also rewrote a module the request did not name.
    h.committed(key, { "src/app.tsx": TARGET, "src/repaired.tsx": TARGET });
    const restarted = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(restarted, h.change, { requested })).toMatchObject({
      kind: "accepted",
      paths: ["src/app.tsx"],
      delivery: { application: { kind: "active" } },
    });
    // A revision that changed no requested module's bytes is still the call's commit.
    h.committed(key, { "src/repaired.tsx": TARGET });
    const again = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(again, h.change, { requested })).toMatchObject({
      kind: "accepted",
      paths: [],
      diagnostics: [],
    });
    expect(h.host.authoring.commit).toHaveBeenCalledOnce();
  });

  it("answers the head from history as pending while a historical view is selected, and does not keep it", async () => {
    const h = committingFixture();
    await runOnce(h.input, h.change);
    h.committed(h.host.authoring.commit.mock.calls[0]![5]);
    let historical = true;
    const authoringGuard = async () => {
      if (historical) throw new HistoryStateError("historical-mode", "Return to latest.");
    };
    const deliveries = h.input.delivery.deliver.mock.calls.length;
    const restarted = createFinalAuthoringInvocationEngineV1({
      ...h.input,
      authoringGuard,
    } as never);
    expect(await call(restarted, h.change)).toMatchObject({
      kind: "accepted",
      paths: ["src/app.tsx"],
      delivery: {
        sourceSynchronization: { kind: "pending", acceptedHead: h.accepted.head },
        application: { kind: "none" },
        servedPromotion: { kind: "pending", acceptedHead: h.accepted.head },
      },
      diagnostics: [],
    });
    expect(h.input.delivery.deliver).toHaveBeenCalledTimes(deliveries);
    // Not kept: once latest is selected again, the retry delivers.
    historical = false;
    expect(await call(restarted, h.change)).toMatchObject({
      kind: "accepted",
      delivery: { application: { kind: "active" } },
    });
    expect(h.input.delivery.deliver).toHaveBeenCalledTimes(deliveries + 1);
  });

  it("delivers from history only the head: a superseded revision answers without the port", async () => {
    const h = committingFixture();
    await runOnce(h.input, h.change);
    const key = h.host.authoring.commit.mock.calls[0]![5];
    h.committed(key);
    const later = {
      ...h.head,
      accepted: { ...h.head.accepted, acceptedRecordId: named("aprr3_b3:", 70) },
    };
    h.moveHead(later);
    const deliveries = h.input.delivery.deliver.mock.calls.length;
    const restarted = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(restarted, h.change)).toMatchObject({
      kind: "accepted",
      paths: ["src/app.tsx"],
      delivery: {
        sourceSynchronization: { kind: "superseded", acceptedHead: h.accepted.head },
        application: { kind: "none" },
        servedPromotion: { kind: "none" },
      },
      diagnostics: [],
    });
    expect(h.input.delivery.deliver).toHaveBeenCalledTimes(deliveries);
  });

  it("answers an answered id before the caller's new-call guard, which refuses without keeping", async () => {
    const h = committingFixture();
    const { engine, result } = await runOnce(h.input, h.change);
    const dirty = {
      code: "KST_HISTORY_STATE_CONFLICT",
      fault: "user",
      message: "a draft is dirty",
    };
    const refuseNew = vi.fn(async () => [dirty] as const);
    expect(await call(engine, h.change, { refuseNew })).toBe(result);
    h.committed(h.host.authoring.commit.mock.calls[0]![5]);
    const restarted = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(restarted, h.change, { refuseNew })).toMatchObject({ kind: "accepted" });
    expect(refuseNew).not.toHaveBeenCalled();
    const other = named("ati1_b3:", 9);
    h.history.lookupInvocation.mockReturnValue({ kind: "absent" } as never);
    expect(await call(restarted, h.change, { invocationId: other, refuseNew })).toMatchObject({
      kind: "refused",
      diagnostics: [dirty],
    });
    refuseNew.mockResolvedValueOnce(null as never);
    // Not kept: the guard runs again for the same id.
    await call(restarted, h.change, { invocationId: other, refuseNew });
    expect(refuseNew).toHaveBeenCalledTimes(2);
  });

  it("answers reconciling while history is poisoned, planning nothing", async () => {
    const h = committingFixture();
    const poisoned = {
      code: "KST_HISTORY_WRITE_OUTCOME_UNKNOWN",
      fault: "system",
      message: "history is poisoned",
    };
    h.history.lookupInvocation.mockReturnValue({ kind: "held", diagnostics: [poisoned] } as never);
    const plan = vi.fn();
    const engine = createFinalAuthoringInvocationEngineV1(h.input as never);
    expect(await call(engine, h.change, { plan })).toMatchObject({
      kind: "reconciling",
      diagnostics: [poisoned],
    });
    expect(plan).not.toHaveBeenCalled();
    // Nothing kept: once reopen settles history, the retry asks again.
    h.history.lookupInvocation.mockReturnValue({ kind: "absent" } as never);
    expect(await call(engine, h.change)).toMatchObject({ kind: "accepted" });
  });
});

/** The accepted record a project save's commit returns, whose basis is the save's answer. */
function committedRecord(snapshot: ProjectSnapshotV3) {
  return {
    ...snapshot.accepted,
    acceptedRevisionId: named("apr2_b3:", 16),
    acceptedRecordId: named("aprr3_b3:", 17),
    head: snapshot.head,
    derivationAuthority: { derivationContextId: snapshot.derivationContextId },
  };
}

function sourceTargetFixture(outcome: "allow" | "confirmation-required" = "allow") {
  const h = fixture(11, outcome);
  let current: ProjectSnapshotV3 | null = h.snapshot;
  const context = { id: h.snapshot.derivationContextId } as ResolvedDerivationContextV1;
  const candidate = {
    ...h.candidate,
    revisionMetadata: { title: "Exact cold request", milestoneId: null },
  };
  const cold = {
    kind: "cold-required",
    reason: "installed-checker-state-missing",
    work: {},
  } as const;
  const recovered = { outcome: { kind: "recovered" }, work: {} } as const;
  const host = {
    ...h.host,
    acceptedSnapshot: () => current,
    acceptedAuthoredSiteRoster: async () => ({
      kind: "available",
      roster: authoredSiteRoster({ revision: 1, head: h.snapshot.head, rows: [] }),
      sourceComments: [],
    }),
    authoring: {
      ...h.host.authoring,
      assess: vi.fn<ProjectAuthoringHostV2["authoring"]["assess"]>(
        async () => ({ kind: "ready", candidate, work: {} }) as never,
      ),
    },
    recovery: {
      ...h.host.recovery,
      recoverAccepted: vi.fn<ProjectAuthoringHostV2["recovery"]["recoverAccepted"]>(
        async () => recovered as never,
      ),
    },
  };
  const accepted = {
    ...h.snapshot.accepted,
    head: h.snapshot.head,
    derivationAuthority: { derivationContextId: h.snapshot.derivationContextId },
  };
  const history = {
    loadAcceptedRevision: vi.fn(
      async () =>
        ({
          kind: "loaded",
          value: accepted,
          material: {
            source: { files: [{ path: "src/app.tsx", bytes: SOURCE }] },
            assets: { revision: 1, assets: [] },
          },
          work: {},
        }) as never,
    ),
    // No save of this fixture committed under an invocation key.
    lookupInvocation: vi.fn(() => ({ kind: "absent" }) as never),
    lookupRevisionInvocation: vi.fn(() => ({ kind: "absent" }) as never),
    // A save captures the default milestone into the metadata it records.
    readDefaultMilestoneId: vi.fn(async () => null),
  };
  const ports = {
    entryModule: "src/app.tsx",
    host: host as never,
    history: history as never,
    derivationContext: async () => context,
    deliver: vi.fn(async () => {}),
  };
  const adapter = createProjectSourceTargetAdapterV1(ports);
  const proposal = {
    target: { kind: "project" as const },
    basis: { kind: "project" as const, snapshot: h.snapshot },
    files: [{ path: "src/app.tsx", source: new TextDecoder().decode(TARGET) }],
    metadata: { title: "Exact cold request", milestoneId: null },
  };
  return {
    ...h,
    host,
    history,
    ports,
    adapter,
    proposal,
    candidate,
    context,
    cold,
    recovered,
    setCurrent: (snapshot: ProjectSnapshotV3 | null) => {
      current = snapshot;
    },
  };
}

describe("project source target cold compiler recovery", () => {
  beforeEach(() => {
    lifecycle.abandon.mockReset().mockResolvedValue({ kind: "released", work: {} });
  });

  it("recovers the exact accepted basis and reassesses the unchanged preparation request once", async () => {
    const h = sourceTargetFixture();
    h.host.authoring.assess.mockResolvedValueOnce(h.cold as never);
    const result = await h.adapter.prepare(h.proposal);
    expect(result.kind).toBe("prepared");
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(2);
    const [request, signal] = h.host.authoring.assess.mock.calls[0]!;
    expect(request).toMatchObject({
      kind: "project-source",
      change: { basis: h.snapshot },
      derivationContext: h.context,
    });
    expect(h.host.recovery.recoverAccepted).toHaveBeenCalledExactlyOnceWith(
      {
        snapshot: h.snapshot,
        derivationContext: h.context,
        reason: h.cold.reason,
      },
      signal,
    );
    expect(h.host.authoring.assess.mock.calls[1]![0]).toBe(request);
    expect(h.host.authoring.assess.mock.calls[1]![1]).toBe(signal);
    if (result.kind !== "prepared") throw new Error("expected recovered preparation");
    expect(h.adapter.preparedCandidate(result.plan)).toBe(h.candidate);
    await h.adapter.releasePrepared(result.plan);
  });

  it("preserves the first held refusal and dirty draft without recovery or a same-request retry", async () => {
    const h = sourceTargetFixture();
    const diagnostic = {
      code: "KST_TYPE_CHECKER_FAILED",
      fault: "system",
      message: "Injected compiler death",
      repair: { id: "fix-verdict-lane-config", params: { tsCode: 0 } },
    };
    h.host.authoring.assess.mockResolvedValueOnce({
      kind: "held",
      stage: "preparation",
      diagnostics: [diagnostic],
      work: {},
    } as never);
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: h.proposal.target,
      adapter: h.adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    const result = await coordinator.mutate({
      invocationId: INVOCATION,
      attachmentKey: "cold-draft",
      basis: h.proposal.basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [
              {
                oldText: "value = 1",
                newText: "value = 2",
              },
            ],
          },
        ],
      },
    });
    expect(result).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      diagnostics: [diagnostic],
    });
    expect((await coordinator.observe("cold-draft")).files).toEqual(h.proposal.files);
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(1);
    expect(h.host.recovery.recoverAccepted).not.toHaveBeenCalled();
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
    // Only the explicit later accept_draft assessment discovers cold state and recovers.
    h.host.authoring.assess.mockResolvedValueOnce(h.cold as never);
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [diagnostic],
      work: {},
    } as never);
    const retried = await coordinator.mutate({
      invocationId: named("ati1_b3:", 15),
      attachmentKey: "cold-draft",
      basis: h.proposal.basis,
      operation: "accept-draft",
    });
    expect(retried.draft.dirty).toBe(true);
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(3);
    expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(1);
    expect(h.host.authoring.commit).toHaveBeenCalledTimes(1);
    expect((await coordinator.observe("cold-draft")).files).toEqual(h.proposal.files);
  });

  /** The refusal of a head accepted while a change was prepared or committed: the caller rereads. */
  const MOVED_HEAD = {
    code: "KST_SOURCE_TARGET_STALE",
    fault: "user",
    repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
  };
  const movedSnapshot = (snapshot: ProjectSnapshotV3): ProjectSnapshotV3 => ({
    ...snapshot,
    accepted: { ...snapshot.accepted, acceptedRecordId: named("aprr3_b3:", 13) },
  });

  it.each(["before assessment", "during assessment", "before recovery", "during recovery"])(
    "refuses a head accepted %s as stale",
    async (phase) => {
      const h = sourceTargetFixture();
      const moved = movedSnapshot(h.snapshot);
      if (phase === "before assessment") h.setCurrent(moved);
      else
        h.host.authoring.assess.mockImplementationOnce(async () => {
          if (phase === "during assessment") {
            // An automatic dependency change accepted while this assessment ran.
            h.setCurrent(moved);
            return { kind: "stale", stage: "basis", work: {} } as never;
          }
          if (phase === "before recovery") h.setCurrent(moved);
          return h.cold as never;
        });
      h.host.recovery.recoverAccepted.mockImplementationOnce(async () => {
        h.setCurrent(moved);
        return h.recovered as never;
      });
      expect(await h.adapter.prepare(h.proposal)).toMatchObject({
        kind: "refused",
        diagnostics: [MOVED_HEAD],
      });
      expect(h.host.authoring.assess).toHaveBeenCalledTimes(phase === "before assessment" ? 0 : 1);
      expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(
        phase === "during recovery" ? 1 : 0,
      );
      expect(h.host.authoring.commit).not.toHaveBeenCalled();
    },
  );

  it("refuses a head accepted between preparation and commit as stale", async () => {
    const h = sourceTargetFixture();
    const prepared = await h.adapter.prepare(h.proposal);
    if (prepared.kind !== "prepared") throw new Error("expected preparation");
    h.host.authoring.commit.mockImplementationOnce(async () => {
      h.setCurrent(movedSnapshot(h.snapshot));
      return { kind: "stale", stage: "basis", work: {} } as never;
    });
    expect(await h.adapter.save(prepared.plan)).toEqual({
      kind: "refused",
      diagnostics: [expect.objectContaining(MOVED_HEAD)],
    });
    expect(h.ports.deliver).not.toHaveBeenCalled();
  });

  it("answers a source edit (an agent's or Helm's stylesheet write) whose head moves during preparation with the coded stale refusal", async () => {
    const h = sourceTargetFixture();
    h.host.authoring.assess.mockImplementationOnce(async () => {
      h.setCurrent(movedSnapshot(h.snapshot));
      return { kind: "stale", stage: "basis", work: {} } as never;
    });
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: h.proposal.target,
      adapter: h.adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    const result = await coordinator.mutate({
      invocationId: INVOCATION,
      attachmentKey: "moved-head",
      basis: h.proposal.basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [{ oldText: "value = 1", newText: "value = 2" }],
          },
        ],
      },
    });
    expect(result.diagnostics).toEqual([expect.objectContaining(MOVED_HEAD)]);
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
  });

  it("refuses unavailable basis or mismatched derivation context before assessment", async () => {
    for (const unavailable of [true, false]) {
      const h = sourceTargetFixture();
      if (unavailable) h.setCurrent(null);
      else
        h.ports.derivationContext = async () =>
          ({ id: named("dc1_b3:", 14) }) as ResolvedDerivationContextV1;
      const adapter = createProjectSourceTargetAdapterV1(h.ports);
      expect(await adapter.prepare(h.proposal)).toMatchObject({
        kind: "refused",
        diagnostics: [{ code: "KST_SOURCE_TARGET_OPERATION_FAILED" }],
      });
      expect(h.host.authoring.assess).not.toHaveBeenCalled();
      expect(h.host.recovery.recoverAccepted).not.toHaveBeenCalled();
    }
  });

  it.each(["held", "cancelled"])("refuses %s recovery without reassessment", async (kind) => {
    const h = sourceTargetFixture();
    const diagnostic = {
      code: "KST_TYPE_CHECKER_FAILED",
      fault: "system",
      message: "Recovery refused",
    };
    h.host.authoring.assess.mockResolvedValueOnce(h.cold as never);
    h.host.recovery.recoverAccepted.mockResolvedValueOnce({
      outcome: { kind, ...(kind === "held" ? { diagnostics: [diagnostic] } : {}) },
      work: {},
    } as never);
    const result = await h.adapter.prepare(h.proposal);
    expect(result).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: kind === "held" ? "KST_TYPE_CHECKER_FAILED" : "KST_SOURCE_TARGET_OPERATION_FAILED",
        },
      ],
    });
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(1);
    expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(1);
  });

  it("refuses a second cold assessment without looping recovery", async () => {
    const h = sourceTargetFixture();
    h.host.authoring.assess.mockResolvedValue(h.cold as never);
    expect(await h.adapter.prepare(h.proposal)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_OPERATION_FAILED",
          fault: "system",
          message: "Project target preparation is cold-required (installed-checker-state-missing)",
          repair: {
            id: "report-system-fault",
            params: { reason: "installed-checker-state-missing" },
          },
        },
      ],
    });
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(2);
    expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "reconstructs a cold save only with its exact retained assessment (changed=%s)",
    async (changed) => {
      const h = sourceTargetFixture();
      const prepared = await h.adapter.prepare(h.proposal);
      if (prepared.kind !== "prepared") throw new Error("expected initial preparation");
      await h.adapter.releasePrepared(prepared.plan);
      const reconstructed = createProjectSourceTargetAdapterV1(h.ports);
      const reissued = changed
        ? { ...h.candidate, gate: { assessment: fixture(12).assessment } }
        : h.candidate;
      h.host.authoring.assess
        .mockClear()
        .mockResolvedValueOnce(h.cold as never)
        .mockResolvedValueOnce({ kind: "ready", candidate: reissued, work: {} } as never);
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "held",
        diagnostics: [
          {
            code: "KST_TYPE_CHECKER_FAILED",
            fault: "system",
            message: "Commit test boundary",
          },
        ],
        work: {},
      } as never);
      expect(await reconstructed.save(prepared.plan)).toMatchObject({
        kind: "refused",
        diagnostics: [
          {
            code: changed ? "KST_SOURCE_TARGET_OPERATION_FAILED" : "KST_TYPE_CHECKER_FAILED",
          },
        ],
      });
      expect(h.host.authoring.assess).toHaveBeenCalledTimes(2);
      expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(1);
      expect(h.host.authoring.commit).toHaveBeenCalledTimes(changed ? 0 : 1);
      const request = h.host.authoring.assess.mock.calls[0]![0];
      expect(request).toMatchObject({
        change: { basis: h.snapshot },
      });
      expect(h.host.authoring.assess.mock.calls[1]![0]).toBe(request);
      expect(lifecycle.abandon).toHaveBeenLastCalledWith(h.host.authoring, reissued);
    },
  );

  it("refuses a reconstructed save whose reassessment stays cold-required, naming the cold reason", async () => {
    const h = sourceTargetFixture();
    const prepared = await h.adapter.prepare(h.proposal);
    if (prepared.kind !== "prepared") throw new Error("expected initial preparation");
    await h.adapter.releasePrepared(prepared.plan);
    const reconstructed = createProjectSourceTargetAdapterV1(h.ports);
    h.host.authoring.assess.mockClear().mockResolvedValue(h.cold as never);
    lifecycle.abandon.mockClear();
    expect(await reconstructed.save(prepared.plan)).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_OPERATION_FAILED",
          fault: "system",
          message:
            "Retained project save assessment is cold-required (installed-checker-state-missing)",
          repair: {
            id: "report-system-fault",
            params: { reason: "installed-checker-state-missing" },
          },
        },
      ],
    });
    expect(h.host.recovery.recoverAccepted).toHaveBeenCalledTimes(1);
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
    expect(lifecycle.abandon).not.toHaveBeenCalled();
  });

  it("reports a save held after commit as uncertain, delivering history's record", async () => {
    const fault = {
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system",
      message: "settlement failed after acceptance",
      repair: { id: "report-system-fault", params: { component: "project-authoring" } },
    };
    const save = async () => {
      const h = sourceTargetFixture();
      const record = committedRecord(h.snapshot);
      const prepared = await h.adapter.prepare(h.proposal);
      if (prepared.kind !== "prepared") throw new Error("expected preparation");
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "held-after-commit",
        stage: "commit",
        diagnostics: [fault],
        accepted: { kind: "accepted", accepted: record },
        work: {},
      } as never);
      return { h, record, result: await h.adapter.save(prepared.plan) };
    };
    const exact = await save();
    expect(exact.result).toEqual({ kind: "uncertain", diagnostics: [fault] });
    expect(exact.h.ports.deliver).toHaveBeenCalledExactlyOnceWith(
      exact.record,
      expect.any(Function),
    );
  });

  it("replies at serving while the delivery tail runs, and keeps a failed tail out of the reply", async () => {
    const h = sourceTargetFixture();
    let finishTail!: (error?: unknown) => void;
    const tail = new Promise<void>((resolve, reject) => {
      finishTail = (error) => (error === undefined ? resolve() : reject(error));
    });
    h.ports.deliver.mockImplementation(async (...args: unknown[]) => {
      (args[1] as () => void)();
      await tail;
    });
    const prepared = await h.adapter.prepare(h.proposal);
    if (prepared.kind !== "prepared") throw new Error("expected preparation");
    const record = committedRecord(h.snapshot);
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "accepted",
      accepted: record,
      work: {},
    } as never);
    // The reply resolves although the tail (activation row, completeDelivery) has not settled.
    expect(await h.adapter.save(prepared.plan)).toMatchObject({ kind: "saved" });
    expect(h.ports.deliver).toHaveBeenCalledExactlyOnceWith(record, expect.any(Function));
    // A failed tail is the delivery owner's to record; it never reaches a reply or goes unhandled.
    finishTail(new Error("activation row failed"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.host.authoring.commit).toHaveBeenCalledOnce();
  });

  it.each([
    ["history-gap", true],
    ["missing-closure", true],
    // Also history's fallback for an unclassified read error, so not a definite absence.
    ["corrupt-closure", false],
  ] as const)(
    "reads a %s basis as gone only when history says it no longer holds it",
    async (reason, gone) => {
      const h = sourceTargetFixture();
      const adapter = createProjectSourceTargetAdapterV1(h.ports);
      h.history.loadAcceptedRevision.mockResolvedValueOnce({
        kind: "held",
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: { component: "accepted-history-integrity", reason },
            },
          },
        ],
        work: {},
      } as never);
      const read = adapter.basisFiles!({ kind: "project", snapshot: h.snapshot });
      if (gone) await expect(read).rejects.toBeInstanceOf(SourceTargetBasisGoneErrorV1);
      else {
        await expect(read).rejects.toThrow("Project source target is unavailable");
        await expect(read).rejects.not.toBeInstanceOf(SourceTargetBasisGoneErrorV1);
      }
    },
  );

  describe("one basis read per call", () => {
    const UTF8 = new TextEncoder();
    const BASIS: Readonly<Record<string, string>> = {
      "src/a.tsx": "export const a = 1;\n",
      "src/app.tsx": "export const value = 1;\n",
      "src/b.tsx": "export const b = 1;\n",
      "src/c.tsx": "export const c = 1;\n",
    };
    const filesOf = (files: Readonly<Record<string, string>>) =>
      Object.entries(files)
        .map(([path, source]) => ({ path, source }))
        .sort((left, right) => (left.path < right.path ? -1 : 1));
    /** A fixture whose basis holds `BASIS`, counting basis reads with the work sink. */
    const multiFile = () => {
      const h = sourceTargetFixture();
      const loaded = h.history.loadAcceptedRevision.getMockImplementation()!;
      h.history.loadAcceptedRevision.mockImplementation(async (...args: unknown[]) => {
        const value = (await (loaded as (...a: unknown[]) => Promise<never>)(...args)) as {
          material: object;
        };
        return {
          ...value,
          material: {
            ...value.material,
            source: {
              files: filesOf(BASIS).map(({ path, source }) => ({
                path,
                bytes: UTF8.encode(source),
              })),
            },
          },
        } as never;
      });
      return h;
    };
    const workGlobal = globalThis as { __karstWorkSinkV1?: unknown };
    const counting = () => {
      const counts = new Map<string, number>();
      workGlobal.__karstWorkSinkV1 = {
        count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: () => undefined,
        mark: () => undefined,
      };
      return (name: string) => counts.get(name) ?? 0;
    };
    afterEach(() => {
      delete workGlobal.__karstWorkSinkV1;
    });

    it.each([
      ["a write", { ...BASIS, "src/d.tsx": "export const d = 1;\n" }],
      ["a replace", { ...BASIS, "src/b.tsx": "export const b = 2;\n" }],
      ["a delete", (({ "src/c.tsx": _c, ...rest }) => rest)(BASIS)],
      ["a rename", (({ "src/a.tsx": a, ...rest }) => ({ ...rest, "src/e.tsx": a! }))(BASIS)],
      [
        "a multi-file patch",
        (({ "src/c.tsx": _c, ...rest }) => ({
          ...rest,
          "src/b.tsx": "export const b = 3;\n",
          "src/app.tsx": "export const value = 3;\n",
          "src/d.tsx": "export const d = 3;\n",
        }))(BASIS),
      ],
    ] as const)(
      "prepares %s from the caller's basis read and changes as from its own read and diff",
      async (_name, after) => {
        const h = multiFile();
        const files = filesOf(after);
        const read = await h.adapter.snapshot(h.proposal.basis);
        const reads = counting();
        const full = await h.adapter.prepare({ ...h.proposal, files });
        expect(reads("project-service.source-target.basis-reads")).toBe(1);
        const given = await h.adapter.prepare({
          ...h.proposal,
          files,
          observed: { snapshot: read, changes: sourceTargetDraftChangesV1(read.files, files) },
        });
        // No second read of the basis.
        expect(reads("project-service.source-target.basis-reads")).toBe(1);
        expect(full.kind).toBe("prepared");
        expect(given.kind).toBe("prepared");
        const [fromDiff, fromChanges] = h.host.authoring.assess.mock.calls.map(
          ([request]) => (request as { readonly change: { readonly changes: unknown } }).change,
        );
        expect(fromChanges).toEqual(fromDiff);
        // Both are the whole-file diff of the basis: every created, replaced and removed path.
        const before = new Map(Object.entries(BASIS));
        const expected = [
          ...Object.entries(after).flatMap(([path, source]) => {
            const previous = before.get(path);
            if (previous === source) return [];
            return previous === undefined
              ? [{ operation: "create-source-unit", path, source: UTF8.encode(source) }]
              : [
                  {
                    operation: "replace-source-unit",
                    path,
                    expectedContentHash: sourceContentHashSync(UTF8.encode(previous)),
                    source: UTF8.encode(source),
                  },
                ];
          }),
          ...[...before]
            .filter(([path]) => !Object.hasOwn(after, path))
            .map(([path, source]) => ({
              operation: "remove-source-unit",
              path,
              expectedContentHash: sourceContentHashSync(UTF8.encode(source)),
            })),
        ].sort((left, right) => (left.path < right.path ? -1 : 1));
        expect(fromChanges!.changes).toEqual(expected);
      },
    );

    it("ignores a basis read of another basis", async () => {
      const h = multiFile();
      const read = await h.adapter.snapshot(h.proposal.basis);
      const reads = counting();
      const files = filesOf({ ...BASIS, "src/b.tsx": "export const b = 2;\n" });
      await h.adapter.prepare({
        ...h.proposal,
        files,
        observed: {
          snapshot: {
            ...read,
            basis: {
              kind: "project",
              snapshot: {
                ...h.snapshot,
                accepted: { ...h.snapshot.accepted, acceptedRecordId: named("aprr3_b3:", 13) },
              },
            },
          },
          changes: [],
        },
      });
      expect(reads("project-service.source-target.basis-reads")).toBe(1);
      expect(
        (h.host.authoring.assess.mock.calls[0]![0] as unknown as { change: { changes: unknown[] } })
          .change.changes,
      ).toHaveLength(1);
    });

    it("names the saving call on its release's follow, with no focus when the save has none", async () => {
      const h = sourceTargetFixture();
      const record = committedRecord(h.snapshot);
      h.ports.deliver.mockImplementation(async (...args: unknown[]) => {
        (args[1] as () => void)();
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: h.proposal.target,
        adapter: h.adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "accepted",
        accepted: record,
        work: {},
      } as never);
      await coordinator.mutate({
        invocationId: INVOCATION,
        attachmentKey: "fresh",
        basis: h.proposal.basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [
            {
              kind: "replace",
              path: "src/app.tsx",
              replacements: [{ oldText: "value = 1", newText: "value = 2" }],
            },
          ],
        },
      });
      // No `saveFocus` port: the release still names its call, so a following page ends it.
      expect(h.ports.deliver).toHaveBeenCalledExactlyOnceWith(
        record,
        expect.any(Function),
        undefined,
        { callId: INVOCATION },
      );
    });

    it("reads the basis once before a save, which commits under its invocation key and looks up no earlier landing", async () => {
      const h = sourceTargetFixture();
      const saves: Parameters<typeof h.adapter.save>[1][] = [];
      let readsAtSave = -1;
      const reads = counting();
      const adapter = {
        ...h.adapter,
        save: (
          plan: Parameters<typeof h.adapter.save>[0],
          options?: Parameters<typeof h.adapter.save>[1],
        ) => {
          readsAtSave = reads("project-service.source-target.basis-reads");
          saves.push(options);
          return h.adapter.save(plan, options);
        },
      };
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: h.proposal.target,
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "held",
        diagnostics: [
          { code: "KST_TYPE_CHECKER_FAILED", fault: "system", message: "Commit test boundary" },
        ],
        work: {},
      } as never);
      const result = await coordinator.mutate({
        invocationId: INVOCATION,
        attachmentKey: "fresh",
        basis: h.proposal.basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [
            {
              kind: "replace",
              path: "src/app.tsx",
              replacements: [{ oldText: "value = 1", newText: "value = 2" }],
            },
          ],
        },
      });
      expect(result.status).toBe("drafted");
      expect(readsAtSave).toBe(1);
      const key = {
        invocationId: INVOCATION,
        attachment: expect.stringMatching(/^b3:/u),
        fingerprint: expect.stringMatching(/^b3:/u),
      };
      expect(saves).toEqual([{ metadata: { milestoneId: null }, invocation: key }]);
      // The commit records the key.
      expect(h.host.authoring.commit).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        undefined,
        expect.anything(),
        "agent",
        { milestoneId: null },
        key,
        expect.anything(),
      );
    });
  });

  describe("delivery start", () => {
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

    it("starts delivery once the commit returns and answers saved from the commit at serving, reading no history after it", async () => {
      const h = sourceTargetFixture();
      const record = committedRecord(h.snapshot);
      const events: string[] = [];
      const afterCommit = (name: string) => {
        if (h.host.authoring.commit.mock.calls.length > 0) events.push(name);
      };
      const load = h.history.loadAcceptedRevision.getMockImplementation()!;
      h.history.loadAcceptedRevision.mockImplementation(async (...args: unknown[]) => {
        afterCommit("load");
        return (load as (...a: unknown[]) => Promise<never>)(...args);
      });
      Object.assign(h.history, {
        readInitialRevisionAnnotation: vi.fn(async () => afterCommit("annotation")),
      });
      let serve!: () => void;
      let finishDelivery!: () => void;
      h.ports.deliver.mockImplementation(async (...args: unknown[]) => {
        events.push("deliver");
        serve = args[1] as () => void;
        await new Promise<void>((resolve) => {
          finishDelivery = resolve;
        });
      });
      const prepared = await h.adapter.prepare(h.proposal);
      if (prepared.kind !== "prepared") throw new Error("expected preparation");
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "accepted",
        accepted: record,
        work: {},
      } as never);
      let answer: unknown;
      const saving = h.adapter.save(prepared.plan).then((value) => (answer = value));
      await settle();
      expect(events).toEqual(["deliver"]);
      expect(h.ports.deliver).toHaveBeenCalledExactlyOnceWith(record, expect.any(Function));
      expect(answer).toBeUndefined();
      serve();
      await saving;
      expect(answer).toEqual({
        kind: "saved",
        basis: {
          kind: "project",
          snapshot: {
            revision: 3,
            accepted: {
              acceptedRevisionId: record.acceptedRevisionId,
              acceptedRecordId: record.acceptedRecordId,
            },
            head: h.snapshot.head,
            derivationContextId: h.snapshot.derivationContextId,
          },
        },
      });
      // One delivery per save, and no history read after the commit.
      expect(events).toEqual(["deliver"]);
      finishDelivery();
    });
  });

  describe("a save that adopts its call's preview candidate", () => {
    beforeEach(() => {
      lifecycle.keeps = true;
    });
    afterEach(() => {
      lifecycle.keeps = false;
    });
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    /**
     * The coordinator over the fixture's project adapter, its saves observed: `retain` steps the
     * call's complete candidate on its session, live for the call's save (as a streamed preview does), and
     * `commit` is that save, which adopts it: the host assesses once.
     */
    const adopting = (h: ReturnType<typeof sourceTargetFixture>) => {
      const save = vi.fn<typeof h.adapter.save>((plan, options) => h.adapter.save(plan, options));
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: h.proposal.target,
        adapter: { ...h.adapter, save },
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      // Metadata no plan carries: the save records it beside the plan.
      const request = {
        files: [{ kind: "write", path: "src/app.tsx", source: h.proposal.files[0]!.source }],
        metadata: { title: "Exact cold request" },
      };
      const retain = () =>
        offerCallStep(
          coordinator,
          INVOCATION,
          {
            attachmentKey: "adopting",
            basis: h.proposal.basis,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request,
          },
          async (prepared) => {
            if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
            return prepared.plan;
          },
        );
      const commit = () =>
        coordinator.mutate({
          invocationId: INVOCATION,
          attachmentKey: "adopting",
          basis: h.proposal.basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request,
        });
      return { save, retain, commit };
    };

    it("an adopted plan is saved with {fresh}, and a moved head still refuses at commit", async () => {
      const h = sourceTargetFixture();
      const a = adopting(h);
      const plan = await a.retain();
      // The head moved after the save's turn read its basis: only the commit can still see it.
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "stale",
        stage: "basis",
        work: {},
      } as never);
      const result = await a.commit();
      expect(h.host.authoring.assess).toHaveBeenCalledOnce();
      expect(a.save).toHaveBeenCalledExactlyOnceWith(plan, {
        invocation: expect.anything(),
        metadata: { title: "Exact cold request", milestoneId: null },
      });
      expect(h.host.authoring.commit).toHaveBeenCalledOnce();
      expect(result.status, JSON.stringify(result)).not.toBe("saved");
      expect(result.savedBasis).toBeUndefined();
    });

    it("an adopting save starts delivery once its commit returns and answers from the commit", async () => {
      const h = sourceTargetFixture();
      const a = adopting(h);
      const events: string[] = [];
      let serve!: () => void;
      // The delivery's tail outlasts the answer.
      h.ports.deliver.mockImplementation(async (...args: unknown[]) => {
        events.push("deliver");
        serve = args[1] as () => void;
        await new Promise<void>(() => undefined);
      });
      await a.retain();
      h.host.authoring.commit.mockResolvedValueOnce({
        kind: "accepted",
        // The revision the fixture's history serves, which the coordinator reads after the save.
        accepted: { ...committedRecord(h.snapshot), ...h.snapshot.accepted },
        work: {},
      } as never);
      let answered = false;
      const saving = a.commit().then((value) => {
        answered = true;
        return value;
      });
      await settle();
      // The adopted plan's commit delivers once it returns; the reply waits for serving.
      expect(events).toEqual(["deliver"]);
      expect(answered).toBe(false);
      serve();
      const result = await saving;
      expect(result.status, JSON.stringify(result)).toBe("saved");
      expect(h.ports.deliver).toHaveBeenCalledOnce();
      expect(h.host.authoring.assess).toHaveBeenCalledOnce();
      expect(a.save).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ invocation: expect.anything() }),
      );
    });
  });
});

describe("project source target confirmation", () => {
  beforeEach(() => {
    lifecycle.abandon.mockReset().mockResolvedValue({ kind: "released", work: {} });
  });

  it("saves a confirmed plan with the candidate its preparation assessed, assessing once", async () => {
    const h = sourceTargetFixture("confirmation-required");
    const prepared = await h.adapter.prepare(h.proposal);
    if (prepared.kind !== "prepared") throw new Error("expected preparation");
    const consented = h.adapter.confirmationPlan!(
      prepared.plan,
      "source-target-agent-confirmation-v1:relayed",
    );
    // Both plans name one preparation (its `preparationId`): each reaches its candidate.
    expect(h.adapter.preparedCandidate!(prepared.plan)).toBe(h.candidate);
    expect(h.adapter.preparedCandidate!(consented)).toBe(h.candidate);
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [
        { code: "KST_TYPE_CHECKER_FAILED", fault: "system", message: "Commit test boundary" },
      ],
      work: {},
    } as never);
    expect(await h.adapter.save(consented)).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TYPE_CHECKER_FAILED" }],
    });
    expect(h.host.authoring.assess).toHaveBeenCalledTimes(1);
    expect(h.host.authoring.commit).toHaveBeenCalledExactlyOnceWith(
      h.candidate,
      expect.anything(),
      expect.any(AbortSignal),
      "agent",
      undefined,
      undefined,
      expect.anything(),
    );
  });
});

describe("accept_draft of a project draft", () => {
  beforeEach(() => {
    lifecycle.abandon.mockReset().mockResolvedValue({ kind: "released", work: {} });
  });

  it("reports a refused admission as refused, and its metadata joins the draft's for the next attempt", async () => {
    const h = sourceTargetFixture();
    const diagnostic = {
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: "KST_SERVER_MODULE_UNAVAILABLE: server module unavailable",
      repair: { id: "republish-version", params: { reason: "package-unavailable" } },
    };
    const held = { kind: "held", stage: "preparation", diagnostics: [diagnostic], work: {} };
    h.host.authoring.assess.mockResolvedValue(held as never);
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: h.proposal.target,
      adapter: h.adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    const edited = await coordinator.mutate({
      invocationId: INVOCATION,
      attachmentKey: "draft",
      basis: h.proposal.basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        metadata: { title: "Build a todo app", description: "Tasks" },
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [{ oldText: "value = 1", newText: "value = 2" }],
          },
        ],
      },
    });
    expect(edited).toMatchObject({ status: "drafted", diagnostics: [diagnostic] });
    const accept = (n: number, metadata?: { readonly title: string | null }) =>
      coordinator.mutate({
        invocationId: named("ati1_b3:", n),
        attachmentKey: "draft",
        basis: h.proposal.basis,
        operation: "accept-draft",
        ...(metadata === undefined ? {} : { metadata }),
      });
    // Changed metadata is a new generation; the same metadata again is not.
    expect(await accept(21, { title: "Todo app" })).toMatchObject({
      status: "refused",
      draft: { dirty: true, generation: edited.draft.generation + 1 },
      diagnostics: [diagnostic],
    });
    expect(await accept(22, { title: "Todo app" })).toMatchObject({
      status: "refused",
      draft: { generation: edited.draft.generation + 1 },
      diagnostics: [diagnostic],
    });
    expect(await accept(23)).toMatchObject({ status: "refused", diagnostics: [diagnostic] });
    expect((await coordinator.observe("draft")).files).toEqual(h.proposal.files);
    expect(h.host.authoring.commit).not.toHaveBeenCalled();
    // The draft's merged metadata, its milestone captured, is what its save commits.
    h.host.authoring.assess.mockResolvedValue({
      kind: "ready",
      candidate: h.candidate,
      work: {},
    } as never);
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [diagnostic],
      work: {},
    } as never);
    expect(await accept(24)).toMatchObject({ status: "refused", diagnostics: [diagnostic] });
    expect((h.host.authoring.commit.mock.calls[0] as unknown[])[3]).toBe("agent");
    expect((h.host.authoring.commit.mock.calls[0] as unknown[])[4]).toEqual({
      title: "Todo app",
      description: "Tasks",
      milestoneId: null,
    });
  });

  it("reports a save-time refusal of an accept as refused, and a clean draft's accept with metadata as unchanged", async () => {
    const h = sourceTargetFixture();
    const diagnostic = {
      code: "KST_TYPE_CHECKER_FAILED",
      fault: "system",
      message: "Injected commit refusal",
      repair: { id: "fix-verdict-lane-config", params: { tsCode: 0 } },
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: h.proposal.target,
      adapter: h.adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    const accept = (n: number) =>
      coordinator.mutate({
        invocationId: named("ati1_b3:", n),
        attachmentKey: "draft",
        basis: h.proposal.basis,
        operation: "accept-draft",
        metadata: { title: "Todo app" },
      });
    expect(await accept(31)).toMatchObject({ status: "unchanged" });
    expect(h.host.authoring.assess).not.toHaveBeenCalled();
    h.host.authoring.assess.mockResolvedValueOnce({
      kind: "held",
      stage: "preparation",
      diagnostics: [diagnostic],
      work: {},
    } as never);
    const edited = await coordinator.mutate({
      invocationId: INVOCATION,
      attachmentKey: "draft",
      basis: h.proposal.basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: "src/app.tsx",
            replacements: [{ oldText: "value = 1", newText: "value = 2" }],
          },
        ],
      },
    });
    expect(edited.status).toBe("drafted");
    h.host.authoring.commit.mockResolvedValueOnce({
      kind: "held",
      diagnostics: [diagnostic],
      work: {},
    } as never);
    expect(await accept(32)).toMatchObject({
      status: "refused",
      draft: { dirty: true },
      diagnostics: [diagnostic],
    });
    expect(h.host.authoring.commit).toHaveBeenCalledTimes(1);
  });
});

describe("URL import vendoring before a refusal settles", () => {
  const url = "https://mods.test/a.js";
  const other = "https://mods.test/b.js";
  const notVendored = (first: string) =>
    Object.freeze({
      code: "KST_URL_IMPORT_NOT_VENDORED",
      fault: "user",
      message: `import from "${first}" is not vendored yet`,
      repair: Object.freeze({
        id: "vendor-url-import",
        params: Object.freeze({ url: first, urls: Object.freeze([url, other]) }),
      }),
    });
  const refusedFor = (h: ReturnType<typeof fixture>) =>
    h.host.authoring.assess.mockResolvedValue(
      Object.freeze({
        kind: "refused",
        stage: "preparation",
        diagnostics: Object.freeze([notVendored(url), notVendored(other)]),
        work: Object.freeze({}),
      }) as never,
    );
  const codes = (result: unknown) =>
    ((result as { diagnostics?: readonly { code: string }[] }).diagnostics ?? []).map(
      (row) => row.code,
    );

  it("vendors every URL of the change once and settles stale with KST_URL_IMPORTS_NOW_VENDORED in place of KST_URL_IMPORT_NOT_VENDORED", async () => {
    const h = fixture();
    refusedFor(h);
    const vendorUrlImports = vi.fn(async () => ({
      kind: "vendored" as const,
      diagnostics: [
        {
          code: "KST_URL_IMPORTS_NOW_VENDORED",
          fault: "user" as const,
          message: "vendored",
          repair: {
            id: "resubmit-vendored-change",
            params: { urls: [url, other], acceptedRevisionId: "apr2_b3:v" },
          },
        },
        {
          code: "KST_URL_IMPORT_UNTYPED",
          fault: "user" as const,
          message: "untyped",
          repair: { id: "accept-untyped-url-import", params: { url } },
        },
      ],
    }));
    const { result } = await runOnce(h.input, h.change, { vendorUrlImports });
    expect(vendorUrlImports).toHaveBeenCalledExactlyOnceWith([url, other]);
    expect(result).toMatchObject({ kind: "stale" });
    expect(codes(result)).toEqual(["KST_URL_IMPORTS_NOW_VENDORED", "KST_URL_IMPORT_UNTYPED"]);
    expect(
      (result as { diagnostics: readonly { repair: unknown }[] }).diagnostics[0]!.repair,
    ).toEqual({
      id: "resubmit-vendored-change",
      params: { urls: [url, other], acceptedRevisionId: "apr2_b3:v" },
    });
  });

  it("keeps the refusal with the vendoring failure in place of KST_URL_IMPORT_NOT_VENDORED", async () => {
    const h = fixture();
    refusedFor(h);
    const vendorUrlImports = vi.fn(async () => ({
      kind: "failed" as const,
      diagnostics: [
        {
          code: "KST_URL_VENDORING_FAILED",
          fault: "user" as const,
          message: "fetch failed",
          repair: { id: "fix-url-import", params: { url, reason: "network" } },
        },
      ],
    }));
    const { result } = await runOnce(h.input, h.change, { vendorUrlImports });
    expect(result).toMatchObject({ kind: "refused" });
    expect(codes(result)).toEqual(["KST_URL_VENDORING_FAILED"]);
  });

  it("does not vendor for a refusal without KST_URL_IMPORT_NOT_VENDORED", async () => {
    const h = fixture();
    h.host.authoring.assess.mockResolvedValue(
      Object.freeze({
        kind: "refused",
        stage: "preparation",
        diagnostics: Object.freeze([
          {
            ...notVendored(url),
            code: "KST_CDN_URL_IMPORT",
            repair: {
              id: "install-cdn-package",
              params: { url, package: "octokit", specifier: "octokit" },
            },
          },
        ]),
        work: Object.freeze({}),
      }) as never,
    );
    const vendorUrlImports = vi.fn();
    await runOnce(h.input, h.change, { vendorUrlImports });
    expect(vendorUrlImports).not.toHaveBeenCalled();
  });
});
