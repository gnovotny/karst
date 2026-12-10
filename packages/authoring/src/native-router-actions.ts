/**
 * Managed Router-action projection.
 *
 * The action-use census owns structural classification and the complete use census. This module
 * joins only its RouterServerActionDecl roots to the already-admitted operation
 * contract seam, mints operation references with the server-reference identity function,
 * and produces candidate action/emission rows. It does not assemble or admit a
 * NativeSolidDataOperations ReleaseImage entry.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  inlineServerFunctionSitesOf,
  nativeTargetKeyV1,
  type NativeFactsViewV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  declarationLocalNames,
  isServerModuleExport,
  isServerTierFunction,
  nativeDataDeclarationParts,
  type DeclIndex,
  type NormNode,
  nodeAtPath,
  moduleStatements,
} from "@karst/nf-core";
import { InlineServerCallableDecl, InlineServerFunction } from "@karst/nf-core/nodes";
import {
  nativeDirectiveBindingName,
  nativeServerReferenceIdOf,
  type NativeRouterActionRecord,
} from "@karst/atlas";
import { validateCallableContract } from "@karst/server-operation";

import { artifactFingerprint } from "./artifact-fingerprint";
import { nativeOccurrenceIndices } from "./native-compile-provenance";
import type { RouterActionRoot } from "./native-router-action-census";
import {
  nativeServerFunctionBindingsV1,
  nativeServerFunctionOfTargetV1,
  type NativeServerFunctionSite,
  type NativeServerReferenceOccurrence,
  type NativeServerReferenceProjection,
} from "./native-server-references";
import { PublishError } from "./publish-error";
import {
  inlineServerCallableId,
  type ArtifactPins,
  type ServerOperationArtifactRow,
} from "./server-operation-derive";

const ACTION_PROJECTION_DOMAIN = "native-router-action-projection-v1";

export type NativeRouterActionSourceKind = "named" | "inline";

export interface NativeRouterActionRootProjection {
  readonly actionRootId: string;
  readonly declarationId: string;
  /** The declaration's NF path in its module (`root.<statement>...`): one module may hold `declarationId` twice. */
  readonly declarationOccurrencePath: string;
  readonly modulePath: string;
  readonly exportName: string;
  readonly sourceKind: NativeRouterActionSourceKind;
  readonly sourceDeclarationId: string;
  readonly serverReferenceId: string;
  readonly actionProjectionId: string;
  /** Present only for the generated server export of an inline body. */
  readonly inlineReferenceExportName?: string;
}

export interface NativeRouterActionEmissionFact {
  readonly kind: "action" | "server-reference";
  readonly side: "client" | "server";
  readonly modulePath: string;
  readonly exportName: string;
  readonly projectionId: string;
}

export interface NativeRouterActionProjection {
  readonly actions: readonly NativeRouterActionRecord[];
  readonly roots: readonly NativeRouterActionRootProjection[];
  readonly emission: readonly NativeRouterActionEmissionFact[];
}

export interface NativeRouterActionProjectionResult extends NativeRouterActionProjection {
  /** Complete server-reference and Router-action operation-reference roster consumed by client/server emission. */
  readonly serverReferences: NativeServerReferenceProjection;
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function refuse(detail: string): never {
  throw new PublishError(`native Router action projection refused: ${detail}`);
}

/**
 * The `RouterServerActionDecl` whose `action(...)` call is the node at `call`, with its own
 * path. A content id does not locate it: one module may hold the same declaration twice.
 */
function declarationOfCall(
  module: NormNode,
  call: readonly number[],
): Readonly<{ node: NormNode; at: readonly number[] }> | undefined {
  const callNode = nodeAtPath(module, call);
  if (callNode === undefined) return undefined;
  for (let length = call.length - 1; length >= 1; length -= 1) {
    const at = call.slice(0, length);
    const node = nodeAtPath(module, at);
    if (
      node?.kind === "RouterServerActionDecl" &&
      nativeDataDeclarationParts(node)?.call === callNode
    ) {
      return { node, at };
    }
  }
  return undefined;
}

/** The function the managed action declaration's call names as its server source. */
function exactSource(
  view: NativeFactsViewV1,
  root: RouterActionRoot,
  call: readonly number[],
): NativeServerFunctionSite {
  const occurrence = call.join(".");
  const rows = view
    .argumentSites(root.key.modulePath)
    .filter(
      (row) =>
        row.role === "server-callable" && row.index === 0 && row.call.join(".") === occurrence,
    );
  if (rows.length !== 1)
    refuse(
      `managed action at ${root.key.modulePath}:${occurrence} has ${rows.length} callable sources`,
    );
  return (
    nativeServerFunctionOfTargetV1(view, rows[0]!.target) ??
    refuse(`action source ${nativeTargetKeyV1(rows[0]!.target)} has no exact declaration`)
  );
}

async function exactOccurrence(
  project: NormProject,
  declarationIndex: DeclIndex,
  source: NativeServerFunctionSite,
  ownerName: string,
): Promise<
  Readonly<{
    declaration: NormNode;
    callableId: string;
    sourceKind: NativeRouterActionSourceKind;
  }>
> {
  const file =
    project.files.find((candidate) => candidate.path === source.path) ??
    refuse(`action source module ${JSON.stringify(source.path)} is absent`);
  if (source.form === "inline") {
    const occurrence = source.occurrence.join(".");
    const sites = inlineServerFunctionSitesOf(file.nf, file.path).filter(
      (site) => site.nodePath.join(".") === occurrence,
    );
    if (sites.length !== 1)
      refuse(`inline action source for ${JSON.stringify(ownerName)} has ${sites.length} NF sites`);
    const site = sites[0]!;
    const declaration = nodeAtPath(file.nf, site.nodePath);
    if (
      declaration === undefined ||
      !InlineServerFunction.is(declaration) ||
      declaration.id !== site.declarationId
    ) {
      refuse(`inline action source ${JSON.stringify(ownerName)} lost its admitted body`);
    }
    return freeze({
      declaration,
      callableId: await inlineServerCallableId(site.subject),
      sourceKind: "inline" as const,
    });
  }
  if (source.name === null) refuse("named action source has no binding");
  const declarations = moduleStatements(file.nf).filter(
    (node) =>
      (InlineServerCallableDecl.is(node) ||
        isServerTierFunction(node) ||
        isServerModuleExport(node)) &&
      declarationLocalNames(node).includes(source.name!),
  );
  if (declarations.length !== 1)
    refuse(
      `named action source ${JSON.stringify(source.name)} has ${declarations.length} NF roots`,
    );
  const declaration = declarations[0]!;
  const record = declarationIndex.decls.get({ modulePath: source.path, localName: source.name });
  if (record === undefined || record.declaration.id !== declaration.id) {
    refuse(
      `named action source ${JSON.stringify(source.name)} lost its canonical declaration identity`,
    );
  }
  return freeze({ declaration, callableId: record.runtimeIdentity, sourceKind: "named" as const });
}

function exactOperation(
  operations: readonly ServerOperationArtifactRow[],
  occurrence: Awaited<ReturnType<typeof exactOccurrence>>,
): ServerOperationArtifactRow {
  const rows = operations.filter(
    (row) =>
      row.declarationId === occurrence.declaration.id && row.callableId === occurrence.callableId,
  );
  if (rows.length !== 1)
    refuse(
      `action source ${JSON.stringify(occurrence.declaration.id)} has ${rows.length} operation rows`,
    );
  const operation = rows[0]!;
  const admitted = validateCallableContract(operation.contract);
  if (
    !admitted.ok ||
    admitted.contract.callableId !== operation.callableId ||
    admitted.contract.version !== operation.operationVersion
  )
    refuse(`operation ${JSON.stringify(operation.callableId)} lost its admitted authority`);
  return operation;
}

export async function projectNativeRouterActions(
  input: Readonly<{
    view: NativeFactsViewV1;
    project: NormProject;
    declarationIndex: DeclIndex;
    roots: readonly RouterActionRoot[];
    operations: readonly ServerOperationArtifactRow[];
    pins: ArtifactPins;
    t3a: NativeServerReferenceProjection;
  }>,
): Promise<NativeRouterActionProjectionResult> {
  const references = [...input.t3a.references];
  const bindings = [...input.t3a.bindings];
  const occurrences = [...input.t3a.occurrences];
  const referenceByCallable = new Map(references.map((row) => [row.callableId, row] as const));
  const bindingKeys = new Set(bindings.map((row) => `${row.modulePath}\0${row.exportName}`));
  const actions: NativeRouterActionRecord[] = [];
  const roots: NativeRouterActionRootProjection[] = [];
  const emission: NativeRouterActionEmissionFact[] = [];
  const generatedReferences = new Set<string>();

  for (const root of input.roots) {
    if (root.declarationKind !== "RouterServerActionDecl") continue;
    const ownerFile =
      input.project.files.find((file) => file.path === root.key.modulePath) ??
      refuse(`action root module ${JSON.stringify(root.key.modulePath)} is absent`);
    const call = nativeOccurrenceIndices(root.nfOccurrencePath);
    const owner = call === null ? undefined : declarationOfCall(ownerFile.nf, call);
    const parts = owner === undefined ? null : nativeDataDeclarationParts(owner.node);
    if (
      owner === undefined ||
      call === null ||
      parts === null ||
      owner.node.id !== root.declarationId
    ) {
      refuse(`managed root ${JSON.stringify(root.actionRootId)} lost its RouterServerActionDecl`);
    }
    const source = exactSource(input.view, root, call);
    const occurrence = await exactOccurrence(
      input.project,
      input.declarationIndex,
      source,
      parts.name,
    );
    const operation = exactOperation(input.operations, occurrence);
    let reference = referenceByCallable.get(operation.callableId);
    const generatedInlineExport =
      occurrence.sourceKind === "inline"
        ? nativeDirectiveBindingName(operation.callableId)
        : undefined;
    if (reference === undefined) {
      const serverReferenceId = nativeServerReferenceIdOf({
        callableId: operation.callableId,
        callableVersion: operation.operationVersion,
        transport: "operation",
        activationId: input.pins.activationId,
      });
      reference = freeze({
        serverReferenceId,
        transport: "operation" as const,
        callableId: operation.callableId,
        declarationId: operation.declarationId,
        callableVersion: operation.operationVersion,
        modulePath: source.path,
        exportName:
          generatedInlineExport ?? source.name ?? refuse("named action source has no export"),
      });
      references.push(reference);
      referenceByCallable.set(operation.callableId, reference);
      occurrences.push(
        freeze({
          declarationId: operation.declarationId,
          ownerId: serverReferenceId,
          occurrence: operation.declarationId,
          callableId: operation.callableId,
          operationVersion: operation.operationVersion,
        } satisfies NativeServerReferenceOccurrence),
      );
      const projectedBindings =
        occurrence.sourceKind === "inline"
          ? [
              freeze({
                modulePath: source.path,
                exportName: generatedInlineExport!,
                serverReferenceId,
              }),
            ]
          : nativeServerFunctionBindingsV1(source, serverReferenceId);
      for (const binding of projectedBindings) {
        const key = `${binding.modulePath}\0${binding.exportName}`;
        if (bindingKeys.has(key)) refuse(`operation binding ${JSON.stringify(key)} is duplicated`);
        bindingKeys.add(key);
        bindings.push(binding);
      }
    }
    if (
      reference.declarationId !== operation.declarationId ||
      reference.callableVersion !== operation.operationVersion ||
      reference.transport !== "operation"
    )
      refuse(
        `managed root ${JSON.stringify(root.actionRootId)} resolved to a conflicting reference`,
      );
    // Projection identity follows stable callable + declaration-site semantics. A declaration
    // inside a component also commits that component and its place in it: two components of one
    // module may hold the same declaration.
    const actionProjectionId = await artifactFingerprint(ACTION_PROJECTION_DOMAIN, [
      "router-server-action",
      operation.callableId,
      root.declarationId,
      root.key.modulePath,
      parts.name,
      occurrence.sourceKind,
      ...(root.within.length === 0 ? [] : [root.key.localName, root.within.join(".")]),
    ]);
    actions.push(
      freeze({
        actionProjectionId,
        declarationSiteId: root.declarationId,
        serverReferenceId: reference.serverReferenceId,
      }),
    );
    roots.push(
      freeze({
        actionRootId: root.actionRootId,
        declarationId: root.declarationId,
        declarationOccurrencePath: `root.${owner.at.join(".")}`,
        modulePath: root.key.modulePath,
        exportName: parts.name,
        sourceKind: occurrence.sourceKind,
        sourceDeclarationId: operation.declarationId,
        serverReferenceId: reference.serverReferenceId,
        actionProjectionId,
        ...(generatedInlineExport === undefined
          ? {}
          : { inlineReferenceExportName: generatedInlineExport }),
      }),
    );
    emission.push(
      freeze({
        kind: "action" as const,
        side: "client" as const,
        modulePath: root.key.modulePath,
        exportName: parts.name,
        projectionId: actionProjectionId,
      }),
    );
    // One generated export per reference: several actions may name one inline source.
    if (
      generatedInlineExport !== undefined &&
      !generatedReferences.has(reference.serverReferenceId)
    ) {
      generatedReferences.add(reference.serverReferenceId);
      emission.push(
        freeze({
          kind: "server-reference" as const,
          side: "server" as const,
          modulePath: source.path,
          exportName: generatedInlineExport,
          projectionId: reference.serverReferenceId,
        }),
      );
    }
  }

  const managedCount = input.roots.filter(
    (root) => root.declarationKind === "RouterServerActionDecl",
  ).length;
  if (actions.length !== managedCount || roots.length !== managedCount) {
    refuse(
      `managed root/action join is incomplete (${managedCount} roots, ${actions.length} candidates)`,
    );
  }
  actions.sort((left, right) =>
    canonicalBytewiseCompare(left.actionProjectionId, right.actionProjectionId),
  );
  roots.sort((left, right) => canonicalBytewiseCompare(left.actionRootId, right.actionRootId));
  emission.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.side, right.side) ||
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  references.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.callableId, right.callableId) ||
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  bindings.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.modulePath, right.modulePath) ||
      canonicalBytewiseCompare(left.exportName, right.exportName),
  );
  occurrences.sort((left, right) => canonicalBytewiseCompare(left.ownerId, right.ownerId));

  return freeze({
    actions: Object.freeze(actions),
    roots: Object.freeze(roots),
    emission: Object.freeze(emission),
    serverReferences: freeze({
      pins: freeze({ programId: input.pins.programId, activationId: input.pins.activationId }),
      references: Object.freeze(references),
      bindings: Object.freeze(bindings),
      occurrences: Object.freeze(occurrences),
    }),
  });
}
