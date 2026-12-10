import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { projectSourceContentId } from "@karst/atlas";
import ts from "@typescript/typescript6";
import { beforeEach, describe, expect, expectTypeOf, test, vi } from "vitest";

import {
  PROJECT_ASSET_LIMITS_V2,
  PROJECT_ASSET_MIME_ROSTER_V2,
  type ProjectAssetMimeV2,
} from "@karst/nf-transform/project-asset-roster";
import {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  canonicalSavedWorkspaceRevisionV2,
  decodeCompleteCanonicalProjectAssetsV1,
  decodeProjectContentAcknowledgement,
  encodeCompleteCanonicalProjectAssetsV1,
  encodeProjectContentAcknowledgement,
  projectAssetContentIdV1,
  observeProjectAssetHashing,
  resetSavedSourceCacheForTests,
  retainedSavedWorkspaceContentIndexesV2,
  isSelectedSavedProjectAssetPathV2,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type ProjectContentAcknowledgementStore,
  type SavedWorkspaceRevisionOperationV2,
} from "../src/project-preparation-foundation";
import { observeByteCopies } from "../src/project-preparation-codec-internal.js";
import {
  emptyContentIndexWork,
  lookupContentIndex,
  updateContentIndex,
  visitContentIndexChanges,
  type ContentIndex,
  type ContentIndexEntry,
} from "../src/project-content-index.js";

const B3 = (digit: string) => `b3:${digit.repeat(32)}` as const;
const PNG = Uint8Array.of(
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);

async function source(path: string, text: string) {
  const bytes = new TextEncoder().encode(text);
  return {
    canonicalPath: path,
    bytes,
    contentHash: await sourceContentHash(bytes),
    scriptSnapshot: ts.ScriptSnapshot.fromString(text),
  };
}

function workspaceContentId(
  sources: readonly { readonly canonicalPath: string; readonly contentHash: `b3:${string}` }[],
  assets: readonly {
    readonly path: string;
    readonly contentId: `pa1_b3:${string}`;
    readonly byteLength: number;
    readonly mimeType: ProjectAssetMimeV2;
  }[],
) {
  return savedWorkspaceContentIdV2(
    sources.map(({ canonicalPath, contentHash }) => ({ canonicalPath, contentHash })),
    assets.map(({ path, contentId, byteLength, mimeType }) => ({
      path,
      contentId,
      byteLength,
      mimeType,
    })),
  );
}

// Capture work counts include saved-source reuse; each test starts cold.
beforeEach(() => resetSavedSourceCacheForTests());
describe("project preparation foundation", () => {
  test("owns, validates, and canonically orders complete project assets", () => {
    const inputPng = Uint8Array.from(PNG);
    const inputJpeg = Uint8Array.from(JPEG);
    const assets = canonicalCompleteProjectAssetsV1(
      {
        revision: 1,
        assets: [
          { path: "public/z.jpg", bytes: inputJpeg },
          { path: "public/a.png", bytes: inputPng },
        ],
      },
      ["src/App.tsx"],
    );

    inputPng[0] = 0;
    inputJpeg[0] = 0;
    expect(assets.assets.map(({ path }) => path)).toEqual(["public/a.png", "public/z.jpg"]);
    expect([...assets.assets[0]!.bytes]).toEqual([...PNG]);
    expect(Object.isFrozen(assets)).toBe(true);
    expect(Object.isFrozen(assets.assets)).toBe(true);

    const saved = savedProjectAssetV1("public/a.png", PNG);
    expect(saved).toMatchObject({
      path: "public/a.png",
      contentId: "pa1_b3:494992aeaad175a60b72725ee32a1470",
      byteLength: PNG.byteLength,
      mimeType: "image/png",
    });
    expect(projectAssetContentIdV1(PNG)).toBe(saved.contentId);
  });

  test("reports completed asset canonicalization and actual copies through a later refusal", () => {
    const visits: string[] = [];
    let copies = 0;
    const copied = vi.spyOn(Uint8Array, "from");
    try {
      expect(() =>
        observeByteCopies(
          () => {
            copies += 1;
          },
          () =>
            canonicalCompleteProjectAssetsV1(
              {
                revision: 1,
                assets: [
                  { path: "public/first.png", bytes: PNG },
                  { path: "public/invalid.png", bytes: Uint8Array.of(1) },
                  { path: "public/unreached.png", bytes: PNG },
                ],
              },
              [],
              (kind) => visits.push(kind),
            ),
        ),
      ).toThrow(/public\/invalid.png: bytes do not hold image\/png/);
      expect(visits).toEqual([
        "assetUnitsEnumerated",
        "assetUnitsCanonicalized",
        "assetUnitsEnumerated",
      ]);
      expect(copies).toBe(3);
      expect(copies).toBe(
        copied.mock.calls.filter(([value]) => value instanceof Uint8Array).length,
      );
      savedProjectAssetV1("public/control.png", PNG);
      expect(copies).toBe(3);
    } finally {
      copied.mockRestore();
    }
  });

  test("reports owned carrier copies and hashes at their actual calls with restored scopes", () => {
    const canonical = canonicalCompleteProjectAssetsV1({
      revision: 1,
      assets: [{ path: "public/a.png", bytes: PNG }],
    });
    let copies = 0;
    let hashes = 0;
    const copied = vi.spyOn(Uint8Array, "from");
    try {
      const result = observeByteCopies(
        () => {
          copies += 1;
        },
        () =>
          observeProjectAssetHashing(
            () => {
              hashes += 1;
            },
            () => {
              const selected = canonicalCompleteProjectAssetsV1(canonical);
              return savedProjectAssetV1(selected.assets[0]!.path, selected.assets[0]!.bytes);
            },
          ),
      );
      expect(copies).toBe(8);
      expect(copies).toBe(
        copied.mock.calls.filter(([value]) => value instanceof Uint8Array).length,
      );
      expect(hashes).toBe(1);
      expect(result.contentId).toBe(projectAssetContentIdV1(PNG));
      expect(hashes).toBe(1);
      const completeCopies = copies;
      expect(() =>
        observeByteCopies(
          () => {
            copies += 1;
          },
          () =>
            observeProjectAssetHashing(
              () => {
                hashes += 1;
              },
              () => {
                savedProjectAssetV1("public/a.png", PNG);
                throw new Error("later failure");
              },
            ),
        ),
      ).toThrow("later failure");
      expect(copies - completeCopies).toBe(4);
      expect(hashes).toBe(2);
      const completedCopies = copies;
      savedProjectAssetV1("public/control.png", PNG);
      expect(copies).toBe(completedCopies);
      expect(hashes).toBe(2);
    } finally {
      copied.mockRestore();
    }
  });

  test("does not expose mutable source, asset, or snapshot state after validation", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const asset = savedProjectAssetV1("public/logo.png", PNG);
    const completeAssets = canonicalCompleteProjectAssetsV1({
      revision: 1,
      assets: [{ path: "public/logo.png", bytes: PNG }],
    });
    const revision = await canonicalSavedWorkspaceRevisionV2({
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId([sourceRow], [asset]),
      },
      watchCursors: [{ adapter: "watchman", cursor: "c:7" }],
      sources: [sourceRow],
      assets: [asset],
    });

    const exposedSourceBytes = revision.sources[0]!.bytes;
    const exposedAssetBytes = revision.assets[0]!.bytes;
    const exposedCompleteAssetBytes = completeAssets.assets[0]!.bytes;
    exposedSourceBytes[0] = 0;
    exposedAssetBytes[0] = 0;
    exposedCompleteAssetBytes[0] = 0;
    expect(revision.sources[0]!.bytes[0]).not.toBe(0);
    expect(revision.assets[0]!.bytes[0]).toBe(PNG[0]);
    expect(asset.bytes[0]).toBe(PNG[0]);
    expect(completeAssets.assets[0]!.bytes[0]).toBe(PNG[0]);
    expect(() => {
      (
        revision.sources[0]!.scriptSnapshot as unknown as {
          getText: (start: number, end: number) => string;
        }
      ).getText = () => "forged";
    }).toThrow(TypeError);
    expect(revision.sources[0]!.scriptSnapshot.getText(0, 16)).toBe("export default 1");
  });

  test("refuses unsupported, duplicate, colliding, and forged asset inputs", () => {
    expect(() =>
      canonicalCompleteProjectAssetsV1({
        revision: 1,
        assets: [{ path: "public/logo.bmp", bytes: PNG }],
      }),
    ).toThrow(/unsupported project asset path/u);
    expect(() =>
      canonicalCompleteProjectAssetsV1({
        revision: 1,
        assets: [{ path: "public/logo.png", bytes: new TextEncoder().encode("<svg/>") }],
      }),
    ).toThrow(/public\/logo.png: bytes do not hold image\/png/u);
    expect(() =>
      canonicalCompleteProjectAssetsV1({
        revision: 1,
        assets: [
          { path: "public/logo.png", bytes: PNG },
          { path: "public/logo.png", bytes: PNG },
        ],
      }),
    ).toThrow(/duplicate project asset path/u);
    expect(() =>
      canonicalCompleteProjectAssetsV1(
        {
          revision: 1,
          assets: [{ path: "public/logo.png", bytes: PNG }],
        },
        ["public/logo.png"],
      ),
    ).toThrow(/source and asset paths overlap/u);
    expect(() =>
      canonicalCompleteProjectAssetsV1({
        revision: 1,
        assets: [{ path: "public/logo.png", bytes: PNG, mimeType: "image/png" }],
      }),
    ).toThrow(/unexpected field/u);
  });

  test("round-trips one canonical asset codec and rejects noncanonical bytes", () => {
    const first = encodeCompleteCanonicalProjectAssetsV1({
      revision: 1,
      assets: [
        { path: "public/z.jpg", bytes: JPEG },
        { path: "public/a.png", bytes: PNG },
      ],
    });
    const reordered = encodeCompleteCanonicalProjectAssetsV1({
      revision: 1,
      assets: [
        { path: "public/a.png", bytes: PNG },
        { path: "public/z.jpg", bytes: JPEG },
      ],
    });
    expect(first).toEqual(reordered);
    expect(
      encodeCompleteCanonicalProjectAssetsV1(decodeCompleteCanonicalProjectAssetsV1(first)),
    ).toEqual(first);
    expect(hashCanonicalId("b3:", first)).toBe("b3:636a9b37186a85726d617ad9b21167bd");
    expect(() => decodeCompleteCanonicalProjectAssetsV1(Uint8Array.from([...first, 0]))).toThrow(
      /trailing bytes/u,
    );
  });

  test("round-trips a complete project asset at the per-file byte limit", () => {
    const bytes = new Uint8Array(PROJECT_ASSET_LIMITS_V2.fileBytes);
    bytes.set(PNG);
    const encoded = encodeCompleteCanonicalProjectAssetsV1({
      revision: 1,
      assets: [{ path: "public/limit.png", bytes }],
    });

    expect(encoded.byteLength).toBeGreaterThan(PROJECT_ASSET_LIMITS_V2.fileBytes);
    const decoded = decodeCompleteCanonicalProjectAssetsV1(encoded);
    expect(decoded.assets).toHaveLength(1);
    expect(decoded.assets[0]!.path).toBe("public/limit.png");
    expect(Buffer.compare(decoded.assets[0]!.bytes, bytes)).toBe(0);
  });

  test("binds source and asset populations into Saved Workspace Revision V2", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const savedAsset = savedProjectAssetV1("public/logo.png", PNG);
    const contentId = workspaceContentId([sourceRow], [savedAsset]);
    const revision = await canonicalSavedWorkspaceRevisionV2({
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId,
      },
      watchCursors: [{ adapter: "watchman", cursor: "c:7" }],
      sources: [sourceRow],
      assets: [savedAsset],
    });

    sourceRow.bytes[0] = 0;
    savedAsset.bytes[0] = 0;
    expect(revision.ref.contentId).toBe(contentId);
    expect(revision.sources[0]!.bytes[0]).not.toBe(0);
    expect(revision.assets[0]!.bytes[0]).toBe(PNG[0]);
    expect(Object.isFrozen(revision)).toBe(true);
    expect(Object.isFrozen(revision.sources)).toBe(true);
  });

  test("makes workspace content sensitive to assets but freshness remains in the ref", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const png = savedProjectAssetV1("public/logo.png", PNG);
    const jpeg = savedProjectAssetV1("public/logo.jpg", JPEG);
    const first = workspaceContentId([sourceRow], [png]);
    const same = workspaceContentId([sourceRow], [png]);
    const changed = workspaceContentId([sourceRow], [jpeg]);
    expect(first).toBe("b3:f4f52ede72a63d2aa7c453a7dc29efa9");
    expect(same).toBe(first);
    expect(changed).not.toBe(first);
    expect(() => savedProjectAssetV1("public/disguised.jpg", PNG)).toThrow(
      /public\/disguised.jpg: bytes do not hold image\/jpeg/u,
    );
    expect(() =>
      savedWorkspaceContentIdV2(
        [
          {
            canonicalPath: sourceRow.canonicalPath,
            contentHash: sourceRow.contentHash,
            policy: "not-content",
          } as never,
        ],
        [],
      ),
    ).toThrow(/unexpected field/u);
  });

  test("refuses forged or partial saved-workspace populations", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const asset = savedProjectAssetV1("public/logo.png", PNG);
    const contentId = workspaceContentId([sourceRow], [asset]);
    const base = {
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId,
      },
      watchCursors: [{ adapter: "watchman", cursor: "c:7" }],
      sources: [sourceRow],
      assets: [asset],
    };
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        ...base,
        sources: [{ ...sourceRow, contentHash: B3("0") }],
      }),
    ).rejects.toThrow(/contentHash does not match bytes/u);
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        ...base,
        assets: [{ ...asset, contentId: `pa1_b3:${"0".repeat(32)}` }],
      }),
    ).rejects.toThrow(/contentId does not match bytes/u);
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        ...base,
        assets: [],
      }),
    ).rejects.toThrow(/workspace content identity/u);
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        ...base,
        watchCursors: [
          { adapter: "watchman", cursor: "c:7" },
          { adapter: "watchman", cursor: "c:8" },
        ],
      }),
    ).rejects.toThrow(/duplicate adapter/u);
  });

  test("reports every source and asset ownership copy, including canonical getters", async () => {
    const sourceRow = await source("src/App.tsx", "export const uniqueCopyWitness = 1729;\n");
    const asset = { ...savedProjectAssetV1("public/logo.png", PNG) };
    const input = {
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId([sourceRow], [asset]),
      },
      watchCursors: [],
      sources: [sourceRow],
      assets: [asset],
    };
    const measure = async (value: unknown, sourceCopies: number, assetCopies: number) => {
      const operations: SavedWorkspaceRevisionOperationV2[] = [];
      const Uint8 = Uint8Array;
      const constructorCopies: Uint8Array[] = [];
      const copies = vi.spyOn(Uint8, "from");
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Uint8Array")!;
      Object.defineProperty(globalThis, "Uint8Array", {
        ...descriptor,
        value: new Proxy(Uint8, {
          construct(target, args, newTarget) {
            if (args[0] instanceof Uint8) constructorCopies.push(args[0]);
            return Reflect.construct(target, args, newTarget);
          },
        }),
      });
      try {
        const revision = await canonicalSavedWorkspaceRevisionV2(value, (operation) =>
          operations.push(operation),
        );
        const copiesOf = (bytes: Uint8Array) =>
          [...copies.mock.calls.map(([copied]) => copied), ...constructorCopies].filter(
            (copied) =>
              copied instanceof Uint8 &&
              copied.byteLength === bytes.byteLength &&
              copied.every((byte, index) => byte === bytes[index]),
          ).length;
        expect(copiesOf(sourceRow.bytes)).toBe(sourceCopies);
        expect(copiesOf(PNG)).toBe(assetCopies);
        expect(operations.filter(({ kind }) => kind === "capture-source-copied")).toHaveLength(
          sourceCopies,
        );
        expect(operations.filter(({ kind }) => kind === "capture-asset-copied")).toHaveLength(
          assetCopies,
        );
        return revision;
      } finally {
        Object.defineProperty(globalThis, "Uint8Array", descriptor);
        copies.mockRestore();
      }
    };
    const canonical = await measure(input, 3, 5);
    // An issued record passed back is taken as it is: no source copy.
    await measure(canonical, 0, 6);
    // Equal bytes in a new record at the same path reuse the canonical record: only the owned copy.
    await measure({ ...input, sources: [{ ...sourceRow }] }, 1, 5);
  });

  test("checks a source in full when its bytes differ from the known source at its path", async () => {
    const known = await source("src/Known.tsx", "export const known = 1;\n");
    const changed = await source("src/Known.tsx", "export const known = 2;\n");
    const revision = (row: typeof known) => ({
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId([row], []),
      },
      watchCursors: [],
      sources: [row],
      assets: [],
    });
    const first = await canonicalSavedWorkspaceRevisionV2(revision(known));
    const again = await canonicalSavedWorkspaceRevisionV2(revision(known));
    expect(again.sources[0]).toBe(first.sources[0]);
    // New bytes under the known hash, and a snapshot of other text, are refused as before.
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        ...revision(changed),
        ref: revision(known).ref,
        sources: [{ ...changed, contentHash: known.contentHash }],
      }),
    ).rejects.toThrow(/contentHash does not match bytes/u);
    await expect(
      canonicalSavedWorkspaceRevisionV2(
        revision({ ...known, scriptSnapshot: changed.scriptSnapshot }),
      ),
    ).rejects.toThrow(/scriptSnapshot must match bytes/u);
    expect(
      (await canonicalSavedWorkspaceRevisionV2(revision(changed))).sources[0]!.contentHash,
    ).toBe(changed.contentHash);
  });

  test("an issued record whose path now knows another record of its bytes counts its bytes once", async () => {
    // 9 MiB each: counted twice, one source would pass the 16 MiB aggregate limit.
    const big = (digit: string) => `export const s = "${digit.repeat(9 * 1024 * 1024)}";\n`;
    const a = await source("src/Big.ts", big("a"));
    const c = await source("src/Big.ts", big("c"));
    const revision = (row: typeof a) => ({
      revision: 2,
      ref: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId([row], []),
      },
      watchCursors: [],
      sources: [row],
      assets: [],
    });
    const first = await canonicalSavedWorkspaceRevisionV2(revision(a));
    await canonicalSavedWorkspaceRevisionV2(revision(c));
    const third = await canonicalSavedWorkspaceRevisionV2(revision(a));
    // Not `not.toBe`: on distinct objects it deep-compares both 9 MiB byte copies (about 60 s).
    expect(third.sources[0] === first.sources[0]).toBe(false);

    const again = await canonicalSavedWorkspaceRevisionV2(first);
    expect(again.sources[0]).toBe(third.sources[0]);
  });

  test("preserves executed copy and hash operations when source validation refuses", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const operations: SavedWorkspaceRevisionOperationV2[] = [];
    await expect(
      canonicalSavedWorkspaceRevisionV2(
        {
          revision: 2,
          ref: {
            attachmentId: "attachment-a",
            bindingIncarnation: 2,
            generation: 7,
            contentId: workspaceContentId([sourceRow], []),
          },
          watchCursors: [],
          sources: [{ ...sourceRow, contentHash: B3("0") }],
          assets: [],
        },
        (operation) => operations.push(operation),
      ),
    ).rejects.toThrow(/contentHash does not match bytes/u);
    expect(operations.map(({ kind }) => kind)).toEqual([
      "capture-source-enumerated",
      "capture-source-copied",
      "capture-source-hashed",
    ]);
  });

  test("observes acknowledgement reference canonicalization and its exact root encoding", async () => {
    const sources = await Promise.all([
      source("src/z.ts", "export const z = 1;"),
      source("src/a.ts", "export const a = 2;"),
    ]);
    const assets = [
      savedProjectAssetV1("public/z.png", PNG),
      savedProjectAssetV1("public/a.jpg", JPEG),
    ];
    const operations: SavedWorkspaceRevisionOperationV2[] = [];
    const value = {
      revision: 2,
      attachmentId: "attachment-a",
      workspace: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId(sources, assets),
      },
      head: {
        sessionId: "session-a",
        walEpoch: "wal-a",
        seq: 3,
        projectId: `npr2_b3:${"1".repeat(32)}`,
      },
      sources: sources.map(({ canonicalPath, contentHash }) => ({
        canonicalPath,
        contentHash,
        blobRef: `source:${canonicalPath}`,
      })),
      assets: assets.map(({ path, contentId, byteLength, mimeType }) => ({
        path,
        contentId,
        byteLength,
        mimeType,
        blobRef: `asset:${path}`,
      })),
      observationProof: { adapter: "watchman", cursor: "c:7" },
    };
    const canonical = canonicalProjectContentAcknowledgement(value, (operation) =>
      operations.push(operation),
    );
    expect(canonical.workspace.contentId).toBe(value.workspace.contentId);
    expect(operations.map(({ kind }) => kind)).toEqual([
      "capture-source-enumerated",
      "capture-source-canonicalized",
      "capture-source-enumerated",
      "capture-source-canonicalized",
      "capture-source-sort-compared",
      "capture-asset-enumerated",
      "capture-asset-canonicalized",
      "capture-asset-enumerated",
      "capture-asset-canonicalized",
      "capture-asset-sort-compared",
      "capture-root-source-read",
      "capture-root-source-read",
      "capture-root-asset-read",
      "capture-root-asset-read",
      "capture-root-hashed",
    ]);
    operations.length = 0;
    expect(() =>
      canonicalProjectContentAcknowledgement(
        {
          ...value,
          workspace: { ...value.workspace, contentId: B3("0") },
        },
        (operation) => operations.push(operation),
      ),
    ).toThrow(/workspace content identity/u);
    expect(operations.at(-1)?.kind).toBe("capture-root-hashed");

    // A canonical acknowledgement is returned as is; an observed call still reports every operation.
    expect(canonicalProjectContentAcknowledgement(canonical)).toBe(canonical);
    operations.length = 0;
    canonicalProjectContentAcknowledgement(canonical, (operation) => operations.push(operation));
    expect(operations.at(-1)?.kind).toBe("capture-root-hashed");
    // A copy is a new value: it is checked in full.
    expect(() => canonicalProjectContentAcknowledgement({ ...canonical, revision: 3 })).toThrow(
      /revision must be 2/u,
    );
  });

  test("admits selected TS/TSX/non-module CSS and refuses .d.ts on construction", async () => {
    for (const path of ["src/app.ts", "src/App.tsx", "src/styles.css"] as const) {
      const sourceRow = await source(path, "export default 1;");
      const revision = await canonicalSavedWorkspaceRevisionV2({
        revision: 2,
        ref: {
          attachmentId: "attachment-a",
          bindingIncarnation: 2,
          generation: 7,
          contentId: workspaceContentId([sourceRow], []),
        },
        watchCursors: [{ adapter: "watchman", cursor: "c:7" }],
        sources: [sourceRow],
        assets: [],
      });
      expect(revision.sources[0]!.canonicalPath).toBe(path);
    }

    const dts = await source("src/types.d.ts", "export interface Row {}\n");
    expect(() =>
      savedWorkspaceContentIdV2(
        [
          {
            canonicalPath: dts.canonicalPath,
            contentHash: dts.contentHash,
          },
        ],
        [],
      ),
    ).toThrow(/unsupported saved source path "src\/types\.d\.ts"/u);
    await expect(
      canonicalSavedWorkspaceRevisionV2({
        revision: 2,
        ref: {
          attachmentId: "attachment-a",
          bindingIncarnation: 2,
          generation: 7,
          contentId: B3("a"),
        },
        watchCursors: [{ adapter: "watchman", cursor: "c:7" }],
        sources: [dts],
        assets: [],
      }),
    ).rejects.toThrow(/unsupported saved source path "src\/types\.d\.ts"/u);
  });

  test("closes and freezes the atomic project-content acknowledgement", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const asset = savedProjectAssetV1("public/logo.png", PNG);
    const workspace = {
      attachmentId: "attachment-a",
      bindingIncarnation: 2,
      generation: 7,
      contentId: workspaceContentId([sourceRow], [asset]),
    };
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "attachment-a",
      workspace,
      head: {
        sessionId: "session-a",
        walEpoch: "wal-a",
        seq: 3,
        projectId: `npr2_b3:${"1".repeat(32)}`,
      },
      sources: [
        {
          canonicalPath: sourceRow.canonicalPath,
          contentHash: sourceRow.contentHash,
          blobRef: "source-v1:a",
        },
      ],
      assets: [
        {
          path: asset.path,
          contentId: asset.contentId,
          byteLength: asset.byteLength,
          mimeType: asset.mimeType,
          blobRef: "asset-v1:a",
        },
      ],
      observationProof: { adapter: "watchman", cursor: "c:7" },
    });

    expect(acknowledgement.workspace.contentId).toBe(workspace.contentId);
    expect(Object.isFrozen(acknowledgement)).toBe(true);
    expect(Object.isFrozen(acknowledgement.sources)).toBe(true);
    const encoded = encodeProjectContentAcknowledgement(acknowledgement);
    expect(hashCanonicalId("b3:", encoded)).toBe("b3:f42c38e1d3d5c29996ece45c06e8d357");
    expect(decodeProjectContentAcknowledgement(encoded)).toEqual(acknowledgement);
    expect(() => decodeProjectContentAcknowledgement(Uint8Array.from([...encoded, 0]))).toThrow(
      /trailing bytes/u,
    );
    expectTypeOf<ProjectContentAcknowledgementStore["advance"]>().returns.toEqualTypeOf<
      Promise<
        | { readonly kind: "advanced" }
        | { readonly kind: "stale-expected" }
        | {
            readonly kind: "unreadable-content";
            readonly population: "source" | "asset";
            readonly path: string;
            readonly blobRef: string;
          }
        | { readonly kind: "non-monotonic" }
      >
    >();
  });

  test("refuses partial or internally inconsistent project-content acknowledgement", async () => {
    const sourceRow = await source("src/App.tsx", "export default 1;");
    const asset = savedProjectAssetV1("public/logo.png", PNG);
    const base = {
      revision: 2,
      attachmentId: "attachment-a",
      workspace: {
        attachmentId: "attachment-a",
        bindingIncarnation: 2,
        generation: 7,
        contentId: workspaceContentId([sourceRow], [asset]),
      },
      head: {
        sessionId: "session-a",
        walEpoch: "wal-a",
        seq: 3,
        projectId: `npr2_b3:${"1".repeat(32)}`,
      },
      sources: [
        {
          canonicalPath: sourceRow.canonicalPath,
          contentHash: sourceRow.contentHash,
          blobRef: "source-v1:a",
        },
      ],
      assets: [
        {
          path: asset.path,
          contentId: asset.contentId,
          byteLength: asset.byteLength,
          mimeType: asset.mimeType,
          blobRef: "asset-v1:a",
        },
      ],
      observationProof: { adapter: "watchman", cursor: "c:7" },
    };
    expect(() =>
      canonicalProjectContentAcknowledgement({
        ...base,
        attachmentId: "attachment-b",
      }),
    ).toThrow(/attachment/u);
    expect(() =>
      canonicalProjectContentAcknowledgement({
        ...base,
        assets: [],
      }),
    ).toThrow(/workspace content identity/u);
    expect(() =>
      canonicalProjectContentAcknowledgement({
        ...base,
        policy: "not-a-content-field",
      }),
    ).toThrow(/unexpected field/u);
  });
});

describe("authenticated saved-workspace content indexes", () => {
  const ignoreWork = () => {};
  const entry = (path: string, contentId = "content:one"): ContentIndexEntry => ({
    path,
    contentId,
    kind: "module",
    byteLength: 1,
    readBytes: () => {
      throw new Error(`unexpected payload read: ${path}`);
    },
  });
  const build = (entries: readonly ContentIndexEntry[]): ContentIndex => {
    let root: ContentIndex;
    for (const value of entries) root = updateContentIndex(root, value.path, value, ignoreWork);
    return root;
  };
  const capture = async (
    sources: readonly Awaited<ReturnType<typeof source>>[],
    assets: readonly ReturnType<typeof savedProjectAssetV1>[] = [],
  ) => {
    const revision = await canonicalSavedWorkspaceRevisionV2({
      revision: 2,
      ref: {
        attachmentId: "index-test",
        bindingIncarnation: 1,
        generation: 1,
        contentId: workspaceContentId(sources, assets),
      },
      watchCursors: [],
      sources,
      assets,
    });
    const indexes = retainedSavedWorkspaceContentIndexesV2(revision);
    if (indexes === undefined) throw new Error("canonical capture did not issue content indexes");
    return { revision, indexes };
  };

  test("capture indexes have order-independent source and asset roots", async () => {
    const sources = await Promise.all([
      source("src/z.ts", "export const z = 1;"),
      source("src/styles.css", "body { color: red; }"),
      source("src/a.ts", "export const a = 2;"),
    ]);
    const assets = [
      savedProjectAssetV1("public/z.png", PNG),
      savedProjectAssetV1("public/a.jpg", JPEG),
    ];
    const forward = await capture(sources, assets);
    // A cold capture: the reverse order builds its own index.
    resetSavedSourceCacheForTests();
    const reverse = await capture([...sources].reverse(), [...assets].reverse());
    expect(forward.indexes.source).not.toBe(reverse.indexes.source);
    expect(forward.indexes.source?.id).toBe(reverse.indexes.source?.id);
    expect(forward.indexes.assets?.id).toBe(reverse.indexes.assets?.id);
    expect(lookupContentIndex(forward.indexes.source, "src/styles.css", ignoreWork)?.kind).toBe(
      "stylesheet",
    );
    expect(lookupContentIndex(forward.indexes.assets, "public/a.jpg", ignoreWork)?.kind).toBe(
      "asset",
    );
  });

  test("a source index started from the last capture equals a cold build", async () => {
    const kept = await source("src/kept.ts", "export const kept = 1;");
    const changedBefore = await source("src/change.ts", "export const changed = 1;");
    const changedAfter = await source("src/change.ts", "export const changed = 2;");
    const removed = await source("src/remove.ts", "export const removed = 1;");
    const added = await source("src/add.ts", "export const added = 1;");
    await capture([kept, changedBefore, removed], []);
    const warm = await capture([changedAfter, kept, added], []);
    resetSavedSourceCacheForTests();
    const cold = await capture([added, kept, changedAfter], []);
    expect(warm.indexes.source?.id).toBe(cold.indexes.source?.id);
    expect(lookupContentIndex(warm.indexes.source, "src/remove.ts", ignoreWork)).toBeUndefined();
    for (const path of ["src/kept.ts", "src/change.ts", "src/add.ts"]) {
      expect(lookupContentIndex(warm.indexes.source, path, ignoreWork)?.contentId).toBe(
        lookupContentIndex(cold.indexes.source, path, ignoreWork)?.contentId,
      );
    }
  });

  test("diff reports exactly added, removed and updated paths across source and assets", async () => {
    const stable = await source("src/stable.ts", "export const stable = 1;");
    const before = await capture(
      [
        stable,
        await source("src/remove.ts", "export const removed = 1;"),
        await source("src/change.ts", "export const changed = 1;"),
      ],
      [
        savedProjectAssetV1("public/remove.png", PNG),
        savedProjectAssetV1("public/change.jpg", JPEG),
      ],
    );
    const changedBytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xe1);
    const after = await capture(
      [
        await source("src/change.ts", "export const changed = 2;"),
        stable,
        await source("src/add.ts", "export const added = 1;"),
      ],
      [
        savedProjectAssetV1("public/add.png", PNG),
        savedProjectAssetV1("public/change.jpg", changedBytes),
      ],
    );
    const changed: string[] = [];
    visitContentIndexChanges(
      before.indexes.source,
      after.indexes.source,
      (path) => changed.push(path),
      ignoreWork,
    );
    visitContentIndexChanges(
      before.indexes.assets,
      after.indexes.assets,
      (path) => changed.push(path),
      ignoreWork,
    );
    expect(changed.sort()).toEqual([
      "public/add.png",
      "public/change.jpg",
      "public/remove.png",
      "src/add.ts",
      "src/change.ts",
      "src/remove.ts",
    ]);
    expect(lookupContentIndex(after.indexes.source, "src/remove.ts", ignoreWork)).toBeUndefined();
    expect(
      lookupContentIndex(after.indexes.assets, "public/remove.png", ignoreWork),
    ).toBeUndefined();
    expect(
      lookupContentIndex(after.indexes.assets, "public/change.jpg", ignoreWork)?.contentId,
    ).toBe(projectAssetContentIdV1(changedBytes));
    expect(
      lookupContentIndex(before.indexes.source, "src/change.ts", ignoreWork)?.contentId,
    ).not.toBe(lookupContentIndex(after.indexes.source, "src/change.ts", ignoreWork)?.contentId);
  });

  test("equal independently built roots stop before accessing entries or bytes", () => {
    let blocked = false;
    let entryReads = 0;
    const make = (path: string): ContentIndexEntry => ({
      get path() {
        entryReads += 1;
        if (blocked) throw new Error("equal-root diff read a roster entry");
        return path;
      },
      kind: "module",
      contentId: "same-content",
      byteLength: 1,
      readBytes: () => {
        throw new Error("equal-root diff read bytes");
      },
    });
    const left = build([make("src/a.ts"), make("src/b.ts")]);
    const right = build([make("src/b.ts"), make("src/a.ts")]);
    expect(left).not.toBe(right);
    const priorReads = entryReads;
    blocked = true;
    const work = { ...emptyContentIndexWork() };
    const changed = vi.fn();
    visitContentIndexChanges(left, right, changed, (operation) => {
      work[operation] += 1;
    });
    expect(changed).not.toHaveBeenCalled();
    expect(entryReads).toBe(priorReads);
    expect(work).toEqual({
      ...emptyContentIndexWork(),
      contentIndexNodesRead: 2,
      contentIndexComparisons: 1,
    });
  });

  test("one change visits bounded radix paths in a large population", () => {
    const size = 2048;
    const selectedPath = "src/unit-1024.ts";
    let observeEntries = false;
    const visitedPaths: string[] = [];
    const rows = Array.from({ length: size }, (_, i) => {
      const path = `src/unit-${i}.ts`;
      return {
        ...entry(path),
        get path() {
          if (observeEntries) {
            visitedPaths.push(path);
            if (path !== selectedPath) throw new Error(`unrelated index entry read: ${path}`);
          }
          return path;
        },
      };
    });
    const before = build(rows);
    const selected = rows[1024]!;
    observeEntries = true;
    const updateWork = { ...emptyContentIndexWork() };
    const after = updateContentIndex(
      before,
      selected.path,
      entry(selected.path, "content:two"),
      (operation) => {
        updateWork[operation] += 1;
      },
    );
    const changed: string[] = [];
    const diffWork = { ...emptyContentIndexWork() };
    visitContentIndexChanges(
      before,
      after,
      (path) => changed.push(path),
      (operation) => {
        diffWork[operation] += 1;
      },
    );
    expect(changed).toEqual([selected.path]);
    expect(updateWork.contentIndexPathHashes).toBe(1);
    expect(updateWork.contentIndexNodesRead).toBeLessThanOrEqual(33);
    expect(updateWork.contentIndexNodesWritten).toBeLessThanOrEqual(33);
    expect(diffWork.contentIndexNodesRead).toBeLessThan(32 * (Math.ceil(Math.log2(size)) + 1));
    expect(diffWork.contentIndexNodesRead).toBeLessThan(size / 4);
    expect(diffWork.contentIndexUnitsRead).toBe(2);
    expect(diffWork.contentIndexPathHashes).toBe(0);
    expect(lookupContentIndex(before, selected.path, ignoreWork)?.contentId).toBe("content:one");
    expect(lookupContentIndex(after, selected.path, ignoreWork)?.contentId).toBe("content:two");
    expect(new Set(visitedPaths)).toEqual(new Set([selectedPath]));
  });

  test("capture indexes own immutable bytes and bind canonical source blob identities", async () => {
    const sourceRow = await source("src/owned.ts", "export const owned = 1;");
    const expectedSourceBytes = Uint8Array.from(sourceRow.bytes);
    const asset = { ...savedProjectAssetV1("public/owned.png", PNG) };
    const { indexes } = await capture([sourceRow], [asset]);
    const sourceEntry = lookupContentIndex(indexes.source, sourceRow.canonicalPath, ignoreWork)!;
    const assetEntry = lookupContentIndex(indexes.assets, asset.path, ignoreWork)!;
    const originalSourceId = sourceEntry.contentId;
    expect(originalSourceId).toBe(await projectSourceContentId(expectedSourceBytes));
    expect(originalSourceId).not.toBe(sourceRow.contentHash);
    sourceRow.bytes.fill(0);
    asset.bytes.fill(0);
    sourceEntry.readBytes().fill(0);
    assetEntry.readBytes().fill(0);
    expect(sourceEntry.readBytes()).toEqual(expectedSourceBytes);
    expect(assetEntry.readBytes()).toEqual(PNG);
    expect(sourceEntry.contentId).toBe(originalSourceId);
    expect(Object.isFrozen(sourceEntry)).toBe(true);
    expect(Object.isFrozen(assetEntry)).toBe(true);
  });

  test("only validated capture objects carry authenticated index provenance", async () => {
    const sourceRow = await source("src/provenance.ts", "export const proof = 1;");
    const { revision, indexes } = await capture([sourceRow]);
    expect(retainedSavedWorkspaceContentIndexesV2(revision)).toBe(indexes);
    expect(retainedSavedWorkspaceContentIndexesV2({ ...revision })).toBeUndefined();
    expect(retainedSavedWorkspaceContentIndexesV2(Object.create(revision))).toBeUndefined();
    const forged = { ...revision, sources: [{ ...sourceRow, contentHash: B3("0") }] };
    await expect(canonicalSavedWorkspaceRevisionV2(forged)).rejects.toThrow(
      /contentHash does not match bytes/,
    );
    expect(retainedSavedWorkspaceContentIndexesV2(forged)).toBeUndefined();
  });

  test("shared path prefixes and leaf-to-branch transitions retain every surviving entry", () => {
    const paths = [
      "src/deep/shared/a.ts",
      "src/deep/shared/aa.ts",
      "src/deep/shared/a/b.ts",
      "src/deep/shared/\uE000.ts",
      "src/deep/shared/\u{10000}.ts",
    ];
    const rows = paths.map((path) => entry(path));
    let root = build(rows);
    const canonicalRoot = build([...rows].reverse());
    expect(root?.id).toBe(canonicalRoot?.id);
    for (const path of paths) expect(lookupContentIndex(root, path, ignoreWork)?.path).toBe(path);
    expect(lookupContentIndex(root, "src/deep/shared/aaa.ts", ignoreWork)).toBeUndefined();
    const missing = updateContentIndex(root, "src/deep/shared/absent.ts", undefined, ignoreWork);
    expect(missing).toBe(root);
    for (const path of paths.slice(1)) root = updateContentIndex(root, path, undefined, ignoreWork);
    expect(root?.kind).toBe("leaf");
    expect(lookupContentIndex(root, paths[0]!, ignoreWork)?.path).toBe(paths[0]);
    root = updateContentIndex(root, paths[0]!, undefined, ignoreWork);
    expect(root).toBeUndefined();
    const changed: string[] = [];
    visitContentIndexChanges(canonicalRoot, root, (path) => changed.push(path), ignoreWork);
    expect(changed.sort()).toEqual([...paths].sort());
  });
});

describe("the public asset roster", () => {
  const ascii = (value: string) => Array.from(value, (char) => char.charCodeAt(0));
  const le32 = (value: number) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, 0];
  const be32 = (value: number) => [0, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  const text = (value: string) => new TextEncoder().encode(value);
  const font = (signature: string) =>
    Uint8Array.from([...ascii(signature), 0, 1, 0, 0, ...be32(44), ...Array<number>(32).fill(0)]);
  const ftyp = (major: string, compatible: string) =>
    Uint8Array.from([
      ...be32(24),
      ...ascii("ftyp"),
      ...ascii(major),
      0,
      0,
      0,
      0,
      ...ascii(compatible),
    ]);

  /** Suffix, the media type it holds, whether that is a text type, and a minimal valid file. */
  const CASES: readonly (readonly [string, string, boolean, Uint8Array])[] = [
    [".png", "image/png", false, PNG],
    [".jpg", "image/jpeg", false, JPEG],
    [".jpeg", "image/jpeg", false, JPEG],
    [".gif", "image/gif", false, Uint8Array.from([...ascii("GIF89a"), 1, 0, 1, 0, 0, 0, 0])],
    [
      ".webp",
      "image/webp",
      false,
      Uint8Array.from([...ascii("RIFF"), ...le32(4), ...ascii("WEBP")]),
    ],
    [".avif", "image/avif", false, ftyp("avif", "avifmif1")],
    [".ico", "image/vnd.microsoft.icon", false, Uint8Array.of(0, 0, 1, 0, 1, 0, 1, 1)],
    [".svg", "image/svg+xml", true, text('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    [".woff", "font/woff", false, font("wOFF")],
    [".woff2", "font/woff2", false, font("wOF2")],
    [".ogg", "audio/ogg", false, Uint8Array.from([...ascii("OggS"), 0, 2, 0, 0])],
    [".opus", "audio/ogg", false, Uint8Array.from([...ascii("OggS"), 0, 2, ...ascii("OpusHead")])],
    [".mp3", "audio/mpeg", false, Uint8Array.from([...ascii("ID3"), 4, 0, 0, 0, 0, 0, 0])],
    [".mp3", "audio/mpeg", false, Uint8Array.of(0xff, 0xfb, 0x90, 0x00)],
    [".wav", "audio/wav", false, Uint8Array.from([...ascii("RIFF"), ...le32(4), ...ascii("WAVE")])],
    [".m4a", "audio/mp4", false, ftyp("M4A ", "M4A isom")],
    [".aac", "audio/aac", false, Uint8Array.of(0xff, 0xf1, 0x50, 0x80, 0x01, 0x7f, 0xfc)],
    [".flac", "audio/flac", false, Uint8Array.from([...ascii("fLaC"), 0, 0, 0, 0x22])],
    [
      ".weba",
      "audio/webm",
      false,
      Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, ...ascii("webm")]),
    ],
    [".json", "application/json", true, text('{"a":1}')],
    [".txt", "text/plain", true, text("hello\n")],
    [".csv", "text/csv", true, text("a,b\n1,2\n")],
    [".xml", "application/xml", true, text('<?xml version="1.0"?><a/>')],
    [".obj", "model/obj", true, text("v 0 0 0\n")],
    [".mtl", "model/mtl", true, text("newmtl kart\n")],
    [".gltf", "model/gltf+json", true, text('{"asset":{"version":"2.0"}}')],
    [
      ".glb",
      "model/gltf-binary",
      false,
      Uint8Array.from([...ascii("glTF"), ...le32(2), ...le32(12)]),
    ],
  ];

  test("every roster type has a case", () => {
    expect(new Set(CASES.map(([, mime]) => mime))).toEqual(new Set(PROJECT_ASSET_MIME_ROSTER_V2));
  });

  test.each(CASES)("%s holds only %s", (suffix, mime, isText, bytes) => {
    const path = `public/sample${suffix}`;
    const refusal = `${path}: bytes do not hold ${mime}`;
    expect(isSelectedSavedProjectAssetPathV2(path)).toBe(true);
    expect(savedProjectAssetV1(path, bytes).mimeType).toBe(mime);
    // Every other case's bytes: a binary type refuses them; a text type admits other text.
    for (const [, otherMime, otherIsText, otherBytes] of CASES) {
      if (otherMime === mime || (isText && otherIsText)) {
        expect(savedProjectAssetV1(path, otherBytes).mimeType).toBe(mime);
      } else {
        expect(() => savedProjectAssetV1(path, otherBytes)).toThrow(refusal);
      }
    }
    expect(() => savedProjectAssetV1(path, text("a\0b"))).toThrow(refusal);
  });

  test("src/ holds only the types a stylesheet url() reaches", () => {
    expect(savedProjectAssetV1("src/logo.png", PNG).mimeType).toBe("image/png");
    for (const [suffix, mime, , bytes] of CASES) {
      const path = `src/sample${suffix}`;
      const styleReachable = ["image/png", "image/jpeg", "font/woff", "font/woff2"].includes(mime);
      expect(isSelectedSavedProjectAssetPathV2(path)).toBe(styleReachable);
      if (!styleReachable)
        expect(() => savedProjectAssetV1(path, bytes)).toThrow(
          `${path} holds ${mime}, which only public/ admits`,
        );
    }
  });

  test("a suffix names its type in any letter case", () => {
    // Capture selects `public/IMG_1.JPG`, so the gate's file name rule refuses it with a rename
    // instead of the file being skipped, neither served nor refused.
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
    expect(isSelectedSavedProjectAssetPathV2("public/IMG_1.JPG")).toBe(true);
    expect(savedProjectAssetV1("public/IMG_1.JPG", jpeg).mimeType).toBe("image/jpeg");
    expect(isSelectedSavedProjectAssetPathV2("src/Logo.Png")).toBe(true);
    expect(isSelectedSavedProjectAssetPathV2("src/Clip.OGG")).toBe(false);
  });

  test("an .aac behind an ID3 tag and an .m4a with a generic MP4 brand are admitted", () => {
    const adts = [0xff, 0xf1, 0x50, 0x80, 0x01, 0x7f, 0xfc];
    const tagged = Uint8Array.from([...ascii("ID3"), 4, 0, 0, 0, 0, 0, 2, 0x61, 0x62, ...adts]);
    expect(savedProjectAssetV1("public/a.aac", tagged).mimeType).toBe("audio/aac");
    // The same tag before an MPEG frame stays mp3.
    const mp3 = Uint8Array.from([
      ...ascii("ID3"),
      4,
      0,
      0,
      0,
      0,
      0,
      2,
      0x61,
      0x62,
      0xff,
      0xfb,
      0x90,
    ]);
    expect(savedProjectAssetV1("public/a.mp3", mp3).mimeType).toBe("audio/mpeg");
    expect(() => savedProjectAssetV1("public/a.aac", mp3)).toThrow(
      "public/a.aac: bytes do not hold audio/aac",
    );
    const generic = ftyp("mp42", "isommp42");
    expect(savedProjectAssetV1("public/a.m4a", generic).mimeType).toBe("audio/mp4");
    expect(() => savedProjectAssetV1("public/a.avif", generic)).toThrow(
      "public/a.avif: bytes do not hold image/avif",
    );
  });

  test("a text type refuses bytes that are not UTF-8, and video is no asset", () => {
    expect(() => savedProjectAssetV1("public/notes.txt", Uint8Array.of(0x61, 0xc3))).toThrow(
      "public/notes.txt: bytes do not hold text/plain",
    );
    for (const path of ["public/clip.webm", "public/clip.mp4", "public/image.bmp"]) {
      expect(isSelectedSavedProjectAssetPathV2(path)).toBe(false);
      expect(() => savedProjectAssetV1(path, PNG)).toThrow(/unsupported project asset path/u);
    }
  });

  test("one asset is at most the per-file limit, in capture and the complete-set codec", () => {
    const { fileBytes } = PROJECT_ASSET_LIMITS_V2;
    const atLimit = new Uint8Array(fileBytes).fill(0x61);
    expect(savedProjectAssetV1("public/big.txt", atLimit).byteLength).toBe(fileBytes);
    const over = new Uint8Array(fileBytes + 1).fill(0x61);
    const refusal = `public/big.txt: ${fileBytes + 1} bytes exceed the ${fileBytes}-byte limit for one asset`;
    expect(() => savedProjectAssetV1("public/big.txt", over)).toThrow(refusal);
    expect(() =>
      canonicalCompleteProjectAssetsV1({
        revision: 1,
        assets: [{ path: "public/big.txt", bytes: over }],
      }),
    ).toThrow(refusal);
  });
});
