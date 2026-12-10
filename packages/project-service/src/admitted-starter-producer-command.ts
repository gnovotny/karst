#!/usr/bin/env node
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashCanonicalId } from "@karst/crypto";
import { asReleaseImageId } from "@karst/atlas";
import {
  BOUNDED_SERVER_NF_PROFILE,
  createProjectAdmissionPolicyV1,
  createProjectAuthoringSessionFifo,
  disposeProjectAuthoringAttemptsV1,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import {
  browserBundlerProviderFor,
  browserClassScannerProviderFor,
  browserCssTransformProviderFor,
  closeBrowserWasmProviders,
} from "@karst/browser-runtime/providers";
import {
  installStarterBuildWorkers,
  starterBuildScriptLauncher,
} from "@karst/browser-runtime/starter-build-workers";
import { createStarterHistory, closeStarterHistory } from "./admitted-starter-history.js";
import { createProjectCatalogServing } from "./catalog-serving.js";
import {
  admissionConfigurationForConfiguration,
  admissionConfirmationsForConfiguration,
  autoRepairForConfiguration,
  autoReprintForConfiguration,
  candidateDiscoveryModeForConfiguration,
  nativeFilesystemForConfiguration,
  entryModuleForConfiguration,
  admittedTypeCheckerForConfiguration,
  KARST_CONFIGURATION_FILENAME,
} from "./definition.js";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { diskFileStore } from "@karst/dependencies/files-node";
import { createInstalledCheckerSelectionOwnerV1 } from "./installed-checker-selection.js";
import { installedKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import { readReleaseMetadataV1, readRunningReleaseV1 } from "./running-release.js";
import {
  createProjectAuthoringHostV2,
  type ProjectAuthoringHostV2,
} from "./project-authoring-host.js";
import { createFinalProjectPublicationBuilderV2 } from "./project-delivery-materializer.js";
import { validateProjectRoot } from "./project-root.js";
import { readProjectDependencies, runningReleaseDependencies } from "./project-dependencies.js";
import {
  createProjectSessionAuthorities,
  projectBaseDerivationContextV1,
} from "./session-authorities.js";
import {
  projectOpeningContent,
  readProjectOpening,
  requireNoSourceFolders,
} from "./source-mode.js";
import { withProjectDependencyFiles } from "./dependency-files.js";
import { installStarterPackages } from "./dependency-browser-runtime.js";

/**
 * Write the starter's analysis snapshot and refuse the build unless the stored snapshot binds
 * the accepted record's derivation context and holds the normalization and the server-analysis
 * frame, naming the part that is missing. The starter's inputs are fixed, so a refusal here is a
 * release defect, not a project state.
 */
async function writeStarterAnalysisSnapshot(
  host: Pick<ProjectAuthoringHostV2, "flushAnalysisSnapshot">,
  history: Pick<NativeAcceptedProjectHistory, "accepted" | "loadAnalysisSnapshot">,
): Promise<void> {
  const refuse = (part: string): never => {
    throw new Error(`starter analysis snapshot: ${part}`);
  };
  const flushed = await host.flushAnalysisSnapshot();
  if (flushed.kind === "skipped") refuse(`not built (${flushed.reason})`);
  if (flushed.kind !== "written") refuse(`write ${flushed.kind}`);
  const accepted = history.accepted() ?? refuse("no accepted revision");
  const stored = await history.loadAnalysisSnapshot({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (stored.kind !== "loaded") return refuse(`stored snapshot ${stored.kind}`);
  if (stored.snapshot.derivationContextId !== accepted.derivationAuthority.derivationContextId)
    refuse("binds another derivation context");
  // Absent when normalization did not issue a file (`projectNormalizationSnapshotV1`).
  if (stored.snapshot.normalization === undefined) refuse("normalization absent");
  if (stored.snapshot.serverAnalysisFrame === undefined) refuse("server-analysis frame absent");
}

/** Compile, gate and retain the starter's serving closure without launching the application. */
export async function compileAdmittedStarter(
  projectRoot: string,
  historyRoot: string,
  imageVersion: string,
): Promise<void> {
  const project = await validateProjectRoot(projectRoot, fs);
  if (nativeFilesystemForConfiguration(project.configuration))
    throw new TypeError("starter must be history-sourced");
  requireNoSourceFolders(project, undefined, true);
  const opening = await readProjectOpening(project);
  const dependencies = await readProjectDependencies({
    files: diskFileStore(),
    root: resolve(projectRoot),
    release: runningReleaseDependencies(readReleaseMetadataV1()),
  });
  const profile = readValidatedBrowserRuntimeProfile();
  if (profile === undefined || profile.imageVersion !== imageVersion)
    throw new TypeError("starter requires its selected image profile");
  const history = createStarterHistory(historyRoot, imageVersion, opening.contentHash);
  const closeWorkers = installStarterBuildWorkers(profile);
  let host: ReturnType<typeof createProjectAuthoringHostV2> | undefined;
  let installedChecker: ReturnType<typeof createInstalledCheckerSelectionOwnerV1> | undefined;
  try {
    const recovered = await history.recover();
    if (recovered.kind !== "recovered" || history.accepted() !== null)
      throw new Error("starter history is not empty");
    const runtime = installedKarstRuntimeAuthority(dependencies);
    const serving = createProjectCatalogServing();
    // Image production smoke-tests every wasm substitute, used or not by this starter.
    await Promise.all([
      browserClassScannerProviderFor(profile),
      browserCssTransformProviderFor(profile),
      browserBundlerProviderFor(profile),
    ]);
    const authorities = await createProjectSessionAuthorities(
      projectRoot,
      runtime,
      serving.servingProjection,
      undefined,
      undefined,
      dependencies,
    );
    // The browser runtime's default checker, so the service process selects this starter's exact context.
    installedChecker = createInstalledCheckerSelectionOwnerV1(
      authorities.projectDependencies,
      serving.servingProjection,
      {
        checker: admittedTypeCheckerForConfiguration(
          project.configuration,
          "browser-runtime",
          join(projectRoot, KARST_CONFIGURATION_FILENAME),
        ),
        editorTypings: false,
        launcher: starterBuildScriptLauncher,
      },
    );
    const candidateDiscovery = candidateDiscoveryModeForConfiguration(project.configuration);
    const base = projectBaseDerivationContextV1(
      authorities,
      candidateDiscovery,
      undefined,
      admissionConfigurationForConfiguration(project.configuration, "browser-runtime"),
    );
    const context = installedChecker.select(base).context;
    host = createProjectAuthoringHostV2({
      session: createProjectAuthoringSessionFifo(),
      history,
      authorities: {
        ...authorities,
        clientEcosystemBuilder: authorities.clientEcosystemBuilderFor(),
        createCheckerBackend: installedChecker.backendSelector,
      },
      producers: {
        projectId: ".",
        activationId: hashCanonicalId("b3:", new TextEncoder().encode("project-activation-v1\0.")),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: entryModuleForConfiguration(project.configuration),
        contextMode: "explicit-browser",
        helmRoot: true,
        clientPorts: {
          publish: async (modules) => ({
            imageId: asReleaseImageId(
              hashCanonicalId(
                "b3:",
                new TextEncoder().encode(modules.map((module) => module.hash).join("\0")),
              ),
            ),
          }),
        },
      },
      style: {
        ...authorities.finalStyle,
        candidateDiscovery,
        provenance: { origin: "session", generationTier: "workspace-author" },
      },
      policy: createProjectAdmissionPolicyV1({
        confirmations: admissionConfirmationsForConfiguration(project.configuration),
      }),
      autoRepair: autoRepairForConfiguration(project.configuration),
      autoReprint: autoReprintForConfiguration(project.configuration),
      delivery: {
        publication: createFinalProjectPublicationBuilderV2({
          authorities: async () => authorities,
          installedRuntimeAuthority: runtime,
        }),
        workspacePrecondition: () => ({ kind: "absent" }),
      },
    });
    const signal = new AbortController().signal;
    const content = projectOpeningContent(opening);
    const assessed = await host.authoring.assess(
      {
        kind: "project-opening",
        source: await withProjectDependencyFiles(project.root, content.source),
        assets: content.assets,
        derivationContext: context,
      },
      signal,
    );
    if (assessed.kind !== "ready")
      throw new Error(
        `starter compilation failed: ${JSON.stringify(assessed, (key, value) =>
          key === "work" ? undefined : value,
        )}`,
      );
    const committed = await host.authoring.commit(assessed.candidate, undefined, signal, "opening");
    if (committed.kind !== "accepted")
      throw new Error(
        `starter admission failed: ${JSON.stringify(committed, (key, value) =>
          key === "work" ? undefined : value,
        )}`,
      );
    if (committed.accepted.head.seq !== 0)
      throw new Error("starter admission is not sequence zero");
    // A session opens the shipped history as a restart: it restores this snapshot instead of
    // normalizing and checking the starter again, which needs TypeScript before serving.
    await writeStarterAnalysisSnapshot(host, history);
  } finally {
    try {
      if (host !== undefined) await disposeProjectAuthoringAttemptsV1(host.authoring);
    } finally {
      try {
        await installedChecker?.close();
      } finally {
        try {
          await closeBrowserWasmProviders();
          await closeWorkers();
        } finally {
          await closeStarterHistory(historyRoot, history);
        }
      }
    }
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const fail = (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  };
  const args = process.argv.slice(2);
  // The bundle builder's step before compiling a starter that declares packages: the root is a
  // writable copy of the image's starter, and this step alone may reach the registry.
  if (args[0] === "--install-packages") {
    const [, rootFlag, projectRoot, ...rest] = args;
    if (rootFlag !== "--project-root" || !projectRoot || rest.length !== 0)
      throw new TypeError("starter packages: expected --install-packages --project-root <path>");
    const profile = readValidatedBrowserRuntimeProfile();
    const release = runningReleaseDependencies(readRunningReleaseV1());
    if (profile === undefined || release === null)
      throw new TypeError("starter packages require the image profile and its release");
    installStarterPackages({ root: projectRoot, profile, release }).catch(fail);
  } else {
    const [rootFlag, projectRoot, historyFlag, historyRoot, versionFlag, imageVersion, ...rest] =
      args;
    if (
      rootFlag !== "--project-root" ||
      !projectRoot ||
      historyFlag !== "--history-root" ||
      !historyRoot ||
      versionFlag !== "--image-version" ||
      !imageVersion ||
      rest.length !== 0
    ) {
      throw new TypeError(
        "starter compiler: expected --project-root <path> --history-root <path> --image-version <version>",
      );
    }
    compileAdmittedStarter(projectRoot, historyRoot, imageVersion).catch(fail);
  }
}
