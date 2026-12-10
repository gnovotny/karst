/**
 * Attachment cost fixture: the reference workload, compiled by the
 * production compilers with `execution.attachmentHooks` off and on. Same recipe as
 * `ssr-hydration-boot.test.ts`: `admittedNativeClientInput` → `emitRevision` → native UI server
 * units → sealed UI plan, plus the real built client library.
 */
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type ClientRevisionHydrationV1,
  type RevisionManifest,
  type UiPlanV1,
} from "@karst/atlas";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  emitRevision,
} from "../../src/session-compile";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../../authoring/src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../../../authoring/src/project-derive";
import { prepareUiPlacementV1 } from "../../../authoring/src/ui-placement-projection";
import { sealEmittedUiPlanV1 } from "../../../authoring/src/ui-plan-emission";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

export const PROJECT_ID = `npr2_b3:${"a".repeat(32)}` as const;
export const RENDER_ID = "t";
export const ROWS = 1_000;

/**
 * 1,000 native `Row` instances. Each row has three native signals and a small nested store, all
 * registered through `_$origin`, two ordinary handlers, and exactly ten intrinsic `<td>` anchors whose
 * before/after positions inside the row's `<tr>` are the before/after placement cases. The harness reaches each
 * row's count setter through `globalThis.__rowSetters` (authored, identical in both arms).
 */
export const FIXTURE = `import { createSignal, createStore, For, onCleanup } from "solid-js";

type Item = { id: number; label: string };

const setters = new Map<number, (value: number) => void>();
(globalThis as unknown as { __rowSetters: typeof setters }).__rowSetters = setters;

export function Row(props: { row: Item }) {
  const [count, setCount] = createSignal(0);
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [meta, setMeta] = createStore({ tags: { kind: "row", rank: props.row.id % 7 }, notes: ["n"] });
  setters.set(props.row.id, setCount);
  onCleanup(() => setters.delete(props.row.id));
  return (
    <tr data-row={props.row.id}>
      <td>{props.row.id}</td>
      <td>{props.row.label}</td>
      <td>{count()}</td>
      <td>{editing() ? "editing" : "idle"}</td>
      <td>{draft()}</td>
      <td>{meta.tags.kind}</td>
      <td>{meta.tags.rank}</td>
      <td>{meta.notes.length}</td>
      <td class="edit" onClick={() => { setEditing(!editing()); setMeta((state) => { state.tags.rank = state.tags.rank + 1; }); }}>Edit</td>
      <td class="draft" onDblClick={() => setDraft(draft() + "x")}>Draft</td>
    </tr>
  );
}

export default function App() {
  const rows = Array.from({ length: ${ROWS} }, (_, id) => ({ id, label: "row " + id }));
  return (
    <table>
      <tbody>
        <For each={rows}>{(row) => <Row row={row} />}</For>
      </tbody>
    </table>
  );
}
`;

/**
 * `seq` names the roster's source head; the active rows' successor variants take later sequences
 * (default 0). The cold manifest is always an opening (seq 0); patches carry their own source target.
 */
export async function compileArm(source: string, attachmentHooks: boolean, seq = 0) {
  const sources = [{ path: "app/main.tsx", source }];
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "t04", activationId: "t04" },
  });
  const preparation = prepareUiPlacementV1(project);
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "t04",
    walEpoch: "e",
    seq,
    projectId: PROJECT_ID,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: PROJECT_ID,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
    attachmentHooks,
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = Object.assign(async () => ecosystem, { library });
  const emitted = await emitRevision(input.revision, builder);
  await attachNativeUiServerUnitsV1({
    revision: input.revision,
    owners: emitted.linkOwners,
    ecosystemBuilder: builder,
    ...(emitted.ecosystem === undefined ? {} : { ecosystem: emitted.ecosystem }),
  });
  const { browser, server } = await composeNativeUiEmissionV1({
    owners: emitted.linkOwners,
    entry: input.revision.entry,
    entryCarrier: input.revision.entryCarrier ?? input.revision.entry,
    sourceRoster,
    browser: emitted,
    runtimeSpecifier: "./runtime.js",
  });
  const artifact = sealEmittedUiPlanV1({
    preparation,
    sourceRoster,
    browser,
    server,
    nativeData: input.nativeSolidDataOperations!,
  });
  const plan = artifact.plan as UiPlanV1;
  const imageId = asReleaseImageId(emitted.cold.hash);
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "t04", walEpoch: "e", seq: 0, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    rosterId: sourceRoster.rosterId,
  });
  const manifest: RevisionManifest = {
    imageId,
    compilerExecutionId: emitted.cold.hash as `b3:${string}`,
    projectId: input.revision.projectId,
    library: [emitted.library, ...(emitted.ecosystem === undefined ? [] : [emitted.ecosystem])].map(
      (module) => ({ url: module.url, hash: module.hash }),
    ),
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.revision.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: null,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan: runtimeSignalPlanV1({
      revision: 1,
      sourceTarget,
      imageId,
      predecessorImageId: null,
      origins: emitted.signalFacts.origins.map((origin) => ({
        originId: origin.originId,
        declarationSlot: origin.declarationSlot,
        declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
        fingerprint: origin.fingerprint,
        transferable: origin.transferable,
        predecessor: { kind: "none" as const, reason: "unmatched-target" as const },
      })),
      links: emitted.signalFacts.links.map((link) => ({
        declarationSlot: link.declarationSlot,
        site: link.site,
        kind: link.kind,
        placement:
          link.placement.kind === "passed-children"
            ? { kind: "passed-children" as const, receiversSingleShot: false }
            : link.placement,
      })),
      untagged: [],
      moves: [],
    }),
  };
  const modules = new Map<string, Uint8Array>();
  for (const module of [
    emitted.cold,
    emitted.library,
    ...(emitted.ecosystem ? [emitted.ecosystem] : []),
    ...emitted.dynamicModules,
  ])
    modules.set(module.url, module.bytes);
  return { input, emitted, server, artifact, plan, manifest, modules, builder, sourceRoster, seq };
}
export type CompiledArm = Awaited<ReturnType<typeof compileArm>>;

export function hydrationOf(plan: UiPlanV1): ClientRevisionHydrationV1 {
  return {
    renderId: RENDER_ID,
    clientOnlySlots: plan.sites
      .filter((site) => site.initial === "client-only")
      .map((site) => site.client!.declarationSlot),
    derivedRegions: plan.regions
      .filter((region) => region.kind === "derived")
      .map((region) => ({
        declarationSlot: region.occurrence.declarationSlot,
        siteId: region.occurrence.siteId,
      })),
  };
}
