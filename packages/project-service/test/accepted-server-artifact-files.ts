import {
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  acceptedServerArtifactPiecesOf,
  encodeAcceptedServerArtifact,
} from "@karst/app-host/publication";
import { hashCanonicalId } from "@karst/crypto";
import { uiPieceArtifact } from "../../app-host/test/fixtures/ui-artifact.js";
import type { ProjectPublishedFile } from "../src/publication-store.js";

const published = new Map<boolean, readonly ProjectPublishedFile[]>();

/**
 * A publication's accepted server artifact file and its piece files, with or without a UI plan, for
 * fixtures whose gateway reads only whether the publication carries one. Encoded once per kind.
 */
export function acceptedServerArtifactFiles(hasUiPlan: boolean): readonly ProjectPublishedFile[] {
  let files = published.get(hasUiPlan);
  if (files !== undefined) return files;
  const { uiArtifact, ...withoutPlan } = uiPieceArtifact("publication-fixture");
  const bytes = encodeAcceptedServerArtifact(
    hasUiPlan ? { ...withoutPlan, uiArtifact } : withoutPlan,
  );
  const decoder = new TextDecoder("utf-8", { fatal: true });
  files = Object.freeze([
    Object.freeze({
      storageKey: "server/accepted-artifact.json",
      servedPath: ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
      role: "server-artifact",
      encoding: "utf8",
      content: decoder.decode(bytes),
      digest: hashCanonicalId("b3:", bytes),
    }) as ProjectPublishedFile,
    ...acceptedServerArtifactPiecesOf(bytes).map((piece) => {
      const key = `server/pieces/${piece.id.replace(":", "-")}.json`;
      let content: string | undefined;
      try {
        content = decoder.decode(piece.bytes);
      } catch {
        /* binary piece */
      }
      return Object.freeze({
        storageKey: key,
        servedPath: `/__karst/internal/${key}`,
        role: "server-piece",
        ...(content === undefined
          ? { encoding: "base64", content: Buffer.from(piece.bytes).toString("base64") }
          : { encoding: "utf8", content }),
        digest: piece.id,
      }) as ProjectPublishedFile;
    }),
  ]);
  published.set(hasUiPlan, files);
  return files;
}
