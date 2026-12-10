import { randomToken } from "@karst/crypto";
import { constants } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { OwnedDirectoryHandle } from "@karst/os";
import { nodeOwnedDirectory } from "@karst/os/node";
import { openArtifactDirectory } from "@karst/app-host/artifact-store";
import { SERVER_SUCCESSOR_FILE } from "@karst/app-host/production-host-boot";
import { canonicalPublicationJson } from "./publication-receipt.js";
import {
  decodeProductionDeployArtifact,
  encodeProductionDeployArtifact,
  productionDeployArtifactDigest,
  productionDeployReleaseImageId,
} from "@karst/app-host/production-deploy-artifact";
import { openProjectAcceptedHistoryReadOnly } from "./accepted-history-read-only.js";
import {
  publicationAtReadOnly,
  type BoundProjectPublication,
  type ProjectPublicationActivationSelector,
} from "./publication-store.js";
import {
  bindProductionHostActivationInput,
  canonicalShapesForPublishedProject,
  openProductionHostActivationPublisher,
  productionHostActivationFault,
  productionHostSourceOnlyArtifact,
} from "./production-host-activation.js";

export interface ProductionTenantPublicationInput {
  readonly projectRoot: string;
  readonly tenantId: string;
  readonly selector: ProjectPublicationActivationSelector;
  readonly credentialPath: string;
  readonly targetModuleExecutorAbi: string;
  readonly generation: number;
  readonly outputDirectory: string;
}

export interface ProductionTenantPublicationOutput {
  readonly versionId: string;
  readonly publicationRef: string;
  readonly artifactDigest: `b3:${string}`;
  readonly releaseImageId: string;
  readonly artifactPath: string;
  readonly bootPath: string;
}

async function createDurableFile(
  directory: OwnedDirectoryHandle,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const handle = await nodeOwnedDirectory.open(
    directory,
    name,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Materialize one deploy input from the exact accepted record the selector names, built from a
 * read-only open of the project's accepted history. The open holds the project mutation lease, so
 * it refuses while a service process runs on the project.
 */
export async function publishProductionTenantDeployment(
  input: ProductionTenantPublicationInput,
): Promise<ProductionTenantPublicationOutput> {
  refuseMalformedTenantInput(input);
  const projectRoot = resolve(input.projectRoot);
  try {
    await (await openArtifactDirectory(projectRoot)).close();
  } catch {
    throw productionHostActivationFault(
      "artifact-path-refused",
      "tenant publisher project root is not exact",
    );
  }
  const history = await openProjectAcceptedHistoryReadOnly({
    root: projectRoot,
    karstDirectory: join(projectRoot, ".karst"),
  });
  let publication: BoundProjectPublication;
  try {
    publication = await publicationAtReadOnly(history, input.selector);
  } catch (error) {
    throw productionHostActivationFault(
      "missing-durable-publication",
      `accepted history holds no exact tenant publication: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    await history.close();
  }
  return writeProductionTenantDeployment(input, publication);
}

function refuseMalformedTenantInput(
  input: Omit<ProductionTenantPublicationInput, "projectRoot">,
): void {
  if (
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(input.tenantId) ||
    typeof input.targetModuleExecutorAbi !== "string" ||
    input.targetModuleExecutorAbi.length === 0 ||
    !Number.isSafeInteger(input.generation) ||
    input.generation < 1
  ) {
    throw productionHostActivationFault(
      "malformed-activation-shape",
      "tenant deploy publisher input is invalid",
    );
  }
}

/** Seal and write the deploy input of `publication`, the accepted record `input.selector` names. */
export async function writeProductionTenantDeployment(
  input: Omit<ProductionTenantPublicationInput, "projectRoot">,
  publication: BoundProjectPublication,
): Promise<ProductionTenantPublicationOutput> {
  refuseMalformedTenantInput(input);
  const activated = Object.freeze({ publication, selector: input.selector });
  const artifact = productionHostSourceOnlyArtifact(publication, input.tenantId);
  const artifactBytes = encodeProductionDeployArtifact(artifact);
  const artifactDigest = productionDeployArtifactDigest(artifactBytes);
  const stagedArtifact = decodeProductionDeployArtifact(
    JSON.parse(Buffer.from(artifactBytes).toString("utf8")) as unknown,
  );
  const releaseImageId = await productionDeployReleaseImageId(
    stagedArtifact,
    input.targetModuleExecutorAbi,
  );
  const manifest = Object.freeze({
    publicationRef: publication.receipt.publicationRef,
    acceptedVersionId: publication.receipt.versionId,
    acceptedHead: activated.selector.head,
    acceptedRevisionId: activated.selector.acceptedRevisionId,
    acceptedRecordId: activated.selector.acceptedRecordId,
  });
  const bound = await bindProductionHostActivationInput({
    activation: activated,
    candidateManifest: manifest,
    processTenantId: input.tenantId,
    omitClientFiles: false,
    processModuleId: publication.receipt.versionId,
    canonicalShapes: canonicalShapesForPublishedProject(publication),
    launch: Object.freeze({
      token: randomToken(16, "hex"),
      generation: input.generation,
      manifestDigest: releaseImageId,
    }),
    targetModuleExecutorAbi: input.targetModuleExecutorAbi,
    publisher: openProductionHostActivationPublisher(input.credentialPath),
  });
  if (
    bound.bootEnvelope.payload.publication.artifactDigest !== artifactDigest ||
    bound.bootEnvelope.payload.publication.publicationRef !== publication.receipt.publicationRef ||
    bound.bootEnvelope.payload.publication.publicationDigest !==
      publication.material.publicationDigest ||
    bound.bootEnvelope.payload.publication.releaseImageId !== releaseImageId ||
    bound.releaseImageId !== releaseImageId ||
    (bound.serverSuccessorBytes === undefined) !==
      (bound.bootEnvelope.payload.publication.serverSuccessorDigest === undefined)
  ) {
    throw productionHostActivationFault(
      "durable-identity-mismatch",
      `sealed ReleaseImage ${bound.releaseImageId} differs from staged ${releaseImageId}`,
    );
  }

  const output = resolve(input.outputDirectory);
  const artifactPath = join(output, "artifact.json");
  const bootPath = join(output, "BOOT.json");
  const outputParent = await openArtifactDirectory(dirname(output));
  try {
    await mkdir(nodeOwnedDirectory.pathWithin(outputParent, basename(output)), { mode: 0o700 });
    const directory = await nodeOwnedDirectory.open(
      outputParent,
      basename(output),
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await createDurableFile(directory, "artifact.json", artifactBytes);
      await createDurableFile(
        directory,
        "BOOT.json",
        Buffer.from(`${canonicalPublicationJson(bound.bootEnvelope)}\n`, "utf8"),
      );
      await createDurableFile(
        directory,
        "publication.json",
        Buffer.from(
          `${canonicalPublicationJson({
            revision: 2,
            versionId: publication.receipt.versionId,
            publicationRef: publication.receipt.publicationRef,
            publicationDigest: publication.material.publicationDigest,
            artifactDigest,
            releaseImageId,
            ...(bound.bootEnvelope.payload.publication.serverSuccessorDigest === undefined
              ? {}
              : {
                  serverSuccessorDigest:
                    bound.bootEnvelope.payload.publication.serverSuccessorDigest,
                }),
          })}\n`,
          "utf8",
        ),
      );
      // The server NF record's complete successor message: a staged host
      // boots from it, bound to the signed digest, without the issuer process.
      if (bound.serverSuccessorBytes !== undefined) {
        await createDurableFile(directory, SERVER_SUCCESSOR_FILE, bound.serverSuccessorBytes);
      }
      await directory.sync();
    } finally {
      await directory.close();
    }
    await outputParent.sync();
  } finally {
    await outputParent.close();
  }
  return Object.freeze({
    versionId: publication.receipt.versionId,
    publicationRef: publication.receipt.publicationRef,
    artifactDigest,
    releaseImageId,
    artifactPath,
    bootPath,
  });
}
