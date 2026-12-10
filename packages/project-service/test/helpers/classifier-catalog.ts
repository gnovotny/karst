// The controller's host and catalog openers over authoring's request port, as serving composes
// them: a program target's catalog over the program service, a project target's over the template
// filler. Every request's arguments and answer cross a structured clone, as a message port carries
// them, and each member that crossed is recorded (`crossedClassifierMembers`). An observation
// crosses as the boundary carries it (`observation-crossing.ts`): its roster as atlas's carrier,
// decoded cold, its facts in roster row order, its NormFiles as data, issued again.
import { crossObservationV1, receiveObservationV1 } from "../../src/observation-crossing.js";
import {
  createClassifierAuthoringRequests,
  type ClassifierAuthoringHostV1,
} from "../../src/classifier-authoring-requests.js";
import {
  classifierOverAuthoringRequests,
  type ClassifierAuthoringRequestV1,
  type ClassifierCatalogOpener,
  type ClassifierHostV1,
} from "@karst/classifier/controller";
import type { ProgramService } from "../../src/program-service.js";
import type { ProjectTemplateFillerV1 } from "../../src/program-template-fill.js";

const crossed = new Set<string>();

/**
 * The members that crossed a structured clone both ways in this test file; a project or program
 * `openCatalog` as `openCatalog:<kind>`.
 */
export function crossedClassifierMembers(): ReadonlySet<string> {
  return crossed;
}

/** `request` with its arguments and answer each structured-cloned, recording the member. */
function crossing(request: ClassifierAuthoringRequestV1): ClassifierAuthoringRequestV1 {
  const call = request as (member: string, ...args: unknown[]) => Promise<unknown>;
  return (async (member: string, ...args: unknown[]) => {
    const answered = await call(member, ...structuredClone(args));
    const answer =
      member === "observe"
        ? await receiveObservationV1(structuredClone(crossObservationV1(answered)))
        : structuredClone(answered);
    const open = args[0] as { readonly kind?: string } | undefined;
    crossed.add(member === "openCatalog" ? `openCatalog:${open?.kind}` : member);
    return answer;
  }) as ClassifierAuthoringRequestV1;
}

const catalogOnly: ClassifierAuthoringHostV1 = {
  observe: async () => {
    throw new TypeError("catalog-only authoring requests observe nothing");
  },
  mutate: async () => {
    throw new TypeError("catalog-only authoring requests write nothing");
  },
};

function catalogOver(input: {
  readonly programs?: () => ProgramService | undefined;
  readonly projectTemplates?: () => ProjectTemplateFillerV1 | undefined;
}): ClassifierCatalogOpener {
  return classifierOverAuthoringRequests(
    crossing(
      createClassifierAuthoringRequests({
        host: catalogOnly,
        programs: input.programs ?? (() => undefined),
        projectTemplates: input.projectTemplates ?? (() => undefined),
      }),
    ),
  ).catalog;
}

export function programClassifierCatalog(
  service: () => ProgramService | undefined,
): ClassifierCatalogOpener {
  return catalogOver({ programs: service });
}

export function projectClassifierCatalog(
  filler: () => ProjectTemplateFillerV1 | undefined,
): ClassifierCatalogOpener {
  return catalogOver({ projectTemplates: filler });
}

/**
 * A test's source target host as the controller reaches it: through authoring's requests. A host
 * without `templates` answers every recipe read with no recipe, so a project turn offers none; any
 * other member it lacks throws there (authoring's real host has every one).
 */
export function classifierHost(host: ClassifierAuthoringHostV1): ClassifierHostV1 {
  return classifierOverAuthoringRequests(
    crossing(
      createClassifierAuthoringRequests({
        host: host.templates === undefined ? { ...host, templates: noRecipes } : host,
        programs: () => undefined,
        projectTemplates: () => undefined,
      }),
    ),
  ).host;
}

const noRecipes: NonNullable<ClassifierAuthoringHostV1["templates"]> = async () =>
  ({ result: { kind: "listed", templates: [] } }) as never;
