/**
 * Query-transport reference projection. Native source-fact analysis owns source targets, NF owns
 * the exact callable occurrence, and the canonical operation row owns the
 * callable contract/version. This pass mints only transport-specific refs.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  inlineServerFunctionSitesOf,
  nativeNearestSpanOfV1,
  nativeTargetKeyV1,
  type NativeFactsViewV1,
  type NativeTargetV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  declarationLocalNames,
  isServerTierFunction,
  type NormNode,
  nodeAtPath,
  moduleStatements,
} from "@karst/nf-core";
import {
  FuncDecl,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
} from "@karst/nf-core/nodes";
import {
  nativeDirectiveBindingName,
  nativeServerReferenceIdOf,
  type NativeServerReferenceRecord,
} from "@karst/atlas";
import { validateCallableContract } from "@karst/server-operation";

import {
  NATIVE_ROUTER_QUERY_SOURCE_CODE,
  NativeRouterQueryCensusError,
  positionedNativeQueryRefusalV1,
  type NativeQueryServerReferenceAuthority,
} from "./native-router-query-census";
import {
  compareNativeServerFunctionSitesV1,
  nativeServerFunctionOfTargetV1,
  type NativeServerFunctionSite,
} from "./native-server-references";
import { PublishError } from "./publish-error";
import {
  inlineServerCallableId,
  serverOperationRowsDerivedUnderV1,
  serverOperationSourcePathV1,
  type ArtifactPins,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";

export interface NativeRouterQueryReferenceProjection {
  readonly serverReferences: readonly NativeServerReferenceRecord[];
  readonly sourceAuthorities: readonly NativeQueryServerReferenceAuthority[];
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function refuse(detail: string): never {
  throw new PublishError(`native Router query-reference derivation refused: ${detail}`);
}

/** A Router `query` call's source: its `server-callable` argument's target and where it is read. */
interface QueryTarget {
  readonly target: NativeTargetV1;
  readonly path: string;
  readonly occurrence: readonly number[];
  /** The first `query(...)` call's static key, for a refusal's example. */
  readonly routerKey?: string;
}

/** The sources of the project's Router `query` calls, each at its first argument site. */
function queryTargets(
  view: NativeFactsViewV1,
  project: Pick<NormProject, "files">,
): readonly QueryTarget[] {
  const targets = new Map<string, QueryTarget>();
  for (const { path } of project.files) {
    const queries = new Map<string, string | undefined>();
    for (const call of view.calls(path)) {
      if (call.native?.kind !== "query") continue;
      const routerKey = call.native.queryKey;
      queries.set(
        call.occurrence.join("."),
        routerKey.kind === "dynamic" ? undefined : routerKey.value,
      );
    }
    for (const site of view.argumentSites(path)) {
      const call = site.call.join(".");
      if (site.role !== "server-callable" || !queries.has(call)) continue;
      const key = nativeTargetKeyV1(site.target);
      const routerKey = queries.get(call);
      if (!targets.has(key))
        targets.set(
          key,
          freeze({
            target: site.target,
            path,
            occurrence: site.occurrence,
            ...(routerKey === undefined ? {} : { routerKey }),
          }),
        );
    }
  }
  return Object.freeze([...targets.values()]);
}

/**
 * The server function a query source names. A source that names no server function refuses
 * KST_ROUTER_QUERY_SOURCE_INVALID: `dynamic-source` for a name bound inside a top-level statement (a component or function
 * local, including one that shadows a module server function), `non-callable` otherwise.
 */
function exactSourceFact(
  view: NativeFactsViewV1,
  project: Pick<NormProject, "files">,
  site: QueryTarget,
): NativeServerFunctionSite {
  const source = nativeServerFunctionOfTargetV1(view, site.target);
  if (source !== undefined) return source;
  const { target, path, occurrence } = site;
  const file = project.files.find((row) => row.path === path);
  const read = file === undefined ? undefined : nodeAtPath(file.nf, occurrence);
  const local =
    target.kind === "decl" && target.within.length > 0 && read !== undefined && Ident.is(read);
  return refuseSourceAt(project, site, local ? "dynamic-source" : "non-callable");
}

/** Refuse a query source KST_ROUTER_QUERY_SOURCE_INVALID at its argument site. */
function refuseSourceAt(
  project: Pick<NormProject, "files">,
  { path, occurrence, routerKey }: QueryTarget,
  reason: "dynamic-source" | "non-callable",
): never {
  const file = project.files.find((row) => row.path === path);
  const span = file === undefined ? undefined : nativeNearestSpanOfV1(file, occurrence);
  throw new NativeRouterQueryCensusError(
    NATIVE_ROUTER_QUERY_SOURCE_CODE,
    reason,
    freeze({
      path,
      start: span?.start ?? 0,
      end: span?.end ?? 0,
    }),
    {},
    routerKey === undefined ? {} : { hints: { routerKey } },
  );
}

async function exactOccurrence(
  project: NormProject,
  source: NativeServerFunctionSite,
): Promise<
  Readonly<{
    declaration: NormNode;
    path: readonly number[];
    callableId?: string;
    exportName: string;
    sourceKind: "named" | "inline";
  }>
> {
  const files = project.files.filter((file) => file.path === source.path);
  if (files.length !== 1) {
    return refuse(`query source path ${JSON.stringify(source.path)} has ${files.length} NF files`);
  }
  const file = files[0]!;
  if (source.form === "inline") {
    const occurrence = source.occurrence.join(".");
    const sites = inlineServerFunctionSitesOf(file.nf, file.path).filter(
      (site) => site.nodePath.join(".") === occurrence,
    );
    if (sites.length !== 1) {
      return refuse(
        `inline query source ${JSON.stringify([source.path, occurrence])} has ${sites.length} NF occurrences`,
      );
    }
    const inlineSite = sites[0]!;
    const declaration = nodeAtPath(file.nf, inlineSite.nodePath);
    if (
      declaration === undefined ||
      !InlineServerFunction.is(declaration) ||
      declaration.id !== inlineSite.declarationId
    ) {
      return refuse(
        `inline query source ${JSON.stringify(inlineSite.subject)} lost its NF declaration`,
      );
    }
    return freeze({
      declaration,
      path: inlineSite.nodePath,
      callableId: await inlineServerCallableId(inlineSite.subject),
      // The data-operation assembly's closed export roster cannot alias this reference to the owning
      // Router-query export. The final deterministic server binding is minted
      // below from admitted callable/declaration identity.
      exportName: inlineSite.subject.ownerName,
      sourceKind: "inline" as const,
    });
  }
  if (source.name === null) return refuse("named query source has no name");
  const name = source.name;
  // A module statement's index is its raw child index (the `Module` list starts at child 0). A
  // `"use server"` module export is never a source here: no module calls `query()` in its own
  // `"use server"` module, and a source of another module is a `GET(...)` definition
  // (KST_QUERY_SOURCE_GET_NOT_AT_DEFINITION), which such a module cannot hold.
  const matches = moduleStatements(file.nf)
    .map((declaration, index) => ({ declaration, path: Object.freeze([index]) }))
    .filter(({ declaration }) =>
      InlineServerCallableDecl.is(declaration)
        ? InlineServerCallableDecl.name(declaration) === name
        : isServerTierFunction(declaration) &&
          FuncDecl.is(declaration) &&
          FuncDecl.name(declaration) === name,
    );
  if (matches.length !== 1) {
    return refuse(
      `named query source ${JSON.stringify([source.path, name])} has ${matches.length} NF occurrences`,
    );
  }
  return freeze({ ...matches[0]!, exportName: name, sourceKind: "named" as const });
}

function emittedExportName(
  occurrence: Awaited<ReturnType<typeof exactOccurrence>>,
  operation: ServerOperationArtifactRow,
  occupied: Set<string>,
): string {
  if (occurrence.sourceKind === "named") return occurrence.exportName;
  const candidate = nativeDirectiveBindingName(operation.callableId);
  if (occupied.has(candidate)) {
    return refuse(
      `private directive binding ${JSON.stringify(candidate)} collides with an authored binding`,
    );
  }
  occupied.add(candidate);
  return candidate;
}

function authoredBindingsByModule(project: NormProject): Map<string, Set<string>> {
  return new Map(
    project.files.map((file) => {
      const occupied = new Set(file.imports.map((binding) => binding.local));
      for (const declaration of moduleStatements(file.nf)) {
        for (const name of declarationLocalNames(declaration)) occupied.add(name);
      }
      return [file.path, occupied] as const;
    }),
  );
}

/** The row of `occurrence` in `path`: equal declarations in two modules share a content id. */
function exactOperation(
  operations: readonly ServerOperationArtifactRow[],
  occurrence: Awaited<ReturnType<typeof exactOccurrence>>,
  path: string,
): ServerOperationArtifactRow {
  const rows = operations.filter(
    (row) =>
      row.declarationId === occurrence.declaration.id &&
      serverOperationSourcePathV1(row) === path &&
      (occurrence.callableId === undefined || row.callableId === occurrence.callableId),
  );
  if (rows.length !== 1) {
    return refuse(
      `NF query declaration ${JSON.stringify(occurrence.declaration.id)} has ${rows.length} canonical operation rows`,
    );
  }
  const operation = rows[0]!;
  const admitted = validateCallableContract(operation.contract);
  if (
    !admitted.ok ||
    admitted.contract.callableId !== operation.callableId ||
    admitted.contract.version !== operation.operationVersion
  ) {
    return refuse(
      `operation ${JSON.stringify(operation.callableId)} lost its canonical contract join`,
    );
  }
  return operation;
}

export async function projectNativeRouterQueryReferences(
  input: Readonly<{
    view: NativeFactsViewV1;
    project: NormProject;
    operations: readonly ServerOperationArtifactRow[];
    pins: ArtifactPins;
    /** The authored text of `project`'s modules: a refusal's line:column and the name it refuses. */
    sources: readonly { readonly path: string; readonly source: string }[];
  }>,
): Promise<NativeRouterQueryReferenceProjection> {
  if (!serverOperationRowsDerivedUnderV1(input.operations, input.pins)) {
    return refuse("operation rows are not a roster derived under these pins");
  }
  const references: NativeServerReferenceRecord[] = [];
  const authorities: NativeQueryServerReferenceAuthority[] = [];
  const seenCallable = new Set<string>();
  const occupiedByModule = authoredBindingsByModule(input.project);
  let sources: { site: QueryTarget; source: NativeServerFunctionSite }[];
  try {
    sources = queryTargets(input.view, input.project)
      .map((site) => ({ site, source: exactSourceFact(input.view, input.project, site) }))
      .sort((left, right) => compareNativeServerFunctionSitesV1(left.source, right.source));
  } catch (error) {
    throw positionedNativeQueryRefusalV1(error, input.sources);
  }
  for (const { site, source } of sources) {
    const { target } = site;
    const occurrence = await exactOccurrence(input.project, source);
    const operation = exactOperation(input.operations, occurrence, source.path);
    if (seenCallable.has(operation.callableId)) continue;
    seenCallable.add(operation.callableId);
    const serverReferenceId = nativeServerReferenceIdOf({
      callableId: operation.callableId,
      callableVersion: operation.operationVersion,
      transport: "query",
      activationId: input.pins.activationId,
    });
    const occupied =
      occupiedByModule.get(source.path) ??
      refuse(`query source module ${JSON.stringify(source.path)} has no binding roster`);
    const exportName = emittedExportName(occurrence, operation, occupied);
    references.push(
      freeze({
        serverReferenceId,
        transport: "query",
        callableId: operation.callableId,
        declarationId: operation.declarationId,
        callableVersion: operation.operationVersion,
        modulePath: source.path,
        exportName,
      }),
    );
    authorities.push(
      freeze({
        target,
        modulePath: source.path,
        nfOccurrencePath: `root.${occurrence.path.join(".")}`,
        serverReferenceId,
      }),
    );
  }
  references.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.callableId, right.callableId) ||
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  // `sources` is in source document order; so are the authorities.
  return freeze({
    serverReferences: Object.freeze(references),
    sourceAuthorities: Object.freeze(authorities),
  });
}
