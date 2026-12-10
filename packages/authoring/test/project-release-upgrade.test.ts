import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  createDeterministicAcceptedHistoryCommit,
  createDeterministicEmptyAcceptedHistoryCommit,
} from "./accepted-project-history-fixture.js";
import { SqliteAcceptedHistoryStore } from "../src/accepted-project-history/sqlite-store.js";
import {
  createAcceptedProjectHistory,
  createAcceptedHistoryPreparationAdaptersV1,
} from "../src/accepted-project-history/history.js";
import { createProjectReleaseUpgradePreparer } from "../src/project-release-upgrade.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import type {
  DerivationAuthorityKindV1,
  ProjectSnapshotV3,
} from "../src/project-revision-values.js";

function newReleaseContext() {
  const authority = <K extends DerivationAuthorityKindV1>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "new-release", bytes: Uint8Array.of(99) }],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler"),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution"),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

const dependency = (path: string, text: string) =>
  Object.freeze({ path, kind: "dependency" as const, bytes: new TextEncoder().encode(text) });

test("release upgrade prepares a genuine successor under new authorities without relabeling history", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-release-upgrade-history-"));
  const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
    sessionId: "history-v2",
    walEpoch: "epoch",
    mode: "offline",
  });
  store.commitAcceptance(await createDeterministicEmptyAcceptedHistoryCommit());
  const history = createAcceptedProjectHistory({ store });
  try {
    expect((await history.recover()).kind).toBe("recovered");
    const previous = history.accepted()!;
    const loaded = await history.loadAcceptedRevision(previous);
    if (loaded.kind !== "loaded") throw new Error(loaded.kind);
    const derivationContext = newReleaseContext();
    const snapshot: ProjectSnapshotV3 = {
      revision: 3,
      accepted: previous,
      head: previous.head,
      derivationContextId: previous.derivationAuthority.derivationContextId,
    };
    const request = {
      kind: "project-upgrade" as const,
      snapshot,
      source: loaded.material.source,
      assets: loaded.material.assets,
      derivationContext,
    };
    const preparer = createProjectReleaseUpgradePreparer(
      createAcceptedHistoryPreparationAdaptersV1(history).facts,
    );
    const attempt = await preparer.prepare(request, new AbortController().signal);
    expect(attempt.prepared.derivationContextId).toBe(derivationContext.id);
    expect(attempt.prepared.derivationContextId).not.toBe(snapshot.derivationContextId);
    expect(attempt.prepared.occurrenceRequest).toMatchObject({
      kind: "successor",
      from: { acceptedRevisionId: previous.acceptedRevisionId, head: previous.head },
    });
    const projected = await history.projectOccurrence(
      attempt.prepared.occurrenceRequest,
      new AbortController().signal,
    );
    if (projected.kind !== "projected") throw new Error(projected.kind);
    expect(projected.occurrence.head.seq).toBe(previous.head.seq + 1);
    expect(projected.occurrence.acceptedRevisionId).not.toBe(previous.acceptedRevisionId);
    expect(projected.occurrence.sourceManifestId).toBe(previous.sourceManifestId);
    expect(projected.occurrence.projectAssetManifestId).toBe(previous.projectAssetManifestId);
    expect(history.accepted()).toEqual(previous);
    expect(await history.loadAcceptedRevision(previous)).toMatchObject({
      kind: "loaded",
      material: loaded.material,
    });
    await expect(
      preparer.prepare(
        { ...request, snapshot: { ...snapshot, derivationContextId: derivationContext.id } },
        new AbortController().signal,
      ),
    ).rejects.toThrow("basis differs");
    preparer.owner.releasePrepared(attempt.prepared);
  } finally {
    await history.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a successor the new policy refuses at derivation keeps its own code", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-release-upgrade-refused-"));
  const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
    sessionId: "history-v2",
    walEpoch: "epoch",
    mode: "offline",
  });
  store.commitAcceptance(await createDeterministicEmptyAcceptedHistoryCommit());
  const history = createAcceptedProjectHistory({ store });
  try {
    expect((await history.recover()).kind).toBe("recovered");
    const previous = history.accepted()!;
    const loaded = await history.loadAcceptedRevision(previous);
    if (loaded.kind !== "loaded") throw new Error(loaded.kind);
    const preparer = createProjectReleaseUpgradePreparer(
      createAcceptedHistoryPreparationAdaptersV1(history).facts,
    );
    // The default policy refuses authored `node:` imports.
    const module = 'import { randomUUID } from "node:crypto";\nexport const id = randomUUID();\n';
    await expect(
      preparer.prepare(
        {
          kind: "project-upgrade",
          snapshot: {
            revision: 3,
            accepted: previous,
            head: previous.head,
            derivationContextId: previous.derivationAuthority.derivationContextId,
          },
          source: {
            revision: 1,
            files: [
              {
                path: "src/ids.ts",
                kind: "module",
                bytes: new TextEncoder().encode(module),
              },
            ],
          },
          assets: loaded.material.assets,
          derivationContext: newReleaseContext(),
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "KST_NODE_BUILTIN_IMPORT", fault: "user" });
  } finally {
    await history.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("history keeps exact dependency files; upgrade and restore record their change as a dependency revision", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-release-upgrade-dependencies-"));
  // Exact bytes: a BOM, CRLF line ends and no trailing newline are kept, never normalized.
  const manifest = dependency(
    "package.json",
    '\uFEFF{\r\n  "dependencies": { "karst": "1.0.0" }\r\n}',
  );
  const lock = dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages: {}\n");
  const vendored = dependency(".karst/vendor/lock.json", "{}\n");
  const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
    sessionId: "history-v2",
    walEpoch: "epoch",
    mode: "offline",
  });
  store.commitAcceptance(
    await createDeterministicAcceptedHistoryCommit({
      revision: 1,
      files: [],
      dependencies: [manifest, lock, vendored],
    }),
  );
  const history = createAcceptedProjectHistory({ store });
  try {
    expect((await history.recover()).kind).toBe("recovered");
    const previous = history.accepted()!;
    const loaded = await history.loadAcceptedRevision(previous);
    if (loaded.kind !== "loaded") throw new Error(loaded.kind);
    // Dependency files are accepted source, never authored files or normalized leaves.
    expect(loaded.material.source.files).toHaveLength(0);
    expect(loaded.material.normalized.revision.leafCount).toBe(0);
    expect(
      loaded.material.source.dependencies!.map((file) => [file.path, file.kind, [...file.bytes]]),
    ).toEqual([vendored, manifest, lock].map((file) => [file.path, "dependency", [...file.bytes]]));
    const snapshot: ProjectSnapshotV3 = {
      revision: 3,
      accepted: previous,
      head: previous.head,
      derivationContextId: previous.derivationAuthority.derivationContextId,
    };
    const upgradedLock = dependency(
      "pnpm-lock.yaml",
      "lockfileVersion: '9.0'\npackages: { karst: {} }\n",
    );
    const preparer = createProjectReleaseUpgradePreparer(
      createAcceptedHistoryPreparationAdaptersV1(history).facts,
    );
    const signal = new AbortController().signal;
    const request = (kind: "project-upgrade" | "project-restore") => ({
      kind,
      snapshot,
      source: { revision: 1 as const, files: [], dependencies: [vendored, manifest, upgradedLock] },
      assets: loaded.material.assets,
      derivationContext: newReleaseContext(),
    });

    const upgrade = await preparer.prepare(request("project-upgrade"), signal);
    expect(upgrade.prepared.input).toMatchObject({
      kind: "project-change",
      changeKind: "dependency",
    });
    const delta =
      upgrade.prepared.occurrenceRequest.kind === "successor"
        ? upgrade.prepared.occurrenceRequest.sourceDelta
        : undefined;
    expect(delta?.mutations.map((row) => [row.path, row.before?.kind, row.after?.kind])).toEqual([
      ["pnpm-lock.yaml", "dependency", "dependency"],
    ]);
    expect([...delta!.mutations[0]!.after!.bytes]).toEqual([...upgradedLock.bytes]);
    const projected = await history.projectOccurrence(upgrade.prepared.occurrenceRequest, signal);
    if (projected.kind !== "projected") throw new Error(projected.kind);
    expect(projected.occurrence.sourceManifestId).not.toBe(previous.sourceManifestId);
    expect(projected.occurrence.sourceManifestId).toBe(
      upgrade.prepared.facts.source.manifest.manifestId,
    );
    preparer.owner.releasePrepared(upgrade.prepared);

    // Restore records the dependency files it is given; a source without them keeps the accepted ones.
    const restore = await preparer.prepare(request("project-restore"), signal);
    expect(restore.prepared.input).toMatchObject({
      kind: "project-change",
      changeKind: "dependency",
    });
    expect(restore.prepared.facts.source.manifest.manifestId).toBe(
      upgrade.prepared.facts.source.manifest.manifestId,
    );
    preparer.owner.releasePrepared(restore.prepared);
    const kept = await preparer.prepare(
      { ...request("project-restore"), source: { revision: 1 as const, files: [] } },
      signal,
    );
    expect(kept.prepared.input).toMatchObject({
      kind: "project-change",
      changeKind: "source-change",
    });
    expect(kept.prepared.facts.source.manifest.manifestId).toBe(previous.sourceManifestId);
    preparer.owner.releasePrepared(kept.prepared);
  } finally {
    await history.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("restore and upgrade record only the assets that change", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-release-upgrade-assets-"));
  const png = (tail: number) =>
    Uint8Array.of(
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      0,
      0,
      0,
      13,
      0x49,
      0x48,
      0x44,
      0x52,
      tail,
    );
  const asset = (path: string, tail: number) => Object.freeze({ path, bytes: png(tail) });
  const lock = dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\npackages: {}\n");
  const store = SqliteAcceptedHistoryStore.create(join(root, "history"), {
    sessionId: "history-v2",
    walEpoch: "epoch",
    mode: "offline",
  });
  store.commitAcceptance(
    await createDeterministicAcceptedHistoryCommit(
      { revision: 1, files: [], dependencies: [lock] },
      {
        revision: 1,
        assets: [
          asset("public/logo.png", 1),
          asset("public/old.png", 2),
          asset("public/photo.png", 3),
        ],
      },
    ),
  );
  const history = createAcceptedProjectHistory({ store });
  try {
    expect((await history.recover()).kind).toBe("recovered");
    const previous = history.accepted()!;
    const snapshot: ProjectSnapshotV3 = {
      revision: 3,
      accepted: previous,
      head: previous.head,
      derivationContextId: previous.derivationAuthority.derivationContextId,
    };
    const preparer = createProjectReleaseUpgradePreparer(
      createAcceptedHistoryPreparationAdaptersV1(history).facts,
    );
    const signal = new AbortController().signal;
    // public/logo.png is unchanged, public/photo.png changes, public/old.png goes and public/new.png comes.
    const assets = {
      revision: 1 as const,
      assets: [
        asset("public/logo.png", 1),
        asset("public/new.png", 4),
        asset("public/photo.png", 5),
      ],
    };
    for (const kind of ["project-upgrade", "project-restore"] as const) {
      const attempt = await preparer.prepare(
        {
          kind,
          snapshot,
          source: {
            revision: 1,
            files: [],
            dependencies: [dependency("pnpm-lock.yaml", "lockfileVersion: '9.0'\n")],
          },
          assets,
          derivationContext: newReleaseContext(),
        },
        signal,
      );
      const request = attempt.prepared.occurrenceRequest;
      if (request.kind !== "successor") throw new Error(request.kind);
      expect(
        request.assetDelta.mutations.map((row) => [
          row.path,
          row.before !== null,
          row.after !== null,
        ]),
      ).toEqual([
        ["public/new.png", false, true],
        ["public/old.png", true, false],
        ["public/photo.png", true, true],
      ]);
      const projected = await history.projectOccurrence(request, signal);
      if (projected.kind !== "projected") throw new Error(projected.kind);
      expect(projected.occurrence.projectAssetManifestId).toBe(
        attempt.prepared.facts.assets.manifest.manifestId,
      );
      preparer.owner.releasePrepared(attempt.prepared);
    }
  } finally {
    await history.close();
    rmSync(root, { recursive: true, force: true });
  }
});
