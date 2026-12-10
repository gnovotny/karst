import { attachmentSupportFromTablesV1 } from "../../client-compiler/src/compile/attachment-support";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  assemblyMarker,
  FIXTURE_CATALOG_RECORDS,
  instanceMarker,
  fixtureCatalogRecordRows,
} from "./catalog-record-fixture.js";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { authenticatedSourceCommentsOf, type NormFile } from "@karst/nf-transform";
import { catalogRecordDigestsInTextV1, type NormNode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { Attr, Element, NumLit, StrLit } from "@karst/nf-core/nodes";
import { asReleaseImageId, programAuthoredSiteRosterV1 } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRows } from "@karst/authoring/program-admission";
import type { SourceInvocationKeyV1 } from "@karst/authoring/project-history-metadata";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import {
  ownSourceTargetV1,
  type SourceTargetBasisV1,
  type SourceTargetV1,
} from "@karst/authoring-surface/source-target-contract";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import {
  createSourceTargetToolSurfaceV1,
  type SourceTargetScopeV1,
} from "@karst/authoring-surface/source-target-tools";
import { parsePatchEnvelopeV1 } from "@karst/authoring-surface/patch-envelope-v1";
import { conversationTargetScope, projectChatTargetScope } from "../src/agent-composition.js";
import { NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1 } from "../src/conversation-policy.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetQueueV1,
  prepareSourceTargetCandidateV1,
  PROGRAM_METADATA_REFUSAL,
  createFsSourceTargetAuthoringBackingV1,
  SourceTargetBasisGoneErrorV1,
  ownSourceTargetAuthoringStateV1,
  SOURCE_TARGET_AUTHORING_STATE_CODEC_V2,
  sourceTargetAuthoringKeyV1,
  type SourceTargetAdapterV1,
  type SourceTargetAuthoringBackingV1,
  type SourceTargetPreviewCandidateRequestV1,
  type SourceTargetSaveOutcomeV1,
} from "../src/source-target-authoring.js";
import {
  createProgramSourceTargetAdapterV1,
  programObservationCurrentBasisV1,
} from "../src/program-source-target.js";
import { programActivationRecordV1 } from "../src/program-activation-record.js";
import {
  createSourceTargetToolHostV1,
  type SourceTargetOwnerV1,
} from "../src/source-target-tool-host.js";
import { confirmHelmOperationV1 } from "../src/project-patch-control.js";
import { programMaterialCodecV1, normalizeProgramSourcesV1 } from "../src/program-assembly.js";
import {
  createProgramService,
  type LoadedAcceptedOccurrence,
  type ProgramServicePorts,
} from "../src/program-service.js";
import { MemoryProgramStore } from "../src/program-store.js";
import { createProgramIds } from "../src/program-ids.js";
import {
  ProgramGenerationStoreError,
  type ProgramGenerationRecord,
} from "../src/program-generation-store.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import { createProgramSaver } from "../src/program-save.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { SourceTargetNfEditV1 } from "@karst/authoring-surface/source-target-contract";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { programClassifierCatalog } from "./helpers/classifier-catalog.js";
import { serverInterpreterEnvironmentModulePath } from "@karst/app-host/publication";
import { templateProgramDependencies } from "./helpers/template-program-dependencies.js";
import {
  encodeAtomicEnvelope,
  nodeAtomicFileSystem,
  slotCodec,
  type AtomicEnvelopeStoreOptions,
  type AtomicFileSystem,
} from "../src/atomic-store.js";
import type { WorkingStateSetAside } from "../src/working-state.js";
import { routingHarness, routingInvocation } from "./helpers/application-write-routing.js";
import {
  sourceCallInputKeyV1,
  type SourceTargetCallSessionV1,
} from "../src/source-target-call-session.js";
import { offerCallStep } from "./helpers/scripted-call-sessions.js";

const UTF8 = new TextEncoder();
const PATH = "karst-programs/demo/Main.tsx";
const SOURCE = 'export function Card() { return <p title="old">Hello</p>; }\n';
const target = { kind: "program" as const, programId: "demo" };
const createBasis: SourceTargetBasisV1 = { kind: "program", intent: "create", head: null };
const selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
};
const invocation = (index: number) => `ati1_b3:${index.toString(16).padStart(32, "0")}` as const;
const context = (index: number) => ({
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: invocation(index),
  attachment: { revision: 1 as const, client: "other" as const, key: "conversation" },
});
const ROSTER = `b3:${"c".repeat(32)}` as const;
// A new project's client packages (`cli/src/create-templates.ts`): the catalog views load through Router queries.
const CATALOG_CLIENT_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
]);
function harness(
  backing: SourceTargetAuthoringBackingV1 = createMemorySourceTargetAuthoringBackingV1(),
  attachments?: ProgramServicePorts["attachments"],
  options: {
    readonly ephemeral?: boolean;
    readonly templates?: boolean;
    /** The project provides what a library template's code imports. */ readonly catalogHost?: boolean;
    /** Auth enabled: the stores admit `user` programs. */
    readonly admitUserScope?: boolean;
  } = {},
) {
  let app = [
    {
      path: "src/app.tsx",
      kind: "module" as const,
      bytes: UTF8.encode(
        "export function App() { return <main />; }\nexport function Badge() { return <b>Badge</b>; }\n",
      ),
    },
  ];
  let currentSelector = selector;
  let configuration = {
    defaultExecutor: { client: "esm" as const, server: "esm" as const },
    interpreterProfile: "relaxed" as "relaxed" | "strict",
    ssr: false,
    candidateDiscoveryMode: "nf" as const,
    ...(attachments === undefined ? {} : { attachmentHooks: true as const }),
  };
  const configurations = new Map([[selector.acceptedRecordId, configuration]]);
  const applicationSources = new Map([[selector.acceptedRecordId, app]]);
  const load = async (at: typeof selector) =>
    ({
      kind: "loaded",
      value: {
        ...at,
        admissionConfiguration: configurations.get(at.acceptedRecordId),
        authoredSites: { rosterId: ROSTER },
      },
      material: { source: { revision: 1, files: applicationSources.get(at.acceptedRecordId) } },
      work: {},
    }) as never;
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...currentSelector }) as never,
    loadAcceptedRevision: load,
  } satisfies ProgramServicePorts["history"];
  async function configure(
    interpreterProfile: "relaxed" | "strict",
    ssr: boolean,
  ): Promise<LoadedAcceptedOccurrence> {
    const generation = configurations.size + 1;
    currentSelector = {
      acceptedRevisionId:
        `apr2_b3:${generation.toString(16).padStart(32, "0")}` as typeof selector.acceptedRevisionId,
      acceptedRecordId:
        `aprr3_b3:${generation.toString(16).padStart(32, "0")}` as typeof selector.acceptedRecordId,
    };
    configuration = { ...configuration, interpreterProfile, ssr };
    configurations.set(currentSelector.acceptedRecordId, configuration);
    applicationSources.set(currentSelector.acceptedRecordId, app);
    return load(currentSelector);
  }
  const store = new MemoryProgramStore({
    projectId: "local-app:target-authoring" as never,
    material: programMaterialCodecV1(),
    admitUserScope: options.admitUserScope === true,
  });
  // `ephemeral`: `demo` is a live, host-minted ephemeral program held by the service's own memory
  // store; `store` stands for the durable store and must stay empty.
  // Generation records hold only the markers an unnamed ephemeral create writes.
  const markers = new Map<string, ProgramGenerationRecord>();
  const lifetimes = createProgramLifetimes({
    durable: store,
    marked: (id) => ids.ephemeral(id),
  });
  const ids = createProgramIds({
    lifetimes,
    durable: store,
    generation: {
      open: async (id) => markers.get(id),
      mark: async (programId, marker, options) => {
        const current = markers.get(programId);
        if (current !== undefined && options?.appendInvocations !== true) {
          throw new ProgramGenerationStoreError("conflict", "marker exists", { programId });
        }
        const record: ProgramGenerationRecord = {
          programId,
          reservation: null,
          conversation: null,
          creatingConversation: null,
          run: null,
          ...current,
          marker,
          version: (current?.version ?? 0) + 1,
        };
        markers.set(programId, record);
        return record;
      },
    },
  });
  ids.recover([]);
  if (options.ephemeral === true)
    ids.marked("demo" as never, { persistence: "ephemeral", invocation: null });
  /** A program service over the harness's store and ports; a second one stands for a restart. */
  const createService = () =>
    createProgramService({
      ids: options.ephemeral === true ? ids : permissiveProgramIdsForTest,
      store,
      history,
      dependencies: async () =>
        options.catalogHost === true
          ? templateProgramDependencies(CATALOG_CLIENT_PACKAGES)
          : { dependsOn: () => false },
      ...(options.catalogHost === true
        ? {
            hostAuthority: async () => ({
              clientLibraryId: `b3:${"c".repeat(32)}`,
              clientEcosystem: new Map([
                ["karst/catalog", `b3:${"d".repeat(32)}`],
                ["@solidjs/router", `b3:${"e".repeat(32)}`],
                ["karst/reactive-data", `b3:${"f".repeat(32)}`],
              ]),
              serverModules: {
                [serverInterpreterEnvironmentModulePath("karst/db")]:
                  "export const find = 1; export const findById = 1; export const count = 1; export const create = 1; export const update = 1; export const updateMany = 1; export const remove = 1;\n",
                [serverInterpreterEnvironmentModulePath("karst/auth")]:
                  "export const currentUser = 1;\n",
                // Every server image publishes the catalog helpers' bridge.
                [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
                  "export const filterBarWhere = 1;\n",
              },
            }),
          }
        : {}),
      ...(attachments === undefined ? {} : { attachments }),
      ...(options.templates === true
        ? {
            templates: {
              library: libraryTemplateRecords(),
              serving: createProjectCatalogServing().servingProjection,
              catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
            },
          }
        : {}),
    });
  const service = createService();
  lifetimes.teardown("service", (change) => service.programEnded(change.programId));
  const discardEmpty = (programId: Parameters<typeof ids.exclusive>[0]) =>
    ids.exclusive(programId, async () => {
      if (
        service.persistence(programId) !== "ephemeral" ||
        service.saveUncertain(programId) ||
        (await service.open(programId)) !== null
      )
        return false;
      return lifetimes.discardUnsettled(programId);
    });
  const adapter = () => createProgramSourceTargetAdapterV1({ programId: "demo", service, history });
  // One target FIFO for every coordinator the harness starts, as the runtime shares one.
  const queue = createSourceTargetQueueV1();
  const start = (port: SourceTargetAdapterV1 = adapter()) => {
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter: port,
      backing,
      queue,
    });
    const host = createSourceTargetToolHostV1({ owner: () => ({ adapter: port, coordinator }) });
    return { coordinator, port, host, surface: createSourceTargetToolSurfaceV1({ host }) };
  };
  async function replaceApplication(source: string) {
    app = [{ path: "src/app.tsx", kind: "module", bytes: UTF8.encode(source) }];
    return configure(configuration.interpreterProfile, configuration.ssr);
  }
  /** A tool surface whose owners are made per target and that mints unnamed ephemeral creates. */
  function minting(
    decorate: (port: SourceTargetAdapterV1, selected: SourceTargetV1) => SourceTargetAdapterV1 = (
      port,
    ) => port,
    beforeDiscard?: () => void,
    ephemeralOwner?: () => string | null,
    scope?: SourceTargetScopeV1,
  ) {
    const owners = new Map<string, SourceTargetOwnerV1>();
    const owner = (selected: SourceTargetV1): SourceTargetOwnerV1 => {
      if (selected.kind !== "program") throw new Error("Program targets only");
      const existing = owners.get(selected.programId);
      if (existing !== undefined) return existing;
      const port = decorate(
        createProgramSourceTargetAdapterV1({ programId: selected.programId, service, history }),
        selected,
      );
      const made = {
        adapter: port,
        coordinator: createSourceTargetAuthoringCoordinatorV1({
          target: selected,
          adapter: port,
          backing: createMemorySourceTargetAuthoringBackingV1(),
          queue,
        }),
      };
      owners.set(selected.programId, made);
      return made;
    };
    return createSourceTargetToolSurfaceV1({
      host: createSourceTargetToolHostV1({
        owner,
        createEphemeral: (request) => ids.createMarked(request),
        ...(ephemeralOwner === undefined ? {} : { ephemeralOwner }),
        discardEmptyEphemeral: (programId) => {
          beforeDiscard?.();
          return discardEmpty(programId);
        },
      }),
      ...(scope === undefined ? {} : { scope }),
    });
  }
  return {
    ...start(),
    start,
    service,
    createService,
    store,
    history,
    lifetimes,
    ids,
    markers,
    minting,
    backing,
    adapter,
    replaceApplication,
    queue,
    discardEmpty,
  };
}
/** The module count of each project normalization `run` makes (the work sink's per-call amount). */
async function normalizationsOf(run: () => Promise<unknown>): Promise<number[]> {
  const calls: number[] = [];
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  global.__karstWorkSinkV1 = {
    count: (name: string, amount = 1) => {
      if (name === "nf.normalize-project.modules") calls.push(amount);
    },
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await run();
  } finally {
    global.__karstWorkSinkV1 = previous;
  }
  return calls;
}
/** Inspect candidate data while its actual preparation is owned, then release it. */
function inspectCandidate(
  coordinator: ReturnType<typeof harness>["coordinator"],
  request: SourceTargetPreviewCandidateRequestV1,
) {
  return coordinator.withPreparedCandidate(request, async (preview) =>
    preview.kind === "prepared"
      ? { kind: "candidate" as const, candidate: preview.candidate, draft: preview.draft }
      : preview,
  );
}
/** The whole result; the model's text omits its envelope. */
/** An `application_write` request of one entry, which a program or a dirty draft runs on the catalog path. */
const one = (entry: object, extra: object = {}) => ({ operations: [entry], ...extra });
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;
const replacement = (oldText: string, newText: string) => ({
  files: [{ kind: "replace", path: PATH, replacements: [{ oldText, newText }] }],
});
async function create(h: ReturnType<typeof harness>, id = 1) {
  const result = await h.coordinator.mutate({
    invocationId: invocation(id),
    attachmentKey: "conversation",
    basis: createBasis,
    adapter: SOURCE_EDIT_ADAPTER_V2,
    request: { files: [{ kind: "write", path: PATH, source: SOURCE }] },
  });
  expect(result.status, JSON.stringify(result)).toBe("saved");
  return result.savedBasis!;
}

describe("standard source target drafts and durable saved heads", () => {
  it("advances an omitted basis through saves, restart and exact retries without intervening reads", async () => {
    const h = harness();
    const first = unwrap(
      await h.surface.call(
        "source_edit",
        { target, files: [{ kind: "write", path: PATH, source: SOURCE }] },
        context(1),
      ),
    );
    expect(first.status).toBe("saved");
    const request = { target, ...replacement("Hello", "Second") };
    const second = unwrap(await h.surface.call("source_edit", request, context(2)));
    expect(second.status, JSON.stringify(second)).toBe("saved");
    const restarted = h.start();
    expect(unwrap(await restarted.surface.call("source_edit", request, context(2)))).toEqual(
      second,
    );
    const third = unwrap(
      await restarted.surface.call(
        "source_edit",
        { target, ...replacement("Second", "Third") },
        context(3),
      ),
    );
    expect(third.status, JSON.stringify(third)).toBe("saved");
    expect(unwrap(await restarted.surface.call("source_edit", request, context(2)))).toEqual(
      second,
    );
    const fourth = unwrap(
      await restarted.surface.call(
        "source_edit",
        { target, ...replacement("Third", "Fourth") },
        context(4),
      ),
    );
    expect(fourth.status).toBe("saved");
    expect(await h.service.history("demo")).toHaveLength(4);
    expect((await h.service.open("demo"))!.head.material.modules[0]!.source).toContain("Fourth");
  });

  it.each([false, true])(
    "refuses omitted stale basis after restart and retains pending work (dirty: %s)",
    async (dirty) => {
      const h = harness();
      await create(h);
      if (dirty) {
        expect(
          unwrap(
            await h.surface.call(
              "source_edit",
              { target, ...replacement('title="old"', "title={}") },
              context(2),
            ),
          ),
        ).toMatchObject({ status: "drafted", draft: { dirty: true } });
      }
      const otherContext = {
        ...context(3),
        attachment: { ...context(3).attachment, key: "other" },
      };
      expect(
        unwrap(
          await h.surface.call(
            "source_edit",
            { target, ...replacement("Hello", "Other") },
            otherContext,
          ),
        ).status,
      ).toBe("saved");
      const restarted = h.start();
      const stale = unwrap(
        await restarted.surface.call(
          "source_edit",
          { target, ...replacement("Other", "Overwritten") },
          context(4),
        ),
      );
      expect(stale).toMatchObject({
        status: "refused",
        diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
      });
      expect((await h.service.open("demo"))!.head.material.modules[0]!.source).toContain("Other");
      if (dirty) {
        const retained = await restarted.coordinator.observe("conversation");
        expect(retained.draft).toMatchObject({ dirty: true, invalidated: true });
        expect(retained.files[0]!.source).toContain("title={}");
        expect(
          unwrap(await restarted.surface.call("discard_draft", { target }, context(5))).status,
        ).toBe("discarded");
      } else {
        expect(
          unwrap(
            await restarted.surface.call(
              "source_read",
              { target, selections: [{ path: PATH }] },
              context(5),
            ),
          ).rows[0].text,
        ).toContain("Other");
      }
      expect(
        unwrap(
          await restarted.surface.call(
            "source_edit",
            { target, ...replacement("Other", "Merged") },
            context(6),
          ),
        ).status,
      ).toBe("saved");
      expect((await h.service.open("demo"))!.head.material.modules[0]!.source).toContain("Merged");
    },
  );

  it("reads suspended saved source and repairs a removed application export against the current app", async () => {
    const h = harness();
    const source =
      'import { Badge } from "../../src/app";\nexport function Card() { return <Badge />; }\n';
    const initial = await h.coordinator.mutate({
      invocationId: invocation(80),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source }] },
    });
    expect(initial.status, JSON.stringify(initial)).toBe("saved");
    await h.replaceApplication(
      "export function App() { return <main />; }\nexport function Tag() { return <b>Tag</b>; }\n",
    );
    const read = unwrap(
      await h.surface.call("source_read", { target, selections: [{ path: PATH }] }, context(81)),
    );
    expect(read.outcome, JSON.stringify(read)).toBe("read");
    expect(read.rows[0].text).toContain("Badge");
    const observation = await h.coordinator.observe("conversation");
    expect(observation.context.find((file) => file.path === "src/app.tsx")!.source).toContain(
      "function Tag",
    );
    expect(await h.service.history("demo")).toHaveLength(1);
    await h.replaceApplication(
      "export function App() { return <main>Updated</main>; }\nexport function Tag() { return <b>New tag</b>; }\n",
    );
    expect(
      unwrap(
        await h.surface.call("source_read", { target, selections: [{ path: PATH }] }, context(88)),
      ),
    ).toMatchObject({ outcome: "read", rows: [{ text: expect.stringContaining("Badge") }] });
    const second = await h.coordinator.observe("conversation");
    expect(second.context.find((file) => file.path === "src/app.tsx")!.source).toContain("New tag");
    expect(second.roster.rosterId).toBe(observation.roster.rosterId);
    const repaired = await h.coordinator.mutate({
      invocationId: invocation(83),
      attachmentKey: "conversation",
      basis: initial.savedBasis!,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: PATH,
            replacements: [
              { oldText: "{ Badge }", newText: "{ Tag }" },
              { oldText: "<Badge />", newText: "<Tag />" },
            ],
          },
        ],
      },
    });
    expect(repaired.status, JSON.stringify(repaired)).toBe("saved");
    const saved = (await h.service.open("demo"))!.head;
    expect(saved.admittedAgainst).not.toEqual(selector);
    expect(saved.material.externalLinks[0]).toMatchObject({
      exportName: "Tag",
      targetModulePath: "src/app.tsx",
    });
    expect(await h.service.history("demo")).toHaveLength(2);
  });
  it("uses a real null program create basis, saves canonical source, and returns no project head", async () => {
    const h = harness();
    const empty = await h.coordinator.observe("conversation");
    expect(empty.basis).toEqual(createBasis);
    expect(empty.roster).toMatchObject({
      revision: 2,
      basis: { revisionId: null, programId: "demo" },
    });
    expect(empty.roster).not.toHaveProperty("head");
    const basis = await create(h);
    const observed = await h.coordinator.observe("conversation");
    expect(observed.basis).toEqual(basis);
    expect(observed.files).toEqual(
      (await h.service.open("demo"))!.head.material.modules.map(({ path, source }) => ({
        path,
        source,
      })),
    );
    expect(observed.roster).toMatchObject({
      basis: { revisionId: basis.kind === "program" ? basis.head : null },
    });
  });

  it("creates durably through an unnamed target named from its root slug, and refuses a second create of that ID", async () => {
    const h = harness();
    const unnamed = { kind: "program" };
    const created = unwrap(
      await h.surface.call(
        "source_edit",
        {
          target: unnamed,
          basis: createBasis,
          files: [{ kind: "write", path: PATH, source: SOURCE }],
        },
        context(1),
      ),
    );
    expect(created, JSON.stringify(created)).toMatchObject({
      status: "saved",
      target,
      persistence: "durable",
    });
    expect(created).not.toHaveProperty("rebasedRoot");
    expect((await h.service.open("demo"))!.head.revisionId).toBe(created.savedBasis.head);
    const again = unwrap(
      await h.surface.call(
        "source_edit",
        {
          target: unnamed,
          basis: createBasis,
          files: [{ kind: "write", path: PATH, source: SOURCE.replace("Hello", "Again") }],
        },
        context(2),
      ),
    );
    expect(again, JSON.stringify(again)).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: {
            params: { reason: "exists", programId: "demo", currentHead: created.savedBasis.head },
          },
        },
      ],
    });
    expect((await h.service.open("demo"))!.head.revisionId).toBe(created.savedBasis.head);
  });

  // A warm program source edit observes its saved basis from the service's
  // held NF, so only the edited module normalizes. A restart normalizes the saved modules once.
  it("normalizes only the edited module on a warm edit, and the saved modules once after a restart", async () => {
    const h = harness();
    const paths = ["Main", "A", "B", "C", "D"].map((name) => `karst-programs/demo/${name}.tsx`);
    const created = await h.coordinator.mutate({
      invocationId: invocation(120),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: paths.map((path, index) => ({
          kind: "write",
          path,
          source:
            index === 0
              ? SOURCE
              : `export function Part${index}() { return <p>Part ${index}</p>; }\n`,
        })),
      },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    let edited: unknown;
    const warm = await normalizationsOf(async () => {
      edited = unwrap(
        await h.surface.call(
          "source_edit",
          { target, ...replacement("Hello", "Warm") },
          context(121),
        ),
      );
    });
    expect(edited).toMatchObject({ status: "saved" });
    // Each normalization holds the edited module alone: neither observation renormalizes the
    // application or the four unchanged modules.
    expect(warm.length).toBeGreaterThan(0);
    expect(
      warm.every((modules) => modules === 1),
      JSON.stringify(warm),
    ).toBe(true);
    const observed = await h.coordinator.observe("conversation");
    expect(await normalizationsOf(() => h.coordinator.observe("conversation"))).toEqual([]);
    // The held NF observes what normalizing the whole observed context observes.
    const full = await normalizeProgramSourcesV1(
      observed.context,
      NO_CATALOG_RECORDS_V1,
      new Set(paths),
    );
    const { basis } = observed.roster as ReturnType<typeof programAuthoredSiteRosterV1>;
    expect(observed.roster).toEqual(
      programAuthoredSiteRosterV1({ basis, rows: deriveAuthenticatedAuthoredSiteRows(full) }),
    );
    expect(observed.comments).toEqual(
      full.files.map((file) => authenticatedSourceCommentsOf(file)),
    );
    // A restarted service holds no NF: one bounded normalization of the saved modules, then warm.
    const restarted = createProgramService({
      ids: permissiveProgramIdsForTest,
      store: h.store,
      history: h.history,
      dependencies: async () => ({ dependsOn: () => false }),
    });
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      backing: h.backing,
      queue: h.queue,
      adapter: createProgramSourceTargetAdapterV1({
        programId: "demo",
        service: restarted,
        history: h.history,
      }),
    });
    let cold: Awaited<ReturnType<typeof coordinator.observe>> | undefined;
    expect(
      await normalizationsOf(async () => {
        cold = await coordinator.observe("conversation");
      }),
    ).toEqual([1, paths.length]);
    expect(await normalizationsOf(() => coordinator.observe("conversation"))).toEqual([]);
    expect(cold!.roster).toEqual(observed.roster);
    expect(cold!.comments).toEqual(observed.comments);
  });

  it("purely assesses Source Edit with genuine qualified program material and no draft or invocation writes", async () => {
    const h = harness();
    const basis = await create(h);
    const before = await h.backing.read();
    const head = (await h.service.open("demo"))!.head;
    const literal = unwrap(
      await h.surface.call(
        "source_edit",
        {
          dryRun: true,
          target,
          basis,
          ...replacement('title="old"', 'title="proposed"'),
        },
        context(91),
      ),
    );
    expect(literal.outcome, JSON.stringify(literal)).toBe("previewed");
    expect(literal.assessment).toMatchObject({
      kind: "program-qualification",
      outcome: "qualified",
      admittedAgainst: selector,
    });
    expect(literal.sourcePreview.items).toHaveLength(1);
    expect(literal.sourcePreview.items[0].after).toContain('title="proposed"');
    expect(literal).not.toHaveProperty("acceptedHead");
    expect(await h.backing.read()).toEqual(before);
    expect((await h.service.open("demo"))!.head).toEqual(head);
    expect(await h.service.history("demo")).toHaveLength(1);
    expect(await h.coordinator.recover(invocation(91))).toBeNull();
  });

  describe("dryRun on apply_patch and source_edit", () => {
    const sourceLine = SOURCE.trimEnd();
    const patchTo = (title: string) =>
      `*** Begin Patch\n*** Update File: ${PATH}\n@@\n-${sourceLine}\n+${sourceLine.replace("old", title)}\n*** End Patch`;
    const proposals = [
      {
        tool: "source_edit",
        good: replacement('title="old"', 'title="proposed"'),
        bad: replacement('title="old"', "title={}"),
      },
      {
        tool: "apply_patch",
        good: { patch: patchTo("proposed") },
        bad: {
          patch: `*** Begin Patch\n*** Update File: ${PATH}\n@@\n-${sourceLine}\n+${sourceLine.replace('"old"', "{}")}\n*** End Patch`,
        },
      },
    ] as const;
    const conforms = (h: ReturnType<typeof harness>, tool: string, value: unknown) =>
      new AjvJsonSchemaValidator().getValidator(
        h.surface.specs.find((spec) => spec.name === tool)!.outputSchema as never,
      )(value).valid;

    it.each(proposals)(
      "$tool reports what it would do, changes nothing, and is not replayed as a write",
      async ({ tool, good, bad }) => {
        const h = harness();
        const basis = await create(h);
        const before = await h.backing.read();
        const head = (await h.service.open("demo"))!.head;
        for (const [n, proposal, outcome] of [
          [101, good, "previewed"],
          [103, bad, "refused"],
        ] as const) {
          const dry = unwrap(
            await h.surface.call(tool, { dryRun: true, target, basis, ...proposal }, context(n)),
          );
          expect(dry.outcome, JSON.stringify(dry)).toBe(outcome);
          expect(conforms(h, tool, dry)).toBe(true);
          expect(await h.coordinator.recover(invocation(n))).toBeNull();
        }
        expect(await h.backing.read()).toEqual(before);
        expect((await h.service.open("demo"))!.head).toEqual(head);
        expect(await h.service.history("demo")).toHaveLength(1);
        expect(
          unwrap(await h.surface.call("recover_write", { target }, context(101))),
        ).toMatchObject({ outcome: "unknown-invocation", result: null });
        // The dry run's own invocation id is free: the write under it runs and saves, and validates.
        const saved = unwrap(await h.surface.call(tool, { target, ...good }, context(101)));
        expect(saved.status, JSON.stringify(saved)).toBe("saved");
        expect(conforms(h, tool, saved)).toBe(true);
        expect(await h.service.history("demo")).toHaveLength(2);
        expect((await h.coordinator.observe("conversation")).files[0]!.source).toContain(
          "proposed",
        );
      },
    );

    it.each(proposals)(
      "$tool treats dryRun false as the write itself, with the same fingerprint",
      async ({ tool, good }) => {
        const h = harness();
        await create(h);
        const saved = unwrap(
          await h.surface.call(tool, { dryRun: false, target, ...good }, context(111)),
        );
        expect(saved.status, JSON.stringify(saved)).toBe("saved");
        // A re-delivery of the same call without the field is the same request, not a changed retry.
        expect(unwrap(await h.surface.call(tool, { target, ...good }, context(111)))).toEqual(
          saved,
        );
        expect(await h.service.history("demo")).toHaveLength(2);
      },
    );

    it.each(proposals)("$tool refuses a dryRun that is not a boolean", async ({ tool, good }) => {
      const h = harness();
      await create(h);
      expect(
        unwrap(await h.surface.call(tool, { dryRun: "true", target, ...good }, context(112))),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { component: tool, reason: "request-shape", field: "dryRun" } },
          },
        ],
      });
      expect(await h.service.history("demo")).toHaveLength(1);
    });

    it.each(proposals)(
      "$tool refuses an unnamed program target and creates nothing",
      async ({ tool }) => {
        const h = harness();
        const proposal =
          tool === "apply_patch"
            ? { patch: `*** Begin Patch\n*** Add File: ${PATH}\n+${sourceLine}\n*** End Patch` }
            : { files: [{ kind: "write", path: PATH, source: SOURCE }] };
        // The durable basis names its target when it writes; a dry run writes nothing, so it stays unnamed.
        for (const basis of [
          createBasis,
          { ...createBasis, persistence: "ephemeral" },
          undefined,
        ]) {
          const named = basis === undefined ? {} : { basis };
          const dry = unwrap(
            await h.surface.call(
              tool,
              { dryRun: true, target: { kind: "program" }, ...named, ...proposal },
              context(113),
            ),
          );
          expect(dry).toMatchObject({
            outcome: "refused",
            diagnostics: [
              {
                code: "KST_SOURCE_REQUEST_INVALID",
                repair: {
                  id: "fix-source-request",
                  params: { component: tool, reason: "request-shape" },
                },
              },
            ],
          });
          // Not the write's message, which offers a create basis as the repair.
          expect(dry.diagnostics[0].message).toContain(`${tool} with dryRun needs a named target`);
          expect(conforms(h, tool, dry)).toBe(true);
        }
        expect(await h.service.open("demo")).toBeNull();
        expect(await h.backing.read()).toBeNull();
      },
    );

    it.each(proposals)(
      "$tool dry run is not held back by a save of unknown outcome, whose retry saves",
      async ({ tool, good }) => {
        const h = harness();
        await create(h);
        const actual = h.adapter();
        let interrupt = true;
        const { surface } = h.start({
          ...actual,
          async save(plan) {
            if (interrupt) {
              interrupt = false;
              throw new Error("interrupted before commit");
            }
            return actual.save(plan);
          },
        });
        expect(unwrap(await surface.call(tool, { target, ...good }, context(119)))).toMatchObject({
          status: "uncertain",
        });
        const dry = unwrap(
          await surface.call(tool, { dryRun: true, target, ...good }, context(120)),
        );
        expect(dry.diagnostics.map((item: { code: string }) => item.code)).not.toContain(
          "KST_SOURCE_TARGET_STALE",
        );
        expect(conforms(h, tool, dry)).toBe(true);
        expect(unwrap(await surface.call(tool, { target, ...good }, context(119)))).toMatchObject({
          status: "saved",
        });
      },
    );

    it.each(proposals)("$tool answers missing arguments with a coded refusal", async ({ tool }) => {
      const h = harness();
      const reply = await h.surface.call(tool, undefined as never, context(115));
      expect(unwrap(reply)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
      });
    });

    it.each(proposals)("$tool meets the write's admission first", async ({ tool, good }) => {
      const h = harness();
      await create(h);
      let open!: () => void;
      const admitted = new Promise<void>((resolve) => (open = resolve));
      const preview = vi.fn(h.host.preview!);
      const admitDryRun = vi.fn(() => admitted);
      const surface = createSourceTargetToolSurfaceV1({
        host: { ...h.host, preview, admitDryRun },
      });
      const dry = surface.call(tool, { dryRun: true, target, ...good }, context(116));
      await vi.waitFor(() => expect(admitDryRun).toHaveBeenCalledWith(target));
      expect(preview).not.toHaveBeenCalled();
      open();
      expect(unwrap(await dry).outcome).toBe("previewed");

      admitDryRun.mockRejectedValue(
        Object.assign(new Error("Return to latest before editing source or drafts."), {
          code: "KST_HISTORY_STATE_CONFLICT",
          fault: "user",
          repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
        }),
      );
      preview.mockClear();
      const refused = unwrap(
        await surface.call(tool, { dryRun: true, target, ...good }, context(117)),
      );
      expect(refused).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_HISTORY_STATE_CONFLICT" }],
      });
      expect(conforms(h, tool, refused)).toBe(true);
      expect(preview).not.toHaveBeenCalled();
    });

    it("apply_patch refuses rename fields with dryRun instead of assessing without them", async () => {
      const h = harness();
      const basis = await create(h);
      expect(
        unwrap(
          await h.surface.call(
            "apply_patch",
            {
              dryRun: true,
              target,
              basis,
              patch: patchTo("proposed"),
              fieldRenames: [{ entity: "Order", from: "a", to: "b" }],
            },
            context(115),
          ),
        ),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "fieldRenames" } } },
        ],
      });
    });
  });

  /** One removal subject, as `admissionReasonSubjectsV1` names it. */
  const REMOVAL_SUBJECTS = [
    {
      reason: "removes-authored-objects",
      key: '[2,"src/app.tsx","module","Badge"]',
      label: { kind: "declaration" as const, path: "src/app.tsx", name: "Badge" },
    },
  ];

  it("a source preview's prepared form carries `confirmation`: what its save would ask for, or null, with its subjects when covered", async () => {
    const h = harness();
    const actual = h.adapter();
    const confirmation = {
      assessmentId: `aa2_b3:${"c".repeat(32)}` as const,
      reasons: ["removes-authored-objects"],
    };
    const formOf = (port: SourceTargetAdapterV1) =>
      h.start(port).coordinator.withPreparedCandidate(
        {
          attachmentKey: "conversation",
          basis: createBasis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: { files: [{ kind: "write", path: PATH, source: SOURCE }] },
        },
        async (preview) => {
          if (preview.kind !== "prepared") throw new Error(JSON.stringify(preview));
          return { plan: preview.plan, confirmation: preview.confirmation };
        },
      );
    // The program adapter has no admission policy: nothing to ask.
    expect((await formOf(actual)).confirmation).toBeNull();
    const asked: unknown[] = [];
    const held = await formOf({
      ...actual,
      confirmationForPlan: (plan) => (asked.push(plan), confirmation),
    });
    expect(held.confirmation).toEqual(confirmation);
    // Read from the live preparation the callback holds.
    expect(asked).toEqual([held.plan]);
    expect((await formOf({ ...actual, confirmationForPlan: () => null })).confirmation).toBeNull();
    // Coverage read from the same live preparation adds its subjects. Like the project adapter's,
    // this coverage is gone once the preparation is released, so a late read would lose them.
    const covered: unknown[] = [];
    const released = new Set<string>();
    const coverage = (plan: unknown) =>
      released.has(JSON.stringify(plan))
        ? undefined
        : (covered.push(plan), { ...confirmation, subjects: REMOVAL_SUBJECTS });
    const subjects = await formOf({
      ...actual,
      confirmationForPlan: () => confirmation,
      confirmationCoverage: coverage,
      releasePrepared: async (plan) => {
        released.add(JSON.stringify(plan));
        await actual.releasePrepared?.(plan);
      },
    });
    expect(subjects.confirmation).toEqual({ ...confirmation, subjects: REMOVAL_SUBJECTS });
    expect(covered).toEqual([subjects.plan]);
    expect(coverage(subjects.plan)).toBeUndefined();
    // No coverage (no live preparation, or a reason without a subject): the approval has no
    // `subjects`, so nothing counts as covered.
    const uncovered = await formOf({
      ...actual,
      confirmationForPlan: () => confirmation,
      confirmationCoverage: () => undefined,
    });
    expect(uncovered.confirmation).toEqual(confirmation);
    expect(uncovered.confirmation).not.toHaveProperty("subjects");
  });

  it("an application prefix's prepared form carries `confirmation` with its subjects when covered", async () => {
    const confirmation = {
      assessmentId: `aa2_b3:${"c".repeat(32)}` as const,
      reasons: ["removes-authored-objects"],
    };
    const formOf = (coverage?: SourceTargetAdapterV1["confirmationCoverage"]) => {
      const h = routingHarness({ assessment: confirmation, ...(coverage && { coverage }) });
      return offerCallStep(
        h.coordinator,
        routingInvocation(1),
        {
          attachmentKey: "conversation",
          applicationWrite: {
            operations: [
              {
                kind: "instance.create",
                template: { library: "Card" },
                fills: { title: { kind: "literal", value: "Hello" } },
                placement: { kind: "new-module", path: "src/Card.tsx" },
              },
            ] as never,
          },
        },
        async (preview) => {
          if (preview.kind !== "prepared") throw new Error(JSON.stringify(preview));
          return { plan: preview.plan, confirmation: preview.confirmation };
        },
        { keyed: false },
      );
    };
    const covered: unknown[] = [];
    const subjects = await formOf(
      (plan) => (covered.push(plan), { ...confirmation, subjects: REMOVAL_SUBJECTS }),
    );
    expect(subjects.confirmation).toEqual({ ...confirmation, subjects: REMOVAL_SUBJECTS });
    expect(covered).toEqual([subjects.plan]);
    for (const coverage of [undefined, () => undefined]) {
      const bare = await formOf(coverage);
      expect(bare.confirmation).toEqual(confirmation);
      expect(bare.confirmation).not.toHaveProperty("subjects");
    }
  });

  it("a source preview's prepared form assesses its shape on the live plan, with the call's answers and memo; without the port it is unchanged", async () => {
    const h = harness();
    const actual = h.adapter();
    const held = {
      kind: "held" as const,
      reason: "shape-misfit" as const,
      renameQuestions: [],
      misfits: [],
    };
    const given = { choices: { "misfit-1": { action: "delete-rows" } } } as never;
    const formOf = (port: SourceTargetAdapterV1, memo?: Map<string, never>) =>
      h.start(port).coordinator.withPreparedCandidate(
        {
          attachmentKey: "conversation",
          basis: createBasis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: { files: [{ kind: "write", path: PATH, source: SOURCE }] },
        },
        async (preview) => {
          if (preview.kind !== "prepared") throw new Error(JSON.stringify(preview));
          return { plan: preview.plan, shape: await preview.shape(given, memo) };
        },
      );
    // The program adapter declares no collections: nothing to assess.
    expect((await formOf(actual)).shape).toEqual({ kind: "unchanged" });
    const asked: unknown[][] = [];
    const memo = new Map<string, never>();
    const assessed = await formOf(
      {
        ...actual,
        previewShape: async (...args) => (asked.push(args), held),
      },
      memo,
    );
    expect(assessed.shape).toEqual(held);
    // Read from the live preparation the callback holds, with what the call passed.
    expect(asked).toEqual([[assessed.plan, given, memo]]);
  });

  it("releases one preview preparation without retiring an identical final preparation", async () => {
    const h = harness();
    const candidate = await inspectCandidate(h.coordinator, {
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: SOURCE }] },
    });
    if (candidate.kind !== "candidate") throw new Error(JSON.stringify(candidate));
    const first = await h.port.prepare(candidate.candidate),
      second = await h.port.prepare(candidate.candidate);
    if (first.kind !== "prepared" || second.kind !== "prepared")
      throw new Error("expected actual qualified preparations");
    expect(first.plan).not.toEqual(second.plan);
    await h.port.releasePrepared!(first.plan);
    await expect(h.port.describePrepared!(first.plan)).rejects.toThrow("live qualified");
    expect((await h.port.describePrepared!(second.plan)).assessment).toMatchObject({
      outcome: "qualified",
    });
    expect(await h.port.save(second.plan)).toMatchObject({ kind: "saved" });
    await expect(h.port.describePrepared!(second.plan)).rejects.toThrow("live qualified");
    // A save consumes its preparation; its plan is not saved again.
    await expect(h.port.save(second.plan)).rejects.toThrow("no live owner-issued preparation");
    expect(await h.service.history("demo")).toHaveLength(1);
  });

  /**
   * The coordinator's adapter preparations and the save's own lowerings while `run` runs (an
   * adopting save adds neither).
   */
  async function preparesOf<T>(run: () => Promise<T>) {
    let prepares = 0;
    let lowers = 0;
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: () => undefined,
      span: (name: string) => {
        if (name === "project-service.source-target.prepare") prepares += 1;
        if (name === "project-service.source-target.lower") lowers += 1;
      },
      mark: () => undefined,
    };
    try {
      const value = await run();
      return { value, prepares, lowers };
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
  }
  /**
   * A project target over the routing adapter, which declares renames into its plan, replacing
   * those it carried as the project adapter does, reads a plan's shape with `previewShape`, and
   * captures a save's metadata with `captureMetadata` when given.
   */
  function declaringProject(captureMetadata?: SourceTargetAdapterV1["captureMetadata"]) {
    const h = routingHarness();
    const declareRenames = vi.fn<NonNullable<SourceTargetAdapterV1["declareRenames"]>>(
      (plan, renames, answers) => {
        const {
          renames: _renames,
          answers: _answers,
          ...prepared
        } = plan as Record<string, unknown>;
        return {
          ...prepared,
          ...(renames.length === 0 ? {} : { renames }),
          ...(answers === undefined ? {} : { answers }),
        } as never;
      },
    );
    const previewShape = vi.fn<NonNullable<SourceTargetAdapterV1["previewShape"]>>(
      async () => ({ kind: "unchanged" }) as never,
    );
    const backing = createMemorySourceTargetAuthoringBackingV1();
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: { kind: "project" },
      adapter: {
        ...h.adapter,
        declareRenames,
        previewShape,
        ...(captureMetadata === undefined ? {} : { captureMetadata }),
      },
      backing,
    });
    const write = (source: string) => ({
      files: [{ kind: "write", path: "src/App.tsx", source }],
    });
    /** A complete candidate of call `index`, a step of its session live for its save; its plan. */
    const preview = (index: number, request: object, renames?: readonly object[]) =>
      offerCallStep(
        coordinator,
        routingInvocation(index),
        {
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request,
          ...(renames === undefined ? {} : { renames: renames as never }),
        },
        async (prepared) => {
          if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
          return prepared.plan;
        },
      );
    const commit = (index: number, request: object, extra: object = {}) =>
      coordinator.mutate({
        invocationId: routingInvocation(index),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
        ...extra,
      });
    return { ...h, backing, coordinator, declareRenames, previewShape, write, preview, commit };
  }
  const RENAME = { kind: "field" as const, entity: "Todo", from: "title", to: "name" };
  const OTHER_RENAME = { ...RENAME, to: "label" };
  const RENAME_ANSWERS = { "rename/field/Todo/title": { action: "rename", to: "name" } } as const;
  const ADDING_PATCH = {
    patch: "*** Begin Patch\n*** Add File: src/Added.ts\n+export const added = 1;\n*** End Patch",
  };

  it("a call session opened after its save ran prepares nothing: its first step finds the record", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 21;\n");
    expect(await h.commit(1, request)).toMatchObject({ status: "saved" });
    const seen: string[] = [];
    const session = h.coordinator.session("conversation", routingInvocation(1));
    await session.offer({
      key: sourceCallInputKeyV1({ adapter: SOURCE_EDIT_ADAPTER_V2, request }),
      request: { attachmentKey: "conversation", adapter: SOURCE_EDIT_ADAPTER_V2, request },
      consume: async (preview: { readonly kind: string }) => void seen.push(preview.kind),
      fault: (error) => {
        throw error;
      },
    });
    expect(seen).toEqual(["cancelled"]);
    expect(h.prepare).toHaveBeenCalledOnce();
  });

  it("a session step of its live candidate's input hands it on without preparing; its session's close releases it", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 22;\n");
    // A re-ask after the renames closed, or an answer: the same input at the same basis.
    const plan = await h.preview(1, request);
    expect(await h.preview(1, request)).toEqual(plan);
    expect(h.prepare).toHaveBeenCalledOnce();
    expect(h.releasePrepared).not.toHaveBeenCalled();
    const session = h.coordinator.session("conversation", routingInvocation(1));
    await session.close();
    await session.idle();
    expect(h.releasePrepared).toHaveBeenCalledExactlyOnceWith(plan);
  });

  it("a source save adopts its call's complete candidate: one adapter prepare, no lowering of its own", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 3;\n");
    const { value, prepares, lowers } = await preparesOf(async () => {
      const plan = await h.preview(1, request);
      // Kept for the save, not released.
      expect(h.releasePrepared).not.toHaveBeenCalled();
      return { plan, saved: await h.commit(1, request) };
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    expect(lowers).toBe(0);
    expect(h.prepare).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledExactlyOnceWith(value.plan, {
      invocation: expect.anything(),
      metadata: { milestoneId: null },
    });
    expect(h.releasePrepared).not.toHaveBeenCalled();
    expect(h.files().find((file) => file.path === "src/App.tsx")!.source).toBe(
      "export const value = 3;\n",
    );
  });

  it("a source save adopts its call's candidate of other metadata and records its own, which no plan carries", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 5;\n");
    const { value, prepares, lowers } = await preparesOf(async () => {
      const plan = await h.preview(1, { ...request, metadata: { title: "A" } });
      return { plan, saved: await h.commit(1, { ...request, metadata: { title: "B" } }) };
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    expect(lowers).toBe(0);
    expect(h.save).toHaveBeenCalledExactlyOnceWith(value.plan, {
      invocation: expect.anything(),
      metadata: { title: "B", milestoneId: null },
    });
    expect(h.releasePrepared).not.toHaveBeenCalled();
  });

  it("a save whose metadata cannot be captured releases its plan and saves nothing", async () => {
    const h = declaringProject(async () => {
      throw new Error("milestone read failed");
    });
    const request = h.write("export const value = 7;\n");
    const plan = await h.preview(1, request);
    await expect(h.commit(1, request)).rejects.toThrow("milestone read failed");
    expect(h.releasePrepared).toHaveBeenCalledWith(plan);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("a kept candidate whose stored draft generation moved is not adopted: the save prepares afresh", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 12;\n");
    const { value, prepares, lowers } = await preparesOf(async () => {
      const plan = await h.preview(1, request);
      // The stored draft moves with no turn releasing the slot: the candidate read an older one.
      const { basis } = await h.coordinator.observe("conversation");
      const row = (await h.backing.read()) ?? {
        target: { kind: "project" },
        drafts: {},
        invocations: {},
        pending: null,
      };
      const id = hashCanonicalId("b3:", new TextEncoder().encode("conversation"));
      const moved = { basis, generation: 7, dirty: false, invalidated: false };
      await h.backing.replace({ ...row, drafts: { ...row.drafts, [id]: moved } } as never);
      return { plan, saved: await h.commit(1, request) };
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(2);
    // The save lowers its own request.
    expect(lowers).toBe(1);
    expect(h.releasePrepared).toHaveBeenCalledWith(value.plan);
  });

  it("a held save confirmed later records the milestone captured in its own turn", async () => {
    let milestones = 0;
    const captureMetadata = vi.fn<NonNullable<SourceTargetAdapterV1["captureMetadata"]>>(
      async (given) => ({ ...given, milestoneId: `milestone-${++milestones}` }),
    );
    const h = declaringProject(captureMetadata);
    // The first save asks for confirmation; the confirmed one saves.
    h.save.mockImplementationOnce(async () => ({
      kind: "confirmation-required",
      confirmation: {
        operationId: routingInvocation(1),
        assessmentId: `aa2_b3:${"e".repeat(32)}`,
        reasons: ["removes-authored-objects"],
      },
    }));
    const request = { ...h.write("export const value = 8;\n"), metadata: { title: "Held" } };
    expect(await h.commit(1, request)).toMatchObject({ status: "confirmation-required" });
    expect(await h.coordinator.confirm(routingInvocation(1))).toMatchObject({ status: "saved" });
    expect(captureMetadata).toHaveBeenCalledOnce();
    const recorded = { title: "Held", milestoneId: "milestone-1" };
    expect(h.save.mock.calls.map(([, options]) => options?.metadata)).toEqual([recorded, recorded]);
  });

  it("a source save prepares afresh on other files or a moved basis", async () => {
    const h = declaringProject();
    // [the save's difference, the candidate, the save]
    const cases: readonly [
      string,
      (index: number) => Promise<unknown>,
      (index: number) => ReturnType<typeof h.commit>,
    ][] = [
      [
        "files",
        (index) => h.preview(index, h.write("export const value = 10;\n")),
        (index) => h.commit(index, h.write("export const value = 11;\n")),
      ],
      [
        "basis",
        async (index) => {
          await h.preview(index, h.write("export const value = 50;\n"));
          // The head moves without a source change, as a library swap admits.
          h.advanceHead();
        },
        (index) => h.commit(index, h.write("export const value = 50;\n")),
      ],
    ];
    for (const [index, [difference, preview, save]] of cases.entries()) {
      const { value, prepares } = await preparesOf(async () => {
        await preview(10 + index);
        return save(10 + index);
      });
      expect(value, `${difference}: ${JSON.stringify(value)}`).toMatchObject({ status: "saved" });
      // The candidate's and the save's own.
      expect(prepares).toBe(2);
      expect(h.releasePrepared).toHaveBeenCalledTimes(index + 1);
    }
  });

  /**
   * `h`'s adapter preparations numbered: plan `{ source: n }` for the nth that prepares. The `basis`
   * each was given is `h.prepare.mock.calls[i][2]`.
   */
  function numbered(h: ReturnType<typeof declaringProject>) {
    const inner = h.prepare.getMockImplementation()!;
    let count = 0;
    h.prepare.mockImplementation(async (candidate) => {
      const prepared = await inner(candidate);
      return prepared.kind === "prepared"
        ? { kind: "prepared", plan: { source: ++count } }
        : prepared;
    });
    return {
      /** The `basis` each preparation was given, in order. */
      bases: () => h.prepare.mock.calls.map((call) => call[1]),
      /** The plans released, in order. */
      released: () => h.releasePrepared.mock.calls.map(([plan]) => plan),
    };
  }
  /** A step of call `index`: its view's outcome kind (`prepared`, `result` or `cancelled`). */
  const stepOf = (
    h: ReturnType<typeof declaringProject>,
    index: number,
    request: object,
    project?: () => unknown,
  ) =>
    offerCallStep(
      h.coordinator,
      routingInvocation(index),
      {
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
        ...(project === undefined ? {} : { project: async () => project() }),
      },
      async (prepared) => prepared.kind,
      project === undefined ? {} : { keyed: false },
    );

  it("a source step prepares on its session's last clean candidate and releases it after; a save of another input derives from the newest", async () => {
    const h = declaringProject();
    const n = numbered(h);
    expect(await stepOf(h, 40, h.write("export const value = 40;\n"))).toBe("prepared");
    expect(await stepOf(h, 40, h.write("export const value = 41;\n"))).toBe("prepared");
    expect(n.bases()).toEqual([undefined, { source: 1 }]);
    // Released once the second prepared, not before.
    expect(n.released()).toEqual([{ source: 1 }]);
    const saved = await h.commit(40, h.write("export const value = 42;\n"));
    expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
    expect(n.bases()).toEqual([undefined, { source: 1 }, { source: 2 }]);
    expect(n.released()).toEqual([{ source: 1 }, { source: 2 }]);
    expect(h.save.mock.calls.map(([plan]) => plan)).toEqual([{ source: 3 }]);
  });

  it("a step that refuses leaves its tip, keyless: the next step and a save of the tip's own input derive from it; a step that throws releases it", async () => {
    const h = declaringProject();
    const n = numbered(h);
    const refusal = {
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          fault: "user",
          message: "refused by the test",
          repair: {
            id: "fix-source-request",
            params: { component: "test", reason: "request-shape" },
          },
        },
      ] as never,
    };
    expect(await stepOf(h, 41, h.write("export const value = 43;\n"))).toBe("prepared");
    h.prepare.mockResolvedValueOnce(refusal);
    expect(await stepOf(h, 41, h.write("export const value = 44;\n"))).toBe("result");
    expect(n.released()).toEqual([]);
    expect(await stepOf(h, 41, h.write("export const value = 45;\n"))).toBe("prepared");
    h.prepare.mockRejectedValueOnce(new Error("preparation failed"));
    await expect(stepOf(h, 41, h.write("export const value = 46;\n"))).rejects.toThrow(
      "preparation failed",
    );
    const own = h.write("export const value = 47;\n");
    expect(await stepOf(h, 41, own)).toBe("prepared");
    expect(n.bases()).toEqual([undefined, { source: 1 }, { source: 1 }, { source: 2 }, undefined]);
    expect(n.released()).toEqual([{ source: 1 }, { source: 2 }]);
    // The tip of `own` derived a refused step: the save of `own` prepares on it, never adopting it.
    h.prepare.mockResolvedValueOnce(refusal);
    expect(await stepOf(h, 41, h.write("export const value = 48;\n"))).toBe("result");
    const saved = await preparesOf(() => h.commit(41, own));
    expect(saved.value, JSON.stringify(saved.value)).toMatchObject({ status: "saved" });
    expect(saved.prepares).toBe(1);
    expect(n.bases().slice(-2)).toEqual([{ source: 3 }, { source: 3 }]);
    expect(n.released()).toEqual([{ source: 1 }, { source: 2 }, { source: 3 }]);
    expect(h.save.mock.calls.map(([plan]) => plan)).toEqual([{ source: 4 }]);
  });

  it("a step's candidate the adapter keeps on refusal replaces the tip, keyless: the next step and the save derive from it; a prepared or kept refused successor, a throw, the save and the session's close release it", async () => {
    const h = declaringProject();
    const n = numbered(h);
    const refused = (basis: object) => ({
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_TYPE_ERROR",
          fault: "user",
          message: "refused by the test's checker",
          repair: { id: "fix-type-error", params: {} },
        },
      ] as never,
      basis: basis as never,
    });
    expect(await stepOf(h, 43, h.write("export const value = 60;\n"))).toBe("prepared");
    h.prepare.mockResolvedValueOnce(refused({ refused: 1 }));
    expect(await stepOf(h, 43, h.write("export const value = 61;\n"))).toBe("result");
    // Only a step asks the adapter to keep a refused candidate.
    expect(h.prepare.mock.calls.map((call) => call[2])).toEqual([true, true]);
    expect(n.released()).toEqual([{ source: 1 }]);
    expect(await stepOf(h, 43, h.write("export const value = 62;\n"))).toBe("prepared");
    h.prepare.mockResolvedValueOnce(refused({ refused: 2 }));
    expect(await stepOf(h, 43, h.write("export const value = 63;\n"))).toBe("result");
    h.prepare.mockRejectedValueOnce(new Error("preparation failed"));
    await expect(stepOf(h, 43, h.write("export const value = 64;\n"))).rejects.toThrow(
      "preparation failed",
    );
    h.prepare.mockResolvedValueOnce(refused({ refused: 3 }));
    expect(await stepOf(h, 43, h.write("export const value = 65;\n"))).toBe("result");
    expect(n.bases()).toEqual([
      undefined,
      { source: 1 },
      { refused: 1 },
      { source: 2 },
      { refused: 2 },
      undefined,
    ]);
    expect(n.released()).toEqual([{ source: 1 }, { refused: 1 }, { source: 2 }, { refused: 2 }]);
    const saved = await preparesOf(() => h.commit(43, h.write("export const value = 66;\n")));
    expect(saved.value, JSON.stringify(saved.value)).toMatchObject({ status: "saved" });
    expect(saved.prepares).toBe(1);
    expect(h.prepare.mock.calls.at(-1)!.slice(1)).toEqual([{ refused: 3 }]);
    expect(n.released().at(-1)).toEqual({ refused: 3 });
    expect(h.save.mock.calls.map(([plan]) => plan)).toEqual([{ source: 3 }]);
    // The session's close releases a kept refused candidate.
    h.prepare.mockResolvedValueOnce(refused({ refused: 4 }));
    expect(await stepOf(h, 44, h.write("export const value = 67;\n"))).toBe("result");
    const session = h.coordinator.session("conversation", routingInvocation(44));
    await session.close();
    await session.idle();
    expect(n.released().at(-1)).toEqual({ refused: 4 });
  });

  /** A type error the checker reports, and an adapter refusal of it whose kept basis paints. */
  const TYPE_ERROR = {
    code: "KST_TYPE_ERROR",
    fault: "user",
    message: "refused by the test's checker",
    repair: { id: "resolve-type-error", params: { tsCode: 2322 } },
  } as const;
  const typeErrorsOnly = (basis: object) => ({
    kind: "refused" as const,
    diagnostics: [TYPE_ERROR] as never,
    basis: basis as never,
    typeErrors: [TYPE_ERROR] as never,
  });

  it("a step's candidate only type errors refused is a prepared preview carrying them, kept keyless: the save of its input derives from it, refuses as its preparation does and adopts nothing", async () => {
    const h = declaringProject();
    const n = numbered(h);
    const request = h.write("export const value = 70;\n");
    h.prepare.mockResolvedValueOnce(typeErrorsOnly({ typeErrors: 1 }));
    const seen = await offerCallStep(
      h.coordinator,
      routingInvocation(45),
      { attachmentKey: "conversation", adapter: SOURCE_EDIT_ADAPTER_V2, request },
      async (prepared) =>
        prepared.kind !== "prepared"
          ? prepared.kind
          : {
              plan: prepared.plan,
              typeErrors: prepared.typeErrors,
              confirmation: prepared.confirmation,
              shape: await prepared.shape(),
              current: await prepared.isCurrent(),
            },
    );
    expect(seen).toEqual({
      plan: { typeErrors: 1 },
      typeErrors: [TYPE_ERROR],
      confirmation: null,
      shape: { kind: "unchanged" },
      current: true,
    });
    expect(h.previewShape.mock.calls.map(([plan]) => plan)).toEqual([{ typeErrors: 1 }]);
    expect(n.released()).toEqual([]);
    // The save of the same input prepares again from it (its own preparation refuses as the
    // checker does), never adopting it, and releases it.
    h.prepare.mockResolvedValueOnce({ kind: "refused", diagnostics: [TYPE_ERROR] as never });
    const saved = await preparesOf(() => h.commit(45, request));
    // A source call's refused save joins its draft.
    expect(saved.value, JSON.stringify(saved.value)).toMatchObject({
      status: "drafted",
      diagnostics: [{ code: "KST_TYPE_ERROR" }],
    });
    expect(saved.prepares).toBe(1);
    expect(h.prepare.mock.calls.at(-1)!.slice(1)).toEqual([{ typeErrors: 1 }]);
    expect(n.released()).toEqual([{ typeErrors: 1 }]);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("a projection is the call's tip: one that skips leaves the tip, one that prepares replaces it, and no save adopts it", async () => {
    const h = declaringProject();
    const n = numbered(h);
    const complete = h.write("export const value = 50;\n");
    expect(await stepOf(h, 42, complete)).toBe("prepared");
    // A projection that skips (pending, unchanged, ineligible, invalid) prepares nothing.
    expect(await stepOf(h, 42, h.write("export const value = 51;\n"), () => undefined)).toBe(
      "result",
    );
    expect(n.released()).toEqual([]);
    // One that prepares derives from the tip and is kept.
    const projected = h.write("export const value = 52;\n");
    expect(await stepOf(h, 42, projected, () => projected)).toBe("prepared");
    expect(n.bases()).toEqual([undefined, { source: 1 }]);
    expect(n.released()).toEqual([{ source: 1 }]);
    // A complete step derives from it.
    expect(await stepOf(h, 42, h.write("export const value = 53;\n"))).toBe("prepared");
    expect(n.bases().at(-1)).toEqual({ source: 2 });
    // A save of the projection's files finds a keyless tip: it derives from it, never adopting it.
    const again = h.write("export const value = 54;\n");
    expect(await stepOf(h, 42, again, () => again)).toBe("prepared");
    const saved = await h.commit(42, again);
    expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
    expect(n.bases()).toEqual([
      undefined,
      { source: 1 },
      { source: 2 },
      { source: 3 },
      { source: 4 },
    ]);
    expect(n.released()).toEqual([{ source: 1 }, { source: 2 }, { source: 3 }, { source: 4 }]);
    expect(h.save.mock.calls.map(([plan]) => plan)).toEqual([{ source: 5 }]);
  });

  it("a source save adopts its candidate of other renames or rename answers and declares its own on it", async () => {
    const h = declaringProject();
    const cases = [
      [{ renames: [OTHER_RENAME] }, { source: true, renames: [OTHER_RENAME] }],
      [{ renameAnswers: RENAME_ANSWERS }, { source: true, answers: RENAME_ANSWERS }],
      // A save declaring none clears the candidate's.
      [{}, { source: true }],
    ] as const;
    for (const [index, [declared, committed]] of cases.entries()) {
      const request = h.write(`export const value = ${30 + index};\n`);
      const { value, prepares } = await preparesOf(async () => {
        await h.preview(30 + index, request, [RENAME]);
        return h.commit(30 + index, request, declared);
      });
      expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
      expect(prepares).toBe(1);
      expect(h.save.mock.calls.at(-1)![0]).toEqual(committed);
    }
    expect(h.releasePrepared).not.toHaveBeenCalled();
  });

  it("an apply_patch step whose renames closed after its patch declares them on its live candidate; its save commits them", async () => {
    const h = declaringProject();
    const step = (renames?: readonly (typeof RENAME)[]) =>
      offerCallStep(
        h.coordinator,
        routingInvocation(40),
        {
          attachmentKey: "conversation",
          adapter: PATCH_SOURCE_ADAPTER_V3,
          request: ADDING_PATCH,
          ...(renames === undefined ? {} : { renames }),
        },
        async (prepared) => {
          if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
          await prepared.shape();
          return prepared.plan;
        },
      );
    const { value, prepares } = await preparesOf(async () => {
      const first = await step();
      const second = await step([RENAME]);
      const saved = await h.commit(40, ADDING_PATCH, {
        adapter: PATCH_SOURCE_ADAPTER_V3,
        renames: [RENAME],
      });
      return { first, second, saved };
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    expect(value.first).toEqual({ source: true });
    // The second preview's plan and shape read carry the renames; the save takes that plan.
    expect(value.second).toEqual({ source: true, renames: [RENAME] });
    expect(h.previewShape.mock.calls.map(([plan]) => plan)).toEqual([value.first, value.second]);
    expect(h.declareRenames).toHaveBeenCalledOnce();
    expect(h.save).toHaveBeenCalledExactlyOnceWith(value.second, {
      invocation: expect.anything(),
      metadata: { milestoneId: null },
    });
    expect(h.releasePrepared).not.toHaveBeenCalled();
  });

  it("a save adopting a painted candidate paints its own plan only when it declares other renames", async () => {
    const h = declaringProject();
    for (const [index, [declared, paints]] of (
      [
        [[OTHER_RENAME], [{ source: true, renames: [OTHER_RENAME] }]],
        [[RENAME], []],
      ] as const
    ).entries()) {
      const request = h.write(`export const value = ${50 + index};\n`);
      const session = h.coordinator.session("conversation", routingInvocation(50 + index));
      const painted: unknown[] = [];
      session.attach({
        arrived: () => undefined,
        save: async (plan) => {
          painted.push(plan.plan);
          return "painted";
        },
      });
      // A step its view painted.
      await session.offer({
        key: sourceCallInputKeyV1({ adapter: SOURCE_EDIT_ADAPTER_V2, request }),
        request: {
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request,
          renames: [RENAME],
        },
        consume: async (preview: { readonly kind: string }) =>
          preview.kind === "prepared" ? "painted" : "refused",
        fault: (error) => {
          throw error;
        },
      });
      const { value, prepares } = await preparesOf(() =>
        h.commit(50 + index, request, { renames: declared }),
      );
      expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
      expect(prepares).toBe(0);
      expect(painted).toEqual(paints);
    }
  });

  it("a step whose renames the target refuses as it declares them releases its preparation", async () => {
    const h = declaringProject();
    h.declareRenames.mockImplementationOnce(() => {
      throw new Error("two renames rename onto one name");
    });
    await expect(h.preview(53, h.write("export const value = 53;\n"), [RENAME])).rejects.toThrow(
      "two renames rename onto one name",
    );
    expect(h.releasePrepared).toHaveBeenCalledExactlyOnceWith({ source: true });
  });

  it("a candidate re-declared by a step that painted nothing has its save paint the new renames", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 52;\n");
    const session = h.coordinator.session("conversation", routingInvocation(52));
    const painted: unknown[] = [];
    session.attach({
      arrived: () => undefined,
      save: async (plan) => {
        painted.push(plan.plan);
        return "painted";
      },
    });
    const step = (renames: readonly (typeof RENAME)[], outcome: string) =>
      session.offer({
        key: sourceCallInputKeyV1({ adapter: SOURCE_EDIT_ADAPTER_V2, request }),
        request: {
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request,
          renames,
        },
        consume: async (preview: { readonly kind: string }) =>
          preview.kind === "prepared" ? outcome : "refused",
        fault: (error) => {
          throw error;
        },
      });
    // R1 painted; R2 on the same key is declared on the live plan and holds, painting nothing.
    await step([RENAME], "painted");
    await step([OTHER_RENAME], "held");
    const { value, prepares } = await preparesOf(() =>
      h.commit(52, request, { renames: [OTHER_RENAME] }),
    );
    expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(0);
    expect(h.prepare).toHaveBeenCalledOnce();
    // What showed is R1's: the save paints its own plan.
    expect(painted).toEqual([{ source: true, renames: [OTHER_RENAME] }]);
  });

  it("an application_write step's candidate the adapter keeps on refusal replaces the tip, keyless: the next step and the save derive from it; a prepared successor, a throw, the save and the session's close release it", async () => {
    const h = routingHarness();
    const operations = (title: string) => [
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: { title: { kind: "literal", value: title } },
        placement: { kind: "new-module", path: "src/Card.tsx" },
      },
    ];
    let count = 0;
    h.prepareBatch.mockImplementation(async (batch) => ({
      kind: "prepared",
      plan: { batch: ++count },
      entries: batch.entries.map(() => ({ changed: true })),
    }));
    const refused = (basis: object) => ({
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_TYPE_ERROR",
          fault: "user",
          message: "refused by the test's checker",
          repair: { id: "fix-type-error", params: {} },
        },
      ] as never,
      basis: basis as never,
    });
    const step = (index: number, title: string) =>
      offerCallStep(
        h.coordinator,
        routingInvocation(index),
        {
          attachmentKey: "conversation",
          applicationWrite: { operations: operations(title) as never },
        },
        async (preview) => preview.kind,
      );
    const released = () => h.releasePrepared.mock.calls.map(([plan]) => plan);
    expect(await step(1, "A")).toBe("prepared");
    h.prepareBatch.mockResolvedValueOnce(refused({ refused: 1 }));
    expect(await step(1, "B")).toBe("result");
    expect(released()).toEqual([{ batch: 1 }]);
    expect(await step(1, "C")).toBe("prepared");
    h.prepareBatch.mockRejectedValueOnce(new Error("preparation failed"));
    await expect(step(1, "D")).rejects.toThrow("preparation failed");
    h.prepareBatch.mockResolvedValueOnce(refused({ refused: 2 }));
    expect(await step(1, "E")).toBe("result");
    // Each step asks the adapter to keep a refused candidate, from the tip it derives from.
    expect(h.prepareBatch.mock.calls.map((call) => [call[3], call[4]])).toEqual([
      [undefined, true],
      [{ batch: 1 }, true],
      [{ refused: 1 }, true],
      [{ batch: 2 }, true],
      [undefined, true],
    ]);
    expect(released()).toEqual([{ batch: 1 }, { refused: 1 }, { batch: 2 }]);
    const saved = await h.write({ operations: operations("F") }, 1);
    expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
    // The save derives from the kept refused candidate and releases it; it never asks to keep one.
    expect(h.prepareBatch.mock.calls.at(-1)!.slice(3)).toEqual([{ refused: 2 }]);
    expect(released().at(-1)).toEqual({ refused: 2 });
    expect(h.save.mock.calls.map(([plan]) => plan)).toEqual([{ batch: 3 }]);
    // The session's close releases a kept refused candidate.
    h.prepareBatch.mockResolvedValueOnce(refused({ refused: 3 }));
    expect(await step(2, "G")).toBe("result");
    const session = h.coordinator.session("conversation", routingInvocation(2));
    await session.close();
    await session.idle();
    expect(released().at(-1)).toEqual({ refused: 3 });
  });

  it("an application_write step's candidate only type errors refused is a prepared prefix carrying them, kept keyless: the save derives from it, refuses as its preparation does and adopts nothing", async () => {
    const h = routingHarness();
    const operations = [
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: { title: { kind: "literal", value: "Typed" } },
        placement: { kind: "new-module", path: "src/Card.tsx" },
      },
    ];
    // The modules its kept plan wrote reach the preview, which names them for the page to follow.
    const modules = [
      {
        path: "src/Card.tsx",
        change: "created",
        lineCount: 1,
        utf8Bytes: 1,
        text: "x",
        shownLines: 1,
        continues: false,
      },
    ];
    h.prepareBatch.mockResolvedValueOnce({
      ...typeErrorsOnly({ typeErrors: 1 }),
      modules: modules as never,
    });
    const seen = await offerCallStep(
      h.coordinator,
      routingInvocation(3),
      { attachmentKey: "conversation", applicationWrite: { operations: operations as never } },
      async (preview) =>
        preview.kind !== "prepared"
          ? preview.kind
          : {
              plan: preview.plan,
              typeErrors: preview.typeErrors,
              modules: preview.modules,
              confirmation: preview.confirmation,
              current: await preview.isCurrent(),
            },
    );
    expect(seen).toEqual({
      plan: { typeErrors: 1 },
      typeErrors: [TYPE_ERROR],
      modules,
      confirmation: null,
      current: true,
    });
    expect(h.releasePrepared).not.toHaveBeenCalled();
    h.prepareBatch.mockResolvedValueOnce({ kind: "refused", diagnostics: [TYPE_ERROR] as never });
    const saved = await h.write({ operations }, 3);
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_TYPE_ERROR" }],
    });
    expect(h.prepareBatch.mock.calls.at(-1)!.slice(3)).toEqual([{ typeErrors: 1 }]);
    expect(h.releasePrepared.mock.calls.map(([plan]) => plan)).toEqual([{ typeErrors: 1 }]);
    expect(h.save).not.toHaveBeenCalled();
  });

  it("an application_write save prepares afresh on a moved basis", async () => {
    const h = routingHarness();
    const operations = [
      {
        kind: "instance.create",
        template: { library: "Card" },
        fills: { title: { kind: "literal", value: "Hello" } },
        placement: { kind: "new-module", path: "src/Card.tsx" },
      },
    ];
    const { value } = await preparesOf(async () => {
      await offerCallStep(
        h.coordinator,
        routingInvocation(1),
        { attachmentKey: "conversation", applicationWrite: { operations: operations as never } },
        async (preview) => expect(preview.kind).toBe("prepared"),
      );
      h.advanceHead();
      return h.write({ operations }, 1);
    });
    expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
    expect(h.prepareBatch).toHaveBeenCalledTimes(2);
    expect(h.releasePrepared).toHaveBeenCalledOnce();
  });

  it("a declared-renames candidate is adopted with its declared plan, and its save settles the renames", async () => {
    const h = declaringProject();
    const request = h.write("export const value = 4;\n");
    const { value, prepares } = await preparesOf(async () => {
      const plan = await h.preview(1, request, [RENAME]);
      return { plan, saved: await h.commit(1, request, { renames: [RENAME] }) };
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    // Declared once, by the candidate; the save submits that declared plan.
    expect(h.declareRenames).toHaveBeenCalledOnce();
    expect(value.plan).toEqual({ source: true, renames: [RENAME] });
    expect(h.save).toHaveBeenCalledExactlyOnceWith(value.plan, {
      invocation: expect.anything(),
      metadata: { milestoneId: null },
    });
    expect(h.releasePrepared).not.toHaveBeenCalled();
  });

  it("a program target's source save adopts its complete candidate", async () => {
    const h = harness();
    const basis = await create(h);
    const request = replacement("Hello", "Adopted");
    const { value, prepares } = await preparesOf(async () => {
      await offerCallStep(
        h.coordinator,
        invocation(2),
        { attachmentKey: "conversation", basis, adapter: SOURCE_EDIT_ADAPTER_V2, request },
        async (preview) => expect(preview.kind).toBe("prepared"),
      );
      return h.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
      });
    });
    expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    expect((await h.service.open("demo"))!.head.material.modules[0]!.source).toContain("Adopted");
    expect(await h.service.history("demo")).toHaveLength(2);
  });

  it("a program target refuses a renames step on its live candidate: it keeps the candidate and the save adopts it", async () => {
    const h = harness();
    const basis = await create(h);
    const request = replacement("Hello", "Kept");
    const step = (renames?: readonly (typeof RENAME)[]) =>
      offerCallStep(
        h.coordinator,
        invocation(3),
        {
          attachmentKey: "conversation",
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request,
          ...(renames === undefined ? {} : { renames }),
        },
        async (preview) => preview,
      );
    const { value, prepares, lowers } = await preparesOf(async () => {
      expect((await step()).kind).toBe("prepared");
      const refused = await step([RENAME]);
      const saved = await h.coordinator.mutate({
        invocationId: invocation(3),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
      });
      return { refused, saved };
    });
    expect(value.refused).toMatchObject({
      kind: "result",
      result: {
        status: "refused",
        diagnostics: [
          expect.objectContaining({
            message: expect.stringContaining("renames apply only to project collections"),
          }),
        ],
      },
    });
    expect(value.saved, JSON.stringify(value.saved)).toMatchObject({ status: "saved" });
    // One preparation, the first step's: the refusal released nothing and the save adopted it.
    expect(prepares).toBe(1);
    expect(lowers).toBe(0);
  });

  it("a program target's save carrying revision metadata, which its candidate left out, refuses as it lowers", async () => {
    const h = harness();
    const basis = await create(h);
    const request = replacement("Hello", "Titled");
    const { value, lowers } = await preparesOf(async () => {
      await offerCallStep(
        h.coordinator,
        invocation(2),
        { attachmentKey: "conversation", basis, adapter: SOURCE_EDIT_ADAPTER_V2, request },
        async (preview) => expect(preview.kind).toBe("prepared"),
      );
      return h.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { ...request, metadata: { title: "Titled" } },
      });
    });
    expect(value, JSON.stringify(value)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", message: PROGRAM_METADATA_REFUSAL }],
    });
    expect(lowers).toBe(1);
    expect(await h.service.history("demo")).toHaveLength(1);
  });

  it("a program target's source save prepares afresh and saves against the new revision when the project's accepted revision moved", async () => {
    const h = harness();
    const basis = await create(h);
    const request = replacement("Hello", "Moved");
    await offerCallStep(
      h.coordinator,
      invocation(2),
      { attachmentKey: "conversation", basis, adapter: SOURCE_EDIT_ADAPTER_V2, request },
      async (preview) => expect(preview.kind).toBe("prepared"),
    );
    // The project accepts a revision; the program's basis (its head) does not move.
    await h.replaceApplication(
      "export function App() { return <main />; }\nexport function Badge() { return <b>Badge</b>; }\n",
    );
    const { value, prepares } = await preparesOf(() =>
      h.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
      }),
    );
    expect(value, JSON.stringify(value)).toMatchObject({ status: "saved" });
    expect(prepares).toBe(1);
    expect((await h.service.open("demo"))!.head.admittedAgainst).toEqual(h.history.accepted());
  });

  it("retains an invalid Source Edit draft and repairs by matching actual draft bytes", async () => {
    const h = harness();
    const basis = await create(h);
    const before = (await h.coordinator.observe("conversation")).files[0]!.source;
    const bad = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement('title="old"', "title={}"),
    });
    expect(bad.status).toBe("drafted");
    const draft = await h.coordinator.observe("conversation");
    expect(draft.draft.dirty).toBe(true);
    expect(draft.files[0]!.source).toContain("title={}");
    expect((await h.coordinator.observe("conversation", "accepted")).files[0]!.source).toBe(before);
    const request = {
      patch: `*** Begin Patch\n*** Update File: ${PATH}\n@@\n${draft.files[0]!.source.trimEnd()
        .split("\n")
        .map((line) => `-${line}`)
        .join("\n")}\n${draft.files[0]!.source.trimEnd()
        .replace("title={}", 'title="new"')
        .split("\n")
        .map((line) => `+${line}`)
        .join("\n")}\n*** End Patch`,
    };
    const preview = await inspectCandidate(h.coordinator, {
      attachmentKey: "conversation",
      basis,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request,
    });
    expect(preview.kind, JSON.stringify(preview)).toBe("candidate");
    const pending = await h.backing.read();
    const assessed = unwrap(
      await h.surface.call("apply_patch", { dryRun: true, target, basis, ...request }, context(93)),
    );
    expect(assessed.outcome, JSON.stringify(assessed)).toBe("previewed");
    expect(assessed.sourcePreview.items[0].after).toContain('title="new"');
    expect(await h.backing.read()).toEqual(pending);
    const repaired = await h.coordinator.mutate({
      invocationId: invocation(4),
      attachmentKey: "conversation",
      basis,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request,
    });
    expect(repaired.status, JSON.stringify(repaired)).toBe("saved");
    expect((await h.coordinator.observe("conversation")).files[0]!.source).toContain('title="new"');
  });

  it("a drafted parse error shows the draft's text at its position", async () => {
    const h = harness();
    const basis = await create(h);
    const drafted = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello</p>; }", "Hello</p>; }}"),
    });
    expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
    const row = drafted.diagnostics.find((entry) => entry.code === "KST_PARSE_ERROR");
    expect(row?.message, JSON.stringify(drafted)).toMatch(
      /\nexport function Card\(\) \{ return <p title="old">Hello<\/p>; \}\}\n {59}\^$/u,
    );
  });

  it("admits a write's Router <A> as <a>: the save and a drafted result note the rewrite, and the draft holds it", async () => {
    const h = harness();
    const basis = await create(h);
    const page = (body: string) =>
      `import { A } from "@solidjs/router";\nexport function Card() { return <nav><A href="/about" class="link">About</A>${body}</nav>; }\n`;
    const write = (source: string) => ({ files: [{ kind: "write", path: PATH, source }] });
    const saved = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: write(page("")),
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(saved.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_ROUTER_LINK_REWRITTEN",
        message: `Saved with one rewrite: this Router has no A component, so the <A> element in ${PATH} is now <a> and A is gone from its @solidjs/router import. The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.`,
      }),
    ]);
    expect((await h.coordinator.observe("conversation", "accepted")).files[0]!.source).toBe(
      'export function Card() { return <nav><a href="/about" class="link">About</a></nav>; }\n',
    );
    // The same write again rewrites to the accepted text.
    const unchanged = await h.coordinator.mutate({
      invocationId: invocation(9),
      attachmentKey: "conversation",
      basis: saved.savedBasis!,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: write(page("")),
    });
    expect(unchanged.status, JSON.stringify(unchanged)).toBe("unchanged");
    expect(
      unchanged.diagnostics.find((row) => row.code === "KST_ROUTER_LINK_REWRITTEN")?.message,
    ).toMatch(/^Unchanged after one rewrite: this Router has no A component/u);
    const request = {
      invocationId: invocation(3),
      attachmentKey: "conversation",
      basis: saved.savedBasis!,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: write(page("{missingLabel}")),
    };
    const drafted = await h.coordinator.mutate(request);
    expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
    expect(drafted.diagnostics.map((row) => row.code)).toContain("KST_ROUTER_LINK_REWRITTEN");
    expect(
      drafted.diagnostics.find((row) => row.code === "KST_ROUTER_LINK_REWRITTEN")?.message,
    ).toMatch(/^The working draft holds one rewrite: this Router has no A component/u);
    expect((await h.coordinator.observe("conversation")).files[0]!.source).toBe(
      'export function Card() { return <nav><a href="/about" class="link">About</a>{missingLabel}</nav>; }\n',
    );
    expect(await h.coordinator.mutate(request)).toEqual(drafted);
  });

  it("leaves a write's Router <A> as sent under a Router with a base: the old A prefixed it, an <a> does not", async () => {
    const h = harness();
    const basis = await create(h);
    const ROUTER = "karst-programs/demo/router.ts";
    const sent = `import { A } from "@solidjs/router";\nexport function Card() { return <nav><A href="/cart">Cart</A></nav>; }\n`;
    const drafted = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          { kind: "write", path: PATH, source: sent },
          {
            kind: "write",
            path: ROUTER,
            source: `import { createRouter } from "@solidjs/router";\nexport const Router = createRouter({ routes: [], base: "/shop" });\n`,
          },
        ],
      },
    });
    expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
    expect(drafted.diagnostics.map((row) => row.code)).not.toContain("KST_ROUTER_LINK_REWRITTEN");
    expect(
      (await h.coordinator.observe("conversation")).files.find((file) => file.path === PATH)
        ?.source,
    ).toBe(sent);
  });

  it("matches Patch against its addressed paths while retaining unrelated target source", async () => {
    const h = harness();
    const helper = "karst-programs/demo/helper.ts";
    const created = await h.coordinator.mutate({
      invocationId: invocation(81),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          { kind: "write", path: PATH, source: SOURCE },
          { kind: "write", path: helper, source: "export const limit = 3;\n" },
        ],
      },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    const before = await h.coordinator.observe("conversation");
    const source = before.files.find((file) => file.path === PATH)!.source;
    const patch = `*** Begin Patch\n*** Update File: ${PATH}\n@@\n${source
      .trimEnd()
      .split("\n")
      .map((line) => `-${line}`)
      .join("\n")}\n${source
      .trimEnd()
      .replace("Hello", "Updated")
      .split("\n")
      .map((line) => `+${line}`)
      .join("\n")}\n*** End Patch\n`;
    const saved = await h.coordinator.mutate({
      invocationId: invocation(82),
      attachmentKey: "conversation",
      basis: created.savedBasis!,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: { patch },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(
      (await h.coordinator.observe("conversation")).files.find((file) => file.path === helper),
    ).toEqual(before.files.find((file) => file.path === helper));
  });

  it("names a pending delete of the client entry in the drafted, Update and source_read refusals, and an Add saves", async () => {
    const h = harness();
    const basis = await create(h);
    const real = h.adapter();
    // The admission owner's missing-entry refusal, as the project preparer produces it.
    const { surface, coordinator } = h.start({
      ...real,
      prepare: async (candidate) =>
        candidate.files.some((file) => file.path === PATH)
          ? real.prepare(candidate)
          : {
              kind: "refused",
              diagnostics: [
                {
                  code: "KST_CLIENT_ENTRY_MISSING",
                  fault: "user",
                  message: "KST_CLIENT_ENTRY_MISSING: revision has no client declaration to enter",
                  repair: { id: "add-client-entry", params: { action: "add a client entry" } },
                },
              ],
            },
    });
    const patch = (body: string) => ({ patch: `*** Begin Patch\n${body}\n*** End Patch\n` });
    const deleted = await coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: patch(`*** Delete File: ${PATH}`),
    });
    expect(deleted).toMatchObject({
      status: "drafted",
      diagnostics: [
        {
          code: "KST_CLIENT_ENTRY_MISSING",
          message: expect.stringContaining(
            `It deletes "${PATH}"; that delete is pending in the draft, not saved`,
          ),
          repair: {
            id: "add-client-entry",
            params: { action: "add a client entry", deleted: [PATH] },
          },
        },
      ],
    });
    const updated = await coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      basis,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: patch(
        `*** Update File: ${PATH}\n@@\n-${SOURCE.trimEnd()}\n+${SOURCE.trimEnd().replace("Hello", "Hi")}`,
      ),
    });
    expect(updated).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          message: expect.stringContaining("is deleted in this conversation's working draft"),
          repair: {
            id: "choose-supported-source-path",
            params: { path: PATH, reason: "deleted-in-draft" },
          },
        },
      ],
    });
    const read = unwrap(
      await surface.call("source_read", { target, selections: [{ path: PATH }] }, context(94)),
    );
    expect(read).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          repair: {
            id: "choose-supported-source-path",
            params: { path: PATH, reason: "deleted-in-draft" },
          },
        },
      ],
    });
    const added = await coordinator.mutate({
      invocationId: invocation(4),
      attachmentKey: "conversation",
      basis,
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: patch(`*** Add File: ${PATH}\n+${SOURCE.trimEnd().replace("Hello", "Hi")}`),
    });
    expect(added.status, JSON.stringify(added)).toBe("saved");
  });

  it("source_read keeps the files it could read and reports each selection it could not", async () => {
    const h = harness();
    await create(h);
    const { surface } = h.start(h.adapter());
    const MISSING = "karst-programs/demo/Missing.tsx";
    const GONE = "karst-programs/demo/Gone.tsx";

    const partial = unwrap(
      await surface.call(
        "source_read",
        { target, selections: [{ path: MISSING }, { path: PATH }] },
        context(90),
      ),
    );
    expect(partial).toMatchObject({
      outcome: "read",
      rows: [{ path: PATH, text: SOURCE }],
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          message: expect.stringContaining(`No file "${MISSING}" exists`),
          repair: { params: { path: MISSING, reason: "missing-source" } },
        },
      ],
    });

    const beyond = unwrap(
      await surface.call(
        "source_read",
        { target, selections: [{ path: PATH, startLine: 99 }] },
        context(91),
      ),
    );
    expect(beyond).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });

    const none = unwrap(
      await surface.call(
        "source_read",
        { target, selections: [{ path: MISSING }, { path: GONE }] },
        context(92),
      ),
    );
    expect(none).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { message: expect.stringContaining(MISSING) },
        { message: expect.stringContaining(GONE) },
      ],
    });
  });

  it("takes a moved head into a clean draft when no source changed, and refuses when another save changed source", async () => {
    const h = harness();
    const basis = await create(h);
    const profiled = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "other",
      basis,
      operation: "set-program-profile",
      programProfile: "relaxed",
    });
    expect(profiled.status, JSON.stringify(profiled)).toBe("saved");
    const edited = await h.coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement('title="old"', 'title="new"'),
    });
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    const competing = await h.coordinator.mutate({
      invocationId: invocation(4),
      attachmentKey: "other",
      basis: edited.savedBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello", "Other"),
    });
    expect(competing.status, JSON.stringify(competing)).toBe("saved");
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(5),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="new"', 'title="later"'),
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "stale-head" } } },
      ],
    });
  });

  describe("a saved result names every path its draft changed", () => {
    const EXTRA = "karst-programs/demo/Extra.ts";
    /** A saved program with a dirty draft that adds `EXTRA`, which the next request does not name. */
    async function dirty(h: ReturnType<typeof harness>) {
      const basis = await create(h);
      expect(
        await h.coordinator.mutate({
          invocationId: invocation(2),
          attachmentKey: "conversation",
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: { files: [{ kind: "write", path: EXTRA, source: "export const extra = 1;\n" }] },
          draftOnly: true,
        }),
      ).toMatchObject({ status: "drafted" });
    }

    it("an edit on a dirty draft: the request's path first, then the draft's, and on recovery", async () => {
      const h = harness();
      await dirty(h);
      const request = { target, ...replacement("Hello", "Saved") };
      const saved = unwrap(await h.surface.call("source_edit", request, context(3)));
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", paths: [PATH, EXTRA] });
      // The commit point stores the draft's paths: a recovery after a restart carries them.
      const recovered = unwrap(
        await h.start().surface.call("recover_write", { target }, context(3)),
      );
      expect(recovered).toMatchObject({ outcome: "recovered", result: { paths: [EXTRA, PATH] } });
    });

    it("an accepted draft names its paths, and its retry after a restart too", async () => {
      const h = harness();
      await dirty(h);
      const accept = {
        invocationId: invocation(3),
        attachmentKey: "conversation",
        operation: "accept-draft" as const,
      };
      const accepted = await h.coordinator.mutate(accept);
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ status: "saved", paths: [EXTRA] });
      expect(await h.start().coordinator.mutate(accept)).toEqual(accepted);
    });

    it("an edit on a clean draft names the paths its request wrote, as before", async () => {
      const h = harness();
      const basis = await create(h);
      // The patch's paths, as the tool surface named them before a saved result carried its own.
      const patch = `*** Begin Patch\n*** Update File: ${PATH}\n@@\n-${SOURCE.trimEnd()}\n+${SOURCE.trimEnd().replace("Hello", "Patched")}\n*** Add File: ${EXTRA}\n+export const extra = 1;\n*** End Patch`;
      const patched = unwrap(
        await h.surface.call("apply_patch", { target, basis, patch }, context(2)),
      );
      expect(patched, JSON.stringify(patched)).toMatchObject({ status: "saved" });
      const parsed = parsePatchEnvelopeV1(patch);
      if (!parsed.ok) throw new Error("the patch does not parse");
      expect(patched.paths).toEqual(parsed.value.paths);
      const edited = unwrap(
        await h.surface.call(
          "source_edit",
          {
            target,
            files: [
              { kind: "write", path: PATH, source: SOURCE },
              { kind: "write", path: EXTRA, source: "export const extra = 2;\n" },
            ],
          },
          context(3),
        ),
      );
      expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
      expect(edited.paths).toEqual([EXTRA, PATH]);
      expect(edited.note).toBeUndefined();
    });

    it("a drafted edit's result notes that the draft keeps it, and how to fix it", async () => {
      const h = harness();
      const basis = await create(h);
      const broken = SOURCE.replace("Hello</p>; }", "Hello</p>; }}");
      const edited = unwrap(
        await h.surface.call(
          "source_edit",
          { target, basis, files: [{ kind: "write", path: PATH, source: broken }] },
          context(2),
        ),
      );
      expect(edited, JSON.stringify(edited)).toMatchObject({
        status: "drafted",
        note: "Not saved. The working draft keeps your files: fix what the diagnostics name with replacements, and the next write saves the whole draft. discard_draft deletes all of it.",
      });
      const patch = `*** Begin Patch\n*** Update File: ${PATH}\n@@\n-${broken.trimEnd()}\n+${broken.trimEnd()} // still\n*** End Patch`;
      const patched = unwrap(
        await h.surface.call("apply_patch", { target, basis, patch }, context(3)),
      );
      expect(patched, JSON.stringify(patched)).toMatchObject({
        status: "drafted",
        note: "Not saved. The working draft keeps your files: fix what the diagnostics name with Update File hunks, and the next write saves the whole draft. discard_draft deletes all of it.",
      });
    });
  });

  it("invalidates dirty drafts after a competing owner save, reports them dirty until discarded, and never overwrites its successor", async () => {
    const h = harness();
    const basis = await create(h);
    expect(await h.coordinator.hasDirtyDraft()).toBe(false);
    await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement('title="old"', "title={}"),
    });
    expect(await h.coordinator.hasDirtyDraft()).toBe(true);
    if (basis.kind !== "program" || basis.intent !== "update")
      throw new Error("expected saved program basis");
    const current = (await h.service.open("demo"))!.head;
    const competing = await h.service.update({
      programId: "demo",
      expectedHead: basis.head,
      files: current.material.modules.map((file) => ({
        path: file.path,
        source: file.source.replace("Hello", "Other"),
      })),
    });
    expect(competing.kind).toBe("saved");
    const observed = await h.coordinator.observe("conversation");
    expect(observed.draft).toMatchObject({ dirty: true, invalidated: true });
    expect(observed.draftBasis).toEqual(basis);
    expect(await h.coordinator.hasDirtyDraft()).toBe(true);
    const rejected = await h.coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      basis,
      operation: "accept-draft",
    });
    expect(rejected.status).toBe("refused");
    expect((await h.service.open("demo"))!.head.material.modules[0]!.source).toContain("Other");
    const discarded = await h.coordinator.mutate({
      invocationId: invocation(4),
      attachmentKey: "conversation",
      basis,
      operation: "discard-draft",
    });
    expect(discarded.status).toBe("discarded");
    expect(discarded.draft.dirty).toBe(false);
    expect(await h.coordinator.hasDirtyDraft()).toBe(false);
  });

  describe("the commit point answers a retried invocation", () => {
    const edit = (n: number, source: string) => ({
      invocationId: invocation(n),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source }] },
    });
    /** A memory backing whose writes are lost while `kill.on`, as when the service stops. */
    function killable() {
      const memory = createMemorySourceTargetAuthoringBackingV1();
      const kill = { on: false };
      const backing: SourceTargetAuthoringBackingV1 = {
        read: () => memory.read(),
        replace: async (value) => {
          if (!kill.on) await memory.replace(value);
        },
        hold: async (value) => {
          if (!kill.on) await memory.hold(value);
        },
      };
      return { backing, kill };
    }
    const head = async (h: ReturnType<typeof harness>) =>
      (await h.service.open("demo"))!.head.material.modules[0]!.source;

    it("K1: a save stopped before its commit leaves nothing, and its retry runs once", async () => {
      const h = harness();
      await create(h);
      const failing = h.start({
        ...h.adapter(),
        async save() {
          throw new Error("killed before commit");
        },
      });
      const request = edit(20, SOURCE.replace("Hello", "Retried"));
      expect(await failing.coordinator.mutate(request)).toMatchObject({
        status: "uncertain",
        diagnostics: [
          { code: "KST_PROGRAM_SAVE_UNSETTLED", repair: { params: { outcome: "unknown" } } },
        ],
      });
      expect(await h.service.history("demo")).toHaveLength(1);
      // Nothing fences another call: the retry runs as new.
      const restarted = h.start();
      expect(await restarted.coordinator.mutate(request)).toMatchObject({ status: "saved" });
      expect(await restarted.coordinator.mutate(request)).toMatchObject({ status: "saved" });
      expect(await h.service.history("demo")).toHaveLength(2);
      expect(await head(h)).toContain("Retried");
    });

    it.each([false, true])(
      "K2: a save committed before its state write answers saved after a restart, its draft (dirty: %s) following it",
      async (dirty) => {
        const { backing, kill } = killable();
        const h = harness(backing);
        await create(h);
        if (dirty)
          expect(
            await h.coordinator.mutate({
              invocationId: invocation(19),
              attachmentKey: "conversation",
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: replacement('title="old"', "title={}"),
            }),
          ).toMatchObject({ status: "drafted", draft: { dirty: true } });
        const request = dirty
          ? {
              invocationId: invocation(20),
              attachmentKey: "conversation",
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: replacement("title={}", 'title="new"'),
            }
          : edit(20, SOURCE.replace("Hello", "Landed"));
        kill.on = true;
        const replied = await h.coordinator.mutate(request);
        kill.on = false;
        expect(replied, JSON.stringify(replied)).toMatchObject({ status: "saved" });
        const restarted = h.start();
        const retried = await restarted.coordinator.mutate(request);
        expect(retried).toMatchObject({
          status: "saved",
          savedBasis: replied.savedBasis,
          draft: { dirty: false, invalidated: false },
        });
        expect(await restarted.coordinator.recover(invocation(20))).toEqual(retried);
        expect(await h.service.history("demo")).toHaveLength(2);
        // The draft follows its own save: the next edit, sent without a basis, saves on it.
        const next = await restarted.coordinator.mutate(edit(21, SOURCE.replace("Hello", "Next")));
        expect(next.status, JSON.stringify(next)).toBe("saved");
        expect(await h.service.history("demo")).toHaveLength(3);
      },
    );

    it("K2: a draft another writer moved past does not follow, and a retry still answers from the pointer", async () => {
      const { backing, kill } = killable();
      const h = harness(backing);
      await create(h);
      const request = edit(20, SOURCE.replace("Hello", "Landed"));
      kill.on = true;
      const replied = await h.coordinator.mutate(request);
      kill.on = false;
      expect(replied).toMatchObject({ status: "saved" });
      const restarted = h.start();
      // `other` saves next: the pointer names its save, not `conversation`'s.
      expect(
        await restarted.coordinator.mutate({
          ...edit(21, SOURCE.replace("Hello", "Other")),
          attachmentKey: "other",
        }),
      ).toMatchObject({ status: "saved" });
      expect((await restarted.coordinator.observe("conversation")).draft.dirty).toBe(false);
      // Each revision records its save's key: the earlier one, sent again, answers saved.
      const retried = await restarted.coordinator.mutate(request);
      expect(retried).toMatchObject({ status: "saved", savedBasis: replied.savedBasis });
      expect(await restarted.coordinator.recover(invocation(20))).toEqual(retried);
      expect(await h.service.history("demo")).toHaveLength(3);
      expect(await head(h)).toContain("Other");
    });

    it.each(["profile", "source"] as const)(
      "K2: a save another attachment's %s save followed is answered saved once, not applied again",
      async (other) => {
        const { backing, kill } = killable();
        const h = harness(backing);
        await create(h);
        const request = {
          invocationId: invocation(20),
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement("Hello", "Hello!"),
        };
        kill.on = true;
        const replied = await h.coordinator.mutate(request);
        kill.on = false;
        expect(replied).toMatchObject({ status: "saved" });
        const restarted = h.start();
        expect(
          await restarted.coordinator.mutate(
            other === "profile"
              ? {
                  invocationId: invocation(21),
                  attachmentKey: "other",
                  basis: replied.savedBasis,
                  operation: "set-program-profile",
                  programProfile: "relaxed",
                }
              : {
                  invocationId: invocation(21),
                  attachmentKey: "other",
                  adapter: SOURCE_EDIT_ADAPTER_V2,
                  request: replacement("Hello!", "Hello! Other"),
                },
          ),
        ).toMatchObject({ status: "saved" });
        const retried = await restarted.coordinator.mutate(request);
        expect(retried, JSON.stringify(retried)).toMatchObject({
          status: "saved",
          savedBasis: replied.savedBasis,
        });
        expect(await restarted.coordinator.mutate(request)).toEqual(retried);
        expect(await h.service.history("demo")).toHaveLength(3);
        expect((await head(h)).match(/Hello!/gu)).toHaveLength(1);
        expect(await head(h)).not.toContain("Hello!!");
      },
    );

    /** The head's successor with unchanged material: requalification's, or a program tool's (no key). */
    async function successor(h: ReturnType<typeof harness>, origin?: "requalification") {
      const program = (await h.service.open("demo"))!;
      const saved = await h.store.update({
        programId: "demo",
        expectedHead: program.head.revisionId,
        material: program.head.material,
        selector,
        compatibility: { verdict: "qualified", diagnostics: [] },
        interpreted: await h.service.interpreted({
          programId: "demo",
          revisionId: program.head.revisionId,
        }),
        ...(origin === undefined ? {} : { origin }),
      });
      expect(saved.kind).toBe("saved");
    }

    it.each(["conversation", "other"])(
      "K2: a save under another key that reuses a revision a failed save wrote is still found (%s)",
      async (attachment) => {
        const { backing, kill } = killable();
        const h = harness(backing);
        await create(h);
        const bump = (n: number, attachmentKey: string) => ({
          invocationId: invocation(n),
          attachmentKey,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement("Hello", "Hello!"),
        });
        // X writes its revision record; the pointer write fails.
        const store = h.store as unknown as { writePointer: (...args: unknown[]) => unknown };
        const writePointer = store.writePointer;
        store.writePointer = async () => {
          throw new Error("killed between revision and pointer");
        };
        expect((await h.coordinator.mutate(bump(20, "conversation"))).status).toBe("uncertain");
        store.writePointer = writePointer;
        // Z: the same edit on the same base under another key; its state write is lost.
        kill.on = true;
        const z = await h.start().coordinator.mutate(bump(30, attachment));
        kill.on = false;
        expect(z.status).toBe("saved");
        const retried = await h.start().coordinator.mutate(bump(30, attachment));
        expect(retried).toMatchObject({ status: "saved", savedBasis: z.savedBasis });
        expect(await h.service.history("demo")).toHaveLength(2);
        expect(await head(h)).not.toContain("Hello!!");
      },
    );

    it("a dirty draft the head moved past only by requalification keeps its bytes after a restart", async () => {
      const h = harness();
      await create(h);
      expect(
        await h.coordinator.mutate({
          invocationId: invocation(19),
          attachmentKey: "conversation",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement('title="old"', "title={}"),
        }),
      ).toMatchObject({ status: "drafted", draft: { dirty: true } });
      await successor(h, "requalification");
      const observed = await h.start().coordinator.observe("conversation");
      expect(observed.draft).toMatchObject({ dirty: true, invalidated: true });
      expect(observed.files.find((file) => file.path === PATH)!.source).toContain("title={}");
    });

    it("a clean draft follows its own save and the requalification after it", async () => {
      const { backing, kill } = killable();
      const h = harness(backing);
      await create(h);
      kill.on = true;
      const saved = await h.coordinator.mutate(edit(20, SOURCE.replace("Hello", "Landed")));
      kill.on = false;
      expect(saved.status).toBe("saved");
      await successor(h, "requalification");
      const headId = (await h.service.open("demo"))!.head.revisionId;
      const observed = await h.start().coordinator.observe("conversation");
      expect(observed).toMatchObject({
        basis: { head: headId },
        draft: { dirty: false, invalidated: false },
      });
    });

    it.each([false, true])(
      "K4: a save that throws after its commit answers from the pointer at once (lookup held: %s)",
      async (held) => {
        const h = harness();
        await create(h);
        const actual = h.adapter();
        let committed = false;
        const lost = h.start({
          ...actual,
          async save(plan, options) {
            await actual.save(plan, options);
            committed = true;
            throw new Error("reply lost");
          },
          // The commit point unreadable from the commit on.
          async lookupInvocation(id) {
            if (held && committed) throw new Error("history unavailable");
            return actual.lookupInvocation(id);
          },
        });
        const request = edit(20, SOURCE.replace("Hello", "Lost"));
        const answered = await lost.coordinator.mutate(request);
        expect(answered).toMatchObject(
          held
            ? {
                status: "uncertain",
                diagnostics: [
                  {
                    code: "KST_PROGRAM_SAVE_UNSETTLED",
                    repair: { params: { outcome: "unknown" } },
                  },
                ],
              }
            : { status: "saved", draft: { dirty: false } },
        );
        // The retry asks the commit point again, which answers saved; nothing saves twice.
        const restarted = h.start();
        expect(await restarted.coordinator.mutate(request)).toMatchObject({
          status: "saved",
          savedBasis: { head: (await h.service.open("demo"))!.head.revisionId },
        });
        expect(await h.service.history("demo")).toHaveLength(2);
        expect(await head(h)).toContain("Lost");
      },
    );

    it("a held confirmation another save moved past refuses on confirm; its exact retry asks the pointer", async () => {
      const h = harness();
      await create(h);
      const actual = h.adapter();
      const held = await h
        .start({
          ...actual,
          async save() {
            return {
              kind: "confirmation-required",
              confirmation: {
                operationId: invocation(40),
                assessmentId: `aa2_b3:${"a".repeat(32)}`,
                reasons: ["policy"],
              },
            };
          },
        })
        .coordinator.mutate(edit(40, SOURCE.replace("Hello", "Held")));
      expect(held.status, JSON.stringify(held)).toBe("confirmation-required");
      const restarted = h.start({ ...actual, confirmationPlan: (plan) => plan });
      expect(await restarted.coordinator.recover(invocation(40))).toMatchObject({
        status: "confirmation-required",
      });
      expect(await restarted.coordinator.confirm(invocation(40))).toMatchObject({
        status: "saved",
      });
      expect(await head(h)).toContain("Held");
      expect(await restarted.coordinator.confirm(invocation(40))).toMatchObject({
        status: "saved",
      });
      expect(await h.service.history("demo")).toHaveLength(2);
    });
  });

  it("re-admits program profile set and clear through the actual lifecycle surface with expected-head recovery", async () => {
    const h = harness();
    const basis = await create(h);
    const strictRefused = unwrap(
      await h.surface.call(
        "set_program_profile",
        { target, basis, programProfile: "strict" },
        context(10),
      ),
    );
    expect(strictRefused.status, JSON.stringify(strictRefused)).toBe("refused");
    expect((await h.service.open("demo"))!.head.material.programProfile).toBeNull();
    const relaxedSource = await h.coordinator.mutate({
      invocationId: invocation(11),
      attachmentKey: "conversation",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("export function Card", '"use relaxed";\nexport function Card'),
    });
    expect(relaxedSource.status, JSON.stringify(relaxedSource)).toBe("saved");
    const set = unwrap(
      await h.surface.call(
        "set_program_profile",
        { target, basis: relaxedSource.savedBasis, programProfile: "strict" },
        context(12),
      ),
    );
    expect(set.status, JSON.stringify(set)).toBe("saved");
    const material = (await h.service.open("demo"))!.head.material;
    expect(material.programProfile).toBe("strict");
    expect(material.sharedProfiles.client.modules).toContainEqual({
      modulePath: PATH,
      profile: "relaxed",
    });
    expect(material.modules[0]!.source).toContain('"use relaxed"');
    const same = unwrap(
      await h.surface.call(
        "set_program_profile",
        { target, basis: set.savedBasis, programProfile: "strict" },
        context(13),
      ),
    );
    expect(same.status).toBe("unchanged");
    expect(same.savedBasis).toEqual(set.savedBasis);
    const edited = await h.coordinator.mutate({
      invocationId: invocation(14),
      attachmentKey: "conversation",
      basis: set.savedBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello", "Edited"),
    });
    expect(edited.status).toBe("saved");
    expect((await h.service.open("demo"))!.head.material.programProfile).toBe("strict");
    const clear = unwrap(
      await h.surface.call(
        "set_program_profile",
        { target, basis: edited.savedBasis, programProfile: null },
        context(15),
      ),
    );
    expect(clear.status, JSON.stringify(clear)).toBe("saved");
    expect((await h.service.open("demo"))!.head.material.programProfile).toBeNull();
    expect(await h.start().coordinator.recover(invocation(15))).toEqual(clear);
    const stale = unwrap(
      await h.surface.call(
        "set_program_profile",
        { target, basis: set.savedBasis, programProfile: "relaxed" },
        context(16),
      ),
    );
    expect(stale).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    const observed = unwrap(await h.surface.call("source_list", { target }, context(17)));
    expect(observed.execution).toMatchObject({
      programProfile: null,
      admissionConfiguration: { interpreterProfile: "relaxed" },
      modules: [{ modulePath: PATH, profile: "relaxed" }],
    });
  });

  it("declares, replaces and clears attachment operations through the lifecycle surface", async () => {
    const main = {
      container: {
        kind: "declaration" as const,
        declaration: { scope: "module" as const, modulePath: "src/app.tsx", localName: "App" },
      },
      siteId: "s1",
    };
    const appRow = {
      container: { kind: "module" as const, modulePath: "src/app.tsx" },
      siteId: "s0",
    };
    const table = {
      revision: 2 as const,
      hosts: [{ host: 0, site: appRow, bindings: [] }],
      anchors: [
        {
          ref: main,
          host: 0,
          element: 0,
          before: { refused: "value-position" as const },
          after: { placement: "parent-tail" as const },
          handlers: [],
        },
      ],
    };
    const h = harness(undefined, {
      support: () => attachmentSupportFromTablesV1(new Map([["src/app.tsx#App" as never, table]])),
      rebase: async () => {
        throw new Error("one base");
      },
    });
    const unsaved = unwrap(
      await h.surface.call(
        "set_program_attachment",
        { target, basis: createBasis, attachment: null },
        context(70),
      ),
    );
    expect(unsaved).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }],
    });
    const basis = await create(h);
    const operation = {
      operationId: "card",
      kind: "insert-after",
      anchor: `${ROSTER}:src/app.tsx#App:s1`,
      entry: { modulePath: PATH, exportName: "Card" },
    };
    const declared = unwrap(
      await h.surface.call(
        "set_program_attachment",
        { target, basis, attachment: { operations: [operation] } },
        context(71),
      ),
    );
    expect(declared.status, JSON.stringify(declared)).toBe("saved");
    expect(declared.attachment).toEqual({
      base: selector,
      host: appRow,
      operations: [
        {
          operationId: "card",
          kind: "insert-after",
          placement: "parent-tail",
          priority: 0,
          anchor: main,
          entry: { modulePath: PATH, exportName: "Card" },
          dependencies: [],
        },
      ],
    });
    expect(
      (await h.service.open("demo"))!.head.material.attachment?.contract.operations,
    ).toHaveLength(1);
    const same = unwrap(
      await h.surface.call(
        "set_program_attachment",
        { target, basis: declared.savedBasis, attachment: { operations: [operation] } },
        context(72),
      ),
    );
    expect(same).toMatchObject({ status: "unchanged", attachment: declared.attachment });
    // The same contract at a newer base is a new revision: the one a suspended entry's repair names.
    const moved = await h.replaceApplication(
      "export function App() { return <main />; }\nexport function Badge() { return <b>Badge</b>; }\n",
    );
    const rebased = unwrap(
      await h.surface.call(
        "set_program_attachment",
        { target, basis: declared.savedBasis, attachment: { operations: [operation] } },
        context(77),
      ),
    );
    expect(rebased.status, JSON.stringify(rebased)).toBe("saved");
    expect(rebased.attachment.base).toEqual({
      acceptedRevisionId: moved.value.acceptedRevisionId,
      acceptedRecordId: moved.value.acceptedRecordId,
    });
    const before = unwrap(
      await h.surface.call(
        "set_program_attachment",
        {
          target,
          basis: rebased.savedBasis,
          attachment: { operations: [{ ...operation, kind: "insert-before" }] },
        },
        context(73),
      ),
    );
    expect(before).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED" }],
    });
    const foreign = unwrap(
      await h.surface.call(
        "set_program_attachment",
        {
          target,
          basis: rebased.savedBasis,
          attachment: {
            operations: [{ ...operation, anchor: `b3:${"d".repeat(32)}:src/app.tsx#App:s1` }],
          },
        },
        context(74),
      ),
    );
    expect(foreign).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_ATTACHMENT_OPERATIONS_INVALID",
          repair: {
            id: "declare-attachment-operations",
            params: { reason: "stale-roster", expected: ROSTER },
          },
        },
      ],
    });
    const handler = unwrap(
      await h.surface.call(
        "set_program_attachment",
        {
          target,
          basis: rebased.savedBasis,
          attachment: { operations: [{ ...operation, kind: "replace-handler" }] },
        },
        context(75),
      ),
    );
    expect(handler).toMatchObject({ outcome: "refused" });
    const cleared = unwrap(
      await h.surface.call(
        "set_program_attachment",
        { target, basis: rebased.savedBasis, attachment: null },
        context(76),
      ),
    );
    expect(cleared).toMatchObject({ status: "saved", attachment: null });
    expect((await h.service.open("demo"))!.head.material.attachment).toBeUndefined();
    expect(await h.start().coordinator.recover(invocation(71))).toEqual(
      expect.objectContaining({ status: "saved" }),
    );
  });
});

describe("expected draft on tool-host mutations and previews", () => {
  /** What a caller passes back from `observe`. */
  const expected = async (h: ReturnType<typeof harness>) => {
    const { draft } = await h.host.observe(target, "conversation", "draft");
    return { generation: draft.generation, dirty: draft.dirty };
  };
  const write = (source: string) => ({ files: [{ kind: "write", path: PATH, source }] });
  const headSource = async (h: ReturnType<typeof harness>) =>
    (await h.service.open("demo"))!.head.material.modules[0]!.source;
  const draftMoved = {
    status: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_TARGET_STALE",
        repair: { id: "reread-source-basis", params: { reason: "draft-moved" } },
      },
    ],
  };

  it("applies a write whose expected draft matches, and a retry of it returns the stored result", async () => {
    const h = harness();
    await create(h);
    const expectedDraft = await expected(h);
    const request = {
      context: context(2),
      expectedDraft,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: write(SOURCE.replace("Hello", "Written")),
    };
    const saved = await h.host.mutate(target, request);
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(saved.draft.generation).not.toBe(expectedDraft.generation);
    // Its own save moved the draft: the retry is answered from the record before the check.
    expect(await h.host.mutate(target, request)).toEqual(saved);
    expect(await h.host.recover(target, invocation(2))).toEqual(saved);
    await expect(
      h.host.mutate(target, {
        ...request,
        expectedDraft: { ...expectedDraft, generation: expectedDraft.generation + 1 },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    expect(await h.service.history("demo")).toHaveLength(2);
  });

  it.each([
    ["saved", replacement("Hello", "Other"), "Other"],
    ["drafted", replacement('title="old"', "title={}"), "Hello"],
  ] as const)(
    "refuses draft-moved after an intervening %s source_edit and keeps that edit",
    async (status, edit, head) => {
      const h = harness();
      await create(h);
      const expectedDraft = await expected(h);
      const intervening = unwrap(
        await h.surface.call("source_edit", { target, ...edit }, context(2)),
      );
      expect(intervening.status, JSON.stringify(intervening)).toBe(status);
      const before = await h.host.observe(target, "conversation", "draft");
      const refused = await h.host.mutate(target, {
        context: context(3),
        expectedDraft,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: write(SOURCE.replace("Hello", "Overwritten")),
      });
      expect(refused).toMatchObject({ ...draftMoved, draft: before.draft });
      expect(await h.host.recover(target, invocation(3))).toEqual(refused);
      const after = await h.host.observe(target, "conversation", "draft");
      expect(after.draft).toEqual(before.draft);
      expect(after.files).toEqual(before.files);
      expect(after.files[0]!.source).toContain(status === "drafted" ? "title={}" : "Other");
      expect(await headSource(h)).toContain(head);
      expect(await h.service.history("demo")).toHaveLength(status === "saved" ? 2 : 1);
    },
  );

  it("does not refuse when the head moved without changing source", async () => {
    const h = harness();
    const basis = await create(h);
    const expectedDraft = await expected(h);
    const profiled = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "other",
      basis,
      operation: "set-program-profile",
      programProfile: "relaxed",
    });
    expect(profiled.status, JSON.stringify(profiled)).toBe("saved");
    const saved = await h.host.mutate(target, {
      context: context(3),
      expectedDraft,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: write(SOURCE.replace("Hello", "Adopted")),
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(await headSource(h)).toContain("Adopted");
  });

  it("previews against a matching expected draft and refuses draft-moved after a draft move", async () => {
    const h = harness();
    await create(h);
    const expectedDraft = await expected(h);
    const preview = (draft: typeof expectedDraft) =>
      h.host.preview!(target, {
        attachmentKey: "conversation",
        expectedDraft: draft,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: write(SOURCE.replace("Hello", "Proposed")),
      });
    expect((await preview(expectedDraft)).outcome).toBe("previewed");
    expect(
      unwrap(
        await h.surface.call(
          "source_edit",
          { target, ...replacement('title="old"', "title={}") },
          context(2),
        ),
      ).status,
    ).toBe("drafted");
    expect(await preview(expectedDraft)).toMatchObject({
      outcome: "refused",
      diagnostics: draftMoved.diagnostics,
    });
    expect((await preview(await expected(h))).outcome).toBe("previewed");
  });
});

describe("catalog update admission and recovery", () => {
  async function updatePort(
    h: ReturnType<typeof harness>,
    failFirstSave = false,
    dropped?: Readonly<Record<string, readonly string[]>>,
  ) {
    const actual = h.adapter();
    const first = await actual.snapshot();
    const nextBasis: SourceTargetBasisV1 = {
      kind: "program",
      intent: "update",
      head: `mpr1_b3:${"f".repeat(32)}`,
    };
    const plan = { kind: "prepared-instance-update", id: "i:catalog" };
    let currentBasis = first.basis;
    let outcome: SourceTargetSaveOutcomeV1 | null = null;
    let shouldFail = failFirstSave;
    const prepareInstanceUpdate = vi.fn(async () => ({
      kind: "prepared" as const,
      plan,
      ...(dropped === undefined ? {} : { dropped }),
    }));
    let key: SourceInvocationKeyV1 | undefined;
    const save = vi.fn<SourceTargetAdapterV1["save"]>(async (submitted, options) => {
      expect(submitted).toEqual(plan);
      currentBasis = nextBasis;
      outcome = { kind: "saved", basis: nextBasis };
      key = options?.invocation;
      if (shouldFail) {
        shouldFail = false;
        throw new Error("save outcome lost");
      }
      return outcome;
    });
    // The pointer records the save's key.
    const lookupInvocation = vi.fn<SourceTargetAdapterV1["lookupInvocation"]>(async (id) =>
      outcome?.kind === "saved" && key?.invocationId === id
        ? { kind: "saved", basis: outcome.basis, key }
        : { kind: "absent" },
    );
    const snapshot: SourceTargetAdapterV1["snapshot"] = async () => ({
      ...(await actual.snapshot()),
      basis: currentBasis,
    });
    const port: SourceTargetAdapterV1 = {
      ...actual,
      snapshot,
      prepareInstanceUpdate,
      save,
      lookupInvocation,
      savesSince: async () => null,
    };
    return { port, plan, nextBasis, prepareInstanceUpdate, save, lookupInvocation };
  }

  it("reports an assembly update's dropped overrides on its saved result, also after recovery; a lost reply answers the reduced result", async () => {
    const dropped = { record: ["root/detail"] };
    const h = harness();
    const basis = await create(h);
    const update = await updatePort(h, false, dropped);
    const coordinator = h.start(update.port).coordinator;
    const request = {
      invocationId: invocation(114),
      attachmentKey: "conversation",
      basis,
      operation: "catalog-assembly-update" as const,
      assemblyId: "a:catalog",
      catalogChanges: { params: { withRecordPage: false } },
    };
    const saved = await coordinator.mutate(request);
    expect(update.prepareInstanceUpdate).toHaveBeenCalledWith(
      { kind: "assembly-update", id: "a:catalog", params: { withRecordPage: false } },
      expect.any(Object),
    );
    const recovered = await coordinator.recover(request.invocationId);
    expect(recovered).toMatchObject({
      status: "saved",
      savedBasis: update.nextBasis,
      assembly: { id: "a:catalog" },
      dropped,
    });
    expect(recovered).toEqual(saved);
    expect(await coordinator.mutate(request)).toEqual(recovered);
    // Answered from the invocation's record, never prepared or saved again.
    expect(update.save).toHaveBeenCalledTimes(1);
    // The assembly's changes are part of the invocation's exact request.
    await expect(
      coordinator.mutate({ ...request, catalogChanges: { params: { withRecordPage: true } } }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    await expect(
      coordinator.mutate({
        ...request,
        catalogChanges: { ...request.catalogChanges, repair: { kind: "skip", part: "record" } },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    expect(update.prepareInstanceUpdate).toHaveBeenCalledTimes(1);
    // A save whose reply was lost after its commit answers what the pointer says: its revision.
    const lostReply = await updatePort(h, true, dropped);
    const lost = await h.start(lostReply.port).coordinator.mutate({
      ...request,
      invocationId: invocation(115),
    });
    expect(lost).toMatchObject({ status: "saved", savedBasis: lostReply.nextBasis });
    expect(lost).not.toHaveProperty("dropped");
    expect(lostReply.lookupInvocation).toHaveBeenCalledWith(invocation(115));
  });

  it("recovers a routed create's and update's save through recover_write, each naming the object it changed", async () => {
    const identity = {
      id: "a:catalog",
      path: "src/Notes.assembly.ts",
      blueprint: { name: "MasterDetail", version: `v:${"a".repeat(32)}` },
      params: { collection: "notes" },
    };
    const parts = [{ part: "main", instance: "i:main", name: "NotesSelection", declared: [] }];
    const modules = [
      {
        path: "src/Notes.assembly.ts",
        change: "created" as const,
        lineCount: 1,
        utf8Bytes: 2,
        text: "x\n",
        shownLines: 1,
        continues: false,
      },
    ];
    const cases = [
      {
        entry: {
          kind: "assembly.create",
          blueprint: "MasterDetail",
          params: { collection: "notes" },
        },
        changed: { entries: [{ assembly: identity, parts, covered: true }], modules },
      },
      {
        entry: {
          kind: "assembly.update",
          id: "a:catalog",
          changes: { params: { withRemove: false } },
        },
        changed: { entries: [{ assembly: { id: "a:catalog" } }], modules },
      },
      {
        entry: {
          kind: "instance.create",
          template: { library: "RecordList" },
          fills: {},
          placement: { kind: "new-module", path: "karst-programs/demo/Notes.tsx" },
        },
        changed: {
          entries: [{ instance: { id: "i:new" }, name: "Notes", declared: [], covered: true }],
        },
      },
    ] as const;
    for (const [index, { entry, changed }] of cases.entries()) {
      const h = harness();
      const basis = await create(h);
      const update = await updatePort(h);
      const port: SourceTargetAdapterV1 = {
        ...update.port,
        prepareTemplateFills: async ([fill]) => ({
          kind: "prepared",
          plan: update.plan,
          templates: [
            "blueprint" in fill
              ? { covered: true, assembly: identity, parts }
              : { instance: "i:new", name: "Notes", covered: true, declared: [] },
          ],
          modules,
        }),
        prepareInstanceUpdate: async () => ({ kind: "prepared", plan: update.plan, modules }),
        instances: async () => ({
          kind: "planned",
          basis: "detach",
          files: [{ path: PATH, source: SOURCE.replace("Hello", "Detached") }],
        }),
        prepare: async () => ({ kind: "prepared", plan: update.plan }),
      };
      const { surface } = h.start(port);
      const name = JSON.stringify(entry);
      const request = { target, basis, ...one(entry) };
      expect(
        unwrap(await surface.call("application_write", request, context(130 + index))),
        name,
      ).toMatchObject({ status: "saved" });
      const recovered = unwrap(
        await surface.call("recover_write", { target }, context(130 + index)),
      );
      expect(recovered, name).toMatchObject({
        outcome: "recovered",
        result: { status: "saved", savedBasis: update.nextBasis, ...changed },
      });
      // The recovered result is the batch's: its one entry names the assembly, and nothing else moved to the top.
      for (const field of ["routed", "template", "instance", "assembly", "parts"])
        expect(recovered.result, `${name} ${field}`).not.toHaveProperty(field);
      if (entry.kind.startsWith("assembly")) {
        expect(recovered.result.entries[0].instance, name).toBeUndefined();
        if (!("part" in entry))
          expect(recovered.result.entries[0].assembly.part, name).toBeUndefined();
      }
      // The repeated call answers from the invocation's record and saves nothing again.
      expect(
        unwrap(await surface.call("application_write", request, context(130 + index))),
        name,
      ).toEqual(recovered.result);
      expect(update.save, name).toHaveBeenCalledTimes(1);
    }
  });

  it("recovers an instance's and an assembly's removal through recover_write, naming the object removed and its removal report", async () => {
    const removal = {
      instances: ["i:catalog"],
      declarations: [{ instance: "i:catalog", path: PATH, name: "Hello" }],
      routes: [],
      collections: [],
      kept: [{ path: PATH, reason: "code" as const }],
      deadLinks: [],
    };
    const cases = [
      {
        entry: { kind: "instance.remove", id: "i:catalog" },
        changed: { instance: { id: "i:catalog" }, removal },
      },
      {
        entry: { kind: "assembly.remove", id: "a:catalog", collections: "remove" },
        changed: {
          assembly: { id: "a:catalog" },
          removal: { ...removal, assembly: { id: "a:catalog", removed: ["main"], kept: [] } },
        },
      },
    ] as const;
    for (const [index, { entry, changed }] of cases.entries()) {
      const h = harness();
      const basis = await create(h);
      const update = await updatePort(h);
      const port: SourceTargetAdapterV1 = {
        ...update.port,
        instances: async () => ({
          kind: "planned",
          basis: "remove",
          files: [{ path: PATH, source: SOURCE.replace("Hello", "Removed") }],
          removal: changed.removal,
        }),
        prepare: async () => ({ kind: "prepared", plan: update.plan }),
      };
      const { surface } = h.start(port);
      const request = { target, basis, ...one(entry) };
      expect(
        unwrap(await surface.call("application_write", request, context(145 + index))),
        entry.kind,
      ).toMatchObject({ status: "saved" });
      const recovered = unwrap(
        await surface.call("recover_write", { target }, context(145 + index)),
      );
      expect(recovered, entry.kind).toMatchObject({
        outcome: "recovered",
        result: { status: "saved", savedBasis: update.nextBasis, entries: [changed] },
      });
      expect(
        unwrap(await surface.call("application_write", request, context(145 + index))),
        entry.kind,
      ).toEqual(recovered.result);
      expect(update.save, entry.kind).toHaveBeenCalledTimes(1);
    }
  });

  it("holds a detach whose admission needs approval in the working draft, which accept_draft saves with the relayed confirmation", async () => {
    for (const [index, entry] of (
      [
        { kind: "instance.detach", id: "i:catalog" },
        { kind: "assembly.detach", id: "a:catalog" },
      ] as const
    ).entries()) {
      const h = harness();
      const basis = await create(h);
      const update = await updatePort(h);
      const confirmation = {
        assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
        reasons: ["impact-gaps-relevant"] as [string],
      };
      const save = vi.fn<SourceTargetAdapterV1["save"]>(async (plan) =>
        (plan as { consent?: unknown }).consent === undefined
          ? {
              kind: "confirmation-required",
              confirmation: { ...confirmation, operationId: "adapter" },
            }
          : update.port.save(update.plan),
      );
      const { surface } = h.start({
        ...update.port,
        save,
        instances: async () => ({
          kind: "planned",
          basis: "detach",
          files: [{ path: PATH, source: SOURCE.replace("Hello", "Detached") }],
        }),
        prepare: async () => ({ kind: "prepared", plan: update.plan }),
        confirmationForPlan: (plan) =>
          (plan as { consent?: unknown }).consent === undefined ? confirmation : null,
        confirmationPlan: (plan, confirmationId) =>
          ({ ...(plan as object), consent: confirmationId }) as never,
      });
      // The marker-only edit stays in the draft; a detach takes no confirmation of its own.
      const asked = unwrap(
        await surface.call(
          "application_write",
          { target, basis, ...one(entry) },
          context(150 + index),
        ),
      );
      expect(asked, entry.kind).toMatchObject({
        status: "confirmation-required",
        draft: { dirty: true },
        confirmation,
      });
      expect(
        unwrap(await surface.call("accept_draft", { target, confirmation }, context(160 + index))),
        entry.kind,
      ).toMatchObject({ status: "saved", savedBasis: update.nextBasis, draft: { dirty: false } });
      expect(save, entry.kind).toHaveBeenCalledTimes(2);
    }
  });

  it("takes only its own object's id on each update kind, and carries a change of the other object to the adapter, whose module refuses it", async () => {
    const h = harness();
    const basis = await create(h);
    const update = await updatePort(h);
    const started = h.start(update.port);
    const write = (index: number, entry: object, at: SourceTargetBasisV1 = basis) =>
      started.surface.call(
        "application_write",
        { target, basis: at, ...one(entry) },
        context(index),
      );
    // An id of the other object refuses at the owner, naming the kind that takes it.
    for (const [kind, id, counterpart] of [
      ["instance.update", "a:catalog", "assembly.update"],
      ["assembly.update", "i:catalog", "instance.update"],
    ] as const) {
      expect(
        unwrap(
          await write(115, {
            kind,
            id,
            changes: { repair: { kind: "upgrade", versions: "current" } },
          }),
        ),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining(`which ${counterpart} takes`),
            repair: {
              id: "fix-source-request",
              params: {
                component: "application_write",
                reason: "request-shape",
                field: "operations[0].id",
              },
            },
          },
        ],
      });
    }
    // A malformed value refuses there too.
    for (const changes of [
      { override: "yes", fills: {} },
      { repair: { kind: "replace", discardEdits: false } },
      { resolutions: { "main:root/title": "merge" } },
    ]) {
      expect(
        unwrap(await write(118, { kind: "instance.update", id: "i:catalog", changes })),
      ).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { component: "application_write" } },
          },
        ],
      });
    }
    expect(update.prepareInstanceUpdate).not.toHaveBeenCalled();
    // The query's kind is the entry's; the changes go as given.
    await write(116, {
      kind: "instance.update",
      id: "i:catalog",
      changes: { params: { withRecordPage: false } },
    });
    expect(update.prepareInstanceUpdate).toHaveBeenLastCalledWith(
      { kind: "update", id: "i:catalog", params: { withRecordPage: false } },
      expect.any(Object),
    );
    const saved = unwrap(
      await write(
        117,
        {
          kind: "assembly.update",
          id: "a:catalog",
          changes: {
            params: { withRecordPage: false },
            resolutions: { "main:root/title": "take" },
          },
        },
        update.nextBasis,
      ),
    );
    expect(saved).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", assembly: { id: "a:catalog" } }],
    });
    expect(saved.entries[0].instance).toBeUndefined();
    expect(update.prepareInstanceUpdate).toHaveBeenLastCalledWith(
      {
        kind: "assembly-update",
        id: "a:catalog",
        params: { withRecordPage: false },
        resolutions: { "main:root/title": "take" },
      },
      expect.any(Object),
    );
  });

  it("carries override with a template instance's fills, and an assembly's replace repair, to the adapter", async () => {
    const fills = { title: { kind: "literal" as const, value: "first" } };
    const overridden = harness();
    const basis = await create(overridden);
    const update = await updatePort(overridden);
    const started = overridden.start(update.port);
    const routed = (changes: object) => ({
      operations: [{ kind: "instance.update", id: "i:catalog", changes }],
    });
    expect(
      unwrap(
        await started.surface.call(
          "application_write",
          { target, basis, ...routed({ fills, override: true }) },
          context(119),
        ),
      ),
    ).toMatchObject({
      status: "saved",
      savedBasis: update.nextBasis,
      entries: [{ outcome: "changed", instance: { id: "i:catalog" } }],
    });
    expect(update.prepareInstanceUpdate).toHaveBeenCalledWith(
      { kind: "update", id: "i:catalog", fills, override: true },
      expect.any(Object),
    );
    expect(update.prepareInstanceUpdate).toHaveBeenCalledTimes(1);
    expect(update.save).toHaveBeenCalledTimes(1);

    // The record's `replace` repair (KST_ASSEMBLY_RECORD_MISSING) is the assembly's own update.
    const restored = harness();
    const restoredBasis = await create(restored);
    const restore = await updatePort(restored);
    expect(
      unwrap(
        await restored.start(restore.port).surface.call(
          "application_write",
          {
            target,
            basis: restoredBasis,
            ...one({
              kind: "assembly.update",
              id: "a:catalog",
              changes: { repair: { kind: "replace" } },
            }),
          },
          context(120),
        ),
      ),
    ).toMatchObject({ status: "saved", entries: [{ assembly: { id: "a:catalog" } }] });
    expect(restore.prepareInstanceUpdate).toHaveBeenCalledWith(
      { kind: "assembly-update", id: "a:catalog", repair: { kind: "replace" } },
      expect.any(Object),
    );
  });

  it("refuses dirty and draft-only updates before asking the adapter to prepare", async () => {
    const dirtyHarness = harness();
    const basis = await create(dirtyHarness);
    const dirtyAdapter = await updatePort(dirtyHarness);
    const dirtyCoordinator = dirtyHarness.start(dirtyAdapter.port).coordinator;
    expect(
      await dirtyCoordinator.mutate({
        invocationId: invocation(114),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="old"', "title={}"),
      }),
    ).toMatchObject({ status: "drafted" });
    expect(
      await dirtyCoordinator.mutate({
        invocationId: invocation(115),
        attachmentKey: "conversation",
        basis,
        operation: "catalog-instance-update",
        instanceId: "i:catalog",
      }),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_WORKING_DRAFT_PENDING" }] });
    expect(dirtyAdapter.prepareInstanceUpdate).not.toHaveBeenCalled();

    const draftHarness = harness();
    const draftBasis = await create(draftHarness);
    const draftAdapter = await updatePort(draftHarness);
    const draftResult = await draftHarness.start(draftAdapter.port).coordinator.mutate({
      invocationId: invocation(116),
      attachmentKey: "conversation",
      basis: draftBasis,
      operation: "catalog-instance-update",
      instanceId: "i:catalog",
      draftOnly: true,
    });
    expect(draftResult).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_DRAFT_TURN_WRITE_REFUSED" }],
    });
    expect(draftAdapter.prepareInstanceUpdate).not.toHaveBeenCalled();
  });
});

describe("host element edits (nf-edit)", () => {
  // A hand-written marker: the instance reads diverged, and it owns `Owned` all the same.
  const MARKER = instanceMarker({
    fills: {},
    id: "i:owned",
    item: "library:RecordList",
    seal: `b3:${"1".repeat(32)}`,
    version: `v:${"2".repeat(32)}`,
  });
  const PROGRAM = `${MARKER}
function Owned() { return <b title="owned">Owned</b>; }
export default function Main() {
  const LIMIT = 2;
  return <main><p title="old">Hello</p><Owned />{[1, LIMIT].map((n) => <i title="each">{n}</i>)}</main>;
}
`;
  /** A saved program with template ports, its accepted observation, and the node handle and address of each element by its opening text. */
  async function program() {
    const h = harness(undefined, undefined, { templates: true });
    await h.store.writeCatalogRecords(fixtureCatalogRecordRows());
    const created = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: PROGRAM }] },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    return { h, basis: created.savedBasis!, ...(await elements(h)) };
  }
  async function elements(h: ReturnType<typeof harness>) {
    const observed = await h.host.observe(target, "conversation", "accepted");
    const element = (opening: string) => {
      const fact = observed.semantic!.rows.find(
        (row) => row.row.kind === "element" && row.source.startsWith(opening),
      );
      if (fact === undefined) throw new Error(`no element ${opening}`);
      return {
        address: fact.address,
        handle: {
          kind: "node" as const,
          path: fact.coverage.path,
          id: fact.row.contentId,
          occurrence: fact.row.occurrencePath.map((step) => step.index),
        },
      };
    };
    return { observed, element };
  }
  const edit = (
    h: ReturnType<typeof harness>,
    index: number,
    basis: SourceTargetBasisV1,
    nfEdit: SourceTargetNfEditV1,
    extra: { readonly draftOnly?: true } = {},
  ) =>
    h.host.mutate(target, {
      context: context(index),
      basis,
      operation: "nf-edit",
      nfEdit,
      ...extra,
    });
  const sourceOf = async (h: ReturnType<typeof harness>) =>
    (await h.service.open("demo"))!.head.material.modules[0]!.source;

  it("saves an attribute and a text of one element and reads them back from accepted source", async () => {
    const { h, basis, element } = await program();
    const p = element("<p").handle;
    const saved = await edit(h, 2, basis, {
      operations: [
        { kind: "jsx.property.set", target: p, name: "title", valueExpression: '"new"' },
        { kind: "jsx.content.set", target: p, content: { kind: "text", text: "Welcome home!" } },
      ],
    });
    // The single nf-edit result shape: modules, and no batch entries.
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      draft: { dirty: false },
      diagnostics: [],
      modules: [{ path: PATH, change: "spliced" }],
    });
    expect(saved).not.toHaveProperty("entries");
    expect(saved).not.toHaveProperty("application");
    expect(saved.savedBasis).not.toEqual(basis);
    expect(await sourceOf(h)).toMatch(/<p title="new">\s*Welcome home!\s*<\/p>/u);
    const accepted = await h.host.observe(target, "conversation", "accepted");
    expect(accepted.basis).toEqual(saved.savedBasis);
    expect(accepted.files[0]!.source).toBe(await sourceOf(h));
    // The same values again change no module: nothing is saved, and the result names the saved basis.
    const again = (await elements(h)).element("<p").handle;
    const unchanged = await edit(h, 3, saved.savedBasis!, {
      operations: [
        { kind: "jsx.property.set", target: again, name: "title", valueExpression: '"new"' },
      ],
    });
    expect(unchanged).toMatchObject({
      status: "unchanged",
      diagnostics: [],
      savedBasis: saved.savedBasis,
    });
    expect(unchanged).not.toHaveProperty("modules");
    expect(unchanged).not.toHaveProperty("application");
    expect(await h.service.history("demo")).toHaveLength(2);
  });

  it("reads owned declarations, element facts and declaration facts through the classifier catalog port", async () => {
    const { h, observed, element } = await program();
    const port = await programClassifierCatalog(() => h.service)({ target, observed });
    if ("refused" in port) throw new Error(JSON.stringify(port));
    const main = observed.semantic!.rows.find((row) =>
      row.source.startsWith("export default function Main"),
    )!;
    expect(await port.ownedDeclarations!()).toEqual([
      {
        instance: "i:owned",
        path: PATH,
        name: "Owned",
        index: main.row.occurrencePath[0]!.index - 1,
      },
    ]);
    expect(await port.elementFacts!(element("<p").address)).toEqual({
      element: element("<p").handle,
      tag: { kind: "intrinsic", tag: "p" },
      attributes: [{ name: "title", spreadAfter: false, value: "string", text: "old" }],
      spread: false,
      content: { kind: "text", text: "Hello" },
      holder: {
        kind: "element",
        parent: element("<main>").handle,
        children: [element("<p").handle, element("<Owned").handle],
      },
      writable: true,
      executor: "interpreter",
      renderScope: { scope: "once" },
    });
    expect(await port.elementFacts!(element("<b title").address)).toMatchObject({
      instance: "i:owned",
      writable: true,
      content: { kind: "text", text: "Owned" },
    });
    expect(await port.elementFacts!(element("<Owned").address)).toMatchObject({
      tag: { kind: "project", component: { path: PATH, name: "Owned" } },
      renderScope: { scope: "once" },
    });
    expect(
      ((await port.elementFacts!(element("<Owned").address)) as { instance?: string }).instance,
    ).toBeUndefined();
    expect(await port.elementFacts!(element("<i").address)).toMatchObject({
      renderScope: { scope: "repeated", reason: "loop" },
    });
    // An application element is read and is not the target's to write.
    expect(await port.elementFacts!(element("<main />").address)).toMatchObject({
      writable: false,
    });
    expect(
      await port.elementFacts!({ ...element("<p").address, rosterId: `b3:${"9".repeat(32)}` }),
    ).toMatchObject({ refused: [{ code: "KST_SOURCE_TARGET_STALE" }] });
    // A declaration is read at the NF node its roster row names; a program module is interpreted.
    const declaration = (opening: string) =>
      observed.semantic!.rows.find(
        (row) => row.row.kind === "declaration" && row.source.startsWith(opening),
      )!.address;
    expect(await port.declarationFacts!(declaration("const LIMIT"))).toMatchObject({
      form: "const",
      value: { kind: "number", value: 2 },
      scope: {
        kind: "component",
        component: { path: PATH, name: "Main" },
        renderScope: { scope: "once" },
      },
      writable: true,
      executor: "interpreter",
    });
    expect(await port.declarationFacts!(declaration("function Owned"))).toBeUndefined();
    expect(
      await port.declarationFacts!({
        ...declaration("const LIMIT"),
        rosterId: `b3:${"9".repeat(32)}`,
      }),
    ).toMatchObject({ refused: [{ code: "KST_SOURCE_TARGET_STALE" }] });
  });

  // An NF node operation names its nodes by address, which no program has: a program's element
  // edits are a host's nf-edit entries.
  it("takes application-write nf-edit entries by node handle, and refuses an NF node operation", async () => {
    const { h, element } = await program();
    const p = element("<p").handle;
    const write = (index: number, operations: readonly unknown[]) =>
      h.coordinator.mutate({
        invocationId: invocation(index),
        attachmentKey: "conversation",
        operation: "application-write",
        applicationWrite: { operations } as never,
      });
    const edit = (...operations: readonly unknown[]) => ({
      kind: "nf-edit",
      nfEdit: { operations },
    });
    // A move of the instance reference refuses under its own entry's index, between the edits of p.
    const owned = await write(2, [
      edit({ kind: "jsx.property.set", target: p, name: "title", valueExpression: '"new"' }),
      edit({
        kind: "jsx.move",
        target: element("<Owned").handle,
        parent: element("<main").handle,
        placement: { kind: "first" },
      }),
      edit({ kind: "jsx.content.set", target: p, content: { kind: "text", text: "Welcome" } }),
    ]);
    expect(owned).toMatchObject({
      status: "refused",
      application: { entries: [{ index: 1, outcome: "refused" }] },
      diagnostics: [{ code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE" }],
    });
    const saved = await write(4, [
      edit(
        { kind: "jsx.property.set", target: p, name: "title", valueExpression: '"new"' },
        { kind: "jsx.content.set", target: p, content: { kind: "text", text: "Welcome" } },
      ),
    ]);
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      application: { entries: [{ index: 0, outcome: "changed" }] },
    });
    expect(await sourceOf(h)).toMatch(/<p title="new">\s*Welcome\s*<\/p>/u);
    const addressed = await write(3, [{ kind: "jsx.remove", target: "an-element-address" }]);
    expect(addressed).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(
            "jsx.remove is not supported on a program: change a program's source with source_edit",
          ),
          repair: { params: { reason: "unsupported-operation", index: 0 } },
        },
      ],
    });
  });

  it("refuses any other operation, a write outside the program, a draft-only turn, a dirty draft and a stale basis", async () => {
    const { h, basis, element } = await program();
    const p = element("<p").handle;
    const set = {
      kind: "jsx.property.set" as const,
      target: p,
      name: "title",
      valueExpression: '"new"',
    };
    expect(
      await edit(h, 2, basis, { operations: [set, { kind: "jsx.replace", target: p }] } as never),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "nf-edit", reason: "unsupported-operation", index: 1 },
          },
        },
      ],
    });
    // A structural operation is its edit's only operation.
    expect(
      await edit(h, 13, basis, { operations: [set, { kind: "jsx.remove", target: p }] }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations" },
          },
        },
      ],
    });
    // One edit names one element; a scope written as absent is the same request, not a throw.
    expect(
      await edit(h, 11, basis, {
        operations: [set, { ...set, target: element("<i").handle }],
        scope: "all",
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: {
              component: "nf-edit",
              reason: "request-shape",
              field: "nfEdit.operations[1].target",
              index: 1,
            },
          },
        },
      ],
    });
    expect(
      await edit(h, 12, basis, { operations: [set], scope: undefined } as never, {
        draftOnly: true,
      }),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_DRAFT_TURN_WRITE_REFUSED" }] });
    expect(
      await edit(h, 3, basis, {
        operations: [{ ...set, target: element("<main />").handle }],
        scope: "all",
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_PROGRAM_SOURCE_INVALID",
          repair: { params: { reason: "outside-program", path: "src/app.tsx" } },
        },
      ],
    });
    expect(await edit(h, 4, basis, { operations: [set] }, { draftOnly: true })).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_DRAFT_TURN_WRITE_REFUSED",
          repair: { id: "edit-draft-with-source-tools", params: { tool: "nf-edit" } },
        },
      ],
    });
    expect(await sourceOf(h)).toBe(PROGRAM);

    expect(
      await h.coordinator.mutate({
        invocationId: invocation(5),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="old"', "title={}"),
      }),
    ).toMatchObject({ status: "drafted" });
    expect(await edit(h, 6, basis, { operations: [set] })).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: { id: "settle-working-draft", params: { tool: "nf-edit", pendingCount: 1 } },
        },
      ],
    });
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(7),
        attachmentKey: "conversation",
        operation: "discard-draft",
      }),
    ).toMatchObject({ status: "discarded" });

    const saved = await edit(h, 8, basis, { operations: [set] });
    expect(saved).toMatchObject({ status: "saved" });
    // The earlier basis no longer names the head; nothing is re-targeted.
    expect(
      await edit(h, 9, basis, { operations: [{ ...set, valueExpression: '"later"' }] }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "stale-head" } } },
      ],
    });
    // A handle of the earlier revision does not name a node of the new head.
    expect(
      await edit(h, 10, saved.savedBasis!, {
        operations: [{ ...set, valueExpression: '"later"' }],
      }),
    ).toMatchObject({ status: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }] });
    expect(await sourceOf(h)).toContain('title="new"');
  });

  it("answers a retried invocation from its record, and runs one whose save did not commit anew", async () => {
    const { h, basis, element } = await program();
    const operation = {
      kind: "jsx.property.set" as const,
      target: element("<i").handle,
      name: "title",
      valueExpression: '"new"',
    };
    const nfEdit: SourceTargetNfEditV1 = { operations: [operation], scope: "all" };
    const actual = h.adapter();
    let failSave = true;
    const interrupted: SourceTargetAdapterV1 = {
      ...actual,
      async save(plan) {
        if (failSave) {
          failSave = false;
          throw new Error("interrupted before commit");
        }
        return actual.save(plan);
      },
    };
    const request = {
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      operation: "nf-edit" as const,
      nfEdit,
    };
    expect(await h.start(interrupted).coordinator.mutate(request)).toMatchObject({
      status: "uncertain",
    });
    expect(await sourceOf(h)).toBe(PROGRAM);
    // Nothing of a save that did not commit is kept.
    expect((await h.backing.read())!.invocations).not.toHaveProperty(invocation(2));
    // Its retry, after a restart, runs it anew.
    const restarted = h.start(h.adapter());
    expect(await restarted.coordinator.recover(invocation(2))).toBeNull();
    const recovered = await restarted.coordinator.mutate(request);
    expect(recovered, JSON.stringify(recovered)).toMatchObject({
      status: "saved",
      modules: [{ path: PATH, change: "spliced" }],
    });
    expect(await sourceOf(h)).toContain('<i title="new">');
    expect(await restarted.coordinator.mutate(request)).toEqual(recovered);
    expect(await h.service.history("demo")).toHaveLength(2);
    // The edit and its scope are the invocation's exact request.
    await expect(
      restarted.coordinator.mutate({ ...request, nfEdit: { operations: nfEdit.operations } }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    await expect(
      restarted.coordinator.mutate({
        ...request,
        nfEdit: { ...nfEdit, operations: [{ ...operation, name: "class" }] },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
  });

  it("takes one collection.field.add as the whole edit, hands the adapter its owned form, and refuses it on a program target", async () => {
    const { h, basis, element } = await program();
    const add = {
      kind: "collection.field.add" as const,
      module: { kind: "module" as const, path: PATH },
      collection: "people",
      fields: [{ name: "age", type: "number", required: true, default: 0 }],
    };
    const actual = h.adapter();
    const prepareBatch = vi.fn(actual.prepareBatch!);
    const coordinator = h.start({ ...actual, prepareBatch }).coordinator;
    const request = {
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      operation: "nf-edit" as const,
      nfEdit: { operations: [add] },
    };
    // A program declares no collection: planning refuses the edit before anything executes.
    const refused = await coordinator.mutate(request);
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_COLLECTION_FIELD_ADD_REFUSED",
          repair: {
            id: "fix-collection-field",
            params: { collection: "people", reason: "no-declaration" },
          },
        },
      ],
    });
    expect(prepareBatch).toHaveBeenCalledTimes(1);
    expect(prepareBatch.mock.calls[0]![0]).toEqual({
      entries: [{ kind: "nf-edit", nfEdit: { operations: [add] } }],
    });
    // The owned edit is the invocation's exact request, whatever order a descriptor's members come in.
    const reordered = {
      operations: [
        { ...add, fields: [{ name: "age", default: 0, type: "number", required: true }] },
      ],
    };
    expect(await coordinator.mutate({ ...request, nfEdit: reordered })).toEqual(refused);
    await expect(
      coordinator.mutate({ ...request, nfEdit: { operations: [{ ...add, collection: "teams" }] } }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    expect(prepareBatch).toHaveBeenCalledTimes(1);

    // The shape rule is checked before the adapter: never beside an element operation, and no scope.
    const set = {
      kind: "jsx.property.set" as const,
      target: element("<p").handle,
      name: "title",
      valueExpression: '"new"',
    };
    expect(
      await coordinator.mutate({
        ...request,
        invocationId: invocation(3),
        nfEdit: { operations: [set, add] },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "nf-edit", reason: "request-shape", field: "nfEdit.operations" },
          },
        },
      ],
    });
    expect(
      await coordinator.mutate({
        ...request,
        invocationId: invocation(4),
        nfEdit: { operations: [add], scope: "all" },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            params: { component: "nf-edit", reason: "request-shape", field: "nfEdit.scope" },
          },
        },
      ],
    });
    expect(prepareBatch).toHaveBeenCalledTimes(1);
    expect(await sourceOf(h)).toBe(PROGRAM);
    expect(await h.service.history("demo")).toHaveLength(1);
  });

  it("saves an edit on a program through its batch planner, keeping the export guard (KST_EDIT_OPERATION_REFUSED)", async () => {
    const h = harness(undefined, undefined, { templates: true });
    const panelPath = "karst-programs/demo/Panel.tsx";
    const created = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: PATH,
            source:
              'function Twice() { return <b title="twice">t</b>; }\nfunction Solo() { return <tt>s</tt>; }\nexport default function Main() { return <main><p title="old">Hello</p><Twice /><Twice /><p title="solo"><Solo /></p></main>; }\n',
          },
          {
            kind: "write",
            path: panelPath,
            source: 'export function Panel() { return <div title="panel">panel</div>; }\n',
          },
        ],
      },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    const basis = created.savedBasis!;
    /** The first node of `path` in the accepted program that `matches`, as a node handle. */
    const accepted = async () => {
      const { files } = await normalizeProgramSourcesV1(
        (await h.coordinator.observe("conversation", "accepted")).context,
        NO_CATALOG_RECORDS_V1,
        new Set([PATH, panelPath]),
      );
      return (path: string, matches: (node: NormNode) => boolean) => {
        const found: { kind: "node"; path: string; id: string; occurrence: readonly number[] }[] =
          [];
        const walk = (here: NormNode, occurrence: readonly number[]): void => {
          if (matches(here)) found.push({ kind: "node", path, id: here.id, occurrence });
          here.children.forEach((child, slot) => walk(child, [...occurrence, slot]));
        };
        walk((files as readonly NormFile[]).find((file) => file.path === path)!.nf, []);
        return found[0]!;
      };
    };
    const handle = await accepted();
    const titled = (title: string) => (here: NormNode) =>
      Element.is(here) &&
      Element.attrs(here).some(
        (attr) =>
          Attr.is(attr) &&
          Attr.name(attr) === "title" &&
          StrLit.is(Attr.value(attr)) &&
          StrLit.value(Attr.value(attr) as never) === title,
      );
    const history = async () => (await h.service.history("demo"))!.length;
    // A move that exports Twice, still mounted in Main, would make it a new client entry of the program.
    const exported = await h.host.mutate(target, {
      context: context(2),
      basis,
      operation: "nf-edit",
      nfEdit: {
        scope: "all",
        operations: [
          {
            kind: "jsx.move",
            target: handle(PATH, (here) => Element.is(here) && Element.tag(here) === "Twice"),
            parent: handle(panelPath, titled("panel")),
            placement: { kind: "last" },
          },
        ],
      } as never,
    });
    expect(exported).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_OPERATION_REFUSED",
          repair: { id: "fix-nf-operation", params: { reason: "reserved-export", path: PATH } },
        },
      ],
    });
    expect(await history()).toBe(1);
    const saved = await h.host.mutate(target, {
      context: context(3),
      basis,
      operation: "nf-edit",
      nfEdit: {
        operations: [
          {
            kind: "jsx.property.set",
            target: handle(PATH, titled("old")),
            name: "title",
            valueExpression: '"new"',
          },
        ],
      } as never,
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      modules: [{ path: PATH, change: "spliced" }],
    });
    expect(
      (await h.service.open("demo"))!.head.material.modules.find((module) => module.path === PATH)!
        .source,
    ).toContain('<p title="new">');
    expect(await history()).toBe(2);
    // A move to another module saves, and takes along the component only the moved element mounts.
    const after = await accepted();
    const moved = await h.host.mutate(target, {
      context: context(4),
      basis: saved.savedBasis!,
      operation: "nf-edit",
      nfEdit: {
        scope: "all",
        operations: [
          {
            kind: "jsx.move",
            target: after(PATH, titled("solo")),
            parent: after(panelPath, titled("panel")),
            placement: { kind: "last" },
          },
        ],
      } as never,
    });
    expect(moved, JSON.stringify(moved)).toMatchObject({ status: "saved" });
    const modules = (await h.service.open("demo"))!.head.material.modules;
    expect(modules.find((module) => module.path === panelPath)!.source).toMatch(
      /^function Solo\(\)/mu,
    );
    expect(modules.find((module) => module.path === PATH)!.source).not.toContain("Solo");
  });
});

// The classifier saves its several-targets round as one such batch.
describe("host batches of updates and element edits (application-write)", () => {
  // A hand-written marker: the instance reads diverged, and it owns `Owned` all the same.
  const MARKER = instanceMarker({
    fills: {},
    id: "i:owned",
    item: "library:RecordList",
    seal: `b3:${"1".repeat(32)}`,
    version: `v:${"2".repeat(32)}`,
  });
  const PROGRAM = `${MARKER}
function Owned() { return <b title="owned">Owned</b>; }
export default function Main() {
  return <main><p title="old">Hello</p><Owned />{[1, 2].map((n) => <i title="each">{n}</i>)}</main>;
}
`;
  type Handle = {
    readonly kind: "node";
    readonly path: string;
    readonly id: string;
    readonly occurrence: readonly number[];
  };
  /** A saved program with template ports, and the node handle of each accepted element by its opening text. */
  async function program() {
    const h = harness(undefined, undefined, { templates: true });
    await h.store.writeCatalogRecords(fixtureCatalogRecordRows());
    const created = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: PROGRAM }] },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    return { h, basis: created.savedBasis!, element: await elements(h) };
  }
  async function elements(h: ReturnType<typeof harness>) {
    const observed = await h.host.observe(target, "conversation", "accepted");
    return (opening: string): Handle => {
      const fact = observed.semantic!.rows.find(
        (row) => row.row.kind === "element" && row.source.startsWith(opening),
      );
      if (fact === undefined) throw new Error(`no element ${opening}`);
      return {
        kind: "node",
        path: fact.coverage.path,
        id: fact.row.contentId,
        occurrence: fact.row.occurrencePath.map((step) => step.index),
      };
    };
  }
  /** One element entry: the element's title, for every place it renders with `all`. */
  const titled = (element: Handle, value: string, all = false) => ({
    kind: "nf-edit" as const,
    nfEdit: {
      operations: [
        {
          kind: "jsx.property.set" as const,
          target: element,
          name: "title",
          valueExpression: JSON.stringify(value),
        },
      ],
      ...(all ? { scope: "all" as const } : {}),
    },
  });
  const save = (
    h: ReturnType<typeof harness>,
    index: number,
    basis: SourceTargetBasisV1,
    entries: unknown,
    extra: { readonly draftOnly?: true } = {},
  ) =>
    h.host.mutate(target, {
      context: context(index),
      basis,
      operation: "application-write",
      applicationWrite: { operations: entries as never },
      ...extra,
    });
  const sourceOf = async (h: ReturnType<typeof harness>) =>
    (await h.service.open("demo"))!.head.material.modules[0]!.source;

  it("saves two element edits as one revision, names each entry by its submitted index, and reads them back from accepted source", async () => {
    const { h, basis, element } = await program();
    const saved = await save(h, 2, basis, [
      titled(element("<p"), "new"),
      titled(element("<i"), "every", true),
    ]);
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      draft: { dirty: false },
      modules: [{ path: PATH, change: "spliced" }],
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await h.service.history("demo")).toHaveLength(2);
    const accepted = await h.host.observe(target, "conversation", "accepted");
    expect(accepted.basis).toEqual(saved.savedBasis);
    expect(accepted.files[0]!.source).toBe(await sourceOf(h));
    expect(accepted.files[0]!.source).toContain('<p title="new">');
    expect(accepted.files[0]!.source).toContain('<i title="every">');
    // An entry that changes no module is left out of the save and keeps its index; a set of them saves nothing.
    const again = await elements(h);
    const partly = await save(h, 3, saved.savedBasis!, [
      titled(again("<p"), "new"),
      titled(again("<i"), "each", true),
    ]);
    expect(partly, JSON.stringify(partly)).toMatchObject({
      status: "saved",
      application: {
        entries: [
          { index: 0, outcome: "unchanged" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await sourceOf(h)).toMatch(/<p title="new">[\s\S]*<i title="each">/u);
    const last = await elements(h);
    expect(
      await save(h, 4, partly.savedBasis!, [
        titled(last("<p"), "new"),
        titled(last("<i"), "each", true),
      ]),
    ).toMatchObject({
      status: "unchanged",
      application: {
        entries: [
          { index: 0, outcome: "unchanged" },
          { index: 1, outcome: "unchanged" },
        ],
      },
    });
    expect(await h.service.history("demo")).toHaveLength(3);
  });

  it("refuses a draft-only turn and a dirty draft before the adapter, and an entry's refusal leaves the head unchanged", async () => {
    const { h, basis, element } = await program();
    const actual = h.adapter();
    const prepareBatch = vi.fn(actual.prepareBatch!);
    const started = h.start({ ...actual, prepareBatch });
    let next = 2;
    const submit = (entries: unknown, extra: { readonly draftOnly?: true } = {}) =>
      started.host.mutate(target, {
        context: context(next++),
        basis,
        operation: "application-write",
        applicationWrite: { operations: entries as never },
        ...extra,
      });
    const p = titled(element("<p"), "new"),
      each = titled(element("<i"), "every", true);
    // A program has no revision metadata: refused as accept_draft refuses it, before the adapter.
    expect(
      await started.coordinator.mutate({
        invocationId: invocation(next++),
        attachmentKey: "conversation",
        basis,
        operation: "application-write",
        applicationWrite: { operations: [p, each] },
        metadata: { title: "Retitle" },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "application_write", field: "metadata" } },
        },
      ],
    });
    expect(await submit([p, each], { draftOnly: true })).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_DRAFT_TURN_WRITE_REFUSED",
          repair: { id: "edit-draft-with-source-tools", params: { tool: "application_write" } },
        },
      ],
    });
    expect(
      await started.coordinator.mutate({
        invocationId: invocation(next++),
        attachmentKey: "conversation",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="old"', "title={}"),
      }),
    ).toMatchObject({ status: "drafted" });
    expect(await submit([p, each])).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_WORKING_DRAFT_PENDING",
          repair: {
            id: "settle-working-draft",
            params: { tool: "application_write", pendingCount: 1 },
          },
        },
      ],
    });
    expect(
      await started.coordinator.mutate({
        invocationId: invocation(next++),
        attachmentKey: "conversation",
        operation: "discard-draft",
      }),
    ).toMatchObject({ status: "discarded" });
    expect(prepareBatch).not.toHaveBeenCalled();

    // All or nothing: the second entry's element is inside a template instance, so the first is not saved either.
    expect(await submit([p, titled(element("<b title"), "new")])).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
          repair: {
            id: "edit-template-instance",
            params: { instance: "i:owned", path: PATH, name: "Owned" },
          },
        },
      ],
      application: { entries: [{ index: 1, outcome: "refused" }] },
    });
    // A loop's element without `all`, and an instance no accepted source holds.
    expect(await submit([p, titled(element("<i"), "every")])).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_EDIT_SCOPE_AMBIGUOUS" }],
      application: { entries: [{ index: 1, outcome: "refused" }] },
    });
    expect(
      await submit([{ kind: "instance.update", id: "i:none", changes: { fills: {} } }, p]),
    ).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_NOT_FOUND" }],
      application: { entries: [{ index: 0, outcome: "refused" }] },
    });
    expect(prepareBatch).toHaveBeenCalledTimes(3);
    expect(await sourceOf(h)).toBe(PROGRAM);
    expect(await h.service.history("demo")).toHaveLength(1);
  });

  it("answers a retried batch from its record, in its order, and runs one whose save did not commit anew", async () => {
    const { h, basis, element } = await program();
    const entries = [titled(element("<p"), "new"), titled(element("<i"), "every", true)];
    const actual = h.adapter();
    let failSave = true;
    const interrupted: SourceTargetAdapterV1 = {
      ...actual,
      async save(plan) {
        if (failSave) {
          failSave = false;
          throw new Error("interrupted before commit");
        }
        return actual.save(plan);
      },
    };
    const request = {
      invocationId: invocation(2),
      attachmentKey: "conversation",
      basis,
      operation: "application-write" as const,
      applicationWrite: { operations: entries },
    };
    expect(await h.start(interrupted).coordinator.mutate(request)).toMatchObject({
      status: "uncertain",
    });
    expect(await sourceOf(h)).toBe(PROGRAM);
    // Nothing of a save that did not commit is kept.
    expect((await h.backing.read())!.invocations).not.toHaveProperty(invocation(2));
    // Its retry, after a restart, runs it anew.
    const restarted = h.start(h.adapter());
    expect(await restarted.coordinator.recover(invocation(2))).toBeNull();
    const recovered = await restarted.coordinator.mutate(request);
    expect(recovered, JSON.stringify(recovered)).toMatchObject({
      status: "saved",
      modules: [{ path: PATH, change: "spliced" }],
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await sourceOf(h)).toMatch(/<p title="new">[\s\S]*<i title="every">/u);
    expect(await h.service.history("demo")).toHaveLength(2);
    // The fingerprint covers the owned entries in order: the same set retried is the same request, whatever order its members' keys come in.
    expect(await restarted.coordinator.mutate(request)).toEqual(recovered);
    const rekeyed = entries.map((entry) => ({ nfEdit: entry.nfEdit, kind: entry.kind }));
    expect(
      await restarted.coordinator.mutate({ ...request, applicationWrite: { operations: rekeyed } }),
    ).toEqual(recovered);
    await expect(
      restarted.coordinator.mutate({
        ...request,
        applicationWrite: { operations: [...entries].reverse() },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    await expect(
      restarted.coordinator.mutate({
        ...request,
        applicationWrite: { operations: [entries[0]!, titled(element("<i"), "other", true)] },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
    expect(await h.service.history("demo")).toHaveLength(2);
  });

  it("runs an assembly update whose save did not commit anew, with its parameters and part fills", async () => {
    const h = harness(undefined, undefined, { templates: true, catalogHost: true });
    await h.replaceApplication(
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true }, status: { type: "text" } });\n' +
        "export function App() { return <main />; }\n",
    );
    const made = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: PATH,
            source: "export default function Main() { return <main><h1>Projects</h1></main>; }\n",
          },
        ],
      },
    });
    expect(made.status, JSON.stringify(made)).toBe("saved");
    const LIST = "karst-programs/demo/List.tsx";
    const assembled = unwrap(
      await h.surface.call(
        "application_write",
        {
          target,
          basis: made.savedBasis!,
          ...one({
            kind: "assembly.create",
            blueprint: "MasterDetail",
            params: { collection: "projects", titleField: "title", detailField: "status" },
            placements: { main: { kind: "new-module", path: LIST } },
          }),
        },
        context(2),
      ),
    );
    expect(assembled, JSON.stringify(assembled)).toMatchObject({
      status: "saved",
      entries: [{ assembly: { id: expect.stringMatching(/^a:/u) } }],
    });
    const sourceOf = async () =>
      (await h.service.open("demo"))!.head.material.modules.find((file) => file.path === LIST)!
        .source;
    const before = await sourceOf();
    // One update of the assembly: a parameter, and a value at one address of its part.
    const catalogChanges = {
      params: { withRemove: false },
      partFills: {
        main: { at: { "c:2zjt6m/sortDescending": { kind: "literal" as const, value: true } } },
      },
    };
    const actual = h.adapter();
    let failSave = true;
    const interrupted: SourceTargetAdapterV1 = {
      ...actual,
      async save(plan) {
        if (failSave) {
          failSave = false;
          throw new Error("interrupted before commit");
        }
        return actual.save(plan);
      },
    };
    const request = {
      invocationId: invocation(3),
      attachmentKey: "conversation",
      basis: assembled.savedBasis as SourceTargetBasisV1,
      operation: "catalog-assembly-update" as const,
      assemblyId: assembled.entries[0].assembly.id as string,
      catalogChanges,
    };
    expect(await h.start(interrupted).coordinator.mutate(request)).toMatchObject({
      status: "uncertain",
    });
    expect(await sourceOf()).toBe(before);
    // Nothing of a save that did not commit is kept.
    expect((await h.backing.read())!.invocations).not.toHaveProperty(invocation(3));
    // Its retry, after a restart, runs it anew.
    const restarted = h.start(h.adapter());
    expect(await restarted.coordinator.recover(invocation(3))).toBeNull();
    const recovered = await restarted.coordinator.mutate(request);
    expect(recovered, JSON.stringify(recovered)).toMatchObject({
      status: "saved",
      assembly: { id: request.assemblyId },
    });
    expect(await h.service.history("demo")).toHaveLength(3);
    // The saved part holds the parameter's change and the value, recorded as the one override.
    const read = await restarted.port.instances!(
      { kind: "read", id: assembled.entries[0].parts[0].instance as string },
      await restarted.port.snapshot(),
    );
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    const list = (
      read.instance.record.fills as unknown as {
        readonly list: {
          readonly fills: {
            readonly sortDescending: unknown;
            readonly rowActions: { readonly items: readonly { readonly key: string }[] };
          };
        };
      }
    ).list;
    expect(read.instance.status.integrity).toBe("clean");
    expect(list.fills.rowActions.items.map((row) => row.key)).toEqual(["c:bkahtx", "c:omm4a4"]);
    expect(list.fills.sortDescending).toEqual({ kind: "literal", value: true });
    expect(read.instance.record.overrides).toEqual({
      "c:2zjt6m/sortDescending": {
        base: { kind: "literal", value: false },
        value: { kind: "literal", value: true },
      },
    });
    expect(await restarted.coordinator.mutate(request)).toEqual(recovered);
    await expect(
      restarted.coordinator.mutate({
        ...request,
        catalogChanges: {
          ...catalogChanges,
          partFills: {
            main: { at: { "c:2zjt6m/sortDescending": { kind: "literal", value: false } } },
          },
        },
      }),
    ).rejects.toThrow("invocation retry changed its exact target request");
  }, 120_000);

  it("returns a keep/take conflict with its entry's index; the same set with that entry's resolutions is approved and saved whole", async () => {
    const { h, basis, element } = await program();
    const actual = h.adapter();
    const first = await actual.snapshot();
    const nextBasis: SourceTargetBasisV1 = {
      kind: "program",
      intent: "update",
      head: `mpr1_b3:${"f".repeat(32)}`,
    };
    const plan = { kind: "prepared-batch" };
    const conflict = {
      code: "KST_ASSEMBLY_OVERRIDE_CONFLICT",
      fault: "user" as const,
      message: "Part main overrides root/title",
      repair: {
        id: "resolve-assembly-override",
        params: { part: "main", address: "root/title", options: ["keep", "take"] },
      },
    };
    const confirmation = {
      assessmentId: `aa2_b3:${"e".repeat(32)}` as const,
      reasons: ["impact-gaps-relevant"] as [string],
    };
    let currentBasis = first.basis;
    // The first entry changes nothing; the assembly entry conflicts until it carries its resolutions.
    const prepareBatch = vi.fn<NonNullable<SourceTargetAdapterV1["prepareBatch"]>>(
      async ({ entries }) => {
        const assembly = entries[1]!;
        return assembly.kind === "assembly.update" && assembly.changes.resolutions !== undefined
          ? { kind: "prepared", plan, entries: [{ changed: false }, { changed: true }] }
          : { kind: "refused", diagnostics: [conflict], entries: [1] };
      },
    );
    const saveSet = vi.fn<SourceTargetAdapterV1["save"]>(async (submitted) => {
      expect(submitted).toEqual({ ...plan, consent: expect.any(String) });
      currentBasis = nextBasis;
      return { kind: "saved", basis: nextBasis };
    });
    const { host } = h.start({
      ...actual,
      snapshot: async () => ({ ...(await actual.snapshot()), basis: currentBasis }),
      prepareBatch,
      save: saveSet,
      confirmationForPlan: (submitted) =>
        (submitted as { consent?: unknown }).consent === undefined ? confirmation : null,
      confirmationPlan: (submitted, confirmationId) =>
        ({ ...(submitted as object), consent: confirmationId }) as never,
    });
    const same = titled(element("<p"), "old");
    const group = {
      kind: "assembly.update" as const,
      id: "a:grp",
      changes: { params: { title: "Board" } },
    };
    expect(
      await host.mutate(target, {
        context: context(2),
        basis,
        operation: "application-write",
        applicationWrite: { operations: [same, group] },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [conflict],
      application: { entries: [{ index: 1, outcome: "refused" }] },
    });
    // The resubmission is the same set: the resolutions reach the entry the conflict named, at its submitted index.
    const resolved = [
      same,
      {
        ...group,
        changes: { ...group.changes, resolutions: { "main:root/title": "keep" as const } },
      },
    ];
    const asked = await host.mutate(target, {
      context: context(3),
      basis,
      operation: "application-write",
      applicationWrite: { operations: resolved },
    });
    expect(asked).toMatchObject({ status: "confirmation-required", confirmation });
    // The save prepares continuing its call session's operations chain.
    expect(prepareBatch).toHaveBeenLastCalledWith(
      { entries: resolved },
      expect.any(Object),
      expect.any(Object),
    );
    expect(saveSet).not.toHaveBeenCalled();
    // One approval covers the whole set, and one save follows.
    const saved = await host.mutate(target, {
      context: context(4),
      basis,
      operation: "application-write",
      applicationWrite: { operations: resolved },
      confirmation,
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      savedBasis: nextBasis,
      application: {
        entries: [
          { index: 0, outcome: "unchanged" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(saveSet).toHaveBeenCalledTimes(1);
  });

  it("holds a clean-draft save for its misfit rows until the person confirms with choices, and the agent cannot answer it", async () => {
    const { h, basis, element } = await program();
    const actual = h.adapter();
    const first = await actual.snapshot();
    const nextBasis: SourceTargetBasisV1 = {
      kind: "program",
      intent: "update",
      head: `mpr1_b3:${"f".repeat(32)}`,
    };
    const assessmentId = `aa2_b3:${"e".repeat(32)}` as const;
    const misfit = {
      id: "enum/todo/status/archived",
      kind: "enum" as const,
      entity: "todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [{ action: "map-value" as const, to: "done", rows: 3 }],
    };
    const person = { [misfit.id]: { action: "map-value" as const, to: "done" } };
    let currentBasis = first.basis;
    type Plan = {
      readonly kind: string;
      readonly consent?: { readonly id: string; readonly choices?: unknown };
    };
    // The project adapter's rule, reduced: the policy asks its reasons; misfits ask until the person's choices answer them.
    const saveSet = vi.fn<SourceTargetAdapterV1["save"]>(async (submitted) => {
      const consent = (submitted as Plan).consent;
      const asked = {
        operationId: "adapter",
        assessmentId,
        reasons: ["removes-authored-objects"],
        misfits: [misfit],
      };
      if (consent?.choices === undefined || Object.keys(consent.choices as object).length === 0)
        return {
          kind: "confirmation-required",
          confirmation: asked,
          ...(consent === undefined || consent.choices !== undefined
            ? {}
            : {
                diagnostics: [
                  {
                    code: "KST_CONFIRMATION_STALE",
                    fault: "user",
                    message: "only the person answers misfits",
                    repair: { id: "reconfirm-pending-change", params: { reason: "person-only" } },
                  },
                ],
              }),
        };
      currentBasis = nextBasis;
      return { kind: "saved", basis: nextBasis };
    });
    const port: SourceTargetAdapterV1 = {
      ...actual,
      snapshot: async () => ({ ...(await actual.snapshot()), basis: currentBasis }),
      prepareBatch: async () => ({
        kind: "prepared",
        plan: { kind: "prepared-batch" },
        entries: [{ changed: true }, { changed: true }],
      }),
      save: saveSet,
      confirmationForPlan: (submitted) =>
        (submitted as Plan).consent === undefined
          ? { assessmentId, reasons: ["removes-authored-objects"] }
          : null,
      confirmationPlan: (submitted, id, choices) =>
        ({
          ...(submitted as object),
          consent: { id, ...(choices === undefined ? {} : { choices }) },
        }) as never,
    };
    const holds: unknown[] = [];
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter: port,
      backing: createMemorySourceTargetAuthoringBackingV1(),
      queue: h.queue,
      observeHold: (event) => {
        holds.push(event);
      },
    });
    const host = createSourceTargetToolHostV1({ owner: () => ({ adapter: port, coordinator }) });
    const entries = [titled(element("<p"), "new"), titled(element("<i"), "every", true)];
    const policy = await host.mutate(target, {
      context: context(2),
      basis,
      operation: "application-write",
      applicationWrite: { operations: entries },
    });
    expect(policy, JSON.stringify(policy)).toMatchObject({
      status: "confirmation-required",
      confirmation: { assessmentId, reasons: ["removes-authored-objects"] },
    });
    expect(saveSet).not.toHaveBeenCalled();
    // The agent relays the policy reasons; misfits are also listed, so it asks again, person-only, held on the clean draft.
    const relayed = await host.mutate(target, {
      context: context(3),
      basis,
      operation: "application-write",
      applicationWrite: { operations: entries },
      confirmation: { assessmentId, reasons: ["removes-authored-objects"] },
    });
    expect(relayed, JSON.stringify(relayed)).toMatchObject({
      status: "confirmation-required",
      draft: { dirty: false },
      confirmation: { operationId: invocation(3), misfits: [misfit] },
      diagnostics: [
        { code: "KST_CONFIRMATION_STALE", repair: { params: { reason: "person-only" } } },
      ],
    });
    expect(holds).toEqual([
      {
        kind: "held",
        operationId: invocation(3),
        reasons: ["removes-authored-objects"],
        misfits: 1,
      },
    ]);
    // The project lists it for the person while its draft generation and basis stand.
    expect(
      (await coordinator.inspectConfirmations()).map((row) => row.confirmation?.operationId),
    ).toEqual([invocation(3)]);
    // Helm's confirm (the runtime's own mapping over this coordinator): without choices the reply lists the misfits again.
    expect(await confirmHelmOperationV1(coordinator, invocation(3), undefined)).toEqual({
      status: "confirmation-required",
      diagnostics: [],
      confirmation: { assessmentId, reasons: ["removes-authored-objects"], misfits: [misfit] },
    });
    expect(await confirmHelmOperationV1(coordinator, invocation(9), person)).toEqual({
      status: "unavailable",
      diagnostics: [],
    });
    expect(await confirmHelmOperationV1(coordinator, "patch-1", person)).toEqual({
      status: "unavailable",
      diagnostics: [],
    });
    expect(await confirmHelmOperationV1(undefined, invocation(3), person)).toEqual({
      status: "unavailable",
      diagnostics: [],
    });
    // The person's choices are committed in the consented plan; the reply echoes no misfits and the hold resolves.
    expect(await confirmHelmOperationV1(coordinator, invocation(3), person)).toEqual({
      status: "saved",
      diagnostics: [],
    });
    expect(saveSet).toHaveBeenLastCalledWith(
      {
        kind: "prepared-batch",
        consent: { id: `source-target-confirmation-v1:${invocation(3)}`, choices: person },
      },
      { invocation: expect.objectContaining({ invocationId: invocation(3) }) },
    );
    expect(holds).toEqual([expect.anything(), { kind: "confirmed", operationId: invocation(3) }]);
    expect(await coordinator.inspectConfirmations()).toEqual([]);
    // A confirmed operation replays as saved.
    expect(await coordinator.confirm(invocation(3), person)).toMatchObject({
      status: "saved",
      savedBasis: nextBasis,
    });
  });

  /** A port whose batch save asks one rename question until a declaration or an answer settles it. */
  async function renamingPort() {
    const { h, basis, element } = await program();
    const actual = h.adapter();
    const first = await actual.snapshot();
    const nextBasis: SourceTargetBasisV1 = {
      kind: "program",
      intent: "update",
      head: `mpr1_b3:${"f".repeat(32)}`,
    };
    const assessmentId = `aa2_b3:${"e".repeat(32)}` as const;
    const question = {
      id: "rename/field/Todo/title",
      kind: "field" as const,
      entity: "Todo",
      from: "title",
      options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
    };
    let currentBasis = first.basis;
    type Plan = { readonly renames?: unknown; readonly consent?: { readonly renames?: unknown } };
    const saveSet = vi.fn<SourceTargetAdapterV1["save"]>(async (submitted) => {
      const plan = submitted as Plan;
      if (plan.renames === undefined && plan.consent?.renames === undefined) {
        return {
          kind: "confirmation-required",
          confirmation: {
            operationId: "adapter",
            assessmentId,
            reasons: [],
            renameQuestions: [question],
          },
        };
      }
      currentBasis = nextBasis;
      return { kind: "saved", basis: nextBasis };
    });
    const port: SourceTargetAdapterV1 = {
      ...actual,
      snapshot: async () => ({ ...(await actual.snapshot()), basis: currentBasis }),
      prepareBatch: async () => ({
        kind: "prepared",
        plan: { kind: "prepared-batch" },
        entries: [{ changed: true }, { changed: true }],
      }),
      save: saveSet,
      confirmationForPlan: () => null,
      confirmationPlan: (submitted, id, choices, renames) =>
        ({
          ...(submitted as object),
          consent: {
            id,
            ...(choices === undefined ? {} : { choices }),
            ...(renames === undefined ? {} : { renames }),
          },
        }) as never,
      declareRenames: (submitted, renames) => ({ ...(submitted as object), renames }) as never,
    };
    const holds: unknown[] = [];
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter: port,
      backing: createMemorySourceTargetAuthoringBackingV1(),
      queue: h.queue,
      observeHold: (event) => {
        holds.push(event);
      },
    });
    const host = createSourceTargetToolHostV1({ owner: () => ({ adapter: port, coordinator }) });
    const entries = [titled(element("<p"), "new"), titled(element("<i"), "every", true)];
    return { host, coordinator, saveSet, holds, basis, entries, question, nextBasis };
  }

  it("holds a clean-draft save for its rename questions until the person answers them", async () => {
    const r = await renamingPort();
    const asked = await r.host.mutate(target, {
      context: context(2),
      basis: r.basis,
      operation: "application-write",
      applicationWrite: { operations: r.entries },
    });
    expect(asked, JSON.stringify(asked)).toMatchObject({
      status: "confirmation-required",
      draft: { dirty: false },
      confirmation: { operationId: invocation(2), reasons: [], renameQuestions: [r.question] },
    });
    expect(r.holds).toEqual([
      { kind: "held", operationId: invocation(2), reasons: [], misfits: 0, renameQuestions: 1 },
    ]);
    const answers = { [r.question.id]: { action: "rename" as const, to: "name" } };
    expect(await confirmHelmOperationV1(r.coordinator, invocation(2), undefined, answers)).toEqual({
      status: "saved",
      diagnostics: [],
    });
    expect(r.saveSet).toHaveBeenLastCalledWith(
      {
        kind: "prepared-batch",
        consent: {
          id: `source-target-confirmation-v1:${invocation(2)}`,
          choices: {},
          renames: answers,
        },
      },
      { invocation: expect.objectContaining({ invocationId: invocation(2) }) },
    );
  });

  it("carries the agent's declared renames in the save plan, and refuses them on a draft-only turn", async () => {
    const r = await renamingPort();
    const renames = [{ kind: "field" as const, entity: "Todo", from: "title", to: "name" }];
    const declared = await r.host.mutate(target, {
      context: context(2),
      basis: r.basis,
      operation: "application-write",
      applicationWrite: { operations: r.entries },
      renames,
    });
    expect(declared, JSON.stringify(declared)).toMatchObject({
      status: "saved",
      savedBasis: r.nextBasis,
    });
    expect(r.saveSet).toHaveBeenLastCalledWith(
      { kind: "prepared-batch", renames },
      { invocation: expect.anything() },
    );
    // A draft-only turn saves nothing, so its declaration refuses KST_SHAPE_RENAMES_INVALID before anything is prepared.
    const draftOnly = await r.host.mutate(target, {
      context: context(3),
      basis: r.nextBasis,
      operation: "application-write",
      applicationWrite: { operations: r.entries },
      renames,
      draftOnly: true,
    });
    expect(draftOnly).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_SHAPE_RENAMES_INVALID", repair: { id: "fix-shape-rename-declaration" } },
      ],
    });
    expect(r.saveSet).toHaveBeenCalledTimes(1);
  });
});

// A host's batch on a program: updates and NF edits only, planned by its template filler, settled without a projection.
describe("host batches on a program (application-write)", () => {
  async function assembled() {
    const h = harness(undefined, undefined, { templates: true, catalogHost: true });
    await h.replaceApplication(
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true }, status: { type: "text" } });\n' +
        "export function App() { return <main />; }\n",
    );
    const made = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: PATH,
            source: "export default function Main() { return <main><h1>Projects</h1></main>; }\n",
          },
        ],
      },
    });
    expect(made.status, JSON.stringify(made)).toBe("saved");
    const created = unwrap(
      await h.surface.call(
        "application_write",
        {
          target,
          basis: made.savedBasis!,
          ...one({
            kind: "assembly.create",
            blueprint: "MasterDetail",
            params: { collection: "projects", titleField: "title", detailField: "status" },
            placements: { main: { kind: "new-module", path: "karst-programs/demo/List.tsx" } },
          }),
        },
        context(2),
      ),
    );
    expect(created, JSON.stringify(created)).toMatchObject({ status: "saved" });
    return { h, assembly: created.entries[0].assembly.id as string };
  }
  /** Main's heading as the accepted head holds it, retitled. */
  async function retitle(h: ReturnType<typeof harness>, title: string) {
    const observed = await h.host.observe(target, "conversation", "accepted");
    const fact = observed.semantic!.rows.find(
      (row) =>
        row.row.kind === "element" && row.coverage.path === PATH && row.source.startsWith("<h1"),
    )!;
    return {
      kind: "nf-edit" as const,
      nfEdit: {
        operations: [
          {
            kind: "jsx.property.set" as const,
            name: "title",
            valueExpression: JSON.stringify(title),
            target: {
              kind: "node" as const,
              path: PATH,
              id: fact.row.contentId,
              occurrence: fact.row.occurrencePath.map((step) => step.index),
            },
          },
        ],
      },
    };
  }
  const write = (h: ReturnType<typeof harness>, index: number, operations: readonly unknown[]) =>
    h.coordinator.mutate({
      invocationId: invocation(index),
      attachmentKey: "conversation",
      operation: "application-write",
      applicationWrite: { operations } as never,
    });
  const mainOf = async (h: ReturnType<typeof harness>) =>
    (await h.service.open("demo"))!.head.material.modules.find((module) => module.path === PATH)!
      .source;

  it("saves an nf-edit-only batch and an update-plus-nf-edit batch as one revision each, and refuses any other entry before planning", async () => {
    const { h, assembly } = await assembled();
    const history = async () => (await h.service.history("demo"))!.length;
    const before = await history();
    const edited = await write(h, 3, [await retitle(h, "first")]);
    expect(edited, JSON.stringify(edited)).toMatchObject({
      status: "saved",
      modules: [{ path: PATH, change: "spliced" }],
      application: { entries: [{ index: 0, outcome: "changed" }] },
    });
    // A program has no projection: its entries carry no area results.
    expect(edited.application).toEqual({ entries: [{ index: 0, outcome: "changed" }] });
    expect(await mainOf(h)).toContain('<h1 title="first">');
    expect(await history()).toBe(before + 1);

    const both = await write(h, 4, [
      { kind: "assembly.update", id: assembly, changes: { params: { withRemove: false } } },
      await retitle(h, "second"),
    ]);
    expect(both, JSON.stringify(both)).toMatchObject({
      status: "saved",
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await mainOf(h)).toContain('<h1 title="second">');
    expect(await history()).toBe(before + 2);
    const read = await h.port.instances!(
      { kind: "assembly-read", id: assembly },
      await h.port.snapshot(),
    );
    expect(read).toMatchObject({
      kind: "assembly",
      assembly: { params: { withRemove: false }, integrity: "clean" },
    });

    // Area, member and removal entries are a project's: KST_SOURCE_REQUEST_INVALID names the entry, and nothing is prepared or saved.
    const actual = h.adapter();
    const prepareBatch = vi.fn(actual.prepareBatch!);
    const { coordinator } = h.start({ ...actual, prepareBatch });
    for (const [index, other] of [
      [5, { kind: "member.tag", module: "Main", area: "billing" }],
      [6, { kind: "area.create", slug: "billing" }],
      [7, { kind: "instance.remove", id: "i:none" }],
    ] as const) {
      expect(
        await coordinator.mutate({
          invocationId: invocation(index),
          attachmentKey: "conversation",
          operation: "application-write",
          applicationWrite: { operations: [await retitle(h, "third"), other] } as never,
        }),
      ).toMatchObject({
        status: "refused",
        application: { entries: [{ index: 1, outcome: "refused" }] },
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            message: expect.stringContaining("not supported on a program"),
            repair: { params: { reason: "unsupported-operation", index: 1 } },
          },
        ],
      });
    }
    expect(prepareBatch).not.toHaveBeenCalled();
    expect(await history()).toBe(before + 2);
  }, 120_000);

  it("a saved source edit inside a program's instance code carries the edit notice with the program's target; its operation, sent as printed, saves and keeps the hand edit", async () => {
    const { h } = await assembled();
    const LIST = "karst-programs/demo/List.tsx";
    const before = (await h.service.open("demo"))!.head.material.modules.find(
      (module) => module.path === LIST,
    )!.source;
    const id = /@template-instance (i:\S+)/u.exec(before)![1]!;
    const ASC = 'const direction: "asc" | "desc" = "asc"';
    expect(before).toContain(ASC);
    const edited = await h.coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: LIST,
            replacements: [{ oldText: ASC, newText: ASC.replace('= "asc"', '= "desc"') }],
          },
        ],
      },
    });
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    const rows = edited.diagnostics.filter((row) => row.code === "KST_TEMPLATE_INSTANCE_EDITED");
    expect(rows, JSON.stringify(edited.diagnostics)).toHaveLength(1);
    const lines = rows[0]!.message.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Saved\\. This write changed code that template instance ${id} generated: ProjectsSelectionList in ${LIST}\\.$`,
          "u",
        ),
      ),
      `Hand edits make ${id} read diverged. A later update keeps them, or refuses and names the repairs.`,
      "For a later change a slot below makes, use it instead of editing; template_read gives slot types and docs.",
    ]);
    expect(rows[0]!.message).not.toContain("collection.field.add");
    // The first operation's sentence names the tool and the target; the operation follows it.
    const sentence = lines.findIndex((line) => line.includes("send application_write with "));
    expect(lines[sentence], rows[0]!.message).toBe(
      'To set columns, aggregateColumns, filterFields or filterPresets (RecordList), send application_write with target {"kind":"program","programId":"demo"} and this operation, "<slot>" replaced by the slot\'s name and <value> by its value as JSON. A value replaces the slot\'s whole value, so a list names every entry to keep.',
    );
    const sent = /with target (\{.*?\}) and this operation/u.exec(lines[sentence]!);
    const columns = [{ key: "title", header: "Project name" }];
    const operation = JSON.parse(
      lines[sentence + 1]!.replace('"<slot>"', '"columns"').replace(
        "<value>",
        JSON.stringify(columns),
      ),
    );
    const updated = unwrap(
      await h.surface.call(
        "application_write",
        { target: JSON.parse(sent![1]!), ...one(operation) },
        context(4),
      ),
    );
    expect(updated, JSON.stringify(updated)).toMatchObject({ status: "saved" });
    const after = (await h.service.open("demo"))!.head.material.modules.find(
      (module) => module.path === LIST,
    )!.source;
    expect(after).toContain('header: "Project name"');
    expect(after).toContain('const direction: "asc" | "desc" = "desc"');
  }, 120_000);

  it("a saved program write that removes an assembly part's root names the detach with the program's target; sent as printed, it saves and releases the part", async () => {
    const { h, assembly } = await assembled();
    const LIST = "karst-programs/demo/List.tsx";
    const before = (await h.service.open("demo"))!.head.material.modules.find(
      (module) => module.path === LIST,
    )!.source;
    const id = /@template-instance (i:\S+)/u.exec(before)![1]!;
    const removed = await h.coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: LIST,
            source: "export function Projects() { return <ul />; }\n",
          },
        ],
      },
    });
    expect(removed.status, JSON.stringify(removed)).toBe("saved");
    const rows = removed.diagnostics.filter(
      (row) =>
        row.code === "KST_ASSEMBLY_PART_REMOVED" ||
        row.code === "KST_TEMPLATE_INSTANCE_MARKERS_REMOVED",
    );
    expect(rows, JSON.stringify(removed.diagnostics)).toHaveLength(1);
    expect(rows[0]!.code).toBe("KST_ASSEMBLY_PART_REMOVED");
    const lines = rows[0]!.message.split("\n");
    expect(lines, rows[0]!.message).toEqual([
      `Saved. This write removed template instance ${id} (ProjectsSelection, a Selection over collection projects) from ${LIST}.`,
      `It was part main of assembly ${assembly}. Until you release the part, an assembly.update of ${assembly} refuses.`,
      'To keep this write in its place, release the part: send application_write with target {"kind":"program","programId":"demo"} and this operation:',
      `{"kind":"assembly.detach","id":"${assembly}","part":"main"}`,
      'Check: the result\'s status is "saved".',
    ]);
    // Until the part is released its assembly's update refuses, as the notice says.
    const refused = unwrap(
      await h.surface.call(
        "application_write",
        {
          target,
          ...one({
            kind: "assembly.update",
            id: assembly,
            changes: { params: { detailField: "title" } },
          }),
        },
        context(4),
      ),
    );
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_ASSEMBLY_PART_MISSING" }],
    });
    // The operation as printed, with the target its sentence names.
    const sent = /with target (\{.*?\}) and this operation:$/u.exec(lines[2]!);
    const detached = unwrap(
      await h.surface.call(
        "application_write",
        { target: JSON.parse(sent![1]!), ...one(JSON.parse(lines[3]!)) },
        context(5),
      ),
    );
    expect(detached, JSON.stringify(detached)).toMatchObject({ status: "saved" });
    const after = (await h.service.open("demo"))!.head.material.modules;
    expect(after.find((module) => module.path === LIST)!.source).toBe(
      "export function Projects() { return <ul />; }\n",
    );
  }, 120_000);

  it("a part's detach stores the rewritten assembly record before the head's text names it", async () => {
    const { h, assembly } = await assembled();
    const before = (await h.service.open("demo"))!.head.material.modules.flatMap((module) =>
      catalogRecordDigestsInTextV1(module.source),
    );
    const detached = unwrap(
      await h.surface.call(
        "application_write",
        { target, ...one({ kind: "assembly.detach", id: assembly, part: "main" }) },
        context(3),
      ),
    );
    expect(detached, JSON.stringify(detached)).toMatchObject({ status: "saved" });
    const after = (await h.service.open("demo"))!.head.material.modules.flatMap((module) =>
      catalogRecordDigestsInTextV1(module.source),
    );
    // The detach rewrites the assembly record and the part's own; the store holds both.
    const added = after.filter((digest) => !before.includes(digest));
    expect(added).toHaveLength(2);
    expect([...(await h.store.readCatalogRecords(added)).keys()].sort()).toEqual(added.sort());
  }, 120_000);
});

describe("catalog records before the text names them", () => {
  it("a drafted program fill stores its records in the program store before returning its text", async () => {
    const h = harness(undefined, undefined, { templates: true, catalogHost: true });
    await h.replaceApplication(
      'import { collection } from "karst/db";\nexport const Projects = collection("projects", { title: { type: "text", required: true }, status: { type: "text" } });\n' +
        "export function App() { return <main />; }\n",
    );
    const made = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: PATH,
            source: "export default function Main() { return <main><h1>Projects</h1></main>; }\n",
          },
        ],
      },
    });
    expect(made.status, JSON.stringify(made)).toBe("saved");
    const head = (await h.service.open("demo"))!.head.revisionId;
    // A draft-only source edit leaves the draft dirty: the fill joins it and nothing is saved.
    expect(
      await h.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "conversation",
        basis: made.savedBasis!,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement("<h1>Projects</h1>", "<h1>All projects</h1>"),
        draftOnly: true,
      }),
    ).toMatchObject({ status: "drafted" });
    const filled = unwrap(
      await h.surface.call(
        "application_write",
        {
          target,
          basis: made.savedBasis!,
          ...one({
            kind: "assembly.create",
            blueprint: "MasterDetail",
            params: { collection: "projects", titleField: "title", detailField: "status" },
            placements: { main: { kind: "new-module", path: "karst-programs/demo/List.tsx" } },
          }),
        },
        context(3),
      ),
    );
    expect(filled, JSON.stringify(filled)).toMatchObject({ status: "drafted" });
    const { files } = await h.host.observe(target, "conversation", "draft");
    const digests = files.flatMap((file) => catalogRecordDigestsInTextV1(file.source));
    // The instance and the assembly record each.
    expect(digests.length).toBeGreaterThanOrEqual(2);
    expect([...(await h.store.readCatalogRecords(digests)).keys()].sort()).toEqual(
      [...digests].sort(),
    );
    expect((await h.service.open("demo"))!.head.revisionId).toBe(head);

    // A restarted service holds nothing in memory; the store kept the records, so the persisted draft is accepted.
    const service = h.createService();
    const restarted = h.start(
      createProgramSourceTargetAdapterV1({ programId: "demo", service, history: h.history }),
    );
    const accepted = await restarted.coordinator.mutate({
      invocationId: invocation(4),
      attachmentKey: "conversation",
      operation: "accept-draft",
    });
    expect(accepted.status, JSON.stringify(accepted)).toBe("saved");
    const saved = (await service.open("demo"))!.head;
    expect(saved.revisionId).not.toBe(head);
    expect(
      saved.material.modules
        .flatMap((module) => catalogRecordDigestsInTextV1(module.source))
        .sort(),
    ).toEqual([...digests].sort());
    const listed = await restarted.port.instances!(
      { kind: "list" },
      await restarted.port.snapshot(),
    );
    if (listed.kind !== "listed") throw new Error(JSON.stringify(listed));
    expect(listed.instances).not.toHaveLength(0);
    for (const row of listed.instances)
      expect(
        await restarted.port.instances!(
          { kind: "read", id: row.id },
          await restarted.port.snapshot(),
        ),
      ).toMatchObject({ kind: "read", instance: { status: { integrity: "clean" } } });
  }, 120_000);
});

describe("host structural and value edits (nf-edit, application-write)", () => {
  const PROGRAM = `const PAGE = 20;
function Side() { return <aside title="side">Side</aside>; }
export default function Main() {
  const count = 1;
  function onAdd() { return count + 1; }
  return <main><section title="box" data-n={7}><p title="old">Hello</p></section><button title="add" onClick={onAdd}>Add</button><b title="count">{count}</b><Side /><span title="page">{PAGE}</span></main>;
}
`;
  type Handle = {
    readonly kind: "node";
    readonly path: string;
    readonly id: string;
    readonly occurrence: readonly number[];
  };
  /** A saved program with template ports, and the node handle of each accepted element by its opening text, and of the `PAGE` literal. */
  async function program() {
    const h = harness(undefined, undefined, { templates: true });
    await h.store.writeCatalogRecords(fixtureCatalogRecordRows());
    const created = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: createBasis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: PROGRAM }] },
    });
    expect(created.status, JSON.stringify(created)).toBe("saved");
    const observed = await h.host.observe(target, "conversation", "accepted");
    const element = (opening: string): Handle => {
      const fact = observed.semantic!.rows.find(
        (row) =>
          row.row.kind === "element" &&
          row.coverage.path === PATH &&
          row.source.startsWith(opening),
      );
      if (fact === undefined) throw new Error(`no element ${opening}`);
      return {
        kind: "node",
        path: fact.coverage.path,
        id: fact.row.contentId,
        occurrence: fact.row.occurrencePath.map((step) => step.index),
      };
    };
    // The literal as the classifier catalog port reads it from the declaration's facts.
    const port = await programClassifierCatalog(() => h.service)({ target, observed });
    if ("refused" in port) throw new Error(JSON.stringify(port));
    const facts = await port.declarationFacts!(
      observed.semantic!.rows.find(
        (row) => row.row.kind === "declaration" && row.source.startsWith("const PAGE"),
      )!.address,
    );
    if (facts === undefined || "refused" in facts) throw new Error(JSON.stringify(facts));
    const count = await port.declarationFacts!(
      observed.semantic!.rows.find(
        (row) => row.row.kind === "declaration" && row.source.startsWith("const count"),
      )!.address,
    );
    if (count === undefined || "refused" in count) throw new Error(JSON.stringify(count));
    return {
      h,
      basis: created.savedBasis!,
      port,
      element,
      literal: facts.literal,
      count: count.literal,
    };
  }
  const sourceOf = async (h: ReturnType<typeof harness>) =>
    (await h.service.open("demo"))!.head.material.modules[0]!.source;
  const nfEdit = (operations: readonly unknown[], scope?: "all") =>
    ({
      kind: "nf-edit" as const,
      nfEdit: { operations, ...(scope === undefined ? {} : { scope }) },
    }) as never;
  const remove = (target: Handle) => ({ kind: "jsx.remove", target });
  const titled = (target: Handle, value: string) => ({
    kind: "jsx.property.set",
    target,
    name: "title",
    valueExpression: JSON.stringify(value),
  });

  it("checks an edit without saving: the executor's typed refusal, or success with the declarations a remove leaves unread", async () => {
    const { h, basis, port, element } = await program();
    // The button alone read onAdd; it stays in source. The executor's outcome per operation: a
    // removed element names no node, a moved one its place.
    const removed = await port.checkEdit!({
      nfEdit: { operations: [remove(element("<button")) as never] },
    });
    expect(removed).toMatchObject({
      kind: "checked",
      changed: true,
      unreferenced: [{ path: PATH, component: "Main", names: ["onAdd"] }],
      modules: [{ path: PATH }],
      operations: [{ index: 0, status: "changed" }],
    });
    expect(
      (removed as { operations: readonly { refs?: unknown }[] }).operations[0]!.refs,
    ).toBeUndefined();
    expect(
      await port.checkEdit!({
        nfEdit: {
          operations: [
            {
              kind: "jsx.move",
              target: element("<b title"),
              parent: element("<main"),
              placement: { kind: "first" },
            },
          ],
        } as never,
      }),
    ).toMatchObject({
      kind: "checked",
      changed: true,
      operations: [
        { status: "changed", refs: [{ kind: "node", path: PATH, id: element("<b title").id }] },
      ],
      unreferenced: [],
    });
    // The count reads a local of Main, which Side does not reach.
    const capture = {
      operations: [
        {
          kind: "jsx.move",
          target: element("<b title"),
          parent: element("<aside"),
          placement: { kind: "last" },
        },
      ],
    } as never;
    expect(await port.checkEdit!({ nfEdit: capture })).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_EDIT_OPERATION_REFUSED", repair: { params: { reason: "capture" } } },
      ],
    });
    // A batch is checked whole; its refusal names its entries.
    expect(
      await port.checkEdit!({
        batch: [nfEdit([remove(element("<button"))]), nfEdit([titled(element("<p"), "new")])],
      }),
    ).toMatchObject({
      kind: "checked",
      changed: true,
      entries: [{ changed: true }, { changed: true }],
      unreferenced: [{ path: PATH, component: "Main", names: ["onAdd"] }],
    });
    expect(
      await port.checkEdit!({
        batch: [
          nfEdit([remove(element("<section"))]),
          nfEdit([
            {
              kind: "jsx.move",
              target: element("<b title"),
              parent: element("<section"),
              placement: { kind: "first" },
            },
          ]),
        ],
      }),
    ).toMatchObject({
      kind: "refused",
      entries: [0, 1],
      diagnostics: [
        { code: "KST_BATCH_CONFLICT", repair: { params: { reason: "move-destination" } } },
      ],
    });
    // The coordinator's own refusal of a malformed edit.
    expect(
      await port.checkEdit!({
        nfEdit: { operations: [remove(element("<p")), titled(element("<p"), "new")] } as never,
      }),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { reason: "request-shape" } } },
      ],
    });
    expect(await sourceOf(h)).toBe(PROGRAM);
    expect(await h.service.history("demo")).toHaveLength(1);
    // Its save refuses the same way.
    expect(
      await h.host.mutate(target, {
        context: context(2),
        basis,
        operation: "nf-edit",
        nfEdit: capture,
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        { code: "KST_EDIT_OPERATION_REFUSED", repair: { params: { reason: "capture" } } },
      ],
    });
  });

  it("saves a remove, a move and a value edit; a module-level value asks scope all (KST_EDIT_SCOPE_AMBIGUOUS)", async () => {
    const { h, basis, literal } = await program();
    const value = {
      operations: [{ kind: "expression.replace", target: literal, source: "5" }],
    } as never;
    expect(
      await h.host.mutate(target, {
        context: context(2),
        basis,
        operation: "nf-edit",
        nfEdit: value,
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_SCOPE_AMBIGUOUS",
          repair: {
            id: "confirm-element-edit-scope",
            params: { path: PATH, scope: "module", reason: "module-level" },
          },
        },
      ],
    });
    expect(await sourceOf(h)).toBe(PROGRAM);
    const saved = await h.host.mutate(target, {
      context: context(3),
      basis,
      operation: "nf-edit",
      nfEdit: { ...(value as object), scope: "all" } as never,
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
    expect(await sourceOf(h)).toContain("const PAGE = 5;");
    // In a batch, a value is read where the batch left it: a module-level one asks all; one in the entry component renders once.
    const set = await program();
    const valued = (target: Handle, scope?: "all") =>
      nfEdit([{ kind: "expression.replace", target, source: "7" }], scope);
    expect(
      await set.h.host.mutate(target, {
        context: context(2),
        basis: set.basis,
        operation: "application-write",
        applicationWrite: {
          operations: [nfEdit([titled(set.element("<p"), "new")]), valued(set.literal)],
        },
      }),
    ).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_EDIT_SCOPE_AMBIGUOUS",
          repair: { params: { scope: "module", reason: "module-level" } },
        },
      ],
      application: { entries: [{ index: 1, outcome: "refused" }] },
    });
    const both = await set.h.host.mutate(target, {
      context: context(3),
      basis: set.basis,
      operation: "application-write",
      applicationWrite: {
        operations: [
          valued(set.count),
          nfEdit([remove(set.element("<button"))]),
          valued(set.literal, "all"),
        ],
      },
    });
    expect(both, JSON.stringify(both)).toMatchObject({ status: "saved" });
    expect(await sourceOf(set.h)).toMatch(/const PAGE = 7;[\s\S]*const count = 7;/u);
    // A move, then a remove, each on the head the previous save left.
    const after = await elementsAfter(set.h);
    const moved = await set.h.host.mutate(target, {
      context: context(4),
      basis: both.savedBasis!,
      operation: "nf-edit",
      nfEdit: {
        operations: [
          {
            kind: "jsx.move",
            target: after("<b title"),
            parent: after("<main"),
            placement: { kind: "first" },
          },
        ],
      },
    });
    expect(moved, JSON.stringify(moved)).toMatchObject({ status: "saved" });
    expect(await sourceOf(set.h)).toMatch(/<main>\s*<b title="count">/u);
    const removed = await set.h.host.mutate(target, {
      context: context(5),
      basis: moved.savedBasis!,
      operation: "nf-edit",
      nfEdit: { operations: [remove((await elementsAfter(set.h))("<section"))] } as never,
    });
    expect(removed, JSON.stringify(removed)).toMatchObject({ status: "saved" });
    expect(await sourceOf(set.h)).not.toContain("<section");
  });
  /** The accepted program's NF: each node of a module that `matches`, in source order, as a node handle. */
  async function acceptedNodes(h: ReturnType<typeof harness>, paths: readonly string[]) {
    const { files } = await normalizeProgramSourcesV1(
      (await h.coordinator.observe("conversation", "accepted")).context,
      NO_CATALOG_RECORDS_V1,
      new Set(paths),
    );
    return (path: string, matches: (node: NormNode) => boolean): readonly Handle[] => {
      const root = (files as readonly NormFile[]).find((file) => file.path === path)!.nf;
      const found: Handle[] = [];
      const walk = (here: NormNode, occurrence: readonly number[]): void => {
        if (matches(here)) found.push({ kind: "node", path, id: here.id, occurrence });
        here.children.forEach((child, slot) => walk(child, [...occurrence, slot]));
      };
      walk(root, []);
      return found;
    };
  }
  it("reads a value where the batch left it when another entry's move shifts the elements before it", async () => {
    const { h, basis, element } = await program();
    const seven = (await acceptedNodes(h, [PATH]))(
      PATH,
      (here) => NumLit.is(here) && Number(here.atoms[0]) === 7,
    )[0]!;
    // The move puts the count element first: the section, and the value in its attribute, sit one child later.
    const saved = await h.host.mutate(target, {
      context: context(2),
      basis,
      operation: "application-write",
      applicationWrite: {
        operations: [
          nfEdit([
            {
              kind: "jsx.move",
              target: element("<b title"),
              parent: element("<main"),
              placement: { kind: "first" },
            },
          ]),
          nfEdit([{ kind: "expression.replace", target: seven, source: "8" }]),
        ],
      },
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      application: {
        entries: [
          { index: 0, outcome: "changed" },
          { index: 1, outcome: "changed" },
        ],
      },
    });
    expect(await sourceOf(h)).toMatch(
      /<main>\s*<b title="count">[\s\S]*<section title="box" data-n=\{8\}>/u,
    );
  });
  async function elementsAfter(h: ReturnType<typeof harness>) {
    const observed = await h.host.observe(target, "conversation", "accepted");
    return (opening: string): Handle => {
      const fact = observed.semantic!.rows.find(
        (row) =>
          row.row.kind === "element" &&
          row.coverage.path === PATH &&
          row.source.startsWith(opening),
      )!;
      return {
        kind: "node",
        path: fact.coverage.path,
        id: fact.row.contentId,
        occurrence: fact.row.occurrencePath.map((step) => step.index),
      };
    };
  }
});

describe("Program source basis of page observations", () => {
  /** The source basis a client activation of the saved head names, issued at the current occurrence. */
  async function activationBasis(h: ReturnType<typeof harness>) {
    const head = (await h.service.open("demo"))!.head;
    const occurrence = await h.history.loadAcceptedRevision(h.history.accepted() as never);
    const at = await h.service.programBasisAt({
      revision: { revisionId: head.revisionId, material: head.material },
      occurrence,
    });
    if (!at.ok) throw new Error(JSON.stringify(at.diagnostics));
    const issued = await programActivationRecordV1({
      basis: at.basis,
      projection: "client",
      releaseImageId: asReleaseImageId(`b3:${"9".repeat(32)}`),
      revisionId: head.revisionId,
    });
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    return issued.activation;
  }

  it("derives an activation's source id as the source target does, and a new one when the application changes", async () => {
    const h = harness();
    await create(h);
    const observed = await h.adapter().snapshot();
    const activation = await activationBasis(h);
    expect(observed.roster.revision).toBe(2);
    const roster = observed.roster as ReturnType<typeof programAuthoredSiteRosterV1>;
    expect(activation.sourceBasis).toEqual(roster.basis);
    expect(activation.issued.record.siteRosterId).not.toBeNull();

    // The same saved revision against a changed application is another basis on both sides.
    await h.replaceApplication(
      "export function App() { return <main />; }\nexport function Badge() { return <b>Badge</b>; }\nexport const extra = 1;\n",
    );
    const moved = (await h.adapter().snapshot()).roster as ReturnType<
      typeof programAuthoredSiteRosterV1
    >;
    const movedActivation = await activationBasis(h);
    expect(movedActivation.sourceBasis).toEqual(moved.basis);
    expect(moved.basis.revisionId).toBe(roster.basis.revisionId);
    expect(moved.basis.sourceId).not.toBe(roster.basis.sourceId);
    expect(movedActivation.issued.record.siteRosterId).not.toBe(
      activation.issued.record.siteRosterId,
    );
    // Currency: the moved activation's basis is the current one; the earlier one no longer is.
    expect(await programObservationCurrentBasisV1(h.adapter())).toEqual(
      movedActivation.sourceBasis,
    );
    expect(await programObservationCurrentBasisV1(h.adapter())).not.toEqual(activation.sourceBasis);
  });

  it("has no current basis before the first save", async () => {
    const h = harness();
    expect(await programObservationCurrentBasisV1(h.adapter())).toBeNull();
  });
});

describe("target ownership and standard tool schemas", () => {
  it("defaults development calls to project, and a program conversation's calls to its program at the retained basis", async () => {
    const h = harness();
    expect(() => ownSourceTargetV1({ kind: "project", programId: "demo" })).toThrow();
    const observe = vi.fn(h.host.observe);
    const surface = createSourceTargetToolSurfaceV1({ host: { ...h.host, observe } });
    await surface.call("source_list", {}, context(1));
    expect(observe).toHaveBeenCalledWith({ kind: "project" }, "conversation", "draft");
    expect(
      (
        surface.specs.find((spec) => spec.name === "source_list")!.inputSchema as {
          required: string[];
        }
      ).required,
    ).not.toContain("target");
    const developmentSchema = surface.specs.find((spec) => spec.name === "apply_patch")!
      .inputSchema as { required: string[] };
    expect(developmentSchema.required).toEqual(["patch"]);
    const scoped = createSourceTargetToolSurfaceV1({
      host: h.host,
      scope: { defaultTarget: target, projectTarget: true, admit: async () => undefined },
    });
    const schema = scoped.specs.find((spec) => spec.name === "source_edit")!.inputSchema as {
      properties: object;
      required: string[];
    };
    expect(schema.properties).toHaveProperty("target");
    expect(schema.required).toEqual(["files"]);
    const saved = unwrap(
      await scoped.call(
        "source_edit",
        { files: [{ kind: "write", path: PATH, source: SOURCE }] },
        context(3),
      ),
    );
    expect(saved).toMatchObject({ status: "saved", target });
    const read = unwrap(
      await scoped.call("source_read", { selections: [{ path: PATH }] }, context(4)),
    );
    expect(read).toMatchObject({ outcome: "read", target, basis: saved.savedBasis });
    expect(read).not.toHaveProperty("acceptedHead");
  });

  it("refuses unsupported program revision metadata before changing source", async () => {
    const h = harness();
    const result = unwrap(
      await h.surface.call(
        "source_edit",
        {
          target,
          basis: createBasis,
          metadata: { title: "Ignored title" },
          files: [{ kind: "write", path: PATH, source: SOURCE }],
        },
        context(51),
      ),
    );
    expect(result).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(await h.service.open("demo")).toBeNull();
    expect((await h.coordinator.observe("conversation")).files).toEqual([]);
    const basis = await create(h);
    const accepted = unwrap(
      await h.surface.call(
        "accept_draft",
        { target, basis, metadata: { title: "Ignored title" } },
        context(52),
      ),
    );
    expect(accepted).toMatchObject({
      status: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "accept_draft", field: "metadata" } },
        },
      ],
    });
  });

  it("returns unchanged, not a metadata refusal, for a no-op project edit that carries revision metadata", async () => {
    // Recipe-app run: an edit whose replacement kept the text refused KST_SOURCE_REQUEST_INVALID only because it had a title.
    const file = { path: "src/app.tsx", source: "export function App() { return <main />; }\n" };
    const result = await prepareSourceTargetCandidateV1({
      snapshot: {
        entryModule: "src/app.tsx",
        target: { kind: "project" },
        basis: createBasis,
        files: [file],
        context: [file],
        roster: undefined as never,
        comments: [],
        norm: undefined as never,
      },
      files: [file],
      dirty: true,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      targetAdapter: { allowsWrite: () => true } as never,
      request: {
        metadata: { title: "Repair detail" },
        files: [
          {
            kind: "replace",
            path: file.path,
            replacements: [{ oldText: "<main />", newText: "<main />" }],
          },
        ],
      },
    });
    expect(result).toEqual({
      kind: "unchanged",
      replacements: [
        { path: file.path, replacement: 0, matches: 0, changed: 0, skipped: "identical" },
      ],
    });
  });

  it("refreshes a program conversation's retained basis only through explicit observation after a competing save", async () => {
    const h = harness();
    await create(h);
    const fixed = createSourceTargetToolSurfaceV1({
      host: h.host,
      scope: { defaultTarget: target, projectTarget: true, admit: async () => undefined },
    });
    const first = (await h.service.open("demo"))!.head;
    const other = await h.service.update({
      programId: "demo",
      expectedHead: first.revisionId,
      files: first.material.modules.map((file) => ({
        path: file.path,
        source: file.source.replace("Hello", "Other"),
      })),
    });
    expect(other.kind).toBe("saved");
    const stale = unwrap(
      await fixed.call("source_edit", replacement("Other", "Merged"), context(71)),
    );
    expect(stale.status).toBe("refused");
    const observed = unwrap(
      await fixed.call("source_read", { selections: [{ path: PATH }] }, context(72)),
    );
    expect(observed.outcome).toBe("read");
    const merged = unwrap(
      await fixed.call("source_edit", replacement("Other", "Merged"), context(73)),
    );
    expect(merged.status, JSON.stringify(merged)).toBe("saved");
  });
});

describe("ephemeral program targets", () => {
  const ephemeralCreate: SourceTargetBasisV1 = {
    kind: "program",
    intent: "create",
    head: null,
    persistence: "ephemeral",
  };
  const update = (head: string): SourceTargetBasisV1 => ({
    kind: "program",
    intent: "update",
    head: head as `mpr1_b3:${string}`,
  });
  const unsaved = (settledHead: string | null) => ({
    persistence: "ephemeral",
    settledHead,
    savedHead: null,
  });
  const conversation = (index: number, key: string) => ({
    ...context(index),
    attachment: { ...context(index).attachment, key },
  });
  const patchOf = (source: string, from: string, to: string) =>
    `*** Begin Patch\n*** Update File: ${PATH}\n@@\n${source
      .trimEnd()
      .split("\n")
      .map((line) => `-${line}`)
      .join("\n")}\n` +
    `${source
      .trimEnd()
      .replace(from, to)
      .split("\n")
      .map((line) => `+${line}`)
      .join("\n")}\n*** End Patch\n`;
  async function createEphemeral(h: ReturnType<typeof harness>) {
    const result = await h.coordinator.mutate({
      invocationId: invocation(1),
      attachmentKey: "conversation",
      basis: ephemeralCreate,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: SOURCE }] },
    });
    expect(result.status, JSON.stringify(result)).toBe("saved");
    return result.savedBasis!;
  }
  /** The program's settled in-memory chain, newest first, as [revision, base]. */
  const chain = async (h: ReturnType<typeof harness>) =>
    (await h.service.history("demo"))!.map((row) => [row.revisionId, row.baseRevisionId]);

  it("settles Patch and Source Edit edits in memory, with and without a dirty draft that never settles", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    expect((await h.coordinator.observe("conversation")).basis).toEqual(ephemeralCreate);
    const r0 = unwrap(
      await h.surface.call(
        "source_edit",
        { target, files: [{ kind: "write", path: PATH, source: SOURCE }] },
        context(1),
      ),
    );
    expect(r0, JSON.stringify(r0)).toMatchObject({
      status: "saved",
      basis: r0.savedBasis,
      ...unsaved(r0.savedBasis.head),
    });
    const saved = (await h.service.open("demo"))!.head.material.modules[0]!.source;
    const r1 = unwrap(
      await h.surface.call(
        "apply_patch",
        { target, patch: patchOf(saved, "Hello", "Patched") },
        context(2),
      ),
    );
    expect(r1.status, JSON.stringify(r1)).toBe("saved");
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: "saved",
      basis: r1.savedBasis,
      ...unsaved(r1.savedBasis.head),
    });

    // An inadmissible Source Edit stays a dirty draft: nothing settles and the settled head is reported.
    const invalid = unwrap(
      await h.surface.call(
        "source_edit",
        { target, ...replacement('title="old"', "title={}") },
        context(4),
      ),
    );
    expect(invalid).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      ...unsaved(r1.savedBasis.head),
    });
    expect(invalid.diagnostics.length).toBeGreaterThan(0);
    expect((await h.service.open("demo"))!.head.revisionId).toBe(r1.savedBasis.head);
    const draft = (await h.coordinator.observe("conversation")).files[0]!.source;
    const repaired = unwrap(
      await h.surface.call(
        "apply_patch",
        { target, patch: patchOf(draft, "title={}", 'title="new"') },
        context(6),
      ),
    );
    expect(repaired, JSON.stringify(repaired)).toMatchObject({
      status: "saved",
      draft: { dirty: false },
      ...unsaved(repaired.savedBasis.head),
    });

    expect(await chain(h)).toEqual([
      [repaired.savedBasis.head, r1.savedBasis.head],
      [r1.savedBasis.head, r0.savedBasis.head],
      [r0.savedBasis.head, null],
    ]);
    expect(h.service.persistence("demo" as never)).toBe("ephemeral");
    // The durable store saw nothing: every revision settled in the program's memory store.
    expect(await h.store.open("demo" as never)).toBeNull();
    expect(await h.store.list()).toEqual([]);
  });

  it("saves on the target's turn: an edit queued during the save settles afterwards on the saved head, durably", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    const basis = await createEphemeral(h);
    const head = basis.kind === "program" && basis.intent === "update" ? basis.head : null;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const moved: string[] = [];
    const saver = createProgramSaver({
      queue: h.queue,
      lifetimes: h.lifetimes,
      service: h.service,
      moveAuthoring: async (programId) => {
        moved.push(programId);
        await held;
      },
      saved: async () => undefined,
    });
    const saving = saver.save({ programId: "demo" as never, expectedHead: head! });
    // Another conversation edits the program while the save holds the target's turn.
    let edited = false;
    const editing = h.coordinator
      .mutate({
        invocationId: invocation(2),
        attachmentKey: "other",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement("Hello", "After"),
      })
      .finally(() => {
        edited = true;
      });
    await vi.waitFor(() => expect(moved).toEqual(["demo"]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(edited).toBe(false);
    release();
    expect(await saving).toMatchObject({ kind: "saved", head, resumed: false });
    const after = await editing;
    const afterHead =
      after.savedBasis!.kind === "program" && after.savedBasis!.intent === "update"
        ? after.savedBasis!.head
        : null;
    expect(after, JSON.stringify(after)).toMatchObject({
      status: "saved",
      persistence: "durable",
      settledHead: afterHead,
      savedHead: afterHead,
    });
    expect(
      (await h.store.history("demo" as never))?.map((row) => [row.revisionId, row.baseRevisionId]),
    ).toEqual([
      [afterHead, head],
      [head, null],
    ]);
    expect(h.service.persistence("demo" as never)).toBe("durable");
  });

  it("serves a retried invocation's stored result without re-running it, and KST_PROGRAM_ENDED once the program ended", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    const basis = await createEphemeral(h);
    const request = {
      invocationId: invocation(2),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello", "Once"),
    };
    const first = await h.coordinator.mutate(request);
    const head =
      first.savedBasis!.kind === "program" && first.savedBasis!.intent === "update"
        ? first.savedBasis!.head
        : null;
    expect(first).toMatchObject({ status: "saved", ...unsaved(head) });
    expect(head).not.toBe(basis.kind === "program" ? basis.head : null);
    // A fresh coordinator decodes the stored result, persistence and heads included.
    expect(await h.start().coordinator.mutate(request)).toEqual(first);
    expect(await chain(h)).toHaveLength(2);

    expect(await h.lifetimes.end("demo" as never, "discarded")).toMatchObject({
      ok: true,
      persistence: "ephemeral",
    });
    const ended = {
      code: "KST_PROGRAM_ENDED",
      repair: { id: "generate-fresh-program", params: { reason: "discarded", programId: "demo" } },
    };
    await expect(h.coordinator.mutate(request)).rejects.toMatchObject(ended);
    await expect(
      h.coordinator.mutate({
        ...request,
        invocationId: invocation(3),
        request: replacement("Once", "Twice"),
      }),
    ).rejects.toMatchObject(ended);
    await expect(h.coordinator.recover(invocation(2))).rejects.toMatchObject(ended);
    await expect(h.coordinator.observe("conversation")).rejects.toMatchObject(ended);
    expect(
      unwrap(
        await h.surface.call(
          "source_edit",
          { target, ...replacement("Once", "Thrice") },
          context(4),
        ),
      ),
    ).toMatchObject({ outcome: "refused", diagnostics: [ended] });
    expect(await h.store.list()).toEqual([]);
  });

  it("reports no persistence or heads when the program ends while its save is uncertain", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const actual = h.adapter();
    // The program ends while the save is in flight, and the save's outcome is lost.
    const ending: SourceTargetAdapterV1 = {
      ...actual,
      async save() {
        await h.lifetimes.end("demo" as never, "discarded");
        throw new Error("save outcome lost");
      },
    };
    const result = await h.start(ending).coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "conversation",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello", "Lost"),
    });
    expect(result).toMatchObject({
      status: "uncertain",
      diagnostics: [{ code: "KST_PROGRAM_SAVE_UNSETTLED" }],
    });
    for (const key of ["persistence", "settledHead", "savedHead"])
      expect(result).not.toHaveProperty(key);
  });

  it("stores each invocation apart, reloads the state, and deletes superseded and unnamed invocation records", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const stored = (await h.backing.read())!;
    const root = await mkdtemp(join(tmpdir(), "karst-source-target-"));
    try {
      const records = join(
        root,
        "outcomes",
        "source-targets",
        sourceTargetAuthoringKeyV1(target),
        "invocations",
      );
      const listed = async () => (await readdir(records)).sort();
      const durable = createFsSourceTargetAuthoringBackingV1(root, target);
      await durable.replace(stored);
      expect(await listed()).toHaveLength(Object.keys(stored.invocations).length);
      expect(await createFsSourceTargetAuthoringBackingV1(root, target).read()).toEqual(stored);
      // A changed invocation gets a new record; the one it superseded is deleted.
      const [id, row] = Object.entries(stored.invocations)[0]!;
      const next = ownSourceTargetAuthoringStateV1({
        ...stored,
        invocations: {
          ...stored.invocations,
          [id]: { ...row, fingerprint: `b3:${"c".repeat(32)}` },
        },
      });
      const before = await listed();
      await durable.replace(next);
      const after = await listed();
      expect(after).toHaveLength(before.length);
      expect(after).not.toEqual(before);
      // A record no state names (a replacement cut short) is deleted when a backing loads.
      await writeFile(join(records, `${"d".repeat(32)}.json`), "{}\n");
      expect(await createFsSourceTargetAuthoringBackingV1(root, target).read()).toEqual(next);
      expect(await listed()).toEqual(after);
      // A named record that is gone sets the state aside, and it loads empty.
      await rm(join(records, after[0]!));
      const asides: WorkingStateSetAside[] = [];
      expect(
        await createFsSourceTargetAuthoringBackingV1(
          root,
          target,
          {},
          undefined,
          undefined,
          (aside) => asides.push(aside),
        ).read(),
      ).toBeNull();
      expect(asides).toEqual([
        expect.objectContaining({ reason: expect.stringMatching(/has no record of digest/) }),
      ]);
      expect(await readdir(join(asides[0]!.folder, "invocations"))).toEqual(after.slice(1));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("decodes a stored program result only with consistent persistence and heads", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const stored = (await h.backing.read())!;
    const [id, invocationRow] = Object.entries(stored.invocations)[0]!;
    const own = (result: Record<string, unknown>) =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({ ...stored, invocations: { [id]: { ...invocationRow, result } } }),
        ),
      );
    const { persistence, settledHead, savedHead, ...bare } =
      invocationRow.result! as unknown as Record<string, unknown>;
    expect([persistence, savedHead]).toEqual(["ephemeral", null]);
    expect(() => own({ ...bare, persistence, settledHead, savedHead })).not.toThrow();
    // An ended program's result reports none of them.
    expect(() => own(bare)).not.toThrow();
    const invalid = "target invocation result heads are invalid";
    expect(() => own({ ...bare, persistence, settledHead })).toThrow(invalid);
    expect(() => own({ ...bare, settledHead, savedHead })).toThrow(invalid);
    expect(() => own({ ...bare, persistence, settledHead, savedHead: settledHead })).toThrow(
      invalid,
    );
    expect(() => own({ ...bare, persistence: "durable", settledHead, savedHead: null })).toThrow(
      invalid,
    );
    expect(() =>
      own({ ...bare, persistence: "durable", settledHead, savedHead: settledHead }),
    ).not.toThrow();
  });

  it("decodes a stored blueprint create's assembly with its created and borrowed parts", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const stored = (await h.backing.read())!;
    const [id, invocationRow] = Object.entries(stored.invocations)[0]!;
    // An invocation keeps its create outcome beside its result until the save settles.
    const assembly = {
      id: "a:k0123456789",
      path: "src/Notes.assembly.ts",
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: { collection: "notes" },
    };
    const own = (parts: readonly unknown[], identity: unknown = assembly) =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({
            ...stored,
            invocations: {
              [id]: {
                ...invocationRow,
                created: { covered: true, assembly: identity, parts },
              },
            },
          }),
        ),
      );
    const created = { part: "main", instance: "i:main", name: "NotesPage", declared: [] };
    const borrowed = { part: "store", state: "borrowed", collection: "notes" };
    expect(own([created, borrowed]).invocations[id]!.created).toEqual({
      covered: true,
      assembly,
      parts: [created, borrowed],
    });
    expect(() => own([created, { ...borrowed, state: "present" }])).toThrow(
      "target invocation borrowed part is invalid",
    );
    expect(() => own([created, { ...borrowed, instance: "i:store" }])).toThrow();
    // The outcome names the assembly by its own id; no part's name stands for it.
    expect(() => own([created], { ...assembly, id: "i:main" })).toThrow(
      "target invocation assembly is invalid",
    );
    expect(() =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({
            ...stored,
            invocations: {
              [id]: {
                ...invocationRow,
                created: {
                  name: "NotesPage",
                  covered: true,
                  declared: [],
                  assembly,
                  parts: [created],
                },
              },
            },
          }),
        ),
      ),
    ).toThrow();
    // A created template instance is kept with its id, and the changed object's identity beside the result.
    const kept = (extra: object) =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({ ...stored, invocations: { [id]: { ...invocationRow, ...extra } } }),
        ),
      ).invocations[id]!;
    const fill = { instance: "i:main", name: "NotesPage", covered: true, declared: [] };
    expect(kept({ created: fill }).created).toEqual(fill);
    expect(() => kept({ created: { name: "NotesPage", covered: true, declared: [] } })).toThrow();
    expect(
      kept({ instance: "i:main", assembly: { id: "a:k0123456789", part: "main" } }),
    ).toMatchObject({ instance: "i:main", assembly: { id: "a:k0123456789", part: "main" } });
    expect(() => kept({ instance: "a:k0123456789" })).toThrow();
    expect(() => kept({ assembly: { id: "i:main" } })).toThrow();
  });

  it("decodes a stored application outcome's unlinked pages only with one reason for each", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const stored = (await h.backing.read())!;
    const [id, invocationRow] = Object.entries(stored.invocations)[0]!;
    const kept = (row: object) =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({
            ...stored,
            invocations: { [id]: { ...invocationRow, application: [{ changed: true, ...row }] } },
          }),
        ),
      ).invocations[id]!.application;
    const several = { kind: "several", modules: ["src/app.tsx", "src/nav.tsx"] };
    const both = {
      unlinked: ["/tasks", "/notes"],
      unlinkedReason: { "/notes": { kind: "none" }, "/tasks": several },
    };
    expect(kept(both)).toEqual([{ changed: true, ...both }]);
    const invalid = "application write outcome is invalid";
    // Pages without reasons, reasons without pages, and reasons for other pages.
    expect(() => kept({ unlinked: ["/tasks"] })).toThrow(invalid);
    expect(() => kept({ unlinkedReason: { "/tasks": several } })).toThrow(invalid);
    expect(() => kept({ unlinked: ["/tasks"], unlinkedReason: { "/notes": several } })).toThrow(
      invalid,
    );
    expect(() => kept({ ...both, unlinked: ["/tasks"] })).toThrow(invalid);
    // A reason is closed: `none` names no modules, every other kind at least one.
    for (const reason of [
      { kind: "none", modules: ["src/app.tsx"] },
      { kind: "several", modules: [] },
      { kind: "other", modules: ["src/app.tsx"] },
    ])
      expect(() => kept({ unlinked: ["/tasks"], unlinkedReason: { "/tasks": reason } })).toThrow();
  });

  it("decodes a stored catalog change's module rows, on the invocation and on its result", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    await createEphemeral(h);
    const stored = (await h.backing.read())!;
    const [id, invocationRow] = Object.entries(stored.invocations)[0]!;
    const own = (modules: readonly unknown[], on: "invocation" | "result") =>
      ownSourceTargetAuthoringStateV1(
        JSON.parse(
          JSON.stringify({
            ...stored,
            invocations: {
              [id]:
                on === "invocation"
                  ? { ...invocationRow, modules }
                  : { ...invocationRow, result: { ...invocationRow.result, modules } },
            },
          }),
        ),
      );
    const text = { lineCount: 1, utf8Bytes: 2, text: "b\n", shownLines: 1, continues: false };
    const rows = [
      { path: PATH, change: "spliced", lineCount: 1, changedLines: [[1, 1]], diff: "@@\n-a\n+b" },
      {
        path: "karst-programs/demo/Old.tsx",
        change: "reprinted",
        reason: "comment-edit",
        lineCount: 1,
        changedLines: [[1, 1]],
        diff: "@@\n-a\n+b",
      },
      { path: "karst-programs/demo/Old2.tsx", change: "reprinted", reason: "no-source", ...text },
      { path: "karst-programs/demo/New.tsx", change: "created", ...text },
    ];
    expect(own(rows, "invocation").invocations[id]!.modules).toEqual(rows);
    expect(own(rows, "result").invocations[id]!.result!.modules).toEqual(rows);
    for (const on of ["invocation", "result"] as const) {
      expect(() => own([], on)).toThrow("target module changes must be a non-empty array");
      expect(() => own([{ path: PATH, change: "spliced" }], on)).toThrow();
      expect(() => own([{ path: PATH, change: "created", diff: "@@" }], on)).toThrow();
      expect(() => own([{ path: PATH, change: "created", lineCount: 1 }], on)).toThrow();
      expect(() => own([{ path: PATH, change: "reprinted", reason: 1, ...text }], on)).toThrow(
        "target module change is invalid",
      );
      expect(() => own([{ path: PATH, change: "moved", ...text }], on)).toThrow(
        "target module change is invalid",
      );
    }
  });

  it("lets another conversation edit an ephemeral program it did not create, under ordinary head checks", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    const created = unwrap(
      await h.surface.call(
        "source_edit",
        { target, files: [{ kind: "write", path: PATH, source: SOURCE }] },
        conversation(1, "creator"),
      ),
    );
    expect(created.status).toBe("saved");
    const edited = unwrap(
      await h.surface.call(
        "source_edit",
        { target, ...replacement("Hello", "Other") },
        conversation(2, "attached"),
      ),
    );
    expect(edited, JSON.stringify(edited)).toMatchObject({
      status: "saved",
      ...unsaved(edited.savedBasis.head),
    });
    expect(edited.savedBasis).not.toEqual(created.savedBasis);
    // The creator's retained basis is now stale; it refuses with the actual settled head.
    expect(
      unwrap(
        await h.surface.call(
          "source_edit",
          { target, ...replacement("Hello", "Mine") },
          conversation(3, "creator"),
        ),
      ),
    ).toMatchObject({
      status: "refused",
      ...unsaved(edited.savedBasis.head),
      diagnostics: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          repair: {
            params: {
              reason: "stale-head",
              programId: "demo",
              currentHead: edited.savedBasis.head,
            },
          },
        },
      ],
    });
    expect(await chain(h)).toHaveLength(2);
  });

  it("retains a live ephemeral program's create basis for its conversation and advances it only on settlement", async () => {
    const h = harness(undefined, undefined, { ephemeral: true });
    const fixed = createSourceTargetToolSurfaceV1({
      host: h.host,
      scope: { defaultTarget: target, projectTarget: true, admit: async () => undefined },
    });
    const invalid = unwrap(
      await fixed.call(
        "source_edit",
        {
          files: [
            {
              kind: "write",
              path: PATH,
              source: "export function Card() { return <p title={}>x</p>; }\n",
            },
          ],
        },
        context(1),
      ),
    );
    expect(invalid).toMatchObject({ status: "drafted", basis: ephemeralCreate, ...unsaved(null) });
    const saved = unwrap(
      await fixed.call(
        "source_edit",
        {
          files: [
            {
              kind: "replace",
              path: PATH,
              replacements: [{ oldText: "title={}", newText: 'title="x"' }],
            },
          ],
        },
        context(2),
      ),
    );
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      ...unsaved(saved.savedBasis.head),
    });
    // The next edit starts from the settled successor, not the create basis.
    const refused = unwrap(
      await fixed.call(
        "source_edit",
        {
          files: [
            { kind: "replace", path: PATH, replacements: [{ oldText: "absent", newText: "y" }] },
          ],
        },
        context(3),
      ),
    );
    expect(refused, JSON.stringify(refused)).toMatchObject({
      status: "refused",
      basis: update(saved.savedBasis.head),
    });
  });

  describe("unnamed ephemeral create", () => {
    const unnamed = { kind: "program" };
    // Source text naming the placeholder root stays as written; only paths move.
    const MAIN =
      'import { Card } from "./Card";\nexport function Main() { return <Card title="karst-programs/report/x" />; }\n';
    const CARD =
      "export function Card(props: { title: string }) { return <p>{props.title}</p>; }\n";
    const requests = {
      apply_patch: {
        patch:
          "*** Begin Patch\n" +
          `*** Add File: karst-programs/report/Main.tsx\n${MAIN.trimEnd()
            .split("\n")
            .map((line) => `+${line}`)
            .join("\n")}\n` +
          `*** Add File: karst-programs/report/Card.tsx\n+${CARD.trimEnd()}\n*** End Patch\n`,
      },
      source_edit: {
        files: [
          { kind: "write", path: "karst-programs/report/Main.tsx", source: MAIN },
          { kind: "write", path: "karst-programs/report/Card.tsx", source: CARD },
        ],
      },
    } as const;

    it("creates under a named mount and joins concurrent creates without overwriting its head", async () => {
      const h = harness(undefined, undefined, { ephemeral: true });
      const surface = h.minting();
      const named = { kind: "program", name: "dashboard" };
      const request = { target: named, basis: ephemeralCreate, ...requests.source_edit };
      const [first, second] = (
        await Promise.all([
          surface.call("source_edit", request, context(1)),
          surface.call("source_edit", request, context(2)),
        ])
      ).map(unwrap);
      expect(first.status, JSON.stringify(first)).toBe("saved");
      const programId = first.target.programId;
      expect(h.ids.resolveName(null, "dashboard")).toBe(programId);
      expect(second.target?.programId, JSON.stringify(second)).toBe(programId);
      expect(second.status).toBe("refused");
      expect(second.diagnostics).toEqual([
        expect.objectContaining({ code: "KST_PROGRAM_HEAD_CONFLICT" }),
      ]);
      expect(await h.service.history(programId)).toHaveLength(1);
      const repeated = unwrap(await surface.call("source_edit", request, context(3)));
      expect(repeated.target.programId).toBe(programId);
      expect(repeated.status).toBe("refused");
      expect(await h.service.history(programId)).toHaveLength(1);
      expect(
        (await h.service.open(programId))!.head.material.modules.map((module) => module.path),
      ).toEqual(
        expect.arrayContaining([
          `karst-programs/${programId}/Main.tsx`,
          `karst-programs/${programId}/Card.tsx`,
        ]),
      );
    });

    it("mints for the owner the tool context names: a chat's create is that user's program, through every save", async () => {
      const h = harness(undefined, undefined, { ephemeral: true, admitUserScope: true });
      const surface = h.minting(undefined, undefined, () => "user-ada");
      const result = unwrap(
        await surface.call(
          "source_edit",
          { target: unnamed, basis: ephemeralCreate, ...requests.source_edit },
          context(1),
        ),
      );
      expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
      const programId = result.target.programId as string;
      expect(h.ids.ownerOf(programId as never)).toBe("user-ada");
      expect(h.markers.get(programId)?.marker).toMatchObject({ ownerUserId: "user-ada" });
      const live = (await h.service.open(programId as never))!;
      expect(live).toMatchObject({ scope: "user", ownerUserId: "user-ada" });
      const kept = await h.service.saveEphemeral(
        { programId: programId as never, expectedHead: live.head.revisionId },
        async () => undefined,
      );
      expect(kept, JSON.stringify(kept)).toMatchObject({ kind: "saved" });
      expect(await h.store.open(programId as never)).toMatchObject({
        scope: "user",
        ownerUserId: "user-ada",
      });
    });

    describe("in a member's program chat", () => {
      const chatScope = () =>
        conversationTargetScope(
          {
            boundProgram: "bound-chat",
            ownerUserId: "user-ada",
            policy: NON_AUTHOR_PROGRAM_CONVERSATION_POLICY_V1,
          },
          async () => undefined,
          () => true,
        )!;

      it("defaults to its program and mints a fresh create for its owner", async () => {
        const h = harness(undefined, undefined, { ephemeral: true, admitUserScope: true });
        const surface = h.minting(undefined, undefined, () => "user-ada", chatScope());
        const result = unwrap(
          await surface.call(
            "source_edit",
            { target: unnamed, basis: ephemeralCreate, ...requests.source_edit },
            context(1),
          ),
        );
        expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
        expect(h.ids.ownerOf(result.target.programId as never)).toBe("user-ada");
      });

      it.each([
        ["a durable create, which has no mint or owner mark", unnamed, createBasis],
        ["a named target", { kind: "program", name: "report" }, ephemeralCreate],
        ["a program it did not create", { kind: "program", programId: "project-1" }, createBasis],
        ["the project", { kind: "project" }, undefined],
      ])(
        "refuses %s KST_TARGET_OUTSIDE_PROGRAM_GRANT, creating nothing",
        async (_name, chosen, basis) => {
          const h = harness(undefined, undefined, { ephemeral: true, admitUserScope: true });
          const surface = h.minting(undefined, undefined, () => "user-ada", chatScope());
          expect(
            unwrap(
              await surface.call(
                "source_edit",
                {
                  target: chosen,
                  ...(basis === undefined ? {} : { basis }),
                  ...requests.source_edit,
                },
                context(1),
              ),
            ),
          ).toMatchObject({
            outcome: "refused",
            diagnostics: [
              {
                code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
                repair: { params: { reason: "target-not-granted", programId: "bound-chat" } },
              },
            ],
          });
          expect(await h.store.list()).toEqual([]);
        },
      );
    });

    it("answers a member's program as absent to a chat with no bound program, on reads and writes", async () => {
      const h = harness(undefined, undefined, { ephemeral: true, admitUserScope: true });
      const surface = h.minting(
        undefined,
        undefined,
        undefined,
        projectChatTargetScope((programId) => (programId === "ada-report" ? "user-ada" : null)),
      );
      const reached = { kind: "program", programId: "ada-report" };
      for (const [tool, args] of [
        ["source_list", {}],
        ["source_edit", { basis: createBasis, ...requests.source_edit }],
      ] as const) {
        expect(unwrap(await surface.call(tool, { target: reached, ...args }, context(2)))).toEqual({
          outcome: "refused",
          revision: 1,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user",
              message: "Program ada-report does not exist",
              repair: {
                id: "refresh-program-head",
                params: { reason: "missing", programId: "ada-report", currentHead: null },
              },
            },
          ],
        });
      }
    });

    it("refuses KST_USER_PROGRAM_REQUIRES_AUTH at its first save when the tool context names an owner with auth disabled", async () => {
      const h = harness(undefined, undefined, { ephemeral: true });
      const surface = h.minting(undefined, undefined, () => "user-ada");
      const result = unwrap(
        await surface.call(
          "source_edit",
          { target: unnamed, basis: ephemeralCreate, ...requests.source_edit },
          context(1),
        ),
      );
      expect(JSON.stringify(result)).toContain("KST_USER_PROGRAM_REQUIRES_AUTH");
      expect(await h.store.list()).toEqual([]);
    });

    it.each(Object.keys(requests) as (keyof typeof requests)[])(
      "creates and names the minted program in one %s call",
      async (tool) => {
        const h = harness(undefined, undefined, { ephemeral: true });
        const surface = h.minting();
        const result = unwrap(
          await surface.call(
            tool,
            { target: unnamed, basis: ephemeralCreate, ...requests[tool] },
            context(1),
          ),
        );
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "saved",
          ...unsaved(result.savedBasis?.head),
        });
        const programId = result.target.programId as string;
        expect(programId).toMatch(/^report-[0-9a-f]{16}$/u);
        expect(result.rebasedRoot).toEqual({
          from: "karst-programs/report/",
          to: `karst-programs/${programId}/`,
        });
        const modules = (await h.service.open(programId))!.head.material.modules;
        expect(modules.map((module) => module.path).sort()).toEqual([
          `karst-programs/${programId}/Card.tsx`,
          `karst-programs/${programId}/Main.tsx`,
        ]);
        expect(modules.find((module) => module.path.endsWith("Main.tsx"))!.source).toContain(
          'title="karst-programs/report/x"',
        );
        expect(h.service.persistence(programId as never)).toBe("ephemeral");
        expect(await h.store.list()).toEqual([]);

        // A retry of the invocation returns the same program and result; nothing runs again.
        expect(
          unwrap(
            await surface.call(
              tool,
              { target: unnamed, basis: ephemeralCreate, ...requests[tool] },
              context(1),
            ),
          ),
        ).toEqual(result);
        expect(await h.service.history(programId)).toHaveLength(1);
        // Follow-up edits name the minted target and its paths.
        const edited = unwrap(
          await surface.call(
            "source_edit",
            {
              target: result.target,
              files: [
                {
                  kind: "replace",
                  path: `karst-programs/${programId}/Card.tsx`,
                  replacements: [
                    { oldText: "<p>", newText: "<h2>" },
                    { oldText: "</p>", newText: "</h2>" },
                  ],
                },
              ],
            },
            context(2),
          ),
        );
        expect(edited, JSON.stringify(edited)).toMatchObject({
          status: "saved",
          target: result.target,
        });
        expect(edited.rebasedRoot).toBeUndefined();
      },
    );

    it.each([
      [
        "two roots",
        ["karst-programs/report/Main.tsx", "karst-programs/other/Card.tsx"],
        { reason: "outside-program", path: "karst-programs/report/Main.tsx" },
      ],
      ["no root", ["src/Main.tsx"], { reason: "outside-program", path: "src/Main.tsx" }],
      [
        "an invalid slug",
        ["karst-programs/Report/Main.tsx"],
        { reason: "invalid-path", path: null },
      ],
    ] as const)(
      "refuses %s KST_PROGRAM_SOURCE_INVALID before minting anything",
      async (_name, paths, params) => {
        const h = harness(undefined, undefined, { ephemeral: true });
        const refused = unwrap(
          await h.minting().call(
            "source_edit",
            {
              target: unnamed,
              basis: ephemeralCreate,
              files: paths.map((path) => ({ kind: "write", path, source: CARD })),
            },
            context(1),
          ),
        );
        expect(refused).toMatchObject({
          outcome: "refused",
          diagnostics: [
            { code: "KST_PROGRAM_SOURCE_INVALID", repair: { id: "fix-program-paths", params } },
          ],
        });
        expect(h.ids.invocation("conversation", invocation(1))).toBeUndefined();
        expect(h.markers.size).toBe(0);
      },
    );

    // A refusal the minted program's first mutation would give is checked first: the refused
    // result names no program and nothing is minted or marked (trial r2 e2: a metadata refusal
    // reported a minted target that the next call could not name).
    it.each([
      [
        "revision metadata",
        {
          metadata: { title: "Revenue by plan" },
          files: [{ kind: "write", path: "karst-programs/report/Card.tsx", source: CARD }],
        },
        "KST_SOURCE_REQUEST_INVALID",
        { component: "source-target", reason: "request-shape" },
      ],
      [
        "an update of an absent file",
        {
          files: [
            {
              kind: "replace",
              path: "karst-programs/report/Card.tsx",
              replacements: [{ oldText: "<p>", newText: "<h2>" }],
            },
          ],
        },
        "KST_SOURCE_PATH_CONFLICT",
        { path: "karst-programs/report/Card.tsx", reason: "missing-source" },
      ],
      [
        "a path the program cannot write",
        { files: [{ kind: "write", path: "karst-programs/report/style.css", source: "p {}" }] },
        "KST_PROGRAM_SOURCE_INVALID",
        { reason: "outside-program", path: "karst-programs/report/style.css" },
      ],
    ] as const)("refuses %s before minting anything", async (_name, request, code, params) => {
      const h = harness(undefined, undefined, { ephemeral: true });
      const refused = unwrap(
        await h
          .minting()
          .call("source_edit", { target: unnamed, basis: ephemeralCreate, ...request }, context(1)),
      );
      expect(refused, JSON.stringify(refused)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code, ...(params === undefined ? {} : { repair: { params } }) }],
      });
      expect(refused).not.toHaveProperty("target");
      expect(refused).not.toHaveProperty("rebasedRoot");
      expect(h.ids.invocation("conversation", invocation(1))).toBeUndefined();
      expect(h.markers.size).toBe(0);
    });

    it("refuses an import that names the placeholder root, which no longer exists once rebased", async () => {
      const h = harness(undefined, undefined, { ephemeral: true });
      // A relative climb into the placeholder resolves nowhere (KST_UNRESOLVED_IMPORT); a root-absolute
      // specifier is a bare package import the project does not provide (KST_PROGRAM_PACKAGE_NOT_PROVIDED).
      for (const [index, [specifier, code]] of [
        ["../report/Card", "KST_UNRESOLVED_IMPORT"],
        ["karst-programs/report/Card", "KST_PROGRAM_PACKAGE_NOT_PROVIDED"],
      ].entries()) {
        const result = unwrap(
          await h.minting().call(
            "source_edit",
            {
              target: unnamed,
              basis: ephemeralCreate,
              files: [
                {
                  kind: "write",
                  path: "karst-programs/report/Main.tsx",
                  source: `import { Card } from "${specifier}";\nexport function Main() { return <Card title="x" />; }\n`,
                },
                { kind: "write", path: "karst-programs/report/Card.tsx", source: CARD },
              ],
            },
            context(10 + index),
          ),
        );
        expect(result, JSON.stringify(result)).toMatchObject({
          status: "drafted",
          draft: { dirty: true },
          ...unsaved(null),
        });
        expect(
          result.diagnostics.map((diagnostic: { code: string }) => diagnostic.code),
          specifier,
        ).toEqual([code]);
        expect(await h.service.open(result.target.programId)).toBeNull();
      }
    });

    it("refuses a request that exceeds a grammar limit once moved, with its coded diagnostic, before minting", async () => {
      const h = harness(undefined, undefined, { ephemeral: true });
      // 510 path bytes fit the 512-byte limit; the minted root adds 17 (`report` + `-` + 16 hex).
      const root = "karst-programs/report/";
      const path = `${root}${"a".repeat(510 - root.length - ".tsx".length)}.tsx`;
      const refused = unwrap(
        await h.minting().call(
          "source_edit",
          {
            target: unnamed,
            basis: ephemeralCreate,
            files: [{ kind: "write", path, source: CARD }],
          },
          context(1),
        ),
      );
      expect(refused).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE", fault: "user" }],
      });
      expect(refused.diagnostics[0].message).toContain("path-utf8-bytes");
      expect(h.ids.invocation("conversation", invocation(1))).toBeUndefined();
      expect(h.markers.size).toBe(0);
    });
  });

  it("queues a target's operations across backings and runs other targets independently", async () => {
    const queue = createSourceTargetQueueV1();
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = queue.run({ kind: "program", programId: "demo" }, async () => {
      order.push("first");
      await held;
      order.push("first-done");
    });
    const second = queue.run({ kind: "program", programId: "demo" }, async () => {
      order.push("second");
    });
    await queue.run({ kind: "program", programId: "other" }, async () => {
      order.push("other");
    });
    expect(order).toEqual(["first", "other"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first", "other", "first-done", "second"]);

    // Two owners of one target with different backings (as before and after a save) share its turn.
    const h = harness(undefined, undefined, { ephemeral: true });
    const basis = await createEphemeral(h);
    const owners = [
      createMemorySourceTargetAuthoringBackingV1(),
      createMemorySourceTargetAuthoringBackingV1(),
    ].map((backing) =>
      createSourceTargetAuthoringCoordinatorV1({ target, adapter: h.adapter(), backing, queue }),
    );
    const results = await Promise.all(
      owners.map((owner, index) =>
        owner.mutate({
          invocationId: invocation(10 + index),
          attachmentKey: "conversation",
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement("Hello", `Owner ${String(index)}`),
        }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual(["saved", "refused"]);
    expect(results[1]!.diagnostics).toEqual([
      expect.objectContaining({ code: "KST_PROGRAM_HEAD_CONFLICT" }),
    ]);
  });
});

describe("stored authoring state", () => {
  it("moves a clean draft stored at an older head to the current one before a draft-only fill reads it", async () => {
    const h = harness();
    await create(h);
    // Another conversation saves: `conversation`'s clean draft names the older head.
    const other = await h.coordinator.mutate({
      invocationId: invocation(2),
      attachmentKey: "other",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: replacement("Hello", "Second"),
    });
    expect(other.status, JSON.stringify(other)).toBe("saved");
    const adapter = h.adapter();
    let drafted: Parameters<NonNullable<SourceTargetAdapterV1["prepareTemplateFills"]>>[2]["draft"];
    const port: SourceTargetAdapterV1 = {
      ...adapter,
      prepareTemplateFills: async (_fills, _snapshot, options) => {
        drafted = options.draft;
        return { kind: "drafted", files: options.draft!, templates: [] };
      },
    };
    const result = await h.start(port).coordinator.mutate({
      invocationId: invocation(3),
      attachmentKey: "conversation",
      basis: other.savedBasis!,
      operation: "fill-template",
      templateFill: { library: "RecordList" } as never,
      draftOnly: true,
    });
    expect(result.status, JSON.stringify(result)).toBe("drafted");
    expect(drafted?.[0]?.source).toContain("Second");
  });

  /**
   * The stored state record as last written (the slot with the higher sequence): its format, size,
   * drafts by attachment key and the settled invocations' record digests.
   */
  async function stored(root: string) {
    const directory = join(root, "outcomes", "source-targets", sourceTargetAuthoringKeyV1(target));
    const slots = (await readdir(directory)).filter((name) => /^state\.[01]\.json$/u.test(name));
    const envelopes = await Promise.all(
      slots.map(async (name) => {
        const text = await readFile(join(directory, name), "utf8");
        return {
          text,
          ...(JSON.parse(text) as {
            readonly format: number;
            readonly payload: {
              readonly sequence: number;
              readonly value: {
                readonly drafts: Record<string, Record<string, unknown>>;
                readonly invocations: Record<string, string>;
              };
            };
          }),
        };
      }),
    );
    const envelope = envelopes.sort((a, b) => b.payload.sequence - a.payload.sequence)[0]!;
    const text = envelope.text;
    const { drafts, invocations } = envelope.payload.value;
    const draft = (key: string) => drafts[hashCanonicalId("b3:", UTF8.encode(key))];
    return {
      bytes: text.length,
      format: envelope.format,
      draft,
      drafts,
      invocations,
    };
  }
  async function withRoot(run: (root: string) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), "karst-source-target-"));
    try {
      await run(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  const restart = (h: ReturnType<typeof harness>, root: string, adapter = h.adapter()) =>
    createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: createFsSourceTargetAuthoringBackingV1(root, target, {}, adapter),
    });
  /** A harness over the backing at `root`, which reads a dirty draft's basis files through the harness's adapter. */
  function durable(
    root: string,
    store: AtomicEnvelopeStoreOptions = {},
    options?: Parameters<typeof harness>[2],
    wrap: (backing: SourceTargetAuthoringBackingV1) => SourceTargetAuthoringBackingV1 = (backing) =>
      backing,
  ) {
    let h: ReturnType<typeof harness> | undefined;
    h = harness(
      wrap(
        createFsSourceTargetAuthoringBackingV1(root, target, store, {
          basisFiles: (basis) => h!.adapter().basisFiles!(basis),
        }),
      ),
      undefined,
      options,
    );
    return h;
  }

  it("stores a clean draft by its basis and a dirty one by its changes against its basis, and restores both after a restart", async () => {
    await withRoot(async (root) => {
      const h = durable(root);
      await create(h);
      // `other` holds an edit admission refuses: a dirty draft.
      const drafted = await h.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "other",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="old"', "title={}"),
      });
      expect(drafted).toMatchObject({ status: "drafted", draft: { dirty: true } });
      const before = await stored(root);
      expect(before.format).toBe(8);
      expect(before.draft("conversation")).toEqual({
        basis: expect.objectContaining({ kind: "program", intent: "update" }),
        generation: 1,
        dirty: false,
        invalidated: false,
      });
      // The admission refusal is the draft's refusal record: its diagnostics and its source.
      expect(before.draft("other")).toEqual({
        basis: expect.objectContaining({ kind: "program", intent: "update" }),
        generation: 1,
        changes: [{ path: PATH, source: expect.stringContaining("title={}") }],
        dirty: true,
        invalidated: false,
        refusal: {
          diagnostics: expect.stringMatching(/^b3:[0-9a-f]{32}$/u),
          source: expect.stringMatching(/^b3:[0-9a-f]{32}$/u),
        },
      });
      // A restart reads the clean draft's files from its basis revision, and the dirty one's as
      // its changes applied to its basis revision's files.
      const restarted = restart(h, root);
      const clean = await restarted.observe("conversation");
      expect(clean.draft).toEqual({ generation: 1, dirty: false, invalidated: false });
      expect(clean.files).toEqual([{ path: PATH, source: SOURCE }]);
      const dirty = await restarted.observe("other");
      expect(dirty.draft).toMatchObject({ dirty: true, invalidated: false });
      expect(dirty.files).toEqual((await h.coordinator.observe("other")).files);
      expect(dirty.files[0]!.source).toContain("title={}");
      // The record came back with the draft: accepting the same source says nothing changed.
      const accepted = await restarted.mutate({
        invocationId: invocation(4),
        attachmentKey: "other",
        operation: "accept-draft",
      });
      expect(accepted).toMatchObject({
        status: "refused",
        diagnostics: drafted.diagnostics,
        repeat: { draftUnchanged: true },
      });
      // Discarded, it is clean again and its files leave the state.
      const discarded = await restarted.mutate({
        invocationId: invocation(3),
        attachmentKey: "other",
        operation: "discard-draft",
      });
      expect(discarded.status).toBe("discarded");
      const after = await stored(root);
      expect(after.draft("other")).not.toHaveProperty("files");
      expect(JSON.stringify(after.drafts)).not.toContain("Hello");
      expect(after.bytes).toBeLessThan(before.bytes);
    });
  });

  it("drops only the dirty draft whose basis history no longer holds, reports it once, and loads the other drafts and stored results", async () => {
    await withRoot(async (root) => {
      const h = durable(root);
      await create(h);
      const edit = (id: number, attachmentKey: string) => ({
        invocationId: invocation(id),
        attachmentKey,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement('title="old"', "title={}"),
      });
      const drafted = await h.coordinator.mutate(edit(2, "other"));
      expect(drafted).toMatchObject({ status: "drafted", draft: { dirty: true } });
      expect(await h.coordinator.mutate(edit(3, "third"))).toMatchObject({
        status: "drafted",
        draft: { dirty: true },
      });
      // The first basis read fails; the second (the other dirty draft's) succeeds.
      let reads = 0;
      const adapter = h.adapter();
      const dropped: { attachment: string; reason: string }[] = [];
      const restarted = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createFsSourceTargetAuthoringBackingV1(
          root,
          target,
          {},
          {
            basisFiles: (basis) =>
              (reads += 1) === 1
                ? Promise.reject(new SourceTargetBasisGoneErrorV1("revision gone"))
                : adapter.basisFiles!(basis),
          },
          (row) => dropped.push(row),
        ),
      });
      const id = (key: string) => hashCanonicalId("b3:", UTF8.encode(key));
      const conversation = await restarted.observe("conversation");
      expect(dropped).toEqual([{ attachment: expect.any(String), reason: "revision gone" }]);
      const lost = dropped[0]!.attachment === id("other") ? "other" : "third";
      const kept = lost === "other" ? "third" : "other";
      expect(dropped[0]!.attachment).toBe(id(lost));
      // The dropped draft is clean at the next generation, at the accepted source.
      const lostView = await restarted.observe(lost);
      expect(lostView.draft).toEqual({ generation: 2, dirty: false, invalidated: false });
      expect(lostView.files).toEqual([{ path: PATH, source: SOURCE }]);
      // The other attachment's dirty draft, the clean draft and every stored result are intact.
      const keptView = await restarted.observe(kept);
      expect(keptView.draft).toMatchObject({ dirty: true, invalidated: false });
      expect(keptView.files[0]!.source).toContain("title={}");
      expect(conversation.draft).toEqual({ generation: 1, dirty: false, invalidated: false });
      expect(await restarted.mutate(edit(2, "other"))).toEqual(drafted);
      // Reported once: the load stores the dropped draft clean, so a later load finds nothing to drop.
      expect(dropped).toHaveLength(1);
      expect((await stored(root)).draft(lost)).toEqual({
        basis: expect.objectContaining({ kind: "program" }),
        generation: 2,
        dirty: false,
        invalidated: false,
      });
      expect((await stored(root)).draft(kept)).toMatchObject({ dirty: true });
      const again: unknown[] = [];
      await createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createFsSourceTargetAuthoringBackingV1(root, target, {}, adapter, (row) =>
          again.push(row),
        ),
      }).observe(kept);
      expect(again).toEqual([]);
    });
  });

  it("keeps a dirty draft whose basis read fails transiently: the load fails, writes nothing, and the next one restores the edit", async () => {
    await withRoot(async (root) => {
      const h = durable(root);
      await create(h);
      expect(
        await h.coordinator.mutate({
          invocationId: invocation(2),
          attachmentKey: "other",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement('title="old"', "title={}"),
        }),
      ).toMatchObject({ status: "drafted", draft: { dirty: true } });
      const before = await stored(root);
      const adapter = h.adapter();
      const dropped: unknown[] = [];
      const reopen = (reader?: Pick<SourceTargetAdapterV1, "basisFiles">) =>
        createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter,
          backing: createFsSourceTargetAuthoringBackingV1(root, target, {}, reader, (row) =>
            dropped.push(row),
          ),
        });
      // The reader rejects once with an ordinary fault, then works.
      let reads = 0;
      const flaky = reopen({
        basisFiles: (basis) =>
          (reads += 1) === 1
            ? Promise.reject(new Error("transient EBUSY"))
            : adapter.basisFiles!(basis),
      });
      await expect(flaky.observe("other")).rejects.toThrow(/cannot be read against its basis/);
      // Nothing was written: the stored draft is still dirty with its changes.
      const unchanged = await stored(root);
      expect(unchanged.drafts).toEqual(before.drafts);
      expect(unchanged.draft("other")).toMatchObject({ dirty: true, generation: 1 });
      // The same backing retries on its next read and restores the draft.
      const retried = await flaky.observe("other");
      expect(retried.draft).toMatchObject({ dirty: true, generation: 1 });
      expect(retried.files[0]!.source).toContain("title={}");
      // No reader at all fails the load the same way.
      await expect(reopen().observe("other")).rejects.toThrow(/no basis reader/);
      const restarted = await reopen(adapter).observe("other");
      expect(restarted.draft).toMatchObject({ dirty: true, generation: 1 });
      expect(restarted.files[0]!.source).toContain("title={}");
      expect(dropped).toEqual([]);
    });
  });

  it("sets a state record of another format aside and loads empty, every draft clean at the saved head; an I/O failure keeps it", async () => {
    await withRoot(async (root) => {
      const h = durable(root);
      await create(h);
      expect(
        await h.coordinator.mutate({
          invocationId: invocation(2),
          attachmentKey: "other",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: replacement('title="old"', "title={}"),
        }),
      ).toMatchObject({ status: "drafted", draft: { dirty: true } });
      // The newest slot as the previous build (format 7) wrote it.
      const directory = join(
        root,
        "outcomes",
        "source-targets",
        sourceTargetAuthoringKeyV1(target),
      );
      const slots = await Promise.all(
        ["state.0.json", "state.1.json"].map(async (name) => {
          const text = await readFile(join(directory, name), "utf8").catch(() => undefined);
          return { name, envelope: text === undefined ? undefined : JSON.parse(text) };
        }),
      );
      const newest = slots
        .filter((slot) => slot.envelope !== undefined)
        .sort((a, b) => b.envelope.payload.sequence - a.envelope.payload.sequence)[0]!;
      const older = encodeAtomicEnvelope(
        newest.envelope.payload,
        slotCodec({ ...SOURCE_TARGET_AUTHORING_STATE_CODEC_V2, format: 7 }),
      );
      await writeFile(join(directory, newest.name), older);
      const before = (await readdir(directory)).sort();
      const adapter = h.adapter();
      const asides: WorkingStateSetAside[] = [];
      const reopen = (store: AtomicEnvelopeStoreOptions = {}) =>
        createSourceTargetAuthoringCoordinatorV1({
          target,
          adapter,
          backing: createFsSourceTargetAuthoringBackingV1(
            root,
            target,
            store,
            adapter,
            undefined,
            (aside) => asides.push(aside),
          ),
        });

      // An I/O failure fails the load and moves nothing.
      const failing: AtomicFileSystem = {
        ...nodeAtomicFileSystem,
        readFile: () => Promise.reject(Object.assign(new Error("read failed"), { code: "EIO" })),
      };
      await expect(reopen({ fileSystem: failing }).observe("other")).rejects.toThrow();
      expect((await readdir(directory)).sort()).toEqual(before);
      expect(asides).toEqual([]);
      // So does a read of an invocation record that fails without an errno code (an abort, a
      // Node ERR_* failure): it is not the record's content.
      expect(await readdir(join(directory, "invocations"))).not.toEqual([]);
      for (const failure of [
        new DOMException("The operation was aborted", "AbortError"),
        Object.assign(new Error("invalid state"), { code: "ERR_INVALID_STATE" }),
      ]) {
        const aborting: AtomicFileSystem = {
          ...nodeAtomicFileSystem,
          readFile: (path) =>
            path.includes(`${sep}invocations${sep}`)
              ? Promise.reject(failure)
              : nodeAtomicFileSystem.readFile(path),
        };
        // The newest slot is format 7, so only the older one decodes: put the record back first.
        await writeFile(
          join(directory, newest.name),
          encodeAtomicEnvelope(
            newest.envelope.payload,
            slotCodec(SOURCE_TARGET_AUTHORING_STATE_CODEC_V2),
          ),
        );
        await expect(reopen({ fileSystem: aborting }).observe("other")).rejects.toThrow();
        expect((await readdir(directory)).sort()).toEqual(before);
        expect(asides).toEqual([]);
      }
      await writeFile(join(directory, newest.name), older);

      const observed = await reopen().observe("other");
      expect(observed.draft).toMatchObject({ dirty: false });
      expect(observed.draftBasis).toEqual(observed.basis);
      expect(observed.files[0]!.source).not.toContain("title={}");
      expect(asides).toEqual([
        {
          label: "Unfinished edit drafts of program demo",
          at: expect.any(String),
          folder: expect.stringMatching(/\/unreadable-[^/]+$/u),
          reason: expect.stringMatching(/format 7 is unsupported/),
        },
      ]);
      const folder = asides[0]!.folder;
      expect((await readdir(folder)).sort()).toEqual(before);
      expect(await readFile(join(folder, newest.name))).toEqual(Buffer.from(older));
      expect(await readdir(directory)).toContain(basename(folder));
    });
  });

  it("answers a retried save from history after its state record was set aside, never saving twice", async () => {
    await withRoot(async (root) => {
      const h = durable(root);
      await create(h);
      const request = {
        invocationId: invocation(30),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: PATH, source: SOURCE.replace("Hello", "Once") }],
        },
      };
      const saved = await h.coordinator.mutate(request);
      expect(saved).toMatchObject({ status: "saved" });
      const history = (await h.service.history("demo"))!.length;
      // Every slot rewritten as the previous build's format: the state record is set aside.
      const directory = join(
        root,
        "outcomes",
        "source-targets",
        sourceTargetAuthoringKeyV1(target),
      );
      for (const name of ["state.0.json", "state.1.json"]) {
        const text = await readFile(join(directory, name), "utf8").catch(() => undefined);
        if (text === undefined) continue;
        const envelope = JSON.parse(text) as { payload: { sequence: number; value: unknown } };
        await writeFile(
          join(directory, name),
          encodeAtomicEnvelope(
            envelope.payload,
            slotCodec({ ...SOURCE_TARGET_AUTHORING_STATE_CODEC_V2, format: 7 }),
          ),
        );
      }
      const asides: WorkingStateSetAside[] = [];
      const base = h.adapter();
      const lookups: string[] = [];
      const adapter: SourceTargetAdapterV1 = {
        ...base,
        lookupInvocation: (id) => {
          lookups.push(id);
          return base.lookupInvocation(id);
        },
      };
      const restarted = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: createFsSourceTargetAuthoringBackingV1(
          root,
          target,
          {},
          adapter,
          undefined,
          (aside) => asides.push(aside),
        ),
      });
      expect(await restarted.mutate(request)).toMatchObject({
        status: "saved",
        savedBasis: (saved as { savedBasis: unknown }).savedBasis,
      });
      expect(asides).toHaveLength(1);
      // The state no longer knew the call: history's commit point answered it.
      expect(lookups).toContain(invocation(30));
      expect(await h.service.history("demo")).toHaveLength(history);
    });
  });

  /** The node filesystem, recording each durable step: fsyncs by kind, links, renames and unlinks. */
  function countingFileSystem() {
    const steps: string[] = [];
    const fileSystem: AtomicFileSystem = {
      ...nodeAtomicFileSystem,
      async open(path, flags) {
        const handle = await nodeAtomicFileSystem.open(path, flags);
        return {
          writeFile: (bytes) => handle.writeFile(bytes),
          async sync() {
            steps.push(flags === "r" ? "directory-fsync" : "file-fsync");
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
      async publishNoReplace(from, to) {
        steps.push("link");
        return nodeAtomicFileSystem.publishNoReplace(from, to);
      },
      async rename(from, to) {
        steps.push("rename");
        await nodeAtomicFileSystem.rename(from, to);
      },
      async unlink(path) {
        steps.push("unlink");
        await nodeAtomicFileSystem.unlink(path);
      },
    };
    return { fileSystem, steps };
  }

  it("writes nothing before a program save's commit, and its state and record once after it, before the reply", async () => {
    await withRoot(async (root) => {
      const { fileSystem, steps } = countingFileSystem();
      const h = durable(root, { fileSystem });
      await create(h);
      // The second state write creates the second slot file.
      expect(
        (
          await h.coordinator.mutate({
            invocationId: invocation(2),
            attachmentKey: "conversation",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: replacement("Hello", "First"),
          })
        ).status,
      ).toBe("saved");
      const actual = h.adapter();
      let atSave: string[] | undefined;
      const port: SourceTargetAdapterV1 = {
        ...actual,
        async save(plan, options) {
          atSave = steps.splice(0);
          return actual.save(plan, options);
        },
      };
      steps.splice(0);
      const saved = await h.start(port).coordinator.mutate({
        invocationId: invocation(3),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: replacement("First", "Saved"),
      });
      expect(saved.status).toBe("saved");
      expect(atSave).toEqual([]);
      // The record by temporary file and rename, then the state in its slot.
      expect(steps).toEqual(["file-fsync", "rename", "directory-fsync", "file-fsync"]);
      const state = await stored(root);
      expect(state.invocations).toHaveProperty(invocation(3));
      expect(state.draft("conversation")).toMatchObject({ dirty: false });
      expect(await restart(h, root).recover(invocation(3))).toEqual(saved);
    });
  });

  it("stores a refused save's result before it replies", async () => {
    await withRoot(async (root) => {
      const h = harness(createFsSourceTargetAuthoringBackingV1(root, target));
      const basis = await create(h);
      const refusal = {
        code: "KST_SOURCE_REQUEST_INVALID",
        fault: "user" as const,
        message: "Refused at admission",
        repair: { id: "fix-source-request", params: {} },
      };
      const refusing = h.start({
        ...h.adapter(),
        save: async () => ({ kind: "refused", diagnostics: [refusal] }),
      });
      const refused = await refusing.coordinator.mutate({
        invocationId: invocation(2),
        attachmentKey: "conversation",
        basis,
        operation: "set-program-profile",
        programProfile: "relaxed",
      });
      expect(refused).toMatchObject({ status: "refused", diagnostics: [refusal] });
      expect((await stored(root)).invocations).toHaveProperty(invocation(2));
      expect(await restart(h, root).recover(invocation(2))).toEqual(refused);
    });
  });
});

describe("a streamed call's save carries the person's preview answers", () => {
  const assessment = {
    assessmentId: `aa2_b3:${"c".repeat(32)}` as const,
    reasons: ["removes-authored-objects"],
  };
  const subject = (name: string, reason = "removes-authored-objects") => ({
    reason,
    key: `[2,"src/App.tsx","module","${name}"]`,
    label: { kind: "declaration" as const, path: "src/App.tsx", name },
  });
  const A = subject("A");
  const B = subject("B");
  const card = {
    kind: "instance.create",
    template: { library: "Card" },
    fills: { title: { kind: "literal", value: "Hello" } },
    placement: { kind: "new-module", path: "src/Card.tsx" },
  };
  /**
   * A project target whose save asks for `assessment` and whose candidate removes `removes`, with
   * one preview call per index whose answers are recorded by `answer` before the save.
   */
  function carrying(removes: readonly ReturnType<typeof subject>[]) {
    const coverage = vi.fn(() => ({ ...assessment, subjects: removes }));
    const h = routingHarness({ assessment, coverage });
    /** Call `index`'s session, pinned at `basis` as its first candidate would pin it, answered. */
    const answer = async (
      index: number,
      given: Parameters<SourceTargetCallSessionV1["record"]>[0],
      basis?: SourceTargetBasisV1,
    ) => {
      const session = h.coordinator.session("conversation", routingInvocation(index));
      session.pin(basis ?? (await h.adapter.snapshot()).basis, 0);
      expect(session.record(given)).toBe("recorded");
      return session;
    };
    const write = (index: number, extra: object = {}) =>
      h.write({ operations: [card], ...extra }, index);
    return { ...h, coverage, answer, write };
  }
  const notes = (result: { readonly diagnostics?: readonly { code: string }[] }) =>
    (result.diagnostics ?? []).filter((row) => row.code === "KST_PREVIEW_ANSWERS_AT_SAVE");

  it("covered subjects save with a preview consent and KST_PREVIEW_ANSWERS_AT_SAVE `applied` recording the answers; a subset of the allowed carries", async () => {
    const h = carrying([A]);
    const choices = { "unique/Todo/code": { action: "keep-one" as const } };
    const renames = { "rename/field/Todo/body": { action: "rename" as const, to: "text" } };
    const session = await h.answer(1, { allowed: [A, B], choices, renames });
    const saved = await h.write(1);
    expect(saved.status).toBe("saved");
    expect(h.confirmationPlan).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      `source-target-preview-confirmation-v1:${routingInvocation(1)}`,
      choices,
      renames,
      { carried: true },
    );
    expect(notes(saved)).toEqual([
      expect.objectContaining({
        code: "KST_PREVIEW_ANSWERS_AT_SAVE",
        repair: {
          id: "review-preview-answers",
          params: {
            reason: "applied",
            reasons: assessment.reasons,
            subjects: [A.label],
            count: 1,
            // What answer_preview sent, so a replay can send it again (design karstbox-replays D23).
            consent: true,
            choices,
            renames,
          },
        },
      }),
    ]);
    expect(h.validate("application_write", saved)).toMatchObject({ valid: true });
    // The save ended its session: a later answer is refused, and an exact retry returns the stored result.
    expect(session.record({})).toBe("closed");
    expect(await h.write(1)).toEqual(saved);
  });

  it("asks as today for a superset of the allowed subjects, and a consent to one reason does not cover another of the same object", async () => {
    const h = carrying([A, B]);
    await h.answer(1, { allowed: [A] });
    const asked = await h.write(1);
    expect(asked).toMatchObject({
      status: "confirmation-required",
      confirmation: assessment,
      diagnostics: [],
    });
    const blast = carrying([A]);
    await blast.answer(1, { allowed: [subject("A", "blast-radius-budget-exceeded")] });
    expect((await blast.write(1)).status).toBe("confirmation-required");
    for (const run of [h, blast]) {
      expect(run.confirmationPlan).not.toHaveBeenCalled();
      expect(run.save).not.toHaveBeenCalled();
    }
  });

  it("a decline of a subject the save still has asks with KST_PREVIEW_ANSWERS_AT_SAVE `declined`, a relay included; one it no longer has is not reported", async () => {
    const h = carrying([A]);
    await h.answer(1, { declined: [A] });
    const declined = await h.write(1);
    expect(declined).toMatchObject({ status: "confirmation-required", confirmation: assessment });
    expect(notes(declined)).toEqual([
      expect.objectContaining({
        repair: {
          id: "review-preview-answers",
          params: { reason: "declined", subjects: [A.label], count: 1, consent: false },
        },
      }),
    ]);
    expect(h.validate("application_write", declined)).toMatchObject({ valid: true });
    // The agent relays the exact confirmation: the person's no in this call still wins.
    await h.answer(2, { declined: [A] });
    const relayed = await h.write(2, { confirmation: assessment });
    expect(relayed.status).toBe("confirmation-required");
    expect(relayed.diagnostics.map((row: { code: string }) => row.code)).toEqual([
      "KST_PREVIEW_ANSWERS_AT_SAVE",
    ]);
    // A decline of A and a save that removes only B: asked as today, with no note.
    const other = carrying([B]);
    await other.answer(1, { declined: [A] });
    expect(await other.write(1)).toMatchObject({
      status: "confirmation-required",
      diagnostics: [],
    });
    for (const run of [h, other]) expect(run.save).not.toHaveBeenCalled();
  });

  it("a relay does not save past a decline when the save cannot name its subjects", async () => {
    const h = carrying([A]);
    h.coverage.mockReturnValue(undefined as never);
    await h.answer(1, { declined: [A] });
    const relayed = await h.write(1, { confirmation: assessment });
    expect(relayed).toMatchObject({ status: "confirmation-required", confirmation: assessment });
    expect(notes(relayed)).toEqual([
      expect.objectContaining({
        repair: {
          id: "review-preview-answers",
          params: { reason: "declined", subjects: [A.label], count: 1, consent: false },
        },
      }),
    ]);
    // With nothing declined, the relay saves under the agent's confirmation, as today, and the
    // consent it stood in for is not noted.
    await h.answer(2, { allowed: [A] });
    const saved = await h.write(2, { confirmation: assessment });
    expect(saved.status).toBe("saved");
    expect(notes(saved)).toEqual([]);
    expect(h.save).toHaveBeenCalledOnce();
  });

  it("answers at another basis do not carry, and a relayed stale confirmation still gives KST_CONFIRMATION_STALE", async () => {
    const h = carrying([A]);
    const moved = { kind: "project" as const, snapshot: { moved: true } as never };
    await h.answer(1, { allowed: [A] }, moved);
    expect((await h.write(1)).status).toBe("confirmation-required");
    expect(h.confirmationPlan).not.toHaveBeenCalled();
    await h.answer(2, { allowed: [B] });
    const stale = await h.write(2, {
      confirmation: { ...assessment, assessmentId: `aa2_b3:${"d".repeat(32)}` },
    });
    expect(stale).toMatchObject({
      status: "confirmation-required",
      diagnostics: [
        { code: "KST_CONFIRMATION_STALE", repair: { params: { reason: "draft-changed" } } },
      ],
    });
    // A matching relay with nothing declined saves under the agent's confirmation, as today.
    await h.answer(3, { allowed: [B] });
    expect((await h.write(3, { confirmation: assessment })).status).toBe("saved");
    expect(h.confirmationPlan).toHaveBeenLastCalledWith(
      expect.anything(),
      `source-target-agent-confirmation-v1:${routingInvocation(3)}`,
    );
  });

  it("a streamed source edit's save carries a covered consent, and notes a decline when it asks", async () => {
    const h = carrying([A]);
    const edit = (index: number) =>
      h.coordinator.mutate({
        invocationId: routingInvocation(index),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: {
          files: [{ kind: "write", path: "src/App.tsx", source: `export const v = ${index};\n` }],
        },
      });
    await h.answer(1, { allowed: [A] });
    const saved = await edit(1);
    expect(saved.status).toBe("saved");
    expect(h.confirmationPlan).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      `source-target-preview-confirmation-v1:${routingInvocation(1)}`,
      undefined,
      undefined,
      { carried: true },
    );
    expect(notes(saved)).toEqual([
      expect.objectContaining({
        repair: expect.objectContaining({ params: expect.objectContaining({ reason: "applied" }) }),
      }),
    ]);
    // Not covered: the adapter's save asks as today, and the decline is noted beside its ask.
    h.save.mockResolvedValueOnce({
      kind: "confirmation-required",
      confirmation: { ...assessment, operationId: "op" },
    });
    await h.answer(2, { declined: [A] });
    const asked = await edit(2);
    expect(asked.status).toBe("confirmation-required");
    expect(notes(asked)).toEqual([
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "declined" }),
        }),
      }),
    ]);
    expect(h.confirmationPlan).toHaveBeenCalledOnce();
  });
});

describe("a refused result that repeats the previous refused result on its draft", () => {
  const REFUSED = {
    code: "KST_SOURCE_REQUEST_INVALID",
    fault: "user" as const,
    message: "Refused at admission",
    repair: { id: "fix-source-request", params: {} },
  };
  const N1 = "Same diagnostics as your previous write to this target.";
  const F1 =
    "Nothing changed: this draft was already refused with these diagnostics. Change the code they name before you save it again.";
  const KEY = "conversation";
  let next = 2_000;
  const replace = (path: string, oldText: string, newText: string) => ({
    attachmentKey: KEY,
    adapter: SOURCE_EDIT_ADAPTER_V2,
    request: { files: [{ kind: "replace", path, replacements: [{ oldText, newText }] }] },
  });
  const edit = (h: ReturnType<typeof routingHarness>, path: string, from: string, to: string) =>
    h.coordinator.mutate({ invocationId: routingInvocation(++next), ...replace(path, from, to) });
  /** A Source Edit that matches nothing: a lowering refusal, whatever the draft holds. */
  const missing = (h: ReturnType<typeof routingHarness>) => edit(h, "src/App.tsx", "missing", "x");
  const settle = (
    h: ReturnType<typeof routingHarness>,
    operation: "accept-draft" | "discard-draft",
    extra: object = {},
  ) =>
    h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation,
      ...extra,
    });
  /** The stored draft's refusal record. */
  const record = async (h: ReturnType<typeof routingHarness>) =>
    (
      (await h.backing.read())?.drafts[hashCanonicalId("b3:", UTF8.encode(KEY))] as
        | { readonly refusal?: unknown }
        | undefined
    )?.refusal;

  it("names a repeat, and an admission of the same source as nothing changed, also with new metadata", async () => {
    const h = routingHarness({ admission: [REFUSED] });
    const first = await edit(h, "src/App.tsx", "value = 1", "value = 2");
    expect(first).toMatchObject({ status: "drafted", diagnostics: [REFUSED] });
    expect(first).not.toHaveProperty("repeat");
    // Progress in another file while the diagnostic persists: a repeat, never "nothing changed".
    const second = await edit(h, "src/Keep.ts", "keep = true", "keep = false");
    expect(second).toMatchObject({ status: "drafted", repeat: { note: N1 } });
    expect(second.repeat).not.toHaveProperty("draftUnchanged");
    const accepted = await settle(h, "accept-draft");
    expect(accepted).toMatchObject({
      status: "refused",
      diagnostics: [REFUSED],
      repeat: { draftUnchanged: true, note: F1 },
    });
    // New metadata makes a new draft generation; the source is the one already refused.
    const titled = await settle(h, "accept-draft", { metadata: { title: "Fix the query" } });
    expect(titled.draft.generation).toBeGreaterThan(accepted.draft.generation);
    expect(titled).toMatchObject({ status: "refused", repeat: { draftUnchanged: true, note: F1 } });
    // Admission ran on every call, and the served result fits its schema.
    expect(h.prepare).toHaveBeenCalledTimes(4);
    const served = await h.recover(next);
    expect(served.result).toMatchObject({ repeat: { draftUnchanged: true, note: F1 } });
    expect(h.validate("recover_write", served).valid).toBe(true);
    // A changed verdict claims nothing.
    h.prepare.mockResolvedValueOnce({
      kind: "refused",
      diagnostics: [{ ...REFUSED, message: "Refused otherwise" }] as never,
    });
    expect(await settle(h, "accept-draft")).not.toHaveProperty("repeat");
  });

  it("names a repeated lowering refusal, never as an unchanged draft; other diagnostics claim nothing", async () => {
    const h = routingHarness();
    expect(await missing(h)).not.toHaveProperty("repeat");
    const again = await missing(h);
    expect(again).toMatchObject({ status: "refused", repeat: { note: N1 } });
    expect(again.repeat).not.toHaveProperty("draftUnchanged");
    expect(await edit(h, "src/Keep.ts", "missing", "x")).not.toHaveProperty("repeat");
  });

  it("every result that is not a refusal, a reset and an invalidation drop the record", async () => {
    const h = routingHarness();
    await missing(h);
    expect(await edit(h, "src/App.tsx", "value = 1", "value = 1")).toMatchObject({
      status: "unchanged",
    });
    expect(await missing(h)).not.toHaveProperty("repeat");
    expect(await edit(h, "src/App.tsx", "value = 1", "value = 2")).toMatchObject({
      status: "saved",
    });
    expect(await missing(h)).not.toHaveProperty("repeat");
    // A clean draft adopting a head that moved without changing source.
    h.advanceHead();
    expect(await missing(h)).not.toHaveProperty("repeat");
    expect(await settle(h, "discard-draft")).toMatchObject({ status: "discarded" });
    expect(await missing(h)).not.toHaveProperty("repeat");
    h.save.mockResolvedValueOnce({
      kind: "confirmation-required",
      confirmation: {
        assessmentId: `aa2_b3:${"1".repeat(32)}`,
        reasons: ["removes-authored-objects"],
      },
    } as never);
    expect(await edit(h, "src/App.tsx", "value = 2", "value = 3")).toMatchObject({
      status: "confirmation-required",
    });
    expect(await missing(h)).not.toHaveProperty("repeat");
    // Another writer moves the head under the dirty draft: invalidated, its record goes.
    expect(await record(h)).toBeDefined();
    h.advanceHead();
    expect((await h.coordinator.observe(KEY)).draft).toMatchObject({ invalidated: true });
    expect(await record(h)).toBeUndefined();
    await settle(h, "discard-draft");
    // A save its commit point answers (`committed`, as recover_write answers a lost reply).
    await missing(h);
    h.faults.next = "after";
    expect(await edit(h, "src/App.tsx", "value = 2", "value = 4")).toMatchObject({
      status: "saved",
    });
    expect((await h.recover(next)).result).toMatchObject({ status: "saved" });
    expect(await missing(h)).not.toHaveProperty("repeat");
  });

  it("a save from a clean draft with a record writes the state, so the dropped record reaches disk", async () => {
    const h = routingHarness();
    const hold = vi.spyOn(h.backing, "hold");
    expect(await edit(h, "src/App.tsx", "value = 1", "value = 2")).toMatchObject({
      status: "saved",
    });
    // Without a record such a save is held, not written.
    expect(hold).toHaveBeenCalledTimes(1);
    await missing(h);
    expect(await record(h)).toBeDefined();
    const replace = vi.spyOn(h.backing, "replace");
    expect(await edit(h, "src/App.tsx", "value = 2", "value = 3")).toMatchObject({
      status: "saved",
    });
    expect(hold).toHaveBeenCalledTimes(1);
    const written = replace.mock.calls.at(-1)![0].drafts[hashCanonicalId("b3:", UTF8.encode(KEY))];
    expect(written).toBeDefined();
    expect(written).not.toHaveProperty("refusal");
  });

  it("a dryRun refusal neither sets nor drops the record", async () => {
    const h = routingHarness();
    await h.dirty();
    await missing(h);
    const before = await h.backing.read();
    // Two entries on a dirty draft refuse as a batch.
    const dry = {
      dryRun: true,
      operations: [
        {
          kind: "instance.create",
          template: { library: "Card" },
          fills: { title: { kind: "literal", value: "Hello" } },
          placement: { kind: "new-module", path: "src/Card.tsx" },
        },
        { kind: "member.tag", node: "decl:app#App", area: "billing" },
      ],
    };
    const refused = await h.write(dry);
    expect(refused.diagnostics.length).toBeGreaterThan(0);
    expect(refused).not.toHaveProperty("repeat");
    expect(await h.write(dry)).not.toHaveProperty("repeat");
    expect(await h.backing.read()).toEqual(before);
    expect(await missing(h)).toMatchObject({ repeat: { note: N1 } });
  });

  it("an exact retry and recover_write return the stored repeat and leave the record", async () => {
    const h = routingHarness();
    const request = replace("src/App.tsx", "missing", "x");
    const first = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      ...request,
    });
    const firstId = next;
    const second = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      ...request,
    });
    expect(second.repeat).toEqual({ note: N1 });
    const kept = await record(h);
    expect(
      await h.coordinator.mutate({ invocationId: routingInvocation(next), ...request }),
    ).toEqual(second);
    expect(
      await h.coordinator.mutate({ invocationId: routingInvocation(firstId), ...request }),
    ).toEqual(first);
    expect(await h.coordinator.recover(routingInvocation(next))).toEqual(second);
    expect(await record(h)).toEqual(kept);
  });
});

// A held start whose accepted source passes but asks for a confirmation has nothing to edit: the
// agent's accept_draft on a clean draft submits the head's source unchanged as the repair
// candidate. Only while that repair stands; otherwise a clean accept_draft saves nothing.
describe("accept_draft on a clean draft", () => {
  const assessment = {
    assessmentId: `aa2_b3:${"f".repeat(32)}` as const,
    reasons: ["external-auth-effect-widening"],
  };
  const accept = (h: ReturnType<typeof routingHarness>, index: number, extra: object = {}) =>
    h.coordinator.mutate({
      invocationId: routingInvocation(index),
      attachmentKey: "conversation",
      operation: "accept-draft",
      ...extra,
    });

  it("prepares and saves nothing without a held start's repair", async () => {
    const h = routingHarness({ assessment });
    expect(await accept(h, 1)).toMatchObject({ status: "unchanged" });
    expect(await accept(h, 2, { confirmation: assessment })).toMatchObject({
      status: "refused",
      diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
    });
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("submits the head's source unchanged as a held start's repair, and saves it confirmed", async () => {
    const h = routingHarness({ assessment, heldRepair: true });
    const head = h.files();
    // The repair candidate's save asks, as the project target's does with confirmations on.
    h.save.mockResolvedValueOnce({
      kind: "confirmation-required",
      confirmation: { operationId: "held-repair", ...assessment },
    });
    const asking = await accept(h, 1);
    expect(asking, JSON.stringify(asking)).toMatchObject({
      status: "confirmation-required",
      confirmation: assessment,
      draft: { dirty: false },
    });
    expect(h.prepare).toHaveBeenCalledTimes(1);
    expect(h.prepare.mock.calls[0]![0]).toMatchObject({ files: head, observed: { changes: [] } });
    const saved = await accept(h, 2, { confirmation: assessment });
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      draft: { dirty: false },
    });
    expect(h.confirmationPlan).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.files()).toEqual(head);
  });
});

describe("a source write that changes code a template instance generated names its pointer slots", () => {
  const KEY = "conversation";
  let next = 3_000;
  const digest = (prefix: string, text: string) => hashCanonicalId(prefix, UTF8.encode(text));
  const VERSION = digest("v:", "fixture");
  const SEAL = digest("b3:", "hand");
  const PATH = "src/routes/index.tsx";
  /**
   * A CollectionPage over customers whose `list` child `key` is a RecordList member with the
   * recorded `listFills`; `seal` stands in for a record a catalog operation rewrote.
   */
  const page = (
    id: string,
    key = "c:fafc4k",
    assembly?: { readonly id: string; readonly part: string },
    { listFills = {}, seal = SEAL }: { readonly listFills?: object; readonly seal?: string } = {},
  ) =>
    `${instanceMarker({
      id,
      item: "library:CollectionPage",
      version: VERSION,
      seal,
      fills: {
        collection: { kind: "literal", value: "customers" },
        list: {
          kind: "child-template",
          key,
          item: "library:RecordList",
          version: VERSION,
          fills: listFills as never,
        },
      },
      ...(assembly === undefined ? {} : { assembly }),
    })}
export default function CustomersCollectionPage() { return <main><CustomersCollectionPageList /></main>; }
/** @template-instance-member ${id} ${key} 0 */
function CustomersCollectionPageList() { return <table />; }
export const note = 1;
`;
  const files = (source: string, extra: readonly { path: string; source: string }[] = []) => [
    { path: PATH, source },
    { path: "src/Keep.ts", source: "export const keep = true;\n" },
    ...extra,
  ];
  // c-o.1's instance and child; todo.3's for the refused draft.
  const ID = "i:kcb6a4d1ce8";
  const TODO3 = { id: "i:k38ddbfd612", key: "c:igblj2" };
  const operation = (id: string, key: string) =>
    `{"kind":"instance.update","id":"${id}","changes":{"fills":{"list":{"kind":"child-template","key":"${key}","template":{"library":"RecordList"},"fills":{"<slot>":{"kind":"literal","value":<value>}}}}}}`;
  const OPERATION = operation(ID, "c:fafc4k");
  const later = (id: string, updates = "update or field add") =>
    `Hand edits make ${id} read diverged. A later ${updates} keeps them, or refuses and names the repairs.`;
  const SLOTS_BELOW =
    "For a later change a slot below makes, use it instead of editing; template_read gives slot types and docs.";
  // The RecordList member's value slots, and the CollectionPage root's.
  const LIST_VALUES = "columns, aggregateColumns, filterFields or filterPresets (RecordList)";
  const PAGE_VALUES = "width, headingSize, title, eyebrow, description or footer (CollectionPage)";
  const set = (slots: string, send = "application_write with this operation") =>
    `To set ${slots}, send ${send}, "<slot>" replaced by the slot's name and <value> by its value as JSON. A value replaces the slot's whole value, so a list names every entry to keep.`;
  /** The list's child-list slots: the append that adds a child to one, after the value update. */
  const append = (id: string) => [
    'To add a child to rowButtons, rowActions or toolbarActions (RecordList), send this operation instead, "<slot>" replaced by the slot\'s name, "<Template>" by the child template\'s name and <fills> by its fills, keyed by the slots template_read lists for it.',
    `{"kind":"instance.update","id":"${id}","changes":{"append":{"template":{"library":"RecordList"},"slot":"<slot>","children":[{"template":{"library":"<Template>"},"fills":<fills>}]}}}`,
  ];
  /** The whole message of a saved edit of `id`'s list member alone. */
  const listMessage = (id: string, path = PATH, key = "c:fafc4k") =>
    [
      `Saved. This write changed code that template instance ${id} generated: CustomersCollectionPageList in ${path}.`,
      later(id),
      SLOTS_BELOW,
      set(LIST_VALUES),
      operation(id, key),
      ...append(id),
    ].join("\n");
  /** KST_TEMPLATE_INSTANCE_MARKERS_REMOVED for the page `id` whose markers a write removed from `PATH`. */
  const markersRemoved = (id: string) => ({
    code: "KST_TEMPLATE_INSTANCE_MARKERS_REMOVED",
    fault: "user",
    message: `Saved. This write removed the markers of template instance ${id} (CustomersCollectionPage, a CollectionPage) from ${PATH}, so ${id} no longer exists: instance.update and template_instance_read of it now refuse. Any of its code that this write kept is ordinary code; change it with source edits.`,
    params: { id, path: PATH },
  });
  /** The page whose list child has a second declaration, at use index 1. */
  const TWICE = page(ID).replace(
    "export const note = 1;",
    `/** @template-instance-member ${ID} c:fafc4k 1 */\nfunction CustomersCollectionPageRows() { return <tbody />; }\nexport const note = 1;`,
  );
  const REFUSED = {
    code: "KST_PARSE_ERROR",
    fault: "user" as const,
    message: "KST_PARSE_ERROR: parse failed: '}' expected.",
    repair: { id: "fix-parse-error", params: {} },
  };
  const harness = (extra: Parameters<typeof routingHarness>[0] = {}) =>
    routingHarness({ files: files(page(ID)), catalogRecords: FIXTURE_CATALOG_RECORDS, ...extra });
  const edit = (
    h: ReturnType<typeof routingHarness>,
    path: string,
    oldText: string,
    newText: string,
    extra: object = {},
  ) =>
    h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "replace", path, replacements: [{ oldText, newText }] }] },
      ...extra,
    });
  const notices = (result: {
    readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
  }) =>
    result.diagnostics.filter(
      (row) =>
        row.code === "KST_TEMPLATE_INSTANCE_EDITED" ||
        row.code === "KST_ASSEMBLY_PART_REMOVED" ||
        row.code === "KST_TEMPLATE_INSTANCE_MARKERS_REMOVED",
    );

  it("a saved edit of a list member carries one short notice: its RecordList slots by name, the update that sets one with the child's key and the append; a second edit of the instance carries the same notice; a hand-written declaration's edit names none", async () => {
    const h = harness();
    const saved = await edit(h, PATH, "return <table />", 'return <table class="wide" />');
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const expected = {
      code: "KST_TEMPLATE_INSTANCE_EDITED",
      fault: "user",
      message: listMessage(ID),
      repair: { id: "use-template-slot", params: { id: ID, path: PATH } },
    };
    expect(notices(saved)).toEqual([expected]);
    // The printed operation is JSON once "<slot>" and <value> are filled.
    expect(
      JSON.parse(OPERATION.replace('"<slot>"', '"columns"').replace("<value>", "[]")),
    ).toMatchObject({ kind: "instance.update" });
    // The instance already holds a hand edit: the next edit of it says the same.
    const again = await edit(h, PATH, 'return <table class="wide" />', "return <table hidden />");
    expect(again.status, JSON.stringify(again)).toBe("saved");
    expect(notices(again)).toEqual([expected]);
    // An edit of the hand-written `note` in the same module, and one in another module, name nothing.
    expect(notices(await edit(h, PATH, "note = 1", "note = 2"))).toEqual([]);
    expect(notices(await edit(h, "src/Keep.ts", "keep = true", "keep = false"))).toEqual([]);
  });

  it("a refused edit whose draft changes a module with markers carries its refusal alone, and so do a retry and a refused accept; two equal refusals still repeat", async () => {
    const h = routingHarness({
      files: files(page(TODO3.id, TODO3.key)),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      admission: [REFUSED],
    });
    const first = await edit(h, PATH, "return <table />", 'return <table class="wide" />');
    expect(first).toMatchObject({ status: "drafted", diagnostics: [REFUSED] });
    expect(first.diagnostics).toHaveLength(1);
    // A retry over the same draft: the refusal again, and the repeat note.
    const second = await edit(h, PATH, "note = 1", "note = 2");
    expect(second).toMatchObject({ status: "drafted", diagnostics: [REFUSED] });
    expect(second.diagnostics).toHaveLength(1);
    expect(second.repeat).toEqual({
      note: "Same diagnostics as your previous write to this target.",
    });
    const accepted = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation: "accept-draft",
    });
    expect(accepted).toMatchObject({ status: "refused", repeat: { draftUnchanged: true } });
    expect(accepted.diagnostics).toEqual([REFUSED]);
    // A draft-only edit is no refusal.
    const drafted = await edit(harness(), PATH, "return <table />", 'return <table id="t" />', {
      draftOnly: true,
    });
    expect(drafted).toMatchObject({ status: "drafted", diagnostics: [] });
  });

  it("a refused instance edit saves with one notice on the retry that edits another file, and a draft-only instance edit on its accept: the notice reads the draft's changes, not the call's", async () => {
    const expected = [
      {
        code: "KST_TEMPLATE_INSTANCE_EDITED",
        fault: "user",
        message: listMessage(ID),
        repair: { id: "use-template-slot", params: { id: ID, path: PATH } },
      },
    ];
    const h = harness();
    h.prepare.mockImplementationOnce(async () => ({
      kind: "refused",
      diagnostics: [REFUSED] as never,
    }));
    const refused = await edit(h, PATH, "return <table />", 'return <table class="wide" />');
    expect(refused).toMatchObject({ status: "drafted", diagnostics: [REFUSED] });
    expect(notices(refused)).toEqual([]);
    // The retry names only the hand-written module; its save holds the instance edit too.
    const retried = await edit(h, "src/Keep.ts", "keep = true", "keep = false");
    expect(retried.status, JSON.stringify(retried)).toBe("saved");
    expect(notices(retried)).toEqual(expected);
    const draftOnly = harness();
    const drafted = await edit(draftOnly, PATH, "return <table />", 'return <table id="t" />', {
      draftOnly: true,
    });
    expect(drafted).toMatchObject({ status: "drafted", diagnostics: [] });
    const accepted = await draftOnly.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation: "accept-draft",
    });
    expect(accepted.status, JSON.stringify(accepted)).toBe("saved");
    expect(notices(accepted)).toEqual(expected);
  });

  it("a saved program edit carries the notice with the program's target in its first operation's sentence and no field add", async () => {
    const STORED = {
      collection: { kind: "literal", value: "customers" },
      columns: { kind: "literal", value: [{ key: "name", header: "Name" }] },
    };
    const h = routingHarness({
      target: { kind: "program", programId: "demo" },
      files: files(page(ID, "c:fafc4k", undefined, { listFills: STORED })),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const saved = await edit(h, PATH, "return <table />", 'return <table class="wide" />');
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notices(saved)).toEqual([
      {
        code: "KST_TEMPLATE_INSTANCE_EDITED",
        fault: "user",
        message: [
          `Saved. This write changed code that template instance ${ID} generated: CustomersCollectionPageList in ${PATH}.`,
          later(ID, "update"),
          SLOTS_BELOW,
          set(
            LIST_VALUES,
            'application_write with target {"kind":"program","programId":"demo"} and this operation',
          ),
          OPERATION,
          ...append(ID),
        ].join("\n"),
        repair: { id: "use-template-slot", params: { id: ID, path: PATH } },
      },
    ]);
  });

  it("two changed declarations of one child name its template and print its operations once", async () => {
    const h = harness({ files: files(TWICE) });
    const saved = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: PATH,
            replacements: [
              { oldText: "return <table />", newText: 'return <table id="t" />' },
              { oldText: "return <tbody />", newText: 'return <tbody id="b" />' },
            ],
          },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notices(saved).map((row) => row.message)).toEqual([
      listMessage(ID).replace(
        "CustomersCollectionPageList in",
        "CustomersCollectionPageList and CustomersCollectionPageRows in",
      ),
    ]);
  });

  it("a field add that wrote an instance whose list child has two declarations names RecordList once and prints its append once", async () => {
    const h = harness({ files: files(TWICE) });
    h.prepareBatch.mockImplementationOnce(async () => ({
      kind: "prepared",
      plan: { batch: true },
      entries: [
        {
          changed: true,
          places: [
            {
              instance: ID,
              address: "list/columns",
              template: "library:RecordList",
              outcome: "written",
            },
          ],
        },
      ],
    }));
    const added = await h.write({
      operations: [
        {
          kind: "collection.field.add",
          collection: "customers",
          fields: [{ name: "dueDate", type: "date" }],
        },
      ],
    });
    expect(added.status, JSON.stringify(added)).toBe("saved");
    const rows = (
      added.diagnostics as { code: string; message: string; repair: { params: any } }[]
    ).filter((row) => row.code === "KST_FIELD_ADD_WROTE_TEMPLATE_INSTANCE");
    expect(rows, JSON.stringify(added.diagnostics)).toHaveLength(1);
    const lines = rows[0]!.message.split("\n");
    // One owner per template node, named by the child's first declaration.
    expect(lines.filter((line) => line.includes(" is a RecordList. "))).toEqual([
      "CustomersCollectionPageList is a RecordList. These RecordList slots build changes with no code edit:",
    ]);
    expect(lines.filter((line) => line.includes('"append"'))).toHaveLength(1);
    // Two templates list value slots: one sentence and one update each, the page's first.
    expect(lines.slice(lines.findIndex((line) => line.startsWith("The new fields ")))).toEqual([
      `The new fields are in the slots of ${ID}, so a later instance.update keeps them.`,
      "1. If the user asked for more than the new fields, find the slot above that builds it. If no slot builds it, or nothing more was asked, skip the steps below.",
      `2. ${set(PAGE_VALUES)}`,
      `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"<slot>":{"kind":"literal","value":<value>}}}}`,
      set(LIST_VALUES, "this operation instead"),
      OPERATION,
      "To add a child to rowButtons, rowActions or toolbarActions, which hold child templates, send this operation instead: it adds the child after the slot's current children and keeps them. Replace \"<slot>\" with that slot's name, \"<Template>\" with the child template that does what the user asked, such as one a slot's line above names, and <fills> with that template's fills as template_read lists them.",
      append(ID)[1],
      "3. Make any part of the request that no slot builds with a code edit after step 2 saves.",
      '4. Check: the result\'s status is "saved". Then call app_observe on the page: the change shows and your other changes remain.',
    ]);
    // Both declarations of the child are still named as written.
    expect(rows[0]!.repair.params.declarations).toEqual([
      "CustomersCollectionPage",
      "CustomersCollectionPageList",
      "CustomersCollectionPageRows",
    ]);
  });

  it("a result that edits two instances carries one notice for each, with its own id and child key", async () => {
    const OTHER = "src/routes/other.tsx";
    const h = routingHarness({
      files: files(page(ID), [{ path: OTHER, source: page("i:kother", "c:other") }]),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const saved = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [PATH, OTHER].map((path) => ({
          kind: "replace",
          path,
          replacements: [{ oldText: "return <table />", newText: 'return <table id="t" />' }],
        })),
      },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notices(saved).map((row) => row.message)).toEqual([
      listMessage(ID),
      listMessage("i:kother", OTHER, "c:other"),
    ]);
  });

  it("a list whose recorded presentation is cards names every slot, columns and aggregateColumns included (they are card lines), on a member and on a root", async () => {
    const CARDS = { presentation: { kind: "literal", value: "cards" } };
    const PLAIN = "src/Plain.tsx";
    const h = routingHarness({
      files: files(page(ID, "c:fafc4k", undefined, { listFills: CARDS }), [
        {
          path: PLAIN,
          source: `${instanceMarker({
            id: "i:kplain",
            item: "library:RecordList",
            version: VERSION,
            seal: SEAL,
            fills: { collection: { kind: "literal", value: "customers" }, ...CARDS },
          } as never)}\nexport function PlainList() { return <ul />; }\n`,
        },
      ]),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    for (const [path, id, code] of [
      [PATH, ID, "return <table />"],
      [PLAIN, "i:kplain", "return <ul />"],
    ] as const) {
      const saved = await edit(h, path, code, code.replace(" />", ' id="x" />'));
      const [notice, ...rest] = notices(saved) as unknown as {
        message: string;
        repair: { params: Record<string, unknown> };
      }[];
      expect(rest, JSON.stringify(saved)).toEqual([]);
      const lines = notice!.message.split("\n");
      expect(lines[3]).toBe(set(LIST_VALUES));
      expect(lines.slice(5)).toEqual(append(id));
      expect(notice!.repair.params).toEqual({ id, path });
    }
  });

  it("an instance whose list stores columns of a collection names that collection's field add on its last line; one whose lists store none, or only filter fields, names no field add", async () => {
    const STORED = {
      collection: { kind: "literal", value: "customers" },
      columns: { kind: "literal", value: [{ key: "name", header: "Name" }] },
    };
    const FIELD_ADD = '{"kind":"collection.field.add","collection":"customers","fields":[<field>]}';
    const saved = await edit(
      routingHarness({
        files: files(page(ID, "c:fafc4k", undefined, { listFills: STORED })),
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
      PATH,
      "return <table />",
      'return <table class="wide" />',
    );
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    const [edited, ...rest] = notices(saved) as unknown as {
      message: string;
      repair: { params: Record<string, unknown> };
    }[];
    expect(rest).toEqual([]);
    expect(edited!.message).toBe(
      [
        listMessage(ID),
        `To add a field to customers, send application_write with ${FIELD_ADD}, <field> replaced by the field as JSON, such as {"name":"dueDate","type":"date"}. It also adds the field to this instance's columns and forms; its result names any list skipped.`,
      ].join("\n"),
    );
    expect(edited!.repair.params).toEqual({ id: ID, path: PATH, collection: "customers" });
    // The printed operation is JSON once <field> holds a field.
    expect(JSON.parse(FIELD_ADD.replace("<field>", '{"name":"due","type":"date"}'))).toEqual({
      kind: "collection.field.add",
      collection: "customers",
      fields: [{ name: "due", type: "date" }],
    });
    // A list that records no columns of its own, or only filter fields, is no place a field add writes.
    const FILTERS = {
      collection: { kind: "literal", value: "customers" },
      filterFields: { kind: "literal", value: [{ name: "name", label: "Name", kind: "text" }] },
    };
    for (const listFills of [{}, FILTERS]) {
      const plain = notices(
        await edit(
          routingHarness({
            files: files(page(ID, "c:fafc4k", undefined, { listFills })),
            catalogRecords: FIXTURE_CATALOG_RECORDS,
          }),
          PATH,
          "return <table />",
          'return <table class="wide" />',
        ),
      ) as unknown as { message: string; repair: { params: object } }[];
      expect(plain).toHaveLength(1);
      expect(plain[0]!.message).toBe(listMessage(ID));
      expect(plain[0]!.repair.params).toEqual({ id: ID, path: PATH });
    }
  });

  it("an edit of a root and its member together names both; a member whose root is in another module names it", async () => {
    const h = harness();
    const both = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "replace",
            path: PATH,
            replacements: [
              { oldText: "return <main>", newText: 'return <main id="m">' },
              { oldText: "return <table />", newText: 'return <table id="t" />' },
            ],
          },
        ],
      },
    });
    const [notice, ...rest] = notices(both) as unknown as {
      message: string;
      repair: { params: Record<string, unknown> };
    }[];
    expect(rest, JSON.stringify(both)).toEqual([]);
    // One operation per template: the root's sets its own fills, the list's those of its child.
    expect(notice!.message).toBe(
      [
        `Saved. This write changed code that template instance ${ID} generated: CustomersCollectionPage and CustomersCollectionPageList in ${PATH}.`,
        later(ID),
        SLOTS_BELOW,
        set(PAGE_VALUES),
        `{"kind":"instance.update","id":"${ID}","changes":{"fills":{"<slot>":{"kind":"literal","value":<value>}}}}`,
        set(LIST_VALUES, "this operation instead"),
        OPERATION,
        ...append(ID),
      ].join("\n"),
    );
    expect(notice!.repair.params).toEqual({ id: ID, path: PATH });
    const LIST = "src/CustomersList.tsx";
    const [root, member] = page(ID).split("/** @template-instance-member");
    const split = routingHarness({
      files: files(`import { CustomersCollectionPageList } from "../CustomersList";\n${root!}`, [
        {
          path: LIST,
          source: `/** @template-instance-member${member!.replace("function", "export function")}`,
        },
      ]),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const elsewhere = notices(
      await edit(split, LIST, "return <table />", 'return <table id="t" />'),
    ) as unknown as { message: string; repair: { params: Record<string, unknown> } }[];
    expect(elsewhere.map((row) => row.repair.params)).toEqual([{ id: ID, path: LIST }]);
    expect(elsewhere[0]!.message).toBe(listMessage(ID, LIST));
  });

  it("a member's child in a child list and under a nested child prints each row on the way", async () => {
    const NESTED = "i:knested";
    const child = (key: string, fills: object = {}) => ({
      kind: "child-template",
      key,
      item: "library:RecordList",
      version: VERSION,
      fills,
    });
    const source = `${instanceMarker({
      id: NESTED,
      item: "library:CollectionPage",
      version: VERSION,
      seal: SEAL,
      fills: {
        sections: { kind: "child-list", items: [child("c:a"), child("c:b")] },
        list: {
          kind: "child-template",
          key: "c:outer",
          item: "project:src/Outer.tsx#Outer",
          version: VERSION,
          fills: { inner: child("c:inner") },
        },
      },
    } as never)}
export default function Nested() { return <main><B /><Inner /></main>; }
/** @template-instance-member ${NESTED} c:b 0 */
function B() { return <table />; }
/** @template-instance-member ${NESTED} c:inner 0 */
function Inner() { return <ol />; }
`;
    const h = routingHarness({
      files: files(source),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const operationOf = async (code: string) => {
      const saved = await edit(h, PATH, code, code.replace(" />", ' id="x" />'));
      const [notice] = notices(saved);
      return JSON.parse(
        notice!.message
          .split("\n")
          .find((line) => line.startsWith('{"kind":"instance.update"'))!
          .replace("<value>", "[]"),
      ).changes.fills;
    };
    const slot = { "<slot>": { kind: "literal", value: [] } };
    const row = (key: string, fills: object = {}) => ({
      key,
      template: { library: "RecordList" },
      fills,
    });
    expect(await operationOf("return <table />")).toEqual({
      sections: { kind: "child-list", items: [row("c:a"), row("c:b", slot)] },
    });
    expect(await operationOf("return <ol />")).toEqual({
      list: {
        kind: "child-template",
        key: "c:outer",
        template: { project: { path: "src/Outer.tsx", export: "Outer" } },
        fills: { inner: { kind: "child-template", ...row("c:inner", slot) } },
      },
    });
  });

  it("a confirmed save carries the notice", async () => {
    const h = harness();
    // The first save asks a person, as a misfit row does.
    h.save.mockImplementationOnce(async () => ({
      kind: "confirmation-required",
      confirmation: {
        assessmentId: `aa2_b3:${"f".repeat(32)}`,
        reasons: ["destructive-change"],
      } as never,
    }));
    const invocationId = routingInvocation(next + 1);
    const held = await edit(h, PATH, "return <table />", 'return <table class="wide" />');
    expect(held.status, JSON.stringify(held)).toBe("confirmation-required");
    const confirmed = await h.coordinator.confirm(invocationId, {}, undefined);
    expect(confirmed?.status, JSON.stringify(confirmed)).toBe("saved");
    expect(notices(confirmed!).map((row) => row.code)).toEqual(["KST_TEMPLATE_INSTANCE_EDITED"]);
  });

  it("an accept that saves a rebind joined to the draft names nothing: the catalog rewrote the record", async () => {
    const wide = (source: string) =>
      source.replace("return <table />", 'return <table class="wide" />');
    const h = harness({
      plan: {
        kind: "planned",
        basis: "instance-basis",
        files: [
          {
            path: PATH,
            source: wide(page(ID, "c:fafc4k", undefined, { seal: digest("b3:", "re") })),
          },
        ],
      },
    });
    const drafted = await edit(h, PATH, "return <table />", 'return <table class="wide" />', {
      draftOnly: true,
    });
    expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
    const joined = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation: "catalog-instance-update",
      instanceId: ID,
      catalogChanges: { repair: { kind: "rebind", item: "library:CollectionPage" } },
      draftOnly: true,
    });
    expect(joined.status, JSON.stringify(joined)).toBe("drafted");
    const accepted = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation: "accept-draft",
    });
    expect(accepted.status, JSON.stringify(accepted)).toBe("saved");
    expect(notices(accepted)).toEqual([]);
  });

  it("a saved write that removes a standalone instance's markers says the instance no longer exists, in one text: with its code kept, with its code gone, with its module deleted, and on a program", async () => {
    const write = (h: ReturnType<typeof routingHarness>, file: object) =>
      h.coordinator.mutate({
        invocationId: routingInvocation(++next),
        attachmentKey: KEY,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [file] },
      });
    // The marker comments alone go: the code stays.
    const code = page(ID).replace(/^\/\*\* @template-instance[^\n]*\n/gmu, "");
    expect(code).toContain("function CustomersCollectionPageList() { return <table />; }");
    const kept = await write(harness(), { kind: "write", path: PATH, source: code });
    expect(kept.status, JSON.stringify(kept)).toBe("saved");
    expect(notices(kept)).toEqual([markersRemoved(ID)]);
    // The whole code goes; the module stays.
    const gone = await write(harness(), {
      kind: "write",
      path: PATH,
      source: "export default function Customers() { return <main />; }\n",
    });
    expect(gone.status, JSON.stringify(gone)).toBe("saved");
    expect(notices(gone)).toEqual([markersRemoved(ID)]);
    // The module goes: the same text.
    const deleted = await write(harness(), { kind: "delete", path: PATH });
    expect(deleted.status, JSON.stringify(deleted)).toBe("saved");
    expect(notices(deleted)).toEqual([markersRemoved(ID)]);
    // A write that drops nothing names nothing.
    expect(notices(await edit(harness(), PATH, "note = 1", "note = 2"))).toEqual([]);
    // A program's write carries the same notice.
    const program = await write(
      routingHarness({
        target: { kind: "program", programId: "demo" },
        files: files(page(ID)),
        catalogRecords: FIXTURE_CATALOG_RECORDS,
      }),
      { kind: "write", path: PATH, source: code },
    );
    expect(program.status, JSON.stringify(program)).toBe("saved");
    expect(notices(program)).toEqual([markersRemoved(ID)]);
  });

  it("a catalog instance.remove names nothing; drafted and saved by a later accept, the save says the instance no longer exists", async () => {
    const plan = {
      kind: "planned" as const,
      basis: "instance-basis",
      files: [{ path: PATH, source: "export const note = 1;\n" }],
    };
    const remove = (h: ReturnType<typeof routingHarness>, extra: object = {}) =>
      h.coordinator.mutate({
        invocationId: routingInvocation(++next),
        attachmentKey: KEY,
        operation: "catalog-instance-remove",
        instanceId: ID,
        ...extra,
      });
    const direct = await remove(harness({ plan }));
    expect(direct.status, JSON.stringify(direct)).toBe("saved");
    expect(notices(direct)).toEqual([]);
    // A draft holds its files, not the operations that wrote them: the accept reads a removed root.
    const h = harness({ plan });
    const drafted = await remove(h, { draftOnly: true });
    expect(drafted.status, JSON.stringify(drafted)).toBe("drafted");
    expect(notices(drafted)).toEqual([]);
    const accepted = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      operation: "accept-draft",
    });
    expect(accepted.status, JSON.stringify(accepted)).toBe("saved");
    expect(notices(accepted)).toEqual([markersRemoved(ID)]);
  });

  /** A saved overwrite of the page of assembly part `main`, which the record lists as `state`. */
  const overwritePart = async (state: "present" | "detached") => {
    const ASSEMBLY = assemblyMarker({
      id: "a:k3ff1029327",
      blueprint: { name: "Fixture", version: VERSION },
      params: {},
      parts: {
        main: {
          state,
          instance: "i:k83d5216903",
          placement: { kind: "route", path: "/" },
        },
      },
      borrowed: {},
      seal: digest("b3:", "assembly"),
    } as never);
    const h = routingHarness({
      files: files(page("i:k83d5216903", "c:fafc4k", { id: "a:k3ff1029327", part: "main" }), [
        { path: "src/customers.assembly.ts", source: `export const kept = 1;\n${ASSEMBLY}\n` },
      ]),
      catalogRecords: FIXTURE_CATALOG_RECORDS,
    });
    const saved = await h.coordinator.mutate({
      invocationId: routingInvocation(++next),
      attachmentKey: KEY,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: {
        files: [
          {
            kind: "write",
            path: PATH,
            source: "export default function Customers() { return <main />; }\n",
          },
        ],
      },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    return saved;
  };

  it("a removal of a part the record already lists detached names nothing", async () => {
    expect(notices(await overwritePart("detached"))).toEqual([]);
  });

  it("a saved overwrite that removes an assembly part's root names the detach that keeps the write", async () => {
    const [notice, ...rest] = notices(await overwritePart("present"));
    expect(rest).toEqual([]);
    expect(notice).toEqual({
      code: "KST_ASSEMBLY_PART_REMOVED",
      fault: "user",
      message: [
        `Saved. This write removed template instance i:k83d5216903 (CustomersCollectionPage, a CollectionPage over collection customers) from ${PATH}.`,
        "It was part main of assembly a:k3ff1029327. Until you release the part, an assembly.update of a:k3ff1029327 refuses.",
        "To keep this write in its place, release the part:",
        '{"kind":"assembly.detach","id":"a:k3ff1029327","part":"main"}',
        'Check: the result\'s status is "saved".',
      ].join("\n"),
      repair: {
        id: "detach-assembly",
        params: { id: "a:k3ff1029327", part: "main", instance: "i:k83d5216903", path: PATH },
      },
    });
  });
});
