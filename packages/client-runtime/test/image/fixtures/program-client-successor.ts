/**
 * Test issuer for program client successor messages. It
 * performs the same steps as project-service's `issueProgramClientSuccessor` without the store:
 * declaration-grain ownership, a client partition whose external rows target the client image
 * ESM partition, environment rows for bare imports, the derived cross-host rows, assembly's
 * client entries (every exported client component, `client:<modulePath>#<name>`), one cold
 * preparation whose units carry their modules' authored-site rows, and one
 * `nf-successor/6` message with a `program-client` binding.
 *
 * State evidence follows the issuer's rule: a message for a revision with a predecessor carries
 * correspondence from the record this fixture last issued for that predecessor, on any image (the
 * record a mount of it runs and reports, also after it followed an image reveal), else none. Every unit is sent unless `units: "missing"` asks
 * for only the units that record lacks.
 */
import { deriveNfProjectionsCold, prepareNfRecordCold, type PreparedNfRecord } from "@karst/nf-interpreter";
import { hashCanonicalId } from "@karst/crypto";
import { deriveAuthenticatedAuthoredSiteRows } from "../../../../authoring/src/program-admission";
import { normalizeProjectModules, projectExportRowsV1 } from "@karst/nf-transform";
import {
  buildDeclIndex,
  declarationLocalNames,
  encodeNfSuccessorV1,
  isProjectSpecifier,
  PROGRAM_CLIENT_IMAGE_PARTITION_ID,
  RELAXED_PROFILE_ID,
  programNativeQuerySourcesOf,
  type NfCorrespondenceV1,
  type NfExchangeBindingV1,
  type NfProjectEnvelope,
  type NfSuccessorV1,
  type ProgramExportRosterRow,
  type RelaxedNfExecutionProfile,
  type PartitionManifest,
  type SharedNfExecutionProfile,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { programAuthoredSiteRosterV1, type AuthoredSiteRosterRow, type NfRecordId, type ReleaseImageId } from "@karst/atlas";

export const PROGRAM_CLIENT_LIBRARY_ID = `b3:${"1".repeat(32)}`;
/** Fixture compatibility identity for an installed non-base library. */
export const PROGRAM_CLIENT_ECOSYSTEM_ID = `b3:${"7".repeat(32)}`;
const BASE_LIBRARY_SPECIFIERS: ReadonlySet<string> = new Set(["solid-js", "@solidjs/web", "@solidjs/signals"]);

export const PROGRAM_CLIENT_PROFILE: RelaxedNfExecutionProfile = {
  id: RELAXED_PROFILE_ID,
  projection: "client",
  interpreterAbi: "interpreter/1",
  crossing: "relaxed",
  externalCallAbi: "linked-call/1",
  liveValueAbi: "live-value/1",
  activationResources: { fuel: 10_000, allocation: 10_000, deadlineMs: 1_000, nfMetering: "deterministic" },
  invocationResources: { fuel: 100_000, allocation: 100_000, deadlineMs: 5_000, nfMetering: "deterministic" },
};

const VEHICLE = Object.freeze({
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>(),
});

const CALLABLE_KINDS: ReadonlySet<string> = new Set(["FuncDecl", "ComponentDecl"]);
const DEFAULT_REVISION = `mpr1_b3:${"c".repeat(32)}` as const;

type ProgramClientBindingV1 = Extract<NfExchangeBindingV1, { readonly kind: "program-client" }>;

export interface ProgramClientSuccessorFixture {
  /** Canonical message bytes, as the gateway splices them into an answer. */
  readonly bytes: Uint8Array;
  /** The parsed message, as an answer's JSON parse yields it. */
  readonly message: NfSuccessorV1;
  readonly binding: ProgramClientBindingV1;
  readonly prepared: PreparedNfRecord;
  /** The NF record id the message carries. */
  readonly recordId: NfRecordId;
}

/** Last issued record per revision: the record a mount of that revision runs. */
const issued = new Map<string, PreparedNfRecord>();

export async function programClientSuccessorFor(input: {
  readonly app: Readonly<Record<string, string>>;
  readonly programPath: string;
  readonly program: string;
  readonly image: ReleaseImageId;
  readonly libraryId?: string;
  /** The installed library identity non-base specifiers bind (default `PROGRAM_CLIENT_ECOSYSTEM_ID`). */
  readonly ecosystemId?: string;
  readonly activationId?: string;
  /** Default `mpr1_b3:c…c`; an in-place update names another revision of the same program. */
  readonly programRevisionId?: string;
  readonly predecessorProgramRevisionId?: `mpr1_b3:${string}` | null;
  /** Package export membership the normalizer admits (production: `acceptedSourceAuthorImportableMembership`). Default: none. */
  readonly authorImportableMembership?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Authored pins, breaks and catalog rows the evidence carries (default: none). */
  readonly transition?: Pick<NfCorrespondenceV1, "breaks" | "catalogPairs" | "catalogResets">;
  /** `none`: no evidence even when the predecessor's record is known. */
  readonly correspondence?: "issuer" | "none";
  /** A streamed candidate: its stream position; the evidence step is `candidate`. */
  readonly stream?: { readonly streamId: string; readonly seq: number };
  /** `missing`: only the units the basis record lacks (the issuer's delivery). Default: every unit. */
  readonly units?: "all" | "missing";
  /** The record's relaxed profile (default `PROGRAM_CLIENT_PROFILE`). */
  readonly relaxed?: RelaxedNfExecutionProfile;
  /** Rewrites the issued binding (negative controls). */
  readonly binding?: (binding: ProgramClientBindingV1) => ProgramClientBindingV1;
}): Promise<ProgramClientSuccessorFixture> {
  const sources = [{ path: input.programPath, source: input.program },
    ...Object.entries(input.app).map(([path, source]) => ({ path, source }))];
  const normalized = await normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1, ...VEHICLE,
    ...(input.authorImportableMembership === undefined ? {} : { authorImportableMembership: input.authorImportableMembership }) });
  const project: NfProjectEnvelope = {
    files: normalized.files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
    exports: projectExportRowsV1(normalized.files),
  };
  const derived = deriveNfProjectionsCold({
    project,
    interpretedModulePaths: [input.programPath],
    serverPartitionId: "program-server",
  });
  if (!derived.ok) throw new Error(`fixture projection refused: ${JSON.stringify(derived.diagnostics)}`);
  const file = project.files.find((candidate) => candidate.path === input.programPath)!;
  const index = buildDeclIndex(project.files);
  const roster: ProgramExportRosterRow[] = file.imports
    .filter((binding) => isProjectSpecifier(binding.specifier))
    .map((binding) => {
      const declared = index.imports.get(input.programPath)!.get(binding.local)!;
      return {
        importingModulePath: input.programPath,
        localName: binding.local,
        targetModulePath: declared.modulePath,
        exportName: declared.localName,
        abi: CALLABLE_KINDS.has(index.decls.get(declared)!.declKind)
          ? "linked-call/1" as const
          : "live-value/1" as const,
      };
    });
  const clientOwned = new Set(derived.projections.owners
    .filter((owner) => owner.projection === "client")
    .map((owner) => owner.localName));
  const components = file.module.children
    .filter((node) => node.kind === "ComponentDecl" && (node.exported === true || node.defaultExport === true))
    .filter((node) => clientOwned.has(declarationLocalNames(node)[0]!));
  const entries = components
    .map((node) => declarationLocalNames(node)[0]!)
    .map((name) => ({
      entryId: `client:${input.programPath}#${name}`,
      modulePath: input.programPath,
      exportName: name,
      callAbi: "linked-call/1" as const,
    }))
    .sort((left, right) => (left.entryId < right.entryId ? -1 : left.entryId > right.entryId ? 1 : 0));
  const target = {
    kind: "external-image" as const,
    releaseImageId: input.image,
    partitionId: PROGRAM_CLIENT_IMAGE_PARTITION_ID,
  };
  // Every candidate row; the cold preparation keeps the rows the client projection's statements use.
  const manifest: PartitionManifest = {
    partitionId: "program-client",
    projection: "client",
    ownedModules: [{ modulePath: input.programPath, moduleId: file.module.id }],
    owned: derived.projections.owners
      .filter((owner) => owner.projection === "client")
      .map(({ modulePath, localName, nodeId, cellKind }) => ({ modulePath, localName, nodeId, cellKind })),
    entries,
    externalPartitions: roster.map((row) => ({
      localSlot: `external:${row.importingModulePath}#${row.localName}`,
      importingModulePath: row.importingModulePath,
      localName: row.localName,
      target,
      exportName: row.exportName,
      callAbi: row.abi,
    })),
    partitionDependencyEdges: roster.length === 0
      ? []
      : [{ fromPartitionId: "program-client", toPartitionId: PROGRAM_CLIENT_IMAGE_PARTITION_ID }],
    environment: file.imports
      .filter((binding) => !isProjectSpecifier(binding.specifier))
      .map((binding) => ({
        localSlot: `environment:${input.programPath}#${binding.local}`,
        importingModulePath: input.programPath,
        localName: binding.local,
        specifier: binding.specifier,
        importedName: binding.imported,
        bindingClass: binding.specifier.startsWith("karst/") ? "capability" as const : "library" as const,
      })),
    crossHostLinks: derived.projections.crossHostLinks,
  };
  const programRevisionId = (input.programRevisionId ?? DEFAULT_REVISION) as `mpr1_b3:${string}`;
  const sourceRoster = programAuthoredSiteRosterV1({ basis: { kind: "program", programId: input.programPath.split("/")[1]!,
    revisionId: programRevisionId,
    sourceId: hashCanonicalId("b3:", new TextEncoder().encode(JSON.stringify(normalized.files.map(file => [file.path, file.nf.id])))) as `b3:${string}` },
    rows: deriveAuthenticatedAuthoredSiteRows(normalized) });
  const sites = new Map<string, AuthoredSiteRosterRow[]>();
  for (const row of sourceRoster.rows) {
    const path = row.ref.container.kind === "module" ? row.ref.container.modulePath : row.ref.container.declaration.modulePath;
    sites.set(path, [...sites.get(path) ?? [], row]);
  }
  const profile: SharedNfExecutionProfile = {
    id: "unified-interpreter/v1", projection: "client", sourceOwner: "program", defaults: { defaultExecutor: { client: "interpreter", server: "interpreter" }, interpreterProfile: "relaxed" }, programProfile: null,
    modules: [{ modulePath: input.programPath, profile: "relaxed" }],
    relaxed: input.relaxed ?? PROGRAM_CLIENT_PROFILE,
    strict: { id: "bounded-nf/server-v1", projection: "server", interpreterAbi: "interpreter/1", workerEnvironmentAbi: "worker-environment/1", externalCallAbi: "linked-call/1", interpreterAmbientAuthority: "none", externalTargetTrust: "permissive-server-module", capabilityPolicyId: "policy/default",
      activationResources: { ...PROGRAM_CLIENT_PROFILE.activationResources, externalMetering: "worker-ops-ceilings-only" }, invocationResources: { ...PROGRAM_CLIENT_PROFILE.invocationResources, externalMetering: "worker-ops-ceilings-only" } },
    hostBindings: [],
    callGrants: [],
  };
  const cold = prepareNfRecordCold({
    project, manifest, options: { jsxTagReferences: true, declarationOwnership: true }, profile,
    hostBindings: (used) => used.map(row => ({ slot: row.localSlot,
      installedLibraryId: BASE_LIBRARY_SPECIFIERS.has(row.specifier) ? input.libraryId ?? PROGRAM_CLIENT_LIBRARY_ID : input.ecosystemId ?? PROGRAM_CLIENT_ECOSYSTEM_ID,
      specifier: row.specifier, exportName: row.importedName, profile: "relaxed" as const, operation: "live" as const, adapter: "relaxed-live/v1" as const })),
    perModule: (path) => ({ sites: sites.get(path) ?? [] }),
    siteRosterId: sourceRoster.rosterId,
  });
  if (!cold.ok) throw new Error(`fixture preparation refused: ${JSON.stringify(cold.diagnostics)}`);
  const prepared = cold.prepared;

  const predecessor = input.predecessorProgramRevisionId !== undefined ? input.predecessorProgramRevisionId
    : input.programRevisionId === undefined || input.programRevisionId === DEFAULT_REVISION ? null : DEFAULT_REVISION;
  const basis = predecessor === null || input.correspondence === "none" ? undefined : issued.get(predecessor);
  issued.set(programRevisionId, prepared);
  const transition = input.transition ?? { breaks: [] };
  const correspondence: NfCorrespondenceV1 | null = basis === undefined ? null : {
    previous: basis.id, next: prepared.id, step: input.stream === undefined ? "accepted" : "candidate",
    breaks: transition.breaks,
    ...(transition.catalogPairs === undefined ? {} : { catalogPairs: transition.catalogPairs, catalogResets: transition.catalogResets! }),
  };
  const issuedBinding: ProgramClientBindingV1 = {
    kind: "program-client",
    programRevisionId,
    predecessorProgramRevisionId: predecessor,
    clientReleaseImageId: input.image,
    acceptedSelector: { acceptedRevisionId: `apr2_b3:${"d".repeat(32)}`, acceptedRecordId: `aprr3_b3:${"e".repeat(32)}` },
    activationId: input.activationId ?? "0f8fad5b-d9cb-469f-a165-70867728950e",
    // Derived over the whole project, as assembly derives them.
    querySources: programNativeQuerySourcesOf({ ...prepared.view, project }),
    ...(input.stream === undefined ? {} : { stream: input.stream }),
  };
  const binding = input.binding?.(issuedBinding) ?? issuedBinding;
  const held = new Set(input.units === "missing" ? basis?.record.units.map((row) => row.unitId) ?? [] : []);
  const bytes = encodeNfSuccessorV1({
    abi: "nf-successor/6",
    projection: "client",
    basis: basis?.id ?? null,
    record: { id: prepared.id, bytes: prepared.recordBytes, parts: prepared.recordParts },
    units: [...prepared.units.values()].filter((unit) => !held.has(unit.id)).map((unit) => ({ id: unit.id, bytes: unit.bytes })),
    correspondence,
    binding,
  });
  return { bytes, message: JSON.parse(new TextDecoder().decode(bytes)) as NfSuccessorV1, binding, prepared, recordId: prepared.id };
}
