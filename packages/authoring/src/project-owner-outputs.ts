/**
 * The owner outputs emitted for a fact snapshot (client compiler, server artifact, linked NF
 * selection) and their one check against the facts.
 */
import { isReservedCapabilitySpecifier } from "@karst/nf-transform/project";
import {
  admittedNfClaimOwnerV1,
  qualifiedNfClaimOwnerV1,
  type AdmittedNfRecord,
  type PreparedNfRecord,
  type QualifiedSharedNfExecution,
} from "@karst/nf-interpreter";
import { recordEffectsClaimOwnerV1, type RecordEffectsResult } from "@karst/nf-effects";
import { nativeFactsViewV1 } from "@karst/nf-transform";
import { canonicalBytewiseCompare } from "@karst/crypto";

import {
  clientRevisionPartitionAuthorityV1,
  clientRevisionRequestedEcosystemSpecifiersV1,
  clientRevisionSourceModuleIdV1,
  isAuthenticClientRevisionClaimOwnerV1,
  type ClientRevisionClaimOwnerV1,
} from "./client-revision-core.js";
import {
  isAuthenticServerOperationClaimOwnerV1,
  serverOperationClaimOwnerMatchesColdFactsV1,
  serverOperationPartitionAuthorityV1,
  type ServerOperationClaimOwnerV1,
} from "./server-operation-artifact.js";
import type { ColdFactSnapshot } from "./project-revision-preparer.js";
import { projectDeclaresServerFunctionsV1 } from "./native-owner-evidence.js";
import { interpretedFactsPortOfSnapshotV1 } from "./interpreted-successor-application.js";

const EMPTY = Object.freeze([]) as readonly never[];

function textOrder(left: string, right: string): number {
  return canonicalBytewiseCompare(left, right);
}

export type LinkedOwnerSelectionV1 =
  | { readonly nf: null; readonly effects: null }
  | {
      readonly nf: {
        readonly admitted: AdmittedNfRecord;
        readonly execution: QualifiedSharedNfExecution;
        /**
         * The server projection's cold preparation: record, units, their canonical
         * bytes and ids; `admitted` is its view. Server publication and per-unit claims read it.
         * Absent only for selections built outside the publisher.
         */
        readonly prepared?: PreparedNfRecord;
      };
      readonly effects: RecordEffectsResult;
    };

export type ProjectOwnerOutputsV1 = LinkedOwnerSelectionV1 & {
  readonly client: ClientRevisionClaimOwnerV1;
  readonly server: ServerOperationClaimOwnerV1;
};

function requireLinkedSelectionV1(input: ProjectOwnerOutputsV1): void {
  if (input.nf === null) {
    if (input.effects !== null || input.server.artifact.serverRecordId !== undefined) {
      throw new TypeError("absent NF/effects requires a native-only server artifact");
    }
    return;
  }
  const linked = admittedNfClaimOwnerV1(input.nf.admitted);
  const execution = qualifiedNfClaimOwnerV1(input.nf.execution);
  if (
    linked === undefined ||
    execution === undefined ||
    input.nf.execution.recordId !== linked.id ||
    execution.view !== linked.view
  ) {
    throw new TypeError("NF join lacks admitted and qualified execution provenance");
  }
  const effects = input.effects === null ? undefined : recordEffectsClaimOwnerV1(input.effects);
  if (effects === undefined || effects.view !== linked.view) {
    throw new TypeError("effects join lacks the NF record owner's projection");
  }
}

function currentPathEntry<T>(
  rows: readonly T[],
  path: string,
  pathOf: (row: T) => string,
  observe?: (path: string) => void,
): T | undefined {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    observe?.(pathOf(rows[middle]!));
    if (textOrder(pathOf(rows[middle]!), path) < 0) low = middle + 1;
    else high = middle;
  }
  return rows[low] !== undefined && pathOf(rows[low]!) === path ? rows[low] : undefined;
}

function requireCurrentAffectedOwnerCorrespondenceV1(
  facts: ColdFactSnapshot,
  paths: readonly string[],
  input: Pick<ProjectOwnerOutputsV1, "client" | "server" | "nf">,
): void {
  const linked = input.nf === null ? null : admittedNfClaimOwnerV1(input.nf.admitted);
  if (linked === undefined) throw new TypeError("current NF owner is unavailable");
  const view = nativeFactsViewV1(facts.derived);
  // The module the interpreter executes: a file-pages Router module carries its generated manifest.
  const interpreted = interpretedFactsPortOfSnapshotV1(facts);
  for (const path of paths) {
    const current = currentPathEntry(facts.derived.files, path, (file) => file.path);
    const clientModuleId = clientRevisionSourceModuleIdV1(input.client, path);
    if (
      (current === undefined) !== (clientModuleId === undefined) ||
      (current !== undefined && clientModuleId !== current.module.nf.id)
    ) {
      throw new TypeError(`client compiler owner does not match current module ${path}`);
    }
    const currentServer = view.serverFunctions(path).some((row) => row.usedByNativeCall);
    const serverAuthority = serverOperationPartitionAuthorityV1(input.server, path);
    if (currentServer && serverAuthority === undefined) {
      throw new TypeError(`server operation owner does not match current source ${path}`);
    }
    if (serverAuthority !== undefined && serverAuthority !== current?.module.nf.id) {
      throw new TypeError(`server operation partition does not match current module ${path}`);
    }
    const linkedFile =
      currentPathEntry(linked?.view.modules ?? EMPTY, path, (module) => module.path) !== undefined
        ? currentPathEntry(linked!.view.project.files, path, (file) => file.path)
        : undefined;
    if (
      linkedFile !== undefined &&
      (current === undefined || linkedFile.module.id !== interpreted.module(path)?.id)
    ) {
      throw new TypeError(`NF owner does not match current module ${path}`);
    }
  }
  const clientCarrierModuleId = clientRevisionSourceModuleIdV1(
    input.client,
    input.client.entryPath,
  );
  if (
    clientCarrierModuleId === undefined ||
    input.server.carrierPath !== input.client.entryPath ||
    input.server.carrierModuleId !== clientCarrierModuleId
  ) {
    throw new TypeError("server artifact owner does not match the current client carrier");
  }
  const hasServerEvidence =
    projectDeclaresServerFunctionsV1(facts.derived) ||
    facts.queries.length > 0 ||
    facts.routerActions.length > 0;
  if (
    (hasServerEvidence && input.client.serverPins === undefined) ||
    (input.client.serverPins !== undefined &&
      (input.server.derivation.pins.programId !== input.client.serverPins.programId ||
        input.server.derivation.pins.activationId !== input.client.serverPins.activationId))
  ) {
    throw new TypeError("server artifact owner does not match the current client compiler context");
  }
}

/** The whole cold population's owner correspondence: modules, operation roster, carrier, pins. */
function requireColdOwnerCorrespondenceV1(
  facts: ColdFactSnapshot,
  input: Pick<ProjectOwnerOutputsV1, "client" | "server">,
): void {
  const coldModules = new Map(facts.derived.files.map((file) => [file.path, file.module.nf]));
  if (
    input.client.sourceModules.length !== input.client.sourcePaths.length ||
    input.client.sourceModules.some(
      (module, index) =>
        module.path !== input.client.sourcePaths[index] ||
        coldModules.get(module.path)?.id !== module.moduleId,
    )
  ) {
    throw new TypeError("client compiler owner does not match the cold normalized modules");
  }
  if (!serverOperationClaimOwnerMatchesColdFactsV1(input.server, facts)) {
    throw new TypeError("server artifact owner does not match the cold operation roster");
  }
  const clientCarrier = input.client.sourceModules.find(
    (module) => module.path === input.client.entryPath,
  );
  if (
    clientCarrier === undefined ||
    input.server.carrierPath !== input.client.entryPath ||
    input.server.carrierModuleId !== clientCarrier.moduleId
  ) {
    throw new TypeError("server artifact owner does not match the prepared client carrier");
  }
  const hasServerEvidence =
    projectDeclaresServerFunctionsV1(facts.derived) ||
    facts.queries.length > 0 ||
    facts.routerActions.length > 0;
  if (
    (hasServerEvidence && input.client.serverPins === undefined) ||
    (input.client.serverPins !== undefined &&
      (input.server.derivation.pins.programId !== input.client.serverPins.programId ||
        input.server.derivation.pins.activationId !== input.client.serverPins.activationId))
  ) {
    throw new TypeError("server artifact owner does not match the client compiler context");
  }
}

/** The admitted executor of one module: interpreted, server or client, in that order. */
function currentCapabilityReceiverV1(
  owner: Readonly<{
    client: ClientRevisionClaimOwnerV1;
    server: ServerOperationClaimOwnerV1;
    linked: AdmittedNfRecord | null;
  }>,
  path: string,
  observe?: (operation: "read", path: string) => void,
): Readonly<{
  receiver: "solid-client" | "server" | "interpreted";
  receiverAuthorityId: `b3:${string}`;
}> {
  const linked = owner.linked === null ? null : admittedNfClaimOwnerV1(owner.linked);
  if (linked === undefined) {
    throw new TypeError("capability receiver selection requires an admitted NF owner");
  }
  const files = linked?.view.modules ?? [];
  let low = 0;
  let high = files.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    observe?.("read", files[middle]!.path);
    if (canonicalBytewiseCompare(files[middle]!.path, path) < 0) low = middle + 1;
    else high = middle;
  }
  if (linked !== null && files[low]?.path === path) {
    return Object.freeze({
      receiver: "interpreted" as const,
      receiverAuthorityId: linked.unitIds.get(path)! as `b3:${string}`,
    });
  }
  const serverAuthority = serverOperationPartitionAuthorityV1(owner.server, path, observe);
  if (serverAuthority !== undefined) {
    return Object.freeze({
      receiver: "server" as const,
      receiverAuthorityId: serverAuthority,
    });
  }
  const clientAuthority = clientRevisionPartitionAuthorityV1(owner.client, path, observe);
  if (clientAuthority === undefined) {
    throw new TypeError("capability import has no current admitted executor owner");
  }
  return Object.freeze({
    receiver: "solid-client" as const,
    receiverAuthorityId: clientAuthority,
  });
}

/**
 * Every reserved capability import sits in a module an admitted executor owns. It checks every
 * import on each preparation, warm ones included.
 */
function requireCapabilityImportOwnersV1(
  input: Readonly<{
    facts: ColdFactSnapshot;
    client: ClientRevisionClaimOwnerV1;
    server: ServerOperationClaimOwnerV1;
    linked: AdmittedNfRecord | null;
  }>,
): void {
  for (const row of input.facts.resolutions) {
    if (isReservedCapabilitySpecifier(row.specifier)) {
      currentCapabilityReceiverV1(input, row.sourcePath);
    }
  }
}

/**
 * The owner-output check, run once per completion (`withOwnerOutputsV1`): each output carries
 * its constructor's provenance and matches `facts`. `affectedPaths` scopes a successor's source
 * correspondence to the paths it re-derived; null checks the whole cold population.
 */
export function checkOwnerOutputsV1(
  facts: ColdFactSnapshot,
  outputs: ProjectOwnerOutputsV1,
  affectedPaths: readonly string[] | null,
): void {
  if (!isAuthenticClientRevisionClaimOwnerV1(outputs.client)) {
    throw new TypeError("client join lacks compiler/emitter provenance");
  }
  if (!isAuthenticServerOperationClaimOwnerV1(outputs.server)) {
    throw new TypeError("server join lacks admitted artifact provenance");
  }
  if (affectedPaths === null) requireColdOwnerCorrespondenceV1(facts, outputs);
  else requireCurrentAffectedOwnerCorrespondenceV1(facts, affectedPaths, outputs);
  requireLinkedSelectionV1(outputs);
  requireCapabilityImportOwnersV1({
    facts,
    client: outputs.client,
    server: outputs.server,
    linked: outputs.nf?.admitted ?? null,
  });
  if (
    (outputs.client.ecosystem ?? null) !== null &&
    clientRevisionRequestedEcosystemSpecifiersV1(outputs.client) === undefined
  ) {
    const current = affectedPaths === null ? "" : "current ";
    throw new TypeError(`ecosystem join lacks ${current}client ecosystem-owner provenance`);
  }
}
