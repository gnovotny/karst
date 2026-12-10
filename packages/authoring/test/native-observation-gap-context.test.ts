import { describe, expect, it } from "vitest";
import ts from "@typescript/typescript6";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { acceptedProjectRevisionIdV2 } from "@karst/atlas";
import { deriveAuthoredSiteRoster } from "../src/authored-project-inventory.js";
import type { NativeReconciliationRequest } from "../src/project-authoring-input.js";
import { savedWorkspaceContentIdV2 } from "../src/project-preparation-foundation.js";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import {
  createColdProjectRevisionPreparer,
  deriveColdProjectFacts,
  type ColdAcceptedMaterial,
} from "../src/project-revision-preparer.js";
import type { ResolvedDerivationContextV1 } from "../src/project-revision-values.js";

const encode = new TextEncoder();
const signal = () => new AbortController().signal;
const id = <P extends string>(prefix: P): `${P}${string}` =>
  hashCanonicalId(prefix, encode.encode("recovery-context-fixture"));

function authority<K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
  kind: K,
  version = "1",
) {
  return derivationAuthorityV1({
    revision: 1,
    kind,
    components: [
      { revision: 1, name: `${kind}-fixture`, version, bytes: encode.encode(`${kind}:${version}`) },
    ],
  });
}

function context(importVersion = "1", parserVersion = "1"): ResolvedDerivationContextV1 {
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: authority("parser-compiler", parserVersion),
    catalogContracts: authority("catalog-contracts"),
    importResolution: authority("import-resolution", importVersion),
    correspondenceImpact: authority("correspondence-impact"),
    claimExtraction: authority("claim-extraction"),
    authorityInputDerivation: authority("authority-input-derivation"),
    preparationAlgorithm: authority("preparation-algorithm"),
  });
}

/** A recovered observation gap over an accepted record. */
async function recoveredGap() {
  const derivationContext = context("1", "1");
  const text = "export function value(): number { return 1; }";
  const source = {
    revision: 1 as const,
    files: [{ path: "app/main.ts", kind: "module" as const, bytes: encode.encode(text) }],
  };
  const assets = { revision: 1 as const, assets: [] };
  const derived = await deriveColdProjectFacts(
    { recordStore: { readCatalogRecords: () => new Map() }, source, assets, derivationContext },
    signal(),
  );
  const facts = derived.facts;
  const head = {
    sessionId: "session",
    walEpoch: "wal",
    seq: 0,
    projectId: facts.normalized.revision.normalizedProjectRevisionId,
  };
  const endpoint = {
    head,
    sourceManifestId: facts.source.manifest.manifestId,
    projectAssetManifestId: facts.assets.manifest.manifestId,
    normalizedProjectRevisionId: head.projectId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(endpoint);
  const accepted = acceptedProjectRevisionV3({
    admissionConfiguration: derivationContext.admissionConfiguration,
    revision: 3,
    ...endpoint,
    acceptedRevisionId,
    derivedManifestId: facts.normalized.manifest.manifestId,
    derivationAuthority: { kind: "derivation-context", derivationContextId: derivationContext.id },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: id("aa2_b3:") },
    }),
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
    authoredSites: {
      rosterId: deriveAuthoredSiteRoster(facts.derived, head).rosterId,
      lineageWitnessIds: [],
    },
  });
  const material: ColdAcceptedMaterial = {
    accepted,
    source: facts.source.source,
    assets: facts.assets.complete,
    normalized: facts.normalized,
  };
  const preparer = createColdProjectRevisionPreparer({
    readCatalogRecords: () => new Map(),
    accepted: () => accepted,
    async loadAccepted(selector) {
      const selected =
        selector.kind === "accepted-revision" ? selector.accepted.head : selector.endpoint.head;
      return selected.sessionId === head.sessionId &&
        selected.walEpoch === head.walEpoch &&
        selected.seq === head.seq &&
        selected.projectId === head.projectId
        ? { kind: "loaded", material }
        : { kind: "missing" };
    },
  });
  const contentHash = await sourceContentHash(source.files[0]!.bytes);
  const acknowledged = {
    attachmentId: "attachment",
    bindingIncarnation: 1,
    generation: 1,
    contentId: savedWorkspaceContentIdV2([{ canonicalPath: "app/main.ts", contentHash }], []),
  };
  const workspace = { ...acknowledged, bindingIncarnation: 2 };
  const gap = {
    kind: "native-reconciliation",
    workspaceRevision: {
      revision: 2,
      ref: workspace,
      watchCursors: [{ adapter: "test", cursor: "fresh:2:1" }],
      sources: [
        {
          canonicalPath: "app/main.ts",
          contentHash,
          bytes: source.files[0]!.bytes,
          scriptSnapshot: ts.ScriptSnapshot.fromString(text),
        },
      ],
      assets: [],
    },
    acceptedRevision: accepted,
    candidateKey: { head, workspace, derivationFingerprint: "cold" },
    contentAcknowledgement: {
      revision: 2,
      attachmentId: acknowledged.attachmentId,
      workspace: acknowledged,
      head,
      sources: [{ canonicalPath: "app/main.ts", contentHash, blobRef: "source:app/main.ts" }],
      assets: [],
      observationProof: { adapter: "test", cursor: "1" },
    },
    acknowledgedSources: [
      { canonicalPath: "app/main.ts", contentHash, bytes: source.files[0]!.bytes },
    ],
    acknowledgedAssets: [],
    acceptedAuthority: {
      revision: 3,
      cursor: {
        revision: 2,
        attachmentId: acknowledged.attachmentId,
        floor: { ...endpoint, acceptedRevisionId },
        tail: { ...endpoint, acceptedRevisionId },
        generation: 1,
      },
      transitions: [],
    },
    sourceObservation: {
      kind: "observation-gap",
      workspace,
      acknowledgementRevision: acknowledged,
      proof: { adapter: "test", cursor: "fresh:2:1" },
    },
    derivationContext,
  } as unknown as NativeReconciliationRequest;
  await expect(preparer.prepare(gap, signal())).resolves.toMatchObject({
    kind: "cold-required",
    reason: "observation-gap",
  });
  await expect(
    preparer.recover({ kind: "native-reconciliation", request: gap }, "observation-gap", signal()),
  ).resolves.toMatchObject({ kind: "recovered" });
  return { preparer, gap };
}

describe("recovered native observation gap authority", () => {
  it.each([
    { name: "import resolution", parserCompiler: "1" },
    { name: "parser/compiler and import resolution", parserCompiler: "2" },
  ])("refuses a successor under another $name", async ({ parserCompiler }) => {
    const { preparer, gap } = await recoveredGap();
    await expect(
      preparer.prepare({ ...gap, derivationContext: context("2", parserCompiler) }, signal()),
    ).resolves.toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system" }],
    });
  });

  it.each(["candidate", "evidence"] as const)(
    "requires fresh recovery after substituting %s",
    async (changed) => {
      const { preparer, gap } = await recoveredGap();
      const workspace =
        changed === "candidate"
          ? { ...gap.workspaceRevision.ref, generation: 2 }
          : gap.workspaceRevision.ref;
      const changedGap = {
        ...gap,
        derivationContext: context("2"),
        workspaceRevision: {
          ...gap.workspaceRevision,
          ref: workspace,
          watchCursors: [{ adapter: "test", cursor: "fresh:2:2" }],
        },
        candidateKey: { ...gap.candidateKey, workspace },
        sourceObservation: {
          ...gap.sourceObservation,
          workspace,
          proof: { adapter: "test", cursor: "fresh:2:2" },
        },
      } as NativeReconciliationRequest;
      await expect(preparer.prepare(changedGap, signal())).resolves.toMatchObject({
        kind: "cold-required",
        reason: "observation-gap",
      });
    },
  );
});
