import {
  createProjectServiceRowsBinding,
  createProjectServiceShapeDatabaseCleanupBinding,
  labelProjectRows,
  previewProjectRow,
  previewProjectRowUpdate,
  ProjectRowsChanged,
  projectRowsRefusal,
  readProjectServiceRowsById,
  removeProjectServiceRows,
  selectProjectServiceRows,
  stampedProjectRowUpdate,
  updateProjectServiceRows,
  type DatabasePort,
  type ProjectRowsDiagnostic,
  type ProjectServiceRowsBinding,
} from "@karst/app-host/project-database";
import {
  dataChangeNoMatchNoticeV1,
  dataUnknownCollectionMessageV1,
  relationNameAsStoredKeyNoticeV1,
  type DataRelationKeyV1,
} from "@karst/authoring-surface/data-tools-contract";
import {
  isDatabaseCleanupRowPlanV1,
  rowUpdateAfter,
  type DatabaseCleanupPlanV1,
  type DatabaseCleanupRowPlanV1,
  type DatabaseCleanupRowRemovePlanV1,
  type DatabaseCleanupRowUpdatePlanV1,
} from "@karst/authoring-surface/final-authoring-surface";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { EntityStatement } from "@karst/nf-core";
import type {
  ProjectDatabaseCleanupLifecycleEvidenceV1,
  ProjectLifecycleActiveV1,
  ProjectLifecycleFailure,
} from "./project-lifecycle.js";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import type { ProjectActivityEmit } from "./activity.js";
import { canonicalDigest, canonicalJson } from "./atomic-store.js";
import { updateByStoredKey } from "./data-relation-keys.js";
import type { LocalProcessResourceManifestV2 } from "./local-process-lifecycle.js";
import { ownLocalProcessManifest } from "./local-process-manifest.js";
import {
  acceptedServerArtifactFromPublication,
  publishedEntitiesFromPublication,
} from "./production-host-activation.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  createFsProjectDatabaseCleanupHoldStore,
  createProjectDatabaseCleanup,
  ProjectDatabaseCleanupRefusal,
  ROW_HOLD_MAX_ROWS,
  type ProjectRowsPlan,
  type ProjectDatabaseCleanup,
  type ProjectDatabaseCleanupDatabase,
  type ProjectDatabaseCleanupRefreshResult,
  type ProjectRowsHoldRequest,
} from "./project-database-cleanup.js";

/** The reason of a refusal the database raised before deleting anything, or undefined. */
function databaseCleanupRefusalReason(error: unknown): "stale" | "not-eligible" | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, fault, repair } = error as {
    code?: unknown;
    fault?: unknown;
    repair?: { params?: { reason?: unknown } };
  };
  if (code !== "KST_DATA_CHANGE_REFUSED" || fault !== "user") return undefined;
  const reason = repair?.params?.reason;
  return reason === "stale" || reason === "not-eligible" ? reason : undefined;
}

/** A refusal a row operation raised, quoted with the path it names, as KST_DATA_CHANGE_REFUSED's message. */
function quotedRefusal(diagnostic: ProjectRowsDiagnostic): string {
  const text = diagnostic.message.startsWith(diagnostic.code)
    ? diagnostic.message
    : `${diagnostic.code}: ${diagnostic.message}`;
  const path = diagnostic.repair?.params?.path;
  return typeof path === "string" ? `${text} (at ${path})` : text;
}

/**
 * The row plans' half of the cleanup database, over one port lease and the saved revision's rows
 * binding. `revalidate` throws a `stale` refusal when the saved files changed; the write calls it
 * inside its transaction, after locking the rows.
 */
function projectRowsHoldDatabase(
  port: DatabasePort,
  rows: () => ProjectServiceRowsBinding,
  revalidate: () => void,
): Pick<ProjectDatabaseCleanupDatabase, "planRows"> & {
  inspect(plan: DatabaseCleanupRowPlanV1): Promise<DatabaseCleanupRowPlanV1 | null>;
  completed(plan: DatabaseCleanupRowPlanV1): Promise<boolean>;
  cleanup(plan: DatabaseCleanupRowPlanV1): Promise<"completed">;
} {
  const saved = (collection: string) =>
    Object.hasOwn(rows().image.projection.collectionFacts.collections, collection);
  /** The pinned rows still stored, or undefined when the collection or its shape is gone. */
  const pinned = async (plan: DatabaseCleanupRowPlanV1) => {
    if (!saved(plan.collection)) return undefined;
    try {
      return await readProjectServiceRowsById(
        port,
        rows(),
        plan.collection,
        plan.rows.map((row) => row.id),
      );
    } catch (error) {
      if (projectRowsRefusal(error) !== undefined) return undefined;
      throw error;
    }
  };
  /** The first field of an update's `data` whose declared kind is `blob`: no tool writes a file. */
  const blobField = (binding: ProjectServiceRowsBinding, collection: string, data: object) => {
    const fields = binding.schema.collections[collection]!.fields;
    return Object.keys(data).find(
      (field) => Object.hasOwn(fields, field) && fields[field]!.kind === "blob",
    );
  };
  return Object.freeze({
    async planRows(sent: ProjectRowsHoldRequest): Promise<ProjectRowsPlan> {
      const binding = rows();
      const { collection } = sent.options;
      if (!saved(collection))
        throw new ProjectDatabaseCleanupRefusal(
          "refused",
          dataUnknownCollectionMessageV1(
            collection,
            Object.keys(binding.image.projection.collectionFacts.collections),
          ),
        );
      // A data_remove takes no reading of its own: what it deletes is exactly what `where` says.
      const taken =
        sent.scope === "row-update"
          ? updateByStoredKey(binding, collection, sent.options)
          : { options: sent.options, keys: [] };
      if (taken.keys.length === 0) return pin(sent, []);
      const notices = [
        relationNameAsStoredKeyNoticeV1(
          "data_update",
          collection,
          taken.keys as [DataRelationKeyV1, ...DataRelationKeyV1[]],
        ),
      ];
      try {
        return await pin({ ...sent, options: taken.options } as ProjectRowsHoldRequest, notices);
      } catch (error) {
        // A refusal of the request as read still names the reading: it may quote the stored key.
        if (error instanceof ProjectDatabaseCleanupRefusal)
          throw new ProjectDatabaseCleanupRefusal(error.outcome, error.message, notices);
        throw error;
      }
      /** Pin the rows `request` selects. */
      async function pin(
        request: ProjectRowsHoldRequest,
        notices: readonly GateDiagnostic[],
      ): Promise<ProjectRowsPlan> {
        const planned = (plan: DatabaseCleanupRowPlanV1): ProjectRowsPlan =>
          Object.freeze({ plan: Object.freeze(plan), notices });
        if (request.scope === "row-update") {
          if (Object.keys(request.options.data).length === 0)
            throw new ProjectDatabaseCleanupRefusal(
              "refused",
              `\`data\` names no field of ${collection}: nothing is held.`,
            );
          const blob = blobField(binding, collection, request.options.data);
          if (blob !== undefined)
            throw new ProjectDatabaseCleanupRefusal(
              "refused",
              `${blob} is a blob field of ${collection}: no tool writes a file, so it changes only through the application. Leave it out of data; nothing is held.`,
            );
        }
        let selected;
        try {
          selected = await selectProjectServiceRows(
            port,
            binding,
            request.scope === "row-update" ? "updateMany" : "removeMany",
            request.options,
            ROW_HOLD_MAX_ROWS,
          );
        } catch (error) {
          const refusal = projectRowsRefusal(error);
          if (refusal !== undefined)
            throw new ProjectDatabaseCleanupRefusal("refused", quotedRefusal(refusal));
          throw error;
        }
        // Nothing to change or delete: no hold, and the result says so, quoting `where` as read, the form
        // data_find takes.
        if (selected.count === 0)
          return Object.freeze({
            plan: null,
            notices: Object.freeze([
              ...notices,
              dataChangeNoMatchNoticeV1(
                request.scope === "row-update" ? "data_update" : "data_remove",
                collection,
                request.options.where,
              ),
            ]),
          });
        if (selected.count > ROW_HOLD_MAX_ROWS)
          throw new ProjectDatabaseCleanupRefusal(
            "refused",
            `\`where\` matches ${selected.count} rows in ${collection}; the limit is ${ROW_HOLD_MAX_ROWS}: narrow \`where\`.`,
          );
        if (request.scope === "row-remove") {
          const ids = selected.rows.map((row) => row.id as string);
          const shown = [
            ...new Set(
              selected.rows.flatMap((row) => Object.keys(row).filter((key) => key !== "id")),
            ),
          ];
          return planned({
            revision: 1,
            cleanupId: canonicalDigest({ scope: request.scope, collection, ids }),
            entity: selected.entity,
            scope: request.scope,
            columns: Object.freeze([]) as readonly [],
            collection,
            rows: Object.freeze(
              selected.rows.map(
                (row) =>
                  previewProjectRow(
                    binding,
                    collection,
                    row,
                  ) as DatabaseCleanupRowRemovePlanV1["rows"][number],
              ),
            ),
            labels: await labelProjectRows(port, binding, collection, shown, selected.rows),
            rowsDigest: canonicalDigest(selected.rows),
          });
        }
        const after = selected.after as DatabaseCleanupRowUpdatePlanV1["after"];
        const fields = Object.keys(after);
        // A date reaching its stamp rule's value takes the preview's time, so the person confirms the
        // date the write stores and `resultDigest` can name it.
        const now = new Date();
        // A row that already holds every value the write stores would not change: it is not pinned.
        const changing = selected.rows
          .map((row) => ({
            row,
            stamped: stampedProjectRowUpdate(
              binding,
              collection,
              after,
              row,
              now,
            ) as DatabaseCleanupRowUpdatePlanV1["after"],
          }))
          .filter(({ row, stamped }) =>
            Object.entries({ ...after, ...stamped }).some(
              ([field, value]) => canonicalJson(row[field] ?? null) !== canonicalJson(value),
            ),
          );
        if (changing.length === 0)
          throw new ProjectDatabaseCleanupRefusal(
            "refused",
            `Every row \`where\` matches in ${collection} already holds these values; nothing is held.`,
          );
        const ids = changing.map(({ row }) => row.id as string);
        const shown = [
          ...new Set([...fields, ...changing.flatMap(({ stamped }) => Object.keys(stamped))]),
        ];
        return planned({
          revision: 1,
          cleanupId: canonicalDigest({ scope: request.scope, collection, ids, after }),
          entity: selected.entity,
          scope: request.scope,
          columns: Object.freeze([]) as readonly [],
          collection,
          after,
          rows: Object.freeze(
            changing.map(
              ({ row, stamped }) =>
                previewProjectRowUpdate(
                  binding,
                  collection,
                  row,
                  fields,
                  stamped,
                ) as DatabaseCleanupRowUpdatePlanV1["rows"][number],
            ),
          ),
          labels: await labelProjectRows(port, binding, collection, shown, [
            ...changing.map(({ row }) => row),
            after,
          ]),
          rowsDigest: canonicalDigest(changing.map(({ row }) => row)),
          resultDigest: canonicalDigest(
            changing.map(({ row, stamped }) => ({ ...row, ...after, ...stamped })),
          ),
        });
      }
    },
    async inspect(plan) {
      const stored = await pinned(plan);
      return stored !== undefined &&
        stored.length === plan.rows.length &&
        canonicalDigest(stored) === plan.rowsDigest
        ? plan
        : null;
    },
    async completed(plan) {
      const stored = await pinned(plan);
      if (stored === undefined) return false;
      return plan.scope === "row-remove"
        ? stored.length === 0
        : stored.length === plan.rows.length && canonicalDigest(stored) === plan.resultDigest;
    },
    async cleanup(plan) {
      const ids = plan.rows.map((row) => row.id);
      const matches = (stored: readonly Readonly<Record<string, unknown>>[]) => {
        revalidate();
        return canonicalDigest(stored) === plan.rowsDigest;
      };
      const verb = plan.scope === "row-remove" ? "removed" : "changed";
      try {
        if (plan.scope === "row-remove")
          await removeProjectServiceRows(port, rows(), plan.collection, ids, matches);
        else
          await updateProjectServiceRows(
            port,
            rows(),
            plan.collection,
            plan.rows.map((row) => ({ id: row.id, after: rowUpdateAfter(plan, row) })),
            matches,
          );
        return "completed" as const;
      } catch (error) {
        if (error instanceof ProjectDatabaseCleanupRefusal) throw error;
        const refusal = projectRowsRefusal(error);
        if (
          error instanceof ProjectRowsChanged ||
          refusal?.code === "KST_SHAPE_CHANGED_DURING_WRITE"
        )
          throw new ProjectDatabaseCleanupRefusal(
            "stale",
            `The rows changed since the preview; nothing was ${verb}. Request and review a fresh preview.`,
          );
        // A reference that blocks a delete, or a unique or reference rule an update breaks, refuses
        // it in the transaction, which rolls back.
        if (refusal !== undefined)
          throw new ProjectDatabaseCleanupRefusal(
            "not-eligible",
            `Nothing was ${verb}: ${quotedRefusal(refusal)}`,
          );
        throw error;
      }
    },
  });
}

/**
 * The cleanup database over one port lease: retained storage through the shape cleanup binding of
 * `entities`, and row plans through {@link projectRowsHoldDatabase}. `revalidate` throws a `stale`
 * refusal when the saved files changed while a delete waited.
 */
export function projectCleanupDatabase(
  port: DatabasePort,
  entities: readonly EntityStatement[],
  rowsBinding: () => ProjectServiceRowsBinding,
  revalidate: () => void,
): ProjectDatabaseCleanupDatabase {
  const database = createProjectServiceShapeDatabaseCleanupBinding(port, entities);
  const rows = projectRowsHoldDatabase(port, rowsBinding, revalidate);
  return Object.freeze({
    list: database.list,
    inspect: (cleanupId: string, held?: DatabaseCleanupPlanV1) =>
      held !== undefined && isDatabaseCleanupRowPlanV1(held)
        ? rows.inspect(held)
        : database.inspect(cleanupId),
    completed: (expected: DatabaseCleanupPlanV1) =>
      isDatabaseCleanupRowPlanV1(expected)
        ? rows.completed(expected)
        : database.completed(expected),
    planRows: rows.planRows,
    dropRemoved: database.dropRemoved,
    pendingRemoved: database.pendingRemoved,
    cleanup: (expected: DatabaseCleanupPlanV1) =>
      isDatabaseCleanupRowPlanV1(expected)
        ? rows.cleanup(expected)
        : database.cleanup(expected, revalidate).catch((error: unknown) => {
            // The database refuses a cleanup whose retained storage changed since the preview, or
            // an entity another table still references; nothing was dropped, so it settles stale
            // or not eligible, not unknown.
            const reason =
              error instanceof ProjectDatabaseCleanupRefusal
                ? undefined
                : databaseCleanupRefusalReason(error);
            if (reason === "stale") {
              throw new ProjectDatabaseCleanupRefusal(
                "stale",
                "The retained columns changed since the preview; request and review a fresh preview.",
              );
            }
            if (reason === "not-eligible") {
              throw new ProjectDatabaseCleanupRefusal("not-eligible", (error as Error).message);
            }
            throw error;
          }),
  });
}

/** Ordinary status is cache-only; explicit cleanup inspection owns database acquisition. */
export function createRuntimeDatabaseCleanupInspection(
  cleanup: Pick<ProjectDatabaseCleanup, "refresh" | "status">,
) {
  let refreshing: Promise<ProjectDatabaseCleanupRefreshResult | undefined> | undefined;
  const startRefresh = (): Promise<ProjectDatabaseCleanupRefreshResult | undefined> => {
    if (cleanup.status().operation?.outcome === "waiting") return Promise.resolve(undefined);
    if (refreshing !== undefined) return refreshing;
    const started = (async () => {
      try {
        return await cleanup.refresh();
      } catch (error) {
        if (!(error instanceof ProjectDatabaseCleanupRefusal)) throw error;
        return undefined;
      }
    })();
    let shared: Promise<ProjectDatabaseCleanupRefreshResult | undefined>;
    shared = started.finally(() => {
      if (refreshing === shared) refreshing = undefined;
    });
    refreshing = shared;
    return shared;
  };
  const inspect = async () => {
    await startRefresh();
    return cleanup.status();
  };
  return Object.freeze({
    cached: () => cleanup.status(),
    forProjectStatus: (_status: unknown) => Promise.resolve(cleanup.status()),
    inspect,
  });
}

/** Why {@link withActiveApplication} found no accepted application to act on; nothing ran. */
export class ActiveApplicationRefusal extends Error {
  constructor(
    readonly reason: "no-application" | "revision-not-active",
    message: string,
  ) {
    super(message);
    this.name = "ActiveApplicationRefusal";
  }
}

/** What the active-application fence holds: the authoring decision queue and the lifecycle fence. */
export interface ActiveApplicationFenceInput {
  /** The publication the gateway serves, or undefined while it serves none. */
  readonly servedPublication: () => BoundProjectPublication | undefined;
  readonly host:
    | {
        settleDecision<T>(
          operation: (snapshot: ProjectSnapshotV3 | null) => Promise<T>,
        ): Promise<T>;
      }
    | undefined;
  readonly lifecycle: {
    withDatabaseCleanup<T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ): Promise<T | ProjectLifecycleFailure>;
  };
}

/** The accepted revision the active runtime serves, with its exact retained publication. */
export interface ActiveApplication {
  readonly snapshot: ProjectSnapshotV3;
  readonly manifest: LocalProcessResourceManifestV2;
  readonly publication: BoundProjectPublication;
  readonly retiring?: ProjectLifecycleActiveV1;
}

/**
 * Run `operation` on the accepted revision while the runtime serves exactly it: no accepted
 * decision settles and no lifecycle transition runs until it ends. Throws
 * {@link ActiveApplicationRefusal} before `operation` when there is no accepted revision, no proved
 * active runtime, or no exact publication (`no-application`), or when the active runtime serves
 * another revision (`revision-not-active`).
 */
export function withActiveApplication<T>(
  input: ActiveApplicationFenceInput,
  operation: (active: ActiveApplication) => Promise<T>,
): Promise<T> {
  const host = input.host;
  if (host === undefined)
    return Promise.reject(
      new ActiveApplicationRefusal("no-application", "No accepted application is available."),
    );
  return host.settleDecision(async (snapshot) => {
    if (snapshot === null)
      throw new ActiveApplicationRefusal("no-application", "No accepted revision is available.");
    const fenced = await input.lifecycle.withDatabaseCleanup(async ({ active, retiring }) => {
      const manifest = ownLocalProcessManifest(active.manifest);
      if (
        manifest.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId ||
        manifest.acceptedRecordId !== snapshot.accepted.acceptedRecordId
      ) {
        throw new ActiveApplicationRefusal(
          "revision-not-active",
          `Accepted revision is not active; revision ${manifest.acceptedRevisionId} remains active.`,
        );
      }
      const publication = input.servedPublication();
      if (
        publication === undefined ||
        publication.receipt.acceptedRevisionId !== snapshot.accepted.acceptedRevisionId ||
        publication.receipt.versionId !== manifest.acceptedVersionId ||
        publication.receipt.publicationRef !== manifest.publicationRef
      ) {
        throw new ActiveApplicationRefusal(
          "no-application",
          "Active application has no exact retained publication.",
        );
      }
      return {
        value: await operation(
          Object.freeze({
            snapshot,
            manifest,
            publication,
            ...(retiring === undefined ? {} : { retiring }),
          }),
        ),
      };
    });
    if ("ok" in fenced)
      throw new ActiveApplicationRefusal(
        "no-application",
        `The active application runtime is not proved: ${fenced.detail}`,
      );
    return fenced.value;
  });
}

/** Existing queues protect accepted/active selection; ordinary application requests never enter them. */
export function createRuntimeDatabaseCleanup(input: {
  readonly project: ValidatedProjectRoot;
  readonly servedPublication: () => BoundProjectPublication | undefined;
  /** An accepted revision's publication, built from accepted history. */
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
  readonly host:
    | {
        settleDecision<T>(
          operation: (snapshot: ProjectSnapshotV3 | null) => Promise<T>,
        ): Promise<T>;
      }
    | undefined;
  readonly lifecycle: {
    withDatabaseCleanup<T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ): Promise<T | ProjectLifecycleFailure>;
    withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  };
  readonly savedWorkspace: () => unknown;
  /** Project activity; observation only. */
  readonly emit?: ProjectActivityEmit;
  /** `data.database.removedData` of the running configuration. */
  readonly removedData?: "retain" | "delete";
}) {
  return createProjectDatabaseCleanup({
    ...(input.emit === undefined ? {} : { emit: input.emit }),
    ...(input.removedData === undefined ? {} : { removedData: input.removedData }),
    store: createFsProjectDatabaseCleanupHoldStore(input.project.karstDirectory),
    withCurrentDatabase: async (operation) => {
      try {
        return await withActiveApplication(
          input,
          async ({ snapshot, manifest, publication, retiring }) => {
            const resource = manifest.resources.database;
            if (
              resource.kind !== "borrowed-pglite" &&
              resource.kind !== "borrowed-managed-postgres" &&
              resource.kind !== "borrowed-sqlite"
            ) {
              throw new ProjectDatabaseCleanupRefusal(
                "not-eligible",
                "The active application has no project-owned database binding.",
              );
            }
            const entities = publishedEntitiesFromPublication(publication);
            const retiringRevision =
              retiring === undefined
                ? undefined
                : await (async () => {
                    const retiringManifest = ownLocalProcessManifest(retiring.manifest);
                    const retained = await input
                      .publicationAt({
                        head: retiringManifest.acceptedHead,
                        acceptedRevisionId: retiringManifest.acceptedRevisionId,
                        acceptedRecordId: retiringManifest.acceptedRecordId,
                      })
                      .catch(() => undefined);
                    if (
                      retained === undefined ||
                      retained.receipt.versionId !== retiringManifest.acceptedVersionId ||
                      retained.receipt.publicationRef !== retiringManifest.publicationRef
                    ) {
                      throw new ProjectDatabaseCleanupRefusal(
                        "not-eligible",
                        "Retiring application has no exact retained publication.",
                      );
                    }
                    return Object.freeze({
                      acceptedRevisionId: retiringManifest.acceptedRevisionId,
                      entities: publishedEntitiesFromPublication(retained),
                    });
                  })();
            const saved = input.savedWorkspace();
            if (saved === null || saved === undefined)
              throw new ProjectDatabaseCleanupRefusal(
                "not-eligible",
                "Saved workspace identity is unavailable.",
              );
            const workspaceRevision = canonicalDigest(saved);
            const revalidate = () => {
              const latestSaved = input.savedWorkspace();
              if (
                latestSaved === null ||
                latestSaved === undefined ||
                canonicalDigest(latestSaved) !== workspaceRevision
              ) {
                throw new ProjectDatabaseCleanupRefusal(
                  "stale",
                  "Saved files changed while cleanup waited; request and review a fresh preview.",
                );
              }
            };
            return input.lifecycle.withDatabasePort(async (port) => {
              // Built on a row plan's first use: storage cleanup and status never need it.
              let binding: ProjectServiceRowsBinding | undefined;
              const rows = () =>
                (binding ??= createProjectServiceRowsBinding(
                  acceptedServerArtifactFromPublication(publication),
                ));
              return operation({
                acceptedHead: snapshot.head,
                basis: {
                  projectRoot: input.project.root,
                  database: {
                    kind: input.project.configuration.data.database.kind,
                    identity: canonicalDigest({
                      projectInstanceId: resource.projectInstanceId,
                      resourceManifestDigest: resource.resourceManifestDigest,
                    }),
                  },
                  acceptedRevisionId: snapshot.accepted.acceptedRevisionId,
                  acceptedRecordId: snapshot.accepted.acceptedRecordId,
                  activeVersionId: manifest.acceptedVersionId,
                  activeManifestDigest: manifest.manifestDigest,
                  workspaceRevision,
                },
                blockingRevisions: (plan) =>
                  Object.freeze(
                    [
                      Object.freeze({ acceptedRevisionId: manifest.acceptedRevisionId, entities }),
                      ...(retiringRevision === undefined ? [] : [retiringRevision]),
                    ]
                      .filter((revision) =>
                        revision.entities.some(
                          (entity) =>
                            entity.name === plan.entity &&
                            (plan.scope === "entity" ||
                              plan.columns.some((column) =>
                                Object.hasOwn(entity.fields, column.field),
                              )),
                        ),
                      )
                      .map((revision) => revision.acceptedRevisionId),
                  ),
                drained: retiringRevision === undefined,
                database: projectCleanupDatabase(port, entities, rows, revalidate),
              });
            });
          },
        );
      } catch (error) {
        if (error instanceof ActiveApplicationRefusal)
          throw new ProjectDatabaseCleanupRefusal("not-eligible", error.message);
        throw error;
      }
    },
  });
}
