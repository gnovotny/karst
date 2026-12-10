/**
 * Restart restore of the normal form.
 *
 * Cold recovery normalizes every accepted module again, although accepted
 * history holds each module's NF. What normalization issues beside the NF
 * (the span table, name rows, the comment table and inline server-function
 * offsets) is stored in the analysis snapshot, one unit per
 * module; the import manifest is derived from the NF's import nodes. Restore decodes the NF from history and issues each file
 * through `@karst/nf-transform`'s restore entry point. Native facts are derived from the restored NF on
 * first use. Each unit also holds the module's placement and environment-read tables
 * (`moduleAnalysisTablesV1`), seeded into the restored NF, so the first save walks only the
 * modules it changed. Remaining producer analysis is restored beside it; recovery compares the
 * result with the accepted revision.
 */
import {
  moduleAnalysisTablesV1,
  normalizationSidecarOfV1,
  restoreNormalizedProjectFilesV1,
  seedModuleAnalysisTablesV1,
  type ModuleAnalysisTablesV1,
  type NormFile,
  type NormProject,
  type NormalizationSidecarV1,
} from "@karst/nf-transform";
import { decodeRetainedNfModule } from "@karst/nf-core/retained-module";

import type { NormalizedProjectPublicationV2 } from "./accepted-project-history/history.js";
import { normalizedSourceFileForDerivedV1, type DerivedProject } from "./project-derive.js";
import type { ProjectFactAnalysisSnapshotV1 } from "./project-revision-preparer.js";

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });

/** The stored normal form of one accepted revision, apart from the NF itself. */
export interface ProjectNormalizationSnapshotV1 {
  /** One JSON unit per module: `NormalizationSidecarV1` and the module's tables, with its NF id. */
  readonly units: readonly Uint8Array[];
  /** Remaining producer results and indexes, without source or NF bytes. */
  readonly analysis: ProjectFactAnalysisSnapshotV1;
}

interface NormalizationUnitJsonV1 {
  readonly nfId: string;
  readonly sidecar: NormalizationSidecarV1;
  readonly tables: ModuleAnalysisTablesV1;
}

/**
 * Encoded unit per issued file; an unchanged module keeps its bytes across flushes. The tables are
 * a function of the file alone, so encoding always computes them (an idle-time walk of a module
 * no save walked) and the bytes need no other key.
 */
const UNITS = new WeakMap<NormFile, Uint8Array | null>();

function unitOf(file: NormFile): Uint8Array | undefined {
  let unit = UNITS.get(file);
  if (unit === undefined) {
    const sidecar = normalizationSidecarOfV1(file);
    const tables = moduleAnalysisTablesV1({
      path: file.path,
      module: file.nf,
      imports: file.imports,
    });
    unit =
      sidecar === undefined || tables === undefined
        ? null
        : ENC.encode(
            JSON.stringify({
              nfId: file.nf.id,
              sidecar,
              tables,
            } satisfies NormalizationUnitJsonV1),
          );
    UNITS.set(file, unit);
  }
  return unit ?? undefined;
}

/**
 * The snapshot of a derived project's normal form, or undefined when a file
 * was not issued by normalization. `analysis` holds the rewrite journal.
 */
export function projectNormalizationSnapshotV1(
  derived: Pick<DerivedProject, "files">,
  analysis: ProjectFactAnalysisSnapshotV1,
): ProjectNormalizationSnapshotV1 | undefined {
  const units: Uint8Array[] = [];
  for (const file of derived.files) {
    const unit = unitOf(normalizedSourceFileForDerivedV1(file));
    if (unit === undefined) return undefined;
    units.push(unit);
  }
  return Object.freeze({
    units: Object.freeze(units),
    analysis,
  });
}

/**
 * The normal form of `modules` (canonical order, exact accepted text) from the
 * accepted NF, the stored units and the stored rewrite journal. Any mismatch
 * throws; the caller normalizes.
 */
export function restoredNormProjectV1(
  modules: readonly { readonly path: string; readonly source: string }[],
  normalized: NormalizedProjectPublicationV2,
  snapshot: ProjectNormalizationSnapshotV1,
  rewrites: NormProject["rewrites"],
): NormProject {
  const nfIdByPath = new Map<string, string>();
  for (const node of normalized.nodes) {
    if (node.kind !== "leaf" || node.value.kind !== "module") continue;
    nfIdByPath.set(node.value.path, node.value.nfId);
  }
  const materialById = new Map(
    normalized.material.filter((row) => row.kind === "module").map((row) => [row.id, row] as const),
  );
  const units = new Map<string, NormalizationUnitJsonV1>();
  for (const bytes of snapshot.units) {
    const unit = JSON.parse(DEC.decode(bytes)) as NormalizationUnitJsonV1;
    if (units.has(unit.sidecar.path))
      throw new TypeError("restored normalization names a module twice");
    units.set(unit.sidecar.path, unit);
  }
  if (units.size !== modules.length)
    throw new TypeError("restored normalization does not cover the modules");
  // The import manifests are derived from the restored import nodes, routed across every module.
  const files = restoreNormalizedProjectFilesV1(
    modules.map((module) => {
      const unit = units.get(module.path);
      const nfId = nfIdByPath.get(module.path);
      const material = nfId === undefined ? undefined : materialById.get(nfId as `b3:${string}`);
      if (unit === undefined || material === undefined || unit.nfId !== nfId) {
        throw new TypeError(
          `restored normalization of ${JSON.stringify(module.path)} names another NF`,
        );
      }
      const nf = decodeRetainedNfModule(material.bytes, nfId!);
      seedModuleAnalysisTablesV1(nf, unit.tables);
      return { nf, source: module.source, sidecar: unit.sidecar };
    }),
  );
  return Object.freeze({
    files: Object.freeze(files),
    // An accepted revision synthesizes no import: auto-repair off refuses one, on repairs the source.
    autofixCount: 0,
    rewrites,
    classDegrades: Object.freeze([]),
  });
}
