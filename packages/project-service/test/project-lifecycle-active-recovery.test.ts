import { describe, expect, it, vi } from "vitest";

import {
  ProjectLifecycleKernel,
  type ProjectLeaseBindingV1,
  type ProjectLifecycleRecordV2,
  type ProjectLifecycleStore,
  type ProjectPublicationBindingV1,
  type ProjectReadinessReceiptV1,
  type ProjectRuntimeManifestV1,
  type ProjectRuntimeObservation,
  type ProjectRuntimeProfileAdapter,
} from "../src/project-lifecycle.js";

const lease: ProjectLeaseBindingV1 = Object.freeze({
  root: "/project",
  socketPath: "/project/.karst/control.sock",
  dev: 1,
  ino: 2,
  ownershipToken: "lease-token",
});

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

const manifest: ProjectRuntimeManifestV1 & { readonly token: string } = Object.freeze({
  adapter: "active-recovery-test",
  token: "retained-host",
  projectRoot: lease.root,
  lease,
  generation: 4,
  ...publication,
  manifestDigest: "manifest-4",
  ownedResourceIds: Object.freeze(["active-runtime-4"]),
});

const readiness: ProjectReadinessReceiptV1 = Object.freeze({
  adapter: manifest.adapter,
  projectRoot: manifest.projectRoot,
  lease,
  generation: manifest.generation,
  ...publication,
  manifestDigest: manifest.manifestDigest,
  evidence: Object.freeze({}),
});

function fixture(initialObservation: ProjectRuntimeObservation) {
  let current: ProjectLifecycleRecordV2 | null = Object.freeze({
    format: 2,
    projectRoot: lease.root,
    lease,
    generation: 7,
    phase: Object.freeze({
      kind: "active",
      active: Object.freeze({ publication, manifest, readiness }),
    }),
  });
  const store: ProjectLifecycleStore = {
    serializationKey: "active-recovery-test",
    read: async () => current,
    write: async (record, expectedGeneration) => {
      if (current?.generation !== expectedGeneration) return "generation-mismatch";
      current = record;
      return "written";
    },
  };
  let observation = initialObservation;
  const stop = vi.fn(async () => {
    observation = "absent";
  });
  const adapter: ProjectRuntimeProfileAdapter = {
    kind: manifest.adapter,
    proveCompleteAbsence: async () => observation === "absent",
    prepareCandidate: async () => {
      throw new Error("not used");
    },
    startAndProveReady: async () => {
      throw new Error("not used");
    },
    validateManifest: async () => undefined,
    validateReadiness: async () => undefined,
    validatePublication: async () => undefined,
    observe: async () => observation,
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
  return {
    lifecycle,
    store,
    adapter,
    stop,
    current: () => current,
    setObservation: (next: ProjectRuntimeObservation) => {
      observation = next;
    },
  };
}

describe("active lifecycle recovery intent", () => {
  it("preserves an active runtime whose liveness is temporarily unproved during passive inspection", async () => {
    const subject = fixture("unproved");

    await expect(subject.lifecycle.inspect()).resolves.toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
    expect(subject.stop).not.toHaveBeenCalled();
    expect(subject.current()).toMatchObject({ generation: 7, phase: { kind: "active" } });

    subject.setObservation("ready");
    await expect(subject.lifecycle.inspect()).resolves.toMatchObject({
      ok: true,
      status: "active",
      generation: 7,
      active: { publication },
    });
    expect(subject.stop).not.toHaveBeenCalled();
  });

  it("records stopped after passive inspection proves the selected active absent", async () => {
    const subject = fixture("absent");

    await expect(subject.lifecycle.inspect()).resolves.toMatchObject({
      ok: true,
      status: "stopped",
      generation: 8,
    });
    expect(subject.stop).toHaveBeenCalledOnce();
    expect(subject.current()).toMatchObject({
      generation: 8,
      phase: { kind: "stopped", lastAccepted: publication },
    });
  });

  it("reads the durable active identity without observing or recovering the runtime", async () => {
    const subject = fixture("unproved");

    await expect(subject.lifecycle.readActiveRecord()).resolves.toEqual({
      publication,
      manifest,
      readiness,
    });
    expect(subject.current()).toMatchObject({ generation: 7, phase: { kind: "active" } });

    subject.setObservation("absent");
    await subject.lifecycle.inspect();
    expect(subject.current()).toMatchObject({ generation: 8, phase: { kind: "stopped" } });
    await expect(subject.lifecycle.readActiveRecord()).resolves.toBeUndefined();
  });

  it("keeps every replied image in memory before one durable write and uses it for the next command", async () => {
    const subject = fixture("ready");
    await subject.lifecycle.inspect();
    const observe = vi.spyOn(subject.adapter, "observe");
    const write = vi.spyOn(subject.store, "write");
    const row = vi.fn(async () => undefined);
    subject.adapter.waitForActivationRow = row;
    const priorImages: string[] = [];
    subject.adapter.prepareCandidate = async (input) => {
      priorImages.push(input.previousActive!.publication.acceptedRecordId!);
      return {
        ...manifest,
        ...input.publication,
        generation: input.generation,
        manifestDigest: `manifest-${input.generation}`,
      };
    };
    subject.adapter.startAndProveReady = async (candidate) => ({
      ...readiness,
      ...candidate,
      evidence: {},
    });
    const next = {
      ...publication,
      publicationRef: "publication-2",
      acceptedVersionId: "version-2",
      acceptedRevisionId: "revision-2",
      acceptedRecordId: "record-2",
      acceptedHead: { ...publication.acceptedHead!, seq: 2 },
    };
    const reply = await subject.lifecycle.reconcileAccepted(next, undefined, true);
    if (!reply.ok || reply.tail === undefined) throw new Error("deferred activation missing");
    expect((await subject.lifecycle.readActiveRecord())?.publication).toEqual(next);
    expect(await subject.lifecycle.inspect()).toMatchObject({
      ok: true,
      active: { publication: next },
    });
    expect(subject.current()?.phase).toMatchObject({ kind: "active", active: { publication } });
    expect(write).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    await reply.tail.persist();
    expect(write).toHaveBeenCalledOnce();
    expect(subject.current()?.phase).toMatchObject({
      kind: "active",
      active: { publication: next },
      retiring: { publication },
    });
    await reply.tail.retire();
    await reply.tail.waitForActivationRow();
    expect(write).toHaveBeenCalledOnce();
    expect(row).toHaveBeenCalledWith(reply.active.manifest);
    // A later stale reply still replaces the host image, even when its record tail fails.
    const third = { ...next, acceptedRecordId: "record-3", acceptedRevisionId: "revision-3" };
    const stale = await subject.lifecycle.reconcileAccepted(third, undefined, true);
    if (!stale.ok || stale.tail === undefined) throw new Error("deferred activation missing");
    write.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(stale.tail.persist()).rejects.toThrow("disk unavailable");
    expect((await subject.lifecycle.readActiveRecord())?.publication).toEqual(third);
    const rollback = await subject.lifecycle.reconcileAccepted(publication, undefined, true);
    expect(rollback.ok).toBe(true);
    expect(priorImages).toEqual(["record-1", "record-2", "record-3"]);
    expect((await subject.lifecycle.readActiveRecord())?.publication).toEqual(publication);
  });

  it("refuses an old tail after host recovery without replacing the recovered image", async () => {
    const subject = fixture("ready");
    await subject.lifecycle.inspect();
    subject.adapter.prepareCandidate = async (input) => ({
      ...manifest,
      ...input.publication,
      generation: input.generation,
      manifestDigest: `manifest-${input.generation}`,
    });
    subject.adapter.startAndProveReady = async (candidate) => {
      subject.setObservation("ready");
      return { ...readiness, ...candidate, evidence: {} };
    };
    const successor = {
      ...publication,
      publicationRef: "publication-2",
      acceptedVersionId: "version-2",
      acceptedRevisionId: "revision-2",
      acceptedRecordId: "record-2",
    };
    const old = await subject.lifecycle.reconcileAccepted(successor, undefined, true);
    if (!old.ok || old.tail === undefined) throw new Error("deferred activation missing");
    expect((await subject.lifecycle.stop()).ok).toBe(true);
    const recovered = await subject.lifecycle.reconcileAccepted(publication);
    if (!recovered.ok) throw new Error("recovery failed");
    await expect(old.tail.persist()).rejects.toThrow();
    expect(await subject.lifecycle.readActiveRecord()).toEqual(recovered.active);
    expect(subject.current()?.phase).toMatchObject({ kind: "active", active: recovered.active });
  });

  it.each(["persist", "retire"] as const)(
    "orders deferred %s after a stop already reading its basis",
    async (step) => {
      const subject = fixture("ready");
      await subject.lifecycle.inspect();
      subject.adapter.prepareCandidate = async (input) => ({
        ...manifest,
        ...input.publication,
        generation: input.generation,
        manifestDigest: `manifest-${input.generation}`,
      });
      subject.adapter.startAndProveReady = async (candidate) => ({
        ...readiness,
        ...candidate,
        evidence: {},
      });
      const successor = {
        ...publication,
        acceptedRevisionId: "revision-2",
        acceptedRecordId: "record-2",
      };
      const reply = await subject.lifecycle.reconcileAccepted(successor, undefined, true);
      if (!reply.ok || reply.tail === undefined) throw new Error("deferred activation missing");
      let entered!: () => void;
      let release!: () => void;
      const enteredRead = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read = subject.store.read;
      vi.spyOn(subject.store, "read").mockImplementationOnce(async () => {
        const basis = await read();
        entered();
        await gate;
        return basis;
      });
      const write = vi.spyOn(subject.store, "write");
      const stop = subject.lifecycle.stop();
      await enteredRead;
      const tail = reply.tail[step]();
      const settledTail = tail.then(
        () => "settled",
        () => "refused",
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(write).not.toHaveBeenCalled();
      expect(subject.stop).not.toHaveBeenCalled();
      release();
      expect(await stop).toMatchObject({ ok: true, kind: "stopped" });
      expect(await settledTail).toBe(step === "persist" ? "refused" : "settled");
      expect(await subject.lifecycle.inspect()).toMatchObject({ ok: true, status: "stopped" });
      expect(await subject.lifecycle.readActiveRecord()).toBeUndefined();
    },
  );

  it("does not let a waiting tail revive a stopped image when the stopped record write failed", async () => {
    const subject = fixture("ready");
    await subject.lifecycle.inspect();
    subject.adapter.prepareCandidate = async (input) => ({
      ...manifest,
      ...input.publication,
      generation: input.generation,
      manifestDigest: `manifest-${input.generation}`,
    });
    subject.adapter.startAndProveReady = async (candidate) => ({
      ...readiness,
      ...candidate,
      evidence: {},
    });
    const reply = await subject.lifecycle.reconcileAccepted(
      { ...publication, acceptedRecordId: "record-2" },
      undefined,
      true,
    );
    if (!reply.ok || reply.tail === undefined) throw new Error("deferred activation missing");
    vi.spyOn(subject.store, "write").mockRejectedValueOnce(new Error("disk unavailable"));
    expect(await subject.lifecycle.stop()).toMatchObject({ ok: false });
    await expect(reply.tail.persist()).rejects.toThrow("activation image changed");
    expect(await subject.lifecycle.readActiveRecord()).toBeUndefined();
    expect(await subject.lifecycle.inspect()).toMatchObject({
      ok: false,
      reason: "runtime-unproved",
    });
  });

  it.each(["same", "different", "absent"] as const)(
    "uses the %s prepared launch token to select readiness and record work",
    async (token) => {
      const subject = fixture("ready");
      expect(await subject.lifecycle.inspect()).toMatchObject({ generation: 7 });
      expect(await subject.lifecycle.inspect()).toMatchObject({ generation: 7 });
      const write = vi.spyOn(subject.store, "write");
      const validate = vi.spyOn(subject.adapter, "validateReadiness");
      subject.adapter.prepareCandidate = async (input) => ({
        ...manifest,
        ...input.publication,
        token:
          token === "same"
            ? manifest.token
            : token === "different"
              ? "replacement-host"
              : undefined,
        generation: input.generation,
        manifestDigest: `manifest-${input.generation}`,
      });
      subject.adapter.startAndProveReady = async (candidate) => ({
        ...readiness,
        ...candidate,
        evidence: {},
      });
      const reply = await subject.lifecycle.reconcileAccepted(
        { ...publication, acceptedRecordId: "record-2" },
        undefined,
        true,
      );
      if (!reply.ok || reply.tail === undefined) throw new Error("deferred activation missing");
      expect(write.mock.calls.map(([record]) => record.phase.kind)).toEqual(
        token === "same" ? [] : ["bootstrapping", "activating"],
      );
      expect(validate).toHaveBeenCalledTimes(token === "same" ? 0 : 1);
      expect(reply.generation).toBe(subject.current()!.generation);
      expect(await subject.lifecycle.inspect()).toMatchObject({ generation: reply.generation });
      expect(await subject.lifecycle.inspectSnapshot()).toMatchObject({
        generation: reply.generation,
      });
      await reply.tail.persist();
      expect(await subject.lifecycle.inspect()).toMatchObject({
        generation: subject.current()!.generation,
      });
      expect(await subject.lifecycle.inspectSnapshot()).toMatchObject({
        generation: subject.current()!.generation,
      });
    },
  );

  it.each(["observation", "write", "generation"] as const)(
    "does not resurrect the active image when stop fails at %s",
    async (fault) => {
      const subject = fixture("ready");
      await subject.lifecycle.inspect();
      if (fault === "observation") {
        vi.spyOn(subject.adapter, "observe").mockResolvedValue("unproved");
      } else if (fault === "write") {
        vi.spyOn(subject.store, "write").mockRejectedValue(new Error("disk unavailable"));
      } else {
        vi.spyOn(subject.store, "write").mockResolvedValue("generation-mismatch");
      }
      expect(await subject.lifecycle.stop()).toMatchObject({
        ok: false,
        reason: "runtime-unproved",
      });
      expect(subject.stop).toHaveBeenCalled();
      expect(subject.current()?.phase.kind).toBe("active");
      expect(await subject.lifecycle.inspect()).toMatchObject({
        ok: false,
        reason: "runtime-unproved",
      });
      expect(await subject.lifecycle.inspectSnapshot()).toMatchObject({
        ok: false,
        reason: "runtime-unproved",
      });
      expect(await subject.lifecycle.readActiveRecord()).toBeUndefined();
    },
  );

  it("explicitly stops an owned active runtime even when passive liveness is unproved", async () => {
    const subject = fixture("unproved");

    await expect(subject.lifecycle.stop()).resolves.toMatchObject({
      ok: true,
      kind: "stopped",
      generation: 8,
    });
    expect(subject.stop).toHaveBeenCalledOnce();
    expect(subject.current()).toMatchObject({ generation: 8, phase: { kind: "stopped" } });
  });
});
