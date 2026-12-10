/**
 * Independent program server admission against a pinned source image. This module admits only;
 * nothing here instantiates or publishes. The Worker runs it through `program-server-instance.ts`,
 * which instantiates, dispatches and disposes; `ModuleExecutor.activateProgram` owns the pin and
 * the successor message.
 *
 * The input is one program's server projection as the host child holds it: the NF record and every
 * roster unit (the successor message's content plus the units the host already held), and the
 * message's `binding.server`. Admission never links, encodes or hashes the record:
 * the issuer prepared and qualified it; the host checks only the facts that read values the issuer
 * cannot see. Steps, in order. Each refusal is coded and nothing is partially admitted:
 *
 * 1. Refuse an activation id this Worker already admitted (KST_PROGRAM_SERVER_BINDING_REFUSED `activation-reused`, advisory:
 *    the parent records every id first).
 * 2. Decode the record and each unit once (KST_EXECUTION_UNIT_UNDECODABLE) and require the program server program
 *    (KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-projection`, KST_EXECUTION_UNIT_UNDECODABLE `unsupported-abi`). Assemble the view by reference
 *    (`admitNfRecordView`, KST_EXECUTION_UNIT_UNDECODABLE `malformed` at `units` for an inconsistent view).
 * 3. Every record external target must be an `external-image` target naming the binding's source
 *    image and its `esm` partition (KST_PROGRAM_SERVER_BINDING_REFUSED `target-mismatch`).
 * 4. Take the pinned image's verified descriptor from the Worker (`servedDescriptor()`, verified
 *    once per Worker per `ReleaseImageId` against its served bytes, KST_SERVER_MODULE_UNAVAILABLE), then
 *    bind the source image: the pinned image itself, or an image the live Worker already serves as
 *    an unchanged-execution alias. Equal names or bytes are not
 *    correspondence (KST_PROGRAM_SOURCE_IMAGE_UNPROVEN).
 * 5. Arm the activation bound, then resolve every external slot against the pinned image's exact
 *    namespaces: the module must be a served server module and the export an own namespace member.
 *    `linked-call/1` requires a function; `live-value/1` admits any member and is
 *    read live at use, never snapshotted (KST_PROGRAM_EXTERNAL_BINDING_MISSING). A loader failure refuses KST_SERVER_MODULE_UNAVAILABLE
 *    `activation-failed` naming the module.
 * 6. Install the host registry from the pinned bridges and their actual exports, qualify the
 *    record's units against it and compose the execution (`qualifyNfRecordForHost`;
 *    KST_EXECUTION_PROFILE_UNSUPPORTED/KST_ADMISSION_ARTIFACT_MISMATCH).
 *
 * Submission issues each record against the image it names, so a KST_PROGRAM_EXTERNAL_BINDING_MISSING refusal under an exact or
 * alias binding is a host invariant failure. A user-side export removal surfaces earlier, through
 * reconciliation and suspension.
 *
 * Admission reads the image; it never writes image files. The only state it touches is the Worker's
 * namespace cache, which it fills through the Worker's own loader exactly as application install does.
 */
import { canonicalJsonText, hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  admitNfRecordView,
  admittedNfClaimOwnerV1,
  createNfHostUnitStore,
  keepNfHostUnitValue,
  nfHostUnitValue,
  qualifyNfRecordForHost,
  type AdmittedNfRecord,
  type QualifiedSharedNfExecution,
  type NfHostUnitStore,
  type SharedHostBindingRegistry,
} from "@karst/nf-interpreter/host-admission";
import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";
import {
  decodeNfRecordV1,
  decodeNfUnitV1,
  nfUnitDiagnostic,
  NfUnitError,
  type DecodedNfUnitV1,
  type NfDiagnostic,
  type NfExternalAbi,
  type NfRecordV1,
  type NfUnitDiagnostic,
  type ProgramAcceptedSelector,
  type RelaxedNfExecutionProfile,
  type ProgramNativeQuerySource,
} from "@karst/nf-core";
import {
  releaseImageIdOf,
  type NfRecordId,
  type ReleaseImageId,
  type ReleaseImageManifest,
} from "@karst/atlas";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  programServerBindingDiagnostic,
  type ProgramServerBindingDiagnostic,
} from "./program-server-diagnostics.js";
import {
  installServerInterpreterHostRegistry,
  serverInterpreterLibraryId,
} from "./shared-server-bindings.js";
import type { ServerExecutionImageId } from "./selected-artifact-admission.js";
import {
  SERVED_IMAGE_FILE,
  SERVED_ROUTES_FILE,
  serverModuleOutputPathOf,
} from "./server-module-artifact-digest.js";

/** Partition id of a source image's complementary ESM partition (project service `ESM_PARTITION`). */
export const SOURCE_IMAGE_ESM_PARTITION_ID = "esm";

const DECLARATION_GRAIN_ABI = "nf-declaration-grain/2";
/** The generated collection schema module's served path; a schema revision reloads it. */
const GENERATED_SCHEMA_MODULE_PATH = "__karst/db-schema.js";

/**
 * The live source-image worker a program projection is admitted into. The
 * Worker fills this from its own generation (`program-server-instance.ts`).
 */
export interface PinnedSourceImageWorker {
  readonly releaseImageId: ReleaseImageId;
  readonly version: string;
  /**
   * The pinned image's descriptor, verified against its served bytes. The
   * Worker verifies once per `ReleaseImageId` and returns the same result to
   * every admission (`servedDescriptorFor`); admission never reads or hashes
   * the served files.
   */
  readonly servedDescriptor: () => Promise<VerifiedServedDescriptor>;
  /** The worker's namespace cache and loader, shared with application install. */
  readonly namespaces: Map<string, Record<string, unknown>>;
  readonly importModule: (path: string) => Promise<Record<string, unknown>>;
  /** Arms the committed activation bound before any module import (as application install). */
  readonly beginActivation: (deadlineMs: number) => void;
  /** Execution correspondence key of this live worker. */
  readonly serverExecutionImageId: ServerExecutionImageId;
  /**
   * Full images this live worker serves: the parent's current
   * `LoadedVersion.aliases` keys, sent with each activation.
   */
  readonly aliases: ReadonlySet<ReleaseImageId>;
  /**
   * Program activation ids this worker has already admitted. Advisory: the
   * parent `ModuleExecutor` records every id before posting the activation.
   */
  readonly admittedActivationIds: ReadonlySet<string>;
  /**
   * The worker's execution revisions after a server module re-import (the boot image is revision
   * 0). Absent: every image this worker serves runs the boot revision's modules.
   */
  readonly revisions?: PinnedSourceImageRevisions;
}

/** Revision checks of {@link PinnedSourceImageWorker}: which images still run which modules. */
interface PinnedSourceImageRevisions {
  /** The revision whose image is {@link PinnedSourceImageWorker.releaseImageId}. */
  readonly current: number;
  /** The execution revision each alias was admitted under. */
  readonly ofAlias: ReadonlyMap<ReleaseImageId, number>;
  /** The served module paths re-imported by revisions after `revision`, read when binding. */
  readonly reloadedAfter: (revision: number) => ReadonlySet<string>;
}

/** The program half of a server successor's `binding.server`, as the parent posts it. */
export interface ProgramServerActivationBinding {
  readonly sourceReleaseImageId: ReleaseImageId;
  readonly acceptedSelector: ProgramAcceptedSelector;
  readonly programRevisionId: `mpr1_b3:${string}`;
  readonly activationId: string;
  readonly querySources: readonly ProgramNativeQuerySource[];
}

/** One program server program as the host child holds it (`fresh`). */
export interface ProgramServerInstallRequest {
  readonly recordId: string;
  /** The record value as the issuer encoded it; decoded here. */
  readonly record: unknown;
  /** Every roster unit's value, in roster order; each is decoded here, once. */
  readonly units: readonly unknown[];
  readonly binding: ProgramServerActivationBinding;
}

type ProgramServerTargetReason =
  | "module-missing"
  | "export-missing"
  | "export-not-callable"
  | "package-missing";

type ImageFaultReason = "activation-failed" | "invalid-layout";

export type ProgramServerAdmissionDiagnostic =
  | NfDiagnostic
  | NfUnitDiagnostic
  | ProgramServerBindingDiagnostic
  | {
      readonly code: "KST_SERVER_MODULE_UNAVAILABLE";
      readonly fault: "system";
      readonly reason: ImageFaultReason;
      readonly repair: {
        readonly id: "republish-version";
        readonly params: {
          readonly version: string;
          readonly reason: ImageFaultReason;
          readonly module?: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN";
      readonly fault: "system";
      readonly reason: "unproved-image-alias";
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: {
          readonly reason: "unproved-image-alias";
          readonly sourceReleaseImageId: ReleaseImageId;
          readonly pinnedReleaseImageId: ReleaseImageId;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_EXTERNAL_BINDING_MISSING";
      readonly fault: "system";
      readonly reason: ProgramServerTargetReason;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly reason: ProgramServerTargetReason;
          readonly module: string;
          readonly export: string;
        };
      };
    };

/** One external slot of the server projection, resolved to its source-image export. */
interface ProgramServerExternalRow {
  readonly importingModulePath: string;
  readonly localName: string;
  /** Canonical project source path of the ESM module that declares the export. */
  readonly targetModulePath: string;
  readonly exportName: string;
  readonly abi: NfExternalAbi;
}

/** One external binding resolved against the pinned image. */
interface AdmittedProgramExternalBinding {
  readonly row: ProgramServerExternalRow;
  /** Served `.js` key in the worker's namespace cache. */
  readonly namespaceKey: string;
  /** Reads the owner's current export (a live binding, never a copy). */
  read(): unknown;
}

export interface AdmittedProgramServerMaterial {
  /** Version Worker: the program instantiation input. */
  readonly worker: {
    readonly programRevisionId: `mpr1_b3:${string}`;
    readonly recordId: NfRecordId;
    readonly record: AdmittedNfRecord;
    readonly profile: RelaxedNfExecutionProfile;
    readonly execution: QualifiedSharedNfExecution;
    readonly hostRegistry: SharedHostBindingRegistry;
    /** The record's entries, in record order. */
    readonly entryIds: readonly string[];
    /** Canonical JSON of the record's profile header: an in-place update keeps it. */
    readonly profileKey: string;
  };
  /** Namespace loader: every external slot bound to the pinned image's exact export. */
  readonly namespaces: {
    readonly bindings: readonly AdmittedProgramExternalBinding[];
  };
  /** Readonly sources are dispatched through the application's admitted executor, not ESM namespace lookup. */
  readonly nativeQuerySources: readonly ProgramNativeQuerySource[];
  /** Unchanged-execution alias proof binding the source image to the pinned worker. */
  readonly alias: {
    readonly sourceReleaseImageId: ReleaseImageId;
    readonly pinnedReleaseImageId: ReleaseImageId;
    readonly binding: "exact" | "unchanged-execution-alias";
    readonly serverExecutionImageId: ServerExecutionImageId;
  };
  /**
   * Each unit as this admission decoded it and its host facts, by unit id: an in-place update's
   * admission (`previous`) reuses the decoded unit and facts of an unchanged unit id.
   */
  readonly hostUnits: NfHostUnitStore<DecodedNfUnitV1>;
  /** Pin/disposal owner: activation identity and the joins it is dispatched and retired by. */
  readonly pin: {
    readonly activationId: string;
    readonly programRevisionId: `mpr1_b3:${string}`;
    readonly acceptedSelector: ProgramAcceptedSelector;
    readonly pinnedReleaseImageId: ReleaseImageId;
    readonly pinnedVersion: string;
  };
}

export type ProgramServerAdmissionResult =
  | { readonly ok: true; readonly admitted: AdmittedProgramServerMaterial }
  | { readonly ok: false; readonly diagnostics: readonly ProgramServerAdmissionDiagnostic[] };

class Refusal extends Error {
  constructor(readonly diagnostics: readonly ProgramServerAdmissionDiagnostic[]) {
    super(diagnostics[0]?.code ?? "refused");
  }
}

function refuse(diagnostic: ProgramServerAdmissionDiagnostic): never {
  throw new Refusal([diagnostic]);
}

function refuseAll(diagnostics: readonly ProgramServerAdmissionDiagnostic[]): never {
  throw new Refusal(diagnostics);
}

function decoded<T>(decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    if (error instanceof NfUnitError) refuse(error.diagnostic);
    throw error;
  }
}

function qualificationRefusal(
  reason: "unsupported-projection",
  params: Readonly<Record<string, unknown>>,
): never {
  refuse(
    Object.freeze({
      code: "KST_EXECUTION_PROFILE_UNSUPPORTED" as const,
      fault: "user" as const,
      reason,
      repair: Object.freeze({
        id: "choose-supported-execution-profile",
        params: Object.freeze({ reason, ...params }),
      }),
    }),
  );
}

function imageFault(version: string, reason: ImageFaultReason, module?: string): never {
  refuse(
    Object.freeze({
      code: "KST_SERVER_MODULE_UNAVAILABLE" as const,
      fault: "system" as const,
      reason,
      repair: Object.freeze({
        id: "republish-version" as const,
        params: Object.freeze({ version, reason, ...(module === undefined ? {} : { module }) }),
      }),
    }),
  );
}

function targetRefusal(
  reason: ProgramServerTargetReason,
  module: string,
  exportName: string,
): never {
  refuse(
    Object.freeze({
      code: "KST_PROGRAM_EXTERNAL_BINDING_MISSING" as const,
      fault: "system" as const,
      reason,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({ reason, module, export: exportName }),
      }),
    }),
  );
}

function safeRelativePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.split("/").some((part) => part.length === 0 || part === "." || part === "..")
  );
}

/** The pinned image's verified served ESM descriptor and module sources. */
export interface ServedEsmDescriptor {
  readonly emitterAbi: string;
  /** Served `.js` key → verified UTF-8 module source. */
  readonly serverModules: Readonly<Record<string, string>>;
  readonly serverPackages: readonly string[];
  readonly serverTableEntities: Readonly<Record<string, string>>;
  readonly collectionGeneration?: string;
}

/** A served descriptor whose bytes were verified, with each bridge library id hashed at most once. */
export interface VerifiedServedDescriptor extends ServedEsmDescriptor {
  /** `serverInterpreterLibraryId` of the served module at `path`, memoized. */
  libraryIdOf(path: string): string;
}

export function verifiedServedDescriptorOf(
  descriptor: ServedEsmDescriptor,
): VerifiedServedDescriptor {
  const libraryIds = new Map<string, string>();
  return Object.freeze({
    ...descriptor,
    libraryIdOf(path: string): string {
      let id = libraryIds.get(path);
      if (id === undefined) {
        const source = descriptor.serverModules[path];
        if (source === undefined) throw new Error(`served descriptor has no module ${path}`);
        id = serverInterpreterLibraryId(source);
        libraryIds.set(path, id);
      }
      return id;
    },
  });
}

/**
 * Verify the pinned image's served descriptor and module bytes against its
 * `ReleaseImageId`. Each file is read, hashed and decoded once per call. Reads
 * only. The Worker calls this once per image through `servedDescriptorFor`.
 */
export async function pinnedSourceImageDescriptorOf(
  pinned: Pick<PinnedSourceImageWorker, "releaseImageId" | "version"> & {
    /** The loader ABI the image manifest must name. */
    readonly loaderEnvironmentAbi: string;
    /** The worker generation root: the served modules and the descriptor directory. */
    readonly moduleRoot: string;
    /** The directory of `served-image.json` and `served-routes.json`, relative to `moduleRoot`. */
    readonly descriptorDirectory: string;
    /**
     * A re-imported revision's frozen module table (served path -> file URL), through which its
     * modules are read; absent, each module is read at its own path under `moduleRoot`.
     */
    readonly modules?: ReadonlyMap<string, string>;
  },
): Promise<ServedEsmDescriptor> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const readVerified = async (path: string, reason: ImageFaultReason, url?: string) => {
    try {
      const file = url === undefined ? join(pinned.moduleRoot, path) : fileURLToPath(url);
      if (!(await lstat(file)).isFile()) imageFault(pinned.version, reason);
      const buffer = await readFile(file);
      const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      return { bytes, text: decoder.decode(bytes) };
    } catch (error) {
      if (error instanceof Refusal) throw error;
      imageFault(pinned.version, reason);
    }
  };
  const parse = (text: string, reason: ImageFaultReason): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      imageFault(pinned.version, reason);
    }
  };

  const imageJson = parse(
    (await readVerified(`${pinned.descriptorDirectory}/${SERVED_IMAGE_FILE}`, "activation-failed"))
      .text,
    "activation-failed",
  ) as { readonly releaseImageId?: unknown; readonly manifest?: ReleaseImageManifest } | null;
  if (
    typeof imageJson !== "object" ||
    imageJson === null ||
    imageJson.releaseImageId !== pinned.releaseImageId ||
    imageJson.manifest === undefined ||
    imageJson.manifest.v !== pinned.version ||
    imageJson.manifest.abi?.loader !== pinned.loaderEnvironmentAbi ||
    (await releaseImageIdOf(imageJson.manifest)) !== pinned.releaseImageId
  ) {
    imageFault(pinned.version, "activation-failed");
  }
  const routes = await readVerified(
    `${pinned.descriptorDirectory}/${SERVED_ROUTES_FILE}`,
    "invalid-layout",
  );
  const served = servedEsmRoutesOf(parse(routes.text, "invalid-layout"));
  if (served === undefined) imageFault(pinned.version, "invalid-layout");
  // The recorded served ESM entries are exactly routes.json plus the served
  // modules, each with its committed digest.
  const recorded = new Map(imageJson.manifest.entries.map((entry) => [entry.key, entry.digest]));
  const expectedKeys = [
    "routes.json",
    ...served.serverModulePaths.map((path) => `serverModules/${path}`),
  ].sort();
  const recordedKeys = [...recorded.keys()]
    .filter((key) => key === "routes.json" || key.startsWith("serverModules/"))
    .sort();
  if (
    recorded.size !== imageJson.manifest.entries.length ||
    recordedKeys.length !== expectedKeys.length ||
    recordedKeys.some((key, index) => key !== expectedKeys[index]) ||
    hashCanonicalId("b3:", routes.bytes) !== recorded.get("routes.json")
  ) {
    imageFault(pinned.version, "invalid-layout");
  }
  const serverModules: Record<string, string> = {};
  for (const path of served.serverModulePaths) {
    const module = await readVerified(path, "invalid-layout", pinned.modules?.get(path));
    if (hashCanonicalId("b3:", module.bytes) !== recorded.get(`serverModules/${path}`)) {
      imageFault(pinned.version, "invalid-layout", path);
    }
    serverModules[path] = module.text;
  }
  return servedEsmDescriptorOf(served, serverModules);
}

/** The ESM-relevant fields of a served image's `routes.json`. */
interface ServedEsmRoutes {
  readonly emitterAbi: string;
  readonly serverModulePaths: readonly string[];
  readonly serverPackages: readonly string[];
  readonly serverTableEntities: Readonly<Record<string, string>>;
  readonly collectionGeneration?: string;
}

/**
 * The served ESM fields of a parsed `routes.json`, or undefined when they are
 * malformed. Pure; the host and project-service's server successor issuer
 * share it. An image with no server module projection at all (a project
 * without a server function of its own: `serverModulePaths`, `serverPackages`,
 * `serverTableEntities` and `serverCollectionFacts` all absent) serves an
 * empty ESM partition: no modules, packages or tables. A program
 * there binds no application server export and imports no package; its own
 * server entries still run.
 */
function servedEsmRoutesOf(value: unknown): ServedEsmRoutes | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const routesJson = value as {
    readonly emitterAbi?: unknown;
    readonly serverModulePaths?: unknown;
    readonly serverPackages?: unknown;
    readonly serverTableEntities?: unknown;
    readonly serverCollectionFacts?: { readonly generation?: unknown };
  };
  if (
    typeof routesJson.emitterAbi === "string" &&
    routesJson.serverModulePaths === undefined &&
    routesJson.serverPackages === undefined &&
    routesJson.serverTableEntities === undefined &&
    routesJson.serverCollectionFacts === undefined
  ) {
    return Object.freeze({
      emitterAbi: routesJson.emitterAbi,
      serverModulePaths: Object.freeze([]),
      serverPackages: Object.freeze([]),
      serverTableEntities: Object.freeze({}),
    });
  }
  const serverModulePaths = routesJson.serverModulePaths;
  const serverPackages = routesJson.serverPackages;
  const tables = routesJson.serverTableEntities;
  if (
    typeof routesJson.emitterAbi !== "string" ||
    !Array.isArray(serverModulePaths) ||
    !serverModulePaths.every(safeRelativePath) ||
    new Set(serverModulePaths).size !== serverModulePaths.length ||
    !Array.isArray(serverPackages) ||
    serverPackages.some((entry) => typeof entry !== "string") ||
    typeof tables !== "object" ||
    tables === null ||
    Array.isArray(tables) ||
    Object.values(tables).some((entry) => typeof entry !== "string") ||
    (routesJson.serverCollectionFacts !== undefined &&
      typeof routesJson.serverCollectionFacts?.generation !== "string")
  ) {
    return undefined;
  }
  return Object.freeze({
    emitterAbi: routesJson.emitterAbi,
    serverModulePaths: Object.freeze([...(serverModulePaths as string[])]),
    serverPackages: Object.freeze([...(serverPackages as string[])]),
    serverTableEntities: Object.freeze({ ...(tables as Record<string, string>) }),
    ...(routesJson.serverCollectionFacts === undefined
      ? {}
      : { collectionGeneration: routesJson.serverCollectionFacts.generation as string }),
  });
}

/** The descriptor of served routes and their verified module sources (served `.js` key -> source). */
function servedEsmDescriptorOf(
  routes: ServedEsmRoutes,
  serverModules: Readonly<Record<string, string>>,
): ServedEsmDescriptor {
  return Object.freeze({
    emitterAbi: routes.emitterAbi,
    serverModules: Object.freeze({ ...serverModules }),
    serverPackages: routes.serverPackages,
    serverTableEntities: routes.serverTableEntities,
    ...(routes.collectionGeneration === undefined
      ? {}
      : { collectionGeneration: routes.collectionGeneration }),
  });
}

/**
 * Bind the source image to the pinned worker. Only an image this live worker already serves is the
 * same execution; a different image with equal module bytes is not. After a re-import the worker
 * runs a later revision's copies of the reloaded modules: an image of an older revision (exact or
 * alias) binds only when none of `boundModules` was reloaded since. The reloaded set is
 * importer-closed, so that covers the bound modules' dependencies too. A schema revision reloads
 * the generated schema module, which a program with database bindings binds.
 */
function bindSourceImage(
  sourceReleaseImageId: ReleaseImageId,
  pinned: PinnedSourceImageWorker,
  boundModules: readonly string[],
): AdmittedProgramServerMaterial["alias"] {
  let binding =
    sourceReleaseImageId === pinned.releaseImageId
      ? ("exact" as const)
      : pinned.aliases.has(sourceReleaseImageId)
        ? ("unchanged-execution-alias" as const)
        : undefined;
  const revisions = pinned.revisions;
  if (binding !== undefined && revisions !== undefined) {
    const revision =
      binding === "exact" ? revisions.current : revisions.ofAlias.get(sourceReleaseImageId);
    const reloaded = revision === undefined ? undefined : revisions.reloadedAfter(revision);
    if (reloaded === undefined || boundModules.some((path) => reloaded.has(path)))
      binding = undefined;
  }
  if (binding === undefined) {
    refuse(
      Object.freeze({
        code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN" as const,
        fault: "system" as const,
        reason: "unproved-image-alias" as const,
        repair: Object.freeze({
          id: "readmit-program" as const,
          params: Object.freeze({
            reason: "unproved-image-alias" as const,
            sourceReleaseImageId,
            pinnedReleaseImageId: pinned.releaseImageId,
          }),
        }),
      }),
    );
  }
  return Object.freeze({
    sourceReleaseImageId,
    pinnedReleaseImageId: pinned.releaseImageId,
    binding,
    serverExecutionImageId: pinned.serverExecutionImageId,
  });
}

async function namespaceOf(
  pinned: PinnedSourceImageWorker,
  namespaceKey: string,
): Promise<Record<string, unknown>> {
  const cached = pinned.namespaces.get(namespaceKey);
  if (cached !== undefined) return cached;
  let loaded: Record<string, unknown>;
  try {
    loaded = await pinned.importModule(namespaceKey);
  } catch {
    imageFault(pinned.version, "activation-failed", namespaceKey);
  }
  pinned.namespaces.set(namespaceKey, loaded);
  return loaded;
}

async function admit(
  request: ProgramServerInstallRequest,
  pinned: PinnedSourceImageWorker,
  previous: AdmittedProgramServerMaterial | undefined,
): Promise<AdmittedProgramServerMaterial> {
  const { binding } = request;
  if (pinned.admittedActivationIds.has(binding.activationId)) {
    refuse(programServerBindingDiagnostic("activation-reused", "activationId"));
  }
  // One decode of the record and of each unit (the host child's issuer data).
  const record: NfRecordV1 = decoded(() =>
    decodeNfRecordV1(request.record as object, { verify: "issuer" }),
  );
  if (record.projection !== "server") {
    qualificationRefusal("unsupported-projection", {
      projection: "server",
      profileProjection: record.projection,
    });
  }
  if (record.linkingAbi !== DECLARATION_GRAIN_ABI)
    refuse(nfUnitDiagnostic("unsupported-abi", "record.linkingAbi"));
  if (record.profile.sourceOwner !== "program")
    refuse(nfUnitDiagnostic("malformed", "record.profile.sourceOwner"));
  if (record.profile.relaxed.interpreterAbi !== INTERPRETER_ABI) {
    refuse(
      Object.freeze({
        code: "KST_ADMISSION_ARTIFACT_MISMATCH" as const,
        fault: "system" as const,
        reason: "profile-descriptor-mismatch" as const,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({
            reason: "profile-descriptor-mismatch",
            interpreterAbi: record.profile.relaxed.interpreterAbi,
          }),
        }),
      }),
    );
  }
  if (record.units.length !== request.units.length) refuse(nfUnitDiagnostic("malformed", "units"));
  workCount("server-host.program-install.units", record.units.length);
  const units = new Map<string, DecodedNfUnitV1>();
  // A unit the store holds under the same content-addressed id is that decoded unit.
  const hostUnits = previous?.hostUnits ?? createNfHostUnitStore<DecodedNfUnitV1>();
  let reused = 0;
  record.units.forEach(({ path, unitId }, index) => {
    let unit = nfHostUnitValue(hostUnits, unitId);
    if (unit === undefined) {
      unit = decoded(() => decodeNfUnitV1(request.units[index] as object, { verify: "issuer" }));
      keepNfHostUnitValue(hostUnits, unitId, unit);
    } else {
      reused += 1;
    }
    if (unit.unit.path !== path) refuse(nfUnitDiagnostic("malformed", `units[${index}].path`));
    units.set(path, unit);
  });
  if (previous !== undefined) workCount("server-host.program-install.units-reused", reused);
  const admitted = admitNfRecordView({
    record,
    id: request.recordId as NfRecordId,
    units,
  });
  // A record and units that do not form one view are units that contradict their record.
  if (!admitted.ok) refuse(nfUnitDiagnostic("malformed", "units"));

  // Every external target is the source image's own ESM partition.
  for (const row of record.externalTargets) {
    if (
      row.target.kind !== "external-image" ||
      row.target.releaseImageId !== binding.sourceReleaseImageId ||
      row.target.partitionId !== SOURCE_IMAGE_ESM_PARTITION_ID
    ) {
      refuse(programServerBindingDiagnostic("target-mismatch", `externalTargets.${row.slot}`));
    }
  }

  const descriptor = await pinned.servedDescriptor();
  // A program with database bindings (`karst/db` or its schema's tables, `karst/db/schema`) runs
  // on the Worker's collection schema: it also binds the generated schema module, which a schema
  // revision reloads.
  const alias = bindSourceImage(binding.sourceReleaseImageId, pinned, [
    ...record.externalTargets.map((row) => serverModuleOutputPathOf(row.targetModulePath)),
    ...(record.hostBindings.some(
      (row) => row.specifier === "karst/db" || row.specifier === "karst/db/schema",
    )
      ? [GENERATED_SCHEMA_MODULE_PATH]
      : []),
  ]);
  // No module has been imported for this admission yet. Arm the committed
  // activation bound first, as application install does.
  pinned.beginActivation(record.profile.relaxed.activationResources.deadlineMs);
  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const bindings: AdmittedProgramExternalBinding[] = [];
  for (const { unit } of units.values()) {
    for (const slot of unit.bindings) {
      if (slot.kind !== "external-export") continue;
      // The view admitted every unit slot against the record's table.
      const target = targets.get(slot.slot)!;
      const row: ProgramServerExternalRow = Object.freeze({
        importingModulePath: unit.path,
        localName: slot.local,
        targetModulePath: target.targetModulePath,
        exportName: target.exportName,
        abi: target.callAbi,
      });
      const namespaceKey = serverModuleOutputPathOf(row.targetModulePath);
      if (!Object.prototype.hasOwnProperty.call(descriptor.serverModules, namespaceKey)) {
        targetRefusal("module-missing", row.targetModulePath, row.exportName);
      }
      const namespace = await namespaceOf(pinned, namespaceKey);
      if (!Object.prototype.hasOwnProperty.call(namespace, row.exportName)) {
        targetRefusal("export-missing", row.targetModulePath, row.exportName);
      }
      if (row.abi === "linked-call/1" && typeof namespace[row.exportName] !== "function") {
        targetRefusal("export-not-callable", row.targetModulePath, row.exportName);
      }
      const exportName = row.exportName;
      bindings.push(Object.freeze({ row, namespaceKey, read: () => namespace[exportName] }));
    }
  }

  // Host bindings against this Worker's pinned bridges and their actual exports, then per-unit
  // qualification against those values and record-level composition.
  const hostRegistry = await installServerInterpreterHostRegistry({
    profile: {
      modules: [...units.values()].map(({ unit }) => ({
        modulePath: unit.path,
        profile: unit.profile,
      })),
      hostBindings: record.hostBindings,
      callGrants: record.callGrants,
    },
    partition: admittedNfClaimOwnerV1(admitted.record)!.view.partition,
    sources: descriptor.serverModules,
    libraryIdOf: descriptor.libraryIdOf,
    namespaces: pinned.namespaces,
    importModule: pinned.importModule,
    ...(previous === undefined ? {} : { previous: previous.worker.hostRegistry }),
  });
  const composed = qualifyNfRecordForHost({
    store: hostUnits,
    admitted: admitted.record,
    record,
    units,
    hostRegistry,
    ...(previous === undefined ? {} : { previous: previous.worker.execution }),
  });
  if (!composed.ok) refuseAll(composed.diagnostics);
  return Object.freeze({
    worker: Object.freeze({
      programRevisionId: binding.programRevisionId,
      recordId: request.recordId as NfRecordId,
      record: admitted.record,
      profile: record.profile.relaxed,
      execution: composed.execution,
      hostRegistry,
      entryIds: Object.freeze(record.entries.map((entry) => entry.entryId)),
      profileKey: canonicalJsonText(record.profile),
    }),
    namespaces: Object.freeze({ bindings: Object.freeze(bindings) }),
    nativeQuerySources: binding.querySources,
    alias,
    hostUnits,
    pin: Object.freeze({
      activationId: binding.activationId,
      programRevisionId: binding.programRevisionId,
      acceptedSelector: binding.acceptedSelector,
      pinnedReleaseImageId: pinned.releaseImageId,
      pinnedVersion: pinned.version,
    }),
  });
}

/**
 * Admit one program server program (record, units and `binding.server`) into a pinned
 * source-image worker. See the module comment for the steps and codes.
 */
export async function admitProgramServerMaterial(
  request: ProgramServerInstallRequest,
  pinned: PinnedSourceImageWorker,
  /**
   * The material this Worker admitted for the activation's running record (an in-place update):
   * its decoded units of unchanged ids, host registry, unit store and composition are reused.
   */
  previous?: AdmittedProgramServerMaterial,
): Promise<ProgramServerAdmissionResult> {
  try {
    return { ok: true, admitted: await admit(request, pinned, previous) };
  } catch (error) {
    if (error instanceof Refusal)
      return { ok: false, diagnostics: Object.freeze([...error.diagnostics]) };
    throw error;
  }
}
