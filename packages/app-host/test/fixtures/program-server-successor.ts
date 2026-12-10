/**
 * Program server programs against a selected source image, prepared the way submission prepares
 * them: declaration-grain server projection, every project
 * import a candidate external row targeting the image's `esm` partition, one cold preparation into
 * a record and units, sent as a server successor message (`nf-successor/6`).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  deriveNfProjectionsCold,
  programInlineServerView,
  prepareNfUnitsCold,
  type PreparedNfRecord,
} from "@karst/nf-interpreter";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  buildDeclIndex,
  encodeNfSuccessorV1,
  isProjectSpecifier,
  RELAXED_PROFILE_ID,
  programNativeQuerySourcesOf,
  type NfExternalAbi,
  type NfRecordV1,
  type NfProjectEnvelope,
  type RelaxedNfExecutionProfile,
  type ProgramNativeQuerySource,
  type PartitionManifest,
  type SharedNfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import type { NfRecordId, ReleaseImageId } from "@karst/atlas";

import {
  pinnedSourceImageDescriptorOf,
  SOURCE_IMAGE_ESM_PARTITION_ID,
  type ProgramServerActivationBinding,
  type ProgramServerInstallRequest,
  type ServedEsmDescriptor,
} from "../../src/program-server-admission.js";
import { serverInterpreterEnvironmentModulePath, serverInterpreterHostBindings } from "../../src/shared-server-bindings.js";
import { MODULE_EXECUTOR_ENVIRONMENT_ABI } from "../../src/module-executor-contract.js";
import { NF_TEST_PROFILE } from "./nf.js";
import {
  selectedArtifactExecutionSlotOf,
  type AdmittedSelectedArtifact,
} from "../../src/selected-artifact-admission.js";

export const PROGRAM_SERVER_PROFILE: RelaxedNfExecutionProfile = Object.freeze({
  id: RELAXED_PROFILE_ID,
  projection: "server",
  interpreterAbi: "interpreter/1",
  crossing: "relaxed",
  externalCallAbi: "linked-call/1",
  liveValueAbi: "live-value/1",
  activationResources: Object.freeze({ fuel: 10_000, allocation: 10_000, deadlineMs: 5_000, nfMetering: "deterministic" }),
  invocationResources: Object.freeze({ fuel: 100_000, allocation: 100_000, deadlineMs: 5_000, nfMetering: "deterministic" }),
}) as RelaxedNfExecutionProfile;

const VEHICLE = Object.freeze({ catalogRecords: NO_CATALOG_RECORDS_V1,
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>(),
});

const PROGRAM_LINK_OPTIONS = Object.freeze({ jsxTagReferences: true, declarationOwnership: true });
const DECODER = new TextDecoder();

/** One prepared program server program and the successor messages it is sent as. */
export interface ProgramServerFixture {
  /** The program half of `binding.server` every message of this fixture carries. */
  readonly binding: ProgramServerActivationBinding;
  readonly recordId: NfRecordId;
  readonly record: NfRecordV1;
  readonly prepared: PreparedNfRecord;
  /** The message with every unit (`basis: null`). */
  readonly bytes: Uint8Array;
  /** The Worker install input the host child posts: the record and every roster unit, parsed. */
  readonly request: ProgramServerInstallRequest;
  /** Server entry id by the root function's local name (an inline site's reserved name). */
  readonly entries: ReadonlyMap<string, string>;
}

export interface ProgramServerFixtureInput {
  /** Every project file the projection resolves against (application and program). */
  readonly project: NfProjectEnvelope;
  readonly programPath: string;
  /** The program's other modules, owned by its partition beside `programPath`. */
  readonly programModulePaths?: readonly string[];
  /** Imported export names bound live; every other import uses the call ABI. */
  readonly live: readonly string[];
  /** The pinned image's served descriptor: its bridges fix the host binding rows. */
  readonly descriptor: ServedEsmDescriptor;
  readonly sourceReleaseImageId: ReleaseImageId;
  /** The image the external rows target. Default: the source image. */
  readonly targetImageId?: ReleaseImageId;
  readonly partitionId?: string;
  readonly programRevisionId?: `mpr1_b3:${string}`;
  readonly activationId?: string;
  readonly profile?: RelaxedNfExecutionProfile;
  readonly moduleProfile?: "relaxed" | "strict";
}

/** The server successor message of `fixture` against `basis` (a record the host holds), or with every unit. */
export function successorOf(
  fixture: Pick<ProgramServerFixture, "binding" | "prepared">,
  basis: Pick<ProgramServerFixture, "recordId" | "record"> | null = null,
  binding: ProgramServerActivationBinding = fixture.binding,
): Uint8Array {
  const held = new Set(basis?.record.units.map((row) => row.unitId) ?? []);
  const units = [...fixture.prepared.units.values()]
    .filter((unit) => !held.has(unit.id))
    .map((unit) => ({ id: unit.id, bytes: unit.bytes }));
  return encodeNfSuccessorV1({
    abi: "nf-successor/6",
    projection: "server",
    basis: basis?.recordId ?? null,
    record: {
      id: fixture.prepared.id,
      bytes: fixture.prepared.recordBytes,
      parts: fixture.prepared.recordParts,
    },
    units,
    correspondence: null,
    binding: {
      kind: "server",
      sourceReleaseImageId: binding.sourceReleaseImageId,
      acceptedSelector: binding.acceptedSelector,
      program: {
        programRevisionId: binding.programRevisionId,
        activationId: binding.activationId,
        querySources: binding.querySources,
      },
    },
  });
}

/** Prepare one program server program and its full successor message. */
export function programServerFixture(input: ProgramServerFixtureInput): ProgramServerFixture {
  const { project, programPath } = input;
  const programPaths = [programPath, ...(input.programModulePaths ?? [])];
  const derived = deriveNfProjectionsCold({ project, interpretedModulePaths: programPaths, serverPartitionId: "program-server" });
  if (!derived.ok) throw new Error(`fixture projection refused: ${JSON.stringify(derived.diagnostics)}`);
  const files = programPaths.map((path) => project.files.find((candidate) => candidate.path === path)!);
  const live = new Set(input.live);
  // As assembly: each import resolves through the declaration index to its declaring module,
  // also through a re-export.
  const index = buildDeclIndex(project.files);
  const target = {
    kind: "external-image" as const,
    releaseImageId: input.targetImageId ?? input.sourceReleaseImageId,
    partitionId: input.partitionId ?? SOURCE_IMAGE_ESM_PARTITION_ID,
  };
  // An import of another program module is internal to the partition.
  const externalPartitions = files.flatMap((file) =>
    file.imports
      .filter((binding) => isProjectSpecifier(binding.specifier))
      .flatMap((binding) => {
        const declared = index.imports.get(file.path)!.get(binding.local)!;
        if (programPaths.includes(declared.modulePath)) return [];
        return [{
          localSlot: `external:${binding.local}`,
          importingModulePath: file.path,
          localName: binding.local,
          target,
          exportName: declared.localName,
          callAbi: (live.has(binding.imported) ? "live-value/1" : "linked-call/1") as NfExternalAbi,
        }];
      }),
  );
  const manifest: PartitionManifest = {
    partitionId: "program-server",
    projection: "server",
    ownedModules: files.map((file) => ({ modulePath: file.path, moduleId: file.module.id })),
    owned: derived.projections.owners
      .filter((owner) => owner.projection === "server")
      .map(({ modulePath, localName, nodeId, cellKind }) => ({ modulePath, localName, nodeId, cellKind })),
    entries: derived.projections.serverEntries.map((entry) => ({
      entryId: entry.entryId,
      modulePath: entry.modulePath,
      exportName: entry.localName,
      callAbi: "linked-call/1" as const,
    })),
    externalPartitions,
    partitionDependencyEdges: externalPartitions.length === 0
      ? []
      : [{ fromPartitionId: "program-server", toPartitionId: target.partitionId }],
    // Capability imports carry the same classification as source assembly.
    environment: files.flatMap((file) =>
      file.imports
        .filter((binding) => !isProjectSpecifier(binding.specifier))
        .map((binding) => ({
          localSlot: `environment:${binding.local}`,
          importingModulePath: file.path,
          localName: binding.local,
          specifier: binding.specifier,
          importedName: binding.imported,
          bindingClass: binding.specifier.startsWith("karst/") ? "capability" as const : "library" as const,
        })),
    ),
    crossHostLinks: [],
  };
  const modules = programPaths.map((modulePath) => ({ modulePath, profile: input.moduleProfile ?? "relaxed" as const }));
  const profile: SharedNfExecutionProfile = {
    id: "unified-interpreter/v1",
    projection: "server",
    sourceOwner: "program",
    defaults: { defaultExecutor: { client: "esm", server: "esm" }, interpreterProfile: "relaxed" },
    programProfile: null,
    modules,
    relaxed: input.profile ?? PROGRAM_SERVER_PROFILE,
    strict: NF_TEST_PROFILE,
    hostBindings: [],
    callGrants: [],
  };
  const cold = prepareNfUnitsCold({ project, manifest, options: PROGRAM_LINK_OPTIONS, profile });
  if (!cold.ok) throw new Error(`fixture preparation refused: ${JSON.stringify(cold.diagnostics)}`);
  const used = cold.units.usedEnvironment;
  // A bridge the image does not serve still gets a row (over placeholder bytes), so the host's
  // own bridge check is what refuses it.
  const sources: Record<string, string> = { ...input.descriptor.serverModules };
  for (const row of used) {
    const path = serverInterpreterEnvironmentModulePath(row.specifier);
    sources[path] ??= `// ${row.specifier} is not served by this image\n`;
  }
  const completed = cold.units.complete({
    hostBindings: serverInterpreterHostBindings({ ...manifest, environment: [...used] }, modules, sources),
    partitionDependencyEdges: cold.units.usedExternals.length === 0 ? [] : manifest.partitionDependencyEdges,
  });
  if (!completed.ok) throw new Error(`fixture record refused: ${JSON.stringify(completed.diagnostics)}`);
  const prepared = completed.prepared;
  const querySources: readonly ProgramNativeQuerySource[] = programNativeQuerySourcesOf(
    { project, modules: prepared.view.modules, bindings: prepared.view.bindings },
    { sourceModulePaths: programPaths },
  );
  const binding: ProgramServerActivationBinding = Object.freeze({
    sourceReleaseImageId: input.sourceReleaseImageId,
    acceptedSelector: Object.freeze({
      acceptedRevisionId: `apr2_b3:${"d".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      acceptedRecordId: `aprr3_b3:${"e".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
    }),
    programRevisionId: input.programRevisionId ?? `mpr1_b3:${"c".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    activationId: input.activationId ?? globalThis.crypto.randomUUID(),
    querySources,
  });
  const parsed = (bytes: Uint8Array): unknown => JSON.parse(DECODER.decode(bytes));
  return Object.freeze({
    binding,
    recordId: prepared.id,
    record: prepared.record,
    prepared,
    bytes: successorOf({ binding, prepared }),
    request: Object.freeze({
      recordId: prepared.id,
      // The host child receives the in-memory record value (host bindings expanded) by clone.
      record: structuredClone(prepared.record),
      units: prepared.record.units.map((row) => parsed(prepared.units.get(row.path)!.bytes)),
      binding,
    }),
    entries: new Map(derived.projections.serverEntries.map((entry) => [entry.localName, entry.entryId])),
  });
}

/** The pinned image's served descriptor, laid out exactly as the Worker generation holds it. */
async function descriptorOf(selected: AdmittedSelectedArtifact): Promise<ServedEsmDescriptor> {
  const slot = selectedArtifactExecutionSlotOf(selected);
  if (slot === undefined) throw new Error("selected execution slot is absent");
  const root = await mkdtemp(join(tmpdir(), "karst-program-descriptor-"));
  try {
    for (const entry of slot.layout) {
      const destination = entry.key === "routes.json"
        ? join(root, "__karst", "served-routes.json")
        : entry.key.startsWith("serverModules/")
          ? join(root, entry.key.slice("serverModules/".length))
          : undefined;
      if (destination === undefined) continue;
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, entry.bytes);
    }
    await mkdir(join(root, "__karst"), { recursive: true });
    await writeFile(join(root, "__karst", "served-image.json"), slot.imageRecordBytes);
    return await pinnedSourceImageDescriptorOf({
      moduleRoot: root,
      releaseImageId: selected.releaseImageId,
      version: selected.artifact.v,
      descriptorDirectory: "__karst",
      loaderEnvironmentAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export interface ProgramServerSuccessorInput {
  /** The selected source image the message names. */
  readonly selected: AdmittedSelectedArtifact;
  /** Application source files as the program's NF project sees them. */
  readonly appFiles: readonly { readonly path: string; readonly source: string }[];
  readonly programPath: string;
  readonly programSource: string;
  /** The program's other modules (a multi-module program). */
  readonly programFiles?: readonly { readonly path: string; readonly source: string }[];
  /** Imported export names bound live; every other import uses the call ABI. */
  readonly live: readonly string[];
  readonly programRevisionId?: `mpr1_b3:${string}`;
  readonly activationId?: string;
  readonly profile?: RelaxedNfExecutionProfile;
  /** The program module's fixed profile (default relaxed). */
  readonly moduleProfile?: "relaxed" | "strict";
}

/** Normalize the program module with the application files and prepare its server program. */
export async function programServerSuccessor(input: ProgramServerSuccessorInput): Promise<ProgramServerFixture> {
  const programFiles = input.programFiles ?? [];
  const normalized = await normalizeProjectModules(
    [{ path: input.programPath, source: input.programSource }, ...programFiles, ...input.appFiles],
    VEHICLE,
  );
  // Submission prepares the program linked view: one reserved server function per inline site.
  const view = programInlineServerView(
    normalized.files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
    [input.programPath, ...programFiles.map((file) => file.path)]);
  if (!view.ok) throw new Error(`fixture view refused: ${JSON.stringify(view.diagnostics)}`);
  return programServerFixture({
    project: {
      files: view.files,
      exports: projectExportRowsV1(normalized.files),
    },
    programPath: input.programPath,
    ...(programFiles.length === 0 ? {} : { programModulePaths: programFiles.map((file) => file.path) }),
    live: input.live,
    descriptor: await descriptorOf(input.selected),
    sourceReleaseImageId: input.selected.releaseImageId as ReleaseImageId,
    ...(input.programRevisionId === undefined ? {} : { programRevisionId: input.programRevisionId }),
    ...(input.activationId === undefined ? {} : { activationId: input.activationId }),
    ...(input.profile === undefined ? {} : { profile: input.profile }),
    ...(input.moduleProfile === undefined ? {} : { moduleProfile: input.moduleProfile }),
  });
}

/** The same program's full message under a fresh or given activation id. */
export function reissued(fixture: ProgramServerFixture, activationId: string = globalThis.crypto.randomUUID()): Uint8Array {
  return successorOf(fixture, null, { ...fixture.binding, activationId });
}

/**
 * The in-place update message of `target` for `running`'s activation: the target record against
 * the record the activation runs, carrying only the units it lacks.
 */
export function updateOf(target: ProgramServerFixture, running: Pick<ProgramServerFixture, "recordId" | "record" | "binding">): Uint8Array {
  return successorOf(target, running, { ...target.binding, activationId: running.binding.activationId });
}
