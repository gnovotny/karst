import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
/** Real program source supplier for the standard target authoring lifecycle. */
import { hashCanonicalId } from "@karst/crypto";
import {
  authenticatedSourceCommentsOf,
  TemplateFillRequestError,
  type NormProject,
} from "@karst/nf-transform";
import {
  nfModuleTextV1,
  nfRouteTablesV1,
  type NfNodeHandleV1,
  type NfPlacementV1,
} from "@karst/nf-transform/nf-operations";
import {
  AuthoredSiteRosterError,
  formatAuthoredSiteHandle,
  programAuthoredSiteRosterV1,
  resolveAuthoredSiteAddress,
  type AuthoredSiteAddress,
  type ProgramObservationSourceBasisV1,
} from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRows } from "@karst/authoring/program-admission";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { NativeAcceptedProjectHistory } from "@karst/authoring/project-session";
import {
  parseAcceptedProjectRevisionSelectorV2,
  type AcceptedProjectRevisionSelectorV2,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";
import type {
  SourceTargetCatalogInstanceQueryV1,
  SourceTargetCatalogInstanceResultV1,
  SourceTargetCatalogUpdateQueryV1,
  SourceTargetTemplateOutcomeV1,
  SourceTargetAttachmentContractV1,
  SourceTargetAttachmentDeclarationV1,
  SourceTargetBasisV1,
  SourceTargetComponentRefV1,
  SourceTargetTemplateSetEntryV1,
  SourceTargetTemplatePlacementV1,
  SourceTargetTemplateResultV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import { codedDiagnosticFrom } from "@karst/authoring-surface/final-authoring-surface";
import {
  applicationModuleStemV1,
  parseApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import { canonicalJson, exactOwnRecord, type JsonValue } from "./atomic-store.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import {
  ownProgramOwner,
  ownProgramRevisionId,
  ownProgramScope,
  type ProgramRevisionId,
  type ProgramRevisionRecord,
} from "./program-records.js";
import {
  normalizeProgramSourcesV1,
  ownProgramMaterialV1,
  type ProgramMaterialV1,
} from "./program-assembly.js";
import { programCatalogRecordResolverV1 } from "./program-store.js";
import { programWritablePathV1 } from "@karst/authoring-surface/source-write-paths";
import { programEntryV1 } from "@karst/authoring-surface/program-entry";
import type { ProgramService, ProgramPreparedSubmissionV1 } from "./program-service.js";
import type { ProgramAttachmentDeclarationV1 } from "./program-attachment.js";
import {
  SourceTargetBasisGoneErrorV1,
  type SourceTargetAdapterTemplateQueryV1,
  type SourceTargetAdapterV1,
  type SourceTargetCandidateV1,
  type SourceTargetSaveOutcomeV1,
  type SourceTargetSnapshotV1,
} from "./source-target-authoring.js";
import { applicationPlacementHoldsRefV1, type ApplicationBatchV1 } from "./application-write.js";
import { applicationRosterRowHandleV1 } from "./application-projection-sites.js";
import {
  refuseCatalogStubCreateV1,
  type ProgramTemplateFillEntryOutcomeV1,
  type ProgramTemplateFillValueV1,
  type ProgramTemplatePlacementRequestV1,
  type ProgramTemplateSetEntryV1,
} from "./program-template-fill.js";

const UTF8 = new TextEncoder();
const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
interface ProgramTargetSavePlanV1 {
  readonly preparationId: string;
  readonly prepared: ProgramPreparedSubmissionV1;
}
function plan(value: JsonValue): ProgramTargetSavePlanV1 {
  const row = exactOwnRecord(value, ["preparationId", "prepared"], [], "Program target save plan");
  if (
    typeof row.preparationId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(row.preparationId)
  ) {
    throw new TypeError("Program preparation lease identity is invalid");
  }
  const prepared = exactOwnRecord(
    row.prepared,
    ["programId", "expectedHead", "scope", "selector", "material"],
    ["persistence", "ownerUserId"],
    "Program preparation",
  );
  const scope = ownProgramScope(prepared.scope, "Program preparation scope");
  const ownerUserId = ownProgramOwner(scope, prepared.ownerUserId, "Program preparation");
  if (
    Object.hasOwn(prepared, "persistence") &&
    (prepared.persistence !== "ephemeral" || prepared.expectedHead !== null)
  ) {
    throw new TypeError("Program preparation persistence marks only an ephemeral create");
  }
  return Object.freeze({
    preparationId: row.preparationId,
    prepared: Object.freeze({
      programId: ownProgramId(prepared.programId),
      expectedHead:
        prepared.expectedHead === null ? null : ownProgramRevisionId(prepared.expectedHead),
      ...(Object.hasOwn(prepared, "persistence") ? { persistence: "ephemeral" as const } : {}),
      scope,
      ...(ownerUserId === undefined ? {} : { ownerUserId }),
      selector: parseAcceptedProjectRevisionSelectorV2(prepared.selector),
      material: ownProgramMaterialV1(prepared.material),
    }),
  });
}
function sameSelector(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}
function savedBasis(head: ProgramRevisionId): SourceTargetBasisV1 {
  return Object.freeze({ kind: "program", intent: "update", head });
}

/**
 * The served summary of the contract a revision records:
 * its base, host and per operation its anchor, entry, placement and the scope members it uses.
 */
export function programAttachmentContractSummaryV1(
  revision: Pick<ProgramRevisionRecord<ProgramMaterialV1>, "admittedAgainst" | "material">,
): SourceTargetAttachmentContractV1 | null {
  const contract = revision.material.attachment?.contract;
  if (contract === undefined) return null;
  return Object.freeze({
    base: Object.freeze({
      acceptedRevisionId: revision.admittedAgainst.acceptedRevisionId,
      acceptedRecordId: revision.admittedAgainst.acceptedRecordId,
    }),
    host: contract.host,
    operations: Object.freeze(
      contract.operations.map((op) =>
        Object.freeze({
          operationId: op.operationId,
          kind: op.kind,
          ...(op.kind === "replace-handler" ? { event: op.event } : { placement: op.placement }),
          priority: op.priority,
          anchor: op.anchor,
          entry: Object.freeze({
            modulePath: op.entry.modulePath,
            exportName: op.entry.exportName,
          }),
          dependencies: Object.freeze(
            op.dependencies.map((row) =>
              Object.freeze({
                name: row.binding.name,
                kind: row.kind,
                uses: Object.freeze([...row.uses]),
              }),
            ),
          ),
        }),
      ),
    ),
  });
}

function userDiagnostic(
  code: string,
  message: string,
  id: string,
  params: Record<string, unknown>,
): GateDiagnostic {
  return Object.freeze({
    code,
    fault: "user" as const,
    message,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
}
/** A request defect of a template tool, as the standard request-shape refusal. */
function requestRefusal(tool: string, error: TemplateFillRequestError): GateDiagnostic {
  return userDiagnostic("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
    component: tool,
    reason: "request-shape",
  });
}

/** The synthesized create basis of a program without a saved head, as source files. */
function entrySource(
  programId: ProgramId,
): readonly { readonly path: string; readonly source: string }[] {
  const { path, source } = programEntryV1(programId);
  return [{ path, source }];
}

/**
 * Whether the route address `parent` names a row of the snapshot's NF: under file pages a page or
 * layout file (its one route, `[0]`), otherwise a row of its module's route table as route
 * operations read it (`nfRouteTablesV1`), by full path and table position. A module whose table they
 * do not read, or which holds none they read (`export let Router = createRouter(…)`), counts: the
 * route operation the placement lowers to refuses it, naming the shape (KST_SOURCE_OPERATION_INAPPLICABLE) or the missing
 * table (KST_ROUTER_TABLE_MISSING).
 */
function routeRowOf(
  snapshot: SourceTargetSnapshotV1,
  parent: {
    readonly path: string;
    readonly fullPath: string;
    readonly occurrence: readonly number[];
  },
): boolean {
  const same = (occurrence: readonly number[]) =>
    occurrence.length === parent.occurrence.length &&
    occurrence.every((step, index) => step === parent.occurrence[index]);
  if (snapshot.filePages !== undefined)
    return (
      same([0]) &&
      snapshot.filePages.routes.some(
        (row) =>
          row.role !== "outlet" && row.file === parent.path && row.fullPath === parent.fullPath,
      )
    );
  const file = snapshot.norm.files.find((row) => row.path === parent.path);
  if (file === undefined) return false;
  const tables = nfRouteTablesV1([{ root: file.nf, imports: file.imports }]);
  return (
    tables === "unread" ||
    tables[0] === undefined ||
    tables[0].table.rows.some((row) => row.fullPath === parent.fullPath && same(row.occurrence))
  );
}

/** Refused placement: thrown inside `templatePlacement`, its diagnostic the refusal. */
export class PlacementRefusal extends Error {
  constructor(readonly diagnostic: GateDiagnostic) {
    super(diagnostic.message);
  }
}

/**
 * The fill's placement as an NF placement. An address resolves at the clean snapshot's roster as an
 * `application_write` node address does (`application-projection-sites.ts`): it becomes the NF
 * node handle of its roster row, whose occurrence picks it among identical nodes. An address of
 * another roster refuses KST_SOURCE_TARGET_STALE `unknown-roster`; a non-member, or a non-element JSX address,
 * KST_SOURCE_OPERATION_INAPPLICABLE `target`. A route placement without `path` keeps none; the
 * fill derives it or refuses (`expandEntries`).
 */
export function templatePlacement(
  placement: SourceTargetTemplatePlacementV1,
  snapshot: SourceTargetSnapshotV1,
  /** A dirty draft's source per path: an address into a module it changed has no node there. */
  draft?: ReadonlyMap<string, string>,
  /** The entry kind a KST_SOURCE_OPERATION_INAPPLICABLE refusal names. */
  operation: "instance.create" | "assembly.create" | "assembly.update" = "instance.create",
): ProgramTemplatePlacementRequestV1 {
  const isAddress = (value: unknown): value is AuthoredSiteAddress =>
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "rosterId") &&
    Object.hasOwn(value, "ref") &&
    !Object.hasOwn(value, "kind");
  const refused = (reason: string, detail: string): never => {
    throw new PlacementRefusal(
      userDiagnostic("KST_SOURCE_OPERATION_INAPPLICABLE", detail, "fix-source-operation", {
        index: 0,
        operation,
        reason,
        detail,
      }),
    );
  };
  const handle = (address: AuthoredSiteAddress, element: boolean): Required<NfNodeHandleV1> => {
    if (snapshot.semanticUnavailable !== undefined)
      throw new PlacementRefusal(snapshot.semanticUnavailable);
    const path =
      address.ref.container.kind === "module"
        ? address.ref.container.modulePath
        : address.ref.container.declaration.modulePath;
    // Addresses are issued for saved source only; the handle is exact only while the draft holds that module unchanged.
    if (
      draft !== undefined &&
      draft.get(path) !== snapshot.files.find((file) => file.path === path)?.source
    ) {
      throw new PlacementRefusal(
        userDiagnostic(
          "KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT",
          `The placement address names ${path}, which this conversation's working draft changed; ` +
            "place by ComponentRef or module, or accept the draft and address the saved source",
          "place-in-draft-by-name",
          { path },
        ),
      );
    }
    if (address.rosterId !== snapshot.roster.rosterId) {
      throw new PlacementRefusal(
        userDiagnostic(
          "KST_SOURCE_TARGET_STALE",
          "The placement address is not an address of this basis; read it again with application_read",
          "reread-source-basis",
          { reason: "unknown-roster", index: 0, path },
        ),
      );
    }
    let row;
    try {
      row = resolveAuthoredSiteAddress(snapshot.roster, address);
    } catch (error) {
      if (error instanceof AuthoredSiteRosterError) refused("target", error.message);
      throw error;
    }
    if (element && row.kind !== "element")
      refused("target", `the address names a ${row.kind}, not a JSX element`);
    return applicationRosterRowHandleV1(row);
  };
  /**
   * A create's JSX parent named by a component's decl: id: the ComponentRef of the one basis module
   * with that stem, which then resolves as any ComponentRef does. A program has no application
   * graph, and an update's placement keeps its tool form for the catalog, so both refuse.
   */
  const declared = (id: string): SourceTargetComponentRefV1 => {
    if (snapshot.basis.kind !== "project")
      refused(
        "placement",
        `program source has no application graph, so no ${id}; name the parent by ComponentRef`,
      );
    if (operation === "assembly.update")
      refused("placement", `an assembly update's JSX parent is a ComponentRef, not ${id}`);
    const parts = parseApplicationNodeIdV1(id);
    if (parts?.form !== "decl") throw new TypeError(`${id} is no declaration node id`);
    const modules = snapshot.files.filter(
      (file) => applicationModuleStemV1(file.path) === parts.stem,
    );
    if (modules.length !== 1)
      refused(
        "target",
        modules.length === 0
          ? `${id} names no module of this basis: no module has the stem ${parts.stem}`
          : `${id} names ${modules.map((file) => file.path).join(" and ")}; name the parent by ComponentRef`,
      );
    return Object.freeze({ kind: "component", path: modules[0]!.path, name: parts.name });
  };
  switch (placement.kind) {
    case "route": {
      if (snapshot.basis.kind !== "project")
        refused("placement", "a route belongs to an application target");
      const parent = placement.parent;
      if (parent !== undefined) {
        if (snapshot.semanticUnavailable !== undefined)
          throw new PlacementRefusal(snapshot.semanticUnavailable);
        if (
          draft !== undefined &&
          draft.get(parent.path) !==
            snapshot.files.find((file) => file.path === parent.path)?.source
        ) {
          throw new PlacementRefusal(
            userDiagnostic(
              "KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT",
              "The draft changed the route address's module",
              "place-in-draft-by-name",
              { path: parent.path },
            ),
          );
        }
        const source = snapshot.context.find((file) => file.path === parent.path)?.source;
        if (
          source === undefined ||
          sourceContentHashSync(UTF8.encode(source)) !== parent.sourceHash
        )
          throw new PlacementRefusal(
            userDiagnostic(
              "KST_SOURCE_TARGET_STALE",
              "The route address's source changed; reread it",
              "reread-source-basis",
              { reason: "expected-hash", path: parent.path },
            ),
          );
        if (!routeRowOf(snapshot, parent))
          refused("target", "parent route address is not a member of the accepted table");
      }
      return {
        kind: "route",
        ...(placement.path === undefined ? {} : { path: placement.path }),
        export: "named",
        ...(placement.routePath === undefined ? {} : { routePath: placement.routePath }),
        ...(parent === undefined
          ? {}
          : {
              parent: {
                kind: "route",
                path: parent.path,
                fullPath: parent.fullPath,
                occurrence: parent.occurrence,
              },
            }),
      };
    }
    case "new-module":
      // Named: a program has one default export, its entry (KST_PROGRAM_CLIENT_ENTRY_INVALID).
      return { kind: "module", path: placement.path, export: "named" };
    case "existing-module": {
      const at = placement.placement;
      const nf: NfPlacementV1 =
        at.kind === "start"
          ? { kind: "start" }
          : { kind: at.kind, target: isAddress(at.target) ? handle(at.target, false) : at.target };
      return { kind: "declaration", path: placement.module.path, placement: nf, export: "none" };
    }
    case "jsx": {
      const parent =
        typeof placement.parent === "string"
          ? declared(placement.parent)
          : isAddress(placement.parent)
            ? handle(placement.parent, true)
            : placement.parent;
      const at = placement.placement;
      return {
        kind: "jsx",
        path: parent.path,
        parent,
        placement:
          "sibling" in at
            ? { kind: at.kind, sibling: handle(at.sibling, true) }
            : { kind: at.kind },
      };
    }
  }
}

/**
 * An assembly update's placements checked as a create's are (`templatePlacement`): a route parent's
 * source hash (KST_SOURCE_TARGET_STALE) and its membership in the accepted routes table, and every address. The
 * retained query keeps them in tool form; the catalog converts them against the same basis.
 */
export function verifyInstanceUpdatePlacements(
  query: SourceTargetCatalogUpdateQueryV1,
  snapshot: SourceTargetSnapshotV1,
): readonly GateDiagnostic[] {
  try {
    for (const placement of Object.values(query.kind === "update" ? {} : (query.placements ?? {})))
      templatePlacement(placement, snapshot, undefined, "assembly.update");
    return [];
  } catch (error) {
    if (error instanceof PlacementRefusal) return [error.diagnostic];
    throw error;
  }
}

/**
 * A batch's assembly-update and create placements checked as `verifyInstanceUpdatePlacements`
 * checks one update's; a refusal names its entry. A placement naming a reference is the planner's
 * to name and refuse. The batch comes back with the node handle each create's JSX parent or sibling
 * address resolved to (`ApplicationBatchV1.handles`), for the planner, which has no roster, and
 * each create's decl: JSX parent replaced by the ComponentRef it resolved to.
 */
export function resolveBatchPlacements(
  batch: ApplicationBatchV1,
  snapshot: SourceTargetSnapshotV1,
):
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly GateDiagnostic[];
      readonly entries: readonly number[];
    }
  | { readonly kind: "resolved"; readonly batch: ApplicationBatchV1 } {
  const handles: Record<string, Required<NfNodeHandleV1>> = {};
  let entries: ApplicationBatchV1["entries"][number][] | undefined;
  for (const [index, entry] of batch.entries.entries()) {
    if (entry.kind === "instance.create" || entry.kind === "assembly.create") {
      const placements =
        entry.kind === "instance.create"
          ? [[undefined, entry.placement] as const]
          : Object.entries(entry.placements ?? {});
      try {
        for (const [part, placement] of placements) {
          if (applicationPlacementHoldsRefV1(placement)) continue;
          const filled = templatePlacement(
            placement as SourceTargetTemplatePlacementV1,
            snapshot,
            undefined,
            entry.kind,
          );
          if (placement.kind !== "jsx" || filled.kind !== "jsx") continue;
          if (typeof placement.parent === "string") {
            const named = Object.freeze({ ...placement, parent: filled.parent });
            entries ??= [...batch.entries];
            const current = entries[index]!;
            entries[index] = Object.freeze(
              current.kind === "assembly.create"
                ? {
                    ...current,
                    placements: Object.freeze({ ...current.placements, [part!]: named }),
                  }
                : { ...current, placement: named },
            ) as ApplicationBatchV1["entries"][number];
          } else if (Object.hasOwn(placement.parent, "rosterId"))
            handles[formatAuthoredSiteHandle(placement.parent as AuthoredSiteAddress)] =
              filled.parent as Required<NfNodeHandleV1>;
          if ("sibling" in placement.placement && "sibling" in filled.placement)
            handles[formatAuthoredSiteHandle(placement.placement.sibling)] = filled.placement
              .sibling as Required<NfNodeHandleV1>;
        }
      } catch (error) {
        if (error instanceof PlacementRefusal)
          return { kind: "refused", diagnostics: [error.diagnostic], entries: [index] };
        throw error;
      }
      continue;
    }
    if (entry.kind !== "assembly.update" || typeof entry.id !== "string") continue;
    const placements =
      entry.changes.placements === undefined
        ? {}
        : {
            placements: Object.fromEntries(
              Object.entries(entry.changes.placements).filter(
                ([, placement]) => !applicationPlacementHoldsRefV1(placement),
              ),
            ),
          };
    const misplaced = verifyInstanceUpdatePlacements(
      {
        kind: "assembly-update",
        id: entry.id,
        ...entry.changes,
        ...placements,
      } as SourceTargetCatalogUpdateQueryV1,
      snapshot,
    );
    if (misplaced.length > 0) return { kind: "refused", diagnostics: misplaced, entries: [index] };
  }
  const resolved = entries === undefined ? batch : { ...batch, entries };
  if (Object.keys(handles).length === 0) return { kind: "resolved", batch: resolved };
  return { kind: "resolved", batch: { ...resolved, handles } };
}

/** A fill set entry's outcome as a target result reports it: a created template instance, or a created assembly and its parts. */
export function templateOutcome(
  fill: ProgramTemplateFillEntryOutcomeV1,
): SourceTargetTemplateOutcomeV1 {
  if ("node" in fill)
    throw new TypeError("a routed create never fills a stub (refuseCatalogStubCreateV1)");
  return "assembly" in fill
    ? { covered: fill.covered, assembly: fill.assembly, parts: fill.parts }
    : {
        instance: `i:${fill.instanceKey}`,
        name: fill.name,
        covered: fill.covered,
        declared: fill.declared,
        ...(fill.link === undefined ? {} : { link: fill.link }),
        ...(fill.unrendered === undefined ? {} : { unrendered: true }),
      };
}

/** One create of a fill set with its placements resolved as `templatePlacement` resolves them; a blueprint's per part. */
export function templateSetEntry(
  request: SourceTargetTemplateSetEntryV1,
  snapshot: SourceTargetSnapshotV1,
  draft?: ReadonlyMap<string, string>,
): ProgramTemplateSetEntryV1 {
  if ("blueprint" in request) {
    const placements: Record<string, ProgramTemplatePlacementRequestV1> = {};
    for (const [part, placement] of Object.entries(request.placements ?? {}))
      placements[part] = templatePlacement(placement, snapshot, draft, "assembly.create");
    return {
      blueprint: request.blueprint,
      params: request.params,
      ...(request.placements === undefined ? {} : { placements }),
    };
  }
  return {
    template: request.template,
    fills: request.fills as Readonly<Record<string, ProgramTemplateFillValueV1>>,
    placement: templatePlacement(request.placement, snapshot, draft),
    ...(request.name === undefined ? {} : { name: request.name }),
  };
}

export function createProgramSourceTargetAdapterV1(input: {
  readonly programId: string;
  readonly service: ProgramService;
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "accepted" | "loadAcceptedRevision" | "readCatalogRecords"
  >;
}): SourceTargetAdapterV1 {
  const programId = ownProgramId(input.programId);
  const target = Object.freeze({ kind: "program" as const, programId });
  /** Live preparations by their plan's `preparationId`. */
  const live = new Map<string, ProgramPreparedSubmissionV1>();
  const preparationOf = (value: JsonValue) =>
    (value as { readonly preparationId?: string } | null)?.preparationId ?? "";
  async function revision(
    id: ProgramRevisionId,
  ): Promise<ProgramRevisionRecord<ProgramMaterialV1> | null> {
    return input.service.revision({ programId, revisionId: id });
  }
  async function derive(
    saved: ProgramRevisionRecord<ProgramMaterialV1> | null,
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<SourceTargetSnapshotV1> {
    const loaded = await input.history.loadAcceptedRevision(selector);
    if (loaded.kind !== "loaded")
      throw Object.assign(
        new Error("The exact application context is unavailable"),
        loaded.diagnostics[0],
      );
    if (
      loaded.value.acceptedRecordId !== selector.acceptedRecordId ||
      loaded.value.acceptedRevisionId !== selector.acceptedRevisionId
    ) {
      throw new TypeError("Program source observation loaded another application occurrence");
    }
    const app: TargetSourceFileV1[] = loaded.material.source.files
      .filter((file) => file.kind === "module")
      .map((file) => ({ path: file.path, source: UTF8_FATAL.decode(file.bytes) }));
    const files =
      saved?.material.modules.map((file) => ({ path: file.path, source: file.source })) ?? [];
    const context = [...app, ...files];
    const programPaths = new Set(files.map((file) => file.path));
    // Saved source remains editable when its application exports have changed.
    // Reproduce its admitted identities against the real retained admission
    // context; qualify any repaired candidate against the current app in prepare.
    const savedContext =
      saved === null || sameSelector(saved.admittedAgainst, selector)
        ? loaded
        : await input.history.loadAcceptedRevision(saved.admittedAgainst);
    if (savedContext.kind !== "loaded")
      throw Object.assign(
        new Error("The saved program's admitted source context is unavailable"),
        savedContext.diagnostics[0],
      );
    if (
      saved !== null &&
      (savedContext.value.acceptedRecordId !== saved.admittedAgainst.acceptedRecordId ||
        savedContext.value.acceptedRevisionId !== saved.admittedAgainst.acceptedRevisionId)
    ) {
      throw new TypeError("Program saved source evidence loaded another admission occurrence");
    }
    const admittedApp =
      savedContext === loaded
        ? app
        : savedContext.material.source.files
            .filter((file) => file.kind === "module")
            .map((file) => ({ path: file.path, source: UTF8_FATAL.decode(file.bytes) }));
    const admittedContext = [...admittedApp, ...files];
    /** Program text resolves against the program's store, application text against the project's. */
    const normalizeContext = async (application: readonly TargetSourceFileV1[]) =>
      normalizeProgramSourcesV1(
        [...application, ...files],
        await programCatalogRecordResolverV1(
          input.service.catalogRecordReads(programId),
          files.map((file) => file.source),
          { reads: input.history, texts: application.map((file) => file.source) },
        ),
        programPaths,
      );
    // The saved revision's NF at an occurrence: held by the service (its retained entry or a basis
    // that reproduced the revision's material), so a warm observation normalizes nothing.
    const held = (at: AcceptedProjectRevisionSelectorV2) =>
      saved === null
        ? undefined
        : input.service.heldNf({ programId, revisionId: saved.revisionId, selector: at })
            ?.normalized;
    /**
     * The NF at the saved admission context. A miss (a restart, or an observation of an older
     * revision) normalizes the saved modules once, bounded against the shared app basis, and the
     * service retains it; it refuses unless every saved module id reproduces.
     */
    async function admittedNorm(): Promise<NormProject> {
      if (saved === null) return normalizeContext(admittedApp);
      const known = held(saved.admittedAgainst);
      if (known !== undefined) return known;
      const retained = await input.service.retainedNf({
        programId,
        revisionId: saved.revisionId,
        selector: saved.admittedAgainst,
      });
      if (retained.kind === "refused") {
        throw Object.assign(
          new Error("The saved program's admitted NF is unavailable"),
          retained.diagnostics[0],
        );
      }
      return retained.retained.normalized;
    }
    let norm: NormProject | undefined;
    let savedNorm: NormProject | undefined;
    let rosterContext = admittedContext;
    let semanticUnavailable: SourceTargetSnapshotV1["semanticUnavailable"];
    if (savedContext !== loaded && canonicalJson(admittedContext) !== canonicalJson(context)) {
      // The application changed since admission: source facts observe the saved source against the current app.
      const current = held(selector);
      if (current !== undefined) {
        norm = current;
        savedNorm = current;
        rosterContext = context;
      } else {
        try {
          norm = await normalizeContext(app);
          rosterContext = context;
        } catch (error) {
          if (
            typeof error !== "object" ||
            error === null ||
            !("code" in error) ||
            typeof error.code !== "string" ||
            !/^KST_[A-Z0-9_]+$/u.test(error.code)
          )
            throw error;
          const diagnostic = codedDiagnosticFrom(error, "source observation");
          semanticUnavailable = {
            ...diagnostic,
            message: `Source facts are unavailable until the saved program's application links are repaired with Patch or Source Edit. ${diagnostic.message}`,
          };
        }
      }
    }
    // A basis held at the current app reproduced the saved material there: it is the evidence.
    savedNorm ??= await admittedNorm();
    norm ??= savedNorm;
    for (const module of saved?.material.modules ?? []) {
      if (savedNorm.files.find((file) => file.path === module.path)?.nf.id !== module.moduleId) {
        throw new TypeError(
          `Program source evidence does not reproduce admitted module ${module.path}`,
        );
      }
    }
    const roster = programAuthoredSiteRosterV1({
      basis: {
        kind: "program",
        programId,
        revisionId: saved?.revisionId ?? null,
        sourceId: hashCanonicalId(
          "b3:",
          UTF8.encode(canonicalJson(rosterContext)),
        ) as `b3:${string}`,
      },
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    });
    const comments = norm.files.map((file) => {
      const table = authenticatedSourceCommentsOf(file);
      if (table === null)
        throw new TypeError(`Program context lacks authenticated comments for ${file.path}`);
      return table;
    });
    // A live ephemeral program's first settlement is an ephemeral create.
    const create =
      input.service.persistence(programId) === "ephemeral"
        ? {
            kind: "program" as const,
            intent: "create" as const,
            head: null,
            persistence: "ephemeral" as const,
          }
        : { kind: "program" as const, intent: "create" as const, head: null };
    return Object.freeze({
      target,
      basis: saved === null ? create : savedBasis(saved.revisionId),
      files: Object.freeze(files),
      context: Object.freeze(context),
      roster,
      comments: Object.freeze(comments),
      norm,
      entryModule: null,
      ...(semanticUnavailable === undefined ? {} : { semanticUnavailable }),
      previewExecution: {
        admissionConfiguration:
          saved?.material.admissionConfiguration ?? loaded.value.admissionConfiguration,
        programProfile: saved?.material.programProfile ?? null,
      },
      ...(saved === null
        ? {}
        : {
            execution: {
              admissionConfiguration: saved.material.admissionConfiguration,
              programProfile: saved.material.programProfile,
              modules: [
                ...new Map(
                  [
                    ...saved.material.sharedProfiles.client.modules,
                    ...saved.material.sharedProfiles.server.modules,
                  ].map((module) => [module.modulePath, module]),
                ).values(),
              ].sort((a, b) => (a.modulePath < b.modulePath ? -1 : 1)),
            },
          }),
    });
  }
  async function snapshot(basis?: SourceTargetBasisV1): Promise<SourceTargetSnapshotV1> {
    if (basis !== undefined) {
      if (basis.kind !== "program")
        throw new TypeError("Program snapshot was asked for a project basis");
      if (basis.intent === "update") {
        const saved = await revision(basis.head);
        if (saved === null) throw new TypeError("Program snapshot basis has no retained revision");
        return derive(saved, saved.admittedAgainst);
      }
    }
    const accepted = input.history.accepted();
    if (accepted === null)
      throw new TypeError("Program target observation needs an accepted project revision");
    const selector = {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
    };
    const saved = (await input.service.open(programId))?.head ?? null;
    // A preparation is admitted against the accepted project revision, which moves without moving
    // the program's basis: a live candidate admitted against another is neither reused nor adopted.
    return Object.freeze({
      ...(await derive(saved, selector)),
      preparationContext: `${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`,
    });
  }
  return Object.freeze({
    snapshot,
    async basisFiles(basis: SourceTargetBasisV1) {
      if (basis.kind !== "program") throw new TypeError("Program basis files of a project basis");
      if (basis.intent !== "update") return [];
      const saved = await revision(basis.head);
      if (saved === null)
        throw new SourceTargetBasisGoneErrorV1("Program basis has no retained revision");
      return saved.material.modules.map((file) => ({ path: file.path, source: file.source }));
    },
    allowsWrite: (path: string) => programWritablePathV1(programId, path),
    async heads() {
      // `persistence` reports durable for any ID that is not live; an ID whose ephemeral program
      // ended (and was never saved) is neither, so it reports no heads.
      const persistence = input.service.persistence(programId);
      if (persistence === "durable" && (await input.service.ended(programId)) !== null) return null;
      const settledHead = (await input.service.open(programId))?.head.revisionId ?? null;
      return { persistence, settledHead };
    },
    ended: () => input.service.ended(programId),
    async prepare(candidate: SourceTargetCandidateV1) {
      if (
        candidate.target.kind !== "program" ||
        candidate.target.programId !== programId ||
        candidate.basis.kind !== "program"
      ) {
        throw new TypeError("Program preparation belongs to another target");
      }
      const result = await input.service.prepareSubmission({
        programId,
        files: candidate.files,
        ...(candidate.basis.intent === "create"
          ? candidate.basis.persistence === "ephemeral"
            ? { persistence: "ephemeral" as const }
            : {}
          : { expectedHead: candidate.basis.head }),
      });
      if (result.kind === "refused")
        return { kind: "refused" as const, diagnostics: result.diagnostics };
      const data = { preparationId: globalThis.crypto.randomUUID(), prepared: result.prepared };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, result.prepared);
      return { kind: "prepared" as const, plan: JSON.parse(encoded) as JsonValue };
    },
    async prepareProfile(programProfile: "strict" | "relaxed" | null, basis: SourceTargetBasisV1) {
      if (basis.kind !== "program" || basis.intent !== "update")
        throw new TypeError("Program profile changes require their observed saved head");
      const current = await input.service.open(programId);
      if (current === null)
        return {
          kind: "refused" as const,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user" as const,
              message: "Program profile lifecycle requires a saved program",
              repair: {
                id: "refresh-program-head",
                params: { reason: "missing", programId, currentHead: null },
              },
            },
          ],
        };
      const prepared = await input.service.prepareProgramProfile({
        programId,
        expectedHead: basis.head,
        programProfile,
      });
      if (prepared.kind === "refused") return prepared;
      if (canonicalJson(prepared.prepared.material) === canonicalJson(current.head.material))
        return { kind: "unchanged" as const, basis: savedBasis(current.head.revisionId) };
      const data = { preparationId: globalThis.crypto.randomUUID(), prepared: prepared.prepared };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, prepared.prepared);
      return { kind: "prepared" as const, plan: JSON.parse(encoded) as JsonValue };
    },
    async prepareAttachment(
      attachment: SourceTargetAttachmentDeclarationV1 | null,
      basis: SourceTargetBasisV1,
    ) {
      if (basis.kind !== "program" || basis.intent !== "update")
        throw new TypeError("Attachment declarations require their observed saved head");
      const current = await input.service.open(programId);
      if (current === null)
        return {
          kind: "refused" as const,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user" as const,
              message: "Attachment declarations require a saved program",
              repair: {
                id: "refresh-program-head",
                params: { reason: "missing", programId, currentHead: null },
              },
            },
          ],
        };
      if (current.head.revisionId !== basis.head)
        return {
          kind: "refused" as const,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user" as const,
              message: "The program head moved; reread it before declaring its attachment",
              repair: {
                id: "refresh-program-head",
                params: { reason: "stale-head", programId, currentHead: current.head.revisionId },
              },
            },
          ],
        };
      const head = current.head;
      const prepared = await input.service.prepareSubmission({
        programId,
        expectedHead: head.revisionId,
        files: head.material.modules.map(({ path, source }) => ({ path, source })),
        attachment: attachment as ProgramAttachmentDeclarationV1 | null,
      });
      if (prepared.kind === "refused")
        return { kind: "refused" as const, diagnostics: prepared.diagnostics };
      // Unchanged only at the head's own base: the same contract re-derived at a newer base is a
      // new revision (the one a suspended entry's repair names).
      if (
        canonicalJson(prepared.prepared.material) === canonicalJson(head.material) &&
        prepared.prepared.selector.acceptedRecordId === head.admittedAgainst.acceptedRecordId &&
        prepared.prepared.selector.acceptedRevisionId === head.admittedAgainst.acceptedRevisionId
      ) {
        return { kind: "unchanged" as const, basis: savedBasis(head.revisionId) };
      }
      const data = { preparationId: globalThis.crypto.randomUUID(), prepared: prepared.prepared };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, prepared.prepared);
      return { kind: "prepared" as const, plan: JSON.parse(encoded) as JsonValue };
    },
    async attachmentContract(revisionId: ProgramRevisionId) {
      const saved = await revision(revisionId);
      return saved === null ? null : programAttachmentContractSummaryV1(saved);
    },
    async save(
      value: JsonValue,
      options?: { readonly invocation?: SourceInvocationKeyV1 },
    ): Promise<SourceTargetSaveOutcomeV1> {
      try {
        if (plan(value).prepared.programId !== programId)
          throw new TypeError("Program save plan belongs to another target");
        // A program save never outlives its call: no confirmation holds its plan.
        const preparation = live.get(preparationOf(value));
        if (preparation === undefined)
          throw new TypeError("Program save has no live owner-issued preparation");
        const saved = await input.service.savePrepared(preparation, options?.invocation);
        if (saved.kind === "saved")
          return { kind: "saved", basis: savedBasis(saved.revision.revisionId) };
        if (saved.kind === "refused") return { kind: "refused", diagnostics: saved.diagnostics };
        return { kind: "uncertain", diagnostics: [saved.diagnostic] };
      } finally {
        live.delete(preparationOf(value));
      }
    },
    async lookupInvocation(invocationId: string) {
      // Each revision records the save that wrote it; the chain is linked once per store.
      const found = (await input.service.chain(programId))?.find(
        (link) => link.invocation?.invocationId === invocationId,
      );
      return found === undefined
        ? { kind: "absent" as const }
        : { kind: "saved" as const, basis: savedBasis(found.revisionId), key: found.invocation! };
    },
    async savesSince(from: SourceTargetBasisV1, attachment: string) {
      if (from.kind !== "program") return null;
      // From the head back to the draft's basis, every revision this attachment's save or
      // requalification wrote, the oldest an own save: requalification may follow that save,
      // never precede it (a dirty draft whose head only requalification moved does not follow).
      let saves = 0;
      let own = false;
      for (const link of (await input.service.chain(programId)) ?? []) {
        if (from.intent === "update" && link.revisionId === from.head) return own ? saves : null;
        if (link.origin === "requalification") own = false;
        else if (link.invocation?.attachment === attachment) own = true;
        else return null;
        saves += 1;
      }
      return from.intent === "create" && own ? saves : null;
    },
    async describePrepared(value: JsonValue) {
      const prepared = live.get(preparationOf(value));
      if (prepared === undefined)
        throw new TypeError("Program preview has no live qualified owner-issued preparation");
      const material = prepared.material;
      return {
        files: material.modules.map((file) => ({ path: file.path, source: file.source })),
        assessment: JSON.parse(
          canonicalJson({
            kind: "program-qualification",
            outcome: "qualified",
            admittedAgainst: prepared.selector,
            admissionConfiguration: material.admissionConfiguration,
            programProfile: material.programProfile,
            profiles: {
              client: material.sharedProfiles.client.modules,
              server: material.sharedProfiles.server.modules,
            },
            externalLinks: material.externalLinks,
            crossHostLinks: material.crossHostLinks,
          }),
        ) as JsonValue,
        confirmation: { required: false as const },
        diagnostics: [],
      };
    },
    async releasePrepared(value: JsonValue) {
      live.delete(preparationOf(value));
    },
    async prepareTemplateFills(
      fills: readonly SourceTargetTemplateSetEntryV1[],
      snapshot: SourceTargetSnapshotV1,
      {
        draft,
        tool,
      }: {
        readonly draft?: readonly TargetSourceFileV1[];
        readonly tool: "application_write" | "catalog-instance-create-set";
      },
    ) {
      if (snapshot.basis.kind !== "program")
        throw new TypeError("Program template fills need a program basis");
      const expectedHead = snapshot.basis.intent === "update" ? snapshot.basis.head : null;
      const drafted =
        draft === undefined ? undefined : new Map(draft.map((file) => [file.path, file.source]));
      const entries: ProgramTemplateSetEntryV1[] = [];
      for (const [index, request] of fills.entries()) {
        try {
          entries.push(templateSetEntry(request, snapshot, drafted));
        } catch (error) {
          if (!(error instanceof PlacementRefusal)) throw error;
          return {
            kind: "refused" as const,
            diagnostics: [
              tool !== "catalog-instance-create-set"
                ? error.diagnostic
                : Object.freeze({
                    ...error.diagnostic,
                    message: `Template fill ${index}: ${error.diagnostic.message}`,
                  }),
            ],
          };
        }
      }
      let preparation:
        | Awaited<ReturnType<ProgramService["prepareTemplateFillSet"]>>
        | Awaited<ReturnType<ProgramService["applyTemplateFillSet"]>>;
      try {
        refuseCatalogStubCreateV1(() => input.service.libraryTemplates(), fills);
        // The basis: the dirty draft (applied, never prepared), else the settled head, else the
        // synthesized entry of a program without one (prepared as its creation, in the program's
        // memory store when the create basis is ephemeral).
        // A clean draft of a program without a settled head holds no source: it starts from the entry.
        preparation =
          draft !== undefined
            ? await input.service.applyTemplateFillSet({
                programId,
                expectedHead,
                source:
                  draft.length === 0 && expectedHead === null ? entrySource(programId) : draft,
                fills: entries,
              })
            : expectedHead !== null
              ? await input.service.prepareTemplateFillSet({
                  programId,
                  expectedHead,
                  fills: entries,
                })
              : await input.service.prepareTemplateFillSet({
                  programId,
                  expectedHead,
                  source: entrySource(programId),
                  fills: entries,
                  ...(snapshot.basis.intent === "create" &&
                  snapshot.basis.persistence === "ephemeral"
                    ? { persistence: "ephemeral" as const }
                    : {}),
                });
      } catch (error) {
        if (error instanceof TemplateFillRequestError)
          return { kind: "refused" as const, diagnostics: [requestRefusal(tool, error)] };
        throw error;
      }
      if (preparation.kind === "held") {
        const at =
          "fill" in preparation && tool === "catalog-instance-create-set"
            ? ` (template fill ${preparation.fill})`
            : "";
        return {
          kind: "refused" as const,
          diagnostics: preparation.missing.map((slot) =>
            userDiagnostic(
              "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
              `Template slot ${slot}${at} is required and has no fill; nothing was placed or saved`,
              "supply-template-slot",
              { slot },
            ),
          ),
        };
      }
      if (preparation.kind === "refused")
        return { kind: "refused" as const, diagnostics: preparation.diagnostics };
      const templates = preparation.fills.map(templateOutcome);
      // A program without a head starts from its synthesized entry, which the caller never held:
      // a changed module absent from the source the call started from was created by the call. A
      // removed module has no text to show.
      const held = new Set((draft ?? snapshot.files).map((file) => file.path));
      const written =
        preparation.kind === "applied" ? preparation.files : preparation.prepared.material.modules;
      const modules = preparation.modules.map((row) =>
        held.has(row.path) || row.change === "created" || row.change === "removed"
          ? row
          : {
              path: row.path,
              change: "created" as const,
              ...nfModuleTextV1(written.find((file) => file.path === row.path)!.source),
            },
      );
      if (preparation.kind === "applied")
        return { kind: "drafted" as const, files: preparation.files, templates, modules };
      const data = {
        preparationId: globalThis.crypto.randomUUID(),
        prepared: preparation.prepared,
      };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, preparation.prepared);
      return {
        kind: "prepared" as const,
        plan: JSON.parse(encoded) as JsonValue,
        templates,
        modules,
      };
    },
    async prepareInstanceUpdate(
      query: SourceTargetCatalogUpdateQueryV1,
      snapshot: SourceTargetSnapshotV1,
    ) {
      if (snapshot.basis.kind !== "program" || snapshot.basis.intent !== "update")
        return {
          kind: "refused" as const,
          diagnostics: [
            userDiagnostic(
              "KST_PROGRAM_HEAD_CONFLICT",
              "Catalog updates require a saved program",
              "refresh-program-head",
              { reason: "missing", programId, currentHead: null },
            ),
          ],
        };
      const misplaced = verifyInstanceUpdatePlacements(query, snapshot);
      if (misplaced.length > 0) return { kind: "refused" as const, diagnostics: misplaced };
      const prepared = await input.service.prepareInstanceUpdate({
        programId,
        expectedHead: snapshot.basis.head,
        query,
      });
      if (prepared.kind === "refused")
        return { kind: "refused" as const, diagnostics: prepared.diagnostics };
      const data = {
        preparationId: globalThis.crypto.randomUUID(),
        prepared: prepared.prepared,
      };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, prepared.prepared);
      return {
        kind: "prepared" as const,
        plan: JSON.parse(encoded) as JsonValue,
        modules: prepared.modules,
        ...(prepared.dropped === undefined ? {} : { dropped: prepared.dropped }),
      };
    },
    async prepareBatch(given: ApplicationBatchV1, snapshot: SourceTargetSnapshotV1) {
      if (snapshot.basis.kind !== "program" || snapshot.basis.intent !== "update")
        return {
          kind: "refused" as const,
          diagnostics: [
            userDiagnostic(
              "KST_PROGRAM_HEAD_CONFLICT",
              "A batch requires a saved program",
              "refresh-program-head",
              {
                reason: "missing",
                programId,
                currentHead: null,
              },
            ),
          ],
        };
      const placed = resolveBatchPlacements(given, snapshot);
      if (placed.kind === "refused") return placed;
      const batch = placed.batch;
      const prepared = await input.service.prepareBatch({
        programId,
        expectedHead: snapshot.basis.head,
        batch,
      });
      if (prepared.kind === "refused")
        return {
          kind: "refused" as const,
          diagnostics: prepared.diagnostics,
          ...(prepared.entries === undefined ? {} : { entries: prepared.entries }),
        };
      if (prepared.kind === "unchanged")
        return {
          kind: "unchanged" as const,
          ...(prepared.entries === undefined ? {} : { entries: prepared.entries }),
        };
      const data = {
        preparationId: globalThis.crypto.randomUUID(),
        prepared: prepared.prepared,
      };
      const encoded = canonicalJson(data);
      live.set(data.preparationId, prepared.prepared);
      return {
        kind: "prepared" as const,
        plan: JSON.parse(encoded) as JsonValue,
        modules: prepared.modules,
        entries: prepared.entries,
      };
    },
    async instances(
      query: SourceTargetCatalogInstanceQueryV1,
      snapshot: SourceTargetSnapshotV1,
      draft?: readonly TargetSourceFileV1[],
    ): Promise<SourceTargetCatalogInstanceResultV1> {
      if (snapshot.basis.kind !== "program")
        throw new TypeError("Program instances need a program basis");
      const expectedHead = snapshot.basis.intent === "update" ? snapshot.basis.head : null;
      const source = draft ?? (expectedHead === null ? entrySource(programId) : undefined);
      const catalog = await input.service.templateCatalog({
        programId,
        expectedHead,
        ...(source === undefined ? {} : { source }),
      });
      if ("kind" in catalog) return { kind: "refused" as const, diagnostics: catalog.diagnostics };
      const result = catalog.instances(query);
      if (result.kind !== "planned") return result;
      // A marker change or removal returns text that may name rewritten records.
      const { nf, ...planned } = result;
      await input.service.writeCatalogRecords(programId, nf);
      return planned;
    },
    async templates(
      query: SourceTargetAdapterTemplateQueryV1,
      snapshot: SourceTargetSnapshotV1,
      draft?: readonly TargetSourceFileV1[],
    ): Promise<SourceTargetTemplateResultV1> {
      if (snapshot.basis.kind !== "program")
        throw new TypeError("Program templates need a program basis");
      // The same basis a fill takes: the dirty draft, else the saved head, else the synthesized
      // entry a program without one would be created from.
      const expectedHead = snapshot.basis.intent === "update" ? snapshot.basis.head : null;
      const source = draft ?? (expectedHead === null ? entrySource(programId) : undefined);
      const basis = { programId, expectedHead, ...(source === undefined ? {} : { source }) };
      if (query.kind === "list") {
        const listed = await input.service.listTemplates(basis);
        return listed.kind === "refused"
          ? { kind: "refused", diagnostics: listed.diagnostics }
          : {
              kind: "listed",
              templates: listed.templates,
              blueprints: listed.blueprints,
              diagnostics: listed.diagnostics,
            };
      }
      if (query.kind === "read-blueprint") {
        const catalog = await input.service.templateCatalog(basis);
        const read =
          "kind" in catalog ? catalog : await catalog.readBlueprint(query.blueprint, query.params);
        return read.kind === "refused"
          ? { kind: "refused", diagnostics: read.diagnostics }
          : {
              kind: "blueprint",
              blueprint: read.blueprint,
              description: read.description,
              params: read.params,
              parts: read.parts,
              targets: read.targets,
              diagnostics: read.diagnostics,
            };
      }
      try {
        const read = await input.service.readTemplate({
          ...basis,
          template: query.template,
          fills: query.fills as Readonly<Record<string, ProgramTemplateFillValueV1>>,
        });
        return read.kind === "refused"
          ? { kind: "refused", diagnostics: read.diagnostics }
          : {
              kind: "read",
              template: read.template,
              description: read.description,
              slots: read.slots,
              diagnostics: read.diagnostics,
              ...(read.collection === undefined ? {} : { collection: read.collection }),
              ...(read.page === undefined ? {} : { page: read.page }),
            };
      } catch (error) {
        if (error instanceof TemplateFillRequestError)
          return { kind: "refused", diagnostics: [requestRefusal("template_read", error)] };
        throw error;
      }
    },
  });
}

/**
 * The program source basis a program's page observations are current against,
 * from its source target: the roster basis of the saved head revision in the current application
 * context (its `sourceId`). Null before the first save: no page observation is current then.
 */
export async function programObservationCurrentBasisV1(
  adapter: Pick<SourceTargetAdapterV1, "snapshot">,
): Promise<ProgramObservationSourceBasisV1 | null> {
  const roster = (await adapter.snapshot()).roster;
  if (roster.revision !== 2) throw new TypeError("Program source target observed a project roster");
  const { revisionId } = roster.basis;
  return revisionId === null ? null : Object.freeze({ ...roster.basis, revisionId });
}
