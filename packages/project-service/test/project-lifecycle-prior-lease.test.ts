import { describe, expect, it, vi } from "vitest";

import {
  ProjectLifecycleKernel,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleStore,
  type ProjectPublicationBindingV1,
  type ProjectRuntimeManifestV1,
  type ProjectRuntimeObservation,
  type ProjectRuntimeProfileAdapter,
} from "../src/project-lifecycle.js";

// A start that holds serving (a refused startup re-check) never reconciles, so status reads the
// previous run's lifecycle record before this lease takes it over.

const leaseOf = (ownershipToken: string): ProjectLeaseBindingV1 =>
  Object.freeze({
    root: "/project",
    socketPath: "/project/.karst/control.sock",
    dev: 1,
    ino: 2,
    ownershipToken,
  });
const live = leaseOf("live-lease");
const prior = leaseOf("prior-lease");

const publication: ProjectPublicationBindingV1 = Object.freeze({
  publicationRef: "publication-1",
  acceptedVersionId: "version-1",
  acceptedHead: Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq: 1,
    projectId: "project-1",
  }),
  acceptedRevisionId: "revision-1",
  acceptedRecordId: "record-1",
});

const manifest: ProjectRuntimeManifestV1 = Object.freeze({
  adapter: "prior-lease-test",
  projectRoot: prior.root,
  lease: prior,
  generation: 3,
  ...publication,
  manifestDigest: "manifest-3",
  ownedResourceIds: Object.freeze(["runtime-3"]),
});

const stoppedRecord: ProjectLifecycleRecordV2 = Object.freeze({
  format: 2,
  projectRoot: prior.root,
  lease: prior,
  generation: 4,
  phase: Object.freeze({
    kind: "stopped",
    lastAccepted: publication,
    retainedManifests: Object.freeze([manifest]),
  }),
});

const activeRecord: ProjectLifecycleRecordV2 = Object.freeze({
  format: 2,
  projectRoot: prior.root,
  lease: prior,
  generation: 4,
  phase: Object.freeze({
    kind: "active",
    active: Object.freeze({
      publication,
      manifest,
      readiness: Object.freeze({
        adapter: manifest.adapter,
        projectRoot: prior.root,
        lease: prior,
        generation: manifest.generation,
        ...publication,
        manifestDigest: manifest.manifestDigest,
        evidence: Object.freeze({}),
      }),
    }),
  }),
});

function fixture(initial: ProjectLifecycleRecordV2, observation: ProjectRuntimeObservation) {
  let current: ProjectLifecycleRecordV2 | null = initial;
  const store: ProjectLifecycleStore = {
    serializationKey: "prior-lease-test",
    read: async () => current,
    write: async (record, expectedGeneration) => {
      if (current?.generation !== expectedGeneration) return "generation-mismatch";
      current = record;
      return "written";
    },
  };
  let observed = observation;
  const stop = vi.fn(async () => {
    observed = "absent";
  });
  const adapter: ProjectRuntimeProfileAdapter = {
    kind: manifest.adapter,
    proveCompleteAbsence: async () => observed === "absent",
    prepareCandidate: async () => {
      throw new Error("not used");
    },
    startAndProveReady: async () => {
      throw new Error("not used");
    },
    validateManifest: async () => undefined,
    validateReadiness: async () => undefined,
    validatePublication: async () => undefined,
    observe: async () => observed,
    cleanupCandidate: async () => undefined,
    stop,
  };
  const lifecycle = new ProjectLifecycleKernel({
    projectRoot: live.root,
    lease: live,
    verifyLease: async () => undefined,
    store,
    adapter,
  });
  return {
    lifecycle,
    stop,
    current: () => current,
    replace: (record: ProjectLifecycleRecordV2) => {
      current = record;
    },
  };
}

describe("a prior lease's lifecycle record before this lease takes it over", () => {
  it("reads a stopped prior record as stopped, changing nothing", async () => {
    const subject = fixture(stoppedRecord, "absent");

    await expect(subject.lifecycle.inspectSnapshot()).resolves.toEqual({
      ok: true,
      status: "stopped",
      generation: 4,
    });
    expect(subject.stop).not.toHaveBeenCalled();
    expect(subject.current()).toBe(stoppedRecord);
  });

  it("reads a prior active record whose runtime is gone as stopped", async () => {
    const subject = fixture(activeRecord, "absent");

    await expect(subject.lifecycle.inspectSnapshot()).resolves.toEqual({
      ok: true,
      status: "stopped",
      generation: 4,
    });
    expect(subject.current()).toBe(activeRecord);
  });

  it("reports a prior runtime still observable as unproved, not stopped", async () => {
    const subject = fixture(activeRecord, "ready");

    await expect(subject.lifecycle.inspectSnapshot()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    expect(subject.stop).not.toHaveBeenCalled();
  });

  it("reports a record another lease writes after this lease took it over as a lease mismatch", async () => {
    const subject = fixture(stoppedRecord, "absent");

    await expect(subject.lifecycle.inspect()).resolves.toMatchObject({
      ok: true,
      status: "stopped",
      generation: 5,
    });
    expect(subject.current()).toMatchObject({ lease: live, generation: 5 });
    await expect(subject.lifecycle.inspectSnapshot()).resolves.toMatchObject({
      ok: true,
      status: "stopped",
      generation: 5,
    });

    subject.replace(Object.freeze({ ...stoppedRecord, generation: 6 }));
    await expect(subject.lifecycle.inspectSnapshot()).resolves.toMatchObject({
      ok: false,
      reason: "lease-mismatch",
    });
  });
});
