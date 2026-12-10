import { describe, expect, it } from "vitest";

import {
  ProjectLifecycleKernel,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleInspectResult,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleStore,
  type ProjectPublicationBindingV1,
  type ProjectReadinessReceiptV1,
  type ProjectRuntimeManifestV1,
  type ProjectRuntimeProfileAdapter,
} from "../src/project-lifecycle.js";

const lease: ProjectLeaseBindingV1 = Object.freeze({
  root: "/project",
  socketPath: "/project/.karst/control.sock",
  dev: 1,
  ino: 2,
  ownershipToken: "lease-token",
});

function publication(seq: number): ProjectPublicationBindingV1 {
  return Object.freeze({
    publicationRef: `publication-${seq}`,
    acceptedVersionId: `version-${seq}`,
    acceptedHead: Object.freeze({
      sessionId: "session-1",
      walEpoch: "epoch-1",
      seq,
      projectId: `project-${seq}`,
    }),
    acceptedRevisionId: `revision-${seq}`,
    acceptedRecordId: `record-${seq}`,
  });
}

function memoryStore(initial: ProjectLifecycleRecordV2): ProjectLifecycleStore {
  let current: ProjectLifecycleRecordV2 | null = initial;
  return {
    serializationKey: "stopped-successor-test",
    read: async () => current,
    write: async (record, expectedGeneration) => {
      if (current?.generation !== expectedGeneration) return "generation-mismatch";
      current = record;
      return "written";
    },
  };
}

describe("stopped project successor activation", () => {
  it("publishes a new transition snapshot only after recovering a stale same-lease activation", async () => {
    const prior = publication(1);
    const stale = publication(2);
    const successor = publication(3);
    const manifest = (
      selected: ProjectPublicationBindingV1,
      generation: number,
    ): ProjectRuntimeManifestV1 =>
      Object.freeze({
        adapter: "database-backed-test",
        projectRoot: lease.root,
        lease,
        generation,
        ...selected,
        manifestDigest: `manifest-${String(generation)}`,
        ownedResourceIds: Object.freeze([`database-backed-runtime-${String(generation)}`]),
      });
    const readiness = (
      selected: ProjectPublicationBindingV1,
      selectedManifest: ProjectRuntimeManifestV1,
    ): ProjectReadinessReceiptV1 =>
      Object.freeze({
        adapter: selectedManifest.adapter,
        projectRoot: selectedManifest.projectRoot,
        lease,
        generation: selectedManifest.generation,
        ...selected,
        manifestDigest: selectedManifest.manifestDigest,
        evidence: Object.freeze({}),
      });
    const priorManifest = manifest(prior, 1);
    const priorActive = Object.freeze({
      publication: prior,
      manifest: priorManifest,
      readiness: readiness(prior, priorManifest),
    });
    const staleManifest = manifest(stale, 2);
    const store = memoryStore(
      Object.freeze({
        format: 2,
        projectRoot: lease.root,
        lease,
        generation: 7,
        phase: Object.freeze({
          kind: "activating",
          candidate: staleManifest,
          publication: stale,
          previousActive: priorActive,
        }),
      }),
    );
    let releaseRecovery!: () => void;
    const recoveryHeld = new Promise<void>((resolve) => {
      releaseRecovery = resolve;
    });
    let recoveryStarted!: () => void;
    const startedRecovery = new Promise<void>((resolve) => {
      recoveryStarted = resolve;
    });
    let releasePriorStop!: () => void;
    const priorStopHeld = new Promise<void>((resolve) => {
      releasePriorStop = resolve;
    });
    let priorStopStarted!: () => void;
    const startedPriorStop = new Promise<void>((resolve) => {
      priorStopStarted = resolve;
    });
    const stopped = new Set<string>();
    let published: ProjectLifecycleInspectResult | undefined;
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "database-backed-test",
      proveCompleteAbsence: async () => false,
      prepareCandidate: async (input) => manifest(successor, input.generation),
      startAndProveReady: async (candidate) => readiness(successor, candidate),
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async (candidate) =>
        candidate.manifestDigest === staleManifest.manifestDigest ||
        stopped.has(candidate.manifestDigest)
          ? "absent"
          : "ready",
      cleanupCandidate: async (candidate) => {
        if (candidate.manifestDigest !== staleManifest.manifestDigest) return;
        recoveryStarted();
        await recoveryHeld;
      },
      stop: async (candidate) => {
        if (candidate.manifestDigest === priorManifest.manifestDigest) {
          priorStopStarted();
          await priorStopHeld;
        }
        stopped.add(candidate.manifestDigest);
      },
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    const reconciled = lifecycle.reconcileAccepted(successor, {
      clear: () => {
        published = undefined;
      },
      publish: (inspection) => {
        published = inspection;
      },
    });
    await startedRecovery;
    expect(published).toBeUndefined();
    await expect(lifecycle.inspectSnapshot()).resolves.toMatchObject({
      ok: true,
      status: "active",
      active: { publication: prior },
    });
    releaseRecovery();

    await startedPriorStop;
    expect(published).toMatchObject({
      ok: true,
      status: "active",
      active: { publication: successor },
    });
    await expect(lifecycle.inspectSnapshot()).resolves.toMatchObject({
      ok: true,
      status: "active",
      active: { publication: successor },
    });
    releasePriorStop();

    await expect(reconciled).resolves.toMatchObject({ ok: true, kind: "active" });
    expect(published).toMatchObject({
      ok: true,
      status: "active",
      active: { publication: successor },
    });
  });

  it("preserves the exact accepted predecessor through candidate preparation and start", async () => {
    const prior = publication(1);
    const successor = publication(2);
    const priorManifest: ProjectRuntimeManifestV1 = Object.freeze({
      adapter: "database-backed-test",
      projectRoot: lease.root,
      lease,
      generation: 1,
      ...prior,
      manifestDigest: "manifest-1",
      ownedResourceIds: Object.freeze(["database-backed-runtime-1"]),
    });
    const store = memoryStore(
      Object.freeze({
        format: 2,
        projectRoot: lease.root,
        lease,
        generation: 3,
        phase: Object.freeze({
          kind: "stopped",
          lastAccepted: prior,
          retainedManifests: Object.freeze([priorManifest]),
        }),
      }),
    );
    let preparedPrior: ProjectPublicationBindingV1 | undefined;
    let startedPrior: ProjectPublicationBindingV1 | undefined;
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "database-backed-test",
      proveCompleteAbsence: async () => false,
      prepareCandidate: async (input) => {
        preparedPrior = input.previousPublication;
        return Object.freeze({
          adapter: "database-backed-test",
          projectRoot: lease.root,
          lease,
          generation: input.generation,
          ...successor,
          manifestDigest: "manifest-2",
          ownedResourceIds: Object.freeze(["database-backed-runtime-2"]),
        });
      },
      startAndProveReady: async (manifest, _publication, previousPublication) => {
        startedPrior = previousPublication;
        return Object.freeze({
          adapter: manifest.adapter,
          projectRoot: manifest.projectRoot,
          lease,
          generation: manifest.generation,
          ...successor,
          manifestDigest: manifest.manifestDigest,
          evidence: Object.freeze({}),
        }) satisfies ProjectReadinessReceiptV1;
      },
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async () => "absent",
      cleanupCandidate: async () => undefined,
      stop: async () => undefined,
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    await expect(lifecycle.reconcileAccepted(successor)).resolves.toMatchObject({
      ok: true,
      kind: "active",
    });
    expect(preparedPrior).toEqual(prior);
    expect(startedPrior).toEqual(prior);
  });

  it("stops a prior runtime found absent once its successor has failed", async () => {
    const prior = publication(1);
    const successor = publication(2);
    const manifestFor = (
      selected: ProjectPublicationBindingV1,
      generation: number,
    ): ProjectRuntimeManifestV1 =>
      Object.freeze({
        adapter: "database-backed-test",
        projectRoot: lease.root,
        lease,
        generation,
        ...selected,
        manifestDigest: `manifest-${String(generation)}`,
        ownedResourceIds: Object.freeze([`database-backed-runtime-${String(generation)}`]),
      });
    const priorManifest = manifestFor(prior, 1);
    const store = memoryStore(
      Object.freeze({
        format: 2,
        projectRoot: lease.root,
        lease,
        generation: 1,
        phase: Object.freeze({
          kind: "active",
          active: Object.freeze({
            publication: prior,
            manifest: priorManifest,
            readiness: Object.freeze({
              adapter: priorManifest.adapter,
              projectRoot: lease.root,
              lease,
              generation: 1,
              ...prior,
              manifestDigest: priorManifest.manifestDigest,
              evidence: Object.freeze({}),
            }),
          }),
        }),
      }),
    );
    let priorRuns = true;
    const stopped: ProjectRuntimeManifestV1[] = [];
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "database-backed-test",
      proveCompleteAbsence: async () => false,
      prepareCandidate: async (input) => manifestFor(successor, input.generation),
      // The successor fails in the prior's own process, which ends with it.
      startAndProveReady: async () => {
        priorRuns = false;
        throw new Error("successor refused by a host that then ended");
      },
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async (observed) => (observed === priorManifest && priorRuns ? "ready" : "absent"),
      cleanupCandidate: async () => undefined,
      stop: async (manifest) => {
        stopped.push(manifest);
      },
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    await expect(lifecycle.reconcileAccepted(successor)).resolves.toMatchObject({
      ok: false,
      reason: "candidate-failed",
      priorActiveRetained: false,
    });
    // The record keeps the stopped manifest, so a later destroy still accounts for what it owned.
    expect(stopped).toEqual([priorManifest]);
    expect((await store.read())?.phase).toEqual({
      kind: "stopped",
      lastAccepted: prior,
      retainedManifests: [priorManifest],
    });
  });

  it("stops a prior runtime found absent when it recovers an interrupted activation", async () => {
    const prior = publication(1);
    const successor = publication(2);
    const manifestFor = (
      selected: ProjectPublicationBindingV1,
      generation: number,
    ): ProjectRuntimeManifestV1 =>
      Object.freeze({
        adapter: "database-backed-test",
        projectRoot: lease.root,
        lease,
        generation,
        ...selected,
        manifestDigest: `manifest-${String(generation)}`,
        ownedResourceIds: Object.freeze([`database-backed-runtime-${String(generation)}`]),
      });
    const priorManifest = manifestFor(prior, 1);
    const store = memoryStore(
      Object.freeze({
        format: 2,
        projectRoot: lease.root,
        lease,
        generation: 3,
        phase: Object.freeze({
          kind: "activating",
          candidate: manifestFor(successor, 3),
          publication: successor,
          previousActive: Object.freeze({
            publication: prior,
            manifest: priorManifest,
            readiness: Object.freeze({
              adapter: priorManifest.adapter,
              projectRoot: lease.root,
              lease,
              generation: 1,
              ...prior,
              manifestDigest: priorManifest.manifestDigest,
              evidence: Object.freeze({}),
            }),
          }),
        }),
      }),
    );
    const stopped: ProjectRuntimeManifestV1[] = [];
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "database-backed-test",
      proveCompleteAbsence: async () => false,
      prepareCandidate: async () => {
        throw new Error("not used");
      },
      startAndProveReady: async () => {
        throw new Error("not used");
      },
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async () => "absent",
      cleanupCandidate: async () => undefined,
      stop: async (manifest) => {
        stopped.push(manifest);
      },
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    await expect(lifecycle.inspect()).resolves.toMatchObject({ ok: true, status: "stopped" });
    expect(stopped).toEqual([priorManifest]);
    expect((await store.read())?.phase).toEqual({
      kind: "stopped",
      lastAccepted: prior,
      retainedManifests: [priorManifest],
    });
  });

  it("retains a permanent candidate refusal after successful cleanup", async () => {
    const selected = publication(1);
    const store = memoryStore(
      Object.freeze({
        format: 2,
        projectRoot: lease.root,
        lease,
        generation: 1,
        phase: Object.freeze({ kind: "stopped" }),
      }),
    );
    const candidate: ProjectRuntimeManifestV1 = Object.freeze({
      adapter: "database-backed-test",
      projectRoot: lease.root,
      lease,
      generation: 2,
      ...selected,
      manifestDigest: "manifest-2",
      ownedResourceIds: Object.freeze(["database-backed-runtime-2"]),
    });
    // A repair value is a string or a string list (KST_EXISTING_ROWS_VIOLATE_SHAPE `values`).
    const refusal = Object.assign(
      new Error("KST_EXISTING_ROWS_VIOLATE_SHAPE: deterministic shape refusal"),
      {
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        fault: "user" as const,
        candidateDisposition: "permanent" as const,
        repair: Object.freeze({
          id: "resolve-shape-row-violations",
          params: Object.freeze({
            entity: "note",
            field: "state",
            constraint: "enum",
            rows: "2",
            values: ["void"],
          }),
        }),
      },
    );
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: candidate.adapter,
      proveCompleteAbsence: async () => true,
      prepareCandidate: async () => candidate,
      startAndProveReady: async () => {
        throw refusal;
      },
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async () => "absent",
      cleanupCandidate: async () => undefined,
      stop: async () => undefined,
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    await expect(lifecycle.reconcileAccepted(selected)).resolves.toMatchObject({
      ok: false,
      reason: "candidate-failed",
      detail: refusal.message,
      candidateDisposition: "permanent",
      sourceDiagnostic: {
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        fault: "user",
        message: refusal.message,
        repair: {
          id: "resolve-shape-row-violations",
          params: {
            entity: "note",
            field: "state",
            constraint: "enum",
            rows: "2",
            values: ["void"],
          },
        },
      },
    });
  });
});
