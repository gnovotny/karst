/**
 * `application_write` with `dryRun` against the write of the same request, on a real project runtime
 * through its agent socket: real planning, a real candidate the checker holds until it is released,
 * and real admission policy. Each case dry-runs, proves nothing moved, then writes under the same
 * invocation id. The exits a mock can reach are `application-write-routing.test.ts`.
 *
 * A prefix of a call's entries prepared as a preview candidate (a step of the call's session with
 * an `applicationWrite`) runs the same lowering and preparation on the same runtime, through a
 * coordinator of its own over the runtime's authoring owner, so the plan a delivery resolves can be
 * read while it is held. A streamed call drives that coordinator through the preview coordinator
 * (`createSourceTargetPreviewsV1`) and the project's real preview delivery, with a recording gateway.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import {
  acceptedSourceAuthorImportableMembership,
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "@karst/authoring-surface/source-target-tools";
import { withDiagnosticGuideOutputSchemaV1 } from "@karst/authoring-surface/diagnostic-guide";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { isCanonicalProjectModulePath, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { canonicalJson, type JsonValue } from "../src/atomic-store.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { ServedReleaseV1 } from "../src/served-release.js";
import { createProjectSourcePreviewDeliveryV1 } from "../src/project-source-preview-delivery.js";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  createFsSourceTargetAuthoringBackingV1,
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetApplicationPreviewRequestV1,
  type SourceTargetAuthoringCoordinatorV1,
  type SourceTargetAuthoringRequestV1,
  type SourceTargetPreparedApplicationPreviewV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetPreviewsV1 } from "../src/source-target-previews.js";
import {
  decodeProjectControlReply,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
} from "../src/control-protocol.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { offerCallStep } from "./helpers/scripted-call-sessions.js";
import { historySourcedFixture, startHistorySourcedRuntime } from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

type Json = Record<string, any>;
const badge = (path: string) => ({
  kind: "instance.create",
  template: { library: "BadgeElement" },
  fills: { round: { kind: "literal", value: true } },
  placement: { kind: "new-module", path },
});
// The schema as the tool listing serves it, which admits the result's `diagnosticGuide`.
const conforms = new AjvJsonSchemaValidator().getValidator(
  withDiagnosticGuideOutputSchemaV1(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write) as never,
);

/** One project control request over its socket, and the decoded reply. */
async function projectControl(path: string, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

describe("application_write with dryRun on a real runtime", () => {
  let fixture: Awaited<ReturnType<typeof historySourcedFixture>>;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let calls = 0;
  const send = (name: string, args: object, invocation = 0x3000 + ++calls): Promise<Json> =>
    agent.call(name, args, invocation);
  /** What a dry run must leave as it found: the accepted head, the draft's source and its facts. */
  const state = async () => {
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    const { rows, draftHead } = await send("source_list", {});
    return { accepted: session.acceptedSnapshot(), rows, draftHead };
  };
  /**
   * A dry run of `args` and then the write of `args` under the same invocation id, with what the dry
   * run must not have touched checked between them.
   */
  const both = async (args: object) => {
    const invocation = 0x3000 + ++calls;
    const before = await state();
    const dry = await send("application_write", { dryRun: true, ...args }, invocation);
    expect(conforms(dry).valid, JSON.stringify(dry)).toBe(true);
    expect(dry).not.toHaveProperty("status");
    expect(await state()).toEqual(before);
    expect(await send("recover_write", {}, invocation)).toMatchObject({
      outcome: "unknown-invocation",
    });
    const written = await send("application_write", args, invocation);
    expect(conforms(written).valid, JSON.stringify(written)).toBe(true);
    return { dry, written, before };
  };

  beforeAll(async () => {
    fixture = await historySourcedFixture({
      opening: true,
      confirmations: { enabled: true, removals: true },
    });
    await installTestBuiltCatalog(fixture.root);
    fixture.installed = await installTestDependencies(fixture.root, TEST_KARST_SOLID_PEER_EDGES);
    started = await startHistorySourcedRuntime(fixture);
    agent = await openAgent(fixture.project);
  }, 300_000);
  afterAll(async () => {
    agent?.close();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  }, 120_000);

  let instance: string;

  test("a clean create reports what its write reports, and the write straight after saves", async () => {
    const { dry, written, before } = await both({ operations: [badge("src/first.tsx")] });
    expect(dry, JSON.stringify(dry)).toMatchObject({
      outcome: "previewed",
      confirmation: { required: false },
      diagnostics: [],
    });
    expect(written.status, JSON.stringify(written)).toBe("saved");
    expect(dry.entries).toEqual(written.entries);
    expect(dry.modules).toEqual(written.modules);
    expect(dry.skippedChecks).toEqual(written.skippedChecks);
    expect((await state()).accepted.head.seq).toBe(before.accepted.head.seq + 1);
    instance = written.entries[0].instance.id;
  }, 120_000);

  /**
   * A request the policy asks about: the dry run says so and the write asks; relayed, the dry run
   * reads as the save, consumes nothing, and the write saves.
   */
  const confirmedAfterAsking = async (operations: readonly object[]) => {
    const asked = await both({ operations });
    expect(asked.dry, JSON.stringify(asked.dry)).toMatchObject({
      outcome: "previewed",
      confirmation: { required: true },
    });
    expect(asked.written.status, JSON.stringify(asked.written)).toBe("confirmation-required");
    expect(asked.dry.confirmation.reasons).toEqual(asked.written.confirmation.reasons);
    expect(asked.dry.confirmation).not.toHaveProperty("assessmentId");
    const { assessmentId, reasons } = asked.written.confirmation;
    const confirmed = await both({ operations, confirmation: { assessmentId, reasons } });
    expect(confirmed.dry, JSON.stringify(confirmed.dry)).toMatchObject({
      outcome: "previewed",
      confirmation: { required: false },
      diagnostics: [],
    });
    expect(confirmed.written.status, JSON.stringify(confirmed.written)).toBe("saved");
    expect((await state()).accepted.head.seq).toBe(confirmed.before.accepted.head.seq + 1);
    for (const dry of [asked.dry, confirmed.dry]) {
      expect(dry.entries).toEqual(confirmed.written.entries);
      expect(dry.modules).toEqual(confirmed.written.modules);
    }
  };

  // The regenerated component keeps its `<Badge>` element: its head is the same package import, so the
  // site pairs and nothing is removed. The policy has nothing to ask; the dry run reads as the save.
  test("an update that keeps its instance and its sites does not ask, and its write saves", async () => {
    const { dry, written, before } = await both({
      operations: [
        {
          kind: "instance.update",
          id: instance,
          changes: { fills: { round: { kind: "literal", value: false } } },
        },
      ],
    });
    expect(dry, JSON.stringify(dry)).toMatchObject({
      outcome: "previewed",
      confirmation: { required: false },
      diagnostics: [],
    });
    expect(written.status, JSON.stringify(written)).toBe("saved");
    expect(dry.entries).toEqual(written.entries);
    expect(dry.modules).toEqual(written.modules);
    expect((await state()).accepted.head.seq).toBe(before.accepted.head.seq + 1);
    const { rows } = await send("source_read", { selections: [{ path: "src/first.tsx" }] });
    expect(rows[0].text).toContain("round={false}");
    expect(rows[0].text).toContain(instance);
  }, 120_000);

  test("what only the saved revision says is left out: an entry's area and rule", async () => {
    const { dry, written } = await both({
      operations: [{ ...badge("src/tagged.tsx"), area: "billing" }],
    });
    expect(written.status, JSON.stringify(written)).toBe("saved");
    const { area, rule, ...planned } = written.entries[0];
    expect({ area, rule }).toEqual({ area: "billing", rule: expect.any(String) });
    expect(dry.entries).toEqual([planned]);
  }, 120_000);

  test("a confirmation with nothing to approve refuses as its write refuses", async () => {
    const { dry, written } = await both({
      operations: [badge("src/unasked.tsx")],
      confirmation: { assessmentId: `aa2_b3:${"1".repeat(32)}`, reasons: ["other"] },
    });
    expect(dry, JSON.stringify(dry)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_CONFIRMATION_STALE" }],
    });
    expect(written.status, JSON.stringify(written)).toBe("refused");
    expect(dry.diagnostics).toEqual(written.diagnostics);
  }, 120_000);

  test("a refusal is the write's refusal", async () => {
    const { dry, written } = await both({
      operations: [badge("src/second.tsx"), { kind: "instance.remove", id: "i:absent" }],
    });
    expect(dry, JSON.stringify(dry)).toMatchObject({ outcome: "refused" });
    expect(dry.diagnostics.length).toBeGreaterThan(0);
    expect(written.status).toBe("refused");
    expect(dry.diagnostics).toEqual(written.diagnostics);
    expect(dry.entries).toEqual(written.entries);
  }, 120_000);

  test("a remove of that instance also asks, and reports what its save removes", async () => {
    await confirmedAfterAsking([{ kind: "instance.remove", id: instance }]);
  }, 120_000);

  describe("a prefix prepared as a preview candidate", () => {
    const KEY = "prefix-preview";
    let next = 0;
    /** What the first case saved: the basis it saved from, and the instance and component it created. */
    let first: { basis: SourceTargetBasisV1; instance: string; component: string } | undefined;
    const invocationId = () =>
      `ati1_b3:${(0x5000 + ++next).toString(16).padStart(32, "0")}` as SourceTargetAuthoringRequestV1["invocationId"];
    /**
     * A prefix prepared on one step of a fresh call's session that keeps nothing live; no save of
     * the call arrives, so nothing cancels it.
     */
    const prefixStep = <T>(
      on: Pick<SourceTargetAuthoringCoordinatorV1, "session">,
      request: SourceTargetApplicationPreviewRequestV1,
      consume: (preview: SourceTargetPreparedApplicationPreviewV1) => Promise<T>,
    ) =>
      offerCallStep(on, invocationId(), request, consume as (preview: unknown) => Promise<T>, {
        keyed: false,
      });
    /**
     * A coordinator of its own over the runtime's authoring owner, for one case: a memory backing
     * whose state the case reads, and an adapter whose prepared plans the case reads back; `wrap`
     * changes what the coordinator sees of that adapter. The runtime's own agent writes wait until
     * the case returns.
     */
    const owned = <T>(
      run: (side: {
        readonly adapter: ReturnType<typeof createProjectSourceTargetAdapterV1>;
        readonly coordinator: ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
        readonly backing: ReturnType<typeof createMemorySourceTargetAuthoringBackingV1>;
        readonly host: Parameters<typeof createProjectSourcePreviewDeliveryV1>[0]["host"];
        /** The plans the adapter prepared that still hold their live preparation. */
        readonly held: () => readonly JsonValue[];
        readonly observed: { readonly modules: number };
      }) => Promise<T>,
      wrap?: (
        adapter: ReturnType<typeof createProjectSourceTargetAdapterV1>,
      ) => ReturnType<typeof createProjectSourceTargetAdapterV1>,
    ): Promise<T> => {
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("No project session");
      return session.useAuthoring(async (final) => {
        const filler = createProjectTemplateFillerV1({
          templates: {
            library: libraryTemplateRecords(),
            serving: createProjectCatalogServing().servingProjection,
            catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
          },
          history: session.acceptedHistory,
          currentSnapshot: () => session.acceptedSnapshot(),
          acceptedNormProject: (snapshot) =>
            readProjectAcceptedNormV1(
              { host: final.host, derivationContext: final.derivationContext },
              snapshot,
            ),
          normalize: (files) =>
            normalizeProjectSourcesForDerive(
              files.filter((file) => isCanonicalProjectModulePath(file.path)),
              {
                catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
                authorImportableMembership: acceptedSourceAuthorImportableMembership(),
                nodeBuiltinImports: "admitted",
              },
            ),
        });
        try {
          const real = createProjectSourceTargetAdapterV1({
            entryModule: "src/app.tsx",
            host: final.host,
            history: session.acceptedHistory,
            derivationContext: final.derivationContext,
            deliver: async () => {},
            templates: filler,
          });
          const prepared: JsonValue[] = [];
          const adapter: typeof real = {
            ...real,
            async prepareBatch(batch, snapshot, chain, tip, keepRefused) {
              const value = await real.prepareBatch!(batch, snapshot, chain, tip, keepRefused);
              if (value.kind === "prepared") prepared.push(value.plan);
              return value;
            },
          };
          const held = () => prepared.filter((plan) => real.preparedCandidate(plan) !== undefined);
          const observed = { modules: 0 };
          const backing = createMemorySourceTargetAuthoringBackingV1();
          const coordinator = createSourceTargetAuthoringCoordinatorV1({
            target: { kind: "project" },
            adapter: wrap === undefined ? adapter : wrap(adapter),
            backing,
            observeModules: () => void observed.modules++,
          });
          return await run({ adapter, coordinator, backing, host: final.host, held, observed });
        } finally {
          await filler.close();
        }
      });
    };
    /** What a prefix must leave as it found: this owner's drafts and invocations, and the accepted head. */
    const untouched = async (backing: { read(): Promise<unknown> }) => {
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("No project session");
      return { state: await backing.read(), accepted: session.acceptedSnapshot() };
    };

    test("is held for delivery, writes nothing, and the whole call then saves as its dry run planned", async () => {
      await owned(async ({ adapter, coordinator, backing, host, held, observed }) => {
        const { basis } = await coordinator.observe(KEY);
        // The second entry names the first by ref and folds into its create.
        const operations = [
          badge("src/prefix-a.tsx"),
          {
            kind: "instance.update",
            id: { ref: 0 },
            changes: { fills: { round: { kind: "literal", value: false } } },
          },
          badge("src/prefix-b.tsx"),
        ] as never[];
        // What the whole call plans with no prefix prepared before it.
        const planned = await coordinator.dryRunApplicationWrite({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          applicationWrite: { operations },
        });
        expect(planned, JSON.stringify(planned)).toMatchObject({ outcome: "previewed" });
        const before = await untouched(backing);
        const modulesBefore = observed.modules;
        const publish = vi.fn();
        const delivery = createProjectSourcePreviewDeliveryV1({
          adapter,
          host,
          served: {
            publishApplicationPreview: publish,
            revertApplicationPreview: vi.fn(),
            previewServable: () => undefined,
          } as unknown as ServedReleaseV1,
        });
        const plans: JsonValue[] = [];
        for (const count of [1, 2]) {
          const prepared = await prefixStep(
            coordinator,
            {
              attachmentKey: KEY,
              basis,
              applicationWrite: { operations: operations.slice(0, count) },
            },
            async (preview) => {
              expect(preview.kind, JSON.stringify(preview)).toBe("prepared");
              if (preview.kind !== "prepared") throw new Error("not prepared");
              expect(preview.basis).toEqual(basis);
              // A create asks for no approval.
              expect(preview.confirmation).toBeNull();
              expect(await preview.isCurrent()).toBe(true);
              expect(held()).toEqual([preview.plan]);
              // What delivery reads from the plan: the adapter's live candidate, assessed as a
              // project source change at the preview's basis, and the host's material for it.
              const candidate = adapter.preparedCandidate(preview.plan);
              expect(candidate).toBeDefined();
              expect(candidate!.request.kind).toBe("project-source");
              if (candidate!.request.kind !== "project-source") throw new Error("kind");
              expect(candidate!.request.change.basis).toEqual(
                basis.kind === "project" ? basis.snapshot : undefined,
              );
              expect(host.preparedPreviewMaterial?.(candidate!)?.acceptedFacts).toBeDefined();
              // This adapter reads no database: a target without one changes no shape.
              const shape = await preview.shape();
              if (shape.kind === "held") throw new Error(JSON.stringify(shape));
              expect(shape).toEqual({ kind: "unchanged" });
              await delivery.deliver({
                epoch: `prefix-${count}`,
                callId: `ati1_b3:${"9".repeat(32)}`,
                target: { kind: "project" },
                basis: preview.basis,
                preparedPlan: preview.plan,
                shape,
              });
              return preview.plan;
            },
          );
          plans.push(prepared);
          expect(adapter.preparedCandidate(prepared)).toBeUndefined();
        }
        // Each prefix is a fresh preparation, released when its delivery returned.
        expect(new Set(plans.map((plan) => canonicalJson(plan))).size).toBe(2);
        expect(held()).toEqual([]);
        expect(observed.modules).toBe(modulesBefore);
        expect(await untouched(backing)).toEqual(before);
        // Delivery published each prefix as a client preview.
        expect(publish).toHaveBeenCalledTimes(2);

        // A save queued while a prefix is held waits for its release, then prepares and saves.
        let saving: Promise<Awaited<ReturnType<typeof coordinator.mutate>>> | undefined;
        let settled = false;
        await prefixStep(
          coordinator,
          { attachmentKey: KEY, basis, applicationWrite: { operations: operations.slice(0, 2) } },
          async (preview) => {
            expect(preview.kind).toBe("prepared");
            saving = coordinator.mutate({
              invocationId: invocationId(),
              attachmentKey: KEY,
              basis,
              operation: "application-write",
              applicationWrite: { operations },
            });
            void saving.then(() => (settled = true));
            await new Promise<void>((resolve) => setTimeout(resolve, 50));
            expect(settled).toBe(false);
          },
        );
        const written = await saving!;
        expect(written, JSON.stringify(written)).toMatchObject({
          status: "saved",
          diagnostics: [],
        });
        expect(held()).toEqual([]);
        expect(written.application).toEqual(planned.application);
        expect(written.modules).toEqual(planned.modules);
        expect(written.skippedChecks).toEqual(planned.skippedChecks);
        // The save, not a prefix, notes the modules its batch wrote.
        expect(observed.modules).toBe(modulesBefore + 1);
        expect((await untouched(backing)).accepted.head.seq).toBe(before.accepted.head.seq + 1);
        // The saved modules are those the dry run planned: the folded update made the first badge square.
        const saved = new Map(
          (await adapter.snapshot()).files.map((file) => [file.path, file.source]),
        );
        expect(saved.get("src/prefix-a.tsx")).toContain("round={false}");
        expect(saved.get("src/prefix-b.tsx")).toContain("<Badge round />");
        first = {
          basis,
          instance: (written.application!.entries[0] as { instance: { id: string } }).instance.id,
          component: /export function (\w+)/u.exec(saved.get("src/prefix-b.tsx")!)![1]!,
        };
      });
    }, 180_000);

    test("a refused prefix reports the refusal and holds nothing; the prefix that completes it prepares", async () => {
      await owned(async ({ coordinator, backing, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const before = await untouched(backing);
        const prefix = (operations: readonly object[]) =>
          prefixStep(
            coordinator,
            { attachmentKey: KEY, basis, applicationWrite: { operations: operations as never } },
            async (preview) => {
              expect(held()).toHaveLength(preview.kind === "prepared" ? 1 : 0);
              return preview.kind === "prepared" ? { kind: "prepared" as const } : preview.result;
            },
          );
        const unknown = await prefix([
          {
            kind: "collection.field.add",
            collection: "absent",
            fields: [{ name: "x", type: "text" }],
          },
        ]);
        expect(unknown, JSON.stringify(unknown)).toMatchObject({
          status: "refused",
          application: { entries: [{ index: 0, outcome: "refused" }] },
        });
        expect(
          (unknown as unknown as { diagnostics: unknown[] }).diagnostics.length,
        ).toBeGreaterThan(0);
        // The list's required presentation arrives in a later entry, which folds into the create.
        const books = {
          kind: "collection.create",
          name: "book",
          fields: [{ name: "title", type: "text", required: true }],
          path: "src/books.ts",
        };
        const list = {
          kind: "instance.create",
          template: { library: "RecordList" },
          fills: { collection: { ref: 0 }, titleField: { kind: "field-path", path: ["title"] } },
          placement: { kind: "new-module", path: "src/books-list.tsx" },
        };
        const incomplete = await prefix([books, list]);
        expect(incomplete, JSON.stringify(incomplete)).toMatchObject({
          status: "refused",
          diagnostics: [{ code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" }],
        });
        expect(
          await prefix([
            books,
            list,
            {
              kind: "instance.update",
              id: { ref: 1 },
              changes: { fills: { presentation: { kind: "literal", value: "table" } } },
            },
          ]),
        ).toEqual({ kind: "prepared" });
        // A callback that throws still releases the preparation it held.
        await expect(
          prefixStep(
            coordinator,
            { attachmentKey: KEY, basis, applicationWrite: { operations: [books] as never } },
            async (preview) => {
              expect(preview.kind).toBe("prepared");
              throw new Error("delivery failed");
            },
          ),
        ).rejects.toThrow("delivery failed");
        expect(held()).toEqual([]);
        // A request the write would route refuses before planning.
        expect(await prefix([{ kind: "instance.detach", id: "i:absent" }])).toMatchObject({
          status: "refused",
          diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
        });
        expect(held()).toEqual([]);
        expect(await untouched(backing)).toEqual(before);
      });
    }, 180_000);

    test("refuses before planning as the write would: a draft-only turn, a program target and a stale basis; a save of unknown outcome holds nothing back", async () => {
      await owned(
        async ({ adapter, coordinator, backing, held }) => {
          const { basis } = await coordinator.observe(KEY);
          const operations = [badge("src/refused-a.tsx"), badge("src/refused-b.tsx")] as never[];
          const prefix = (
            on: typeof coordinator,
            request: Partial<SourceTargetApplicationPreviewRequestV1>,
          ) =>
            prefixStep(
              on,
              { attachmentKey: KEY, basis, applicationWrite: { operations }, ...request },
              async (preview) =>
                preview.kind === "prepared" ? { kind: "prepared" as const } : preview.result,
            );
          const before = await untouched(backing);
          // A draft-only turn: the refusal the write gives, and nothing joins the draft.
          const draftOnly = await prefix(coordinator, { draftOnly: true });
          expect(await untouched(backing)).toEqual(before);
          const write = await coordinator.mutate({
            invocationId: invocationId(),
            attachmentKey: KEY,
            basis,
            operation: "application-write",
            applicationWrite: { operations },
            draftOnly: true,
          });
          expect(write).toMatchObject({
            status: "refused",
            diagnostics: [{ code: "KST_DRAFT_TURN_WRITE_REFUSED" }],
          });
          expect(draftOnly).toEqual(write);
          // A program target: the refusal comes before any planning.
          const program = createSourceTargetAuthoringCoordinatorV1({
            target: { kind: "program", programId: "demo" as never },
            adapter,
            backing: createMemorySourceTargetAuthoringBackingV1(),
          });
          expect(await prefix(program, { basis: undefined })).toMatchObject({
            status: "refused",
            diagnostics: [
              { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "target" } } },
            ],
          });
          // A basis another save moved past.
          expect(await prefix(coordinator, { basis: first!.basis })).toMatchObject({
            status: "refused",
            diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
          });
          // A save whose outcome is unknown leaves nothing pending: its retry asks history again,
          // and a prefix on the unmoved basis prepares.
          expect(
            await coordinator.mutate({
              invocationId: invocationId(),
              attachmentKey: KEY,
              basis,
              operation: "application-write",
              applicationWrite: { operations },
            }),
          ).toMatchObject({ status: "uncertain" });
          expect(await prefix(coordinator, {})).toEqual({ kind: "prepared" });
          expect(held()).toEqual([]);
        },
        // The save is lost before it reaches history; its preparation is released.
        (adapter) => ({
          ...adapter,
          async save(plan) {
            await adapter.releasePrepared(plan);
            throw new Error("lost before history");
          },
        }),
      );
    }, 180_000);

    test("reports the approval a removal's save would ask for, and prepares a refactor of a saved declaration", async () => {
      await owned(async ({ coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const prepared = (operations: readonly object[]) =>
          prefixStep(
            coordinator,
            { attachmentKey: KEY, basis, applicationWrite: { operations: operations as never } },
            async (preview) =>
              preview.kind === "prepared"
                ? { kind: "prepared" as const, confirmation: preview.confirmation }
                : preview.result,
          );
        const removal = await prepared([{ kind: "instance.remove", id: first!.instance }]);
        expect(removal, JSON.stringify(removal)).toMatchObject({
          kind: "prepared",
          confirmation: {
            assessmentId: expect.stringMatching(/^aa2_b3:/u),
            reasons: expect.arrayContaining(["removes-authored-objects"]),
            // The host's subjects, from the live project-operations candidate's policy facts.
            subjects: expect.arrayContaining([
              expect.objectContaining({ reason: "removes-authored-objects" }),
            ]),
          },
        });
        // A refactor of a plain declaration, saved first, prepares as its own one-entry prefix.
        const helper = await coordinator.mutate({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              {
                kind: "write",
                path: "src/prefix-helper.ts",
                source: "export function helperValue() {\n  return 1;\n}\n",
              },
            ],
          },
        });
        expect(helper, JSON.stringify(helper)).toMatchObject({ status: "saved" });
        const refactor = await prefixStep(
          coordinator,
          {
            attachmentKey: KEY,
            basis: helper.savedBasis!,
            applicationWrite: {
              operations: [
                { kind: "rename", target: "decl:prefix-helper#helperValue", name: "helperName" },
              ] as never,
            },
          },
          async (preview) =>
            preview.kind === "prepared"
              ? { kind: "prepared" as const, confirmation: preview.confirmation }
              : preview.result,
        );
        expect(refactor, JSON.stringify(refactor)).toMatchObject({ kind: "prepared" });
        expect(held()).toEqual([]);
      });
    }, 180_000);

    // Crash points of a save (`docs/specs/authoring-surface.md#mutation-and-recovery`) on the project target:
    // the history commit records the invocation key, and a retried id asks history.
    test("a retried write commits once: history's key answers it after a restart, a lost reply and a held lookup", async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-commit-point-"));
      try {
        await owned(async ({ adapter }) => {
          const project = { kind: "project" } as const;
          type Port = Parameters<typeof createSourceTargetAuthoringCoordinatorV1>[0]["adapter"];
          // While `killed`, state writes are lost, as when the service stops after the commit.
          const kill = { on: false };
          const start = (port: Port = adapter) => {
            const fs = createFsSourceTargetAuthoringBackingV1(root, project, {}, adapter);
            return createSourceTargetAuthoringCoordinatorV1({
              target: project,
              adapter: port,
              backing: {
                read: () => fs.read(),
                replace: async (value) => {
                  if (!kill.on) await fs.replace(value);
                },
                hold: (value) => fs.hold(value),
              },
            });
          };
          const accepted = () => {
            const session = started.runtime.session;
            if (session.kind !== "ready") throw new Error("No project session");
            return canonicalJson(session.acceptedSnapshot() as never);
          };
          const write = (basis: SourceTargetBasisV1, path: string) => ({
            invocationId: invocationId(),
            attachmentKey: KEY,
            basis,
            operation: "application-write" as const,
            applicationWrite: { operations: [badge(path)] as never[] },
          });
          let live = start();
          // K1: the save fails before its commit. Nothing of it is durable; its retry runs anew.
          const k1 = write((await live.observe(KEY)).basis, "src/k1.tsx");
          const before = accepted();
          const failing = start({
            ...adapter,
            async save(plan) {
              await adapter.releasePrepared(plan);
              throw new Error("killed before commit");
            },
          });
          expect(await failing.mutate(k1)).toMatchObject({
            status: "uncertain",
            diagnostics: [
              { code: "KST_PROGRAM_SAVE_UNSETTLED", repair: { params: { outcome: "unknown" } } },
            ],
          });
          expect(accepted()).toBe(before);
          live = start();
          const saved = await live.mutate(k1);
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
          expect(saved.application).toBeDefined();
          // In process, a retry answers the full result.
          expect(await live.mutate(k1)).toEqual(saved);
          // K2/K3 with a clean draft: no state was written; after a restart history answers the
          // retry with the reduced result, and the draft follows the save.
          const head = accepted();
          live = start();
          const retried = await live.mutate(k1);
          expect(retried).toMatchObject({
            status: "saved",
            savedBasis: saved.savedBasis,
            draft: { dirty: false },
          });
          expect(retried.application).toBeUndefined();
          expect(accepted()).toBe(head);
          expect((await live.observe(KEY)).draftBasis).toEqual(saved.savedBasis);
          // K2 with a dirty draft: a draft-only edit, then accept_draft, stopped before its state
          // write. The draft's bytes are in the revision, so it follows it clean.
          const drafted = await live.mutate({
            invocationId: invocationId(),
            attachmentKey: KEY,
            basis: saved.savedBasis!,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [{ kind: "write", path: "src/k2-dirty.ts", source: "export const k2 = 1;\n" }],
            },
            draftOnly: true,
          });
          expect(drafted, JSON.stringify(drafted)).toMatchObject({
            status: "drafted",
            draft: { dirty: true },
          });
          const accept = {
            invocationId: invocationId(),
            attachmentKey: KEY,
            operation: "accept-draft" as const,
          };
          kill.on = true;
          const landed = await live.mutate(accept);
          kill.on = false;
          expect(landed, JSON.stringify(landed)).toMatchObject({ status: "saved" });
          const dirtyHead = accepted();
          live = start();
          expect(await live.mutate(accept)).toMatchObject({
            status: "saved",
            savedBasis: landed.savedBasis,
          });
          expect(accepted()).toBe(dirtyHead);
          const followed = await live.observe(KEY);
          expect(followed.draft).toMatchObject({ dirty: false, invalidated: false });
          expect(followed.draftBasis).toEqual(landed.savedBasis);
          let from = followed.draftBasis;
          // K4: the save throws after its commit. The lookup answers saved at once; with history
          // held it answers uncertain, and the retry, history answering, saves nothing again.
          for (const held of [false, true]) {
            const k4 = write(from, `src/k4-${held}.tsx`);
            let committed = false;
            const lost = start({
              ...adapter,
              async save(plan, options) {
                await adapter.save(plan, options);
                committed = true;
                throw new Error("reply lost");
              },
              // History held from the commit on.
              lookupInvocation: async (id) =>
                held && committed
                  ? { kind: "uncertain" as const, diagnostics: [] }
                  : adapter.lookupInvocation(id),
            });
            const answered = await lost.mutate(k4);
            expect(answered).toMatchObject(
              held
                ? { status: "uncertain", diagnostics: [{ code: "KST_PROGRAM_SAVE_UNSETTLED" }] }
                : { status: "saved" },
            );
            const after = accepted();
            live = start();
            const again = await live.mutate(k4);
            expect(again).toMatchObject({ status: "saved" });
            if (!held) expect(again.savedBasis).toEqual(answered.savedBasis);
            expect(accepted()).toBe(after);
            from = again.savedBasis!;
          }
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }, 180_000);

    // Only a draft move is arranged: every owner of the project target shares one FIFO, and a save
    // from outside it while a prefix holds its candidate fails the checker's release (KST_TYPE_CHECKER_FAILED).
    test("a held prefix stops being current when its draft moves", async () => {
      await owned(async ({ adapter, coordinator, backing, held }) => {
        const { basis } = await coordinator.observe(KEY);
        // An owner of the same draft state outside this coordinator's FIFO.
        const sharing = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing,
        });
        const drafted = await prefixStep(
          coordinator,
          {
            attachmentKey: KEY,
            basis,
            applicationWrite: { operations: [badge("src/current.tsx")] as never[] },
          },
          async (preview) => {
            if (preview.kind !== "prepared") throw new Error(JSON.stringify(preview));
            const before = await preview.isCurrent();
            await sharing.mutate({
              invocationId: invocationId(),
              attachmentKey: KEY,
              operation: "discard-draft",
            });
            return { before, after: await preview.isCurrent() };
          },
        );
        expect(drafted).toEqual({ before: true, after: false });
        expect(held()).toEqual([]);
      });
    }, 180_000);

    test("a fault after the adapter prepared releases its plan, and the next save succeeds", async () => {
      let fault = true;
      await owned(
        async ({ coordinator, held }) => {
          const { basis } = await coordinator.observe(KEY);
          const operations = [badge("src/fault.tsx")] as never[];
          await expect(
            prefixStep(
              coordinator,
              { attachmentKey: KEY, basis, applicationWrite: { operations } },
              async () => "never",
            ),
          ).rejects.toThrow("A prepared batch reports every submitted entry");
          expect(held()).toEqual([]);
          fault = false;
          expect(
            await coordinator.mutate({
              invocationId: invocationId(),
              attachmentKey: KEY,
              basis,
              operation: "application-write",
              applicationWrite: { operations },
            }),
          ).toMatchObject({ status: "saved" });
        },
        // The planner's report drops every entry once the plan is prepared.
        (adapter) => ({
          ...adapter,
          async prepareBatch(batch, snapshot) {
            const value = await adapter.prepareBatch!(batch, snapshot);
            return fault && value.kind === "prepared" ? { ...value, entries: [] } : value;
          },
        }),
      );
    }, 180_000);

    /**
     * An adapter view that counts the batches the coordinator prepares and records each plan it
     * prepared and each plan it saved.
     */
    const counting = () => {
      const seen = { batches: 0, prepared: [] as JsonValue[], saved: [] as JsonValue[] };
      const wrap = (
        adapter: ReturnType<typeof createProjectSourceTargetAdapterV1>,
      ): ReturnType<typeof createProjectSourceTargetAdapterV1> => ({
        ...adapter,
        async prepareBatch(batch, snapshot) {
          seen.batches += 1;
          const value = await adapter.prepareBatch!(batch, snapshot);
          if (value.kind === "prepared") seen.prepared.push(value.plan);
          return value;
        },
        async save(plan, options) {
          seen.saved.push(plan);
          return adapter.save(plan, options);
        },
      });
      return { seen, wrap };
    };
    /** The revision metadata history committed for the accepted head. */
    const headAnnotation = () => {
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("No project session");
      return session.acceptedHistory.readInitialRevisionAnnotation(
        session.acceptedSnapshot().accepted,
      );
    };
    type Coordinator = ReturnType<typeof createSourceTargetAuthoringCoordinatorV1>;
    /** A prefix of call `id`, a step of its session kept live for its save; the preview it consumed. */
    const retain = (
      coordinator: Coordinator,
      id: SourceTargetAuthoringRequestV1["invocationId"],
      basis: SourceTargetBasisV1,
      operations: readonly object[],
    ) =>
      offerCallStep(
        coordinator,
        id,
        { attachmentKey: KEY, basis, applicationWrite: { operations: operations as never[] } },
        async (preview) => {
          if (preview.kind !== "prepared" || !("basis" in preview))
            throw new Error(JSON.stringify(preview));
          return preview as SourceTargetPreparedApplicationPreviewV1 & { kind: "prepared" };
        },
      );
    /** The write of call `id`. */
    const write = (
      coordinator: Coordinator,
      id: SourceTargetAuthoringRequestV1["invocationId"],
      basis: SourceTargetBasisV1,
      operations: readonly object[],
      extra: Partial<SourceTargetAuthoringRequestV1> = {},
    ) =>
      coordinator.mutate({
        invocationId: id,
        attachmentKey: KEY,
        basis,
        operation: "application-write",
        applicationWrite: { operations: operations as never[] },
        ...extra,
      });

    test("a save adopts its call's prefix of the same entries: one prepareBatch for both, and it saves what a fresh save saves", async () => {
      const c = counting();
      await owned(async ({ coordinator, held, observed }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/adopt-a.tsx"), badge("src/adopt-b.tsx")];
        // What a fresh save of the same batch plans (a dry run reports what its write saves).
        const planned = await coordinator.dryRunApplicationWrite({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          applicationWrite: { operations: operations as never[] },
        });
        expect(planned, JSON.stringify(planned)).toMatchObject({ outcome: "previewed" });
        const batches = c.seen.batches;
        const modules = observed.modules;
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        // Kept after its callback returned, for the call's save.
        expect(held()).toEqual([prefix.plan]);
        const written = await write(coordinator, id, basis, operations);
        expect(written, JSON.stringify(written)).toMatchObject({
          status: "saved",
          diagnostics: [],
        });
        expect(c.seen.batches - batches).toBe(1);
        expect(c.seen.saved).toEqual([prefix.plan]);
        expect(held()).toEqual([]);
        expect(written.application).toEqual(planned.application);
        expect(written.modules).toEqual(planned.modules);
        expect(written.skippedChecks).toEqual(planned.skippedChecks);
        // The save, not the prefix, notes the modules its batch wrote.
        expect(observed.modules).toBe(modules + 1);
      }, c.wrap);
    }, 180_000);

    test("an adopted plan equals a fresh preparation's but for its preparationId", async () => {
      const c = counting();
      await owned(async ({ coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/adopt-equal.tsx")];
        const metadata = { title: "Adopted badge" };
        const from = c.seen.prepared.length;
        // A fresh preparation of the same input at the same basis, released by its dry run.
        await coordinator.dryRunApplicationWrite({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          applicationWrite: { operations: operations as never[] },
          metadata,
        });
        const fresh = c.seen.prepared[from] as Json;
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        const written = await write(coordinator, id, basis, operations, { metadata });
        expect(written, JSON.stringify(written)).toMatchObject({ status: "saved" });
        expect(c.seen.prepared).toHaveLength(from + 2);
        const adopted = c.seen.saved.at(-1) as Json;
        expect(adopted).toEqual(prefix.plan);
        // No plan carries revision metadata: the save commits its own.
        const { preparationId, ...content } = adopted;
        const { preparationId: freshId, ...freshContent } = fresh;
        expect(content).toEqual(freshContent);
        expect(Object.keys(adopted)).not.toContain("metadata");
        expect(preparationId).not.toEqual(freshId);
        expect(await headAnnotation()).toMatchObject({ ...metadata, titleSource: "supplied" });
        expect(held()).toEqual([]);
      }, c.wrap);
    }, 180_000);

    test("a save prepares afresh on another invocation or other entries", async () => {
      const c = counting();
      await owned(async ({ coordinator, held }) => {
        // [case, the save's extra entries, the save is the prefix's call]
        const cases: readonly [string, number, boolean][] = [
          ["another invocation", 0, false],
          ["other entries", 1, true],
        ];
        for (const [index, [difference, extra, same]] of cases.entries()) {
          const { basis } = await coordinator.observe(KEY);
          const prefix = [badge(`src/fresh-${index}.tsx`)];
          const save = extra === 0 ? prefix : [...prefix, badge(`src/adopt-more-${index}.tsx`)];
          const id = invocationId();
          await retain(coordinator, id, basis, prefix);
          const batches = c.seen.batches;
          const written = await write(coordinator, same ? id : invocationId(), basis, save);
          expect(written, `${difference}: ${JSON.stringify(written)}`).toMatchObject({
            status: "saved",
            diagnostics: [],
          });
          expect(written.application!.entries).toHaveLength(save.length);
          expect(c.seen.batches - batches).toBe(1);
          expect(held()).toEqual([]);
        }
      }, c.wrap);
    }, 180_000);

    test("a save adopts its call's prefix and commits its own metadata, which no plan carries, also when its preparation was lost and replays from the plan", async () => {
      const c = counting();
      let lose = false;
      await owned(
        async ({ adapter, coordinator, held }) => {
          for (const [index, lost] of [false, true].entries()) {
            const { basis } = await coordinator.observe(KEY);
            const operations = [badge(`src/metadata-${index}.tsx`)];
            const metadata = { title: `Titled ${index}`, description: "Sent after its entries" };
            const id = invocationId();
            // The prefix closed before the call's metadata.
            const prefix = await retain(coordinator, id, basis, operations);
            const batches = c.seen.batches;
            lose = lost;
            const written = await write(coordinator, id, basis, operations, { metadata });
            expect(written, JSON.stringify(written)).toMatchObject({
              status: "saved",
              diagnostics: [],
            });
            expect(c.seen.batches - batches).toBe(0);
            // The saved plan is the prefix's; the metadata, its milestone captured, is the save's.
            expect(c.seen.saved.at(-1)).toEqual(prefix.plan);
            const recorded = { ...metadata, milestoneId: null };
            expect(await headAnnotation()).toMatchObject({ ...recorded, titleSource: "supplied" });
            // History recorded the save's invocation key with the revision.
            expect(await adapter.lookupInvocation(id)).toMatchObject({
              kind: "saved",
              key: { invocationId: id, attachment: expect.stringMatching(/^b3:/u) },
            });
            expect(held()).toEqual([]);
          }
        },
        (adapter) => {
          const counted = c.wrap(adapter);
          return {
            ...counted,
            // A lost preparation: the save prepares the plan again from its retained batch.
            async save(plan, options) {
              if (lose) await adapter.releasePrepared(plan);
              return counted.save(plan, options);
            },
          };
        },
      );
    }, 180_000);

    test("a live prefix is reused by its session's step of the same input and released by another preparing turn, its session's close, a dry run and a fault; a read keeps it", async () => {
      const c = counting();
      await owned(async ({ coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/kept.tsx")];
        const first = invocationId();
        const kept = await retain(coordinator, first, basis, operations);
        // Reads prepare nothing and keep it.
        await coordinator.observe(KEY);
        await coordinator.peekAccepted();
        expect(await coordinator.hasDirtyDraft()).toBe(false);
        expect(held()).toEqual([kept.plan]);
        // A step of the same input (an answer, a re-ask) hands it on: no preparation.
        const batches = c.seen.batches;
        expect((await retain(coordinator, first, basis, operations)).plan).toEqual(kept.plan);
        expect(c.seen.batches).toBe(batches);
        // Another call's prefix releases it before it prepares, and keeps its own.
        const second = invocationId();
        const next = await retain(coordinator, second, basis, operations);
        expect(c.seen.batches).toBe(batches + 1);
        expect(held()).toEqual([next.plan]);
        // Another call's close keeps it; its own session's close releases it.
        const closing = coordinator.session(KEY, first);
        await closing.close();
        await closing.idle();
        expect(held()).toEqual([next.plan]);
        const own = coordinator.session(KEY, second);
        await own.close();
        await own.idle();
        expect(held()).toEqual([]);
        // A dry run releases it.
        await retain(coordinator, first, basis, operations);
        await coordinator.dryRunApplicationWrite({
          invocationId: first,
          attachmentKey: KEY,
          basis,
          applicationWrite: { operations: operations as never[] },
        });
        expect(held()).toEqual([]);
        // A fault: the next prefix's callback throws; neither preparation is kept.
        await retain(coordinator, invocationId(), basis, operations);
        await expect(
          offerCallStep(
            coordinator,
            invocationId(),
            { attachmentKey: KEY, basis, applicationWrite: { operations: operations as never[] } },
            async () => {
              throw new Error("delivery failed");
            },
          ),
        ).rejects.toThrow("delivery failed");
        expect(held()).toEqual([]);
        // A recover, which may save a retained plan, releases it too.
        await retain(coordinator, invocationId(), basis, operations);
        expect(await coordinator.recover(invocationId())).toBeNull();
        expect(held()).toEqual([]);
      }, c.wrap);
    }, 180_000);

    test("a save that asks for confirmation from an adopted plan names that plan's assessment, and confirm commits it", async () => {
      const c = counting();
      await owned(async ({ coordinator, held }) => {
        const created = await write(
          coordinator,
          invocationId(),
          (await coordinator.observe(KEY)).basis,
          [badge("src/adopt-removed.tsx")],
        );
        expect(created, JSON.stringify(created)).toMatchObject({ status: "saved" });
        const removed = (created.application!.entries[0] as { instance: { id: string } }).instance
          .id;
        const basis = created.savedBasis!;
        const operations = [{ kind: "instance.remove", id: removed }];
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        expect(prefix.confirmation).toMatchObject({
          reasons: expect.arrayContaining(["removes-authored-objects"]),
        });
        const batches = c.seen.batches;
        const asked = await write(coordinator, id, basis, operations);
        expect(c.seen.batches).toBe(batches);
        expect(asked, JSON.stringify(asked)).toMatchObject({
          status: "confirmation-required",
          confirmation: {
            assessmentId: prefix.confirmation!.assessmentId,
            reasons: prefix.confirmation!.reasons,
          },
        });
        expect(held()).toEqual([]);
        // The relayed confirmation of that assessment saves: a fresh preparation assesses it alike.
        const { assessmentId, reasons } = asked.confirmation!;
        const confirmed = await write(coordinator, invocationId(), basis, operations, {
          confirmation: { assessmentId, reasons } as never,
        });
        expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ status: "saved" });
        expect(held()).toEqual([]);
      }, c.wrap);
    }, 180_000);

    test("a save adopts first: an outside preparation after it meets no kept plan and preempts nothing", async () => {
      const c = counting();
      await owned(async ({ adapter, coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/adopted-first.tsx")];
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        const other = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const written = await write(coordinator, id, basis, operations);
        expect(written, JSON.stringify(written)).toMatchObject({ status: "saved" });
        expect(c.seen.saved).toEqual([prefix.plan]);
        // The save took the plan, so a preemption after it finds nothing kept.
        expect(adapter.takeKept!(prefix.plan)).toBe(false);
        const edited = await other.mutate({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis: written.savedBasis!,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [{ kind: "write", path: "src/after-adopt.ts", source: "export const a = 1;\n" }],
          },
        });
        expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
        expect(held()).toEqual([]);
      }, c.wrap);
    }, 180_000);

    test("a save adopts its prefix when the default milestone moved after it, and commits the milestone captured in its turn", async () => {
      const c = counting();
      const session = started.runtime.session;
      if (session.kind !== "ready") throw new Error("No project session");
      const history = session.acceptedHistory;
      await owned(async ({ coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/milestone-moved.tsx")];
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        // Setting the default moves no basis.
        const created = await history.mutateHistory("kept-prefix-milestone", {
          kind: "create-milestone",
          title: "Moved default",
        });
        const milestone = (created.value as { id: string }).id;
        await history.mutateHistory("kept-prefix-default", {
          kind: "set-default-milestone",
          milestoneId: milestone,
        });
        try {
          expect((await coordinator.observe(KEY)).basis).toEqual(basis);
          const batches = c.seen.batches;
          const written = await write(coordinator, id, basis, operations);
          expect(written, JSON.stringify(written)).toMatchObject({ status: "saved" });
          expect(c.seen.batches - batches).toBe(0);
          expect(c.seen.saved).toEqual([prefix.plan]);
          expect(await headAnnotation()).toMatchObject({ milestoneId: milestone });
          expect(held()).toEqual([]);
        } finally {
          await history.mutateHistory("kept-prefix-default-cleared", {
            kind: "set-default-milestone",
            milestoneId: null,
          });
        }
      }, c.wrap);
    }, 180_000);

    test("a kept prefix never blocks another owner's preparation: it is released first, and its save prepares afresh", async () => {
      const c = counting();
      await owned(async ({ adapter, coordinator, held }) => {
        const { basis } = await coordinator.observe(KEY);
        const operations = [badge("src/preempted.tsx")];
        const id = invocationId();
        const prefix = await retain(coordinator, id, basis, operations);
        expect(held()).toEqual([prefix.plan]);
        // An owner of the project outside this coordinator's FIFO saves a source edit.
        const other = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        const edited = await other.mutate({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [{ kind: "write", path: "src/preempting.ts", source: "export const p = 1;\n" }],
          },
        });
        expect(edited, JSON.stringify(edited)).toMatchObject({ status: "saved" });
        expect(held()).toEqual([]);
        // The preemption came first, so the save can no longer take the plan.
        expect(adapter.takeKept!(prefix.plan)).toBe(false);
        // The call's save finds nothing kept and prepares at the new head.
        const batches = c.seen.batches;
        const written = await write(coordinator, id, edited.savedBasis!, operations);
        expect(written, JSON.stringify(written)).toMatchObject({ status: "saved" });
        expect(c.seen.batches - batches).toBe(1);
        expect(held()).toEqual([]);
      }, c.wrap);
    }, 180_000);

    describe("streamed through the preview coordinator", () => {
      /** The preview coordinator over `side`'s coordinator and the project's real delivery. */
      const streaming = (
        side: Parameters<Parameters<typeof owned>[0]>[0],
        draftOnly = false,
        ports: Pick<
          Parameters<typeof createSourceTargetPreviewsV1>[0],
          "ask" | "resolved" | "partialComponentPreviews"
        > = {},
      ) => {
        const publish = vi.fn();
        const revertPreview = vi.fn();
        const delivery = createProjectSourcePreviewDeliveryV1({
          adapter: side.adapter,
          host: side.host,
          served: {
            publishApplicationPreview: publish,
            revertApplicationPreview: revertPreview,
            previewServable: () => undefined,
          } as unknown as ServedReleaseV1,
        });
        const diagnostic = vi.fn();
        const previews = createSourceTargetPreviewsV1({
          catalogRecords: () => NO_CATALOG_RECORDS_V1,
          owner: () => ({ adapter: side.adapter, coordinator: side.coordinator }),
          deliver: (preview) => delivery.deliver(preview),
          revert: (_target, epoch, untilRelease) => delivery.revert(epoch, untilRelease),
          draftOnly: () => draftOnly,
          diagnostic,
          ...ports,
        });
        const call = (): ToolInvocationContextV1 => ({
          revision: 1,
          transport: "mcp",
          invocationId: invocationId(),
          attachment: { revision: 1, client: "pi", key: KEY },
        });
        /** The call's argument text, cut so that each piece but the last closes one more entry. */
        const pieces = (operations: readonly object[]) =>
          operations
            .map((entry, index) => (index === 0 ? '{"operations":[' : ",") + JSON.stringify(entry))
            .concat(["]}"]);
        /** Starts `context`'s call and sends `deltas`, waiting for the coordinator after each. */
        const send = async (context: ToolInvocationContextV1, deltas: readonly string[]) => {
          await previews.event(context, { phase: "start", toolName: "application_write" });
          for (const delta of deltas) {
            await previews.event(context, { phase: "delta", delta });
            await previews.idle();
          }
        };
        const paths = (index: number): string[] =>
          publish.mock.calls[index]![2].next.roster.units.map((row: { path: string }) => row.path);
        return { previews, publish, revertPreview, diagnostic, call, pieces, send, paths };
      };
      /** What delivery and the gate counted while `run` ran (the work sink), by `prefix`. */
      const counted = async (run: () => Promise<void>, prefix = "project-service.preview.") => {
        const counts: Record<string, number> = {};
        const holder = globalThis as { __karstWorkSinkV1?: unknown };
        holder.__karstWorkSinkV1 = {
          count(name: string, amount: number) {
            if (name.startsWith(prefix)) counts[name] = (counts[name] ?? 0) + amount;
          },
          span: () => undefined,
          mark: () => undefined,
        };
        try {
          await run();
        } finally {
          delete holder.__karstWorkSinkV1;
        }
        return counts;
      };
      type Side = Parameters<Parameters<typeof owned>[0]>[0];
      /** `adapter` with its `prepareBatch` calls counted in `batches.count`. */
      const countingBatches = (batches: { count: number }) => (adapter: Side["adapter"]) => ({
        ...adapter,
        prepareBatch: ((...args: Parameters<NonNullable<Side["adapter"]["prepareBatch"]>>) => {
          batches.count++;
          return adapter.prepareBatch!(...args);
        }) as Side["adapter"]["prepareBatch"],
      });

      test("paints each closed entry before the call ends, reverts a cancelled call, and ends at the save", async () => {
        await owned(async (side) => {
          const { coordinator, backing, held } = side;
          const s = streaming(side);
          const { basis } = await coordinator.observe(KEY);
          const before = await untouched(backing);
          const operations = [
            badge("src/stream-a.tsx"),
            badge("src/stream-b.tsx"),
            badge("src/stream-c.tsx"),
          ];
          const [one, two, three, end] = s.pieces(operations);
          // Cut off after two entries: what painted reverts at once, and nothing was saved.
          const cut = s.call();
          await s.send(cut, [one!, two!]);
          expect(s.publish).toHaveBeenCalledTimes(2);
          await s.previews.event(cut, { phase: "cancel" });
          const cutEpoch = s.publish.mock.calls[0]![1].epoch;
          expect(s.revertPreview.mock.calls).toEqual([[cutEpoch, { untilRelease: false }]]);
          expect(await untouched(backing)).toEqual(before);
          // The cancel queued the release of the call's kept prefix as its own turn.
          await s.previews.idle();
          expect(held()).toEqual([]);
          s.publish.mockClear();
          s.revertPreview.mockClear();

          const whole = s.call();
          await s.send(whole, [one!]);
          // A preview after the first entry closes, while the call still streams.
          expect(s.publish).toHaveBeenCalledTimes(1);
          expect(s.paths(0)).toContain("src/stream-a.tsx");
          expect(s.paths(0)).not.toContain("src/stream-b.tsx");
          await s.send(whole, [two!, three!]);
          expect(s.publish).toHaveBeenCalledTimes(3);
          expect(s.paths(2)).toEqual(
            expect.arrayContaining(["src/stream-b.tsx", "src/stream-c.tsx"]),
          );
          await s.previews.event(whole, { phase: "delta", delta: end! });
          await s.previews.event(whole, { phase: "arguments-end" });
          await s.previews.idle();
          expect(s.publish).toHaveBeenCalledTimes(3);
          // Streaming saved nothing and joined nothing to the draft; only the last prefix is held,
          // kept for the call's save.
          expect(await untouched(backing)).toEqual(before);
          expect(held()).toHaveLength(1);
          expect(s.revertPreview).not.toHaveBeenCalled();
          // The call's own save; its release then replaces the preview on the page.
          const saved = await coordinator.mutate({
            invocationId: whole.invocationId as never,
            attachmentKey: KEY,
            basis,
            operation: "application-write",
            applicationWrite: { operations: operations as never[] },
          });
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          await s.previews.saved({ kind: "project" });
          await s.previews.event(whole, { phase: "settled" });
          const epoch = s.publish.mock.calls[0]![1].epoch;
          expect(s.revertPreview.mock.calls).toEqual([[epoch, { untilRelease: true }]]);
          expect((await untouched(backing)).accepted.head.seq).toBe(before.accepted.head.seq + 1);
          expect(s.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test("publishes a prefix that adds only a collection under the saved server, after the entry before it", async () => {
        await owned(async (side) => {
          const s = streaming(side);
          const before = await untouched(side.backing);
          const call = s.call();
          const counts = await counted(() =>
            s.send(
              call,
              s
                .pieces([
                  badge("src/held-a.tsx"),
                  {
                    kind: "collection.create",
                    name: "note",
                    fields: [{ name: "body", type: "text" }],
                    path: "src/notes.ts",
                  },
                ])
                .slice(0, 2),
            ),
          );
          // Both prefixes publish: neither side runs server code, so the collection alone leaves
          // the saved server serving the page.
          expect(s.publish).toHaveBeenCalledTimes(2);
          expect(s.revertPreview).not.toHaveBeenCalled();
          expect(counts).toEqual({});
          await s.previews.event(call, { phase: "cancel" });
          expect(s.revertPreview).toHaveBeenCalledTimes(1);
          expect(await untouched(side.backing)).toEqual(before);
          expect(s.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test("holds from a removal that asks for confirmation, and prepares no prefix after it", async () => {
        const batches = { count: 0 };
        await owned(async (side) => {
          const s = streaming(side);
          const call = s.call();
          await s.send(
            call,
            s.pieces([
              badge("src/asks-a.tsx"),
              { kind: "instance.remove", id: first!.instance },
              badge("src/asks-b.tsx"),
            ]),
          );
          // The removal held with no question to show: the third prefix never prepared.
          expect(s.publish).toHaveBeenCalledTimes(1);
          expect(batches.count).toBe(2);
          expect(s.revertPreview).not.toHaveBeenCalled();
          await s.previews.event(call, { phase: "settled" });
          expect(s.revertPreview).toHaveBeenCalledTimes(1);
          expect(s.diagnostic).not.toHaveBeenCalled();
        }, countingBatches(batches));
      }, 180_000);

      test("prepares once and paints nothing for a call refused as a whole: a draft-only turn, a detach", async () => {
        await owned(async (side) => {
          for (const [draftOnly, operations] of [
            [true, [badge("src/whole-a.tsx"), badge("src/whole-b.tsx")]],
            [false, [{ kind: "instance.detach", id: first!.instance }, badge("src/whole-c.tsx")]],
          ] as const) {
            const s = streaming(side, draftOnly);
            const call = s.call();
            const counts = await counted(() => s.send(call, s.pieces(operations)));
            // The call's preview ends: its revert finds nothing published.
            expect(counts).toEqual({ "project-service.preview.reverted": 1 });
            expect(s.publish).not.toHaveBeenCalled();
            expect(s.diagnostic).not.toHaveBeenCalled();
          }
        });
      }, 180_000);

      test("the call's save adopts its last prefix: entries prepare once each, the save prepares nothing", async () => {
        const batches = { count: 0 };
        await owned(async (side) => {
          const { coordinator, held } = side;
          const s = streaming(side);
          const { basis } = await coordinator.observe(KEY);
          const operations = [
            badge("src/streamed-adopt-a.tsx"),
            badge("src/streamed-adopt-b.tsx"),
            badge("src/streamed-adopt-c.tsx"),
          ];
          const call = s.call();
          let saved: unknown;
          await s.send(call, s.pieces(operations));
          await s.previews.event(call, { phase: "arguments-end" });
          await s.previews.idle();
          expect(batches.count).toBe(3);
          // The last prefix stays live for the call's save; each earlier one was released.
          expect(held()).toHaveLength(1);
          saved = await coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            operation: "application-write",
            applicationWrite: { operations: operations as never[] },
          });
          await s.previews.saved({ kind: "project" });
          await s.previews.event(call, { phase: "settled" });
          await s.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          expect(batches.count).toBe(3);
          expect(held()).toEqual([]);
          expect(s.diagnostic).not.toHaveBeenCalled();
        }, countingBatches(batches));
      }, 180_000);

      test("a call whose metadata closes after its last entry prepares that prefix once; the save adopts it and records its own metadata", async () => {
        const batches = { count: 0 };
        await owned(async (side) => {
          const { coordinator, held } = side;
          const s = streaming(side);
          const { basis } = await coordinator.observe(KEY);
          const operations = [badge("src/titled-a.tsx"), badge("src/titled-b.tsx")];
          const metadata = { title: "Streamed badges" };
          const call = s.call();
          let saved: unknown;
          const [one, two] = s.pieces(operations);
          await s.send(call, [one!, two!, `],"metadata":${JSON.stringify(metadata)}}`]);
          // Metadata is no preparation input: its closing yields no prefix, and the kept plan
          // of the last entry's carries none.
          expect(batches.count).toBe(2);
          expect(held()).toHaveLength(1);
          expect(Object.keys(held()[0] as object)).not.toContain("metadata");
          saved = await coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            operation: "application-write",
            applicationWrite: { operations: operations as never[] },
            metadata,
          });
          await s.previews.saved({ kind: "project" });
          await s.previews.event(call, { phase: "settled" });
          await s.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          expect(batches.count).toBe(2);
          expect(held()).toEqual([]);
          expect(await headAnnotation()).toMatchObject({ ...metadata, titleSource: "supplied" });
          expect(s.diagnostic).not.toHaveBeenCalled();
        }, countingBatches(batches));
      }, 180_000);

      test("a cancelled call releases its kept prefix", async () => {
        await owned(async (side) => {
          const s = streaming(side);
          const before = await untouched(side.backing);
          for (const phase of ["cancel", "settled"] as const) {
            const call = s.call();
            const [one, two] = s.pieces([badge("src/kept-a.tsx"), badge("src/kept-b.tsx")]);
            await s.send(call, [one!, two!]);
            expect(side.held()).toHaveLength(1);
            await s.previews.event(call, { phase });
            await s.previews.idle();
            expect(side.held(), phase).toEqual([]);
          }
          expect(s.revertPreview).toHaveBeenCalledTimes(2);
          expect(await untouched(side.backing)).toEqual(before);
          expect(s.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test("an answer to the held last prefix repaints it with no preparation and carries to the adopting save", async () => {
        const batches = { count: 0 };
        await owned(async (side) => {
          // The save reads the call's answers from its session.
          const coordinator = createSourceTargetAuthoringCoordinatorV1({
            target: { kind: "project" },
            adapter: countingBatches(batches)(side.adapter),
            backing: side.backing,
          });
          const created = await coordinator.mutate({
            invocationId: invocationId(),
            attachmentKey: KEY,
            basis: (await coordinator.observe(KEY)).basis,
            operation: "application-write",
            applicationWrite: { operations: [badge("src/answered-kept.tsx")] as never[] },
          });
          expect(created, JSON.stringify(created)).toMatchObject({ status: "saved" });
          const removed = (created.application!.entries[0] as { instance: { id: string } }).instance
            .id;
          const { basis } = await coordinator.observe(KEY);
          const ask = vi.fn(async () => true);
          const s = streaming({ ...side, coordinator }, false, { ask, resolved: () => undefined });
          const operations = [
            badge("src/answered-a.tsx"),
            { kind: "instance.remove", id: removed },
          ];
          const call = s.call();
          batches.count = 0;
          let saved: Awaited<ReturnType<typeof coordinator.mutate>> | undefined;
          await s.send(call, s.pieces(operations));
          // The removal holds and asks; the held prefix is still the one kept for the save.
          expect(ask).toHaveBeenCalledTimes(1);
          expect(batches.count).toBe(2);
          expect(side.held()).toHaveLength(1);
          const [, question] = ask.mock.calls[0]! as unknown as [unknown, { questionId: string }];
          const painted = s.publish.mock.calls.length;
          expect(s.previews.answer(KEY, question.questionId, { consent: true })).toBeUndefined();
          // The answer's step hands the session's live prefix on: it paints, nothing prepares.
          await s.previews.idle();
          expect(s.publish).toHaveBeenCalledTimes(painted + 1);
          expect(batches.count).toBe(2);
          expect(side.held()).toHaveLength(1);
          saved = await coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            operation: "application-write",
            applicationWrite: { operations: operations as never[] },
          });
          await s.previews.saved({ kind: "project" });
          await s.previews.event(call, { phase: "settled" });
          await s.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({
            status: "saved",
            diagnostics: [
              { code: "KST_PREVIEW_ANSWERS_AT_SAVE", repair: { params: { reason: "applied" } } },
            ],
          });
          expect(batches.count).toBe(2);
          expect(side.held()).toEqual([]);
          expect(s.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      function deferred() {
        let resolve!: () => void;
        const promise = new Promise<void>((done) => {
          resolve = done;
        });
        return { promise, resolve };
      }
      /**
       * A coordinator over `side`'s adapter whose saves arrive on their call sessions as the runtime
       * runs them. Its `n`th preparation (1-based, a batch's or a source candidate's) waits for
       * `hold(n).release` once it entered. `sources()`: the source plans prepared, and refused bases kept, that still hold
       * their live preparation.
       */
      const arriving = (side: Side, ports: Parameters<typeof streaming>[2] = {}) => {
        const prepared = { count: 0 };
        const holds = new Map<
          number,
          { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
        >();
        const enter = async () => {
          const held = holds.get(++prepared.count);
          if (held === undefined) return;
          held.entered.resolve();
          await held.release.promise;
        };
        const plans: JsonValue[] = [];
        const refusedBases: JsonValue[] = [];
        // Plans the coordinator released, or whose kept attempt a preemption released.
        const released = new Set<string>();
        const adapter: Side["adapter"] = {
          ...side.adapter,
          async prepareBatch(batch, snapshot, chain, tip, keepRefused) {
            await enter();
            const value = await side.adapter.prepareBatch!(
              batch,
              snapshot,
              chain,
              tip,
              keepRefused,
            );
            if (value.kind === "refused" && value.basis !== undefined)
              refusedBases.push(value.basis);
            return value;
          },
          async prepare(candidate, basis, keepRefused) {
            await enter();
            const value = await side.adapter.prepare(candidate, basis, keepRefused);
            if (value.kind === "prepared") plans.push(value.plan);
            if (value.kind === "refused" && value.basis !== undefined)
              refusedBases.push(value.basis);
            return value;
          },
          keepPrepared: (plan, preempted) =>
            side.adapter.keepPrepared!(plan, () => {
              released.add(JSON.stringify(plan));
              preempted();
            }),
          async releasePrepared(plan) {
            released.add(JSON.stringify(plan));
            await side.adapter.releasePrepared?.(plan);
          },
        };
        // A refused basis (a source step's or a batch prefix's) is live until it is released.
        const sources = () => [
          ...plans.filter((plan) => side.adapter.preparedCandidate(plan) !== undefined),
          ...refusedBases.filter((plan) => !released.has(JSON.stringify(plan))),
        ];
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter,
          backing: side.backing,
        });
        const s = streaming({ ...side, coordinator }, false, ports);
        const hold = (n: number) => {
          const held = { entered: deferred(), release: deferred() };
          holds.set(n, held);
          return held;
        };
        /** Sends `deltas` without waiting for the coordinator in between. */
        const push = async (context: ToolInvocationContextV1, deltas: readonly string[]) => {
          for (const delta of deltas) await s.previews.event(context, { phase: "delta", delta });
        };
        return { ...s, coordinator, prepared, hold, push, sources };
      };
      const save = (
        coordinator: Side["coordinator"],
        call: ToolInvocationContextV1,
        basis: SourceTargetBasisV1,
        operations: readonly object[],
        metadata?: { readonly title: string },
      ) =>
        coordinator.mutate({
          invocationId: call.invocationId as never,
          attachmentKey: KEY,
          basis,
          operation: "application-write",
          applicationWrite: { operations: operations as never[] },
          ...(metadata === undefined ? {} : { metadata }),
        });

      test("a save arriving while an older prefix of its call prepares waits for it and derives from it: the prefix delivers nothing, the save prepares once and saves", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          const { basis } = await a.coordinator.observe(KEY);
          const operations = [badge("src/waited-a.tsx"), badge("src/waited-b.tsx")];
          const [one, two, end] = a.pieces(operations);
          const call = a.call();
          const first = a.hold(1);
          const seen = { chain: {} as Record<string, number>, arrived: [] as unknown[] };
          const holder = globalThis as { __karstWorkSinkV1?: unknown };
          holder.__karstWorkSinkV1 = {
            count(name: string, amount: number) {
              if (name.startsWith("gate.chain."))
                seen.chain[name] = (seen.chain[name] ?? 0) + amount;
            },
            span: () => undefined,
            mark(name: string, fields: unknown) {
              if (name === "project-service.call-session.arrived") seen.arrived.push(fields);
            },
          };
          let saved: unknown;
          try {
            await a.previews.event(call, { phase: "start", toolName: "application_write" });
            await a.push(call, [one!]);
            await first.entered.promise;
            // The second entry closes while the first prefix prepares: it is no longer the newest.
            await a.push(call, [two!, end!]);
            await a.previews.event(call, { phase: "arguments-end" });
            const saving = save(a.coordinator, call, basis, operations);
            first.release.resolve();
            saved = await saving;
            await a.previews.saved({ kind: "project" });
            await a.previews.event(call, { phase: "settled" });
            await a.previews.idle();
          } finally {
            delete holder.__karstWorkSinkV1;
          }
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          expect(seen.arrived).toEqual([{ running: "waited" }]);
          // The waited prefix's preparation and the save's, on it; the second prefix, queued at the
          // arrival, never prepared.
          expect(a.prepared.count).toBe(2);
          expect(seen.chain).toEqual({ "gate.chain.extended": 1 });
          // Prepared past the save's arrival: never painted.
          expect(a.publish).not.toHaveBeenCalled();
          expect(side.held()).toEqual([]);
          expect(a.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test.each([false, true])(
        "the preparation after a prefix plans and applies only the entries after it, then its own final pass; another writer's preparation in between closes the chain (%s)",
        async (outside) => {
          await owned(async (side) => {
            const s = streaming(side);
            const { basis } = await side.coordinator.observe(KEY);
            const operations = [
              badge(`src/folded-${outside}-a.tsx`),
              badge(`src/folded-${outside}-b.tsx`),
              badge(`src/folded-${outside}-c.tsx`),
            ];
            /** `run`'s operations applied, those its entries' own applies took, and its chain marks. */
            const work = async (run: () => Promise<unknown>) => {
              const seen = { applied: 0, entries: 0, chain: [] as unknown[] };
              const holder = globalThis as { __karstWorkSinkV1?: unknown };
              holder.__karstWorkSinkV1 = {
                count(name: string, amount: number) {
                  if (name === "nf.operations.applied") seen.applied += amount;
                  if (name === "catalog.batch.entry-operations") seen.entries += amount;
                },
                span: () => undefined,
                mark: (name: string, fields: unknown) => {
                  if (name === "catalog.batch.chain") seen.chain.push(fields);
                },
              };
              try {
                await run();
              } finally {
                delete holder.__karstWorkSinkV1;
              }
              return seen;
            };
            // From the basis, outside any call: the whole call, and its first two entries.
            const fromBasis = (entries: readonly object[]) =>
              work(() =>
                side.coordinator.dryRunApplicationWrite({
                  invocationId: invocationId(),
                  attachmentKey: KEY,
                  basis,
                  applicationWrite: { operations: entries as never[] },
                }),
              );
            const whole = await fromBasis(operations);
            const two = await fromBasis(operations.slice(0, 2));
            expect([whole.chain, two.chain]).toEqual([[], []]);
            const call = s.call();
            const [one, second, third, end] = s.pieces(operations);
            await s.send(call, [one!, second!]);
            // The first two entries closed: their prefixes prepared.
            // Another writer prepares on the target: the call's chain closes.
            if (outside) await fromBasis([badge("src/folded-other.tsx")]);
            // The last entry and the save: whichever of the last prefix and the save prepares it
            // continues the prefix's fold.
            let saved: unknown;
            const chained = await work(async () => {
              await s.send(call, [third!, end!]);
              await s.previews.event(call, { phase: "arguments-end" });
              saved = await save(side.coordinator, call, basis, operations);
            });
            await s.previews.saved({ kind: "project" });
            await s.previews.event(call, { phase: "settled" });
            await s.previews.idle();
            expect(saved, JSON.stringify(saved)).toMatchObject({
              status: "saved",
              diagnostics: [],
            });
            expect(s.diagnostic).not.toHaveBeenCalled();
            if (outside) {
              // No tip: the last preparation plans the whole call from the basis.
              expect(chained.chain).toEqual([]);
              expect(chained.entries).toBe(whole.entries);
              return;
            }
            expect(chained.chain).toEqual([{ outcome: "extended", from: 2, entries: 3 }]);
            // Only the third entry's operations apply as an entry's; the final pass is the fresh one's.
            expect(chained.entries).toBe(whole.entries - two.entries);
            expect(chained.applied - chained.entries).toBe(whole.applied - whole.entries);
          });
        },
        180_000,
      );

      test("a prefix whose save adds metadata is the newest at the save's arrival: the save waits, adopts it and commits its own metadata", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          const { basis } = await a.coordinator.observe(KEY);
          const operations = [badge("src/titled-badge.tsx")];
          const metadata = { title: "Titled badge" };
          const [one] = a.pieces(operations);
          const call = a.call();
          const first = a.hold(1);
          let saved: unknown;
          await a.previews.event(call, { phase: "start", toolName: "application_write" });
          await a.push(call, [one!]);
          await first.entered.promise;
          // The metadata closes after the entry: no preparation input, so no newer prefix.
          await a.push(call, [`],"metadata":${JSON.stringify(metadata)}}`]);
          await a.previews.event(call, { phase: "arguments-end" });
          const saving = save(a.coordinator, call, basis, operations, metadata);
          first.release.resolve();
          saved = await saving;
          await a.previews.saved({ kind: "project" });
          await a.previews.event(call, { phase: "settled" });
          await a.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          // The prefix's preparation only: the save prepared nothing.
          expect(a.prepared.count).toBe(1);
          expect(await headAnnotation()).toMatchObject({ ...metadata, titleSource: "supplied" });
          // Prepared past the save's arrival: never painted.
          expect(a.publish).not.toHaveBeenCalled();
          expect(side.held()).toEqual([]);
          expect(a.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test("a save arriving while its call's newest prefix prepares waits, skips its delivery and adopts it", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          const { basis } = await a.coordinator.observe(KEY);
          const operations = [badge("src/newest-a.tsx"), badge("src/newest-b.tsx")];
          const [one, two, end] = a.pieces(operations);
          const call = a.call();
          const second = a.hold(2);
          let saved: unknown;
          await a.send(call, [one!]);
          expect(a.publish).toHaveBeenCalledTimes(1);
          await a.push(call, [two!]);
          await second.entered.promise;
          await a.push(call, [end!]);
          await a.previews.event(call, { phase: "arguments-end" });
          const saving = save(a.coordinator, call, basis, operations);
          second.release.resolve();
          saved = await saving;
          await a.previews.saved({ kind: "project" });
          await a.previews.event(call, { phase: "settled" });
          await a.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved", diagnostics: [] });
          expect(a.prepared.count).toBe(2);
          // The first prefix painted; the second, prepared after the arrival, did not.
          expect(a.publish).toHaveBeenCalledTimes(1);
          expect(side.held()).toEqual([]);
          expect(a.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      test("a source call whose metadata closes after its entry prepares that candidate once; the save waits, adopts it and commits its own metadata", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          const { basis } = await a.coordinator.observe(KEY);
          const request = {
            files: [
              { kind: "write", path: "src/titled-source.ts", source: "export const t = 1;\n" },
            ],
            metadata: { title: "Titled source" },
          };
          const text = JSON.stringify(request);
          const entry = text.indexOf("]") + 1;
          const call = a.call();
          const first = a.hold(1);
          let saved: unknown;
          await a.previews.event(call, { phase: "start", toolName: "source_edit" });
          // The entry closes; the metadata and the arguments close while its candidate prepares.
          await a.push(call, [text.slice(0, entry)]);
          await first.entered.promise;
          await a.push(call, [text.slice(entry)]);
          await a.previews.event(call, { phase: "arguments-end" });
          const saving = a.coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request,
          });
          first.release.resolve();
          saved = await saving;
          await a.previews.saved({ kind: "project" });
          await a.previews.event(call, { phase: "settled" });
          await a.previews.idle();
          expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
          // The entry's candidate only, and the save adopted it.
          expect(a.prepared.count).toBe(1);
          expect(await headAnnotation()).toMatchObject({
            ...request.metadata,
            titleSource: "supplied",
          });
          // Prepared past the save's arrival, the candidate never painted: the save paints its plan.
          expect(a.publish).toHaveBeenCalledTimes(1);
          expect(side.held()).toEqual([]);
          expect(a.diagnostic).not.toHaveBeenCalled();
        });
      }, 180_000);

      /**
       * A `source_edit` call's argument text: `entries` in its `files` array, `mode` before them
       * (`head`) or after them (`tail`), cut so that each piece but the last closes one more entry.
       */
      const sourcePieces = (entries: readonly object[], head = "", tail = "") =>
        entries
          .map((entry, index) => (index === 0 ? `{${head}"files":[` : ",") + JSON.stringify(entry))
          .concat([`]${tail}}`]);
      /**
       * Streams `pieces` as one `source_edit` call, each piece's candidate prepared before the
       * next, then saves the whole request; with `saveAt`, the save arrives before that piece is
       * sent, so no later candidate prepares. What the gate's chain counted, each step's kind and
       * outcome, the preparations before the save's arrival and those from it on.
       */
      const streamSource = async (
        a: ReturnType<typeof arriving>,
        pieces: readonly string[],
        saveAt?: number,
      ) => {
        const { basis } = await a.coordinator.observe(KEY);
        const call = a.call();
        const request = JSON.parse(pieces.join("")) as object;
        const chain: Record<string, number> = {};
        const style: Record<string, number> = {};
        const steps: string[] = [];
        const start = a.prepared.count;
        const holder = globalThis as { __karstWorkSinkV1?: unknown };
        holder.__karstWorkSinkV1 = {
          count(name: string, amount: number) {
            if (name.startsWith("gate.chain.")) chain[name] = (chain[name] ?? 0) + amount;
            if (name.startsWith("style-engine.chain.")) style[name] = (style[name] ?? 0) + amount;
          },
          span: () => undefined,
          mark(name: string, fields: { readonly kind?: string; readonly outcome?: string }) {
            if (name === "project-service.call-session.step")
              steps.push(`${fields.kind}:${fields.outcome}`);
          },
        };
        let arrival = 0;
        const arrive = () => {
          arrival = a.prepared.count;
          return a.coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request,
          });
        };
        let saving: ReturnType<typeof arrive> | undefined;
        let saved: Awaited<ReturnType<typeof arrive>>;
        try {
          await a.previews.event(call, { phase: "start", toolName: "source_edit" });
          for (const [index, piece] of pieces.entries()) {
            if (index === saveAt) saving = arrive();
            await a.previews.event(call, { phase: "delta", delta: piece });
            await a.previews.idle();
          }
          await a.previews.event(call, { phase: "arguments-end" });
          saved = await (saving ?? arrive());
          await a.previews.saved({ kind: "project" });
          await a.previews.event(call, { phase: "settled" });
          await a.previews.idle();
        } finally {
          delete holder.__karstWorkSinkV1;
        }
        expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
        expect(a.sources()).toEqual([]);
        expect(a.diagnostic).not.toHaveBeenCalled();
        return {
          chain,
          ...(Object.keys(style).length === 0 ? {} : { style }),
          steps,
          saving: a.prepared.count - arrival,
          prepared: arrival - start,
        };
      };
      /** Saves `files` outside any call: accepted text a streamed call then replaces. */
      const accepted = async (coordinator: Side["coordinator"], files: Record<string, string>) => {
        const { basis } = await coordinator.observe(KEY);
        const saved = await coordinator.mutate({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: Object.entries(files).map(([path, source]) => ({ kind: "write", path, source })),
          },
        });
        expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
      };

      test("each candidate of a streamed source_edit prepares on the last: an interpreted component written whole, partial projections included, then two ordered replaces of one path; the save adopts the newest", async () => {
        await owned(async (side) => {
          const a = arriving(side, { partialComponentPreviews: true });
          await accepted(a.coordinator, {
            "src/chained-host.ts": 'export const label = "one";\nexport const tone = "A";\n',
          });
          const source =
            "export function ChainedCard() {\n" +
            '  return <section><h2>Chained</h2><p title="card">Written whole</p></section>;\n' +
            "}\n";
          const [first, ...rest] = sourcePieces([
            { kind: "write", path: "src/chained-card.tsx", source },
            {
              kind: "replace",
              path: "src/chained-host.ts",
              replacements: [{ oldText: '"one"', newText: '"two"' }],
            },
            {
              kind: "replace",
              path: "src/chained-host.ts",
              replacements: [{ oldText: '"two"', newText: '"three"' }],
            },
          ]);
          // The write's source arrives in three pieces, so its projections prepare first.
          const cuts = [first!.indexOf("<h2>"), first!.indexOf("<p ")];
          const run = await streamSource(a, [
            first!.slice(0, cuts[0]),
            first!.slice(cuts[0], cuts[1]),
            first!.slice(cuts[1]),
            ...rest,
          ]);
          // A projection skips (its component pending), one prepares from the accepted revision,
          // and each complete candidate chains on the one before; the save adopts the newest.
          expect(run).toEqual({
            steps: [
              "partial:pending",
              "partial:delivery-held",
              "source:delivery-held",
              "source:delivery-held",
              "source:delivery-held",
            ],
            prepared: 4,
            saving: 0,
            chain: { "gate.chain.extended": 3 },
          });
        });
      }, 180_000);

      test("a streamed call whose first entry changes the style epoch continues each step's style from the one before", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          await accepted(a.coordinator, {
            "src/styled-card.tsx":
              'export function StyledCard() {\n  return <section class="p-4">Styled</section>;\n}\n',
          });
          const run = await streamSource(
            a,
            sourcePieces([
              {
                kind: "write",
                path: "src/app.css",
                source:
                  '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n@source inline("italic");\n',
              },
              {
                kind: "replace",
                path: "src/styled-card.tsx",
                replacements: [{ oldText: '"p-4"', newText: '"p-4 flex"' }],
              },
              {
                kind: "replace",
                path: "src/styled-card.tsx",
                replacements: [{ oldText: '"p-4 flex"', newText: '"p-4 flex gap-3 rounded-lg"' }],
              },
            ]),
          );
          // The stylesheet edit resets the style accumulator; every later step continues the
          // step before it (its discovery and its compiler). The audit (`KARST_REUSE_ASSERT`)
          // compares each chained step's style state with a preparation from the accepted revision.
          expect(run).toEqual({
            steps: ["source:delivery-held", "source:delivery-held", "source:delivery-held"],
            prepared: 3,
            saving: 0,
            chain: { "gate.chain.extended": 2 },
            style: { "style-engine.chain.discovery": 2, "style-engine.chain.compiler": 2 },
          });
        });
      }, 180_000);

      test("a save arriving before its call's last candidate starts derives from the one before", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          await accepted(a.coordinator, { "src/skipped-host.ts": 'export const label = "one";\n' });
          const pieces = sourcePieces([
            { kind: "write", path: "src/skipped-a.ts", source: "export const a = 1;\n" },
            {
              kind: "replace",
              path: "src/skipped-host.ts",
              replacements: [{ oldText: '"one"', newText: '"two"' }],
            },
            {
              kind: "replace",
              path: "src/skipped-host.ts",
              replacements: [{ oldText: '"two"', newText: '"three"' }],
            },
          ]);
          const run = await streamSource(a, pieces, 2);
          expect(run).toEqual({
            steps: ["source:delivery-held", "source:delivery-held"],
            prepared: 2,
            saving: 1,
            chain: { "gate.chain.extended": 2 },
          });
        });
      }, 180_000);

      test("an ordered call that restores a replaced path chains: the restore is a candidate of the written file alone", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          await accepted(a.coordinator, { "src/restore-host.ts": 'export const label = "one";\n' });
          const pieces = sourcePieces([
            { kind: "write", path: "src/restore-x.ts", source: "export const x = 1;\n" },
            {
              kind: "replace",
              path: "src/restore-host.ts",
              replacements: [{ oldText: '"one"', newText: '"two"' }],
            },
            {
              kind: "replace",
              path: "src/restore-host.ts",
              replacements: [{ oldText: '"two"', newText: '"one"' }],
            },
          ]);
          expect(await streamSource(a, pieces)).toEqual({
            steps: ["source:delivery-held", "source:delivery-held", "source:delivery-held"],
            prepared: 3,
            saving: 0,
            chain: { "gate.chain.extended": 2 },
          });
        });
      }, 180_000);

      test("an original-mode call's repeated replaces of one path chain; a late mode changes the head, and its step derives from the tip a refused lowering left", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          await accepted(a.coordinator, {
            "src/original-host.ts": 'export const a = "A";\nexport const b = "B";\n',
            "src/late-host.ts": 'export const a = "A";\nexport const b = "B";\n',
          });
          // Each replace matches the accepted text: the second swaps the span the first did not.
          const swaps = (path: string) => [
            { kind: "replace", path, replacements: [{ oldText: '"A"', newText: '"B"' }] },
            { kind: "replace", path, replacements: [{ oldText: '"B"', newText: '"A"' }] },
          ];
          const original = await streamSource(
            a,
            sourcePieces(swaps("src/original-host.ts"), '"mode":"original",'),
          );
          expect(original).toEqual({
            steps: ["source:delivery-held", "source:delivery-held"],
            prepared: 2,
            saving: 0,
            chain: { "gate.chain.extended": 1 },
          });
          // The mode closes after the entries: until then they replace in order, where the second
          // matches twice and its lowering refuses, leaving the first candidate the tip.
          const late = await streamSource(
            a,
            sourcePieces(swaps("src/late-host.ts"), "", ',"mode":"original"'),
          );
          expect(late).toEqual({
            steps: ["source:delivery-held", "source:refused", "source:delivery-held"],
            prepared: 2,
            saving: 0,
            chain: { "gate.chain.extended": 1 },
          });
        });
      }, 180_000);

      test("a step only type errors refused is delivered as a prepared one and is the next step's tip; the save adopts the clean last candidate", async () => {
        await owned(async (side) => {
          const a = arriving(side);
          await accepted(a.coordinator, {
            "src/typed-host.ts": 'export const label: string = "one";\n',
          });
          const pieces = sourcePieces([
            { kind: "write", path: "src/typed-x.ts", source: "export const x = 1;\n" },
            {
              kind: "replace",
              path: "src/typed-host.ts",
              replacements: [{ oldText: '"one"', newText: "1" }],
            },
            {
              kind: "replace",
              path: "src/typed-host.ts",
              replacements: [{ oldText: "string", newText: "number" }],
            },
          ]);
          // The second step reaches delivery as the clean ones do, which this delivery holds.
          expect(await streamSource(a, pieces)).toEqual({
            steps: ["source:delivery-held", "source:delivery-held", "source:delivery-held"],
            prepared: 3,
            saving: 0,
            chain: { "gate.chain.extended": 2, "gate.chain.kept-refused": 1 },
          });
        });
      }, 180_000);

      /**
       * Streams `pieces` as one `source_edit` call, each piece's candidate prepared before the
       * next, until piece `at`: the save of the whole request arrives while that piece's candidate
       * prepares. What the arrival found, each step's kind and outcome, what the gate's chain
       * counted, and the preparations from the arrival on, the running one excluded.
       */
      const arriveDuring = async (
        a: ReturnType<typeof arriving>,
        pieces: readonly string[],
        at: number,
      ) => {
        const { basis } = await a.coordinator.observe(KEY);
        const call = a.call();
        const request = JSON.parse(pieces.join("")) as object;
        const seen = {
          arrived: [] as unknown[],
          steps: [] as string[],
          chain: {} as Record<string, number>,
        };
        const holder = globalThis as { __karstWorkSinkV1?: unknown };
        holder.__karstWorkSinkV1 = {
          count(name: string, amount: number) {
            if (name.startsWith("gate.chain.")) seen.chain[name] = (seen.chain[name] ?? 0) + amount;
          },
          span: () => undefined,
          mark(name: string, fields: { readonly kind?: string; readonly outcome?: string }) {
            if (name === "project-service.call-session.arrived") seen.arrived.push(fields);
            if (name === "project-service.call-session.step")
              seen.steps.push(`${fields.kind}:${fields.outcome}`);
          },
        };
        let arrival = 0;
        let saved: unknown;
        try {
          await a.previews.event(call, { phase: "start", toolName: "source_edit" });
          for (const piece of pieces.slice(0, at)) {
            await a.previews.event(call, { phase: "delta", delta: piece });
            await a.previews.idle();
          }
          const running = a.hold(a.prepared.count + 1);
          await a.push(call, [pieces[at]!]);
          await running.entered.promise;
          await a.push(call, pieces.slice(at + 1));
          await a.previews.event(call, { phase: "arguments-end" });
          arrival = a.prepared.count;
          const saving = a.coordinator.mutate({
            invocationId: call.invocationId as never,
            attachmentKey: KEY,
            basis,
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request,
          });
          running.release.resolve();
          saved = await saving;
          await a.previews.saved({ kind: "project" });
          await a.previews.event(call, { phase: "settled" });
          await a.previews.idle();
        } finally {
          delete holder.__karstWorkSinkV1;
        }
        expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
        expect(a.sources()).toEqual([]);
        expect(a.diagnostic).not.toHaveBeenCalled();
        return { ...seen, saving: a.prepared.count - arrival };
      };

      // The audit (`KARST_REUSE_ASSERT`) compares each chained preparation with one from the
      // accepted revision, so every save below commits the revision an unstreamed save would.
      test("a save arriving during a step waits for it: it derives from a projection or a complete candidate of another input, from the last clean candidate after a step refused before its check, and from the refused candidate after one only the checker refused", async () => {
        await owned(async (side) => {
          const a = arriving(side, { partialComponentPreviews: true });
          const source =
            "export function WaitedCard() {\n" +
            '  return <section><h2>Waited</h2><p title="card">Projected</p></section>;\n' +
            "}\n";
          const [write, close] = sourcePieces([
            { kind: "write", path: "src/arrive-card.tsx", source },
          ]);
          const cuts = [write!.indexOf("<h2>"), write!.indexOf("<p ")];
          // The second projection prepares when the save arrives.
          expect(
            await arriveDuring(
              a,
              [
                write!.slice(0, cuts[0]),
                write!.slice(cuts[0], cuts[1]),
                write!.slice(cuts[1]),
                close!,
              ],
              1,
            ),
          ).toEqual({
            arrived: [{ running: "waited" }],
            steps: ["partial:pending", "partial:saving"],
            chain: { "gate.chain.extended": 1 },
            saving: 1,
          });
          // The first entry's candidate prepares when the save of both arrives.
          expect(
            await arriveDuring(
              a,
              sourcePieces([
                { kind: "write", path: "src/arrive-a.ts", source: "export const a = 1;\n" },
                { kind: "write", path: "src/arrive-b.ts", source: "export const b = 2;\n" },
              ]),
              0,
            ),
          ).toEqual({
            arrived: [{ running: "waited" }],
            steps: ["source:saving"],
            chain: { "gate.chain.extended": 1 },
            saving: 1,
          });
          // The second candidate imports a module only the third writes: it refuses, and the save
          // derives from the first.
          expect(
            await arriveDuring(
              a,
              sourcePieces([
                { kind: "write", path: "src/forward-x.ts", source: "export const x = 1;\n" },
                {
                  kind: "write",
                  path: "src/forward-a.ts",
                  source: 'import { b } from "./forward-b";\nexport const a = b;\n',
                },
                { kind: "write", path: "src/forward-b.ts", source: "export const b = 2;\n" },
              ]),
              1,
            ),
          ).toEqual({
            arrived: [{ running: "waited" }],
            steps: ["source:delivery-held", "source:refused"],
            chain: { "gate.chain.extended": 2 },
            saving: 1,
          });
          // The second candidate has a type error only the checker finds: the refused candidate is
          // the tip, and the save derives from it (its one changed line). Its step is a prepared
          // one, which the save's arrival keeps from painting.
          await accepted(a.coordinator, {
            "src/late-host.ts": 'export const label: string = "one";\n',
          });
          expect(
            await arriveDuring(
              a,
              sourcePieces([
                { kind: "write", path: "src/late-x.ts", source: "export const x = 1;\n" },
                {
                  kind: "replace",
                  path: "src/late-host.ts",
                  replacements: [{ oldText: '"one"', newText: "1" }],
                },
                {
                  kind: "replace",
                  path: "src/late-host.ts",
                  replacements: [{ oldText: "string", newText: "number" }],
                },
              ]),
              1,
            ),
          ).toEqual({
            arrived: [{ running: "waited" }],
            steps: ["source:delivery-held", "source:saving"],
            chain: { "gate.chain.extended": 2, "gate.chain.kept-refused": 1 },
            saving: 1,
          });
        });
      }, 180_000);
    });

    // Last in the file: the restore moves the project back one revision.
    test("a kept prefix never blocks a history restore: the restore releases it first", async () => {
      const kept = await owned(async ({ coordinator, held }) => {
        const { basis: before } = await coordinator.observe(KEY);
        // A save of its own, so the restore has a revision to go back to.
        const stepped = await coordinator.mutate({
          invocationId: invocationId(),
          attachmentKey: KEY,
          basis: before,
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: {
            files: [
              { kind: "write", path: "src/restore-step.ts", source: "export const r = 1;\n" },
            ],
          },
        });
        expect(stepped, JSON.stringify(stepped)).toMatchObject({ status: "saved" });
        const prefix = await retain(coordinator, invocationId(), stepped.savedBasis!, [
          badge("src/restore-kept.tsx"),
        ]);
        expect(held()).toEqual([prefix.plan]);
        return { held, before };
      });
      const before = kept.before;
      if (before.kind !== "project") throw new Error("project basis");
      const restored = await projectControl(started.service.controlSocketPath, {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "history",
        request: {
          kind: "restore_revision",
          operationId: "restore-preempts-kept",
          target: {
            kind: "revision",
            selector: {
              acceptedRevisionId: before.snapshot.accepted.acceptedRevisionId,
              acceptedRecordId: before.snapshot.accepted.acceptedRecordId,
            },
          },
        },
      } as ProjectControlRequest);
      expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true });
      expect(kept.held()).toEqual([]);
    }, 180_000);
  });
});
