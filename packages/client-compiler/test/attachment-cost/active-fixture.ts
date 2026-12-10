/**
 * Active and rollback workload: the
 * reference workload with hooks on, two successor sources, and one attached program.
 *
 * - `V1` is the dormant fixture; `V2` changes one static attribute of `Row`'s body (a compatible body
 *   edit, so every row's body is swapped and native state continues by origin); `BROKEN` throws in
 *   the last row's body, so its reveal fails on the last row and restores the predecessor.
 * - Patches carry `Row`'s delta module from the production link of the successor, with
 *   the runtime signal plan preserving every fingerprinted origin, admitted by `admitPatchManifest`.
 *   The page applies them through the served library's `bootClientRevision.preparePatch`.
 * - The program replaces the row's Edit `onClick` and places a cell after it; its module-level
 *   `clicks` signal is per environment, so per row. Its operations come from the production contract
 *   derivation (`deriveAttachmentContractV1`) against each variant's compiled support tables; its
 *   client successor message from the test issuer that performs project-service's issuing steps
 *   (`fixtures/program-client-successor.ts`), one per client image.
 */
import {
  admitPatchManifest,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type AttachmentEntryV1,
  type PatchManifest,
  type SlotId,
} from "@karst/atlas";
import { deriveAttachmentContractV1 } from "../../src/compile/attachment-contract";
import { attachmentSupportFromTablesV1 } from "../../src/compile/attachment-support";
import { programClientSuccessorFor } from "../../../client-runtime/test/image/fixtures/program-client-successor";
import { FIXTURE, PROJECT_ID, ROWS, compileArm, type CompiledArm } from "./fixture";
import { linkedDelta } from "../linked-deltas";

const ROW_SLOT = "app/main.tsx#Row" as SlotId;
const V2 = FIXTURE.replace("<td>{count()}</td>", `<td class="v2">{count()}</td>`);
const BROKEN = FIXTURE.replace(
  "  setters.set(props.row.id, setCount);",
  `  if (props.row.id === ${ROWS - 1}) throw new TypeError("row ${ROWS - 1}");\n  setters.set(props.row.id, setCount);`,
);

const PROGRAM_ID = "row-edit";
const PROGRAM_PATH = `karst-programs/${PROGRAM_ID}/Main.tsx`;
const REVISION = `mpr1_b3:${"c".repeat(32)}` as const;
/**
 * The reference edit handler: per-row attachment state (`clicks`) plus a write to the row's native
 * `editing` cell; and a placed cell showing that state beside native state.
 */
const PROGRAM = `import { createSignal } from "solid-js";
const [clicks, setClicks] = createSignal(0);
export function Clicks(scope: { count: () => number }) {
  return <td class="attached">{"clicks " + clicks() + " of " + scope.count()}</td>;
}
export function edit(scope: { editing: () => boolean; setEditing: (value: boolean) => void }, event: Event) {
  setClicks(clicks() + 1);
  scope.setEditing(!scope.editing());
}
`;

/** Runtime signal plan of `successor`, preserving every fingerprinted origin from `predecessor`. */
function signalPlan(successor: CompiledArm, predecessor: CompiledArm, seq: number) {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { ...successor.manifest.sourceTarget!.head, seq },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    rosterId: successor.sourceRoster.rosterId,
  });
  const facts = successor.emitted.signalFacts;
  const plan = runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId: successor.manifest.imageId,
    predecessorImageId: predecessor.manifest.imageId,
    origins: facts.origins.map((origin) => ({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      // A null fingerprint never transfers.
      predecessor:
        origin.fingerprint === null
          ? { kind: "none" as const, reason: "unmatched-target" as const }
          : {
              kind: "preserved" as const,
              originId: origin.originId,
              declarationSlot: origin.declarationSlot,
            },
    })),
    links: facts.links.map((link) => ({
      declarationSlot: link.declarationSlot,
      site: link.site,
      kind: link.kind,
      placement:
        link.placement.kind === "passed-children"
          ? { kind: "passed-children" as const, receiversSingleShot: false }
          : link.placement,
    })),
    untagged: [],
    moves: successor.emitted.authoredSiteBindings
      .filter((binding) => binding.runtimePath.at(-1)?.kind === "for")
      .map((binding) => ({ from: binding.runtimePath, to: binding.runtimePath })),
  });
  return { plan, sourceTarget };
}

interface CompiledPatch {
  readonly name: string;
  readonly manifest: PatchManifest;
  /** The delta module(s) the page imports, by URL. */
  readonly modules: ReadonlyMap<string, Uint8Array>;
}

/**
 * The production patch from `predecessor` to `successor`: `Row`'s delta, admitted. `seq` is the
 * source head the patch's target names (a patch is never an opening, so never 0).
 */
async function patchBetween(
  name: string,
  predecessor: CompiledArm,
  successor: CompiledArm,
  seq: number,
): Promise<CompiledPatch> {
  const delta = await linkedDelta(successor.input.revision, successor.emitted, ROW_SLOT);
  const { plan, sourceTarget } = signalPlan(successor, predecessor, seq);
  const manifest = admitPatchManifest({
    imageId: successor.manifest.imageId,
    compilerExecutionId: successor.manifest.compilerExecutionId,
    projectId: PROJECT_ID,
    library: successor.manifest.library,
    cold: successor.manifest.cold,
    entry: successor.manifest.entry,
    ecosystemTouched: [],
    predecessorImageId: predecessor.manifest.imageId,
    deltas: [{ slot: ROW_SLOT, url: delta.url, hash: delta.hash }],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: successor.manifest.imageId,
      predecessorImageId: predecessor.manifest.imageId,
      bindings: successor.emitted.authoredSiteBindings.map((binding) => ({
        address: { rosterId: successor.sourceRoster.rosterId, ref: binding.ref },
        declarationSlot: binding.declarationSlot,
        runtimePath: binding.runtimePath,
      })),
      renames: [],
      disposals: [],
    }),
    signalPlan: plan,
  });
  return { name, manifest, modules: new Map([[delta.url, delta.bytes]]) };
}

/** The program's selection entry for `compiled`'s image: operations derived against its tables. */
function entryFor(compiled: CompiledArm): AttachmentEntryV1 {
  const tables = compiled.emitted.attachmentSupport!;
  const anchor = tables
    .get(ROW_SLOT)!
    .anchors.find((row) =>
      row.handlers.some((handler) => handler.event === "onClick" && "handler" in handler),
    )!.ref;
  const entry = (exportName: string) => ({ modulePath: PROGRAM_PATH, exportName });
  const derived = deriveAttachmentContractV1({
    modules: [{ path: PROGRAM_PATH, source: PROGRAM }],
    operations: [
      { kind: "insert-after", operationId: "clicks", priority: 10, anchor, entry: entry("Clicks") },
      {
        kind: "replace-handler",
        operationId: "edit",
        priority: 0,
        anchor,
        event: "onClick",
        entry: entry("edit"),
      },
    ],
    support: attachmentSupportFromTablesV1(tables),
  });
  if (derived.kind !== "derived")
    throw new Error(`contract refused: ${JSON.stringify(derived.refusals)}`);
  return Object.freeze({
    programId: PROGRAM_ID,
    revisionId: REVISION,
    compatibilityId: `mpc1_b3:${"b".repeat(32)}`,
    profile: { interpreter: "relaxed" as const, hostProfileId: "relaxed/v10" },
    host: derived.host,
    operations: derived.operations,
  });
}

/** The program's client successor message issued for `compiled`'s client image and served library. */
async function successorFor(compiled: CompiledArm): Promise<Uint8Array> {
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: PROGRAM_PATH,
    program: PROGRAM,
    image: compiled.manifest.imageId,
    libraryId: compiled.manifest.library[0]!.hash,
  });
  return bytes;
}

export interface ActiveWorkload {
  readonly v1: CompiledArm;
  readonly v2: CompiledArm;
  readonly broken: CompiledArm;
  /** By name: `v1-v2`, `v2-v1` (updates) and `v1-x`, `v2-x` (failing reveals). */
  readonly patches: ReadonlyMap<string, CompiledPatch>;
  readonly entries: ReadonlyMap<string, AttachmentEntryV1>;
  readonly successors: ReadonlyMap<string, Uint8Array>;
}

export async function compileActiveWorkload(): Promise<ActiveWorkload> {
  const [v1, v2, broken] = await Promise.all([
    compileArm(FIXTURE, true, 0),
    compileArm(V2, true, 1),
    compileArm(BROKEN, true, 2),
  ]);
  if (new Set([v1, v2, broken].map((arm) => arm.manifest.imageId)).size !== 3)
    throw new Error("variants share an image");
  const patches = new Map(
    (
      await Promise.all([
        patchBetween("v1-v2", v1, v2, 1),
        patchBetween("v2-v1", v2, v1, 3),
        patchBetween("v1-x", v1, broken, 2),
        patchBetween("v2-x", v2, broken, 2),
      ])
    ).map((patch) => [patch.name, patch] as const),
  );
  const entries = new Map(
    [v1, v2].map((arm) => [arm.manifest.imageId as string, entryFor(arm)] as const),
  );
  const successors = new Map(
    await Promise.all(
      [v1, v2].map(
        async (arm) => [arm.manifest.imageId as string, await successorFor(arm)] as const,
      ),
    ),
  );
  return { v1, v2, broken, patches, entries, successors };
}
