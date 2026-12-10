import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION,
  AcceptedServerArtifactAdmissionError,
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
} from "../src/accepted-artifact-codec.js";
import { admitPreviewArtifact, type VersionArtifact } from "../src/artifact.js";
import { serializeServedArtifactLayout } from "../src/artifact-image.js";

/**
 * Golden corpus of accepted server artifacts: the guard for the codec revision rule
 * (`docs/specs/client-delivery.md`, Server artifact and deploy wire). Decoding accepted bytes does
 * not run admission, so a build that tightens admission would serve an artifact an older build
 * admitted unless the codec revision is bumped. Each stored case is the bytes and pieces an earlier
 * encode produced; the test decodes them and runs admission over the result. A tightening that
 * refuses a stored case fails here until `ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION` is bumped and
 * the fixture regenerated, which re-encodes every case under the new rules (so a case the new
 * rules refuse fails the regeneration instead of being kept).
 *
 * Regenerate after a revision bump or a deliberate change to the builders:
 *   KARST_REGENERATE_ACCEPTED_ARTIFACTS=1 pnpm exec vitest run packages/app-host/test/accepted-artifacts-corpus.test.ts
 * A run without the variable leaves the fixture unchanged.
 */

const FIXTURE = fileURLToPath(
  new URL("./fixtures/accepted-artifacts-admitted.json", import.meta.url),
);

/**
 * The admission stages the corpus reaches, from `ownArtifact` and `admitPreviewArtifactUntimed`
 * (`admitLegacyResidueVehicle`, `admitAssets`, `admitEntities`, `admitServerTableEntities`,
 * `admitServerCollectionFacts`, `admitArgsSchemas`, `admitProjectionDescriptors`,
 * `admitServerOperations` by phase) and the serving-layout serialization of `admittedArtifact`.
 */
const STAGES = [
  "envelope-field-set",
  "carrier",
  "server-modules",
  "server-module-facts",
  "server-packages",
  "server-table-entities-shape",
  "server-collection-facts-shape",
  "native-data-bytes",
  "ui-bytes",
  "file-pages",
  "http-entries",
  "legacy-residue",
  "assets",
  "entities",
  "server-table-entities",
  "server-collection-facts",
  "args-schema",
  "projection-descriptors",
  "operations-shape",
  "operations-decode",
  "operations-identity",
  "operations-set",
  "operations-rederive",
  "serving-layout",
] as const;

interface AdmittedCase {
  readonly name: string;
  readonly expect: "admit";
  readonly stages: readonly string[];
  readonly bytes: string;
  readonly pieces: readonly { readonly id: string; readonly bytes: string }[];
}

interface RefusedCase {
  readonly name: string;
  readonly expect: "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED";
  readonly reason: "legacy-residue" | "legacy-residue-handler";
  readonly artifact: Record<string, unknown> & { readonly nfProto: string };
}

interface Corpus {
  readonly revision: number;
  readonly cases: readonly (AdmittedCase | RefusedCase)[];
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

async function generate(): Promise<Corpus> {
  const { acceptedCorpusBuilds, refusedCorpusBuilds } =
    await import("./fixtures/accepted-artifact-corpus.js");
  const cases: (AdmittedCase | RefusedCase)[] = [];
  for (const build of await acceptedCorpusBuilds()) {
    for (const stage of build.stages) {
      if (!(STAGES as readonly string[]).includes(stage))
        throw new Error(`case ${build.name} names unknown stage ${stage}`);
    }
    const bytes = encodeAcceptedServerArtifact(build.artifact);
    const pieces = [...acceptedServerArtifactPiecesOf(bytes)].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
    cases.push({
      name: build.name,
      expect: "admit",
      stages: build.stages,
      bytes: b64(bytes),
      pieces: pieces.map((piece) => ({ id: piece.id, bytes: b64(piece.bytes) })),
    });
  }
  for (const build of refusedCorpusBuilds()) {
    cases.push({
      name: build.name,
      expect: "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
      reason: build.reason,
      artifact: { ...build.artifact, nfProto: b64(build.artifact.nfProto) },
    });
  }
  return { revision: ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION, cases };
}

function stored(): Corpus {
  return JSON.parse(readFileSync(FIXTURE, "utf8")) as Corpus;
}

if (process.env.KARST_REGENERATE_ACCEPTED_ARTIFACTS === "1") {
  const corpus = await generate();
  const lines = corpus.cases.map((entry) => `    ${JSON.stringify(entry)}`);
  writeFileSync(
    FIXTURE,
    `{\n  "revision": ${corpus.revision},\n  "cases": [\n${lines.join(",\n")}\n  ]\n}\n`,
  );
}

describe("accepted server artifact corpus", () => {
  it("is stored under the current codec revision; bump the revision and regenerate together", () => {
    expect(stored().revision).toBe(ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION);
  });

  it("reaches every admission stage", () => {
    const reached = new Set(
      stored().cases.flatMap((entry) => (entry.expect === "admit" ? entry.stages : [])),
    );
    expect([...reached].sort()).toEqual([...STAGES].sort());
  });

  const admitted = stored().cases.filter(
    (entry): entry is AdmittedCase => entry.expect === "admit",
  );

  it.each(admitted.map((entry) => [entry.name, entry] as const))(
    "still admits stored case %s",
    (_name, entry) => {
      const bytes = unb64(entry.bytes);
      const source = acceptedServerArtifactPieceSource(
        entry.pieces.map((piece) => ({ id: piece.id, bytes: unb64(piece.bytes) })),
      );
      const decoded = decodeAcceptedServerArtifact(bytes, source);
      expect(admitPreviewArtifact(decoded)).toEqual([]);
      expect(() => serializeServedArtifactLayout(decoded)).not.toThrow();
    },
  );

  const refused = stored().cases.filter(
    (entry): entry is RefusedCase => entry.expect === "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
  );

  it("covers KST_LEGACY_RESIDUE_ARTIFACT_REFUSED both ways: both retired spellings refuse and their near misses admit", () => {
    expect(refused.map((entry) => entry.reason).sort()).toEqual([
      "legacy-residue",
      "legacy-residue-handler",
    ]);
    expect(admitted.map((entry) => entry.name)).toContain("residue-near-miss");
  });

  it.each(refused.map((entry) => [entry.name, entry] as const))(
    "refuses stored case %s with KST_LEGACY_RESIDUE_ARTIFACT_REFUSED at encode",
    (_name, entry) => {
      const artifact = { ...entry.artifact, nfProto: unb64(entry.artifact.nfProto) };
      const failures = admitPreviewArtifact(artifact as unknown as VersionArtifact);
      expect(failures.map((failure) => failure.code)).toEqual([
        "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED",
      ]);
      let thrown: unknown;
      try {
        encodeAcceptedServerArtifact(artifact as unknown as VersionArtifact);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AcceptedServerArtifactAdmissionError);
      expect(
        (thrown as AcceptedServerArtifactAdmissionError).failures.map((failure) =>
          failure.code === "KST_LEGACY_RESIDUE_ARTIFACT_REFUSED"
            ? failure.repair.params.reason
            : failure.code,
        ),
      ).toEqual([entry.reason]);
    },
  );
});
