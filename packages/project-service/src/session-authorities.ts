import type { FeatureFlags } from "@karst/app-host/feature-flags";
import { LOCAL_PROJECT_DEPLOYMENT } from "./local-deployment.js";
import { uniformHostExecutorsV1, type AdmissionConfigurationV1 } from "@karst/nf-core";
import { join } from "node:path";
import {
  type AcceptedProjectRevisionV3,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
  SolidCatalogSurface,
  type ResolvedDerivationContextV1,
} from "@karst/authoring/project-session";
import type {
  EcosystemBundleBuilder,
  EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import {
  ecosystemCandidateIdentityOf,
  emittedModuleMatchesHashV1,
  retainVerifiedEmittedModuleV1,
} from "@karst/client-compiler/session-compile";
import type { LibraryExtension } from "@karst/client-compiler/library-extension";
import {
  libraryLinkAssets,
  libraryLinkModules,
  libraryPartitionLink,
} from "@karst/client-compiler/library-partition";
import type { EmittedModule } from "@karst/client-compiler/source-only";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import {
  bindContentIdToBytes,
  ecosystemLibraryIdsFromBytes,
  libraryLinkWildcardFromBytes,
} from "@karst/atlas";
import { type CandidateDiscoveryMode, type DtsServingProjection } from "@karst/nf-transform";
import { productionStyleEngineAuthority } from "@karst/style-engine/project-authority";
import type { ClassScannerProvider, CssTransformProvider } from "@karst/style-engine";
import type { ModuleInvocationContextMode } from "@karst/app-host/publication";
import ts from "@typescript/typescript6";
import {
  overlaidLibraryFileStore,
  libraryPartitionStoreV1,
  projectLibraryPartitionV1,
  type CompiledLibraryPartitionV1,
  shippedLibraryPartitionBytes,
  type ProjectLibraryV1,
} from "./library-partition-store.js";
import { requireInstalledPackageDirectory } from "./installed-input.js";
import {
  STATIC_SESSION_CATALOG_VALUES_V1,
  type SessionCatalogValuesV1,
} from "./session-catalog-values.js";
import type { ProjectShellPanelLibraryV1 } from "@karst/browser-shell/project-shell-assets";
import { shellPanelLibraryV1 } from "./shell-panel-library.js";
import {
  installedColdStyleAdmittedAuthority,
  installedStyleCompileAuthority,
} from "./installed-style-authority.js";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import { loadFrozenProjectRuntimeInputs } from "./publication-frozen.js";
import type { InstalledKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import {
  ecosystemGraphIdentity,
  readProjectDependencies,
  runningReleaseDependencies,
  type ProjectDependencies,
} from "./project-dependencies.js";
import { readRunningReleaseV1 } from "./running-release.js";
import {
  createFsEcosystemMaterialStore,
  type EcosystemCandidateMaterialV1,
  type EcosystemMaterialStore,
  type PutEcosystemCandidateInput,
} from "./ecosystem-material.js";

const PROJECT_SESSION_TENANT_ID = "project-session";

/** Exact classified component membership. Utilities are not JSX catalog tags. */
export const PROJECT_CATALOG_ROSTER_NAMES: readonly string[] =
  SolidCatalogSurface.open().componentNames;

export interface ProjectSessionAuthorities {
  /** The dependency state of the project root. */
  readonly projectDependencies: ProjectDependencies;
  readonly ecosystemMaterials?: EcosystemMaterialStore;
  readonly clientEcosystemBuilder?: EcosystemBundleBuilder;
  clientEcosystemBuilderFor(): EcosystemBundleBuilder;
  /**
   * The hash of the link module these authorities' builders link `sortedRequestedSpecifiers` to,
   * without storing it: the link a revision of that roster emits under them.
   */
  libraryLinkHash(sortedRequestedSpecifiers: readonly string[]): Promise<`b3:${string}`>;
  /** The installed-library modules a link module loads; they are served beside it. */
  libraryModulesOf(link: EmittedModule): Promise<readonly EmittedModule[]>;
  /**
   * All exact browser bindings of the session partition and its extension's explicit export
   * subpaths (a wildcard-reached root binds only for a revision importing it).
   */
  clientLibraryIds(): Promise<Readonly<Record<string, string>>>;
  /** The browser shell's Helm modules, from the session partition. */
  shellPanelLibrary(): Promise<ProjectShellPanelLibraryV1>;
  readonly servingProjection: DtsServingProjection;
  readonly solidCatalog: SolidCatalogSurface;
  readonly styleAuthority: ReturnType<typeof productionStyleEngineAuthority>;
  /** The generated catalog values of these authorities; a swap supplies new ones. */
  readonly catalogValues: SessionCatalogValuesV1;
  /**
   * The swap overlay these authorities read the `karst` package's Helm and catalog from;
   * absent, they read the package.
   */
  readonly libraryOverlayRoot?: string;
  /** With `libraryOverlayRoot`: the overlaid files the partition was compiled from, by package path. */
  readonly libraryReads?: ReadonlyMap<string, Uint8Array>;
  /** Without an overlay, a partition these authorities compiled, which a successor may take. */
  readonly compiledLibraryPartition?: CompiledLibraryPartitionV1;
  readonly tenantId: string;
  readonly hostCapabilities?: FeatureFlags;
  /** Canonical inputs for the final derivation-context projection. */
  readonly finalDerivation: Readonly<{
    parserVersion: string;
    installedAuthorityId: `b3:${string}`;
    runtimeInstalledGraphIdentity: `b3:${string}`;
    clientLibraryHash: string;
    clientLibraryUrl: string;
    /**
     * The session's library partition. It names the installed authority, not the
     * derivation context: a revision reads the partition through its link, so startup compares
     * the accepted link (`acceptedLibraryLinkDiffersV1`).
     */
    libraryPartitionIdentity: `b3:${string}`;
    styleAuthorityId: string;
    styleSafetyPolicyId: string;
    /** Present only for the authenticated browser executor. Omission keeps Node context bytes stable. */
    serverModuleContextMode?: ModuleInvocationContextMode;
  }>;
  readonly finalStyle: Readonly<{
    native: ReturnType<typeof installedStyleCompileAuthority>;
    admitted: ReturnType<typeof installedColdStyleAdmittedAuthority>["manifest"];
    /** The catalog style contract of `catalogValues`. */
    catalogContract: SessionCatalogValuesV1["styleContract"];
    cssTransformProvider?: CssTransformProvider;
    classScannerProvider?: ClassScannerProvider;
    /** The browser image's scanner, loaded on first use. */
    loadClassScannerProvider?: () => Promise<ClassScannerProvider>;
    /** The browser image's CSS transform, loaded on first use. */
    loadCssTransformProvider?: () => Promise<CssTransformProvider>;
  }>;
  close?(): Promise<void>;
}

/**
 * The installed authority session authorities name: the dependency state,
 * the library partition, the style authority and the base client library. Serving authorities of
 * another identity need a revision admitted under them.
 */
export interface InstalledAuthorityIdentityV1 {
  readonly dependencyIdentity: string;
  readonly libraryPartitionIdentity: string;
  readonly styleAuthorityId: string;
  readonly clientLibraryHash: string;
}

export function installedAuthorityIdentityV1(
  authorities: Pick<ProjectSessionAuthorities, "projectDependencies" | "finalDerivation">,
): InstalledAuthorityIdentityV1 {
  return Object.freeze({
    dependencyIdentity: authorities.projectDependencies.identity,
    libraryPartitionIdentity: authorities.finalDerivation.libraryPartitionIdentity,
    styleAuthorityId: authorities.finalDerivation.styleAuthorityId,
    clientLibraryHash: authorities.finalDerivation.clientLibraryHash,
  });
}

export function sameInstalledAuthorityIdentityV1(
  left: InstalledAuthorityIdentityV1,
  right: InstalledAuthorityIdentityV1,
): boolean {
  return (
    left.dependencyIdentity === right.dependencyIdentity &&
    left.libraryPartitionIdentity === right.libraryPartitionIdentity &&
    left.styleAuthorityId === right.styleAuthorityId &&
    left.clientLibraryHash === right.clientLibraryHash
  );
}

export const FINAL_DERIVATION_VERSION = "source-complete-incremental-basis+authored-sites/16";
const semanticBytes = (domain: string, value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify({ domain, version: FINAL_DERIVATION_VERSION, value }));

/** Effective authoring preferences. They do not change admitted execution identity. */
export interface ProjectAuthoringSettingsV1 {
  readonly autoRepair: boolean;
  readonly autoReprint: boolean;
}

export const DEFAULT_PROJECT_AUTHORING_SETTINGS_V1: ProjectAuthoringSettingsV1 = Object.freeze({
  autoRepair: false,
  autoReprint: false,
});

/**
 * Project the actual fixed production inputs into the six non-checker authority
 * components. Checker selection replaces only its parser and import components.
 */
export function projectBaseDerivationContextV1(
  authorities: Pick<ProjectSessionAuthorities, "solidCatalog" | "finalDerivation">,
  candidateDiscovery: CandidateDiscoveryMode,
  _authoring: ProjectAuthoringSettingsV1 = DEFAULT_PROJECT_AUTHORING_SETTINGS_V1,
  admissionConfiguration: AdmissionConfigurationV1 = Object.freeze({
    defaultExecutor: uniformHostExecutorsV1("esm"),
    interpreterProfile: "relaxed",
    ssr: false,
    candidateDiscoveryMode: candidateDiscovery,
  }),
): ResolvedDerivationContextV1 {
  if (candidateDiscovery !== admissionConfiguration.candidateDiscoveryMode) {
    throw new TypeError("candidate discovery differs from admission configuration");
  }
  const catalog = authorities.solidCatalog;
  const component = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    name: string,
    value: unknown,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: Object.freeze([
        Object.freeze({
          revision: 1 as const,
          name,
          version: FINAL_DERIVATION_VERSION,
          bytes: semanticBytes(name, value),
        }),
      ]),
    });
  const installed = Object.freeze({
    authorityId: authorities.finalDerivation.installedAuthorityId,
    runtimeGraph: authorities.finalDerivation.runtimeInstalledGraphIdentity,
  });
  return resolvedDerivationContextV1({
    revision: 1,
    admissionConfiguration,
    parserCompiler: component(
      "parser-compiler",
      "project-parser-compiler",
      Object.freeze({
        parserVersion: authorities.finalDerivation.parserVersion,
        ...(authorities.finalDerivation.serverModuleContextMode === undefined
          ? {}
          : {
              serverModuleContextMode: authorities.finalDerivation.serverModuleContextMode,
            }),
      }),
    ),
    catalogContracts: component(
      "catalog-contracts",
      "project-solid-catalog-contracts",
      Object.freeze({
        packageSpecifier: catalog.packageSpecifier,
        componentNames: catalog.componentNames,
        utilityNames: catalog.utilityNames,
      }),
    ),
    importResolution: component(
      "import-resolution",
      "project-import-resolution",
      Object.freeze({
        installed,
        resolver: "installed-project-dependency-authority/1",
      }),
    ),
    correspondenceImpact: component(
      "correspondence-impact",
      "project-correspondence-impact",
      Object.freeze({ algorithm: "unified-incremental-correspondence-impact/2" }),
    ),
    claimExtraction: component(
      "claim-extraction",
      "project-execution-claim-extraction",
      Object.freeze({
        algorithm: "project-owner-provider/1",
        clientLibraryHash: authorities.finalDerivation.clientLibraryHash,
        clientLibraryUrl: authorities.finalDerivation.clientLibraryUrl,
      }),
    ),
    authorityInputDerivation: component(
      "authority-input-derivation",
      "project-authority-input-derivation",
      Object.freeze({ algorithm: "persistent-authority-multiset/1", installed }),
    ),
    preparationAlgorithm: component(
      "preparation-algorithm",
      "project-preparation-algorithm",
      Object.freeze({
        algorithm: FINAL_DERIVATION_VERSION,
        candidateDiscovery,
        styleAuthorityId: authorities.finalDerivation.styleAuthorityId,
        styleSafetyPolicyId: authorities.finalDerivation.styleSafetyPolicyId,
      }),
    ),
  });
}

export function projectEcosystemMaterialRoot(projectRoot: string): string {
  return join(projectRoot, ".karst", "state", "ecosystem-material");
}

/**
 * The extension a link of `specifiers` needs: only one naming a specifier added after creation.
 * Its wildcard-reached roots are those `imported` names (the link's own roster by default).
 */
async function extensionFor(
  project: ProjectLibraryV1,
  specifiers: readonly string[],
  imported: readonly string[] = specifiers,
): Promise<LibraryExtension | undefined> {
  return specifiers.some((specifier) => project.added.has(specifier))
    ? project.extension(imported)
    : undefined;
}

/** The extension `link` was linked against: its roster, and the wildcard roots its last line names. */
const linkExtensionOf = (project: ProjectLibraryV1, link: EmittedModule) =>
  extensionFor(
    project,
    Object.keys(ecosystemLibraryIdsFromBytes(link.bytes)),
    libraryLinkWildcardFromBytes(link.bytes),
  );

/**
 * Whether these authorities link `accepted`'s roster to another link than the one it accepted.
 * The derivation context does not name the partition, so a start
 * under another partition keeps the context, and recovery would refuse every re-emitted module
 * whose link changed: the start upgrades instead. A revision without client libraries has no link.
 */
export async function acceptedLibraryLinkDiffersV1(
  accepted: Pick<AcceptedProjectRevisionV3, "ecosystem">,
  authorities: Pick<ProjectSessionAuthorities, "libraryLinkHash">,
): Promise<boolean> {
  const ecosystem = accepted.ecosystem;
  return (
    ecosystem !== undefined &&
    (await authorities.libraryLinkHash(ecosystem.sortedRequestedSpecifiers)) !==
      ecosystem.ecosystemModuleHash
  );
}

/** The candidate of one roster: its link module and the dependency state it was linked in. */
async function libraryLinkCandidate(
  dependencies: Pick<ProjectDependencies, "identity">,
  project: ProjectLibraryV1,
  sortedRequestedSpecifiers: readonly string[],
  library: EmittedModule,
  extensionImports: readonly string[] = sortedRequestedSpecifiers,
): Promise<PutEcosystemCandidateInput> {
  const extension = await extensionFor(project, sortedRequestedSpecifiers, extensionImports);
  return Object.freeze({
    // The installed checker selection names the same identity for the roster.
    installedGraphIdentity: ecosystemGraphIdentity(
      dependencies.identity,
      sortedRequestedSpecifiers,
    ),
    sortedRequestedSpecifiers,
    baseClientLibraryHash: library.hash as `b3:${string}`,
    module: libraryPartitionLink(project.partition, sortedRequestedSpecifiers, extension).module,
  });
}

/**
 * Bind installed compiler, catalog, and style authority for one project root.
 * The final preparer owns its style engine and accepted publication material.
 * `projectDependencies` is the start's read of the root's dependency files; without it they are
 * read here against the running release. `libraries` is a library swap's replacement: the
 * partition and the catalog theme read the `karst` package's `dist/{helm,catalog}`
 * from `overlayRoot`, and the style authority takes `catalogValues`. Without an overlay,
 * `compiledPartition` (a predecessor's) is the partition when its compile's reads answer the same;
 * at a start, the runtime authority's test seam `libraryPartitionStore` may offer one instead
 * (`libraryPartitionStoreV1`), reused on the same condition, and keeps what the start compiles.
 */
export async function createProjectSessionAuthorities(
  projectRoot: string,
  installedRuntimeAuthority: InstalledKarstRuntimeAuthority,
  servingProjection: DtsServingProjection,
  ecosystemMaterials: EcosystemMaterialStore = createFsEcosystemMaterialStore(
    projectEcosystemMaterialRoot(projectRoot),
  ),
  solidCatalog: SolidCatalogSurface = SolidCatalogSurface.open(),
  projectDependencies?: ProjectDependencies,
  libraries: Readonly<{
    overlayRoot?: string;
    catalogValues?: SessionCatalogValuesV1;
    compiledPartition?: CompiledLibraryPartitionV1;
    /** Receives the elapsed milliseconds of the partition compile or decode. */
    onPhase?: (phase: "partition", ms: number) => void;
  }> = {},
): Promise<ProjectSessionAuthorities> {
  const dependencyState =
    projectDependencies ??
    (await readProjectDependencies({
      files: diskFileStore(),
      root: projectRoot,
      release: runningReleaseDependencies(readRunningReleaseV1()),
    }));
  const compilerInputs = await loadFrozenProjectRuntimeInputs(installedRuntimeAuthority);
  const browserProfile = readValidatedBrowserRuntimeProfile();
  // Each browser provider loads on its first use, alone: recovery needs only the scanner.
  const browserProviders =
    browserProfile === undefined
      ? undefined
      : Object.freeze({
          classScanner: async () =>
            (await import("@karst/browser-runtime/providers")).browserClassScannerProviderFor(
              browserProfile,
            ),
          cssTransform: async () =>
            (await import("@karst/browser-runtime/providers")).browserCssTransformProviderFor(
              browserProfile,
            ),
          bundler: async () =>
            (await import("@karst/browser-runtime/providers")).browserBundlerProviderFor(
              browserProfile,
            ),
        });
  const overlayRoot = libraries.overlayRoot;
  const catalogValues = libraries.catalogValues ?? STATIC_SESSION_CATALOG_VALUES_V1;
  // An overlay's partition is compiled: a shipped or prepared one names the package's files.
  const libraryReads = overlayRoot === undefined ? undefined : new Map<string, Uint8Array>();
  const partitionFiles =
    overlayRoot === undefined
      ? diskFileStore()
      : overlaidLibraryFileStore(
          diskFileStore(),
          requireInstalledPackageDirectory("karst", dependencyState.root),
          overlayRoot,
          libraryReads,
        );
  let partition: Promise<ProjectLibraryV1> | undefined;
  const partitionOf = (): Promise<ProjectLibraryV1> => {
    if (partition === undefined) {
      const compiled = (async () => {
        const shipped =
          overlayRoot === undefined
            ? shippedLibraryPartitionBytes(
                installedRuntimeAuthority,
                dependencyState.release !== null,
              )
            : undefined;
        const reusable = overlayRoot === undefined && shipped === undefined;
        return projectLibraryPartitionV1(
          dependencyState,
          partitionFiles,
          compilerInputs.library,
          shipped,
          browserProviders?.bundler,
          reusable ? libraries.compiledPartition : undefined,
          reusable && libraries.compiledPartition === undefined
            ? await libraryPartitionStoreV1(installedRuntimeAuthority)
            : undefined,
        );
      })();
      compiled.catch(() => {
        if (partition === compiled) partition = undefined;
      });
      partition = compiled;
    }
    return partition;
  };
  // The installed-authority identity names the partition, so the session has one before it is used.
  const partitionStarted = performance.now();
  const {
    partition: { identity: libraryPartitionIdentity, barrels },
    compiled: compiledLibraryPartition,
  } = await partitionOf();
  libraries.onPhase?.("partition", performance.now() - partitionStarted);
  let shellPanel: Promise<ProjectShellPanelLibraryV1> | undefined;
  const shellPanelLibrary = (): Promise<ProjectShellPanelLibraryV1> => {
    if (shellPanel === undefined) {
      const derived = partitionOf().then((project) =>
        shellPanelLibraryV1(project.partition, compilerInputs.library),
      );
      derived.catch(() => {
        if (shellPanel === derived) shellPanel = undefined;
      });
      shellPanel = derived;
    }
    return shellPanel;
  };
  // The partition and each extension are immutable for the session: a link's closure is derived once,
  // each module's stored hash bound to its bytes, then delivery takes those exact arrays by reference.
  const linkClosures = new Map<string, Promise<readonly EmittedModule[]>>();
  const libraryModulesOf = (link: EmittedModule): Promise<readonly EmittedModule[]> => {
    const cached = linkClosures.get(link.hash);
    if (cached !== undefined && emittedModuleMatchesHashV1(link)) return cached;
    const derived = partitionOf().then(async (project) => {
      const closure = libraryLinkModules(
        project.partition,
        link,
        await linkExtensionOf(project, link),
      );
      for (const module of closure) bindContentIdToBytes(module.bytes, module.hash);
      return closure;
    });
    derived.catch(() => {
      if (linkClosures.get(link.hash) === derived) linkClosures.delete(link.hash);
    });
    linkClosures.set(link.hash, derived);
    return derived;
  };
  // A roster's link is a function of the immutable partition and the imports selecting the
  // extension's wildcard-reached roots: derived once, stored by each builder.
  const linkCandidates = new Map<string, Promise<PutEcosystemCandidateInput>>();
  const linkCandidateOf = (
    sortedRequestedSpecifiers: readonly string[],
    extensionImports?: readonly string[],
  ): Promise<PutEcosystemCandidateInput> => {
    const rosterKey = JSON.stringify([sortedRequestedSpecifiers, extensionImports ?? null]);
    let candidate = linkCandidates.get(rosterKey);
    if (candidate === undefined) {
      const derived = partitionOf().then((compiled) =>
        libraryLinkCandidate(
          dependencyState,
          compiled,
          sortedRequestedSpecifiers,
          compilerInputs.library,
          extensionImports,
        ),
      );
      derived.catch(() => {
        if (linkCandidates.get(rosterKey) === derived) linkCandidates.delete(rosterKey);
      });
      linkCandidates.set(rosterKey, derived);
      candidate = derived;
    }
    return candidate;
  };
  const clientEcosystemBuilderFor = (): EcosystemBundleBuilder => {
    const candidates = new Map<string, EcosystemCandidateIdentityV1>();
    const links = new Map<
      string,
      Promise<Readonly<{ material: EcosystemCandidateMaterialV1; module: EmittedModule }>>
    >();
    const candidateKey = (options: Parameters<EcosystemBundleBuilder>[0], moduleHash: string) =>
      JSON.stringify([
        sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        options.extensionImports ?? null,
        options.libraryHash,
        moduleHash,
      ]);
    return Object.assign(
      async (options: Parameters<EcosystemBundleBuilder>[0]) => {
        if (
          options.libraryHash !== compilerInputs.library.hash ||
          options.libraryUrl !== compilerInputs.library.url
        ) {
          throw new TypeError("ecosystem request names a different base client library");
        }
        const sortedRequestedSpecifiers = sourceOnlyRequestedEcosystemSpecifiers(
          options.specifiers,
        );
        const rosterKey = JSON.stringify([
          sortedRequestedSpecifiers,
          options.extensionImports ?? null,
        ]);
        let linked = links.get(rosterKey);
        if (linked === undefined) {
          linked = linkCandidateOf(sortedRequestedSpecifiers, options.extensionImports)
            .then((candidate) => ecosystemMaterials.putCandidate(candidate))
            .then((material) => {
              // The store hashed these bytes to `hash` when it put or read the candidate. One private
              // copy is registered as verified, so the compiler and publication read the id instead
              // of hashing the module again on every edit.
              const bytes = Uint8Array.from(material.module.bytes);
              const map = Uint8Array.from(material.module.map);
              const module: EmittedModule = Object.freeze({
                hash: material.module.hash,
                url: material.module.url,
                get bytes() {
                  return Uint8Array.from(bytes);
                },
                get map() {
                  return Uint8Array.from(map);
                },
              });
              retainVerifiedEmittedModuleV1(module, bytes);
              return Object.freeze({ material, module });
            });
          linked.catch(() => links.delete(rosterKey));
          links.set(rosterKey, linked);
        }
        const { material, module } = await linked;
        candidates.set(candidateKey(options, module.hash), ecosystemCandidateIdentityOf(material));
        return module;
      },
      {
        library: compilerInputs.library,
        installedGraphIdentity: compilerInputs.installedGraphIdentity,
        barrels,
        libraryModulesOf,
        uiAssetsOf: async (link: EmittedModule) => {
          const project = await partitionOf();
          return libraryLinkAssets(project.partition, link, await linkExtensionOf(project, link));
        },
        candidateFor: (
          options: Parameters<EcosystemBundleBuilder>[0],
          module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
        ) => candidates.get(candidateKey(options, module.hash)),
      },
    ) as EcosystemBundleBuilder;
  };
  const clientEcosystemBuilder = clientEcosystemBuilderFor();
  const finalStyleNative = installedStyleCompileAuthority(dependencyState, browserProfile);
  const finalStyleAdmitted = installedColdStyleAdmittedAuthority(dependencyState, overlayRoot);
  // A swapped catalog's contract names the theme it was compiled with; another theme would be
  // compiled twice, once in the catalog stylesheet and once as the project's import.
  if (
    overlayRoot !== undefined &&
    finalStyleAdmitted.themeContentId !== catalogValues.styleContract.stylesheet.theme.contentId
  ) {
    throw Object.assign(
      new Error("the swapped catalog theme differs from the theme its style contract names"),
      {
        code: "KST_STYLE_COMPILER_PIN_MISMATCH",
        fault: "system" as const,
        path: join(overlayRoot, "dist/catalog/theme.css"),
      },
    );
  }
  const authority = productionStyleEngineAuthority(finalStyleNative, catalogValues.styleContract);
  return Object.freeze({
    projectDependencies: dependencyState,
    ecosystemMaterials,
    clientEcosystemBuilder,
    clientEcosystemBuilderFor,
    libraryLinkHash: async (sortedRequestedSpecifiers: readonly string[]) =>
      (await linkCandidateOf(sourceOnlyRequestedEcosystemSpecifiers(sortedRequestedSpecifiers)))
        .module.hash as `b3:${string}`,
    libraryModulesOf,
    shellPanelLibrary,
    clientLibraryIds: async () => {
      const project = await partitionOf();
      // Explicit export subpaths only: a wildcard-reached root is built for the revision importing it.
      const extension = await project.extension([]);
      return Object.freeze({ ...project.partition.libraryIds, ...extension?.libraryIds });
    },
    servingProjection,
    solidCatalog,
    styleAuthority: authority,
    catalogValues,
    ...(overlayRoot === undefined
      ? compiledLibraryPartition === undefined
        ? {}
        : { compiledLibraryPartition }
      : { libraryOverlayRoot: overlayRoot, libraryReads: libraryReads! }),
    tenantId: PROJECT_SESSION_TENANT_ID,
    hostCapabilities: LOCAL_PROJECT_DEPLOYMENT,
    finalDerivation: Object.freeze({
      parserVersion: ts.version,
      installedAuthorityId: ecosystemGraphIdentity(dependencyState.identity, []),
      runtimeInstalledGraphIdentity: installedRuntimeAuthority.installedGraphIdentity,
      clientLibraryHash: compilerInputs.library.hash,
      clientLibraryUrl: compilerInputs.library.url,
      libraryPartitionIdentity,
      styleAuthorityId: authority.id,
      styleSafetyPolicyId: authority.safetyPolicy.id,
      ...(browserProfile === undefined
        ? {}
        : { serverModuleContextMode: "explicit-browser" as const }),
    }),
    finalStyle: Object.freeze({
      native: finalStyleNative,
      admitted: finalStyleAdmitted.manifest,
      catalogContract: catalogValues.styleContract,
      ...(browserProviders === undefined
        ? {}
        : {
            loadClassScannerProvider: browserProviders.classScanner,
            loadCssTransformProvider: browserProviders.cssTransform,
          }),
    }),
  });
}
