import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";

import {
  AcceptedProjectHistoryRecoveryError,
  type AcceptedProjectHistoryReadOnly,
} from "@karst/authoring/accepted-project-history";
import { parseAcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { sameAdmissionConfigurationV1 } from "@karst/authoring/project-session";
import { sha512Integrity } from "@karst/crypto";
import { DependencyRefusal } from "@karst/dependencies/diagnostics";
import type { AdmissionConfigurationV1 } from "@karst/nf-core";
import type { DuplexChannel } from "@karst/os";
import {
  readValidatedBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  admissionConfigurationForConfiguration,
  composedExportRefusal,
  isProjectServiceDiagnosticError,
  KARST_CONFIGURATION_FILENAME,
  nodeProjectRootFileSystem,
  openProjectAcceptedHistoryReadOnly,
  parseKarstConfiguration,
  probeFixedControlSocket,
  validateProjectRoot,
  type KarstConfiguration,
  type AcceptedHistoryEjectReader,
  type ProjectRootFileSystem,
  type ProjectExportAvailabilityV1,
  type ProjectExporterV1,
  type ProjectExportDiagnosticV1,
  type ProjectExportLockfileV1,
  type ProjectExportDatabasesV1,
  type ProjectExportPortV1,
  type ProjectServiceDiagnosticError,
  type ValidatedProjectRoot,
} from "@karst/project-service";
import { readBrowserLateImageFile } from "@karst/project-service/browser-late-image";
import {
  InstalledDependencyDiagnosticError,
  missingInstalledInput,
} from "@karst/project-service/installed-input";
import { projectRootMissing } from "@karst/project-service/diagnostics";
import {
  checkAcceptedLockfile,
  releasePackagesOf,
  type ReleasePackages,
} from "@karst/project-service/project-dependencies";
import { retainedAcceptedStylesheetV2 } from "@karst/project-service/publication";
import { admitEjectFilesV5 } from "./admit-v5.js";
import {
  defaultReleaseInputs,
  nodeProcessRunner,
  RELEASE_METADATA_URL,
  sanitizeInstallEnvironment,
  type ProcessRunner,
} from "./create.js";
import {
  diag5020,
  ejectIntegrityFault,
  ejectNotExportable,
  type EjectDiagnostic,
  type EjectV5Diagnostic,
} from "./diagnostics.js";
import {
  acceptedDependencyManifestV1,
  canonicalJson,
  EJECT_RELEASE_ARCHIVE_PATH,
  EJECT_RUNTIME_ARCHIVE_PATH,
  ejectAcceptedProjectV2,
  ejectPackageManagerV1,
  PORTABLE_EJECT_MANIFEST_PATH,
  refreshNativeScaffoldingV2,
  type EjectFileBodyV5,
  nativeExportDatabasesV1,
  type NativeEjectOptionsV1,
  type ReleaseEjectPolicyV1,
} from "./eject-v5.js";
import { exportControl } from "./project/control-client.js";
import { writeEjectV5 } from "./write-v5.js";

export const EJECT_USAGE =
  "usage: karst eject <outDir> [--name <app-name>] [--revision <id> --record <id>] [--native [--karst-compatible] [--database sqlite|postgres]] [--composition base|attachments]";

export interface EjectCommandDependencies {
  readonly cwd: string;
  readonly projectFs: ProjectRootFileSystem;
  readonly openHistory: (project: ValidatedProjectRoot) => Promise<AcceptedProjectHistoryReadOnly>;
  /** `--native` asks a live service process (its `export` control method) before opening history itself. */
  readonly controlChannel: DuplexChannel;
  readonly browserProfile?: BrowserRuntimeProfile;
  /** The release's generated-project policy; eject regenerates the package-manager policy files from it. */
  readonly releasePolicy: () => Promise<ReleaseEjectPolicyV1>;
  /** Runs the project's manager when a native export records its server packages. */
  readonly processRunner: ProcessRunner;
  readonly io: {
    out(message: string): void;
    error(message: string): void;
  };
}

/**
 * The running release's generated-project policy (`release-metadata.json`): its install-script
 * allowlist and closure pins. A build without release metadata (a source checkout) throws
 * KST_INSTALLED_PACKAGE_MISSING; every eject that writes dependency files refuses with it. The font and the runtime
 * archive are read on first use, by a native eject only, and throw KST_INSTALLED_PACKAGE_MISSING when the release has
 * none.
 */
export async function releaseEjectPolicy(): Promise<ReleaseEjectPolicyV1> {
  if (!existsSync(RELEASE_METADATA_URL)) {
    throw missingInstalledInput("declared-input-missing", "karst/release-metadata.json");
  }
  const release = defaultReleaseInputs();
  const metadata = readFileSync(RELEASE_METADATA_URL);
  let sansFont: ReadonlyMap<string, Uint8Array> | undefined;
  let runtimeArchive: Promise<Uint8Array> | undefined;
  return Object.freeze({
    allowBuilds: release.lifecycleScripts,
    packages: releasePackagesOf(metadata),
    sansFont: () => (sansFont ??= releaseSansFont()),
    runtimeArchive: () => {
      if (runtimeArchive === undefined) {
        runtimeArchive = releaseRuntimeArchive(metadata);
        // A failed image read may succeed later; only the bytes are kept.
        runtimeArchive.catch(() => (runtimeArchive = undefined));
      }
      return runtimeArchive;
    },
  });
}

/** The release's runtime-only archive beside its metadata (`runtimePackage.path`). */
const RELEASE_RUNTIME_ARCHIVE_URL = new URL("runtime/karst.tgz", RELEASE_METADATA_URL);
/**
 * Its path in the browser runtime's image, whose late `export` packs hold it
 * (`RUNTIME_ARCHIVE_IMAGE_PATH`, `packages/browser-runtime/src/image.ts`).
 */
const IMAGE_RUNTIME_ARCHIVE_PATH = "karst/runtime/karst.tgz";

/**
 * The runtime archive's bytes: from the release directory, or in the browser runtime from the
 * image's late pack. Bytes that differ from the metadata's integrity are the release's defect.
 */
async function releaseRuntimeArchive(metadata: Uint8Array): Promise<Uint8Array> {
  let integrity: unknown;
  try {
    integrity = (
      JSON.parse(Buffer.from(metadata).toString("utf8")) as {
        runtimePackage?: { integrity?: unknown };
      }
    ).runtimePackage?.integrity;
  } catch {
    integrity = undefined;
  }
  if (typeof integrity !== "string")
    throw missingInstalledInput("declared-input-missing", "karst/runtime/karst.tgz");
  const profile = readValidatedBrowserRuntimeProfile();
  let bytes: Uint8Array;
  if (profile !== undefined) {
    bytes = await readBrowserLateImageFile(profile, "export", IMAGE_RUNTIME_ARCHIVE_PATH);
  } else {
    if (!existsSync(RELEASE_RUNTIME_ARCHIVE_URL))
      throw missingInstalledInput("declared-input-missing", "karst/runtime/karst.tgz");
    bytes = new Uint8Array(await readFile(RELEASE_RUNTIME_ARCHIVE_URL));
  }
  if (sha512Integrity(bytes) !== integrity)
    throw new TypeError("the release's runtime archive differs from its release metadata");
  return bytes;
}

/** The release's export copy of DM Sans (`ReleaseEjectPolicyV1.sansFont`), beside its metadata. */
const RELEASE_SANS_FONT_URL = new URL("frozen/project-browser/sans-font/", RELEASE_METADATA_URL);

function releaseSansFont(): ReadonlyMap<string, Uint8Array> {
  if (!existsSync(RELEASE_SANS_FONT_URL)) {
    throw missingInstalledInput("declared-input-missing", "karst/frozen/project-browser/sans-font");
  }
  return new Map(
    readdirSync(RELEASE_SANS_FONT_URL)
      .sort()
      .map((file) => [file, new Uint8Array(readFileSync(new URL(file, RELEASE_SANS_FONT_URL)))]),
  );
}

type ReleasePolicyResult =
  | { readonly ok: true; readonly policy: ReleaseEjectPolicyV1 }
  | { readonly ok: false; readonly diagnostic: ProjectExportDiagnosticV1 };

/**
 * Read the release policy, for a native eject also the release's font, and for a runtime-archive
 * export the runtime archive, turning a coded installation refusal into a result. A portable eject
 * reads neither; an availability probe never reads the archive.
 */
async function releaseInstallPolicy(
  read: () => Promise<ReleaseEjectPolicyV1>,
  native: boolean,
  runtimeArchive = false,
): Promise<ReleasePolicyResult> {
  let policy: ReleaseEjectPolicyV1;
  try {
    policy = await read();
  } catch (error) {
    return installRefusal(error, "package-manager policy");
  }
  if (native) {
    try {
      policy.sansFont();
    } catch (error) {
      return installRefusal(error, "catalog font");
    }
  }
  if (runtimeArchive) {
    try {
      await policy.runtimeArchive();
    } catch (error) {
      return installRefusal(error, "runtime archive");
    }
  }
  return { ok: true, policy };
}

function installRefusal(error: unknown, input: string): ReleasePolicyResult {
  if (!(error instanceof InstalledDependencyDiagnosticError)) throw error;
  const subject = error.params.subject;
  return {
    ok: false,
    diagnostic: Object.freeze({
      code: error.code,
      message:
        `eject needs the release's ${input}; ${subject} is unavailable ` +
        "(install a packed karst release)",
      repair: error.repair,
    }),
  };
}

const NATIVE_RECORD_ARGUMENTS = Object.freeze({
  npm: ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
  pnpm: ["install", "--lockfile-only", "--no-frozen-lockfile", "--ignore-scripts"],
} as const);

/**
 * The lockfile a re-openable export's manager recorded against the release check `karst start`
 * runs on it (KST_RELEASE_PACKAGE_ENTRY_INVALID and its neighbours): a failure surfaces here, with nothing written.
 */
async function recordedLockfileRefusal(
  stage: string,
  manager: "npm" | "pnpm",
  release: ReleasePackages,
): Promise<EjectV5Diagnostic | undefined> {
  const lockfile = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(join(stage, lockfile)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      ...ejectIntegrityFault("dependency-manager"),
      message: `${manager} wrote no ${lockfile} for the native export; nothing was written`,
    };
  }
  const checked = checkAcceptedLockfile({ [lockfile]: bytes }, release);
  if (checked.ok) return undefined;
  return {
    ...ejectNotExportable("release-policy"),
    message:
      `the lockfile ${manager} recorded does not hold the running release's packages ` +
      `(${checked.diagnostic.code} ${JSON.stringify(checked.diagnostic.params)}), so karst start would ` +
      "refuse this export; nothing was written",
  };
}

/**
 * The native export's server packages, declared in its `package.json`, enter the lockfile through
 * the project's manager in the staged tree. Only the lockfile is written:
 * no package is installed and no script runs; strict script policy is off as for every dependency
 * operation. The manifest's scaffolding rows then name the new bytes. `release`: the tree reopens
 * in Karst, so the recorded lockfile must pass the release check.
 */
async function recordNativeServerPackages(
  stage: string,
  runner: ProcessRunner,
  release: ReleasePackages | undefined,
): Promise<readonly EjectV5Diagnostic[]> {
  const manager = ejectPackageManagerV1(
    existsSync(join(stage, "pnpm-lock.yaml")) ? ["pnpm-lock.yaml"] : [],
  );
  const args = NATIVE_RECORD_ARGUMENTS[manager];
  const environment = {
    ...sanitizeInstallEnvironment(),
    npm_config_strict_allow_scripts: "false",
    pnpm_config_strict_dep_builds: "false",
  };
  let outcome: string;
  try {
    const { exitCode } = await runner.run(manager, args, stage, environment);
    if (exitCode === 0) {
      const refusal =
        release === undefined ? undefined : await recordedLockfileRefusal(stage, manager, release);
      if (refusal !== undefined) return [refusal];
      const manifestPath = join(stage, PORTABLE_EJECT_MANIFEST_PATH);
      await writeFile(
        manifestPath,
        await refreshNativeScaffoldingV2(await readFile(manifestPath, "utf8"), async (path) => {
          try {
            return new Uint8Array(await readFile(join(stage, path)));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
            throw error;
          }
        }),
      );
      return [];
    }
    outcome = `exited ${exitCode}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    outcome = "could not start";
  }
  return [
    {
      ...ejectIntegrityFault("dependency-manager"),
      message:
        `native export could not record its server packages: ` +
        `${manager} ${args.join(" ")} ${outcome}; nothing was written`,
    },
  ];
}

export function nodeEjectDependencies(): EjectCommandDependencies {
  const browserProfile = readValidatedBrowserRuntimeProfile();
  return Object.freeze({
    cwd: process.cwd(),
    projectFs: nodeProjectRootFileSystem,
    openHistory: (project: ValidatedProjectRoot) =>
      openProjectAcceptedHistoryReadOnly(project, browserProfile),
    controlChannel: nodeDuplexChannel,
    ...(browserProfile === undefined ? {} : { browserProfile }),
    releasePolicy: releaseEjectPolicy,
    processRunner: nodeProcessRunner,
    io: Object.freeze({
      out: (message: string) => console.log(message),
      error: (message: string) => console.error(message),
    }),
  });
}

type EjectRefusal = EjectDiagnostic | EjectV5Diagnostic | ProjectExportDiagnosticV1;
type AcceptedSelector = Parameters<
  AcceptedProjectHistoryReadOnly["loadAcceptedRevisionMaterial"]
>[0];

export type AcceptedHistoryEjectResult =
  | { readonly ok: true; readonly accepted: AcceptedSelector }
  | { readonly ok: false; readonly diagnostics: readonly [EjectRefusal, ...EjectRefusal[]] };

type AcceptedHistoryProjection =
  | {
      readonly ok: true;
      readonly accepted: AcceptedSelector;
      readonly files: ReadonlyMap<string, EjectFileBodyV5>;
      readonly releaseArchive: { readonly integrity: string | null } | null;
      /** Read when the revision has a `package.json`, as every native export's does. */
      readonly release: ReleaseEjectPolicyV1 | undefined;
    }
  | { readonly ok: false; readonly diagnostics: readonly [EjectRefusal, ...EjectRefusal[]] };

function refused(diagnostics: readonly EjectRefusal[]): {
  readonly ok: false;
  readonly diagnostics: readonly [EjectRefusal, ...EjectRefusal[]];
} {
  return { ok: false, diagnostics: diagnostics as readonly [EjectRefusal, ...EjectRefusal[]] };
}

/**
 * The one eject implementation: select the verified accepted revision, project
 * it (plus native scaffolding), and write it to an absent target. `karst eject` calls it over a
 * read-only history open; the service process's `export` control method streams the same projection. A portable
 * tree whose `karst` dependency is the release archive gets the project's archive; a native tree
 * records its server packages in its lockfile before it is published, and a tree that reopens in
 * Karst must then pass the release check.
 */
export async function ejectFromAcceptedHistory(
  history: AcceptedHistoryEjectReader,
  input: Readonly<{
    readonly selector?: AcceptedSelector;
    readonly name: string;
    readonly native?: NativeEjectOptionsV1;
    readonly release: () => Promise<ReleasePolicyResult>;
    readonly projectRoot: string;
    readonly processRunner: ProcessRunner;
    readonly outDir: string;
  }>,
): Promise<AcceptedHistoryEjectResult> {
  const projected = await projectAcceptedHistory(history, input);
  if (!projected.ok) return projected;
  const native = input.native;
  const archive = await projectReleaseArchive(input.projectRoot, projected.releaseArchive);
  if (!archive.ok) return archive;
  const releaseArchive = archive.bytes;
  const written = await writeEjectV5(projected.files, input.outDir, {
    ...(releaseArchive === undefined ? {} : { releaseArchive }),
    ...(native === undefined
      ? {}
      : {
          prepare: (stage: string) =>
            recordNativeServerPackages(
              stage,
              input.processRunner,
              native.karstConfig === true ? projected.release?.packages : undefined,
            ),
        }),
  });
  if (!written.ok) return refused(written.diagnostics);
  return { ok: true, accepted: projected.accepted };
}

/**
 * The project's `.karst-release/karst.tgz` for a tree whose `package.json` keeps the accepted
 * `file:` karst (`releaseArchive` non-null): the bytes the accepted lockfile names by digest.
 */
async function projectReleaseArchive(
  projectRoot: string,
  releaseArchive: { readonly integrity: string | null } | null,
): Promise<
  { readonly ok: true; readonly bytes: Uint8Array | undefined } | ReturnType<typeof refused>
> {
  if (releaseArchive === null) return { ok: true, bytes: undefined };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(join(projectRoot, EJECT_RELEASE_ARCHIVE_PATH)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return refused([
      {
        ...ejectNotExportable("release-archive"),
        message:
          `the accepted package.json depends on ` +
          `file:${EJECT_RELEASE_ARCHIVE_PATH}, which the project does not have; run karst upgrade to restore it`,
      },
    ]);
  }
  // The tree installs against the accepted lockfile's archive, which it names by digest.
  const integrity = sha512Integrity(bytes);
  if (releaseArchive.integrity !== integrity) {
    return refused([
      {
        ...ejectNotExportable("release-archive"),
        message:
          `the project's ${EJECT_RELEASE_ARCHIVE_PATH} ` +
          `(${integrity}) is not the archive the accepted lockfile records ` +
          `(${releaseArchive.integrity ?? "no integrity"}); run karst upgrade, then eject the upgraded revision`,
      },
    ]);
  }
  return { ok: true, bytes };
}

/** A project-root refusal in export form; the wire keeps the message without its code prefix. */
function projectRootRefusal(error: ProjectServiceDiagnosticError): ProjectExportDiagnosticV1 {
  return Object.freeze({
    code: error.code,
    message: error.message.slice(`${error.code}: `.length),
    repair: error.repair,
  });
}

/** Where `karst.config.json` holds each admission configuration key. */
const ADMISSION_SETTINGS: Readonly<Record<keyof AdmissionConfigurationV1, string>> = Object.freeze({
  defaultExecutor: "execution.defaultExecutor",
  interpreterProfile: "execution.interpreterProfile",
  nodeBuiltinImports: "execution.nodeBuiltinImports",
  attachmentHooks: "execution.attachmentHooks",
  runtimeTracking: "execution.runtimeTracking",
  reactiveJournal: "execution.reactiveJournal",
  ssr: "delivery.ssr",
  authoredSourceMaps: "delivery.authoredSourceMaps",
  effectsAnalysis: "admission.effectsAnalysis",
  candidateDiscoveryMode: "style.nfCandidateDiscovery",
  catalogCss: "style.catalogCss",
  routing: "routing",
  commit: "data.database.commit",
  databaseEngine: "data.database.kind",
});

/**
 * The project root's `karst.config.json` for a tree that reopens in Karst: its exact bytes, parsed
 * as the service parses them. Its admission configuration must be the selected revision's, or the
 * tree's first capture would not reproduce that revision. The comparison is under the native
 * profile, where `karst start` reopens the tree, whichever profile ran the eject.
 */
async function projectKarstConfig(
  projectRoot: string,
  accepted: Readonly<{
    readonly acceptedRevisionId: string;
    readonly admissionConfiguration: AdmissionConfigurationV1;
  }>,
): Promise<{ readonly ok: true; readonly bytes: Uint8Array } | ReturnType<typeof refused>> {
  const path = join(projectRoot, KARST_CONFIGURATION_FILENAME);
  let bytes: Uint8Array;
  let configuration: KarstConfiguration;
  try {
    bytes = new Uint8Array(await readFile(path));
    configuration = parseKarstConfiguration(Buffer.from(bytes).toString("utf8"), path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return refused([projectRootRefusal(projectRootMissing(projectRoot))]);
    if (isProjectServiceDiagnosticError(error)) return refused([projectRootRefusal(error)]);
    throw error;
  }
  const recorded = accepted.admissionConfiguration;
  const current = admissionConfigurationForConfiguration(configuration, "native");
  if (sameAdmissionConfigurationV1(recorded, current)) return { ok: true, bytes };
  const differing = Object.entries(ADMISSION_SETTINGS)
    .flatMap(([key, setting]) => {
      const name = key as keyof AdmissionConfigurationV1;
      return canonicalJson(recorded[name]) === canonicalJson(current[name])
        ? []
        : [[setting, recorded[name] ?? null] as const];
    })
    .sort(([left], [right]) => (left < right ? -1 : 1));
  return refused([diag5020(Object.fromEntries(differing), accepted.acceptedRevisionId)]);
}

/** Select the verified accepted revision and project it (plus native scaffolding), in memory. */
async function projectAcceptedHistory(
  history: AcceptedHistoryEjectReader,
  input: Readonly<{
    readonly selector?: AcceptedSelector;
    readonly name: string;
    readonly native?: NativeEjectOptionsV1;
    /** Read only when the revision has a `package.json`. */
    readonly release: () => Promise<ReleasePolicyResult>;
    /** The root whose `karst.config.json` an export with `native.karstConfig` carries. */
    readonly projectRoot: string;
  }>,
): Promise<AcceptedHistoryProjection> {
  const current = history.currentSelector();
  if (current === null) {
    return refused([
      {
        ...ejectNotExportable("current-accepted-project"),
        message: "portable eject requires a current accepted project",
      },
    ]);
  }
  const selector = input.selector ?? current;
  let loaded;
  try {
    loaded = await history.loadAcceptedRevisionMaterial(selector);
  } catch (error) {
    // Only an absent pair is a refusal; integrity failures (corrupt-closure and the like) are system faults.
    if (
      input.selector === undefined ||
      !(error instanceof AcceptedProjectHistoryRecoveryError && error.reason === "history-gap")
    )
      throw error;
    return refused([
      {
        ...ejectNotExportable("accepted-selector"),
        message:
          `portable eject refused: revision ${selector.acceptedRevisionId} with record ` +
          `${selector.acceptedRecordId} is not an accepted revision of this project`,
      },
    ]);
  }
  let release: ReleaseEjectPolicyV1 | undefined;
  if (acceptedDependencyManifestV1(loaded.material.source)) {
    const policy = await input.release();
    if (!policy.ok) return refused([policy.diagnostic]);
    release = policy.policy;
  }
  let karstConfig: Uint8Array | undefined;
  if (input.native?.karstConfig === true) {
    const config = await projectKarstConfig(input.projectRoot, loaded.accepted);
    if (!config.ok) return config;
    karstConfig = config.bytes;
  }
  const stylesheet = await retainedAcceptedStylesheetV2(loaded);
  const ejected = await ejectAcceptedProjectV2({
    loaded,
    name: input.name,
    stylesheet,
    ...(release === undefined ? {} : { release }),
    ...(input.native === undefined
      ? {}
      : {
          native: input.native,
        }),
    ...(karstConfig === undefined ? {} : { karstConfig }),
    readCatalogRecords: (digests) => history.readCatalogRecords(digests),
  });
  if (!ejected.ok) return refused(ejected.diagnostics);
  return {
    ok: true,
    accepted: Object.freeze({
      acceptedRevisionId: selector.acceptedRevisionId,
      acceptedRecordId: selector.acceptedRecordId,
    }),
    files: ejected.files,
    releaseArchive: ejected.releaseArchive,
    release,
  };
}

function wireDiagnostic(diagnostic: EjectRefusal): ProjectExportDiagnosticV1 {
  return Object.freeze({
    code: diagnostic.code,
    message: diagnostic.message,
    repair: diagnostic.repair,
  });
}

const encoder = new TextEncoder();

/** `--native`, Helm's and karstbox's Export: the runtime archive, embedded. */
const RUNTIME_EXPORT = Object.freeze({ karst: "runtime" } as const);
/** `--karst-compatible`: the options of a tree `karst start` reopens. */
const KARST_COMPATIBLE_EXPORT = Object.freeze({ karst: "accepted", karstConfig: true } as const);

type RecordedTree =
  | { readonly ok: true; readonly files: ReadonlyMap<string, Uint8Array> }
  | ReturnType<typeof refused>;

/**
 * The projected tree with its server packages recorded by the project's manager: written to a
 * private directory as `karst eject --native` writes it, the manager run there, and read back.
 */
async function recordedThroughManager(
  files: ReadonlyMap<string, EjectFileBodyV5>,
  releaseArchive: Uint8Array | undefined,
  runner: ProcessRunner,
  release: ReleasePackages | undefined,
): Promise<RecordedTree> {
  const parent = await mkdtemp(join(tmpdir(), "karst-export-"));
  try {
    const outDir = join(parent, "tree");
    const written = await writeEjectV5(files, outDir, {
      ...(releaseArchive === undefined ? {} : { releaseArchive }),
      prepare: (stage) => recordNativeServerPackages(stage, runner, release),
    });
    if (!written.ok) return refused(written.diagnostics);
    const tree = new Map<string, Uint8Array>();
    for (const entry of await readdir(outDir, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const path = join(entry.parentPath, entry.name);
      tree.set(relative(outDir, path).split(sep).join("/"), new Uint8Array(await readFile(path)));
    }
    return { ok: true, files: tree };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

/**
 * The projected tree with its `package-lock.json` resolved by the service's in-process resolver
 * (the browser runtime, where no manager runs), then its scaffolding rows refreshed.
 */
async function recordedThroughResolver(
  files: ReadonlyMap<string, EjectFileBodyV5>,
  resolve: ProjectExportLockfileV1,
): Promise<RecordedTree> {
  const tree = new Map(
    [...files].map(([path, body]) => [
      path,
      typeof body === "string" ? encoder.encode(body) : body,
    ]),
  );
  if (tree.has("pnpm-lock.yaml")) {
    return refused([
      {
        ...ejectNotExportable("browser-runtime-export"),
        message: "the browser runtime exports npm projects only; this project has pnpm-lock.yaml",
      },
    ]);
  }
  const archive = tree.get(EJECT_RUNTIME_ARCHIVE_PATH);
  const packageManifest = tree.get("package.json")!;
  const accepted = tree.get("package-lock.json") ?? null;
  let lockfile: Uint8Array;
  try {
    lockfile = await resolve({
      manifest: packageManifest,
      lockfile: accepted,
      archives: new Map(archive === undefined ? [] : [[EJECT_RUNTIME_ARCHIVE_PATH, archive]]),
    });
  } catch (error) {
    if (!(error instanceof DependencyRefusal)) throw error;
    return refused([
      Object.freeze({
        code: error.diagnostic.code,
        message: error.message,
        repair: error.diagnostic.repair as Readonly<Record<string, unknown>>,
      }),
    ]);
  }
  tree.set("package-lock.json", lockfile);
  const manifest = await refreshNativeScaffoldingV2(
    new TextDecoder().decode(tree.get(PORTABLE_EJECT_MANIFEST_PATH)),
    async (path) => tree.get(path),
  );
  tree.set(PORTABLE_EJECT_MANIFEST_PATH, encoder.encode(manifest));
  return { ok: true, files: tree };
}

/**
 * The service process's `export` implementation, which `karst start` injects into the project
 * service: the `--native` projection of `karst eject` with its server packages recorded in the
 * lockfile, as files in path order for the control server to stream. Natively the project's
 * manager records them (`processRunner`); the browser runtime's service passes its resolver
 * (`lockfile`). A `runtimeUrl` request depends on the runtime archive at that URL, which the
 * lockfile writer fetches once and the tree does not hold. A `karstConfig` request keeps the accepted `karst` (a `file:` one with the
 * project's release archive), records a lockfile that passes the release check, and carries the
 * project's `karst.config.json`.
 */
export function createProjectExporter(
  releasePolicy: () => Promise<ReleaseEjectPolicyV1>,
  processRunner: ProcessRunner = nodeProcessRunner,
): ProjectExporterV1 {
  return async ({ history, request, projectRoot, lockfile }) => {
    const refusal = (diagnostics: readonly EjectRefusal[]) =>
      Object.freeze({
        outcome: "refused" as const,
        diagnostics: diagnostics.map(wireDiagnostic) as [
          ProjectExportDiagnosticV1,
          ...ProjectExportDiagnosticV1[],
        ],
      });
    // The resolver keeps a matching `file:` karst row unread and runs no release check, so the
    // compatible form needs a manager.
    if (request.karstConfig === true && lockfile !== undefined)
      return refusal([
        {
          ...ejectNotExportable("browser-runtime-export"),
          message:
            "the browser runtime exports no --karst-compatible tree; it runs no package manager",
        },
      ]);
    const form: NativeEjectOptionsV1 =
      request.karstConfig === true
        ? KARST_COMPATIBLE_EXPORT
        : request.runtimeUrl !== undefined
          ? Object.freeze({ karst: "url", runtimeUrl: request.runtimeUrl })
          : RUNTIME_EXPORT;
    const native: NativeEjectOptionsV1 =
      request.database === undefined
        ? form
        : Object.freeze({ ...form, database: request.database });
    // The service process exports only natively.
    const policy = await releaseInstallPolicy(releasePolicy, true, native.karst === "runtime");
    if (!policy.ok)
      return Object.freeze({ outcome: "refused", diagnostics: [policy.diagnostic] as const });
    const result = await projectAcceptedHistory(history, {
      ...(request.selector === undefined ? {} : { selector: request.selector }),
      name: request.name,
      native,
      release: async () => policy,
      projectRoot,
    });
    if (!result.ok) return refusal(result.diagnostics);
    const archive = await projectReleaseArchive(projectRoot, result.releaseArchive);
    if (!archive.ok) return refusal(archive.diagnostics);
    const recorded =
      lockfile === undefined
        ? await recordedThroughManager(
            result.files,
            archive.bytes,
            processRunner,
            native.karst === "accepted" ? policy.policy.packages : undefined,
          )
        : await recordedThroughResolver(result.files, lockfile);
    if (!recorded.ok) return refusal(recorded.diagnostics);
    const files = [...recorded.files]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, bytes]) => Object.freeze({ path, bytes }));
    return Object.freeze({ outcome: "exported", ...result.accepted, files });
  };
}

/** Whether an export can run: the release policy every export reads first. */
async function projectExportAvailability(
  releasePolicy: () => Promise<ReleaseEjectPolicyV1>,
): Promise<ProjectExportAvailabilityV1> {
  const policy = await releaseInstallPolicy(releasePolicy, true);
  return policy.ok
    ? Object.freeze({ available: true })
    : Object.freeze({ available: false, diagnostic: policy.diagnostic });
}

/** The export modes of the current accepted revision (`nativeExportDatabasesV1`). */
async function projectExportDatabases(
  history: AcceptedHistoryEjectReader,
): Promise<ProjectExportDatabasesV1> {
  const current = history.currentSelector();
  if (current === null) throw new TypeError("export requires an accepted project");
  const databases = nativeExportDatabasesV1(await history.loadAcceptedRevisionMaterial(current));
  return Object.freeze({
    default: databases.default,
    refused:
      databases.refused.sqlite === undefined
        ? {}
        : Object.freeze({ sqlite: wireDiagnostic(databases.refused.sqlite) }),
  });
}

/** The exporter and its probes over one release policy, as `karst start` injects them. */
export function createProjectExportPort(
  releasePolicy: () => Promise<ReleaseEjectPolicyV1>,
): ProjectExportPortV1 {
  return Object.freeze({
    export: createProjectExporter(releasePolicy),
    availability: () => projectExportAvailability(releasePolicy),
    databases: ({ history }: { readonly history: AcceptedHistoryEjectReader }) =>
      projectExportDatabases(history),
  });
}

function report(
  diagnostics: readonly { readonly code?: string; readonly message?: string }[],
  dependencies: EjectCommandDependencies,
): void {
  for (const diagnostic of diagnostics) {
    dependencies.io.error(
      `${diagnostic.code ?? "KST_EJECT_INTEGRITY_FAILED"} ${diagnostic.message ?? "portable eject refused"}`,
    );
  }
}

/**
 * Ask a live service process for the export (its `export` control method streams the archive, its
 * lockfile already recorded), verify every byte against the tree's manifest, then write it to
 * `outDir` with the same absent-target writer. Returns `undefined` when no service process answers.
 */
async function ejectThroughLiveProject(
  project: ValidatedProjectRoot,
  dependencies: EjectCommandDependencies,
  input: Readonly<{
    selector?: AcceptedSelector;
    name: string;
    native: NativeEjectOptionsV1;
    outDir: string;
    composition?: "base" | "attachments";
  }>,
): Promise<number | undefined> {
  const probe = await probeFixedControlSocket(
    project,
    dependencies.projectFs,
    dependencies.browserProfile,
  );
  if (probe.kind !== "ready") return undefined;
  const result = await exportControl(project, dependencies.controlChannel, {
    name: input.name,
    ...(input.native.karstConfig === true ? { karstConfig: true } : {}),
    ...(input.native.database === undefined ? {} : { database: input.native.database }),
    ...(input.composition === undefined ? {} : { composition: input.composition }),
    ...(input.selector === undefined ? {} : { selector: input.selector }),
  });
  if (result === "stopped") return undefined;
  if (result.outcome === "refused") {
    report(result.diagnostics, dependencies);
    return 1;
  }
  // Verify every streamed byte against its manifest digest before writing anything to outDir.
  const admitted = await admitEjectFilesV5(result.files);
  if (!admitted.ok) {
    report(admitted.diagnostics, dependencies);
    return 1;
  }
  if (
    admitted.manifest.native === undefined ||
    admitted.manifest.accepted.acceptedRevisionId !== result.acceptedRevisionId ||
    admitted.manifest.accepted.acceptedRecordId !== result.acceptedRecordId
  ) {
    report([ejectIntegrityFault("export-result")], dependencies);
    return 1;
  }
  // The writer checks its roster against the manifest text. A kept `file:` karst's release archive
  // sits outside the manifest. A runtime-archive export never has one, so one in that reply fails
  // the roster check.
  const releaseArchive =
    input.native.karstConfig === true ? result.files.get(EJECT_RELEASE_ARCHIVE_PATH) : undefined;
  const tree = new Map<string, EjectFileBodyV5>(
    [...result.files]
      .filter(([path]) => releaseArchive === undefined || path !== EJECT_RELEASE_ARCHIVE_PATH)
      .map(([path, bytes]) => [
        path,
        path === PORTABLE_EJECT_MANIFEST_PATH ? new TextDecoder().decode(bytes) : bytes,
      ]),
  );
  const written = await writeEjectV5(tree, input.outDir, {
    ...(releaseArchive === undefined ? {} : { releaseArchive }),
  });
  if (!written.ok) {
    report(written.diagnostics, dependencies);
    return 1;
  }
  dependencies.io.out(`ejected ${result.acceptedRevisionId} → ${input.outDir}`);
  if (result.excludedAttachments !== undefined) {
    // A checkpoint export is base-only; it is not the composed application or a Stage-8 eject.
    dependencies.io.out(
      "base-only checkpoint export; attachments excluded: " +
        result.excludedAttachments
          .map((entry) => `${entry.programId}@${entry.revisionId} (${entry.status})`)
          .join(", "),
    );
  }
  return 0;
}

/** Export the exact current accepted material without opening an authoring toolchain. */
export async function runEjectCli(
  args: readonly string[],
  dependencies: EjectCommandDependencies = nodeEjectDependencies(),
): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args,
      options: {
        name: { type: "string" },
        revision: { type: "string" },
        record: { type: "string" },
        native: { type: "boolean" },
        "karst-compatible": { type: "boolean" },
        database: { type: "string" },
        composition: { type: "string" },
      },
      allowPositionals: true,
      tokens: true,
    });
  } catch {
    dependencies.io.error(EJECT_USAGE);
    return 2;
  }
  const requestedRevision = parsed.values.revision;
  const requestedRecord = parsed.values.record;
  const native = parsed.values.native === true;
  const composition = parsed.values.composition;
  const compatible = parsed.values["karst-compatible"] === true;
  const database = parsed.values.database;
  const repeated = (name: string) =>
    (parsed.tokens ?? []).filter((token) => token.kind === "option" && token.name === name).length >
    1;
  if (
    parsed.positionals.length !== 1 ||
    (requestedRevision === undefined) !== (requestedRecord === undefined) ||
    repeated("revision") ||
    repeated("record") ||
    repeated("composition") ||
    repeated("database") ||
    (composition !== undefined && composition !== "base" && composition !== "attachments") ||
    (database !== undefined && database !== "sqlite" && database !== "postgres") ||
    // `--karst-compatible` and `--database` select a native form.
    ((compatible || database !== undefined) && !native)
  ) {
    dependencies.io.error(EJECT_USAGE);
    return 2;
  }
  let requested: AcceptedSelector | undefined;
  if (typeof requestedRevision === "string" && typeof requestedRecord === "string") {
    try {
      requested = parseAcceptedProjectRevisionSelectorV2({
        acceptedRevisionId: requestedRevision,
        acceptedRecordId: requestedRecord,
      });
    } catch (error) {
      dependencies.io.error(
        `${error instanceof Error ? error.message : String(error)}\n${EJECT_USAGE}`,
      );
      return 2;
    }
  }
  const project = await validateProjectRoot(dependencies.cwd, dependencies.projectFs);
  const name = typeof parsed.values.name === "string" ? parsed.values.name : basename(project.root);
  const outDir = parsed.positionals[0]!;
  const form = compatible ? KARST_COMPATIBLE_EXPORT : RUNTIME_EXPORT;
  const nativeOptions: NativeEjectOptionsV1 | undefined = !native
    ? undefined
    : database === undefined
      ? form
      : Object.freeze({ ...form, database });
  // A native export always writes dependency files: its policy is read before history opens.
  let release = () =>
    releaseInstallPolicy(
      dependencies.releasePolicy,
      nativeOptions !== undefined,
      nativeOptions?.karst === "runtime",
    );
  if (nativeOptions !== undefined) {
    const policy = await release();
    if (!policy.ok) {
      report([policy.diagnostic], dependencies);
      return 1;
    }
    release = async () => policy;
    const live = await ejectThroughLiveProject(project, dependencies, {
      ...(requested === undefined ? {} : { selector: requested }),
      name,
      native: nativeOptions,
      outDir,
      ...(composition === undefined ? {} : { composition }),
    });
    if (live !== undefined) return live;
  }
  if (composition === "attachments") {
    // No live project answered, or the export is not native: the composed export is refused here too.
    report(composedExportRefusal().diagnostics, dependencies);
    return 1;
  }
  const history = await dependencies.openHistory(project);
  try {
    const result = await ejectFromAcceptedHistory(history, {
      ...(requested === undefined ? {} : { selector: requested }),
      name,
      ...(nativeOptions === undefined ? {} : { native: nativeOptions }),
      release,
      projectRoot: project.root,
      processRunner: dependencies.processRunner,
      outDir,
    });
    if (!result.ok) {
      report(result.diagnostics, dependencies);
      return 1;
    }
    dependencies.io.out(`ejected ${result.accepted.acceptedRevisionId} → ${outDir}`);
    return 0;
  } finally {
    await history.close();
  }
}
