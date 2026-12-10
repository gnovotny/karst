import { describe, expect, it, vi } from "vitest";

import {
  ProjectLifecycleKernel,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleActiveV1,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleStore,
  type ProjectPublicationBindingV1,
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

function active(revision: string, generation: number): ProjectLifecycleActiveV1 {
  const publication: ProjectPublicationBindingV1 = Object.freeze({
    publicationRef: `publication-${revision}`,
    acceptedVersionId: `version-${revision}`,
    acceptedRevisionId: revision,
    acceptedRecordId: `record-${revision}`,
  });
  const manifest: ProjectRuntimeManifestV1 = Object.freeze({
    adapter: "test",
    projectRoot: lease.root,
    lease,
    generation,
    ...publication,
    manifestDigest: `manifest-${revision}`,
    ownedResourceIds: Object.freeze([]),
  });
  return Object.freeze({
    publication,
    manifest,
    readiness: Object.freeze({
      adapter: manifest.adapter,
      projectRoot: manifest.projectRoot,
      lease,
      generation,
      ...publication,
      manifestDigest: manifest.manifestDigest,
      evidence: Object.freeze({}),
    }),
  });
}

describe("project lifecycle database cleanup fence", () => {
  it("omits a retiring predecessor after proving its process absent", async () => {
    const current = active("revision-b", 2);
    const retiring = active("revision-a", 1);
    const record: ProjectLifecycleRecordV2 = Object.freeze({
      format: 2,
      projectRoot: lease.root,
      lease,
      generation: 3,
      phase: Object.freeze({ kind: "active", active: current, retiring }),
    });
    const store: ProjectLifecycleStore = {
      serializationKey: "cleanup-absent-retiring-test",
      read: async () => record,
      write: async () => "generation-mismatch",
    };
    const stop = vi.fn(async () => undefined);
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "test",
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
      observe: async (manifest) => (manifest === retiring.manifest ? "absent" : "ready"),
      cleanupCandidate: async () => undefined,
      stop,
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    await expect(
      lifecycle.withDatabaseCleanup(async (evidence) => ({
        activeRevision: evidence.active.publication.acceptedRevisionId,
        retiringRevision: evidence.retiring?.publication.acceptedRevisionId,
      })),
    ).resolves.toEqual({
      activeRevision: "revision-b",
      retiringRevision: undefined,
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it("holds cleanup behind the lifecycle fence, reports retirement, and refuses non-active phases", async () => {
    const current = active("revision-b", 2);
    let record: ProjectLifecycleRecordV2 = Object.freeze({
      format: 2,
      projectRoot: lease.root,
      lease,
      generation: 3,
      phase: Object.freeze({ kind: "active", active: current }),
    });
    const store: ProjectLifecycleStore = {
      serializationKey: "cleanup-fence-test",
      read: async () => record,
      write: async (next, expectedGeneration) => {
        if (record.generation !== expectedGeneration) return "generation-mismatch";
        record = next;
        return "written";
      },
    };
    const force = (phase: ProjectLifecycleRecordV2["phase"]) => {
      record = Object.freeze({ ...record, generation: record.generation + 1, phase });
    };
    let running = true;
    const adapter: ProjectRuntimeProfileAdapter = {
      kind: "test",
      proveCompleteAbsence: async () => !running,
      prepareCandidate: async () => {
        throw new Error("not used");
      },
      startAndProveReady: async () => {
        throw new Error("not used");
      },
      validateManifest: async () => undefined,
      validateReadiness: async () => undefined,
      validatePublication: async () => undefined,
      observe: async () => (running ? "ready" : "absent"),
      cleanupCandidate: async () => undefined,
      stop: async () => {
        running = false;
      },
    };
    const lifecycle = new ProjectLifecycleKernel({
      projectRoot: lease.root,
      lease,
      verifyLease: async () => undefined,
      store,
      adapter,
    });

    let callbacks = 0;
    for (const phase of [
      Object.freeze({
        kind: "bootstrapping" as const,
        candidateGeneration: current.manifest.generation + 1,
        publication: current.publication,
        previousActive: current,
      }),
      Object.freeze({
        kind: "activating" as const,
        candidate: current.manifest,
        publication: current.publication,
        previousActive: current,
      }),
      Object.freeze({
        kind: "stopped" as const,
        lastAccepted: current.publication,
        retainedManifests: Object.freeze([current.manifest]),
      }),
    ]) {
      force(phase);
      await expect(
        lifecycle.withDatabaseCleanup(async () => {
          callbacks += 1;
        }),
      ).resolves.toMatchObject({ ok: false, reason: "runtime-unproved" });
    }
    expect(callbacks).toBe(0);

    // A live retiring runtime is reported to the cleanup.
    force(Object.freeze({ kind: "active", active: current, retiring: current }));
    await expect(
      lifecycle.withDatabaseCleanup(async ({ active: evidence, retiring }) => {
        callbacks += 1;
        expect(evidence.manifest.manifestDigest).toBe(current.manifest.manifestDigest);
        expect(retiring?.manifest.manifestDigest).toBe(current.manifest.manifestDigest);
        return "retirement-reported" as const;
      }),
    ).resolves.toBe("retirement-reported");
    expect(callbacks).toBe(1);

    // A stop waits behind a running cleanup.
    force(Object.freeze({ kind: "active", active: current }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const didEnter = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const cleanup = lifecycle.withDatabaseCleanup(async () => {
      entered();
      await held;
      return "cleaned" as const;
    });
    await didEnter;
    let stopSettled = false;
    const stop = lifecycle.stop().finally(() => {
      stopSettled = true;
    });
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(stopSettled).toBe(false);
    release();
    await expect(cleanup).resolves.toBe("cleaned");
    await expect(stop).resolves.toMatchObject({ ok: true });
  });
});
