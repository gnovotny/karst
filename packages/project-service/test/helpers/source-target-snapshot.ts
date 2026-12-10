/**
 * Source target snapshots of fixture text, as the adapters serve them: the modules normalized as the
 * gate prepares a revision, and the roster and comments derived from that NF.
 */
import { authoredSiteRoster, type NativeFileRoutePagesV1 } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type {
  SourceTargetBasisV1,
  SourceTargetV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import { isCanonicalProjectModulePath, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { authenticatedSourceCommentsOf } from "@karst/nf-transform";
import type { SourceTargetSnapshotV1 } from "../../src/source-target-authoring.js";

type NormalizeOptions = Parameters<typeof normalizeProjectSourcesForDerive>[1];

export interface FixtureSnapshotOptionsV1 {
  /** Default: the project. */
  readonly target?: SourceTargetV1;
  /** Default: a project basis at a head of its own. */
  readonly basis?: SourceTargetBasisV1;
  /** Default: an empty catalog. */
  readonly catalogRecords?: NormalizeOptions["catalogRecords"];
  /** The project's `routing`: normalization and the preview execution read it. */
  readonly routing?: NonNullable<NormalizeOptions["routing"]>;
  /** The accepted image's file-page structure (`fileRoutePagesOf`). */
  readonly filePages?: NativeFileRoutePagesV1;
  /** Default: `src/app.tsx` on a project, null on a program. */
  readonly entryModule?: string | null;
}

let heads = 0;
const head = (seq: number) =>
  ({
    sessionId: "fixture",
    walEpoch: "epoch",
    seq,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  }) as const;
/** A project basis at a head no other call returns. */
export function fixtureProjectBasisV1(seq = ++heads): SourceTargetBasisV1 {
  const id = seq.toString(16).padStart(32, "0");
  return {
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: { acceptedRevisionId: `apr2_b3:${id}`, acceptedRecordId: `aprr3_b3:${id}` },
      head: head(seq),
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  };
}

/** The snapshot of `sources` (files, or contents by path); a fixture that does not normalize throws. */
export async function fixtureSnapshotV1(
  sources: readonly TargetSourceFileV1[] | Readonly<Record<string, string>>,
  options: FixtureSnapshotOptionsV1 = {},
): Promise<SourceTargetSnapshotV1> {
  const files = Array.isArray(sources)
    ? (sources as readonly TargetSourceFileV1[])
    : Object.entries(sources).map(([path, source]) => ({ path, source }));
  const context = files.filter((file) => isCanonicalProjectModulePath(file.path));
  const target = options.target ?? { kind: "project" as const };
  const basis = options.basis ?? fixtureProjectBasisV1();
  const norm = await normalizeProjectSourcesForDerive(context, {
    catalogRecords: options.catalogRecords ?? NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
    ...(options.routing === undefined ? {} : { routing: options.routing }),
  });
  const roster = authoredSiteRoster({
    revision: 1,
    head: basis.kind === "project" ? basis.snapshot.head : head(0),
    rows: deriveAuthenticatedAuthoredSiteRows(norm),
  });
  const comments = norm.files.map((file) => {
    const table = authenticatedSourceCommentsOf(file);
    if (table === null) throw new TypeError(`${file.path} has no authenticated comments`);
    return table;
  });
  return {
    target,
    basis,
    files,
    context,
    roster,
    comments,
    norm,
    entryModule:
      options.entryModule === undefined
        ? target.kind === "project"
          ? "src/app.tsx"
          : null
        : options.entryModule,
    ...(options.filePages === undefined ? {} : { filePages: options.filePages }),
    ...(options.routing === undefined
      ? {}
      : {
          previewExecution: {
            admissionConfiguration: { routing: options.routing } as never,
            programProfile: null,
          },
        }),
  };
}
