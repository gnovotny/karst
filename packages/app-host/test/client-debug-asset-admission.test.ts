import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitPreviewArtifact,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  serializeServedArtifactLayout,
  type VersionArtifact,
} from "../src/publication.js";

const descriptor = Object.freeze({
  kind: "source-map" as const,
  url: `/m/debug/p-./b3-${"2".repeat(32)}.map`,
  hash: `b3:${"2".repeat(32)}` as const,
});

function artifact(): VersionArtifact {
  const bytes = Buffer.from("export const island = true;\n");
  return {
    v: `b3:${"1".repeat(32)}`,
    tenantId: "debug-admission",
    emitterAbi: "test-emitter-v1",
    routes: [],
    residue: [],
    nfProto: new Uint8Array([1, 2, 3]),
    assets: [
      {
        path: `m/b3-${"3".repeat(32)}.js`,
        contentType: "text/javascript",
        contentId: hashCanonicalId("b3:", bytes),
        bytesBase64: bytes.toString("base64"),
        clientDebugArtifacts: [descriptor],
      },
    ],
  };
}

describe("admitted client island debug descriptors", () => {
  it("retains exact metadata in the accepted codec without adding executable serving files", () => {
    const value = artifact();
    expect(admitPreviewArtifact(value)).toEqual([]);
    const restored = decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(value));
    expect(restored.assets![0]!.clientDebugArtifacts).toEqual([descriptor]);
    expect(Object.keys(restored.assets![0]!.clientDebugArtifacts![0]!).sort()).toEqual([
      "hash",
      "kind",
      "url",
    ]);
    const without = {
      ...value,
      assets: value.assets!.map(({ clientDebugArtifacts: _debug, ...entry }) => entry),
    };
    expect(serializeServedArtifactLayout(restored)).toEqual(serializeServedArtifactLayout(without));
    expect(
      serializeServedArtifactLayout(restored).some((entry) => entry.key.includes("debug/")),
    ).toBe(false);
  });

  it.each([
    { name: "wrong content hash", descriptors: [{ ...descriptor, hash: "b3:wrong" }] },
    { name: "unknown kind", descriptors: [{ ...descriptor, kind: "server-map" }] },
    {
      name: "external route",
      descriptors: [{ ...descriptor, url: "https://example.test/source.map" }],
    },
    { name: "inline source bytes", descriptors: [{ ...descriptor, bytes: [1, 2, 3] }] },
    { name: "duplicate route", descriptors: [descriptor, descriptor] },
  ])("refuses $name in admitted metadata and accepted history bytes", ({ descriptors }) => {
    const value = artifact();
    const invalid = {
      ...value,
      assets: [
        { ...value.assets![0]!, clientDebugArtifacts: JSON.parse(JSON.stringify(descriptors)) },
      ],
    };
    expect(
      admitPreviewArtifact(invalid).some(
        (failure) => failure.code === "KST_PREVIEW_ARTIFACT_INVALID",
      ),
    ).toBe(true);
    expect(() => encodeAcceptedServerArtifact(invalid)).toThrow(/failed admission/);
  });

  it("allows debug descriptors only on immutable client JavaScript assets", () => {
    const value = artifact();
    for (const asset of [
      { ...value.assets![0]!, path: "assets/app.js" },
      { ...value.assets![0]!, contentType: "application/json" as const },
    ]) {
      expect(
        admitPreviewArtifact({ ...value, assets: [asset] }).some(
          (failure) => failure.code === "KST_PREVIEW_ARTIFACT_INVALID",
        ),
      ).toBe(true);
    }
  });
});

describe("admitted style asset routes", () => {
  function styleArtifact(path: string): VersionArtifact {
    const bytes = Buffer.from(".a{color:red}\n");
    return {
      v: `b3:${"1".repeat(32)}`,
      tenantId: "style-admission",
      emitterAbi: "test-emitter-v1",
      routes: [],
      residue: [],
      nfProto: new Uint8Array([1, 2, 3]),
      assets: [
        {
          path,
          contentType: "text/css",
          contentId: hashCanonicalId("b3:", bytes),
          bytesBase64: bytes.toString("base64"),
        },
      ],
    };
  }

  it.each([
    `__karst/stylesheet/${"b".repeat(32)}`,
    `__karst/style/sci2_b3:${"a".repeat(32)}/${"b".repeat(32)}`,
  ])("admits the digest-routed style path %s", (path) => {
    expect(admitPreviewArtifact(styleArtifact(path))).toEqual([]);
  });

  it.each([
    `__karst/stylesheet/${"b".repeat(31)}`,
    `__karst/stylesheet/x/${"b".repeat(32)}`,
    `__karst/stylesheet/${"B".repeat(32)}`,
  ])("refuses the malformed style path %s", (path) => {
    expect(admitPreviewArtifact(styleArtifact(path))).toContainEqual(
      expect.objectContaining({
        code: "KST_PREVIEW_ARTIFACT_INVALID",
        repair: expect.objectContaining({ params: { reason: "path-grammar", path } }),
      }),
    );
  });
});
