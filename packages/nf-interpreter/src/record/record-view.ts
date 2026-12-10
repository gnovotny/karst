/**
 * The assembled view: the `NfRecordView` that
 * `@karst/nf-interpreter/evaluator` and qualification consume, built from one NF record and its decoded
 * units by reference. Nothing is linked, encoded or hashed; module bodies are the decoded nodes.
 *
 * `project.files` holds the units' modules only, and `project.exports` their exported names.
 */
import {
  declarationLocalNames,
  moduleStatements,
  type DecodedNfUnitV1,
  type EnvironmentBindingRequirement,
  type ExternalPartitionDependency,
  type ExternalPartitionTarget,
  type LinkedBinding,
  type NfExternalTargetRowV1,
  type NfRecordView,
  type NfRecordV1,
  type NfUnitV1,
  type ModuleInitializationStep,
  type NormNode,
  type PartitionManifest,
} from "@karst/nf-core";

import { workCount } from "@karst/crypto/work";

import {
  DECLARATION_GRAIN_ABI,
  compareBindings,
  compareCrossHost,
  compareEnvironment,
  compareExternal,
  compareFields,
  compareOwned,
  compareText,
} from "./link-support";

/** A record and its units do not form one view; the message names the first inconsistency. */
export class NfViewError extends Error {
  override readonly name = "NfViewError";
}

function inconsistent(detail: string): never {
  throw new NfViewError(`NF view: ${detail}`);
}

/** Refuse when consecutive rows are not strictly increasing in canonical order. */
function assertCanonical<T>(
  rows: readonly T[],
  compare: (left: T, right: T) => number,
  label: string,
): void {
  for (let index = 1; index < rows.length; index++) {
    if (compare(rows[index - 1]!, rows[index]!) >= 0)
      inconsistent(`${label} are not in canonical order`);
  }
}

function targetOf(row: NfExternalTargetRowV1): ExternalPartitionTarget {
  return row.target.kind === "external-image"
    ? Object.freeze({
        kind: "external-image",
        releaseImageId: row.target.releaseImageId,
        partitionId: row.target.partitionId,
      })
    : Object.freeze({ kind: "same-image", partitionId: row.target.partitionId });
}

/**
 * Objects this package deep-froze. Freezing is permanent, so a deep-frozen object stays deep-frozen:
 * a successor's pieces that hold an unchanged node by reference do not walk it again.
 */
const DEEP_FROZEN = new WeakSet<object>();
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || DEEP_FROZEN.has(value)) return value;
  DEEP_FROZEN.add(value);
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

/**
 * The view rows one unit contributes; they depend only on the unit, its node and its external
 * target rows. Deep-frozen when built, node included, so a view assembled from pieces is
 * deep-frozen by construction.
 */
export interface NfViewUnitPieces {
  readonly node: NormNode;
  readonly file: NfRecordView["project"]["files"][number];
  readonly exports: readonly { readonly name: string; readonly modulePath: string }[];
  readonly ownedModule: PartitionManifest["ownedModules"][number];
  readonly owned: readonly PartitionManifest["owned"][number][];
  readonly hoists: readonly ModuleInitializationStep[];
  readonly module: NfRecordView["modules"][number];
  readonly bindings: readonly LinkedBinding[];
  readonly externalPartitions: readonly ExternalPartitionDependency[];
  readonly environment: readonly EnvironmentBindingRequirement[];
  readonly crossHostLinks: readonly NonNullable<PartitionManifest["crossHostLinks"]>[number][];
  readonly allocate: ModuleInitializationStep;
  readonly aliases: readonly ModuleInitializationStep[];
  readonly evaluate: ModuleInitializationStep;
  /** `externalRowKey` of each external slot's record row the pieces were built against. */
  readonly targets: ReadonlyMap<string, string>;
}

/**
 * Pieces by unit object. A successor record that keeps a unit keeps its decoded unit and node, so
 * its view holds the same module, body and binding objects by reference: the interpreter's update
 * planning skips a module whose body is the running body.
 */
const UNIT_PIECES = new WeakMap<NfUnitV1, NfViewUnitPieces>();

/** Each assembled view's pieces by module path. */
const VIEW_PIECES = new WeakMap<NfRecordView, ReadonlyMap<string, NfViewUnitPieces>>();

/** The pieces of `view`'s modules by path; undefined for a view this package did not assemble. */
export function nfViewPiecesOf(
  view: NfRecordView,
): ReadonlyMap<string, NfViewUnitPieces> | undefined {
  return VIEW_PIECES.get(view);
}

function externalRowKey(row: NfExternalTargetRowV1): string {
  const target = row.target;
  return JSON.stringify([
    target.kind,
    target.kind === "external-image" ? target.releaseImageId : "",
    target.partitionId,
    row.targetModulePath,
    row.exportName,
    row.callAbi,
  ]);
}

function sameTargets(
  pieces: NfViewUnitPieces,
  targets: ReadonlyMap<string, NfExternalTargetRowV1>,
): boolean {
  for (const [slot, key] of pieces.targets) {
    const row = targets.get(slot);
    if (row === undefined || externalRowKey(row) !== key) return false;
  }
  return true;
}

/** Build one unit's pieces, checking what they rely on: module id, body indices, slots and in-unit canonical order. */
function unitViewPieces(
  path: string,
  { unit, node }: DecodedNfUnitV1,
  program: boolean,
  targets: ReadonlyMap<string, NfExternalTargetRowV1>,
): NfViewUnitPieces {
  if (node.id !== unit.moduleId) inconsistent(`unit ${path} module id`);
  const statements = moduleStatements(node);
  const body = unit.body.map(
    (index) => statements[index] ?? inconsistent(`unit ${path} body index ${index}`),
  );
  const exports: { readonly name: string; readonly modulePath: string }[] = [];
  for (const statement of statements) {
    if (statement.exported !== true) continue;
    for (const name of declarationLocalNames(statement))
      exports.push(Object.freeze({ name, modulePath: path }));
  }
  const owned: PartitionManifest["owned"][number][] = [];
  const hoists: ModuleInitializationStep[] = [];
  for (const row of unit.owned) {
    owned.push(
      Object.freeze({
        modulePath: path,
        localName: row.localName,
        nodeId: row.nodeId,
        cellKind: row.cellKind,
      }),
    );
    if (row.hoisted)
      hoists.push(Object.freeze({ kind: "hoist", modulePath: path, localName: row.localName }));
  }
  const bindings: LinkedBinding[] = [];
  const externalPartitions: ExternalPartitionDependency[] = [];
  const consumed = new Map<string, string>();
  const environmentSlots = new Map(unit.environment.map((row) => [row.localSlot, row]));
  for (const binding of unit.bindings) {
    const from = Object.freeze({ modulePath: path, localName: binding.local });
    if (binding.kind === "internal-cell") {
      bindings.push(Object.freeze({ kind: "internal-cell", from, to: binding.to }));
    } else if (binding.kind === "external-export") {
      const row =
        targets.get(binding.slot) ??
        inconsistent(`external slot ${binding.slot} has no record row`);
      consumed.set(binding.slot, externalRowKey(row));
      const target = targetOf(row);
      bindings.push(
        Object.freeze({
          kind: "external-export",
          from,
          target,
          targetModulePath: row.targetModulePath,
          exportName: row.exportName,
          callAbi: row.callAbi,
        }),
      );
      externalPartitions.push(
        Object.freeze({
          localSlot: binding.slot,
          importingModulePath: path,
          localName: binding.local,
          target,
          exportName: row.exportName,
          callAbi: row.callAbi,
        }),
      );
    } else {
      const row = environmentSlots.get(binding.slot);
      if (
        row === undefined ||
        row.localName !== binding.local ||
        row.bindingClass !== binding.bindingClass
      ) {
        inconsistent(`environment slot ${binding.slot} of ${path}`);
      }
      bindings.push(
        Object.freeze({
          kind: "environment",
          from,
          slot: binding.slot,
          bindingClass: binding.bindingClass,
        }),
      );
    }
  }
  // Unit rows are keyed by slot; record rows order by importing module, then local name.
  const environment = [...unit.environment]
    .sort((left, right) => compareText(left.localName, right.localName))
    .map((row) =>
      Object.freeze({
        localSlot: row.localSlot,
        importingModulePath: path,
        localName: row.localName,
        specifier: row.specifier,
        importedName: row.importedName,
        bindingClass: row.bindingClass,
      }),
    );
  if (unit.environment.length !== environmentSlots.size)
    inconsistent(`duplicate environment slot in ${path}`);
  const crossHostLinks: NonNullable<PartitionManifest["crossHostLinks"]>[number][] = [];
  if (program) {
    for (const row of [...unit.crossHost].sort((left, right) =>
      compareText(left.localName, right.localName),
    )) {
      crossHostLinks.push(
        Object.freeze({
          localSlot: row.localSlot,
          importingModulePath: path,
          localName: row.localName,
          serverPartitionId: row.serverPartitionId,
          serverModulePath: row.serverModulePath,
          serverLocalName: row.serverLocalName,
          entryId: row.entryId,
          call: row.call,
        }),
      );
    }
  } else if (unit.crossHost.length > 0) {
    inconsistent(`application unit ${path} carries cross-host links`);
  }
  assertCanonical(owned, compareOwned, "owned rows");
  assertCanonical(bindings, compareBindings, "bindings");
  assertCanonical(externalPartitions, compareExternal, "external rows");
  assertCanonical(environment, compareEnvironment, "environment rows");
  assertCanonical(crossHostLinks, compareCrossHost, "cross-host rows");
  return deepFreeze({
    node,
    file: Object.freeze({ path, module: node, imports: unit.imports }),
    exports: Object.freeze(exports),
    ownedModule: Object.freeze({ modulePath: path, moduleId: unit.moduleId }),
    owned: Object.freeze(owned),
    hoists: Object.freeze(hoists),
    module: Object.freeze({
      path,
      body: Object.freeze(body),
      exports: unit.exports,
      ...(unit.dynamicImports.length === 0 ? {} : { dynamicImports: unit.dynamicImports }),
    }),
    bindings: Object.freeze(bindings),
    externalPartitions: Object.freeze(externalPartitions),
    environment: Object.freeze(environment),
    crossHostLinks: Object.freeze(crossHostLinks),
    allocate: Object.freeze({ kind: "allocate" as const, modulePath: path }),
    aliases: Object.freeze(
      bindings.map((binding) => Object.freeze({ kind: "alias" as const, binding })),
    ),
    evaluate: Object.freeze({ kind: "evaluate" as const, modulePath: path }),
    targets: consumed,
  });
}

/** Append `rows` to `into`, refusing when the boundary breaks canonical order (each piece is ordered within). */
function appendCanonical<T>(
  into: T[],
  rows: readonly T[],
  compare: (left: T, right: T) => number,
  label: string,
): void {
  if (rows.length === 0) return;
  if (into.length > 0 && compare(into[into.length - 1]!, rows[0]!) >= 0)
    inconsistent(`${label} are not in canonical order`);
  for (const row of rows) into.push(row);
}

/**
 * Assemble the view of `record` over `units` (keyed by path). Checks the structure the assembly
 * relies on: the roster names exactly the given units, in strictly increasing path order, each
 * unit matches the record's projection and ABI and its module id, every body index and slot
 * resolves, the evaluation order covers the roster, and per-unit lists concatenated in path order
 * are in canonical record order. Throws `NfViewError` otherwise.
 *
 * A unit's rows are built once per unit object, node and external target rows (`UNIT_PIECES`); an
 * unchanged unit contributes them by reference. The view is deep-frozen by construction: its
 * containers are frozen as built, and every row is a deep-frozen piece or record row. Counts
 * `nf.view-assembly.units-assembled` and `.units-reused`.
 */
export function assembleNfRecordView(
  record: NfRecordV1,
  units: ReadonlyMap<string, DecodedNfUnitV1>,
): NfRecordView {
  if (units.size !== record.units.length) inconsistent("unit roster and units differ");
  const program = record.linkingAbi === DECLARATION_GRAIN_ABI;
  const targets = new Map(record.externalTargets.map((row) => [row.slot, row]));
  const usedTargets = new Set<string>();

  const files: NfRecordView["project"]["files"][number][] = [];
  const exports: { readonly name: string; readonly modulePath: string }[] = [];
  const ownedModules: PartitionManifest["ownedModules"][number][] = [];
  const owned: PartitionManifest["owned"][number][] = [];
  const externalPartitions: ExternalPartitionDependency[] = [];
  const environment: EnvironmentBindingRequirement[] = [];
  const crossHostLinks: NonNullable<PartitionManifest["crossHostLinks"]>[number][] = [];
  const modules: NfRecordView["modules"][number][] = [];
  const bindings: LinkedBinding[] = [];
  const allocates: ModuleInitializationStep[] = [];
  const hoists: ModuleInitializationStep[] = [];
  const aliases: ModuleInitializationStep[] = [];
  const evaluates = new Map<string, ModuleInitializationStep>();
  const byPath = new Map<string, NfViewUnitPieces>();
  let assembled = 0;
  let previousPath: string | undefined;

  for (const { path } of record.units) {
    if (previousPath !== undefined && compareText(previousPath, path) >= 0)
      inconsistent("unit roster is not in canonical path order");
    previousPath = path;
    const decoded = units.get(path);
    if (decoded === undefined) inconsistent(`unit ${path} is missing`);
    const { unit, node } = decoded;
    if (
      unit.path !== path ||
      unit.projection !== record.projection ||
      unit.linkingAbi !== record.linkingAbi
    ) {
      inconsistent(`unit ${path} does not belong to the record`);
    }
    let pieces = UNIT_PIECES.get(unit);
    if (pieces === undefined || pieces.node !== node || !sameTargets(pieces, targets)) {
      pieces = unitViewPieces(path, decoded, program, targets);
      UNIT_PIECES.set(unit, pieces);
      assembled += 1;
    }
    byPath.set(path, pieces);
    for (const slot of pieces.targets.keys()) usedTargets.add(slot);
    files.push(pieces.file);
    for (const row of pieces.exports) exports.push(row);
    ownedModules.push(pieces.ownedModule);
    appendCanonical(owned, pieces.owned, compareOwned, "owned rows");
    for (const step of pieces.hoists) hoists.push(step);
    modules.push(pieces.module);
    appendCanonical(bindings, pieces.bindings, compareBindings, "bindings");
    for (const step of pieces.aliases) aliases.push(step);
    appendCanonical(
      externalPartitions,
      pieces.externalPartitions,
      compareExternal,
      "external rows",
    );
    appendCanonical(environment, pieces.environment, compareEnvironment, "environment rows");
    appendCanonical(crossHostLinks, pieces.crossHostLinks, compareCrossHost, "cross-host rows");
    allocates.push(pieces.allocate);
    evaluates.set(path, pieces.evaluate);
  }
  workCount("nf.view-assembly.units-assembled", assembled);
  workCount("nf.view-assembly.units-reused", record.units.length - assembled);
  if (usedTargets.size !== targets.size)
    inconsistent("record lists an external target no unit binds");
  if (record.initialization.length !== record.units.length)
    inconsistent("evaluation order does not cover the roster");
  exports.sort((left, right) =>
    compareFields([left.name, right.name], [left.modulePath, right.modulePath]),
  );

  const partition: PartitionManifest = Object.freeze({
    partitionId: record.partitionId,
    projection: record.projection,
    ownedModules: Object.freeze(ownedModules),
    owned: Object.freeze(owned),
    entries: Object.freeze(
      record.entries.map((entry) =>
        Object.freeze({
          entryId: entry.entryId,
          modulePath: entry.modulePath,
          exportName: entry.exportName,
          callAbi: entry.callAbi,
        }),
      ),
    ),
    externalPartitions: Object.freeze(externalPartitions),
    partitionDependencyEdges: deepFreeze(record.partitionDependencyEdges),
    environment: Object.freeze(environment),
    ...(program ? { crossHostLinks: Object.freeze(crossHostLinks) } : {}),
  });
  const initialization: ModuleInitializationStep[] = [
    ...allocates,
    ...hoists,
    ...aliases,
    ...record.initialization.map(
      (modulePath) =>
        evaluates.get(modulePath) ?? Object.freeze({ kind: "evaluate" as const, modulePath }),
    ),
  ];
  const view: NfRecordView = Object.freeze({
    abi: record.linkingAbi,
    linkerAbi: record.linkerAbi,
    project: Object.freeze({ files: Object.freeze(files), exports: Object.freeze(exports) }),
    partition,
    modules: Object.freeze(modules),
    bindings: Object.freeze(bindings),
    initialization: Object.freeze(initialization),
    entries: Object.freeze(
      record.entries.map((entry) =>
        Object.freeze({
          entryId: entry.entryId,
          target: Object.freeze({ modulePath: entry.modulePath, localName: entry.exportName }),
          callAbi: entry.callAbi,
        }),
      ),
    ),
  });
  VIEW_PIECES.set(view, byPath);
  return view;
}
