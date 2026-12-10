/**
 * The one access rule admission needs the project's `auth.roles` for. A candidate may not add a rule
 * naming a role other than `author`, `admin` or a listed one: KST_COLLECTION_ACCESS_INVALID `unknown-role` at assessment.
 * It sits above the roster because that list is startup-bound and moves no artifact. A role removed
 * from the list leaves its accepted rules accepted, where they admit no one, so an unrelated save
 * and a start still proceed; hence the count against the accepted image, per role, and not a scan.
 */
import {
  CollectionAccessError,
  collectionAccessUnlistedRolesV1,
  type EntityStatement,
} from "@karst/nf-core";
import {
  abandonProjectAuthoringAttemptV1,
  bindProjectAuthoringAttemptLifecycleV1,
  type ProjectAuthoring,
} from "@karst/authoring/project-session";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import type { ProjectAuthoringHostV2 } from "./project-authoring-host.js";
import { preparedCandidateEntities } from "./project-shape-rename-admission.js";

/** The declarations of an accepted revision, or null when they cannot be read. */
export type ProjectAcceptedEntitiesReadV1 = (
  snapshot: ProjectSnapshotV3,
) => Promise<readonly EntityStatement[] | null>;

/** The first rule past what the accepted image already names, with its collection. */
async function firstAddedUnlistedRole(
  host: Pick<ProjectAuthoringHostV2, "acceptedSnapshot">,
  candidate: readonly EntityStatement[],
  declaredRoles: readonly string[],
  acceptedEntities: ProjectAcceptedEntitiesReadV1 | undefined,
): Promise<{ readonly collection: string; readonly path: string } | undefined> {
  const named = candidate.flatMap((entity) =>
    collectionAccessUnlistedRolesV1(entity, declaredRoles).map((row) => ({
      ...row,
      collection: entity.name,
    })),
  );
  // The accepted image is read only for a candidate that needs it.
  if (named.length === 0) return undefined;
  const snapshot = host.acceptedSnapshot();
  const accepted =
    snapshot === null || acceptedEntities === undefined
      ? null
      : await acceptedEntities(snapshot).catch(() => null);
  const held = new Map<string, number>();
  for (const entity of accepted ?? []) {
    for (const { role } of collectionAccessUnlistedRolesV1(entity, declaredRoles)) {
      held.set(role, (held.get(role) ?? 0) + 1);
    }
  }
  return named.find(({ role }) => {
    const left = held.get(role) ?? 0;
    held.set(role, left - 1);
    return left <= 0;
  });
}

export function refuseUndeclaredAccessRolesV1(input: {
  readonly host: Pick<
    ProjectAuthoringHostV2,
    "authoring" | "preparedPreviewMaterial" | "acceptedSnapshot"
  >;
  readonly declaredRoles: readonly string[];
  readonly acceptedEntities?: ProjectAcceptedEntitiesReadV1;
}): ProjectAuthoring {
  const delegate = input.host.authoring;
  const authoring = Object.freeze<ProjectAuthoring>({
    ...(delegate.configureOperations === undefined
      ? {}
      : {
          configureOperations: (
            service: Parameters<NonNullable<ProjectAuthoring["configureOperations"]>>[0],
          ) => delegate.configureOperations!(service),
        }),
    async assess(request, signal) {
      const assessed = await delegate.assess(request, signal);
      if (assessed.kind !== "ready" && assessed.kind !== "confirmation-required") return assessed;
      const added = await firstAddedUnlistedRole(
        input.host,
        preparedCandidateEntities(input.host, assessed.candidate),
        input.declaredRoles,
        input.acceptedEntities,
      );
      if (added === undefined) return assessed;
      await abandonProjectAuthoringAttemptV1(delegate, assessed.candidate);
      const { code, fault, message, repair } = new CollectionAccessError(added.collection, {
        reason: "unknown-role",
        path: added.path,
      });
      return Object.freeze({
        kind: "refused" as const,
        stage: "preparation" as const,
        diagnostics: Object.freeze([Object.freeze({ code, fault, message, repair })]),
        work: assessed.work,
      });
    },
    commit: (candidate, confirmation, signal, origin, revisionMetadata, invocation, overlap) =>
      delegate.commit(
        candidate,
        confirmation,
        signal,
        origin,
        revisionMetadata,
        invocation,
        overlap,
      ),
  });
  bindProjectAuthoringAttemptLifecycleV1(authoring, delegate, (operation) => operation());
  return authoring;
}
