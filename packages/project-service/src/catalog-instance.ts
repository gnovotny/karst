/** Source-owned catalog correspondence. All mutations return ordinary source candidates. */
import type { FieldSpec, RoutingConfigurationV1, TemplatePrivateNamesV1 } from "@karst/nf-core";
import type {
  SourceTargetCatalogAppendV1,
  SourceTargetCatalogRemovalEdgeV1,
  SourceTargetCatalogRemovalKeptModuleV1,
  SourceTargetCatalogRemovalV1,
  SourceTargetTemplateFillsV1,
  SourceTargetUpdateFillsV1,
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateRefV1,
} from "@karst/authoring-surface/source-target-contract";
import type { CatalogSourceCorrespondenceV1, CatalogSourceSiteV1 } from "@karst/atlas";
import { reuseAssertEnabled, workCount, workUnobserved } from "@karst/crypto/work";
import {
  applyNfOperationsV1,
  applyNfOperationTreesV1,
  nfFileRoutePageRowsV1,
  nfRouteLinkPathsV1,
  nfRouteNavLinkOperationsV1,
  nfRouteNavV1,
  nfRouteParentsV1,
  nfRouteOfComponentV1,
  routeFullPathV1,
  routeMatchPathV1,
  startNfOperationsV1,
  uniqueNfJsxReferenceV1,
  type NfChangedModuleV1,
  type NfInstanceNodePairV1,
  type NfOperationsInputV1,
  type NfOperationsOutcomeV1,
  type NfOperationTreesOutcomeV1,
  type NfWorkingBatchV1,
  type NfOperationV1,
  type NfNodeHandleV1,
  type NfPlacementV1,
} from "@karst/nf-transform/nf-operations";
import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  parseApplicationNodeIdV1,
  type ApplicationUnlinkedReasonV1,
} from "@karst/authoring-surface/application-projection-contract";
import { hashCanonicalId } from "@karst/crypto";
import {
  catalogSlotAtV1,
  mergeCatalogInstanceMembersV1,
  type CatalogRestoredFieldsV1,
  type CatalogInstanceMergedV1,
  type CatalogMemberMergeV1,
  type CatalogMergeConflictV1,
} from "./catalog-instance-merge.js";
import {
  enumEntriesWidenedV1,
  enumFieldValuesChangedV1,
  enumFieldWidenedV1,
  enumValuesChangedV1,
} from "./enum-widening.js";
import { distinctLinkLabelsV1, pageLinkLabelsV1 } from "./page-link-labels.js";
import {
  instanceCodeProjectionV1,
  instanceDeclarationProjectionV1,
  instanceMemberPlaceholderV1,
  nativeTargetAtV1,
  nativeTargetKeyV1,
  withFilledTemplateInstanceV1,
  verifyCatalogInstanceMarkersV1,
  areaJsdocLinesV1,
  printCommentBasisOf,
  printModule,
  referenceSites,
  fillTemplate,
  filledTemplateInstanceModuleV1,
  filledTemplateMemberOperandV1,
  placeFilledTemplate,
  filledTemplateRootMountOperandV1,
  templateDeclarationStateSitesV1,
  collectionStatementFromNode,
  templateCollectionTitleSlotV1,
  templateStoredInertFillsDroppedV1,
  authenticatedAuthoredSourceTextOf,
  issuedNormalizationOfV1,
  TemplateFillRequestError,
  NormalizeError,
  type TemplateFillOptions,
  type TemplateNodeMapEntryV1,
  type TemplateStateSiteV1,
  type FilledTemplate,
  type FilledTemplatePlacement,
  type NormFile,
  type TemplateFillImport,
  type TemplateFillValue,
  type TemplateSlotTable,
  catalogRecordsOfModulesV1,
  isPageShellV1,
} from "@karst/nf-transform";
import {
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  catalogItemTemplateV1,
  catalogRecordMarkersNamingV1,
  declarationLocalNames,
  declarationNameV1 as declarationName,
  exportedDeclarationLocalNameV1,
  instanceMetadataV1,
  instanceRecordAtomsV1,
  forEachChild,
  instanceRecordFromNodeV1,
  makeNode,
  mapChildren,
  moduleBindingsV1,
  moduleCodeStatementsV1,
  moduleStatements,
  nodeAtPath,
  projectPathSet,
  resolutionCacheV1,
  resolveBindingV1,
  resolveExportV1,
  someChild,
  routeImportBindingV1,
  withAssemblyRecordV1,
  withInstanceMetadataV1,
  type AssemblyPartStateV1,
  type AssemblyPartV1,
  type AssemblyRecordV1,
  type CatalogRecordV1,
  type DeclNode,
  type InstanceRecordV1,
  type JsonValue,
  type NormNode,
  type ResolvedValueV1,
} from "@karst/nf-core";
import {
  Assembly,
  StrLit,
  ImportDecl,
  Instance,
  InstanceMember,
  NamespaceImportDecl,
  SideEffectImport,
  TypeAliasDecl,
  InterfaceDecl,
  Element,
  Attr,
  ComponentDecl,
  RouterActionDeclaration,
  RouterQueryDeclaration,
} from "@karst/nf-core/nodes";
import {
  catalogTemplateVersionV1,
  LIBRARY_SHOWN_TEXT_PROPS_V1,
  LIBRARY_TEMPLATE_ICONS_V1,
  libraryPageListsReleasedV1,
  libraryPassedV1,
  libraryPassesThroughV1,
  libraryTemplateSlotFillCompletedV1,
  libraryTemplateTableJsonV1,
  type LibraryRowsSourceV1,
} from "./library-templates.js";
import {
  blueprintBorrowDiagnosticV1,
  blueprintBorrowRefusalV1,
  blueprintPartOffRefusalV1,
  blueprintCollectionOfV1,
  blueprintBorrowedCollectionV1,
  blueprintDeclaredCollectionV1,
  blueprintDeclaredFieldKindsV1,
  blueprintFieldCandidatesDiagnosticV1,
  blueprintFieldKindRefusalV1,
  blueprintDeclaredParamsV1,
  blueprintRequiredUnaskedRefusalV1,
  blueprintRemovedFieldRefusalV1,
  blueprintFieldOrderRefusalV1,
  blueprintPartPlacementKindV1,
  blueprintRequestFillsV1,
  blueprintSharedSlotsV1,
  expandBlueprintV1,
  type BlueprintPlacementKindV1,
  type BlueprintRawFillsV1,
  type BlueprintRawPartV1,
} from "./catalog-blueprint.js";
import { COMPONENT_MODULE_DIRECTORY_V1 } from "@karst/authoring-surface/generated-paths";
import {
  filePageOfRootV1,
  filePageRoutePathV1,
  filePageTargetV1,
  type AssemblyPagePartV1,
} from "./file-page-placement.js";
import type { LibraryBlueprintRecordV1 } from "./blueprints.gen.js";
import {
  applicationAreaDeletePlanV1,
  type ApplicationAreaDeletePlanV1,
} from "./application-area-delete.js";
import type { ApplicationBatchFactsV1 } from "./application-write.js";
import { rewriteParamsV1 } from "./application-write-rewrite.js";
import { canonicalJson } from "./atomic-store.js";
import { nfRefusalSitesV1, type NfOperationsRunV1 } from "./project-nf-authoring.js";

export interface CatalogInstanceStatusV1 {
  readonly integrity: "clean" | "diverged";
  readonly item: "resolved" | "missing" | "version-unavailable";
  readonly upgrade: "none" | "available";
}
interface CatalogInstanceMemberV1 {
  readonly key: string;
  readonly use: number;
  readonly path: string;
  readonly name: string;
}
/** A part's recorded state, or `missing`: the record lists it `present` and no template instance carries it. */
type CatalogAssemblyPartStateV1 = AssemblyPartStateV1 | "missing";
/**
 * A member's backlink. `record` is `missing` when no module of the source
 * owner holds the assembly record it names.
 */
export interface CatalogInstanceAssemblyV1 {
  readonly id: string;
  /** This instance's part key. */
  readonly part: string;
  readonly record?: "missing";
}
/** An assembly as its record and the part roots that name it read. */
export interface CatalogAssemblyV1 {
  readonly id: string;
  /** The module that holds the record. */
  readonly path: string;
  readonly blueprint: { readonly name: string; readonly version: string };
  readonly params: Readonly<Record<string, JsonValue>>;
  /** Text cannot change a record, so a held record is always `clean`. */
  readonly integrity: "clean";
  /** `available` when the library's blueprint or a present part's pinned template has another version. */
  readonly upgrade: "none" | "available";
  readonly parts: Readonly<
    Record<
      string,
      {
        readonly state: CatalogAssemblyPartStateV1;
        readonly instance?: string;
        readonly placement?: Readonly<Record<string, JsonValue>>;
      }
    >
  >;
  readonly borrowed: Readonly<Record<string, string>>;
}
export interface CatalogInstanceSummaryV1 {
  readonly id: string;
  readonly item: string;
  readonly path: string;
  readonly name: string;
  readonly status: CatalogInstanceStatusV1;
  readonly assembly?: CatalogInstanceAssemblyV1;
}
/** A module-level declaration a template instance owns: its root or a listed member. */
export interface CatalogOwnedDeclarationV1 {
  readonly instance: string;
  readonly path: string;
  readonly name: string;
  /** The declaration's statement index in its module. */
  readonly index: number;
}
export interface CatalogInstanceDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, JsonValue>> };
}
/**
 * Template-instance queries address one instance; assembly queries address the assembly record by
 * its own id. An instance `update` changes that instance only: `upgrade` moves its own template
 * pins, and on a member its fills are recorded as overrides. `override` lets a member's fills
 * change a slot that a parameter other parts also read feeds (KST_ASSEMBLY_SHARED_PARAM_SLOT). An update or an assembly
 * update with `append` takes nothing else and is planned as the change it lowers to (`appended`).
 */
export type CatalogInstanceQueryV1 =
  | { readonly kind: "list" }
  | { readonly kind: "read"; readonly id: string }
  | { readonly kind: "detach"; readonly id: string }
  | {
      readonly kind: "update";
      readonly id: string;
      readonly fills?: SourceTargetUpdateFillsV1;
      readonly override?: boolean;
      readonly append?: CatalogAppendV1;
      readonly enumChanges?: readonly CatalogEnumChangeV1[];
      readonly repair?:
        | { readonly kind: "rebind"; readonly item: string }
        | { readonly kind: "replace"; readonly discardEdits: true }
        | { readonly kind: "upgrade"; readonly versions: "current" };
    }
  /**
   * An assembly's `params` leave out entries naming fields its collection's declaration no longer
   * holds (`assemblyOf`); `recorded` (the planner's own reads) gives them as the record stores them.
   */
  | { readonly kind: "assembly-list"; readonly recorded?: true }
  | { readonly kind: "assembly-read"; readonly id: string; readonly recorded?: true }
  /**
   * Parameter values merged over the recorded ones, placements of parts the update turns on, adds or
   * replaces, and `keep` or `take` per conflicting `<part>:<address>`. `upgrade` moves the blueprint
   * and every part to the current versions and takes them too. `skip` leaves a missing part out of
   * later updates; `recreate` restores a missing or skipped part from accepted history and takes
   * `placements` and `resolutions` for that part. `replace` restores a record no module holds, as
   * accepted history last holds it, and takes nothing else.
   * `partFills` (host callers) gives new fills for present parts
   * the update keeps, by part key, recorded as each part's overrides against the expansion at the
   * new parameters; it goes with no repair. `replan` (set for a batch's field adds, by the batch or
   * a host) names present parts the update plans again though their raw input is unchanged, so the
   * lists and slots each plan derives from the schema are derived from the candidate the batch's
   * earlier entries leave. Such a part whose hand edits that plan cannot keep is left as it is and
   * reported (`CatalogReplannedPartV1`); alone, outside a batch, the update refuses on it.
   */
  | {
      readonly kind: "assembly-update";
      readonly id: string;
      readonly params?: Readonly<Record<string, JsonValue>>;
      readonly placements?: Readonly<Record<string, FilledTemplatePlacement>>;
      readonly resolutions?: Readonly<Record<string, "keep" | "take">>;
      readonly partFills?: Readonly<Record<string, CatalogAssemblyPartFillsV1>>;
      readonly replan?: readonly string[];
      readonly append?: CatalogAppendV1;
      readonly enumChanges?: readonly CatalogEnumChangeV1[];
      /**
       * Fields a source edit removed from a collection's declaration that the update's `fields`
       * give again and puts back (only a field add's lowering sets it: the field add names them);
       * an update that gives such a field without it refuses (`blueprintRemovedFieldRefusalV1`).
       */
      readonly restores?: readonly CatalogEnumChangeV1[];
      readonly repair?:
        | { readonly kind: "upgrade"; readonly versions: "current" }
        | { readonly kind: "skip"; readonly part: string }
        | { readonly kind: "recreate"; readonly part: string }
        | { readonly kind: "replace" };
    }
  /** Without `part`, removes the record and every part's backlink; with it, only that part's. */
  | { readonly kind: "assembly-detach"; readonly id: string; readonly part?: string }
  /**
   * Removal: an instance's code goes, or every present part's
   * and the assembly record. A collection stays unless `collections: "remove"`. `edges` are the
   * application projection's edges at the basis, which the adapter derives: the collection check
   * and `deadLinks` read them. Planned as `planned` with the `removal` report.
   */
  | {
      readonly kind: "remove";
      readonly id: string;
      readonly collections?: "remove";
      readonly edges: readonly CatalogRemovalEdgeV1[];
    }
  | {
      readonly kind: "assembly-remove";
      readonly id: string;
      readonly collections?: "remove";
      readonly edges: readonly CatalogRemovalEdgeV1[];
    };
/**
 * An enum field whose declared values an update may rename or remove (`enumChanges`, which only a
 * field add's lowering sets): the field add checked the change and writes every list holding the
 * values, so the update's collection guard admits it as it admits added values.
 */
export interface CatalogEnumChangeV1 {
  readonly collection: string;
  readonly field: string;
}
/** Removal's edges, kept modules and report are the tool contract's. */
export type CatalogRemovalEdgeV1 = SourceTargetCatalogRemovalEdgeV1;
export type CatalogRemovalKeptModuleV1 = SourceTargetCatalogRemovalKeptModuleV1;
export type CatalogRemovalV1 = SourceTargetCatalogRemovalV1;
/** An update's `append`, as the tool contract owns it. */
/**
 * An update's `append`: the tool's children of a child-list slot, or, for a host, `items` added
 * after the recorded items of a literal list slot (one whose rows are array items, such as
 * AppShellNav's `items`).
 */
export type CatalogAppendV1 =
  | SourceTargetCatalogAppendV1
  | {
      readonly template: SourceTargetCatalogAppendV1["template"];
      readonly slot: string;
      readonly items: readonly JsonValue[];
    };
/**
 * New fills for one part, in its assembly's update. `fills` replaces whole root slots, as the
 * part's own update does, and `override` is that update's. `at` gives
 * values at override addresses inside the part
 * (`root/<slot>`, `<child key>/<slot>`): each is written into the part as the update's parameters
 * and its kept overrides leave it, so every other slot keeps the value derived there.
 */
type CatalogAssemblyPartFillsV1 =
  | { readonly fills: SourceTargetUpdateFillsV1; readonly override?: boolean }
  | { readonly at: Readonly<Record<string, SourceTargetTemplateFillValueV1>> };
export type CatalogInstanceResultV1 =
  | { readonly kind: "listed"; readonly instances: readonly CatalogInstanceSummaryV1[] }
  | {
      readonly kind: "read";
      readonly instance: {
        readonly record: InstanceRecordV1;
        readonly root: { readonly path: string; readonly name: string };
        readonly members: readonly CatalogInstanceMemberV1[];
        readonly status: CatalogInstanceStatusV1;
        readonly assembly?: CatalogInstanceAssemblyV1;
      };
    }
  | { readonly kind: "assemblies"; readonly assemblies: readonly CatalogAssemblyV1[] }
  | { readonly kind: "assembly"; readonly assembly: CatalogAssemblyV1 }
  | {
      readonly kind: "planned";
      readonly basis: string;
      readonly files: readonly { readonly path: string; readonly source: string }[];
      /** The NF `files` print: its catalog records are stored before the text is returned. */
      readonly nf: readonly NormNode[];
      /** Modules the plan removes (a page part turned off; a record-only assembly module detached). */
      readonly removed?: readonly string[];
      /** A part's own detach: the assembly whose record the same plan lists it `detached` in. */
      readonly assembly?: { readonly id: string; readonly part: string };
      readonly operations?: readonly NfOperationV1[];
      readonly verification?: "trusted" | "checked" | "direct" | "none";
      readonly sourceRelation?: CatalogSourceCorrespondenceV1;
      /** An assembly update: the override addresses of each part it turned off, which went with its record. */
      readonly dropped?: Readonly<Record<string, readonly string[]>>;
      /** The diverged instances the update merged with their hand edits, and what each kept. */
      readonly merged?: readonly CatalogInstanceMergedV1[];
      /** The recorded children the update's sent child lists left out, which it removed. */
      readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
      /** The recorded field lists the update left fields out of that the collection no longer declares. */
      readonly stale?: readonly CatalogStaleFieldsV1[];
      /** The fields the update put back in a declaration a hand edit removed them from. */
      readonly restored?: readonly CatalogRestoredFieldsRowV1[];
      readonly removal?: CatalogRemovalV1;
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly CatalogInstanceDiagnosticV1[] };
/**
 * One entry of a batch: the operations of
 * a host `nf-edit`, a template-instance update or an assembly update, the updates without a
 * repair, the operations an area or member entry lowered to (`area`), or one removal run
 * (`removal`). Every entry names nodes of the basis.
 */
export type CatalogBatchEntryV1 =
  | { readonly kind: "nf-edit"; readonly operations: readonly NfOperationV1[] }
  | { readonly kind: "area"; readonly operations: readonly NfOperationV1[] }
  | (Omit<Extract<CatalogInstanceQueryV1, { readonly kind: "update" }>, "repair"> & {
      /**
       * `skip`: where the update cannot keep the instance's hand edits (they conflict with it, a
       * member is deleted, or a comment has no place), the entry changes nothing and reports the refusal.
       */
      readonly conflicts?: "skip";
    })
  | Omit<Extract<CatalogInstanceQueryV1, { readonly kind: "assembly-update" }>, "repair">
  | CatalogBatchRemovalV1
  | CatalogBatchCreateV1;
/**
 * One create of a batch: `plan` fills and places it on `files`, the
 * candidate the entries before it leave, and gives its operations, which name its own code by
 * batch alias and other code by name, each placement into code that existed before it, named
 * by `what` in a refusal, and the template instances it creates. With `links` it plans again with
 * the menu items of pages later creates of the batch add to its navigation (`CatalogCreateLinksV1`),
 * or gives undefined when its fills cannot take them. A plan that is `late` takes content that
 * reads what later entries make: it plans again on the same candidate with `late`, the candidate
 * after the last entry (`lateCreates`).
 */
interface CatalogBatchCreateV1 {
  readonly kind: "create";
  readonly plan: (
    files: readonly NormFile[],
    links?: CatalogCreateLinksV1,
    late?: readonly NormFile[],
  ) =>
    | {
        readonly operations: readonly NfOperationV1[];
        readonly placements: readonly {
          readonly what: string;
          readonly placement: FilledTemplatePlacement;
        }[];
        readonly instances: readonly string[];
        readonly late?: true;
      }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>
    | undefined;
}
/**
 * The menu items a created navigation instance takes in its own fills:
 * its one array of `{ label, href }` items, at `path` (slot ids, through child templates, and a
 * child list's item position), becomes `items`: its recorded items, then the new ones.
 */
export interface CatalogCreateLinksV1 {
  readonly path: readonly (string | number)[];
  readonly items: readonly Readonly<Record<string, JsonValue>>[];
}
/**
 * A page a save links (`pageLinkSteps`): a `route.create` that carries a link, or under file
 * pages a page file the save creates, found by its route file.
 */
type LinkedPage = Extract<NfOperationV1, { kind: "route.create" }> | { readonly file: string };
/** A batch create as planned: its entry, its step's position among the code steps, its operations, the candidate it planned on, the instances it creates, and its plan; `late` when it plans again after the last entry. */
interface CreateStep {
  readonly index: number;
  readonly position: number;
  readonly operations: readonly NfOperationV1[];
  readonly files: readonly NormFile[];
  readonly instances: readonly string[];
  readonly plan: CatalogBatchCreateV1["plan"];
  readonly late?: true;
}
/**
 * One removal run of a batch: the template instances and
 * assemblies it removes, as a routed `instance.remove` and `assembly.remove` remove
 * each, and hand-written module declarations that go with them, by basis statement handle.
 * `edges` are the application projection's edges at the basis. An `area.delete` names its `area`
 * instead, with the projection facts of the basis its members are read from
 * (`applicationAreaDeletePlanV1`).
 */
export interface CatalogBatchRemovalV1 {
  readonly kind: "removal";
  readonly instances: readonly string[];
  readonly assemblies: readonly string[];
  readonly declarations?: readonly NfNodeHandleV1[];
  readonly collections?: "remove";
  readonly edges: readonly CatalogRemovalEdgeV1[];
  readonly area?: { readonly slug: string; readonly facts: ApplicationBatchFactsV1 };
}
/**
 * What an assembly update did with a present part its `replan` names: planned again (`written`),
 * turned off by the update's parameters (`removed`), or left as it is because planning it again
 * cannot keep its hand edits (`blocked`, with that refusal), as an update sent with
 * `conflicts: "skip"` leaves its instance.
 */
export type CatalogReplannedPartV1 =
  | { readonly part: string; readonly id: string; readonly outcome: "written" | "removed" }
  | {
      readonly part: string;
      readonly id: string;
      readonly outcome: "blocked";
      readonly conflict: CatalogInstanceDiagnosticV1;
    };
/**
 * A batch's plan: one NF batch for every entry that changes a module, the area entries' operations
 * first, then the others' in entry order. `entries` is in the order given. A changed entry's `at`
 * is the index of its first operation in `operations`; an entry that changes no module contributes
 * none. A removal entry reports what it removed (`removal`). The plan holds no printed source
 * beyond its printed run (`printed`). `unchanged`: no entry changes one. A refusal names the
 * indexes of the entries it belongs to; none when it is the basis's.
 */
export type CatalogBatchResultV1 =
  | {
      readonly kind: "planned";
      readonly basis: string;
      readonly operations: readonly NfOperationV1[];
      /** The plan's printed run of `operations`, which the executor's authority run takes when it applies the same input. */
      readonly printed?: NfOperationsRunV1;
      readonly sourceRelation: CatalogSourceCorrespondenceV1;
      /** The entry each operation of `operations` belongs to. */
      readonly owners: readonly number[];
      readonly entries: readonly (
        | {
            readonly changed: false;
            /** An update with `conflicts: "skip"` that could not keep the hand edits: its refusal. */
            readonly conflict?: CatalogInstanceDiagnosticV1;
            /** An assembly update's `replan` parts, each with what the update did there. */
            readonly replanned?: readonly CatalogReplannedPartV1[];
          }
        | {
            readonly changed: true;
            readonly at: number;
            readonly dropped?: Readonly<Record<string, readonly string[]>>;
            /** The diverged instances its update merged with their hand edits, and what each kept. */
            readonly merged?: readonly CatalogInstanceMergedV1[];
            /** The recorded children its update's sent child lists left out, which it removed. */
            readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
            /** The recorded field lists its update left fields out of that the collection no longer declares. */
            readonly stale?: readonly CatalogStaleFieldsV1[];
            /** The fields its update put back in a declaration a hand edit removed them from. */
            readonly restored?: readonly CatalogRestoredFieldsRowV1[];
            /** An assembly update's `replan` parts, each with what the update did there. */
            readonly replanned?: readonly CatalogReplannedPartV1[];
            readonly removal?: CatalogRemovalV1;
            /** Under file pages, the static page files the entry creates that no navigation links, by full path. */
            readonly unlinked?: readonly string[];
            /** Why no navigation took each static page the entry creates that no layout's menu takes, by full path. */
            readonly unlinkedReason?: Readonly<Record<string, ApplicationUnlinkedReasonV1>>;
          }
      )[];
      /** The plan's state after its last entry, which a plan of its entries and more continues; none for one entry applied as the final run. */
      readonly fold?: CatalogBatchFoldV1;
    }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly CatalogInstanceDiagnosticV1[];
      readonly entries: readonly number[];
    };
/**
 * A batch plan's state after its last entry, before its final pass (`batchRun`): the working batch
 * its entries' operations applied to, which nothing applies to again (a plan forks it), and what
 * each entry planned. A plan on the same basis whose first `count` entries are these continues it
 * when no later entry is an area entry or a removal (`chained-call-preparation.md` §2.2).
 */
export interface CatalogBatchFoldV1 {
  readonly count: number;
  readonly working: NfWorkingBatchV1;
  /** The candidate after the last entry. */
  readonly files: readonly NormFile[];
  readonly areaSteps: readonly Step[];
  readonly areaOwners: readonly number[];
  readonly steps: readonly Step[];
  readonly stepOwners: readonly number[];
  /** Each updated instance's step, by its position in `steps`, which a later update of it replaces. */
  readonly chained: ReadonlyMap<string, number>;
  readonly outcomes: readonly BatchOutcome[];
  readonly creates: readonly CreateStep[];
  readonly removals: readonly { readonly index: number; readonly built: RemovalSteps }[];
  /** The entries whose checks read the others (`entryConflict`), with the candidate each planned on. */
  readonly checks: readonly {
    readonly index: number;
    readonly planned: PlannedChecks;
    readonly files: readonly NormFile[];
  }[];
  /**
   * The created modules of the plan's printed final run, which a continuing plan's final run takes
   * for a module it leaves equal (`NfWorkingBatchV1.finish`); none when that run was trees.
   */
  readonly printed?: readonly NfChangedModuleV1[];
}
/** What a batch entry did, by its first step (`batchRun`). */
type BatchOutcome =
  | {
      readonly changed: false;
      readonly conflict?: CatalogInstanceDiagnosticV1;
      readonly replanned?: readonly CatalogReplannedPartV1[];
    }
  | {
      readonly changed: true;
      readonly area: boolean;
      readonly step: number;
      readonly dropped: Readonly<Record<string, readonly string[]>>;
      /** The diverged instances its update merged with their hand edits. */
      readonly merged?: readonly CatalogInstanceMergedV1[];
      readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
      readonly stale?: readonly CatalogStaleFieldsV1[];
      readonly restored?: readonly CatalogRestoredFieldsRowV1[];
      readonly replanned?: readonly CatalogReplannedPartV1[];
    };
/** What an entry's checks against the other entries read of its plan (`entryConflict`). */
interface PlannedChecks {
  readonly entry: Exclude<CatalogBatchEntryV1, { readonly kind: "area" }>;
  readonly removal?: RemovalSteps;
  readonly placed?: readonly {
    readonly part: string;
    readonly placement: FilledTemplatePlacement;
  }[];
}
interface CatalogItemV1 {
  readonly version: string;
  readonly table: TemplateSlotTable;
}
/**
 * An assembly part an assembly update creates (a toggle turned on): the
 * adapter fills, names, specializes, type-checks and marks it against `files`, the candidate so
 * far, and returns the placement its operations take. Without `placement` a page part goes to its
 * default route in a new module.
 */
export interface CatalogPartPlacementRequestV1 {
  readonly files: readonly NormFile[];
  readonly template: string;
  /** Raw expansion fills in request form, with the derived child keys and no pins. */
  readonly fills: SourceTargetTemplateFillsV1;
  readonly placement: FilledTemplatePlacement | undefined;
  readonly instanceKey: string;
  /** The part root's backlink. */
  readonly assembly: { readonly id: string; readonly part: string };
  /** The part's page writes no `info.list` (`BlueprintRawPartV1.unlisted`). */
  readonly unlisted?: true;
  /** A recreated part: the root, member and private names accepted history holds. */
  readonly name?: string;
  readonly memberNames?: readonly {
    readonly key: string;
    readonly use: number;
    readonly name: string;
  }[];
  readonly privateNames?: TemplatePrivateNamesV1;
}
export type CatalogPartPlacementResultV1 =
  | {
      readonly kind: "placed";
      readonly fill: FilledTemplate;
      readonly placement: FilledTemplatePlacement;
      /** The placement's file is an untouched starter placeholder, which the part's page replaces. */
      readonly replaces?: true;
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly CatalogInstanceDiagnosticV1[] };
export type CatalogItemResolverV1 = (item: string) => CatalogItemV1 | undefined;
/**
 * What `recreate` or an assembly record's `replace` looks for in accepted history. A revision is a
 * candidate when one of its module sources has a marker naming `id`; its record is read by the
 * marker's digest from the owner's record store, and only a revision whose record passes `record`
 * (or is not stored, which normalization refuses) is normalized; `holds` then decides on its
 * modules. Within one basis an id's search is always the same, so a port may memoize by `id`.
 */
export interface CatalogHistorySearchV1 {
  readonly id: string;
  readonly record: (record: CatalogRecordV1) => boolean;
  readonly holds: (files: readonly NormFile[]) => boolean;
}
/**
 * The newest accepted revision that holds what the search names, none, or the first revision on the
 * way that cannot be loaded or normalized, with its diagnostics: the walk never skips one to an older revision.
 */
export type CatalogHistoryFoundV1 =
  | { readonly kind: "found"; readonly files: readonly NormFile[] }
  | { readonly kind: "none" }
  | {
      readonly kind: "unreadable";
      readonly revision: string;
      readonly diagnostics: readonly CatalogInstanceDiagnosticV1[];
    };
/** Accepted history for `recreate` and `replace`, walked newest first without a bound. */
export interface CatalogHistoryPortV1 {
  readonly find: (search: CatalogHistorySearchV1) => Promise<CatalogHistoryFoundV1>;
}
interface Member extends CatalogInstanceMemberV1 {
  readonly declaration: NormNode;
  readonly index: number;
}
interface Tree {
  readonly record: InstanceRecordV1;
  readonly root: Member;
  readonly members: readonly Member[];
}
/** Code a placement can name: an instance's members, or a hand-written declaration. */
interface Placed {
  readonly members: readonly Pick<Member, "path" | "name" | "index">[];
}
type Recorded = Readonly<Record<string, JsonValue>>;
const object = (value: JsonValue | undefined): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** The children a recorded or request fill value holds, or undefined for any other value. */
const childRows = (value: JsonValue | undefined): readonly Recorded[] | undefined =>
  !object(value)
    ? undefined
    : value.kind === "child-template"
      ? [value]
      : value.kind === "child-list" && Array.isArray(value.items)
        ? (value.items as readonly Recorded[])
        : undefined;
/** A recorded fill value without template version pins. */
function unpinned(value: JsonValue): JsonValue {
  if (childRows(value) === undefined) return value;
  const child = ({ version: _version, ...row }: Recorded) => ({
    ...row,
    fills: Object.fromEntries(
      Object.entries(row.fills as Recorded).map(([slot, fill]) => [slot, unpinned(fill)]),
    ),
  });
  const fill = value as Recorded;
  return fill.kind === "child-template"
    ? child(fill)
    : { ...fill, items: (fill.items as readonly Recorded[]).map(child) };
}

const sameJson = (left: JsonValue | undefined, right: JsonValue | undefined): boolean =>
  left === undefined || right === undefined
    ? left === right
    : libraryTemplateTableJsonV1(left) === libraryTemplateTableJsonV1(right);

/** A request-form fill with expression source lowered, as recorded fills and override values hold it. */
function loweredV1(
  fill: JsonValue,
  lowerExpression: ((source: string) => NormNode) | undefined,
): JsonValue {
  if (!object(fill)) return fill;
  if (
    fill.kind === "expression" &&
    typeof fill.source === "string" &&
    lowerExpression !== undefined
  ) {
    return JSON.parse(
      libraryTemplateTableJsonV1({ kind: "expression", nf: lowerExpression(fill.source) }),
    ) as JsonValue;
  }
  const child = (row: Recorded) => ({
    ...row,
    fills: Object.fromEntries(
      Object.entries(row.fills as Recorded).map(([slot, value]) => [
        slot,
        loweredV1(value, lowerExpression),
      ]),
    ),
  });
  return fill.kind === "child-template"
    ? child(fill)
    : fill.kind === "child-list"
      ? { ...fill, items: (fill.items as readonly Recorded[]).map(child) }
      : fill;
}

/** The fills of `node` by override address (`root/<slot>`, `<child key>/<slot>`), recorded or in request form, and every child key they hold. */
function rawAddressesV1(
  fills: SourceTargetTemplateFillsV1 | Recorded,
  node = "root",
): { readonly values: ReadonlyMap<string, JsonValue>; readonly keys: ReadonlySet<string> } {
  const values = new Map<string, JsonValue>();
  const keys = new Set<string>();
  const index = (fills: Recorded, node: string) => {
    for (const [slot, fill] of Object.entries(fills)) {
      values.set(`${node}/${slot}`, fill);
      for (const child of childRows(fill) ?? []) {
        keys.add(child.key as string);
        index(child.fills as Recorded, child.key as string);
      }
    }
  };
  index(fills as Recorded, node);
  return { values, keys };
}

/** The node and the slot of an override address. */
const addressPartsV1 = (address: string): { readonly node: string; readonly slot: string } => {
  const node = address.slice(0, address.indexOf("/"));
  return { node, slot: address.slice(node.length + 1) };
};

/** What a part's fills give, by override address: its whole root slots, or its addresses. */
const givenAddressesV1 = (own: CatalogAssemblyPartFillsV1): ReadonlyMap<string, JsonValue> =>
  "at" in own
    ? new Map(Object.entries(own.at as Recorded))
    : new Map(Object.entries(own.fills as Recorded).map(([slot, fill]) => [`root/${slot}`, fill]));

/** `given` with the addresses inside the children its values hold. */
function nestedAddressesV1(given: ReadonlyMap<string, JsonValue>): ReadonlyMap<string, JsonValue> {
  const values = new Map<string, JsonValue>();
  for (const [address, value] of given) {
    const { node, slot } = addressPartsV1(address);
    for (const [at, fill] of rawAddressesV1({ [slot]: value }, node).values) values.set(at, fill);
  }
  return values;
}

/** The template item of a child row, recorded (`item`) or in request form (`template`). */
function childItemV1(row: Recorded): string | undefined {
  const ref = row.template as Recorded | undefined;
  return (
    (row.item as string | undefined) ??
    (ref === undefined
      ? undefined
      : typeof ref.library === "string"
        ? `library:${ref.library}`
        : `project:${(ref.project as Recorded).path as string}#${(ref.project as Recorded).export as string}`)
  );
}

/** The template item of every child that recorded or request-form fills hold, by child key. */
function childItemsV1(
  fills: SourceTargetTemplateFillsV1 | Recorded,
): ReadonlyMap<string, string | undefined> {
  const items = new Map<string, string | undefined>();
  const index = (fills: Recorded) => {
    for (const fill of Object.values(fills))
      for (const child of childRows(fill) ?? []) {
        items.set(child.key as string, childItemV1(child));
        index(child.fills as Recorded);
      }
  };
  index(fills as Recorded);
  return items;
}

/** Every derived child key of a blueprint part, toggled-off nodes included. */
function blueprintKeysV1(blueprint: LibraryBlueprintRecordV1, part: string): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (fills: LibraryBlueprintRecordV1["parts"][string]["fills"]) => {
    for (const fill of Object.values(fills)) {
      const children =
        fill.kind === "child-template" && "key" in fill
          ? [fill]
          : fill.kind === "child-list"
            ? fill.items
            : [];
      for (const child of children) {
        keys.add(child.key);
        visit(child.fills);
      }
    }
  };
  const node = blueprint.parts[part];
  if (node !== undefined) visit(node.fills);
  return keys;
}

/** Overrides applied to a raw expansion in request form: each replaces its slot, subtree included. */
function withOverridesV1(
  fills: SourceTargetTemplateFillsV1,
  overrides: Recorded | undefined,
): Recorded {
  const byNode = new Map<string, [string, JsonValue][]>();
  for (const [address, override] of Object.entries(overrides ?? {})) {
    const node = address.slice(0, address.indexOf("/"));
    byNode.set(node, [
      ...(byNode.get(node) ?? []),
      [address.slice(node.length + 1), (override as Recorded).value!],
    ]);
  }
  const apply = (fills: Recorded, node: string): Recorded => {
    const out: Record<string, JsonValue> = { ...fills };
    const replaced = new Set<string>();
    for (const [slot, value] of byNode.get(node) ?? []) {
      out[slot] = value;
      replaced.add(slot);
    }
    for (const [slot, value] of Object.entries(out)) {
      const rows = replaced.has(slot) ? undefined : childRows(value);
      if (rows === undefined) continue;
      const child = (row: Recorded) => ({
        ...row,
        fills: apply(row.fills as Recorded, row.key as string),
      });
      out[slot] =
        (value as Recorded).kind === "child-template"
          ? child(value as Recorded)
          : { ...(value as Recorded), items: rows.map(child) };
    }
    return out;
  };
  return apply(fills as Recorded, "root");
}

/**
 * Fills with a value written at each override address of `at`, whether or not the node's slot was
 * set; or the first address whose node the fills do not hold outside the slots `at` replaces, with
 * the nodes they do hold there. A value given whole is taken as given: no other address writes
 * inside it, so what is written does not depend on the order of the addresses.
 */
function withAddressFillsV1(
  fills: Recorded,
  at: Recorded,
):
  | { readonly ok: true; readonly fills: Recorded }
  | { readonly ok: false; readonly address: string; readonly held: readonly string[] } {
  const byNode = new Map<string, [string, JsonValue][]>();
  for (const [address, value] of Object.entries(at)) {
    const { node, slot } = addressPartsV1(address);
    byNode.set(node, [...(byNode.get(node) ?? []), [slot, value]]);
  }
  const held = new Set<string>();
  const apply = (fills: Recorded, node: string): Recorded => {
    held.add(node);
    const given = new Map(byNode.get(node) ?? []);
    const out: Record<string, JsonValue> = { ...fills };
    for (const [slot, value] of Object.entries(fills)) {
      const rows = given.has(slot) ? undefined : childRows(value);
      if (rows === undefined) continue;
      const child = (row: Recorded) => ({
        ...row,
        fills: apply(row.fills as Recorded, row.key as string),
      });
      out[slot] =
        (value as Recorded).kind === "child-template"
          ? child(value as Recorded)
          : { ...(value as Recorded), items: rows.map(child) };
    }
    for (const [slot, value] of given) out[slot] = value;
    return out;
  };
  const written = apply(fills, "root");
  const absent = Object.keys(at).find((address) => !held.has(addressPartsV1(address).node));
  return absent === undefined
    ? { ok: true, fills: written }
    : { ok: false, address: absent, held: [...held] };
}

/**
 * Recorded children that an update's sent child list left out, which it removed: those of the
 * child-list `slot` of the node at `address` (`<node>/<slot>`, the root's node `root`) of template
 * `template` in instance `id`.
 */
export interface CatalogRemovedChildrenV1 {
  readonly id: string;
  readonly address: string;
  readonly template: string;
  readonly children: readonly {
    readonly key: string;
    readonly item: string;
    readonly fills: Readonly<Record<string, JsonValue>>;
  }[];
}

/**
 * A recorded field list an update left the fields out of that its collection no longer declares
 * (KST_TEMPLATE_STALE_FIELDS_DROPPED), as after a source edit removed them from the declaration:
 * a slot of template instance `id` the update kept from the record, by `template_read` address
 * (`askFields`, `list/rowActions[0]/fields`), or a parameter of assembly `id` it did not give
 * (`params.createFields`).
 */
export interface CatalogStaleFieldsV1 {
  readonly id: string;
  readonly collection: string;
  readonly address: string;
  readonly fields: readonly string[];
  /** The entries it left out as recorded, labels and headers included: an array's items, or a labels object's members. */
  readonly entries: JsonValue;
}

/**
 * Fields of collection `collection` that a source edit removed from its declaration and an update
 * of assembly `id` lists again in its `fields` parameter (KST_TEMPLATE_REMOVED_FIELDS_RESTORED):
 * the update put them back in the declaration as it gives them, keeping the other hand edits.
 */
export interface CatalogRestoredFieldsRowV1 {
  readonly id: string;
  readonly collection: string;
  readonly fields: readonly string[];
}

/**
 * An update's `given` fills over the `recorded` ones of a node of template `item`. A slot left
 * out keeps its value and `null` clears it, at the top level and in a child that keeps its
 * recorded key and template. Any other child stands as given. An item left out of a given list is
 * removed, and `removed` names each such list's left-out recorded children (without `id`) that the
 * result holds nowhere else under their key, as a child moved to another slot is.
 * `carried` holds the addresses of the values kept.
 */
function updatedFillsV1(
  recorded: Recorded,
  given: Recorded,
  item: string,
): {
  readonly fills: Recorded;
  readonly carried: ReadonlySet<string>;
  readonly removed: readonly Omit<CatalogRemovedChildrenV1, "id">[];
} {
  const carried = new Set<string>();
  const removed: Omit<CatalogRemovedChildrenV1, "id">[] = [];
  const merged = (
    held: Recorded | undefined,
    fills: Recorded,
    node: { readonly key: string; readonly item: string } | undefined,
  ) => {
    const out: Record<string, JsonValue> = { ...held };
    for (const slot of Object.keys(out))
      if (!Object.hasOwn(fills, slot) && node !== undefined) carried.add(`${node.key}/${slot}`);
    for (const [slot, fill] of Object.entries(fills)) {
      if (fill === null) delete out[slot];
      else out[slot] = updated(held?.[slot], fill, node, slot);
    }
    return out;
  };
  const updated = (
    held: JsonValue | undefined,
    fill: JsonValue,
    node: { readonly key: string; readonly item: string } | undefined,
    slot: string,
  ): JsonValue => {
    const rows = childRows(fill);
    if (rows === undefined) return fill;
    const kept = new Map((childRows(held) ?? []).map((row) => [row.key as string, row]));
    if (node !== undefined && (fill as Recorded).kind === "child-list") {
      const sent = new Set(rows.map((row) => row.key));
      const left = [...kept.values()].filter((row) => !sent.has(row.key));
      if (left.length > 0)
        removed.push({
          address: `${node.key}/${slot}`,
          template: node.item,
          children: left.map((row) => ({
            key: row.key as string,
            item: childItemV1(row)!,
            fills: (row.fills ?? {}) as Recorded,
          })),
        });
    }
    const child = (row: Recorded) => {
      const prior = kept.get(row.key as string);
      const same = prior !== undefined && childItemV1(prior) === childItemV1(row);
      return {
        ...row,
        fills: merged(
          same ? (prior.fills as Recorded) : undefined,
          row.fills as Recorded,
          same ? { key: row.key as string, item: childItemV1(prior)! } : undefined,
        ),
      };
    };
    return (fill as Recorded).kind === "child-template"
      ? child(fill as Recorded)
      : { ...(fill as Recorded), items: rows.map(child) };
  };
  const fills = merged(recorded, given, { key: "root", item });
  if (removed.length === 0) return { fills, carried, removed };
  const held = new Set<string>();
  const collect = (value: JsonValue | undefined): void => {
    for (const row of childRows(value) ?? []) {
      held.add(row.key as string);
      for (const fill of Object.values((row.fills ?? {}) as Recorded)) collect(fill);
    }
  };
  for (const fill of Object.values(fills)) collect(fill);
  return {
    fills,
    carried,
    removed: removed.flatMap((row) => {
      const children = row.children.filter((child) => !held.has(child.key));
      return children.length === 0 ? [] : [{ ...row, children }];
    }),
  };
}

/**
 * Why a required slot at `slot` (`list/presentation`, `sections[1]/title`) of an update's `given`
 * fills is unfilled when a sent child on its path has a key the `recorded` child of the same
 * template at that place does not: the sent key names a new child, which takes every required
 * slot. The text names both keys and prints the update with the recorded key, whose other slots
 * stay; `changes` are the update's sent changes, of instance `id`. Undefined otherwise.
 */
function newChildKeyNoteV1(input: {
  readonly id: string;
  readonly slot: string;
  readonly recorded: Recorded;
  readonly given: Recorded;
  readonly changes: Readonly<Record<string, unknown>>;
}): string | undefined {
  let recorded: Recorded = input.recorded;
  let given: Recorded = input.given;
  // The sent children passed on the way: each slot, with its list index.
  const path: { readonly name: string; readonly index?: number }[] = [];
  for (const step of input.slot.split("/").slice(0, -1)) {
    const [, name, at] = /^([^[]+)(?:\[(\d+)\])?$/u.exec(step) ?? [];
    const sent = name === undefined ? undefined : given[name];
    const held = name === undefined ? undefined : recorded[name];
    if (name === undefined || !object(sent) || !object(held)) return undefined;
    if (at !== undefined) {
      // A child list's new keys add children; only a kept child is read further.
      const row = childRows(sent)?.[Number(at)];
      const prior = (childRows(held) ?? []).find((other) => other.key === row?.key);
      if (row === undefined || prior === undefined || !object(row.fills)) return undefined;
      path.push({ name, index: Number(at) });
      [recorded, given] = [prior.fills as Recorded, row.fills];
      continue;
    }
    if (sent.kind !== "child-template" || held.kind !== "child-template") return undefined;
    if (childItemV1(sent) !== childItemV1(held) || typeof sent.key !== "string") return undefined;
    if (sent.key === held.key) {
      if (!object(sent.fills)) return undefined;
      path.push({ name });
      [recorded, given] = [held.fills as Recorded, sent.fills];
      continue;
    }
    const item = childItemV1(held)!;
    const label = item.slice(
      item.startsWith("library:") ? "library:".length : item.lastIndexOf("#") + 1,
    );
    /** `fills` with the child at the end of `rest` keyed `held.key`. */
    const keyed = (fills: Recorded, rest: readonly (typeof path)[number][]): Recorded => {
      const [head, ...tail] = rest;
      if (head === undefined) return { ...fills, [name]: { ...sent, key: held.key! } };
      const value = fills[head.name] as Recorded;
      return {
        ...fills,
        [head.name]:
          head.index === undefined
            ? { ...value, fills: keyed(value.fills as Recorded, tail) }
            : {
                ...value,
                items: childRows(value)!.map((row, at) =>
                  at === head.index ? { ...row, fills: keyed(row.fills as Recorded, tail) } : row,
                ),
              },
      };
    };
    const field = [
      ...path.map((row) =>
        row.index === undefined ? `${row.name}.fills` : `${row.name}.items[${row.index}].fills`,
      ),
      name,
    ].join(".");
    return [
      `changes.fills.${field} has key ${sent.key}, not the recorded child's, so it is a new ${label} and needs every required slot. ` +
        `The recorded ${name} child is ${label} key ${held.key as string}; to change that child, send its key, and its other slots stay as they are:`,
      JSON.stringify({
        kind: "instance.update",
        id: input.id,
        changes: { ...input.changes, fills: keyed(input.changes.fills as Recorded, path) },
      }),
      'Check: the result\'s status is "saved".',
    ].join("\n");
  }
  return undefined;
}

/**
 * A defect of an `instance.update`'s fills: the field under `changes`, and a message that prints the
 * corrected update. A slot sent on the node whose child holds it has that one correction: `fills`,
 * the sent fills with the slot moved into the child.
 */
interface UpdateFillsDefectV1 {
  readonly field: string;
  readonly message: string;
  readonly fills?: Recorded;
  /** The child the slot moved into, as `RecordList (key c:…)`, beside `fills`. */
  readonly child?: string;
}

/**
 * The first defect of `given`, an `instance.update`'s fills of instance `id`, read against its
 * `recorded` fills (the root's template is `item`), or undefined. A slot the node's template lacks
 * names the nearest recorded child below whose template has it (a CollectionPage's `columns` is its
 * RecordList's) and prints the update with the value inside that child. A child without a key
 * names the recorded children of its slot and prints the update with the key of the one of its
 * template, and, for a child list, the `append` that adds it instead. Only kept children (a
 * recorded key and template) are read further; below a new child every child still needs a key.
 */
function updateFillsDefectV1(input: {
  readonly id: string;
  readonly item: string;
  readonly recorded: Recorded;
  readonly given: Recorded;
  readonly slotsOf: (item: string) => readonly string[] | undefined;
}): UpdateFillsDefectV1 | undefined {
  const { id } = input;
  const name = (item: string) =>
    item.startsWith("library:")
      ? item.slice("library:".length)
      : item.slice(item.lastIndexOf("#") + 1);
  const printed = (changes: JsonValue) => JSON.stringify({ kind: "instance.update", id, changes });
  /** A sent child's template as the item a recorded child names, or undefined. */
  const sentItem = (template: JsonValue | undefined): string | undefined => {
    if (!object(template)) return undefined;
    if (typeof template.library === "string") return `library:${template.library}`;
    const project = template.project;
    return object(project) && typeof project.path === "string" && typeof project.export === "string"
      ? `project:${project.path}#${project.export}`
      : undefined;
  };
  /** A recorded child in request form, its fills `fills`. */
  const asSent = (row: Recorded, fills: Recorded): Recorded => ({
    key: row.key as string,
    template: catalogItemTemplateV1(row.item as string) as unknown as JsonValue,
    fills,
  });
  const keyless = (fills: Recorded, at: string): UpdateFillsDefectV1 | undefined => {
    for (const [slot, fill] of Object.entries(fills)) {
      const rows = childRows(fill) ?? [];
      for (const [index, row] of rows.entries()) {
        const field = `${at}.${slot}${(fill as Recorded).kind === "child-list" ? `.items[${index}]` : ""}`;
        if (typeof row.key !== "string")
          return {
            field: `${field}.key`,
            message: `changes.${field}.key is required: every child of an update has a key, c: then lowercase letters and digits; give each new child its own new key, such as "c:new1", "c:new2"`,
          };
        const inner = object(row.fills) ? keyless(row.fills, `${field}.fills`) : undefined;
        if (inner !== undefined) return inner;
      }
    }
    return undefined;
  };
  const visit = (
    item: string,
    recorded: Recorded,
    given: Recorded,
    at: string,
    place: (fills: Recorded) => Recorded,
  ): UpdateFillsDefectV1 | undefined => {
    const slots = input.slotsOf(item);
    for (const [slot, fill] of Object.entries(given)) {
      if (slots !== undefined && !slots.includes(slot)) {
        // The nearest recorded child below whose template has the slot, with the steps to it, and
        // how many recorded children at any depth have it.
        type Step = { slot: string; row: Recorded; items?: readonly Recorded[]; index?: number };
        let layer: Step[][] = [[]];
        let found: Step[] | undefined;
        let holders = 0;
        const holderKeys = new Set<unknown>();
        while (layer.length > 0) {
          const next: Step[][] = [];
          for (const steps of layer) {
            const fills = steps.length === 0 ? recorded : (steps.at(-1)!.row.fills as Recorded);
            for (const [held, value] of Object.entries(fills)) {
              const rows = childRows(value) ?? [];
              for (const [index, row] of rows.entries()) {
                const step: Step =
                  (value as Recorded).kind === "child-list"
                    ? { slot: held, row, items: rows, index }
                    : { slot: held, row };
                const path = [...steps, step];
                if (input.slotsOf(row.item as string)?.includes(slot)) {
                  holders += 1;
                  holderKeys.add(row.key);
                  found ??= path;
                }
                next.push(path);
              }
            }
          }
          layer = next;
        }
        if (found === undefined)
          return {
            field: `${at}.${slot}`,
            message: `${name(item)} has no slot ${slot}; its slots are ${[...new Set(slots)].join(", ")}`,
          };
        let inner: Recorded = { [slot]: fill };
        for (const step of [...found].reverse()) {
          const entry: Recorded =
            step.items === undefined
              ? { kind: "child-template", ...asSent(step.row, inner) }
              : {
                  kind: "child-list",
                  items: step.items.map((row, index) =>
                    asSent(row, index === step.index ? inner : {}),
                  ),
                };
          inner = { [step.slot]: entry };
        }
        const top = found[0]!.slot;
        /**
         * `built`, a child or child list on the path to the holder, merged into what the update
         * sends there: a sent child of the same key keeps its fills and takes the value on the path
         * among them; a sent list keeps its children, each one on the path merged.
         */
        // A new child the update sends, at any depth, whose template has the slot holds it too.
        const sentHolders = (fills: Recorded): number =>
          Object.values(fills).reduce<number>(
            (total, value) =>
              total +
              (childRows(value) ?? []).reduce<number>((count, row) => {
                const item = sentItem(row.template);
                return (
                  count +
                  (!holderKeys.has(row.key) &&
                  item !== undefined &&
                  input.slotsOf(item)?.includes(slot)
                    ? 1
                    : 0) +
                  (object(row.fills) ? sentHolders(row.fills) : 0)
                );
              }, 0),
            0,
          );
        // The update read two ways: the holder sent with another value of the slot, or a sent
        // list that leaves the holder out (a removal the moved value would undo).
        let twoWays = holders + sentHolders(given) !== 1;
        // A value sent on the path that `built` would replace (a clear, a new child, another kind)
        // is a second reading too.
        const into = (sent: JsonValue | undefined, built: Recorded): Recorded => {
          if (!object(sent)) {
            if (sent !== undefined) twoWays = true;
            return built;
          }
          const row = (sentRow: Recorded, builtRow: Recorded): Recorded => {
            if (sentRow.key !== builtRow.key) twoWays = true;
            if (sentRow.key !== builtRow.key || !object(sentRow.fills)) return builtRow;
            const sentFills = sentRow.fills;
            return {
              ...sentRow,
              fills: Object.fromEntries([
                ...Object.entries(sentFills),
                ...Object.entries(builtRow.fills as Recorded).map(([name, value]) => {
                  if (object(value) && childRows(value) !== undefined)
                    return [name, into(sentFills[name], value)] as const;
                  if (
                    Object.hasOwn(sentFills, name) &&
                    canonicalJson(sentFills[name]!) !== canonicalJson(value!)
                  )
                    twoWays = true;
                  return [name, value] as const;
                }),
              ]),
            };
          };
          if (built.kind === "child-template" && sent.kind === "child-template")
            return row(sent, built);
          if (built.kind !== "child-list" || sent.kind !== "child-list") {
            twoWays = true;
            return built;
          }
          const sentRows = childRows(sent) ?? [];
          const path = childRows(built)!.find(
            (other) => Object.keys(other.fills as Recorded).length > 0,
          );
          if (path === undefined) return built;
          // A sent list without the holder gets it last, so the value has a child to go in.
          if (!sentRows.some((other) => other.key === path.key)) twoWays = true;
          return {
            ...sent,
            items: sentRows.some((other) => other.key === path.key)
              ? sentRows.map((other) => (other.key === path.key ? row(other, path) : other))
              : [...sentRows, path],
          };
        };
        const merged = into(given[top], inner[top] as Recorded);
        const { [slot]: _moved, ...rest } = given;
        const holder = found.at(-1)!;
        const path = found
          .map((step) => (step.index === undefined ? step.slot : `${step.slot}[${step.index}]`))
          .join("/");
        const moved = place({ ...rest, [top]: merged });
        return {
          field: `${at}.${slot}`,
          message: `${name(item)} has no slot ${slot}; ${slot} is a slot of its child ${name(holder.row.item as string)} (in slot "${path}", key ${holder.row.key as string}). Send this instead; the child's other slots stay as they are:\n${printed({ fills: moved })}`,
          ...(twoWays
            ? {}
            : {
                fills: moved,
                child: `${name(holder.row.item as string)} (key ${holder.row.key as string})`,
              }),
        };
      }
      const rows = childRows(fill);
      if (rows === undefined) continue;
      const list = (fill as Recorded).kind === "child-list";
      const held = childRows(recorded[slot]) ?? [];
      for (const [index, row] of rows.entries()) {
        const field = `${at}.${slot}${list ? `.items[${index}]` : ""}`;
        /** `given` with this row replaced by `next` (and, for a list, `items` as the whole list). */
        const withRow = (next: Recorded, items?: readonly Recorded[]): Recorded => ({
          ...given,
          [slot]: list
            ? {
                ...(fill as Recorded),
                items: items ?? rows.map((other, at) => (at === index ? next : other)),
              }
            : next,
        });
        if (typeof row.key !== "string") {
          // Every child of the slot sent without a key, each paired in order with a recorded
          // child of its template that no sent child keeps by key, or else given a new key.
          const unkeyed = rows.filter((other) => typeof other.key !== "string");
          // A key is unique in the whole instance: a minted one skips every recorded and sent key.
          const taken = new Set<unknown>();
          const collect = (value: JsonValue | undefined): void => {
            if (Array.isArray(value)) value.forEach(collect);
            else if (object(value)) {
              if (typeof value.key === "string") taken.add(value.key);
              Object.values(value).forEach(collect);
            }
          };
          collect(input.recorded);
          collect(input.given);
          let fresh = 1;
          const mint = () => {
            while (taken.has(`c:new${fresh}`)) fresh += 1;
            taken.add(`c:new${fresh}`);
            return `c:new${fresh}`;
          };
          const claimed = new Set(rows.map((other) => other.key));
          const picks = new Map<Recorded, Recorded>();
          for (const sent of unkeyed) {
            const pick = held.find(
              (other) => !claimed.has(other.key) && childItemV1(other) === childItemV1(sent),
            );
            if (pick === undefined) continue;
            claimed.add(pick.key);
            picks.set(sent, pick);
          }
          const news = unkeyed.filter((sent) => !picks.has(sent));
          const newKeys = new Map(news.map((sent) => [sent, mint()] as const));
          /** The update with every unkeyed child keyed: in a list, the recorded children in order, each as sent or unchanged, then the new ones in sent order. */
          const keyedUpdate = () => {
            const keyed = (sent: Recorded): Recorded => {
              const { key: given, ...rest } = sent;
              return {
                key: (picks.get(sent)?.key ?? newKeys.get(sent) ?? given) as string,
                ...rest,
              };
            };
            if (!list) return printed({ fills: place(withRow(keyed(row))) });
            const items = [
              ...held.map((other) => {
                const sent = rows.find(
                  (candidate) => candidate.key === other.key || picks.get(candidate) === other,
                );
                return sent === undefined ? asSent(other, {}) : keyed(sent);
              }),
              ...rows.flatMap((sent) =>
                newKeys.has(sent)
                  ? [keyed(sent)]
                  : typeof sent.key === "string" && !held.some((other) => other.key === sent.key)
                    ? [sent]
                    : [],
              ),
            ];
            return printed({ fills: place(withRow(keyed(row), items)) });
          };
          const head = `changes.${field}.key is required: an update names each child it keeps by its key`;
          const many = unkeyed.length > 1;
          const child = many ? "these children are" : "this child is";
          if (held.length === 0)
            return {
              field: `${field}.key`,
              message: [
                `${head}, and ${slot} of ${name(item)} in ${id} holds no child yet, so ${child} new and ${many ? "each needs its own" : "needs a"} new key (c: then lowercase letters and digits). Send:`,
                keyedUpdate(),
              ].join("\n"),
            };
          const holds = `${slot} of ${name(item)} in ${id} holds ${held
            .map((other) => `${other.key as string} (${name(other.item as string)})`)
            .join(", ")}`;
          const append = printed({
            append: {
              template: catalogItemTemplateV1(item) as unknown as JsonValue,
              slot,
              children: unkeyed.map((sent) => ({ template: sent.template!, fills: sent.fills! })),
            },
          });
          const after = held.length === 1 ? (held[0]!.key as string) : "the recorded ones";
          const added = many ? "new children" : "a new child";
          /** `a`, `a and b`, `a, b and c` (with `or`, `a or b`). */
          const listed = (names: readonly string[], word = "and") =>
            names.length < 2
              ? names.join("")
              : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
          const changed = listed([...picks.values()].map((other) => other.key as string));
          const templates = listed(
            [
              ...new Set(
                unkeyed.map((sent) => {
                  const sentItem = childItemV1(sent);
                  return sentItem === undefined ? "the sent one" : name(sentItem);
                }),
              ),
            ],
            "or",
          );
          const lines =
            picks.size > 0
              ? [
                  `${head}, and ${holds}.`,
                  `If you meant to change ${changed}${news.length === 0 ? "" : ` and add ${news.length === 1 ? "a new child" : "new children"}`}, send${list ? " (children you did not send stay as they are)" : ""}:`,
                  keyedUpdate(),
                  ...(list
                    ? [
                        `If you meant to add ${added} after ${after}, send this append${many ? " (it adds only the children sent without a key)" : ""}:`,
                        append,
                      ]
                    : []),
                ]
              : [
                  `${head}, and ${holds}; none is of template ${templates}, so ${child} new.`,
                  ...(list
                    ? [
                        `To add ${many ? "these children" : "this child"} after ${after}, send:`,
                        append,
                      ]
                    : [`To put it in place of ${held[0]!.key as string}, send:`, keyedUpdate()]),
                ];
          return { field: `${field}.key`, message: lines.join("\n") };
        }
        const prior = held.find((other) => other.key === row.key);
        const inner = !object(row.fills)
          ? undefined
          : prior !== undefined && childItemV1(prior) === childItemV1(row)
            ? visit(
                prior.item as string,
                prior.fills as Recorded,
                row.fills,
                `${field}.fills`,
                (fills) => place(withRow({ ...row, fills })),
              )
            : keyless(row.fills, `${field}.fills`);
        if (inner !== undefined) return inner;
      }
    }
    return undefined;
  };
  return visit(input.item, input.recorded, input.given, "fills", (fills) => fills);
}

/**
 * Request-form fills pinned like the record: a child whose key and template the record holds takes
 * its recorded version; any other child takes the library's current one.
 */
function pinnedFillsV1(fills: Recorded, record: InstanceRecordV1): Recorded {
  const pins = new Map<string, { readonly item: string; readonly version: string }>();
  const collect = (fills: Recorded) => {
    for (const value of Object.values(fills))
      for (const child of childRows(value) ?? []) {
        pins.set(child.key as string, {
          item: child.item as string,
          version: child.version as string,
        });
        collect(child.fills as Recorded);
      }
  };
  collect(record.fills);
  const pin = (fills: Recorded): Recorded =>
    Object.fromEntries(
      Object.entries(fills).map(([slot, value]) => {
        const rows = childRows(value);
        if (rows === undefined) return [slot, value];
        const child = (row: Recorded) => {
          const pinned = pins.get(row.key as string);
          return {
            ...row,
            fills: pin(row.fills as Recorded),
            ...(pinned !== undefined && pinned.item === childItemV1(row) ? pinned : {}),
          };
        };
        return [
          slot,
          (value as Recorded).kind === "child-template"
            ? child(value as Recorded)
            : { ...(value as Recorded), items: rows.map(child) },
        ];
      }),
    );
  return pin(fills);
}

/** Whether `text` is a JSDoc block of `@area` tag lines alone, which goes with the module it tags. */
export function catalogAreaTagsOnlyV1(text: string): boolean {
  return (
    areaJsdocLinesV1(text).tags.length > 0 &&
    text
      .replace(/^\/\*\*|\*\/$/gu, "")
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*\*?/u, "").trim())
      .filter((line) => line !== "")
      .every((line) => /^@area(?=\s|$)/u.test(line))
  );
}

/**
 * A part placement in the assembly record's stable form: a module path and export; a
 * route's module path, explicit route path and parent route; a JSX placement first or last in a
 * named component. Positional placements and placements into an existing module are not stored. A
 * derived route path is not stored either: the executor numbers it past existing routes, so it is
 * derived again where the part is placed again.
 */
function blueprintStoredPlacementV1(
  placement: FilledTemplatePlacement,
): Readonly<Record<string, JsonValue>> | undefined {
  switch (placement.kind) {
    case "module":
      return {
        kind: "module",
        path: placement.path,
        ...(placement.export === undefined ? {} : { export: placement.export }),
      };
    case "route":
      return {
        kind: "route",
        path: placement.path,
        ...(placement.routePath === undefined ? {} : { routePath: placement.routePath }),
        ...(placement.parent === undefined
          ? {}
          : {
              parent: {
                kind: "route",
                path: placement.parent.path,
                fullPath: placement.parent.fullPath,
              },
            }),
      };
    case "jsx": {
      const parent = placement.parent;
      return typeof parent !== "object" ||
        parent.kind !== "component" ||
        (placement.placement.kind !== "first" && placement.placement.kind !== "last")
        ? undefined
        : {
            kind: "jsx",
            parent: { kind: "component", path: parent.path, name: parent.name },
            placement: { kind: placement.placement.kind },
          };
    }
    case "declaration":
      return undefined;
  }
}

/** Whether a placement of `placed` kind suits a part of `kind`, as KST_BLUEPRINT_PLACEMENT_INVALID `invalid` checks a supplied one. */
const placementFits = (placed: string, kind: BlueprintPlacementKindV1): boolean =>
  (placed === "route") === (kind === "route") && (kind !== "module" || placed === "module");

/**
 * A stored placement against the candidate `files`: the placement it names, undefined when none is
 * stored, or `unresolved` when its parent route (one that can hold child routes) or component is
 * gone or its new module exists (KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE). A parent route is a reference
 * into the batch's starting files (`context`), which `route.create` resolves, and must still be
 * there in `files`. Under file pages (`routing`) a route placement's path is the page's own file,
 * which must not exist, and its parent is a layout page file; the page is written there as a
 * default-export module (`filePagePlacement`).
 */
function storedPlacementOnV1(
  stored: JsonValue | undefined,
  context: readonly NormFile[],
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
): FilledTemplatePlacement | undefined | "unresolved" {
  if (!object(stored)) return undefined;
  const path = stored.path as string;
  if (stored.kind === "route" && routing?.pages === "files") {
    const stated = stored.parent as
      | { readonly path: string; readonly fullPath: string }
      | undefined;
    const layout = (on: readonly NormFile[]) =>
      nfFileRoutePageRowsV1(on, routing).some(
        (row) =>
          row.role === "layout" && row.file === stated!.path && row.fullPath === stated!.fullPath,
      );
    if (
      files.some((file) => file.path === path) ||
      (stated !== undefined && (!layout(context) || !layout(files)))
    )
      return "unresolved";
    return {
      kind: "route",
      path,
      ...(typeof stored.routePath === "string" ? { routePath: stored.routePath } : {}),
      ...(stated === undefined
        ? {}
        : { parent: { kind: "route", path: stated.path, fullPath: stated.fullPath } }),
    };
  }
  if (stored.kind === "module")
    return files.some((file) => file.path === path)
      ? "unresolved"
      : {
          kind: "module",
          path,
          ...(stored.export === undefined
            ? {}
            : { export: stored.export as "default" | "named" | "none" }),
        };
  if (stored.kind === "route") {
    // A parent is the one route of that full path that can hold child routes: a layout's `/` is not the landing page's.
    const stated = stored.parent as
      | { readonly path: string; readonly fullPath: string }
      | undefined;
    const named = (rows: ReturnType<typeof nfRouteParentsV1>) =>
      rows.filter((row) => row.ref.path === stated!.path && row.ref.fullPath === stated!.fullPath);
    const parents = stated === undefined ? [] : named(nfRouteParentsV1(context));
    if (
      stated !== undefined &&
      (parents.length !== 1 || named(nfRouteParentsV1(files)).length !== 1)
    )
      return "unresolved";
    return {
      kind: "route",
      path,
      export: "named",
      ...(typeof stored.routePath === "string" ? { routePath: stored.routePath } : {}),
      ...(stated === undefined ? {} : { parent: parents[0]!.ref }),
    };
  }
  const parent = stored.parent as { readonly path: string; readonly name: string };
  const module = files.find((file) => file.path === parent.path);
  if (
    module === undefined ||
    !moduleStatements(module.nf).some(
      (node) => ComponentDecl.is(node) && ComponentDecl.name(node) === parent.name,
    )
  )
    return "unresolved";
  return {
    kind: "jsx",
    path: parent.path,
    parent: { kind: "component", path: parent.path, name: parent.name },
    placement: { kind: (stored.placement as Recorded).kind as "first" | "last" },
  };
}

/**
 * The removal of a page file's route export, statement `index` of module `path` in `files`; with
 * `comments`, its comments go too, as the removed members' do.
 */
function filePageRouteRemoval(
  files: readonly NormFile[],
  path: string,
  index: number,
  comments?: "remove",
): NfOperationV1 {
  const statement = moduleStatements(files.find((file) => file.path === path)!.nf)[index]!;
  return {
    kind: "declaration.remove",
    target: { kind: "node", path, id: statement.id, occurrence: [index] },
    ...(comments === undefined ? {} : { comments }),
  };
}

/**
 * A part's instance module under a `jsx` placement on the candidate `files`, numbered past its
 * modules: in `directory`, else beside the mount module (a program's part).
 */
function instanceModuleOn(
  fill: FilledTemplate,
  placement: FilledTemplatePlacement,
  files: readonly NormFile[],
  directory: string | undefined,
): string | undefined {
  return filledTemplateInstanceModuleV1(
    fill,
    placement,
    files,
    new Set(files.map((file) => file.path)),
    directory,
  );
}

type CollectionStatementV1 = NonNullable<ReturnType<typeof collectionStatementFromNode>>;

/** A field type as a collection `fields` descriptor names it; an `enum-set` is a multiple enum. */
const descriptorType = (field: FieldSpec): string =>
  field.type.kind === "string"
    ? "text"
    : field.type.kind === "reference"
      ? "relationship"
      : field.type.kind === "enum-set"
        ? "multiple enum"
        : field.type.kind;

/**
 * What a collection update changes beyond additions, one line per change, each with the way
 * forward: `[]` when every change adds. Additions are a new field that is optional or has a
 * default, a new optional relationship or any join, and values added to an enum field that keeps
 * the rest; an enum field `enumChanged` names (a `collection.field.add` that renames or removes
 * values) may change its values. A number's decimals are display metadata and never a change.
 */
function nonAdditiveChangesV1(
  actual: CollectionStatementV1,
  candidate: CollectionStatementV1,
  enumChanged: (field: string) => boolean,
): readonly string[] {
  const same = (a: unknown, b: unknown) =>
    a === undefined || b === undefined
      ? a === b
      : libraryTemplateTableJsonV1(a) === libraryTemplateTableJsonV1(b);
  const stored = (field: FieldSpec | undefined) =>
    field?.type.kind !== "number" ? field : { ...field, type: { kind: "number" } };
  const lines: string[] = [];
  // A changed relationship is reported once, not again as its stored field.
  const reported = new Set<string>();
  for (const [name, relation] of Object.entries(actual.relations ?? {})) {
    const next = candidate.relations?.[name];
    if (same(next, relation)) continue;
    if (relation.kind === "relationship") reported.add(relation.sourceField);
    lines.push(
      `- ${name}: relationship ${next === undefined ? "removed" : "changed"}. Keep it as recorded.`,
    );
  }
  for (const [name, relation] of Object.entries(candidate.relations ?? {})) {
    // A new join stores nothing; a new link is optional.
    if (
      actual.relations?.[name] === undefined &&
      relation.kind === "relationship" &&
      relation.required
    ) {
      reported.add(relation.sourceField);
      lines.push(`- ${name}: added as a required relationship. Add it optional.`);
    }
  }
  for (const [name, field] of Object.entries(actual.fields)) {
    const next = candidate.fields[name];
    if (
      same(stored(next), stored(field)) ||
      enumFieldWidenedV1(field, next) ||
      (enumChanged(name) && enumFieldValuesChangedV1(field, next))
    )
      continue;
    if (reported.has(name)) continue;
    if (next === undefined) {
      lines.push(
        `- ${name}: removed. Send the update with it, then remove it by editing the collection's declaration in source.`,
      );
      continue;
    }
    const before = descriptorType(field);
    const after = descriptorType(next);
    if (before !== after) {
      // Between an enum of one value and a multiple enum, the field add's retype refusal holds the
      // steps (`enumRetypeMessageV1`), which the line's bound has no room for.
      const multiple = next.type.kind === "enum-set";
      lines.push(
        (field.type.kind === "enum" || field.type.kind === "enum-set") &&
          (next.type.kind === "enum" || multiple)
          ? `- ${name}: made a ${multiple ? "multiple" : "single"} enum; it is declared a ${multiple ? "single" : "multiple"} enum, and a stored value keeps its form. Keep it as recorded; a collection.field.add of ${name} with its values and multiple: ${String(multiple)} prints the steps that move its values to a new field.`
          : `- ${name}: type changed from ${before} to ${after}. Keep it as recorded; for ${after} values, add a new optional field and copy each value into it with data_update.`,
      );
      continue;
    }
    const kept = lines.length;
    if (
      (field.type.kind === "enum" || field.type.kind === "enum-set") &&
      (next.type.kind === "enum" || next.type.kind === "enum-set")
    ) {
      const after = next.type.values;
      const removed = field.type.values.filter((value) => !after.includes(value));
      // A long list is cut inside the line, so the line still fits the message.
      const listed = removed.slice(0, ENUM_VALUES_LISTED).map((value) => JSON.stringify(value));
      if (removed.length > listed.length)
        listed.push(`… and ${String(removed.length - listed.length)} more`);
      if (removed.length > 0)
        lines.push(
          `- ${name}: enum value${removed.length === 1 ? "" : "s"} ${listed.join(", ")} removed. To rename or remove enum values, send a collection.field.add of ${name} with rename or remove.`,
        );
    }
    if (field.optional === true && next.optional !== true)
      lines.push(
        `- ${name}: made required. Keep it optional in this update; to require it, fill each row with data_update, then edit the declaration in source to set required: true.`,
      );
    if (field.optional !== true && next.optional === true)
      lines.push(
        `- ${name}: made optional. Keep it required in this update; to make it optional, edit the declaration in source.`,
      );
    if (!same(field.default, next.default))
      lines.push(
        `- ${name}: default changed. Keep its default in this update; to change it, edit the declaration in source.`,
      );
    if (field.unique !== next.unique)
      lines.push(
        `- ${name}: unique ${next.unique === true ? "added" : "removed"}. Keep it as recorded.`,
      );
    if (lines.length === kept) lines.push(`- ${name}: changed. Keep it as recorded.`);
  }
  // A new field is optional, or required with a default that fills the rows already stored.
  for (const [name, field] of Object.entries(candidate.fields)) {
    if (
      actual.fields[name] === undefined &&
      field.optional !== true &&
      field.default === undefined &&
      !reported.has(name)
    )
      lines.push(
        `- ${name}: added as required without a default. Add it optional, or give it a default.`,
      );
  }
  return lines;
}

/** The removed enum values an additions-only line names before it counts the rest. */
const ENUM_VALUES_LISTED = 8;

/** The longest additions-only refusal message, in UTF-8 bytes: a diagnostic message's bound. */
const NOT_ADDITIVE_MESSAGE_BYTES = 512;

/** The additions-only refusal of `changes` to collection `name`: the lines that fit, then how many more. */
function notAdditiveMessageV1(name: string, changes: readonly string[]): string {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  let message = `An update may only add fields to collection ${name}, each optional or with a default:`;
  for (const [index, line] of changes.entries()) {
    const rest = changes.length - index - 1;
    const more = rest === 0 ? "" : `\n- and ${String(rest)} more.`;
    if (bytes(`${message}\n${line}${more}`) > NOT_ADDITIVE_MESSAGE_BYTES) {
      return `${message}\n- and ${String(changes.length - index)} more.`;
    }
    message += `\n${line}`;
  }
  return message;
}

function diagnostic(
  code: string,
  message: string,
  id: string,
  params: Readonly<Record<string, JsonValue>>,
): CatalogInstanceDiagnosticV1 {
  return Object.freeze({ code, fault: "user", message, repair: Object.freeze({ id, params }) });
}
/** A node address of one module: a node handle, or a region below one. */
interface ChangeSetPlace {
  readonly path: string;
  readonly occurrence?: readonly number[];
}

/** Whether `node` is `outer` or lies inside it: one module, and `outer`'s occurrence a prefix of `node`'s. */
function nodeInside(node: ChangeSetPlace, outer: ChangeSetPlace): boolean {
  return (
    node.path === outer.path &&
    node.occurrence !== undefined &&
    outer.occurrence !== undefined &&
    outer.occurrence.every((step, at) => node.occurrence![at] === step)
  );
}

const nodeHandle = (handle: unknown): NfNodeHandleV1 | undefined =>
  typeof handle === "object" && handle !== null && (handle as NfNodeHandleV1).kind === "node"
    ? (handle as NfNodeHandleV1)
    : undefined;

/**
 * What one `nf-edit` operation takes away on the basis `files`, with how a message says so:
 * `removes` (a removed element), `replaces` (a replaced expression), `away` (an element a move
 * takes to another module; a move within one module keeps what it moves), and `sets` (the value
 * of the attribute a property operation names, or the children `jsx.content.set` replaces; `what`
 * names that region).
 */
function changeSetTaken(
  files: readonly NormFile[],
  operation: NfOperationV1,
): readonly {
  readonly place: ChangeSetPlace;
  readonly kind: "removes" | "replaces" | "away" | "sets";
  readonly what?: string;
}[] {
  const target = "target" in operation ? nodeHandle(operation.target) : undefined;
  if (target === undefined) return [];
  if (operation.kind === "jsx.remove") return [{ place: target, kind: "removes" }];
  if (operation.kind === "expression.replace") return [{ place: target, kind: "replaces" }];
  if (operation.kind === "jsx.move")
    return nodeHandle(operation.parent)?.path !== target.path
      ? [{ place: target, kind: "away" }]
      : [];
  if (
    operation.kind !== "jsx.property.set" &&
    operation.kind !== "jsx.property.remove" &&
    operation.kind !== "jsx.content.set"
  )
    return [];
  const file = files.find((row) => row.path === target.path);
  const element =
    file === undefined || target.occurrence === undefined
      ? undefined
      : nodeAtPath(file.nf, target.occurrence);
  if (element === undefined || !Element.is(element)) return [];
  const at = target.occurrence!;
  if (operation.kind === "jsx.content.set") {
    return Array.from({ length: Element.contentChildCount(element) }, (_, i) => ({
      place: { path: target.path, occurrence: [...at, Element.contentChildSlot(element, i)] },
      kind: "sets" as const,
      what: "the children",
    }));
  }
  return Element.attrs(element).flatMap((attr, slot) =>
    Attr.is(attr) && Attr.name(attr) === operation.name
      ? [
          {
            place: { path: target.path, occurrence: [...at, Element.slots.attrList, slot] },
            kind: "sets" as const,
            what: `the value of attribute ${operation.name}`,
          },
        ]
      : [],
  );
}

/**
 * KST_BATCH_CONFLICT for change set entry `index`, an `nf-edit` whose node another entry takes away on the
 * basis `files`. Takers are looked up in passes: elements other
 * entries remove and expressions they replace; elements their moves take to another module
 * (`element-moved`, for the entry's target only: a destination there is `move-destination`);
 * then attribute values and children their element operations set. `moved`: the executor
 * refused the entry's handle as moved (KST_SOURCE_OPERATION_INAPPLICABLE `moved`), so moves are looked up first, and it
 * decides the reason when no taker is found. The message names the taking entry and what it
 * does, and whether the entry's target or a move's destination parent or sibling is taken.
 */
export function catalogChangeSetLostEntryV1(
  files: readonly NormFile[],
  entries: readonly CatalogBatchEntryV1[],
  index: number,
  moved = false,
): CatalogInstanceDiagnosticV1 {
  const entry = entries[index]!;
  const first = entry.kind === "nf-edit" ? entry.operations[0] : undefined;
  const handles =
    first === undefined || !("target" in first)
      ? []
      : [
          [nodeHandle(first.target), "target"] as const,
          ...(first.kind === "jsx.move"
            ? [
                [nodeHandle(first.parent), "destination"] as const,
                ...(first.placement.kind === "before" || first.placement.kind === "after"
                  ? [[nodeHandle(first.placement.sibling), "destination"] as const]
                  : []),
              ]
            : []),
        ];
  const takers = entries.flatMap((other, at) =>
    at === index || other.kind !== "nf-edit"
      ? []
      : other.operations.flatMap((operation) =>
          changeSetTaken(files, operation).map((row) => ({ ...row, at })),
        ),
  );
  const passes: readonly (readonly string[])[] = moved
    ? [["away"], ["removes", "replaces"], ["sets"]]
    : [["removes", "replaces"], ["away"], ["sets"]];
  for (const kinds of passes) {
    for (const taker of takers) {
      if (!kinds.includes(taker.kind)) continue;
      const role = handles.find(
        ([handle, named]) =>
          handle !== undefined &&
          nodeInside(handle, taker.place) &&
          (taker.kind !== "away" || named === "target"),
      )?.[1];
      if (role === undefined) continue;
      if (taker.kind === "away") {
        return diagnostic(
          "KST_BATCH_CONFLICT",
          `Entry ${index} edits an element that entry ${taker.at} moves to another module; leave one of them out`,
          "fix-batch-conflict",
          { reason: "element-moved", entries: [index] },
        );
      }
      const taken =
        taker.kind === "sets"
          ? `${taker.what} that entry ${taker.at} ${taker.what === "the children" ? "replaces" : "sets"}`
          : `that entry ${taker.at} ${taker.kind}`;
      return diagnostic(
        "KST_BATCH_CONFLICT",
        role === "target"
          ? `Entry ${index} edits an element ${taker.kind === "sets" ? `held in ${taken}` : taken}; leave one of them out`
          : `Entry ${index} moves an element into or beside an element ${taker.kind === "sets" ? `held in ${taken}` : taken}; leave one of them out`,
        "fix-batch-conflict",
        { reason: "element-replaced", entries: [index] },
      );
    }
  }
  if (moved) {
    return diagnostic(
      "KST_BATCH_CONFLICT",
      `Entry ${index} edits an element that another entry of the set moves to another module; leave one of them out`,
      "fix-batch-conflict",
      { reason: "element-moved", entries: [index] },
    );
  }
  // Another entry (a template instance or assembly update) replaced code the entry names: its target, or a move's destination parent or sibling.
  return diagnostic(
    "KST_BATCH_CONFLICT",
    first?.kind === "jsx.move"
      ? `Entry ${index} moves an element whose target, destination parent or sibling another entry of the set replaces; leave one of them out`
      : `Entry ${index} edits an element that another entry of the set replaces; leave one of them out`,
    "fix-batch-conflict",
    { reason: "element-replaced", entries: [index] },
  );
}

/** The `application_write` operations a refusal of an assembly's record offers, as the model sends them. */
const assemblyReplaceCall = (id: string) =>
  `application_write operation {kind:"assembly.update",id:"${id}",changes:{repair:{kind:"replace"}}}`;
const assemblyDetachCall = (id: string) =>
  `application_write operation {kind:"assembly.detach",id:"${id}"}`;
/**
 * KST_TEMPLATE_VERSION_UNAVAILABLE when the library does not hold assembly `id`'s blueprint at its pinned version, or
 * undefined when it does. `library` is the
 * library's record of that blueprint. A blueprint gone from the library leaves only detaching the
 * assembly; another version needs an assembly upgrade, which resets every part's state.
 */
export function catalogAssemblyBlueprintRefusalV1(
  id: string,
  pin: { readonly name: string; readonly version: string },
  library: LibraryBlueprintRecordV1 | undefined,
): CatalogInstanceDiagnosticV1 | undefined {
  if (library === undefined)
    return diagnostic(
      "KST_TEMPLATE_VERSION_UNAVAILABLE",
      `Blueprint ${pin.name} is no longer in the library; ` +
        `${assemblyDetachCall(id)} detaches assembly ${id} and keeps every part as a template instance`,
      "detach-assembly",
      { id },
    );
  if (library.version === pin.version) return undefined;
  return diagnostic(
    "KST_TEMPLATE_VERSION_UNAVAILABLE",
    `Assembly ${id} pins blueprint ${pin.name} version ${pin.version}, which the library no longer holds (it holds ${library.version}); ` +
      `application_write operation {kind:"assembly.update",id:"${id}",changes:{repair:{kind:"upgrade",versions:"current"}}} upgrades it to ${library.version} and resets every part's state`,
    "upgrade-assembly",
    { id, versions: "current" },
  );
}
/**
 * The fill at a refusal slot address (`list/rowActions[2]/route`) in the update's fills and in the
 * recorded fills; a list item corresponds to the recorded item with its stable key.
 */
function fillsAt(
  next: Readonly<Record<string, TemplateFillValue>>,
  recorded: Readonly<Record<string, TemplateFillValue>>,
  address: string,
): { readonly kept?: TemplateFillValue; readonly before?: TemplateFillValue } {
  let here = next,
    there: Readonly<Record<string, TemplateFillValue>> | undefined = recorded;
  const steps = address.split("/");
  for (const step of steps.slice(0, -1)) {
    const match = /^([^[\]]+)(?:\[(\d+)\])?$/u.exec(step);
    if (match === null) return {};
    const value: TemplateFillValue | undefined = here[match[1]!],
      counterpart: TemplateFillValue | undefined = there?.[match[1]!];
    const item =
      value?.kind === "child-template" && match[2] === undefined
        ? value
        : value?.kind === "child-list" && match[2] !== undefined
          ? value.items[Number(match[2])]
          : undefined;
    if (item === undefined) return {};
    here = item.fills;
    there =
      counterpart?.kind === "child-template"
        ? counterpart.fills
        : counterpart?.kind === "child-list" && item.key !== undefined
          ? counterpart.items.find((row) => row.key === item.key)?.fills
          : undefined;
  }
  const last = steps[steps.length - 1]!;
  return { kept: here[last], before: there?.[last] };
}

/**
 * A KST_TEMPLATE_FILL_COMBINATION_UNLISTED for a value this update kept from the recorded fills: the project no longer lists it
 * (for example the page a route fill names was removed), so the update did not supply a bad value.
 */
function recordedFillRefusal(
  row: CatalogInstanceDiagnosticV1,
  recorded: Readonly<Record<string, TemplateFillValue>>,
  next: Readonly<Record<string, TemplateFillValue>>,
): CatalogInstanceDiagnosticV1 {
  const slot = row.repair.params?.slot;
  if (row.code !== "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" || typeof slot !== "string") return row;
  const { kept, before } = fillsAt(next, recorded, slot);
  if (
    kept === undefined ||
    before === undefined ||
    libraryTemplateTableJsonV1(kept) !== libraryTemplateTableJsonV1(before)
  )
    return row;
  return diagnostic(
    "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    `${row.message}. The instance recorded this value and the project no longer lists it; give a listed value or remove it`,
    row.repair.id,
    { ...row.repair.params, recorded: true },
  );
}
type Refused = Extract<CatalogInstanceResultV1, { kind: "refused" }>;
type UpdateQuery = Extract<CatalogInstanceQueryV1, { kind: "update" }>;
type AssemblyQuery = Extract<CatalogInstanceQueryV1, { kind: "assembly-update" }>;
const refuse = (row: CatalogInstanceDiagnosticV1): Refused => ({
  kind: "refused",
  diagnostics: [row],
});
type DivergedMember = {
  readonly key: string;
  readonly use: number;
  readonly name: string;
  readonly path: string;
};
/**
 * The `changes` an instance update was sent with, by the update query its caller sent. An update the
 * core derives (an append's lowering, a field add's write, a page link, a merged update) holds none.
 */
const sentChanges = new WeakMap<object, Readonly<Record<string, unknown>>>();
/**
 * The `changes` an assembly update was sent with, by the update query its caller sent: a refusal
 * that prints the update again keeps them, its placements changed.
 */
const sentAssemblyChanges = new WeakMap<object, Readonly<Record<string, unknown>>>();
/** `query`, an assembly update its caller sent as `changes` (the operation's own form). */
export function sentCatalogAssemblyUpdateV1<Q extends object>(
  query: Q,
  changes: Readonly<Record<string, unknown>>,
): Q {
  sentAssemblyChanges.set(query, changes);
  return query;
}
/**
 * `query`, an instance update its caller sent as `changes` (the operation's own form, references
 * unnamed): a KST_TEMPLATE_INSTANCE_DIVERGED refusal of it prints it back with the replace repair.
 */
export function sentCatalogInstanceUpdateV1<Q extends object>(
  query: Q,
  changes: Readonly<Record<string, unknown>>,
): Q {
  sentChanges.set(query, changes);
  if (changes.fills !== undefined) sentFills.set(query, changes.fills);
  return query;
}
/**
 * The `changes.fills` an instance update's caller sent, by the update query that carries them:
 * the sent query, or one the core builds from it, such as a field add's merged update
 * (`withSentCatalogInstanceFillsV1`). `updateStep` checks them against the record
 * (`updateFillsDefectV1`); a derived update's own fills are not checked.
 */
const sentFills = new WeakMap<object, unknown>();
/** `to`, an update built from the sent update `from`, carrying the fills `from` was sent with. */
export function withSentCatalogInstanceFillsV1<Q extends object>(from: object, to: Q): Q {
  if (sentFills.has(from)) sentFills.set(to, sentFills.get(from));
  return to;
}
/**
 * KST_TEMPLATE_INSTANCE_DIVERGED: the instance `id` has hand edits. Detach keeps them as ordinary code; the update repair
 * in `replace` discards them. `members` names the edited members when the recorded fills regenerate. With `sent`, the
 * `changes` of the refused update, the message prints that update with the replace repair first and detach after. An
 * assembly update's conflict refusal (`resend`) says to send the refused write again after a repair: the repair
 * changes only the part.
 */
function divergedRefusal(
  id: string,
  what: string,
  members?: readonly DivergedMember[],
  sent?: Readonly<Record<string, unknown>>,
  conflicts?: readonly CatalogMergeConflictV1[],
  resend?: true,
): Refused {
  const edited =
    conflicts !== undefined
      ? `: ${conflicts
          .slice(0, 4)
          .map(
            (row) =>
              `in ${row.member}${row.path === undefined ? "" : ` in ${row.path}`}${row.slot === undefined ? "" : `, slot ${row.slot}`}, the hand edit changed ${row.edit} and the update changes ${row.update}`,
          )
          .join("; ")}${conflicts.length > 4 ? `; and ${conflicts.length - 4} more` : ""}`
      : members === undefined
        ? ""
        : members.length === 0
          ? " (its imports or recorded fills changed)"
          : ` (code differing from its recorded fills: ${members.map((member) => `${member.name} in ${member.path}`).join(", ")})`;
  return refuse(
    diagnostic(
      "KST_TEMPLATE_INSTANCE_DIVERGED",
      sent === undefined
        ? `${what}${edited}. application_write operation {kind:"instance.detach",id:"${id}"} keeps the edits as ordinary code; ` +
            `{kind:"instance.update",id:"${id}",changes:{repair:{kind:"replace",discardEdits:true}}} discards them` +
            (resend === undefined
              ? ""
              : ". Send one of the two alone as its own application_write; after it saves, send the refused application_write again, unchanged.")
        : `${what}${edited}. To apply this update, send it again with the repair added: application_write operation ` +
            `${JSON.stringify({ kind: "instance.update", id, changes: { repair: { kind: "replace", discardEdits: true }, ...sent } })}. ` +
            `That rebuilds ${id}'s code from its slots and discards every hand edit in it, including those that do not conflict. To keep the edits as ordinary code and stop using ${id}'s slots, ` +
            `send {kind:"instance.detach",id:"${id}"} instead.`,
      "detach-catalog-instance",
      {
        id,
        replace: { kind: "replace", discardEdits: true },
        ...(members === undefined ? {} : { members: members.map((member) => ({ ...member })) }),
        ...(conflicts === undefined ? {} : { conflicts: conflicts.map((row) => ({ ...row })) }),
      },
    ),
  );
}
/**
 * A collection template's fields in the order the source declares collection `name` (the part's
 * current name). Recorded fills are canonical JSON with sorted keys, so refilling them as recorded
 * would reorder `collection()`: the declared fields come first in source order, then fields the
 * source does not declare yet, in their given order.
 */
function declarationOrdered(
  table: TemplateSlotTable,
  fills: Record<string, TemplateFillValue>,
  files: readonly NormFile[],
  name: string | undefined,
): Record<string, TemplateFillValue> {
  const of = blueprintCollectionOfV1(table, fills as BlueprintRawFillsV1);
  const fill = of?.fieldsSlot === undefined ? undefined : fills[of.fieldsSlot];
  if (
    of === undefined ||
    name === undefined ||
    fill?.kind !== "literal" ||
    fill.value === null ||
    typeof fill.value !== "object" ||
    Array.isArray(fill.value)
  )
    return fills;
  const declared = blueprintDeclaredCollectionV1(files, name);
  if (declared === undefined) return fills;
  const given = fill.value as Readonly<Record<string, JsonValue>>;
  const keys = [
    ...Object.keys(declared).filter((key) => Object.hasOwn(given, key)),
    ...Object.keys(given).filter((key) => !Object.hasOwn(declared, key)),
  ];
  return {
    ...fills,
    [of.fieldsSlot!]: {
      kind: "literal",
      value: Object.fromEntries(keys.map((key) => [key, given[key]!])),
    },
  };
}

/** An instance step's state sites against the final candidate, and those it pairs. */
interface Relation {
  readonly pairs: readonly CatalogSourceCorrespondenceV1["catalogPairs"][number][];
  readonly previous: readonly CatalogSourceSiteV1[];
  readonly next: readonly CatalogSourceSiteV1[];
}
/**
 * One step of a plan: its operations, built from the record it writes (none for a removal) once
 * the record is sealed, and its relation against the final candidate.
 */
interface Step {
  readonly record?: InstanceRecordV1;
  /** The record keeps its seal: a part restored as history holds it after it diverged, or an update merged with hand edits. */
  readonly sealed?: true;
  /** An update of a diverged instance merged with its hand edits: what it kept. */
  readonly merged?: CatalogInstanceMergedV1;
  /** The recorded children an update's sent child lists left out, which it removed. */
  readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
  /** The recorded field lists the update left fields out of that the collection no longer declares. */
  readonly stale?: readonly CatalogStaleFieldsV1[];
  /** The fields an assembly update put back in a declaration a hand edit removed them from. */
  readonly restored?: readonly CatalogRestoredFieldsRowV1[];
  readonly build: (record: InstanceRecordV1 | undefined) => readonly NfOperationV1[];
  readonly relate?: (files: readonly NormFile[]) => Relation | Refused;
}

/**
 * The seals a run writes onto its unsealed records' root markers (`NfOperationsInputV1.reseal`):
 * the replacement markers read off the run's trees. The run then equals the sealed list, which
 * builds those records into its operands.
 */
type Reseal = (files: readonly NormFile[]) => ReadonlyMap<string, NormNode>;

/** `{ merged, removedChildren, stale, restored }` with the merges, removed children, stale field lists and restored fields `steps` hold, each left out when none. */
function mergedOf(steps: readonly Step[]): {
  readonly merged?: readonly CatalogInstanceMergedV1[];
  readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
  readonly stale?: readonly CatalogStaleFieldsV1[];
  readonly restored?: readonly CatalogRestoredFieldsRowV1[];
} {
  const merged = steps.flatMap((step) => (step.merged === undefined ? [] : [step.merged]));
  const removedChildren = steps.flatMap((step) => step.removedChildren ?? []);
  const stale = steps.flatMap((step) => step.stale ?? []);
  const restored = steps.flatMap((step) => step.restored ?? []);
  return {
    ...(merged.length === 0 ? {} : { merged }),
    ...(removedChildren.length === 0 ? {} : { removedChildren }),
    ...(stale.length === 0 ? {} : { stale }),
    ...(restored.length === 0 ? {} : { restored }),
  };
}

/**
 * The one refusal of hand edits an update cannot keep among `diagnostics`: conflicting ones, a
 * deleted member, a comment with no place. Each repair discards the edits. Undefined for any other.
 */
function handEditRefusal(
  diagnostics: readonly CatalogInstanceDiagnosticV1[],
): CatalogInstanceDiagnosticV1 | undefined {
  const [row, ...rest] = diagnostics;
  return rest.length === 0 &&
    row !== undefined &&
    ((row.code === "KST_TEMPLATE_INSTANCE_DIVERGED" && row.repair.params.conflicts !== undefined) ||
      row.code === "KST_TEMPLATE_INSTANCE_MEMBER_MISSING" ||
      row.code === "KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE")
    ? row
    : undefined;
}

/** The operations that empty a starter placeholder page file and remove it, so a page is written there anew. */
function placeholderRemovalV1(file: NormFile): NfOperationV1[] {
  const operations = moduleStatements(file.nf)
    .flatMap((statement, at): NfOperationV1[] =>
      declarationLocalNames(statement).length === 0
        ? []
        : [
            {
              kind: "declaration.remove",
              target: { kind: "node", path: file.path, id: statement.id, occurrence: [at] },
            },
          ],
    )
    .reverse();
  operations.push({ kind: "module.remove", path: file.path });
  return operations;
}

/**
 * `build` once per record object: a step built again for the same record gives the same operation
 * objects, so a plan's runs of the same list share one outcome (`applyOnContext`).
 */
function memoBuild(
  build: (record: InstanceRecordV1 | undefined) => readonly NfOperationV1[],
): Step["build"] {
  const built = new Map<InstanceRecordV1 | undefined, readonly NfOperationV1[]>();
  return (record) => {
    let operations = built.get(record);
    if (operations === undefined) {
      operations = build(record);
      built.set(record, operations);
    }
    return operations;
  };
}

/**
 * Whether every reused create plan and run is also computed afresh and compared, throwing on a
 * difference (`KARST_REUSE_ASSERT=assert`; every Vitest lane sets it).
 */
export const catalogReuseAssertV1 = reuseAssertEnabled;

/**
 * Test lane only (`catalogReuseAssertV1`): a batch plan's `outcome` of its working batch
 * (`batchRun`) equals one application of `input` from the basis, byte for byte (`runView`), printed
 * or as trees.
 */
function catalogFoldAuditV1(
  outcome: NfOperationsOutcomeV1 | NfOperationTreesOutcomeV1,
  input: NfOperationsInputV1,
  printed: boolean,
): void {
  if (!catalogReuseAssertV1()) return;
  workCount("catalog.batch.fold-audits");
  const fresh = workUnobserved(() =>
    printed ? applyNfOperationsV1(input) : applyNfOperationTreesV1(input),
  );
  if (runView(fresh, printed) !== runView(outcome, printed))
    throw new Error("A catalog plan's fold differs from its operations applied from the basis");
}

/**
 * `value` as JSON for reuse keys and audits: object keys sorted, a map or set as its entries, and
 * `undefined` kept apart from an absent key. A function, symbol or bigint throws: its content
 * would be left out of the key.
 */
export function catalogReuseJsonV1(value: unknown): string {
  return JSON.stringify(value, function (_key, item: unknown) {
    if (item === undefined) return "\u0000undefined";
    if (typeof item === "function" || typeof item === "symbol" || typeof item === "bigint")
      throw new TypeError(`A reuse key reads no ${typeof item}`);
    if (item instanceof Map) return { "\u0000map": [...item] };
    if (item instanceof Set) return { "\u0000set": [...item] };
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    const sorted: Record<string, unknown> = {};
    for (const name of Object.keys(item).sort())
      sorted[name] = (item as Record<string, unknown>)[name];
    return sorted;
  });
}

/**
 * A run's outcome as its reader reads it, byte for byte: a trees reader its modules' NF alone, a
 * printed reader also every source, issued table, hunk, kept node, result and alias
 * (`catalogFoldAuditV1`).
 */
const runView = (outcome: NfOperationsOutcomeV1 | NfOperationTreesOutcomeV1, printed: boolean) => {
  if (outcome.kind !== "applied") return catalogReuseJsonV1(outcome);
  const files = outcome.files.map((file) => [
    file.path,
    file.nf.id,
    file.imports,
    file.unresolvedProjectImports,
    ...(printed ? [file.sourceComments?.sourceFingerprint] : []),
  ]);
  if (!printed || !("changed" in outcome)) return catalogReuseJsonV1(files);
  return catalogReuseJsonV1({
    files,
    verification: outcome.verification,
    changed: outcome.changed.map((row) => [
      row.path,
      row.created,
      row.text,
      row.file.nf.id,
      // The issued tables: spans, name rows, comment rows and inline server offsets.
      issuedNormalizationOfV1(row.file),
      row.hunks,
      row.reprinted,
      row.kept,
    ]),
    removed: outcome.removed,
    directPaths: outcome.directPaths,
    trustedPaths: outcome.trustedPaths,
    operations: outcome.operations,
    aliases: outcome.aliases,
  });
};

/** A planned batch as its readers read it, its printed run byte for byte (`runView`), for audits. */
export const catalogBatchPlanViewV1 = (
  plan: Extract<CatalogBatchResultV1, { readonly kind: "planned" }>,
): string =>
  catalogReuseJsonV1({
    operations: plan.operations,
    printed: plan.printed === undefined ? null : runView(plan.printed.outcome, true),
    sourceRelation: plan.sourceRelation,
    owners: plan.owners,
    entries: plan.entries,
  });

/** What one removal run removes. */
interface RemovalSet {
  /** The template instances whose code goes, found by markers. */
  readonly removed: readonly Tree[];
  /** The assembly records that go. */
  readonly held: readonly Held[];
  /** Collection parts of a removed assembly, which stay template instances without their backlink. */
  readonly kept: readonly Tree[];
  /** Hand-written module declarations that go, by basis statement handle. */
  readonly declarations: readonly NfNodeHandleV1[];
  /** An assembly removal's report row. */
  readonly assembly?: CatalogRemovalV1["assembly"];
  /** An `area.delete`'s area and the rest of its plan: the record, the tags that stay behind, and its report rows. */
  readonly area?: { readonly slug: string; readonly plan: ApplicationAreaDeletePlanV1 };
}
/** Where one removal run's roots are placed, found on the basis (`removalPlaces`). */
interface RemovalPlaces {
  /** The `route.remove` and `jsx.remove` operations that take the placements away. */
  readonly placements: readonly NfOperationV1[];
  /** The JSX use sites those remove, which have no successor. */
  readonly mounts: readonly CatalogSourceSiteV1[];
  /** The basis places of those JSX uses, each with the removed instance it mounts. */
  readonly uses: readonly { readonly place: ChangeSetPlace; readonly id: string }[];
  readonly routes: readonly string[];
  /**
   * Clean navigation instances by id: the link keys their fills drop, and whether this run's steps
   * update the instance. In a batch, the first run that drops items from one updates it with every
   * run's keys (`batch`).
   */
  readonly navigation: ReadonlyMap<
    string,
    { readonly keys: ReadonlySet<string>; readonly update: boolean }
  >;
  /** Diverged navigation instances, whose menu item `route.remove` takes with the row. */
  readonly diverged: readonly string[];
  /** Node ids of the code whose menu items the run drops, with its module: their links are dead only where a string still names the route. */
  readonly menus: ReadonlyMap<string, string>;
}
/** The removal step builder's plan for one run (`removalSteps`). */
interface RemovalSteps {
  readonly steps: readonly Step[];
  /** The modules the removed code leaves, which the module rule reads on the final candidate (`emptiedModules`). */
  readonly modules: readonly string[];
  /** Navigation instances outside the run whose menu item goes, by their fills or their code. */
  readonly menu: readonly { readonly instance: string; readonly how: "fills" | "code" }[];
  /** The update step of each clean navigation instance this run updates, by id, which a batch's page links join (`pageLinkSteps`). */
  readonly navigation: ReadonlyMap<
    string,
    { readonly step: Step; readonly keys: ReadonlySet<string> }
  >;
  /** The basis places of the code the run removes, each with the removed object it belongs to: its declarations and the JSX use it removes. */
  readonly places: readonly { readonly place: ChangeSetPlace; readonly id: string }[];
  /** The removed object of each declaration it removes, by `path#name`. */
  readonly names: ReadonlyMap<string, string>;
  /**
   * The in-instance check, over what the run's own operations change: `before` is
   * the candidate without them, `after` with them.
   */
  readonly check: (before: readonly NormFile[], after: readonly NormFile[]) => Refused | undefined;
  /** The report, read on the final candidate, with the modules the module rule kept. */
  readonly report: (
    final: readonly NormFile[],
    kept: readonly CatalogRemovalKeptModuleV1[],
  ) => CatalogRemovalV1;
}

function trees(files: readonly NormFile[]): readonly Tree[] {
  const roots = new Map<string, { record: InstanceRecordV1; root: Member }>();
  const children = new Map<string, Member[]>();
  for (const file of files)
    moduleStatements(file.nf).forEach((declaration, index) => {
      const marker = instanceMetadataV1(declaration);
      if (marker === undefined) return;
      const member = {
        declaration,
        index,
        path: file.path,
        name: declarationName(declaration)!,
        key: Instance.is(marker) ? "root" : InstanceMember.key(marker),
        use: Instance.is(marker) ? 0 : Number(InstanceMember.use(marker)),
      };
      if (Instance.is(marker))
        roots.set(Instance.id(marker), { record: instanceRecordFromNodeV1(marker), root: member });
      else
        children.set(InstanceMember.id(marker), [
          ...(children.get(InstanceMember.id(marker)) ?? []),
          member,
        ]);
    });
  return [...roots]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, root]) => ({ ...root, members: [root.root, ...(children.get(id) ?? [])] }));
}

/** The declarations of `trees`' instances: each root and its listed members, by instance id. */
function ownedDeclarationsOf(found: readonly Tree[]): readonly CatalogOwnedDeclarationV1[] {
  return found.flatMap((tree) =>
    tree.members.map(({ path, name, index }) => ({ instance: tree.record.id, path, name, index })),
  );
}

interface SealCache {
  readonly seal: string;
  readonly reads: readonly (readonly [string, string | undefined])[];
}
const seals = new Map<string, SealCache>();

/** Seal includes canonical code, referenced import identities and all recorded semantics. */
export function catalogInstanceSealV1(
  record: InstanceRecordV1,
  members: readonly Member[],
  files: readonly NormFile[],
): string {
  const modules = new Map(files.map((file) => [file.path, file.nf]));
  const { seal: _seal, id: _id, ...recordFacts } = record;
  const key = libraryTemplateTableJsonV1([
    recordFacts,
    members.map((member) => [member.key, member.use, member.path, member.declaration.id]),
  ]);
  const cached = seals.get(key);
  if (cached !== undefined && cached.reads.every(([path, id]) => modules.get(path)?.id === id))
    return cached.seal;
  const { projected, imports, reads } = instanceProjection(members, modules);
  const seal = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(
      `catalog-instance-seal-v1\0${libraryTemplateTableJsonV1({
        code: instanceCodeProjectionV1(projected),
        imports: [...imports].sort(),
        record: recordFacts,
      })}`,
    ),
  );
  seals.set(key, { seal, reads: [...reads].map((path) => [path, modules.get(path)?.id] as const) });
  return seal;
}

/** One template instance's seal on a file set, with its root declaration's module and name. */
export interface CatalogInstanceSealRowV1 {
  readonly seal: string;
  readonly path: string;
  readonly name: string;
}

/**
 * Each template instance's seal on `files`, by instance id, as its status computes it.
 * Its markers verify (`owned`).
 */
export function catalogInstanceSealsV1(
  files: readonly NormFile[],
): ReadonlyMap<string, CatalogInstanceSealRowV1> {
  return new Map(
    trees(files).map((tree) => [
      tree.record.id,
      {
        seal: catalogInstanceSealV1(tree.record, tree.members, files),
        path: tree.root.path,
        name: tree.root.name,
      },
    ]),
  );
}

/**
 * One project binding a catalog record names by module path and name,
 * and where the record names it: the module holding the record, the record's 1-based line in
 * that module's authenticated source (0 without one), the record kind and id, and the field as a
 * dotted path into the record (`item`, `fills.columns.export`, `overrides.root/detail.value.export`,
 * `params.detail`, `parts.list.placement`).
 */
export interface CatalogRecordNameV1 {
  readonly binding: { readonly path: string; readonly name: string };
  readonly path: string;
  readonly line: number;
  readonly record: "instance" | "assembly";
  readonly id: string;
  readonly field: string;
}

/**
 * Every project binding the catalog records of `files` name:
 * an instance root's `item` and the `item` of each child row its `fills` and `overrides` hold
 * (`project:<path>#<name>`), each `external-reference` fill at any child depth (`{module, export}`),
 * an assembly record's `component` parameters (`{module, export}`) and its parts' stored `jsx`
 * placement parents (`{kind: "component", path, name}`). Records never follow re-exports. Program
 * modules (`karst-programs/`) are not read.
 */
export function catalogRecordNamesV1(files: readonly NormFile[]): readonly CatalogRecordNameV1[] {
  const rows: CatalogRecordNameV1[] = [];
  for (const file of files) {
    if (file.path.startsWith("karst-programs/")) continue;
    const text = authenticatedAuthoredSourceTextOf(file);
    /** The line of the marker that names `id`; 0 without authenticated source. */
    const lineOf = (id: string): number => {
      const at = text === null ? undefined : catalogRecordMarkersNamingV1(text, id)[0]?.index;
      return at === undefined ? 0 : text!.slice(0, at).split("\n").length;
    };
    const named =
      (record: "instance" | "assembly", id: string, line: number) =>
      (path: string, name: string, field: string) =>
        void rows.push({ binding: { path, name }, path: file.path, line, record, id, field });
    for (const statement of moduleStatements(file.nf)) {
      const marker = instanceMetadataV1(statement);
      if (marker === undefined || !Instance.is(marker)) continue;
      const record = instanceRecordFromNodeV1(marker);
      const name = named("instance", record.id, lineOf(record.id));
      const item = (value: JsonValue | undefined, field: string) => {
        if (typeof value !== "string" || !value.startsWith("project:")) return;
        const hash = value.lastIndexOf("#");
        name(value.slice("project:".length, hash), value.slice(hash + 1), field);
      };
      const fill = (value: JsonValue | undefined, field: string): void => {
        if (!object(value)) return;
        if (
          value.kind === "external-reference" &&
          typeof value.module === "string" &&
          typeof value.export === "string"
        ) {
          name(value.module, value.export, `${field}.export`);
          return;
        }
        const children =
          value.kind === "child-template"
            ? [[value, field] as const]
            : value.kind === "child-list" && Array.isArray(value.items)
              ? value.items.map((row, at) => [row, `${field}.items.${at}`] as const)
              : [];
        for (const [row, at] of children) {
          if (!object(row)) continue;
          item(row.item, `${at}.item`);
          fills(row.fills, `${at}.fills`);
        }
      };
      const fills = (value: JsonValue | undefined, field: string) => {
        if (object(value))
          for (const [slot, row] of Object.entries(value)) fill(row, `${field}.${slot}`);
      };
      item(record.item, "item");
      fills(record.fills, "fills");
      for (const [address, entry] of Object.entries(record.overrides ?? {})) {
        if (!object(entry)) continue;
        fill(entry.value, `overrides.${address}.value`);
        fill(entry.base, `overrides.${address}.base`);
      }
    }
    const assembly = assemblyRecordOfModuleV1(file.nf);
    if (assembly === undefined) continue;
    const name = named("assembly", assembly.id, lineOf(assembly.id));
    for (const [param, value] of Object.entries(assembly.params)) {
      // A `component` parameter's value is exactly `{ module, export }` (`blueprintParamWrongKindV1`).
      if (
        object(value) &&
        Object.keys(value).length === 2 &&
        typeof value.module === "string" &&
        typeof value.export === "string"
      ) {
        name(value.module, value.export, `params.${param}`);
      }
    }
    for (const [part, row] of Object.entries(assembly.parts)) {
      const parent =
        row.placement?.kind === "jsx" && object(row.placement.parent)
          ? row.placement.parent
          : undefined;
      if (
        parent?.kind === "component" &&
        typeof parent.path === "string" &&
        typeof parent.name === "string"
      )
        name(parent.path, parent.name, `parts.${part}.placement`);
    }
  }
  return rows;
}

/**
 * The members whose code differs from `expected` (what the recorded fills generate), compared as
 * the seal compares code: each declaration projected with the member's own references.
 */
function divergedMembers(
  members: readonly Member[],
  expected: readonly {
    readonly key: string;
    readonly use: number;
    readonly declaration: NormNode;
  }[],
  files: readonly NormFile[],
): readonly {
  readonly key: string;
  readonly use: number;
  readonly name: string;
  readonly path: string;
}[] {
  const want = new Map(
    expected.map((member) => [JSON.stringify([member.key, member.use]), member.declaration]),
  );
  return instanceProjection(members, new Map(files.map((file) => [file.path, file.nf])))
    .projected.filter((member) => {
      const declaration = want.get(JSON.stringify([member.key, member.use]));
      const placeholder = instanceMemberPlaceholderV1(member.key, member.use);
      return (
        declaration === undefined ||
        instanceDeclarationProjectionV1(declaration, placeholder, member.references).id !==
          instanceDeclarationProjectionV1(member.declaration, placeholder, member.references).id
      );
    })
    .map(({ key, use, name, path }) => ({ key, use, name, path }));
}

/** Each member with the references the seal projects it with, the import identities and the modules read. */
function instanceProjection(members: readonly Member[], modules: ReadonlyMap<string, NormNode>) {
  const project = { moduleAt: (path: string) => modules.get(path) };
  const cache = resolutionCacheV1();
  const reads = new Set(members.map((member) => member.path));
  const imports = new Set<string>();
  const memberFor = (path: string, name: string): Member | undefined =>
    members.find((member) => member.path === path && member.name === name);
  const identity = (value: ResolvedValueV1): string => {
    if (value.kind === "package-export")
      return libraryTemplateTableJsonV1(["package", value.package, value.export]);
    if (value.kind === "package-namespace")
      return libraryTemplateTableJsonV1(["package", value.package, "*"]);
    if (value.kind === "node") {
      const module = modules.get(value.path);
      const target =
        module === undefined ? undefined : nativeTargetAtV1(value.path, module, value.occurrence);
      const name = target?.kind === "decl" ? target.key.localName : declarationName(value.node);
      const member = name === undefined ? undefined : memberFor(value.path, name);
      return member !== undefined
        ? instanceMemberPlaceholderV1(member.key, member.use)
        : target === undefined
          ? libraryTemplateTableJsonV1(["project", value.path, name])
          : nativeTargetKeyV1(target);
    }
    if (value.kind === "opaque") {
      const member = memberFor(value.path, value.binding.name);
      return member === undefined
        ? libraryTemplateTableJsonV1(["project", value.path, value.binding.name])
        : instanceMemberPlaceholderV1(member.key, member.use);
    }
    return "unresolved";
  };
  const scanned = members.map((member) => {
    const module = modules.get(member.path)!;
    const declarations = moduleStatements(module);
    const locals = new Map<string, { target: string; kind: string; imported: string }>();
    for (const statement of declarations) {
      if (ImportDecl.is(statement) && statement.exported !== true)
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          locals.set(ImportDecl.bindingLocal(statement, index), {
            target: ImportDecl.target(statement),
            kind: ImportDecl.targetKind(statement),
            imported: ImportDecl.bindingImported(statement, index),
          });
        }
      // A namespace binding's mode, like a named one's, follows the instance's reads below.
      if (NamespaceImportDecl.is(statement))
        locals.set(NamespaceImportDecl.local(statement), {
          target: NamespaceImportDecl.target(statement),
          kind: NamespaceImportDecl.targetKind(statement),
          imported: "*",
        });
    }
    // The single-declaration wrapper resolves local binders before reporting module imports.
    const sites = referenceSites(
      { kind: "Module", atoms: [], children: [member.declaration] },
      new Set(locals.keys()),
    );
    return { member, module, declarations, locals, sites };
  });
  // An import binding's mode in the seal follows the instance's own reads, not the module's
  // settled mode (BUGS #1482 settles it module-wide, so code outside the instance would move
  // the seal): `value` when a member reads it as a value, else `type`. A value read through an
  // `import type` binding is TS1361, which the gate refuses, so the written mode adds nothing.
  const valueReads = new Set<string>();
  for (const { member, sites } of scanned)
    for (const site of sites)
      if (site.binder === "import" && site.namespace === "value" && !site.inType)
        valueReads.add(`${member.path}\0${site.name}`);
  const projected = scanned.map(({ member, module, declarations, locals, sites }) => {
    const references = new Map(
      members
        .filter((other) => other.path === member.path)
        .map((other) => [other.name, instanceMemberPlaceholderV1(other.key, other.use)]),
    );
    const bindings = moduleBindingsV1(module);
    for (const site of sites) {
      if (
        (site.binder !== "import" && site.binder !== null) ||
        (site.binder === null && references.has(site.name))
      )
        continue;
      const row = locals.get(site.name);
      const binding = bindings.get(site.name);
      const localType =
        site.namespace === "type" && row === undefined
          ? declarations.find(
              (node) =>
                (TypeAliasDecl.is(node) || InterfaceDecl.is(node)) &&
                declarationName(node) === site.name,
            )
          : undefined;
      if (row === undefined && binding === undefined && localType === undefined) continue;
      const mode =
        row === undefined
          ? localType === undefined
            ? "value"
            : "type"
          : valueReads.has(`${member.path}\0${site.name}`)
            ? "value"
            : "type";
      const resolved =
        binding !== undefined
          ? resolveBindingV1(project, member.path, binding, { cache, ownInitializer: false })
          : row?.kind === "project"
            ? resolveExportV1(project, row.target, row.imported, { cache, ownInitializer: false })
            : undefined;
      for (const path of resolved?.reads ?? []) reads.add(path);
      let target =
        localType !== undefined
          ? libraryTemplateTableJsonV1(["project", member.path, site.name])
          : resolved === undefined
            ? row?.kind === "package"
              ? libraryTemplateTableJsonV1(["package", row.target, row.imported])
              : "unresolved"
            : identity(resolved.value);
      // Value resolution can stop at an opaque property initializer; its named binding still has identity.
      if (target === "unresolved" && (row === undefined || row.kind === "project")) {
        const path =
          row === undefined
            ? member.path
            : routeImportBindingV1(row.target, row.imported, (path) => {
                reads.add(path);
                return modules.get(path);
              });
        const module = path === null ? undefined : modules.get(path);
        const name = row?.imported ?? site.name;
        const index =
          module === undefined
            ? -1
            : moduleStatements(module).findIndex((node) =>
                declarationLocalNames(node).includes(name),
              );
        if (module !== undefined && path !== null && index >= 0) {
          const owned = memberFor(path, name);
          target =
            owned === undefined
              ? nativeTargetKeyV1(nativeTargetAtV1(path, module, [index], name))
              : instanceMemberPlaceholderV1(owned.key, owned.use);
        }
      }
      if (mode === "type" && row?.kind === "project") {
        const path = routeImportBindingV1(row.target, row.imported, (path) => {
          reads.add(path);
          return modules.get(path);
        });
        const declaring = path === null ? undefined : modules.get(path);
        // The declaration's local name: a default export's, one of a destructuring's names, or an
        // exported type alias's or interface's, which `declarationLocalNames` does not name.
        const name =
          declaring === undefined
            ? undefined
            : (exportedDeclarationLocalNameV1(declaring, row.imported) ??
              (moduleStatements(declaring).some(
                (node) =>
                  node.exported === true &&
                  (TypeAliasDecl.is(node) || InterfaceDecl.is(node)) &&
                  declarationName(node) === row.imported,
              )
                ? row.imported
                : undefined));
        target =
          name === undefined ? "unresolved" : libraryTemplateTableJsonV1(["project", path, name]);
      }
      const memberReference = target.startsWith("$root") || target.startsWith("$m:");
      if (!memberReference) imports.add(libraryTemplateTableJsonV1([mode, target]));
      references.set(site.name, memberReference ? target : `$i:${target}`);
    }
    return { ...member, references };
  });
  return { projected, imports, reads };
}

/** Persist the admitted, completed fill tree, replacing table objects with item pins. */
function catalogInstanceFillsV1(
  fills: Readonly<Record<string, TemplateFillValue>>,
  itemOf: (table: TemplateSlotTable) => string,
): Readonly<Record<string, JsonValue>> {
  const child = (value: {
    readonly key?: string;
    readonly table: TemplateSlotTable;
    readonly fills: Readonly<Record<string, TemplateFillValue>>;
  }) => ({
    key: value.key!,
    item: itemOf(value.table),
    version: catalogTemplateVersionV1(value.table),
    fills: catalogInstanceFillsV1(value.fills, itemOf),
  });
  return JSON.parse(
    libraryTemplateTableJsonV1(
      Object.fromEntries(
        Object.entries(fills).map(([id, fill]) => [
          id,
          fill.kind === "child-template"
            ? { kind: fill.kind, ...child(fill) }
            : fill.kind === "child-list"
              ? { kind: fill.kind, items: fill.items.map(child) }
              : fill,
        ]),
      ),
    ),
  ) as Readonly<Record<string, JsonValue>>;
}

/** Children a created part takes in one node's child-list slot beyond its blueprint's (`catalogPartAppendsV1`). */
export interface CatalogPartAppendedV1 {
  /** `root` or the child key of the node that holds the slot. */
  readonly node: string;
  readonly slot: string;
  readonly children: SourceTargetCatalogAppendV1["children"];
}

/**
 * `fills`, the request fills of a created blueprint part whose root template is `root`, with each
 * append's children after the children of the `slot` of the one `template` node they hold (the
 * root or a child), and the children each node's slot takes. Refused `none` or `several` when they
 * hold no such node or more than one, as an update's append refuses, and `slot` when the slot is
 * no child list or the blueprint fills it: a created part takes the children only in a slot an
 * update's append would record whole (`markCatalogInstanceFillV1`).
 */
export function catalogPartAppendsV1(
  root: SourceTargetTemplateRefV1,
  fills: SourceTargetTemplateFillsV1,
  appends: readonly SourceTargetCatalogAppendV1[],
):
  | { readonly fills: SourceTargetTemplateFillsV1; readonly appended: CatalogPartAppendedV1[] }
  | { readonly refused: "none" | "several" | "slot" } {
  type Fills = SourceTargetTemplateFillsV1;
  const same = (one: SourceTargetTemplateRefV1, two: SourceTargetTemplateRefV1) =>
    libraryTemplateTableJsonV1(one as unknown as JsonValue) ===
    libraryTemplateTableJsonV1(two as unknown as JsonValue);
  const rowsOf = (value: SourceTargetTemplateFillValueV1 | undefined) =>
    value?.kind === "child-template" ? [value] : value?.kind === "child-list" ? value.items : [];
  const appended: CatalogPartAppendedV1[] = [];
  for (const append of appends) {
    const hits: { readonly node: string; readonly fills: Fills }[] = [];
    const visit = (at: Fills, node: string, template: SourceTargetTemplateRefV1) => {
      if (same(template, append.template)) hits.push({ node, fills: at });
      for (const value of Object.values(at))
        for (const child of rowsOf(value)) visit(child.fills, child.key!, child.template);
    };
    visit(fills, "root", root);
    if (hits.length !== 1) return { refused: hits.length === 0 ? "none" : "several" };
    const [{ node, fills: held }] = hits as [(typeof hits)[number]];
    const value = held[append.slot];
    if (value !== undefined && (value.kind !== "child-list" || value.items.length > 0))
      return { refused: "slot" };
    const row = appended.find((other) => other.node === node && other.slot === append.slot);
    if (row === undefined) appended.push({ node, slot: append.slot, children: append.children });
    else
      appended[appended.indexOf(row)] = { ...row, children: [...row.children, ...append.children] };
  }
  const written = (at: Fills, node: string): Fills => {
    const own = appended.filter((row) => row.node === node);
    const child = (
      item: Extract<SourceTargetTemplateFillValueV1, { kind: "child-list" }>["items"][number],
    ) => ({
      ...item,
      fills: written(item.fills, item.key!),
    });
    return Object.fromEntries([
      ...Object.entries(at).map(([slot, value]) => [
        slot,
        value.kind === "child-template"
          ? { ...value, ...child(value) }
          : value.kind === "child-list"
            ? { ...value, items: value.items.map(child) }
            : value,
      ]),
      ...own.map((row) => [row.slot, { kind: "child-list", items: row.children }]),
    ]) as Fills;
  };
  return { fills: written(fills, "root"), appended };
}

/**
 * Mark a created fill as an instance; an assembly part also records its backlink. `appended`
 * children (`catalogPartAppendsV1`) are recorded as the part's overrides an update's append records
 * for them: each slot's children as requested, under the keys the fill gave them.
 */
export function markCatalogInstanceFillV1(
  fill: FilledTemplate,
  input: {
    readonly id: string;
    readonly table: TemplateSlotTable;
    readonly files: readonly NormFile[];
    readonly path: string;
    readonly itemOf: (table: TemplateSlotTable) => string;
    readonly assembly?: { readonly id: string; readonly part: string };
    readonly appended?: readonly CatalogPartAppendedV1[];
  },
): FilledTemplate {
  const fills = catalogInstanceFillsV1(fill.fills, input.itemOf);
  const overrides = (input.appended ?? []).map(({ node, slot, children }) => {
    let held: JsonValue | undefined;
    const find = (at: Recorded, key: string) => {
      if (key === node) held = at[slot];
      for (const value of Object.values(at))
        for (const child of childRows(value) ?? [])
          find(child.fills as Recorded, child.key as string);
    };
    find(fills, "root");
    const items = childRows(held) ?? [];
    if (items.length !== children.length)
      throw new TypeError(`The appended children of ${node}/${slot} are not its filled ones`);
    return [
      `${node}/${slot}`,
      {
        value: {
          kind: "child-list",
          items: children.map((child, at) => ({ ...child, key: items[at]!.key })),
        },
      },
    ] as const;
  });
  const record: InstanceRecordV1 = {
    id: input.id,
    item: input.itemOf(input.table),
    version: catalogTemplateVersionV1(input.table),
    fills,
    seal: `b3:${"0".repeat(32)}`,
    ...(input.assembly === undefined ? {} : { assembly: input.assembly }),
    ...(overrides.length === 0
      ? {}
      : { overrides: JSON.parse(JSON.stringify(Object.fromEntries(overrides))) as Recorded }),
    ...recordedPrivateNames(fill),
    prints: fill.prints,
  };
  const members: Member[] = [
    {
      key: "root",
      use: 0,
      name: fill.name,
      path: input.path,
      index: 0,
      declaration: fill.declaration,
    },
    ...fill.declarations.map((child, index) => ({
      ...child,
      path: child.path ?? input.path,
      index: index + 1,
    })),
  ];
  // Resolve newly emitted imports against the same retained context used by filling.
  const existing = input.files.find((file) => file.path === input.path);
  const imported = fill.imports
    .filter((row) => row.source.kind !== "project" || row.source.path !== input.path)
    .map((row) => {
      const target = [
        row.source.kind,
        row.source.kind === "project" ? row.source.path : row.source.specifier,
      ];
      return row.imported === "*"
        ? NamespaceImportDecl.build([...target, row.mode, row.local], [])
        : ImportDecl.build(
            [
              ...target,
              ...(row.mode === "type" ? ["type-only"] : []),
              row.mode,
              row.imported,
              row.local,
            ],
            [],
          );
    });
  // Only the seal reads this module: the target's code with the fill's, without its assembly record.
  const code = [
    ...imported,
    ...(existing === undefined ? [] : moduleCodeStatementsV1(existing.nf)),
    ...members.map((member) => member.declaration),
  ];
  const module =
    existing === undefined
      ? makeNode("Module", [], code)
      : withAssemblyRecordV1(existing.nf, undefined, code);
  const files = [
    ...input.files.filter((file) => file.path !== input.path),
    { path: input.path, nf: module, imports: [] },
  ];
  return withFilledTemplateInstanceV1(fill, {
    ...record,
    seal: catalogInstanceSealV1(record, members, files),
  });
}

/** The record's `privateNames`: absent when every private name is its template spelling. */
const recordedPrivateNames = (
  fill: FilledTemplate,
): { readonly privateNames?: TemplatePrivateNamesV1 } =>
  Object.keys(fill.privateNames).length === 0 ? {} : { privateNames: fill.privateNames };

/**
 * A blueprint part's overrides after a fills update. Changed
 * addresses are those whose completed value, without pins, differs between the previous and the
 * next recorded fills; a child slot whose children keep their keys and templates is compared
 * inside them. Provided and fill-completed slots are skipped. An override covers its subtree: a
 * change inside one updates it, and an override at an ancestor absorbs those beneath it. Its
 * `value` is the requested value with pins, provided and fill-completed slots and host facts removed,
 * and without a defaulting slot (a `from:` source that keeps a supplied value) whose value equals
 * what completion computes with the slot omitted (`defaults`), so the default keeps following the
 * schema. Its `base` is the raw expansion value (`bases`, request form), absent when the blueprint
 * does not set the slot. A value equal to its base drops the override. A changed slot whose value is
 * gone while the blueprint sets it cannot be recorded and is returned as `address`.
 */
function partOverridesV1(input: {
  readonly previous: InstanceRecordV1;
  readonly fills: Recorded;
  readonly table: TemplateSlotTable;
  /** The requested fills before completion, and the filled ones, whose children carry their keys. */
  readonly requested: Readonly<Record<string, TemplateFillValue>>;
  readonly filled: Readonly<Record<string, TemplateFillValue>>;
  readonly itemOf: (table: TemplateSlotTable) => string;
  readonly bases: ReadonlyMap<string, JsonValue>;
  readonly lowerExpression?: ((source: string) => NormNode) | undefined;
  /** Completion of the given fills; undefined when completion refuses or is absent. */
  readonly complete: (
    fills: Readonly<Record<string, TemplateFillValue>>,
  ) => Readonly<Record<string, TemplateFillValue>> | undefined;
}):
  | { readonly ok: true; readonly overrides: Recorded }
  | { readonly ok: false; readonly address: string } {
  const same = (left: JsonValue | undefined, right: JsonValue | undefined) =>
    left === undefined || right === undefined
      ? left === right
      : libraryTemplateTableJsonV1(left) === libraryTemplateTableJsonV1(right);
  const parents = new Map<string, string>();
  const nest = (fills: Recorded, node: string) => {
    for (const [slot, value] of Object.entries(fills))
      for (const child of childRows(value) ?? []) {
        parents.set(child.key as string, `${node}/${slot}`);
        nest(child.fills as Recorded, child.key as string);
      }
  };
  nest(input.previous.fills, "root");
  nest(input.fills, "root");
  const changed: string[] = [];
  const diff = (before: Recorded, after: Recorded, node: string) => {
    for (const slot of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const old = childRows(before[slot]),
        next = childRows(after[slot]);
      if (
        old !== undefined &&
        next !== undefined &&
        (before[slot] as Recorded).kind === (after[slot] as Recorded).kind &&
        old.length === next.length &&
        old.every((row, index) => row.key === next[index]!.key && row.item === next[index]!.item)
      ) {
        old.forEach((row, index) =>
          diff(row.fills as Recorded, next[index]!.fills as Recorded, row.key as string),
        );
      } else if (
        !same(
          before[slot] === undefined ? undefined : unpinned(before[slot]!),
          after[slot] === undefined ? undefined : unpinned(after[slot]!),
        )
      ) {
        changed.push(`${node}/${slot}`);
      }
    }
  };
  diff(input.previous.fills, input.fills, "root");
  type Fills = Readonly<Record<string, TemplateFillValue>>;
  type Child = { readonly key?: string; readonly table: TemplateSlotTable; readonly fills: Fills };
  const childrenOf = (fill: TemplateFillValue | undefined): readonly (Child | undefined)[] =>
    fill?.kind === "child-template" ? [fill] : fill?.kind === "child-list" ? fill.items : [];
  const defaulting = (table: TemplateSlotTable, id: string) => {
    const slot = table.slots.find((row) => row.id === id);
    return slot?.from !== undefined && !libraryTemplateSlotFillCompletedV1(table, slot);
  };
  // What completion computes for every defaulting slot when the request omits them all.
  const omitted = (fills: Fills, table: TemplateSlotTable): Fills =>
    Object.fromEntries(
      Object.entries(fills).flatMap(([id, fill]): [string, TemplateFillValue][] => {
        if (defaulting(table, id)) return [];
        const child = (item: Child) => ({ ...item, fills: omitted(item.fills, item.table) });
        return [
          [
            id,
            fill.kind === "child-template"
              ? { ...fill, ...child(fill) }
              : fill.kind === "child-list"
                ? { ...fill, items: fill.items.map(child) }
                : fill,
          ],
        ];
      }),
    );
  const defaults = input.complete(omitted(input.requested, input.table));
  // The requested fills in request form, with the keys the fill assigned (`filled` and `computed`
  // have the same children in the same order); `received` holds what this template's parent passes it.
  const authored = new Map<string, JsonValue>();
  const derived = new Set<string>();
  /** Defaulting slots left out of the value, with their value. */
  const defaulted = new Map<string, JsonValue>();
  const author = (
    table: TemplateSlotTable,
    fills: Fills,
    filled: Fills | undefined,
    computed: Fills | undefined,
    node: string,
    received: Readonly<Record<string, true>>,
    rows: LibraryRowsSourceV1 | undefined,
  ): Recorded => {
    const out: Record<string, JsonValue> = {};
    for (const [id, fill] of Object.entries(fills)) {
      const slot = table.slots.find((row) => row.id === id)!;
      const address = `${node}/${id}`;
      if (Object.hasOwn(received, id) || libraryTemplateSlotFillCompletedV1(table, slot)) {
        derived.add(address);
        continue;
      }
      if (
        defaulting(table, id) &&
        computed?.[id] !== undefined &&
        libraryTemplateTableJsonV1(computed[id]) === libraryTemplateTableJsonV1(fill)
      ) {
        defaulted.set(address, JSON.parse(libraryTemplateTableJsonV1(fill)) as JsonValue);
        continue;
      }
      let value: JsonValue;
      if (fill.kind === "child-template" || fill.kind === "child-list") {
        const passed = libraryPassesThroughV1(slot)
          ? libraryPassedV1(table, slot, received, rows)
          : {
              provided:
                slot.provides !== undefined && fills[slot.provides] !== undefined
                  ? { [slot.provides]: true as const }
                  : {},
              rows: slot.rows === undefined ? undefined : { name: slot.rows },
            };
        const keyed = childrenOf(filled?.[id]),
          completed = childrenOf(computed?.[id]);
        const child = (item: Child, index: number) => {
          const template = catalogItemTemplateV1(input.itemOf(item.table));
          const key = keyed[index]?.key ?? item.key!;
          return {
            key,
            template,
            fills: author(
              item.table,
              item.fills,
              keyed[index]?.fills,
              completed[index]?.fills,
              key,
              passed.provided,
              passed.rows,
            ),
          };
        };
        value =
          fill.kind === "child-template"
            ? { kind: fill.kind, ...child(fill, 0) }
            : { kind: fill.kind, items: fill.items.map(child) };
      } else {
        value = JSON.parse(
          libraryTemplateTableJsonV1(
            fill.kind === "scope-binding" ? { kind: fill.kind, name: fill.name } : fill,
          ),
        ) as JsonValue;
      }
      authored.set(address, value);
      out[id] = value;
    }
    return out;
  };
  author(input.table, input.requested, input.filled, defaults, "root", {}, undefined);
  // Bases carry expression source; the next fills carry its lowered form.
  const lowered = (fill: JsonValue): JsonValue => loweredV1(fill, input.lowerExpression);
  const covers = (outer: string, address: string): boolean => {
    for (
      let at: string | undefined = address;
      at !== undefined;
      at = parents.get(at.slice(0, at.indexOf("/")))
    )
      if (at === outer) return true;
    return false;
  };
  const previous = (input.previous.overrides ?? {}) as Readonly<Record<string, JsonValue>>;
  const touched = new Set<string>();
  for (const address of changed) {
    if (!derived.has(address))
      touched.add(Object.keys(previous).find((owner) => covers(owner, address)) ?? address);
  }
  const addresses = [...new Set([...Object.keys(previous), ...touched])];
  const overrides: Record<string, JsonValue> = {};
  for (const address of addresses) {
    if (addresses.some((outer) => outer !== address && covers(outer, address))) continue;
    if (!touched.has(address)) {
      overrides[address] = previous[address]!;
      continue;
    }
    const base = input.bases.get(address);
    // A slot left at its computed default needs an override only where the blueprint sets another value.
    const value =
      authored.get(address) ?? (base === undefined ? undefined : defaulted.get(address));
    if (value === undefined) {
      if (base === undefined || defaulted.has(address)) continue;
      return { ok: false, address };
    }
    if (base !== undefined && same(lowered(base), value)) continue;
    overrides[address] = base === undefined ? { value } : { base, value };
  }
  return { ok: true, overrides };
}

/** A module's assembly record. */
interface Held {
  readonly record: AssemblyRecordV1;
  readonly path: string;
}
type PartRow = AssemblyPartV1;
/** What placing a part of one assembly plan reads. */
interface AssemblyPlacement {
  readonly id: string;
  readonly blueprint: LibraryBlueprintRecordV1;
  /** The assembly record's `parts` after the plan. */
  readonly parts: Readonly<Record<string, PartRow>>;
  readonly placements: Readonly<Record<string, FilledTemplatePlacement>> | undefined;
}

/**
 * The record's row of a part the assembly owns: `present` with the
 * template instance that carries it, `off` without one. A `placement` the request gave or the
 * part was created at is kept in its stored form, and one that has none (a positional placement)
 * stores nothing; without `placement` the row keeps `stored`. Create and every assembly plan
 * build their rows here.
 */
export function catalogAssemblyPartRowV1(part: {
  readonly instance?: string | undefined;
  readonly placement?: FilledTemplatePlacement | undefined;
  readonly stored?: AssemblyPartV1["placement"];
}): AssemblyPartV1 {
  const placement =
    part.placement === undefined ? part.stored : blueprintStoredPlacementV1(part.placement);
  return {
    state: part.instance === undefined ? "off" : "present",
    ...(part.instance === undefined ? {} : { instance: part.instance }),
    ...(placement === undefined ? {} : { placement }),
  };
}

/**
 * An assembly record sealed over its fields. `borrowed` keeps exactly the entries of the parts
 * still `borrowed`, as the record's validator requires.
 */
export function catalogAssemblyRecordV1(fields: Omit<AssemblyRecordV1, "seal">): AssemblyRecordV1 {
  const borrowed = Object.fromEntries(
    Object.entries(fields.borrowed).filter(([part]) => fields.parts[part]?.state === "borrowed"),
  );
  const record = { ...fields, borrowed };
  return { ...record, seal: assemblyRecordSealV1(record) };
}

export function createCatalogInstancesV1(input: {
  readonly files: readonly NormFile[];
  readonly context?: readonly NormFile[];
  readonly resolveItem: CatalogItemResolverV1;
  readonly itemOf?: (table: TemplateSlotTable) => string;
  /** The source owner of `files` (`TemplateFillOptions.program`): a program id, or null for the project. */
  readonly program: string | null;
  /**
   * Fill options for the instance `id` updates, from the module its root lives in, specialized
   * against the schema `files` declare: the working files, which an earlier step of an assembly update
   * may have changed.
   */
  readonly fillOptions?: (
    id: string,
    files: readonly NormFile[],
  ) => Omit<
    TemplateFillOptions,
    | "instanceKey"
    | "program"
    | "name"
    | "memberNames"
    | "privateNames"
    | "site"
    | "reservedChildKeys"
  >;
  /**
   * Completes the fills of the instance `id` updates against the schema and routes `files` declare.
   * With `recorded`, the instance's recorded fills, the values `fills` kept from them that the fill
   * computes from the schema are computed again (`libraryRecordedSchemaFillsRefreshedV1`), and
   * `stale` lists the kept field lists that left out fields the schema no longer declares.
   */
  readonly completeFills?: (
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    id: string,
    files: readonly NormFile[],
    recorded?: Readonly<Record<string, TemplateFillValue>>,
  ) =>
    | {
        readonly ok: true;
        readonly fills: Readonly<Record<string, TemplateFillValue>>;
        readonly stale?: readonly Omit<CatalogStaleFieldsV1, "id">[];
      }
    | { readonly ok: false; readonly diagnostics: readonly CatalogInstanceDiagnosticV1[] };
  readonly lowerExpression?: (source: string) => NormNode;
  /** The library's current blueprint by name; part updates expand it for override bases. */
  readonly resolveBlueprint?: (name: string) => LibraryBlueprintRecordV1 | undefined;
  /** The adapter's fill and placement step for a part an assembly update creates. */
  readonly placePart?: (request: CatalogPartPlacementRequestV1) => CatalogPartPlacementResultV1;
  /**
   * Whether the basis module at `path` is an untouched placeholder of the project's recorded
   * starter, which a page part an assembly update moves there replaces (`placePart` checks one it turns on).
   */
  readonly starterPlaceholder?: (path: string) => boolean;
  /**
   * The assembly page part whose root is page file `file`'s default-exported `component`
   * (`filePageTargetV1`'s `assemblyPart`): a page part an update moves to a URL that part's page
   * takes is refused with the update that moves the taking part to its collection's URL first.
   */
  readonly assemblyPart?: (file: string, component: string) => AssemblyPagePartV1 | undefined;
  /** Accepted history, which `recreate` reads. */
  readonly history?: CatalogHistoryPortV1;
  /** The accepted admission configuration's routing: under file pages route operations refuse (KST_SOURCE_REQUEST_INVALID). */
  readonly routing?: RoutingConfigurationV1;
  /** The project's configured entry module (`karst.config.json` `entry`); null for a program (`NfOperationsInputV1`). */
  readonly entryPath?: string | null;
  /** The type lookup `component.extract` reads (`NfOperationsInputV1`), as the batch's executor run passes it. */
  readonly typeOf?: NfOperationsInputV1["typeOf"];
  /** The owner's record store as the batch's executor run resolves operand markers (`NfOperationsInputV1`). */
  readonly catalogRecords?: NfOperationsInputV1["catalogRecords"];
  /** The catalog membership the batch's executor run checks imported reads against (`NfOperationsInputV1`). */
  readonly catalogMembership?: NfOperationsInputV1["catalogMembership"];
  /** The project's `authoring.autoReprint`, as the batch's executor run prints (`NfOperationsInputV1`). */
  readonly reprint?: boolean;
  /**
   * Whether the batch's executor run can take its plan's printed final run (`NfOperationsRunV1`):
   * a project batch on its accepted revision. Otherwise a batch prints only the runs whose source
   * a reader needs, and its final run is trees.
   */
  readonly takesPrinted?: boolean;
  /**
   * The operations of a new AppShell layout route over every route of `files`, with an
   * AppShellNav whose items link every static page; undefined when it cannot be placed there.
   * Page links read it when no navigation exists (`pageLinkSteps`).
   */
  readonly placeShell?: (
    files: readonly NormFile[],
  ) =>
    | { readonly operations: readonly NfOperationV1[] }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>
    | undefined;
}) {
  const context = input.context ?? input.files;
  // A project's part placed in JSX takes a module in `src/components`; a program's stays beside its mount.
  const componentDirectory = input.program === null ? COMPONENT_MODULE_DIRECTORY_V1 : undefined;
  // Karst builds these operations: a marker in an operand reprints a node of `context`, whose NF
  // holds its record. Collected on the first marker an operand lifts.
  let contextRecords: ReadonlyMap<string, CatalogRecordV1> | undefined;
  // Every operation batch takes the options the executor's authority run passes, so a batch's
  // printed run is that run (`NfOperationsRunV1`). Without the adapter's record resolver, records
  // resolve from `context`'s NF.
  const batchOptions: Omit<NfOperationsInputV1, "files" | "operations"> = {
    catalogRecords:
      input.catalogRecords ??
      ((digest: string) =>
        (contextRecords ??= catalogRecordsOfModulesV1(context.map((file) => file.nf))).get(digest)),
    ...(input.catalogMembership === undefined
      ? {}
      : { catalogMembership: input.catalogMembership }),
    ...(input.entryPath === undefined ? {} : { entryPath: input.entryPath }),
    ...(input.reprint === undefined ? {} : { reprint: input.reprint }),
    ...(input.routing === undefined ? {} : { routing: input.routing }),
    ...(input.typeOf === undefined ? {} : { typeOf: input.typeOf }),
  };
  // Each run applies to `context` with `batchOptions`, so the same operations have one outcome. A
  // plan may apply a list more than once (a probe then its plan's finish), built from the same
  // operation objects (`memoBuild`): the last three runs without seals written are kept. A printed
  // run serves a trees request; a trees run serves only trees. A batch plan folds its entries on
  // one working batch (`batchRun`).
  let lastRuns: {
    readonly operations: readonly NfOperationV1[];
    readonly outcome: ReturnType<typeof applyNfOperationsV1> | NfOperationTreesOutcomeV1;
    readonly printed: boolean;
  }[] = [];
  const runOnContext = (
    operations: readonly NfOperationV1[],
    printed: boolean,
    reseal: Reseal | undefined,
  ): ReturnType<typeof applyNfOperationsV1> | NfOperationTreesOutcomeV1 => {
    const run = { files: context, operations, ...batchOptions };
    if (reseal !== undefined) {
      const given = { ...run, reseal };
      return printed ? applyNfOperationsV1(given) : applyNfOperationTreesV1(given);
    }
    const ran = lastRuns.find(
      (row) =>
        // A printed run's refusal may be one only printing raises.
        (row.printed === printed || (row.printed && row.outcome.kind === "applied")) &&
        row.operations.length === operations.length &&
        row.operations.every((operation, index) => operation === operations[index]),
    );
    if (ran !== undefined) return ran.outcome;
    const outcome = printed ? applyNfOperationsV1(run) : applyNfOperationTreesV1(run);
    lastRuns = [...lastRuns.slice(-2), { operations, outcome, printed }];
    return outcome;
  };
  const applyOnContext = (
    operations: readonly NfOperationV1[],
    reseal?: Reseal,
  ): ReturnType<typeof applyNfOperationsV1> =>
    runOnContext(operations, true, reseal) as ReturnType<typeof applyNfOperationsV1>;
  /**
   * The module set `operations` leave on `context`, for a reader of its trees alone: a kept run's
   * when it applied the same operations, else a run that issues no source
   * (`applyNfOperationTreesV1`).
   */
  const treesOnContext = (
    operations: readonly NfOperationV1[],
    reseal?: Reseal,
  ): NfOperationTreesOutcomeV1 => runOnContext(operations, false, reseal);
  const diagnostics = verifyCatalogInstanceMarkersV1(input.files);
  const found = diagnostics.length === 0 ? trees(input.files) : [];
  const basis = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(
      libraryTemplateTableJsonV1(
        input.files.map((file) => [file.path, file.nf.id, file.sourceComments?.sourceFingerprint]),
      ),
    ),
  );
  const pins = (record: InstanceRecordV1): readonly { item: string; version: string }[] => {
    const output = [{ item: record.item, version: record.version }];
    const visit = (fills: Readonly<Record<string, JsonValue>>) => {
      for (const value of Object.values(fills)) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
        const fill = value as Readonly<Record<string, JsonValue>>;
        const children =
          fill.kind === "child-template"
            ? [fill]
            : fill.kind === "child-list" && Array.isArray(fill.items)
              ? fill.items
              : [];
        for (const child of children) {
          const row = child as {
            item: string;
            version: string;
            fills: Readonly<Record<string, JsonValue>>;
          };
          output.push({ item: row.item, version: row.version });
          visit(row.fills);
        }
      }
    };
    visit(record.fills);
    return output;
  };
  const status = (tree: Tree): CatalogInstanceStatusV1 => {
    const versions = pins(tree.record).map((pin) => ({
      pin,
      current: input.resolveItem(pin.item),
    }));
    return {
      integrity:
        catalogInstanceSealV1(tree.record, tree.members, context) === tree.record.seal
          ? "clean"
          : "diverged",
      item: versions.some((row) => row.current === undefined)
        ? "missing"
        : versions.some((row) => row.current!.version !== row.pin.version)
          ? "version-unavailable"
          : "resolved",
      upgrade: versions.some(
        (row) => row.current !== undefined && row.current.version !== row.pin.version,
      )
        ? "available"
        : "none",
    };
  };
  /** Assembly records by id, which KST_DUPLICATE_ASSEMBLY_ID keeps unique in the source owner. */
  const assemblies = new Map<string, Held>();
  for (const file of diagnostics.length === 0 ? input.files : []) {
    const record = assemblyRecordOfModuleV1(file.nf);
    if (record !== undefined) assemblies.set(record.id, { record, path: file.path });
  }
  /** The part trees that name each assembly, by part key; KST_ASSEMBLY_MEMBERSHIP_CONFLICT keeps each the record's own. */
  const members = new Map<string, Map<string, Tree>>();
  for (const tree of found) {
    const link = tree.record.assembly;
    if (link === undefined) continue;
    members.set(link.id, (members.get(link.id) ?? new Map<string, Tree>()).set(link.part, tree));
  }
  const partTreesOf = (id: string): ReadonlyMap<string, Tree> =>
    members.get(id) ?? new Map<string, Tree>();
  const membership = (
    record: InstanceRecordV1,
  ): { readonly assembly?: CatalogInstanceAssemblyV1 } =>
    record.assembly === undefined
      ? {}
      : {
          assembly: {
            id: record.assembly.id,
            part: record.assembly.part,
            ...(assemblies.has(record.assembly.id) ? {} : { record: "missing" as const }),
          },
        };
  /** A `present` part no instance carries reads `missing`; no other part stands in for it. */
  /**
   * An assembly as a list or read reports it. Unless `recorded`, its `params` leave out the entries
   * naming a field its collection's declaration no longer holds (`blueprintDeclaredParamsV1`,
   * nothing given), as an update leaves them out, so a `fields` list copied from the read never
   * gives a removed field again; the stored record keeps them.
   */
  const assemblyOf = (held: Held, recorded = false): CatalogAssemblyV1 => {
    const { record, path } = held;
    const trees = partTreesOf(record.id);
    const current = input.resolveBlueprint?.(record.blueprint.name);
    const pinned = recorded ? undefined : pinnedBlueprint(held);
    return {
      id: record.id,
      path,
      blueprint: record.blueprint,
      params:
        pinned === undefined || "diagnostics" in pinned
          ? record.params
          : blueprintDeclaredParamsV1(pinned, record.params, {}, tableOf, context).params,
      integrity: "clean",
      upgrade:
        (current !== undefined && current.version !== record.blueprint.version) ||
        [...trees.values()].some((tree) => status(tree).upgrade === "available")
          ? "available"
          : "none",
      parts: Object.fromEntries(
        Object.entries(record.parts).map(([part, row]) => [
          part,
          row.state === "present" && !trees.has(part) ? { ...row, state: "missing" as const } : row,
        ]),
      ),
      borrowed: record.borrowed,
    };
  };
  /**
   * The members whose code differs from what `tree`'s recorded fills generate, as planning an
   * unchanged update of it reports them; undefined when that plan cannot regenerate them.
   */
  const editedMembers = (tree: Tree): readonly DivergedMember[] | undefined => {
    let planned: ReturnType<typeof planInstance>;
    // A recorded fill the fill step rejects leaves the members unnamed; the refusal stays KST_TEMPLATE_INSTANCE_DIVERGED.
    try {
      planned = planInstance(tree, {
        next: tree.record.fills,
        files: context,
        upgrade: false,
        replace: false,
        reserved: new Set(),
        merge: false,
      });
    } catch (error) {
      if (error instanceof TemplateFillRequestError || error instanceof NormalizeError)
        return undefined;
      throw error;
    }
    const row = planned !== "unchanged" && "kind" in planned ? planned.diagnostics[0] : undefined;
    return row?.code === "KST_TEMPLATE_INSTANCE_DIVERGED"
      ? (row.repair.params.members as unknown as readonly DivergedMember[] | undefined)
      : undefined;
  };
  const sealed = (record: InstanceRecordV1, tree: Tree): InstanceRecordV1 => ({
    ...record,
    seal: catalogInstanceSealV1(record, tree.members, context),
  });
  /** `record` with `part`'s row changed. */
  const withPart = (record: AssemblyRecordV1, part: string, row: PartRow): AssemblyRecordV1 =>
    catalogAssemblyRecordV1({ ...record, parts: { ...record.parts, [part]: row } });
  /**
   * One source edit. Each tree's root record is rewritten, or without `record` every marker of the
   * tree is removed. Each assembly record is rewritten, or without `record` removed: its module
   * goes with it when it then holds no code and no comment, and otherwise keeps its code.
   */
  function edit(
    changes: readonly { readonly tree: Tree; readonly record?: InstanceRecordV1 }[],
    records: readonly { readonly held: Held; readonly record?: AssemblyRecordV1 }[] = [],
  ): CatalogInstanceResultV1 {
    const changeAt = (path: string, index: number) =>
      changes.find(({ tree }) =>
        tree.members.some((member) => member.path === path && member.index === index),
      );
    const owned = input.files.filter(
      (file) =>
        changes.some(({ tree }) => tree.members.some((member) => member.path === file.path)) ||
        records.some(({ held }) => held.path === file.path),
    );
    // Same rule as NF operations: comments without their authenticated source cannot be reprinted.
    const unbound = owned.find(
      (file) => printCommentBasisOf(file) === null && (file.sourceComments?.rows.length ?? 0) > 0,
    );
    if (unbound !== undefined) {
      const reason = "comments lack their authenticated source basis; reread the source and retry";
      const id =
        changes.find(({ tree }) => tree.members.some((member) => member.path === unbound.path))
          ?.tree.record.id ??
        records.find(({ held }) => held.path === unbound.path)!.held.record.id;
      return refuse(
        diagnostic("KST_TEMPLATE_INSTANCE_COMMENT_UNPLACEABLE", reason, "fix-instance-comment", {
          id,
          path: unbound.path,
          reason,
        }),
      );
    }
    const files: { path: string; source: string }[] = [];
    const printed: NormNode[] = [];
    const removed: string[] = [];
    for (const file of owned) {
      const code = moduleCodeStatementsV1(file.nf).map((node, index) => {
        const change = changeAt(file.path, index);
        if (change === undefined) return node;
        return change.record !== undefined && node !== change.tree.root.declaration
          ? node
          : withInstanceMetadataV1(
              node,
              change.record === undefined
                ? undefined
                : makeNode("Instance", instanceRecordAtomsV1(change.record), []),
            );
      });
      const rewrite = records.find(({ held }) => held.path === file.path);
      if (
        rewrite !== undefined &&
        rewrite.record === undefined &&
        code.length === 0 &&
        (file.sourceComments?.rows.length ?? 0) === 0
      ) {
        removed.push(file.path);
        continue;
      }
      // The module keeps its own atoms (its directive and references); its record stays its last statement.
      const nf = withAssemblyRecordV1(
        file.nf,
        rewrite === undefined ? assemblyRecordOfModuleV1(file.nf) : rewrite.record,
        code,
      );
      printed.push(nf);
      files.push({
        path: file.path,
        source: printModule(nf, {
          specifiers: { modulePath: file.path, knownPaths: projectPathSet(context) },
          comments: printCommentBasisOf(file) ?? undefined,
        }),
      });
    }
    return {
      kind: "planned",
      basis,
      files,
      nf: printed,
      ...(removed.length === 0 ? {} : { removed }),
    };
  }
  /**
   * A part without its backlink: it stays a template instance with its id, fills and overrides. A
   * clean part is resealed; a diverged part keeps its old seal, so it still reads diverged and
   * resealing does not hide its edits.
   */
  const loose = (part: Tree) => {
    const { assembly: _assembly, ...record } = part.record;
    return {
      tree: part,
      record: status(part).integrity === "clean" ? sealed(record, part) : record,
    };
  };
  /**
   * Removes every marker of a template instance and keeps its code. A member's part is marked
   * `detached` in its assembly record in the same edit; a member whose assembly has no record just
   * loses its markers.
   */
  function detach(tree: Tree): CatalogInstanceResultV1 {
    const link = tree.record.assembly;
    const held = link === undefined ? undefined : assemblies.get(link.id);
    if (link === undefined || held === undefined) return edit([{ tree }]);
    const planned = edit(
      [{ tree }],
      [
        {
          held,
          record: withPart(held.record, link.part, {
            ...held.record.parts[link.part]!,
            state: "detached",
          }),
        },
      ],
    );
    return planned.kind === "planned"
      ? { ...planned, assembly: { id: link.id, part: link.part } }
      : planned;
  }
  /**
   * Without `part`, the record goes and every part loses its backlink; each
   * stays a template instance with its code. With `part`, only that part's backlink goes and the
   * record lists it `detached`, also when no instance carries it. No part key is special.
   */
  function detachAssembly(held: Held, part: string | undefined): CatalogInstanceResultV1 {
    const trees = partTreesOf(held.record.id);
    if (part === undefined) return edit([...trees.values()].map(loose), [{ held }]);
    const row = held.record.parts[part];
    if (row === undefined)
      return detachShape(
        `Assembly ${held.record.id} has no part ${part}; its parts are ${Object.keys(held.record.parts).join(", ")}`,
        "part",
      );
    if (row.state === "borrowed" || row.state === "detached")
      return detachShape(
        `Assembly part ${part} is ${row.state}; only a created part still in the assembly detaches`,
        "part",
      );
    const tree = trees.get(part);
    return edit(tree === undefined ? [] : [loose(tree)], [
      { held, record: withPart(held.record, part, { ...row, state: "detached" }) },
    ]);
  }
  /**
   * Membership released from an assembly whose record no module holds (KST_ASSEMBLY_RECORD_MISSING): every template
   * instance that names `id`, or the one that carries `part`, loses its backlink and stays a
   * template instance. No record is written and none is inferred from a surviving part.
   */
  function release(id: string, part: string | undefined): CatalogInstanceResultV1 {
    const trees = partTreesOf(id);
    if (trees.size === 0) return missingRecord(id);
    if (part === undefined) return edit([...trees.values()].map(loose));
    const tree = trees.get(part);
    return tree !== undefined
      ? edit([loose(tree)])
      : detachShape(
          `No template instance carries part ${part} of assembly ${id}, which has no record; its surviving parts are ${[...trees.keys()].join(", ")}`,
          "part",
        );
  }
  /** A member's node as the basis holds it: every operation of a plan names basis nodes. */
  const handle = (member: Member): NfNodeHandleV1 => ({
    kind: "node",
    path: member.path,
    id: member.declaration.id,
    occurrence: [member.index],
  });
  /** The state sites of `members` in `files`, as an update without old tables reads them. */
  const stateSitesOf = (
    files: readonly NormFile[],
    members: readonly Member[],
  ): CatalogSourceSiteV1[] =>
    members.flatMap((member) =>
      templateDeclarationStateSitesV1(
        files.find((file) => file.path === member.path)!.nf,
        member.declaration,
        member.index,
      ).map((site) => ({
        modulePath: member.path,
        occurrence: [member.index, ...site.path],
        kind: site.kind,
      })),
    );
  const nfRefusal = (
    outcome: Extract<ReturnType<typeof applyNfOperationsV1>, { kind: "refused" }>,
  ): Refused => {
    const served = nfRefusalSitesV1(outcome.diagnostic);
    return refuse(
      diagnostic(served.code, served.message, served.repair.id, served.repair.params ?? {}),
    );
  };

  /** The seal markers of the records `steps` write, each sealed on the files a run leaves (`Reseal`). */
  const viewSeals = (steps: readonly Step[]): Reseal | undefined =>
    steps.some((step) => step.record !== undefined && step.sealed !== true)
      ? (files) => {
          const held = new Map(trees(files).map((row) => [row.record.id, row]));
          const markers = new Map<string, NormNode>();
          for (const { record, sealed } of steps) {
            const tree = record === undefined || sealed === true ? undefined : held.get(record.id);
            const marker =
              tree === undefined ? undefined : instanceMetadataV1(tree.root.declaration);
            if (marker === undefined) continue;
            const seal = catalogInstanceSealV1(record!, tree!.members, files);
            markers.set(
              marker.id,
              makeNode("Instance", instanceRecordAtomsV1({ ...record!, seal }), []),
            );
          }
          return markers;
        }
      : undefined;
  /** Each step's last sealed record (`sealedBatch`). */
  const sealedRecords = new WeakMap<Step, InstanceRecordV1>();
  /**
   * The operations of `steps`, in order, with their records sealed, and their outcome on the basis.
   * Seals are computed on the final candidate, since a later step can move what an earlier part's
   * seal reads. One run applies the unsealed list and, before it prints, writes each seal it reads
   * off its own trees onto that record's root marker (`Reseal`): its operations differ from the
   * sealed ones in seal atoms alone, and a seal is not part of the code a seal reads, so it is the
   * run of the sealed list. When a sealed record's marker is not where that
   * run left it (its module otherwise unchanged), the sealed list runs again. `run` applies a
   * list: in full (`applyOnContext`), or as trees where nothing reads its source.
   */
  function sealedBatch<T extends NfOperationTreesOutcomeV1>(
    steps: readonly Step[],
    run: (operations: readonly NfOperationV1[], reseal?: Reseal) => T,
  ):
    | {
        readonly operations: readonly NfOperationV1[];
        readonly outcome: Extract<T, { kind: "applied" }>;
      }
    | Refused {
    const batch = (records: readonly (InstanceRecordV1 | undefined)[]) =>
      steps.flatMap((step, index) => step.build(records[index]));
    const ran = (operations: readonly NfOperationV1[], outcome: T) =>
      outcome.kind === "applied"
        ? { operations, outcome: outcome as Extract<T, { kind: "applied" }> }
        : nfRefusal(outcome);
    const unsealed = batch(steps.map((step) => step.record));
    // Without a record to seal, the draft is the batch.
    if (!steps.some((step) => step.record !== undefined && step.sealed !== true))
      return ran(unsealed, run(unsealed));
    const sealOn = (record: InstanceRecordV1, files: readonly NormFile[]) =>
      catalogInstanceSealV1(
        record,
        trees(files).find((row) => row.record.id === record.id)!.members,
        files,
      );
    // A step sealed to the same seal again keeps its sealed record, so it builds the same operations.
    const sealedOn = (files: readonly NormFile[]) =>
      steps.map((step) => {
        if (step.record === undefined || step.sealed) return step.record;
        const seal = sealOn(step.record, files);
        const kept = sealedRecords.get(step);
        if (kept?.seal === seal) return kept;
        const record = { ...step.record, seal };
        sealedRecords.set(step, record);
        return record;
      });
    let records: readonly (InstanceRecordV1 | undefined)[] | undefined;
    const outcome = run(unsealed, (files) => {
      records = sealedOn(files);
      const roots = new Map(trees(files).map((row) => [row.record.id, row.root.declaration]));
      const markers = new Map<string, NormNode>();
      for (const [index, step] of steps.entries()) {
        const record = records[index];
        if (step.record === undefined || step.sealed || record === step.record) continue;
        const root = roots.get(step.record.id);
        const marker = root === undefined ? undefined : instanceMetadataV1(root);
        if (marker !== undefined)
          markers.set(marker.id, makeNode("Instance", instanceRecordAtomsV1(record!), []));
      }
      return markers;
    });
    if (outcome.kind !== "applied") return nfRefusal(outcome);
    // A kept run wrote these seals: they read the same off its sealed trees.
    records ??= sealedOn(outcome.files);
    const operations = batch(records);
    const held = new Map(trees(outcome.files).map((row) => [row.record.id, row.record.seal]));
    const written = records.every(
      (record, index) =>
        record === undefined ||
        steps[index]!.sealed === true ||
        held.get(record.id) === record.seal,
    );
    // Otherwise that run is not the sealed list's, which runs.
    if (!written) workCount("catalog.seal.rerun");
    const sealed = written
      ? { operations, outcome: outcome as Extract<T, { kind: "applied" }> }
      : ran(operations, run(operations));
    if ("kind" in sealed) return sealed;
    // A seal is not part of the code a seal reads, so writing them cannot move one.
    for (const [index, record] of records.entries())
      if (
        record !== undefined &&
        !steps[index]!.sealed &&
        sealOn(record, sealed.outcome.files) !== record.seal
      ) {
        throw new Error(
          `Catalog instance ${record.id} has a different seal on the final candidate`,
        );
      }
    return sealed;
  }

  /** The source-site relation of `steps` on their final candidate `files`: catalog pairs, and as resets the sites no pair holds. */
  function relationOf(
    steps: readonly Step[],
    files: readonly NormFile[],
  ): CatalogSourceCorrespondenceV1 | (Refused & { readonly step: number }) {
    const catalogPairs: CatalogSourceCorrespondenceV1["catalogPairs"][number][] = [];
    const previousSites: CatalogSourceSiteV1[] = [],
      nextSites: CatalogSourceSiteV1[] = [];
    for (const [at, step] of steps.entries()) {
      const relation = step.relate?.(files);
      if (relation === undefined) continue;
      if ("kind" in relation) return { ...relation, step: at };
      catalogPairs.push(...relation.pairs);
      previousSites.push(...relation.previous);
      nextSites.push(...relation.next);
    }
    const key = (site: CatalogSourceSiteV1) => libraryTemplateTableJsonV1(site);
    return {
      catalogPairs,
      catalogResets: {
        previous: previousSites.filter(
          (site) => !catalogPairs.some((pair) => key(pair.previous) === key(site)),
        ),
        next: nextSites.filter(
          (site) => !catalogPairs.some((pair) => key(pair.next) === key(site)),
        ),
      },
    };
  }

  /**
   * One batch from the basis for `steps`, in order (`sealedBatch`), applied in full. Catalog pairs
   * and resets are read against the final candidate, which `check` may refuse.
   */
  function finish(
    steps: readonly Step[],
    dropped?: Readonly<Record<string, readonly string[]>>,
    check?: (files: readonly NormFile[]) => Refused | undefined,
  ): CatalogInstanceResultV1 {
    const batch = sealedBatch(steps, applyOnContext);
    if ("kind" in batch) return batch;
    const { operations, outcome } = batch;
    const checked = check?.(outcome.files);
    if (checked !== undefined) return checked;
    const sourceRelation = relationOf(steps, outcome.files);
    if ("kind" in sourceRelation)
      return { kind: "refused", diagnostics: sourceRelation.diagnostics };
    return {
      kind: "planned",
      basis,
      operations,
      verification: outcome.verification,
      files: outcome.changed.map((file) => ({ path: file.path, source: file.text })),
      nf: outcome.changed.map((file) => file.file.nf),
      ...(outcome.removed === undefined || outcome.removed.length === 0
        ? {}
        : { removed: [...outcome.removed] }),
      sourceRelation,
      ...(dropped === undefined || Object.keys(dropped).length === 0 ? {} : { dropped }),
      ...mergedOf(steps),
    };
  }

  /**
   * Plans one instance's update. `next` holds its complete next fills before completion: the
   * recorded fills with the request's merged over them, or an assembly update's replacement fills.
   * `files` is the candidate so far, which filled names avoid; operations still name basis nodes,
   * which no earlier step of the same plan touches. With `assembly`, a part
   * whose record would not change plans nothing, and a diverged or incomplete part refuses only
   * when it would change; an assembly upgrade plans every part. With `settled` beside `bases` (an
   * assembly update's `partFills`), overrides are recorded as a fills update of the part would
   * record them on the fills and overrides the assembly update alone leaves it.
   */
  function planInstance(
    tree: Tree,
    spec: {
      readonly next: Recorded | SourceTargetTemplateFillsV1;
      readonly files: readonly NormFile[];
      readonly upgrade: boolean;
      readonly replace: boolean;
      readonly bases?: ReadonlyMap<string, JsonValue>;
      /** Child keys a fill must not assign: the blueprint's derived keys, also of toggled-off nodes. */
      readonly reserved: ReadonlySet<string>;
      readonly assembly?: { readonly overrides: Recorded | undefined };
      readonly settled?: { readonly fills: Recorded; readonly overrides: Recorded | undefined };
      /**
       * Top-level slots of `next` carried over from the record, each with its whole subtree: a
       * stored fill whose `when` the next fills exclude rendered nothing and is dropped; a
       * requested one still refuses KST_TEMPLATE_FILL_TYPE_MISMATCH.
       */
      readonly stored?: ReadonlySet<string>;
      /** The `changes` of a sent update without a repair (`sentCatalogInstanceUpdateV1`), which a divergence refusal prints back. */
      readonly sent?: Readonly<Record<string, unknown>>;
      /** `false`: a diverged instance refuses instead of merging its hand edits (`editedMembers`). */
      readonly merge?: false;
      /**
       * The fills an earlier update of the instance in the batch records (`updateStep`'s `prior`):
       * the settings a changed page's lists are released from, as a later write would read them.
       */
      readonly recorded?: Recorded;
      /** Enum fields whose declared values the update may rename or remove (the query's `enumChanges`). */
      readonly enumChanges?: readonly CatalogEnumChangeV1[];
      /** Fields of collection declarations the update puts back where a hand edit removed them (`blueprintDeclaredParamsV1`). */
      readonly restored?: CatalogRestoredFieldsV1;
    },
  ): Step | "unchanged" | Refused {
    const { upgrade, replace } = spec;
    const issue = (
      code: string,
      message: string,
      repair: string,
      params: Record<string, JsonValue> = {},
    ) => refuse(diagnostic(code, message, repair, { id: tree.record.id, ...params }));
    // A missing item cannot be upgraded. Rebind repairs a missing root item; a missing child item only detaches.
    const unavailable = ({
      item,
      version,
      absent,
    }: {
      item: string;
      version?: string;
      absent: boolean;
    }) =>
      !absent
        ? issue(
            "KST_TEMPLATE_VERSION_UNAVAILABLE",
            `Pinned catalog item ${item} is unavailable`,
            "upgrade-catalog-instance",
            { versions: "current", item, ...(version === undefined ? {} : { version }) },
          )
        : item === tree.record.item
          ? issue(
              "KST_TEMPLATE_VERSION_UNAVAILABLE",
              `Catalog item ${item} is missing`,
              "rebind-catalog-instance",
              {
                item,
                version: tree.record.version,
              },
            )
          : issue(
              "KST_TEMPLATE_VERSION_UNAVAILABLE",
              `Catalog item ${item} is missing`,
              "detach-catalog-instance",
            );
    const failedFill = (
      result: Exclude<ReturnType<typeof fillTemplate>, FilledTemplate>,
    ): Refused => {
      if (result.kind === "held")
        return {
          kind: "refused",
          diagnostics: result.missing.map((slot) =>
            diagnostic(
              result.code,
              `Required catalog slot ${slot} is unfilled`,
              "supply-template-slot",
              { slot },
            ),
          ),
        };
      // KST_COLLECTION_DECLARATIONS_INVALID and KST_COLLECTION_ACCESS_INVALID keep their registry params; the others name the slot.
      if ("repair" in result)
        return issue(result.code, result.reason, result.repair.id, {
          ...result.repair.params,
          ...(result.code === "KST_COLLECTION_DECLARATIONS_INVALID" ||
          result.code === "KST_COLLECTION_ACCESS_INVALID"
            ? {}
            : { slot: result.slot }),
        });
      if (result.code === "KST_EDIT_OPERATION_REFUSED")
        return issue(result.code, `Instance name ${result.name} collides`, "fix-nf-operation", {
          reason: result.reason,
          path: result.name,
        });
      const params: Record<string, JsonValue> = { slot: result.slot };
      if ("checker" in result) params.checker = result.checker;
      if ("binding" in result) params.binding = result.binding;
      if ("upstream" in result) params.upstream = result.upstream;
      if ("runtime" in result) {
        params.runtime = result.runtime;
        params.helper = result.helper;
      }
      // The fill's one reading, which an application write plans again (KST_APPLICATION_WRITE_REWRITTEN).
      if ("read" in result && result.read !== undefined)
        Object.assign(
          params,
          rewriteParamsV1({
            sent: result.read.sent as unknown as JsonValue,
            applied: result.read.applied as unknown as JsonValue,
            rule: "field-path",
            text: result.read.reason,
          }),
        );
      // An installed checker's text names neither the slot nor the instance; the grammar's reason says its own.
      const checked =
        result.code === "KST_TEMPLATE_FILL_TYPE_MISMATCH" && result.checker !== "grammar"
          ? `Template fill ${result.slot} of ${tree.record.id} (${tree.root.name}) has the wrong type (${result.checker}): ${result.reason}`
          : result.reason;
      return issue(result.code, checked, "fix-template-fill", params);
    };
    const tables = new Map<string, TemplateSlotTable>();
    const identify = new Map<TemplateSlotTable, string>();
    let missing: { item: string; version?: string; absent: boolean } | undefined;
    const resolve = (item: string, version?: string) => {
      const value = input.resolveItem(item);
      if (value === undefined || (version !== undefined && value.version !== version)) {
        missing ??= { item, version, absent: value === undefined };
        return undefined;
      }
      tables.set(item, value.table);
      identify.set(value.table, item);
      return value.table;
    };
    const itemRef = (ref: SourceTargetTemplateRefV1) =>
      "library" in ref
        ? `library:${ref.library}`
        : `project:${ref.project.path}#${ref.project.export}`;
    const hydrate = (
      fills: Recorded | SourceTargetTemplateFillsV1,
      pinned: boolean,
    ): Record<string, TemplateFillValue> => {
      const output: Record<string, TemplateFillValue> = {};
      for (const [slot, value] of Object.entries(fills)) {
        const fill = value as unknown as {
          readonly kind: TemplateFillValue["kind"];
          readonly items?: readonly Recorded[];
          readonly item?: string;
          readonly version?: string;
          readonly template?: SourceTargetTemplateRefV1;
          readonly fills?: Recorded;
          readonly key?: string;
          readonly source?: string;
          readonly nf?: NormNode;
        };
        const child = (row: typeof fill) => {
          const item = row.item ?? itemRef(row.template!);
          const table = resolve(item, pinned ? row.version : undefined);
          const inner = hydrate(row.fills!, pinned);
          return table === undefined
            ? undefined
            : { ...(row.key === undefined ? {} : { key: row.key }), table, fills: inner };
        };
        if (fill.kind === "child-template") {
          const row = child(fill);
          if (row !== undefined) output[slot] = { kind: "child-template", ...row };
        } else if (fill.kind === "child-list")
          output[slot] = {
            kind: "child-list",
            items: fill.items!.flatMap((item) => child(item as unknown as typeof fill) ?? []),
          };
        else if (fill.kind === "expression" && fill.nf === undefined) {
          if (input.lowerExpression === undefined)
            throw new Error("expression source lowering is unavailable");
          output[slot] = { kind: "expression", nf: input.lowerExpression(fill.source!) };
        } else output[slot] = value as TemplateFillValue;
      }
      return output;
    };
    const rootTable = resolve(tree.record.item, upgrade ? undefined : tree.record.version);
    if (rootTable === undefined) return unavailable(missing!);
    let oldFills: Record<string, TemplateFillValue> | undefined;
    /** The fills a page's lists are released from: the recorded ones, or `spec.recorded`. */
    let releasedFrom: Record<string, TemplateFillValue> | undefined;
    let nextFills: Record<string, TemplateFillValue>;
    try {
      // Upgrades deliberately do not load any old prepared item.
      // The source declares the collection under the part's current (recorded) name, also when
      // this update renames it.
      const declared = blueprintCollectionOfV1(
        rootTable,
        tree.record.fills as unknown as BlueprintRawFillsV1,
      )?.name;
      if (!upgrade)
        oldFills = declarationOrdered(
          rootTable,
          hydrate(tree.record.fills, true),
          context,
          declared,
        );
      releasedFrom =
        spec.recorded === undefined || oldFills === undefined
          ? oldFills
          : declarationOrdered(rootTable, hydrate(spec.recorded, true), context, declared);
      nextFills = declarationOrdered(rootTable, hydrate(spec.next, !upgrade), context, declared);
      if (spec.stored !== undefined)
        nextFills = {
          ...templateStoredInertFillsDroppedV1(rootTable, nextFills, (address) =>
            spec.stored!.has(address),
          ),
        };
    } catch (error) {
      return issue(
        "KST_SOURCE_REQUEST_INVALID",
        error instanceof Error ? error.message : "Invalid catalog fills",
        "fix-source-request",
        { reason: "request-shape" },
      );
    }
    if (missing !== undefined) return unavailable(missing);
    // A page's changed labels or create-form fields rewrite the default field lists under it.
    if (
      spec.stored !== undefined &&
      releasedFrom !== undefined &&
      input.completeFills !== undefined
    )
      nextFills = {
        ...libraryPageListsReleasedV1(
          rootTable,
          releasedFrom,
          nextFills,
          (address) => spec.stored!.has(address),
          (fills) => {
            const result = input.completeFills!(rootTable, fills, tree.record.id, spec.files);
            return result.ok ? result.fills : undefined;
          },
        ),
      };
    const requested = nextFills;
    const completed = input.completeFills?.(
      rootTable,
      nextFills,
      tree.record.id,
      spec.files,
      oldFills,
    );
    if (completed !== undefined) {
      if (!completed.ok)
        return {
          kind: "refused",
          diagnostics:
            oldFills === undefined
              ? completed.diagnostics
              : completed.diagnostics.map((row) => recordedFillRefusal(row, oldFills!, nextFills)),
        };
      nextFills = { ...completed.fills };
    }
    const stale =
      completed?.ok === true && completed.stale !== undefined && completed.stale.length > 0
        ? { stale: completed.stale.map((row) => ({ id: tree.record.id, ...row })) }
        : {};
    const reference = uniqueNfJsxReferenceV1({
      files: context,
      target: handle(tree.root),
      exclude: tree.members.map(handle),
    });
    if (reference.kind === "refused")
      return refuse(
        diagnostic(
          reference.diagnostic.code,
          reference.diagnostic.message,
          reference.diagnostic.repair.id,
          reference.diagnostic.repair.params ?? {},
        ),
      );
    // The fill reads the names in scope at its mount as the candidate so far holds them, like the
    // names it avoids (`modules`): an earlier part of the same assembly update may have declared one in
    // the mount's module. Operations still name the basis mount (`reference`).
    const siteTree =
      spec.files === context
        ? tree
        : trees(spec.files).find((row) => row.record.id === tree.record.id)!;
    const siteReference =
      spec.files === context
        ? reference
        : uniqueNfJsxReferenceV1({
            files: spec.files,
            target: handle(siteTree.root),
            exclude: siteTree.members.map(handle),
          });
    if (siteReference.kind === "refused")
      return refuse(
        diagnostic(
          siteReference.diagnostic.code,
          siteReference.diagnostic.message,
          siteReference.diagnostic.repair.id,
          siteReference.diagnostic.repair.params ?? {},
        ),
      );
    const mountTarget =
      siteReference.kind === "unique"
        ? siteReference.target
        : siteReference.kind === "multiple"
          ? siteReference.targets[0]
          : undefined;
    const site =
      mountTarget === undefined
        ? undefined
        : {
            module: spec.files.find((file) => file.path === mountTarget.path)!,
            occurrence: mountTarget.occurrence!,
          };
    const previousKeys = new Set<string>(spec.reserved);
    const reserve = (fills: Recorded) => {
      for (const value of Object.values(fills)) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
        const row = value as Recorded;
        const children =
          row.kind === "child-template"
            ? [row]
            : row.kind === "child-list"
              ? (row.items as readonly Recorded[])
              : [];
        for (const child of children) {
          previousKeys.add(child.key as string);
          reserve(child.fills as Recorded);
        }
      }
    };
    reserve(tree.record.fills);
    const options: TemplateFillOptions = {
      icons: LIBRARY_TEMPLATE_ICONS_V1,
      shownTextProps: LIBRARY_SHOWN_TEXT_PROPS_V1,
      ...input.fillOptions?.(tree.record.id, spec.files),
      instanceKey: tree.record.id.slice(2),
      program: input.program,
      name: tree.root.name,
      modules: spec.files,
      destination: tree.root.path,
      memberNames: tree.members.filter((member) => member.key !== "root"),
      reservedChildKeys: previousKeys,
      // The record's private names reproduce the current code and stay unless the next fills would capture through them.
      ...(tree.record.privateNames === undefined ? {} : { privateNames: tree.record.privateNames }),
      ...(site === undefined ? {} : { site }),
    };
    // The fill at the recorded fills reproduces the code the instance holds, the merge base: the
    // installed checker does not judge it, since a value the schema typed when it was written (a
    // column of a field a source edit removed since) is not what this update writes.
    const { installedChecker: _unjudged, ...recordedOptions } = options;
    const old =
      oldFills === undefined ? undefined : fillTemplate(rootTable, oldFills, recordedOptions);
    if (old !== undefined && old.kind !== "filled") return failedFill(old);
    const address = (member: { readonly key: string; readonly use: number }) =>
      JSON.stringify([member.key, member.use]);
    const absent = old?.declarations.find(
      (expected) => !tree.members.some((member) => address(member) === address(expected)),
    );
    const absentMember = () =>
      issue(
        "KST_TEMPLATE_INSTANCE_MEMBER_MISSING",
        "An expected instance member is missing",
        "replace-catalog-instance",
        {
          discardEdits: true,
          key: absent!.key,
          use: absent!.use,
        },
      );
    const diverged = status(tree).integrity !== "clean" && !replace;
    // A diverged instance's update merges its hand edits when the fill at its recorded fills is its base.
    const mergeable = diverged && old !== undefined && spec.merge !== false;
    const divergedPart = (conflicts?: readonly CatalogMergeConflictV1[]) =>
      divergedRefusal(
        tree.record.id,
        spec.assembly === undefined
          ? conflicts === undefined
            ? `Template instance ${tree.record.id} (${tree.root.name}) has diverged, and this update cannot keep its hand edits`
            : `Template instance ${tree.record.id} (${tree.root.name}) has hand edits this update would overwrite`
          : `Assembly part ${tree.root.name} has ${conflicts === undefined ? "diverged" : "hand edits"} and this assembly update would ${conflicts === undefined ? "change it" : "overwrite them"}`,
        old === undefined
          ? undefined
          : divergedMembers(
              tree.members,
              [{ key: "root", use: 0, declaration: old.declaration }, ...old.declarations],
              context,
            ),
        spec.assembly === undefined ? spec.sent : undefined,
        conflicts,
        spec.assembly === undefined ? undefined : true,
      );
    // An assembly update first finds out whether the part changes at all.
    if (spec.assembly === undefined && absent !== undefined && !replace) return absentMember();
    if (spec.assembly === undefined && diverged && !mergeable) return divergedPart();
    const next = fillTemplate(rootTable, nextFills, options);
    if (next.kind !== "filled") return failedFill(next);
    const itemOf = (table: TemplateSlotTable) =>
      identify.get(table) ??
      input.itemOf?.(table) ??
      `project:${table.template.module}#${table.template.export}`;
    const fills = catalogInstanceFillsV1(next.fills, itemOf);
    const {
      overrides: previousOverrides,
      privateNames: _previousPrivateNames,
      prints: _previousPrints,
      ...kept
    } = tree.record;
    let overrides = spec.assembly === undefined ? previousOverrides : spec.assembly.overrides;
    /** The overrides a fills update records against `bases`; an assembly update reads them before it knows whether the part changes. */
    const recordOverrides = (): Refused | undefined => {
      if (spec.bases === undefined) return undefined;
      const complete = (omitted: Readonly<Record<string, TemplateFillValue>>) => {
        const result = input.completeFills?.(rootTable, omitted, tree.record.id, spec.files);
        return result?.ok === true ? result.fills : undefined;
      };
      const previous =
        spec.settled === undefined
          ? tree.record
          : {
              ...kept,
              fills: spec.settled.fills,
              ...(spec.settled.overrides === undefined
                ? {}
                : { overrides: spec.settled.overrides }),
            };
      const result = partOverridesV1({
        previous,
        fills,
        table: rootTable,
        requested,
        filled: next.fills,
        itemOf,
        bases: spec.bases,
        lowerExpression: input.lowerExpression,
        complete,
      });
      if (!result.ok)
        return issue(
          "KST_SOURCE_REQUEST_INVALID",
          `An assembly part update cannot remove slot ${result.address}, which the blueprint fills`,
          "fix-source-request",
          {
            component: "application_write",
            reason: "request-shape",
            field: `operations[0].changes.fills.${result.address}`,
          },
        );
      overrides = Object.keys(result.overrides).length === 0 ? undefined : result.overrides;
      return undefined;
    };
    if (spec.assembly !== undefined) {
      const unrecorded = recordOverrides();
      if (unrecorded !== undefined) return unrecorded;
      // Fields to put back change the module, not the fills.
      if (
        !upgrade &&
        spec.restored === undefined &&
        sameJson(fills, tree.record.fills) &&
        sameJson(overrides, tree.record.overrides)
      )
        return "unchanged";
      if (absent !== undefined) return absentMember();
      if (diverged && !mergeable) return divergedPart();
    }
    // A record or list page's route that declares its collection follows a collection change;
    // one without `info.record` or `info.list` stays unlinked. Under file pages the page file's
    // own `route` export declares it, and one the update cannot rewrite refuses a change.
    const collectionOf = (recorded: Recorded): string | undefined => {
      const fill = recorded.collection;
      return object(fill) && fill.kind === "literal" && typeof fill.value === "string"
        ? fill.value
        : undefined;
    };
    const nextCollection = collectionOf(fills);
    const pageKind = rootTable.page?.kind;
    const linked =
      (pageKind === "record" || pageKind === "collection") && nextCollection !== undefined;
    const filePage = linked ? filePageOfRootV1(context, input.routing, tree.root) : undefined;
    if (filePage?.route?.unread === true && nextCollection !== collectionOf(tree.record.fills)) {
      const key = pageKind === "record" ? "record" : "list";
      return issue(
        "KST_ROUTE_RECORD_MISMATCH",
        `Page ${filePage.fullPath} declares its route export in ${filePage.file} in a form this update cannot rewrite; ` +
          `write export const route = { info: { ${key}: ${JSON.stringify(nextCollection)} } } there, or keep the page's collection`,
        "fix-route-record",
        {
          path: filePage.fullPath,
          reason: "record-page",
          collection: nextCollection!,
          file: filePage.file,
        },
      );
    }
    // A record page made to read another parameter (its slugField) keeps its route, which moves
    // only by placing the page again: a route without that parameter refuses.
    if (pageKind === "record") {
      const paramOf = (recorded: Recorded): string => {
        const slug = recorded.slugField;
        if (!object(slug)) return "id";
        if (slug.kind === "field-path" && Array.isArray(slug.path) && slug.path.length === 1)
          return String(slug.path[0]);
        return slug.kind === "literal" && typeof slug.value === "string" ? slug.value : "id";
      };
      const param = paramOf(fills);
      const fullPath =
        param === paramOf(tree.record.fills)
          ? undefined
          : (filePageOfRootV1(context, input.routing, tree.root)?.fullPath ??
            nfRouteOfComponentV1(context, { path: tree.root.path, name: tree.root.name })
              ?.fullPath);
      if (fullPath !== undefined && !fullPath.split("/").includes(`:${param}`))
        return issue(
          "KST_RECORD_PAGE_PATH_WITHOUT_ID",
          `This update makes the record page read :${param}, which its route ${fullPath} lacks. ` +
            `Keep the page's parameter, or remove the page and place it again (a CRUD: withRecordPage false, then true)`,
          "add-record-path-id",
          { routePath: fullPath, param },
        );
    }
    const members = (fill: FilledTemplate) => [
      { key: "root", use: 0, name: fill.name, path: tree.root.path, declaration: fill.declaration },
      ...fill.declarations.map((member) => ({ ...member, path: member.path ?? tree.root.path })),
    ];
    const nextMembers = members(next);
    const recordedScopeNames = new Set<string>();
    const scopeNames = (fills: Readonly<Record<string, TemplateFillValue>>) => {
      for (const fill of Object.values(fills)) {
        if (fill.kind === "scope-binding") recordedScopeNames.add(fill.name);
        else if (fill.kind === "field-path" && fill.binding !== undefined)
          recordedScopeNames.add(fill.binding);
        else if (fill.kind === "child-template") scopeNames(fill.fills);
        else if (fill.kind === "child-list") fill.items.forEach((item) => scopeNames(item.fills));
      }
    };
    // Upgrade can inspect recorded values without resolving their unavailable tables.
    const recordedScope = (fills: Recorded) => {
      for (const value of Object.values(fills)) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
        const row = value as Recorded;
        if (row.kind === "scope-binding") recordedScopeNames.add(row.name as string);
        else if (row.kind === "field-path" && typeof row.binding === "string")
          recordedScopeNames.add(row.binding);
        const children =
          row.kind === "child-template"
            ? [row]
            : row.kind === "child-list"
              ? (row.items as readonly Recorded[])
              : [];
        children.forEach((child) => recordedScope(child.fills as Recorded));
      }
    };
    recordedScope(tree.record.fills);
    if (old !== undefined) scopeNames(old.fills);
    const mount = site === undefined ? undefined : nodeAtPath(site.module.nf, site.occurrence);
    const oldProps =
      old?.props ??
      (mount === undefined || !Element.is(mount)
        ? []
        : Element.attrs(mount).flatMap((attr) =>
            Attr.is(attr) && recordedScopeNames.has(Attr.name(attr))
              ? [{ name: Attr.name(attr), value: Attr.value(attr) }]
              : [],
          ));
    const propsChanged =
      libraryTemplateTableJsonV1(oldProps) !== libraryTemplateTableJsonV1(next.props);
    if (propsChanged && reference.kind !== "unique")
      return issue(
        "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
        "Changing root props requires one external root JSX mount",
        "fix-instance-callsite",
        { count: reference.kind === "multiple" ? reference.targets.length : 0 },
      );
    /**
     * Guards real accepted code, including diverged replacement and upgrades without old tables,
     * against the declarations the update writes: a merge's, which keep the hand edits, or the fill's.
     */
    const notAdditive = (written: readonly NormNode[]) => {
      const actualCollections = tree.members
        .map((member) => collectionStatementFromNode(member.declaration))
        .filter((row) => row !== null);
      const nextCollections = written
        .map((declaration) => collectionStatementFromNode(declaration))
        .filter((row) => row !== null);
      for (const actual of actualCollections) {
        const candidate = nextCollections.find((row) => row.name === actual.name);
        const changes =
          candidate === undefined
            ? undefined
            : nonAdditiveChangesV1(
                actual,
                candidate,
                (name) =>
                  spec.enumChanges?.some(
                    (change) => change.collection === actual.name && change.field === name,
                  ) === true,
              );
        if (changes === undefined || changes.length > 0)
          return issue(
            "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
            changes === undefined
              ? `Collection ${actual.name} is missing from this update. Keep its name as recorded.`
              : notAdditiveMessageV1(actual.name, changes),
            "fix-instance-collection",
            { reason: "additions-only" },
          );
      }
      return undefined;
    };
    if (!mergeable) {
      const refused = notAdditive(nextMembers.map((member) => member.declaration));
      if (refused !== undefined) return refused;
    }
    const origins = (record: InstanceRecordV1) => {
      const result = new Map([["root", [record.item, record.version]]]);
      const visit = (fills: Recorded) => {
        for (const value of Object.values(fills)) {
          if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
          const row = value as Recorded;
          const children =
            row.kind === "child-template"
              ? [row]
              : row.kind === "child-list"
                ? (row.items as readonly Recorded[])
                : [];
          for (const child of children) {
            result.set(child.key as string, [child.item as string, child.version as string]);
            visit(child.fills as Recorded);
          }
        }
      };
      visit(record.fills);
      return result;
    };
    if (spec.assembly === undefined) {
      const unrecorded = recordOverrides();
      if (unrecorded !== undefined) return unrecorded;
    }
    const nextRecord: InstanceRecordV1 = {
      ...kept,
      version: catalogTemplateVersionV1(rootTable),
      fills,
      seal: `b3:${"0".repeat(32)}`,
      ...(overrides === undefined ? {} : { overrides }),
      ...recordedPrivateNames(next),
      prints: next.prints,
    };
    const previousOrigins = origins(tree.record),
      nextOrigins = origins(nextRecord);
    const identity = (
      entry: TemplateNodeMapEntryV1,
      origin: ReturnType<typeof origins>,
      role = "node",
    ) =>
      JSON.stringify([
        entry.origin.key,
        entry.origin.use,
        origin.get(entry.origin.key),
        entry.templatePath,
        role,
      ]);
    const nodePairs: NfInstanceNodePairV1[] = [];
    /** The template-identity pairs from `old`'s output nodes to `next`'s. */
    const templatePairs = (): NfInstanceNodePairV1[] => {
      const after = new Map(next.nodeMap.map((entry) => [identity(entry, nextOrigins), entry]));
      return old!.nodeMap.flatMap((before) => {
        const matched = after.get(identity(before, previousOrigins));
        return matched === undefined
          ? []
          : [
              {
                previous: { member: before.member, filledPath: before.filledPath },
                next: { member: matched.member, filledPath: matched.filledPath },
              },
            ];
      });
    };
    let merge: Extract<CatalogMemberMergeV1, { readonly kind: "merged" }> | undefined;
    if (mergeable) {
      const projected = instanceProjection(
        tree.members,
        new Map(context.map((file) => [file.path, file.nf])),
      ).projected;
      const result = mergeCatalogInstanceMembersV1({
        base: [
          { key: "root", use: 0, name: old!.name, declaration: old!.declaration },
          ...old!.declarations,
        ],
        theirs: projected,
        ours: nextMembers,
        templatePairs: templatePairs(),
        slotAt: (key, path) => catalogSlotAtV1(next, oldFills!, nextOrigins, tables, key, path),
        ...(spec.restored === undefined ? {} : { restored: spec.restored }),
      });
      if (result.kind === "conflict") return divergedPart(result.conflicts);
      const refused = notAdditive([...result.declarations.values()]);
      if (refused !== undefined) return refused;
      merge = result;
      nodePairs.push(...result.nodePairs);
    } else if (old !== undefined && !replace) {
      for (const pair of templatePairs()) {
        const physical = tree.members.find(
          (member) => address(member) === address(pair.previous.member),
        );
        if (
          physical !== undefined &&
          nodeAtPath(physical.declaration, pair.previous.filledPath) !== undefined
        )
          nodePairs.push(pair);
      }
    } else if (!replace) {
      // Without old tables, comments retain only roots or exact unchanged subtrees.
      for (const member of tree.members) {
        const candidate = nextMembers.find((row) => address(row) === address(member));
        if (candidate === undefined) continue;
        const visit = (node: NormNode, path: number[]) => {
          const successor = nodeAtPath(candidate.declaration, path);
          if (path.length === 0 || successor?.id === node.id)
            nodePairs.push({
              previous: { member, filledPath: path },
              next: { member, filledPath: path },
            });
          mapChildren(node, (child, index) => {
            visit(child, [...path, index]);
            return child;
          });
        };
        visit(withInstanceMetadataV1(member.declaration), []);
      }
    }
    // A merge's declarations hold hand code: its operand is not a host-issued fill fragment.
    const written: FilledTemplate =
      merge === undefined
        ? next
        : (() => {
            const declaration = merge.declarations.get(address({ key: "root", use: 0 }))!;
            const declarations = next.declarations.map((member) => ({
              ...member,
              declaration: merge!.declarations.get(address(member))!,
            }));
            return {
              ...next,
              declaration,
              declarations,
              operand: {
                kind: "nf" as const,
                nodes: [declaration, ...declarations.map((member) => member.declaration)],
              },
            };
          })();
    const writtenMembers = merge === undefined ? nextMembers : members(written);
    const build = (record: InstanceRecordV1 | undefined): NfOperationV1[] => {
      const marked = withFilledTemplateInstanceV1(written, record!);
      const imports: NfOperationV1[] = [];
      for (const member of writtenMembers) {
        const used = new Set(
          referenceSites({ kind: "Module", atoms: [], children: [member.declaration] }, new Set())
            .filter((site) => site.binder === null)
            .map((site) => site.name),
        );
        for (const row of next.imports) {
          if (
            !used.has(row.local) ||
            (row.source.kind === "project" && row.source.path === member.path)
          )
            continue;
          imports.push({
            kind: "module.import.ensure",
            module: { kind: "module", path: member.path },
            binding:
              row.source.kind === "package"
                ? {
                    kind: "package",
                    packageName: row.source.specifier,
                    exportName: row.imported,
                    localName: row.local,
                    mode: row.mode,
                  }
                : {
                    kind: "project",
                    declaration: {
                      kind: "declaration",
                      scope: "module",
                      path: row.source.path,
                      name: row.imported,
                    },
                    localName: row.local,
                  },
          });
        }
        for (const other of writtenMembers)
          if (other.path !== member.path && used.has(other.name)) {
            imports.push({
              kind: "module.import.ensure",
              module: { kind: "module", path: member.path },
              binding: {
                kind: "project",
                declaration: {
                  kind: "declaration",
                  scope: "module",
                  path: other.path,
                  name: other.name,
                },
                localName: other.name,
              },
            });
          }
      }
      const batch: NfOperationV1[] = [
        ...imports,
        {
          kind: "instance.update",
          id: tree.record.id,
          previous: tree.members.map((member) => ({
            member: { key: member.key, use: member.use },
            target: handle(member),
          })),
          next: writtenMembers.map((member, index) => ({
            member: { key: member.key, use: member.use },
            source: filledTemplateMemberOperandV1(marked, index),
            ...(tree.members.some((old) => address(old) === address(member))
              ? {}
              : {
                  owner: { kind: "module" as const, path: member.path },
                  placement: { kind: "start" as const },
                }),
          })),
          nodePairs,
          ...(replace ? { discardEdits: true as const } : {}),
        },
      ];
      if (reference.kind === "unique" && propsChanged) {
        batch.push({
          kind: "jsx.replace",
          target: reference.target,
          source: filledTemplateRootMountOperandV1(
            marked,
            nodeAtPath(site!.module.nf, site!.occurrence)!,
            new Set(oldProps.map((prop) => prop.name)),
          ),
        });
      }
      const page = pageKind;
      const member = page === "record" ? filePage?.route?.record : filePage?.route?.list;
      if (member !== undefined && member.value !== nextCollection) {
        batch.push({
          kind: "expression.replace",
          target: { kind: "node", path: member.path, id: member.id, occurrence: member.occurrence },
          source: {
            kind: "nf",
            nodes: [{ kind: "StrLit", atoms: [nextCollection!], children: [] }],
          },
        });
      }
      const route =
        linked && filePage === undefined
          ? nfRouteOfComponentV1(context, { path: tree.root.path, name: tree.root.name })
          : undefined;
      const routed = page === "record" ? route?.record : route?.list;
      if (routed !== undefined && routed !== nextCollection) {
        batch.push({
          kind: "route.record",
          component: { kind: "component", path: tree.root.path, name: tree.root.name },
          record: nextCollection,
          ...(page === "collection" ? { key: "list" as const } : {}),
        });
      }
      return batch;
    };
    const relate = (final: readonly NormFile[]): Relation | Refused => {
      const finalTree = trees(final).find((row) => row.record.id === tree.record.id)!;
      const endpoint = (
        entry: TemplateStateSiteV1,
        physical: readonly Member[],
      ): CatalogSourceSiteV1 | undefined => {
        const member = physical.find((row) => address(row) === address(entry.member));
        return member === undefined
          ? undefined
          : {
              modulePath: member.path,
              occurrence: [member.index, ...entry.filledPath],
              kind: entry.kind,
            };
      };
      // A merge pairs no state site, as `replace` does: its code is not the fill's (Q6).
      const pairless = replace || merge !== undefined;
      const previousSites =
        old === undefined || pairless
          ? stateSitesOf(context, tree.members)
          : old.stateSites.flatMap((entry) => endpoint(entry, tree.members) ?? []);
      const nextSites =
        merge === undefined
          ? next.stateSites.flatMap((entry) => endpoint(entry, finalTree.members) ?? [])
          : stateSitesOf(final, finalTree.members);
      const catalogPairs: CatalogSourceCorrespondenceV1["catalogPairs"][number][] = [];
      if (!upgrade && !pairless && old !== undefined) {
        const after = new Map(
          next.stateSites.map((entry) => [identity(entry, nextOrigins, entry.role), entry]),
        );
        for (const before of old.stateSites) {
          const matched = after.get(identity(before, previousOrigins, before.role));
          const previous = endpoint(before, tree.members),
            successor = matched === undefined ? undefined : endpoint(matched, finalTree.members);
          if (previous !== undefined && successor !== undefined && previous.kind === successor.kind)
            catalogPairs.push({ previous, next: successor });
        }
      }
      const current = uniqueNfJsxReferenceV1({
        files: final,
        target: handle(finalTree.root),
        exclude: finalTree.members.map(handle),
      });
      if (current.kind === "refused")
        return refuse(
          diagnostic(
            current.diagnostic.code,
            current.diagnostic.message,
            current.diagnostic.repair.id,
            current.diagnostic.repair.params ?? {},
          ),
        );
      const mounts = (references: typeof reference) =>
        references.kind === "unique"
          ? [references.target]
          : references.kind === "multiple"
            ? references.targets
            : [];
      const previousMounts = mounts(reference),
        nextMounts = mounts(current);
      const mountSite = (target: NfNodeHandleV1): CatalogSourceSiteV1 => ({
        modulePath: target.path,
        occurrence: target.occurrence!,
        kind: "component",
      });
      previousSites.push(...previousMounts.map(mountSite));
      nextSites.push(...nextMounts.map(mountSite));
      if (!upgrade && !pairless) {
        if (reference.kind === "unique" && current.kind === "unique") {
          catalogPairs.push({
            previous: mountSite(reference.target),
            next: mountSite(current.target),
          });
        } else {
          // External mounts are untouched by member replacement. Match their exact NF identity,
          // even when inserted imports/declarations shift occurrences; duplicate identities reset.
          const mountIdentity = (target: NfNodeHandleV1) =>
            JSON.stringify([target.path, target.id]);
          const indexMounts = (targets: readonly NfNodeHandleV1[]) => {
            const indexed = new Map<string, NfNodeHandleV1 | null>();
            for (const target of targets) {
              const key = mountIdentity(target);
              indexed.set(key, indexed.has(key) ? null : target);
            }
            return indexed;
          };
          const after = indexMounts(nextMounts);
          for (const [key, before] of indexMounts(previousMounts)) {
            const successor = after.get(key);
            if (before !== null && successor != null)
              catalogPairs.push({ previous: mountSite(before), next: mountSite(successor) });
          }
        }
      }
      return { pairs: catalogPairs, previous: previousSites, next: nextSites };
    };
    // A merge whose code is the fill's (each hand edit the update makes too) seals it: it reads clean.
    if (merge === undefined || merge.fill)
      return { record: nextRecord, build: memoBuild(build), relate, ...stale };
    // The record keeps its seal, so the instance still reads diverged: its code holds the hand edits (Q2).
    // It stores no prints: the fill's paths do not name the merged code's nodes.
    const { prints: _unmerged, ...mergedRecord } = nextRecord;
    return {
      record: { ...mergedRecord, seal: tree.record.seal },
      sealed: true,
      build: memoBuild(build),
      relate,
      ...stale,
      // A merge that kept no hand edit reports none.
      ...(merge.members.length === 0
        ? {}
        : { merged: { id: tree.record.id, members: merge.members, kept: merge.kept } }),
    };
  }

  /**
   * A request-shape refusal of `application_write`, naming a field of `operations[0]` under `at`.
   * The coordinator renames that index when a batch's later entry refused.
   */
  const shapeAt = (at: string) => (message: string, field?: string) =>
    refuse(
      diagnostic("KST_SOURCE_REQUEST_INVALID", message, "fix-source-request", {
        component: "application_write",
        reason: "request-shape",
        ...(field === undefined ? {} : { field: `${at}${field}` }),
      }),
    );
  const updateShape = shapeAt("operations[0].changes."),
    detachShape = shapeAt("operations[0].");
  /**
   * KST_ASSEMBLY_RECORD_MISSING: no module holds the record of assembly `id`. Nothing stands in for the record: the
   * `replace` repair reprints its marker from the last accepted one, or detaching releases the template instances
   * that still name it. With `unrestorable`, why `replace` could not, which leaves only the detach.
   * An id no instance names either has nothing to release.
   */
  const missingRecord = (
    id: string,
    unrestorable?: string,
    loaded: readonly CatalogInstanceDiagnosticV1[] = [],
  ): Refused => {
    const named = [...partTreesOf(id).values()].map((tree) => tree.record.id);
    const row =
      named.length === 0
        ? diagnostic(
            "KST_ASSEMBLY_RECORD_MISSING",
            `No module holds an assembly record ${id} and no template instance names it${unrestorable === undefined ? "" : `; ${unrestorable}`}; assembly_list lists the assemblies`,
            "reread-catalog-instances",
            { id },
          )
        : unrestorable === undefined
          ? diagnostic(
              "KST_ASSEMBLY_RECORD_MISSING",
              `Assembly ${id} has no record: no module holds it, and ${named.join(", ")} still name${named.length === 1 ? "s" : ""} it. ` +
                `${assemblyReplaceCall(id)} restores the last accepted record; ${assemblyDetachCall(id)} releases them from it instead`,
              "replace-assembly-record",
              { id },
            )
          : diagnostic(
              "KST_ASSEMBLY_RECORD_MISSING",
              `Assembly ${id}'s record cannot be restored: ${unrestorable}. ${assemblyDetachCall(id)} releases ${named.join(", ")} from it`,
              "detach-assembly",
              { id },
            );
    return { kind: "refused", diagnostics: [row, ...loaded] };
  };
  /**
   * The assembly's blueprint at its pinned version, or `catalogAssemblyBlueprintRefusalV1`'s
   * refusal. An upgrade (`current`) takes the library's version, whichever it is.
   */
  const pinnedBlueprint = (
    { record }: Held,
    current = false,
  ): LibraryBlueprintRecordV1 | Refused => {
    const blueprint = input.resolveBlueprint?.(record.blueprint.name);
    if (blueprint !== undefined && current) return blueprint;
    const refused = catalogAssemblyBlueprintRefusalV1(record.id, record.blueprint, blueprint);
    return refused === undefined ? blueprint! : refuse(refused);
  };
  const tableOf = (template: string) => input.resolveItem(`library:${template}`)?.table;

  function rebind(tree: Tree, item: string): CatalogInstanceResultV1 {
    const id = tree.record.id;
    if (status(tree).integrity !== "clean")
      return divergedRefusal(
        id,
        `Template instance ${id} (${tree.root.name}) has diverged; rebind needs a clean instance`,
        editedMembers(tree),
      );
    const resolved = input.resolveItem(item);
    if (resolved === undefined || resolved.version !== tree.record.version)
      return refuse(
        diagnostic(
          "KST_REBIND_TARGET_MISSING",
          "Rebind requires a template at the pinned version",
          "rebind-catalog-instance",
          { id, item, version: tree.record.version },
        ),
      );
    return edit([{ tree, record: sealed({ ...tree.record, item }, tree) }]);
  }

  /**
   * KST_ASSEMBLY_SHARED_PARAM_SLOT. A member's fills may not change a slot the blueprint fills straight from a parameter
   * that another part of the assembly also reads: the change would stay in this part as an
   * override and leave the others behind. The other parts are those the expansion at the
   * assembly's parameters keeps (`kept`), without the ones the record lists `detached`. `given`
   * is what the request gives by override address: root slots, or an assembly update's address
   * fills. A slot changes when the request gives it a value other than its current one (the
   * recorded fill, or the expansion's value with this part's overrides applied) and other than the
   * value the parameter gives it (`bases`): returning an overridden slot to the parameter leaves no
   * part behind. A child's slot also changes when the request gives a slot that holds the child
   * without the child as recorded: left out, under another key, or with another template. A child
   * given under its key and recorded template with the slot left out is not such a change: the
   * request forgot a slot, and planning refuses it. The parameter is the assembly's to change, unless it names the collection of a
   * collection part, which an assembly update keeps (KST_COLLECTION_UPDATE_NOT_ADDITIVE); `override: true` on the same
   * request changes this part alone. A collection part's own name is not judged here: no update
   * of the part renames its collection, with or without `override`, and planning says so (KST_COLLECTION_UPDATE_NOT_ADDITIVE).
   */
  function sharedSlotRefusal(
    tree: Tree,
    held: Held,
    blueprint: LibraryBlueprintRecordV1,
    params: Readonly<Record<string, JsonValue>>,
    kept: readonly string[],
    bases: ReadonlyMap<string, JsonValue>,
    given: ReadonlyMap<string, JsonValue>,
  ): Refused | undefined {
    const { id, part } = tree.record.assembly!;
    const shared = blueprintSharedSlotsV1(
      blueprint,
      params,
      part,
      kept.filter((other) => held.record.parts[other]?.state !== "detached"),
    );
    if (shared.size === 0) return undefined;
    const requested = nestedAddressesV1(given);
    const recorded = rawAddressesV1(tree.record.fills).values;
    /** The recorded children, at any depth, of the slots the request gives: the request replaces them. */
    const replaced = new Set(
      [...given.keys()].flatMap((address) =>
        recorded.has(address) ? [...rawAddressesV1({ slot: recorded.get(address)! }).keys] : [],
      ),
    );
    const givenItems = childItemsV1(Object.fromEntries(given)),
      recordedItems = childItemsV1(tree.record.fills);
    const lowered = (value: JsonValue | undefined) =>
      value === undefined ? undefined : loweredV1(value, input.lowerExpression);
    const own = input.resolveItem(tree.record.item)?.table.collection;
    const ownName = own !== undefined && "nameSlot" in own ? `root/${own.nameSlot}` : undefined;
    const changed = [...shared].filter(([address]) => {
      if (address === ownName) return false;
      const { node } = addressPartsV1(address);
      // A slot the request does not give stays, unless the request replaces a slot that holds its child without the child as recorded.
      if (
        !requested.has(address) &&
        (!replaced.has(node) ||
          (givenItems.has(node) && givenItems.get(node) === recordedItems.get(node)))
      )
        return false;
      const value = lowered(requested.get(address));
      const override = tree.record.overrides?.[address] as
        | { readonly value: JsonValue }
        | undefined;
      return (
        !sameJson(value, recorded.get(address)) &&
        !sameJson(value, lowered(bases.get(address))) &&
        (override === undefined || !sameJson(value, override.value))
      );
    });
    if (changed.length === 0) return undefined;
    const slots = changed.map(([address]) => address);
    const names = [...new Set(changed.map(([, row]) => row.param))];
    const readers = [...new Set(changed.flatMap(([, row]) => row.parts))];
    // A parameter that names the collection of a present or borrowed collection part: every assembly update that changes it refuses KST_COLLECTION_UPDATE_NOT_ADDITIVE.
    const naming = new Set(
      kept.flatMap((other) => {
        const state = held.record.parts[other]?.state;
        const node = blueprint.parts[other];
        const preset =
          node === undefined || (state !== "present" && state !== "borrowed")
            ? undefined
            : tableOf(node.template)?.collection;
        const fill =
          preset !== undefined && "nameSlot" in preset ? node!.fills[preset.nameSlot] : undefined;
        return fill !== undefined && "param" in fill ? [fill.param] : [];
      }),
    );
    const open = names.filter((name) => !naming.has(name)),
      fixed = names.filter((name) => naming.has(name));
    const one = (rows: readonly string[]) => rows.length === 1;
    const filled =
      `${slots.join(", ")} of assembly part ${part} (${tree.root.name}) ${one(slots) ? "is" : "are"} filled from ` +
      `assembly ${id}'s ${one(names) ? "parameter" : "parameters"} ${names.join(", ")}, which ${one(readers) ? "part" : "parts"} ${readers.join(", ")} also ` +
      `${one(readers) ? "reads" : "read"}: changing ${one(slots) ? "it" : "them"} here would leave ${one(readers) ? "that part" : "those parts"} behind. `;
    const keeps =
      fixed.length === 0
        ? ""
        : `${fixed.join(", ")} ${one(fixed) ? "names" : "name"} the assembly's collection, which an assembly update keeps, ` +
          `so ${one(fixed) ? "it" : "they"} cannot be changed for the assembly; `;
    const alone =
      "repeat this instance.update with changes.override:true to change this part only, recorded as an override";
    const common = {
      instance: tree.record.id,
      part,
      slots,
      parts: readers,
      ...(fixed.length === 0 ? {} : { unchangeable: fixed }),
      override: true,
    };
    if (open.length === 0)
      return refuse(
        diagnostic(
          "KST_ASSEMBLY_SHARED_PARAM_SLOT",
          `${filled}${keeps}${alone}`,
          "override-assembly-part",
          {
            id,
            ...common,
          },
        ),
      );
    // A parameter and the slot it feeds can differ in form (an ordered `fields` list, a collection's field object).
    return refuse(
      diagnostic(
        "KST_ASSEMBLY_SHARED_PARAM_SLOT",
        `${filled}application_write operation {kind:"assembly.update",id:"${id}",changes:{params:{${open.map((name) => `${name}: …`).join(", ")}}}} changes ` +
          `${one(open) ? "it" : "them"} for every part, in the parameter's own form, which can differ from this slot's: assembly_read({id:"${id}"}) gives ` +
          `${one(open) ? "its" : "their"} recorded ${one(open) ? "value" : "values"}; ${keeps}${alone}`,
        "update-assembly-params",
        { id, params: open, ...common },
      ),
    );
  }

  /**
   * An update's `append` as the change it stands for, or KST_APPEND_TARGET_NOT_UNIQUE
   * `append-target`. The one node of the template is found in the instance's recorded tree, or in
   * every present part's of an assembly, and its child-list slot's recorded children followed by
   * the new ones become the slot's value. On an instance that is a root slot's change, or, for a
   * node below the root, the top-level child that holds it restated under its key: an instance
   * update has no nested addresses. On an assembly it is the part's value at the node's override
   * address, so a later assembly update keeps it. The update takes nothing
   * else, which would settle after the list is read. A new child without a key gets one as the
   * update allocates it. `prior`, an instance's fills as an earlier update of it in the batch
   * records them, stands for its recorded fills.
   */
  function appended<
    Q extends {
      readonly kind: "update" | "assembly-update";
      readonly id: string;
      readonly append?: CatalogAppendV1;
    },
  >(request: Q, prior?: Recorded): Q | Refused {
    const { append } = request;
    if (append === undefined) return request;
    const ref = append.template;
    const item =
      "library" in ref
        ? `library:${ref.library}`
        : `project:${ref.project.path}#${ref.project.export}`;
    const refusal = (
      reason: "none" | "several" | "slot" | "combined",
      message: string,
      nodes?: readonly string[],
      rewrite?: ReturnType<typeof rewriteParamsV1>,
    ): Refused =>
      refuse(
        diagnostic("KST_APPEND_TARGET_NOT_UNIQUE", message, "revise-append", {
          reason,
          id: request.id,
          template: item,
          slot: append.slot,
          ...(nodes === undefined ? {} : { nodes: [...nodes] }),
          ...rewrite,
        }),
      );
    const other = Object.keys(request).filter(
      (key) => key !== "kind" && key !== "id" && key !== "append",
    );
    if (other.length > 0)
      return refusal(
        "combined",
        `An update with append takes no other change, and this one also gives ${other.join(", ")}: ` +
          "the slot's children would be read before that change settles. Send it in an update of its own" +
          (request.kind === "update"
            ? ": put append in a second instance.update entry of this instance, after this one in the same write"
            : ""),
      );
    let held: readonly (readonly [string | undefined, Tree])[];
    if (request.kind === "assembly-update") {
      const assembly = assemblies.get(request.id);
      if (assembly === undefined) return missingRecord(request.id);
      held = [...partTreesOf(request.id)].filter(
        ([part]) => assembly.record.parts[part]?.state === "present",
      );
    } else {
      const tree = lookup(request.id);
      if ("kind" in tree) return tree;
      held = [
        [
          undefined,
          prior === undefined ? tree : { ...tree, record: { ...tree.record, fills: prior } },
        ],
      ];
    }
    // Every node of the template, by its part and its address node (`root` or its child key).
    const hits: {
      readonly part?: string;
      readonly tree: Tree;
      readonly node: string;
      readonly fills: Recorded;
    }[] = [];
    const heldItems = new Set<string>();
    // Each node's template, once per node.
    const nodeItems: string[] = [];
    for (const [part, tree] of held) {
      const visit = (fills: Recorded, node: string, at: string | undefined) => {
        if (at !== undefined) {
          heldItems.add(at);
          nodeItems.push(at);
        }
        if (at === item) hits.push({ ...(part === undefined ? {} : { part }), tree, node, fills });
        for (const value of Object.values(fills))
          for (const child of childRows(value) ?? [])
            visit(child.fills as Recorded, child.key as string, childItemV1(child));
      };
      visit(tree.record.fills, "root", tree.record.item);
    }
    const address = (hit: (typeof hits)[number]) =>
      `${hit.part === undefined ? "" : `${hit.part}:`}${hit.node}/${append.slot}`;
    const where =
      request.kind === "update"
        ? `Template instance ${request.id}`
        : `Assembly ${request.id}'s present parts`;
    if (hits.length === 0) {
      const head = `${where} hold${request.kind === "update" ? "s" : ""} no ${item} node to append to: append.template names the node that holds slot ${append.slot}, and the new child's template goes in children.`;
      // The one node with a child-list slot of that name takes the append.
      const holders =
        "children" in append
          ? nodeItems.filter(
              (at) =>
                input
                  .resolveItem(at)
                  ?.table?.slots.some(
                    (row) => row.id === append.slot && row.kind === "child-list",
                  ) === true,
            )
          : [];
      if (holders.length !== 1)
        return refusal("none", `${head} This holds ${[...heldItems].join(", ")}`);
      const holder = holders[0]!;
      // Only an append.template that names one of its children's templates reads as the holder.
      const named =
        "children" in append &&
        append.children.some(
          (child) =>
            canonicalJson(child.template as JsonValue) ===
            canonicalJson(append.template as JsonValue),
        );
      const hash = holder.lastIndexOf("#");
      const template: SourceTargetCatalogAppendV1["template"] = holder.startsWith("library:")
        ? { library: holder.slice("library:".length) }
        : {
            project: {
              path: holder.slice("project:".length, hash),
              export: holder.slice(hash + 1),
            },
          };
      return refusal(
        "none",
        [
          `${head} Its ${holder} node holds slot ${append.slot}; send this operation in one application_write instead:`,
          JSON.stringify({
            kind: request.kind === "update" ? "instance.update" : "assembly.update",
            id: request.id,
            changes: { append: { ...append, template } },
          }),
          'Check: the result\'s status is "saved".',
        ].join("\n"),
        undefined,
        // The one holder of the slot is the append's one reading (KST_APPLICATION_WRITE_REWRITTEN).
        named
          ? rewriteParamsV1({
              sent: append as unknown as JsonValue,
              applied: { ...append, template } as unknown as JsonValue,
              rule: "append-holder",
              text: `append.template now names the ${holder.slice(holder.startsWith("library:") ? "library:".length : hash + 1)} node, the one node that holds slot ${append.slot}`,
            })
          : undefined,
      );
    }
    if (hits.length > 1)
      return refusal(
        "several",
        `${where} hold${request.kind === "update" ? "s" : ""} ${hits.length} ${item} nodes, at ${hits.map(address).join(", ")}; ` +
          "append needs exactly one. Give the whole slot with fills in the update of the instance that holds the node",
        hits.map(address),
      );
    const [hit] = hits as [(typeof hits)[number]];
    const table = input.resolveItem(item)?.table;
    // A literal list (a literal slot recorded as an array, such as AppShellNav's `items`) takes items
    // after its recorded ones; every other append takes children.
    // An aggregate list left unfilled (RecordDetail's `aggregateFields`, RecordList's
    // `aggregateColumns`) holds none; any other unfilled slot shows its derived default.
    const literal = "items" in append;
    const listed = (row: NonNullable<typeof table>["slots"][number]) => {
      const recorded = hit.fills[row.id];
      if (recorded === undefined) return row.from === "aggregate-columns";
      return object(recorded) && recorded.kind === "literal" && Array.isArray(recorded.value);
    };
    const fits = (row: NonNullable<typeof table>["slots"][number]) =>
      literal ? row.kind === "literal" && listed(row) : row.kind === "child-list";
    const slot = table?.slots.find((row) => row.id === append.slot);
    if (literal && slot?.kind === "literal" && hit.fills[slot.id] === undefined && !fits(slot))
      return refusal(
        "slot",
        `${append.slot} is unfilled and shows its default; give the whole list in fills`,
      );
    if (table !== undefined && (slot === undefined || !fits(slot))) {
      const lists = table.slots.filter(fits).map((row) => row.id);
      const form = literal ? "literal list" : "child-list";
      // Children sent to a literal list slot: the list takes items, which the children's literal
      // fills spell when every fill is one.
      if (!literal && slot?.kind === "literal" && listed(slot)) {
        const items = append.children.map((child) =>
          Object.values(child.fills).every(
            (fill) => object(fill as JsonValue) && (fill as Recorded).kind === "literal",
          )
            ? Object.fromEntries(
                Object.entries(child.fills).map(([name, fill]) => [
                  name,
                  (fill as unknown as { readonly value: JsonValue }).value,
                ]),
              )
            : undefined,
        );
        const head = `${item} has no child-list slot ${append.slot}; ${append.slot} is a literal list, and append takes items (plain entries) in place of children`;
        const itemsAppend = { template: append.template, slot: append.slot } as const;
        // The items append is printed only when it plans: lowered, then planned as the update; after
        // an earlier update of the instance in the batch (`prior`) it is not planned here, so not printed.
        const plans = (rows: readonly JsonValue[]) => {
          if (prior !== undefined) return false;
          const lowered = appended({ ...request, append: { ...itemsAppend, items: rows } }, prior);
          if ("diagnostics" in lowered) return false;
          return query(lowered as CatalogInstanceQueryV1).kind !== "refused";
        };
        return refusal(
          "slot",
          items.some((row) => row === undefined) || !plans(items as JsonValue[])
            ? `${head}. Send {template, slot, items}`
            : [
                `${head}. Send this operation in one application_write instead:`,
                JSON.stringify({
                  kind: request.kind === "update" ? "instance.update" : "assembly.update",
                  id: request.id,
                  changes: {
                    append: { template: append.template, slot: append.slot, items },
                  },
                }),
                'Check: the result\'s status is "saved".',
              ].join("\n"),
        );
      }
      return refusal(
        "slot",
        `${item} has no ${form} slot ${append.slot}; ${lists.length === 0 ? "it has none" : `its ${form} slots are ${lists.join(", ")}`}`,
      );
    }
    const recorded = hit.fills[append.slot];
    const value = (literal
      ? {
          kind: "literal",
          value: [
            ...(object(recorded) && Array.isArray(recorded.value) ? recorded.value : []),
            ...append.items,
          ],
        }
      : {
          kind: "child-list",
          items: [...(childRows(recorded) ?? []), ...append.children],
        }) as unknown as JsonValue;
    if (request.kind === "assembly-update")
      return {
        kind: "assembly-update",
        id: request.id,
        partFills: { [hit.part!]: { at: { [`${hit.node}/${append.slot}`]: value } } },
      } as unknown as Q;
    const written = withAddressFillsV1(hit.tree.record.fills, {
      [`${hit.node}/${append.slot}`]: value,
    });
    if (!written.ok)
      throw new TypeError(`The append node ${hit.node} is not in the fills it was found in`);
    // The top-level slot that holds the node: the appended slot itself on the root.
    const top =
      hit.node === "root"
        ? append.slot
        : Object.keys(hit.tree.record.fills).find((slot) =>
            rawAddressesV1({ [slot]: hit.tree.record.fills[slot]! }).keys.has(hit.node),
          )!;
    return { kind: "update", id: request.id, fills: { [top]: written.fills[top] } } as unknown as Q;
  }
  /**
   * One template instance's update: its fills, or a repair of that instance. `upgrade` moves only
   * its own template pins. A member's fills update records overrides against
   * the raw expansion at the assembly's pinned blueprint version and current parameters.
   * Shared parameters, placements, resolutions and the assembly repairs are not this
   * request's to take. A member's fills need its assembly record (KST_ASSEMBLY_RECORD_MISSING); its
   * rebind, replace and upgrade read only its own record and run without one.
   */
  function update(tree: Tree, request: UpdateQuery): CatalogInstanceResultV1 {
    const planned = updateStep(tree, request, context);
    return "build" in planned ? finish([planned]) : planned;
  }
  /**
   * The refusal of the fills a caller sent with `request` (`sentFills`, the operation's own form),
   * read against the record they change (`prior`, an earlier update's in the batch, or the
   * recorded one), or undefined; an update the core derives, such as an append's lowering, whose
   * new children take minted keys, is not read. It reads no candidate code.
   */
  function sentFillsRefusal(
    tree: Tree,
    request: UpdateQuery,
    prior?: InstanceRecordV1,
  ): CatalogInstanceResultV1 | undefined {
    const sentGiven = sentFills.get(request) as JsonValue | undefined;
    if (!object(sentGiven)) return undefined;
    const defect = updateFillsDefectV1({
      id: tree.record.id,
      item: tree.record.item,
      recorded: (prior ?? tree.record).fills,
      given: sentGiven,
      slotsOf: (item) => input.resolveItem(item)?.table.slots.map((slot) => slot.id),
    });
    if (defect === undefined) return undefined;
    // A slot moved into its child is the update's one reading (KST_APPLICATION_WRITE_REWRITTEN).
    const changes = sentChanges.get(request);
    if (defect.fills === undefined || changes === undefined)
      return updateShape(defect.message, defect.field);
    return refuse(
      diagnostic("KST_SOURCE_REQUEST_INVALID", defect.message, "fix-source-request", {
        component: "application_write",
        reason: "request-shape",
        field: `operations[0].changes.${defect.field}`,
        ...rewriteParamsV1({
          sent: changes as JsonValue,
          applied: { ...changes, fills: defect.fills } as JsonValue,
          rule: "child-slot",
          text: `${defect.field.slice(defect.field.lastIndexOf(".") + 1)} is a slot of the child ${defect.child!}, so it moved into that child`,
        }),
      }),
    );
  }
  /**
   * `update` as one step on `files`, the candidate so far; a rebind is planned whole. With
   * `prior`, the record an earlier update of the instance in the batch writes, the update applies
   * on top of it: its fills and overrides stand for the recorded ones, while the step still
   * replaces the basis instance and so stands for both updates (`batchRun`).
   */
  function updateStep(
    tree: Tree,
    request: UpdateQuery,
    files: readonly NormFile[],
    prior?: InstanceRecordV1,
  ): Step | CatalogInstanceResultV1 {
    const link = tree.record.assembly;
    const extra = Object.keys(request).find(
      (key) =>
        key !== "kind" &&
        key !== "id" &&
        key !== "fills" &&
        key !== "repair" &&
        key !== "override" &&
        key !== "enumChanges",
    );
    const repair = (request.repair as { readonly kind?: string } | undefined)?.kind;
    if (
      extra !== undefined ||
      (repair !== undefined && repair !== "rebind" && repair !== "replace" && repair !== "upgrade")
    ) {
      return updateShape(
        "An instance.update takes changes.fills, changes.override and a replace, rebind or upgrade repair; changes.params, changes.placements, changes.resolutions and the skip and " +
          `recreate repairs belong to assembly.update${link === undefined ? `, and ${tree.record.id} is not an assembly part` : ` of assembly ${link.id}`}`,
        extra ?? "repair",
      );
    }
    if (
      repair === "replace" &&
      (request.repair as { discardEdits?: unknown }).discardEdits !== true
    )
      return updateShape(
        `An instance.update's replace repair discards the edits of ${tree.record.id}; send {kind:"replace",discardEdits:true}`,
        "repair",
      );
    if (request.repair?.kind === "rebind") {
      // A rebind rewrites only the marker's item: fills given with it would be dropped.
      const given =
        request.fills !== undefined ? "fills" : request.override === true ? "override" : undefined;
      if (given !== undefined)
        return updateShape(
          `A rebind only moves the template locator of ${tree.record.id} and takes no changes.${given}; send changes.fills in a separate update`,
          given,
        );
      return rebind(tree, request.repair.item);
    }
    if (request.override === true && request.fills === undefined)
      return updateShape(
        "changes.override applies to the changes.fills of the same update; give changes.fills with it",
        "override",
      );
    const sentRefusal = sentFillsRefusal(tree, request, prior);
    if (sentRefusal !== undefined) return sentRefusal;
    const sentGiven = sentFills.get(request) as JsonValue | undefined;
    const replace = request.repair?.kind === "replace";
    // Replace regenerates at the pinned versions. When a pin is unavailable, the current versions are
    // the only regeneration; replace already discards edits and resets state, so it proceeds as an upgrade.
    const upgrade =
      request.repair?.kind === "upgrade" ||
      (replace && status(tree).item === "version-unavailable");
    const held = link === undefined ? undefined : assemblies.get(link.id);
    let bases: Map<string, JsonValue> | undefined;
    /** A refusal of the part's slot a recorded field-name parameter feeds that leaves out a required field. */
    let unasked: (
      row: CatalogInstanceDiagnosticV1,
    ) => CatalogInstanceDiagnosticV1 | undefined = () => undefined;
    if (link !== undefined && request.fills !== undefined) {
      // The bases are the assembly's: without its record there is nothing to record overrides against.
      if (held === undefined) return missingRecord(link.id);
      const blueprint = pinnedBlueprint(held);
      if ("diagnostics" in blueprint) return blueprint;
      const expansion = expandBlueprintV1(blueprint, held.record.params, tableOf, context);
      if (!expansion.ok) return refuse(expansion.diagnostic);
      const raw = expansion.parts.find((row) => row.part === link.part);
      bases = new Map(rawAddressesV1(blueprintRequestFillsV1(raw?.fills ?? {})).values);
      if (raw !== undefined) {
        const { params } = blueprintDeclaredParamsV1(
          blueprint,
          held.record.params,
          {},
          tableOf,
          files,
        );
        unasked = (row) =>
          blueprintRequiredUnaskedRefusalV1(
            blueprint,
            link.id,
            params,
            {},
            raw,
            row,
            tableOf,
            files,
          );
      }
      const shared =
        request.override === true
          ? undefined
          : sharedSlotRefusal(
              tree,
              held,
              blueprint,
              expansion.params,
              expansion.parts.map((row) => row.part),
              bases,
              givenAddressesV1({ fills: request.fills }),
            );
      if (shared !== undefined) return shared;
    }
    const blueprint =
      held === undefined ? undefined : input.resolveBlueprint?.(held.record.blueprint.name);
    const updated = updatedFillsV1(
      (prior ?? tree.record).fills,
      (request.fills ?? {}) as Recorded,
      tree.record.item,
    );
    // An update with its own repair (an upgrade) is not printed back: the replace repair would drop it.
    const sent = request.repair === undefined ? sentChanges.get(request) : undefined;
    const planned = planInstance(tree, {
      ...(sent === undefined ? {} : { sent }),
      ...(request.enumChanges === undefined ? {} : { enumChanges: request.enumChanges }),
      next: updated.fills,
      stored: updated.carried,
      files,
      upgrade,
      replace,
      ...(bases === undefined ? {} : { bases }),
      ...(prior === undefined ? {} : { recorded: prior.fills }),
      ...(prior === undefined || bases === undefined
        ? {}
        : { settled: { fills: prior.fills, overrides: prior.overrides } }),
      reserved:
        blueprint === undefined || blueprint.version !== held!.record.blueprint.version
          ? new Set()
          : blueprintKeysV1(blueprint, link!.part),
    });
    if (planned === "unchanged")
      throw new TypeError("only an assembly update plans an unchanged part");
    // A form slot the assembly's recorded createFields feeds refuses as that parameter, with the write that fixes it.
    const named =
      "kind" in planned
        ? planned.diagnostics.map((row) => unasked(row)).find((row) => row !== undefined)
        : undefined;
    if (named !== undefined) return refuse(named);
    // A required slot left unfilled under a sent child whose key is not the recorded one names the key.
    const changes = sentChanges.get(request);
    // Several slots of one new child share its note, given once.
    const noted = new Set<string>();
    if ("kind" in planned && object(sentGiven) && changes !== undefined)
      return {
        ...planned,
        diagnostics: planned.diagnostics.map((row) => {
          const slot = (row.repair?.params as { readonly slot?: unknown } | undefined)?.slot;
          const note =
            row.code !== "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" || typeof slot !== "string"
              ? undefined
              : newChildKeyNoteV1({
                  id: tree.record.id,
                  slot,
                  recorded: (prior ?? tree.record).fills,
                  given: sentGiven,
                  changes,
                });
          if (note === undefined || noted.has(note)) return row;
          noted.add(note);
          return { ...row, message: `${row.message}: ${note}` };
        }),
      };
    if ("kind" in planned) return planned;
    if (updated.removed.length === 0) return planned;
    const id = tree.record.id;
    return { ...planned, removedChildren: updated.removed.map((row) => ({ id, ...row })) };
  }

  /**
   * A part's overrides against its new raw expansion: an override whose
   * address the expansion still sets to its base stays; any other is resolved by `resolutions`, or
   * is added to `conflicts` as KST_ASSEMBLY_OVERRIDE_CONFLICT. Each resolution used is added to `resolved`. An address
   * exists while the expansion has its node and the node's template has its slot, which a changed
   * root or child template may not.
   */
  function overridesAgainst(
    part: string,
    overrides: Recorded | undefined,
    raw: BlueprintRawPartV1,
    resolutions: Readonly<Record<string, "keep" | "take">>,
    resolved: Set<string>,
    conflicts: CatalogInstanceDiagnosticV1[],
  ): Recorded | undefined {
    const previous = (overrides ?? {}) as Readonly<
      Record<string, { readonly base?: JsonValue; readonly value: JsonValue }>
    >;
    const { values } = rawAddressesV1(blueprintRequestFillsV1(raw.fills));
    const templates = new Map<string, string>([["root", raw.template]]);
    const walk = (fills: BlueprintRawFillsV1) => {
      for (const fill of Object.values(fills)) {
        for (const child of fill.kind === "child-template"
          ? [fill]
          : fill.kind === "child-list"
            ? fill.items
            : []) {
          templates.set(child.key, child.template);
          walk(child.fills);
        }
      }
    };
    walk(raw.fills);
    const next: Record<string, JsonValue> = {};
    for (const [address, override] of Object.entries(previous)) {
      const node = address.slice(0, address.indexOf("/"));
      const template = templates.get(node);
      const exists =
        template !== undefined &&
        input
          .resolveItem(`library:${template}`)
          ?.table.slots.some((slot) => slot.id === address.slice(node.length + 1)) === true;
      const now = values.get(address);
      if (exists && sameJson(now, override.base)) {
        next[address] = override as unknown as JsonValue;
        continue;
      }
      const key = `${part}:${address}`;
      const resolution = resolutions[key];
      if (resolution !== undefined) resolved.add(key);
      if (resolution === "take") continue;
      if (resolution === "keep" && exists) {
        // Keeping a value the blueprint now sets itself leaves nothing to override.
        if (now === undefined || !sameJson(loweredV1(now, input.lowerExpression), override.value))
          next[address] =
            now === undefined ? { value: override.value } : { base: now, value: override.value };
        continue;
      }
      conflicts.push(
        diagnostic(
          "KST_ASSEMBLY_OVERRIDE_CONFLICT",
          exists
            ? `Assembly part ${part} overrides ${address}, which this change sets differently; repeat with resolutions["${key}"] "keep" or "take"`
            : `Assembly part ${part} overrides ${address}, which this change removes; repeat with resolutions["${key}"] "take"`,
          "resolve-assembly-override",
          { part, address, options: exists ? ["keep", "take"] : ["take"] },
        ),
      );
    }
    return Object.keys(next).length === 0 ? undefined : next;
  }
  const unusedResolution = (
    resolutions: Readonly<Record<string, "keep" | "take">>,
    resolved: ReadonlySet<string>,
  ): Refused | undefined => {
    const unused = Object.keys(resolutions).find((key) => !resolved.has(key));
    return unused === undefined
      ? undefined
      : updateShape(
          `changes.resolutions names ${unused}, which is not a conflicting override`,
          `resolutions.${unused}`,
        );
  };

  /**
   * As at create (KST_BLUEPRINT_PLACEMENT_INVALID `in-assembly`): a part is not placed into another
   * part's code. A placement's module may not be one a part creates (its stored new module or
   * page, when its row names the file), and the component, declaration or node it names, or its parent route's component, may
   * not be a member of a part: a part's seal would absorb the new code, and its next update drop it.
   * Names are read in the candidate so far (`files`), which holds the parts created earlier in the
   * same plan; a node handle names a basis node, so it is read in the basis.
   */
  const inAssembly = (
    assembly: AssemblyPlacement,
    files: readonly NormFile[],
    part: string,
    placement: FilledTemplatePlacement,
  ): boolean => {
    const created = Object.entries(assembly.parts).flatMap(([other, row]) => {
      const stored = row.placement;
      // A requested route placement may give only its routePath: no file to compare.
      return other !== part &&
        stored !== undefined &&
        (stored.kind === "module" || stored.kind === "route") &&
        typeof stored.path === "string"
        ? [stored.path]
        : [];
    });
    return (
      created.includes(placement.path) ||
      placedInto(
        placement,
        files,
        trees(files).filter((tree) => tree.record.assembly?.id === assembly.id),
        [...partTreesOf(assembly.id).values()],
      )
    );
  };
  /**
   * Whether `placement` names code of a template instance: a member of one of `current`, the
   * instances as the candidate `files` holds them, or by node handle a member of one of
   * `basisParts`, the same instances in the basis.
   */
  const placedInto = (
    placement: FilledTemplatePlacement,
    files: readonly NormFile[],
    current: readonly Placed[],
    basisParts: readonly Placed[],
  ): boolean => {
    const member = (
      path: string,
      test: (member: Pick<Member, "path" | "name" | "index">) => boolean,
      among: readonly Placed[] = current,
    ) => among.some((tree) => tree.members.some((row) => row.path === path && test(row)));
    const names = (ref: JsonValue | object | undefined): boolean => {
      if (!object(ref as JsonValue) || typeof (ref as Recorded).path !== "string") return false;
      const row = ref as Recorded,
        path = row.path as string;
      if (row.kind === "component") return member(path, (found) => found.name === row.name);
      if (row.kind === "declaration")
        return member(path, (found) => found.name === (row.component ?? row.name));
      if (row.kind === "node")
        return member(
          path,
          (found) => found.index === (row.occurrence as readonly number[] | undefined)?.[0],
          basisParts,
        );
      return false;
    };
    const anchor = (at: NfPlacementV1 | undefined) =>
      at !== undefined && at.kind !== "start" && names(at.target);
    switch (placement.kind) {
      case "jsx":
        return (
          names(placement.parent) ||
          ((placement.placement.kind === "before" || placement.placement.kind === "after") &&
            names(placement.placement.sibling))
        );
      case "declaration":
        return anchor(placement.placement);
      case "route": {
        const parent = placement.parent;
        // `route.create` resolves the parent in the basis; its component is read in the candidate.
        const rows =
          parent === undefined
            ? []
            : nfRouteParentsV1(files).filter(
                (candidate) =>
                  candidate.ref.path === parent.path && candidate.ref.fullPath === parent.fullPath,
              );
        return rows.some((row) => names({ kind: "component", ...row.component }));
      }
      case "module":
        return false;
    }
  };
  /**
   * Where a part an assembly plan creates goes: the request's
   * placement, else its stored one against `files`; a page whose own module survived is declared in
   * it again. Nothing that resolves refuses KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE; a placement into another part KST_BLUEPRINT_PLACEMENT_INVALID `in-assembly`.
   */
  const placementOf = (
    assembly: AssemblyPlacement,
    files: readonly NormFile[],
    part: string,
    kind: BlueprintPlacementKindV1,
    stored: PartRow["placement"],
  ): FilledTemplatePlacement | undefined | Refused => {
    let placement = assembly.placements?.[part];
    if (placement === undefined) {
      // A blueprint version can change a part's template, and with it the kind of placement it takes.
      if (stored !== undefined && !placementFits(stored.kind as string, kind))
        return refuse(
          diagnostic(
            "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
            `Assembly part ${part}'s stored placement does not suit its template; supply placements.${part}`,
            "fix-assembly-placement",
            { blueprint: assembly.blueprint.name, part, reason: "unresolved" },
          ),
        );
      const resolved = storedPlacementOnV1(stored, context, files, input.routing);
      if (resolved === "unresolved" || (resolved === undefined && kind === "component")) {
        return refuse(
          diagnostic(
            "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
            resolved === "unresolved"
              ? `Assembly part ${part}'s stored placement no longer resolves; supply placements.${part}`
              : `Assembly part ${part} has no stored placement; supply placements.${part}`,
            "fix-assembly-placement",
            {
              blueprint: assembly.blueprint.name,
              part,
              reason: resolved === "unresolved" ? "unresolved" : "missing",
            },
          ),
        );
      }
      placement =
        resolved?.kind === "route" && files.some((file) => file.path === resolved.path)
          ? { ...resolved, existing: true }
          : resolved;
    }
    if (placement !== undefined && inAssembly(assembly, files, part, placement))
      return refuse(
        diagnostic(
          "KST_BLUEPRINT_PLACEMENT_INVALID",
          `Blueprint ${assembly.blueprint.name} part ${part} is placed into another part of the same assembly; place it outside the assembly's parts`,
          "fix-assembly-placement",
          { blueprint: assembly.blueprint.name, part, reason: "in-assembly" },
        ),
      );
    return placement;
  };
  /** A part a plan creates: its state sites and mounts are all new. */
  const createdRelation =
    (id: string) =>
    (final: readonly NormFile[]): Relation | Refused => {
      const tree = trees(final).find((row) => row.record.id === id)!;
      const mounts = uniqueNfJsxReferenceV1({
        files: final,
        target: handle(tree.root),
        exclude: tree.members.map(handle),
      });
      if (mounts.kind === "refused")
        return refuse(
          diagnostic(
            mounts.diagnostic.code,
            mounts.diagnostic.message,
            mounts.diagnostic.repair.id,
            mounts.diagnostic.repair.params ?? {},
          ),
        );
      const targets =
        mounts.kind === "unique"
          ? [mounts.target]
          : mounts.kind === "multiple"
            ? mounts.targets
            : [];
      return {
        pairs: [],
        previous: [],
        next: [
          ...stateSitesOf(final, tree.members),
          ...targets.map((target) => ({
            modulePath: target.path,
            occurrence: target.occurrence!,
            kind: "component" as const,
          })),
        ],
      };
    };
  /**
   * A part an assembly plan creates (a toggle turned on; a clean recreate) through the
   * adapter's fill and placement step on the candidate `files`. A recreated part carries its `overrides`.
   */
  const creation = (
    files: readonly NormFile[],
    request: Omit<CatalogPartPlacementRequestV1, "files">,
    index: number | string,
    overrides?: Recorded,
  ): (Step & { readonly placement: FilledTemplatePlacement }) | Refused => {
    if (input.placePart === undefined)
      throw new TypeError("Creating an assembly part needs the adapter's placement step");
    const placed = input.placePart({ ...request, files });
    if (placed.kind === "refused") return { kind: "refused", diagnostics: placed.diagnostics };
    const record = instanceRecordFromNodeV1(
      instanceMetadataV1(placed.fill.declaration) as Parameters<typeof instanceRecordFromNodeV1>[0],
    );
    const instanceModule = instanceModuleOn(
      placed.fill,
      placed.placement,
      files,
      componentDirectory,
    );
    // A page in place of a starter placeholder: the placeholder goes first.
    const placeholder =
      placed.replaces === true
        ? placeholderRemovalV1(files.find((file) => file.path === placed.placement.path)!)
        : [];
    return {
      record: overrides === undefined ? record : { ...record, overrides },
      relate: createdRelation(record.id),
      placement: placed.placement,
      build: memoBuild((next) => [
        ...placeholder,
        ...placeFilledTemplate(withFilledTemplateInstanceV1(placed.fill, next!), placed.placement, {
          aliasPrefix: `AssemblyPart${index}`,
          ...(instanceModule === undefined ? {} : { instanceModule }),
        }),
      ]),
    };
  };
  /**
   * A part restored as accepted history holds it after it diverged: its
   * declarations and `record`, seal included, unchanged, the imports they read, and its root mount
   * with its props, at `placement` in the candidate `files`. A page goes to its stored route path,
   * else to the path history routes it at, with history's menu item; under file pages, to its stored
   * page file as its default export, with the `route.info` of its page file in history. A declaration of the old
   * module a member reads is not restored: the target module must hold it unchanged.
   */
  const restoration = (
    held: Tree,
    revision: readonly NormFile[],
    files: readonly NormFile[],
    record: InstanceRecordV1,
    placement: FilledTemplatePlacement,
    index: number,
    unplaceable: (
      reason: string,
      loaded?: readonly CatalogInstanceDiagnosticV1[],
      repair?: string,
    ) => Refused,
  ): Step | Refused => {
    if (held.members.some((member) => member.path !== held.root.path))
      return unplaceable("its members span several modules");
    const statements = moduleCodeStatementsV1(
      revision.find((file) => file.path === held.root.path)!.nf,
    );
    const target = files.find((file) => file.path === placement.path);
    const declares = (node: NormNode, name: string) =>
      !ImportDecl.is(node) &&
      !NamespaceImportDecl.is(node) &&
      (declarationName(node as DeclNode) === name || declarationLocalNames(node).includes(name));
    const rows = new Map<string, TemplateFillImport | undefined>();
    for (const statement of statements) {
      if (ImportDecl.is(statement) && statement.exported !== true)
        for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1) {
          const kind = ImportDecl.targetKind(statement),
            source = ImportDecl.target(statement),
            local = ImportDecl.bindingLocal(statement, at);
          rows.set(
            local,
            kind !== "project" && kind !== "package"
              ? undefined
              : {
                  source: kind === "project" ? { kind, path: source } : { kind, specifier: source },
                  imported: ImportDecl.bindingImported(statement, at),
                  local,
                  mode: ImportDecl.bindingMode(statement, at) === "type" ? "type" : "value",
                },
          );
        }
      if (NamespaceImportDecl.is(statement))
        rows.set(NamespaceImportDecl.local(statement), undefined);
    }
    const imports = new Map<string, TemplateFillImport>();
    // A `withLiveRefresh` or `withOptimism` wrapper is an atom of its Router declaration, which no reference site reports.
    const wrappers = (node: NormNode): readonly string[] => {
      const handle = RouterQueryDeclaration.is(node)
        ? RouterQueryDeclaration.liveRefreshHandle(node)
        : RouterActionDeclaration.is(node)
          ? RouterActionDeclaration.optimismHandle(node)
          : undefined;
      const names = handle === undefined ? [] : [handle];
      forEachChild(node, (child) => {
        names.push(...wrappers(child));
      });
      return names;
    };
    for (const member of held.members) {
      for (const name of wrappers(member.declaration)) {
        const row = rows.get(name);
        if (row !== undefined) imports.set(row.local, row);
      }
      for (const site of referenceSites(
        { kind: "Module", atoms: [], children: [member.declaration] },
        new Set(rows.keys()),
      )) {
        if (site.binder === "import" && rows.has(site.name)) {
          const row = rows.get(site.name);
          if (row === undefined)
            return unplaceable(`it reads ${site.name} through an import a restore cannot express`);
          imports.set(row.local, row);
        } else if (
          site.binder === null &&
          !held.members.some((other) => other.name === site.name)
        ) {
          const helper = statements.find((node) => declares(node, site.name));
          // A name the old module does not declare is a global.
          if (helper === undefined) continue;
          const present =
            target === undefined
              ? undefined
              : moduleCodeStatementsV1(target.nf).find((node) => declares(node, site.name));
          if (present?.id !== helper.id)
            return unplaceable(
              `it reads ${site.name}, which ${placement.path} does not declare as accepted history does`,
            );
        }
      }
    }
    const reference = uniqueNfJsxReferenceV1({
      files: revision,
      target: handle(held.root),
      exclude: held.members.map(handle),
    });
    const mount =
      reference.kind !== "unique"
        ? undefined
        : nodeAtPath(
            revision.find((file) => file.path === reference.target.path)!.nf,
            reference.target.occurrence!,
          );
    const props =
      mount === undefined || !Element.is(mount)
        ? []
        : Element.attrs(mount).flatMap((attr) =>
            Attr.is(attr) ? [{ name: Attr.name(attr), value: Attr.value(attr) }] : [],
          );
    let at = placement;
    if (at.kind === "route" && input.routing?.pages === "files") {
      // Under file pages the page comes back as its page file's default export, with that file's `info`.
      const routing = input.routing;
      const file = filePageOfRootV1(revision, routing, held.root);
      if (file === undefined) return unplaceable("accepted history holds it in no page file");
      if (file.route?.unread === true)
        return unplaceable(
          `the route export of ${file.file} in accepted history declares its info in a form a restore cannot read`,
        );
      // A stored or supplied placement is the page file its URL takes, as a page fill's is.
      const routePath = at.routePath ?? filePageRoutePathV1(routing, at.path, at.parent);
      const target =
        routePath === undefined
          ? undefined
          : filePageTargetV1({
              routing,
              files,
              claimed: new Set(files.map((row) => row.path)),
              requested: new Map(),
              routePath,
              derived: false,
              ...(at.parent === undefined ? {} : { parent: at.parent }),
            });
      if (target?.kind === "refused")
        return unplaceable(target.message, [], "supply another placement, or detach it");
      if (target === undefined || target.file !== at.path)
        return unplaceable(
          target === undefined
            ? `${at.path} is not a page file under ${at.parent === undefined ? routing.directory : at.parent.path}`
            : `the page at ${target.fullPath} is ${target.file}, not ${at.path}`,
          [],
          target === undefined
            ? "supply another placement, or detach it"
            : `place it at ${target.file}`,
        );
      const record = file.route?.record?.value;
      const list = file.route?.list?.value;
      at = {
        kind: "module",
        path: at.path,
        export: "default",
        ...(record === undefined && list === undefined
          ? {}
          : {
              info: {
                ...(record === undefined ? {} : { record }),
                ...(list === undefined ? {} : { list }),
              },
            }),
      };
    } else if (at.kind === "route") {
      const route = nfRouteOfComponentV1(revision, { path: held.root.path, name: held.root.name });
      const routePath = at.routePath ?? route?.routePath;
      if (routePath === undefined)
        return unplaceable("accepted history routes it at no single path");
      if (route?.link === "inexpressible")
        return unplaceable(
          "its menu item in accepted history is not a plain label and href",
          [],
          "skip it and fill the page again, or detach it",
        );
      const link = at.link ?? route?.link;
      // History's `info.record` and `info.list` come back with the row.
      at = {
        ...at,
        routePath,
        derived: at.routePath === undefined,
        ...(link === undefined ? {} : { link }),
        ...(route?.record === undefined ? {} : { record: route.record }),
        ...(route?.list === undefined ? {} : { list: route.list }),
      };
    }
    const fill = {
      kind: "filled",
      covered: false,
      uncovered: [],
      combination: "skipped",
      name: held.root.name,
      declaration: held.root.declaration,
      nodeMap: [],
      stateSites: [],
      props,
      fills: {},
      privateNames: {},
      prints: { places: {}, decides: [] },
      imports: [...imports.values()],
      declarations: held.members.slice(1).map((member) => ({
        slot: "",
        key: member.key,
        use: member.use,
        name: member.name,
        declaration: member.declaration,
      })),
      operand: { kind: "nf", nodes: held.members.map((member) => member.declaration) },
    } as unknown as FilledTemplate;
    const placed = at;
    const instanceModule = instanceModuleOn(fill, placed, files, componentDirectory);
    return {
      record,
      sealed: true,
      relate: createdRelation(record.id),
      build: memoBuild((next) =>
        placeFilledTemplate(withFilledTemplateInstanceV1(fill, next!), placed, {
          aliasPrefix: `AssemblyPart${index}`,
          ...(instanceModule === undefined ? {} : { instanceModule }),
        }),
      ),
    };
  };
  /**
   * A part's root record rewritten as `record`: a dropped collection part's record without its
   * backlink. As `detach` writes a record, only the record is rewritten and
   * resealed, or with `sealed` keeps its old seal: nothing is filled, so the part's pins need not
   * be in the library. Each member is rewritten as itself; its nodes and state sites pair with
   * themselves.
   */
  const recordRewrite = (tree: Tree, rewritten: InstanceRecordV1, sealed?: true): Step => {
    const address = (member: Member) => ({ key: member.key, use: member.use });
    const paths = (node: NormNode, path: readonly number[] = []): (readonly number[])[] => {
      const all = [path];
      mapChildren(node, (child, at) => {
        all.push(...paths(child, [...path, at]));
        return child;
      });
      return all;
    };
    return {
      record: rewritten,
      ...(sealed === undefined ? {} : { sealed }),
      build: memoBuild((record) => [
        {
          kind: "instance.update",
          id: tree.record.id,
          previous: tree.members.map((member) => ({
            member: address(member),
            target: handle(member),
          })),
          next: tree.members.map((member) => ({
            member: address(member),
            source: {
              kind: "nf" as const,
              nodes: [
                member !== tree.root
                  ? member.declaration
                  : withInstanceMetadataV1(
                      member.declaration,
                      makeNode("Instance", instanceRecordAtomsV1(record!), []),
                    ),
              ],
            },
          })),
          nodePairs: tree.members.flatMap((member) =>
            paths(withInstanceMetadataV1(member.declaration)).map((filledPath) => ({
              previous: { member: address(member), filledPath },
              next: { member: address(member), filledPath },
            })),
          ),
        },
      ]),
      relate: (final) => {
        const after = trees(final).find((row) => row.record.id === tree.record.id)!;
        const pairs = tree.members.flatMap((member) => {
          const next = stateSitesOf(
            final,
            after.members.filter((row) => row.key === member.key && row.use === member.use),
          );
          return stateSitesOf(context, [member]).map((previous, at) => ({
            previous,
            next: next[at]!,
          }));
        });
        return { pairs, previous: [], next: [] };
      },
    };
  };
  /** The assembly record written as `record`. Its seal covers its own fields only, so it is final here. */
  const recordStep = (held: Held, record: AssemblyRecordV1): Step => ({
    build: () => [
      { kind: "module.assembly.set", module: { kind: "module", path: held.path }, record },
    ],
  });
  /** The template instances of assembly `id`'s parts, as a refusal that sends a request to one of them lists them. */
  const partInstances = (id: string): string => {
    const rows = [...partTreesOf(id)].map(([part, tree]) => `${part} ${tree.record.id}`);
    return rows.length === 0 ? "" : ` (${rows.join(", ")})`;
  };
  /**
   * An assembly update's request shape: no fills; `skip` and `replace` take nothing else, `recreate`
   * only placements and resolutions. `partFills` goes with no repair: a repair moves versions or
   * restores a part, and a part's new fills are read against the pinned expansion.
   */
  const assemblyShape = (request: AssemblyQuery): Refused | undefined => {
    const extra = Object.keys(request).find(
      (key) =>
        key !== "kind" &&
        key !== "id" &&
        key !== "params" &&
        key !== "placements" &&
        key !== "resolutions" &&
        key !== "repair" &&
        key !== "partFills" &&
        key !== "replan" &&
        key !== "enumChanges" &&
        key !== "restores",
    );
    if (extra !== undefined)
      return updateShape(
        `An assembly.update takes changes.params, changes.placements, changes.resolutions and an upgrade, recreate, skip or replace repair, not changes.${extra}; ` +
          `changes.fills and changes.override belong to the instance.update of one part${partInstances(request.id)}`,
        extra,
      );
    const repair = request.repair as { readonly kind?: string } | undefined;
    const kind = repair?.kind;
    if (
      (kind !== undefined &&
        kind !== "upgrade" &&
        kind !== "skip" &&
        kind !== "recreate" &&
        kind !== "replace") ||
      (kind === "replace" && "discardEdits" in repair!)
    ) {
      return updateShape(
        'An assembly.update\'s changes.repair is upgrade, recreate, skip or {kind:"replace"}; ' +
          `rebind and discardEdits belong to the instance.update repair of one part${partInstances(request.id)}`,
        "repair",
      );
    }
    if (kind !== undefined && request.partFills !== undefined)
      return updateShape(`The ${kind} repair takes no partFills`, "partFills");
    if (
      (kind === "skip" || kind === "replace") &&
      (request.params !== undefined ||
        request.placements !== undefined ||
        request.resolutions !== undefined)
    ) {
      return updateShape(
        `The ${kind} repair takes no changes.params, changes.placements or changes.resolutions`,
      );
    }
    return kind === "recreate" && request.params !== undefined
      ? updateShape("The recreate repair takes only changes.placements and changes.resolutions")
      : undefined;
  };
  /** KST_BLUEPRINT_PLACEMENT_INVALID `invalid` for a placement of the wrong kind for its part. */
  const placementKindRefusal = (
    blueprint: LibraryBlueprintRecordV1,
    part: string,
    kind: BlueprintPlacementKindV1,
    placement: FilledTemplatePlacement,
  ): Refused | undefined =>
    placementFits(placement.kind, kind)
      ? undefined
      : refuse(
          diagnostic(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Blueprint ${blueprint.name} part ${part} needs ${kind === "route" ? "a route" : kind === "module" ? "a new module" : "a module, declaration or JSX"} placement`,
            "fix-assembly-placement",
            { blueprint: blueprint.name, part, reason: "invalid" },
          ),
        );
  const notMissing = (part: string, repair: "skip" | "recreate") =>
    updateShape(
      `Assembly part ${part} is not missing; ${repair} applies to a missing${repair === "recreate" ? " or skipped" : ""} part`,
      "repair.part",
    );

  /** A missing part becomes `skipped`, so later assembly updates leave it out. */
  function skip(held: Held, part: string): CatalogInstanceResultV1 {
    const row = held.record.parts[part];
    if (row?.state !== "present" || partTreesOf(held.record.id).has(part))
      return notMissing(part, "skip");
    return finish([recordStep(held, withPart(held.record, part, { ...row, state: "skipped" }))]);
  }

  /**
   * A missing or skipped part comes back with its instance id from the
   * newest accepted revision that holds it. Only the assembly record is needed: every owned part
   * may be missing. A part that was clean there is placed again through the adapter at its stored
   * placement, with its names and overrides, from the assembly's current expansion: it is never
   * stale, and template pins the library no longer has come back upgraded. A part that had diverged
   * comes back as it was, record and seal included, and still reads diverged. No holding revision,
   * an unreadable revision on the way, a taken instance id or name, or code that no longer places
   * refuses KST_ASSEMBLY_PART_NOT_RECREATABLE. The request is checked before history is read.
   */
  async function recreate(
    held: Held,
    request: AssemblyQuery,
    part: string,
  ): Promise<CatalogInstanceResultV1> {
    const { record } = held;
    const unplaceable = (
      reason: string,
      loaded: readonly CatalogInstanceDiagnosticV1[] = [],
      repair = "detach it instead",
    ): Refused => ({
      kind: "refused",
      diagnostics: [
        diagnostic(
          "KST_ASSEMBLY_PART_NOT_RECREATABLE",
          `Assembly part ${part} cannot be recreated: ${reason}; ${repair}`,
          "detach-assembly",
          { id: record.id, part },
        ),
        ...loaded,
      ],
    });
    const row = record.parts[part];
    if (
      row === undefined ||
      (row.state !== "skipped" && (row.state !== "present" || partTreesOf(record.id).has(part)))
    )
      return notMissing(part, "recreate");
    const instance = row.instance;
    if (instance === undefined) return unplaceable("the assembly record names no instance for it");
    const blueprint = pinnedBlueprint(held);
    if ("diagnostics" in blueprint) return blueprint;
    const kind = blueprintPartPlacementKindV1(blueprint, part, tableOf);
    for (const [other, placement] of Object.entries(request.placements ?? {})) {
      if (other !== part)
        return updateShape(
          `changes.placements.${other} applies only to the part recreate restores`,
          `placements.${other}`,
        );
      const invalid = placementKindRefusal(blueprint, part, kind, placement);
      if (invalid !== undefined) return invalid;
    }
    // A part comes back at the assembly's current parameters.
    const expansion = expandBlueprintV1(blueprint, record.params, tableOf, context);
    if (!expansion.ok) return refuse(expansion.diagnostic);
    const raw = expansion.parts.find((other) => other.part === part);
    if (raw === undefined)
      return updateShape(
        `Assembly part ${part} is off at the assembly's parameters; turn it on with changes.params`,
        "repair.part",
      );
    if (input.history === undefined)
      throw new TypeError("Recreating an assembly part needs accepted history");
    // The part root's own record: its id and its backlink.
    const backlinked = (found: CatalogRecordV1) =>
      found.id === instance &&
      "item" in found &&
      found.assembly?.id === record.id &&
      found.assembly.part === part;
    const holds = (tree: Tree) => backlinked(tree.record);
    const searched = await input.history.find({
      id: instance,
      record: backlinked,
      holds: (files) => trees(files).some(holds),
    });
    if (searched.kind === "none") return unplaceable("no accepted revision holds it");
    if (searched.kind === "unreadable")
      return unplaceable(
        `accepted revision ${searched.revision} cannot be read`,
        searched.diagnostics,
      );
    const revision = searched.files;
    const kept = trees(revision).find(holds)!;
    if (found.some((tree) => tree.record.id === kept.record.id))
      return unplaceable(`its instance id ${kept.record.id} is in use`);
    const diverged =
      catalogInstanceSealV1(kept.record, kept.members, revision) !== kept.record.seal;
    // The record afterwards: the part present again, at a supplied placement or its stored one.
    const next = withPart(
      record,
      part,
      catalogAssemblyPartRowV1({
        instance,
        placement: request.placements?.[part],
        stored: row.placement,
      }),
    );
    const placement = placementOf(
      { id: record.id, blueprint, parts: next.parts, placements: request.placements },
      context,
      part,
      kind,
      next.parts[part]!.placement,
    );
    if (placement?.kind === "refused") return placement;
    const index = Object.keys(next.parts).indexOf(part);
    let step: Step | Refused;
    if (diverged) {
      const unused = unusedResolution(request.resolutions ?? {}, new Set());
      if (unused !== undefined) return unused;
      if (placement === undefined) return unplaceable("it has no stored placement");
      step = restoration(kept, revision, context, kept.record, placement, index, unplaceable);
    } else {
      const resolved = new Set<string>();
      const conflicts: CatalogInstanceDiagnosticV1[] = [];
      const overrides = overridesAgainst(
        part,
        kept.record.overrides,
        raw,
        request.resolutions ?? {},
        resolved,
        conflicts,
      );
      if (conflicts.length > 0) return { kind: "refused", diagnostics: conflicts };
      const unused = unusedResolution(request.resolutions ?? {}, resolved);
      if (unused !== undefined) return unused;
      step = creation(
        context,
        {
          template: raw.template,
          placement,
          instanceKey: kept.record.id.slice(2),
          fills: withOverridesV1(
            blueprintRequestFillsV1(raw.fills),
            overrides,
          ) as unknown as SourceTargetTemplateFillsV1,
          assembly: { id: record.id, part },
          ...(raw.unlisted === true ? { unlisted: true as const } : {}),
          name: kept.root.name,
          memberNames: kept.members.slice(1).map(({ key, use, name }) => ({ key, use, name })),
          ...(kept.record.privateNames === undefined
            ? {}
            : { privateNames: kept.record.privateNames }),
        },
        index,
        overrides,
      );
    }
    if ("kind" in step) {
      const collision = step.diagnostics.find(
        (other) => other.code === "KST_EDIT_OPERATION_REFUSED",
      );
      return collision === undefined ? step : unplaceable(collision.message);
    }
    const steps = [step, recordStep(held, next)];
    const outcome = applyOnContext(steps.flatMap((other) => other.build(other.record)));
    if (outcome.kind !== "applied") return unplaceable(outcome.diagnostic.message);
    return finish(steps);
  }

  /**
   * The `replace` repair of an assembly record no module holds (KST_ASSEMBLY_RECORD_MISSING): its marker comes back
   * naming the record the newest accepted revision holds, at the path history holds it, in a
   * module created again when it is gone. Nothing is expanded or resealed, and no part is touched:
   * a parameter change is a later assembly update, and a part the record lists `present` that the
   * source no longer has reads `missing`. The record must still be the source's: a template
   * instance that names the assembly is the instance the record lists `present` for that part
   * (the save would refuse it otherwise, KST_ASSEMBLY_MEMBERSHIP_CONFLICT, with no repair but the detach), and an instance
   * the record lists `present` either names the assembly or is gone (one that lives on without its
   * backlink was released, and the record would claim it: the part would read `missing` with its
   * instance id in use). Without such a revision, or when it cannot be read or its module now
   * holds another record, only detaching remains.
   */
  async function restore(id: string, held: Held | undefined): Promise<CatalogInstanceResultV1> {
    if (held !== undefined)
      return updateShape(
        `Assembly record ${id} is in ${held.path}; replace restores a missing record`,
        "repair",
      );
    if (input.history === undefined)
      throw new TypeError("Restoring an assembly record needs accepted history");
    const unrestorable = (
      reason: string,
      loaded: readonly CatalogInstanceDiagnosticV1[] = [],
    ): Refused => missingRecord(id, reason, loaded);
    const heldIn = (files: readonly NormFile[]): Held | undefined => {
      for (const file of files) {
        const record = assemblyRecordOfModuleV1(file.nf);
        if (record?.id === id) return { record, path: file.path };
      }
      return undefined;
    };
    const searched = await input.history.find({
      id,
      record: (found) => "parts" in found,
      holds: (files) => heldIn(files) !== undefined,
    });
    if (searched.kind === "none") return unrestorable("no accepted revision holds it");
    if (searched.kind === "unreadable")
      return unrestorable(
        `accepted revision ${searched.revision} cannot be read`,
        searched.diagnostics,
      );
    const kept = heldIn(searched.files)!;
    const named = partTreesOf(id);
    const foreign = [...named].filter(([part, tree]) => {
      const row = kept.record.parts[part];
      return row?.state !== "present" || row.instance !== tree.record.id;
    });
    if (foreign.length > 0)
      return unrestorable(
        `the last accepted record does not list ${foreign.map(([part, tree]) => `${tree.record.id} as part ${part}`).join(" or ")}`,
      );
    const left = Object.entries(kept.record.parts).flatMap(([part, row]) =>
      row.state === "present" &&
      !named.has(part) &&
      found.some((tree) => tree.record.id === row.instance)
        ? [row.instance!]
        : [],
    );
    if (left.length > 0)
      return unrestorable(
        `${left.join(", ")} ${left.length === 1 ? "is" : "are"} no longer ${left.length === 1 ? "a part" : "parts"} of it: ` +
          (named.size === 0
            ? "the assembly was detached"
            : `${left.length === 1 ? "it was" : "they were"} released from the assembly`),
      );
    const path = kept.path;
    const occupant = [...assemblies.values()].find((other) => other.path === path);
    if (occupant !== undefined)
      return unrestorable(`${path}, which held it, now holds assembly ${occupant.record.id}`);
    const module = { kind: "module" as const, path };
    return finish([
      {
        build: () => [
          ...(context.some((file) => file.path === path)
            ? []
            : [{ kind: "module.create" as const, path }]),
          { kind: "module.assembly.set" as const, module, record: kept.record },
        ],
      },
    ]);
  }

  /**
   * An assembly update, or with `upgrade` an assembly upgrade.
   * It re-expands the blueprint with the new parameters, at the pinned version for an update
   * and at the library's current one for an upgrade, and applies each part's overrides under the
   * conflict rule. Then it plans every part in assembly order on the candidate the steps before
   * produced: a kept part with replace semantics (an update leaves unchanged parts alone unless
   * `replan` names them, and leaves such a part alone too where the new plan cannot keep its hand
   * edits, reporting it in `replanned` with every other `replan` part; an upgrade
   * moves every kept part to the current template versions, so none of its state pairs), a part
   * toggled off removed, a part toggled on created at its stored placement. An upgrade also creates
   * the part keys the new version adds, removes those it drops (a collection part is detached
   * instead), and removes and creates again, with its instance id and its overrides under the
   * conflict rule, a part whose root template the new version changes. Skipped and detached parts
   * are left out; off parts stay off. The record is written last, in the same candidate.
   *
   * `partFills` gives present, kept parts new fills in the same
   * step: the part is first filled as the parameters alone leave it, and the given fills are then
   * recorded as its overrides against the new expansion, as its own fills update after this one
   * would record them. An override the given fills replace is not a conflict. The shared-slot
   * rule of a part's update holds (KST_ASSEMBLY_SHARED_PARAM_SLOT) unless the part's `override` is set. Fills given at
   * addresses (`at`) are written into the part as the
   * parameters alone leave it, so its other slots keep their derived values and record nothing; an
   * address whose node the part then lacks refuses, and no `override` goes with them.
   */
  function updateAssembly(
    held: Held,
    request: AssemblyQuery,
    upgrade: boolean,
  ): CatalogInstanceResultV1 {
    const planned = assemblySteps(held, request, upgrade, [], context);
    if ("kind" in planned) return planned;
    // Alone, the update has no result that reports a part it left: such a part refuses.
    const left = planned.replanned?.find((row) => row.outcome === "blocked");
    return left?.outcome === "blocked"
      ? { kind: "refused", diagnostics: [left.conflict] }
      : finish(planned.steps, planned.dropped);
  }
  /**
   * Under file pages, the menu items of an assembly update's page parts: each clean navigation
   * instance outside assembly `id` whose fills link a page file a part turned off left (`off`,
   * by link key) drops it, and the page files the parts turned on create (`placed`) are linked as a
   * create's are (`pageLinkSteps`), one update per instance doing both. Each step joins the update
   * through `push`, planned on `candidate()`, the candidate so far.
   */
  function filePartLinks(
    id: string,
    off: ReadonlySet<string>,
    placed: readonly { readonly placement: FilledTemplatePlacement }[],
    candidate: () => readonly NormFile[],
    push: (step: Step | Refused) => Refused | undefined,
  ): Refused | undefined {
    if (input.routing?.pages !== "files") return undefined;
    const files = candidate();
    const pages = filePagesOf(
      placed.flatMap((row, index) =>
        row.placement.kind === "module" ? [{ index, path: row.placement.path }] : [],
      ),
      files,
    );
    const rows = nfFileRoutePageRowsV1(files, input.routing);
    // A page turned off and on again keeps its item.
    const gone = new Set(off);
    for (const page of pages) {
      const row = rows.find((row) => "file" in page.operation && row.file === page.operation.file);
      if (row !== undefined) gone.delete(linkKey(row.fullPath));
    }
    const dropped = new Map<string, ReadonlySet<string>>();
    for (const nav of gone.size === 0 ? [] : found)
      if (
        nav.record.assembly?.id !== id &&
        status(nav).integrity === "clean" &&
        withoutLinks(nav.record.fills, gone) !== undefined
      )
        dropped.set(nav.record.id, gone);
    const links =
      pages.length === 0
        ? { navigation: [], code: [] }
        : pageLinkSteps(
            pages.map((page) => page.operation),
            files,
            dropped,
          );
    if ("kind" in links) return links;
    for (const { step } of links.navigation) {
      const refused = push(step);
      if (refused !== undefined) return refused;
    }
    // An instance no link updates drops its items on its own.
    for (const [navId, keys] of dropped) {
      if (links.navigation.some((row) => row.instance === navId)) continue;
      const nav = found.find((row) => row.record.id === navId)!;
      const refused = push(
        updateStep(
          nav,
          {
            kind: "update",
            id: navId,
            fills: withoutLinks(nav.record.fills, keys) as unknown as SourceTargetTemplateFillsV1,
          },
          candidate(),
        ) as Step | Refused,
      );
      if (refused !== undefined) return refused;
    }
    const { code } = links;
    return code.length === 0 ? undefined : push({ build: () => code });
  }
  /** `updateAssembly` as steps after `prior`, whose candidate is `from`. */
  function assemblySteps(
    held: Held,
    request: AssemblyQuery,
    upgrade: boolean,
    prior: readonly Step[],
    from: readonly NormFile[],
  ):
    | {
        readonly steps: readonly Step[];
        readonly dropped: Readonly<Record<string, readonly string[]>>;
        /** Where each part the plan creates goes. */
        readonly placed: readonly {
          readonly part: string;
          readonly placement: FilledTemplatePlacement;
        }[];
        readonly replanned?: readonly CatalogReplannedPartV1[];
      }
    | Refused {
    const { record } = held;
    const blueprint = pinnedBlueprint(held, upgrade);
    if ("diagnostics" in blueprint) return blueprint;
    // An upgrade drops recorded parameters the new version no longer declares; new ones take their defaults.
    const params = upgrade
      ? Object.fromEntries(
          Object.entries(record.params).filter(([name]) => Object.hasOwn(blueprint.params, name)),
        )
      : record.params;
    // A recorded entry naming a field the collection no longer declares names nothing: it is left out.
    const declared = blueprintDeclaredParamsV1(
      blueprint,
      params,
      request.params ?? {},
      tableOf,
      from,
    );
    const expansion = expandBlueprintV1(
      blueprint,
      { ...declared.params, ...request.params },
      tableOf,
      context,
    );
    if (!expansion.ok) return refuse(expansion.diagnostic);
    // A removed field the update gives again without a field add naming it has two readings.
    const unasked = new Map(
      [...declared.restored].flatMap(([collection, fields]) => {
        const left = [...fields].filter(
          (field) =>
            request.restores?.some(
              (row) => row.collection === collection && row.field === field,
            ) !== true,
        );
        return left.length === 0 ? [] : [[collection, new Set(left)] as const];
      }),
    );
    const removed = blueprintRemovedFieldRefusalV1(
      blueprint,
      record.id,
      params,
      request.params ?? {},
      unasked,
      tableOf,
      from,
      Object.keys(request).some((key) => !["kind", "id", "params", "restores"].includes(key)),
    );
    if (removed !== undefined) return refuse(removed);
    const stale = declared.stale.map((row): CatalogStaleFieldsV1 => ({
      id: record.id,
      collection: row.collection,
      address: `params.${row.param}`,
      fields: row.fields,
      entries: row.entries,
    }));
    const reordered = blueprintFieldOrderRefusalV1(blueprint, params, request.params ?? {});
    if (reordered !== undefined) return refuse(reordered);
    // Field parameter kinds of the values this request gives; recorded ones are not checked again.
    const kindRefused = blueprintFieldKindRefusalV1(
      blueprint,
      expansion.params,
      tableOf,
      context,
      new Set(Object.keys(request.params ?? {})),
    );
    if (kindRefused !== undefined) return refuse(kindRefused);
    const recorded = upgrade
      ? undefined
      : expandBlueprintV1(blueprint, record.params, tableOf, context);
    if (recorded?.ok === false) return refuse(recorded.diagnostic);
    const records = record.parts;
    const partTrees = partTreesOf(record.id);
    /**
     * A part key the blueprint (an upgrade's new version) does not have: its row leaves the record
     * when present, off or skipped; a detached or borrowed row stays as the assembly's history.
     */
    const gone = (part: string) => !Object.hasOwn(blueprint.parts, part);
    for (const [part, row] of Object.entries(records)) {
      if (row.state !== "present" || partTrees.has(part) || gone(part)) continue;
      // `recreate` restores at the pinned blueprint version, which an upgrade to another version leaves behind; `skip` reads no version.
      if (blueprint.version !== record.blueprint.version)
        return refuse(
          diagnostic(
            "KST_ASSEMBLY_PART_MISSING",
            `Assembly part ${part} is missing and recreate needs the assembly's pinned blueprint version; skip it, upgrade, then recreate it, or detach the assembly`,
            "skip-assembly-part",
            { id: record.id, part },
          ),
        );
      return refuse(
        diagnostic(
          "KST_ASSEMBLY_PART_MISSING",
          `Assembly part ${part} is missing; recreate or skip it, or detach the assembly`,
          "recreate-assembly-part",
          { id: record.id, part },
        ),
      );
    }
    // A collection part keeps its collection, and a
    // borrowed collection is not the assembly's to change. A created part's fields change through
    // its own update below, which admits only field additions (KST_COLLECTION_UPDATE_NOT_ADDITIVE). A borrowed part's title
    // is ignored, as by the borrow fit check (KST_BLUEPRINT_COLLECTION_MISMATCH).
    const before = upgrade ? expandBlueprintV1(blueprint, params, tableOf, context) : recorded!;
    if (!before.ok) return refuse(before.diagnostic);
    for (const raw of expansion.parts) {
      const state = records[raw.part]?.state;
      const old = before.parts.find((row) => row.part === raw.part);
      const table = tableOf(raw.template);
      if (
        (state !== "present" && state !== "borrowed") ||
        old === undefined ||
        table?.collection === undefined
      )
        continue;
      const renamed =
        blueprintCollectionOfV1(table, old.fills)?.name !==
        blueprintCollectionOfV1(table, raw.fills)?.name;
      const title = templateCollectionTitleSlotV1(table);
      const untitled = (fills: BlueprintRawFillsV1) =>
        Object.fromEntries(
          Object.entries(fills).filter(([slot]) => slot !== title),
        ) as unknown as JsonValue;
      if (!renamed && (state === "present" || sameJson(untitled(old.fills), untitled(raw.fills))))
        continue;
      return refuse(
        diagnostic(
          "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
          renamed
            ? `Assembly part ${raw.part} cannot move to another collection; create another assembly from the blueprint for another one`
            : `Assembly part ${raw.part} borrows an existing collection, which an assembly update does not change; change that collection by hand`,
          "fix-instance-collection",
          {
            id: record.id,
            part: raw.part,
            reason: renamed ? "collection-parameter" : "borrowed-fields",
          },
        ),
      );
    }
    // On upgrade, a borrowed part must still be a collection part whose
    // declared fields, as the new version expands them, fit the collection the source declares.
    if (upgrade)
      for (const [part, row] of Object.entries(records)) {
        if (row.state !== "borrowed" || gone(part)) continue;
        const raw = expansion.parts.find((other) => other.part === part);
        const table = raw === undefined ? undefined : tableOf(raw.template);
        const collection =
          table === undefined ? undefined : blueprintCollectionOfV1(table, raw!.fills);
        if (collection?.fields === undefined)
          return refuse(
            blueprintBorrowDiagnosticV1(
              blueprint.name,
              part,
              collection?.name ?? "",
              `the new blueprint version's ${part} part is no longer a collection part with declared fields. ` +
                "Choose another collection name, or change the existing collection by hand",
            ),
          );
        const existing = blueprintBorrowedCollectionV1(context, collection.name);
        const refused =
          existing === undefined
            ? blueprintBorrowDiagnosticV1(
                blueprint.name,
                part,
                collection.name,
                `no module declares it. To upgrade, first declare the collection ${collection.name} again by hand with the fields the new version's part declares, then send the request again.`,
              )
            : blueprintBorrowRefusalV1(
                blueprint.name,
                part,
                collection.name,
                existing,
                collection.fields,
                { upgrade: true },
              );
        if (refused !== undefined) return refuse(refused);
      }
    const kept = new Map(expansion.parts.map((raw) => [raw.part, raw]));
    const kinds = new Map(
      [...expansion.parts, ...expansion.off].map((raw) => [raw.part, raw.placement]),
    );
    const turnedOn = new Set(
      Object.keys(records).filter((part) => records[part]!.state === "off" && kept.has(part)),
    );
    /** Part keys an upgrade adds, in blueprint order. */
    const added = Object.keys(blueprint.parts).filter((part) => !Object.hasOwn(records, part));
    /** Present parts whose root template an upgrade changes. */
    const replaced = new Set(
      !upgrade
        ? []
        : [...kept.values()]
            .filter(
              (raw) =>
                records[raw.part]?.state === "present" &&
                partTrees.get(raw.part)!.record.item !== `library:${raw.template}`,
            )
            .map((raw) => raw.part),
    );
    /** Present page parts a plain update moves to the route its placement gives. */
    const moved = new Set<string>();
    for (const [part, placement] of Object.entries(request.placements ?? {})) {
      const kind = kinds.get(part);
      if (kind === undefined)
        return refuse(
          diagnostic(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Blueprint ${blueprint.name} has no part ${part}; its parts are ${Object.keys(blueprint.parts).join(", ")}`,
            "fix-assembly-placement",
            { blueprint: blueprint.name, part, reason: "invalid" },
          ),
        );
      // A present page part kept by a plain update moves to the route its placement gives.
      const present =
        !upgrade && records[part]?.state === "present" && partTrees.has(part) && kept.has(part);
      if (present && kind === "route" && placement.kind === "route") moved.add(part);
      // A part the upgrade adds but its parameters leave off is not created: its placement
      // would be stored for nothing.
      else if (added.includes(part) && !kept.has(part))
        return refuse(blueprintPartOffRefusalV1(blueprint, part, undefined, "changes."));
      else if (!turnedOn.has(part) && !added.includes(part) && !replaced.has(part)) {
        return updateShape(
          present && kind === "route"
            ? `changes.placements.${part} moves page part ${part} to another route and takes a route placement`
            : `changes.placements.${part} applies only to a part this update turns on, adds or replaces${upgrade ? "" : ", or a page part it moves to another route"}`,
          `placements.${part}`,
        );
      }
      const invalid = placementKindRefusal(blueprint, part, kind, placement);
      if (invalid !== undefined) return invalid;
    }
    // `/` and every other URL hold one page: two route placements of the update at one URL
    // would have the second planned against the first's text.
    // A placement may name the URL by its page file (`path`) instead of `routePath`.
    const urls = new Map<string, string>();
    const routing = input.routing;
    for (const [part, placement] of Object.entries(request.placements ?? {})) {
      if (placement.kind !== "route") continue;
      const key = placement.routePath === undefined ? "path" : "routePath";
      const routePath =
        placement.routePath ??
        (placement.path === undefined || routing?.pages !== "files"
          ? undefined
          : filePageRoutePathV1(routing, placement.path, placement.parent));
      if (routePath === undefined) continue;
      const url = routeFullPathV1(placement.parent?.fullPath ?? "", routePath);
      const first = urls.get(routeMatchPathV1(url));
      if (first === undefined) {
        urls.set(routeMatchPathV1(url), part);
        continue;
      }
      return updateShape(
        `changes.placements.${first} and changes.placements.${part} both put a page at ${url}, which holds one page. Give changes.placements.${part} another ${key}, or leave out changes.placements.${first}, and send the update again. Check: the status is "saved" and app_observe on ${url} shows the page you put there.`,
        `placements.${part}.${key}`,
      );
    }
    const partFills = request.partFills ?? {};
    for (const part of moved)
      if (partFills[part] !== undefined)
        return updateShape(
          `partFills.${part} cannot go with a move of part ${part}; move it, then send its fills in another write`,
          `partFills.${part}`,
        );
    for (const part of Object.keys(partFills)) {
      if (records[part]?.state === "present" && partTrees.has(part) && kept.has(part)) continue;
      return updateShape(
        `partFills.${part} applies only to a present part this update keeps; assembly ${record.id} has ` +
          `${
            Object.keys(records)
              .filter(
                (other) =>
                  records[other]!.state === "present" && partTrees.has(other) && kept.has(other),
              )
              .join(", ") || "none"
          }`,
        `partFills.${part}`,
      );
    }
    /** A dropped collection part is detached rather than removed: it keeps its record and overrides. */
    const collection = (tree: Tree) =>
      input.resolveItem(tree.record.item)?.table.collection !== undefined;
    // An override whose address the new expansion changed or dropped conflicts until resolved.
    const resolutions = request.resolutions ?? {};
    const resolved = new Set<string>();
    const conflicts: CatalogInstanceDiagnosticV1[] = [];
    const overridesOf = new Map<string, Recorded | undefined>();
    const dropped: Record<string, readonly string[]> = {};
    for (const [part, row] of Object.entries(records)) {
      const tree = partTrees.get(part);
      if (row.state !== "present" || tree === undefined) continue;
      const raw = kept.get(part);
      if (raw === undefined) {
        const overrides = Object.keys(tree.record.overrides ?? {});
        if (overrides.length > 0 && !(gone(part) && collection(tree))) dropped[part] = overrides;
        continue;
      }
      // An override the part's new fills give is replaced by them: there is nothing to keep or take.
      const given =
        partFills[part] === undefined
          ? undefined
          : nestedAddressesV1(givenAddressesV1(partFills[part]));
      const superseded =
        given === undefined
          ? {}
          : Object.fromEntries(
              Object.keys(tree.record.overrides ?? {})
                .filter((address) => given.has(address))
                .map((address) => [`${part}:${address}`, "take" as const]),
            );
      overridesOf.set(
        part,
        overridesAgainst(
          part,
          tree.record.overrides,
          raw,
          { ...superseded, ...resolutions },
          resolved,
          conflicts,
        ),
      );
    }
    if (conflicts.length > 0) return { kind: "refused", diagnostics: conflicts };
    const unused = unusedResolution(resolutions, resolved);
    if (unused !== undefined) return unused;
    /** Whether the update changes present part `part` besides a move: then it cannot move in it. */
    const changesPart = (part: string): boolean => {
      const raw = kept.get(part);
      const tree = partTrees.get(part);
      const before = recorded?.parts.find((row) => row.part === part);
      return (
        raw === undefined ||
        tree === undefined ||
        before === undefined ||
        partFills[part] !== undefined ||
        !sameJson(overridesOf.get(part), tree.record.overrides) ||
        !sameJson(
          withOverridesV1(blueprintRequestFillsV1(raw.fills), tree.record.overrides),
          withOverridesV1(blueprintRequestFillsV1(before.fills), tree.record.overrides),
        )
      );
    };
    /**
     * The update's changes as sent, which a refusal printing it again keeps; a query its caller did
     * not record, as the request gives them, its placements without the `export` the reader adds.
     */
    const sent = sentAssemblyChanges.get(request) ?? {
      ...(request.params === undefined ? {} : { params: request.params }),
      ...(request.resolutions === undefined ? {} : { resolutions: request.resolutions }),
      ...(request.partFills === undefined ? {} : { partFills: request.partFills }),
      placements: Object.fromEntries(
        Object.entries(request.placements ?? {}).map(([key, value]) => {
          const { export: _export, ...given } = value as Readonly<Record<string, unknown>>;
          return [key, given] as const;
        }),
      ),
    };
    // A page part the update turns on at a URL that a page part of this assembly keeps after the
    // update refuses naming that part; a part the update removes or moves leaves its URL free.
    if (routing?.pages === "files" && input.assemblyPart !== undefined)
      for (const [part, placement] of Object.entries(request.placements ?? {})) {
        if (moved.has(part) || placement.kind !== "route") continue;
        const routePath =
          placement.routePath ??
          (placement.path === undefined
            ? undefined
            : filePageRoutePathV1(routing, placement.path, placement.parent));
        if (routePath === undefined) continue;
        const url = routeMatchPathV1(routeFullPathV1(placement.parent?.fullPath ?? "", routePath));
        const owner = Object.keys(records).find((other) => {
          const tree = partTrees.get(other);
          if (
            other === part ||
            records[other]!.state !== "present" ||
            tree === undefined ||
            !kept.has(other) ||
            moved.has(other) ||
            replaced.has(other)
          )
            return false;
          const page = filePageOfRootV1(from, routing, tree.root);
          return page?.role === "page" && routeMatchPathV1(page.fullPath) === url;
        });
        if (owner === undefined) continue;
        const target = filePageTargetV1({
          routing,
          files: from,
          claimed: new Set(from.map((file) => file.path)),
          requested: new Map(),
          routePath,
          derived: false,
          ...(placement.parent === undefined ? {} : { parent: placement.parent }),
          assemblyPart: (file, component) => {
            const held = input.assemblyPart!(file, component);
            return held?.id === record.id && held.part === owner ? held : undefined;
          },
          update: { before: from, id: record.id, part, changes: sent, leaves: "", changesPart },
        });
        if (target.kind !== "refused") continue;
        return refuse(
          diagnostic("KST_SOURCE_REQUEST_INVALID", target.message, "fix-source-request", {
            component: "application_write",
            reason: "invalid-path",
            field: `operations[0].changes.placements.${part}.${target.field}`,
            ...(target.file === undefined ? {} : { file: target.file }),
            ...(target.move === undefined ? {} : { move: target.move as unknown as JsonValue }),
            ...(target.swap === undefined ? {} : { swap: target.swap as unknown as JsonValue }),
          }),
        );
      }
    // A part turned back on keeps its instance id when no instance took it meanwhile; a replaced part keeps its own.
    const ids = new Set(found.map((tree) => tree.record.id));
    const created = new Map<string, string>(
      [...replaced, ...moved].map((part) => [part, partTrees.get(part)!.record.id]),
    );
    for (const part of [...turnedOn, ...added.filter((part) => kept.has(part))]) {
      let id = records[part]?.instance;
      for (let attempt = 0; id === undefined || ids.has(id); attempt += 1) {
        const digest = hashCanonicalId(
          "b3:",
          new TextEncoder().encode(
            libraryTemplateTableJsonV1(["assembly-part", record.id, part, basis, attempt]),
          ),
        );
        id = `i:k${digest.slice("b3:".length, "b3:".length + 10)}`;
      }
      ids.add(id);
      created.set(part, id);
    }
    /** A replaced part's stored placement when it suits the new root template; otherwise it goes where a new part would. */
    const fitting = (part: string, stored: PartRow["placement"]): PartRow["placement"] =>
      stored !== undefined && placementFits(stored.kind as string, kinds.get(part)!)
        ? stored
        : undefined;
    /** A part's row with `instance`, or off without one, at a supplied placement, else `stored`. */
    const rowOf = (part: string, instance: string | undefined, stored: PartRow["placement"]) =>
      catalogAssemblyPartRowV1({ instance, placement: request.placements?.[part], stored });
    const parts: Record<string, PartRow> = {};
    for (const [part, row] of Object.entries(records)) {
      const tree = partTrees.get(part);
      if (
        gone(part) &&
        (row.state === "present" || row.state === "off" || row.state === "skipped")
      ) {
        if (row.state === "present" && tree !== undefined && collection(tree))
          parts[part] = { ...row, state: "detached" };
      } else if (row.state === "present" && !kept.has(part)) parts[part] = { ...row, state: "off" };
      else if (turnedOn.has(part)) parts[part] = rowOf(part, created.get(part)!, row.placement);
      else if (replaced.has(part) || moved.has(part))
        parts[part] = rowOf(part, row.instance, fitting(part, row.placement));
      else parts[part] = row;
    }
    for (const part of added)
      parts[part] = rowOf(part, kept.has(part) ? created.get(part)! : undefined, undefined);
    const placing: AssemblyPlacement = {
      id: record.id,
      blueprint,
      parts,
      placements: request.placements,
    };

    const steps: Step[] = [];
    /** The candidate after the steps so far. */
    let files: readonly NormFile[] = from;
    /** Under file pages, the link keys of the page files the parts turned off leave. */
    const offPages = new Set<string>();
    /** Each step after the steps so far, on the candidate it produces. */
    /**
     * `refused`, with a part's slot refusal listing only the fields of the kinds of the field
     * parameter that fills the slot (`blueprintFieldCandidatesDiagnosticV1`), read in `files`.
     */
    const candidatesNamed = (refused: Refused): Refused => ({
      ...refused,
      diagnostics: refused.diagnostics.map((row) => {
        const id = row.repair.params?.id;
        const part = Object.keys(parts).find((key) => parts[key]!.instance === id);
        const raw = expansion.parts.find((one) => one.part === part);
        return raw === undefined
          ? row
          : blueprintFieldCandidatesDiagnosticV1(
              blueprint,
              expansion.params,
              raw.fed,
              row,
              (name) => blueprintDeclaredFieldKindsV1(files, name),
            );
      }),
    });
    /**
     * `planned`, part `part`'s plan, refusing as the field-name parameter that feeds a form slot it
     * refused when that parameter leaves out a field the declaration requires
     * (`blueprintRequiredUnaskedRefusalV1`), with the write that adds it.
     */
    const unaskedNamed = (
      part: string,
      planned: Step | "unchanged" | Refused,
    ): Step | "unchanged" | Refused => {
      const raw = expansion.parts.find((one) => one.part === part);
      if (planned === "unchanged" || !("kind" in planned) || raw === undefined) return planned;
      const named = planned.diagnostics
        .map((row) =>
          blueprintRequiredUnaskedRefusalV1(
            blueprint,
            record.id,
            expansion.params,
            request.params ?? {},
            raw,
            row,
            tableOf,
            files,
          ),
        )
        .find((row) => row !== undefined);
      return named === undefined ? planned : refuse(named);
    };
    const push = (step: Step | "unchanged" | Refused): Refused | undefined => {
      if (step === "unchanged") return undefined;
      if ("kind" in step) return candidatesNamed(step);
      steps.push(step);
      const outcome = applyOnContext([...prior, ...steps].flatMap((row) => row.build(row.record)));
      if (outcome.kind !== "applied") return nfRefusal(outcome);
      files = outcome.files;
      return undefined;
    };
    /**
     * A part turned off or dropped: its route or its one JSX call site, then its members, then its
     * module when the part created it (a page, a stored new-module placement, or the instance module
     * of a `jsx` placement) and only imports remain. A module that holds an assembly record stays: the record is not the part's. Its state
     * sites and mount reset. A diverged part refuses unless it is `restored` elsewhere as it is.
     */
    const removal = (
      tree: Tree,
      stored: PartRow["placement"],
      restored?: "restored",
    ): Step | Refused => {
      if (restored === undefined && status(tree).integrity !== "clean")
        return divergedRefusal(
          tree.record.id,
          `Assembly part ${tree.root.name} has diverged; turning it off would discard its edits`,
          editedMembers(tree),
        );
      // The code goes as its own root template placed it.
      const route = input.resolveItem(tree.record.item)?.table.page !== undefined;
      const operations: NfOperationV1[] = [];
      const mounts: CatalogSourceSiteV1[] = [];
      // A JSX use in another module than the root's: a `jsx` placement put the part in its own module.
      let ownModule = false;
      // Under file pages the page file's route export goes; the file goes below once only imports remain.
      const file = route ? filePageOfRootV1(context, input.routing, tree.root) : undefined;
      if (file?.role === "layout") return layoutPage(tree);
      if (file !== undefined) {
        offPages.add(linkKey(file.fullPath));
        // A comment on the route export refuses, as one on a member does.
        if (file.route?.statement !== undefined)
          operations.push(filePageRouteRemoval(context, file.file, file.route.statement));
      } else if (route)
        operations.push({
          kind: "route.remove",
          component: { kind: "component", path: tree.root.path, name: tree.root.name },
        });
      else {
        const reference = uniqueNfJsxReferenceV1({
          files: context,
          target: handle(tree.root),
          exclude: tree.members.map(handle),
        });
        if (reference.kind === "refused")
          return refuse(
            diagnostic(
              reference.diagnostic.code,
              reference.diagnostic.message,
              reference.diagnostic.repair.id,
              reference.diagnostic.repair.params ?? {},
            ),
          );
        if (reference.kind !== "unique") {
          const sites =
            reference.kind === "multiple"
              ? reference.targets.map((target) => siteOf(target.path, target.occurrence![0]!))
              : [];
          return refuse(
            diagnostic(
              "KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE",
              `Turning assembly part ${tree.root.name} off removes its one JSX call site${sites.length === 0 ? "" : `, and it has ${sites.length}: ${sites.join(", ")}`}`,
              "fix-instance-callsite",
              { id: tree.record.id, count: sites.length, sites },
            ),
          );
        }
        operations.push({ kind: "jsx.remove", target: reference.target });
        ownModule = reference.target.path !== tree.root.path;
        mounts.push({
          modulePath: reference.target.path,
          occurrence: reference.target.occurrence!,
          kind: "component",
        });
      }
      for (const member of tree.members)
        operations.push({ kind: "declaration.remove", target: handle(member) });
      if (
        route ||
        ownModule ||
        (stored !== undefined && stored.kind === "module" && stored.path === tree.root.path)
      ) {
        // The page or instance module goes too once only imports remain in it.
        const outcome = applyOnContext([
          ...[...prior, ...steps].flatMap((step) => step.build(step.record)),
          ...operations,
        ]);
        if (outcome.kind !== "applied") return nfRefusal(outcome);
        const module = outcome.files.find((file) => file.path === tree.root.path);
        if (
          module !== undefined &&
          assemblyRecordOfModuleV1(module.nf) === undefined &&
          moduleStatements(module.nf).every(
            (node) =>
              (ImportDecl.is(node) || NamespaceImportDecl.is(node)) && node.exported !== true,
          )
        ) {
          operations.push({ kind: "module.remove", path: tree.root.path });
        }
      }
      const previous = [...stateSitesOf(context, tree.members), ...mounts];
      return { build: () => operations, relate: () => ({ pairs: [], previous, next: [] }) };
    };
    /**
     * Where a part created without a supplied or stored placement went, as create stores it:
     * a derived route path is derived again when it is placed again.
     */
    const placedAt = new Map<string, Readonly<Record<string, JsonValue>>>();
    const placed: { readonly part: string; readonly placement: FilledTemplatePlacement }[] = [];
    const addition = (
      part: string,
      raw: BlueprintRawPartV1,
      stored: PartRow["placement"],
      index: number,
      overrides?: Recorded,
      /** A moved part: the root, member and private names it holds. */
      names?: Tree,
    ): Step | Refused => {
      const placement = placementOf(placing, files, part, raw.placement, stored);
      if (placement?.kind === "refused") return placement;
      // Aliases are the batch's: after a change set's earlier steps the offset keeps this assembly's apart from another's.
      const step = creation(
        files,
        {
          template: raw.template,
          fills: withOverridesV1(
            blueprintRequestFillsV1(raw.fills),
            overrides,
          ) as unknown as SourceTargetTemplateFillsV1,
          placement,
          instanceKey: created.get(part)!.slice(2),
          assembly: { id: record.id, part },
          ...(raw.unlisted === true ? { unlisted: true as const } : {}),
          ...(names === undefined
            ? {}
            : {
                name: names.root.name,
                memberNames: names.members
                  .slice(1)
                  .map(({ key, use, name }) => ({ key, use, name })),
                ...(names.record.privateNames === undefined
                  ? {}
                  : { privateNames: names.record.privateNames }),
              }),
        },
        prior.length === 0 ? index : `${index}After${prior.length}`,
        overrides,
      );
      if (!("kind" in step)) placed.push({ part, placement: step.placement });
      // A supplied placement is stored as given, except a page file's route placement without a path, which takes its file.
      const pathless = placement?.kind === "route" && placement.path === undefined;
      if ("kind" in step || (placement !== undefined && !pathless)) return step;
      const { placement: at } = step;
      // A page under file pages is a module at its route file, stored as the route placement of that file.
      const stable: FilledTemplatePlacement =
        at.kind === "route" && at.derived === true
          ? (({ routePath: _routePath, ...rest }) => rest)(at)
          : at.kind === "module" && raw.placement === "route"
            ? {
                kind: "route",
                path: at.path,
                ...(placement?.kind === "route" && placement.routePath !== undefined
                  ? { routePath: placement.routePath }
                  : {}),
              }
            : at;
      const row = blueprintStoredPlacementV1(stable);
      if (row !== undefined) placedAt.set(part, row);
      return step;
    };
    /**
     * A present page part moved to the route `request.placements[part]` gives, under file pages: its
     * page file goes, an untouched starter placeholder at the target goes too, and the part comes
     * back in the target's route file with its instance id, names, overrides and pins. A clean part
     * at the library's versions is filled again there (the same code); any other comes back as it
     * is, and a diverged one keeps its seal. The part may not change otherwise in the same update,
     * and its old page file may hold nothing else (KST_BLUEPRINT_PLACEMENT_INVALID `unmovable`).
     * Every moved part's page file goes first (`vacate`), before any is placed (`move`), so one
     * update can swap two parts' URLs.
     */
    /** The candidate each moved part's page file was removed from, which still holds its code. */
    const vacated = new Map<string, readonly NormFile[]>();
    /** KST_BLUEPRINT_PLACEMENT_INVALID `unmovable` for `part`: the whole message after its name, and the file it names. */
    const unmovableOf =
      (part: string) =>
      (message: string, path: string): Refused =>
        refuse(
          diagnostic(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Assembly part ${part} cannot move${message}`,
            "fix-assembly-placement",
            { blueprint: blueprint.name, part, reason: "unmovable", path },
          ),
        );
    const vacate = (
      part: string,
      tree: Tree,
      stored: PartRow["placement"],
    ): Refused | undefined => {
      if (input.routing?.pages !== "files")
        return updateShape(
          `changes.placements.${part} moves a page part only in a project whose pages are files`,
          `placements.${part}`,
        );
      if (changesPart(part))
        return updateShape(
          `changes.placements.${part} moves part ${part}, which these changes would also change; move it in an update of its own`,
          `placements.${part}`,
        );
      const revision = files;
      const removed = push(removal(tree, stored, "restored"));
      if (removed !== undefined) return removed;
      const left = files.find((file) => file.path === tree.root.path);
      if (left !== undefined) {
        const names = moduleStatements(left.nf).flatMap((node) =>
          ImportDecl.is(node) || NamespaceImportDecl.is(node) ? [] : declarationLocalNames(node),
        );
        return unmovableOf(part)(
          `: its page file ${tree.root.path} also holds ${names.length === 0 ? "other code" : names.join(", ")}; move ${names.length === 0 ? "that code" : names.length === 1 ? "that declaration" : "those declarations"} to another module, then send the update again`,
          tree.root.path,
        );
      }
      vacated.set(part, revision);
      return undefined;
    };
    const move = (
      part: string,
      tree: Tree,
      stored: PartRow["placement"],
      index: number,
    ): Refused | undefined => {
      const given = request.placements![part]! as Extract<
        FilledTemplatePlacement,
        { readonly kind: "route" }
      >;
      const routing = input.routing!;
      const raw = kept.get(part)!;
      const unmovable = unmovableOf(part);
      const state = status(tree);
      const diverged = state.integrity !== "clean";
      const revision = vacated.get(part)!;
      const field = `placements.${part}`;
      const requestRefusal = (
        message: string,
        at: string,
        params: Record<string, JsonValue> = {},
      ): Refused =>
        refuse(
          diagnostic("KST_SOURCE_REQUEST_INVALID", message, "fix-source-request", {
            component: "application_write",
            reason: "invalid-path",
            field: `operations[0].changes.${at}`,
            ...params,
          }),
        );
      const routePath =
        given.routePath ??
        (given.path === undefined
          ? undefined
          : filePageRoutePathV1(routing, given.path, given.parent));
      if (routePath === undefined)
        return requestRefusal(
          `${given.path ?? "A route placement without a path"} is not a page file under ${given.parent?.path ?? routing.directory}; give ${field}.routePath`,
          `${field}.routePath`,
        );
      // An untouched starter placeholder: the batch's starting text, unchanged by earlier steps.
      const placeholder = (file: string) =>
        input.starterPlaceholder?.(file) === true &&
        files.find((row) => row.path === file)?.nf.id ===
          context.find((row) => row.path === file)?.nf.id;
      const from = filePageOfRootV1(context, routing, tree.root)?.fullPath ?? "";
      const target = filePageTargetV1({
        routing,
        files,
        claimed: new Set(files.map((file) => file.path)),
        requested: new Map(),
        routePath,
        derived: false,
        ...(given.parent === undefined ? {} : { parent: given.parent }),
        replaceable: placeholder,
        // The moved part's own page is no other part to move away.
        ...(input.assemblyPart === undefined
          ? {}
          : {
              assemblyPart: (file: string, component: string) => {
                const held = input.assemblyPart!(file, component);
                return held?.id === record.id && held.part === part ? undefined : held;
              },
              update: {
                before: context,
                id: record.id,
                part,
                changes: sent,
                leaves: from,
                changesPart,
              },
            }),
      });
      if (target.kind === "refused")
        return requestRefusal(target.message, `${field}.${target.field}`, {
          ...(target.file === undefined ? {} : { file: target.file }),
          ...(target.move === undefined ? {} : { move: target.move as unknown as JsonValue }),
          ...(target.swap === undefined ? {} : { swap: target.swap as unknown as JsonValue }),
        });
      if (given.path !== undefined && given.path !== target.file)
        return requestRefusal(
          `This project's pages are files under ${routing.directory}: the page at ${target.fullPath} is ${target.file}; give ${field}.path ${target.file}`,
          `${field}.path`,
          { expected: target.file },
        );
      // The page reads its URL's parameters by name: a record page stays at a URL with the same ones.
      const parameters = (fullPath: string) =>
        fullPath
          .split("/")
          .filter((segment) => /^[:*]/u.test(segment))
          .join("/");
      if (parameters(from) !== parameters(target.fullPath))
        return requestRefusal(
          `Part ${part}'s page at ${from} reads the URL parameters ${parameters(from) || "none"}; give ${field}.routePath a URL with the same ones`,
          `${field}.routePath`,
        );
      if (target.replaces === true) {
        const operations = placeholderRemovalV1(files.find((row) => row.path === target.file)!);
        const replaced = push({ build: () => operations });
        if (replaced !== undefined) return replaced;
      }
      const at: FilledTemplatePlacement = {
        kind: "route",
        path: target.file,
        routePath: target.routePath,
        ...(given.parent === undefined ? {} : { parent: given.parent }),
      };
      // A clean part at the library's versions is filled again there, which writes the same code
      // with everything its fill derives; any other part comes back verbatim.
      if (!diverged && state.item === "resolved" && state.upgrade === "none")
        return push(addition(part, raw, stored, index, overridesOf.get(part), tree));
      const step = restoration(tree, revision, files, tree.record, at, index, (reason) =>
        unmovable(
          ` to ${target.fullPath}: ${reason}. Detach the assembly and move its page file by hand`,
          target.file,
        ),
      );
      if ("kind" in step) return step;
      const { sealed: _sealed, ...unsealed } = step;
      const refused = push(diverged ? step : unsealed);
      if (refused !== undefined) return refused;
      placed.push({ part, placement: { kind: "module", path: target.file, export: "default" } });
      // Stored as a create stores a page file's placement: its file, and the route path given.
      const row = blueprintStoredPlacementV1({
        kind: "route",
        path: target.file,
        ...(given.routePath === undefined ? {} : { routePath: given.routePath }),
        ...(given.parent === undefined ? {} : { parent: given.parent }),
      });
      if (row !== undefined) placedAt.set(part, row);
      return undefined;
    };
    // Collection parts first, the rest in their order: a later part is planned against the schema
    // the collection steps produce (recorded part keys come back sorted, so key order says nothing).
    const isCollectionPart = (part: string) => {
      const template = kept.get(part)?.template ?? blueprint.parts[part]?.template;
      return template !== undefined && tableOf(template)?.collection !== undefined;
    };
    const order = [...Object.keys(records), ...added];
    // A part whose raw input is unchanged still plans again when the update changes the values of
    // an enum field: its lists and boards hold the field's values, which the fill computes again,
    // and a list its override holds lists the new values too.
    const enumValuesChanged = Object.entries(blueprint.params).flatMap(([param, declaration]) =>
      declaration.kind === "fields" && Object.hasOwn(request.params ?? {}, param)
        ? enumValuesChangedV1(record.params[param], request.params![param])
        : [],
    );
    const partOverrides = (part: string) => {
      const held = overridesOf.get(part);
      return held === undefined || enumValuesChanged.length === 0
        ? held
        : (enumEntriesWidenedV1(held as never, enumValuesChanged) as typeof held);
    };
    /** The `replan` parts left as they are, their hand edits conflicting with the new plan. */
    const blocked = new Map<string, CatalogInstanceDiagnosticV1>();
    for (const part of order) {
      if (!moved.has(part)) continue;
      const refused = vacate(part, partTrees.get(part)!, records[part]!.placement);
      if (refused !== undefined) return refused;
    }
    const planned = [
      ...order.filter(isCollectionPart),
      ...order.filter((part) => !isCollectionPart(part)),
    ].entries();
    /** A present part the update removes (a dropped collection part is detached instead). */
    const removes = (part: string): boolean => {
      const tree = partTrees.get(part);
      return (
        records[part]?.state === "present" &&
        tree !== undefined &&
        !kept.has(part) &&
        !(gone(part) && collection(tree))
      );
    };
    // The parts the update removes go first, so a part it turns on can take a URL one leaves.
    const sequence = [...planned].sort(
      ([, left], [, right]) => Number(removes(right)) - Number(removes(left)),
    );
    for (const [index, part] of sequence) {
      const row = records[part];
      const tree = partTrees.get(part);
      const raw = kept.get(part);
      let refused: Refused | undefined;
      if (
        row?.state === "present" &&
        tree !== undefined &&
        raw !== undefined &&
        !replaced.has(part) &&
        !moved.has(part)
      ) {
        const overrides = partOverrides(part);
        const next = withOverridesV1(blueprintRequestFillsV1(raw.fills), overrides);
        // An update leaves a part whose raw input is unchanged alone, unfilled, unless `replan`
        // names it: its pins, integrity and members do not matter here.
        const before = recorded?.parts.find((row) => row.part === part);
        const own = partFills[part];
        // A collection part plans again to put back the fields the update restores, though the
        // field add may give them as recorded.
        const unchanged =
          enumValuesChanged.length === 0 &&
          !(declared.restored.size > 0 && isCollectionPart(part)) &&
          own === undefined &&
          before !== undefined &&
          sameJson(overrides, tree.record.overrides) &&
          sameJson(
            next,
            withOverridesV1(blueprintRequestFillsV1(before.fills), tree.record.overrides),
          );
        if (unchanged && request.replan?.includes(part) !== true) continue;
        // An upgrade takes current template versions (no pins).
        const spec = {
          next: upgrade ? next : pinnedFillsV1(next, tree.record),
          files,
          upgrade,
          replace: false,
          reserved: blueprintKeysV1(blueprint, part),
          assembly: { overrides },
          ...(request.enumChanges === undefined ? {} : { enumChanges: request.enumChanges }),
          ...(declared.restored.size === 0 ? {} : { restored: declared.restored }),
        };
        if (own === undefined) {
          const planned = planInstance(tree, spec);
          // A part only `replan` plans again stays as it is where the new plan cannot keep its
          // hand edits, as the update would leave it without `replan`.
          const conflict =
            unchanged && planned !== "unchanged" && "kind" in planned
              ? handEditRefusal(planned.diagnostics)
              : undefined;
          if (conflict !== undefined) {
            blocked.set(part, conflict);
            continue;
          }
          refused = push(unaskedNamed(part, planned));
        } else {
          // The part as the parameters alone leave it; its record holds the fills the given ones are read against.
          const alone = planInstance(tree, spec);
          if (alone !== "unchanged" && "kind" in alone) return alone;
          const settled = {
            fills: alone === "unchanged" ? tree.record.fills : alone.record!.fills,
            overrides,
          };
          const bases = rawAddressesV1(blueprintRequestFillsV1(raw.fills)).values;
          const written =
            "at" in own
              ? withAddressFillsV1(settled.fills, own.at as Recorded)
              : {
                  ok: true as const,
                  ...updatedFillsV1(settled.fills, own.fills as Recorded, tree.record.item),
                };
          if (!written.ok)
            return updateShape(
              `partFills.${part}.at names ${written.address}, and part ${part} holds no ${addressPartsV1(written.address).node} at this update's parameters ` +
                `outside the slots this update gives whole; its nodes there are ${written.held.join(", ")}`,
              `partFills.${part}.at.${written.address}`,
            );
          const { overrides: _recorded, ...unoverridden } = tree.record;
          const shared =
            "fills" in own && own.override === true
              ? undefined
              : sharedSlotRefusal(
                  {
                    ...tree,
                    record: {
                      ...unoverridden,
                      fills: settled.fills,
                      ...(overrides === undefined ? {} : { overrides }),
                    },
                  },
                  held,
                  blueprint,
                  expansion.params,
                  expansion.parts.map((row) => row.part),
                  bases,
                  givenAddressesV1(own),
                );
          if (shared !== undefined) return shared;
          refused = push(
            unaskedNamed(
              part,
              planInstance(tree, { ...spec, next: written.fills, bases, settled }),
            ),
          );
        }
      } else if (row?.state === "present" && tree !== undefined && moved.has(part))
        refused = move(part, tree, row.placement, index);
      else if (row?.state === "present" && tree !== undefined) {
        if (raw === undefined && gone(part) && collection(tree)) {
          const { assembly: _assembly, ...loose } = tree.record;
          refused = push(
            recordRewrite(tree, loose, status(tree).integrity === "clean" ? undefined : true),
          );
        } else {
          refused = push(removal(tree, row.placement));
          if (refused === undefined && raw !== undefined)
            refused = push(
              addition(part, raw, fitting(part, row.placement), index, overridesOf.get(part)),
            );
        }
      } else if (raw !== undefined && created.has(part))
        refused = push(addition(part, raw, row?.placement, index));
      if (refused !== undefined) return refused;
    }
    const linked = filePartLinks(record.id, offPages, placed, () => files, push);
    if (linked !== undefined) return linked;
    // The record takes the placements derived on the way; it is written last, in the same candidate.
    const rows = Object.fromEntries(
      Object.entries(parts).map(([part, row]): [string, PartRow] => [
        part,
        placedAt.has(part) ? { ...row, placement: placedAt.get(part)! } : row,
      ]),
    );
    const written = recordStep(
      held,
      catalogAssemblyRecordV1({
        id: record.id,
        blueprint: { name: record.blueprint.name, version: blueprint.version },
        params: expansion.params,
        parts: rows,
        borrowed: record.borrowed,
      }),
    );
    const restored = [...declared.restored].map(
      ([collection, fields]): CatalogRestoredFieldsRowV1 => ({
        id: record.id,
        collection,
        fields: [...fields],
      }),
    );
    steps.push({
      ...written,
      ...(stale.length === 0 ? {} : { stale }),
      ...(restored.length === 0 ? {} : { restored }),
    });
    const replanned = [...new Set(request.replan ?? [])].flatMap(
      (part): CatalogReplannedPartV1[] => {
        const id = records[part]?.state === "present" ? partTrees.get(part)?.record.id : undefined;
        if (id === undefined) return [];
        const conflict = blocked.get(part);
        return [
          conflict !== undefined
            ? { part, id, outcome: "blocked", conflict }
            : { part, id, outcome: kept.has(part) ? "written" : "removed" },
        ];
      },
    );
    return { steps, dropped, placed, ...(replanned.length === 0 ? {} : { replanned }) };
  }

  /**
   * A batch: every entry planned in order
   * as steps of one NF batch from the basis. An entry is planned on the candidate the entries before
   * it produce, so a later entry reads what an earlier one wrote (the schema a list is checked
   * against); its operations still name basis nodes. An area entry's operations go before every
   * other entry's: a tag names its declaration by basis handle, which a later replacement of the
   * declaration still resolves and an earlier one would not (the executor follows the declaration
   * to the final text). An entry whose own steps change no module of the basis contributes none.
   * A removal entry plans through the removal step builder (`removalSteps`); the modules its removed
   * code leaves empty go by the module rule read on the final candidate, so code a later entry adds
   * to one keeps it.
   *
   * Two entries may not change one object: one template instance or assembly, which an update
   * changes and a removal removes or detaches (a later update of an instance an earlier one
   * updates, neither with a repair, applies on top of it instead: \`chains\`), one element, or an assembly and one of its parts,
   * which the assembly entry's `partFills` changes; an assembly entry may not place a part into
   * code of a template instance another entry updates; a move's destination parent or sibling may
   * not be, or lie inside, an element another entry removes or moves; another entry may not update
   * a navigation instance a removal drops a menu item from (`nav-update`); and no entry may place
   * into, edit or tag code a removal removes, in either order (`removed-target`), which also covers
   * an area entry whose declaration another entry's code removes or takes to another module
   * (KST_BATCH_CONFLICT). An element entry whose node an earlier entry replaced or took to another module
   * refuses KST_BATCH_CONFLICT `element-replaced` or `element-moved`. The first entry that refuses refuses the
   * batch; an executor refusal's `index` names its entry.
   *
   * A create entry plans on the candidate the entries before it leave (`CatalogBatchCreateV1`). One
   * placed into code a removal removes refuses `removed-target`, and into code of a template
   * instance another entry updates `part-placement`, in either order. A created page whose nearest
   * menu is a clean navigation instance of the basis gets its menu item through one update of that
   * instance (`pageLinkSteps`), joined with the items a removal drops from it; another entry's
   * update or removal of that instance refuses (`navigationConflict`). One whose nearest menu is a
   * navigation instance an earlier create makes gets it in that create's fills, so the instance is
   * created clean. `resolve` gives an entry other than a create as it plans once the entries before
   * it are planned, the references in it named.
   *
   * The plan is one working batch on the basis (`startNfOperationsV1`): area entries apply first,
   * then each other entry's operations after the entries before it, and a final pass on a fork
   * plans the late creates again (`lateCreates`), adds the page links, the module rule's removals
   * and the seals, and prints. It yields the entry's index once each entry is planned, before it
   * applies, and `entries.length` once the late creates and page links are planned: a caller that read checker verdicts it has not confirmed asks for them
   * there, and sends `true` to plan that entry (or the links) again on the same candidate. Nothing
   * after the page links reads a verdict. `batch` runs the plan through.
   *
   * `from`, a plan's `fold` of this batch's first entries on this basis, continues that plan: the
   * checks run as above, its entries' checks against the later entries included, and only the later
   * entries plan and apply, each yielding as above, before this plan's own final pass.
   */
  function* batchRun(
    requested: readonly CatalogBatchEntryV1[],
    resolve?: (index: number) => CatalogBatchEntryV1 | Refused,
    from?: CatalogBatchFoldV1,
  ): Generator<number, CatalogBatchResultV1, boolean | undefined> {
    workCount("catalog.batch.plans");
    if (diagnostics.length > 0) return { kind: "refused", diagnostics, entries: [] };
    /**
     * Whether entry `index` updates an instance an earlier entry updates, none of them with a
     * repair: it applies on top of the earlier one, as a later write would (`chained` below).
     */
    const chains = (index: number): boolean => {
      const entry = requested[index]!;
      // A host update may carry a repair, which reads the basis instance: it does not chain.
      const repairs = (row: CatalogBatchEntryV1) =>
        (row as { readonly repair?: unknown }).repair !== undefined;
      if (entry.kind !== "update" || repairs(entry)) return false;
      const earlier = requested
        .slice(0, index)
        .filter((row) => row.kind === "update" && row.id === entry.id);
      return earlier.length > 0 && !earlier.some(repairs);
    };
    // An update's append is planned as the change it lowers to; a chained one's, on the fills the
    // update before it records, as it is planned.
    const entries: CatalogBatchEntryV1[] = [];
    for (const [index, entry] of requested.entries()) {
      const lowered =
        (entry.kind === "update" && !chains(index)) || entry.kind === "assembly-update"
          ? appended(entry)
          : entry;
      if ("diagnostics" in lowered) return { ...lowered, entries: [index] };
      entries.push(lowered);
    }
    const conflict = (
      reason: string,
      one: number,
      other: number,
      message: string,
      params: Record<string, JsonValue>,
    ): CatalogBatchResultV1 => {
      const first = Math.min(one, other),
        second = Math.max(one, other);
      return {
        kind: "refused",
        entries: [first, second],
        diagnostics: [
          diagnostic(
            "KST_BATCH_CONFLICT",
            `Entries ${first} and ${second} ${message}`,
            "fix-batch-conflict",
            { reason, entries: [first, second], ...params },
          ),
        ],
      };
    };
    // Each removal run's set, read from the basis markers, and where its roots are placed.
    const sets = new Map<number, RemovalSet>(),
      placed = new Map<number, RemovalPlaces>();
    for (const [index, entry] of entries.entries()) {
      if (entry.kind !== "removal") continue;
      const set = removalSetOf(
        entry,
        index,
        entry.area === undefined ? undefined : rewrittenBy(entries.slice(0, index), sets),
      );
      if ("kind" in set) return { ...set, entries: [index] };
      let places: RemovalPlaces | CatalogInstanceResultV1;
      try {
        places = removalPlaces(set);
      } catch (error) {
        places = caught(error);
      }
      if ("kind" in places) {
        if (places.kind !== "refused")
          throw new TypeError("A removal's placements are found or refused");
        return { ...places, entries: [index] };
      }
      sets.set(index, set);
      placed.set(index, places);
    }
    // Two runs that drop menu items from one clean navigation instance: a second update would name
    // nodes the first replaced, so the first run's update drops every run's items.
    const links = new Map<string, Set<string>>();
    for (const places of placed.values())
      for (const [id, { keys }] of places.navigation)
        links.set(id, new Set([...(links.get(id) ?? []), ...keys]));
    const updated = new Set<string>();
    for (const [index, places] of placed) {
      placed.set(index, {
        ...places,
        navigation: new Map(
          [...places.navigation.keys()].map((id) => {
            const update = !updated.has(id);
            updated.add(id);
            return [id, { keys: links.get(id)!, update }];
          }),
        ),
      });
    }
    /** What two entries both do with one template instance or assembly. */
    const both = (one: number, other: number, what: string, id: string): string => {
      const removing = [one, other].filter((at) => entries[at]!.kind === "removal").length;
      return removing === 0
        ? `both update ${what} ${id}; give its changes in one entry`
        : removing === 2
          ? `both remove ${what} ${id}; name it in one removal`
          : `update ${what} ${id}, which the removal removes or detaches; leave the update out`;
    };
    const seen = new Map<string, number>();
    for (const [index, entry] of entries.entries()) {
      if (entry.kind === "area" || entry.kind === "create") continue;
      if (entry.kind === "removal") {
        const set = sets.get(index)!;
        for (const [id, what] of [
          ...[...set.removed, ...set.kept].map(
            (tree) => [tree.record.id, "template instance"] as const,
          ),
          ...set.held.map((held) => [held.record.id, "assembly"] as const),
        ]) {
          const first = seen.get(id);
          if (first !== undefined)
            return conflict(
              what === "assembly" ? "same-assembly" : "same-instance",
              first,
              index,
              both(first, index, what, id),
              { id },
            );
          seen.set(id, index);
        }
        continue;
      }
      const target =
        entry.kind === "nf-edit"
          ? entry.operations[0] !== undefined && "target" in entry.operations[0]
            ? entry.operations[0].target
            : undefined
          : undefined;
      const key =
        entry.kind !== "nf-edit"
          ? entry.id
          : typeof target === "object" && target.kind === "node"
            ? libraryTemplateTableJsonV1([
                "element",
                target.path,
                target.id,
                target.occurrence ?? [],
              ])
            : undefined;
      const first = key === undefined ? undefined : seen.get(key);
      // A chained update applies on top of the update before it.
      if (first !== undefined && chains(index)) continue;
      if (first !== undefined)
        return entry.kind === "nf-edit"
          ? conflict(
              "same-element",
              first,
              index,
              `change the same node of ${(target as NfNodeHandleV1).path}: an element's property and text ` +
                "operations make one edit, and a remove, move or value replacement of a node is an edit of its own; save one of them in a later write",
              { path: (target as NfNodeHandleV1).path },
            )
          : conflict(
              entry.kind === "update" ? "same-instance" : "same-assembly",
              first,
              index,
              both(
                first,
                index,
                entry.kind === "update" ? "template instance" : "assembly",
                entry.id,
              ),
              { id: entry.id },
            );
      if (key !== undefined) seen.set(key, index);
    }
    // A move into or beside an element another entry removes, replaces or moves would carry the
    // moved element along with that one, whichever entry comes first; replay refuses only one order.
    const taken = entries.flatMap((entry, index) =>
      entry.kind !== "nf-edit"
        ? []
        : entry.operations.flatMap((operation) =>
            (operation.kind === "jsx.remove" ||
              operation.kind === "jsx.move" ||
              operation.kind === "expression.replace") &&
            typeof operation.target === "object" &&
            operation.target.kind === "node"
              ? [{ index, target: operation.target, kind: operation.kind }]
              : [],
          ),
    );
    for (const [index, entry] of entries.entries()) {
      for (const operation of entry.kind === "nf-edit" ? entry.operations : []) {
        if (operation.kind !== "jsx.move") continue;
        const anchors = [
          operation.parent,
          ...(operation.placement.kind === "before" || operation.placement.kind === "after"
            ? [operation.placement.sibling]
            : []),
        ].filter(
          (anchor): anchor is NfNodeHandleV1 =>
            typeof anchor === "object" && anchor.kind === "node",
        );
        const hit = taken.find(
          (row) => row.index !== index && anchors.some((anchor) => nodeInside(anchor, row.target)),
        );
        if (hit !== undefined)
          return conflict(
            "move-destination",
            index,
            hit.index,
            `move an element into or beside an element of ${hit.target.path} that the other ` +
              `${hit.kind === "jsx.remove" ? "removes" : hit.kind === "jsx.move" ? "moves" : "replaces"}; leave one of them out`,
            { path: hit.target.path },
          );
      }
    }
    // A node inside an element another entry removes, an expression another replaces, or an
    // attribute value or children another sets goes with it whichever entry comes first: applied
    // first, its change would be lost without a refusal.
    const destroyed = entries.flatMap((entry, index) =>
      entry.kind !== "nf-edit"
        ? []
        : entry.operations.flatMap((operation) =>
            changeSetTaken(context, operation)
              .filter((row) => row.kind !== "away")
              .map((row) => ({ ...row, index })),
          ),
    );
    for (const [index, entry] of entries.entries()) {
      const first = entry.kind === "nf-edit" ? entry.operations[0] : undefined;
      const target =
        first !== undefined && "target" in first ? nodeHandle(first.target) : undefined;
      if (
        target !== undefined &&
        destroyed.some((row) => row.index !== index && nodeInside(target, row.place))
      ) {
        return {
          kind: "refused",
          entries: [index],
          diagnostics: [catalogChangeSetLostEntryV1(context, entries, index)],
        };
      }
    }
    for (const [index, entry] of entries.entries()) {
      const link =
        entry.kind === "update"
          ? found.find((tree) => tree.record.id === entry.id)?.record.assembly
          : undefined;
      const owner = link === undefined ? undefined : seen.get(link.id);
      // A removal's parts are its own objects, which `seen` already holds.
      if (link !== undefined && owner !== undefined && entries[owner]!.kind !== "removal")
        return conflict(
          "assembly-part",
          owner,
          index,
          `change assembly ${link.id} and its part ${link.part} (${(entry as UpdateQuery).id}); change the part in a later write, or leave one of the two entries out`,
          { id: link.id, part: link.part, instance: (entry as UpdateQuery).id },
        );
    }
    /** What of a removal's code `operation` names: a node inside a place it removes, a declaration or collection it removes, or a tag on a record module it removes. */
    const removedTarget = (
      operation: NfOperationV1,
      built: RemovalSteps,
      set: RemovalSet,
    ): { readonly id: string; readonly path: string } | undefined => {
      if (operation.kind === "collection.field.add") {
        const id = built.names.get(
          formatApplicationNodeIdV1({ form: "collection", name: operation.collection }),
        );
        if (id !== undefined) return { id, path: operation.module.path };
      }
      const row = operation as {
        readonly target?: unknown;
        readonly parent?: unknown;
        readonly owner?: unknown;
        readonly placement?: { readonly sibling?: unknown; readonly target?: unknown };
      };
      for (const ref of [
        row.target,
        row.parent,
        row.owner,
        row.placement?.sibling,
        row.placement?.target,
      ]) {
        const node = nodeHandle(ref);
        if (node !== undefined) {
          const hit = built.places.find(({ place }) => nodeInside(node, place));
          if (hit !== undefined) return { id: hit.id, path: node.path };
          continue;
        }
        if (typeof ref !== "object" || ref === null) continue;
        const named = ref as {
          readonly kind?: unknown;
          readonly path?: unknown;
          readonly name?: unknown;
          readonly scope?: unknown;
          readonly component?: unknown;
        };
        if (typeof named.path !== "string") continue;
        const name =
          named.kind === "component"
            ? named.name
            : named.kind === "declaration"
              ? named.scope === "component"
                ? named.component
                : named.name
              : undefined;
        const id = typeof name === "string" ? built.names.get(`${named.path}#${name}`) : undefined;
        if (id !== undefined) return { id, path: named.path };
        // A tag on an assembly is a tag on its record's module.
        const held =
          named.kind === "module" &&
          (operation.kind === "jsdoc.tag.set" || operation.kind === "jsdoc.tag.remove")
            ? set.held.find((row) => row.path === named.path)
            : undefined;
        if (held !== undefined) return { id: held.record.id, path: held.path };
      }
      return undefined;
    };
    /**
     * KST_BATCH_CONFLICT for the update of navigation instance `instance` that entry `index` implies, as a
     * removal that drops its menu item does and a create that adds one
     * (`pageLinkSteps`), against every other entry, in either order: an update
     * of that instance or its assembly (`nav-update`), or a removal of it (`removed-target`).
     */
    const navigationConflict = (
      index: number,
      instance: string,
      change: "drops" | "adds",
    ): CatalogBatchResultV1 | undefined => {
      const nav = found.find((tree) => tree.record.id === instance)!;
      const what =
        change === "drops"
          ? "whose menu item the removal drops; drop the item in that update"
          : "to which a created page adds its menu item; add the item in that update";
      for (const [other, row] of entries.entries()) {
        if (other === index) continue;
        if (
          (row.kind === "update" && row.id === instance) ||
          (row.kind === "assembly-update" && row.id === nav.record.assembly?.id)
        ) {
          return conflict(
            "nav-update",
            index,
            other,
            `update navigation instance ${instance}, ${what}, or leave one of them out`,
            { instance },
          );
        }
        const removing = row.kind === "removal" ? sets.get(other)! : undefined;
        if (
          removing !== undefined &&
          [...removing.removed, ...removing.kept].some((tree) => tree.record.id === instance)
        ) {
          return conflict(
            "removed-target",
            index,
            other,
            change === "drops"
              ? `remove navigation instance ${instance} and drop a menu item from it; remove both in one entry, or leave one of them out`
              : `remove navigation instance ${instance} and add a menu item to it; leave one of them out`,
            { id: instance, path: nav.root.path },
          );
        }
      }
      return undefined;
    };
    /**
     * KST_BATCH_CONFLICT for removal entry `index` against every other entry, in either order: its implied
     * navigation updates (`navigationConflict`), or another entry that places into, edits or tags
     * code it removes or edits (`removed-target`).
     */
    const removalConflict = (
      index: number,
      built: RemovalSteps,
    ): CatalogBatchResultV1 | undefined => {
      const set = sets.get(index)!;
      for (const { instance } of built.menu) {
        const hit = navigationConflict(index, instance, "drops");
        if (hit !== undefined) return hit;
      }
      // An `area.delete`'s own tag removals: the tags on kept statements and its module defaults naming the slug.
      const area = set.area?.plan;
      const untags = (
        operation: NfOperationV1,
      ): { readonly path: string; readonly what: string } | undefined => {
        if (
          area === undefined ||
          (operation.kind !== "jsdoc.tag.set" && operation.kind !== "jsdoc.tag.remove")
        )
          return undefined;
        const { target } = operation;
        if (target.kind === "module")
          return area.defaults.includes(target.path)
            ? { path: target.path, what: `the module default of ${target.path}` }
            : undefined;
        if (target.kind !== "node") return undefined;
        const at = target.occurrence?.[0];
        return area.operations.some(
          (row) =>
            row.kind === "jsdoc.tag.remove" &&
            row.target.kind === "node" &&
            row.target.path === target.path &&
            row.target.occurrence?.[0] === at,
        )
          ? { path: target.path, what: `the tag on statement ${at} of ${target.path}` }
          : undefined;
      };
      for (const [other, row] of entries.entries()) {
        if (other === index) continue;
        for (const operation of row.kind === "nf-edit" || row.kind === "area"
          ? row.operations
          : []) {
          const tag = untags(operation);
          if (tag !== undefined)
            return conflict(
              "removed-target",
              index,
              other,
              `both write ${tag.what}, whose area ${set.area!.slug} the delete removes; ` +
                "leave one of them out",
              { path: tag.path },
            );
          const hit = removedTarget(operation, built, set);
          if (hit !== undefined)
            return conflict(
              "removed-target",
              index,
              other,
              `${row.kind === "area" ? "tag" : "edit"} code that the other removes (${hit.path}, ` +
                `removed with ${hit.id}); leave one of them out`,
              { id: hit.id, path: hit.path },
            );
        }
        for (const [part, placement] of row.kind === "assembly-update"
          ? Object.entries(row.placements ?? {})
          : []) {
          const hit = goneOf(set).find((gone) => placedInto(placement, context, [gone], [gone]));
          if (hit !== undefined)
            return conflict(
              "removed-target",
              index,
              other,
              `place part ${part} of assembly ${(row as AssemblyQuery).id} into ${hit.what}, ` +
                "which the other removes; place the part outside it, or leave one of them out",
              { id: hit.id, path: placement.path, part },
            );
        }
      }
      return undefined;
    };
    /** The area entries' steps, which go first, with their entries, and the other entries' steps, in entry order. */
    const areaSteps: Step[] = [...(from?.areaSteps ?? [])],
      areaOwners: number[] = [...(from?.areaOwners ?? [])],
      steps: Step[] = [...(from?.steps ?? [])],
      /** The entry each step of `steps` belongs to. */
      stepOwners: number[] = [...(from?.stepOwners ?? [])];
    /** Each updated instance's step, by its position in `steps`, which a chained update replaces. */
    const chained = new Map(from?.chained ?? []);
    /** The step a chained update `entry` replaces: its instance's earlier update's, if it changed the code. */
    const priorOf = (index: number, entry: CatalogBatchEntryV1 | Refused) =>
      entry.kind === "update" && chains(index) ? chained.get(entry.id) : undefined;
    const removals = [...(from?.removals ?? [])];
    /** The removed object of each declaration and collection the removals remove (`removalOwner`). */
    const removedNames = new Map(
      from?.checks.flatMap((row) => [...(row.planned.removal?.names ?? [])]),
    );
    /**
     * Each create entry's step, by its position in `steps`, with its operations, the candidate it
     * planned on and the instances it creates; a continued create plans again through its entry here.
     */
    const creates: CreateStep[] = (from?.creates ?? []).map((row) => ({
      ...row,
      plan: (entries[row.index] as CatalogBatchCreateV1).plan,
    }));
    const outcomes: BatchOutcome[] = entries.map(
      (_, index) => from?.outcomes[index] ?? { changed: false },
    );
    const checks = [...(from?.checks ?? [])];
    /** The area entry an operation of the batch belongs to; its operations come first. */
    const areaAt = (at: number | undefined): number | undefined => {
      let end = 0;
      for (const [position, step] of areaSteps.entries()) {
        end += step.build(step.record).length;
        if (at !== undefined && at < end) return areaOwners[position];
      }
      return undefined;
    };
    const untagged = (area: number, other: number): CatalogBatchResultV1 =>
      conflict(
        "removed-target",
        area,
        other,
        "tag a declaration that the other removes or takes to another module; tag it where it ends up in a later write, or leave one of them out",
        {},
      );
    /**
     * A refusal of entry `index`, or of no entry when undefined: its params name the entry, not
     * the operation, and a KST_REMOVED_MEMBER_STILL_REFERENCED the removed object.
     */
    const entryRefusal = (refused: Refused, index: number | undefined): CatalogBatchResultV1 => ({
      kind: "refused",
      entries: index === undefined ? [] : [index],
      diagnostics: removalOwner(refused, removedNames).diagnostics.map((row) => {
        if (!Object.hasOwn(row.repair.params, "index")) return row;
        const { index: _operation, ...params } = row.repair.params;
        return diagnostic(
          row.code,
          row.message,
          row.repair.id,
          index === undefined ? params : { ...params, index },
        );
      }),
    });
    const executorRefusal = (
      outcome: Extract<ReturnType<typeof applyNfOperationsV1>, { kind: "refused" }>,
      index: number,
    ): CatalogBatchResultV1 => entryRefusal(nfRefusal(outcome), index);
    // The batch is one working batch on the basis that each entry extends (`startNfOperationsV1`):
    // an entry plans on the candidate the entries before it leave, read off a fork, and its
    // operations apply after theirs. The module rule reads the candidate's comments, which a trees
    // finish drops from the modules it changes, and an area entry's comment edits leave no trees;
    // so with a removal or an area entry that candidate prints.
    const viewsPrint = entries.some((entry) => entry.kind === "removal" || entry.kind === "area");
    let working = from?.working ?? startNfOperationsV1({ files: context, ...batchOptions });
    // One entry that is neither a create nor a removal reads no candidate after it: its operations
    // are the final run's, on the start batch itself, and it is unchanged when that run leaves the
    // basis as it was.
    const direct =
      from === undefined &&
      entries.length === 1 &&
      entries[0]!.kind !== "area" &&
      entries[0]!.kind !== "create" &&
      entries[0]!.kind !== "removal";
    /**
     * The candidate `batch` of `built` leaves, from a fork of it, or its refusal. Each record its
     * steps write is sealed on that candidate, so an entry that leaves the code as it was leaves
     * its seal as it was too.
     */
    const viewOf = (batch: NfWorkingBatchV1, built: readonly Step[]) => {
      const fork = batch.fork();
      const reseal = viewSeals(built);
      const view = viewsPrint ? fork.finish(undefined, reseal) : fork.finish("tree", reseal);
      catalogFoldAuditV1(
        view,
        {
          files: context,
          operations: batch.operations,
          ...batchOptions,
          ...(reseal === undefined ? {} : { reseal }),
        },
        viewsPrint,
      );
      return view;
    };
    /** Whether `after` leaves every module of `before` as it is: no module created, removed or given other NF. */
    const sameFiles = (before: readonly NormFile[], after: readonly NormFile[]) => {
      const held = new Map(before.map((file) => [file.path, file.nf.id]));
      return (
        after.length === held.size && after.every((file) => held.get(file.path) === file.nf.id)
      );
    };
    // Area entries go first: a tag names its declaration by basis handle, which a later entry's
    // replacement of the declaration still resolves and an earlier one would not.
    for (const [index, entry] of from === undefined ? entries.entries() : []) {
      // Lowering already left out what an area entry would leave as it is.
      if (entry.kind !== "area" || entry.operations.length === 0) continue;
      outcomes[index] = { changed: true, area: true, step: areaSteps.length, dropped: {} };
      areaSteps.push({ build: () => entry.operations });
      areaOwners.push(index);
    }
    let files: readonly NormFile[] = from?.files ?? context;
    if (from === undefined && areaSteps.length > 0) {
      const operations = areaSteps.flatMap((step) => step.build(step.record));
      workCount("catalog.batch.entry-operations", operations.length);
      const view = working.apply(operations) ?? viewOf(working, []);
      if (view.kind !== "applied")
        return executorRefusal(view, areaAt(view.index) ?? areaOwners.at(-1)!);
      files = view.files;
    }
    /** Entry `index` planned on `files`: its steps, or a create that writes nothing, or its refusal. */
    const planEntry = (
      index: number,
      given: CatalogBatchEntryV1,
    ):
      | {
          readonly entry: Exclude<CatalogBatchEntryV1, { readonly kind: "area" }>;
          readonly steps: readonly Step[];
          readonly dropped?: Readonly<Record<string, readonly string[]>>;
          readonly placed?: readonly {
            readonly part: string;
            readonly placement: FilledTemplatePlacement;
          }[];
          readonly create?: Omit<CreateStep, "position">;
          readonly removal?: RemovalSteps;
          readonly replanned?: readonly CatalogReplannedPartV1[];
        }
      | "unchanged"
      | CatalogInstanceResultV1 => {
      const resolved = resolve !== undefined && given.kind !== "create" ? resolve(index) : given;
      const prior = priorOf(index, resolved);
      // A resolved update's append is lowered as the requested one was; a chained one's on the
      // fills the update before it records.
      const entry =
        resolved.kind === "update" || resolved.kind === "assembly-update"
          ? appended(resolved, prior === undefined ? undefined : steps[prior]!.record!.fills)
          : resolved;
      if (entry.kind === "refused") return entry;
      if (entry.kind === "area") throw new TypeError("An area entry is planned before the others");
      if (entry.kind === "nf-edit") return { entry, steps: [{ build: () => entry.operations }] };
      if (entry.kind === "create") {
        let made: ReturnType<CatalogBatchCreateV1["plan"]> | CatalogInstanceResultV1;
        try {
          made = entry.plan(files);
        } catch (error) {
          made = caught(error);
        }
        if (made === undefined) throw new TypeError("A create plans without links");
        if ("kind" in made) return made;
        // A create that reuses an existing collection writes nothing.
        if (made.operations.length === 0) return "unchanged";
        const { operations } = made;
        // Its pages are linked after the last entry (`linkCreatedPages`).
        const unlinked = operations.map(unlink);
        return {
          entry,
          steps: [{ build: () => unlinked }],
          // `part` names what is placed, as a refusal names it.
          placed: made.placements.map((row) => ({ part: row.what, placement: row.placement })),
          create: {
            index,
            operations,
            files,
            instances: made.instances,
            plan: entry.plan,
            ...(made.late === true ? { late: true as const } : {}),
          },
        };
      }
      if (entry.kind === "removal") {
        let built: RemovalSteps | CatalogInstanceResultV1;
        try {
          built = removalSteps(sets.get(index)!, placed.get(index)!, entry.edges, files);
        } catch (error) {
          built = caught(error);
        }
        return "kind" in built ? built : { entry, steps: built.steps, removal: built };
      }
      if (entry.kind === "update") {
        const tree = lookup(entry.id);
        try {
          // The request object itself, which a refusal prints back (`sentChanges`), unless it skips
          // conflicts; its sent fills are checked either way.
          const { conflicts, ...rest } = entry;
          const request =
            conflicts === undefined ? entry : withSentCatalogInstanceFillsV1(entry, rest);
          const step =
            "kind" in tree
              ? tree
              : updateStep(
                  tree,
                  request,
                  files,
                  prior === undefined ? undefined : steps[prior]!.record,
                );
          return "build" in step ? { entry, steps: [step] } : step;
        } catch (error) {
          return caught(error);
        }
      }
      const held = assemblies.get(entry.id);
      // Its steps follow the other entries' code: an area operation its parts take away refuses below, naming both entries.
      try {
        const built =
          assemblyShape(entry) ??
          (held === undefined
            ? missingRecord(entry.id)
            : assemblySteps(held, entry, false, steps, files));
        return "kind" in built ? built : { entry, ...built };
      } catch (error) {
        return caught(error);
      }
    };
    /**
     * The refusal of entry `index`'s plan, on the candidate `files` before it, against the other
     * entries: its removal's (`removalConflict`), or a part it places into code another entry
     * updates or removes.
     */
    const entryConflict = (
      index: number,
      planned: PlannedChecks,
      files: readonly NormFile[],
    ): CatalogBatchResultV1 | undefined => {
      const { entry } = planned;
      if (planned.removal !== undefined) {
        const hit = removalConflict(index, planned.removal);
        if (hit !== undefined) return hit;
      }
      // A part placed into code of an instance another entry updates: that update rewrites the
      // instance from the accepted source and seals it, so the part's mount would be lost or sealed
      // in. Into code another entry removes, the part would go with it.
      const what = (part: string) =>
        entry.kind === "create" ? part : `part ${part} of assembly ${(entry as AssemblyQuery).id}`;
      for (const [other, row] of (planned.placed ?? []).length === 0 ? [] : entries.entries()) {
        if (
          other === index ||
          row.kind === "nf-edit" ||
          row.kind === "area" ||
          row.kind === "create"
        )
          continue;
        if (row.kind === "removal") {
          const gone = goneOf(sets.get(other)!);
          for (const part of planned.placed!) {
            const hit = gone.find((code) => placedInto(part.placement, files, [code], [code]));
            if (hit !== undefined)
              return conflict(
                "removed-target",
                index,
                other,
                `place ${what(part.part)} into ${hit.what}, ` +
                  "which the other removes; place it outside, or leave one of them out",
                {
                  id: hit.id,
                  path: part.placement.path,
                  ...(entry.kind === "create" ? {} : { part: part.part }),
                },
              );
          }
          continue;
        }
        const owns = (tree: Tree) =>
          row.kind === "update" ? tree.record.id === row.id : tree.record.assembly?.id === row.id;
        const current = trees(files).filter(owns);
        for (const tree of found.filter(owns)) {
          const hit = planned.placed!.find((part) =>
            placedInto(
              part.placement,
              files,
              current.filter((now) => now.record.id === tree.record.id),
              [tree],
            ),
          );
          if (hit !== undefined)
            return conflict(
              "part-placement",
              index,
              other,
              `place ${what(hit.part)} into template instance ${tree.record.id}, which the other entry updates; place it outside, or leave one of the two entries out`,
              entry.kind === "create"
                ? { instance: tree.record.id }
                : { id: (entry as AssemblyQuery).id, part: hit.part, instance: tree.record.id },
            );
        }
      }
      return undefined;
    };
    // A continued plan's entries were planned and applied; their checks read the later entries too.
    for (const row of from?.checks ?? []) {
      const hit = entryConflict(row.index, row.planned, row.files);
      if (hit !== undefined) return hit;
    }
    /**
     * The update that refused its request's shape (`KST_SOURCE_REQUEST_INVALID`), then each later
     * update that refuses its own request, each with its diagnostics.
     */
    const invalid: { readonly index: number; readonly diagnostics: Refused["diagnostics"] }[] = [];
    /**
     * Whether an append of `given` reads a top-level fill that an earlier refused update of the same
     * instance sends: the slot when the node is the root, else the top-level child holding the node,
     * or any fill when the recorded tree holds no such node. Read against what that update would
     * leave, the append may plan, so it is not named.
     */
    const appendsToRefused = (given: CatalogBatchEntryV1, fills: Recorded): boolean => {
      if (given.kind !== "update" || given.append === undefined) return false;
      const sent = new Set<string>();
      for (const row of invalid) {
        const earlier = entries[row.index]!;
        if (earlier.kind === "update" && earlier.id === given.id)
          for (const key of Object.keys(earlier.fills ?? {})) sent.add(key);
      }
      if (sent.size === 0) return false;
      const ref = given.append.template;
      const item =
        "library" in ref
          ? `library:${ref.library}`
          : `project:${ref.project.path}#${ref.project.export}`;
      const holds = (value: JsonValue): boolean =>
        (childRows(value) ?? []).some(
          (child) =>
            childItemV1(child) === item || Object.values(child.fills as Recorded).some(holds),
        );
      const tree = lookup(given.id);
      const keys =
        !("kind" in tree) && tree.record.item === item
          ? [given.append.slot]
          : Object.keys(fills).filter((key) => holds(fills[key]!));
      return keys.length === 0 || keys.some((key) => sent.has(key));
    };
    /**
     * Entry `index`'s refusal of its own request, read against the instance as the entries planned
     * before the refused one leave it and no candidate code, so it holds whatever the entries
     * before it do: an update's append that finds no node or slot, or a defect of its sent fills
     * (`sentFillsRefusal`). Undefined otherwise, for an append to what an earlier refused update of
     * the instance sends (`appendsToRefused`), and when the check itself fails: it only names more
     * operations, and must not hide the refusal. Its references are not resolved (`resolve`): an
     * entry they name may be one not planned.
     */
    const requestRefusal = (index: number, given: CatalogBatchEntryV1): Refused | undefined => {
      if (given.kind !== "update" || typeof given.id !== "string") return undefined;
      try {
        const tree = lookup(given.id);
        if ("kind" in tree) return undefined;
        const prior = priorOf(index, given);
        const record = prior === undefined ? undefined : steps[prior]!.record;
        if (appendsToRefused(given, record?.fills ?? tree.record.fills)) return undefined;
        const entry = appended(given, record?.fills);
        if (entry.kind === "refused") return entry;
        const { conflicts, ...rest } = entry;
        const request =
          conflicts === undefined ? entry : withSentCatalogInstanceFillsV1(entry, rest);
        const refused = sentFillsRefusal(tree, request, record);
        return refused?.kind === "refused" ? refused : undefined;
      } catch {
        return undefined;
      }
    };
    for (const [index, given] of entries.entries()) {
      if (given.kind === "area" || index < (from?.count ?? 0)) continue;
      if (invalid.length > 0) {
        const refused = requestRefusal(index, given);
        if (refused !== undefined) invalid.push({ index, diagnostics: refused.diagnostics });
        continue;
      }
      const refusedAt = (refused: Refused): CatalogBatchResultV1 => ({
        ...refused,
        entries: [index],
      });
      // The plan yields once each entry is planned, before it applies: a caller that read checker
      // verdicts it has not confirmed asks for them there, and asks for the entry again when one
      // differs from its guess. Everything before the entry stands.
      let planned = planEntry(index, given);
      while ((yield index) === true) planned = planEntry(index, given);
      if (planned === "unchanged") continue;
      if ("kind" in planned) {
        if (planned.kind !== "refused") throw new TypeError("A batch entry plans steps or refuses");
        const row =
          given.kind === "update" && given.conflicts === "skip"
            ? handEditRefusal(planned.diagnostics)
            : undefined;
        if (row !== undefined) {
          outcomes[index] = { changed: false, conflict: row };
          continue;
        }
        // An update's refused request shape is the batch's refusal, and the later entries are read
        // only for their own request's refusals (`requestRefusal`), so it names every operation
        // the model must fix, not only the first. Planning them would read the candidate without
        // this entry, and refuse for its absence.
        if (
          given.kind === "update" &&
          planned.diagnostics.some((row) => row.code === "KST_SOURCE_REQUEST_INVALID")
        ) {
          invalid.push({ index, diagnostics: planned.diagnostics });
          continue;
        }
        return refusedAt(planned);
      }
      const { entry } = planned;
      const hit = entryConflict(index, planned, files);
      if (hit !== undefined) return hit;
      if (planned.removal !== undefined || (planned.placed ?? []).length > 0)
        checks.push({ index, planned, files });
      for (const [name, id] of planned.removal?.names ?? []) removedNames.set(name, id);
      const replanned = planned.replanned === undefined ? {} : { replanned: planned.replanned };
      if (direct) {
        outcomes[index] = {
          changed: true,
          area: false,
          step: 0,
          dropped: planned.dropped ?? {},
          ...mergedOf(planned.steps),
          ...replanned,
        };
        steps.push(...planned.steps);
        stepOwners.push(...planned.steps.map(() => index));
        continue;
      }
      // A chained update's step replaces its instance's earlier step, which it stands for too, so
      // the batch so far applies again from the basis with it in that step's place.
      const prior = priorOf(index, entry);
      if (prior !== undefined) {
        const [step] = planned.steps as [Step];
        const replaced = steps.map((row, position) => (position === prior ? step : row));
        const rebuilt = startNfOperationsV1({ files: context, ...batchOptions });
        const operations = [...areaSteps, ...replaced].flatMap((row) => row.build(row.record));
        workCount("catalog.batch.entry-operations", operations.length);
        const view = rebuilt.apply(operations) ?? viewOf(rebuilt, replaced);
        if (view.kind !== "applied") {
          // The refused operation's entry: an area entry's, a later step's, or this one's.
          const owners = [
            ...areaOwners,
            ...stepOwners.map((owner, position) => (position === prior ? index : owner)),
          ];
          let at = view.index ?? -1,
            owner = index;
          for (const [position, row] of [...areaSteps, ...replaced].entries()) {
            const count = row.build(row.record).length;
            if (at >= 0 && at < count) {
              owner = owners[position]!;
              break;
            }
            at -= count;
          }
          return executorRefusal(view, owner);
        }
        if (sameFiles(files, view.files)) continue;
        outcomes[index] = {
          changed: true,
          area: false,
          step: prior,
          dropped: planned.dropped ?? {},
          ...mergedOf(planned.steps),
        };
        steps[prior] = step;
        stepOwners[prior] = index;
        working = rebuilt;
        files = view.files;
        continue;
      }
      // The entry's operations, after every earlier entry's, on a fork: an entry that leaves the
      // candidate before it as it was contributes none.
      const next = working.fork();
      const operations = planned.steps.flatMap((step) => step.build(step.record));
      workCount("catalog.batch.entry-operations", operations.length);
      const view = next.apply(operations) ?? viewOf(next, [...steps, ...planned.steps]);
      if (view.kind !== "applied") {
        // An area operation, which applied before this entry's code: this entry took its declaration away.
        const tagged = areaAt(view.index);
        if (tagged !== undefined) return untagged(tagged, index);
        // An element edit that applies on the basis and has no target after the entries before it: one of them replaced its element.
        // In the other order the batch applies and the element is absent from the candidate, which the caller refuses the same way.
        const first = entry.kind === "nf-edit" ? entry.operations[0] : undefined;
        // A node another entry took to another module (KST_SOURCE_OPERATION_INAPPLICABLE `moved`) is that entry's now.
        const reason =
          view.diagnostic.code === "KST_SOURCE_OPERATION_INAPPLICABLE"
            ? view.diagnostic.repair.params?.reason
            : undefined;
        if (
          first !== undefined &&
          "target" in first &&
          typeof first.target === "object" &&
          first.target.kind === "node" &&
          (reason === "target" || reason === "moved") &&
          treesOnContext(operations).kind === "applied"
        ) {
          return refusedAt(
            refuse(catalogChangeSetLostEntryV1(context, entries, index, reason === "moved")),
          );
        }
        return executorRefusal(view, index);
      }
      // A removal always changes the candidate, and so does a create.
      if (entry.kind !== "removal" && entry.kind !== "create" && sameFiles(files, view.files)) {
        outcomes[index] = { changed: false, ...replanned };
        continue;
      }
      if (planned.removal !== undefined) {
        const edited = planned.removal.check(files, view.files);
        if (edited !== undefined) return refusedAt(edited);
        removals.push({ index, built: planned.removal });
      }
      outcomes[index] = {
        changed: true,
        area: false,
        step: steps.length,
        dropped: planned.dropped ?? {},
        ...mergedOf(planned.steps),
        ...replanned,
      };
      if (planned.create !== undefined) creates.push({ ...planned.create, position: steps.length });
      if (entry.kind === "update") chained.set(entry.id, steps.length);
      steps.push(...planned.steps);
      stepOwners.push(...planned.steps.map(() => index));
      working = next;
      files = view.files;
    }
    // One refused entry is refused as it planned; several each name their entry in `index`, for the
    // caller to name the operation (`applicationRefusedEntryNamedV1`).
    if (invalid.length === 1)
      return {
        kind: "refused",
        entries: [invalid[0]!.index],
        diagnostics: invalid[0]!.diagnostics,
      };
    if (invalid.length > 1)
      return {
        kind: "refused",
        entries: invalid.map((row) => row.index),
        diagnostics: invalid.flatMap(({ index, diagnostics }) =>
          diagnostics.map((row) => ({
            ...row,
            repair: { ...row.repair, params: { ...row.repair.params, index } },
          })),
        ),
      };
    if (areaSteps.length === 0 && steps.length === 0) return { kind: "unchanged" };
    const fold: CatalogBatchFoldV1 | undefined = direct
      ? undefined
      : {
          count: entries.length,
          working,
          files,
          areaSteps,
          areaOwners,
          steps,
          stepOwners,
          chained,
          outcomes,
          creates,
          removals,
          checks,
        };
    // The final pass, on the candidate after the last entry. Late creates and page links read it; a
    // re-planned create reads verdicts, so the plan yields once they are planned and plans them
    // again when a guess was wrong.
    const finalPass = () => {
      const late = lateCreates(creates, steps, files);
      return "kind" in late
        ? late
        : linkCreatedPages(
            late.creates,
            removals,
            late.steps,
            stepOwners,
            files,
            navigationConflict,
          );
    };
    let linked = finalPass();
    while ((yield entries.length) === true) linked = finalPass();
    if ("kind" in linked) return linked;
    const finalSteps = [...linked.steps],
      finalOwners = [...linked.owners];
    // The module rule reads the candidate after the last entry, so code a later entry adds to a
    // module the removed code leaves keeps it. An emptied module goes at the end of the batch: no
    // later entry touches it, so that is where its last change leaves it.
    const kept = new Map<number, readonly CatalogRemovalKeptModuleV1[]>();
    if (removals.length > 0) {
      const rule = emptiedModules(
        removals.flatMap((row) => row.built.modules),
        files,
      );
      for (const row of removals)
        kept.set(
          row.index,
          rule.kept.filter((module) => row.built.modules.includes(module.path)),
        );
      // A tag on a module the rule removes would go with it.
      for (const [other, entry] of entries.entries()) {
        for (const operation of entry.kind === "area" || entry.kind === "nf-edit"
          ? entry.operations
          : []) {
          if (
            (operation.kind !== "jsdoc.tag.set" && operation.kind !== "jsdoc.tag.remove") ||
            operation.target.kind !== "module"
          )
            continue;
          const path = operation.target.path;
          if (!rule.modules.includes(path)) continue;
          const owner = [...removals].reverse().find((row) => row.built.modules.includes(path))!;
          const set = sets.get(owner.index)!;
          return conflict(
            "removed-target",
            other,
            owner.index,
            `tag module ${path}, which the removal leaves empty and removes; leave one of them out`,
            { id: set.removed[0]?.record.id ?? set.held[0]?.record.id ?? "", path },
          );
        }
      }
      // Each `area.delete`'s module defaults naming its slug that the rule keeps: their tags go.
      for (const row of removals) {
        const area = sets.get(row.index)!.area;
        const defaults =
          area?.plan.defaults.filter(
            (path) => !rule.modules.includes(path) && files.some((file) => file.path === path),
          ) ?? [];
        if (defaults.length === 0) continue;
        finalSteps.push(defaultTagRemoval(defaults));
        finalOwners.push(row.index);
      }
      for (const path of rule.modules) {
        finalSteps.push(moduleRemoval([path]));
        finalOwners.push(
          [...removals].reverse().find((row) => row.built.modules.includes(path))!.index,
        );
      }
    }
    const all = [...areaSteps, ...finalSteps];
    // The final run prints, with the options of the executor's authority run, when that run takes
    // it (`printed`); else it is trees. A refusal only printing raises is left to that run, which
    // names the entry owning its operation: the plan then holds the trees and no printed run. The
    // final list continues the working batch (`direct`: the start batch itself, once) unless the
    // final pass rewrote one of its steps (a re-planned create, a removal's navigation update
    // joined with the links) or the seals ran the sealed list again: that list applies from the
    // basis.
    let start = direct ? working : undefined;
    /** The operation the last final run refused, by its index in that run's list. */
    let refusedOperation: number | undefined;
    const finalRun = (
      operations: readonly NfOperationV1[],
      reseal?: Reseal,
    ): ReturnType<typeof applyNfOperationsV1> | NfOperationTreesOutcomeV1 => {
      const outcome = finalOutcome(operations, reseal);
      refusedOperation = outcome.kind === "refused" ? outcome.index : undefined;
      return outcome;
    };
    const finalOutcome = (
      operations: readonly NfOperationV1[],
      reseal?: Reseal,
    ): ReturnType<typeof applyNfOperationsV1> | NfOperationTreesOutcomeV1 => {
      const prefix = working.operations;
      const continued =
        operations.length >= prefix.length &&
        prefix.every((operation, at) => operation === operations[at]);
      const batch = direct ? start : continued ? working.fork() : undefined;
      start = undefined;
      if (batch === undefined) {
        workCount("catalog.batch.final-from-basis");
        if (input.takesPrinted !== true) return treesOnContext(operations, reseal);
        const outcome = applyOnContext(operations, reseal);
        return outcome.kind === "applied" ? outcome : treesOnContext(operations, reseal);
      }
      const refused = batch.apply(operations.slice(prefix.length));
      if (refused !== undefined) return refused;
      const printed = input.takesPrinted === true;
      const outcome = printed
        ? batch.finish(undefined, reseal, from?.printed)
        : batch.finish("tree", reseal);
      catalogFoldAuditV1(
        outcome,
        {
          files: context,
          operations,
          ...batchOptions,
          ...(reseal === undefined ? {} : { reseal }),
        },
        printed,
      );
      return outcome.kind === "applied" || !printed ? outcome : treesOnContext(operations, reseal);
    };
    const owners = [...areaOwners, ...finalOwners];
    // A step builds the same number of operations with and without its seal.
    const operationOwners = all.flatMap((step, at) =>
      step.build(step.record).map(() => owners[at]!),
    );
    const sealed = sealedBatch(all, finalRun);
    // A refusal of the final run (an entry's own operation, a page link, a module the rule
    // removes) is the entry's that owns its operation: the one the executor names, else the one
    // its repair names.
    if ("kind" in sealed) {
      const at = refusedOperation ?? sealed.diagnostics[0]?.repair.params.index;
      return entryRefusal(sealed, typeof at === "number" ? operationOwners[at] : undefined);
    }
    const sourceRelation = relationOf(all, sealed.outcome.files);
    if ("kind" in sourceRelation) return entryRefusal(sourceRelation, owners[sourceRelation.step]);
    if (direct && sameFiles(context, sealed.outcome.files)) return { kind: "unchanged" };
    const sum = (list: readonly Step[], end: number) =>
      list.slice(0, end).reduce((total, step) => total + step.build(step.record).length, 0);
    const areaCount = sum(areaSteps, areaSteps.length);
    return {
      kind: "planned",
      basis,
      operations: sealed.operations,
      // The printed final run: it applied the sealed list's equal on the basis with the batch's options.
      ...("changed" in sealed.outcome
        ? {
            printed: {
              input: { files: context, operations: sealed.operations, ...batchOptions },
              outcome: sealed.outcome as Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
            },
          }
        : {}),
      sourceRelation,
      owners: operationOwners,
      entries: outcomes.map((row, index) => {
        if (!row.changed) return row;
        const removal = removals.find((run) => run.index === index);
        return {
          changed: true as const,
          at: row.area ? sum(areaSteps, row.step) : areaCount + sum(finalSteps, row.step),
          ...(Object.keys(row.dropped).length === 0 ? {} : { dropped: row.dropped }),
          ...(row.merged === undefined ? {} : { merged: row.merged }),
          ...(row.removedChildren === undefined ? {} : { removedChildren: row.removedChildren }),
          ...(row.stale === undefined ? {} : { stale: row.stale }),
          ...(row.restored === undefined ? {} : { restored: row.restored }),
          ...(row.replanned === undefined ? {} : { replanned: row.replanned }),
          ...(removal === undefined
            ? {}
            : { removal: removal.built.report(files, kept.get(index)!) }),
          ...(linked.unlinked.has(index) ? { unlinked: linked.unlinked.get(index)! } : {}),
          ...(linked.reasons.has(index) ? { unlinkedReason: linked.reasons.get(index)! } : {}),
        };
      }),
      ...(fold === undefined
        ? {}
        : {
            fold:
              "changed" in sealed.outcome
                ? { ...fold, printed: sealed.outcome.changed.filter((row) => row.created) }
                : fold,
          }),
    };
  }

  /** A batch planned through (`batchRun`). */
  function batch(
    requested: readonly CatalogBatchEntryV1[],
    resolve?: (index: number) => CatalogBatchEntryV1 | Refused,
  ): CatalogBatchResultV1 {
    const run = batchRun(requested, resolve);
    for (;;) {
      const step = run.next();
      if (step.done === true) return step.value;
    }
  }

  /** The application projection's node id of a module declaration; none for a path that has no module stem. */
  const declarationNodeId = (path: string, name: string): string | undefined => {
    const stem = applicationModuleStemV1(path);
    return stem === undefined ? undefined : formatApplicationNodeIdV1({ form: "decl", stem, name });
  };
  /** The collections an instance's members declare. Removal reads code, not the catalog item. */
  const collectionsOf = (tree: Tree): readonly string[] =>
    tree.members.flatMap((member) => {
      const row = collectionStatementFromNode(member.declaration);
      return row === null ? [] : [row.name];
    });
  /** A JSX site or edited statement as a refusal names it: its module and the module-level declaration that holds it. */
  const siteOf = (path: string, index: number): string => {
    const statement = moduleStatements(context.find((file) => file.path === path)!.nf)[index];
    return `${path}#${(statement === undefined ? undefined : declarationLocalNames(statement)[0]) ?? index}`;
  };
  /** Whether `node` holds JSX: an element or fragment at or inside it. */
  const holdsJsx = (node: NormNode): boolean =>
    node.kind === "Element" || node.kind === "Fragment" || someChild(node, holdsJsx);
  /** The string literals at or inside `node`. */
  const stringsOf = (node: NormNode): readonly string[] => {
    const strings = StrLit.is(node) ? [StrLit.value(node)] : [];
    forEachChild(node, (child) => {
      strings.push(...stringsOf(child));
    });
    return strings;
  };
  const linkKey = (href: string) => routeMatchPathV1(routeFullPathV1("", href));
  /**
   * `fills` with each literal array of `{ href }` items (a navigation's `items`, at any depth)
   * mapped by `map`, and how many such arrays they hold and how many `map` changed.
   */
  function mapLinks(
    fills: Recorded,
    map: (items: readonly Recorded[]) => readonly Recorded[],
  ): { readonly fills: Recorded; readonly arrays: number; readonly changed: number } {
    let arrays = 0,
      changed = 0;
    const walk = (fills: Recorded): Recorded =>
      Object.fromEntries(
        Object.entries(fills).map(([slot, value]) => {
          if (!object(value)) return [slot, value];
          const items =
            value.kind === "literal" &&
            Array.isArray(value.value) &&
            value.value.every((item) => object(item) && typeof item.href === "string")
              ? (value.value as readonly Recorded[])
              : undefined;
          if (items !== undefined) {
            arrays += 1;
            const next = map(items);
            if (next === items) return [slot, value];
            changed += 1;
            return [slot, { ...value, value: next }];
          }
          const child = (row: Recorded) => ({ ...row, fills: walk(row.fills as Recorded) });
          return [
            slot,
            value.kind === "child-template"
              ? child(value)
              : value.kind === "child-list"
                ? { ...value, items: (value.items as readonly Recorded[]).map(child) }
                : value,
          ];
        }),
      );
    const next = walk(fills);
    return { fills: next, arrays, changed };
  }
  /** `fills` without the link items whose href matches a path of `gone`; undefined when no item matches. */
  function withoutLinks(fills: Recorded, gone: ReadonlySet<string>): Recorded | undefined {
    const mapped = mapLinks(fills, (items) => {
      const left = items.filter((item) => !gone.has(linkKey(item.href as string)));
      return left.length === items.length ? items : left;
    });
    return mapped.changed > 0 ? mapped.fills : undefined;
  }
  /** `fills` with `added` after the items of its one link array; undefined when they hold none or several. */
  function withLinks(
    fills: Recorded,
    added: readonly { readonly label: string; readonly href: string }[],
  ): Recorded | undefined {
    const mapped = mapLinks(fills, (items) => [...items, ...added]);
    return mapped.arrays === 1 ? mapped.fills : undefined;
  }
  /** The one link array of `fills` with `added` after its items, and where it is (`CatalogCreateLinksV1`); undefined when they hold none or several. */
  function linksAt(
    fills: Recorded,
    added: readonly { readonly label: string; readonly href: string }[],
  ): CatalogCreateLinksV1 | undefined {
    const found: CatalogCreateLinksV1[] = [];
    const walk = (fills: Recorded, path: readonly (string | number)[]): void => {
      for (const [slot, value] of Object.entries(fills)) {
        if (!object(value)) continue;
        if (
          value.kind === "literal" &&
          Array.isArray(value.value) &&
          value.value.every((item) => object(item) && typeof item.href === "string")
        ) {
          found.push({
            path: [...path, slot],
            items: [...(value.value as readonly Recorded[]), ...added],
          });
        } else if (value.kind === "child-template") walk(value.fills as Recorded, [...path, slot]);
        else if (value.kind === "child-list")
          (value.items as readonly Recorded[]).forEach((row, at) =>
            walk(row.fills as Recorded, [...path, slot, at]),
          );
      }
    };
    walk(fills, []);
    return found.length === 1 ? found[0] : undefined;
  }
  /**
   * The page links of a save under clean navigation instances. A new link whose label an item of
   * the navigation it joins has, or another of the save's links to it, reads as its path
   * (`distinctLinkLabelsV1`). `pages` are the save's `route.create` operations that carry a link,
   * and under file pages the page files it creates (`createdFilePages`), which no layout's menu takes; `files` is the
   * candidate the save produces with none of those links. A page with a static path whose nearest menu is
   * code of an instance of the basis that is clean, and lists no item for the path, is linked
   * through that instance's `items` fill: `navigation` holds one update step per instance, which
   * adds all of its new `{ label, href }` items after its listed ones in route order, and `linked`
   * the indexes of those pages, whose operations then carry no link. A page whose nearest menu is
   * code of an instance the save creates is listed in `created`, with that instance's link array
   * and its new items (`CatalogCreateLinksV1`), for its create to take. Every other page keeps its
   * own link: a diverged instance or a hand-written menu takes the item in its code, as does an
   * instance whose fills hold no link array, or several. `dropped` holds the link keys a batch's
   * removals drop from an instance, which its one update drops too.
   *
   * A page with a static path that no enclosing layout's menu takes goes, in route order, to the
   * one AppShellNav node of the candidate's instances: a clean one of the basis takes it as an
   * update appending to its `items` (or with the update its menu pages make), one the save creates
   * as above; a diverged one is code. Without one, the basis's one hand-written navigation
   * (`nfRouteNavV1`, clean instance code left out) takes it in its code (`code`). Without any
   * navigation, and when no page of the save has a menu, `input.placeShell` places AppShell over
   * every route, whose items link every static page (`code`). The indexes of those pages join
   * `linked`, and those the navigation already listed `listed`. Two AppShellNav nodes, an
   * ambiguous navigation, or an AppShellNav that cannot take the links leave the page its own
   * link, which the executor reports `absent`; `unlinked` gives each page not yet linked its href
   * and why (`menu` for the one AppShellNav, whose create may still take it).
   */
  function pageLinkSteps(
    pages: readonly LinkedPage[],
    files: readonly NormFile[],
    dropped: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  ):
    | {
        readonly linked: ReadonlySet<number>;
        /** The pages of `linked` whose href the navigation already listed. */
        readonly listed: ReadonlySet<number>;
        readonly navigation: readonly {
          readonly instance: string;
          readonly step: Step;
          readonly pages: readonly number[];
        }[];
        readonly created: readonly {
          readonly instance: string;
          readonly links: CatalogCreateLinksV1;
          readonly pages: readonly number[];
        }[];
        /** Operations after the save's own: edits of a navigation's code, or a new AppShell. */
        readonly code: readonly NfOperationV1[];
        /** By page index, each page no layout's menu takes that no navigation took, and why. */
        readonly unlinked: ReadonlyMap<
          number,
          { readonly href: string; readonly reason: ApplicationUnlinkedReasonV1 }
        >;
      }
    | Refused {
    const after = trees(files);
    const order = nfRouteLinkPathsV1(files, input.routing).map(linkKey);
    type PageLink = { readonly index: number; readonly label: string; readonly href: string };
    const inOrder = (rows: readonly PageLink[]) =>
      [...rows]
        .sort(
          (left, right) => order.indexOf(linkKey(left.href)) - order.indexOf(linkKey(right.href)),
        )
        .map(({ label, href }) => ({ label, href }));
    /** The string labels of a menu's items, which a new link's label may not repeat. */
    const labelsOf = (items: readonly Recorded[]) =>
      items.flatMap((item) => (typeof item.label === "string" ? [item.label] : []));
    const added = new Map<
      string,
      { readonly tree: Tree; readonly basis: boolean; readonly pages: PageLink[] }
    >();
    /** Static pages no layout's menu takes, and whether a page of the save has a menu. */
    const orphans: PageLink[] = [];
    let menued = false;
    const pageLabel = pageLinkLabelsV1(files, input.routing);
    for (const [index, page] of pages.entries()) {
      const route =
        "file" in page
          ? nfFileRoutePageRowsV1(files, input.routing!).find(
              (row) => row.role === "page" && row.file === page.file,
            )
          : nfRouteOfComponentV1(files, page.component);
      const label = "link" in page ? page.link?.label : undefined;
      if (
        route === undefined ||
        route.fullPath.split("/").some((segment) => /^[:*]/u.test(segment))
      )
        continue;
      // A page file has no menu of its own: no layout's menu takes it. A layout menu the host
      // cannot read has `link` and no `menu`: it takes the page, which stays unlinked.
      const menu = "menu" in route ? route.menu : undefined;
      const link = "link" in route ? route.link : undefined;
      if (menu !== undefined || link !== undefined) menued = true;
      // The landing page is where a visit starts: it needs no link.
      if (menu === undefined && link === undefined && routeMatchPathV1(route.fullPath) !== "/")
        orphans.push({
          index,
          label: label ?? pageLabel(route.fullPath),
          href: route.fullPath,
        });
      if (menu === undefined || link !== undefined) continue;
      const holder = memberAt(after, menu.path, menu.statement);
      const tree = found.find((row) => row.record.id === holder?.record.id);
      // An instance the save creates is as its fill wrote it: clean.
      if (tree === undefined ? holder === undefined : status(tree).integrity !== "clean") continue;
      const row = added.get((tree ?? holder)!.record.id) ?? {
        tree: (tree ?? holder)!,
        basis: tree !== undefined,
        pages: [],
      };
      row.pages.push({
        index,
        label: label ?? pageLabel(route.fullPath),
        href: route.fullPath,
      });
      added.set(row.tree.record.id, row);
    }
    const linked = new Set<number>();
    const listedPages = new Set<number>();
    const navigation: {
      readonly instance: string;
      readonly step: Step;
      readonly pages: readonly number[];
    }[] = [];
    const created: {
      readonly instance: string;
      readonly links: CatalogCreateLinksV1;
      readonly pages: readonly number[];
    }[] = [];
    const code: NfOperationV1[] = [];
    let unlinkedReason: ApplicationUnlinkedReasonV1 | undefined;
    const modulesOf = (trees: readonly Tree[]) => [
      ...new Set(trees.flatMap((tree) => tree.members.map((row) => row.path))),
    ];
    if (orphans.length > 0) {
      const shells = after.flatMap((tree) => Array.from({ length: shellNavs(tree) }, () => tree));
      const shell = shells.length === 1 ? shells[0]! : undefined;
      const held = found.find((row) => row.record.id === shell?.record.id);
      if (shell !== undefined && (held === undefined || status(held).integrity === "clean")) {
        const id = shell.record.id;
        // For the pages its update or create cannot take.
        unlinkedReason = { kind: "menu", modules: modulesOf([shell]) };
        const items = linksAt(shell.record.fills, [])?.items ?? [];
        const listed = new Set(items.map((item) => linkKey(item.href as string)));
        const fresh = orphans.filter((row) => !listed.has(linkKey(row.href)));
        const row = added.get(id);
        if (held === undefined || row !== undefined || dropped.has(id)) {
          added.set(id, {
            tree: row?.tree ?? shell,
            basis: held !== undefined,
            pages: [...(row?.pages ?? []), ...fresh],
          });
        } else if (fresh.length > 0) {
          const request = appended({
            kind: "update",
            id,
            append: {
              template: { library: "AppShellNav" },
              slot: "items",
              items: distinctLinkLabelsV1(inOrder(fresh), labelsOf(items)),
            },
          });
          if (request.kind === "refused") return request;
          const step = updateStep(held, request as never, files);
          if (!("build" in step)) return step as Refused;
          navigation.push({ instance: id, step, pages: fresh.map((page) => page.index) });
        }
        for (const page of orphans)
          if (!fresh.includes(page)) {
            linked.add(page.index);
            listedPages.add(page.index);
          }
        if (held !== undefined && row === undefined && !dropped.has(id))
          for (const page of fresh) linked.add(page.index);
      } else if (shells.length <= 1) {
        // A clean instance's code is its instance's to change.
        const nav = nfRouteNavV1(context, input.routing, (path, statement) => {
          const tree = memberAt(found, path, statement);
          return tree !== undefined && status(tree).integrity === "clean";
        });
        if (nav.kind === "links" || nav.kind === "array") {
          const listed = new Set(nav.hrefs.map(linkKey));
          code.push(
            ...nfRouteNavLinkOperationsV1(
              context,
              nav,
              distinctLinkLabelsV1(
                inOrder(orphans.filter((row) => !listed.has(linkKey(row.href)))),
                nav.labels.filter((label) => label !== undefined),
              ),
            ),
          );
          for (const page of orphans) {
            linked.add(page.index);
            if (listed.has(linkKey(page.href))) listedPages.add(page.index);
          }
        } else if (nav.kind === "ambiguous")
          unlinkedReason = { kind: nav.reason, modules: nav.paths };
        else if (shells.length === 0 && !menued) {
          const placed = input.placeShell?.(files);
          if (placed !== undefined && "kind" in placed) return placed;
          if (placed !== undefined) {
            code.push(...placed.operations);
            for (const page of orphans) linked.add(page.index);
          } else unlinkedReason = { kind: "none" };
        }
        // A diverged AppShellNav whose code no navigation reads, or a save whose pages have a menu.
        else
          unlinkedReason =
            shell === undefined ? { kind: "none" } : { kind: "menu", modules: modulesOf([shell]) };
      } else unlinkedReason = { kind: "several", modules: modulesOf(shells) };
    }
    for (const [instance, { tree, basis, pages: rows }] of added) {
      const gone = basis ? dropped.get(instance) : undefined;
      const base =
        (gone === undefined ? undefined : withoutLinks(tree.record.fills, gone)) ??
        tree.record.fills;
      const sorted = distinctLinkLabelsV1(inOrder(rows), labelsOf(linksAt(base, [])?.items ?? []));
      if (!basis) {
        const links = linksAt(tree.record.fills, sorted);
        if (links !== undefined)
          created.push({ instance, links, pages: rows.map((row) => row.index) });
        continue;
      }
      const fills = withLinks(base, sorted);
      if (fills === undefined) continue;
      const step = updateStep(
        tree,
        { kind: "update", id: instance, fills: fills as unknown as SourceTargetTemplateFillsV1 },
        files,
      );
      if (!("build" in step)) return step as Refused;
      navigation.push({ instance, step, pages: rows.map((row) => row.index) });
      for (const row of rows) linked.add(row.index);
    }
    const reason = unlinkedReason;
    const unlinked = new Map(
      reason === undefined
        ? []
        : orphans.flatMap((page) =>
            linked.has(page.index) ? [] : [[page.index, { href: page.href, reason }] as const],
          ),
    );
    return { linked, listed: listedPages, navigation, created, code, unlinked };
  }
  /** How many AppShellNav nodes `tree`'s fill tree holds. */
  function shellNavs(tree: Tree): number {
    let count = 0;
    const visit = (fills: Recorded, item: string | undefined): void => {
      if (item === "library:AppShellNav") count += 1;
      for (const value of Object.values(fills))
        for (const child of childRows(value) ?? [])
          visit(child.fills as Recorded, childItemV1(child));
    };
    visit(tree.record.fills, tree.record.item);
    return count;
  }
  /**
   * A save's operations from the basis with its page links under clean navigation instances given
   * as updates of those instances, and the links no layout's menu takes (`pageLinkSteps`):
   * `operations` with those `route.create` operations' links left out, then the updates'
   * operations, then the navigation code edits or new AppShell. `linked` holds the indexes of the
   * operations whose link those add; under file pages, of the `module.create` of each page file
   * the save creates (`createdFilePages`) that a navigation links. `listed` holds those of
   * `linked` whose href the navigation already listed. Undefined when no link goes
   * elsewhere than the executor's menu and no page file is linked; a refusal when an update
   * refuses. The candidate without links is read here, so an operation that refuses leaves the
   * links as they are, for the save's own execution to refuse.
   */
  function linkPages(operations: readonly NfOperationV1[]):
    | {
        readonly operations: readonly NfOperationV1[];
        readonly linked: ReadonlySet<number>;
        readonly listed: ReadonlySet<number>;
      }
    | Refused
    | undefined {
    const routed = operations.flatMap((operation, index) =>
      operation.kind === "route.create" && operation.link !== undefined
        ? [{ operation: operation as LinkedPage, index }]
        : [],
    );
    const created = createdFilePages(operations);
    if (diagnostics.length > 0 || (routed.length === 0 && created.length === 0)) return undefined;
    const unlinked = operations.map(unlink);
    const candidate = applyOnContext(unlinked);
    if (candidate.kind !== "applied") return undefined;
    const pages = [...routed, ...filePagesOf(created, candidate.files)];
    if (pages.length === 0) return undefined;
    const links = pageLinkSteps(
      pages.map((row) => row.operation),
      candidate.files,
    );
    if ("kind" in links) return links;
    if (
      links.navigation.length === 0 &&
      links.code.length === 0 &&
      ![...links.linked].some((at) => "file" in pages[at]!.operation)
    )
      return undefined;
    const updates =
      links.navigation.length === 0
        ? { operations: [] }
        : sealedBatch(
            links.navigation.map((row) => row.step),
            applyOnContext,
          );
    if ("kind" in updates) return updates;
    const linked = new Set([...links.linked].map((at) => pages[at]!.index));
    return {
      operations: [
        ...operations.map((operation, index) => (linked.has(index) ? unlinked[index]! : operation)),
        ...updates.operations,
        ...links.code,
      ],
      linked,
      listed: new Set([...links.listed].map((at) => pages[at]!.index)),
    };
  }
  /**
   * Under file pages, the `module.create` operations of `operations` (by index) that create a
   * module under the route directory, which may be a page file; none otherwise.
   */
  const createdFilePages = (
    operations: readonly NfOperationV1[],
  ): readonly { readonly index: number; readonly path: string }[] =>
    input.routing?.pages !== "files"
      ? []
      : operations.flatMap((operation, index) =>
          operation.kind === "module.create" &&
          operation.path.startsWith(`${input.routing!.directory}/`) &&
          !context.some((file) => file.path === operation.path)
            ? [{ index, path: operation.path }]
            : [],
        );
  /** The modules of `created` that are page files of the candidate `files`, as pages a save links. */
  const filePagesOf = (
    created: readonly { readonly index: number; readonly path: string }[],
    files: readonly NormFile[],
  ): readonly { readonly operation: LinkedPage; readonly index: number }[] => {
    if (created.length === 0) return [];
    const pages = new Set(
      nfFileRoutePageRowsV1(files, input.routing!).flatMap((row) =>
        row.role === "page" ? [row.file] : [],
      ),
    );
    return created.flatMap(({ index, path }) =>
      pages.has(path) ? [{ operation: { file: path }, index }] : [],
    );
  };
  /**
   * Each `late` create planned again on its own candidate with `files`, the candidate the batch's
   * entries leave, which the content it waited for reads (a CRUD create's related list of a
   * collection a later create makes): its step and its row take the new operations, whose pages
   * are linked as its first plan's were. A refusal names that create.
   */
  function lateCreates(
    creates: readonly CreateStep[],
    planned: readonly Step[],
    files: readonly NormFile[],
  ):
    | { readonly creates: readonly CreateStep[]; readonly steps: readonly Step[] }
    | CatalogBatchResultV1 {
    if (!creates.some((row) => row.late === true)) return { creates, steps: planned };
    const steps = [...planned];
    const out: CreateStep[] = [];
    for (const row of creates) {
      if (row.late !== true) {
        out.push(row);
        continue;
      }
      let made: ReturnType<CatalogBatchCreateV1["plan"]> | CatalogInstanceResultV1;
      try {
        made = row.plan(row.files, undefined, files);
      } catch (error) {
        made = caught(error);
      }
      if (made === undefined) throw new TypeError("A late create plans without links");
      if ("kind" in made) {
        if (made.kind !== "refused") throw new TypeError("A create plans or refuses");
        return { ...made, entries: [row.index] };
      }
      const operations = made.operations.map(unlink);
      steps[row.position] = { build: () => operations };
      out.push({ ...row, operations: made.operations, instances: made.instances });
    }
    return { creates: out, steps };
  }
  /** `operation` without its page link. */
  const unlink = (operation: NfOperationV1): NfOperationV1 =>
    operation.kind !== "route.create" || operation.link === undefined
      ? operation
      : (({ link: _link, ...rest }) => rest)(operation);
  /**
   * A batch's created pages linked, on `files`, the candidate its entries leave, whose creates
   * applied without their page links: under clean navigation instances of the basis, or by the
   * navigation no layout's menu holds (`pageLinkSteps`). Each instance's update joins `steps` in
   * place of the update a removal of the batch built for it (`removals`), which drops that
   * removal's items too, else after every entry, with the navigation code edits or new AppShell
   * after them. A navigation instance an earlier create of the batch makes takes the items in its
   * own fills instead: that create plans again on its own candidate with them
   * (`CatalogCreateLinksV1`), so it is created clean; a create that cannot take them leaves its
   * pages their own links. A page with a link that none of these takes gets its own link
   * (`route.link`) after every entry, before the updates. Under file pages the created pages are
   * the page files the batch's creates make (`createdFilePages`), and `unlinked` gains, by entry,
   * the full path of each static one other than `/` that no navigation links. A refusal names the
   * create of the instance's first page, or the navigation's create; `conflict` checks an update
   * against the other entries. Gives the steps with the entry each belongs to: a link its page's
   * create, a step after every entry the last one.
   */
  function linkCreatedPages(
    creates: readonly CreateStep[],
    removals: readonly { readonly index: number; readonly built: RemovalSteps }[],
    planned: readonly Step[],
    plannedOwners: readonly number[],
    files: readonly NormFile[],
    conflict: (index: number, instance: string, change: "adds") => CatalogBatchResultV1 | undefined,
  ):
    | {
        readonly steps: readonly Step[];
        readonly owners: readonly number[];
        readonly unlinked: ReadonlyMap<number, string[]>;
        /** By entry, why no navigation took each of its pages no layout's menu takes, by full path. */
        readonly reasons: ReadonlyMap<number, Record<string, ApplicationUnlinkedReasonV1>>;
      }
    | CatalogBatchResultV1 {
    const steps = [...planned],
      owners = [...plannedOwners];
    const unlinkedPages = new Map<number, string[]>();
    const reasons = new Map<number, Record<string, ApplicationUnlinkedReasonV1>>();
    const done = { steps, owners, unlinked: unlinkedPages, reasons };
    const routed = creates.flatMap((row) =>
      row.operations.flatMap((operation, at) =>
        operation.kind === "route.create" && operation.link !== undefined
          ? [{ row, at, operation: operation as LinkedPage }]
          : [],
      ),
    );
    const created = creates.flatMap((row) =>
      createdFilePages(row.operations).map(({ index, path }) => ({ row, at: index, path })),
    );
    if (diagnostics.length > 0 || (routed.length === 0 && created.length === 0)) return done;
    const pageFiles = new Set(
      filePagesOf(
        created.map((page, index) => ({ index, path: page.path })),
        files,
      ).map((page) => page.index),
    );
    const pages = [
      ...routed,
      ...created.flatMap((page, index) =>
        pageFiles.has(index) ? [{ ...page, operation: { file: page.path } as LinkedPage }] : [],
      ),
    ];
    if (pages.length === 0) return done;
    const updates = new Map(removals.flatMap((run) => [...run.built.navigation]));
    const links = pageLinkSteps(
      pages.map((page) => page.operation),
      files,
      new Map([...updates].map(([id, { keys }]) => [id, keys])),
    );
    if ("kind" in links) return { ...links, entries: [pages[0]!.row.index] };
    const last = plannedOwners.at(-1)!;
    const after: { readonly step: Step; readonly owner: number }[] = [];
    for (const { instance, step, pages: linked } of links.navigation) {
      const hit = conflict(pages[linked[0]!]!.row.index, instance, "adds");
      if (hit !== undefined) return hit;
      const replaced = updates.get(instance);
      if (replaced === undefined) after.push({ step, owner: last });
      else steps[steps.indexOf(replaced.step)] = step;
    }
    // Navigation code edits and a new AppShell read the candidate every other step leaves.
    const { code } = links;
    if (code.length > 0) after.push({ step: { build: () => code }, owner: last });
    const linked = new Set(links.linked);
    for (const { instance, links: items, pages: own } of links.created) {
      const row = creates.find((create) => create.instances.includes(instance));
      // A create that also makes pages keeps their links as they are.
      if (row === undefined || pages.some((page) => page.row === row)) continue;
      let made: ReturnType<CatalogBatchCreateV1["plan"]> | CatalogInstanceResultV1;
      try {
        made = row.plan(row.files, items);
      } catch (error) {
        made = caught(error);
      }
      if (made === undefined) continue;
      if ("kind" in made) {
        if (made.kind !== "refused") throw new TypeError("A create plans or refuses");
        return { ...made, entries: [row.index] };
      }
      const operations = made.operations.map(unlink);
      steps[row.position] = { build: () => operations };
      for (const at of own) linked.add(at);
    }
    // A page whose link no navigation update takes adds its own menu item.
    for (const [at, page] of pages.entries()) {
      if (linked.has(at) || !("component" in page.operation)) continue;
      const { component, link } = page.operation;
      const operations: readonly NfOperationV1[] = [
        {
          kind: "route.link",
          component,
          ...(link?.label === undefined ? {} : { label: link.label }),
        },
      ];
      steps.push({ build: () => operations });
      owners.push(page.row.index);
    }
    for (const row of after) {
      steps.push(row.step);
      owners.push(row.owner);
    }
    // A page file no navigation links: its entry names it.
    for (const [at, page] of pages.entries()) {
      if (linked.has(at) || !("file" in page.operation)) continue;
      const file = page.operation.file;
      const fullPath = nfFileRoutePageRowsV1(files, input.routing!).find(
        (row) => row.file === file,
      )?.fullPath;
      if (
        fullPath === undefined ||
        routeMatchPathV1(fullPath) === "/" ||
        fullPath.split("/").some((segment) => /^[:*]/u.test(segment))
      )
        continue;
      unlinkedPages.set(page.row.index, [...(unlinkedPages.get(page.row.index) ?? []), fullPath]);
    }
    for (const [at, { href, reason }] of links.unlinked)
      reasons.set(pages[at]!.row.index, {
        ...reasons.get(pages[at]!.row.index),
        [href]: reason,
      });
    return done;
  }
  /**
   * The instances of `before` outside `skip` whose members `after` no longer holds as `before` does;
   * only instances of `found` count.
   */
  const editedTrees = (
    before: readonly NormFile[],
    after: readonly NormFile[],
    skip: ReadonlySet<string>,
  ): readonly Tree[] => {
    const owned = new Set(found.map((tree) => tree.record.id));
    const next = new Map(trees(after).map((tree) => [tree.record.id, tree]));
    return trees(before).filter((tree) => {
      if (skip.has(tree.record.id) || !owned.has(tree.record.id)) return false;
      const now = next.get(tree.record.id);
      return (
        now === undefined ||
        tree.members.some(
          (member) =>
            now.members.find((row) => row.key === member.key && row.use === member.use)?.declaration
              .id !== member.declaration.id,
        )
      );
    });
  };
  /** The basis statements `outcome` rewrote, by module and statement index of the outcome, imports left out. */
  const rewrittenStatements = (
    outcome: Extract<ReturnType<typeof applyNfOperationsV1>, { kind: "applied" }>,
  ) =>
    outcome.changed.flatMap((row) => {
      const basis = context.find((file) => file.path === row.path);
      const ids = new Set(
        basis === undefined ? [] : moduleStatements(basis.nf).map((node) => node.id),
      );
      return moduleStatements(row.file.nf).flatMap((node, index) =>
        ids.has(node.id) || ImportDecl.is(node) || NamespaceImportDecl.is(node)
          ? []
          : [{ path: row.path, index, node }],
      );
    });
  /** KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE for a removal: several uses, an edit inside another instance or a mount a removed member holds. */
  const callsite = (
    id: string,
    reason: "uses" | "in-instance" | "holds-mount",
    sites: readonly string[],
    message: string,
    instance?: string,
  ): Refused =>
    refuse(
      diagnostic("KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE", message, "fix-instance-callsite", {
        id,
        reason,
        count: sites.length,
        sites: [...sites],
        ...(instance === undefined ? {} : { instance }),
      }),
    );
  /** KST_REMOVAL_LEAVES_DEPENDENTS for an instance's placement removal cannot undo: a layout page file or a use with children. */
  const unremovable = (
    tree: Tree,
    reason: "file-page" | "use-children",
    path: string,
    message: string,
    sites?: readonly string[],
  ): Refused =>
    refuse(
      diagnostic(
        "KST_REMOVAL_LEAVES_DEPENDENTS",
        `${message}; application_write operation {kind:"instance.detach",id:"${tree.record.id}"} keeps the code as ordinary code`,
        "fix-route-removal",
        { path, reason, id: tree.record.id, ...(sites === undefined ? {} : { sites: [...sites] }) },
      ),
    );
  /** KST_REMOVAL_LEAVES_DEPENDENTS `file-page` for a root that is the default export of a layout page file under file pages. */
  const layoutPage = (tree: Tree): Refused =>
    unremovable(
      tree,
      "file-page",
      tree.root.path,
      `Template instance ${tree.record.id} (${tree.root.name}) is the default export of ${tree.root.path}, the layout of the page files in its folder; remove or move them first`,
    );
  /** The collection a module statement declares; none when it declares none, or its name is no literal (a template's hole). */
  const collectionOf = (node: NormNode): string | undefined => {
    try {
      return collectionStatementFromNode(node)?.name;
    } catch (error) {
      if (!(error instanceof NormalizeError)) throw error;
      return undefined;
    }
  };
  /** The application projection's node ids a module statement of `path` declares: its declarations and its collection. */
  const nodeIdsOf = (path: string, node: NormNode): readonly string[] => {
    const collection = collectionOf(node);
    return [
      ...declarationLocalNames(node).flatMap((name) => declarationNodeId(path, name) ?? []),
      ...(collection === undefined
        ? []
        : [formatApplicationNodeIdV1({ form: "collection", name: collection })]),
    ];
  };
  /** Each declaration and collection node id of `files`, with the node id of the statement declaring it. */
  const declaredNodes = (files: readonly NormFile[]): ReadonlyMap<string, string> => {
    const ids = new Map<string, string>();
    for (const file of files)
      for (const node of moduleStatements(file.nf))
        for (const id of nodeIdsOf(file.path, node)) ids.set(id, node.id);
    return ids;
  };
  /** KST_REMOVED_MEMBER_STILL_REFERENCED names no removed object for a plain declaration removal: the first reference's removed declaration says which, by `names`. */
  const removalOwner = (refused: Refused, names: ReadonlyMap<string, string>): Refused => ({
    kind: "refused",
    diagnostics: refused.diagnostics.map((row) => {
      if (row.code !== "KST_REMOVED_MEMBER_STILL_REFERENCED") return row;
      const first = (row.repair.params.references as readonly string[] | undefined)?.[0];
      const owner =
        first === undefined ? undefined : names.get(first.slice(first.indexOf(" -> ") + 4));
      return owner === undefined
        ? row
        : diagnostic(row.code, row.message, row.repair.id, { ...row.repair.params, id: owner });
    }),
  });
  const moduleRemoval = (paths: readonly string[]): Step => ({
    build: memoBuild(() =>
      paths.map((path) => ({ kind: "module.remove" as const, path, comments: "remove" as const })),
    ),
  });
  /** An `area.delete`'s module defaults that stay with their modules: each one's tag goes. */
  const defaultTagRemoval = (paths: readonly string[]): Step => ({
    build: memoBuild(() =>
      paths.map((path) => ({
        kind: "jsdoc.tag.remove" as const,
        target: { kind: "module" as const, path },
        tag: "area" as const,
      })),
    ),
  });

  let basisDeclared: ReadonlyMap<string, string> | undefined;
  let rootTrees: ReadonlyMap<string, Tree> | undefined;
  /**
   * Whether an edge of the application projection, read at the basis, still holds on the candidate
   * `after`. One from a node other than a declaration or a collection holds;
   * one from a declaration or collection the basis does not hold (code a dirty draft no longer
   * holds) does not. One from a statement `after` holds as the basis does holds. One from a
   * statement an earlier entry rewrote, moved or removed holds only if it is a collection read or a
   * link, and a statement of `after` declaring the same name, in any module, still holds the
   * collection's name or a path of the route as a string: an update that relabels an instance, or a
   * move that carries a declaration along, keeps the read. An instance root's edge is its members'
   * (the projection folds them into the root): its statements are the members', and the string is
   * read in the instance's members on `after`.
   */
  const holding = (after: readonly NormFile[]) => {
    const basis = (basisDeclared ??= declaredNodes(context));
    const nodes = after === context ? basis : declaredNodes(after);
    rootTrees ??= new Map(
      found.flatMap((tree) =>
        nodeIdsOf(tree.root.path, tree.root.declaration).map((id) => [id, tree] as const),
      ),
    );
    return (edge: CatalogRemovalEdgeV1): boolean => {
      if (!(edge.from.startsWith("decl:") || edge.from.startsWith("collection:"))) return true;
      if (!basis.has(edge.from)) return false;
      const tree = rootTrees!.get(edge.from);
      const ids =
        tree === undefined
          ? [edge.from]
          : [
              ...new Set(
                tree.members.flatMap((member) => nodeIdsOf(member.path, member.declaration)),
              ),
            ];
      if (ids.every((id) => nodes.get(id) === basis.get(id))) return true;
      const to = parseApplicationNodeIdV1(edge.to);
      const names =
        to?.form === "collection" &&
        (edge.kind === "reads" || edge.kind === "writes" || edge.kind === "relates")
          ? (text: string) => text === to.name
          : to?.form === "route" && edge.kind === "links-to"
            ? (text: string) => text.startsWith("/") && linkKey(text) === linkKey(to.fullPath)
            : undefined;
      if (names === undefined) return false;
      // An instance's members are its own wherever they are; another instance may declare the same names.
      if (tree !== undefined)
        return (
          trees(after)
            .find((row) => row.record.id === tree.record.id)
            ?.members.some((member) => stringsOf(member.declaration).some(names)) === true
        );
      const from = parseApplicationNodeIdV1(edge.from);
      const declares = (node: NormNode) =>
        from?.form === "decl"
          ? declarationLocalNames(node).includes(from.name)
          : from?.form === "collection" && collectionOf(node) === from.name;
      return after.some((file) =>
        moduleStatements(file.nf).some((node) => declares(node) && stringsOf(node).some(names)),
      );
    };
  };
  /** A removal set's hand-written declarations: each basis statement with its name and node id. */
  const writtenOf = (set: RemovalSet) =>
    set.declarations.map((target) => {
      const file = context.find((row) => row.path === target.path);
      const statement =
        file === undefined || target.occurrence?.length !== 1
          ? undefined
          : moduleStatements(file.nf)[target.occurrence[0]!];
      const name =
        statement === undefined || statement.id !== target.id
          ? undefined
          : declarationLocalNames(statement)[0];
      if (name === undefined)
        throw new TypeError(
          `A removal names no module declaration of the basis at ${target.path} ${target.id}`,
        );
      return {
        target,
        statement: statement!,
        name,
        id: declarationNodeId(target.path, name) ?? `${target.path}#${name}`,
      };
    });
  /** What a removal set takes that a placement can name, with how a message names it: each removed instance, and each hand-written declaration by its node id. */
  const goneOf = (
    set: RemovalSet,
  ): readonly (Placed & { readonly id: string; readonly what: string })[] => [
    ...set.removed.map((tree) => ({
      id: tree.record.id,
      what: `template instance ${tree.record.id}`,
      members: tree.members,
    })),
    ...writtenOf(set).map((row) => ({
      id: row.id,
      what: row.id,
      members: [{ path: row.target.path, name: row.name, index: row.target.occurrence![0]! }],
    })),
  ];
  /**
   * The nodes whose statements `before`, the entries ahead of an `area.delete`, rewrite or remove,
   * whose edges its reachability walk drops: an update's instance root, an
   * assembly update's part roots, the statements an `nf-edit` names, and an earlier removal's code
   * (`sets`). Read before planning, it may drop an edge the rewrite keeps; the executor's binding
   * check and the removal's collection check read the candidate.
   */
  const rewrittenBy = (
    before: readonly CatalogBatchEntryV1[],
    sets: ReadonlyMap<number, RemovalSet>,
  ): ReadonlySet<string> => {
    const ids = new Set<string>();
    const add = (path: string, node: NormNode) => {
      for (const id of nodeIdsOf(path, node)) ids.add(id);
    };
    const rootOf = (tree: Tree) => add(tree.root.path, tree.root.declaration);
    for (const [at, entry] of before.entries()) {
      if (entry.kind === "update")
        found.filter((tree) => tree.record.id === entry.id).forEach(rootOf);
      else if (entry.kind === "assembly-update") partTreesOf(entry.id).forEach(rootOf);
      else if (entry.kind === "removal") {
        const set = sets.get(at);
        if (set === undefined) continue;
        set.removed.forEach(rootOf);
        for (const row of writtenOf(set)) add(row.target.path, row.statement);
      } else if (entry.kind === "nf-edit")
        for (const operation of entry.operations) {
          const row = operation as {
            readonly target?: unknown;
            readonly parent?: unknown;
            readonly owner?: unknown;
            readonly placement?: { readonly sibling?: unknown; readonly target?: unknown };
          };
          for (const ref of [
            row.target,
            row.parent,
            row.owner,
            row.placement?.sibling,
            row.placement?.target,
          ]) {
            const node = nodeHandle(ref);
            const named = ref as
              | {
                  readonly kind?: unknown;
                  readonly path?: unknown;
                  readonly name?: unknown;
                  readonly component?: unknown;
                }
              | undefined;
            if (node?.occurrence?.[0] !== undefined) {
              const file = context.find((row) => row.path === node.path);
              const statement =
                file === undefined ? undefined : moduleStatements(file.nf)[node.occurrence[0]];
              const tree = memberAt(found, node.path, node.occurrence[0]);
              if (tree !== undefined) rootOf(tree);
              else if (statement !== undefined) add(node.path, statement);
            } else if (
              typeof named?.path === "string" &&
              (named.kind === "component" || named.kind === "declaration")
            ) {
              const id = declarationNodeId(named.path, String(named.component ?? named.name));
              if (id !== undefined) ids.add(id);
            }
          }
        }
    }
    return ids;
  };
  /** The instance of `among` that has a member at statement `index` of module `path`. */
  const memberAt = (among: readonly Tree[], path: string, index: number | undefined) =>
    among.find((tree) =>
      tree.members.some((member) => member.path === path && member.index === index),
    );
  /**
   * Where removal run `set`'s roots are placed, found on the basis:
   * each root's route row (`route.remove`; a row with child routes
   * refuses there), or its one JSX use outside the run (`jsx.remove`; several refuse; one
   * with children refuses; one inside another instance refuses). Under file pages a page file's
   * default export takes its route export (`declaration.remove`), and a layout file's refuses. A route row's menu item is read here too: the clean navigation instances
   * whose fills drop it, and the diverged ones and hand-written menus `route.remove` edits; a
   * page file's item leaves each clean navigation instance whose fills link it. A
   * hand-written routed component the run removes loses its row the same way.
   */
  function removalPlaces(set: RemovalSet): RemovalPlaces | Refused {
    const { removed } = set;
    const ids = new Set(removed.map((tree) => tree.record.id));
    const outside = found.filter((tree) => !ids.has(tree.record.id));
    const exclude = [...removed.flatMap((tree) => tree.members.map(handle)), ...set.declarations];
    const placements: NfOperationV1[] = [];
    const mounts: CatalogSourceSiteV1[] = [];
    const uses: { readonly place: ChangeSetPlace; readonly id: string }[] = [];
    const routes: string[] = [];
    const navigation = new Map<string, Set<string>>();
    const diverged: string[] = [];
    const menus = new Map<string, string>();
    /** `component`'s route row removed with its menu item; false when it has none. */
    const routeRow = (component: {
      readonly kind: "component";
      readonly path: string;
      readonly name: string;
    }): boolean | Refused => {
      const route = nfRouteOfComponentV1(context, component);
      if (route === undefined) return false;
      const operation: NfOperationV1 = { kind: "route.remove", component, comments: "remove" };
      // The row alone: a row with child routes or an unreadable menu refuses here, and what it rewrites shows which menu holds its item.
      const probe = applyOnContext([operation]);
      if (probe.kind !== "applied") return nfRefusal(probe);
      routes.push(route.fullPath);
      const after = trees(probe.files);
      for (const { path, index, node } of rewrittenStatements(probe)) {
        // The routes table itself: an instance that holds it is refused below like any other edit.
        if (node.exported === true && declarationLocalNames(node)[0] === "routes") continue;
        const owner = memberAt(after, path, index);
        const nav =
          owner === undefined
            ? undefined
            : outside.find((row) => row.record.id === owner.record.id);
        const name = nav === undefined ? declarationLocalNames(node)[0] : nav.root.name;
        const id = name === undefined ? undefined : declarationNodeId(nav?.root.path ?? path, name);
        if (id !== undefined) menus.set(id, nav?.root.path ?? path);
        if (nav === undefined) continue;
        if (catalogInstanceSealV1(nav.record, nav.members, context) !== nav.record.seal) {
          if (!diverged.includes(nav.record.id)) diverged.push(nav.record.id);
          continue;
        }
        const keys = navigation.get(nav.record.id) ?? new Set<string>();
        keys.add(linkKey(route.fullPath));
        navigation.set(nav.record.id, keys);
      }
      placements.push(operation);
      return true;
    };
    /**
     * Under file pages a page file's default export goes with its route export; the module
     * rule then removes the file once only imports remain in it.
     */
    const pageFile = (file: NonNullable<ReturnType<typeof filePageOfRootV1>>) => {
      routes.push(file.fullPath);
      if (file.route?.statement !== undefined)
        placements.push(filePageRouteRemoval(context, file.file, file.route.statement, "remove"));
      // No layout's menu holds a page file's item: each clean navigation instance whose fills
      // link it drops it.
      for (const nav of outside) {
        if (
          withoutLinks(nav.record.fills, new Set([linkKey(file.fullPath)])) === undefined ||
          catalogInstanceSealV1(nav.record, nav.members, context) !== nav.record.seal
        )
          continue;
        const keys = navigation.get(nav.record.id) ?? new Set<string>();
        keys.add(linkKey(file.fullPath));
        navigation.set(nav.record.id, keys);
      }
    };
    for (const row of writtenOf(set)) {
      if (!ComponentDecl.is(row.statement)) continue;
      const file = filePageOfRootV1(context, input.routing, {
        path: row.target.path,
        declaration: row.statement,
      });
      if (file !== undefined && file.role !== "layout") {
        pageFile(file);
        continue;
      }
      const routed = routeRow({ kind: "component", path: row.target.path, name: row.name });
      if (typeof routed !== "boolean") return routed;
    }
    for (const tree of removed) {
      const component = { kind: "component" as const, path: tree.root.path, name: tree.root.name };
      const file = filePageOfRootV1(context, input.routing, tree.root);
      if (file?.role === "layout") return layoutPage(tree);
      if (file !== undefined) {
        pageFile(file);
        continue;
      }
      const routed = routeRow(component);
      if (typeof routed !== "boolean") return routed;
      if (routed) continue;
      const reference = uniqueNfJsxReferenceV1({
        files: context,
        target: handle(tree.root),
        exclude,
      });
      if (reference.kind === "refused")
        return refuse(
          diagnostic(
            reference.diagnostic.code,
            reference.diagnostic.message,
            reference.diagnostic.repair.id,
            reference.diagnostic.repair.params ?? {},
          ),
        );
      if (reference.kind === "multiple") {
        const sites = reference.targets.map((target) =>
          siteOf(target.path, target.occurrence![0]!),
        );
        return callsite(
          tree.record.id,
          "uses",
          sites,
          `Template instance ${tree.record.id} (${tree.root.name}) has ${sites.length} JSX uses (${sites.join(", ")}) and removal removes exactly one; remove the others by hand first`,
        );
      }
      if (reference.kind === "none") continue;
      const target = reference.target;
      const site = siteOf(target.path, target.occurrence![0]!);
      const element = nodeAtPath(
        context.find((file) => file.path === target.path)!.nf,
        target.occurrence!,
      );
      if (
        element !== undefined &&
        Element.is(element) &&
        (Element.contentChildCount(element) > 0 ||
          Element.attrs(element).some((attr) => holdsJsx(attr)))
      ) {
        return unremovable(
          tree,
          "use-children",
          target.path,
          `The JSX use of ${tree.root.name} in ${site} has children or JSX in its props, which removing it would drop; remove them or the use by hand first`,
          [site],
        );
      }
      const owner = memberAt(outside, target.path, target.occurrence![0]);
      if (owner !== undefined)
        return callsite(
          tree.record.id,
          "in-instance",
          [site],
          `The JSX use of ${tree.root.name} (template instance ${tree.record.id}) is in ${site}, ` +
            `code of template instance ${owner.record.id}, which removing it would edit; move the use out of it, or detach or remove ${owner.record.id} first`,
          owner.record.id,
        );
      placements.push({ kind: "jsx.remove", target, comments: "remove" });
      mounts.push({ modulePath: target.path, occurrence: target.occurrence!, kind: "component" });
      uses.push({ place: target, id: tree.record.id });
    }
    return {
      placements,
      mounts,
      uses,
      routes,
      diverged,
      menus,
      navigation: new Map([...navigation].map(([id, keys]) => [id, { keys, update: true }])),
    };
  }
  /**
   * The removal step builder: the steps that remove `set` from `places`, planned after the steps that left the
   * candidate `files`. Its operations and probes name basis nodes. Divergence is not read. A
   * removed declaration holding another instance's mount refuses, hand-written ones included.
   * Before its route row goes, a page's menu item leaves a clean navigation instance through that
   * instance's update; a diverged one's item goes with the row. Every removed declaration goes
   * with the comments inside it. A removed collection read from outside the run through the
   * projection's `edges`, or borrowed by another assembly, refuses KST_REMOVED_MEMBER_STILL_REFERENCED; the edges that count
   * are those that still hold on `files` (`holding`). The executor refuses
   * binding references left on the final candidate KST_REMOVED_MEMBER_STILL_REFERENCED. Modules the run leaves empty are the
   * module rule's (`emptiedModules`), read on the final candidate; an edit of another instance its
   * own operations make refuses KST_TEMPLATE_INSTANCE_CALLSITE_NOT_UNIQUE `in-instance` (`check`).
   */
  function removalSteps(
    set: RemovalSet,
    places: RemovalPlaces,
    edges: readonly CatalogRemovalEdgeV1[],
    files: readonly NormFile[],
  ): RemovalSteps | Refused {
    const { removed } = set;
    const { placements, mounts, uses, routes, menus } = places;
    const ids = new Set(removed.map((tree) => tree.record.id));
    const outside = found.filter((tree) => !ids.has(tree.record.id));
    const menu: { instance: string; how: "fills" | "code" }[] = places.diverged.map((instance) => ({
      instance,
      how: "code",
    }));
    const written = writtenOf(set);
    /** The removed declaration at a basis statement: what removes it, and how a message names it. */
    const holderAt = (
      path: string,
      index: number | undefined,
    ): { readonly id: string; readonly what: string } | undefined => {
      const tree = memberAt(removed, path, index);
      if (tree !== undefined)
        return {
          id: tree.record.id,
          what: `Template instance ${tree.record.id} (${tree.root.name})`,
        };
      const row = written.find(
        ({ target }) => target.path === path && target.occurrence![0] === index,
      );
      return row === undefined
        ? undefined
        : { id: row.id, what: `Declaration ${row.target.path}#${row.name}` };
    };
    // A removed declaration, hand-written ones included, holding another instance's mount would leave that instance unmounted.
    for (const other of outside) {
      const mounted = uniqueNfJsxReferenceV1({
        files: context,
        target: handle(other.root),
        exclude: other.members.map(handle),
      });
      const targets =
        mounted.kind === "unique"
          ? [mounted.target]
          : mounted.kind === "multiple"
            ? mounted.targets
            : [];
      const held = targets.filter(
        (target) => holderAt(target.path, target.occurrence?.[0]) !== undefined,
      );
      if (held.length === 0) continue;
      const holder = holderAt(held[0]!.path, held[0]!.occurrence?.[0])!;
      const sites = held.map((target) => siteOf(target.path, target.occurrence![0]!));
      return callsite(
        holder.id,
        "holds-mount",
        sites,
        `${holder.what} holds the JSX use of template instance ${other.record.id} ` +
          `(${other.root.name}) in ${sites.join(", ")}, which removing it would leave unmounted; move or remove that use first`,
        other.record.id,
      );
    }
    const routeIds = new Set<string>(
      routes.map((fullPath) => formatApplicationNodeIdV1({ form: "route", fullPath })),
    );
    const removedIds = new Set<string>([
      ...routeIds,
      ...set.held.map((held) => held.record.id),
      ...removed.flatMap((tree) =>
        tree.members.flatMap((member) => nodeIdsOf(member.path, member.declaration)),
      ),
      ...written.flatMap((row) => nodeIdsOf(row.target.path, row.statement)),
    ]);
    const collections = [
      ...removed.flatMap((tree) =>
        collectionsOf(tree).map((name) => ({ name, owner: tree.record.id })),
      ),
      ...written.flatMap((row) => {
        const name = collectionOf(row.statement);
        return name === undefined ? [] : [{ name, owner: row.id }];
      }),
    ];
    if (collections.length > 0) {
      const named = new Map<string, { name: string; owner: string }>(
        collections.map((row) => [
          formatApplicationNodeIdV1({ form: "collection", name: row.name }),
          row,
        ]),
      );
      const references = new Set<string>();
      for (const edge of edges.filter(holding(files))) {
        if (
          (edge.kind === "reads" || edge.kind === "writes" || edge.kind === "relates") &&
          named.has(edge.to) &&
          !removedIds.has(edge.from)
        )
          references.add(`${edge.from} -> ${edge.to}`);
      }
      for (const other of assemblies.values()) {
        if (set.held.some((held) => held.record.id === other.record.id)) continue;
        for (const name of Object.values(other.record.borrowed)) {
          const id: string = formatApplicationNodeIdV1({ form: "collection", name });
          if (named.has(id)) references.add(`${other.record.id} -> ${id}`);
        }
      }
      if (references.size > 0) {
        const sorted = [...references].sort();
        const owner = named.get(sorted[0]!.slice(sorted[0]!.indexOf(" -> ") + 4))!;
        // A reference out of generated code goes with its owner's update. A part's is its own
        // instance.update: a batch's assembly.update takes no part fills, and a slot its assembly's parameters feed refuses KST_ASSEMBLY_SHARED_PARAM_SLOT naming them.
        const roots = new Map(
          outside.flatMap((tree) =>
            nodeIdsOf(tree.root.path, tree.root.declaration).map((id) => [id, tree] as const),
          ),
        );
        const updates = new Map<string, JsonValue>();
        for (const reference of sorted) {
          const from = reference.slice(0, reference.indexOf(" -> "));
          const tree = roots.get(from);
          if (from.startsWith("a:")) updates.set(from, { kind: "assembly.update", id: from });
          else if (tree !== undefined)
            updates.set(tree.record.id, { kind: "instance.update", id: tree.record.id });
        }
        const fixes = [...updates.values()];
        return refuse(
          diagnostic(
            "KST_REMOVED_MEMBER_STILL_REFERENCED",
            `cannot remove collections that are still used: ${sorted.join("; ")}. Remove or rewrite those reads first` +
              `${
                fixes.length === 0
                  ? ""
                  : ` (generated code: ${fixes
                      .map((row) => {
                        const fix = row as Recorded;
                        return `${fix.kind as string} ${fix.id as string}`;
                      })
                      .join(", ")}, in this batch before the removal)`
              }, or keep the collection`,
            "remove-instance-reference",
            {
              id: owner.owner,
              references: sorted,
              ...(fixes.length === 0 ? {} : { updates: fixes }),
            },
          ),
        );
      }
    }
    // An area's record and the tags left on kept code go first, by basis handle, before any step rewrites the statements they are on.
    const steps: Step[] =
      set.area === undefined || set.area.plan.operations.length === 0
        ? []
        : [{ build: () => set.area!.plan.operations }];
    const navigation = new Map<
      string,
      { readonly step: Step; readonly keys: ReadonlySet<string> }
    >();
    for (const [id, { keys, update }] of places.navigation) {
      const tree = outside.find((row) => row.record.id === id)!;
      const fills = withoutLinks(tree.record.fills, keys);
      // An item no fill holds as a literal is left to route.remove, whose edit of the instance `check` refuses.
      if (fills === undefined) continue;
      // Not updated here: an earlier run of the batch drops this run's items with its own.
      if (update) {
        const step = updateStep(
          tree,
          { kind: "update", id, fills: fills as unknown as SourceTargetTemplateFillsV1 },
          files,
        );
        if (!("build" in step)) return step as Refused;
        steps.push(step);
        navigation.set(id, { step, keys });
      }
      menu.push({ instance: id, how: "fills" });
    }
    for (const tree of set.kept) {
      const { assembly: _assembly, ...record } = tree.record;
      steps.push(
        recordRewrite(
          tree,
          record,
          catalogInstanceSealV1(tree.record, tree.members, context) === tree.record.seal
            ? undefined
            : true,
        ),
      );
    }
    const operations: NfOperationV1[] = [
      ...placements,
      ...removed.flatMap((tree) =>
        tree.members.map((member) => ({
          kind: "declaration.remove" as const,
          target: handle(member),
          comments: "remove" as const,
        })),
      ),
      ...written.map((row) => ({
        kind: "declaration.remove" as const,
        target: row.target,
        comments: "remove" as const,
      })),
    ];
    const previous = [...removed.flatMap((tree) => stateSitesOf(context, tree.members)), ...mounts];
    steps.push({ build: () => operations, relate: () => ({ pairs: [], previous, next: [] }) });
    const records: readonly NfOperationV1[] = set.held.map((held) => ({
      kind: "module.assembly.set",
      module: { kind: "module", path: held.path },
    }));
    if (records.length > 0) steps.push({ build: () => records });
    const exempt = new Set([
      ...ids,
      ...set.kept.map((tree) => tree.record.id),
      ...menu.map((row) => row.instance),
      ...(set.area?.plan.tagged ?? []),
    ]);
    const first = removed[0]?.record.id ?? set.held[0]?.record.id ?? written[0]?.id ?? "";
    const names = new Map<string, string>([
      ...removed.flatMap((tree) =>
        tree.members.map((member) => [`${member.path}#${member.name}`, tree.record.id] as const),
      ),
      ...written.map((row) => [`${row.target.path}#${row.name}`, row.id] as const),
      ...collections.map(
        (row) =>
          [formatApplicationNodeIdV1({ form: "collection", name: row.name }), row.owner] as const,
      ),
    ]);
    const report = (
      final: readonly NormFile[],
      kept: readonly CatalogRemovalKeptModuleV1[],
    ): CatalogRemovalV1 => {
      const deadLinks = new Map<string, { from: string; to: string }>();
      /** Whether the declaration `id` in module `path` still holds a string that names the route `to`. */
      const stillNames = (id: string, path: string, to: string): boolean => {
        const file = final.find((row) => row.path === path);
        const route = routes.find(
          (fullPath) => formatApplicationNodeIdV1({ form: "route", fullPath }) === to,
        )!;
        const statements =
          file === undefined
            ? []
            : moduleStatements(file.nf).filter((node) => {
                const name = declarationLocalNames(node)[0];
                return name !== undefined && declarationNodeId(path, name) === id;
              });
        return statements.some((node) =>
          stringsOf(node).some((text) => text.startsWith("/") && linkKey(text) === linkKey(route)),
        );
      };
      // A link out of code another entry of a batch rewrote is dead while that code still names the route (`holding`).
      const holds = holding(final);
      for (const edge of edges) {
        if (edge.kind !== "links-to" || !routeIds.has(edge.to) || removedIds.has(edge.from))
          continue;
        const holder = menus.get(edge.from);
        if (holder === undefined ? holds(edge) : stillNames(edge.from, holder, edge.to))
          deadLinks.set(`${edge.from}\0${edge.to}`, { from: edge.from, to: edge.to });
      }
      const gone = collections.map((row) => row.name);
      return {
        instances: removed.map((tree) => tree.record.id),
        declarations: removed.flatMap((tree) =>
          tree.members.map((member) => ({
            instance: tree.record.id,
            path: member.path,
            name: member.name,
          })),
        ),
        routes,
        collections: gone,
        ...(gone.length === 0 ? {} : { references: "advisory" as const }),
        kept,
        ...(menu.length === 0 ? {} : { menu }),
        deadLinks: [...deadLinks.values()].sort((a, b) =>
          a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0,
        ),
        ...(set.assembly === undefined ? {} : { assembly: set.assembly }),
        ...(set.area === undefined
          ? {}
          : {
              area: {
                slug: set.area.slug,
                members: set.area.plan.members,
                collections: set.area.plan.collections,
              },
            }),
      };
    };
    return {
      steps,
      menu,
      navigation,
      modules: [
        ...new Set([
          ...removed.flatMap((tree) => tree.members.map((member) => member.path)),
          ...set.declarations.map((target) => target.path),
          ...set.held.map((held) => held.path),
          ...(set.area?.plan.records ?? []),
        ]),
      ].sort(),
      places: [
        ...removed.flatMap((tree) =>
          tree.members.map((member) => ({
            place: { path: member.path, occurrence: [member.index] },
            id: tree.record.id,
          })),
        ),
        ...written.map((row) => ({ place: row.target, id: row.id })),
        ...uses,
      ],
      names,
      check: (before, after) => {
        const edited = editedTrees(before, after, exempt)[0];
        if (edited === undefined) return undefined;
        const sites = edited.members.map((member) => `${member.path}#${member.name}`);
        return callsite(
          first,
          "in-instance",
          sites,
          `This removal would edit template instance ${edited.record.id} (${edited.root.name}); ` +
            `detach or remove ${edited.record.id} first`,
          edited.record.id,
        );
      },
      report,
    };
  }
  /**
   * The module rule on `final`, a candidate removed code
   * has left: each module of `paths` holding nothing but imports goes, with its comments; one that
   * keeps code, a side-effect import, an assembly record, an area record or a comment outside the
   * removed code stays and is reported. A JSDoc block of `@area` tag lines alone goes with the
   * module. A path `final` no longer holds is left out.
   */
  const emptiedModules = (
    paths: Iterable<string>,
    final: readonly NormFile[],
  ): {
    readonly modules: readonly string[];
    readonly kept: readonly CatalogRemovalKeptModuleV1[];
  } => {
    const modules: string[] = [],
      kept: CatalogRemovalKeptModuleV1[] = [];
    for (const path of [...new Set(paths)].sort()) {
      const file = final.find((row) => row.path === path);
      if (file === undefined) continue;
      const left = moduleStatements(file.nf);
      const rows = file.sourceComments?.rows ?? [];
      const code = left.some(
        (node) =>
          !Assembly.is(node) &&
          !SideEffectImport.is(node) &&
          (!(ImportDecl.is(node) || NamespaceImportDecl.is(node)) || node.exported === true),
      );
      const reason = code
        ? "code"
        : left.some((node) => Assembly.is(node))
          ? "assembly-record"
          : left.some((node) => SideEffectImport.is(node))
            ? "side-effect-import"
            : rows.some((row) => areaJsdocLinesV1(row.text).records.length > 0)
              ? "area-record"
              : rows.some((row) => !catalogAreaTagsOnlyV1(row.text))
                ? "comments"
                : undefined;
      if (reason === undefined) modules.push(path);
      else kept.push({ path, reason });
    }
    return { modules, kept };
  };
  /**
   * One removal run planned alone: the builder's steps on the planning basis, then the module rule
   * on the candidate they leave.
   */
  function removal(
    set: RemovalSet,
    edges: readonly CatalogRemovalEdgeV1[],
  ): CatalogInstanceResultV1 {
    const places = removalPlaces(set);
    if ("kind" in places) return places;
    const built = removalSteps(set, places, edges, context);
    if ("kind" in built) return built;
    const probe = applyOnContext(built.steps.flatMap((step) => step.build(step.record)));
    if (probe.kind !== "applied") return removalOwner(nfRefusal(probe), built.names);
    const { modules, kept } = emptiedModules(built.modules, probe.files);
    const planned = finish(
      modules.length === 0 ? built.steps : [...built.steps, moduleRemoval(modules)],
      undefined,
      (files) => built.check(context, files),
    );
    if (planned.kind === "refused") return removalOwner(planned, built.names);
    if (planned.kind !== "planned") return planned;
    return { ...planned, removal: built.report(probe.files, kept) };
  }
  /**
   * An instance's removal set. A part of an assembly refuses: the assembly turns it off, or
   * goes whole. An instance that declares a collection refuses without `collections: "remove"`.
   */
  function instanceRemovalSet(tree: Tree, collections: "remove" | undefined): RemovalSet | Refused {
    const link = tree.record.assembly;
    if (link !== undefined)
      return refuse(
        diagnostic(
          "KST_REMOVAL_LEAVES_DEPENDENTS",
          `Template instance ${tree.record.id} (${tree.root.name}) is part ${link.part} of assembly ${link.id}: ` +
            `application_write operation {kind:"assembly.update",id:"${link.id}",changes:{params:{…}}} turns the part off, and {kind:"assembly.remove",id:"${link.id}"} removes the whole assembly`,
          "remove-assembly",
          {
            path: tree.root.path,
            reason: "assembly-part",
            id: link.id,
            part: link.part,
            instance: tree.record.id,
          },
        ),
      );
    const names = collectionsOf(tree);
    if (names.length > 0 && collections !== "remove") {
      return refuse(
        diagnostic(
          "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
          `Template instance ${tree.record.id} (${tree.root.name}) declares collection${names.length === 1 ? "" : "s"} ${names.join(", ")}, ` +
            `which removal keeps unless asked: repeat with collections:"remove". Under removedData "retain" the stored rows stay; under "delete" the save asks the person first`,
          "fix-instance-collection",
          { id: tree.record.id, reason: "removal", collections: [...names] },
        ),
      );
    }
    return { removed: [tree], held: [], kept: [], declarations: pageShellsOf(tree) };
  }
  /**
   * The page shells route placement wrote around `tree`'s root (`pageShellV1`), unedited and in
   * no instance: removing the instance removes them as the routed components they are.
   */
  function pageShellsOf(tree: Tree): readonly NfNodeHandleV1[] {
    return shellStatementsOf(tree).map(({ path, index, node }) => ({
      kind: "node" as const,
      path,
      id: node.id,
      occurrence: [index],
    }));
  }
  /** `pageShellsOf`'s shells as basis statements. */
  function shellStatementsOf(
    tree: Tree,
  ): readonly { readonly path: string; readonly index: number; readonly node: NormNode }[] {
    const file = context.find((row) => row.path === tree.root.path);
    if (file === undefined) return [];
    return moduleStatements(file.nf).flatMap((node, index) =>
      isPageShellV1(node, tree.root.name) && memberAt(found, file.path, index) === undefined
        ? [{ path: file.path, index, node }]
        : [],
    );
  }
  /**
   * An assembly's removal set: every present part's code goes and the record goes. A created
   * collection part stays as a template instance without its backlink unless `collections:
   * "remove"`; detached and borrowed parts are no longer, or never were, the assembly's code.
   */
  function assemblyRemovalSet(held: Held, collections: "remove" | undefined): RemovalSet | Refused {
    const partTrees = partTreesOf(held.record.id);
    const removed: Tree[] = [],
      kept: Tree[] = [];
    const parts: {
      removed: string[];
      kept: { part: string; state: "collection" | "detached" | "borrowed" }[];
    } = { removed: [], kept: [] };
    for (const [part, row] of Object.entries(held.record.parts).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const tree = partTrees.get(part);
      if (row.state === "detached" || row.state === "borrowed")
        parts.kept.push({ part, state: row.state });
      if (row.state !== "present" || tree === undefined) continue;
      if (collectionsOf(tree).length > 0 && collections !== "remove") {
        kept.push(tree);
        parts.kept.push({ part, state: "collection" });
      } else {
        removed.push(tree);
        parts.removed.push(part);
      }
    }
    return {
      removed,
      held: [held],
      kept,
      declarations: [],
      assembly: { id: held.record.id, ...parts },
    };
  }
  /**
   * A batch removal entry's set: its instances' and assemblies' sets as one run, with its
   * hand-written declarations. The report names an assembly when the run removes exactly one. An
   * `area.delete` (entry `index`) takes those of its area's plan (`applicationAreaDeletePlanV1`);
   * `rewritten` are the nodes whose edges the entries before it no longer hold.
   */
  function removalSetOf(
    entry: CatalogBatchRemovalV1,
    index = 0,
    rewritten: ReadonlySet<string> = new Set(),
  ): RemovalSet | Refused {
    let named: {
      readonly instances: readonly string[];
      readonly assemblies: readonly string[];
      readonly declarations: readonly NfNodeHandleV1[];
    } = {
      instances: entry.instances,
      assemblies: entry.assemblies,
      declarations: entry.declarations ?? [],
    };
    let area: RemovalSet["area"];
    if (entry.area !== undefined) {
      const plan = applicationAreaDeletePlanV1({
        slug: entry.area.slug,
        ...(entry.collections === undefined ? {} : { collections: entry.collections }),
        index,
        facts: entry.area.facts,
        files: context,
        rewritten,
        ...(input.routing === undefined ? {} : { routing: input.routing }),
        ...(input.entryPath === undefined ? {} : { entryPath: input.entryPath }),
        // An instance's page shells (`pageShellsOf`) are its code here: the area takes them with it.
        instances: found.map((tree) => {
          const shells = shellStatementsOf(tree);
          return {
            id: tree.record.id,
            root: [
              ...nodeIdsOf(tree.root.path, tree.root.declaration),
              ...shells.flatMap((shell) => nodeIdsOf(shell.path, shell.node)),
            ],
            templates: [tree.record.item, ...childItemsV1(tree.record.fills).values()].filter(
              (item): item is string => item?.startsWith("project:") === true,
            ),
            ...(tree.record.assembly === undefined ? {} : { assembly: tree.record.assembly.id }),
            collection: tree.members.every(
              (member) => collectionOf(member.declaration) !== undefined,
            ),
            members: [
              ...tree.members.map((member) => ({ path: member.path, index: member.index })),
              ...shells.map(({ path, index }) => ({ path, index })),
            ],
          };
        }),
        assemblies: new Map(
          [...assemblies.keys()].map((id) => [
            id,
            [...partTreesOf(id).values()].map((tree) => tree.record.id),
          ]),
        ),
      });
      if ("kind" in plan) return plan;
      named = plan;
      area = { slug: entry.area.slug, plan };
    }
    const sets: RemovalSet[] = [];
    for (const id of new Set(named.instances)) {
      const tree = lookup(id);
      const set = "kind" in tree ? tree : instanceRemovalSet(tree, entry.collections);
      if ("kind" in set) return set;
      sets.push(set);
    }
    for (const id of new Set(named.assemblies)) {
      const held = assemblies.get(id);
      const set =
        held === undefined ? missingRecord(id) : assemblyRemovalSet(held, entry.collections);
      if ("kind" in set) return set;
      sets.push(set);
    }
    const reports = sets.flatMap((set) => (set.assembly === undefined ? [] : [set.assembly]));
    return {
      removed: sets.flatMap((set) => set.removed),
      held: sets.flatMap((set) => set.held),
      kept: sets.flatMap((set) => set.kept),
      // The named declarations, and each instance's page shells (`pageShellsOf`) once.
      declarations: [
        ...named.declarations,
        ...sets
          .flatMap((set) => set.declarations)
          .filter(
            (shell) =>
              !named.declarations.some((row) => row.path === shell.path && row.id === shell.id),
          ),
      ],
      ...(reports.length === 1 ? { assembly: reports[0] } : {}),
      ...(area === undefined ? {} : { area }),
    };
  }

  /** An update's thrown request faults as coded refusals. */
  const caught = (error: unknown): CatalogInstanceResultV1 => {
    if (error instanceof TemplateFillRequestError)
      return refuse(
        diagnostic("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
          reason: "request-shape",
          component: "application_write",
        }),
      );
    if (error instanceof NormalizeError)
      return refuse(
        diagnostic(error.code, error.message, error.repair.id, error.repair.params ?? {}),
      );
    throw error;
  };
  const lookup = (id: string): Tree | Refused =>
    found.find((tree) => tree.record.id === id) ??
    refuse(
      diagnostic(
        "KST_TEMPLATE_INSTANCE_NOT_FOUND",
        `Template instance ${id} was not found; template_instance_list lists them`,
        "reread-catalog-instances",
        { id, reason: "instance-not-found" },
      ),
    );

  /** Every query except the `recreate` and `replace` assembly repairs, which read accepted history and are planned by `plan`. */
  function query(request: CatalogInstanceQueryV1): CatalogInstanceResultV1 {
    if (diagnostics.length > 0) return { kind: "refused", diagnostics };
    if (
      (request.kind === "update" || request.kind === "assembly-update") &&
      request.append !== undefined
    ) {
      const lowered = appended(request);
      return "diagnostics" in lowered ? lowered : query(lowered);
    }
    if (request.kind === "list")
      return {
        kind: "listed",
        instances: found.map((tree) => ({
          id: tree.record.id,
          item: tree.record.item,
          name: tree.root.name,
          path: tree.root.path,
          status: status(tree),
          ...membership(tree.record),
        })),
      };
    if (request.kind === "assembly-list")
      return {
        kind: "assemblies",
        assemblies: [...assemblies.values()]
          .sort((a, b) => (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0))
          .map((held) => assemblyOf(held, request.recorded === true)),
      };
    if (request.kind === "assembly-remove") {
      const held = assemblies.get(request.id);
      if (held === undefined) return missingRecord(request.id);
      try {
        const set = assemblyRemovalSet(held, request.collections);
        return "kind" in set ? set : removal(set, request.edges);
      } catch (error) {
        return caught(error);
      }
    }
    if (
      request.kind === "assembly-read" ||
      request.kind === "assembly-update" ||
      request.kind === "assembly-detach"
    ) {
      const shape = request.kind === "assembly-update" ? assemblyShape(request) : undefined;
      if (shape !== undefined) return shape;
      const repair = request.kind === "assembly-update" ? request.repair : undefined;
      if (repair?.kind === "recreate" || repair?.kind === "replace")
        throw new TypeError(`${repair.kind} reads accepted history; plan it with plan()`);
      const held = assemblies.get(request.id);
      // Nothing stands in for a record no module holds: only releasing its members reads none.
      if (held === undefined)
        return request.kind === "assembly-detach"
          ? release(request.id, request.part)
          : missingRecord(request.id);
      if (request.kind === "assembly-read")
        return { kind: "assembly", assembly: assemblyOf(held, request.recorded === true) };
      if (request.kind === "assembly-detach") return detachAssembly(held, request.part);
      try {
        return repair?.kind === "skip"
          ? skip(held, repair.part)
          : updateAssembly(held, request, repair?.kind === "upgrade");
      } catch (error) {
        return caught(error);
      }
    }
    const tree = lookup(request.id);
    if ("kind" in tree) return tree;
    if (request.kind === "read")
      return {
        kind: "read",
        instance: {
          record: tree.record,
          root: { path: tree.root.path, name: tree.root.name },
          members: tree.members.map(({ key, use, path, name }) => ({ key, use, path, name })),
          status: status(tree),
          ...membership(tree.record),
        },
      };
    if (request.kind === "detach") return detach(tree);
    if (request.kind === "remove") {
      try {
        const set = instanceRemovalSet(tree, request.collections);
        return "kind" in set ? set : removal(set, request.edges);
      } catch (error) {
        return caught(error);
      }
    }
    try {
      return update(tree, request);
    } catch (error) {
      return caught(error);
    }
  }
  /** Any query; the `recreate` and `replace` assembly repairs read accepted history. */
  async function plan(request: CatalogInstanceQueryV1): Promise<CatalogInstanceResultV1> {
    const repair = request.kind === "assembly-update" ? request.repair : undefined;
    if (
      request.kind !== "assembly-update" ||
      request.append !== undefined ||
      (repair?.kind !== "recreate" && repair?.kind !== "replace")
    )
      return query(request);
    if (diagnostics.length > 0) return { kind: "refused", diagnostics };
    const shape = assemblyShape(request);
    if (shape !== undefined) return shape;
    const held = assemblies.get(request.id);
    try {
      if (repair.kind === "replace") return await restore(request.id, held);
      if (held === undefined) return missingRecord(request.id);
      return await recreate(held, request, repair.part);
    } catch (error) {
      return caught(error);
    }
  }
  /** Every declaration a template instance owns; refused, as a list is, when the markers do not verify. */
  function owned():
    | { readonly kind: "owned"; readonly declarations: readonly CatalogOwnedDeclarationV1[] }
    | Refused {
    if (diagnostics.length > 0) return { kind: "refused", diagnostics };
    return { kind: "owned", declarations: ownedDeclarationsOf(found) };
  }
  type Changes<K extends CatalogInstanceQueryV1["kind"]> = Omit<
    Extract<CatalogInstanceQueryV1, { readonly kind: K }>,
    "kind" | "id"
  >;
  return Object.freeze({
    query,
    plan,
    batch,
    batchRun,
    owned,
    linkPages,
    list: () => query({ kind: "list" }),
    read: (id: string) => query({ kind: "read", id }),
    update: (id: string, changes: Changes<"update"> = {}) =>
      query({ kind: "update", id, ...changes }),
    detach: (id: string) => query({ kind: "detach", id }),
    remove: (id: string, changes: Changes<"remove">) => query({ kind: "remove", id, ...changes }),
    removeAssembly: (id: string, changes: Changes<"assembly-remove">) =>
      query({ kind: "assembly-remove", id, ...changes }),
    rebind: (id: string, item: string) =>
      query({ kind: "update", id, repair: { kind: "rebind", item } }),
    /** The assemblies as their records store them (`recorded`). */
    assemblies: () => query({ kind: "assembly-list", recorded: true }),
    assembly: (id: string) => query({ kind: "assembly-read", id, recorded: true }),
    /** Async: the `recreate` and `replace` repairs read accepted history. */
    updateAssembly: (id: string, changes: Changes<"assembly-update"> = {}) =>
      plan({ kind: "assembly-update", id, ...changes }),
    detachAssembly: (id: string, part?: string) =>
      query({ kind: "assembly-detach", id, ...(part === undefined ? {} : { part }) }),
  });
}
