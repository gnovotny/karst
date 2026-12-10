/**
 * The REAL runtime signal plan supplier pipeline, as a reusable helper.
 *
 * One `revision()` call normalizes authored TSX, derives the project, derives
 * the authenticated roster, cold-compiles a real client image and materializes
 * the published module. `join()` supplies declaration pairs to the production
 * authored-site matcher and hands the result to the production
 * `deriveRuntimeSignalPlanV1`. Declaration pairs are fixture input; rosters,
 * compiled publications and runtime plans come from their production owners.
 *
 * Extracted from `runtime-signal-plan-join.test.ts` so `runtime-signal-seam.test.ts`
 * drives the same producers instead of standing in for them.
 */
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { expect } from "vitest";

import { normalizeProjectModules, type ProjectSource } from "@karst/nf-transform";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type CertifiedSourceTargetV1,
  type CurrentClientApplicationPlanV1,
  type DeclarationCorrespondence,
  type DirectAuthoredSiteTransitionRow,
  type FinalProjectHeadRefV2,
  type RuntimeSignalPlanV1,
  type SlotId,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { deriveProject } from "../src/project-derive";
import {
  clientRevisionClaimOwnerV1,
  materializeClientRevisionPublicationOwnerV1,
} from "../src/client-revision";
import { compileRevisionImage } from "../src/client-revision-with-ecosystem";
import {
  declarationCorrespondenceEvidenceV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
  savedKeptNodesV1,
} from "../src/project-revision-preparer";
import type { CorrespondenceHintV1 } from "../src/project-authoring-wire-contracts";
import type { ProjectKeptNodesV1 } from "../src/project-template-fill";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { normalizeProjectSourcesForDerive } from "../src/project-derive";
import { forEachChild, type NormNode } from "@karst/nf-core";
import {
  applyNfOperationsV1,
  type NfElementTargetV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import { deriveRuntimeSignalPlanV1 } from "../src/runtime-signal-plan-derivation";
// The production deriver, from the package that owns it. `project-authoring-host.ts` calls exactly
// this function beside `deriveRuntimeSignalPlanV1`; daemon tests already reach into
// `project-service/src` this way (`project-preparation-fixture.ts`).
import { deriveCurrentClientApplicationPlanV1 } from "../../project-service/src/current-client-application-plan.js";
import { clientEcosystemBuilderFixture } from "./fixtures";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

export const MODULE = "app/main.tsx";
export const ENTRY = `${MODULE}#App` as const;
export const IMAGE_A = asReleaseImageId(`b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
export const IMAGE_B = asReleaseImageId(`b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);
const IMAGE_C = asReleaseImageId(`b3:${"3".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

export interface Revision {
  readonly imageId: typeof IMAGE_A;
  readonly head: FinalProjectHeadRefV2;
  readonly roster: AuthoredSiteRoster;
  readonly derived: Awaited<ReturnType<typeof deriveProject>>;
  readonly publication: Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>> & {
    readonly cold: NonNullable<
      Awaited<ReturnType<typeof materializeClientRevisionPublicationOwnerV1>>["cold"]
    >;
  };
}

/**
 * One real revision: normalize, derive, roster, cold compile, publish.
 *
 * `clientEcosystemBuilderFixture` memoizes its own promise, so concurrent
 * callers share the one builder the compile authority is checked against.
 */
export async function revision(
  source: string,
  seq: 0 | 1 | 2,
  digit: string,
  builder?: Awaited<ReturnType<typeof clientEcosystemBuilderFixture>>,
): Promise<Revision> {
  const clientEcosystemBuilder = builder ?? (await clientEcosystemBuilderFixture());
  const sources: ProjectSource = [{ path: MODULE, source }];
  const head = Object.freeze({
    sessionId: "signal-join",
    walEpoch: "signal-join-v1",
    seq,
    projectId: `npr2_b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
  });
  const [project, derived] = await Promise.all([
    normalizeProjectModules([...sources], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
    deriveProject([...sources]),
  ]);
  const roster = deriveAuthenticatedAuthoredSiteRoster(derived, head);
  const manifest = await compileRevisionImage({
    project,
    projectId: "signal-join",
    authoredSiteRoster: roster,
    clientEcosystemBuilder,
    ports: { publish: async () => ({ imageId: [IMAGE_A, IMAGE_B, IMAGE_C][seq]! }) },
  });
  const owner = clientRevisionClaimOwnerV1(manifest);
  if (owner === undefined) throw new Error("client partition owner missing");
  const publication = await materializeClientRevisionPublicationOwnerV1(owner);
  if (publication.cold === undefined) throw new Error("CSR fixture requires a linked cold module");
  return {
    imageId: [IMAGE_A, IMAGE_B, IMAGE_C][seq]!,
    head,
    roster,
    derived,
    publication: publication as Revision["publication"],
  };
}

function sourceTargetOf(
  roster: AuthoredSiteRoster,
  correspondenceId?: `pci1_b3:${string}`,
): CertifiedSourceTargetV1 {
  return certifiedSourceTargetV1({
    revision: 1,
    head: roster.head,
    acceptedRevisionId: `apr2_b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    acceptedTransitionId: `apt3_b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    ...(correspondenceId === undefined ? {} : { correspondenceId }),
    rosterId: roster.rosterId,
  });
}

export interface Joined {
  readonly plan: RuntimeSignalPlanV1;
  /**
   * The successor's REAL runtime application plan, from the same certified transition.
   *
   * `project-authoring-host.ts` derives `applicationPlan` and `signalPlan` side by side from one
   * correspondence, and the installer consumes both together (the signal plan decides continuity
   * and its `moves` translate each captured predecessor chain forward, beside the application
   * plan's `renames`). Deriving
   * only one of them here would leave the runtime lane testing a pair the product never ships.
   */
  readonly applicationPlan: CurrentClientApplicationPlanV1;
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly authoredSites: readonly DirectAuthoredSiteTransitionRow[];
  readonly previousRoster: AuthoredSiteRoster;
  readonly correspondence: { readonly declarations: readonly DeclarationCorrespondence[] };
}

export const refKey = (ref: AuthoredSiteRef): string =>
  `${
    ref.container.kind === "module"
      ? `m:${ref.container.modulePath}`
      : `d:${ref.container.declaration.modulePath}#${ref.container.declaration.localName}`
  }/${ref.siteId}`;

/**
 * Declaration pairs come from the preparer's own pairing. The production authored-site matcher
 * pairs their sites, then the production plan derivers join those rows with the compiled
 * publications.
 */
export async function join(
  previous: Revision,
  current: Revision,
  /** The kept nodes of the NF operation batch that made `current` (`savedKeptNodesV1`). */
  keptNodes?: readonly ProjectKeptNodesV1[],
  /** Declaration hints the change carried, as a source change's `correspondence`. */
  hints?: readonly CorrespondenceHintV1[],
): Promise<Joined> {
  const heads = {
    previous: previous.derived,
    next: current.derived,
    previousHead: previous.head,
    nextHead: current.head,
  };
  const { rows: declarations, candidates } = declarationCorrespondenceEvidenceV1({
    ...heads,
    ...(hints === undefined ? {} : { hints }),
  });
  const prepared = await prepareDirectAuthoredSiteCorrespondenceV2({
    ...heads,
    carriedModulePaths: [],
    declarations,
    declarationCandidates: candidates,
    ...(keptNodes === undefined ? {} : { keptNodes }),
  });
  // The matcher derives its own rosters; the compiler was given ours. If the
  // two producers disagreed, the derivation would refuse the source target.
  expect(prepared.nextRoster.rosterId).toBe(current.roster.rosterId);
  const sourceTarget = sourceTargetOf(current.roster, prepared.correspondence.correspondenceId);
  return {
    sourceTarget,
    authoredSites: prepared.correspondence.authoredSites,
    previousRoster: prepared.previousRoster,
    correspondence: prepared.correspondence,
    applicationPlan: deriveCurrentClientApplicationPlanV1({
      sourceTarget,
      imageId: current.imageId,
      predecessorImageId: previous.imageId,
      current: current.publication,
      currentRoster: current.roster,
      previous: previous.publication,
      previousRoster: prepared.previousRoster,
      correspondence: prepared.correspondence,
    }),
    plan: deriveRuntimeSignalPlanV1({
      sourceTarget,
      imageId: current.imageId,
      predecessorImageId: previous.imageId,
      current: current.publication,
      currentRoster: current.roster,
      // The whole predecessor publication, as `project-authoring-host.ts` passes it:
      // `signalFacts` decides the origin pairs, `authoredSiteBindings` the chain moves.
      previous: previous.publication,
      previousRoster: prepared.previousRoster,
      correspondence: prepared.correspondence,
    }),
  };
}

/**
 * `source` after an NF operation batch, as the agent's and Helm's edits run it: the executor's text,
 * and the kept nodes the preparer keeps for `previous` to the revision of that text (`after`).
 */
export async function batchEdit(
  source: string,
  operations: (
    pick: (tag: string, index?: number) => NfElementTargetV1,
    node: (kind: string) => NfElementTargetV1,
  ) => NfOperationV1[],
): Promise<{
  readonly text: string;
  readonly kept: (previous: Revision, after: Revision) => readonly ProjectKeptNodesV1[] | undefined;
}> {
  const norm = await normalizeProjectSourcesForDerive([{ path: MODULE, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
  const find = (test: (node: NormNode) => boolean, index: number): NfElementTargetV1 => {
    const found: { id: string; occurrence: number[] }[] = [];
    const visit = (node: NormNode, occurrence: number[]): void => {
      if (test(node)) found.push({ id: node.id, occurrence });
      forEachChild(node, (child, at) => visit(child, [...occurrence, at]));
    };
    visit(norm.files[0]!.nf as NormNode, []);
    return { kind: "node", path: MODULE, ...found[index]! };
  };
  /** The `index`th element of `tag`, or the first NF node of `kind`, in source order. */
  const pick = (tag: string, index = 0) =>
    find((node) => node.kind === "Element" && node.atoms[0] === tag, index);
  const node = (kind: string) => find((at) => at.kind === kind, 0);
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: norm.files,
    operations: operations(pick, node),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const changed = outcome.changed[0]!;
  const nfId = (revision: Revision) => (path: string) =>
    revision.derived.files.find((file) => file.path === path)?.module.nf.id;
  return {
    text: changed.text,
    kept: (previous, after) =>
      savedKeptNodesV1(
        [{ path: changed.path, root: changed.file.nf.id, kept: changed.kept ?? [] }],
        nfId(previous),
        nfId(after),
      ),
  };
}

export function coldPlan(current: Revision): RuntimeSignalPlanV1 {
  return deriveRuntimeSignalPlanV1({
    sourceTarget: sourceTargetOf(current.roster),
    imageId: current.imageId,
    predecessorImageId: null,
    current: current.publication,
    currentRoster: current.roster,
  });
}

/** `origins` is keyed by (slot, originId); `originId` alone repeats across slots. */
export const originAt = (plan: RuntimeSignalPlanV1, slot: SlotId) =>
  plan.origins.filter((row) => row.declarationSlot === slot);

export const rowFor = (
  rows: readonly DirectAuthoredSiteTransitionRow[],
  side: "previous" | "next",
  ref: AuthoredSiteRef,
): DirectAuthoredSiteTransitionRow | undefined =>
  rows.find(
    (row) =>
      side in row &&
      refKey((row as { previous?: AuthoredSiteRef; next?: AuthoredSiteRef })[side]!) ===
        refKey(ref),
  );
