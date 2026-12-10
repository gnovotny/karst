/**
 * The inputs of the application projection at one observed basis.
 * The coordinator builds them in one queued turn
 * (`applicationProjectionInputs`); the derivation takes them as data.
 */
import type { NormProject } from "@karst/nf-transform";
import {
  projectCollectionShapeV1,
  type CollectionView,
} from "@karst/authoring/project-collection-typings";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type {
  SourceTargetBasisV1,
  SourceTargetDraftV1,
} from "@karst/authoring-surface/source-target-contract";
import type {
  CatalogAssemblyV1,
  CatalogInstanceSummaryV1,
  CatalogOwnedDeclarationV1,
} from "./catalog-instance.js";
import type { SourceTargetSnapshotV1 } from "./source-target-authoring.js";

/** One collection the accepted NF declares: where it is declared and its projected view. */
export interface ApplicationProjectionCollectionV1 {
  readonly name: string;
  /** Its module, its statement index there, and its binding when it has one. */
  readonly declaration: { readonly path: string; readonly index: number; readonly name?: string };
  /** Fields, relations and descriptors, as `projectShape` projects them. */
  readonly view: CollectionView;
}

/**
 * The `routing` of a snapshot's accepted revision: a program's saved execution, a project's
 * `previewExecution` (its only one). Absent without `routing`.
 */
export const snapshotRoutingV1 = (snapshot: SourceTargetSnapshotV1) =>
  (snapshot.execution ?? snapshot.previewExecution)?.admissionConfiguration.routing;

/** What one catalog session at the basis reads; ownership and instance placement only. */
export interface ApplicationProjectionCatalogV1 {
  /** Every declaration a template instance owns, roots and members (`ownedDeclarations()`). */
  readonly owned: readonly CatalogOwnedDeclarationV1[];
  /** The template instance list rows (`instances({kind: "list"})`). */
  readonly instances: readonly CatalogInstanceSummaryV1[];
  /** The assemblies (`instances({kind: "assembly-list"})`). */
  readonly assemblies: readonly CatalogAssemblyV1[];
}

interface ApplicationProjectionInputsV1 {
  /**
   * The observed accepted snapshot every other input is read at: files, context, NF, roster,
   * comments and file pages. `targetSourceFactsV1(snapshot)` builds its source facts.
   */
  readonly snapshot: SourceTargetSnapshotV1;
  /** The conversation's draft facts, always clean; absent for an accepted peek. */
  readonly draft?: SourceTargetDraftV1;
  /** The collections `snapshot.norm` declares, in module order. Present without a catalog. */
  readonly collections: readonly ApplicationProjectionCollectionV1[];
  /** Absent without catalog templates: no `generated-by`, no assemblies. */
  readonly catalog?: ApplicationProjectionCatalogV1;
}

/**
 * `reused`: the caller's `reuse` accepted the observed basis, so nothing was built. `refused`: a
 * dirty draft (KST_WORKING_DRAFT_PENDING), a snapshot without source facts, or the catalog session's own coded
 * refusal (a head no longer current is KST_SOURCE_TARGET_STALE).
 */
export type ApplicationProjectionInputsResultV1 =
  | { readonly kind: "inputs"; readonly inputs: ApplicationProjectionInputsV1 }
  | {
      readonly kind: "reused";
      readonly basis: SourceTargetBasisV1;
      readonly draft?: SourceTargetDraftV1;
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] };

/** A conversation's attachment, or the accepted head without one. */
export type ApplicationProjectionReaderV1 = { readonly attachmentKey: string } | "accepted";

/** The collections `norm` declares, from the canonical reader; no markers or catalog. */
export function applicationProjectionCollectionsV1(
  norm: Pick<NormProject, "files">,
): readonly ApplicationProjectionCollectionV1[] {
  const { declarations, projection } = projectCollectionShapeV1(norm);
  return declarations.map(({ path, index, binding, statement }) => {
    const view = projection.collectionFacts.collections[statement.name];
    if (view === undefined)
      throw new TypeError(`collection ${statement.name} has no projected view`);
    return {
      name: statement.name,
      declaration: { path, index, ...(binding === undefined ? {} : { name: binding }) },
      view,
    };
  });
}
