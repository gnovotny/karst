import { renderEffect } from "@karst/nf-effects";
import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";
import { nativeOperationVersion } from "@karst/server-operation/query/native-identity";
import { reifyServerFunctionTransport } from "@karst/nf-transform";
import {
  declarationLocalNames,
  type EntityStatement,
  type NfExecutionProfile,
  type NfProjectEnvelope,
} from "@karst/nf-core";
import {
  NATIVE_SOLID_DATA_OPERATIONS_REVISION,
  admitNativeSolidDataOperationsArtifact,
  nativeServerReferenceIdOf,
  nativeSolidDataOperationsEntryBytesOf,
  type NativePreloadExpression,
  type NfUnitId,
} from "@karst/atlas";
import type { ServerCallableContract } from "@karst/server-operation";
import { projectShape } from "@karst/db/shape";
import type { ShapeProjection } from "@karst/db/shape";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../../authoring/src/project-revision-codecs.js";
import { deriveProject } from "../../../authoring/src/project-derive.js";
import { buildPartitionedVersionArtifact } from "../../../authoring/src/publish.js";
import {
  type ArtifactPins,
  type RouteEntry,
  type ServerOperationArtifactRow,
  type VersionArtifact,
} from "../../src/artifact.js";
import {
  interpretedServerRoutesOf,
  issuedServerRecordOf,
  type InterpretedServerRecord,
  type IssuedServerRecord,
} from "../../src/interpreted-install.js";

export const NF_TEST_PROFILE: NfExecutionProfile = Object.freeze({
  id: "bounded-nf/server-v1",
  interpreterAbi: INTERPRETER_ABI,
  workerEnvironmentAbi: "worker-environment/1",
  externalCallAbi: "linked-call/1",
  projection: "server",
  interpreterAmbientAuthority: "none",
  externalTargetTrust: "permissive-server-module",
  capabilityPolicyId: "policy/default",
  activationResources: Object.freeze({
    fuel: 10_000,
    allocation: 10_000,
    deadlineMs: 1_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
  invocationResources: Object.freeze({
    fuel: 100_000,
    allocation: 100_000,
    deadlineMs: 5_000,
    nfMetering: "deterministic",
    externalMetering: "worker-ops-ceilings-only",
  }),
});

/** Ordinary relaxed interpretation: every module without `"use esm"` is interpreted. */
const INTERPRETED_ADMISSION = Object.freeze({
  ...DEFAULT_ADMISSION_CONFIGURATION_V1,
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const);

function declarationOf(
  project: NfProjectEnvelope,
  name: string,
) {
  const matches = project.files.flatMap((file) =>
    file.module.children
      .filter((declaration) => declarationLocalNames(declaration).includes(name))
      .map((declaration) => ({ modulePath: file.path, declaration })),
  );
  if (matches.length !== 1) {
    throw new Error(`expected one declaration named ${name}, found ${matches.length}`);
  }
  return matches[0]!;
}

/**
 * The interpreted routes of an artifact's server NF record: its units' route rows. The
 * record is held by this process's issuer, as the producer registered it.
 */
export function interpretedRoutesOf(artifact: VersionArtifact): readonly RouteEntry[] {
  const interpreted = interpretedRecordOf(artifact);
  return interpreted === undefined ? [] : interpretedServerRoutesOf(interpreted);
}

/** The artifact's interpreted server record, as the host child resolves it from the issuer. */
export function interpretedRecordOf(artifact: VersionArtifact): InterpretedServerRecord | undefined {
  const recordId = artifact.serverRecordId;
  if (recordId === undefined) return undefined;
  const issued = issuedServerRecordOf(recordId);
  if (issued === undefined) throw new Error(`record ${recordId} is not issued in this process`);
  const values = issuedUnitValuesOf(issued);
  return Object.freeze({
    recordId: issued.id,
    record: issued.record,
    units: issued.record.units.map((row) => values.get(row.unitId)),
  });
}

/** Each unit of an issued record parsed from its bytes, as a host installs it. */
export function issuedUnitValuesOf(issued: IssuedServerRecord): Map<NfUnitId, unknown> {
  return new Map(
    [...issued.units].map(([id, bytes]) => [id, JSON.parse(new TextDecoder().decode(bytes))]),
  );
}

/** The interpreted route named `path`. */
export function interpretedRouteOf(artifact: VersionArtifact, path: string): RouteEntry & {
  readonly handler: Extract<RouteEntry["handler"], { readonly kind: "nf" }>;
} {
  // A bare function name selects the one route of that name: a derived route path is `module/name`.
  const routes = interpretedRoutesOf(artifact).filter((row) => row.path === path || row.path.endsWith(`/${path}`));
  const route = routes.length === 1 ? routes[0] : undefined;
  if (route === undefined || route.handler.kind !== "nf") throw new Error(`no interpreted route ${path}`);
  return route as RouteEntry & { readonly handler: Extract<RouteEntry["handler"], { readonly kind: "nf" }> };
}

export function protectedSchemaModule(projection: ShapeProjection): string {
  if (projection.collectionFacts.nativeExports.length === 0) return "export {};\n";
  const views = new Map(projection.entities.map((view) => [`${view.schema}.${view.table}`, view]));
  const lines = ['import * as pg from "drizzle-orm/pg-core";'];
  for (const [index, exported] of projection.collectionFacts.nativeExports.entries()) {
    const view = views.get(exported.physicalTable);
    if (view === undefined) throw new Error(`missing projected table ${exported.physicalTable}`);
    const columns = view.columns.map((column) => {
      const physicalName = JSON.stringify(column.name);
      const builder = (() => {
        switch (column.pgType) {
          case "uuid": return `pg.uuid(${physicalName})`;
          case "smallint": return `pg.smallint(${physicalName})`;
          case "text": return column.enumValues === undefined
            ? `pg.text(${physicalName})`
            : `pg.text(${physicalName}, { enum: ${JSON.stringify(column.enumValues)} })`;
          case "double precision": return `pg.doublePrecision(${physicalName})`;
          case "boolean": return `pg.boolean(${physicalName})`;
          case "timestamptz": return `pg.timestamp(${physicalName}, { withTimezone: true })`;
          case "jsonb": return `pg.jsonb(${physicalName})`;
          default: throw new Error(`unsupported projected type ${column.pgType}`);
        }
      })();
      return `${JSON.stringify(column.name)}: ${builder}${column.name === "id" ? ".notNull()" : ""}`;
    });
    const local = `table${index}`;
    lines.push(`const ${local} = pg.pgTable(${JSON.stringify(view.table)}, {${columns.join(",")}});`);
    lines.push(`export { ${local} as ${JSON.stringify(exported.name)} };`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * An interpreted server artifact built by the real producer (`buildPartitionedVersionArtifact`,
 * application relaxed interpretation). The image names its server NF record; the producer
 * registers the record and units with this process's issuer. `entities`, `serverModules`,
 * `serverPackages` and `serverTableEntities` overlay the image's ESM side as before.
 */
export async function nfArtifact(options: {
  readonly v: string;
  readonly tenantId: string;
  readonly source: string;
  readonly profile?: NfExecutionProfile;
  readonly additionalSources?: readonly { readonly path: string; readonly source: string }[];
  readonly carrierPath?: string;
  readonly serverModules?: Readonly<Record<string, string>>;
  readonly serverPackages?: readonly string[];
  readonly serverTableEntities?: Readonly<Record<string, string>>;
  readonly entities?: readonly EntityStatement[];
  /** `true` publishes with effects analysis; absent publishes with it off. */
  readonly effectsAnalysis?: true;
  /** `true` carries the project's derived operation rows and their pins. */
  readonly serverOperations?: true;
  /** `true` admits `node:` builtin imports (`execution.nodeBuiltinImports`). */
  readonly nodeBuiltinImports?: true;
}): Promise<VersionArtifact> {
  const project = await deriveProject([
    { path: "app/linked.tsx", source: options.source },
    ...(options.additionalSources ?? []),
  ], {
    routing: undefined,
    artifactPins: { programId: "linked-fixture", activationId: options.v },
    effectsAnalysis: options.effectsAnalysis === true,
    ...(options.nodeBuiltinImports === true ? { nodeBuiltinImports: "admitted" as const } : {}),
  });
  const carrierPath = options.carrierPath ?? "app/linked.tsx";
  const built = await buildPartitionedVersionArtifact({
    project,
    tenantId: options.tenantId,
    profile: options.profile ?? NF_TEST_PROFILE,
    admissionConfiguration: {
      ...INTERPRETED_ADMISSION,
      ...(options.effectsAnalysis === true ? {} : { effectsAnalysis: false }),
      ...(options.nodeBuiltinImports === true ? { nodeBuiltinImports: true } : {}),
    },
    base: {
      modulePath: carrierPath,
      imports: project.files.find((file) => file.path === carrierPath)!.imports,
      publication: { versionId: options.v, carrierPath },
      ...(options.serverOperations === true ? { serverOperations: project.serverOperations! } : {}),
    },
  });
  if (built.serverRecordId === undefined) throw new Error("fixture source has no interpreted server code");
  if (options.entities === undefined && options.serverModules === undefined &&
      options.serverPackages === undefined && options.serverTableEntities === undefined) {
    return built;
  }
  const projection = projectShape(options.entities ?? []);
  const serverPackages = [...new Set([...(built.serverPackages ?? []), ...(options.serverPackages ?? [])])];
  return {
    ...built,
    serverModules: {
      ...built.serverModules,
      ...(options.serverModules ?? {}),
      ...(options.entities === undefined ? {} : { "__karst/db-schema.js": protectedSchemaModule(projection) }),
    },
    serverPackages,
    ...(serverPackages.length === 0 ? {} : { serverPackageIdentity: built.serverPackageIdentity ?? "test-dependency-state" }),
    ...(options.serverTableEntities === undefined ? {} : { serverTableEntities: options.serverTableEntities }),
    ...(options.entities === undefined
      ? {}
      : { entities: options.entities, serverCollectionFacts: projection.collectionFacts }),
  };
}

const TEST_OPERATION_NARROWING = Object.freeze([
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
]);
const TEST_OPERATION_EXECUTION = Object.freeze({
  vehicle: "interpreted-rpc-shell" as const,
  meteringPolicy: "tenant-default",
});

/** A real selected-image operation fixture; no structural-only serving shortcut. */
export async function linkedServerOperationArtifact(options: {
  readonly v: string;
  readonly tenantId: string;
  readonly functionName: string;
  readonly pins: ArtifactPins;
  readonly source?: string;
  readonly capabilityImports?: NonNullable<VersionArtifact["routes"][number]["capabilityImports"]>;
  readonly envelopeEffects?: VersionArtifact["routes"][number]["envelope"]["effects"];
  readonly additionalSources?: readonly { readonly path: string; readonly source: string }[];
  readonly serverModules?: Readonly<Record<string, string>>;
  readonly serverPackages?: readonly string[];
  readonly serverTableEntities?: Readonly<Record<string, string>>;
  readonly entities?: readonly EntityStatement[];
  readonly profile?: NfExecutionProfile;
  readonly transport?: "operation" | "query";
  readonly query?: Readonly<{
    queryId: string;
    queryVersion: string;
    routerKey: string;
    modulePath: string;
    exportName: string;
    reads: readonly Readonly<{
      queryUseSiteId: string;
      ownerId: string;
      occurrence: string;
      ownerRouteIds: readonly string[];
      arguments: readonly NativePreloadExpression[];
      settlement: "active-key" | "ordinary-revalidation" | "route-preload";
    }>[];
  }>;
}): Promise<VersionArtifact> {
  // The operation row below is built in analysis form, so the record is published with analysis.
  const base = await nfArtifact({
    v: options.v,
    tenantId: options.tenantId,
    effectsAnalysis: true,
    source: options.source ??
      (`export async function ${options.functionName}(value: string): Promise<string> {\n` +
        '  "use server";\n' +
        "  return value;\n" +
        "}\n"),
    ...(options.additionalSources === undefined
      ? {}
      : { additionalSources: options.additionalSources }),
    ...(options.serverModules === undefined ? {} : { serverModules: options.serverModules }),
    ...(options.serverPackages === undefined ? {} : { serverPackages: options.serverPackages }),
    ...(options.serverTableEntities === undefined
      ? {}
      : { serverTableEntities: options.serverTableEntities }),
    ...(options.entities === undefined ? {} : { entities: options.entities }),
    ...(options.profile === undefined ? {} : { profile: options.profile }),
  });
  const declaration = declarationOf(base.canonicalProject!, options.functionName).declaration;
  const transport = reifyServerFunctionTransport(declaration);
  if (transport === null) throw new Error("fixture server function has no transport");
  const calleeRows: { readonly declaration: { readonly id: string; readonly atoms: readonly string[] } }[] = [];
  const reachableDeclarationIds: string[] = [];
  // The callable id is the declaration's identity, `module#name`.
  const callableId = `app/linked.tsx#${options.functionName}`;
  const withoutVersion = {
    callableId,
    meaning: options.functionName,
    args: transport.args,
    result: transport.result,
    effects: {
      direct: calleeRows.map((row) => renderEffect({
        kind: "calls",
        subject: row.declaration.atoms[0] ?? row.declaration.id,
        tier: "exact",
      })).sort(),
      transitive: [],
    },
    authorization: { narrowing: TEST_OPERATION_NARROWING },
    execution: TEST_OPERATION_EXECUTION,
  } satisfies Omit<ServerCallableContract, "version">;
  const operationVersion = await nativeOperationVersion(
    {
      declarationId: declaration.id,
      transport: { args: withoutVersion.args, result: withoutVersion.result },
      effects: withoutVersion.effects,
      reachableDeclarationIds,
    },
    options.pins,
  );
  const row: ServerOperationArtifactRow<ServerCallableContract> = {
    declarationId: declaration.id,
    callableId,
    operationVersion,
    capabilityImports: options.capabilityImports ?? [],
    contract: { ...withoutVersion, version: operationVersion },
    projection: { kind: "server-function-ref", callableId },
  };
  const serverReferenceId = nativeServerReferenceIdOf({
    callableId: row.callableId,
    callableVersion: operationVersion,
    transport: options.transport ?? "operation",
    ...options.pins,
  });
  return {
    ...base,
    serverOperations: [row],
    operationPins: options.pins,
    nativeSolidDataOperations: nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact({
        revision: NATIVE_SOLID_DATA_OPERATIONS_REVISION,
        serverReferences: [{
          serverReferenceId,
          transport: options.transport ?? "operation",
          modulePath: "app/linked.tsx",
          declarationId: declaration.id,
          exportName: options.functionName,
          callableId: row.callableId,
          callableVersion: operationVersion,
        }],
        queries: options.query === undefined ? [] : [{
          queryId: options.query.queryId,
          queryVersion: options.query.queryVersion,
          declarationId: declaration.id,
          sourceServerReferenceId: serverReferenceId,
          routerKey: options.query.routerKey,
          modulePath: options.query.modulePath,
          exportName: options.query.exportName,
        }],
        actions: [],
        router: { rootRouteId: "root", routes: [{
          routeId: "root",
          pathContract: "/",
          children: [],
          preloadQueryUseSiteIds: options.query?.reads
            .filter((read) => read.settlement === "route-preload")
            .map((read) => read.queryUseSiteId) ?? [],
        }] },
        routes: [{ routeId: "root", pathContract: "/" }],
        reads: options.query?.reads.map((read) => ({
          ...read,
          queryId: options.query!.queryId,
          queryVersion: options.query!.queryVersion,
        })) ?? [],
        activeView: options.query?.reads
          .filter((read) => read.settlement === "active-key")
          .map((read) => ({
            leafRouteId: read.ownerRouteIds[0]!,
            queryUseSiteId: read.queryUseSiteId,
          })) ?? [],
        exports: [
          ...["client", "server"].map((side) => ({
            modulePath: "app/linked.tsx",
            exportName: options.functionName,
            side: side as "client" | "server",
            projectionId: serverReferenceId,
          })),
          ...(options.query === undefined ? [] : ["client", "server"].map((side) => ({
            modulePath: options.query!.modulePath,
            exportName: options.query!.exportName,
            side: side as "client" | "server",
            projectionId: options.query!.queryId,
          }))),
        ],
      }),
    ),
  };
}
