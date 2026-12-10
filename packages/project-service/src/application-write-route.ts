/**
 * Which `application_write` requests run on the catalog path, where a batch cannot: a dirty draft,
 * a draft-only turn, a program, a repair or a detach. The coordinator asks this after its basis
 * refusals, because only it knows the draft, and continues as the rewritten request.
 */
import {
  applicationRoutableEntryV1,
  type ApplicationRoutedKindV1,
  type ApplicationWriteRequestV1,
} from "@karst/authoring-surface/application-projection-contract";
import type {
  SourceTargetCatalogChangesV1,
  SourceTargetTemplateSetEntryV1,
} from "@karst/authoring-surface/source-target-contract";

export interface ApplicationWriteRouteFactsV1 {
  readonly target: "project" | "program";
  readonly dirty: boolean;
  readonly draftOnly: boolean;
}
/** The coordinator request a routed entry becomes, and the kind its result reports. */
export type ApplicationWriteRouteV1 = Readonly<{ routed: ApplicationRoutedKindV1 }> &
  (
    | Readonly<{ operation: "fill-template"; templateFill: SourceTargetTemplateSetEntryV1 }>
    | Readonly<{
        operation: "catalog-instance-update";
        instanceId: string;
        catalogChanges: SourceTargetCatalogChangesV1;
      }>
    | Readonly<{
        operation: "catalog-assembly-update";
        assemblyId: string;
        catalogChanges: SourceTargetCatalogChangesV1;
      }>
    | Readonly<{
        operation: "catalog-instance-remove";
        instanceId: string;
        collections?: "remove";
      }>
    | Readonly<{
        operation: "catalog-assembly-remove";
        assemblyId: string;
        collections?: "remove";
      }>
    | Readonly<{ operation: "catalog-instance-detach"; instanceId: string }>
    | Readonly<{ operation: "catalog-assembly-detach"; assemblyId: string; assemblyPart?: string }>
  );

/**
 * The rewrite of an owned request routed by ruling 1, or undefined when it runs as a batch. The
 * owner has refused every reference of a one-entry request (none can name an earlier entry), so an
 * entry's `id` is a string and its fills hold none, and its fields are in the form the catalog operation takes.
 */
export function applicationWriteRouteV1(
  request: ApplicationWriteRequestV1,
  facts: ApplicationWriteRouteFactsV1,
): ApplicationWriteRouteV1 | undefined {
  const entry = applicationRoutableEntryV1(request);
  if (entry === undefined) return undefined;
  const update = entry.kind === "instance.update" || entry.kind === "assembly.update";
  const detach = entry.kind === "instance.detach" || entry.kind === "assembly.detach";
  if (
    facts.target !== "program" &&
    !facts.dirty &&
    !facts.draftOnly &&
    !detach &&
    !(update && (entry as { changes: SourceTargetCatalogChangesV1 }).changes.repair !== undefined)
  )
    return undefined;
  const routed = entry.kind;
  switch (entry.kind) {
    case "instance.create":
    case "assembly.create": {
      const { kind: _kind, area: _area, ...templateFill } = entry;
      return {
        routed,
        operation: "fill-template",
        templateFill: templateFill as SourceTargetTemplateSetEntryV1,
      };
    }
    case "instance.update":
      return {
        routed,
        operation: "catalog-instance-update",
        instanceId: entry.id as string,
        catalogChanges: entry.changes as SourceTargetCatalogChangesV1,
      };
    case "assembly.update":
      return {
        routed,
        operation: "catalog-assembly-update",
        assemblyId: entry.id as string,
        catalogChanges: entry.changes as SourceTargetCatalogChangesV1,
      };
    case "instance.remove":
      return {
        routed,
        operation: "catalog-instance-remove",
        instanceId: entry.id as string,
        ...(entry.collections === undefined ? {} : { collections: entry.collections }),
      };
    case "assembly.remove":
      return {
        routed,
        operation: "catalog-assembly-remove",
        assemblyId: entry.id as string,
        ...(entry.collections === undefined ? {} : { collections: entry.collections }),
      };
    case "instance.detach":
      return { routed, operation: "catalog-instance-detach", instanceId: entry.id };
    case "assembly.detach":
      return {
        routed,
        operation: "catalog-assembly-detach",
        assemblyId: entry.id,
        ...(entry.part === undefined ? {} : { assemblyPart: entry.part }),
      };
    default:
      return undefined;
  }
}
