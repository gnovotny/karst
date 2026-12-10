// Authoring's answer to the classifier controller's one request port (`classifier(member, ...args)`):
// the controller stays on serving with Helm; the source target host, the program service and the
// project template filler stay with authoring. Every member takes and returns data; a catalog
// session is held here by id until the turn that opened it closes it.
import { randomToken } from "@karst/crypto";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";

import type { ProgramService } from "./program-service.js";
import { ownProgramId } from "@karst/authoring-surface/program-id";
import type { ProjectTemplateFillerV1 } from "./program-template-fill.js";
import { programEntryV1 } from "@karst/authoring-surface/program-entry";
import { CLASSIFIER_CATALOG_MEMBERS_V1 } from "@karst/classifier/catalog-members";
import type {
  ClassifierAuthoringMembersV1,
  ClassifierAuthoringRequestV1,
} from "@karst/classifier/controller";
import type { HostCatalogSessionV1 } from "@karst/classifier/host-types";

/** The source target host members the controller's requests reach. */
export type ClassifierAuthoringHostV1 = Pick<
  SourceTargetToolHostV1,
  "observe" | "mutate" | "instances" | "assemblies" | "applicationGraph" | "templates"
>;

/**
 * `host`: the classifier's source target host (draft-only aware). `programs` and
 * `projectTemplates`: undefined while not composed, when an open answers `unready`.
 * `closeSessions` closes every catalog session, for a peer that failed (R10) and never closes its
 * own.
 */
export function createClassifierAuthoringRequests(input: {
  readonly host: ClassifierAuthoringHostV1;
  readonly programs: () => ProgramService | undefined;
  readonly projectTemplates: () => ProjectTemplateFillerV1 | undefined;
}): ClassifierAuthoringRequestV1 & { readonly closeSessions: () => void } {
  const { host } = input;
  const sessions = new Map<string, HostCatalogSessionV1>();
  const sessionOf = (id: string): HostCatalogSessionV1 => {
    const session = sessions.get(id);
    if (session === undefined) throw new TypeError(`classifier catalog session ${id} is closed`);
    return session;
  };
  const optional = <K extends "instances" | "assemblies" | "applicationGraph" | "templates">(
    name: K,
  ): NonNullable<ClassifierAuthoringHostV1[K]> =>
    ((...args: unknown[]) => {
      const member = host[name] as ((...args: unknown[]) => unknown) | undefined;
      if (member === undefined) throw new TypeError(`the source target host has no ${name}`);
      return member.apply(host, args);
    }) as NonNullable<ClassifierAuthoringHostV1[K]>;
  const catalogMembers = Object.fromEntries(
    CLASSIFIER_CATALOG_MEMBERS_V1.map((member) => [
      `catalog.${member}`,
      async (id: string, ...args: unknown[]) =>
        (sessionOf(id)[member] as (...args: unknown[]) => unknown)(...args),
    ]),
  );
  const members: ClassifierAuthoringMembersV1 = {
    async observe(...args) {
      // The observation crosses as data: the controller does not read `allowsWrite`, whose
      // writes are authorized in `mutate`, here.
      const { allowsWrite: _, ...observed } = await host.observe(...args);
      return observed;
    },
    mutate: (target, request) => host.mutate(target, request),
    instances: optional("instances"),
    assemblies: optional("assemblies"),
    applicationGraph: optional("applicationGraph"),
    templates: optional("templates"),
    async openCatalog(request) {
      let session: Awaited<ReturnType<ProjectTemplateFillerV1["catalog"]>>;
      if (request.kind === "project") {
        const templates = input.projectTemplates();
        if (templates === undefined)
          return { kind: "unready", message: "the project template service is not ready" };
        session = await templates.catalog({
          kind: "project",
          snapshot: request.snapshot,
          ...(request.source === undefined ? {} : { source: request.source }),
        });
      } else {
        const programs = input.programs();
        if (programs === undefined)
          return { kind: "unready", message: "the program service is not ready" };
        const id = ownProgramId(request.programId);
        const source =
          request.source ??
          (request.expectedHead === null
            ? [programEntryV1(id)].map(({ path, source: text }) => ({ path, source: text }))
            : undefined);
        session = await programs.templateCatalog({
          programId: id,
          expectedHead: request.expectedHead as never,
          ...(source === undefined ? {} : { source }),
        });
      }
      if ("kind" in session) return session;
      const id = randomToken(16, "hex");
      sessions.set(id, session);
      return { session: id };
    },
    async closeCatalog(id) {
      sessions.delete(id);
    },
    ...(catalogMembers as Pick<
      ClassifierAuthoringMembersV1,
      `catalog.${(typeof CLASSIFIER_CATALOG_MEMBERS_V1)[number]}`
    >),
  };
  const request = ((member: keyof ClassifierAuthoringMembersV1, ...args: unknown[]) =>
    (members[member] as (...args: unknown[]) => unknown)(...args)) as ClassifierAuthoringRequestV1;
  return Object.assign(request, { closeSessions: () => sessions.clear() });
}
