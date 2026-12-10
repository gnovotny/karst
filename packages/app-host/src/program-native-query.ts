import { isDeepStrictEqual } from "node:util";

import { analyzeProjectCallables, openProjectCallables } from "@karst/nf-effects";
import { querySourceEffectReason, reifyServerFunctionTransport } from "@karst/nf-transform";
import {
  admittedQuerySourceDeclaration,
  buildDeclIndex,
  type ProgramNativeQuerySource,
} from "@karst/nf-core";
import type { TransportTupleContract, TransportValueContract } from "@karst/server-operation";

import type { RouteEntry } from "./artifact.js";
import {
  programServerBindingDiagnostic,
  ProgramServerBindingError,
  programServerUnsupported,
  ProgramServerRuntimeError,
} from "./program-server-diagnostics.js";
import {
  selectedArtifactExecutionSlotOf,
  selectedOpenCallableFiles,
  selectedProjectCallableInputs,
  type AdmittedSelectedArtifact,
} from "./selected-artifact-admission.js";
import {
  serverModuleOutputPathOf,
  serverModuleRouteHandlerIdOf,
} from "./server-module-artifact-digest.js";

/** Authority reconstructed from one exact selected image, with its original executable route. */
export interface ProgramNativeQueryCallable {
  /** The source declaration's `callableId`, the one the application's live query runs under. */
  readonly callableId: string;
  readonly route: RouteEntry;
  readonly args: TransportTupleContract;
  readonly result: TransportValueContract;
}

const refusals = new WeakSet<object>();

export function isProgramNativeQueryRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && refusals.has(error);
}

function mismatch(field: string): never {
  const error = new ProgramServerBindingError(
    programServerBindingDiagnostic("target-mismatch", field),
  );
  refusals.add(error);
  throw error;
}

/**
 * A program query grants only its authenticated application's source function.
 * Ordinary query wrappers and operation reachability are not required. The
 * selected image must retain the real source declaration and an executable
 * route; neither a caller-supplied module/export nor equal declaration bytes
 * in another module can select a handler.
 */
export function programNativeQueryCallableOf(
  selected: AdmittedSelectedArtifact,
  source: ProgramNativeQuerySource,
  /** The pinned image's routes: its module routes and its server record's interpreted routes. */
  routes?: readonly RouteEntry[],
): ProgramNativeQueryCallable {
  const slot = selectedArtifactExecutionSlotOf(selected);
  if (slot === undefined) mismatch("nativeQuerySources.selectedImage");
  const artifact = slot.artifact;
  const project = artifact.canonicalProject;
  if (project === undefined) mismatch("nativeQuerySources.sourceProject");
  const file = project.files.find((candidate) => candidate.path === source.targetModulePath);
  if (file === undefined) mismatch("nativeQuerySources.targetModulePath");
  const index = buildDeclIndex(project.files);
  const declarations = [...index.decls.values()].filter(
    (record) =>
      record.ownerPath === source.targetModulePath &&
      record.localName === source.exportName &&
      record.declaration.id === source.sourceDeclarationNodeId &&
      record.exported,
  );
  if (declarations.length !== 1) mismatch("nativeQuerySources.sourceDeclarationNodeId");
  const declaration = declarations[0]!;
  if (!admittedQuerySourceDeclaration(declaration.declaration)) {
    mismatch("nativeQuerySources.sourceDeclarationNodeId");
  }
  const transport = reifyServerFunctionTransport(declaration.declaration);
  if (transport === null) mismatch("nativeQuerySources.transport");
  const queryReason = querySourceEffectReason(declaration.declaration, file.imports);
  if (queryReason !== null) {
    throw new ProgramServerRuntimeError(
      programServerUnsupported("environment-unsupported", `${file.path}#${source.exportName}`),
      `Program readonly query source is unsupported: ${queryReason}`,
    );
  }
  let analysis;
  try {
    const roots = [{ modulePath: file.path, localName: declaration.localName }];
    // Off mode records itself on the artifact: the open twin, never effects analysis.
    analysis = (
      artifact.effectsAnalysis === false
        ? openProjectCallables({ files: selectedOpenCallableFiles(project), roots })
        : analyzeProjectCallables({ ...selectedProjectCallableInputs(project), roots })
    ).closures[0];
  } catch {
    mismatch("nativeQuerySources.effects");
  }
  if (analysis === undefined) mismatch("nativeQuerySources.effects");
  // An interpreted source's route is its server unit's row: the handler id names the declaration
  // in the module the canonical project carries.
  const interpretedId = `nf:decl:${declaration.localName}@${file.module.id}`;
  const candidates = (routes ?? artifact.routes).filter((route) => {
    if (route.handler.kind === "module") {
      return (
        route.handler.module === serverModuleOutputPathOf(file.path) &&
        route.handler.export === declaration.localName &&
        route.handler.id === serverModuleRouteHandlerIdOf(file.path, declaration.localName)
      );
    }
    return route.handler.kind === "nf" && route.handler.id === interpretedId;
  });
  if (candidates.length !== 1) mismatch("nativeQuerySources.executableRoute");
  const route = candidates[0]!;
  if (
    !isDeepStrictEqual(route.envelope, analysis.envelope) ||
    !isDeepStrictEqual(route.capabilityImports ?? [], analysis.capabilityImports) ||
    !isDeepStrictEqual(route.tableImports ?? [], analysis.tableImports) ||
    !isDeepStrictEqual(route.drizzleOperatorImports ?? [], analysis.drizzleOperatorImports)
  ) {
    mismatch("nativeQuerySources.routeAuthority");
  }
  return Object.freeze({
    callableId: declaration.runtimeIdentity,
    route,
    args: transport.args,
    result: transport.result,
  });
}
