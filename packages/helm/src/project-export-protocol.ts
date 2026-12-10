/**
 * `POST /__karst/project/export` (`docs/specs/helm.md#browser-routes`): Helm's local Export.
 * The service exports the current accepted project (`karst eject --native`, base-only), keeps the
 * project's own `karst` specifier in `package.json`, zips the tree with karstbox's
 * `zipExport` and answers with the zip. Both the service and the Helm channel parse with
 * this module.
 *
 * Commands:
 *
 * - `{ kind: "probe" }`: whether each export mode can run, without running one. 200 with a
 *   `ProjectExportAvailabilityV1`: the project's default mode and, per mode, available or the
 *   refusal an export in that mode would answer with (KST_INSTALLED_PACKAGE_MISSING for both in a
 *   source checkout, D17), so Helm disables a mode and shows the reason.
 * - `{ kind: "export", database? }`: the export in mode `database` (`sqlite` or `postgres`; absent,
 *   the project's default). 200 `application/zip` with `content-disposition: attachment;
 *   filename="<name>-export.zip"`. An export can take a while; the route sets no request timeout.
 *   The export is base-only: when the project holds program attachments it leaves out, the
 *   `x-karst-excluded-attachments` header names them (a JSON array of
 *   `ProjectExportExcludedAttachmentV1`); the header is absent when none are left out.
 *
 * A refusal is a `ProjectExportRefusalV1` with 400 (shape), 413 (bound), 409 (a coded export
 * refusal, such as KST_INSTALLED_PACKAGE_MISSING or KST_EJECT_INTEGRITY_FAILED) or 500 (a system fault, KST_PROJECT_HOST_OPERATION_FAILED). The path answers 404
 * where the service has no exporter, and on karstbox, which exports through its page.
 */
export const PROJECT_EXPORT_PATH = "/__karst/project/export";
export const PROJECT_EXPORT_COMMAND_MAX_BYTES = 1024;
export const PROJECT_EXPORT_EXCLUDED_ATTACHMENTS_HEADER = "x-karst-excluded-attachments";

/** An export mode: the exported app's database. */
export type ProjectExportDatabaseV1 = "sqlite" | "postgres";
export const PROJECT_EXPORT_DATABASES: readonly ProjectExportDatabaseV1[] = Object.freeze([
  "sqlite",
  "postgres",
]);

export type ProjectExportCommandV1 =
  | { readonly kind: "probe" }
  | { readonly kind: "export"; readonly database?: ProjectExportDatabaseV1 };

/** An export refusal: the exporter's own diagnostics carry no `fault`. */
export interface ProjectExportWireDiagnosticV1 {
  readonly code: string;
  readonly message: string;
  readonly fault?: "user" | "system";
  readonly repair?: Readonly<Record<string, unknown>>;
}

/** Whether one export mode can run; unavailable carries the refusal its export would answer with. */
export type ProjectExportModeAvailabilityV1 =
  | { readonly available: true }
  | { readonly available: false; readonly diagnostic: ProjectExportWireDiagnosticV1 };

/** The probe reply: the mode an export without `database` runs, and each mode's availability. */
export interface ProjectExportAvailabilityV1 {
  readonly revision: 2;
  readonly default: ProjectExportDatabaseV1;
  readonly modes: Readonly<Record<ProjectExportDatabaseV1, ProjectExportModeAvailabilityV1>>;
}

/** One program attachment a base-only export leaves out (as `karst eject` warns). */
export interface ProjectExportExcludedAttachmentV1 {
  readonly programId: string;
  readonly revisionId: string;
  readonly status: "active" | "suspended";
}

export interface ProjectExportRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly [
    ProjectExportWireDiagnosticV1,
    ...ProjectExportWireDiagnosticV1[],
  ];
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid project export ${what}`);
  return value as Record<string, unknown>;
}
function exact(
  v: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(v);
  return (
    required.every((key) => Object.hasOwn(v, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}
function string(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function diagnostic(value: unknown): ProjectExportWireDiagnosticV1 {
  const d = record(value, "diagnostic");
  if (
    !exact(d, ["code", "message"], ["fault", "repair"]) ||
    !string(d.code, 48) ||
    !/^KST_[A-Z0-9_]+$/u.test(d.code) ||
    !string(d.message, 8192) ||
    (d.fault !== undefined && d.fault !== "user" && d.fault !== "system") ||
    (d.repair !== undefined &&
      (d.repair === null || typeof d.repair !== "object" || Array.isArray(d.repair)))
  ) {
    throw new TypeError("Invalid project export diagnostic");
  }
  return d as unknown as ProjectExportWireDiagnosticV1;
}

function isDatabase(value: unknown): value is ProjectExportDatabaseV1 {
  return value === "sqlite" || value === "postgres";
}

/**
 * Owns a request body: exactly `{ kind: "probe" }`, or `{ kind: "export" }` with an optional
 * `database` of `sqlite` or `postgres`.
 */
export function parseProjectExportCommandV1(value: unknown): ProjectExportCommandV1 {
  const v = record(value, "command");
  if (v.kind === "probe" && exact(v, ["kind"])) return Object.freeze({ kind: "probe" });
  if (v.kind === "export" && exact(v, ["kind"], ["database"])) {
    if (v.database === undefined) return Object.freeze({ kind: "export" });
    if (isDatabase(v.database)) return Object.freeze({ kind: "export", database: v.database });
  }
  throw new TypeError("Invalid project export command");
}

function modeAvailability(value: unknown): ProjectExportModeAvailabilityV1 {
  const v = record(value, "mode availability");
  if (v.available === true && exact(v, ["available"])) return Object.freeze({ available: true });
  if (v.available === false && exact(v, ["available", "diagnostic"]))
    return Object.freeze({ available: false, diagnostic: diagnostic(v.diagnostic) });
  throw new TypeError("Invalid project export mode availability");
}

/** Owns a probe reply: revision 2, a default mode and exactly the two modes. */
export function parseProjectExportAvailabilityV1(value: unknown): ProjectExportAvailabilityV1 {
  const v = record(value, "availability");
  if (v.revision !== 2 || !exact(v, ["revision", "default", "modes"]) || !isDatabase(v.default))
    throw new TypeError("Invalid project export availability");
  const modes = record(v.modes, "availability modes");
  if (!exact(modes, PROJECT_EXPORT_DATABASES))
    throw new TypeError("Invalid project export availability");
  return Object.freeze({
    revision: 2,
    default: v.default,
    modes: Object.freeze({
      sqlite: modeAvailability(modes.sqlite),
      postgres: modeAvailability(modes.postgres),
    }),
  });
}

/** Owns a refusal body (any non-200 reply). */
export function parseProjectExportRefusalV1(value: unknown): ProjectExportRefusalV1 {
  const v = record(value, "refusal");
  if (
    !exact(v, ["revision", "outcome", "diagnostics"]) ||
    v.revision !== 1 ||
    v.outcome !== "refused" ||
    !Array.isArray(v.diagnostics) ||
    v.diagnostics.length === 0
  ) {
    throw new TypeError("Invalid project export refusal");
  }
  const diagnostics = v.diagnostics.map(diagnostic);
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: diagnostics as [ProjectExportWireDiagnosticV1, ...ProjectExportWireDiagnosticV1[]],
  });
}

/**
 * Owns the `x-karst-excluded-attachments` header of an export reply: the attachments the export
 * left out, none when the header is absent.
 */
export function parseProjectExportExcludedAttachmentsV1(
  header: string | null,
): readonly ProjectExportExcludedAttachmentV1[] {
  if (header === null) return Object.freeze([]);
  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    throw new TypeError("Invalid project export excluded attachments");
  }
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("Invalid project export excluded attachments");
  return Object.freeze(
    value.map((entry) => {
      const row = record(entry, "excluded attachment");
      if (
        !exact(row, ["programId", "revisionId", "status"]) ||
        !string(row.programId, 256) ||
        !string(row.revisionId, 256) ||
        (row.status !== "active" && row.status !== "suspended")
      ) {
        throw new TypeError("Invalid project export excluded attachment");
      }
      return Object.freeze({
        programId: row.programId,
        revisionId: row.revisionId,
        status: row.status,
      });
    }),
  );
}
