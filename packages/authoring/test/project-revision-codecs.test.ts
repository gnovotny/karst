import { describe, expect, it, vi } from "vitest";
import * as hashing from "@karst/crypto";
import { lookupNormalizedProjectLeafV2 } from "@karst/nf-transform/final-normalized-project-codecs";

import {
  admitCanonicalProjectSourceDelta,
  admitCompleteCanonicalProjectSource,
  buildCanonicalProjectSource,
  certifiedSourceTargetV1,
  decodeCertifiedSourceTargetV1,
  decodeSourceCompleteAcceptedTransitionV3,
  decodeAcceptedWorkspaceAuthorityV3,
  encodeCertifiedSourceTargetV1,
  encodeSourceCompleteAcceptedTransitionV3,
  encodeAcceptedWorkspaceAuthorityV3,
  acceptedProjectRevisionIdV2 as transitionRevisionId,
  sourceCompleteAcceptedTransitionV3,
  validateCertifiedSourceTargetV1,
  type SourceCompleteAcceptedSuccessorTransitionV3,
} from "@karst/atlas";
import {
  decodeDerivedProjectManifestV2,
  decodeNormalizedProjectRevisionV2,
  decodeNormalizedProjectTreeBranchV2,
  decodeNormalizedProjectTreeLeafV2,
  derivedProjectManifestV2,
  encodeDerivedProjectManifestV2,
  encodeNormalizedProjectRevisionV2,
  encodeNormalizedProjectTreeBranchV2,
  encodeNormalizedProjectTreeLeafV2,
  normalizedProjectRevisionV2,
  buildNormalizedProjectTreeV2,
  normalizedProjectRootIdV2,
  normalizedProjectTreeLeafV2,
  updateNormalizedProjectTreeV2,
  validateDerivedProjectManifestV2,
  validateNormalizedProjectRevisionV2,
  validateNormalizedProjectTreeBranchV2,
  sourceContentHash,
} from "@karst/nf-transform";
import {
  acceptedStyleCheckpointV1,
  acceptedStyleStateV1,
  decodeAcceptedStyleCheckpointV1,
  encodeAcceptedStyleCheckpointV1,
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  encodeFinalStyleEmittedAssetManifestV1,
  decodeFinalStyleEmittedAssetManifestV1,
  finalStyleCompileInputV2,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
  styleAccumulatorEpochV1,
  styleCandidateAccumulatorV1,
  styledProjectProjectionV3,
} from "@karst/style-engine";
import {
  addedProjectAssetsV1,
  canonicalProjectAssetDeltaV1,
  acceptedAdmissionProofV3,
  decodeAcceptedAdmissionProofV3,
  encodeAcceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  admitCanonicalAdmissionAssessmentV2,
  admissionAssessmentV2,
  decodeAcceptedProjectRevisionV3,
  decodeAdmissionConfigurationV1,
  sameAdmissionConfigurationV1,
  encodeAdmissionConfigurationV1,
  decodeAdmissionAssessmentV2,
  decodeEcosystemCandidateIdentityV1,
  decodeProjectAssetTreeBranchV1,
  decodeProjectAssetTreeLeafV1,
  decodePreparedRevisionV3,
  decodeProjectSnapshotV3,
  decodeResolvedDerivationContextV1,
  encodeAcceptedProjectRevisionV3,
  encodeAdmissionAssessmentV2,
  encodeEcosystemCandidateIdentityV1,
  encodeProjectAssetTreeBranchV1,
  encodeProjectAssetTreeLeafV1,
  encodePreparedRevisionV3,
  encodeProspectiveAcceptedOccurrenceRequestV2,
  decodeProspectiveAcceptedOccurrenceRequestV2,
  encodeProjectSnapshotV3,
  encodeResolvedDerivationContextV1,
  preparedRevisionV3,
  derivationAuthorityV1,
  buildProjectAssetTreeV1,
  updateProjectAssetTreeV1,
  projectAssetManifestV1,
  projectAssetRootIdV1,
  projectAssetTreeLeafV1,
  prospectiveAcceptedOccurrenceRequestV2,
  resolvedDerivationContextV1,
  validateAcceptedAdmissionProofV3,
  validateProjectAssetManifestV1,
  validateProjectAssetTreeBranchV1,
  projectDeliveryIntentV4,
  admitProjectDeliveryIntentV4,
  encodeProjectDeliveryIntentV4,
  decodeProjectDeliveryIntentV4,
  validateProjectDeliveryIntentV4,
  projectDeliveryIntentChunksV4,
  projectDeliveryIntentRootV4,
  decodeProjectDeliveryIntentRootV4,
  encodeProjectDeliveryIntentRootV4,
  expandProjectDeliveryIntentRootV4,
  encodeProjectDeliveryIntentBundleV4,
  decodeProjectDeliveryIntentBundleV4,
  ProjectDeliveryIntentChunkMissingError,
} from "../src/project-revision-codecs.js";
import {
  canonicalSavedWorkspaceRevisionV2,
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  projectAssetContentIdV1,
  savedWorkspaceContentIdV2,
} from "../src/project-preparation-foundation.js";
import {
  canonicalNativePreparationRequestV1,
  deriveColdProjectFacts,
} from "../src/project-revision-preparer.js";
import type {
  AdmissionAssessmentV2,
  DerivationAuthorityKindV1,
  DerivationAuthorityV1,
  ProjectDeliveryIntentV4,
} from "../src/project-revision-values.js";
import {
  bindProjectChange,
  canonicalAssetChangeV1,
  canonicalProjectChange,
  decodeProjectChangeOperationV1,
  encodeAssetChangeV1,
  encodeSourceChangeV1,
  gateAssessmentAttempt,
} from "../src/index.js";

const hex = (n: number): string => n.toString(16).padStart(2, "0").repeat(16);
const b3 = (n: number): `b3:${string}` => `b3:${hex(n)}`;
const named = <P extends string>(prefix: P, n: number): `${P}${string}` => `${prefix}${hex(n)}`;
/** The intent's stored root, decoded through the chunks it names. */
const roundTripDelivery = (value: ProjectDeliveryIntentV4): ProjectDeliveryIntentV4 => {
  const chunks = new Map(
    projectDeliveryIntentChunksV4(value).map((chunk) => [chunk.id, chunk.bytes]),
  );
  return decodeProjectDeliveryIntentV4(encodeProjectDeliveryIntentV4(value), (id) =>
    chunks.get(id),
  );
};
const source = admitCompleteCanonicalProjectSource({ revision: 1, files: [] });
const assets = canonicalCompleteProjectAssetsV1({ revision: 1, assets: [] });

function context() {
  const make = <K extends DerivationAuthorityKindV1>(
    kind: K,
    n: number,
  ): DerivationAuthorityV1<K> =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: `${kind}-component`, version: "1.0.0", bytes: Uint8Array.of(n) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: make("parser-compiler", 1),
    catalogContracts: make("catalog-contracts", 2),
    importResolution: make("import-resolution", 4),
    correspondenceImpact: make("correspondence-impact", 5),
    claimExtraction: make("claim-extraction", 6),
    authorityInputDerivation: make("authority-input-derivation", 7),
    preparationAlgorithm: make("preparation-algorithm", 8),
  });
}

function emptyNormalized() {
  return normalizedProjectRevisionV2({
    revision: 2,
    normalizationRevision: "nf/2",
    identityCodecRevision: "normalized-project-persistent/3",
    leafCount: 0,
    root: null,
  });
}

describe("final project revision codecs", () => {
  it("binds each normalized admission setting to context identity and refuses absent wire configuration", () => {
    const original = context();
    const { id: _id, ...inputs } = original;
    for (const change of [
      { defaultExecutor: { client: "interpreter", server: "interpreter" } as const },
      { defaultExecutor: { client: "interpreter", server: "esm" } as const },
      { interpreterProfile: "strict" as const },
      { ssr: true },
      { candidateDiscoveryMode: "nf" as const },
      { authoredSourceMaps: true },
      { nodeBuiltinImports: true },
      { databaseEngine: "sqlite" as const },
      { attachmentHooks: true },
      { runtimeTracking: false as const },
      { reactiveJournal: true as const },
      { catalogCss: "compiled" as const },
      { routing: { directory: "src/routes", pages: "files" as const } },
      { routing: { directory: "src/routes", pages: "explicit" as const } },
    ]) {
      const selected = resolvedDerivationContextV1({
        ...inputs,
        admissionConfiguration: { ...original.admissionConfiguration, ...change },
      });
      expect(selected.id).not.toBe(original.id);
      expect(
        decodeResolvedDerivationContextV1(encodeResolvedDerivationContextV1(selected)),
      ).toEqual(selected);
    }
    const { admissionConfiguration: _configuration, ...withoutConfiguration } = original;
    expect(() => encodeResolvedDerivationContextV1(withoutConfiguration as never)).toThrow(
      /admissionConfiguration/,
    );
    expect(() =>
      resolvedDerivationContextV1({
        ...inputs,
        admissionConfiguration: { ...original.admissionConfiguration, previews: false } as never,
      }),
    ).toThrow(/admission configuration/);
  });

  it("derives no id again for a context or authority it built, and re-derives a copy", () => {
    const built = context();
    const hashes = vi.spyOn(hashing, "hashCanonicalId");
    try {
      const bytes = encodeResolvedDerivationContextV1(built);
      expect(hashes).not.toHaveBeenCalled();
      // Rebuilding from built authorities hashes only the new context id.
      const { id: _id, ...inputs } = built;
      expect(resolvedDerivationContextV1(inputs).id).toBe(built.id);
      expect(hashes).toHaveBeenCalledTimes(1);
      hashes.mockClear();
      // A copy is not a built value: encoding derives its ids and refuses a changed one.
      const copy = structuredClone(built);
      expect(encodeResolvedDerivationContextV1(copy)).toEqual(bytes);
      expect(hashes.mock.calls.length).toBeGreaterThan(1);
      expect(() =>
        encodeResolvedDerivationContextV1({ ...copy, id: named("dc1_b3:", 9) as never }),
      ).toThrow(/derivation context id mismatch/);
      // A built context is not taken as an authority.
      expect(() =>
        resolvedDerivationContextV1({ ...inputs, parserCompiler: built as never }),
      ).toThrow();
    } finally {
      hashes.mockRestore();
    }
  });

  it("pins the canonical admission bytes and gives enabled maps a distinct canonical encoding", () => {
    const base = context().admissionConfiguration;
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    expect(encodeAdmissionConfigurationV1(base)).toEqual(canonical);
    expect(encodeAdmissionConfigurationV1({ ...base, authoredSourceMaps: false })).toEqual(
      canonical,
    );
    expect(decodeAdmissionConfigurationV1(canonical)).toEqual(base);
    const enabled = { ...base, authoredSourceMaps: true };
    expect(encodeAdmissionConfigurationV1(enabled)).toEqual(Uint8Array.of(...canonical, 1));
    expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(enabled))).toEqual(
      enabled,
    );
    for (const suffix of [[0], [64], [1, 1]]) {
      expect(() =>
        decodeAdmissionConfigurationV1(Uint8Array.of(...canonical, ...suffix)),
      ).toThrow();
    }
  });

  it("encodes the executor of each host and refuses the ESM client over an interpreted server", () => {
    const base = context().admissionConfiguration;
    const split = { ...base, defaultExecutor: { client: "interpreter", server: "esm" } as const };
    const both = {
      ...base,
      defaultExecutor: { client: "interpreter", server: "interpreter" } as const,
    };
    expect(encodeAdmissionConfigurationV1(split)).toEqual(Uint8Array.of(5, 1, 0, 0, 0, 1));
    expect(encodeAdmissionConfigurationV1(both)).toEqual(Uint8Array.of(5, 1, 1, 0, 0, 1));
    expect(decodeAdmissionConfigurationV1(Uint8Array.of(5, 1, 0, 0, 0, 1))).toEqual(split);
    expect(() => decodeAdmissionConfigurationV1(Uint8Array.of(5, 0, 1, 0, 0, 1))).toThrow();
    expect(() =>
      encodeAdmissionConfigurationV1({
        ...base,
        defaultExecutor: { client: "esm", server: "interpreter" },
      }),
    ).toThrow(/admission configuration/);
  });

  it("encodes the authored node: import and attachment-hook opt-ins as trailing flags beside authored maps", () => {
    const base = context().admissionConfiguration;
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    expect(encodeAdmissionConfigurationV1({ ...base, nodeBuiltinImports: false })).toEqual(
      canonical,
    );
    expect(encodeAdmissionConfigurationV1({ ...base, attachmentHooks: false })).toEqual(canonical);
    expect(encodeAdmissionConfigurationV1({ ...base, reactiveJournal: false })).toEqual(canonical);
    expect(encodeAdmissionConfigurationV1({ ...base, catalogCss: "prebuilt" })).toEqual(canonical);
    // Tracking defaults on and is recorded only as `false`; a recorded `true` is not canonical.
    expect(() => encodeAdmissionConfigurationV1({ ...base, runtimeTracking: true })).toThrow();
    for (const [flags, value] of [
      [2, { ...base, nodeBuiltinImports: true }],
      [3, { ...base, authoredSourceMaps: true, nodeBuiltinImports: true }],
      [4, { ...base, attachmentHooks: true }],
      [7, { ...base, authoredSourceMaps: true, nodeBuiltinImports: true, attachmentHooks: true }],
      [8, { ...base, catalogCss: "compiled" }],
      [
        15,
        {
          ...base,
          authoredSourceMaps: true,
          nodeBuiltinImports: true,
          attachmentHooks: true,
          catalogCss: "compiled",
        },
      ],
      [16, { ...base, runtimeTracking: false }],
      [20, { ...base, attachmentHooks: true, runtimeTracking: false }],
      [
        31,
        {
          ...base,
          authoredSourceMaps: true,
          nodeBuiltinImports: true,
          attachmentHooks: true,
          catalogCss: "compiled",
          runtimeTracking: false,
        },
      ],
      [32, { ...base, reactiveJournal: true }],
      [
        63,
        {
          ...base,
          authoredSourceMaps: true,
          nodeBuiltinImports: true,
          attachmentHooks: true,
          catalogCss: "compiled",
          runtimeTracking: false,
          reactiveJournal: true,
        },
      ],
    ] as const) {
      expect(encodeAdmissionConfigurationV1(value)).toEqual(Uint8Array.of(...canonical, flags));
      expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(value))).toEqual(value);
    }
  });

  it("encodes autocommit HTTP handlers as flag 256 and keeps flag-free bytes unchanged", () => {
    const base = context().admissionConfiguration;
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    const on = { ...base, commit: "autocommit" as const };
    expect(encodeAdmissionConfigurationV1(base)).toEqual(canonical);
    expect(encodeAdmissionConfigurationV1(on)).toEqual(Uint8Array.of(...canonical, 0x80, 0x02));
    expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(on))).toEqual(on);
  });

  it("encodes effects analysis off as flag 1024 and keeps default-on bytes unchanged", () => {
    const base = context().admissionConfiguration;
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    const off = { ...base, effectsAnalysis: false as const };
    expect(encodeAdmissionConfigurationV1(base)).toEqual(canonical);
    expect(encodeAdmissionConfigurationV1(off)).toEqual(Uint8Array.of(...canonical, 0x80, 0x08));
    // Combined with SQLite (512).
    const combined = { ...off, databaseEngine: "sqlite" as const };
    expect(encodeAdmissionConfigurationV1(combined)).toEqual(
      Uint8Array.of(...canonical, 0x80, 0x0c),
    );
    for (const value of [off, combined, { ...off, runtimeTracking: false as const }]) {
      expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(value))).toEqual(value);
    }
    // Two configurations differing only in the flag have different bytes.
    expect(sameAdmissionConfigurationV1(base, off)).toBe(false);
    expect(sameAdmissionConfigurationV1(base, { ...base })).toBe(true);
  });

  it("encodes SQLite as flag 512 (a two-byte varint) and refuses unknown or non-canonical flags", () => {
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    const sqlite = { ...context().admissionConfiguration, databaseEngine: "sqlite" as const };
    expect(encodeAdmissionConfigurationV1(sqlite)).toEqual(Uint8Array.of(...canonical, 0x80, 0x04));
    expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(sqlite))).toEqual(sqlite);
    // Bit 2048 is outside the bitmask and bit 128 is unused; a non-canonical length refuses.
    expect(() => decodeAdmissionConfigurationV1(Uint8Array.of(...canonical, 0x80, 0x10))).toThrow();
    expect(() => decodeAdmissionConfigurationV1(Uint8Array.of(...canonical, 0x80, 0x01))).toThrow();
    expect(() =>
      decodeAdmissionConfigurationV1(Uint8Array.of(...canonical, 0x80, 0x81, 0x00)),
    ).toThrow();
  });

  it("refuses admission configuration bytes of the retired encoding revisions 1 to 4", () => {
    for (const revision of [1, 2, 3, 4]) {
      expect(() =>
        decodeAdmissionConfigurationV1(Uint8Array.of(revision, 0, 0, 0, 0, 1)),
      ).toThrow();
      expect(() =>
        decodeAdmissionConfigurationV1(Uint8Array.of(revision, 0, 0, 0, 0, 1, 0x80, 0x01)),
      ).toThrow();
    }
  });

  it("appends routing after the flags byte and keeps routing-free bytes unchanged", () => {
    const base = context().admissionConfiguration;
    const canonical = Uint8Array.of(5, 0, 0, 0, 0, 1);
    const files = { ...base, routing: { directory: "src/routes", pages: "files" as const } };
    const explicit = { ...base, routing: { directory: "src/routes", pages: "explicit" as const } };
    const directory = [...new TextEncoder().encode("src/routes")];
    expect(encodeAdmissionConfigurationV1(files)).toEqual(
      Uint8Array.of(...canonical, 64, directory.length, ...directory, 0),
    );
    expect(encodeAdmissionConfigurationV1(explicit)).toEqual(
      Uint8Array.of(...canonical, 64, directory.length, ...directory, 1),
    );
    for (const value of [
      files,
      explicit,
      { ...files, catalogCss: "compiled" as const },
      { ...files, runtimeTracking: false as const },
      { ...files, reactiveJournal: true as const },
    ]) {
      expect(decodeAdmissionConfigurationV1(encodeAdmissionConfigurationV1(value))).toEqual(value);
    }
    expect(() => decodeAdmissionConfigurationV1(Uint8Array.of(...canonical, 64))).toThrow();
    expect(() =>
      encodeAdmissionConfigurationV1({
        ...base,
        routing: { directory: "src/../routes", pages: "files" },
      }),
    ).toThrow(/admission configuration/);
    expect(() =>
      encodeAdmissionConfigurationV1({
        ...base,
        routing: { directory: "src/routes", pages: "auto" },
      }),
    ).toThrow(/admission configuration/);
  });

  it("looks up normalized leaves through one bounded radix route", async () => {
    const values = Array.from({ length: 64 }, (_, i) => ({
      kind: "module" as const,
      path: `src/${i}.ts`,
      nfId: b3(i),
      imports: [],
      exports: [],
    }));
    const tree = buildNormalizedProjectTreeV2(values);
    const nodes = new Map<string, (typeof tree.nodes)[number]>(
      tree.nodes.map((node) => [node.id, node]),
    );
    const reads: string[] = [];
    const lookup = (projectPath: string) =>
      lookupNormalizedProjectLeafV2(
        tree.root,
        (id) => {
          reads.push(id);
          return nodes.get(id);
        },
        projectPath,
      );
    expect(await lookup("src/31.ts")).toEqual(values[31]);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.length).toBeLessThan(16);
    reads.length = 0;
    expect(await lookup("src/missing.ts")).toBeUndefined();
    expect(reads.length).toBeLessThan(16);
    expect(
      await lookupNormalizedProjectLeafV2(
        null,
        () => {
          throw new Error("empty tree read");
        },
        "src/missing.ts",
      ),
    ).toBeUndefined();
  });

  it("refuses missing or substituted normalized lookup children", async () => {
    const tree = buildNormalizedProjectTreeV2([
      { kind: "module", path: "src/a.ts", nfId: b3(1), imports: [], exports: [] },
      { kind: "stylesheet", path: "src/b.css", normalizedId: b3(2) },
    ]);
    await expect(
      lookupNormalizedProjectLeafV2(tree.root, () => undefined, "src/a.ts"),
    ).rejects.toThrow(/unavailable/);
    const substituted = normalizedProjectTreeLeafV2({
      kind: "module",
      path: "src/a.ts",
      nfId: b3(3),
      imports: [],
      exports: [],
    });
    await expect(
      lookupNormalizedProjectLeafV2(tree.root, () => substituted, "src/a.ts"),
    ).rejects.toThrow(/cross-reference/);
  });

  it("round-trips a derivation context and rejects an identity mismatch", () => {
    const value = context();
    expect(decodeResolvedDerivationContextV1(encodeResolvedDerivationContextV1(value))).toEqual(
      value,
    );
    expect(() => encodeResolvedDerivationContextV1({ ...value, id: named("dc1_b3:", 90) })).toThrow(
      /id mismatch/,
    );
  });

  it("derives from the context owner's frozen values without rebuilding them", async () => {
    const selected = context();
    const derived = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source,
        assets,
        derivationContext: selected,
      },
      new AbortController().signal,
    );
    expect(derived.facts.admissionConfiguration).toBe(selected.admissionConfiguration);
    expect(derived.facts.derivationContextId).toBe(selected.id);
    expect(Object.isFrozen(derived.facts.admissionConfiguration)).toBe(true);
    expect(derived.work.phaseDurationsMs["basis-validation"]).toBe(0);
  });

  it("round-trips the exact ecosystem population and rejects malformed graph identities or unordered specifiers", () => {
    const value = {
      revision: 1 as const,
      ecosystemCandidateDigest: b3(20),
      installedGraphIdentity: `b3:${"15".repeat(16)}` as const,
      sortedRequestedSpecifiers: ["@scope/a", "solid-js"],
      baseClientLibraryHash: b3(22),
      ecosystemModuleHash: b3(23),
      ecosystemModuleUrl: "host://ecosystem/module.js",
    };
    expect(decodeEcosystemCandidateIdentityV1(encodeEcosystemCandidateIdentityV1(value))).toEqual(
      value,
    );
    expect(() =>
      encodeEcosystemCandidateIdentityV1({
        ...value,
        installedGraphIdentity: named("sha256:", 21),
      }),
    ).toThrow(/canonical b3: identity/);
    expect(() =>
      encodeEcosystemCandidateIdentityV1({
        ...value,
        installedGraphIdentity: `b3:${"g".repeat(32)}`,
      }),
    ).toThrow(/canonical b3: identity/);
    expect(() =>
      encodeEcosystemCandidateIdentityV1({
        ...value,
        sortedRequestedSpecifiers: ["solid-js", "@scope/a"],
      }),
    ).toThrow(/sorted/);
  });

  it("round-trips normalized leaves, branches, revision, and manifest", () => {
    const moduleLeaf = normalizedProjectTreeLeafV2({
      kind: "module",
      path: "src/a.ts",
      nfId: b3(30),
      imports: [],
      exports: ["default"],
    });
    const styleLeaf = normalizedProjectTreeLeafV2({
      kind: "stylesheet",
      path: "src/z.css",
      normalizedId: b3(31),
    });
    expect(
      decodeNormalizedProjectTreeLeafV2(encodeNormalizedProjectTreeLeafV2(moduleLeaf)),
    ).toEqual(moduleLeaf);
    const tree = buildNormalizedProjectTreeV2([moduleLeaf.value, styleLeaf.value]);
    const branch = tree.root!;
    expect(branch.kind).toBe("branch");
    if (branch.kind !== "branch") throw new Error("expected branch");
    expect(
      decodeNormalizedProjectTreeBranchV2(encodeNormalizedProjectTreeBranchV2(branch)),
    ).toEqual(branch);
    // Children follow the hashed path keys, not the input order.
    const childOf = (index: 0 | 1) =>
      tree.nodes.find((node) => node.id === branch.children[index]!.nodeId)!;
    expect(validateNormalizedProjectTreeBranchV2(branch, childOf(0), childOf(1))).toEqual(branch);
    const revision = normalizedProjectRevisionV2({
      revision: 2,
      normalizationRevision: "nf/2",
      identityCodecRevision: "normalized-project-persistent/3",
      leafCount: 2,
      root: normalizedProjectRootIdV2(branch),
    });
    const manifest = derivedProjectManifestV2(revision);
    expect(decodeNormalizedProjectRevisionV2(encodeNormalizedProjectRevisionV2(revision))).toEqual(
      revision,
    );
    expect(decodeDerivedProjectManifestV2(encodeDerivedProjectManifestV2(manifest))).toEqual(
      manifest,
    );
    expect(validateNormalizedProjectRevisionV2(revision, branch)).toEqual(revision);
    expect(validateDerivedProjectManifestV2(manifest, revision)).toEqual(manifest);
  });

  it("validates persistent asset node ranges and manifest aggregates", () => {
    const png = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
    );
    const contentId = projectAssetContentIdV1(png);
    const a = projectAssetTreeLeafV1({
      path: "public/a.png",
      contentId,
      byteLength: png.length,
      mimeType: "image/png",
    });
    const z = projectAssetTreeLeafV1({
      path: "public/z.png",
      contentId,
      byteLength: png.length,
      mimeType: "image/png",
    });
    expect(decodeProjectAssetTreeLeafV1(encodeProjectAssetTreeLeafV1(a))).toEqual(a);
    const branch = buildProjectAssetTreeV1([a, z]).root!;
    expect(branch.kind).toBe("branch");
    if (branch.kind !== "branch") throw new Error("expected branch");
    expect(decodeProjectAssetTreeBranchV1(encodeProjectAssetTreeBranchV1(branch))).toEqual(branch);
    expect(validateProjectAssetTreeBranchV1(branch, a, z)).toEqual(branch);
    const manifest = projectAssetManifestV1({
      revision: 1,
      assetCount: 2,
      totalByteLength: png.length * 2,
      root: projectAssetRootIdV1(branch),
    });
    expect(validateProjectAssetManifestV1(manifest, branch)).toEqual(manifest);
    expect(() =>
      validateProjectAssetManifestV1({ ...manifest, assetCount: 3 } as never, branch),
    ).toThrow(/manifest id|aggregate/);
  });

  it("reports every asset path and sibling-authentication read", () => {
    const bytes = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
    );
    const values = ["a", "c", "e", "g", "m", "q", "u", "z"].map((name) => ({
      path: `public/${name}.png`,
      contentId: projectAssetContentIdV1(bytes),
      byteLength: bytes.length,
      mimeType: "image/png" as const,
    }));
    const tree = buildProjectAssetTreeV1(values);
    if (tree.root === null) throw new Error("expected asset root");
    const nodes = new Map<string, (typeof tree.nodes)[number]>(
      tree.nodes.map((node) => [node.id, node]),
    );
    const contains = (id: string, path: string): boolean => {
      const node = nodes.get(id);
      if (node === undefined) throw new Error("missing asset node");
      return node.kind === "leaf"
        ? node.path === path
        : node.children.some((child) => contains(child.nodeId, path));
    };
    const expectedBelow = (node: typeof tree.root, path: string): string[] => {
      if (node === null || node.kind === "leaf") return [];
      const side = contains(node.children[0]!.nodeId, path) ? 0 : 1;
      const selected = nodes.get(node.children[side]!.nodeId);
      if (selected === undefined) throw new Error("missing selected asset node");
      return [selected.id, ...expectedBelow(selected, path), node.children[1 - side]!.nodeId];
    };
    const replacement = Uint8Array.from(bytes);
    replacement[replacement.length - 1] ^= 1;
    const reads: string[] = [];
    const updated = updateProjectAssetTreeV1(
      tree.root,
      (id) => {
        const node = nodes.get(id);
        if (node === undefined) throw new Error("missing asset node");
        return node;
      },
      [
        {
          path: "public/m.png",
          after: {
            path: "public/m.png",
            contentId: projectAssetContentIdV1(replacement),
            byteLength: replacement.length,
            mimeType: "image/png",
          },
        },
      ],
      (operation) => reads.push(operation.nodeId),
    );
    const expected = [tree.root.id, ...expectedBelow(tree.root, "public/m.png")];
    expect(reads).toEqual(expected);
    expect(updated.nodesRead).toBe(reads.length);
    expect(
      tree.nodes.some(
        (node) => node.kind === "leaf" && node.path !== "public/m.png" && !reads.includes(node.id),
      ),
    ).toBe(true);
  });

  it("reports completed asset tree writes before invalid or duplicate input refuses", () => {
    const value = {
      path: "public/a.png",
      contentId: named("pa1_b3:", 45),
      byteLength: 16,
      mimeType: "image/png" as const,
    };
    const firstId = projectAssetTreeLeafV1(value).id;
    const written: string[] = [];
    expect(() =>
      buildProjectAssetTreeV1([value, { ...value, path: "public/b.jpg" }], (id) =>
        written.push(id),
      ),
    ).toThrow(/suffix and MIME/);
    expect(written).toEqual([firstId]);
    written.length = 0;
    expect(() => buildProjectAssetTreeV1([value, value], (id) => written.push(id))).toThrow(
      /duplicate or colliding/,
    );
    expect(written).toEqual([firstId, firstId]);
  });

  it("counts repeated asset node writes even when their final identities deduplicate", () => {
    const value = {
      path: "public/a.png",
      contentId: named("pa1_b3:", 46),
      byteLength: 16,
      mimeType: "image/png" as const,
    };
    const tree = buildProjectAssetTreeV1([value]);
    const reads: string[] = [];
    const writes: string[] = [];
    const result = updateProjectAssetTreeV1(
      tree.root,
      () => {
        throw new Error("unexpected child read");
      },
      [
        { path: value.path, after: value },
        { path: value.path, after: value },
      ],
      (operation) => reads.push(operation.nodeId),
      (id) => writes.push(id),
    );
    expect(writes).toEqual([tree.root!.id, tree.root!.id]);
    expect(result.changedNodes).toHaveLength(1);
    expect(reads).toEqual([tree.root!.id, tree.root!.id]);
    expect(result.nodesRead).toBe(reads.length);
  });

  it("retains every asset tree read and write preceding a later mutation refusal", () => {
    const value = {
      path: "public/a.png",
      contentId: named("pa1_b3:", 47),
      byteLength: 16,
      mimeType: "image/png" as const,
    };
    const reads: string[] = [];
    const writes: string[] = [];
    expect(() =>
      updateProjectAssetTreeV1(
        null,
        () => {
          throw new Error("unexpected prior node read");
        },
        [
          { path: value.path, after: value },
          { path: "public/absent.png", after: null },
        ],
        (operation) => reads.push(operation.nodeId),
        (id) => writes.push(id),
      ),
    ).toThrow(/deletion path is absent/);
    expect(writes).toEqual([projectAssetTreeLeafV1(value).id]);
    expect(reads).toEqual(writes);
  });

  it("reports every normalized path and sibling-authentication read", () => {
    const values = ["a", "c", "e", "g", "m", "q", "u", "z"].map((name, index) => ({
      kind: "module" as const,
      path: `src/${name}.ts`,
      nfId: b3(80 + index),
      imports: [],
      exports: [],
    }));
    const tree = buildNormalizedProjectTreeV2(values);
    if (tree.root === null) throw new Error("expected normalized root");
    const nodes = new Map<string, (typeof tree.nodes)[number]>(
      tree.nodes.map((node) => [node.id, node]),
    );
    const contains = (id: string, path: string): boolean => {
      const node = nodes.get(id);
      if (node === undefined) throw new Error("missing normalized node");
      return node.kind === "leaf"
        ? node.value.path === path
        : node.children.some((child) => contains(child.nodeId, path));
    };
    const expectedBelow = (node: typeof tree.root, path: string): string[] => {
      if (node === null || node.kind === "leaf") return [];
      const side = contains(node.children[0]!.nodeId, path) ? 0 : 1;
      const selected = nodes.get(node.children[side]!.nodeId);
      if (selected === undefined) throw new Error("missing selected normalized node");
      return [selected.id, ...expectedBelow(selected, path), node.children[1 - side]!.nodeId];
    };
    const reads: string[] = [];
    const updated = updateNormalizedProjectTreeV2(
      tree.root,
      (id) => {
        const node = nodes.get(id);
        if (node === undefined) throw new Error("missing normalized node");
        return node;
      },
      [
        {
          path: "src/m.ts",
          after: normalizedProjectTreeLeafV2({
            ...values.find((value) => value.path === "src/m.ts")!,
            nfId: b3(90),
          }),
        },
      ],
      (operation) => reads.push(operation.nodeId),
    );
    const expected = [tree.root.id, ...expectedBelow(tree.root, "src/m.ts")];
    expect(reads).toEqual(expected);
    expect(updated.nodesRead).toBe(reads.length);
    const unvisitedStablePaths = tree.nodes.flatMap((node) =>
      node.kind === "leaf" && node.value.path !== "src/m.ts" && !reads.includes(node.id)
        ? [node.value.path]
        : [],
    );
    expect(unvisitedStablePaths.length).toBeGreaterThan(0);
  });

  it("binds the complete opening occurrence and derivation facts into prep3", () => {
    const normalized = emptyNormalized();
    const manifest = derivedProjectManifestV2(normalized);
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "opening",
      source,
      assets,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
    });
    const facts = Object.fromEntries(
      [
        "projectFactSnapshotId",
        "changedSeedRoot",
        "affectedClosureRoot",
        "readSetRoot",
        "impactReportId",
        "diagnosticRoot",
        "queryUseSiteRoot",
        "routerActionUseSiteRoot",
      ].map((key, i) => [key, b3(40 + i)]),
    );
    const prepared = preparedRevisionV3({
      revision: 3,
      admissionConfiguration: context().admissionConfiguration,
      derivationContextId: context().id,
      input: { kind: "opening" },
      occurrenceRequest: request,
      normalizedProject: normalized,
      derivedManifest: manifest,
      correspondence: { kind: "opening" },
      semanticFacts: facts as never,
    });
    expect(prepared).toMatchObject({ revision: 3 });
    expect(prepared.occurrenceRequest).toBe(request);
    const copiedRequest = { ...request };
    const copiedPrepared = preparedRevisionV3({ ...prepared, occurrenceRequest: copiedRequest });
    expect(copiedPrepared.preparedId).toBe(prepared.preparedId);
    expect(copiedPrepared.occurrenceRequest).not.toBe(copiedRequest);
    expect(() =>
      preparedRevisionV3({
        ...prepared,
        occurrenceRequest: { ...request, requestId: named("paor2_b3:", 99) },
      }),
    ).toThrow(/occurrence request id mismatch/);
    expect(() =>
      preparedRevisionV3({ ...prepared, occurrenceRequest: { ...request, extra: true } as never }),
    ).toThrow(/unexpected field/);
    expect(prepared.preparedId).toMatch(/^prep3_b3:/u);
    expect(decodePreparedRevisionV3(encodePreparedRevisionV3(prepared))).toEqual(prepared);
    expect(() => preparedRevisionV3({ ...prepared, revision: 2 } as never)).toThrow(/revision 3/u);
    expect(() =>
      preparedRevisionV3({ ...prepared, derivedManifest: { ...manifest, leafCount: 1 } }),
    ).toThrow(/cross-reference|root\/count/);
  });

  it("carries exact dependency files in the opening and binds a dependency change into prep3", () => {
    const normalized = emptyNormalized();
    const manifest = derivedProjectManifestV2(normalized);
    const lock = new TextEncoder().encode("lockfileVersion: '9.0'\r\n");
    const opening = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "opening",
      source: {
        revision: 1,
        files: [],
        dependencies: [
          { path: "pnpm-lock.yaml", kind: "dependency", bytes: lock },
          { path: "package.json", kind: "dependency", bytes: new TextEncoder().encode("{}") },
        ],
      },
      assets,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
    });
    if (opening.kind !== "opening") throw new Error("expected opening");
    expect(opening.source.dependencies!.map((file) => file.path)).toEqual([
      "package.json",
      "pnpm-lock.yaml",
    ]);
    const encodedOpening = encodeProspectiveAcceptedOccurrenceRequestV2(opening);
    lock.fill(0);
    expect(decodeProspectiveAcceptedOccurrenceRequestV2(encodedOpening)).toEqual(opening);
    expect(opening.source.dependencies![1]!.bytes).toEqual(
      new TextEncoder().encode("lockfileVersion: '9.0'\r\n"),
    );
    expect(opening.requestId).not.toBe(
      prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "opening",
        source,
        assets,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        headProjectId: normalized.normalizedProjectRevisionId,
      }).requestId,
    );

    const sourceDelta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: named("sm1_b3:", 60),
      mutations: [
        {
          path: "package.json",
          before: null,
          after: { kind: "dependency", bytes: new TextEncoder().encode("{}") },
        },
      ],
    });
    const successor = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: {
          sessionId: "issued",
          walEpoch: "epoch",
          seq: 0,
          projectId: normalized.normalizedProjectRevisionId,
        },
        acceptedRevisionId: named("apr2_b3:", 61),
      },
      sourceDelta,
      assetDelta: canonicalProjectAssetDeltaV1({
        revision: 1,
        fromAssetManifestId: named("pam1_b3:", 62),
        mutations: [],
      }),
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
    });
    expect(
      decodeProspectiveAcceptedOccurrenceRequestV2(
        encodeProspectiveAcceptedOccurrenceRequestV2(successor),
      ),
    ).toEqual(successor);
    const facts = Object.fromEntries(
      [
        "projectFactSnapshotId",
        "changedSeedRoot",
        "affectedClosureRoot",
        "readSetRoot",
        "impactReportId",
        "diagnosticRoot",
        "queryUseSiteRoot",
        "routerActionUseSiteRoot",
      ].map((key, i) => [key, b3(63 + i)]),
    );
    const prepare = (changeKind: string) =>
      preparedRevisionV3({
        revision: 3,
        admissionConfiguration: context().admissionConfiguration,
        derivationContextId: context().id,
        input: { kind: "project-change", changeKind: changeKind as "dependency", changeId: b3(81) },
        occurrenceRequest: successor,
        normalizedProject: normalized,
        derivedManifest: manifest,
        correspondence: { kind: "successor", correspondenceId: named("pci1_b3:", 82) },
        semanticFacts: facts as never,
      });
    const prepared = prepare("dependency");
    expect(decodePreparedRevisionV3(encodePreparedRevisionV3(prepared))).toEqual(prepared);
    expect(prepared.preparedId).not.toBe(prepare("source-change").preparedId);
    const asset = prepare("asset-change");
    expect(decodePreparedRevisionV3(encodePreparedRevisionV3(asset))).toEqual(asset);
    expect(asset.preparedId).not.toBe(prepared.preparedId);
    expect(() => prepare("dependencies")).toThrow(/invalid project change kind/);
  });

  it("retains admitted successor source deltas and owns asset bytes without roundtripping", () => {
    const normalized = emptyNormalized();
    const moduleBytes = new TextEncoder().encode("export const value = 2;");
    const sourceDelta = admitCanonicalProjectSourceDelta({
      revision: 1,
      fromSourceManifestId: named("sm1_b3:", 45),
      mutations: [
        { path: "src/value.ts", before: null, after: { kind: "module", bytes: moduleBytes } },
      ],
    });
    const png = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
    );
    const assetDelta = canonicalProjectAssetDeltaV1({
      revision: 1,
      fromAssetManifestId: named("pam1_b3:", 46),
      mutations: [{ path: "public/logo.png", before: null, after: { bytes: png } }],
    });
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "successor",
      from: {
        head: {
          sessionId: "issued",
          walEpoch: "epoch",
          seq: 0,
          projectId: normalized.normalizedProjectRevisionId,
        },
        acceptedRevisionId: named("apr2_b3:", 47),
      },
      sourceDelta,
      assetDelta,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
    });
    if (request.kind !== "successor") throw new Error("expected successor");
    expect(request.sourceDelta).toBe(sourceDelta);
    const expectedBytes = encodeProspectiveAcceptedOccurrenceRequestV2(request);
    moduleBytes.fill(0);
    png.fill(0);
    addedProjectAssetsV1(request)!.get("public/logo.png")!.bytes.fill(0);
    expect(encodeProspectiveAcceptedOccurrenceRequestV2(request)).toEqual(expectedBytes);
    expect(Object.isFrozen(request.assetDelta.mutations)).toBe(true);
    // The record names the asset by content id; the issued request keeps its bytes for history,
    // and a decoded one has none.
    expect(request.assetDelta.mutations[0]!.after).toEqual({
      contentId: addedProjectAssetsV1(request)!.get("public/logo.png")!.contentId,
      byteLength: 16,
      mimeType: "image/png",
    });
    const decoded = decodeProspectiveAcceptedOccurrenceRequestV2(expectedBytes);
    expect(decoded).toEqual(request);
    expect(addedProjectAssetsV1(decoded)).toBeUndefined();
    expect(() =>
      encodeProspectiveAcceptedOccurrenceRequestV2({
        ...request,
        requestId: named("paor2_b3:", 48),
      }),
    ).toThrow(/occurrence request id mismatch/);
    expect(() =>
      prospectiveAcceptedOccurrenceRequestV2({
        ...request,
        assetDelta: {
          ...assetDelta,
          mutations: [{ ...assetDelta.mutations[0], path: "public/logo.bmp" }],
        },
      }),
    ).toThrow(/suffix and MIME must agree/);
  });

  it("round-trips a refusal assessment and forbids accepting it", () => {
    const normalized = emptyNormalized();
    const head = {
      sessionId: "s",
      walEpoch: "w",
      seq: 0,
      projectId: normalized.normalizedProjectRevisionId,
    };
    const sourceManifestId = named("sm1_b3:", 50);
    const projectAssetManifestId = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    }).manifestId;
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    });
    const assessment = admissionAssessmentV2({
      revision: 2,
      preparedId: named("prep3_b3:", 51),
      occurrence: {
        revision: 2,
        kind: "opening",
        requestId: named("paor2_b3:", 52),
        head,
        acceptedRevisionId,
        sourceManifestId,
        projectAssetManifestId,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        headProjectId: normalized.normalizedProjectRevisionId,
        from: null,
      },
      policy: { revision: 1, gateRuleEpoch: "gate/1", policyContextId: b3(53) },
      outcome: "refuse",
      diagnostics: [
        {
          code: "KST_TEST_A",
          fault: "user",
          repairId: "fix.project",
          params: [{ key: "path", value: "src/a.ts" }],
        },
      ],
    });
    expect(assessment).toMatchObject({ revision: 2 });
    expect(assessment.assessmentId).toMatch(/^aa2_b3:/u);
    if (assessment.outcome !== "refuse") throw new Error("expected refusal assessment");
    expect(admitCanonicalAdmissionAssessmentV2(assessment)).toBe(assessment);
    const detachedBytes = encodeAdmissionAssessmentV2(assessment);
    detachedBytes.fill(0);
    expect(encodeAdmissionAssessmentV2(assessment)[0]).not.toBe(0);
    const [firstDiagnostic, ...remainingDiagnostics] = assessment.diagnostics;
    const copyDiagnostic = (diagnostic: typeof firstDiagnostic) => ({
      ...diagnostic,
      params: diagnostic.params.map((param) => ({ ...param })),
    });
    const copied = {
      ...assessment,
      diagnostics: [
        copyDiagnostic(firstDiagnostic),
        ...remainingDiagnostics.map(copyDiagnostic),
      ] as const,
    };
    expect(encodeAdmissionAssessmentV2(copied)).toEqual(encodeAdmissionAssessmentV2(assessment));
    const admittedCopy = admitCanonicalAdmissionAssessmentV2(copied);
    expect(admittedCopy).not.toBe(copied);
    expect(admittedCopy).toEqual(assessment);
    expect(() =>
      admitCanonicalAdmissionAssessmentV2({
        ...copied,
        assessmentId: named("aa2_b3:", 54),
      }),
    ).toThrow(/assessment id mismatch/u);
    expect(decodeAdmissionAssessmentV2(encodeAdmissionAssessmentV2(assessment))).toEqual(
      assessment,
    );
    const proof = acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: assessment.preparedId,
      assessment: { kind: "admission-assessment", admissionAssessmentId: assessment.assessmentId },
    });
    expect(proof).toMatchObject({ revision: 3 });
    expect(proof.proofId).toMatch(/^aap3_b3:/u);
    expect(() => validateAcceptedAdmissionProofV3(proof, assessment)).toThrow(/do not correspond/);
  });

  it("stores confirmed row rules in the admission proof only with a confirmation", () => {
    const preparedRevisionId = named("prep3_b3:", 61);
    const admissionAssessmentId = named("aa2_b3:", 62);
    const base = {
      revision: 3 as const,
      preparedRevisionId,
      assessment: { kind: "admission-assessment" as const, admissionAssessmentId },
    };
    const rowRules = [
      { misfit: "enum/todo/status/archived", action: "map-value" as const, to: "done" },
    ];
    const plain = acceptedAdmissionProofV3({
      ...base,
      confirmationId: "restore-confirmation-v1:x",
    });
    const ruled = acceptedAdmissionProofV3({
      ...base,
      confirmationId: "restore-confirmation-v1:x",
      rowRules,
    });
    expect(encodeAcceptedAdmissionProofV3(ruled).length).toBeGreaterThan(
      encodeAcceptedAdmissionProofV3(plain).length,
    );
    expect(ruled.proofId).not.toBe(plain.proofId);
    expect(decodeAcceptedAdmissionProofV3(encodeAcceptedAdmissionProofV3(ruled))).toEqual(ruled);
    expect(decodeAcceptedAdmissionProofV3(encodeAcceptedAdmissionProofV3(plain))).toEqual(plain);
    expect(() => acceptedAdmissionProofV3({ ...base, rowRules })).toThrow(
      /require a confirmation/u,
    );
    const assessed = (outcome: "allow" | "confirmation-required") =>
      ({
        preparedId: preparedRevisionId,
        assessmentId: admissionAssessmentId,
        outcome,
      }) as unknown as Parameters<typeof validateAcceptedAdmissionProofV3>[1];
    // A policy that allows still takes a confirmation when it carries rules; never one without.
    expect(validateAcceptedAdmissionProofV3(ruled, assessed("allow"))).toEqual(ruled);
    expect(() => validateAcceptedAdmissionProofV3(plain, assessed("allow"))).toThrow(
      /do not correspond/u,
    );
    expect(validateAcceptedAdmissionProofV3(ruled, assessed("confirmation-required"))).toEqual(
      ruled,
    );
    expect(() =>
      validateAcceptedAdmissionProofV3(
        acceptedAdmissionProofV3(base),
        assessed("confirmation-required"),
      ),
    ).toThrow(/do not correspond/u);
  });

  it("stores the transition's renames in the admission proof, alone or beside row rules", () => {
    const preparedRevisionId = named("prep3_b3:", 63);
    const admissionAssessmentId = named("aa2_b3:", 64);
    const base = {
      revision: 3 as const,
      preparedRevisionId,
      assessment: { kind: "admission-assessment" as const, admissionAssessmentId },
      confirmationId: "source-target-confirmation-v1:x",
    };
    const renames = [{ kind: "field" as const, entity: "Todo", from: "title", to: "name" }];
    const rowRules = [
      { misfit: "enum/todo/status/archived", action: "map-value" as const, to: "done" },
    ];
    const plain = acceptedAdmissionProofV3(base);
    const renamed = acceptedAdmissionProofV3({ ...base, renames });
    const both = acceptedAdmissionProofV3({ ...base, rowRules, renames });
    const ruled = acceptedAdmissionProofV3({ ...base, rowRules });
    expect(new Set([plain, renamed, both, ruled].map((proof) => proof.proofId)).size).toBe(4);
    for (const proof of [renamed, both, ruled]) {
      expect(decodeAcceptedAdmissionProofV3(encodeAcceptedAdmissionProofV3(proof))).toEqual(proof);
    }
    expect(renamed.renames).toEqual(renames);
    expect(() =>
      acceptedAdmissionProofV3({ ...base, confirmationId: undefined, renames } as never),
    ).toThrow();
    expect(() => acceptedAdmissionProofV3({ ...base, renames: [] })).toThrow(
      /KST_SHAPE_RENAMES_INVALID/u,
    );
    const allowed = {
      preparedId: preparedRevisionId,
      assessmentId: admissionAssessmentId,
      outcome: "allow",
    } as unknown as Parameters<typeof validateAcceptedAdmissionProofV3>[1];
    // A policy that allows takes a confirmation that carries renames.
    expect(validateAcceptedAdmissionProofV3(renamed, allowed)).toEqual(renamed);
  });

  it("refuses malformed assessment inputs before retaining ownership", () => {
    const normalized = emptyNormalized();
    const head = {
      sessionId: "assessment-boundary",
      walEpoch: "w",
      seq: 0,
      projectId: normalized.normalizedProjectRevisionId,
    };
    const sourceManifestId = named("sm1_b3:", 51);
    const projectAssetManifestId = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    }).manifestId;
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    });
    const assessment = admissionAssessmentV2({
      revision: 2,
      preparedId: named("prep3_b3:", 52),
      occurrence: {
        revision: 2,
        kind: "opening",
        requestId: named("paor2_b3:", 53),
        head,
        acceptedRevisionId,
        sourceManifestId,
        projectAssetManifestId,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        headProjectId: normalized.normalizedProjectRevisionId,
        from: null,
      },
      policy: {
        revision: 1,
        gateRuleEpoch: "gate/1",
        policyContextId: b3(54),
      },
      outcome: "refuse",
      diagnostics: [
        {
          code: "KST_TEST_A",
          fault: "user",
          repairId: "fix.project",
          params: [],
        },
      ],
    });
    const { assessmentId: _assessmentId, ...refusalInput } = assessment;
    expect(() =>
      admissionAssessmentV2({
        ...refusalInput,
        revision: 1,
      } as never),
    ).toThrow(/assessment revision must be 2/u);
    expect(() =>
      admissionAssessmentV2({
        ...refusalInput,
        outcome: "unknown",
        reasons: ["authority-expansion"],
      } as never),
    ).toThrow(/invalid assessment outcome/u);
    expect(() =>
      admissionAssessmentV2({
        ...refusalInput,
        extra: true,
      } as never),
    ).toThrow(/unexpected field/u);

    // Allow and confirmation-required assessments round-trip.
    const { diagnostics: _diagnostics, outcome: _outcome, ...common } = refusalInput;
    // `Omit` over the outcome union keeps only the common fields, so each outcome is cast.
    const assess = (value: object) => admissionAssessmentV2(value as never);
    const roundTrip = (value: AdmissionAssessmentV2) =>
      decodeAdmissionAssessmentV2(encodeAdmissionAssessmentV2(value));
    const allow = assess({
      ...common,
      outcome: "allow",
      diagnostics: [],
    });
    const confirm = assess({
      ...common,
      outcome: "confirmation-required",
      reasons: ["authority-expansion"],
      diagnostics: [],
    });
    for (const value of [allow, confirm]) expect(roundTrip(value)).toEqual(value);
  });

  it("keeps authored, V3, artifact, and accepted style identities separated", () => {
    const epoch = styleAccumulatorEpochV1({
      revision: 1,
      selectedCssGraphId: b3(60),
      candidateDiscovery: "nf",
      sourceSelectionId: b3(61),
      projectAssetGraphId: b3(62),
      catalogAuthorityId: b3(63),
      scannerAuthorityId: b3(64),
      harvesterAuthorityId: b3(65),
      canonicalPrinterId: b3(66),
      tailwindAuthorityId: b3(67),
      lightningAuthorityId: b3(68),
      nativeBindingAuthorityId: b3(69),
      resolverPolicyId: b3(70),
      optimizerPolicyId: b3(71),
      safetyPolicyId: b3(72),
      limitsId: b3(73),
      accumulatorAlgorithm: "style-candidate-accumulator/1",
    });
    const accumulator = styleCandidateAccumulatorV1({
      revision: 1,
      epochId: epoch.epochId,
      candidates: ["grid"],
    });
    const otherAccumulator = styleCandidateAccumulatorV1({
      revision: 1,
      epochId: epoch.epochId,
      candidates: ["p-4"],
    });
    const projection = styledProjectProjectionV3({
      revision: 3,
      epochId: epoch.epochId,
      selectedCssGraphId: epoch.selectedCssGraphId,
      candidateDiscovery: "nf",
      selectedAssets: [],
      accumulatorId: accumulator.accumulatorId,
    });
    const otherProjection = styledProjectProjectionV3({
      revision: 3,
      epochId: projection.epochId,
      selectedCssGraphId: projection.selectedCssGraphId,
      candidateDiscovery: projection.candidateDiscovery,
      selectedAssets: projection.selectedAssets,
      accumulatorId: otherAccumulator.accumulatorId,
    });
    expect(otherProjection.styledProjectId).not.toBe(projection.styledProjectId);
    const compileInput = finalStyleCompileInputV2({
      revision: 2,
      styledProjectId: projection.styledProjectId,
      accumulatorId: accumulator.accumulatorId,
      catalogAuthorityId: epoch.catalogAuthorityId,
      toolchainAuthorityId: b3(74),
      nativeBindingAuthorityId: epoch.nativeBindingAuthorityId,
      resolverPolicyId: epoch.resolverPolicyId,
      optimizerPolicyId: epoch.optimizerPolicyId,
      safetyPolicyId: epoch.safetyPolicyId,
    });
    const css = finalStyleCssV1({
      revision: 1,
      bytes: new TextEncoder().encode(".a{display:grid}"),
    });
    const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
    const artifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: css.cssContentId,
      emittedAssetManifestId: emittedAssets.manifestId,
      urlRewritePolicyId: b3(77),
      css,
      emittedAssets,
    });
    const safety = finalStyleSafetyCertificateV1({
      revision: 1,
      compileInputId: compileInput.compileInputId,
      artifactId: artifact.artifactId,
      safetyPolicyId: compileInput.safetyPolicyId,
      inputTrustClasses: ["open-workspace"],
    });
    const evidence = finalStyleEvidenceV2({
      revision: 2,
      occurrenceRoot: b3(78),
      importChainRoot: b3(79),
      catalogEvidenceRoot: b3(80),
      preservedMappingRoot: b3(81),
    });
    const state = acceptedStyleStateV1({
      revision: 1,
      normalizedProjectRevisionId: named("npr2_b3:", 82),
      epochId: epoch.epochId,
      accumulatorId: accumulator.accumulatorId,
      styledProjectId: projection.styledProjectId,
      evidenceId: evidence.evidenceId,
      compileInputId: compileInput.compileInputId,
      artifactId: artifact.artifactId,
      emittedAssetManifestId: artifact.emittedAssetManifestId,
      safetyCertificateId: safety.certificateId,
    });
    const otherCompileInput = finalStyleCompileInputV2({
      revision: 2,
      styledProjectId: otherProjection.styledProjectId,
      accumulatorId: otherAccumulator.accumulatorId,
      catalogAuthorityId: compileInput.catalogAuthorityId,
      toolchainAuthorityId: compileInput.toolchainAuthorityId,
      nativeBindingAuthorityId: compileInput.nativeBindingAuthorityId,
      resolverPolicyId: compileInput.resolverPolicyId,
      optimizerPolicyId: compileInput.optimizerPolicyId,
      safetyPolicyId: compileInput.safetyPolicyId,
    });
    const otherCss = finalStyleCssV1({
      revision: 1,
      bytes: new TextEncoder().encode(".b{display:block}"),
    });
    const otherAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
    const otherArtifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: otherCss.cssContentId,
      emittedAssetManifestId: otherAssets.manifestId,
      urlRewritePolicyId: artifact.urlRewritePolicyId,
      css: otherCss,
      emittedAssets: otherAssets,
    });
    const otherSafety = finalStyleSafetyCertificateV1({
      revision: 1,
      compileInputId: otherCompileInput.compileInputId,
      artifactId: otherArtifact.artifactId,
      safetyPolicyId: otherCompileInput.safetyPolicyId,
      inputTrustClasses: ["open-workspace"],
    });
    const sameAuthoredOtherHistory = acceptedStyleStateV1({
      revision: 1,
      normalizedProjectRevisionId: state.normalizedProjectRevisionId,
      epochId: epoch.epochId,
      accumulatorId: otherAccumulator.accumulatorId,
      styledProjectId: otherProjection.styledProjectId,
      evidenceId: evidence.evidenceId,
      compileInputId: otherCompileInput.compileInputId,
      artifactId: otherArtifact.artifactId,
      emittedAssetManifestId: otherArtifact.emittedAssetManifestId,
      safetyCertificateId: otherSafety.certificateId,
    });
    expect(sameAuthoredOtherHistory.normalizedProjectRevisionId).toBe(
      state.normalizedProjectRevisionId,
    );
    expect(sameAuthoredOtherHistory.acceptedStyleStateId).not.toBe(state.acceptedStyleStateId);
    const sameExecutableOtherAuthored = acceptedStyleStateV1({
      revision: 1,
      normalizedProjectRevisionId: named("npr2_b3:", 83),
      epochId: state.epochId,
      accumulatorId: state.accumulatorId,
      styledProjectId: state.styledProjectId,
      evidenceId: state.evidenceId,
      compileInputId: state.compileInputId,
      artifactId: state.artifactId,
      emittedAssetManifestId: state.emittedAssetManifestId,
      safetyCertificateId: state.safetyCertificateId,
    });
    expect(sameExecutableOtherAuthored.styledProjectId).toBe(state.styledProjectId);
    expect(sameExecutableOtherAuthored.artifactId).toBe(state.artifactId);
    expect(sameExecutableOtherAuthored.acceptedStyleStateId).not.toBe(state.acceptedStyleStateId);
    const checkpoint = acceptedStyleCheckpointV1({
      revision: 1,
      acceptedRevisionId: named("apr2_b3:", 84),
      acceptedStyleState: state,
      accumulator,
      compileInput,
      artifact,
      safetyCertificate: safety,
    });
    expect(decodeAcceptedStyleCheckpointV1(encodeAcceptedStyleCheckpointV1(checkpoint))).toEqual(
      checkpoint,
    );
  });

  it("changes executable, prepared, occurrence, and record identities under one style result", async () => {
    const epoch = styleAccumulatorEpochV1({
      revision: 1,
      selectedCssGraphId: b3(85),
      candidateDiscovery: "nf",
      sourceSelectionId: b3(86),
      projectAssetGraphId: b3(87),
      catalogAuthorityId: b3(88),
      scannerAuthorityId: b3(89),
      harvesterAuthorityId: b3(90),
      canonicalPrinterId: b3(91),
      tailwindAuthorityId: b3(92),
      lightningAuthorityId: b3(93),
      nativeBindingAuthorityId: b3(94),
      resolverPolicyId: b3(95),
      optimizerPolicyId: b3(96),
      safetyPolicyId: b3(97),
      limitsId: b3(98),
      accumulatorAlgorithm: "style-candidate-accumulator/1",
    });
    const accumulator = styleCandidateAccumulatorV1({
      revision: 1,
      epochId: epoch.epochId,
      candidates: ["grid"],
    });
    const projection = styledProjectProjectionV3({
      revision: 3,
      epochId: epoch.epochId,
      selectedCssGraphId: epoch.selectedCssGraphId,
      candidateDiscovery: "nf",
      selectedAssets: [],
      accumulatorId: accumulator.accumulatorId,
    });
    const compileInput = finalStyleCompileInputV2({
      revision: 2,
      styledProjectId: projection.styledProjectId,
      accumulatorId: accumulator.accumulatorId,
      catalogAuthorityId: epoch.catalogAuthorityId,
      toolchainAuthorityId: b3(99),
      nativeBindingAuthorityId: epoch.nativeBindingAuthorityId,
      resolverPolicyId: epoch.resolverPolicyId,
      optimizerPolicyId: epoch.optimizerPolicyId,
      safetyPolicyId: epoch.safetyPolicyId,
    });
    const css = finalStyleCssV1({
      revision: 1,
      bytes: new TextEncoder().encode(".grid{display:grid}"),
    });
    const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
    const artifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: css.cssContentId,
      emittedAssetManifestId: emittedAssets.manifestId,
      urlRewritePolicyId: b3(100),
      css,
      emittedAssets,
    });
    const safety = finalStyleSafetyCertificateV1({
      revision: 1,
      compileInputId: compileInput.compileInputId,
      artifactId: artifact.artifactId,
      safetyPolicyId: compileInput.safetyPolicyId,
      inputTrustClasses: ["open-workspace"],
    });
    const evidence = finalStyleEvidenceV2({
      revision: 2,
      occurrenceRoot: b3(101),
      importChainRoot: b3(102),
      catalogEvidenceRoot: b3(103),
      preservedMappingRoot: b3(104),
    });
    const assetManifest = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    });
    const makeExecutable = async (meaning: 1 | 2) => {
      const completeSource = admitCompleteCanonicalProjectSource({
        revision: 1,
        files: [
          {
            path: "src/a.ts",
            kind: "module",
            bytes: new TextEncoder().encode(`export const value = ${meaning};\n`),
          },
        ],
      });
      const sourceTree = await buildCanonicalProjectSource(completeSource);
      const leaf = normalizedProjectTreeLeafV2({
        kind: "module",
        path: "src/a.ts",
        nfId: b3(104 + meaning),
        imports: [],
        exports: ["value"],
      });
      const normalized = normalizedProjectRevisionV2({
        revision: 2,
        normalizationRevision: "nf/2",
        identityCodecRevision: "normalized-project-persistent/3",
        leafCount: 1,
        root: normalizedProjectRootIdV2(leaf),
      });
      const manifest = derivedProjectManifestV2(normalized);
      const head = {
        sessionId: "style-shared",
        walEpoch: "opening",
        seq: 0,
        projectId: normalized.normalizedProjectRevisionId,
      };
      const acceptedRevisionId = acceptedProjectRevisionIdV2({
        head,
        sourceManifestId: sourceTree.manifest.manifestId,
        projectAssetManifestId: assetManifest.manifestId,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      });
      const request = prospectiveAcceptedOccurrenceRequestV2({
        revision: 2,
        kind: "opening",
        source: completeSource,
        assets,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        headProjectId: normalized.normalizedProjectRevisionId,
      });
      const styleState = acceptedStyleStateV1({
        revision: 1,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        epochId: epoch.epochId,
        accumulatorId: accumulator.accumulatorId,
        styledProjectId: projection.styledProjectId,
        evidenceId: evidence.evidenceId,
        compileInputId: compileInput.compileInputId,
        artifactId: artifact.artifactId,
        emittedAssetManifestId: artifact.emittedAssetManifestId,
        safetyCertificateId: safety.certificateId,
      });
      const prepared = preparedRevisionV3({
        revision: 3,
        admissionConfiguration: context().admissionConfiguration,
        derivationContextId: context().id,
        input: { kind: "opening" },
        occurrenceRequest: request,
        normalizedProject: normalized,
        derivedManifest: manifest,
        correspondence: { kind: "opening" },
        style: {
          epochId: epoch.epochId,
          acceptedAccumulatorId: null,
          candidateAdditions: ["grid"],
          accumulatorReset: "opening",
          prospectiveAccumulatorId: accumulator.accumulatorId,
          styledProjectId: projection.styledProjectId,
          evidenceId: evidence.evidenceId,
          compileInputId: compileInput.compileInputId,
          artifactId: artifact.artifactId,
          emittedAssetManifestId: artifact.emittedAssetManifestId,
          safetyCertificateId: safety.certificateId,
          acceptedStyleStateId: styleState.acceptedStyleStateId,
        },
        semanticFacts: {
          projectFactSnapshotId: b3(110),
          changedSeedRoot: b3(111),
          affectedClosureRoot: b3(112),
          readSetRoot: b3(113),
          impactReportId: b3(114),
          diagnosticRoot: b3(115),
          queryUseSiteRoot: b3(116),
          routerActionUseSiteRoot: b3(117),
        },
      });
      const admission = acceptedAdmissionProofV3({
        revision: 3,
        preparedRevisionId: prepared.preparedId,
        assessment: {
          kind: "admission-assessment",
          admissionAssessmentId: named("aa2_b3:", 118 + meaning),
        },
      });
      const record = acceptedProjectRevisionV3({
        revision: 3,
        admissionConfiguration: context().admissionConfiguration,
        acceptedRevisionId,
        head,
        sourceManifestId: sourceTree.manifest.manifestId,
        projectAssetManifestId: assetManifest.manifestId,
        derivedManifestId: manifest.manifestId,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        derivationAuthority: { kind: "derivation-context", derivationContextId: context().id },
        admission,
        authoredSites: { rosterId: b3(119), lineageWitnessIds: [] },
        clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
        serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
        styleRoot: {
          kind: "accepted-style-state",
          acceptedStyleStateId: styleState.acceptedStyleStateId,
        },
      });
      return { normalized, prepared, acceptedRevisionId, record, styleState };
    };

    const first = await makeExecutable(1);
    const second = await makeExecutable(2);
    expect(first.styleState.styledProjectId).toBe(second.styleState.styledProjectId);
    expect(first.styleState.artifactId).toBe(second.styleState.artifactId);
    expect(first.normalized.normalizedProjectRevisionId).not.toBe(
      second.normalized.normalizedProjectRevisionId,
    );
    expect(first.prepared.preparedId).not.toBe(second.prepared.preparedId);
    expect(first.acceptedRevisionId).not.toBe(second.acceptedRevisionId);
    expect(first.record.acceptedRecordId).not.toBe(second.record.acceptedRecordId);
  });

  it("round-trips contiguous apt3 workspace authority and rejects a gap", () => {
    const normalizedA = named("npr2_b3:", 90);
    const normalizedB = named("npr2_b3:", 91);
    const endpoint = (seq: number, projectId: `npr2_b3:${string}`) => {
      const partial = {
        head: { sessionId: "s", walEpoch: "w", seq, projectId },
        sourceManifestId: named("sm1_b3:", 92 + seq),
        projectAssetManifestId: named("pam1_b3:", 94 + seq),
        normalizedProjectRevisionId: projectId,
      };
      return { ...partial, acceptedRevisionId: transitionRevisionId(partial) };
    };
    const from = endpoint(0, normalizedA);
    const to = endpoint(1, normalizedB);
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from,
      to,
      correspondenceId: named("pci1_b3:", 96),
    }) as SourceCompleteAcceptedSuccessorTransitionV3;
    expect(
      decodeSourceCompleteAcceptedTransitionV3(
        encodeSourceCompleteAcceptedTransitionV3(transition),
      ),
    ).toEqual(transition);
    // Only values the constructors built skip re-derivation; a copy is validated, and a wrong carried id refuses.
    expect(
      encodeSourceCompleteAcceptedTransitionV3({
        ...transition,
        from: { ...transition.from },
        to: { ...transition.to },
      }),
    ).toEqual(encodeSourceCompleteAcceptedTransitionV3(transition));
    expect(() =>
      encodeSourceCompleteAcceptedTransitionV3({
        ...transition,
        transitionId: named("apt3_b3:", 97) as never,
      }),
    ).toThrow(/transition id mismatch/u);
    expect(() =>
      encodeSourceCompleteAcceptedTransitionV3({
        ...transition,
        to: { ...transition.to, acceptedRevisionId: named("apr2_b3:", 98) },
      }),
    ).toThrow(/endpoint cross-reference mismatch/u);
    const authority = {
      revision: 3 as const,
      cursor: {
        revision: 2 as const,
        attachmentId: "attachment",
        floor: from,
        tail: to,
        generation: 4,
      },
      transitions: [transition],
    };
    expect(
      decodeAcceptedWorkspaceAuthorityV3(encodeAcceptedWorkspaceAuthorityV3(authority)),
    ).toEqual(authority);
    expect(() =>
      encodeAcceptedWorkspaceAuthorityV3({ ...authority, revision: 2 } as never),
    ).toThrow(/revision must be 3/u);
    expect(() => encodeAcceptedWorkspaceAuthorityV3({ ...authority, transitions: [] })).toThrow(
      /interval|chain/,
    );
  });

  it("binds a certified source target to the exact apt3 transition", () => {
    const endpoint = (seq: number, projectId: `npr2_b3:${string}`) => {
      const partial = {
        head: { sessionId: "certified", walEpoch: "epoch", seq, projectId },
        sourceManifestId: named("sm1_b3:", 210 + seq),
        projectAssetManifestId: named("pam1_b3:", 212 + seq),
        normalizedProjectRevisionId: projectId,
      };
      return { ...partial, acceptedRevisionId: transitionRevisionId(partial) };
    };
    const from = endpoint(0, named("npr2_b3:", 214));
    const to = endpoint(1, named("npr2_b3:", 215));
    const correspondenceId = named("pci1_b3:", 216);
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "successor",
      from,
      to,
      correspondenceId,
    });
    const target = certifiedSourceTargetV1({
      revision: 1,
      head: to.head,
      acceptedRevisionId: to.acceptedRevisionId,
      acceptedTransitionId: transition.transitionId,
      rosterId: b3(217),
      correspondenceId,
    });
    expect(decodeCertifiedSourceTargetV1(encodeCertifiedSourceTargetV1(target))).toEqual(target);
    expect(validateCertifiedSourceTargetV1(target, transition)).toEqual(target);
    expect(() =>
      validateCertifiedSourceTargetV1(
        { ...target, rosterId: b3(218), acceptedRevisionId: from.acceptedRevisionId },
        transition,
      ),
    ).toThrow(/exact transition/);
    expect(() =>
      certifiedSourceTargetV1({
        ...target,
        head: from.head,
      }),
    ).toThrow(/correspondence arm/);
    expect(() =>
      sourceCompleteAcceptedTransitionV3({
        revision: 3,
        kind: "successor",
        from,
        to,
        correspondenceId: named("pc1_b3:", 219) as `pci1_b3:${string}`,
      }),
    ).toThrow(/pci1_b3/);
    const oldDomain = encodeSourceCompleteAcceptedTransitionV3(transition);
    const domain = new TextEncoder().encode("source-complete-accepted-transition-v3");
    const offset = oldDomain.findIndex((_, index) =>
      domain.every((byte, inner) => oldDomain[index + inner] === byte),
    );
    expect(offset).toBeGreaterThanOrEqual(0);
    oldDomain[offset + domain.length - 1] = "2".charCodeAt(0);
    expect(() => decodeSourceCompleteAcceptedTransitionV3(oldDomain)).toThrow(/domain/);
  });

  it("round-trips the complete accepted record and binds every root", async () => {
    const normalized = emptyNormalized();
    const head = {
      sessionId: "s",
      walEpoch: "w",
      seq: 0,
      projectId: normalized.normalizedProjectRevisionId,
    };
    const sourceManifestId = named("sm1_b3:", 100);
    const projectAssetManifestId = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    }).manifestId;
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId,
      projectAssetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    });
    const admission = acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: named("prep3_b3:", 101),
      assessment: { kind: "admission-assessment", admissionAssessmentId: named("aa2_b3:", 102) },
    });
    const value = acceptedProjectRevisionV3({
      revision: 3,
      admissionConfiguration: context().admissionConfiguration,
      acceptedRevisionId,
      head,
      sourceManifestId,
      projectAssetManifestId,
      derivedManifestId: derivedProjectManifestV2(normalized).manifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      derivationAuthority: { kind: "derivation-context", derivationContextId: context().id },
      admission,
      authoredSites: { rosterId: b3(102), lineageWitnessIds: [] },
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    });
    const selected = context();
    const nativeAccepted = acceptedProjectRevisionV3({
      ...value,
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    });
    const workspaceRevision = await canonicalSavedWorkspaceRevisionV2({
      revision: 2,
      ref: {
        attachmentId: "issued",
        bindingIncarnation: 1,
        generation: 1,
        contentId: savedWorkspaceContentIdV2([], []),
      },
      watchCursors: [],
      sources: [],
      assets: [],
    });
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "issued",
      workspace: workspaceRevision.ref,
      head: value.head,
      sources: [],
      assets: [],
      observationProof: { adapter: "test", cursor: "1" },
    });
    const endpoint = {
      head: value.head,
      acceptedRevisionId: value.acceptedRevisionId,
      sourceManifestId: value.sourceManifestId,
      projectAssetManifestId: value.projectAssetManifestId,
      normalizedProjectRevisionId: value.normalizedProjectRevisionId,
    };
    const acceptedAuthority = decodeAcceptedWorkspaceAuthorityV3(
      encodeAcceptedWorkspaceAuthorityV3({
        revision: 3,
        cursor: {
          revision: 2,
          attachmentId: "issued",
          floor: endpoint,
          tail: endpoint,
          generation: 1,
        },
        transitions: [],
      }),
    );
    const nativeInput = {
      kind: "native-reconciliation" as const,
      workspaceRevision,
      acceptedRevision: nativeAccepted,
      derivationContext: selected,
      acceptedAuthority,
      candidateKey: {
        head: value.head,
        workspace: workspaceRevision.ref,
        derivationFingerprint: selected.id,
      },
      contentAcknowledgement: acknowledgement,
      acknowledgedSources: [],
      acknowledgedAssets: [],
      sourceObservation: {
        kind: "unchanged-since-acknowledgement" as const,
        workspace: workspaceRevision.ref,
        acknowledgementRevision: workspaceRevision.ref,
        proof: { adapter: "test", cursor: "1" },
      },
    };
    const native = await canonicalNativePreparationRequestV1(nativeInput);
    expect(native.acceptedRevision).toBe(nativeAccepted);
    expect(native.derivationContext).toBe(selected);
    expect(native.acceptedAuthority).toBe(acceptedAuthority);
    await expect(
      canonicalNativePreparationRequestV1({
        ...nativeInput,
        workspaceRevision: {
          ...workspaceRevision,
          ref: { ...workspaceRevision.ref, contentId: b3(99) },
        },
      }),
    ).rejects.toThrow(/workspace content identity/);
    expect(value).toMatchObject({ revision: 3 });
    expect(value.acceptedRecordId).toMatch(/^aprr3_b3:/u);
    const changedConfiguration = acceptedProjectRevisionV3({
      ...value,
      admissionConfiguration: { ...value.admissionConfiguration, ssr: true },
    });
    expect(changedConfiguration.acceptedRecordId).not.toBe(value.acceptedRecordId);
    expect(changedConfiguration.acceptedRevisionId).toBe(value.acceptedRevisionId);
    expect(() =>
      encodeAcceptedProjectRevisionV3({
        ...value,
        admissionConfiguration: changedConfiguration.admissionConfiguration,
      }),
    ).toThrow(/id mismatch/);
    expect(decodeAcceptedProjectRevisionV3(encodeAcceptedProjectRevisionV3(value))).toEqual(value);
    // The built record carries its payload; an unbranded copy is re-derived and a wrong carried id refuses.
    expect(acceptedProjectRevisionV3(value)).toBe(value);
    expect(encodeAcceptedProjectRevisionV3({ ...value, head: { ...value.head } })).toEqual(
      encodeAcceptedProjectRevisionV3(value),
    );
    expect(() =>
      encodeAcceptedProjectRevisionV3({ ...value, acceptedRecordId: named("aprr3_b3:", 110) }),
    ).toThrow(/record id mismatch/u);
    expect(() =>
      encodeAcceptedProjectRevisionV3({ ...value, acceptedRevisionId: named("apr2_b3:", 111) }),
    ).toThrow(/mismatch/u);
    // The artifact authority ids are committed by the record id and must be canonical b3 ids.
    const otherServer = acceptedProjectRevisionV3({
      ...value,
      serverArtifactAuthorityId: `b3:${"7a".repeat(16)}`,
    });
    expect(otherServer.acceptedRecordId).not.toBe(value.acceptedRecordId);
    expect(decodeAcceptedProjectRevisionV3(encodeAcceptedProjectRevisionV3(otherServer))).toEqual(
      otherServer,
    );
    for (const key of ["clientArtifactAuthorityId", "serverArtifactAuthorityId"] as const) {
      expect(() =>
        acceptedProjectRevisionV3({ ...value, [key]: `sha256:${"a".repeat(64)}` as never }),
      ).toThrow(new RegExp(key, "u"));
    }
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: value.acceptedRevisionId,
        acceptedRecordId: value.acceptedRecordId,
      },
      head: value.head,
      derivationContextId: value.derivationAuthority.derivationContextId,
    };
    expect(decodeProjectSnapshotV3(encodeProjectSnapshotV3(snapshot))).toEqual(snapshot);
    expect(() => encodeProjectSnapshotV3({ ...snapshot, revision: 2 } as never)).toThrow(
      /revision must be 3/u,
    );
    const oldSnapshotDomain = encodeProjectSnapshotV3(snapshot);
    const snapshotDomain = new TextEncoder().encode("project-snapshot-v3");
    const snapshotDomainOffset = oldSnapshotDomain.findIndex((_, index) =>
      snapshotDomain.every((byte, inner) => oldSnapshotDomain[index + inner] === byte),
    );
    expect(snapshotDomainOffset).toBeGreaterThanOrEqual(0);
    oldSnapshotDomain[snapshotDomainOffset + snapshotDomain.length - 1] = "2".charCodeAt(0);
    expect(() => decodeProjectSnapshotV3(oldSnapshotDomain)).toThrow(/domain/);
    expect(() =>
      acceptedProjectRevisionV3({
        ...value,
        authoredSites: { ...value.authoredSites, correspondenceId: named("pci1_b3:", 107) },
      }),
    ).toThrow(/opening authored-site roots/);
    expect(() =>
      acceptedProjectRevisionV3({
        ...value,
        authoredSites: {
          rosterId: value.authoredSites.rosterId,
          lineageWitnessIds: [named("aslw1_b3:", 109), named("aslw1_b3:", 108)],
        },
      }),
    ).toThrow(/sorted/);
    expect(() =>
      acceptedProjectRevisionV3({
        ...value,
        authoredSites: {
          rosterId: value.authoredSites.rosterId,
          lineageWitnessIds: [named("aslw1_b3:", 108), named("aslw1_b3:", 108)],
        },
      }),
    ).toThrow(/unique/);
  });

  it("uses path-addressed trees that share unrelated subtrees across insertion", () => {
    const png = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
    );
    const contentId = projectAssetContentIdV1(png);
    const assetRows = Array.from({ length: 9 }, (_, i) => ({
      path: `public/${String(i).padStart(2, "0")}.png`,
      contentId,
      byteLength: png.length,
      mimeType: "image/png" as const,
    }));
    const beforeAssets = buildProjectAssetTreeV1(assetRows.slice(0, 8));
    const afterAssets = buildProjectAssetTreeV1(assetRows);
    const beforeAssetBranches = new Set(
      beforeAssets.nodes.filter((n) => n.kind === "branch").map((n) => n.id),
    );
    expect(
      afterAssets.nodes.filter((n) => n.kind === "branch" && beforeAssetBranches.has(n.id)).length,
    ).toBeGreaterThan(0);
    const modules = Array.from({ length: 9 }, (_, i) => ({
      kind: "module" as const,
      path: `src/${String(i).padStart(2, "0")}.ts`,
      nfId: b3(130 + i),
      imports: [],
      exports: [],
    }));
    const beforeNormalized = buildNormalizedProjectTreeV2(modules.slice(0, 8));
    const afterNormalized = buildNormalizedProjectTreeV2(modules);
    const beforeNormalizedBranches = new Set(
      beforeNormalized.nodes.filter((n) => n.kind === "branch").map((n) => n.id),
    );
    expect(
      afterNormalized.nodes.filter((n) => n.kind === "branch" && beforeNormalizedBranches.has(n.id))
        .length,
    ).toBeGreaterThan(0);
  });

  it("rejects cross-kind normalized paths and asset MIME/suffix mismatches", () => {
    expect(() =>
      normalizedProjectTreeLeafV2({
        kind: "module",
        path: "src/a.css",
        nfId: b3(150),
        imports: [],
        exports: [],
      }),
    ).toThrow(/module path/);
    expect(() =>
      normalizedProjectTreeLeafV2({
        kind: "module",
        path: "src/a.d.ts",
        nfId: b3(150),
        imports: [],
        exports: [],
      }),
    ).toThrow(/declaration/);
    expect(() =>
      normalizedProjectTreeLeafV2({
        kind: "stylesheet",
        path: "src/a.module.css",
        normalizedId: b3(151),
      }),
    ).toThrow(/non-module/);
    expect(() =>
      normalizedProjectTreeLeafV2({
        kind: "asset",
        path: "public/a.css",
        contentId: named("pa1_b3:", 152),
        byteLength: 1,
        mimeType: "image/png",
      }),
    ).toThrow(/suffix/);
    expect(() =>
      projectAssetTreeLeafV1({
        path: "public/a.jpg",
        contentId: named("pa1_b3:", 152),
        byteLength: 1,
        mimeType: "font/woff",
      }),
    ).toThrow(/suffix/);
  });

  it("binds every exact derivation constituent and canonicalizes population order", () => {
    const original = context();
    const fields = [
      "parserCompiler",
      "catalogContracts",
      "importResolution",
      "correspondenceImpact",
      "claimExtraction",
      "authorityInputDerivation",
      "preparationAlgorithm",
    ] as const;
    for (const [index, field] of fields.entries()) {
      const selected = original[field];
      const changed = derivationAuthorityV1({
        revision: 1,
        kind: selected.kind,
        components: selected.components.map((part, i) => ({
          revision: 1,
          name: part.name,
          version: part.version,
          bytes: i === 0 ? Uint8Array.of(170 + index) : part.bytes,
        })),
      });
      const { id: _id, ...base } = original;
      expect(resolvedDerivationContextV1({ ...base, [field]: changed }).id).not.toBe(original.id);
    }
    const ordered = derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: [
        { revision: 1, name: "compiler", version: "1", bytes: Uint8Array.of(180) },
        { revision: 1, name: "parser", version: "1", bytes: Uint8Array.of(181) },
      ],
    });
    const reordered = derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: [...ordered.components].reverse().map((part) => ({
        revision: 1 as const,
        name: part.name,
        version: part.version,
        bytes: part.bytes,
      })),
    });
    expect(reordered.authorityId).toBe(ordered.authorityId);
  });

  it("retains immutable canonical copies in identity-bearing constructors", () => {
    const normalized = emptyNormalized();
    const mutableSource = {
      revision: 1 as const,
      files: [] as { path: string; kind: "module"; bytes: Uint8Array }[],
    };
    const mutableAssets = {
      revision: 1 as const,
      assets: [] as { path: string; bytes: Uint8Array }[],
    };
    const request = prospectiveAcceptedOccurrenceRequestV2({
      revision: 2,
      kind: "opening",
      source: mutableSource,
      assets: mutableAssets,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
    });
    mutableSource.files.push({ path: "src/x.ts", kind: "module", bytes: Uint8Array.of(1) });
    if (request.kind !== "opening") throw new Error("expected opening");
    expect(request.source.files).toHaveLength(0);
    const fromHead = {
      sessionId: "immutable",
      walEpoch: "w",
      seq: 0,
      projectId: normalized.normalizedProjectRevisionId,
    };
    const sourceManifestId = named("sm1_b3:", 190),
      assetManifestId = projectAssetManifestV1({
        revision: 1,
        assetCount: 0,
        totalByteLength: 0,
        root: null,
      }).manifestId;
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head: fromHead,
      sourceManifestId,
      projectAssetManifestId: assetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    });
    const endpoint = {
      head: fromHead,
      sourceManifestId,
      projectAssetManifestId: assetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      acceptedRevisionId,
    };
    const transition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "opening",
      from: null,
      to: endpoint,
    });
    fromHead.sessionId = "changed";
    expect(transition.to.head.sessionId).toBe("immutable");
    const c = context();
    const { id: _contextId, ...contextInput } = c;
    const mutableParser = {
      ...c.parserCompiler,
      components: c.parserCompiler.components.map((part) => ({ ...part })),
    };
    const copiedContext = resolvedDerivationContextV1({
      ...contextInput,
      parserCompiler: mutableParser,
    });
    mutableParser.components[0]!.name = "changed";
    expect(copiedContext.parserCompiler.components[0]!.name).toBe("parser-compiler-component");
    const facts = Object.fromEntries(
      [
        "projectFactSnapshotId",
        "changedSeedRoot",
        "affectedClosureRoot",
        "readSetRoot",
        "impactReportId",
        "diagnosticRoot",
        "queryUseSiteRoot",
        "routerActionUseSiteRoot",
      ].map((key, i) => [key, b3(220 + i)]),
    ) as Record<string, `b3:${string}` | null>;
    const manifest = derivedProjectManifestV2(normalized);
    const prepared = preparedRevisionV3({
      revision: 3,
      admissionConfiguration: context().admissionConfiguration,
      derivationContextId: c.id,
      input: { kind: "opening" },
      occurrenceRequest: request,
      normalizedProject: normalized,
      derivedManifest: manifest,
      correspondence: { kind: "opening" },
      semanticFacts: facts as never,
    });
    facts.projectFactSnapshotId = b3(240);
    expect(prepared.semanticFacts.projectFactSnapshotId).toBe(b3(220));
    const occurrence = {
      revision: 2 as const,
      kind: "opening" as const,
      requestId: request.requestId,
      head: transition.to.head,
      acceptedRevisionId,
      sourceManifestId,
      projectAssetManifestId: assetManifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
      from: null,
    };
    const params = [{ key: "path", value: "src/a.ts" }];
    const assessment = admissionAssessmentV2({
      revision: 2,
      preparedId: prepared.preparedId,
      occurrence,
      policy: { revision: 1, gateRuleEpoch: "g", policyContextId: b3(241) },
      outcome: "refuse",
      diagnostics: [{ code: "KST_TEST_A", fault: "user", repairId: "fix", params }],
    });
    params[0]!.value = "changed";
    expect(assessment.diagnostics[0]!.params[0]!.value).toBe("src/a.ts");
    const assessmentRef = {
      kind: "admission-assessment" as const,
      admissionAssessmentId: assessment.assessmentId,
    };
    const proof = acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: prepared.preparedId,
      assessment: assessmentRef,
    });
    assessmentRef.admissionAssessmentId = named("aa2_b3:", 242);
    expect(proof.assessment.admissionAssessmentId).toBe(assessment.assessmentId);
    const deliveryHead = { ...transition.to.head };
    const expected = {
      attachmentId: "a",
      bindingIncarnation: 1,
      generation: 1,
      contentId: b3(243),
    };
    const delivery = projectDeliveryIntentV4({
      revision: 4,
      head: deliveryHead,
      sourceManifestId,
      projectAssetManifestId: assetManifestId,
      content: { kind: "install-required", expectedWorkspaceRevision: expected },
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      sourceTarget: certifiedSourceTargetV1({
        revision: 1,
        head: transition.to.head,
        acceptedRevisionId: transition.to.acceptedRevisionId,
        acceptedTransitionId: transition.transitionId,
        rosterId: b3(249),
      }),
      clientArtifactId: "c",
      serverArtifactId: "s",
      browserShellRuntimeId: "b",
      servingContractId: "v",
    });
    deliveryHead.sessionId = "mutated";
    expected.generation = 2;
    expect(delivery.head.sessionId).toBe("immutable");
    expect(
      delivery.content.kind === "install-required" &&
        delivery.content.expectedWorkspaceRevision?.generation,
    ).toBe(1);
    const debugArtifactIds = [b3(10), b3(20)];
    const withDebug = projectDeliveryIntentV4({ ...delivery, debugArtifactIds });
    expect(withDebug.intentId).not.toBe(delivery.intentId);
    expect(roundTripDelivery(withDebug)).toEqual(withDebug);
    expect(roundTripDelivery(delivery)).toEqual(delivery);
    // A built or decoded intent is owned: it is admitted as itself and encodes to the same bytes.
    expect(projectDeliveryIntentV4(delivery)).toBe(delivery);
    expect(admitProjectDeliveryIntentV4(delivery)).toBe(delivery);
    const decodedDelivery = roundTripDelivery(delivery);
    expect(admitProjectDeliveryIntentV4(decodedDelivery)).toBe(decodedDelivery);
    expect(encodeProjectDeliveryIntentV4(decodedDelivery)).toEqual(
      encodeProjectDeliveryIntentV4(delivery),
    );
    // A copy is re-derived: equal content is admitted, a changed field under the old id is refused.
    expect(admitProjectDeliveryIntentV4({ ...delivery })).toEqual(delivery);
    expect(() => admitProjectDeliveryIntentV4({ ...delivery, servingContractId: "other" })).toThrow(
      /id mismatch/,
    );
    expect(() =>
      encodeProjectDeliveryIntentV4({ ...delivery, servingContractId: "other" }),
    ).toThrow(/id mismatch/);
    debugArtifactIds[0] = b3(30);
    expect(withDebug.debugArtifactIds).toEqual([b3(10), b3(20)]);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, debugArtifactIds: [b3(20), b3(10)] }),
    ).toThrow(/sorted and unique/);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, debugArtifactIds: [b3(10), b3(10)] }),
    ).toThrow(/sorted and unique/);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, debugArtifactIds: ["bad"] as never }),
    ).toThrow(/canonical/);
    expect(projectDeliveryIntentV4({ ...delivery, debugArtifactIds: [] })).toEqual(delivery);
    // Library modules alone still write the whole trailer, and each list round-trips in place.
    const withLibrary = projectDeliveryIntentV4({
      ...delivery,
      libraryModuleIds: [b3(40), b3(50)],
    });
    expect(roundTripDelivery(withLibrary)).toEqual(withLibrary);
    const debugAndLibrary = projectDeliveryIntentV4({ ...withDebug, libraryModuleIds: [b3(40)] });
    expect(roundTripDelivery(debugAndLibrary)).toEqual(debugAndLibrary);
    expect(
      new Set([delivery, withDebug, withLibrary, debugAndLibrary].map((row) => row.intentId)).size,
    ).toBe(4);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, libraryModuleIds: [b3(50), b3(40)] }),
    ).toThrow(/sorted and unique/);
    expect(projectDeliveryIntentV4({ ...delivery, libraryModuleIds: [] })).toEqual(delivery);
    // Publication checkpoint pieces are a separate content-addressed closure in the intent.
    const withPublication = projectDeliveryIntentV4({
      ...delivery,
      publicationPieceIds: [b3(60), b3(70)],
    });
    expect(withPublication.intentId).not.toBe(delivery.intentId);
    expect(roundTripDelivery(withPublication)).toEqual(withPublication);
    const publicationAndLibrary = projectDeliveryIntentV4({
      ...withPublication,
      libraryModuleIds: [b3(40)],
    });
    expect(roundTripDelivery(publicationAndLibrary)).toEqual(publicationAndLibrary);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, publicationPieceIds: [b3(70), b3(60)] }),
    ).toThrow(/sorted and unique/);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, publicationPieceIds: [b3(60), b3(60)] }),
    ).toThrow(/sorted and unique/);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, publicationPieceIds: ["bad"] as never }),
    ).toThrow(/canonical/);
    expect(projectDeliveryIntentV4({ ...delivery, publicationPieceIds: [] })).toEqual(delivery);
    // The interpreted closure is a trailing optional field; without it ids are unchanged.
    const interpreted = {
      clientRecordId: b3(40),
      serverRecordId: null,
      unitIds: [b3(41), b3(42)],
      partIds: [b3(45)],
    };
    const withInterpreted = projectDeliveryIntentV4({ ...delivery, interpreted });
    const withBoth = projectDeliveryIntentV4({
      ...delivery,
      debugArtifactIds: [b3(10), b3(20)],
      interpreted,
    });
    expect(
      new Set([delivery.intentId, withDebug.intentId, withInterpreted.intentId, withBoth.intentId])
        .size,
    ).toBe(4);
    for (const value of [withInterpreted, withBoth]) {
      expect(roundTripDelivery(value)).toEqual(value);
    }
    expect(withInterpreted.debugArtifactIds).toBeUndefined();
    interpreted.unitIds[0] = b3(43);
    expect(withInterpreted.interpreted?.unitIds).toEqual([b3(41), b3(42)]);
    expect(
      projectDeliveryIntentV4({
        ...delivery,
        interpreted: { clientRecordId: null, serverRecordId: b3(44), unitIds: [], partIds: [] },
      }).interpreted,
    ).toEqual({ clientRecordId: null, serverRecordId: b3(44), unitIds: [], partIds: [] });
    expect(() =>
      projectDeliveryIntentV4({
        ...delivery,
        interpreted: { clientRecordId: null, serverRecordId: null, unitIds: [], partIds: [] },
      }),
    ).toThrow(/names no NF record/);
    expect(() =>
      projectDeliveryIntentV4({
        ...delivery,
        interpreted: { ...interpreted, unitIds: [b3(42), b3(41)] },
      }),
    ).toThrow(/sorted and unique/);
    expect(() =>
      projectDeliveryIntentV4({ ...delivery, interpreted: { ...interpreted, extra: 1 } as never }),
    ).toThrow();
    expect(() =>
      projectDeliveryIntentV4({
        ...delivery,
        interpreted: { ...interpreted, partIds: [b3(46), b3(45)] },
      }),
    ).toThrow(/sorted and unique/);
    // A trailing byte after the last list is not canonical.
    const debugless = encodeProjectDeliveryIntentV4(delivery);
    expect(() =>
      decodeProjectDeliveryIntentV4(Uint8Array.from([...debugless, 0]), () => undefined),
    ).toThrow();
    expect(
      projectDeliveryIntentV4({
        ...delivery,
        sourceTarget: { ...delivery.sourceTarget, rosterId: b3(250) },
      }).intentId,
    ).not.toBe(delivery.intentId);

    // Id lists are stored as content-defined chunks the root names; readers see the lists.
    const ids = (label: string, count: number): `b3:${string}`[] =>
      Array.from(
        { length: count },
        (_, index) =>
          hashing.hashCanonicalId(
            "b3:",
            new TextEncoder().encode(`${label}${index}`),
          ) as `b3:${string}`,
      ).sort();
    const pieces = ids("piece", 124);
    const large = projectDeliveryIntentV4({
      ...delivery,
      serverPieceIds: pieces,
      libraryModuleIds: ids("library", 21),
      publicationPieceIds: ids("publication", 175),
      interpreted: {
        clientRecordId: b3(40),
        serverRecordId: null,
        unitIds: ids("unit", 15),
        partIds: ids("part", 9),
      },
    });
    expect(roundTripDelivery(large)).toEqual(large);
    const largeChunks = projectDeliveryIntentChunksV4(large);
    const root = encodeProjectDeliveryIntentV4(large);
    // The root names chunks, not ids: far smaller than the 344 ids it commits to.
    expect(largeChunks.length).toBeGreaterThan(10);
    expect(root.byteLength).toBeLessThan(344 * 40);
    // Each listed id is stored as its 16 digest bytes behind a chunk's domain and count.
    expect(largeChunks.reduce((sum, chunk) => sum + chunk.bytes.byteLength, 0)).toBeLessThan(
      344 * 16 + largeChunks.length * 32,
    );
    // One changed id rewrites only the chunks around it, and changes the intent id.
    const edited = [...pieces];
    edited[57] = ids("edited", 1)[0]!;
    edited.sort();
    const next = projectDeliveryIntentV4({ ...large, serverPieceIds: edited });
    expect(next.intentId).not.toBe(large.intentId);
    expect(roundTripDelivery(next)).toEqual(next);
    // Built on the previous intent, the successor takes its unchanged chunks and is byte for byte
    // the intent built alone: the same id, root and chunks. A list moved to another field, a list
    // removed and a basis that shares no chunk do the same.
    const encoded = (value: ProjectDeliveryIntentV4) => ({
      id: value.intentId,
      root: encodeProjectDeliveryIntentV4(value),
      chunks: projectDeliveryIntentChunksV4(value).map((chunk) => [chunk.id, chunk.bytes]),
    });
    const successors = [
      { ...large, serverPieceIds: edited },
      { ...large, serverPieceIds: edited, publicationPieceIds: pieces },
      { ...large, libraryModuleIds: undefined },
      { ...delivery, serverPieceIds: ids("other", 40) },
    ];
    for (const basis of [large, next, delivery]) {
      for (const successor of successors) {
        expect(encoded(projectDeliveryIntentV4({ ...successor }, basis))).toEqual(
          encoded(projectDeliveryIntentV4({ ...successor })),
        );
      }
    }
    // A list that grows at its end, where neither the old nor the new last id ends a chunk: the new
    // last chunk starts at the basis's last chunk's first id and holds one id more, so it is a new
    // chunk, not the basis's.
    const endsChunk = (id: string) => id.charCodeAt(id.length - 2) === 0x30;
    const pool = ids("grow", 200);
    const grownLast = pool.filter((id) => !endsChunk(id)).at(-1)!;
    const grown = pool.filter((id) => id < grownLast);
    while (endsChunk(grown.at(-1)!)) grown.pop();
    const shorter = projectDeliveryIntentV4({ ...delivery, serverPieceIds: grown });
    const longer = { ...delivery, serverPieceIds: [...grown, grownLast] };
    const alone = projectDeliveryIntentV4({ ...longer });
    // As many chunks, one of them changed: the last piece chunk grew.
    const shorterChunks = new Set(projectDeliveryIntentChunksV4(shorter).map((chunk) => chunk.id));
    expect(projectDeliveryIntentChunksV4(alone).length).toBe(shorterChunks.size);
    expect(
      projectDeliveryIntentChunksV4(alone).filter((chunk) => !shorterChunks.has(chunk.id)),
    ).toHaveLength(1);
    expect(encoded(projectDeliveryIntentV4({ ...longer }, shorter))).toEqual(encoded(alone));
    const before = new Set(largeChunks.map((chunk) => chunk.id));
    const fresh = projectDeliveryIntentChunksV4(next).filter((chunk) => !before.has(chunk.id));
    expect(fresh.length).toBeGreaterThanOrEqual(1);
    expect(fresh.length).toBeLessThanOrEqual(3);
    expect(
      fresh.some((chunk) =>
        hashing
          .bytesToHex(chunk.bytes)
          .includes(edited.find((id) => !pieces.includes(id))!.slice("b3:".length)),
      ),
    ).toBe(true);
    // Each chunk id in the root is its 16 digest bytes.
    expect(root.byteLength - encodeProjectDeliveryIntentV4(delivery).byteLength).toBeLessThan(
      largeChunks.length * 16 + 64,
    );
    // A chunk whose count claims more ids than its bytes hold refuses, though it hashes to its id;
    // so does a root with a trailing byte.
    const firstChunk = largeChunks[0]!;
    // The chunk's domain (a 1-byte length and 28 characters), a count of 2 and one digest.
    const short = Uint8Array.from([...firstChunk.bytes.subarray(0, 29), 2, ...new Uint8Array(16)]);
    const shortId = hashing.hashCanonicalId("b3:", short) as `b3:${string}`;
    const shortRoot = Uint8Array.from(root);
    const at = hashing.bytesToHex(shortRoot).indexOf(firstChunk.id.slice("b3:".length));
    expect(at % 2).toBe(0);
    shortRoot.set(hashing.hexToBytes(shortId.slice("b3:".length)), at / 2);
    expect(() =>
      decodeProjectDeliveryIntentV4(shortRoot, (id) => (id === shortId ? short : undefined)),
    ).toThrow(/exceeds its bound/);
    expect(() => decodeProjectDeliveryIntentRootV4(Uint8Array.from([...root, 0]))).toThrow();
    // A missing chunk refuses by its id; a chunk's bytes under another id refuse.
    const chunkMap = new Map(largeChunks.map((chunk) => [chunk.id, chunk.bytes]));
    const dropped = largeChunks[3]!.id;
    expect(() =>
      decodeProjectDeliveryIntentV4(root, (id) => (id === dropped ? undefined : chunkMap.get(id))),
    ).toThrow(ProjectDeliveryIntentChunkMissingError);
    expect(() =>
      decodeProjectDeliveryIntentV4(root, (id) =>
        id === dropped ? largeChunks[4]!.bytes : chunkMap.get(id),
      ),
    ).toThrow(/does not hash/);
    // The WAL's root form names every chunk and expands to the same intent.
    const walRoot = decodeProjectDeliveryIntentRootV4(root);
    expect(walRoot.intentId).toBe(large.intentId);
    expect(new Set(walRoot.chunkIds)).toEqual(before);
    expect(encodeProjectDeliveryIntentRootV4(walRoot)).toEqual(root);
    expect(expandProjectDeliveryIntentRootV4(walRoot, (id) => chunkMap.get(id))).toEqual(large);
    expect(projectDeliveryIntentRootV4(large)).toEqual(walRoot);
    const tampered = Uint8Array.from(root);
    tampered[tampered.length - 2] ^= 1;
    expect(() => decodeProjectDeliveryIntentRootV4(tampered)).toThrow();
    // The self-contained bundle carries the root and its chunks.
    expect(decodeProjectDeliveryIntentBundleV4(encodeProjectDeliveryIntentBundleV4(large))).toEqual(
      large,
    );
  });

  it("binds exact CSS bytes and emitted asset references through artifact and checkpoint", () => {
    const cssInput = Uint8Array.from(new TextEncoder().encode(".x{color:red}"));
    const css = finalStyleCssV1({ revision: 1, bytes: cssInput });
    cssInput[0] = 0;
    expect(new TextDecoder().decode(css.bytes)).toBe(".x{color:red}");
    const manifest = finalStyleEmittedAssetManifestV1({
      revision: 1,
      assets: [
        {
          path: "assets/a.png",
          contentId: named("pa1_b3:", 210),
          byteLength: 16,
          mimeType: "image/png",
        },
      ],
    });
    // The artifact names the asset; its bytes are the project asset's.
    expect(manifest.assets[0]).not.toHaveProperty("bytes");
    expect(
      decodeFinalStyleEmittedAssetManifestV1(encodeFinalStyleEmittedAssetManifestV1(manifest)),
    ).toEqual(manifest);
    expect(() =>
      finalStyleArtifactV1({
        revision: 1,
        cssContentId: b3(200),
        emittedAssetManifestId: manifest.manifestId,
        urlRewritePolicyId: b3(201),
        css,
        emittedAssets: manifest,
      }),
    ).toThrow(/cross-reference/);
  });

  it("bounds emitted asset references by path suffix, MIME and the selected byte total", () => {
    const ref = (path: string, mimeType: "image/png" | "image/jpeg", byteLength: number) => ({
      path,
      contentId: named("pa1_b3:", 211),
      byteLength,
      mimeType,
    });
    expect(() =>
      finalStyleEmittedAssetManifestV1({
        revision: 1,
        assets: [ref("assets/wrong.jpg", "image/png", 16)],
      }),
    ).toThrow(/suffix and MIME/);
    const atLimit = finalStyleEmittedAssetManifestV1({
      revision: 1,
      assets: [ref("assets/boundary.png", "image/png", 32_000_000)],
    });
    expect(
      decodeFinalStyleEmittedAssetManifestV1(encodeFinalStyleEmittedAssetManifestV1(atLimit))
        .assets[0]!.byteLength,
    ).toBe(32_000_000);
    expect(() =>
      finalStyleEmittedAssetManifestV1({
        revision: 1,
        assets: [ref("assets/over.png", "image/png", 32_000_001)],
      }),
    ).toThrow(/selected limits/);
  });

  it("refuses unrelated or incomplete synchronized acknowledgements", async () => {
    const sourceInput = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: [{ path: "src/a.ts", kind: "module", bytes: new TextEncoder().encode("export {}") }],
    });
    const sourceTree = await buildCanonicalProjectSource(sourceInput);
    const assetRows: never[] = [];
    const assetManifest = projectAssetManifestV1({
      revision: 1,
      assetCount: 0,
      totalByteLength: 0,
      root: null,
    });
    const normalized = emptyNormalized();
    const head = {
      sessionId: "delivery",
      walEpoch: "w",
      seq: 0,
      projectId: normalized.normalizedProjectRevisionId,
    };
    const acceptedRevisionId = acceptedProjectRevisionIdV2({
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
    });
    const occurrence = {
      revision: 2 as const,
      kind: "opening" as const,
      requestId: named("paor2_b3:", 210),
      head,
      acceptedRevisionId,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      headProjectId: normalized.normalizedProjectRevisionId,
      from: null,
    };
    const ackSource = {
      canonicalPath: "src/a.ts",
      contentHash: await sourceContentHash(sourceInput.files[0]!.bytes),
      blobRef: "blob",
    };
    const contentId = savedWorkspaceContentIdV2(
      [{ canonicalPath: ackSource.canonicalPath, contentHash: ackSource.contentHash }],
      [],
    );
    const acknowledgement = canonicalProjectContentAcknowledgement({
      revision: 2,
      attachmentId: "a",
      workspace: { attachmentId: "a", bindingIncarnation: 0, generation: 0, contentId },
      head,
      sources: [ackSource],
      assets: [],
      observationProof: { adapter: "test", cursor: "0" },
    });
    const sourceTransition = sourceCompleteAcceptedTransitionV3({
      revision: 3,
      kind: "opening",
      from: null,
      to: {
        head,
        sourceManifestId: sourceTree.manifest.manifestId,
        projectAssetManifestId: assetManifest.manifestId,
        normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
        acceptedRevisionId,
      },
    });
    const intent = projectDeliveryIntentV4({
      revision: 4,
      head,
      sourceManifestId: sourceTree.manifest.manifestId,
      projectAssetManifestId: assetManifest.manifestId,
      content: { kind: "already-synchronized", acknowledgement },
      normalizedProjectRevisionId: normalized.normalizedProjectRevisionId,
      sourceTarget: certifiedSourceTargetV1({
        revision: 1,
        head,
        acceptedRevisionId,
        acceptedTransitionId: sourceTransition.transitionId,
        rosterId: b3(249),
      }),
      clientArtifactId: "client",
      serverArtifactId: "server",
      browserShellRuntimeId: "shell",
      servingContractId: "serve",
    });
    await expect(
      validateProjectDeliveryIntentV4(intent, occurrence, null, {
        source: sourceTree,
        assets: assetRows,
      }),
    ).resolves.toEqual(intent);
    const unrelated = projectDeliveryIntentV4({
      ...intent,
      content: {
        kind: "already-synchronized",
        acknowledgement: canonicalProjectContentAcknowledgement({
          ...acknowledgement,
          head: { ...head, sessionId: "other" },
        }),
      },
    });
    await expect(
      validateProjectDeliveryIntentV4(unrelated, occurrence, null, {
        source: sourceTree,
        assets: assetRows,
      }),
    ).rejects.toThrow(/content mismatch/);
    const emptyContentId = savedWorkspaceContentIdV2([], []);
    const empty = projectDeliveryIntentV4({
      ...intent,
      content: {
        kind: "already-synchronized",
        acknowledgement: canonicalProjectContentAcknowledgement({
          ...acknowledgement,
          workspace: { ...acknowledgement.workspace, contentId: emptyContentId },
          sources: [],
        }),
      },
    });
    await expect(
      validateProjectDeliveryIntentV4(empty, occurrence, null, {
        source: sourceTree,
        assets: assetRows,
      }),
    ).rejects.toThrow(/content mismatch/);
  });

  it("binds source and asset identities to bytes while module-only edits retain asset identity", async () => {
    const moduleA = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: [
        { path: "src/a.ts", kind: "module", bytes: new TextEncoder().encode("export const x=1") },
      ],
    });
    const moduleB = admitCompleteCanonicalProjectSource({
      revision: 1,
      files: [
        { path: "src/a.ts", kind: "module", bytes: new TextEncoder().encode("export const x=2") },
      ],
    });
    const sourceA = await buildCanonicalProjectSource(moduleA),
      sourceB = await buildCanonicalProjectSource(moduleB);
    expect(sourceA.manifest.manifestId).not.toBe(sourceB.manifest.manifestId);
    const pngA = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
      1,
    );
    const pngB = Uint8Array.from(pngA);
    pngB[pngB.length - 1] = 2;
    const assetManifest = (bytes: Uint8Array) => {
      const leaf = projectAssetTreeLeafV1({
        path: "public/a.png",
        contentId: projectAssetContentIdV1(bytes),
        byteLength: bytes.length,
        mimeType: "image/png",
      });
      return projectAssetManifestV1({
        revision: 1,
        assetCount: 1,
        totalByteLength: bytes.length,
        root: projectAssetRootIdV1(leaf),
      });
    };
    const assetsA = assetManifest(pngA),
      assetsB = assetManifest(pngB);
    expect(assetsA.manifestId).not.toBe(assetsB.manifestId);
    const normalizedA = normalizedProjectRevisionV2({
      revision: 2,
      normalizationRevision: "nf/2",
      identityCodecRevision: "normalized-project-persistent/3",
      leafCount: 1,
      root: normalizedProjectRootIdV2(
        normalizedProjectTreeLeafV2({
          kind: "module",
          path: "src/a.ts",
          nfId: b3(150),
          imports: [],
          exports: [],
        }),
      ),
    });
    const normalizedB = normalizedProjectRevisionV2({
      revision: 2,
      normalizationRevision: "nf/2",
      identityCodecRevision: "normalized-project-persistent/3",
      leafCount: 1,
      root: normalizedProjectRootIdV2(
        normalizedProjectTreeLeafV2({
          kind: "module",
          path: "src/a.ts",
          nfId: b3(151),
          imports: [],
          exports: [],
        }),
      ),
    });
    const headA = {
      sessionId: "identity",
      walEpoch: "w",
      seq: 0,
      projectId: normalizedA.normalizedProjectRevisionId,
    };
    const headB = { ...headA, projectId: normalizedB.normalizedProjectRevisionId };
    expect(
      acceptedProjectRevisionIdV2({
        head: headA,
        sourceManifestId: sourceA.manifest.manifestId,
        projectAssetManifestId: assetsA.manifestId,
        normalizedProjectRevisionId: normalizedA.normalizedProjectRevisionId,
      }),
    ).not.toBe(
      acceptedProjectRevisionIdV2({
        head: headB,
        sourceManifestId: sourceB.manifest.manifestId,
        projectAssetManifestId: assetsA.manifestId,
        normalizedProjectRevisionId: normalizedB.normalizedProjectRevisionId,
      }),
    );
    expect(assetsA.manifestId).toBe(assetManifest(pngA).manifestId);
  });

  it("canonicalizes final Project Changes once and excludes guidance from their identity boundary", () => {
    const a = Uint8Array.from(new TextEncoder().encode("export const a=1")),
      z = Uint8Array.from(new TextEncoder().encode("export const z=1"));
    const change = canonicalProjectChange({
      basis: "current",
      kind: "source-change",
      version: 1,
      changes: [
        { operation: "create-source-unit", path: "src/z.ts", source: z },
        { operation: "create-source-unit", path: "src/a.ts", source: a },
      ],
    });
    if (change.kind !== "source-change") throw new Error("expected a source change");
    expect(change.changes.map((row) => row.path)).toEqual(["src/a.ts", "src/z.ts"]);
    a[0] = 0;
    const first = change.changes[0]!;
    if (first.operation === "remove-source-unit") throw new Error("expected source bytes");
    expect(new TextDecoder().decode(first.source)).toBe("export const a=1");
    expect(Object.isFrozen(change.changes)).toBe(true);
    expect(() =>
      canonicalProjectChange({ ...change, guidanceContextId: b3(160) } as never),
    ).toThrow(/unexpected field|unknown-field/);
    expect(() => canonicalProjectChange({ ...change, extra: true } as never)).toThrow(
      /unexpected field|unknown-field/,
    );
    expect(() =>
      canonicalProjectChange({ basis: "current", kind: "object-change", version: 1 } as never),
    ).toThrow(/not an implemented Project Change variant/);
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: named("apr2_b3:", 161),
        acceptedRecordId: named("aprr3_b3:", 162),
      },
      head: { sessionId: "s", walEpoch: "w", seq: 1, projectId: named("npr2_b3:", 163) },
      derivationContextId: named("dc1_b3:", 164),
    };
    expect(bindProjectChange(change, snapshot).basis).toEqual(snapshot);
  });

  it("owns an asset change by its saved-asset checks and encodes it beside source changes", () => {
    const snapshot = {
      revision: 3 as const,
      accepted: {
        acceptedRevisionId: named("apr2_b3:", 171),
        acceptedRecordId: named("aprr3_b3:", 172),
      },
      head: { sessionId: "s", walEpoch: "w", seq: 1, projectId: named("npr2_b3:", 173) },
      derivationContextId: named("dc1_b3:", 174),
    };
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
    const change = canonicalProjectChange({
      basis: snapshot,
      kind: "asset-change",
      version: 1,
      path: "src/hero.jpg",
      bytes: jpeg,
    });
    if (change.kind !== "asset-change") throw new Error("expected an asset change");
    jpeg[3] = 0xe1;
    expect(change.bytes).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0));
    expect(canonicalProjectChange(change)).toEqual(change);
    const operation = {
      kind: change.kind,
      version: change.version,
      path: change.path,
      bytes: change.bytes,
    };
    expect(decodeProjectChangeOperationV1(encodeAssetChangeV1(operation))).toEqual(
      canonicalAssetChangeV1(operation),
    );
    const source = encodeSourceChangeV1({
      kind: "source-change",
      version: 1,
      changes: [{ operation: "create-source-unit", path: "src/a.ts", source: new Uint8Array() }],
    });
    expect(decodeProjectChangeOperationV1(source).kind).toBe("source-change");
    const refusal = (value: Record<string, unknown>) => () =>
      canonicalProjectChange({
        basis: snapshot,
        kind: "asset-change",
        version: 1,
        ...value,
      } as never);
    // The suffix names a type the bytes must hold, under a root the roster admits.
    expect(refusal({ path: "src/hero.png", bytes: change.bytes })).toThrow(/bytes do not hold/);
    expect(refusal({ path: "src/data.csv", bytes: new TextEncoder().encode("a") })).toThrow(
      /only public\/ admits/,
    );
    expect(refusal({ path: "src/app.ts", bytes: change.bytes })).toThrow(/unsupported/);
    expect(refusal({ path: "../hero.jpg", bytes: change.bytes })).toThrow(/project-relative/);
    // Capture reads and the installer writes only src/ and public/, so the change admits no other root.
    const png = Uint8Array.of(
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
      0x0d,
      0x49,
      0x48,
      0x44,
      0x52,
    );
    for (const path of ["logo.png", ".karst/x.png", "karst-programs/p/x.png", "node_modules/x.png"])
      expect(refusal({ path, bytes: png })).toThrow(/outside src\/ and public\//);
    expect(refusal({ path: "src/logo.png", bytes: png })).not.toThrow();
    expect(refusal({ path: "../x.png", bytes: png })).toThrow(/project-relative/);
    expect(refusal({ path: "public/../src/a.ts", bytes: png })).toThrow(/project-relative/);
    // Every key is the asset change's own.
    for (const stray of [{ changes: [] }, { originMaps: [] }, { correspondence: [] }])
      expect(refusal({ path: "src/hero.jpg", bytes: change.bytes, ...stray })).toThrow(
        /unknown-field/,
      );
    expect(() => canonicalProjectChange({ ...change, basis: "current" } as never)).toThrow(
      /basis current/,
    );
  });

  it("owns and validates closed stale and held gate metadata", () => {
    const work = { policyFactRowsRead: 7 };
    const staleParams: { key: string; value: string }[] = [
      { key: "preparedRevisionId", value: named("prep3_b3:", 165) },
    ];
    const stale = gateAssessmentAttempt({
      kind: "stale",
      repair: { id: "refresh-gate-assessment", params: staleParams },
      work,
    });
    if (stale.kind !== "stale") throw new Error("expected stale gate attempt");
    expect(stale.work.policyFactRowsRead).toBe(7);
    staleParams[0]!.value = "mutated";
    expect(stale.repair.params[0]!.value).toBe(named("prep3_b3:", 165));
    expect(Object.isFrozen(stale.repair)).toBe(true);
    expect(Object.isFrozen(stale.repair.params[0])).toBe(true);

    const diagnosticParams = [{ key: "component", value: "gate" }];
    const repairParams = [{ key: "component", value: "gate" }];
    const diagnostics = [
      {
        code: "KST_TEST_B",
        fault: "system" as const,
        repairId: "report-system-fault",
        params: diagnosticParams,
      },
    ];
    const repairs = [{ id: "report-system-fault", params: repairParams }];
    const held = gateAssessmentAttempt({ kind: "held", diagnostics, repairs, work } as never);
    if (held.kind !== "held") throw new Error("expected held gate attempt");
    expect(held.work.policyFactRowsRead).toBe(7);
    diagnosticParams[0]!.value = "mutated";
    repairParams[0]!.value = "mutated";
    diagnostics[0]!.code = "mutated";
    repairs[0]!.id = "mutated";
    expect(held.diagnostics[0]).toEqual({
      code: "KST_TEST_B",
      fault: "system",
      repairId: "report-system-fault",
      params: [{ key: "component", value: "gate" }],
    });
    expect(held.repairs[0]).toEqual({
      id: "report-system-fault",
      params: [{ key: "component", value: "gate" }],
    });
    expect(Object.isFrozen(held.diagnostics)).toBe(true);
    expect(Object.isFrozen(held.diagnostics[0]!.params[0])).toBe(true);
    expect(Object.isFrozen(held.repairs[0]!.params[0])).toBe(true);

    expect(() =>
      gateAssessmentAttempt({ kind: "stale", repair: { id: "retry", params: [] }, work } as never),
    ).toThrow(/refresh the gate assessment/u);
    expect(() =>
      gateAssessmentAttempt({
        kind: "stale",
        repair: { id: "refresh-gate-assessment", params: [], extra: true },
        work,
      } as never),
    ).toThrow(/unexpected field/u);
    expect(() =>
      gateAssessmentAttempt({
        kind: "held",
        diagnostics: [
          { code: "KST_TEST_B", fault: "unknown", repairId: "report-system-fault", params: [] },
        ],
        repairs: [{ id: "report-system-fault", params: [] }],
        work,
      } as never),
    ).toThrow(/fault/u);
    expect(() =>
      gateAssessmentAttempt({
        kind: "held",
        diagnostics: [
          { code: "KST_TEST_B", fault: "system", repairId: "report-system-fault", params: [] },
        ],
        repairs: [{ id: "another-repair", params: [] }],
        work,
      } as never),
    ).toThrow(/correspond exactly/u);
    const { policyFactRowsRead: _policyFactRowsRead, ...missingPolicyWork } = work;
    expect(() =>
      gateAssessmentAttempt({ kind: "cancelled", work: missingPolicyWork } as never),
    ).toThrow(/missing field policyFactRowsRead/u);
    expect(() =>
      gateAssessmentAttempt({
        kind: "cancelled",
        work: { ...work, policyFactRowsRead: 1.5 },
      } as never),
    ).toThrow(/non-negative safe integer/u);
  });
});
