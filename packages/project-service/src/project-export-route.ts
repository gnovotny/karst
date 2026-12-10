// Helm's local Export: `POST /__karst/project/export` runs
// the exporter behind the control method `export` in-process, checks the tree it produced and
// answers with karstbox's deterministic zip of it.
import { basename } from "node:path";
import { zipSync } from "fflate";
import {
  PROJECT_EXPORT_COMMAND_MAX_BYTES,
  PROJECT_EXPORT_EXCLUDED_ATTACHMENTS_HEADER,
  parseProjectExportCommandV1,
  type ProjectExportAvailabilityV1 as ProjectExportAvailabilityWireV1,
  type ProjectExportCommandV1,
  type ProjectExportRefusalV1,
  type ProjectExportWireDiagnosticV1,
} from "@karst/helm/project-export-protocol";
import { isPortableLogicalPath } from "@karst/nf-transform/style-dependency";
import type { ProjectExportDatabaseV1, ProjectExportRequestV1 } from "./control-protocol.js";
import { projectHostFailed } from "./diagnostics.js";
import { exportArchiveName, isExportName, zipExport, type ZipSync } from "./export-zip.js";
import { HistoryRequestError } from "./project-history-diagnostics.js";
import type {
  AcceptedHistoryEjectReader,
  ProjectExportAvailabilityV1,
  ProjectExportDatabasesV1,
  ProjectExportOutcomeV1,
  ProjectExportPortV1,
} from "./source-export.js";

export { PROJECT_EXPORT_PATH } from "@karst/helm/project-export-protocol";

/** The route's view of the project's export. */
export interface ProjectExportRouteV1 {
  /** The project root, named by a fault. */
  readonly root: string;
  /** The export's package and archive name. */
  readonly name: string;
  /** The default mode and each mode's availability. */
  availability(): Promise<ProjectExportModesV1>;
  /**
   * The current accepted project, base-only, on the embedded runtime archive, in mode `database`
   * (absent: the project's default).
   */
  export(
    database?: ProjectExportDatabaseV1,
    selector?: ProjectExportRequestV1["selector"],
  ): Promise<ProjectExportOutcomeV1>;
}

/** The probe's answer before the wire: the default mode and each mode's availability. */
export interface ProjectExportModesV1 {
  readonly default: ProjectExportDatabaseV1;
  readonly modes: Readonly<Record<ProjectExportDatabaseV1, ProjectExportAvailabilityV1>>;
}

/** The modes of a port without its own probe. */
const POSTGRES_DEFAULT: ProjectExportDatabasesV1 = Object.freeze({
  default: "postgres",
  refused: Object.freeze({}),
});

/**
 * The export name of a project root: its directory name, with every character an export name
 * cannot carry replaced by `-` and leading separators dropped; `project` when nothing is left.
 */
export function projectExportName(root: string): string {
  const name = basename(root)
    .replace(/[^A-Za-z0-9._-]/gu, "-")
    .replace(/^[._-]+/u, "")
    .slice(0, 64);
  return isExportName(name) ? name : "project";
}

/**
 * The route over the runtime's in-process `exportFrom` and the injected export port. `history`
 * is the accepted project the port's mode probe reads; it throws without one.
 *
 * A mode is unavailable with the release policy's refusal when every export is (both modes then
 * carry it), else with the port's refusal for that mode.
 */
export function createLocalProjectExport(
  input: Readonly<{
    root: string;
    port: ProjectExportPortV1;
    history(): AcceptedHistoryEjectReader;
    exportFrom(request: ProjectExportRequestV1): Promise<ProjectExportOutcomeV1>;
  }>,
): ProjectExportRouteV1 {
  const name = projectExportName(input.root);
  const { port } = input;
  return Object.freeze({
    root: input.root,
    name,
    availability: async () => {
      const whole = await port.availability();
      const databases =
        port.databases === undefined
          ? POSTGRES_DEFAULT
          : await port.databases({ history: input.history(), projectRoot: input.root });
      const mode = (database: ProjectExportDatabaseV1): ProjectExportAvailabilityV1 => {
        if (!whole.available) return whole;
        const diagnostic = databases.refused[database];
        return diagnostic === undefined
          ? Object.freeze({ available: true })
          : Object.freeze({ available: false, diagnostic });
      };
      return Object.freeze({
        default: databases.default,
        modes: Object.freeze({ sqlite: mode("sqlite"), postgres: mode("postgres") }),
      });
    },
    export: (database?: ProjectExportDatabaseV1, selector?: ProjectExportRequestV1["selector"]) =>
      input.exportFrom(
        Object.freeze({
          name,
          ...(database === undefined ? {} : { database }),
          ...(selector === undefined ? {} : { selector }),
        }),
      ),
  });
}

/**
 * The exported tree as the zip's input. The control client verifies a streamed archive's counts
 * and digest; in-process there is no stream, so this checks what a stream could not: an
 * `exported` outcome with a non-empty tree of distinct canonical paths that has a `package.json`.
 * Anything else is the exporter's fault (KST_PROJECT_HOST_OPERATION_FAILED), never a smaller tree.
 */
export async function exportedTree(
  root: string,
  outcome: Extract<ProjectExportOutcomeV1, { outcome: "exported" }>,
): Promise<Map<string, Uint8Array>> {
  const fault = (detail: string) =>
    projectHostFailed(root, "session-state-failed", `export produced ${detail}`);
  const files = new Map<string, Uint8Array>();
  for await (const file of outcome.files) {
    if (!isPortableLogicalPath(file.path))
      throw fault(`a non-canonical path ${JSON.stringify(file.path)}`);
    if (files.has(file.path)) throw fault(`${file.path} twice`);
    if (!(file.bytes instanceof Uint8Array)) throw fault(`${file.path} without bytes`);
    files.set(file.path, file.bytes);
  }
  if (files.size === 0) throw fault("an empty tree");
  if (!files.has("package.json")) throw fault("a tree without package.json");
  return files;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function refusal(
  diagnostics: readonly [ProjectExportWireDiagnosticV1, ...ProjectExportWireDiagnosticV1[]],
  status: number,
): Response {
  const body: ProjectExportRefusalV1 = { revision: 1, outcome: "refused", diagnostics };
  return json(body, status);
}

function shape(reason: "request-shape" | "bound", message: string, status: number): Response {
  const error = new HistoryRequestError(reason, message);
  return refusal(
    [{ code: error.code, fault: error.fault, message: error.message, repair: error.repair }],
    status,
  );
}

/**
 * `POST /__karst/project/export`, its body forwarded as bytes (null unless a POST JSON request) past
 * the Origin and client-id guards.
 * `zip` is fflate's `zipSync` (the Node entry of the pinned package); tests pass the same.
 */
export async function handleProjectExport(
  body: Uint8Array | null,
  route: ProjectExportRouteV1,
  zip: ZipSync = zipSync,
): Promise<Response> {
  if (body === null) {
    return shape("request-shape", "Project export requires POST JSON.", 415);
  }
  let command: ProjectExportCommandV1;
  try {
    if (body.byteLength > PROJECT_EXPORT_COMMAND_MAX_BYTES)
      return shape("bound", "Project export command is too large.", 413);
    command = parseProjectExportCommandV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown,
    );
  } catch {
    return shape("request-shape", "Project export command has an invalid shape.", 400);
  }
  try {
    if (command.kind === "probe") {
      const availability = await route.availability();
      const mode = (database: ProjectExportDatabaseV1) => {
        const value = availability.modes[database];
        return value.available
          ? { available: true as const }
          : { available: false as const, diagnostic: value.diagnostic };
      };
      const body: ProjectExportAvailabilityWireV1 = {
        revision: 2,
        default: availability.default,
        modes: { sqlite: mode("sqlite"), postgres: mode("postgres") },
      };
      return json(body);
    }
    const outcome = await route.export(command.database);
    if (outcome.outcome === "refused") return refusal(outcome.diagnostics, 409);
    const archive = zipExport(await exportedTree(route.root, outcome), zip);
    return new Response(archive, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${exportArchiveName(route.name)}"`,
        "cache-control": "no-store",
        // Base-only: name the attachments left out, as `karst eject` warns about them.
        ...(outcome.excludedAttachments === undefined || outcome.excludedAttachments.length === 0
          ? {}
          : {
              [PROJECT_EXPORT_EXCLUDED_ATTACHMENTS_HEADER]: JSON.stringify(
                outcome.excludedAttachments.map(({ programId, revisionId, status }) => ({
                  programId,
                  revisionId,
                  status,
                })),
              ),
            }),
      },
    });
  } catch (error) {
    const coded = error as {
      code?: unknown;
      fault?: unknown;
      message?: unknown;
      repair?: unknown;
    } | null;
    if (
      typeof coded?.code === "string" &&
      /^KST_[A-Z0-9_]+$/u.test(coded.code) &&
      typeof coded.message === "string" &&
      (coded.fault === "user" || coded.fault === "system")
    ) {
      return refusal(
        [
          {
            code: coded.code,
            fault: coded.fault,
            message: coded.message,
            ...(coded.repair === null || typeof coded.repair !== "object"
              ? {}
              : { repair: coded.repair as Record<string, unknown> }),
          },
        ],
        coded.fault === "system" ? 500 : 409,
      );
    }
    const fault = projectHostFailed(
      route.root,
      "session-state-failed",
      `export failed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
    return refusal(
      [{ code: fault.code, fault: fault.fault, message: fault.message, repair: fault.repair }],
      500,
    );
  }
}
