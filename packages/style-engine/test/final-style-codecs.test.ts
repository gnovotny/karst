import { describe, expect, test, vi } from "vitest";
import * as hashing from "@karst/crypto";
import { hashCanonicalId } from "@karst/crypto";

import {
  decodeFinalStyleArtifactV1,
  decodeFinalStyleSafetyCertificateV1,
  encodeFinalStyleArtifactV1,
  encodeFinalStyleSafetyCertificateV1,
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleSafetyCertificateV1,
  styleCandidateAccumulatorV1,
} from "../src/final-style-codecs.js";

const epochId = hashCanonicalId("sae1_b3:", new Uint8Array([1])) as Parameters<
  typeof styleCandidateAccumulatorV1
>[0]["epochId"];
const accumulator = (candidates: readonly string[]) =>
  styleCandidateAccumulatorV1({ revision: 1, epochId, candidates });

describe("final style codec text", () => {
  // Text is canonical when it round-trips through UTF-8: only a lone surrogate does not.
  test("refuses a lone surrogate and admits pairs, a BOM and NUL", () => {
    for (const lone of ["\ud800", "x\udc00", "a\ud83d", "\udfff😀"]) {
      expect(() => accumulator([lone])).toThrow("canonical UTF-8 text");
    }
    expect(
      accumulator(
        ["﻿grid", "\u0000", "😀"].sort((left, right) =>
          Buffer.compare(Buffer.from(left), Buffer.from(right)),
        ),
      ).candidates,
    ).toHaveLength(3);
  });

  // Candidates are ordered by UTF-8 bytes, which differs from UTF-16 order above U+FFFF.
  test("orders candidates by UTF-8 bytes", () => {
    expect(() => accumulator(["😀", "￿"])).toThrow("sorted and unique");
    expect(accumulator(["￿", "😀"]).candidates).toEqual(["￿", "😀"]);
  });
});

describe("final style artifact codec", () => {
  const encodedArtifact = () => {
    const css = finalStyleCssV1({ revision: 1, bytes: new TextEncoder().encode(".a{color:red}") });
    const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
    return encodeFinalStyleArtifactV1(
      finalStyleArtifactV1({
        revision: 1,
        cssContentId: css.cssContentId,
        emittedAssetManifestId: emittedAssets.manifestId,
        urlRewritePolicyId: hashCanonicalId("b3:", new Uint8Array([2])) as `b3:${string}`,
        css,
        emittedAssets,
      }),
    );
  };

  // Decoding derives each id once from its bytes: the CSS, the asset manifest and the artifact.
  test("hashes each payload of a decoded artifact once and refuses a changed byte", () => {
    const bytes = encodedArtifact();
    const hashes = vi.spyOn(hashing, "hashCanonicalId");
    try {
      decodeFinalStyleArtifactV1(bytes);
      expect(hashes).toHaveBeenCalledTimes(3);
    } finally {
      hashes.mockRestore();
    }
    const at = Buffer.from(bytes).indexOf("red");
    const changed = Uint8Array.from(bytes);
    changed[at] = "R".charCodeAt(0);
    expect(() => decodeFinalStyleArtifactV1(changed)).toThrow(/mismatch/);
  });
});

describe("final style safety certificate codec", () => {
  type CertificateInput = Parameters<typeof finalStyleSafetyCertificateV1>[0];
  const certificate = (warnings?: CertificateInput["warnings"]) =>
    finalStyleSafetyCertificateV1({
      revision: 1,
      compileInputId: hashCanonicalId(
        "sci2_b3:",
        new Uint8Array([3]),
      ) as CertificateInput["compileInputId"],
      artifactId: hashCanonicalId("b3:", new Uint8Array([4])) as `b3:${string}`,
      safetyPolicyId: hashCanonicalId("b3:", new Uint8Array([5])) as `b3:${string}`,
      inputTrustClasses: ["open-workspace"],
      ...(warnings === undefined ? {} : { warnings }),
    });

  // A restart reports the compiler's warnings from the stored certificate without a compiler.
  test("stores the compiler warnings, binds them into its id and round-trips them", () => {
    const warning = {
      code: "KST_CATALOG_THEME_MISSING",
      fault: "user" as const,
      message: "Catalog classes need the catalog theme",
      repair: { id: "import-catalog-theme", params: { missing: ["--card"], missingCount: 1 } },
    };
    const plain = certificate();
    expect(plain.warnings).toBeUndefined();
    expect(certificate([]).certificateId).toBe(plain.certificateId);
    const warned = certificate([warning]);
    expect(warned.certificateId).not.toBe(plain.certificateId);
    const decoded = decodeFinalStyleSafetyCertificateV1(
      encodeFinalStyleSafetyCertificateV1(warned),
    );
    expect(decoded.certificateId).toBe(warned.certificateId);
    expect(decoded.warnings).toEqual([warning]);
    expect(decodeFinalStyleSafetyCertificateV1(encodeFinalStyleSafetyCertificateV1(plain))).toEqual(
      plain,
    );
  });
});
