/**
 * Program activation records.
 *
 * Problem: a saved revision's NF records target the save-check image (`SAVE_CHECK_TARGET`):
 * the revision binds an accepted occurrence, not a served image. An activation runs it against
 * one actual image. Example: the client record's row `external:Main#Row` names the save-check
 * `ReleaseImageId`; a browser on image `b3:11…` must receive a record whose row names `b3:11…`.
 *
 * Solution: the activation record is the saved record (the program basis at the image's
 * selector) with the actual image written into every `external-image` row of its
 * external-target table. Units never carry a target, so every unit is reused. Two
 * further facts complete it:
 *
 * - Client source correspondence. A client unit carries its module's authored-site rows from the
 *   canonical normalization (assembly), bound to the module's linked view (`programUnitSiteRows`).
 *   A covered fill's module has none (its NF has no source provenance): its saved source
 *   is normalized here once (bounded; the module id must reproduce, else KST_ADMISSION_ARTIFACT_MISMATCH
 *   `program-canonical-source-mismatch`) and its unit carries the rows. The client record names
 *   the revision's source roster (`siteRosterId`): the modules' canonical rows and the
 *   application's (the declaration rows program component heads name), derived once per app
 *   basis. Its source id is the program's source at the occurrence (`programSourceIdV1`).
 * - Image-bound qualification. The issuer qualification composes again over the record
 *   (`qualifyNfRecordAtIssuer` with the save's state as `previous`): unit facts are reused by id
 *   (`nf.issuer-unit.reused`) except a covered module's, which were exempted at save and
 *   which are checked completely now; composition re-checks every rewritten external target.
 *
 * Records are memoized on the basis per (projection, image, revision): N activations on one image
 * prepare one record. Activation records are derived, never stored.
 */
import { workCount } from "@karst/crypto/work";
import { deriveAuthenticatedAuthoredSiteRows } from "@karst/authoring/program-admission";
import {
  admitNfRecordView,
  nfUnitHeldSiteRows,
  qualifyNfRecordAtIssuer,
  type NfPreparedUnit,
  type NfProjections,
  type QualifiedSharedNfExecution,
} from "@karst/nf-interpreter";
import { catalogRecordsOfModulesV1, type NormFile } from "@karst/nf-transform";
import {
  encodeNfRecordWithPartsV1,
  encodeNfUnitV1,
  type CatalogRecordV1,
  type NfRecordV1,
  type NfUnitV1,
  type NormNode,
} from "@karst/nf-core";
import {
  nfRecordIdOf,
  nfUnitIdOf,
  programAuthoredSiteRosterV1,
  type AuthoredSiteRosterRow,
  type NfUnitId,
  type ProgramAuthoredSiteBasisV1,
  type ReleaseImageId,
} from "@karst/atlas";

import { issuedRosterOfV1, type IssuedRecordV1 } from "./interpreted-successor-issuer.js";
import { canonicalJson } from "./atomic-store.js";
import {
  programCanonicalDiagnosticsV1,
  programCodedErrorDiagnosticV1,
  programInvariantDiagnosticV1,
  programNfDiagnosticV1,
  programUnitSiteRows,
  type ProgramExternalLinkV1,
  type ProgramMaterialV1,
  type ProgramProjection,
} from "./program-assembly.js";
import {
  isProgramCodedErrorV1,
  programSourceIdV1,
  normalizationIssuedV1,
  normalizeProgramBoundedV1,
  type ProgramAppBasisV1,
  type ProgramBasisV1,
} from "./program-basis.js";
import type { ProgramDiagnostic } from "./program-records.js";

/** One unit as the activation record names it. */
interface ActivationUnit {
  readonly id: NfUnitId;
  readonly unit: NfUnitV1;
  readonly node: NormNode;
  readonly bytes: Uint8Array;
}

export interface ProgramActivationRecordV1 {
  readonly projection: ProgramProjection;
  /** The sendable program: the activation record (decoded too), its bytes and every unit's bytes. */
  readonly issued: IssuedRecordV1 & { readonly record: NfRecordV1 };
  /** The record's units by path. */
  readonly units: ReadonlyMap<string, ActivationUnit>;
  /** The issuer's qualification of exactly this record. */
  readonly execution: QualifiedSharedNfExecution;
  /**
   * The exact source basis the client record's `siteRosterId` was derived from (program, revision,
   * and the program's source id at the image's occurrence); null for a server record. A page names
   * its mount's observations by `{activationId, programRevisionId, siteRosterId}`; the host
   * resolves them to this basis, never by roster id alone.
   */
  readonly sourceBasis: ProgramAuthoredSiteBasisV1 | null;
}

export type ProgramActivationRecordResultV1 =
  | { readonly ok: true; readonly activation: ProgramActivationRecordV1 }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

export interface ProgramActivationRecordInputV1 {
  /** The program basis of the revision at the image's selector. */
  readonly basis: ProgramBasisV1;
  readonly projection: ProgramProjection;
  /** The image the activation runs against: the client `ReleaseImageId`, or the server source image. */
  readonly releaseImageId: ReleaseImageId;
  /** The revision the record is issued for: the client record names its source roster. */
  readonly revisionId: string;
}

/** Activation records kept per basis (one per image a live activation runs, typically one or two). */
const RECORDS_PER_BASIS = 8;
const RECORDS = new WeakMap<
  ProgramBasisV1,
  Map<string, Promise<ProgramActivationRecordResultV1>>
>();

/** The activation record of `input.basis` on `input.releaseImageId`, memoized on the basis. */
export function programActivationRecordV1(
  input: ProgramActivationRecordInputV1,
): Promise<ProgramActivationRecordResultV1> {
  let records = RECORDS.get(input.basis);
  if (records === undefined) RECORDS.set(input.basis, (records = new Map()));
  // Server records name no revision (no source roster), so every revision of one basis shares one.
  const key = `${input.projection}\0${input.releaseImageId}\0${input.projection === "client" ? input.revisionId : ""}`;
  const known = records.get(key);
  if (known !== undefined) {
    workCount(`project-service.program-activation-record.reused.${input.projection}`);
    records.delete(key);
    records.set(key, known);
    return known;
  }
  workCount(`project-service.program-activation-record.prepared.${input.projection}`);
  const pending = prepare(input);
  records.set(key, pending);
  while (records.size > RECORDS_PER_BASIS) records.delete(records.keys().next().value!);
  // A refusal is a fact of the basis and stays; a fault (a throw) is not kept.
  void pending.catch(() => {
    if (records!.get(key) === pending) records!.delete(key);
  });
  return pending;
}

/** A basis without interpreted modules owns nothing. */
const NO_PROJECTIONS: NfProjections = Object.freeze({
  owners: Object.freeze([]),
  serverEntries: Object.freeze([]),
  crossHostLinks: Object.freeze([]),
});

/** A covered module's canonical normalization (source provenance), by its covered NF. */
const CANONICAL = new WeakMap<NormFile, NormFile>();
/** A covered module's unit with its derived rows, and those canonical rows, by the saved unit. */
interface SitedUnit {
  readonly unit: ActivationUnit;
  readonly rows: readonly AuthoredSiteRosterRow[];
}
const SITED = new WeakMap<NfPreparedUnit, SitedUnit>();

/** The application's authored-site rows, by app basis: the declarations program component heads name. */
const APP_ROWS = new WeakMap<ProgramAppBasisV1, readonly AuthoredSiteRosterRow[]>();
function appRows(app: ProgramAppBasisV1): readonly AuthoredSiteRosterRow[] {
  let rows = APP_ROWS.get(app);
  if (rows === undefined) {
    workCount("project-service.program-activation-record.app-rows");
    rows = deriveAuthenticatedAuthoredSiteRows({ files: [...app.files.values()] });
    APP_ROWS.set(app, rows);
  }
  return rows;
}

function siteRowModulePath(row: AuthoredSiteRosterRow): string {
  return row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;
}

/**
 * The client units of covered modules with their rows: each module's saved source normalized
 * once (bounded, against the application and the other program modules), its module id checked,
 * and its rows derived from that normalization.
 */
async function sitedUnits(
  basis: ProgramBasisV1,
  units: ReadonlyMap<string, NfPreparedUnit>,
): Promise<
  ReadonlyMap<string, SitedUnit> | { readonly diagnostics: readonly ProgramDiagnostic[] }
> {
  const covered = basis.paths.filter((path) => units.has(path) && basis.sites.get(path) === null);
  const result = new Map<string, SitedUnit>();
  const pending = covered.filter((path) => {
    const known = SITED.get(units.get(path)!);
    if (known !== undefined) result.set(path, known);
    return known === undefined;
  });
  if (pending.length === 0) return result;
  const programPaths = new Set(basis.paths);
  const fileOf = (path: string) => basis.modules.get(path)!.file;
  // Every covered module without a canonical normalization joins the batch, a cached one included,
  // so each module outside it has provenance and placement sees the whole program (#1195).
  const batch = covered.filter((path) => !CANONICAL.has(fileOf(path)));
  if (batch.length > 0) {
    // Imports outside the batch are answered from NF with source provenance (covered NF has none).
    const provenance = (path: string): NormFile | undefined => {
      const file = basis.modules.get(path)?.file;
      if (file === undefined) return undefined;
      return normalizationIssuedV1(file) ? file : CANONICAL.get(file);
    };
    const members = new Set(batch);
    // The saved source is the print of the covered NF, so its markers name the NF's own records;
    // the module id check below refuses any other.
    let records: ReadonlyMap<string, CatalogRecordV1> | undefined;
    let normalized: readonly NormFile[];
    try {
      normalized = (
        await normalizeProgramBoundedV1({
          sources: batch.map((path) => ({ path, source: basis.modules.get(path)!.source })),
          fileAt: (path) =>
            members.has(path) ? undefined : (basis.app.files.get(path) ?? provenance(path)),
          knownPaths: { has: (path) => basis.app.files.has(path) || programPaths.has(path) },
          paths: [...basis.app.files.keys(), ...programPaths],
          programPaths,
          catalogRecords: (digest) =>
            (records ??= catalogRecordsOfModulesV1(batch.map((path) => fileOf(path).nf))).get(
              digest,
            ),
        })
      ).files;
    } catch (error) {
      if (!isProgramCodedErrorV1(error)) throw error;
      return { diagnostics: [programCodedErrorDiagnosticV1(error)] };
    }
    const byPath = new Map(normalized.map((file) => [file.path, file] as const));
    for (const path of batch) {
      const file = byPath.get(path);
      if (file === undefined || file.nf.id !== fileOf(path).nf.id) {
        return {
          diagnostics: [
            programInvariantDiagnosticV1("program-canonical-source-mismatch", { modulePath: path }),
          ],
        };
      }
      CANONICAL.set(fileOf(path), file);
    }
  }
  const canonical = (path: string) => CANONICAL.get(fileOf(path)) ?? fileOf(path);
  const rows = new Map<string, AuthoredSiteRosterRow[]>(pending.map((path) => [path, []]));
  for (const row of deriveAuthenticatedAuthoredSiteRows(
    { files: pending.map(canonical) },
    { files: [...basis.app.files.values(), ...basis.paths.map(canonical)] },
  )) {
    rows.get(siteRowModulePath(row))?.push(row);
  }
  for (const path of pending) {
    const saved = units.get(path)!;
    const canonicalRows = Object.freeze(rows.get(path)!);
    const unit: NfUnitV1 = Object.freeze({
      ...saved.unit,
      sites: Object.freeze([
        ...nfUnitHeldSiteRows(
          programUnitSiteRows(canonicalRows, basis.modules.get(path)!),
          saved.node,
        ),
      ]),
    });
    const bytes = encodeNfUnitV1(unit, saved.node);
    const sited: SitedUnit = Object.freeze({
      unit: Object.freeze({ id: nfUnitIdOf(bytes), unit, node: saved.node, bytes }),
      rows: canonicalRows,
    });
    SITED.set(saved, sited);
    result.set(path, sited);
  }
  return result;
}

async function prepare(
  input: ProgramActivationRecordInputV1,
): Promise<ProgramActivationRecordResultV1> {
  const { basis, projection, releaseImageId } = input;
  const side = basis.interpreted[projection];
  if (side === null) throw new TypeError(`Program basis has no ${projection} projection`);
  const saved = side.prepared;
  const refused = (diagnostics: readonly ProgramDiagnostic[]): ProgramActivationRecordResultV1 => ({
    ok: false,
    diagnostics: programCanonicalDiagnosticsV1(diagnostics),
  });

  let sited: ReadonlyMap<string, SitedUnit> = new Map();
  if (projection === "client") {
    const units = await sitedUnits(basis, saved.units);
    if ("diagnostics" in units) return refused(units.diagnostics);
    sited = units;
  }
  const unitOf = (path: string): ActivationUnit => sited.get(path)?.unit ?? saved.units.get(path)!;

  const sourceBasis: ProgramAuthoredSiteBasisV1 | null =
    projection === "server"
      ? null
      : Object.freeze({
          kind: "program",
          programId: basis.programId,
          revisionId: input.revisionId as `mpr1_b3:${string}`,
          sourceId: programSourceIdV1(basis),
        });
  // The saved record with the actual image in its external-target table; units by reference.
  const record: NfRecordV1 = Object.freeze({
    ...saved.record,
    units: Object.freeze(
      saved.record.units.map((row) =>
        sited.has(row.path)
          ? Object.freeze({ path: row.path, unitId: sited.get(row.path)!.unit.id })
          : row,
      ),
    ),
    externalTargets: Object.freeze(
      saved.record.externalTargets.map((row) =>
        row.target.kind !== "external-image"
          ? row
          : Object.freeze({
              ...row,
              target: Object.freeze({
                kind: "external-image" as const,
                partitionId: row.target.partitionId,
                releaseImageId,
              }),
            }),
      ),
    ),
    siteRosterId:
      sourceBasis === null
        ? null
        : programAuthoredSiteRosterV1({
            basis: sourceBasis,
            // The application's rows complete the roster (a component head's declaration row). The
            // modules' rows are canonical: a unit's are bound to its linked view and omit inline bodies.
            rows: [
              ...appRows(basis.app),
              ...saved.record.units.flatMap(
                ({ path }) => sited.get(path)?.rows ?? basis.sites.get(path) ?? [],
              ),
            ],
          }).rosterId,
  });
  const { bytes: recordBytes, parts: recordParts } = encodeNfRecordWithPartsV1(record);
  const id = nfRecordIdOf(recordBytes);
  const units = new Map(record.units.map(({ path }) => [path, unitOf(path)] as const));
  const admitted = admitNfRecordView({
    record,
    id,
    units: new Map([...units].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }])),
  });
  if (!admitted.ok) return refused(admitted.diagnostics.map(programNfDiagnosticV1));
  const qualified = qualifyNfRecordAtIssuer({
    prepared: { admitted: admitted.record, record, units },
    sourceModulePaths: [...basis.interpreted.sourceSet],
    previous: side.qualification,
    projections: basis.interpreted.projections ?? NO_PROJECTIONS,
  });
  if (!qualified.ok) return refused(qualified.diagnostics.map(programNfDiagnosticV1));
  const issued = Object.freeze({
    id,
    record,
    roster: issuedRosterOfV1(record),
    recordBytes,
    recordParts,
    units: new Map([...units.values()].map((unit) => [unit.id, unit.bytes] as const)),
  });
  return {
    ok: true,
    activation: Object.freeze({
      projection,
      issued,
      units,
      execution: qualified.execution,
      sourceBasis,
    }),
  };
}

/** A saved roster row, as the issuers' KST_PROGRAM_CLIENT_ROSTER_STALE/KST_PROGRAM_SERVER_ROSTER_STALE refusals name it. */
export type ProgramRosterRowV1 = Pick<
  ProgramExternalLinkV1,
  "importingModulePath" | "localName" | "targetModulePath" | "exportName"
>;

const rowKey = (row: object): string => canonicalJson(row);

/** The first row, in either list's order, the two lists disagree on. */
function firstDifference<T extends object>(
  saved: readonly T[],
  current: readonly T[],
): T | undefined {
  const currentKeys = new Set(current.map(rowKey));
  const savedKeys = new Set(saved.map(rowKey));
  return (
    saved.find((row) => !currentKeys.has(rowKey(row))) ??
    current.find((row) => !savedKeys.has(rowKey(row)))
  );
}

/**
 * How the material of the program basis at an activation's occurrence differs from the saved
 * revision's, for one projection: the first external roster row (an export's call ABI or target
 * changed), else `null` for a changed environment row, cross-host row (client) or any other
 * material field; undefined when the basis reproduces the revision. Reads the material rows the
 * basis already holds; nothing is derived again.
 */
export function programMaterialDriftV1(
  saved: ProgramMaterialV1,
  current: ProgramMaterialV1,
  projection: ProgramProjection,
): { readonly row: ProgramRosterRowV1 | null } | undefined {
  if (saved === current) return undefined;
  const row = firstDifference(
    saved.externalLinks.filter((link) => link.projection === projection),
    current.externalLinks.filter((link) => link.projection === projection),
  );
  if (row !== undefined) return { row };
  // Class candidates are a harvest of the saved modules (optional in saved material), not a binding.
  const binding = ({ styleCandidates: _harvest, ...rest }: ProgramMaterialV1) => rest;
  return canonicalJson(binding(saved)) === canonicalJson(binding(current))
    ? undefined
    : { row: null };
}
