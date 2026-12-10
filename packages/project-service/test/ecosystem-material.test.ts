import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { clientModuleUrl, type FinalProjectHeadRefV2 } from "@karst/atlas";
import type { EmittedModule } from "@karst/client-compiler/source-only";

import {
  createFsEcosystemMaterialStore,
  type EcosystemCandidateIdentityV1,
  type EcosystemMaterialStore,
} from "../src/ecosystem-material.js";

const roots: string[] = [];
const GRAPH_A = `b3:${"a".repeat(32)}` as const;
const GRAPH_B = `b3:${"b".repeat(32)}` as const;
const BASE = `b3:${"c".repeat(32)}` as const;

async function store(): Promise<EcosystemMaterialStore> {
  const root = await mkdtemp(join(tmpdir(), "karst-ecosystem-material-"));
  roots.push(root);
  return createFsEcosystemMaterialStore(root);
}

async function moduleOf(source: string): Promise<EmittedModule> {
  const bytes = new TextEncoder().encode(source);
  const hash = hashCanonicalId("b3:", bytes);
  return Object.freeze({
    bytes,
    hash,
    url: clientModuleUrl(hash),
    map: new TextEncoder().encode("{}"),
  });
}

function head(seq = 1): FinalProjectHeadRefV2 {
  return Object.freeze({
    sessionId: "session-1",
    walEpoch: "epoch-1",
    seq,
    projectId: `npr2_b3:${"d".repeat(32)}`,
  });
}

async function put(
  target: EcosystemMaterialStore,
  overrides: Partial<{
    installedGraphIdentity: `b3:${string}`;
    sortedRequestedSpecifiers: readonly string[];
    module: EmittedModule;
  }> = {},
) {
  return target.putCandidate({
    installedGraphIdentity: overrides.installedGraphIdentity ?? GRAPH_A,
    sortedRequestedSpecifiers: overrides.sortedRequestedSpecifiers ?? ["@solidjs/router"],
    baseClientLibraryHash: BASE,
    module: overrides.module ?? (await moduleOf("export const router = true;\n")),
  });
}

function identityOf(candidate: Awaited<ReturnType<typeof put>>): EcosystemCandidateIdentityV1 {
  return Object.freeze({
    revision: 1,
    ecosystemCandidateDigest: candidate.ecosystemCandidateDigest,
    installedGraphIdentity: candidate.installedGraphIdentity,
    sortedRequestedSpecifiers: candidate.sortedRequestedSpecifiers,
    baseClientLibraryHash: candidate.baseClientLibraryHash,
    ecosystemModuleHash: candidate.ecosystemModuleHash,
    ecosystemModuleUrl: candidate.ecosystemModuleUrl,
  });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("accepted ecosystem material", () => {
  it("persists complete content-addressed candidate material before acceptance", async () => {
    const target = await store();
    const candidate = await put(target);

    await expect(target.readCandidate(candidate.ecosystemCandidateDigest)).resolves.toEqual(
      candidate,
    );
    expect(candidate.ecosystemModuleHash).toBe(candidate.module.hash);
    expect(candidate.ecosystemModuleUrl).toBe(candidate.module.url);
  });

  it("fsyncs the parent that names the first candidate directory before candidate durability", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-ecosystem-material-sync-"));
    roots.push(root);
    const synced: string[] = [];
    const target = createFsEcosystemMaterialStore(root, {
      afterDirectorySync(path: string) {
        synced.push(path);
      },
    });

    await put(target);

    const candidateRoot = join(root, "candidates");
    expect(synced).toContain(root);
    expect(synced.filter((path) => path === candidateRoot)).toHaveLength(2);
    expect(synced.indexOf(root)).toBeLessThan(synced.lastIndexOf(candidateRoot));
  });

  it("gives changed installed graphs different candidate identities", async () => {
    const target = await store();
    const first = await put(target);
    const second = await put(target, { installedGraphIdentity: GRAPH_B });

    expect(second.ecosystemCandidateDigest).not.toBe(first.ecosystemCandidateDigest);
  });

  it("keeps an accepted result exact after the installed dependency graph changes", async () => {
    const target = await store();
    const acceptedCandidate = await put(target);
    await target.joinAcceptedHead(head(), identityOf(acceptedCandidate));

    const updatedCandidate = await put(target, {
      installedGraphIdentity: GRAPH_B,
      module: await moduleOf("export const router = 'updated';\n"),
    });

    await expect(target.readAcceptedHead(head())).resolves.toMatchObject({
      installedGraphIdentity: GRAPH_A,
      ecosystemCandidateDigest: acceptedCandidate.ecosystemCandidateDigest,
      ecosystemModuleHash: acceptedCandidate.ecosystemModuleHash,
    });
    expect(updatedCandidate.ecosystemCandidateDigest).not.toBe(
      acceptedCandidate.ecosystemCandidateDigest,
    );
  });

  it("gives changed exact requested rosters different candidate identities", async () => {
    const target = await store();
    const first = await put(target);
    const second = await put(target, {
      sortedRequestedSpecifiers: ["@solidjs/meta", "@solidjs/router"],
    });

    expect(second.ecosystemCandidateDigest).not.toBe(first.ecosystemCandidateDigest);
  });

  it("finds a retained candidate only for its exact graph, roster and base library", async () => {
    const target = await store();
    await expect(
      target.findCandidate({
        installedGraphIdentity: GRAPH_A,
        sortedRequestedSpecifiers: ["@solidjs/router"],
        baseClientLibraryHash: BASE,
      }),
    ).resolves.toBeUndefined();
    const router = await put(target);
    const meta = await put(target, {
      sortedRequestedSpecifiers: ["@solidjs/meta", "@solidjs/router"],
      module: await moduleOf("export const meta = true;\n"),
    });
    const other = await put(target, {
      installedGraphIdentity: GRAPH_B,
      module: await moduleOf("export const router = 'b';\n"),
    });

    const found = await target.findCandidate({
      installedGraphIdentity: GRAPH_A,
      sortedRequestedSpecifiers: ["@solidjs/router"],
      baseClientLibraryHash: BASE,
    });
    expect(found?.ecosystemCandidateDigest).toBe(router.ecosystemCandidateDigest);
    expect(new TextDecoder().decode(found!.module.bytes)).toBe("export const router = true;\n");
    await expect(
      target.findCandidate({
        installedGraphIdentity: GRAPH_A,
        sortedRequestedSpecifiers: ["@solidjs/meta", "@solidjs/router"],
        baseClientLibraryHash: BASE,
      }),
    ).resolves.toMatchObject({ ecosystemCandidateDigest: meta.ecosystemCandidateDigest });
    await expect(
      target.findCandidate({
        installedGraphIdentity: GRAPH_B,
        sortedRequestedSpecifiers: ["@solidjs/router"],
        baseClientLibraryHash: BASE,
      }),
    ).resolves.toMatchObject({ ecosystemCandidateDigest: other.ecosystemCandidateDigest });
    await expect(
      target.findCandidate({
        installedGraphIdentity: GRAPH_A,
        sortedRequestedSpecifiers: ["@solidjs/router"],
        baseClientLibraryHash: `b3:${"e".repeat(32)}`,
      }),
    ).resolves.toBeUndefined();
  });

  it("skips a temporary file an interrupted write left among the candidates", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-ecosystem-material-"));
    roots.push(root);
    const target = createFsEcosystemMaterialStore(root);
    const router = await put(target);
    const leftover = join(
      root,
      "candidates",
      `b3-${"d".repeat(32)}.json.tmp-0b0e6f2c-8a8e-4c1e-9d59-1f2a3b4c5d6e`,
    );
    await writeFile(leftover, "{");

    await expect(
      target.findCandidate({
        installedGraphIdentity: GRAPH_A,
        sortedRequestedSpecifiers: ["@solidjs/router"],
        baseClientLibraryHash: BASE,
      }),
    ).resolves.toMatchObject({ ecosystemCandidateDigest: router.ecosystemCandidateDigest });
    await target.reclaimCandidates([]);
    expect(await readdir(join(root, "candidates"))).toEqual([leftover.split("/").pop()]);
  });

  it("joins the WAL-certified candidate to an accepted head idempotently", async () => {
    const target = await store();
    const candidate = await put(target);
    const identity = identityOf(candidate);

    const first = await target.joinAcceptedHead(head(), identity);
    const second = await target.joinAcceptedHead(head(), identity);

    expect(second).toEqual(first);
    await expect(target.readAcceptedHead(head())).resolves.toEqual(first);
  });

  it.each([
    ["pre-final content", `b3:${"d".repeat(32)}`],
    ["predecessor styled project", `prj_${"d".repeat(32)}`],
  ])("refuses %s identities at the accepted-head boundary", async (_label, projectId) => {
    const target = await store();
    const candidate = await put(target);

    await expect(
      target.joinAcceptedHead(
        {
          ...head(),
          projectId,
        } as never,
        identityOf(candidate),
      ),
    ).rejects.toThrow(/canonical npr2_b3:/u);
    await expect(target.readAcceptedHead(head())).resolves.toBeUndefined();
  });

  it("refuses one accepted head being rebound to different candidate bytes", async () => {
    const target = await store();
    const first = await put(target);
    const second = await put(target, { module: await moduleOf("export const router = false;\n") });
    await target.joinAcceptedHead(head(), identityOf(first));

    await expect(target.joinAcceptedHead(head(), identityOf(second))).rejects.toThrow(
      /different ecosystem candidate/u,
    );
    await expect(target.readAcceptedHead(head())).resolves.toMatchObject({
      ecosystemCandidateDigest: first.ecosystemCandidateDigest,
    });
  });

  it("retains an empty-roster fixed-core link across candidate and accepted-head recovery", async () => {
    const target = await store();
    const candidate = await put(target, { sortedRequestedSpecifiers: [] });
    const identity = identityOf(candidate);
    await target.joinAcceptedHead(head(), identity);

    const reopened = createFsEcosystemMaterialStore(roots[0]!);
    await expect(reopened.readAcceptedHead(head())).resolves.toEqual({
      ...candidate,
      acceptedHead: head(),
    });
    await expect(
      reopened.findCandidate({
        installedGraphIdentity: GRAPH_A,
        sortedRequestedSpecifiers: [],
        baseClientLibraryHash: BASE,
      }),
    ).resolves.toEqual(candidate);

    const requested = await put(target);
    await expect(
      target.joinAcceptedHead(head(2), { ...identityOf(requested), sortedRequestedSpecifiers: [] }),
    ).rejects.toThrow(/differs from stored material/u);
  });

  it("reclaims true orphans but retains every WAL-referenced candidate", async () => {
    const target = await store();
    const referenced = await put(target);
    const orphan = await put(target, { module: await moduleOf("export const orphan = true;\n") });

    await target.reclaimCandidates([identityOf(referenced)]);

    await expect(target.readCandidate(referenced.ecosystemCandidateDigest)).resolves.toEqual(
      referenced,
    );
    await expect(target.readCandidate(orphan.ecosystemCandidateDigest)).resolves.toBeUndefined();
  });
});
