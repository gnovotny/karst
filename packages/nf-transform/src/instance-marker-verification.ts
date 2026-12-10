/** Structural instance and assembly ownership; seals deliberately do not govern source saves. */
import {
  assemblyRecordOfModuleV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
} from "@karst/nf-core";
import { Instance, InstanceMember } from "@karst/nf-core/nodes";
import type { NormFile } from "./project";

export type CatalogInstanceMarkerDiagnosticV1 =
  | {
      readonly code:
        | "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID"
        | "KST_TEMPLATE_INSTANCE_MEMBER_INVALID";
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "fix-instance-marker";
        readonly params: Readonly<{
          id: string;
          path: string;
          reason: "duplicate-root" | "duplicate-member" | "stray-member";
        }>;
      };
    }
  | {
      readonly code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT";
      readonly fault: "user";
      readonly message: string;
      /** Without a record to name the owner, `id` is the last of `ids` and the caller chooses. */
      readonly repair: {
        readonly id: "detach-catalog-instance";
        readonly params:
          | Readonly<{ id: string; assembly: string; part: string }>
          | Readonly<{ id: string; assembly: string; part: string; ids: readonly string[] }>;
      };
    }
  | {
      readonly code: "KST_DUPLICATE_ASSEMBLY_ID";
      readonly fault: "user";
      readonly message: string;
      /** `id` is the assembly id; `paths` every module whose record carries it. */
      readonly repair: {
        readonly id: "fix-assembly-record";
        readonly params: Readonly<{ reason: "duplicate-id"; id: string; paths: readonly string[] }>;
      };
    };

export interface CatalogInstanceMarkerRowV1 {
  readonly id: string;
  readonly path: string;
  /** null identifies the instance root; member addresses include their occurrence number. */
  readonly member: string | null;
  /** Assembly part roots only: the backlink's assembly id and part key. */
  readonly assembly?: string;
  readonly part?: string;
}

/** One module's assembly record: its id and the template instance it lists for each `present` part. */
export interface CatalogAssemblyRecordRowV1 {
  readonly id: string;
  readonly path: string;
  readonly parts: Readonly<Record<string, string>>;
}

export function catalogInstanceMarkerRowsV1(
  files: readonly NormFile[],
): readonly CatalogInstanceMarkerRowV1[] {
  const rows: CatalogInstanceMarkerRowV1[] = [];
  for (const file of files)
    for (const declaration of moduleStatements(file.nf)) {
      const marker = instanceMetadataV1(declaration);
      if (marker === undefined) continue;
      if (InstanceMember.is(marker)) {
        rows.push(
          Object.freeze({
            id: InstanceMember.id(marker),
            path: file.path,
            member: `${InstanceMember.key(marker)}:${InstanceMember.use(marker)}`,
          }),
        );
        continue;
      }
      if (!Instance.is(marker)) continue;
      const record = instanceRecordFromNodeV1(marker);
      rows.push(
        Object.freeze({
          id: record.id,
          path: file.path,
          member: null,
          ...(record.assembly === undefined
            ? {}
            : { assembly: record.assembly.id, part: record.assembly.part }),
        }),
      );
    }
  return Object.freeze(rows);
}

export function catalogAssemblyRecordRowsV1(
  files: readonly NormFile[],
): readonly CatalogAssemblyRecordRowV1[] {
  const rows: CatalogAssemblyRecordRowV1[] = [];
  for (const file of files) {
    const record = assemblyRecordOfModuleV1(file.nf);
    if (record === undefined) continue;
    rows.push(
      Object.freeze({
        id: record.id,
        path: file.path,
        parts: Object.freeze(
          Object.fromEntries(
            Object.entries(record.parts).flatMap(([part, row]) =>
              row.state === "present" ? [[part, row.instance!]] : [],
            ),
          ),
        ),
      }),
    );
  }
  return Object.freeze(rows);
}

export function verifyCatalogInstanceMarkerRowsV1(
  rows: readonly CatalogInstanceMarkerRowV1[],
): readonly CatalogInstanceMarkerDiagnosticV1[] {
  const diagnostic = (
    code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" | "KST_TEMPLATE_INSTANCE_MEMBER_INVALID",
    message: string,
    params: Extract<
      CatalogInstanceMarkerDiagnosticV1,
      { code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" | "KST_TEMPLATE_INSTANCE_MEMBER_INVALID" }
    >["repair"]["params"],
  ): CatalogInstanceMarkerDiagnosticV1 => ({
    code,
    fault: "user",
    message,
    repair: { id: "fix-instance-marker", params },
  });
  const roots = new Set<string>();
  for (const row of rows)
    if (row.member === null) {
      if (roots.has(row.id))
        return [
          diagnostic(
            "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID",
            `Two instance roots use ${row.id}`,
            {
              id: row.id,
              path: row.path,
              reason: "duplicate-root",
            },
          ),
        ];
      roots.add(row.id);
    }
  const addresses = new Set([...roots].map((id) => `${id}/root:0`));
  for (const row of rows)
    if (row.member !== null) {
      const address = `${row.id}/${row.member}`;
      if (!roots.has(row.id) || addresses.has(address))
        return [
          diagnostic("KST_TEMPLATE_INSTANCE_MEMBER_INVALID", `Invalid instance member ${address}`, {
            id: row.id,
            path: row.path,
            reason: roots.has(row.id) ? "duplicate-member" : "stray-member",
          }),
        ];
      addresses.add(address);
    }
  return [];
}

/**
 * Assembly membership. The record's `parts` map is the one authority: a
 * part root's backlink must name the instance the record lists as `present` for that part.
 *
 * - Two records with one assembly id (a copied module) refuse KST_DUPLICATE_ASSEMBLY_ID; its backlinks are then not
 *   judged, since no record is the authority.
 * - A backlink the record does not agree with refuses KST_ASSEMBLY_MEMBERSHIP_CONFLICT by instance: the record lists another
 *   instance for the part, lists the part as off, skipped, detached or borrowed, or has no such part.
 * - A backlink whose assembly has no record is not a save error (the record may have been deleted
 *   by hand), unless several instances claim one part: one refusal then lists them all.
 * - A `present` part no instance carries is not a save error either; it reads `missing`.
 */
export function verifyCatalogAssemblyRowsV1(
  records: readonly CatalogAssemblyRecordRowV1[],
  rows: readonly CatalogInstanceMarkerRowV1[],
): readonly CatalogInstanceMarkerDiagnosticV1[] {
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const held = new Map<string, CatalogAssemblyRecordRowV1[]>();
  for (const record of records) held.set(record.id, [...(held.get(record.id) ?? []), record]);
  const claims = new Map<string, Set<string>>();
  for (const row of rows)
    if (row.member === null && row.assembly !== undefined) {
      const key = JSON.stringify([row.assembly, row.part]);
      claims.set(key, (claims.get(key) ?? new Set()).add(row.id));
    }
  const diagnostics: CatalogInstanceMarkerDiagnosticV1[] = [];
  for (const [id, copies] of [...held].sort(([a], [b]) => order(a, b))) {
    if (copies.length < 2) continue;
    const paths = copies.map((copy) => copy.path).sort();
    diagnostics.push({
      code: "KST_DUPLICATE_ASSEMBLY_ID",
      fault: "user",
      message: `Assembly id ${id} is used by the records in ${paths.join(" and ")}; remove the copy's record: a copy is not a second assembly`,
      repair: { id: "fix-assembly-record", params: { reason: "duplicate-id", id, paths } },
    });
  }
  for (const [key, set] of [...claims].sort(([a], [b]) => order(a, b))) {
    const [assembly, part] = JSON.parse(key) as [string, string];
    const ids = [...set].sort();
    const copies = held.get(assembly) ?? [];
    if (copies.length > 1) continue;
    if (copies.length === 0) {
      // The same id twice is a duplicate root (KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID), not a second claim.
      if (ids.length > 1)
        diagnostics.push({
          code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
          fault: "user",
          message: `Instances ${ids.join(", ")} all claim part ${part} of assembly ${assembly}, which has no record to name the owner; choose which to detach`,
          repair: {
            id: "detach-catalog-instance",
            params: { id: ids.at(-1)!, assembly, part, ids },
          },
        });
      continue;
    }
    const owner = copies[0]!.parts[part];
    for (const id of ids)
      if (id !== owner)
        diagnostics.push({
          code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
          fault: "user",
          message:
            owner === undefined
              ? `${id} claims part ${part} of assembly ${assembly}, whose record lists no present instance for that part`
              : `${id} claims part ${part} of assembly ${assembly}, which ${owner} owns`,
          repair: { id: "detach-catalog-instance", params: { id, assembly, part } },
        });
  }
  return diagnostics;
}

export function verifyCatalogInstanceMarkersV1(
  files: readonly NormFile[],
): readonly CatalogInstanceMarkerDiagnosticV1[] {
  const rows = catalogInstanceMarkerRowsV1(files);
  const instances = verifyCatalogInstanceMarkerRowsV1(rows);
  return instances.length > 0
    ? instances
    : verifyCatalogAssemblyRowsV1(catalogAssemblyRecordRowsV1(files), rows);
}
