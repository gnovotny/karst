import { join } from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { hashCanonicalId } from "@karst/crypto";
import {
  BOUNDED_SERVER_NF_PROFILE,
  createProjectAdmissionPolicyV1,
  createProjectAuthoringSessionFifo,
  disposeProjectAuthoringAttemptsV1,
  openFileAcceptedProjectHistory,
  sameAdmissionConfigurationV1,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";
import {
  captureProjectWorkspace,
  openProjectSourceStores,
  type CapturedProjectWorkspace,
  type ProjectSourceStores,
} from "./bootstrap.js";
import {
  admissionConfirmationsForConfiguration,
  admissionConfigurationForConfiguration,
  autoRepairForConfiguration,
  autoReprintForConfiguration,
  candidateDiscoveryModeForConfiguration,
  nativeFilesystemForConfiguration,
  entryModuleForConfiguration,
  admittedTypeCheckerForConfiguration,
  KARST_CONFIGURATION_FILENAME,
} from "./definition.js";
import { createInstalledCheckerSelectionOwnerV1 } from "./installed-checker-selection.js";
import { LIBRARY_CHANGE_UNKNOWN, upgradeOriginV1 } from "./startup-admission.js";
import {
  installedKarstRuntimeAuthority,
  type InstalledKarstRuntimeAuthority,
} from "./installed-runtime-authority.js";
import { verifyProjectMutationLease, type ProjectMutationLease } from "./mutation-lease.js";
import { startProjectWorkspaceCoordinator } from "./paused-binding.js";
import { createProjectAuthoringHostV2 } from "./project-authoring-host.js";
import { createFinalProjectPublicationBuilderV2 } from "./project-delivery-materializer.js";
import { createProjectCatalogServing } from "./catalog-serving.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import { readRunningReleaseV1 } from "./running-release.js";
import {
  clientImageIdOf,
  readProjectDependencies,
  runningReleaseDependencies,
  type ProjectDependencies,
} from "./project-dependencies.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import {
  acceptedLibraryLinkDiffersV1,
  createProjectSessionAuthorities,
  projectBaseDerivationContextV1,
} from "./session-authorities.js";
import {
  projectPublicationApplicationPlan,
  retainedProjectPublicationFromAcceptedRevision,
} from "./publication-store.js";
import { acknowledgeUpgradedProjectSource } from "./project-upgrade-source.js";
import { sameProjectDependencyFiles, withProjectDependencyFiles } from "./dependency-files.js";
import { HistoryStateError } from "./project-history-diagnostics.js";
import { requireProjectSourceMode } from "./source-mode.js";

function requireOutcome(attempt: { readonly kind: string }, expected: string, stage: string): void {
  if (attempt.kind !== expected)
    throw new Error(
      `${stage}: ${JSON.stringify(attempt, (key, value) =>
        key === "work" || key === "candidate" ? undefined : value,
      )}`,
    );
}

/** Runs under the CLI's mutation lease after the old dependency epoch has ended. */
/**
 * `karst upgrade`'s successor origin: a start's, with the dependency files the upgrade wrote
 * counted as Karst's update.
 */
export function releaseUpgradeOriginV1(
  candidate: Parameters<typeof upgradeOriginV1>[0],
  change: {
    readonly contextChanged: boolean;
    readonly dependenciesChanged: boolean;
    readonly configurationChanged: boolean;
    readonly libraryChanged: boolean;
  },
): ReturnType<typeof upgradeOriginV1> {
  return upgradeOriginV1(candidate, {
    contextChanged: change.contextChanged || change.dependenciesChanged,
    configurationChanged: change.configurationChanged,
    libraryChanged: change.libraryChanged,
  });
}

export async function readmitProjectUnderInstalledRelease(
  project: ValidatedProjectRoot,
  lease: ProjectMutationLease,
  supplied: {
    readonly dependencies?: ProjectDependencies;
    readonly runtime?: InstalledKarstRuntimeAuthority;
  } = {},
): Promise<void> {
  await verifyProjectMutationLease(project, lease);
  const historyRoot = join(project.karstDirectory, "state", "accepted-history");
  if (!existsSync(historyRoot) || readdirSync(historyRoot).length === 0) return;
  const dependencies =
    supplied.dependencies ??
    (await readProjectDependencies({
      files: diskFileStore(),
      root: project.root,
      release: runningReleaseDependencies(readRunningReleaseV1()),
    }));
  const runtime = supplied.runtime ?? installedKarstRuntimeAuthority(dependencies);
  const serving = createProjectCatalogServing();
  const authorities = await createProjectSessionAuthorities(
    project.root,
    runtime,
    serving.servingProjection,
    undefined,
    undefined,
    dependencies,
  );
  // The source-mode check below refuses a configuration that disagrees with the recorded mode;
  // a history-sourced project gets no editor typings.
  const runtimeProfile =
    authorities.finalDerivation.serverModuleContextMode === "explicit-browser"
      ? ("browser-runtime" as const)
      : ("native" as const);
  const selection = createInstalledCheckerSelectionOwnerV1(
    authorities.projectDependencies,
    serving.servingProjection,
    {
      checker: admittedTypeCheckerForConfiguration(
        project.configuration,
        runtimeProfile,
        join(project.root, KARST_CONFIGURATION_FILENAME),
      ),
      editorTypings: nativeFilesystemForConfiguration(project.configuration),
    },
  );
  let history: NativeAcceptedProjectHistory | undefined;
  let stores: Awaited<ReturnType<typeof openProjectSourceStores>> | undefined;
  let host: ReturnType<typeof createProjectAuthoringHostV2> | undefined;
  let workspace: Awaited<ReturnType<typeof startProjectWorkspaceCoordinator>> | undefined;
  try {
    history = openFileAcceptedProjectHistory(historyRoot).history;
    requireProjectSourceMode(project, history.nativeFilesystem);
    // The recorded mode selects the source, never the folder's presence.
    const historySourced = history.nativeFilesystem === false;
    requireOutcome(await history.recover(), "recovered", "accepted history recovery");
    if ((await history.readViewSelection()).mode === "historical") {
      throw new HistoryStateError(
        "historical-mode",
        "Return to latest before upgrading the project.",
      );
    }
    const previous = history.accepted();
    // A created project with no accepted revision will open normally with this release.
    if (previous === null) return;
    // A folder-sourced project re-captures the folder, which may hold saves
    // that were never accepted; a history-sourced one has only its accepted head.
    let folder:
      | { readonly stores: ProjectSourceStores; readonly capture: CapturedProjectWorkspace }
      | undefined;
    if (!historySourced) {
      stores = await openProjectSourceStores(project);
      folder = { stores, capture: await captureProjectWorkspace(project, stores) };
    }
    const candidateDiscovery = candidateDiscoveryModeForConfiguration(project.configuration);
    const authoring = Object.freeze({
      autoRepair: autoRepairForConfiguration(project.configuration),
      autoReprint: autoReprintForConfiguration(project.configuration),
    });
    const base = projectBaseDerivationContextV1(
      authorities,
      candidateDiscovery,
      authoring,
      admissionConfigurationForConfiguration(project.configuration, runtimeProfile),
    );
    const context = selection.select(base).context;
    const predecessor = await history.loadAcceptedRevision(previous);
    if (predecessor.kind !== "loaded" || predecessor.material.deliveryIntent === undefined) {
      throw new Error("release upgrade cannot load its predecessor publication");
    }
    const upgradeSource = folder?.capture ?? predecessor.material;
    // `karst upgrade` changed package.json and the lockfile on disk: the upgraded revision
    // records the folder's dependency files, in both source modes.
    const upgradeFiles = await withProjectDependencyFiles(project.root, upgradeSource.source);
    const dependenciesChanged = !sameProjectDependencyFiles(
      upgradeFiles.dependencies ?? [],
      predecessor.material.source.dependencies ?? [],
    );
    const retained = await retainedProjectPublicationFromAcceptedRevision({
      loaded: predecessor,
      intent: predecessor.material.deliveryIntent,
    });
    const releaseUpgradePredecessor = projectPublicationApplicationPlan(retained);
    const publication = createFinalProjectPublicationBuilderV2({
      authorities: async () => authorities,
      installedRuntimeAuthority: runtime,
    });
    host = createProjectAuthoringHostV2({
      session: createProjectAuthoringSessionFifo(),
      history,
      authorities: {
        ...authorities,
        clientEcosystemBuilder: authorities.clientEcosystemBuilderFor(),
        createCheckerBackend: selection.backendSelector,
      },
      producers: {
        projectId: ".",
        activationId: hashCanonicalId("b3:", new TextEncoder().encode("project-activation-v1\0.")),
        linkedProfile: BOUNDED_SERVER_NF_PROFILE,
        preferredModule: entryModuleForConfiguration(project.configuration),
        ...(authorities.finalDerivation.serverModuleContextMode === undefined
          ? {}
          : {
              contextMode: authorities.finalDerivation.serverModuleContextMode,
            }),
        clientPorts: {
          publish: async (modules) => ({
            imageId: clientImageIdOf(authorities.projectDependencies.identity, modules),
          }),
        },
        // As a start's publications: every one carries the generated Helm root.
        helmRoot: true,
      },
      style: {
        candidateDiscovery,
        provenance: { origin: "session", generationTier: "workspace-author" },
        native: authorities.finalStyle.native,
        admitted: authorities.finalStyle.admitted,
        catalogContract: authorities.finalStyle.catalogContract,
      },
      policy: createProjectAdmissionPolicyV1({
        confirmations: admissionConfirmationsForConfiguration(project.configuration),
      }),
      autoRepair: authoring.autoRepair,
      autoReprint: authoring.autoReprint,
      delivery: {
        publication,
        releaseUpgradePredecessor,
        workspacePrecondition: () =>
          folder === undefined
            ? { kind: "absent" }
            : { kind: "observed", workspace: folder.capture.revision.ref },
      },
    });
    const signal = new AbortController().signal;
    const snapshot = host.acceptedSnapshot()!;
    const contextChanged = snapshot.derivationContextId !== context.id;
    // A partition change keeps the context; recovery below would refuse its changed link.
    const libraryChanged =
      !contextChanged &&
      !dependenciesChanged &&
      (await acceptedLibraryLinkDiffersV1(previous, authorities));
    if (contextChanged || dependenciesChanged || libraryChanged) {
      const assessed = await host.authoring.assess(
        {
          kind: "project-upgrade",
          snapshot,
          source: upgradeFiles,
          assets: upgradeSource.assets,
          derivationContext: context,
          // A library link change alone is a library revision, as at a start.
          ...(libraryChanged ? { libraryChange: LIBRARY_CHANGE_UNKNOWN } : {}),
        },
        signal,
      );
      requireOutcome(assessed, "ready", "release upgrade admission");
      if (assessed.kind !== "ready") return;
      if (folder !== undefined) {
        const current = await folder.stores.snapshotter.verifyCurrent(
          folder.capture.revision,
          signal,
        );
        requireOutcome(current.outcome, "current", "upgrade source capture changed");
      }
      await verifyProjectMutationLease(project, lease);
      const origin = releaseUpgradeOriginV1(assessed.candidate, {
        contextChanged,
        dependenciesChanged,
        configurationChanged: !sameAdmissionConfigurationV1(
          previous.admissionConfiguration,
          context.admissionConfiguration,
        ),
        libraryChanged,
      });
      const committed = await host.authoring.commit(assessed.candidate, undefined, signal, origin);
      requireOutcome(committed, "accepted", "release upgrade commit");
    }
    const accepted = history.accepted()!;
    const selected = selection.select(base).context;
    if (accepted.derivationAuthority.derivationContextId !== selected.id) {
      throw new Error("upgraded revision does not bind the installed release");
    }
    // The same exact recovery used on restart must succeed for the new revision.
    const recovered = await host.recovery.recoverAccepted(
      {
        snapshot: host.acceptedSnapshot()!,
        derivationContext: selected,
        reason: "accepted-facts-missing",
      },
      signal,
    );
    requireOutcome(recovered.outcome, "recovered", "upgraded revision recovery");
    // Best effort: the next start restores the head from this snapshot instead of deriving it cold.
    // A part that cannot be stored (an unencodable frame) or
    // a failed write only leaves that work to the next start; restore still checks the binding.
    await host.flushAnalysisSnapshot();
    const loaded = await history.loadAcceptedRevision(accepted);
    requireOutcome(loaded, "loaded", "upgraded revision delivery material");
    if (loaded.kind !== "loaded") return;
    // A history-sourced project has no folder to acknowledge or install into:
    // its source step is `not-applicable`, and the next open serves the revision.
    if (folder === undefined) return;
    // The acknowledgement names the upgraded head, so that head is synced first.
    await history.syncCommitted();
    await acknowledgeUpgradedProjectSource(
      folder.stores,
      folder.capture,
      {
        head: accepted.head,
        source: loaded.material.source,
        assets: loaded.material.assets,
      },
      signal,
    );
    const native = await startProjectWorkspaceCoordinator({
      project,
      stores: folder.stores,
      host,
      history,
      initialCapture: folder.capture,
      derivationContext: () => selected,
    });
    workspace = native;
    const delivered = await native.delivery.deliver(accepted, loaded, signal, () => {});
    if (delivered.sourceSynchronization.kind !== "synchronized") {
      throw new Error(
        `upgraded source synchronization: ${JSON.stringify({
          result: delivered.sourceSynchronization,
          phase: native.status().phase,
          diagnostics: native.status().diagnostics,
        })}`,
      );
    }
    requireOutcome(
      delivered.sourceSynchronization,
      "synchronized",
      "upgraded source synchronization",
    );
  } finally {
    try {
      await workspace?.close();
      if (host !== undefined) await disposeProjectAuthoringAttemptsV1(host.authoring);
    } finally {
      try {
        await selection.close();
      } finally {
        try {
          await authorities.close?.();
        } finally {
          try {
            await stores?.close();
          } finally {
            await history?.close();
          }
        }
      }
    }
  }
}
