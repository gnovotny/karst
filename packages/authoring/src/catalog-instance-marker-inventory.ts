/** Disposable structural facts derived from normalized source, with addressed warm updates. */
import {
  verifyCatalogAssemblyRowsV1,
  verifyCatalogInstanceMarkerRowsV1,
  type CatalogAssemblyRecordRowV1,
  type CatalogInstanceMarkerDiagnosticV1,
  type CatalogInstanceMarkerRowV1,
} from "@karst/nf-transform";
import {
  buildSemanticInventoryV1,
  lookupSemanticInventoryOwnerV1,
  updateSemanticInventoryOwnerV1,
  type PersistentSemanticInventoryV1,
  type SemanticInventoryObserver,
} from "./project-semantic-inventory.js";

type Rows = readonly CatalogInstanceMarkerRowV1[];
/** An assembly's facts: its record rows (two only for a copied id) and its part roots' backlinks. */
type AssemblyRow = CatalogAssemblyRecordRowV1 | CatalogInstanceMarkerRowV1;
export interface CatalogInstanceMarkerInventoryV1 {
  readonly modules: PersistentSemanticInventoryV1<CatalogInstanceMarkerRowV1>;
  readonly instances: PersistentSemanticInventoryV1<CatalogInstanceMarkerRowV1>;
  /** Each module's assembly record, by module path. */
  readonly records: PersistentSemanticInventoryV1<CatalogAssemblyRecordRowV1>;
  /** Assembly records and the part roots that name them, by assembly id. */
  readonly assemblies: PersistentSemanticInventoryV1<AssemblyRow>;
  readonly diagnostics: readonly CatalogInstanceMarkerDiagnosticV1[];
  /** The KST_ASSEMBLY_MEMBERSHIP_CONFLICT and KST_DUPLICATE_ASSEMBLY_ID subset of `diagnostics`, by assembly id. */
  readonly assemblyDiagnostics: ReadonlyMap<string, readonly CatalogInstanceMarkerDiagnosticV1[]>;
}

export interface CatalogInstanceMarkerModuleV1 {
  readonly path: string;
  /** Empty for a removed module or a module without markers. */
  readonly rows: Rows;
  /** The module's assembly record, when it holds one. */
  readonly records?: readonly CatalogAssemblyRecordRowV1[];
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const rowOrder = (a: CatalogInstanceMarkerRowV1, b: CatalogInstanceMarkerRowV1): number =>
  order(a.path, b.path) || order(a.id, b.id) || order(a.member ?? "", b.member ?? "");
const isRecord = (row: AssemblyRow): row is CatalogAssemblyRecordRowV1 => "parts" in row;
const assemblyRowOrder = (a: AssemblyRow, b: AssemblyRow): number =>
  Number(isRecord(b)) - Number(isRecord(a)) || order(a.path, b.path) || order(a.id, b.id);
const pathOf = (row: CatalogInstanceMarkerDiagnosticV1): string =>
  "path" in row.repair.params ? row.repair.params.path : "";
const sameRows = (a: Rows, b: Rows): boolean =>
  a.length === b.length &&
  a.every(
    (row, i) =>
      row.id === b[i]!.id &&
      row.path === b[i]!.path &&
      row.member === b[i]!.member &&
      row.assembly === b[i]!.assembly &&
      row.part === b[i]!.part,
  );
const sameRecords = (
  a: readonly CatalogAssemblyRecordRowV1[],
  b: readonly CatalogAssemblyRecordRowV1[],
): boolean =>
  a.length === b.length &&
  a.every(
    (row, i) => row.id === b[i]!.id && JSON.stringify(row.parts) === JSON.stringify(b[i]!.parts),
  );

export function emptyCatalogInstanceMarkerInventoryV1(): CatalogInstanceMarkerInventoryV1 {
  return Object.freeze({
    modules: buildSemanticInventoryV1<CatalogInstanceMarkerRowV1>(
      "catalog-instance-marker-modules/1",
      [],
    ),
    instances: buildSemanticInventoryV1<CatalogInstanceMarkerRowV1>(
      "catalog-instance-marker-instances/1",
      [],
    ),
    records: buildSemanticInventoryV1<CatalogAssemblyRecordRowV1>(
      "catalog-assembly-record-modules/1",
      [],
    ),
    assemblies: buildSemanticInventoryV1<AssemblyRow>("catalog-assemblies/1", []),
    diagnostics: Object.freeze([]),
    assemblyDiagnostics: new Map(),
  });
}

/** Cold callers provide all modules; warm callers provide only the derived changed owners. */
export function updateCatalogInstanceMarkerInventoryV1(
  before: CatalogInstanceMarkerInventoryV1,
  changes: readonly CatalogInstanceMarkerModuleV1[],
  observe?: SemanticInventoryObserver,
): CatalogInstanceMarkerInventoryV1 {
  let modules = before.modules;
  let instances = before.instances;
  let records = before.records;
  const touched = new Map<string, CatalogInstanceMarkerRowV1[]>();
  const accepted = new Map<string, Rows>();
  const seen = new Set<string>();
  /** Each assembly a changed record or touched part root leaves or joins, with the rows it gains. */
  const joined = new Map<string, AssemblyRow[]>();
  /** Modules whose record changed: their accepted record rows leave their assemblies. */
  const rerecorded = new Set<string>();
  const join = (assembly: string, row?: AssemblyRow): void => {
    const rows = joined.get(assembly);
    if (rows === undefined) joined.set(assembly, row === undefined ? [] : [row]);
    else if (row !== undefined) rows.push(row);
  };
  const instance = (id: string): CatalogInstanceMarkerRowV1[] => {
    let rows = touched.get(id);
    if (rows === undefined) {
      const prior = lookupSemanticInventoryOwnerV1(instances, id, observe)?.rows ?? [];
      accepted.set(id, prior);
      rows = [...prior];
      touched.set(id, rows);
    }
    return rows;
  };
  for (const change of changes) {
    if (seen.has(change.path))
      throw new TypeError(`duplicate marker module update: ${change.path}`);
    seen.add(change.path);
    if (
      change.rows.some((row) => row.path !== change.path) ||
      change.records?.some((row) => row.path !== change.path)
    ) {
      throw new TypeError("marker row belongs to another module");
    }
    const recorded = change.records ?? [];
    if (records.ownerCount > 0 || recorded.length > 0) {
      const prior = lookupSemanticInventoryOwnerV1(records, change.path, observe)?.rows ?? [];
      if (!sameRecords(prior, recorded)) {
        rerecorded.add(change.path);
        for (const row of prior) join(row.id);
        for (const row of recorded) join(row.id, row);
        records = updateSemanticInventoryOwnerV1(
          records,
          {
            owner: change.path,
            provenanceId: change.path,
            rows: Object.freeze([...recorded]),
            reasons: [{ kind: "source-content", owner: change.path }],
          },
          observe,
        );
      }
    }
    // No module can own markers when the retained owner inventory is empty.
    if (modules.ownerCount === 0 && change.rows.length === 0) continue;
    const rows = Object.freeze([...change.rows].sort(rowOrder));
    const prior = lookupSemanticInventoryOwnerV1(modules, change.path, observe)?.rows ?? [];
    if (sameRows(prior, rows)) continue;
    for (const id of new Set(prior.map((row) => row.id))) {
      const retained = instance(id).filter((row) => row.path !== change.path);
      touched.set(id, retained);
    }
    for (const row of rows) instance(row.id).push(row);
    modules = updateSemanticInventoryOwnerV1(
      modules,
      {
        owner: change.path,
        provenanceId: change.path,
        rows,
        reasons: [{ kind: "source-content", owner: change.path }],
      },
      observe,
    );
  }
  if (touched.size === 0 && joined.size === 0) return before;
  const diagnostics = before.diagnostics.filter(
    (row) =>
      (row.code === "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" ||
        row.code === "KST_TEMPLATE_INSTANCE_MEMBER_INVALID") &&
      !touched.has(row.repair.params.id),
  );
  for (const [id, values] of touched) {
    const rows = Object.freeze(values.sort(rowOrder));
    instances = updateSemanticInventoryOwnerV1(
      instances,
      {
        owner: id,
        provenanceId: id,
        rows,
        reasons: [{ kind: "source-content", owner: id }],
      },
      observe,
    );
    diagnostics.push(...verifyCatalogInstanceMarkerRowsV1(rows));
    for (const row of accepted.get(id)!) if (row.assembly !== undefined) join(row.assembly);
    for (const row of rows) if (row.assembly !== undefined) join(row.assembly, row);
  }
  let assemblies = before.assemblies;
  const assemblyDiagnostics = new Map(before.assemblyDiagnostics);
  for (const [assembly, added] of joined) {
    const rows = Object.freeze(
      [
        ...(lookupSemanticInventoryOwnerV1(assemblies, assembly, observe)?.rows ?? []).filter(
          (row) => (isRecord(row) ? !rerecorded.has(row.path) : !touched.has(row.id)),
        ),
        ...added,
      ].sort(assemblyRowOrder),
    );
    assemblies = updateSemanticInventoryOwnerV1(
      assemblies,
      {
        owner: assembly,
        provenanceId: assembly,
        rows,
        reasons: [{ kind: "source-content", owner: assembly }],
      },
      observe,
    );
    const refused = verifyCatalogAssemblyRowsV1(
      rows.filter(isRecord),
      rows.filter((row) => !isRecord(row)) as Rows,
    );
    if (refused.length === 0) assemblyDiagnostics.delete(assembly);
    else assemblyDiagnostics.set(assembly, refused);
  }
  for (const rows of assemblyDiagnostics.values()) diagnostics.push(...rows);
  diagnostics.sort(
    (a, b) =>
      order(a.code, b.code) ||
      order(a.repair.params.id, b.repair.params.id) ||
      order(pathOf(a), pathOf(b)),
  );
  return Object.freeze({
    modules,
    instances,
    records,
    assemblies,
    diagnostics: Object.freeze(diagnostics),
    assemblyDiagnostics,
  });
}
