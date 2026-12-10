import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs";
import * as fsPromises from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { ed25519Generate, formatEd25519Key, hashCanonicalId } from "@karst/crypto";
import type { VersionArtifact } from "../src/artifact.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost } from "../src/host.js";
import { main, type ProductionHostConfig, type StartedHost } from "../src/main.js";
import {
  encodeProductionDeployArtifact,
  productionDeployArtifactDigest,
} from "../src/production-deploy-artifact.js";
import {
  ownProductionHostPublicationRecord,
  productionHostBootFromProof,
  verifyProductionHostBootEnvelope,
  verifyServerSuccessorDigest,
} from "../src/production-host-boot.js";
import { productionHostBootSeal } from "./production-host-boot-fixture.js";

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
}));

const roots: string[] = [];
const hosts: StartedHost[] = [];
const keys = ed25519Generate();
const publicKey = formatEd25519Key(keys.publicKey);

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(hosts.splice(0).map((host) => host.shutdown()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "karst-boot-correspondence-"));
  roots.push(root);
  const asset = (text: string) =>
    Object.freeze({
      path: "index.html",
      contentType: "text/html" as const,
      bytesBase64: Buffer.from(text).toString("base64"),
      contentId: hashCanonicalId("b3:", Buffer.from(text)),
    });
  const artifact: VersionArtifact = {
    tenantId: "project-session",
    v: "v:boot",
    emitterAbi: "karst-project-source-only/1",
    routes: [],
    residue: [],
    nfProto: new TextEncoder().encode("v:boot"),
    assets: [asset("image A")],
  };
  const replacement: VersionArtifact = { ...artifact, assets: [asset("image B")] };
  const store = new FsArtifactStore(root);
  const releaseImageId = await store.publish(artifact);
  const publication = {
    publicationRef: `pp1_b3:${"a".repeat(32)}`,
    publicationDigest: `b3:${"b".repeat(32)}`,
    artifactDigest: productionDeployArtifactDigest(encodeProductionDeployArtifact(artifact)),
    releaseImageId,
  };
  const payload = {
    projectShapeActivationInput: {
      tenantId: artifact.tenantId,
      moduleId: artifact.v,
      shapes: [],
      acceptedSelector: {
        head: {
          sessionId: "session",
          walEpoch: "epoch",
          seq: 1,
          projectId: `npr2_b3:${"a".repeat(32)}`,
        },
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"a".repeat(32)}`,
      },
    },
    artifactPins: null,
    launch: { token: "a".repeat(32), generation: 1, manifestDigest: releaseImageId },
    publication,
  };
  const envelope = {
    revision: 4,
    payload,
    seal: productionHostBootSeal(keys.secretKey, payload),
  };
  await writeFile(
    join(root, artifact.tenantId, artifact.v, "publication.json"),
    JSON.stringify({ revision: 4, versionId: artifact.v, ...publication }),
  );
  await store.setActive(artifact.tenantId, artifact.v);
  const config: ProductionHostConfig = {
    tenantId: artifact.tenantId,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 1, user: "absent", password: "absent", database: "absent" },
    authToken: "test",
    budgets: { allocPerRequest: 1000, residueDeadlineMs: 1000 },
    projectServiceSourceOnly: true,
    previewEnabled: true,
    projectShapeActivationProof: verifyProductionHostBootEnvelope(envelope, publicKey),
  };
  const substituteImage = async () => {
    const outside = await mkdtemp(join(tmpdir(), "karst-boot-substitution-"));
    roots.push(outside);
    const replacementId = await new FsArtifactStore(outside).publish(replacement);
    await cp(
      join(outside, artifact.tenantId, artifact.v, "images", replacementId),
      join(root, artifact.tenantId, artifact.v, "images", replacementId),
      { recursive: true },
    );
    await writeFile(join(root, artifact.tenantId, artifact.v, "IMAGE"), replacementId);
    return replacementId;
  };
  return { artifact, replacement, store, config, envelope, releaseImageId, substituteImage };
}

describe("production boot exact-image correspondence", () => {
  it("refuses the predecessor publication-record format", async () => {
    const f = await fixture();
    expect(() =>
      ownProductionHostPublicationRecord({
        revision: 2,
        versionId: f.artifact.v,
        ...f.envelope.payload.publication,
      }),
    ).toThrow("version-local publication identity is invalid");
  });

  it("reuses an image just published by the child without reading it back", async () => {
    const f = await fixture();
    const getImage = vi
      .spyOn(FsArtifactStore.prototype, "getImage")
      .mockRejectedValue(new Error("unexpected readback"));
    const host = await main({
      ...f.config,
      justPublishedImage: Object.freeze({ artifact: f.artifact, releaseImageId: f.releaseImageId }),
    });
    hosts.push(host);
    expect(getImage).not.toHaveBeenCalled();
    expect(await (await fetch(`http://127.0.0.1:${host.host.port()}/`)).text()).toBe("image A");
  });

  it("refuses changed bytes in an image offered for readback reuse", async () => {
    const f = await fixture();
    await expect(
      main({
        ...f.config,
        justPublishedImage: Object.freeze({
          artifact: f.replacement,
          releaseImageId: f.releaseImageId,
        }),
      }),
    ).rejects.toMatchObject({ code: "KST_SERVED_IMAGE_IDENTITY_MISMATCH" });
  });

  it("refuses a changed image selection with a just-published artifact", async () => {
    const f = await fixture();
    await f.substituteImage();
    await expect(
      main({
        ...f.config,
        justPublishedImage: Object.freeze({
          artifact: f.artifact,
          releaseImageId: f.releaseImageId,
        }),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
  });

  it("refuses direct IMAGE substitution after the boot read before database calls, activation, listen or readiness", async () => {
    const f = await fixture();
    const original = FsArtifactStore.prototype.getImage;
    let repointed = false;
    let replacementId: string | undefined;
    const database = vi.spyOn(Pool.prototype, "query");
    const connect = vi.spyOn(Pool.prototype, "connect");
    const activate = vi.spyOn(ServerHost.prototype, "activate");
    const listen = vi.spyOn(ServerHost.prototype, "listen");
    const setActive = vi.spyOn(FsArtifactStore.prototype, "setActive");
    vi.spyOn(FsArtifactStore.prototype, "getImage").mockImplementation(async function (
      this: FsArtifactStore,
      tenant,
      version,
    ) {
      const selected = await original.call(this, tenant, version);
      if (!repointed) {
        repointed = true;
        replacementId = await f.substituteImage();
      }
      return selected;
    });
    const { projectServiceSourceOnly, ...databaseConfig } = f.config;
    expect(projectServiceSourceOnly).toBe(true);
    await expect(main(databaseConfig)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      fault: "system",
      repair: { params: { reason: "release-image-mismatch" } },
    });
    expect(repointed).toBe(true);
    expect(database).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
    expect(setActive).not.toHaveBeenCalled();
    expect(await f.store.getActive(f.artifact.tenantId)).toBe(f.artifact.v);
    expect(
      await readFile(
        join(f.config.artifactRoot, f.artifact.tenantId, f.artifact.v, "IMAGE"),
        "utf8",
      ),
    ).toBe(replacementId);
    await expect(
      stat(join(f.config.artifactRoot, f.artifact.tenantId, "HOST_READY.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a repoint that precedes the authenticated boot read", async () => {
    const f = await fixture();
    await f.substituteImage();
    await expect(main(f.config)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
  });

  it.each(["before", "after"])(
    "refuses boot %s interrupted ACTIVE detachment until the owner recovers its journal",
    async (boundary) => {
      const f = await fixture();
      const tenantRoot = join(f.config.artifactRoot, f.artifact.tenantId);
      const pointer = join(tenantRoot, "ACTIVE");
      const prior = await stat(pointer);
      const journal = JSON.stringify({
        revision: 1,
        priorVersion: f.artifact.v,
        nextVersion: "v-next",
        priorIdentity: { dev: prior.dev, ino: prior.ino, mode: prior.mode & 0o170000 },
      });
      await writeFile(join(tenantRoot, "ACTIVE_WRITE.json"), journal);
      if (boundary === "after") await rm(pointer);
      const database = vi.spyOn(Pool.prototype, "query");
      const connect = vi.spyOn(Pool.prototype, "connect");
      const listen = vi.spyOn(ServerHost.prototype, "listen");
      const activate = vi.spyOn(ServerHost.prototype, "activate");
      const { projectServiceSourceOnly, ...databaseConfig } = f.config;
      expect(projectServiceSourceOnly).toBe(true);
      await expect(
        main(databaseConfig).then((host) => {
          hosts.push(host);
          return host;
        }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        fault: "system",
        repair: { params: { reason: "boot-record-unreadable" } },
      });
      expect(database).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
      expect(listen).not.toHaveBeenCalled();
      expect(activate).not.toHaveBeenCalled();
      expect(await readFile(join(tenantRoot, "ACTIVE_WRITE.json"), "utf8")).toBe(journal);
      if (boundary === "before") expect(await readFile(pointer, "utf8")).toBe(f.artifact.v);
      else await expect(stat(pointer)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(stat(join(tenantRoot, "HOST_READY.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("refuses an authorized different-image republish and retains the exact pointer inode and bytes", async () => {
    const f = await fixture();
    const pointer = join(f.config.artifactRoot, f.artifact.tenantId, f.artifact.v, "IMAGE");
    const before = await stat(pointer);
    await expect(f.store.publish(f.replacement)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
    expect(await f.store.publish(f.artifact)).toBe(f.releaseImageId);
    expect((await stat(pointer)).ino).toBe(before.ino);
    expect(await readFile(pointer, "utf8")).toBe(f.releaseImageId);
  });

  it("admits only one immutable image when different-byte first publishers race", async () => {
    const f = await fixture();
    const root = await mkdtemp(join(tmpdir(), "karst-boot-publish-race-"));
    roots.push(root);
    const store = new FsArtifactStore(root);
    const results = await Promise.allSettled([
      store.publish(f.artifact),
      new FsArtifactStore(root).publish(f.replacement),
    ]);
    const winners = results.filter((result) => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const loser = results.find((result) => result.status === "rejected");
    expect(loser?.reason).toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
    expect(await store.imageOf(f.artifact.tenantId, f.artifact.v)).toBe(winners[0]?.value);
  });

  it("restarts the exact signed image after normal shutdown", async () => {
    const f = await fixture();
    const first = await main(f.config);
    await first.shutdown();
    const next = await main(f.config);
    hosts.push(next);
    expect(next.activationReadiness?.releaseImageId).toBe(f.releaseImageId);
    expect(await (await fetch(`http://127.0.0.1:${next.host.port()}/`)).text()).toBe("image A");
  });

  it("refuses a structural verification proof before real host activation", async () => {
    const f = await fixture();
    await expect(
      main({ ...f.config, projectShapeActivationProof: { kind: "verified-production-host-boot" } }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "unowned-activation-proof" } },
    });
  });

  it("refuses a signed predecessor accepted selector", async () => {
    const f = await fixture();
    const predecessorPayload = {
      ...f.envelope.payload,
      projectShapeActivationInput: {
        ...f.envelope.payload.projectShapeActivationInput,
        acceptedSelector: {
          ...f.envelope.payload.projectShapeActivationInput.acceptedSelector,
          acceptedRevisionId: `apr1_b3:${"a".repeat(32)}`,
          acceptedRecordId: `aprr1_b3:${"a".repeat(32)}`,
        },
      },
    };
    const predecessorEnvelope = {
      revision: 4,
      payload: predecessorPayload,
      seal: productionHostBootSeal(keys.secretKey, predecessorPayload),
    };
    expect(() => verifyProductionHostBootEnvelope(predecessorEnvelope, publicKey)).toThrow(
      "boot envelope activation input is invalid",
    );
  });

  it("refuses an altered version-local publication record", async () => {
    const f = await fixture();
    await writeFile(
      join(f.config.artifactRoot, f.artifact.tenantId, f.artifact.v, "publication.json"),
      "{}",
    );
    await expect(main(f.config)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
    });
  });

  it("refuses an ancestor-symlink artifact tree before real activation", async () => {
    const f = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "karst-boot-outside-"));
    roots.push(outside);
    const tenant = join(f.config.artifactRoot, f.artifact.tenantId);
    await rename(tenant, join(outside, "tenant"));
    await symlink(join(outside, "tenant"), tenant, "dir");
    await expect(main(f.config)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "boot-record-unreadable" } },
    });
    const prior = await readFile(join(outside, "tenant", "ACTIVE"));
    const images = await readdir(join(outside, "tenant", f.artifact.v, "images"));
    await expect(f.store.publish(f.replacement)).rejects.toThrow();
    await expect(f.store.setActive(f.artifact.tenantId, "v:outside-write")).rejects.toThrow();
    expect(await readFile(join(outside, "tenant", "ACTIVE"))).toEqual(prior);
    expect(await readdir(join(outside, "tenant", f.artifact.v, "images"))).toEqual(images);
  });

  it("refuses a symlink ACTIVE pointer even when its target names the signed version", async () => {
    const f = await fixture();
    const active = join(f.config.artifactRoot, f.artifact.tenantId, "ACTIVE");
    await rename(active, `${active}.outside`);
    await symlink(`${active}.outside`, active);
    await expect(main(f.config)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "boot-record-unreadable" } },
    });
  });

  it("refuses malformed image bytes through the closed handoff diagnostic", async () => {
    const f = await fixture();
    await writeFile(
      join(
        f.config.artifactRoot,
        f.artifact.tenantId,
        f.artifact.v,
        "images",
        f.releaseImageId,
        "routes.json",
      ),
      "{}",
    );
    await expect(main(f.config)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "release-image-mismatch" } },
    });
  });
});

describe("production boot server successor digest", () => {
  const successor = new TextEncoder().encode('{"abi":"nf-successor/6"}');
  const digestOf = (bytes: Uint8Array) => hashCanonicalId("b3:", bytes);
  const refusal = {
    code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: {
        component: "project-host-activation-handoff",
        reason: "publication-identity-mismatch",
      },
    },
  };

  it("authenticates the signed digest and admits exactly the delivered bytes", async () => {
    const f = await fixture();
    const payload = {
      ...f.envelope.payload,
      publication: {
        ...f.envelope.payload.publication,
        serverSuccessorDigest: digestOf(successor),
      },
    };
    const verified = productionHostBootFromProof(
      verifyProductionHostBootEnvelope(
        { revision: 4, payload, seal: productionHostBootSeal(keys.secretKey, payload) },
        publicKey,
      ),
    );
    expect(verified.publication.serverSuccessorDigest).toBe(digestOf(successor));
    expect(() => verifyServerSuccessorDigest(verified.publication, successor)).not.toThrow();
    // Mismatched bytes and missing bytes refuse against a signed digest.
    expect(() =>
      verifyServerSuccessorDigest(verified.publication, Uint8Array.from([...successor, 0x20])),
    ).toThrow(expect.objectContaining(refusal));
    expect(() => verifyServerSuccessorDigest(verified.publication, undefined)).toThrow(
      expect.objectContaining(refusal),
    );
    // The version-local record carries the same optional digest.
    expect(
      ownProductionHostPublicationRecord({
        revision: 4,
        versionId: f.artifact.v,
        ...payload.publication,
      }).serverSuccessorDigest,
    ).toBe(digestOf(successor));
  });

  /** `f` with a signed successor digest in both the boot envelope and the version-local record. */
  async function signedSuccessorBoot(
    f: Awaited<ReturnType<typeof fixture>>,
  ): Promise<ProductionHostConfig> {
    const publication = {
      ...f.envelope.payload.publication,
      serverSuccessorDigest: digestOf(successor),
    };
    const payload = { ...f.envelope.payload, publication };
    await writeFile(
      join(f.config.artifactRoot, f.artifact.tenantId, f.artifact.v, "publication.json"),
      JSON.stringify({ revision: 4, versionId: f.artifact.v, ...publication }),
    );
    return {
      ...f.config,
      projectShapeActivationProof: verifyProductionHostBootEnvelope(
        { revision: 4, payload, seal: productionHostBootSeal(keys.secretKey, payload) },
        publicKey,
      ),
    };
  }

  it.each(["missing", "substituted"] as const)(
    "refuses a tenant boot whose version-local server successor is %s before activation",
    async (fault) => {
      const f = await fixture();
      const config = await signedSuccessorBoot(f);
      if (fault === "substituted") {
        await writeFile(
          join(f.config.artifactRoot, f.artifact.tenantId, f.artifact.v, "server-successor.json"),
          Uint8Array.from([...successor, 0x20]),
        );
      }
      const activate = vi.spyOn(ServerHost.prototype, "activate");
      const listen = vi.spyOn(ServerHost.prototype, "listen");
      await expect(
        main(config).then((host) => {
          hosts.push(host);
          return host;
        }),
      ).rejects.toMatchObject({
        ...refusal,
        message:
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: server successor bytes differ from the authenticated activation",
      });
      expect(activate).not.toHaveBeenCalled();
      expect(listen).not.toHaveBeenCalled();
    },
  );

  it("refuses extra bytes for a publication that signs no digest", async () => {
    const f = await fixture();
    const verified = productionHostBootFromProof(
      verifyProductionHostBootEnvelope(f.envelope, publicKey),
    );
    expect(verified.publication.serverSuccessorDigest).toBeUndefined();
    expect(() => verifyServerSuccessorDigest(verified.publication, undefined)).not.toThrow();
    expect(() => verifyServerSuccessorDigest(verified.publication, successor)).toThrow(
      expect.objectContaining(refusal),
    );
  });
});

describe("production boot process incarnation", () => {
  const procReads = () => {
    const synchronous = vi.spyOn(fs, "readFileSync");
    const asynchronous = vi.spyOn(fsPromises, "readFile");
    return () =>
      [...synchronous.mock.calls, ...asynchronous.mock.calls]
        // A FileHandle names no path; every other operand prints as its path.
        .map(([path]) =>
          typeof path === "object" && !Buffer.isBuffer(path) && !(path instanceof URL)
            ? ""
            : String(path),
        )
        .filter((path) => path.startsWith("/proc/") && !path.startsWith("/proc/self/fd/"));
  };

  it("reads the Node incarnation from /proc when no provider is injected", async () => {
    const f = await fixture();
    const reads = procReads();
    const host = await main(f.config);
    hosts.push(host);
    expect(reads()).toContain(`/proc/${process.pid}/stat`);
    expect(host.activationReadiness?.processStart).toMatch(/^[0-9]+$/u);
  });

  it("boots from the injected start time without reading /proc", async () => {
    const f = await fixture();
    const reads = procReads();
    const asked: number[] = [];
    const host = await main(f.config, {
      processIdentity: {
        startTime: async (pid) => {
          asked.push(pid);
          return "4242";
        },
      },
    });
    hosts.push(host);
    expect(asked).toEqual([process.pid]);
    expect(host.activationReadiness).toMatchObject({
      processId: process.pid,
      processStart: "4242",
    });
    expect(reads()).toEqual([]);
    expect(await (await fetch(`http://127.0.0.1:${host.host.port()}/`)).text()).toBe("image A");
  });

  it("publishes the launcher-issued pid and incarnation instead of ambient process facts", async () => {
    const f = await fixture();
    const reads = procReads();
    const issuedPid = process.pid + 10_000;
    const asked: number[] = [];
    const host = await main(f.config, {
      processIdentity: {
        self: () => ({
          processId: issuedPid,
          startTime: "8181",
          executable: {
            path: "host-entry.cjs",
            identity: { dev: 1, ino: 2, mode: 0o100000 },
          },
        }),
        startTime: async (pid) => {
          asked.push(pid);
          return pid === issuedPid ? "8181" : null;
        },
      },
    });
    hosts.push(host);
    expect(asked).toEqual([issuedPid]);
    expect(host.activationReadiness).toMatchObject({ processId: issuedPid, processStart: "8181" });
    expect(reads()).toEqual([]);
  });

  it.each<readonly [string, () => Promise<string | null>]>([
    ["no start time", async () => null],
    [
      "an unreadable start time",
      async () => {
        throw new Error("EACCES");
      },
    ],
  ])("refuses boot-record-unreadable when the provider returns %s", async (_label, startTime) => {
    const f = await fixture();
    const listen = vi.spyOn(ServerHost.prototype, "listen");
    await expect(
      main(f.config, { processIdentity: { startTime } }).then((host) => {
        hosts.push(host);
        return host;
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      message: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: host process incarnation is unavailable",
      repair: { params: { reason: "boot-record-unreadable" } },
    });
    expect(listen).not.toHaveBeenCalled();
  });
});
