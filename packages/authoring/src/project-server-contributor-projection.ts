import { canonicalBytewiseCompare } from "@karst/crypto";
import { entityStatementFromNorm, projectExportRowsV1 } from "@karst/nf-transform";
import { projectPathSet, resolveSpecifier, moduleStatements } from "@karst/nf-core";
import { serverModuleOutputPathOf } from "@karst/app-host/publication";
import {
  isProjectSpecifier,
  type EntityStatement,
  type NfProjectEnvelope,
  type NormNode,
} from "@karst/nf-core";

import {
  serverCallableAnalysisDerivationOriginV1,
  serverOperationContributorPathsV1,
  serverOperationDerivationOriginV1,
  type ServerOperationArtifactRow,
  type ServerOperationDerivationOriginV1,
} from "./server-operation-derive.js";
import type { ProjectCallableAnalysis } from "@karst/nf-effects";

export interface ProjectServerContributorProjectionV1 {
  readonly revision: 1;
  readonly canonicalProject: NfProjectEnvelope;
  readonly contributorPaths: readonly string[];
  readonly entityPaths: readonly string[];
}

export interface ProjectServerContributorProjectionOriginV1 {
  readonly derivation: ServerOperationDerivationOriginV1;
  readonly rows: readonly ServerOperationArtifactRow[];
  readonly entities: readonly EntityStatement[];
  readonly callableAnalysis: ProjectCallableAnalysis;
  readonly serverModules: Readonly<Record<string, string>> | undefined;
  readonly emittedSourcePaths: readonly string[];
  readonly contributorPaths: readonly string[];
  readonly entityPaths: readonly string[];
}

const PROJECTION_ORIGINS = new WeakMap<
  ProjectServerContributorProjectionV1,
  ProjectServerContributorProjectionOriginV1
>();
const PROJECT_ORIGINS = new WeakMap<
  NfProjectEnvelope,
  ProjectServerContributorProjectionOriginV1
>();
const EMITTED_GRAPH_SOURCE_PATHS = new WeakMap<object, readonly string[]>();

function canonicalStrings(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(canonicalBytewiseCompare));
}

/**
 * Bind the exact authored source roster visited by one publisher-owned server
 * graph to its immutable emitted module map. Generated capability/runtime
 * modules are outside this authored dependency roster.
 */
export function retainServerContributorEmittedGraphV1(
  serverModules: Readonly<Record<string, string>>,
  sourcePaths: readonly string[],
): Readonly<Record<string, string>> {
  const canonical = canonicalStrings(sourcePaths);
  const authoredOutputs = Object.keys(serverModules)
    .filter((path) => !path.startsWith("__karst/"))
    .sort(canonicalBytewiseCompare);
  const expectedOutputs = canonical.map(serverModuleOutputPathOf).sort(canonicalBytewiseCompare);
  if (
    !Object.isFrozen(serverModules) ||
    EMITTED_GRAPH_SOURCE_PATHS.has(serverModules) ||
    canonical.length !== sourcePaths.length ||
    canonical.some((path, index) => path !== sourcePaths[index]) ||
    authoredOutputs.length !== expectedOutputs.length ||
    authoredOutputs.some((path, index) => path !== expectedOutputs[index])
  ) {
    throw new TypeError("server contributor emitted graph lacks its exact authored source roster");
  }
  EMITTED_GRAPH_SOURCE_PATHS.set(serverModules, canonical);
  return serverModules;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameJsonValue(value, right[index]))
    );
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  const leftKeys = Object.keys(leftRecord).sort(canonicalBytewiseCompare);
  const rightKeys = Object.keys(rightRecord).sort(canonicalBytewiseCompare);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) => key === rightKeys[index] && sameJsonValue(leftRecord[key], rightRecord[key]),
    )
  );
}

/**
 * Build the server-analysis project that can independently re-admit the exact
 * operation rows and emitted entity roster. It intentionally omits unrelated
 * authored modules and unused project imports; accepted source/NF remains the
 * complete authority. Construction is a cold or affected-owner operation:
 * warm reuse addresses the retained path indexes.
 */
export function projectServerContributorProjectionV1(
  input: Readonly<{
    rows: readonly ServerOperationArtifactRow[];
    entities: readonly EntityStatement[];
    callableAnalysis: ProjectCallableAnalysis;
    serverModules: Readonly<Record<string, string>> | undefined;
  }>,
): ProjectServerContributorProjectionV1 | null {
  const derivation = serverOperationDerivationOriginV1(input.rows);
  if (derivation === undefined) {
    throw new TypeError("server contributor projection requires an authentic derivation roster");
  }
  if (serverCallableAnalysisDerivationOriginV1(input.callableAnalysis) !== derivation) {
    throw new TypeError("server contributor projection requires its authentic callable analysis");
  }
  const emittedSourcePaths =
    input.serverModules === undefined
      ? Object.freeze([] as string[])
      : EMITTED_GRAPH_SOURCE_PATHS.get(input.serverModules);
  if (emittedSourcePaths === undefined) {
    throw new TypeError("server contributor projection requires an authentic emitted graph");
  }
  if (
    input.rows.length === 0 &&
    input.entities.length === 0 &&
    input.callableAnalysis.closures.length === 0 &&
    emittedSourcePaths.length === 0
  )
    return null;

  const contributorPaths = canonicalStrings([
    ...input.rows.flatMap((row) => {
      const paths = serverOperationContributorPathsV1(row);
      if (paths === undefined) {
        throw new TypeError("server contributor projection row lacks callable provenance");
      }
      return paths;
    }),
    ...input.callableAnalysis.closures.flatMap((closure) => [
      closure.root.modulePath,
      ...closure.reachedDeclarations.map((reached) => reached.modulePath),
      ...(closure.reachedStatements ?? []).map((reached) => reached.modulePath),
    ]),
    ...emittedSourcePaths,
  ]);
  const entityNames = new Set(input.entities.map((entity) => entity.name));
  if (entityNames.size !== input.entities.length) {
    throw new TypeError("server contributor projection contains duplicate entities");
  }
  const knownPaths = projectPathSet(derivation.project.files);
  const entityOwners = new Map<
    string,
    Array<{
      readonly file: (typeof derivation.project.files)[number];
      readonly node: NormNode;
    }>
  >();
  for (const file of derivation.project.files) {
    for (const node of moduleStatements(file.module.nf)) {
      const canonicalName = entityStatementFromNorm(node)?.name;
      if (canonicalName === undefined) continue;
      const owners = entityOwners.get(canonicalName) ?? [];
      owners.push({ file, node });
      entityOwners.set(canonicalName, owners);
    }
  }
  const entityPaths: string[] = [];
  for (const entity of input.entities) {
    const owners = (entityOwners.get(entity.name) ?? []).filter(({ node }) => {
      const retained = entityStatementFromNorm(node);
      return retained !== null && sameJsonValue(retained, entity);
    });
    if (owners.length !== 1) {
      throw new TypeError(
        `server contributor entity ${JSON.stringify(entity.name)} lacks one exact project owner`,
      );
    }
    entityPaths.push(owners[0]!.file.path);
    for (const field of Object.values(entity.fields)) {
      if (field.type.kind === "reference" && !entityNames.has(field.type.entity)) {
        throw new TypeError(
          `server contributor entity ${JSON.stringify(entity.name)} references absent ${JSON.stringify(field.type.entity)}`,
        );
      }
    }
  }

  const sortedEntityPaths = canonicalStrings(entityPaths);
  if (emittedSourcePaths.some((path) => !knownPaths.has(path))) {
    throw new TypeError("server contributor projection names an absent emitted source module");
  }
  const selectedPaths = canonicalStrings([...contributorPaths, ...sortedEntityPaths]);
  const selected = new Set(selectedPaths);
  const files = Object.freeze(
    derivation.project.files
      .filter((file) => selected.has(file.path))
      .map((file) =>
        Object.freeze({
          path: file.path,
          module: file.module.nf,
          // The exact callable walk already selected every project declaration
          // supplier. Keep external authority imports, plus only project imports
          // whose target is in that selected projection. An unused project import
          // must not pull an unrelated module into server authority.
          imports: Object.freeze(
            file.imports.filter((binding) => {
              const target = resolveSpecifier(file.path, binding.specifier, knownPaths);
              return target === null
                ? !isProjectSpecifier(binding.specifier)
                : selected.has(target);
            }),
          ),
        }),
      )
      .sort((left, right) => canonicalBytewiseCompare(left.path, right.path)),
  );
  if (files.length !== selectedPaths.length) {
    throw new TypeError("server contributor projection names an absent project module");
  }
  const exports = Object.freeze(
    projectExportRowsV1(files.map((file) => ({ path: file.path, nf: file.module }))).map((row) =>
      Object.freeze(row),
    ),
  );
  const canonicalProject: NfProjectEnvelope = Object.freeze({ files, exports });
  const projection: ProjectServerContributorProjectionV1 = Object.freeze({
    revision: 1,
    canonicalProject,
    contributorPaths,
    entityPaths: sortedEntityPaths,
  });
  const origin = Object.freeze({
    derivation,
    rows: input.rows,
    entities: input.entities,
    callableAnalysis: input.callableAnalysis,
    serverModules: input.serverModules,
    emittedSourcePaths,
    contributorPaths,
    entityPaths: sortedEntityPaths,
  });
  PROJECTION_ORIGINS.set(projection, origin);
  PROJECT_ORIGINS.set(canonicalProject, origin);
  return projection;
}

export function projectServerContributorProjectionOriginV1(
  value: ProjectServerContributorProjectionV1 | NfProjectEnvelope,
): ProjectServerContributorProjectionOriginV1 | undefined {
  return (
    PROJECTION_ORIGINS.get(value as ProjectServerContributorProjectionV1) ??
    PROJECT_ORIGINS.get(value as NfProjectEnvelope)
  );
}

/** The authored source modules one publisher-owned server graph emitted. */
export function serverContributorEmittedSourcePathsV1(
  serverModules: Readonly<Record<string, string>> | undefined,
): readonly string[] {
  return serverModules === undefined ? [] : (EMITTED_GRAPH_SOURCE_PATHS.get(serverModules) ?? []);
}
