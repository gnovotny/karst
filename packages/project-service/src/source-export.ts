import {
  AcceptedProjectHistoryRecoveryError,
  type AcceptedProjectHistoryReadOnly,
} from "@karst/authoring/accepted-project-history";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import type {
  ProjectExportDatabaseV1,
  ProjectExportDiagnosticV1,
  ProjectExportExcludedAttachmentV1,
  ProjectExportRequestV1,
  ProjectExportResultV1,
} from "./control-protocol.js";

/**
 * The part of accepted history an eject reads: the current selector, verified material and the
 * records its source names.
 */
export type AcceptedHistoryEjectReader = Pick<
  AcceptedProjectHistoryReadOnly,
  "currentSelector" | "loadAcceptedRevisionMaterial" | "readCatalogRecords"
>;

/** One file of an exported tree, by its path relative to the tree's root. */
export interface ProjectExportFileV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
}

type ProjectExportedV1<Files> = Extract<ProjectExportResultV1, { readonly outcome: "exported" }> & {
  readonly files: Files;
};
type ProjectExportRefusedV1 = Extract<ProjectExportResultV1, { readonly outcome: "refused" }>;

/** The exporter's answer: a coded refusal, or the exported revision with its files in path order. */
export type ProjectExportTreeV1 =
  | ProjectExportRefusedV1
  | ProjectExportedV1<readonly ProjectExportFileV1[]>;

/**
 * The control method `export` before it reaches the wire, and Helm's local Export's input: a coded
 * refusal, or the exported revision with the tree's files as stream items `{path, bytes}`, one
 * read per file (`highWaterMark: 0`). Data, so it crosses the boundary channel, one file per
 * pull; the control server streams them after the reply frame. A reader that stops early cancels
 * the stream.
 */
export type ProjectExportOutcomeV1 =
  | ProjectExportRefusedV1
  | ProjectExportedV1<ReadableStream<ProjectExportFileV1>>;

/** The exporter's tree as the outcome that streams it. */
export function streamedExportOutcome(tree: ProjectExportTreeV1): ProjectExportOutcomeV1 {
  if (tree.outcome === "refused") return tree;
  let next = 0;
  const files = new ReadableStream<ProjectExportFileV1>(
    {
      pull(controller) {
        const file = tree.files[next++];
        if (file === undefined) controller.close();
        else controller.enqueue(file);
      },
    },
    { highWaterMark: 0 },
  );
  return Object.freeze({ ...tree, files });
}

/**
 * The CLI's `karst eject --native` projection, injected into the service process by `karst start` so the control
 * method and the command share one implementation.
 */
export type ProjectExporterV1 = (
  input: Readonly<{
    readonly history: AcceptedHistoryEjectReader;
    readonly request: ProjectExportRequestV1;
    /**
     * The project root: its `.karst-release/karst.tgz` is what a `file:` accepted `karst` names, and
     * a `karstConfig` request carries its `karst.config.json`.
     */
    readonly projectRoot: string;
    /**
     * The browser runtime's lockfile writer, where no package manager runs; absent natively, where
     * the exporter runs the project's manager.
     */
    readonly lockfile?: ProjectExportLockfileV1;
  }>,
) => Promise<ProjectExportTreeV1>;

/**
 * The export's `package-lock.json`: `manifest` (the export's `package.json`) resolved over the
 * accepted `lockfile`, its `file:` archives read from `archives` by tree path. Throws a coded
 * `DependencyRefusal` (`@karst/dependencies`), such as an unreachable registry.
 */
export type ProjectExportLockfileV1 = (
  input: Readonly<{
    manifest: Uint8Array;
    lockfile: Uint8Array | null;
    archives: ReadonlyMap<string, Uint8Array>;
  }>,
) => Promise<Uint8Array>;

/**
 * Whether an export can run at all: the release policy every export reads first. Unavailable
 * carries the refusal the exporter would answer with (KST_INSTALLED_PACKAGE_MISSING in a source checkout),
 * so Helm disables Export before a click.
 */
export type ProjectExportAvailabilityV1 =
  | Readonly<{ readonly available: true }>
  | Readonly<{ readonly available: false; readonly diagnostic: ProjectExportDiagnosticV1 }>;

/**
 * The export modes of the current accepted project: the mode an export without `database` runs,
 * and the refusal an export in each refused mode would answer with (a mode without one is available).
 */
export interface ProjectExportDatabasesV1 {
  readonly default: ProjectExportDatabaseV1;
  readonly refused: Readonly<Partial<Record<ProjectExportDatabaseV1, ProjectExportDiagnosticV1>>>;
}

/** The export implementation `karst start` injects: the exporter and its availability probes. */
export interface ProjectExportPortV1 {
  readonly export: ProjectExporterV1;
  availability(): Promise<ProjectExportAvailabilityV1>;
  /**
   * The export modes of the accepted project `history` reads. Without it the default is
   * `postgres` and both modes are available.
   */
  databases?(
    input: Readonly<{ history: AcceptedHistoryEjectReader; projectRoot: string }>,
  ): Promise<ProjectExportDatabasesV1>;
}

/**
 * The service process's live history seen as the command's read-only reader. The current selector
 * is the accepted head, which is stored before it is current.
 */
export function acceptedHistoryEjectReader(
  history: NativeAcceptedProjectHistory,
): AcceptedHistoryEjectReader {
  const accepted = history.accepted();
  const current =
    accepted === null
      ? null
      : Object.freeze({
          head: accepted.head,
          acceptedRevisionId: accepted.acceptedRevisionId,
          acceptedRecordId: accepted.acceptedRecordId,
        });
  return Object.freeze({
    currentSelector: () => current,
    loadAcceptedRevisionMaterial: async (selector) => {
      const loaded = await history.loadAcceptedRevision(selector);
      if (loaded.kind === "held") throw new AcceptedProjectHistoryRecoveryError(loaded.diagnostics);
      return Object.freeze({ accepted: loaded.value, material: loaded.material });
    },
    readCatalogRecords: (digests) => history.readCatalogRecords(digests),
  });
}

/** KST_COMPOSED_EXPORT_UNSUPPORTED: a composed export was requested; the first delivery exports only the base checkpoint. */
export const COMPOSED_EXPORT_REFUSED = "KST_COMPOSED_EXPORT_UNSUPPORTED" as const;

/**
 * The refusal for `composition: "attachments"`. The repair is the base-only checkpoint export.
 */
export function composedExportRefusal(): Extract<
  ProjectExportResultV1,
  { readonly outcome: "refused" }
> {
  const diagnostic: ProjectExportDiagnosticV1 = Object.freeze({
    code: COMPOSED_EXPORT_REFUSED,
    message:
      `${COMPOSED_EXPORT_REFUSED} composed export is not available; export the base-only checkpoint ` +
      "(program attachments are excluded)",
    repair: Object.freeze({
      id: "export-base-only",
      params: Object.freeze({ composition: "base" }),
    }),
  });
  return Object.freeze({
    outcome: "refused",
    diagnostics: Object.freeze([diagnostic]) as unknown as readonly [ProjectExportDiagnosticV1],
  });
}

/** The attachments a base-only export leaves out; empty with none (the result then carries no label). */
export function excludedAttachmentsV1(
  entries: readonly Readonly<{
    programId: string;
    revisionId: string;
    status: "active" | "suspended";
  }>[],
): readonly ProjectExportExcludedAttachmentV1[] {
  return Object.freeze(
    entries.map(({ programId, revisionId, status }) =>
      Object.freeze({ programId, revisionId, status }),
    ),
  );
}
