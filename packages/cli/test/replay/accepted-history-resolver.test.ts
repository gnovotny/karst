import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SERVER_MODULE_EMITTER_ABI } from "@karst/authoring";
import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedServerArtifactPiecesOf,
  encodeAcceptedServerArtifact,
  type VersionArtifact,
} from "@karst/app-host";
import { describe, expect, it } from "vitest";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../../authoring/src/project-revision-codecs.js";
import { buildPartitionedVersionArtifact } from "../../../authoring/src/publish.js";
import { deriveProject } from "../../../authoring/src/project-derive.js";
import {
  NF_TEST_PROFILE,
  linkedServerOperationArtifact,
} from "../../../app-host/test/fixtures/nf.js";
import { issuedServerRecordOf } from "@karst/app-host/publication";

import {
  AcceptedHistoryResolutionError,
  createAcceptedHistoryResolver,
  resolveAcceptedHistory,
  resolveAcceptedHistoryForRequest,
  resolveAcceptedHistoryForVersion,
  type AcceptedHistoryLoadedRevision,
  type AcceptedHistoryReadPort,
  type AcceptedHistorySelector,
} from "../../src/replay/accepted-history-resolver.js";

function id<P extends string>(prefix: P, value: number): `${P}${string}` {
  return `${prefix}${value.toString(16).padStart(32, "0")}`;
}

const selector = (seq = 2): AcceptedHistorySelector =>
  Object.freeze({
    head: Object.freeze({
      sessionId: "session-replay",
      walEpoch: "epoch-replay",
      seq,
      projectId: id("npr2_b3:", seq + 100),
    }),
    acceptedRevisionId: id("apr2_b3:", seq),
    acceptedRecordId: id("aprr3_b3:", seq),
  });

function loaded(
  current = selector(),
  replayVersion?: string,
  replayArtifact?: VersionArtifact,
): AcceptedHistoryLoadedRevision {
  const correspondenceId = id("pci1_b3:", current.head.seq + 10);
  const acceptedTransitionId = id("apt3_b3:", current.head.seq + 11);
  const rosterId = id("b3:", current.head.seq + 12);
  const server =
    replayVersion === undefined
      ? undefined
      : (() => {
          // A copy, as storage returns it: the resolver decodes it instead of reusing the encoder's.
          const encoded = encodeAcceptedServerArtifact(
            replayArtifact ?? {
              v: replayVersion,
              tenantId: "tenant-replay",
              emitterAbi: SERVER_MODULE_EMITTER_ABI,
              routes: [],
              residue: [],
              nfProto: Uint8Array.of(86, 70, 82, 76, 83),
            },
          );
          const bytes = Uint8Array.from(encoded);
          return Object.freeze({
            contentId: hashCanonicalId("b3:", bytes),
            publication: Object.freeze({ bytes }),
            // Stored beside the artifact under their ids, as copies.
            pieces: acceptedServerArtifactPiecesOf(encoded).map((piece) => ({
              id: piece.id,
              bytes: Uint8Array.from(piece.bytes),
            })),
          });
        })();
  const deliveryIntent =
    server === undefined
      ? undefined
      : Object.freeze({
          revision: 4 as const,
          intentId: id("pdi4_b3:", current.head.seq + 20),
          head: current.head,
          sourceManifestId: id("sm1_b3:", current.head.seq + 30),
          projectAssetManifestId: id("pam1_b3:", current.head.seq + 40),
          content: {
            kind: "install-required" as const,
            expectedWorkspaceRevision: null,
          },
          normalizedProjectRevisionId: current.head.projectId,
          sourceTarget: Object.freeze({
            revision: 1 as const,
            head: current.head,
            acceptedRevisionId: current.acceptedRevisionId,
            acceptedTransitionId,
            rosterId,
            correspondenceId,
          }),
          clientArtifactId: id("b3:", 50),
          serverArtifactId: server.contentId,
          browserShellRuntimeId: id("b3:", 51),
          servingContractId: id("b3:", 52),
        });
  return {
    accepted: {
      revision: 3,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      acceptedRevisionId: current.acceptedRevisionId,
      acceptedRecordId: current.acceptedRecordId,
      head: current.head,
      sourceManifestId: deliveryIntent?.sourceManifestId ?? id("sm1_b3:", 30),
      projectAssetManifestId: deliveryIntent?.projectAssetManifestId ?? id("pam1_b3:", 40),
      derivedManifestId: id("dm2_b3:", 60),
      normalizedProjectRevisionId: current.head.projectId,
      derivationAuthority: {
        kind: "derivation-context",
        derivationContextId: id("dc1_b3:", 61),
      },
      admission: {} as never,
      authoredSites: {
        rosterId,
        correspondenceId,
        lineageWitnessIds: [],
      },
      clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
      serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
      ...(deliveryIntent === undefined ? {} : { deliveryIntentId: deliveryIntent.intentId }),
    },
    material: {
      source: { revision: 1, files: [] },
      assets: { revision: 1, assets: [] },
      assetRefs: [],
      normalized: {} as never,
      ...(deliveryIntent === undefined ? {} : { deliveryIntent }),
      sidecars:
        server === undefined
          ? []
          : [
              {
                kind: "artifact",
                id: server.contentId,
                bytes: server.publication.bytes,
              },
              ...server.pieces.map((piece) => ({ kind: "artifact" as const, ...piece })),
            ],
    },
  };
}

function history(
  current = selector(),
  replayVersion?: string,
  replayArtifact?: VersionArtifact,
): AcceptedHistoryReadPort {
  return {
    async loadAcceptedRevisionMaterial() {
      return loaded(current, replayVersion, replayArtifact);
    },
  };
}

describe("accepted-history resolver", () => {
  it("uses only the public verified-material loader", async () => {
    const source = readFileSync(
      fileURLToPath(new URL("../../src/replay/accepted-history-resolver.ts", import.meta.url)),
      "utf8",
    );
    const imports = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/gu),
      ...source.matchAll(/\bimport\s*["']([^"']+)["']/gu),
    ].map((match) => match[1]!);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(
        /(?:checkpoint|ops|wal|segments|rederive|workspace|project-derive|normalizer|compiler)/iu,
      );
    }
    const calls: unknown[] = [];
    const selected = selector();
    await resolveAcceptedHistory(
      {
        async loadAcceptedRevisionMaterial(request) {
          calls.push(request);
          return loaded(selected);
        },
      },
      selected,
    );
    expect(calls).toEqual([
      {
        acceptedRevisionId: selected.acceptedRevisionId,
        acceptedRecordId: selected.acceptedRecordId,
      },
    ]);
  });

  it("returns the exact final accepted value and retained style material", async () => {
    const value = loaded();
    const stylePublication = Object.freeze({
      acceptedStyleStateId: id("ass1_b3:", 70),
      objects: Object.freeze([]),
    });
    const resolved = await resolveAcceptedHistory(
      {
        async loadAcceptedRevisionMaterial() {
          return Object.freeze({
            accepted: value.accepted,
            material: Object.freeze({ ...value.material, stylePublication }),
          });
        },
      },
      selector(),
    );
    expect(resolved.accepted).toBe(value.accepted);
    expect(resolved.complete.stylePublication).toBe(stylePublication);
    expect(resolved.complete.artifacts).toEqual([]);
  });

  it("refuses a different full head or missing material", async () => {
    await expect(resolveAcceptedHistory(history(selector(1)), selector(2))).rejects.toMatchObject({
      code: "KST_REPLAY_SELECTOR_MISMATCH",
      reason: "selector-mismatch",
    });
    const value = loaded();
    await expect(
      resolveAcceptedHistory(
        {
          async loadAcceptedRevisionMaterial() {
            return { accepted: value.accepted } as AcceptedHistoryLoadedRevision;
          },
        },
        selector(),
      ),
    ).rejects.toMatchObject({
      code: "KST_REPLAY_SELECTOR_MISMATCH",
      reason: "selector-mismatch",
    });
  });

  it("refuses delivery material that differs from its accepted record", async () => {
    const value = loaded(selector(), "v-delivery");
    await expect(
      resolveAcceptedHistory(
        {
          async loadAcceptedRevisionMaterial() {
            return {
              ...value,
              material: {
                ...value.material,
                deliveryIntent: {
                  ...value.material.deliveryIntent!,
                  intentId: id("pdi4_b3:", 99),
                },
              },
            };
          },
        },
        selector(),
      ),
    ).rejects.toMatchObject({
      code: "KST_REPLAY_SELECTOR_MISMATCH",
      reason: "selector-mismatch",
    });
  });

  it.each(["missing-closure", "history-gap"])(
    "preserves public %s integrity diagnostics",
    async (reason) => {
      await expect(
        resolveAcceptedHistory(
          {
            async loadAcceptedRevisionMaterial() {
              throw Object.assign(new Error(reason), {
                code: "KST_HISTORY_INTEGRITY_FAILED",
                fault: "system",
                reason,
                repair: {
                  id: "report-system-fault",
                  params: { component: "accepted-history-integrity", reason, artifactId: "unit-a" },
                },
              });
            },
          },
          selector(),
        ),
      ).rejects.toMatchObject({
        code: "KST_HISTORY_INTEGRITY_FAILED",
        fault: "system",
        reason: "missing-object",
        repair: {
          id: "report-system-fault",
          params: { component: "accepted-history-integrity", reason, artifactId: "unit-a" },
        },
      });
    },
  );

  it("selects the full accepted occurrence from the activation of a request's version", async () => {
    const selected = selector(4);
    const resolved = await resolveAcceptedHistoryForRequest(
      history(selected),
      {
        servingVersionOf: async () => "v-selected-4",
        forVersion: async (v) => ({
          v,
          acceptedHead: selected.head,
          acceptedRevisionId: selected.acceptedRevisionId,
          acceptedRecordId: selected.acceptedRecordId,
        }),
      },
      "req-4",
    );
    expect(resolved.selector).toEqual(selected);
    expect(resolved.activation.v).toBe("v-selected-4");
  });

  it("resolves only the exact retained server artifact and version", async () => {
    const selected = selector(5);
    const activation = {
      v: "v-selected-5",
      acceptedHead: selected.head,
      acceptedRevisionId: selected.acceptedRevisionId,
      acceptedRecordId: selected.acceptedRecordId,
    };
    const resolved = await resolveAcceptedHistoryForVersion(
      history(selected, activation.v),
      {
        forVersion: async () => activation,
      },
      activation.v,
    );
    expect(resolved.artifact.v).toBe(activation.v);
    await expect(
      resolveAcceptedHistoryForVersion(
        history(selected, "v-other"),
        {
          forVersion: async () => activation,
        },
        activation.v,
      ),
    ).rejects.toMatchObject({
      code: "KST_REPLAY_SELECTOR_MISMATCH",
      reason: "selector-mismatch",
    });
  });

  it("reopens a retained artifact whose operation pins are artifact-level", async () => {
    const selected = selector(6);
    const pins = { activationId: "activation:replay", programId: "program:replay" };
    const artifact = await linkedServerOperationArtifact({
      v: "v-pinned-6",
      tenantId: "tenant-replay",
      functionName: "hello",
      pins,
    });
    const activation = {
      v: artifact.v,
      acceptedHead: selected.head,
      acceptedRevisionId: selected.acceptedRevisionId,
      acceptedRecordId: selected.acceptedRecordId,
    };
    // The fixture's server function is interpreted: the delivery intent names its record, and the
    // record and units are stored beside the artifact.
    const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
    const material: AcceptedHistoryReadPort = {
      async loadAcceptedRevisionMaterial() {
        const base = loaded(selected, artifact.v, artifact);
        const deliveryIntent = {
          ...base.material.deliveryIntent!,
          interpreted: {
            clientRecordId: null,
            serverRecordId: issued.id,
            unitIds: [...issued.units.keys()].sort(),
            partIds: [...issued.recordParts.keys()].sort(),
          },
        };
        const sidecars = [
          ...base.material.sidecars,
          { kind: "artifact" as const, id: issued.id, bytes: issued.recordBytes },
          ...[...issued.recordParts].map(([id, bytes]) => ({
            kind: "artifact" as const,
            id,
            bytes,
          })),
          ...[...issued.units].map(([unitId, bytes]) => ({
            kind: "artifact" as const,
            id: unitId,
            bytes,
          })),
        ];
        return {
          ...base,
          material: { ...base.material, deliveryIntent, sidecars },
        } as AcceptedHistoryLoadedRevision;
      },
    };
    const resolved = await resolveAcceptedHistoryForVersion(
      material,
      { forVersion: async () => activation },
      activation.v,
    );
    expect(resolved.artifact.operationPins).toEqual(pins);
    expect(resolved.artifact.serverOperations).toHaveLength(1);
    expect("pins" in (resolved.artifact.serverOperations![0]!.contract as object)).toBe(false);
  });

  it("refuses absent artifacts and does not load after an activation gap", async () => {
    const selected = selector(6);
    const activation = {
      v: "v-selected-6",
      acceptedHead: selected.head,
      acceptedRevisionId: selected.acceptedRevisionId,
      acceptedRecordId: selected.acceptedRecordId,
    };
    await expect(
      resolveAcceptedHistoryForVersion(
        history(selected),
        {
          forVersion: async () => activation,
        },
        activation.v,
      ),
    ).rejects.toMatchObject({
      code: "KST_REPLAY_SELECTOR_MISMATCH",
      fault: "system",
      reason: "selector-mismatch",
    });
    let loads = 0;
    await expect(
      resolveAcceptedHistoryForRequest(
        {
          async loadAcceptedRevisionMaterial() {
            loads += 1;
            return loaded();
          },
        },
        { servingVersionOf: async () => "v-unactivated", forVersion: async () => undefined },
        "req-gap",
      ),
    ).rejects.toMatchObject({ code: "KST_REPLAY_SELECTOR_NOT_FOUND", fault: "user", repair: null });
    expect(loads).toBe(0);
  });

  it("resolves the image's server NF record from the recorded record and units", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source:
          '"use server";\n"use interpreter";\nexport function read(args) { return args.value * 2; }\n',
      },
    ]);
    const carrier = project.files[0]!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: "tenant-replay",
      profile: NF_TEST_PROFILE,
      admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
      base: { imports: carrier.imports, modulePath: carrier.path },
    });
    const issued = issuedServerRecordOf(artifact.serverRecordId!)!;
    const serverBytes = encodeAcceptedServerArtifact(artifact);
    const serverId = hashCanonicalId("b3:", serverBytes);
    const unitIds = [...issued.units.keys()].sort();
    const selected = selector(7);
    const activation = {
      v: artifact.v,
      acceptedHead: selected.head,
      acceptedRevisionId: selected.acceptedRevisionId,
      acceptedRecordId: selected.acceptedRecordId,
    };
    const material = (
      options: { readonly omit?: string; readonly interpreted?: boolean } = {},
    ): AcceptedHistoryReadPort => ({
      async loadAcceptedRevisionMaterial() {
        const base = loaded(selected, "v-placeholder");
        const deliveryIntent = {
          ...base.material.deliveryIntent!,
          serverArtifactId: serverId,
          ...(options.interpreted === false
            ? {}
            : {
                interpreted: {
                  clientRecordId: null,
                  serverRecordId: issued.id,
                  unitIds,
                  partIds: [...issued.recordParts.keys()].sort(),
                },
              }),
        };
        const sidecars = [
          { kind: "artifact" as const, id: serverId, bytes: serverBytes },
          { kind: "artifact" as const, id: issued.id, bytes: issued.recordBytes },
          ...[...issued.recordParts].map(([id, bytes]) => ({
            kind: "artifact" as const,
            id,
            bytes,
          })),
          ...[...issued.units].map(([unitId, bytes]) => ({
            kind: "artifact" as const,
            id: unitId,
            bytes,
          })),
        ].filter((sidecar) => sidecar.id !== options.omit);
        return {
          ...base,
          material: { ...base.material, deliveryIntent, sidecars },
        } as AcceptedHistoryLoadedRevision;
      },
    });
    const activations = { forVersion: async () => activation };

    const resolved = await resolveAcceptedHistoryForVersion(material(), activations, artifact.v);
    expect(resolved.serverRecord?.id).toBe(issued.id);
    expect([...resolved.serverRecord!.units.keys()].sort()).toEqual(unitIds);

    // A unit the material lacks keeps its KST_HISTORY_INTEGRITY_FAILED and names it; an intent without the record refuses.
    await expect(
      resolveAcceptedHistoryForVersion(material({ omit: unitIds[0] }), activations, artifact.v),
    ).rejects.toMatchObject({
      code: "KST_HISTORY_INTEGRITY_FAILED",
      reason: "missing-object",
      repair: { params: { reason: "missing-closure", artifactId: unitIds[0] } },
    });
    await expect(
      resolveAcceptedHistoryForVersion(material({ interpreted: false }), activations, artifact.v),
    ).rejects.toMatchObject({ code: "KST_REPLAY_SELECTOR_MISMATCH", reason: "selector-mismatch" });
  });

  it("uses the same material port through both aliases", async () => {
    const publicHistory = history();
    expect(
      (await createAcceptedHistoryResolver(publicHistory).resolve(selector())).selector,
    ).toEqual(selector());
    expect((await resolveAcceptedHistory(publicHistory, selector())).selector).toEqual(selector());
    expect(AcceptedHistoryResolutionError).toBeDefined();
  });
});
