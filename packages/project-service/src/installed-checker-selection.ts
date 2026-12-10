import {
  projectInstalledCheckerImportResolutionComponentV1,
  projectInstalledCheckerParserCompilerComponentV1,
  replaceProjectInstalledCheckerContextV1,
  type ProjectInstalledCheckerBackendFactoryV1,
  type ProjectInstalledCheckerBackendSelectorV1,
  type ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
  type InstalledTypeCheckerV1,
} from "@karst/ts-checker";
import { emitProjectDialectDts, type DtsServingProjection } from "@karst/nf-transform";
import { createFsCandidateTypingsPublisher } from "@karst/authoring/project-collection-typings";
import { join } from "node:path";
import type { ProcessLauncher } from "@karst/os";
import { nodeOwnedDirectory } from "@karst/os/node";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";

import { installedTypeCheckerAuthority } from "./installed-checker-authority.js";
import { ecosystemGraphIdentity, type ProjectDependencies } from "./project-dependencies.js";

interface InstalledCheckerSelectionV1 {
  readonly context: ResolvedDerivationContextV1;
  readonly factory: ProjectInstalledCheckerBackendFactoryV1;
}

export interface InstalledCheckerSelectionOwnerV1 {
  /**
   * The selected context of a base context: its checker components name this owner's dependency
   * state, project dialect and checker, and the configuration's file-pages bit. The client library
   * roster is not part of it.
   */
  select(context: ResolvedDerivationContextV1): InstalledCheckerSelectionV1;
  readonly backendSelector: ProjectInstalledCheckerBackendSelectorV1;
  close(): Promise<void>;
}

/** `routing.pages: "files"`: the checker declares `virtual:file-routes`, as facts resolve it. */
function fileRoutesOf(context: ResolvedDerivationContextV1): boolean {
  return context.admissionConfiguration.routing?.pages === "files";
}

/**
 * One session owner for the installed checker of one dependency state and its single process.
 * Installation mutation is a new owner and process epoch.
 */
export function createInstalledCheckerSelectionOwnerV1(
  /** The session's dependency state; its root holds `node_modules` and its identity names them. */
  dependencies: ProjectDependencies,
  servingProjection: DtsServingProjection,
  options: Readonly<{
    /**
     * The resolved checker (`typeCheckerForConfiguration`). It enters the authority
     * identity, so selecting another checker changes every selected derivation context.
     */
    readonly checker: InstalledTypeCheckerV1;
    /**
     * Launches the checker process; absent, the default `@karst/os/node` launcher (the service process's browser
     * runtime). The image build host, which boots no browser runtime, supplies
     * one for the Strada `runtime-script`; tests supply one to observe launches.
     */
    readonly launcher?: ProcessLauncher;
    /**
     * Publish `karst-env.d.ts` to the project root for editors. A
     * history-sourced project has no editor view of its sources, so it
     * publishes none. Verdicts never read it.
     */
    readonly editorTypings?: boolean;
  }>,
): InstalledCheckerSelectionOwnerV1 {
  const projectDialect = installedCheckerProjectDialectV1(emitProjectDialectDts(servingProjection));
  const browserProfile = readValidatedBrowserRuntimeProfile();
  const candidateTypingsPublisher =
    options.editorTypings === false
      ? undefined
      : createFsCandidateTypingsPublisher({
          outputPath: join(dependencies.root, "karst-env.d.ts"),
          ...(browserProfile === undefined ? {} : { ownedDirectory: nodeOwnedDirectory }),
        });
  /** One factory per file-pages bit; everything else in the authority is fixed for the owner. */
  const factories = new Map<boolean, ProjectInstalledCheckerBackendFactoryV1>();
  /**
   * Accepted-state reads reselect on every edit, and a base context always derives the same
   * selected context, so callers share one selection. Its component bytes are shared too and must
   * not be mutated.
   */
  const selections = new WeakMap<ResolvedDerivationContextV1, InstalledCheckerSelectionV1>();
  let activeBackend: InstalledCheckerVerdictBackendV1 | undefined;
  let creationTail = Promise.resolve();
  let closed = false;

  const factoryFor = (
    context: ResolvedDerivationContextV1,
  ): ProjectInstalledCheckerBackendFactoryV1 => {
    if (closed) throw new TypeError("installed checker selection owner is closed");
    const fileRoutes = fileRoutesOf(context);
    const retained = factories.get(fileRoutes);
    if (retained !== undefined) return retained;
    const acquired = installedTypeCheckerAuthority(
      dependencies,
      fileRoutes,
      projectDialect,
      options.checker,
    );
    const factory: ProjectInstalledCheckerBackendFactoryV1 = Object.freeze({
      authorityId: acquired.authorityId,
      servingProjection,
      ...(candidateTypingsPublisher === undefined ? {} : { candidateTypingsPublisher }),
      acquisitionWork: acquired.work,
      parserCompilerComponent: projectInstalledCheckerParserCompilerComponentV1(
        acquired.parserCompilerAuthorityId,
      ),
      importResolutionComponent: projectInstalledCheckerImportResolutionComponentV1(
        acquired.authorityId,
      ),
      create() {
        const operation = creationTail.then(async () => {
          if (closed) throw new TypeError("installed checker selection owner is closed");
          if (activeBackend !== undefined && !activeBackend.closed) {
            throw new TypeError("installed checker backend already has an active owner");
          }
          const attempt = await createInstalledCheckerVerdictBackendV1(
            acquired.authority,
            undefined,
            options.launcher,
          );
          if (attempt.kind === "ready") activeBackend = attempt.backend;
          return attempt;
        });
        creationTail = operation.then(
          () => undefined,
          () => undefined,
        );
        return operation;
      },
      async createIsolated() {
        if (closed) throw new TypeError("installed checker selection owner is closed");
        return createInstalledCheckerVerdictBackendV1(
          acquired.authority,
          undefined,
          options.launcher,
        );
      },
    });
    factories.set(fileRoutes, factory);
    return factory;
  };

  return Object.freeze({
    select(context: ResolvedDerivationContextV1) {
      const retained = selections.get(context);
      if (retained !== undefined) return retained;
      const factory = factoryFor(context);
      const selection = Object.freeze({
        factory,
        context: replaceProjectInstalledCheckerContextV1(context, factory),
      });
      selections.set(context, selection);
      return selection;
    },
    backendSelector: Object.freeze({
      /** The installed graph is resolved here from the prepared roster, never from emitted output. */
      select(sortedRequestedSpecifiers: readonly string[], context: ResolvedDerivationContextV1) {
        return Object.freeze({
          factory: factoryFor(context),
          evidence:
            sortedRequestedSpecifiers.length === 0
              ? null
              : Object.freeze({
                  installedGraphIdentity: ecosystemGraphIdentity(
                    dependencies.identity,
                    sortedRequestedSpecifiers,
                  ),
                  sortedRequestedSpecifiers,
                }),
        });
      },
    }),
    async close() {
      if (closed) return;
      closed = true;
      await creationTail;
      if (activeBackend !== undefined && !activeBackend.closed) await activeBackend.close();
    },
  });
}
