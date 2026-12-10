import { readFileSync } from "node:fs";
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { describe, expect, it, vi } from "vitest";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { MemoryProgramStore } from "../src/program-store.js";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { createProgramSourceTargetAdapterV1 } from "../src/program-source-target.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  type SourceTargetAdapterV1,
  type SourceTargetPreviewShapeV1,
} from "../src/source-target-authoring.js";
import {
  createSourceTargetPreviewsV1,
  lastWrittenPathV1,
  writtenSinceV1,
  type SourceTargetPreviewCallRefV1,
  type SourceTargetPreviewDeliveryV1,
  type SourceTargetPreviewQuestionV1,
} from "../src/source-target-previews.js";
import type { SourceTargetModuleChangeV1 } from "@karst/authoring-surface/source-target-contract";
import {
  createPreviewFocusPropsV1,
  previewComponentOfV1,
  previewEmptyPropsV1,
  previewFocusOfV1,
  previewStepFocusV1,
  routeTablePagesV1,
} from "../src/project-source-preview-delivery.js";
import { createPartialComponentProjectorV1 } from "../src/partial-component-projector.js";
import {
  ownPreviewFocusV1,
  PREVIEW_PROPS_FUNCTION_V1,
  type PreviewFocusV1,
} from "@karst/browser-shell/preview-focus";
import type { AuthoredSiteRosterRow } from "@karst/atlas";
import {
  PATCH_SOURCE_ADAPTER_V3,
  SOURCE_EDIT_ADAPTER_V2,
} from "@karst/authoring-surface/source-format-adapters";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  nativeFactsViewV1,
  nativeRouteProjectionV1,
  normalizeProjectModules,
  normalizeProjectModulesSync,
} from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { NO_PREVIEW_SHAPE } from "@karst/app-host/project-service-child-channels";
import { createProjectSourcePreviewServerSessionsV1 } from "../src/project-source-preview-server.js";
import { scriptedCallSessions } from "./helpers/scripted-call-sessions.js";
import { projectRuntimeFailed } from "../src/diagnostics.js";
const target = { kind: "program" as const, programId: "demo" };
const basis = { kind: "program" as const, intent: "create" as const, head: null };
const PATH = "karst-programs/demo/Main.tsx";
/** A program conversation of `demo`: an omitted target is the program, an omitted basis its retained one. */
const scope = { defaultTarget: target, admits: async () => true };
const files = [
  {
    kind: "write",
    path: PATH,
    source: 'export function Card() { return <p title="old">Hello</p>; }\n',
  },
];
const context = (id: number, key = "session-a"): ToolInvocationContextV1 => ({
  revision: 1,
  transport: "mcp",
  invocationId: `ati1_b3:${id.toString(16).padStart(32, "0")}`,
  attachment: { revision: 1, client: "pi", key },
});
async function harness(partialComponentPreviews = false) {
  const selector = {
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
  };
  const history: ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () => selector as never,
    loadAcceptedRevision: async (at) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: [
              {
                path: "src/app.tsx",
                kind: "module",
                bytes: new TextEncoder().encode("export function App() { return <main />; }"),
              },
            ],
          },
        },
        work: {},
      }) as never,
  };
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    history,
    store: new MemoryProgramStore({
      projectId: "local-app:preview" as never,
      material: programMaterialCodecV1(),
    }),
    dependencies: async () => ({ dependsOn: () => false }),
  });
  const adapter = createProgramSourceTargetAdapterV1({ programId: "demo", service, history });
  const backing = createMemorySourceTargetAuthoringBackingV1();
  const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
  const deliver = vi.fn(
    async (
      _candidate: SourceTargetPreviewDeliveryV1,
    ): Promise<"delivered" | "held" | "ended" | void> => undefined,
  );
  const revert = vi.fn(
    async (_target: unknown, _epoch: string, _untilRelease: boolean): Promise<void> => undefined,
  );
  const diagnostic = vi.fn();
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter, coordinator }),
    deliver,
    revert,
    partialComponentPreviews,
    diagnostic,
  });
  return { service, adapter, coordinator, backing, previews, deliver, revert, diagnostic };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const scriptedSessions = new WeakMap<object, ReturnType<typeof scriptedCallSessions>>();
/** The call sessions of a scripted coordinator whose candidates `prepare` prepares, one set each. */
function scriptedOf(prepare: Parameters<typeof scriptedCallSessions>[0]) {
  let sessions = scriptedSessions.get(prepare);
  if (sessions === undefined) {
    sessions = scriptedCallSessions(prepare);
    scriptedSessions.set(prepare, sessions);
  }
  return sessions;
}
const scripted = (prepare: Parameters<typeof scriptedCallSessions>[0]) =>
  scriptedOf(prepare).session;

describe("standard Pi target preview preparation and ownership", () => {
  it("projects an open Source Edit write through ordinary preparation, coalesces pending children and admits only the exact final source", async () => {
    const h = await harness(true);
    const call = context(21);
    const prefix =
      'export function Card() { const title = "Tasks"; return <main><h1>{title}</h1><input title="';
    await h.previews.event(call, { phase: "start", toolName: "source_edit" });
    await h.previews.event(call, {
      phase: "delta",
      delta:
        '{"target":' +
        JSON.stringify(target) +
        ',"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":' +
        JSON.stringify(prefix).slice(0, -1),
    });
    await h.previews.idle();
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    const first = h.deliver.mock.calls[0]![0]!;
    expect(first).toMatchObject({
      target,
      basis,
      projection: {
        callId: call.invocationId,
        draftGeneration: 0,
        destination: `write:0:${PATH}`,
        id: expect.stringMatching(/^pcp1_b3:[a-f0-9]{32}$/u),
      },
    });
    expect(first.candidate!.files[0]!.source).toContain("<h1>{title}</h1>");
    expect(first.candidate!.files[0]!.source).not.toContain("<input");
    await h.previews.event(call, { phase: "delta", delta: "unfinished" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(await h.backing.read()).toBeNull();
    expect(await h.service.open("demo")).toBeNull();
    const finalSource = prefix + 'unfinished" /></main>; }\n';
    await h.previews.event(call, {
      phase: "delta",
      delta: JSON.stringify('" /></main>; }\n').slice(1) + "}]}",
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls[1]![0]!.projection).toBeUndefined();
    const saved = await h.coordinator.mutate({
      invocationId: context(22).invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: finalSource }] },
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect((await h.adapter.snapshot()).files[0]!.source).toBe(finalSource);
    await h.previews.saved(target);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });
  it("paints a live page write that streams faster than it prepares, before its file closes, and marks every step's exit, the save's arrival and its paint", async () => {
    // A live model's `source_edit` of a new page (server previews live run, 2026-11-13): its
    // source, and the decoded offsets where each argument delta ended. This program has no `karst`
    // dependency, so a local `Button` replaces the catalog's; the later offsets move with it.
    const recorded = JSON.parse(
      readFileSync(
        new URL("./fixtures/partial-component-preview/live-new-page.json", import.meta.url),
        "utf8",
      ),
    ) as { source: string; cuts: number[] };
    const catalog = 'import { Button } from "karst/catalog";';
    const local = "function Button(props: any) { return <a {...props} />; }";
    expect(recorded.source.startsWith(catalog)).toBe(true);
    const live = {
      source: local + recorded.source.slice(catalog.length),
      cuts: recorded.cuts.map((cut) =>
        cut <= catalog.length ? cut : cut + local.length - catalog.length,
      ),
    };
    const h = await harness(true);
    // Every preparation is overtaken by the stream's next delta, as on a live stream (deltas every
    // 15-60 ms, a preparation 100-200 ms).
    let streaming = true;
    const waiting: (() => void)[] = [];
    let blocked = deferred();
    const adapter: SourceTargetAdapterV1 = {
      ...h.adapter,
      async prepare(candidate) {
        const prepared = await h.adapter.prepare(candidate);
        if (streaming)
          await new Promise<void>((resume) => {
            waiting.push(resume);
            blocked.resolve();
          });
        return prepared;
      },
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: h.backing,
    });
    /** The call session's marks, by name after `project-service.call-session.`, with fields. */
    const marks: [string, Readonly<Record<string, unknown>>][] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark(name: string, fields: Readonly<Record<string, unknown>>) {
        if (name.startsWith("project-service.call-session."))
          marks.push([name.slice("project-service.call-session.".length), fields]);
      },
    };
    try {
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter, coordinator }),
        partialComponentPreviews: true,
        deliver: h.deliver,
        revert: h.revert,
        diagnostic: h.diagnostic,
      });
      const call = context(28);
      const send = async (delta: string) => {
        blocked = deferred();
        await previews.event(call, { phase: "delta", delta });
        for (const resume of waiting.splice(0)) resume();
        await Promise.race([previews.idle(), blocked.promise]);
      };
      await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      await send('{"files":[{"kind":"write","path":' + JSON.stringify(PATH) + ',"source":"');
      let at = 0;
      for (const cut of live.cuts) {
        await send(JSON.stringify(live.source.slice(at, cut)).slice(1, -1));
        at = cut;
      }
      const whileStreaming = h.deliver.mock.calls.map(([preview]) => preview);
      streaming = false;
      await send(JSON.stringify(live.source.slice(at)).slice(1, -1) + '"}]}');
      await previews.idle();
      expect(h.diagnostic.mock.calls).toEqual([]);
      // Projections painted while the file arrived, in order, each showing only received text.
      expect(whileStreaming.length).toBeGreaterThan(10);
      let previous = 0;
      for (const preview of whileStreaming) {
        expect(preview.projection).toBeDefined();
        const painted = preview.candidate!.files[0]!.source;
        for (const { input, output } of preview.projection!.received)
          expect(painted.slice(output.start, output.end)).toBe(
            live.source.slice(input.start, input.end),
          );
        expect(preview.projection!.prefixLength).toBeGreaterThan(previous);
        previous = preview.projection!.prefixLength;
      }
      // The complete page paints last.
      expect(h.deliver.mock.calls.at(-1)![0].projection).toBeUndefined();
      expect(h.deliver.mock.calls.at(-1)![0].candidate!.files[0]!.source).toBe(live.source);
      // Each step marks its exit: every projection prepared painted, and the deltas that
      // projected nothing new mark why.
      const steps = (key: string) =>
        marks.filter(
          ([name, { kind, outcome }]) =>
            name === "step" && `${String(kind)}.${String(outcome)}` === key,
        ).length;
      expect(steps("partial.painted")).toBe(whileStreaming.length);
      expect(steps("source.painted")).toBe(1);
      expect(steps("partial.pending")).toBeGreaterThan(0);
      expect(steps("partial.unchanged")).toBeGreaterThan(0);
      expect(marks.filter(([name]) => name !== "step")).toEqual([]);
      // The call's save finds no step running and adopts the complete page, which painted: it
      // paints nothing again.
      const saved = await coordinator.mutate({
        invocationId: call.invocationId,
        attachmentKey: "session-a",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [{ kind: "write", path: PATH, source: live.source }] },
      });
      expect(saved.status, JSON.stringify(saved)).toBe("saved");
      expect(marks.filter(([name]) => name !== "step")).toEqual([
        ["arrived", { running: "none" }],
        ["saved", { kind: "source", adopted: true, paint: "none" }],
      ]);
      expect(h.deliver).toHaveBeenCalledTimes(whileStreaming.length + 1);
      await previews.event(call, { phase: "settled" });
    } finally {
      delete holder.__karstWorkSinkV1;
    }
  });
  it("delivers a projection a pending prefix overtook during its preparation, and prepares it once", async () => {
    const h = await harness(true);
    const entered = deferred();
    const resume = deferred();
    let preparations = 0;
    const adapter: SourceTargetAdapterV1 = {
      ...h.adapter,
      async prepare(candidate) {
        preparations++;
        const prepared = await h.adapter.prepare(candidate);
        if (preparations === 1) {
          entered.resolve();
          await resume.promise;
        }
        return prepared;
      },
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: h.backing,
    });
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter, coordinator }),
      partialComponentPreviews: true,
      deliver: h.deliver,
      revert: h.revert,
      diagnostic: h.diagnostic,
    });
    const call = context(27);
    await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    const prefix = 'export function Card(){return <main><p>Received</p><input title="';
    await previews.event(call, {
      phase: "delta",
      delta:
        '{"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":' +
        JSON.stringify(prefix).slice(0, -1),
    });
    await entered.promise;
    // These bytes queue a newer candidate with the same executable projection.
    await previews.event(call, { phase: "delta", delta: "unfinished" });
    resume.resolve();
    await previews.idle();
    expect(preparations).toBe(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]![0].candidate!.files[0]!.source).toContain("<p>Received</p>");
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(await h.backing.read()).toBeNull();
    await previews.event(call, { phase: "delta", delta: " still unfinished" });
    await previews.idle();
    expect(preparations).toBe(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    await previews.event(call, { phase: "cancel" });
  });
  it("delivers nothing a preparation finishes after the call's save arrived", async () => {
    const h = await harness(true);
    const entered = deferred();
    const resume = deferred();
    const adapter: SourceTargetAdapterV1 = {
      ...h.adapter,
      async prepare(candidate) {
        const prepared = await h.adapter.prepare(candidate);
        entered.resolve();
        await resume.promise;
        return prepared;
      },
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: h.backing,
    });
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter, coordinator }),
      partialComponentPreviews: true,
      deliver: h.deliver,
      revert: h.revert,
      diagnostic: h.diagnostic,
    });
    const call = context(29);
    await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await previews.event(call, {
      phase: "delta",
      delta:
        '{"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":"export function Card(){return <main><p>Received</p>',
    });
    await entered.promise;
    coordinator.session("session-a", call.invocationId).arrive();
    resume.resolve();
    await previews.idle();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.diagnostic.mock.calls).toEqual([]);
    await previews.event(call, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("binds projection to the dirty draft and ends it when a competing draft mutation changes that generation", async () => {
    const h = await harness(true);
    const draft = await h.coordinator.mutate({
      invocationId: context(23).invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
      draftOnly: true,
    });
    expect(draft).toMatchObject({ status: "drafted", draft: { dirty: true } });
    const journal = await h.backing.read();
    const call = context(24);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta:
        '{"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":"export function Card() { return <main><p>New</p>',
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]![0]!.projection).toMatchObject({
      draftGeneration: draft.draft.generation,
      workingSourceId: expect.stringMatching(/^b3:[a-f0-9]{32}$/u),
    });
    expect(await h.backing.read()).toEqual(journal);
    const changed = await h.coordinator.mutate({
      invocationId: context(25).invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ ...files[0]!, source: files[0]!.source.replace("Hello", "Changed") }] },
      draftOnly: true,
    });
    expect(changed.status).toBe("drafted");
    await h.previews.event(call, { phase: "delta", delta: "<p>Later</p>" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });
  it("paints a forward dependency through a stand-in and reverts when final arguments are truncated", async () => {
    const h = await harness(true);
    const call = context(26);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta:
        '{"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":"export function Card() { return <main><p>Ready</p>',
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    await h.previews.event(call, { phase: "delta", delta: "<Later />" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls[1]![0]!.candidate!.files[0]!.source).toContain(
      'function Later(_props: unknown) { return <div data-karst-stand-in="Later"',
    );
    expect(h.revert).not.toHaveBeenCalled();
    await h.previews.event(call, {
      phase: "delta",
      delta: "</main>; } function Later() { return <p>Arrived</p>; }",
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(3);
    const arrived = h.deliver.mock.calls[2]![0]!.candidate!.files[0]!.source;
    expect(arrived).toContain("function Later() { return <p>Arrived</p>; }");
    expect(arrived).not.toContain("_props");
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(await h.service.open("demo")).toBeNull();
    expect(await h.backing.read()).toBeNull();
    expect(h.diagnostic.mock.calls).toEqual([]);
  });
  it("resolves omitted preview bases from the same retained conversation without changing its journal", async () => {
    const h = await harness();
    await h.previews.event(context(1), { phase: "start", toolName: "source_edit" });
    await h.previews.event(context(1), {
      phase: "delta",
      delta: JSON.stringify({ target, files }),
    });
    await h.previews.idle();
    expect(h.deliver.mock.calls[0]).toMatchObject([{ target, basis }]);
    expect(await h.backing.read()).toBeNull();
    await h.previews.event(context(1), { phase: "settled" });
    const saved = await h.coordinator.mutate({
      invocationId: context(2).invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
    });
    expect(saved.status).toBe("saved");
    const journal = await h.backing.read();
    await h.previews.event(context(3), { phase: "start", toolName: "source_edit" });
    await h.previews.event(context(3), {
      phase: "delta",
      delta: JSON.stringify({
        target,
        files: [
          { kind: "replace", path: PATH, replacements: [{ oldText: "Hello", newText: "Next" }] },
        ],
      }),
    });
    await h.previews.idle();
    expect(h.deliver.mock.calls[1]).toMatchObject([{ target, basis: saved.savedBasis }]);
    expect(await h.backing.read()).toEqual(journal);
    await h.previews.event(context(3), { phase: "settled" });
  });
  it.each(["delivered", "failed", "cancelled"])(
    "settles a %s streamed preparation before the completed mutation acquires the same compiler owner",
    async (outcome) => {
      const h = await harness();
      let pending = false;
      const adapter: SourceTargetAdapterV1 = {
        ...h.adapter,
        async prepare(candidate) {
          if (pending)
            throw Object.assign(new Error("verdict: prior checker candidate is unsettled"), {
              code: "KST_TYPE_CHECKER_FAILED",
              fault: "system",
              repair: { id: "fix-verdict-lane-config", params: { tsCode: 0 } },
            });
          const result = await h.adapter.prepare(candidate);
          pending = result.kind === "prepared";
          return result;
        },
        async releasePrepared(plan) {
          await h.adapter.releasePrepared!(plan);
          pending = false;
        },
        async save(plan) {
          try {
            return await h.adapter.save(plan);
          } finally {
            pending = false;
          }
        },
      };
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target,
        adapter,
        backing: h.backing,
      });
      const entered = deferred();
      const resume = deferred();
      const diagnostic = vi.fn();
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter, coordinator }),
        diagnostic,
        deliver: async () => {
          entered.resolve();
          await resume.promise;
          if (outcome === "failed") throw new Error("preview delivery failed");
        },
        revert: h.revert,
      });
      const call = context(9);
      await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      await previews.event(call, { phase: "delta", delta: JSON.stringify({ files }) });
      await entered.promise;
      const cancellation =
        outcome === "cancelled" ? previews.event(call, { phase: "cancel" }) : Promise.resolve();
      const mutation = coordinator.mutate({
        invocationId: context(10).invocationId,
        attachmentKey: "session-a",
        basis,
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files },
      });
      // Let the competing mutation reach its normal admission path while delivery is pending.
      await new Promise<void>((resolve) => setImmediate(resolve));
      resume.resolve();
      const result = await mutation;
      await previews.idle();
      await cancellation;
      expect(result, JSON.stringify(result)).toMatchObject({ status: "saved", diagnostics: [] });
      expect(pending).toBe(false);
      expect(await h.service.history("demo")).toHaveLength(1);
      expect(diagnostic).toHaveBeenCalledTimes(outcome === "failed" ? 1 : 0);
      await previews.event(call, { phase: "settled" });
    },
  );
  it("prepares a program conversation's exact received member before its arguments close and leaves saved head and draft journal absent", async () => {
    const h = await harness();
    const call = context(1);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta: '{"files":[' + JSON.stringify(files[0]),
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]).toMatchObject([
      { target, basis, candidate: { files: [{ path: PATH, source: files[0]!.source }] } },
    ]);
    expect(await h.service.open("demo")).toBeNull();
    expect(await h.backing.read()).toBeNull();
    await h.previews.event(call, { phase: "cancel" });
    expect(h.revert).toHaveBeenCalledTimes(1);
    await h.previews.event(call, { phase: "delta", delta: "]}" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["first", '{"dryRun":false,"files":[' + JSON.stringify(files[0]) + "]}"],
    ["last", '{"files":[' + JSON.stringify(files[0]) + '],"dryRun":false}'],
  ])("shows and keeps the source of a call whose dryRun false is sent %s", async (_, whole) => {
    const h = await harness();
    const call = context(26);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: whole });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalled();
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.diagnostic.mock.calls).toEqual([]);
  });
  it("shows nothing for a dryRun sent first, and owns no target", async () => {
    const h = await harness();
    const call = context(27);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: '{"dryRun":true,' });
    await h.previews.event(call, {
      phase: "delta",
      delta: '"files":[' + JSON.stringify(files[0]) + "]}",
    });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(await h.backing.read()).toBeNull();
  });
  it("cancels what it showed when a dryRun arrives after the source, leaving nothing showing", async () => {
    const h = await harness();
    const call = context(28);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta: '{"files":[' + JSON.stringify(files[0]),
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.revert).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "delta", delta: '],"dryRun":true}' });
    await h.previews.idle();
    expect(h.revert).toHaveBeenCalledTimes(1);
    // Nothing was saved, so the page reverts now rather than at a release.
    expect(h.revert).toHaveBeenCalledWith(target, h.deliver.mock.calls[0]![0]!.epoch, false);
    // The call is over for the preview: later events neither deliver nor revert again.
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(await h.service.open("demo")).toBeNull();
    expect(await h.backing.read()).toBeNull();
  });
  it("a source candidate whose delivery ends the preview closes the call: it reverts once and nothing later delivers", async () => {
    const h = await harness();
    h.deliver.mockImplementationOnce(async () => "ended" as never);
    const call = context(29);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta: '{"files":[' + JSON.stringify(files[0]),
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.revert.mock.calls).toEqual([[target, h.deliver.mock.calls[0]![0]!.epoch, false]]);
    await h.previews.event(call, { phase: "delta", delta: "]}" });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
  });
  it("keeps first-call preview ownership while another conversation saves and invalidates every older candidate", async () => {
    const h = await harness();
    for (const [id, key] of [
      [1, "session-a"],
      [2, "session-b"],
    ] as const) {
      const call = context(id, key);
      await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      await h.previews.event(call, { phase: "delta", delta: JSON.stringify({ files }) });
      await h.previews.idle();
    }
    expect(h.deliver).toHaveBeenCalledTimes(1);
    const saved = await h.coordinator.mutate({
      invocationId: context(3).invocationId,
      attachmentKey: "session-b",
      basis,
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
    });
    expect(saved.status).toBe("saved");
    await h.previews.saved(target);
    expect(h.revert).toHaveBeenCalledTimes(1);
    // Saved progress ended it: the release that follows replaces it on the page.
    expect(h.revert).toHaveBeenCalledWith(target, h.deliver.mock.calls[0]![0]!.epoch, true);
    await h.previews.event(context(1), { phase: "delta", delta: " " });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect((await h.service.open("demo"))?.head.revisionId).toBe(
      saved.savedBasis?.kind === "program" ? saved.savedBasis.head : undefined,
    );
  });
  it("claims the first development call from its actual target header before any source member completes", async () => {
    const h = await harness();
    const first = context(1);
    const second = context(2, "session-b");
    await h.previews.event(first, { phase: "start", toolName: "source_edit" });
    await h.previews.event(first, {
      phase: "delta",
      delta:
        '{"target":' + JSON.stringify(target) + ',"basis":' + JSON.stringify(basis) + ',"files":[',
    });
    await h.previews.event(second, { phase: "start", toolName: "source_edit" });
    await h.previews.event(second, {
      phase: "delta",
      delta: JSON.stringify({ target, basis, files }),
    });
    await h.previews.idle();
    expect(h.deliver).not.toHaveBeenCalled();
    await h.previews.event(first, { phase: "delta", delta: JSON.stringify(files[0]) + "]}" });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]).toMatchObject([{ callId: first.invocationId }]);
  });
  it("withholds unresolved syntax and disables both delivery and draft mutation when previews are off", async () => {
    const h = await harness();
    const call = context(1);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta: JSON.stringify({
        files: [{ ...files[0], source: "export function Card() { return <p>" }],
      }),
    });
    await h.previews.idle();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(await h.backing.read()).toBeNull();
    const disabled = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => {
        throw new Error("must not prepare");
      },
      deliver: h.deliver,
      revert: h.revert,
      enabled: false,
    });
    await disabled.event(context(2), { phase: "start", toolName: "source_edit" }, scope);
    await disabled.event(context(2), { phase: "delta", delta: JSON.stringify({ files }) });
    await disabled.idle();
    expect(h.deliver).not.toHaveBeenCalled();
  });
});

describe("a source call's save adopts its complete candidate", () => {
  /**
   * The program harness's coordinator over an adapter that counts its preparations and releases;
   * its save reaches the preview coordinator through its call session's view, as the runtime
   * wires them. The `n`th preparation (1-based) waits for `hold(n).release` once it
   * entered. `commit` wraps the adapter's commit; `overrides` replace adapter ports.
   */
  async function adopting({
    partialComponentPreviews = false,
    commit,
    overrides = {},
  }: {
    readonly partialComponentPreviews?: boolean;
    readonly commit?: (inner: SourceTargetAdapterV1["save"]) => SourceTargetAdapterV1["save"];
    readonly overrides?: Partial<SourceTargetAdapterV1>;
  } = {}) {
    const h = await harness(partialComponentPreviews);
    const seen = {
      prepares: 0,
      releases: 0,
    };
    const holds = new Map<
      number,
      { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
    >();
    const hold = (n: number) => {
      const held = { entered: deferred(), release: deferred() };
      holds.set(n, held);
      return held;
    };
    const adapter: SourceTargetAdapterV1 = {
      ...h.adapter,
      async prepare(candidate) {
        const held = holds.get(++seen.prepares);
        if (held !== undefined) {
          held.entered.resolve();
          await held.release.promise;
        }
        return h.adapter.prepare(candidate);
      },
      async releasePrepared(plan) {
        seen.releases++;
        await h.adapter.releasePrepared!(plan);
      },
      ...(commit === undefined ? {} : { save: commit(h.adapter.save.bind(h.adapter)) }),
      ...overrides,
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: h.backing,
    });
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter, coordinator }),
      deliver: h.deliver,
      revert: h.revert,
      partialComponentPreviews,
      diagnostic: h.diagnostic,
    });
    return { ...h, adapter, coordinator, previews, seen, hold };
  }
  /**
   * The call's arguments close and its save arrives in the same turn: the decoded candidate never
   * starts, and the save prepares alone.
   */
  async function saveAlone(
    h: Awaited<ReturnType<typeof adopting>>,
    call: ToolInvocationContextV1,
    request: { readonly files: readonly unknown[] },
  ) {
    await h.previews.event(call, { phase: "start", toolName: "source_edit" });
    const closing = h.previews.event(call, {
      phase: "delta",
      delta: JSON.stringify({ target, ...request }),
    });
    const saved = await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request,
    });
    await closing;
    return saved;
  }

  it("a streamed apply_patch save adopts its complete candidate and does not paint again the plan that candidate painted", async () => {
    const h = await adopting();
    const source = "export function Card() { return <p>Adopted</p>; }";
    const patch = `*** Begin Patch\n*** Add File: ${PATH}\n+${source}\n*** End Patch\n`;
    const call = context(61);
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    await h.previews.event(call, { phase: "start", toolName: "apply_patch" }, scope);
    // The patch closes before the call does: one candidate, whose renames may still arrive; the
    // call closing changes no preparation input.
    await h.previews.event(call, {
      phase: "delta",
      delta: JSON.stringify({ patch }).slice(0, -1),
    });
    await h.previews.idle();
    await h.previews.event(call, { phase: "delta", delta: "}" });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.seen.prepares).toBe(1);
    expect(h.seen.releases).toBe(0);
    saved = await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: { patch },
    });
    await h.previews.saved(target);
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(saved?.status, JSON.stringify(saved)).toBe("saved");
    expect(h.seen.prepares).toBe(1);
    expect((await h.adapter.snapshot()).files.find((file) => file.path === PATH)?.source).toBe(
      source + "\n",
    );
    // The save adopted a plan its candidate painted: it paints nothing again.
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a source call whose entry and arguments close in different deltas prepares once, and its save adopts that preparation", async () => {
    const source = "export function Card() { return <p>Split</p>; }\n";
    const request = { files: [{ kind: "write", path: PATH, source }] };
    const text = JSON.stringify(request);
    // Whether the arguments close while the entry's candidate prepares or after it prepared.
    for (const [n, waits] of [
      [64, true],
      [65, false],
    ] as const) {
      const h = await adopting();
      const call = context(n);
      let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
      await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      // The entry closes with `}]`, the arguments with `}`: one request, one candidate.
      await h.previews.event(call, { phase: "delta", delta: text.slice(0, -1) });
      if (waits) await h.previews.idle();
      await h.previews.event(call, { phase: "delta", delta: "}" });
      await h.previews.event(call, { phase: "arguments-end" });
      await h.previews.idle();
      expect(h.seen.prepares).toBe(1);
      expect(h.deliver).toHaveBeenCalledTimes(1);
      saved = await h.coordinator.mutate({
        invocationId: call.invocationId,
        attachmentKey: "session-a",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
      });
      await h.previews.saved(target);
      await h.previews.event(call, { phase: "settled" });
      await h.previews.idle();
      expect(saved?.status, JSON.stringify(saved)).toBe("saved");
      expect(h.seen.prepares).toBe(1);
      expect(h.deliver).toHaveBeenCalledTimes(1);
      expect(h.diagnostic.mock.calls).toEqual([]);
    }
  });

  it("a complete entry importing an unwritten module paints through its stand-in, and its save prepares its own candidate", async () => {
    const h = await adopting({ partialComponentPreviews: true });
    const source =
      'import { Later } from "./later";\nexport function Card() { return <main><Later /></main>; }\n';
    const request = { files: [{ kind: "write", path: PATH, source }] };
    const text = JSON.stringify(request);
    const call = context(68);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: text.slice(0, -1) });
    await h.previews.idle();
    await h.previews.event(call, { phase: "delta", delta: "}" });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    const painted = h.deliver.mock.calls.at(-1)![0]!.candidate!.files;
    expect(painted.map((file) => file.path)).toEqual([PATH, "karst-programs/demo/later.tsx"]);
    expect(painted[1]!.source).toContain('data-karst-stand-in="Later"');
    const prepares = h.seen.prepares;
    await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request,
    });
    // The candidate held a stand-in module the save does not: the save prepares its own.
    expect(h.seen.prepares).toBe(prepares + 1);
    expect((await h.adapter.snapshot()).files.some((file) => file.path.endsWith("later.tsx"))).toBe(
      false,
    );
  });

  it("a source call whose entry and arguments close in different deltas prepares once when its stream ends without a save", async () => {
    const h = await adopting();
    const call = context(66);
    const text = JSON.stringify({ files });
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: text.slice(0, -1) });
    await h.previews.idle();
    await h.previews.event(call, { phase: "delta", delta: "}" });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(h.seen.prepares).toBe(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    // The one kept preparation is released when the call ends without its save.
    expect(h.seen.releases).toBe(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a save arriving while its call's complete candidate prepares waits and adopts it; that candidate is not delivered, and the save paints the adopted plan once", async () => {
    const h = await adopting();
    const source = "export function Card() { return <p>Waited</p>; }\n";
    const request = { files: [{ kind: "write", path: PATH, source }] };
    const call = context(67);
    const first = h.hold(1);
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    const steps: unknown[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark: (name: string, fields: unknown) => {
        if (name === "project-service.call-session.step") steps.push(fields);
      },
    };
    try {
      await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      await h.previews.event(call, { phase: "delta", delta: JSON.stringify(request) });
      await first.entered.promise;
      await h.previews.event(call, { phase: "arguments-end" });
      const saving = h.coordinator.mutate({
        invocationId: call.invocationId,
        attachmentKey: "session-a",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request,
      });
      first.release.resolve();
      saved = await saving;
      await h.previews.saved(target);
      await h.previews.event(call, { phase: "settled" });
      await h.previews.idle();
    } finally {
      delete holder.__karstWorkSinkV1;
    }
    // The save overtook the candidate's step: it still counts as one decoded candidate.
    expect(steps).toEqual([{ kind: "source", outcome: "saving" }]);
    expect(saved?.status, JSON.stringify(saved)).toBe("saved");
    expect(h.seen.prepares).toBe(1);
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]![0]).toMatchObject({ callId: call.invocationId, target });
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a streamed save paints its prepared plan before it commits, and a commit refusal reverts it at settlement", async () => {
    const order: string[] = [];
    const h = await adopting({
      commit: () => async () => {
        order.push("commit");
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_CONFIRMATION_STALE",
              fault: "user",
              message: "refused",
              repair: { id: "reconfirm-pending-change", params: { reason: "draft-changed" } },
            },
          ],
        };
      },
    });
    h.deliver.mockImplementation(async () => {
      order.push("paint");
      return undefined;
    });
    h.revert.mockImplementation(async () => {
      order.push("revert");
      return undefined;
    });
    const source = "export function Card() { return <p>Refused</p>; }\n";
    const request = { files: [{ kind: "write", path: PATH, source }] };
    const call = context(68);
    const first = h.hold(1);
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: JSON.stringify(request) });
    await first.entered.promise;
    await h.previews.event(call, { phase: "arguments-end" });
    // The save arrives while the call's candidate prepares: that candidate paints nothing.
    const saving = h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request,
    });
    first.release.resolve();
    saved = await saving;
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(saved?.status, JSON.stringify(saved)).not.toBe("saved");
    expect(h.seen.prepares).toBe(1);
    expect(order).toEqual(["paint", "commit", "revert"]);
    // The settlement reverts the epoch the save painted, not awaiting a release.
    expect(h.revert).toHaveBeenCalledExactlyOnceWith(
      target,
      h.deliver.mock.calls[0]![0].epoch,
      false,
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a streamed save whose call prepared no candidate paints its own plan before it commits", async () => {
    const order: string[] = [];
    const h = await adopting({
      commit: (inner) => async (plan, options) => {
        order.push("commit");
        return inner(plan, options);
      },
    });
    h.deliver.mockImplementation(async () => {
      order.push("paint");
      return undefined;
    });
    const source = "export function Card() { return <p>Alone</p>; }\n";
    const call = context(70);
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    saved = await saveAlone(h, call, { files: [{ kind: "write", path: PATH, source }] });
    await h.previews.saved(target);
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(saved?.status, JSON.stringify(saved)).toBe("saved");
    expect(h.seen.prepares).toBe(1);
    expect(order).toEqual(["paint", "commit"]);
    expect(h.deliver.mock.calls[0]![0]).toMatchObject({ callId: call.invocationId, target });
    // The saved target's progress ends the paint until the release replaces it.
    expect(h.revert).toHaveBeenCalledExactlyOnceWith(
      target,
      h.deliver.mock.calls[0]![0].epoch,
      true,
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a call closed between the save's paint and its commit reverts the paint, and the commit still saves", async () => {
    const order: string[] = [];
    const call = context(73);
    const h = await adopting({
      commit: (inner) => async (plan, options) => {
        // The call is cancelled while its save holds the target: the paint is already published.
        await h.previews.event(call, { phase: "cancel" });
        order.push("commit");
        return inner(plan, options);
      },
    });
    h.deliver.mockImplementation(async () => {
      order.push("paint");
      return undefined;
    });
    h.revert.mockImplementation(async () => {
      order.push("revert");
      return undefined;
    });
    const source = "export function Card() { return <p>Closed</p>; }\n";
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    saved = await saveAlone(h, call, { files: [{ kind: "write", path: PATH, source }] });
    await h.previews.saved(target);
    await h.previews.idle();
    expect(saved?.status, JSON.stringify(saved)).toBe("saved");
    expect(order).toEqual(["paint", "revert", "commit"]);
    expect(h.revert).toHaveBeenCalledExactlyOnceWith(
      target,
      h.deliver.mock.calls[0]![0].epoch,
      false,
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a refused commit after a paint whose server moved aborts the provisional server at settlement", async () => {
    const order: string[] = [];
    const sessions = createProjectSourcePreviewServerSessionsV1({
      server: {
        basis: () => ({ recordId: "saved-record", releaseImageId: "saved-image" }),
        apply: async (epoch) => {
          order.push(`apply ${epoch}`);
          return { kind: "applied" };
        },
        abort: async (epoch) => {
          order.push(`abort ${epoch}`);
        },
        onEnded: () => undefined,
      },
      revertClient: (epoch, untilRelease) => {
        order.push(`revert ${epoch}${untilRelease ? " until-release" : ""}`);
        return untilRelease;
      },
      endPreview: async () => undefined,
      diagnostic: (error) => {
        throw error;
      },
    });
    const h = await adopting({
      commit: () => async () => {
        order.push("commit");
        return {
          kind: "refused",
          diagnostics: [
            {
              code: "KST_CONFIRMATION_STALE",
              fault: "user",
              message: "refused",
              repair: { id: "reconfirm-pending-change", params: { reason: "draft-changed" } },
            },
          ],
        };
      },
    });
    // The project delivery's server step: the candidate's server applies, then the client publishes.
    h.deliver.mockImplementation(async (candidate) => {
      const delivered = await sessions.deliver({
        epoch: candidate.epoch,
        callId: candidate.callId,
        publish: () => {
          order.push(`publish ${candidate.epoch}`);
          return true;
        },
        server: {
          savedRecordId: "saved-record",
          recordId: "candidate-record",
          shape: NO_PREVIEW_SHAPE,
          saved: () => ({}) as never,
          material: async () => ({}) as never,
        },
      });
      return delivered;
    });
    h.revert.mockImplementation(async (_target, epoch: string, untilRelease: boolean) =>
      sessions.revert(epoch, untilRelease),
    );
    const call = context(74);
    const source = "export function Card() { return <p>Server</p>; }\n";
    await saveAlone(h, call, { files: [{ kind: "write", path: PATH, source }] });
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    await sessions.settled();
    const epoch = h.deliver.mock.calls[0]![0].epoch;
    expect(order).toEqual([
      `apply ${epoch}`,
      `publish ${epoch}`,
      "commit",
      `revert ${epoch}`,
      `abort ${epoch}`,
    ]);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a save whose plan asks or moves the data shape paints nothing", async () => {
    const cases: readonly {
      readonly reason: "confirmation" | "shape";
      readonly overrides: Partial<SourceTargetAdapterV1>;
    }[] = [
      {
        reason: "confirmation",
        overrides: {
          confirmationForPlan: () => ({
            assessmentId: `aa2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
            reasons: ["removal"],
          }),
        },
      },
      {
        reason: "shape",
        overrides: {
          previewShape: async (): Promise<SourceTargetPreviewShapeV1> => ({
            kind: "previewable",
            renames: [],
            rowRules: [],
          }),
        },
      },
    ];
    for (const [index, { reason, overrides }] of cases.entries()) {
      const h = await adopting({ overrides });
      const source = `export function Card() { return <p>Held ${reason}</p>; }\n`;
      const call = context(71 + index);
      await saveAlone(h, call, { files: [{ kind: "write", path: PATH, source }] });
      await h.previews.event(call, { phase: "settled" });
      await h.previews.idle();
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.diagnostic.mock.calls).toEqual([]);
    }
  });

  it("an unstreamed save, a one-step session, prepares once and paints nothing", async () => {
    const h = await adopting();
    const call = context(69);
    let saved: Awaited<ReturnType<typeof h.coordinator.mutate>> | undefined;
    saved = await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
    });
    expect(saved?.status, JSON.stringify(saved)).toBe("saved");
    expect(h.seen.prepares).toBe(1);
    expect(h.deliver).not.toHaveBeenCalled();
  });

  describe("a save's paint gates", () => {
    /** A save's plan as the coordinator hands it; `shape` is read only past the earlier gates. */
    const prepared = (
      shape = async (): Promise<SourceTargetPreviewShapeV1> => ({ kind: "unchanged" }),
    ) => ({
      candidate: { target, basis, files: [] },
      plan: { plan: "save" },
      confirmation: () => null,
      shape: vi.fn(shape),
    });
    /** The save of `call` holding `plan`, on the call's session as the coordinator's save does. */
    const save = (
      h: Awaited<ReturnType<typeof harness>>,
      call: ToolInvocationContextV1,
      plan: ReturnType<typeof prepared>,
    ) => h.coordinator.session("session-a", call.invocationId).saved("source", false, plan);
    /** A started call whose arguments named the target: it owns the target when it is the first. */
    async function bound(
      previews: ReturnType<typeof createSourceTargetPreviewsV1>,
      n: number,
      tool: "source_edit" | "application_write" = "source_edit",
    ) {
      const call = context(n);
      await previews.event(call, { phase: "start", toolName: tool });
      await previews.event(call, {
        phase: "delta",
        delta: `{"target":${JSON.stringify(target)},"${tool === "source_edit" ? "files" : "operations"}":[`,
      });
      return call;
    }

    it("an application_write call's save paints nothing: its view paints only prefixes", async () => {
      const h = await harness();
      const call = await bound(h.previews, 80, "application_write");
      const plan = prepared();
      await save(h, call, plan);
      expect(plan.shape).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();
    });

    it("a call that does not own the target paints nothing", async () => {
      const h = await harness();
      await bound(h.previews, 81);
      const later = await bound(h.previews, 82);
      const plan = prepared();
      await save(h, later, plan);
      expect(plan.shape).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();
    });

    it("a call closed during the shape read paints nothing and reverts once", async () => {
      const h = await harness();
      const call = await bound(h.previews, 83);
      const read = deferred();
      const painting = save(
        h,
        call,
        prepared(async () => {
          await read.promise;
          return { kind: "unchanged" };
        }),
      );
      // The close waits for the paint, which the shape read holds.
      const cancelling = h.previews.event(call, { phase: "cancel" });
      read.resolve();
      await Promise.all([painting, cancelling]);
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.revert).toHaveBeenCalledTimes(1);
    });

    it("a candidate the delivery holds reads no shape", async () => {
      const h = await harness();
      const holds = vi.fn(() => true);
      const previews = createSourceTargetPreviewsV1({
        catalogRecords: () => NO_CATALOG_RECORDS_V1,
        owner: () => ({ adapter: h.adapter, coordinator: h.coordinator }),
        deliver: h.deliver,
        holds,
        revert: h.revert,
      });
      const call = await bound(previews, 84);
      const plan = prepared();
      await save(h, call, plan);
      expect(holds).toHaveBeenCalledWith(
        expect.objectContaining({ callId: call.invocationId, preparedPlan: plan.plan }),
      );
      expect(plan.shape).not.toHaveBeenCalled();
      expect(h.deliver).not.toHaveBeenCalled();
    });
  });

  it("a partial component projection is never retained", async () => {
    const h = await adopting({ partialComponentPreviews: true });
    const call = context(62);
    const prefix = 'export function Card() { return <main><h1>Tasks</h1><input title="';
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, {
      phase: "delta",
      delta:
        '{"files":[{"kind":"write","path":' +
        JSON.stringify(PATH) +
        ',"source":' +
        JSON.stringify(prefix).slice(0, -1),
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(1);
    expect(h.deliver.mock.calls[0]![0].projection).toBeDefined();
    // The projection carries no invocation, so it is released once delivered.
    expect(h.seen.releases).toBe(1);
    await h.previews.event(call, {
      phase: "delta",
      delta: JSON.stringify('x" /></main>; }\n').slice(1) + "}]}",
    });
    await h.previews.idle();
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.deliver.mock.calls[1]![0].projection).toBeUndefined();
    // The complete candidate carries the call's invocation and is kept for its save.
    expect(h.seen.releases).toBe(1);
    // A cancelled call releases it on a turn of its own.
    await h.previews.event(call, { phase: "cancel" });
    await h.previews.idle();
    expect(h.seen.releases).toBe(2);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });

  it("a save of the target by other progress releases the call's kept candidate", async () => {
    const h = await adopting();
    const call = context(63);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    await h.previews.event(call, { phase: "delta", delta: JSON.stringify({ files }) });
    await h.previews.idle();
    expect(h.seen.releases).toBe(0);
    // Progress outside the call ends its preview; the call then never saves.
    await h.previews.saved(target);
    await h.previews.idle();
    expect(h.seen.releases).toBe(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls).toEqual([]);
  });
});

it("an apply_patch call's rename question waits unasked while its renames may still arrive; the declared renames reach the candidate", async () => {
  const question = {
    id: "rename/field/Task/note",
    kind: "field",
    entity: "Task",
    from: "note",
    options: [{ action: "rename", to: "remark" }, { action: "unrelated" }],
  };
  const requests: Array<{ renames?: unknown }> = [];
  // The scripted read asks about the rename until the call declares it.
  const coordinator = {
    async withPreparedCandidate(
      request: { renames?: unknown },
      consume: (value: unknown) => Promise<unknown>,
    ) {
      requests.push(request);
      return consume({
        kind: "prepared",
        basis: projectBasis,
        draft: { generation: 0, dirty: false, invalidated: false },
        candidate: { basis: projectBasis },
        plan: { prepared: requests.length },
        confirmation: null,
        shape: async () =>
          request.renames === undefined
            ? { kind: "held", reason: "shape-question", renameQuestions: [question], misfits: [] }
            : { kind: "previewable", renames: request.renames, rowRules: [] },
        isCurrent: async () => true,
      });
    },
    get session() {
      return scripted(this.withPreparedCandidate);
    },
  };
  const ask = vi.fn(async () => true);
  const deliver = vi.fn(async (_preview: SourceTargetPreviewDeliveryV1) => undefined);
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter: {}, coordinator }) as never,
    deliver,
    revert: async () => undefined,
    ask,
    resolved: () => undefined,
  });
  const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
  const send = async (call: ToolInvocationContextV1, pieces: readonly string[]) => {
    await previews.event(call, { phase: "start", toolName: "apply_patch" });
    for (const delta of pieces) {
      await previews.event(call, { phase: "delta", delta });
      await previews.idle();
    }
  };
  const declared = [{ kind: "field", entity: "Task", from: "note", to: "remark" }];
  const call = context(33);
  await send(call, [
    JSON.stringify({ patch }).slice(0, -1),
    ',"fieldRenames":[{"entity":"Task","from":"note","to":"remark"}]',
  ]);
  // The candidate before the renames closed held without asking; the next one paints with them.
  expect(ask).not.toHaveBeenCalled();
  expect(requests.map((request) => request.renames)).toEqual([undefined, declared]);
  expect(deliver.mock.calls.map(([preview]) => preview.shape)).toEqual([
    { kind: "previewable", renames: declared, rowRules: [] },
  ]);
  await previews.event(call, { phase: "cancel" });
  // A call that completes without declaring them asks, as its save would.
  const undeclared = context(34);
  await send(undeclared, [JSON.stringify({ patch }).slice(0, -1)]);
  expect(ask).not.toHaveBeenCalled();
  await send(undeclared, ["}"]);
  expect(ask).toHaveBeenCalledTimes(1);
  await previews.event(undeclared, { phase: "cancel" });
});

it("an ask the failed boundary channel rejected shows nothing; any other rejection is reported", async () => {
  const question = {
    id: "rename/field/Task/note",
    kind: "field",
    entity: "Task",
    from: "note",
    options: [{ action: "rename", to: "remark" }, { action: "unrelated" }],
  };
  const coordinator = {
    async withPreparedCandidate(_request: unknown, consume: (value: unknown) => Promise<unknown>) {
      return consume({
        kind: "prepared",
        basis: projectBasis,
        draft: { generation: 0, dirty: false, invalidated: false },
        candidate: { basis: projectBasis },
        plan: { prepared: 1 },
        confirmation: null,
        shape: async () => ({
          kind: "held",
          reason: "shape-question",
          renameQuestions: [question],
          misfits: [],
        }),
        isCurrent: async () => true,
      });
    },
    get session() {
      return scripted(this.withPreparedCandidate);
    },
  };
  const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
  const asked = async (rejection: unknown) => {
    const diagnostic = vi.fn();
    const ask = vi.fn(() => Promise.reject(rejection));
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter: {}, coordinator }) as never,
      deliver: async () => undefined,
      revert: async () => undefined,
      ask,
      resolved: () => undefined,
      diagnostic,
    });
    const call = context(35);
    await previews.event(call, { phase: "start", toolName: "apply_patch" });
    await previews.event(call, { phase: "delta", delta: JSON.stringify({ patch }) });
    await previews.idle();
    expect(ask).toHaveBeenCalledTimes(1);
    await previews.event(call, { phase: "cancel" });
    await previews.idle();
    return diagnostic.mock.calls.map(([error]) => error);
  };
  expect(await asked(projectRuntimeFailed("boundary-channel", "the channel was closed"))).toEqual(
    [],
  );
  const refused = new Error("Helm refused the question");
  expect(await asked(refused)).toEqual([refused]);
});

/**
 * The coordinator over a scripted target coordinator: `outcome(n)` is what the `n`th request's
 * preparation consumes (a refusal, or a prepared plan whose shape `shape` reads); `gate`, when
 * given, holds each preparation until it resolves, and `entered` resolves when one is held.
 */
function scriptedSourceHarness(input: {
  readonly refused?: (n: number) => boolean;
  readonly shape?: (request: { renames?: unknown }) => SourceTargetPreviewShapeV1;
  readonly gate?: Promise<void>;
  readonly partialComponentPreviews?: boolean;
}) {
  const requests: Array<{ renames?: unknown }> = [];
  const entered = deferred();
  const coordinator = {
    async withPreparedCandidate(
      request: { renames?: unknown },
      consume: (value: unknown) => Promise<unknown>,
    ) {
      requests.push(request);
      entered.resolve();
      if (input.gate !== undefined) await input.gate;
      if (input.refused?.(requests.length) === true)
        return consume({ kind: "result", result: { status: "refused", diagnostics: [] } });
      return consume({
        kind: "prepared",
        basis: projectBasis,
        draft: { generation: 0, dirty: false, invalidated: false },
        candidate: { basis: projectBasis },
        plan: { prepared: requests.length },
        confirmation: null,
        shape: async () =>
          input.shape?.(request) ?? { kind: "previewable", renames: [], rowRules: [] },
        isCurrent: async () => true,
      });
    },
    get session() {
      return scripted(this.withPreparedCandidate);
    },
  };
  const ask = vi.fn(async () => true);
  const deliver = vi.fn(async (_preview: SourceTargetPreviewDeliveryV1) => undefined);
  const diagnostic = vi.fn();
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter: {}, coordinator }) as never,
    deliver,
    revert: async () => undefined,
    ask,
    resolved: () => undefined,
    diagnostic,
    ...(input.partialComponentPreviews === undefined
      ? {}
      : { partialComponentPreviews: input.partialComponentPreviews }),
  });
  /** The call's save arrives on its session. */
  const arrive = (call: ToolInvocationContextV1) =>
    coordinator.session(call.attachment!.key!, call.invocationId).arrive();
  return { previews, requests, entered: entered.promise, ask, deliver, diagnostic, arrive };
}

it("an apply_patch candidate held while its renames may arrive prepares again and asks when the call closes without them", async () => {
  const question = {
    id: "rename/field/Task/note",
    kind: "field",
    entity: "Task",
    from: "note",
    options: [{ action: "rename", to: "remark" }, { action: "unrelated" }],
  };
  const h = scriptedSourceHarness({
    shape: () =>
      ({
        kind: "held",
        reason: "shape-question",
        renameQuestions: [question],
        misfits: [],
      }) as never,
  });
  const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
  const call = context(37);
  await h.previews.event(call, { phase: "start", toolName: "apply_patch" });
  await h.previews.event(call, { phase: "delta", delta: JSON.stringify({ patch }).slice(0, -1) });
  await h.previews.idle();
  expect(h.ask).not.toHaveBeenCalled();
  await h.previews.event(call, { phase: "delta", delta: "}" });
  await h.previews.idle();
  expect(h.requests).toHaveLength(2);
  expect(h.ask).toHaveBeenCalledTimes(1);
  expect(h.diagnostic).not.toHaveBeenCalled();
  await h.previews.event(call, { phase: "cancel" });
});

it("an apply_patch call that completes while its candidate prepares reads its renames closed: one preparation, and it asks", async () => {
  const question = {
    id: "rename/field/Task/note",
    kind: "field",
    entity: "Task",
    from: "note",
    options: [{ action: "rename", to: "remark" }, { action: "unrelated" }],
  };
  const gate = deferred();
  const h = scriptedSourceHarness({
    gate: gate.promise,
    shape: () =>
      ({
        kind: "held",
        reason: "shape-question",
        renameQuestions: [question],
        misfits: [],
      }) as never,
  });
  const patch = "*** Begin Patch\n*** Add File: src/a.ts\n+export const a = 1;\n*** End Patch";
  const call = context(36);
  await h.previews.event(call, { phase: "start", toolName: "apply_patch" });
  // The patch closes, its renames may still arrive; that candidate is preparing when the call
  // completes without declaring any.
  await h.previews.event(call, { phase: "delta", delta: JSON.stringify({ patch }).slice(0, -1) });
  await h.entered;
  await h.previews.event(call, { phase: "delta", delta: "}" });
  gate.resolve();
  await h.previews.idle();
  expect(h.requests).toHaveLength(1);
  expect(h.ask).toHaveBeenCalledTimes(1);
  expect(h.deliver).not.toHaveBeenCalled();
  expect(h.diagnostic).not.toHaveBeenCalled();
  await h.previews.event(call, { phase: "cancel" });
});

describe("a streaming stylesheet write previews its complete statements after the saved rules", () => {
  it("keeps the saved imports first, the saved rules next and adds each written statement once it closes", async () => {
    const saved =
      '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n.board { color: red; }\n';
    const page = 'export default function Home() { return <main class="board" />; }\n';
    const projected: unknown[] = [];
    const coordinator = {
      async withPreparedCandidate(
        request: { project?: (input: unknown) => unknown },
        consume: (value: unknown) => Promise<unknown>,
        step: { readonly key?: unknown },
      ) {
        const projection = await request.project?.({
          basis: { kind: "project", snapshot: null },
          files: [
            { path: "src/routes/index.tsx", source: "" },
            { path: "src/app.css", source: saved },
          ],
          draft: { generation: 0, dirty: false },
          execution: { admissionConfiguration: {}, programProfile: null, modules: [] },
        });
        // Projections only: the closed page's own candidate has a key.
        if (step.key === undefined) projected.push(projection);
        return consume({ kind: "result", result: { status: "refused", diagnostics: [] } });
      },
      get session() {
        return scripted(this.withPreparedCandidate);
      },
    };
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter: {}, coordinator }) as never,
      partialComponentPreviews: true,
      deliver: async () => undefined,
      revert: async () => undefined,
    });
    const call = context(41);
    const send = async (delta: string) => {
      await previews.event(call, { phase: "delta", delta });
      await previews.idle();
    };
    await previews.event(call, { phase: "start", toolName: "source_edit" });
    const css = [
      "@import 'tailwindcss';\n",
      '.square { background: url(data:image/svg+xml;utf8,<svg>{}</svg>); content: "};"; }\n',
      "/* the board; } */ .board { color: blue; }\n",
      ".piece { col",
    ];
    await send(
      '{"target":{"kind":"project"},"files":[{"kind":"write","path":"src/routes/index.tsx","source":' +
        JSON.stringify(page) +
        '},{"kind":"write","path":"src/app.css","source":"',
    );
    for (const part of css) await send(JSON.stringify(part).slice(1, -1));
    await previews.event(call, { phase: "cancel" });
    const sources = projected.map(
      (request) =>
        (request as { files: { path: string; source: string }[] } | undefined)?.files.at(-1)
          ?.source,
    );
    // The first steps add no statement: the saved stylesheet, under the complete page, once.
    expect(projected[0]).toMatchObject({
      files: [
        { path: "src/routes/index.tsx", source: page },
        { path: "src/app.css", source: saved },
      ],
    });
    // The written import equals a saved one; each closed rule follows the saved rules.
    expect(sources.filter((source) => source !== undefined)).toEqual([
      saved,
      saved + css[1],
      saved + css[1] + css[2],
    ]);
  });
});

describe("a streaming stylesheet whose preparation threw", () => {
  it("is prepared again for the same text", async () => {
    const projected: unknown[] = [];
    let calls = 0;
    const coordinator = {
      async withPreparedCandidate(
        request: { project?: (input: unknown) => unknown },
        consume: (value: unknown) => Promise<unknown>,
      ) {
        projected.push(
          await request.project?.({
            basis: { kind: "project", snapshot: null },
            files: [{ path: "src/app.css", source: "" }],
            draft: { generation: 0, dirty: false },
            execution: { admissionConfiguration: {}, programProfile: null, modules: [] },
          }),
        );
        calls += 1;
        if (calls === 1) throw new Error("preparation failed");
        return consume({ kind: "result", result: { status: "refused", diagnostics: [] } });
      },
      get session() {
        return scripted(this.withPreparedCandidate);
      },
    };
    const diagnostic = vi.fn();
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter: {}, coordinator }) as never,
      partialComponentPreviews: true,
      deliver: async () => undefined,
      revert: async () => undefined,
      diagnostic,
    });
    const call = context(42);
    await previews.event(call, { phase: "start", toolName: "source_edit" });
    for (const delta of [
      '{"target":{"kind":"project"},"files":[{"kind":"write","path":"src/app.css","source":".a { color: red; }',
      " .b { col",
      "or: blue",
    ]) {
      await previews.event(call, { phase: "delta", delta });
      await previews.idle();
    }
    await previews.event(call, { phase: "cancel" });
    // The first throws; the next, with the same statements, prepares again; the third is unchanged.
    expect(diagnostic).toHaveBeenCalledTimes(1);
    expect(projected).toEqual([
      expect.objectContaining({
        files: [{ kind: "write", path: "src/app.css", source: ".a { color: red; }\n" }],
      }),
      expect.objectContaining({
        files: [{ kind: "write", path: "src/app.css", source: ".a { color: red; }\n" }],
      }),
      undefined,
    ]);
  });
});

type Replacement = { readonly oldText: string; readonly newText: string };
/**
 * Turns 3-5 of the replay `karst-20261208t182711z-f06acb`: the page's write, then the gallery and
 * profile-cards `source_edit` arguments, as the model sent them.
 */
const REPLAY = JSON.parse(
  readFileSync(
    new URL("./fixtures/partial-component-preview/replay-replace-calls.json", import.meta.url),
    "utf8",
  ),
) as { readonly write: string } & Record<
  "gallery" | "profiles",
  { metadata: unknown; files: [{ path: string; replacements: Replacement[] }] }
>;
/** A replay call's arguments on `path`, with `fields` first. */
const replayArguments = (
  name: "gallery" | "profiles",
  path = PATH,
  fields: object = {},
  replacements = REPLAY[name].files[0].replacements,
) =>
  JSON.stringify({
    ...fields,
    ...REPLAY[name],
    files: [{ kind: "replace", path, replacements }],
  });
/** `file` with each replacement's one match replaced, in order. */
const replacedAll = (file: string, replacements: readonly Replacement[]) =>
  replacements.reduce((text, { oldText, newText }) => {
    expect(text.split(oldText)).toHaveLength(2);
    return text.replace(oldText, () => newText);
  }, file);

describe("a streaming source_edit replace paints its closed replacements and its open newText", () => {
  /**
   * Saves `saved` at `PATH`, then streams `text` in `size`-character deltas, the last newText's
   * closing quote apart, preparing each. Returns what painted while the call was open, then closes it.
   */
  async function streamed(
    saved: string,
    text: string,
    size: number,
    toolName: "source_edit" | "apply_patch" = "source_edit",
  ) {
    const h = await harness(true);
    const save = await h.coordinator.mutate({
      invocationId: context(60).invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files: [{ kind: "write", path: PATH, source: saved }] },
    });
    expect(save.status, JSON.stringify(save)).toBe("saved");
    const call = context(61);
    await h.previews.event(call, { phase: "start", toolName }, scope);
    const close = text.lastIndexOf('"');
    for (let at = 0; at < close; at += size) {
      await h.previews.event(call, {
        phase: "delta",
        delta: text.slice(at, Math.min(at + size, close)),
      });
      await h.previews.idle();
    }
    const whileOpen = h.deliver.mock.calls.map(([preview]) => preview);
    await h.previews.event(call, { phase: "delta", delta: text.slice(close) });
    await h.previews.idle();
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(h.revert).not.toHaveBeenCalled();
    const final = h.deliver.mock.calls.at(-1)![0];
    expect(final.projection).toBeUndefined();
    await h.previews.event(call, { phase: "cancel" });
    return { whileOpen, final: final.candidate!.files[0]!.source, files: final.candidate!.files };
  }
  /** The fixed text a replacement's splice keeps before and after the streamed text. */
  const around = (file: string, { oldText }: Replacement, c: number) => {
    const m = file.indexOf(oldText);
    return {
      before: file.slice(0, m) + oldText.slice(0, c),
      after: oldText.slice(c) + file.slice(m + oldText.length),
    };
  };
  /** Each projected paint's streamed text between `before` and `after`, checking both are kept. */
  const inserted = (
    previews: readonly SourceTargetPreviewDeliveryV1[],
    { before, after }: { before: string; after: string },
  ) =>
    previews.map(({ candidate }) => {
      const source = candidate!.files[0]!.source;
      expect(source.startsWith(before) && source.endsWith(after)).toBe(true);
      return source.slice(before.length, source.length - after.length);
    });

  it("grows the gallery section above the footer before the call closes, ending at the saved result", async () => {
    const [gallery] = REPLAY.gallery.files[0].replacements;
    const result = replacedAll(REPLAY.write, [gallery!]);
    const { whileOpen, final } = await streamed(REPLAY.write, replayArguments("gallery"), 240);
    // Every paint while the call is open is a projection of the newText, a whole module.
    expect(whileOpen.length).toBeGreaterThan(5);
    for (const preview of whileOpen)
      expect(preview.projection).toMatchObject({ destination: `replace:0:${PATH}:0` });
    // c = 6, the indentation: the section grows between the text before the footer and the footer.
    const sections = inserted(whileOpen, around(REPLAY.write, gallery!, 6));
    for (const section of sections)
      expect(section).toMatch(/^<section id="gallery"[^]*<\/section>/u);
    expect(new Set(sections.map((section) => section.length)).size).toBe(sections.length);
    // The last holds the whole newText, less its repeat of the footer: the saved result.
    expect(whileOpen.at(-1)!.candidate!.files[0]!.source).toBe(result);
    expect(final).toBe(result);
  });

  it.each(["ordered", "original"] as const)(
    "paints each closed profile card and each card's growing list in %s mode",
    async (mode) => {
      const saved = replacedAll(REPLAY.write, REPLAY.gallery.files[0].replacements);
      const replacements = REPLAY.profiles.files[0].replacements;
      const { whileOpen, final } = await streamed(
        saved,
        replayArguments("profiles", PATH, { mode }),
        80,
      );
      // Step 1: a candidate of the closed replacements as each closes (the last closes the call).
      const closed = whileOpen.filter((preview) => preview.projection === undefined);
      expect(closed.map(({ candidate }) => candidate!.files[0]!.source)).toEqual([
        replacedAll(saved, replacements.slice(0, 1)),
        replacedAll(saved, replacements.slice(0, 2)),
      ]);
      // Step 2: each card's list grows after its paragraph, inside its card, with the earlier
      // cards' lists in place.
      replacements.forEach((replacement, index) => {
        const lists = whileOpen.filter(
          (preview) => preview.projection?.destination === `replace:0:${PATH}:${index}`,
        );
        expect(lists.length, `card ${index}`).toBeGreaterThan(2);
        const file = replacedAll(saved, replacements.slice(0, index));
        const c = replacement.oldText.indexOf("</article>");
        for (const list of inserted(lists, around(file, replacement, c)))
          expect(list).toMatch(/^<dl [^]*<\/dl>$/u);
      });
      expect(final).toBe(replacedAll(saved, replacements));
    },
  );

  describe("sent as apply_patch hunks", () => {
    const lines = (text: string, sign: string) =>
      text
        .split("\n")
        .map((line) => `${sign}${line}\n`)
        .join("");
    /** The one line of `file` that holds `text`, with its line break. */
    const lineOf = (file: string, text: string) =>
      `${file.split("\n").find((line) => line.includes(text))!}\n`;
    const patchOf = (sections: string, mode = "") =>
      JSON.stringify({ patch: `*** Begin Patch\n${mode}${sections}*** End Patch\n` });
    /** The profile replacements as whole-line hunks of `saved`: the old line removed, the new added. */
    const cardsOf = (saved: string) =>
      REPLAY.profiles.files[0].replacements.map(({ oldText, newText }) => {
        const line = lineOf(saved, oldText);
        return { oldText: line, newText: line.replace(oldText, () => newText) };
      });

    it("grows the gallery section after the line above the footer, ending at the saved result", async () => {
      const [gallery] = REPLAY.gallery.files[0].replacements;
      const result = replacedAll(REPLAY.write, [gallery!]);
      const footer = lineOf(REPLAY.write, gallery!.oldText);
      const at = REPLAY.write.indexOf(footer);
      const above = REPLAY.write.slice(REPLAY.write.lastIndexOf("\n", at - 2) + 1, at);
      const section = gallery!.newText.slice(0, -gallery!.oldText.length - 1);
      const hunk = `@@\n ${above}${lines(section, "+")} ${footer}`;
      const { whileOpen, final } = await streamed(
        REPLAY.write,
        patchOf(`*** Update File: ${PATH}\n${hunk}`),
        240,
        "apply_patch",
      );
      const runs = whileOpen.filter((preview) => preview.projection !== undefined);
      expect(runs.length).toBeGreaterThan(5);
      for (const preview of runs)
        expect(preview.projection).toMatchObject({ destination: `patch:0:${PATH}:0` });
      // c = the old side, a line ending in `>`: the section grows between it and the footer.
      const sections = inserted(
        runs,
        around(REPLAY.write, { oldText: above, newText: "" }, above.length),
      );
      for (const grown of sections)
        expect(grown).toMatch(/^ {6}<section id="gallery"[^]*<\/section>/u);
      expect(new Set(sections.map((grown) => grown.length)).size).toBe(sections.length);
      // The hunk closing paints the saved result through the patch adapter.
      expect(
        whileOpen
          .filter((preview) => preview.projection === undefined)
          .map(({ candidate }) => candidate!.files[0]!.source),
      ).toEqual([result]);
      expect(final).toBe(result);
    });

    it.each(["ordered", "original"] as const)(
      "paints each closed profile hunk and each card's new line growing after its old one in %s mode",
      async (mode) => {
        const saved = replacedAll(REPLAY.write, REPLAY.gallery.files[0].replacements);
        const replacements = REPLAY.profiles.files[0].replacements;
        const cards = cardsOf(saved);
        const hunks = cards.map(({ oldText, newText }) => `@@\n-${oldText}+${newText}`).join("");
        const { whileOpen, final } = await streamed(
          saved,
          patchOf(
            `*** Update File: ${PATH}\n${hunks}`,
            mode === "original" ? "*** Mode: original\n" : "",
          ),
          80,
          "apply_patch",
        );
        // Step 1: each hunk paints through the patch adapter as it closes, the last at End Patch.
        const closed = whileOpen.filter((preview) => preview.projection === undefined);
        expect(closed.map(({ candidate }) => candidate!.files[0]!.source)).toEqual(
          [1, 2, 3].map((count) => replacedAll(saved, replacements.slice(0, count))),
        );
        // Each card's new line grows after its old one, which stays until the hunk closes. The
        // patch adapter's candidates in between do not stop the next hunk's run.
        cards.forEach((card, index) => {
          const runs = whileOpen.filter(
            (preview) => preview.projection?.destination === `patch:${index}:${PATH}:0`,
          );
          expect(runs.length, `card ${index}`).toBeGreaterThan(2);
          const file = replacedAll(saved, replacements.slice(0, index));
          for (const run of inserted(runs, around(file, card, card.oldText.length)))
            expect(run).toMatch(/^ {8}<article>/u);
        });
        expect(final).toBe(replacedAll(saved, replacements));
      },
    );

    it("paints a closed hunk the source_edit adapter would read otherwise, sent with the next section's text", async () => {
      // `  }` matches twice: the patch adapter takes the first, a source_edit replace refuses.
      const saved =
        "export const a = [\n  {\n    a: 1\n  }\n];\nexport const b = [\n  {\n    b: 2\n  }\n];\n";
      const edited = saved.replace("  }\n", "  },\n");
      const text = patchOf(
        `*** Update File: ${PATH}\n@@\n-  }\n+  },\n*** Add File: karst-programs/demo/Card.tsx\n+export function Card() { return <p>Card</p>; }\n`,
      );
      // The first delta closes the hunk and opens the Add File body.
      const { whileOpen, files } = await streamed(
        saved,
        text,
        text.indexOf("<p>Card"),
        "apply_patch",
      );
      expect(whileOpen[0]!.candidate!.files.map(({ path, source }) => ({ path, source }))).toEqual([
        { path: PATH, source: edited },
      ]);
      expect(files.find((file) => file.path === PATH)?.source).toBe(edited);
    });

    it("streams an Add File body as a write, the hunk closed before it as a source_edit entry", async () => {
      const saved = replacedAll(REPLAY.write, REPLAY.gallery.files[0].replacements);
      const [card] = cardsOf(saved);
      const added = "karst-programs/demo/Gallery.tsx";
      const section = REPLAY.gallery.files[0].replacements[0]!.newText.split("\n").slice(0, -1);
      const source = `export function Gallery() {\n  return (\n${section.join("\n")}\n  );\n}\n`;
      const { whileOpen, files } = await streamed(
        saved,
        patchOf(
          `*** Update File: ${PATH}\n@@\n-${card!.oldText}+${card!.newText}*** Add File: ${added}\n${lines(source.slice(0, -1), "+")}`,
        ),
        120,
        "apply_patch",
      );
      const cardSaved = replacedAll(saved, REPLAY.profiles.files[0].replacements.slice(0, 1));
      // The hunk's run streams too; the body's paints follow its closing.
      const writes = whileOpen.filter((preview) =>
        preview.projection?.destination.startsWith("patch-add:"),
      );
      expect(writes.length).toBeGreaterThan(2);
      for (const preview of writes) {
        expect(preview.projection).toMatchObject({ destination: `patch-add:1:${added}` });
        const file = (path: string) =>
          preview.candidate!.files.find((at) => at.path === path)?.source;
        // The closed hunk as a source_edit replace, then the growing body.
        expect(file(PATH)).toBe(cardSaved);
        expect(file(added)).toMatch(
          /^export function Gallery\(\) \{\n {2}return \(\n {6}<section/u,
        );
      }
      expect(files.find((at) => at.path === added)?.source).toBe(source);
      expect(files.find((at) => at.path === PATH)?.source).toBe(cardSaved);
    });
  });
});

/**
 * Previews over a scripted coordinator whose working files are `files`: a step whose projection
 * shows nothing is unchanged, any other prepares and paints its request's files. `steps` records
 * each step's request, and whether it was a projection (keyless); `hold` holds each preparation until the
 * function it returns is called.
 */
function projectingHarness(files: readonly { path: string; source: string }[]) {
  const steps: { projection: boolean; request: unknown }[] = [];
  let gate: Promise<void> | undefined;
  const coordinator = {
    async withPreparedCandidate(
      request: { request: unknown; project?: (input: unknown) => unknown },
      consume: (value: unknown) => Promise<unknown>,
      step: { readonly key?: unknown },
    ) {
      await gate;
      const projected =
        request.project === undefined
          ? request.request
          : await request.project({
              basis: projectBasis,
              files,
              draft: { generation: 0, dirty: false },
              execution: {
                admissionConfiguration: {
                  defaultExecutor: { client: "interpreter", server: "esm" },
                  interpreterProfile: "relaxed",
                  ssr: false,
                  candidateDiscoveryMode: "nf",
                },
                programProfile: null,
                modules: [],
              },
            });
      // A projection has no key; a closed entry's candidate has one, read once it projected.
      steps.push({ projection: step.key === undefined, request: projected });
      if (projected === undefined)
        return consume({ kind: "result", result: { status: "unchanged", diagnostics: [] } });
      return consume({
        kind: "prepared",
        basis: projectBasis,
        draft: { generation: 0, dirty: false, invalidated: false },
        candidate: { basis: projectBasis, files: (projected as { files: unknown }).files },
        plan: {},
        confirmation: null,
        shape: async () => ({ kind: "unchanged" }),
        isCurrent: async () => true,
      });
    },
    get session() {
      return scripted(this.withPreparedCandidate);
    },
  };
  const deliver = vi.fn(async (_preview: SourceTargetPreviewDeliveryV1) => undefined);
  const revert = vi.fn(async () => undefined);
  const diagnostic = vi.fn();
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter: {}, coordinator }) as never,
    partialComponentPreviews: true,
    deliver,
    revert,
    diagnostic,
  });
  const call = context(62);
  /** Streams `text` in `size`-character deltas, preparing each. */
  const stream = async (text: string, size: number) => {
    await previews.event(call, { phase: "start", toolName: "source_edit" });
    for (let at = 0; at < text.length; at += size) {
      await previews.event(call, { phase: "delta", delta: text.slice(at, at + size) });
      await previews.idle();
    }
  };
  const hold = () => {
    const held = deferred();
    gate = held.promise;
    return () => {
      gate = undefined;
      held.resolve();
    };
  };
  /** What painted: each paint's last file, a projection's source or a replace entry. */
  const painted = () =>
    deliver.mock.calls.map(([{ candidate, projection }]) => {
      const file = candidate!.files.at(-1) as { source?: string; replacements?: Replacement[] };
      return projection === undefined ? file.replacements : file.source;
    });
  return { previews, call, steps, deliver, revert, diagnostic, stream, hold, painted };
}

describe("a streaming source_edit replace's splice, composed from the closed replacements", () => {
  const PAGE = "src/routes/index.tsx";
  const SAVED =
    "export default function Page() {\n  return (\n    <main>\n      <p>One</p>\n      <p>Two</p>\n    </main>\n  );\n}\n";
  const args = (replacements: readonly Replacement[], mode = "ordered") =>
    JSON.stringify({
      target: { kind: "project" },
      mode,
      files: [{ kind: "replace", path: PAGE, replacements }],
    });
  const uno = { oldText: "<p>One</p>", newText: "<p>Uno</p><b>xy</b>" };
  const two = { oldText: "<p>Two</p>", newText: "<p>Two</p><i>Three</i>" };
  /** Delta texts of `args([uno, two])`: `uno` closing and `two`'s newText opening in one. */
  const text = args([uno, two]);
  const at = (part: string) => text.indexOf(part) + part.length;
  const opened = at('"newText":"<p>Tw');

  it.each([
    ["in one delta", [at("<b>x"), opened], false],
    [
      "in deltas queued while a step prepares",
      [at("<b>x"), at("</b>"), at('</b>"}'), opened],
      true,
    ],
  ])(
    "paints the closed replacement when the next one's newText opens %s",
    async (_, cuts, held) => {
      const h = projectingHarness([{ path: PAGE, source: SAVED }]);
      await h.previews.event(h.call, { phase: "start", toolName: "source_edit" });
      let from = 0;
      let release: (() => void) | undefined;
      for (const cut of cuts) {
        await h.previews.event(h.call, { phase: "delta", delta: text.slice(from, cut) });
        if (held && release === undefined) release = h.hold();
        from = cut;
      }
      release?.();
      await h.previews.idle();
      expect(h.painted().at(-1)).toEqual([uno]);
      await h.previews.event(h.call, { phase: "delta", delta: text.slice(from, at("</i>")) });
      await h.previews.idle();
      expect(h.painted().at(-1)).toBe(
        SAVED.replace(uno.oldText, uno.newText).replace(two.oldText, two.newText),
      );
      expect(h.diagnostic).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["in one delta, a word rewrite", { oldText: "Two", newText: "Deux" }, '"newText":"De', false],
    [
      "in one delta, markup still pending",
      { oldText: "<p>Two</p>", newText: '<p>Two</p><i class="x' },
      '<i class=\\"x',
      false,
    ],
    ["queued, a word rewrite", { oldText: "Two", newText: "Deux" }, '"newText":"De', true],
  ])(
    "paints the closed replacement when the next one's newText shows nothing %s",
    async (_, next, open, held) => {
      const text = args([uno, next]);
      const at = (part: string) => text.indexOf(part) + part.length;
      const h = projectingHarness([{ path: PAGE, source: SAVED }]);
      await h.previews.event(h.call, { phase: "start", toolName: "source_edit" });
      const release = held ? h.hold() : undefined;
      let from = 0;
      for (const cut of [at("<b>x"), ...(held ? [at('</b>"}')] : []), at(open)]) {
        await h.previews.event(h.call, { phase: "delta", delta: text.slice(from, cut) });
        if (!held) await h.previews.idle();
        from = cut;
      }
      release?.();
      await h.previews.idle();
      expect(h.painted().at(-1)).toEqual([uno]);
      await h.previews.event(h.call, {
        phase: "delta",
        delta: text.slice(from, text.lastIndexOf('"')),
      });
      await h.previews.idle();
      expect(h.painted().at(-1)).toEqual([uno]);
      expect(h.diagnostic).not.toHaveBeenCalled();
    },
  );

  it("offers no step while the newText repeats the old text it ends with", async () => {
    const edit = { oldText: "<p>Two</p>", newText: "<i>Three</i><p>Two</p>" };
    const text = args([edit]);
    const tail = text.indexOf("</i>") + "</i>".length;
    const h = projectingHarness([{ path: PAGE, source: SAVED }]);
    await h.previews.event(h.call, { phase: "start", toolName: "source_edit" });
    await h.previews.event(h.call, { phase: "delta", delta: text.slice(0, tail) });
    await h.previews.idle();
    const steps = h.steps.length;
    for (const char of text.slice(tail, text.lastIndexOf('"'))) {
      await h.previews.event(h.call, { phase: "delta", delta: char });
      await h.previews.idle();
    }
    expect(h.steps).toHaveLength(steps);
    expect(h.painted().at(-1)).toBe(SAVED.replace(edit.oldText, edit.newText));
  });

  it("grows a list inside a <For> callback's card before the replacement closes", async () => {
    const page = `import { For } from "solid-js";
export default function Page() {
  return (
    <main>
      <For each={[{ name: "Koi", size: "60 cm" }]}>
        {(fish) => (
          <article>
            <p>{fish.name}</p>
          </article>
        )}
      </For>
    </main>
  );
}
`;
    const edit = {
      oldText: "<p>{fish.name}</p>\n          </article>",
      newText:
        "<p>{fish.name}</p>\n            <dl><dt>Size</dt><dd>{fish.size}</dd></dl>\n          </article>",
    };
    const text = args([edit]);
    const h = projectingHarness([{ path: PAGE, source: page }]);
    await h.stream(text.slice(0, text.lastIndexOf("</article>")), 5);
    expect(h.diagnostic).not.toHaveBeenCalled();
    const spliced = h.painted().filter((paint) => typeof paint === "string");
    expect(spliced.length).toBeGreaterThan(2);
    for (const source of spliced) expect(source).toMatch(/<dl><dt>Size<\/dt>[^]*<\/dl>/u);
    expect(spliced.at(-1)).toBe(page.replace(edit.oldText, edit.newText));
  });

  it("leaves the target to the next call when the call ended before its closed replacement painted", async () => {
    // One delta closes the replace entry and opens a write whose header is invalid: the write's
    // projection ends the call, which must not offer its closed replacement afterwards.
    const text = JSON.stringify({
      target: { kind: "project" },
      files: [
        { kind: "replace", path: PAGE, replacements: [uno] },
        { kind: "write", path: "src/routes/other.tsx", source: '"use client" const x = 1;' },
      ],
    });
    const h = projectingHarness([{ path: PAGE, source: SAVED }]);
    await h.previews.event(h.call, { phase: "start", toolName: "source_edit" });
    await h.previews.event(h.call, {
      phase: "delta",
      delta: text.slice(0, text.indexOf("const x") + "const x".length),
    });
    await h.previews.idle();
    expect(h.revert).toHaveBeenCalledTimes(1);
    const next = context(99);
    const zwei = { oldText: "<p>Two</p>", newText: "<p>Zwei</p>" };
    await h.previews.event(next, { phase: "start", toolName: "source_edit" });
    await h.previews.event(next, { phase: "delta", delta: args([zwei]) });
    await h.previews.event(next, { phase: "arguments-end" });
    await h.previews.idle();
    expect(
      h.deliver.mock.calls.filter(([preview]) => preview.callId === next.invocationId),
    ).not.toEqual([]);
  });

  it("paints a closed hunk queued behind a step when the next hunk's anchor matches twice", async () => {
    const file = SAVED.replace("    </main>", "      <p>One</p>\n      <p>Three</p>\n    </main>");
    const patch =
      `*** Begin Patch\n*** Update File: ${PAGE}\n@@\n-      <p>Two</p>\n+      <p>Deux</p>\n` +
      "@@\n       <p>One</p>\n+      <p>New</p>\n       <p>Three</p>\n*** End Patch\n";
    const text = JSON.stringify({ target: { kind: "project" }, patch });
    const at = (part: string) => text.indexOf(part) + part.length;
    const h = projectingHarness([{ path: PAGE, source: file }]);
    await h.previews.event(h.call, { phase: "start", toolName: "apply_patch" });
    const release = h.hold();
    let from = 0;
    for (const cut of [at("Deux"), at("@@\\n       <p>One</p>\\n"), at("<p>Ne")]) {
      await h.previews.event(h.call, { phase: "delta", delta: text.slice(from, cut) });
      from = cut;
    }
    release();
    await h.previews.idle();
    // The first hunk's candidate, prepared by the patch adapter, paints; the second never splices.
    expect(h.deliver.mock.calls.map(([preview]) => preview.projection)).toEqual([undefined]);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it.each([
    ["a word rewritten", SAVED, { oldText: "<p>Two</p>", newText: "<p>Deux</p>" }],
    [
      "a word inserted mid-sentence",
      SAVED.replace("One", "Hello world"),
      { oldText: "Hello world", newText: "Hello there world" },
    ],
  ])("holds %s inside an element until it closes", async (_, file, edit) => {
    const h = projectingHarness([{ path: PAGE, source: file }]);
    await h.stream(args([edit]), 1);
    expect(h.diagnostic).not.toHaveBeenCalled();
    expect(h.revert).not.toHaveBeenCalled();
    // Inserted text would sit next to the old text it replaces: the first step that reads the
    // file finds so, later deltas offer none, and only step 1 paints, at the close.
    expect(h.steps.filter((step) => step.projection)).toHaveLength(1);
    expect(h.painted()).toEqual([[edit]]);
  });

  it("keeps text appended inside an element streaming", async () => {
    const edit = { oldText: "Two", newText: "Two and more" };
    const h = projectingHarness([{ path: PAGE, source: SAVED }]);
    await h.stream(args([edit]), 1);
    expect(h.diagnostic).not.toHaveBeenCalled();
    expect(h.steps.filter((step) => step.projection).length).toBeGreaterThan(5);
    // Its text waits for a boundary the received text never brings: step 1 paints at the close.
    expect(h.painted()).toEqual([[edit]]);
  });

  it("matches an ordered replacement in the text the earlier ones left, an original one in the saved file", async () => {
    const extra = { oldText: "<p>One</p>", newText: "<p>One</p><p>Extra</p>" };
    const more = { oldText: "<p>Extra</p>", newText: "<p>Extra</p><p>More</p>" };
    for (const mode of ["ordered", "original"]) {
      const h = projectingHarness([{ path: PAGE, source: SAVED }]);
      await h.stream(args([extra, more], mode).slice(0, -6), 3);
      const spliced = h.deliver.mock.calls.flatMap(([{ candidate, projection }]) =>
        projection?.destination.endsWith(":1") ? [candidate!.files[0]!.source] : [],
      );
      if (mode === "original") expect(spliced).toEqual([]);
      else
        expect(spliced.at(-1)).toBe(
          SAVED.replace("<p>One</p>", "<p>One</p><p>Extra</p><p>More</p>"),
        );
    }
  });

  it("maps an original-mode splice through a closed replacement after it", async () => {
    const two = { oldText: "<p>Two</p>", newText: "<p>Two!</p>" };
    const one = { oldText: "<p>One</p>", newText: "<p>One</p><p>Uno</p>" };
    const h = projectingHarness([{ path: PAGE, source: SAVED }]);
    await h.stream(args([two, one], "original").slice(0, -6), 3);
    expect(h.painted().at(-1)).toBe(
      SAVED.replace("<p>One</p>", one.newText).replace("<p>Two</p>", two.newText),
    );
  });
});

describe("a streaming source_edit replace whose open newText does not stream", () => {
  const PAGE = "src/routes/index.tsx";
  const saved = replacedAll(REPLAY.write, REPLAY.gallery.files[0].replacements);
  const [koi] = REPLAY.profiles.files[0].replacements;
  const head = { target: { kind: "project" } };

  it.each([
    [
      "an oldText that matches several times",
      PAGE,
      saved,
      { oldText: '<p class="mt-3 text-sm', newText: '<p class="mt-4 text-base' },
    ],
    [
      "a stylesheet's",
      "src/app.css",
      ".koi { color: red; }\n.pond { color: blue; }\n",
      {
        oldText: ".pond { color: blue; }",
        newText: ".pond { color: teal; }\n.reed { color: green; }",
      },
    ],
  ])("%s paints only as its replacements close", async (_, path, file, open) => {
    const first =
      path === PAGE
        ? koi!
        : { oldText: ".koi { color: red; }", newText: ".koi { color: orange; }" };
    const h = projectingHarness([{ path, source: file }]);
    await h.stream(replayArguments("profiles", path, head, [first, open]), 9);
    expect(h.diagnostic).not.toHaveBeenCalled();
    // The open newText never projects; the step-1 candidates paint as the replacements close.
    const paints = h.deliver.mock.calls.map(([preview]) => preview);
    expect(paints.filter((paint) => paint.projection?.destination.endsWith(":1"))).toEqual([]);
    expect(
      paints
        .filter((paint) => paint.projection === undefined)
        .map((paint) => paint.candidate!.files),
    ).toEqual([
      [{ kind: "replace", path, replacements: [first] }],
      [{ kind: "replace", path, replacements: [first, open] }],
    ]);
  });

  it("a newText that first closes the card it is inserted in holds, and never ends the call or logs", async () => {
    const paragraph = koi!.oldText.slice(0, koi!.oldText.indexOf("</article>"));
    const open = { oldText: paragraph, newText: "</article><article><p>Spotted koi</p>" };
    const h = projectingHarness([{ path: PAGE, source: saved }]);
    await h.stream(replayArguments("profiles", PAGE, head, [open]), 5);
    expect(h.diagnostic).not.toHaveBeenCalled();
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.steps.filter((step) => step.projection).length).toBeGreaterThan(1);
    expect(h.deliver.mock.calls.map(([preview]) => preview.projection)).toEqual([undefined]);
  });

  it("a mode arriving after its newText streamed ends the preview, as for a write", async () => {
    const h = projectingHarness([{ path: PAGE, source: saved }]);
    const text = replayArguments("profiles", PAGE, head, [koi!]);
    await h.stream(text.slice(0, -1), 40);
    const painted = h.deliver.mock.calls.length;
    expect(painted).toBeGreaterThan(1);
    await h.previews.event(h.call, { phase: "delta", delta: ',"mode":"ordered"}' });
    await h.previews.idle();
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.deliver).toHaveBeenCalledTimes(painted);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });
});

describe("unfinished-component preview eligibility reads the client executor", () => {
  /** The request the preview projects for `source` under `defaultExecutor`; undefined when it is not eligible. */
  async function projected(
    defaultExecutor: { client: "esm" | "interpreter"; server: "esm" | "interpreter" },
    source: string,
    head = '{"target":{"kind":"project"},',
  ): Promise<unknown> {
    const execution = {
      admissionConfiguration: {
        defaultExecutor,
        interpreterProfile: "relaxed",
        ssr: false,
        candidateDiscoveryMode: "nf",
      },
      programProfile: null,
      modules: [],
    };
    let result: unknown = "not-called";
    const coordinator = {
      async withPreparedCandidate(
        request: { project?: (input: unknown) => unknown },
        consume: (value: unknown) => Promise<unknown>,
      ) {
        result = await request.project?.({
          basis: { kind: "project", snapshot: null },
          files: [],
          draft: { generation: 0, dirty: false },
          execution,
        });
        return consume({ kind: "result", result: {} });
      },
      get session() {
        return scripted(this.withPreparedCandidate);
      },
    };
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter: {}, coordinator }) as never,
      partialComponentPreviews: true,
      deliver: async () => undefined,
      revert: async () => undefined,
    });
    const call = context(31);
    await previews.event(call, { phase: "start", toolName: "source_edit" });
    await previews.event(call, {
      phase: "delta",
      delta:
        head +
        '"files":[{"kind":"write","path":"src/app.tsx","source":' +
        JSON.stringify(source).slice(0, -1),
    });
    await previews.idle();
    await previews.event(call, { phase: "cancel" });
    return result;
  }
  const prefix = (directive: string) =>
    `${directive}export default function App() { const title = "Tasks"; return <main><h1>{title}</h1><input title="`;

  it("admits a module the client interprets under { client: interpreter, server: esm }", async () => {
    expect(await projected({ client: "interpreter", server: "esm" }, prefix(""))).toMatchObject({
      files: [{ path: "src/app.tsx", source: expect.stringContaining("<h1>{title}</h1>") }],
    });
  });
  it("projects a project conversation's call that omits target as the project", async () => {
    expect(
      await projected({ client: "interpreter", server: "esm" }, prefix(""), "{"),
    ).toMatchObject({
      files: [{ path: "src/app.tsx", source: expect.stringContaining("<h1>{title}</h1>") }],
    });
  });
  it('withholds a "use esm" module under the split default, which both hosts run compiled', async () => {
    expect(
      await projected({ client: "interpreter", server: "esm" }, prefix('"use esm";\n')),
    ).toBeUndefined();
  });
});

/**
 * A program whose Card renders a `<footer>`, over an adapter whose admission is scripted as
 * `removals: true` decides it: a candidate whose Card no longer renders the footer removes an
 * authored object, so its save asks for confirmation. `asked` lists each such candidate's source.
 */
async function removalsHarness(partialComponentPreviews: boolean, shown = true) {
  const h = await harness(partialComponentPreviews);
  const confirmation = {
    assessmentId: `aa2_b3:${"1".repeat(32)}` as const,
    reasons: ["removes-authored-objects"],
  };
  /** The footer element the removal takes, as its subject. */
  const footer = {
    reason: "removes-authored-objects",
    key: `[3,"${PATH}","element","Card","footer"]`,
    label: { kind: "element" as const, path: PATH, name: "Card", site: "footer" },
  };
  const asking = new Set<string>();
  const consented = new Set<string>();
  const asked: string[] = [];
  const preparations: Array<readonly string[]> = [];
  const id = (plan: unknown) => (plan as { preparationId: string }).preparationId;
  const adapter: SourceTargetAdapterV1 = {
    ...h.adapter,
    async prepare(candidate) {
      preparations.push(candidate.files.map((file) => file.path));
      const prepared = await h.adapter.prepare(candidate);
      const card = candidate.files.find((file) => file.path === PATH)!.source;
      if (prepared.kind === "prepared" && !card.includes("<footer>")) {
        asking.add(id(prepared.plan));
        asked.push(card);
      }
      return prepared;
    },
    confirmationForPlan: (plan) => (asking.has(id(plan)) ? confirmation : null),
    confirmationCoverage: (plan) =>
      asking.has(id(plan)) ? { ...confirmation, subjects: [footer] } : undefined,
    // A consent the save carries approves its plan.
    confirmationPlan(plan) {
      consented.add(id(plan));
      return plan;
    },
    async save(plan) {
      return asking.has(id(plan)) && !consented.has(id(plan))
        ? {
            kind: "confirmation-required",
            confirmation: { operationId: context(0).invocationId, ...confirmation },
          }
        : h.adapter.save(plan);
    },
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: h.backing,
  });
  const created = await coordinator.mutate({
    invocationId: context(60).invocationId,
    attachmentKey: "session-a",
    adapter: SOURCE_EDIT_ADAPTER_V2,
    request: {
      files: [
        {
          kind: "write",
          path: PATH,
          source:
            "export function Card() { return <main><h1>Title</h1><footer>End</footer></main>; }\n",
        },
      ],
    },
  });
  expect(created.status, JSON.stringify(created)).toBe("saved");
  preparations.length = 0;
  const ask = vi.fn(
    (_call: SourceTargetPreviewCallRefV1, _question: SourceTargetPreviewQuestionV1) =>
      Promise.resolve(shown),
  );
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter, coordinator }),
    partialComponentPreviews,
    deliver: h.deliver,
    revert: h.revert,
    diagnostic: h.diagnostic,
    ask,
  });
  /** Starts `call` and sends `pieces`, waiting for the coordinator after each. */
  const stream = async (call: ToolInvocationContextV1, pieces: readonly string[]) => {
    await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
    for (const delta of pieces) {
      await previews.event(call, { phase: "delta", delta });
      await previews.idle();
    }
  };
  const painted = () => h.deliver.mock.calls.map(([preview]) => preview.candidate!.files);
  return {
    ...h,
    coordinator,
    previews,
    asked,
    preparations,
    confirmation,
    footer,
    ask,
    stream,
    painted,
  };
}

describe("a source call holds on a confirmation its save would ask for, and asks", () => {
  it("a source candidate whose save needs confirmation is not delivered and asks; a later one prepares without painting; yes paints the newest; the save carries the consent", async () => {
    const h = await removalsHarness(false);
    const other = (name: string) => ({
      kind: "write",
      path: `karst-programs/demo/${name}.tsx`,
      source: `export function ${name}() { return <p>${name}</p>; }\n`,
    });
    const removal = {
      kind: "replace",
      path: PATH,
      replacements: [{ oldText: "<footer>End</footer>", newText: "" }],
    };
    const files = [other("Extra"), removal, other("Third")];
    const call = context(61);
    const counts = await counted(() =>
      h.stream(call, [
        '{"files":[' + JSON.stringify(files[0]),
        "," + JSON.stringify(files[1]),
        "," + JSON.stringify(files[2]),
        "]}",
      ]),
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
    // The first entry paints; the second removes the footer, holds and asks; the third prepares
    // and holds on the same question. The closed list after it yields no other candidate.
    const third = "karst-programs/demo/Third.tsx";
    expect(h.preparations.map((paths) => paths.includes(third))).toEqual([false, false, true]);
    expect(h.painted()).toHaveLength(1);
    expect(h.painted()[0]!.map((file) => file.path)).toContain("karst-programs/demo/Extra.tsx");
    expect(h.asked).toHaveLength(2);
    expect(counts["project-service.preview.held.confirmation"]).toBe(2);
    expect(h.ask).toHaveBeenCalledTimes(1);
    const [, question] = h.ask.mock.calls[0]!;
    expect(question.admission).toEqual({
      reasons: h.confirmation.reasons,
      allowed: [],
      asked: [h.footer.label],
      more: 0,
      total: 1,
    });
    expect(h.previews.answer("session-a", question.questionId, { consent: true })).toBeUndefined();
    await h.previews.idle();
    expect(h.painted()).toHaveLength(2);
    expect(h.painted()[1]!.map((file) => file.path)).toContain(third);
    expect(h.painted()[1]!.find((file) => file.path === PATH)!.source).not.toContain("<footer>");
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.revert).not.toHaveBeenCalled();
    // The save reads the consent from the call's session and asks nothing; settling the call
    // reverts what painted.
    const saved = await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({
      status: "saved",
      diagnostics: [
        { code: "KST_PREVIEW_ANSWERS_AT_SAVE", repair: { params: { reason: "applied" } } },
      ],
    });
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("a streamed rewrite of a component, with removals on, neither stops the call nor holds while its projections show apparent removals; the complete file paints when it removes nothing and holds when it removes", async () => {
    const h = await removalsHarness(true);
    const write = (source: string) =>
      '{"files":[{"kind":"write","path":' +
      JSON.stringify(PATH) +
      ',"source":' +
      JSON.stringify(source).slice(0, -1);
    const kept =
      "export function Card() { return <main><h1>New</h1><p>More</p><footer>End</footer></main>; }\n";
    const keeping = context(62);
    let counts = await counted(() =>
      h.stream(keeping, [
        write(kept.slice(0, kept.indexOf("<p>"))),
        "<p>More</p>",
        JSON.stringify(kept.slice(kept.indexOf("<footer>"))).slice(1) + "}]}",
      ]),
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
    // Each projection holds only the regions received so far: its footer seems removed, and it is skipped.
    expect(h.asked.length).toBeGreaterThan(0);
    expect(h.asked.every((source) => source.includes("<h1>New</h1>"))).toBe(true);
    expect(h.painted()).toHaveLength(1);
    expect(h.deliver.mock.calls[0]![0].projection).toBeUndefined();
    expect(h.painted()[0]![0]!.source).toBe(kept);
    expect(counts["project-service.preview.held.confirmation"]).toBeUndefined();
    await h.previews.event(keeping, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);

    const removed = "export function Card() { return <main><h1>Gone</h1></main>; }\n";
    const removing = context(63);
    const before = h.asked.length;
    counts = await counted(() =>
      h.stream(removing, [
        write(removed.slice(0, removed.indexOf("</main>"))),
        JSON.stringify(removed.slice(removed.indexOf("</main>"))).slice(1) + "}]}",
      ]),
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
    // The projection is skipped and the complete file holds: nothing paints.
    expect(h.asked.length).toBeGreaterThan(before + 1);
    expect(h.asked.at(-1)).toBe(removed);
    expect(h.painted()).toHaveLength(1);
    expect(counts["project-service.preview.held.confirmation"]).toBe(1);
    expect(h.revert).toHaveBeenCalledTimes(1);
    await h.previews.event(removing, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(2);
  });
});

describe("a source call whose question cannot be shown", () => {
  it("stops at the candidate that needs confirmation, as before questions; the save asks", async () => {
    const h = await removalsHarness(false, false);
    const other = (name: string) => ({
      kind: "write",
      path: `karst-programs/demo/${name}.tsx`,
      source: `export function ${name}() { return <p>${name}</p>; }\n`,
    });
    const files = [
      other("Extra"),
      {
        kind: "replace",
        path: PATH,
        replacements: [{ oldText: "<footer>End</footer>", newText: "" }],
      },
      other("Third"),
    ];
    const call = context(66);
    const counts = await counted(() =>
      h.stream(call, [
        '{"files":[' + JSON.stringify(files[0]),
        "," + JSON.stringify(files[1]),
        "," + JSON.stringify(files[2]),
        "]}",
      ]),
    );
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.preparations).toHaveLength(2);
    expect(h.painted()).toHaveLength(1);
    expect(counts["project-service.preview.held.confirmation"]).toBe(1);
    const saved = await h.coordinator.mutate({
      invocationId: call.invocationId,
      attachmentKey: "session-a",
      adapter: SOURCE_EDIT_ADAPTER_V2,
      request: { files },
    });
    expect(saved).toMatchObject({ status: "confirmation-required" });
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });
});

describe("a source call's projection after a consent", () => {
  it("paints once the person allowed every removal it shows, and is skipped unasked before", async () => {
    const h = await removalsHarness(true);
    const removed = "export function Card() { return <main><h1>Title</h1></main>; }\n";
    const other = "karst-programs/demo/Other.tsx";
    const open = (source: string) =>
      ',{"kind":"write","path":' +
      JSON.stringify(other) +
      ',"source":' +
      JSON.stringify(source).slice(0, -1);
    const call = context(65);
    await h.stream(call, [
      '{"files":[' + JSON.stringify({ kind: "write", path: PATH, source: removed }),
      open("export function Other() { return <main><p>One</p>"),
    ]);
    expect(h.diagnostic.mock.calls).toEqual([]);
    // The complete removal asks; the projection after it shows the removal too and is skipped.
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.painted()).toHaveLength(0);
    const [, question] = h.ask.mock.calls[0]!;
    expect(h.previews.answer("session-a", question.questionId, { consent: true })).toBeUndefined();
    await h.previews.idle();
    // The newest candidate is that projection: it paints on the answer, with no further delta.
    expect(h.diagnostic.mock.calls).toEqual([]);
    expect(h.painted()).toHaveLength(1);
    expect(h.deliver.mock.calls[0]![0].projection).toBeDefined();
    expect(h.painted()[0]!.map((file) => file.path)).toEqual([PATH, other]);
    await h.previews.event(call, { phase: "delta", delta: "<p>Two</p>" });
    await h.previews.idle();
    expect(h.painted()).toHaveLength(2);
    expect(h.deliver.mock.calls[1]![0].projection).toBeDefined();
    expect(h.ask).toHaveBeenCalledTimes(1);
    await h.previews.event(call, { phase: "settled" });
  });
});

describe("a source call skips a candidate whose data shape change holds", () => {
  it("a held candidate is not delivered and does not stop the call; a later one prepares and paints", async () => {
    const h = await harness();
    const held = {
      kind: "held" as const,
      reason: "shape-question" as const,
      renameQuestions: [],
      misfits: [],
    };
    const shapes: Array<string> = [];
    // Scripted: a candidate holding Second.tsx without Third.tsx asks a rename question.
    const holds = new Set<string>();
    const id = (plan: unknown) => (plan as { preparationId: string }).preparationId;
    const adapter: SourceTargetAdapterV1 = {
      ...h.adapter,
      async prepare(candidate) {
        const prepared = await h.adapter.prepare(candidate);
        const paths = candidate.files.map((file) => file.path);
        if (
          prepared.kind === "prepared" &&
          paths.includes("karst-programs/demo/Second.tsx") &&
          !paths.includes("karst-programs/demo/Third.tsx")
        )
          holds.add(id(prepared.plan));
        return prepared;
      },
      async previewShape(plan, _given, memo) {
        expect(memo).toBeInstanceOf(Map);
        shapes.push(id(plan));
        return holds.has(id(plan)) ? held : { kind: "unchanged" };
      },
    };
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target,
      adapter,
      backing: h.backing,
    });
    const previews = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => ({ adapter, coordinator }),
      deliver: h.deliver,
      revert: h.revert,
      diagnostic: h.diagnostic,
    });
    const file = (name: string) => ({
      kind: "write",
      path: `karst-programs/demo/${name}.tsx`,
      source: `export function ${name}() { return <p>${name}</p>; }\n`,
    });
    const call = context(64);
    const counts = await counted(async () => {
      await previews.event(call, { phase: "start", toolName: "source_edit" }, scope);
      for (const delta of [
        '{"files":[' + JSON.stringify(file("First")),
        "," + JSON.stringify(file("Second")),
        "," + JSON.stringify(file("Third")),
        "]}",
      ]) {
        await previews.event(call, { phase: "delta", delta });
        await previews.idle();
      }
    });
    expect(h.diagnostic.mock.calls).toEqual([]);
    const painted = h.deliver.mock.calls.map(([preview]) =>
      preview.candidate!.files.map((row) => row.path),
    );
    // The candidate holding Second alone is held; the call goes on and the complete one paints.
    expect(painted.some((paths) => paths.includes("karst-programs/demo/Second.tsx"))).toBe(true);
    expect(
      painted.every(
        (paths) =>
          !paths.includes("karst-programs/demo/Second.tsx") ||
          paths.includes("karst-programs/demo/Third.tsx"),
      ),
    ).toBe(true);
    expect(h.deliver.mock.calls.every(([preview]) => preview.shape.kind === "unchanged")).toBe(
      true,
    );
    expect(counts["project-service.preview.held.shape-question"]).toBe(1);
    expect(shapes.length).toBeGreaterThan(painted.length);
    expect(h.revert).not.toHaveBeenCalled();
  });
});

/** A client-only node edit; the decoder owns it as the tool would, and the scripted coordinator plans it. */
const heading = (n: number) => ({
  kind: "jsx.content.set",
  target: `heading-${n}`,
  content: { kind: "text", text: `Heading ${n}` },
});
/** A call's argument text cut so that each piece but the last closes one more entry. */
function entryPieces(operations: readonly unknown[], head = "{", tail = ""): string[] {
  return operations
    .map(
      (operation, index) =>
        (index === 0 ? head + '"operations":[' : ",") + JSON.stringify(operation),
    )
    .concat(["]" + tail + "}"]);
}
const projectBasis = { kind: "project" as const, snapshot: { fixture: true } as never };
const refusal = (code: string, params: Record<string, unknown>) => ({
  kind: "result" as const,
  result: {
    revision: 1,
    target: { kind: "project" },
    basis: projectBasis,
    status: "refused",
    draft: { generation: 0, dirty: false, invalidated: false },
    diagnostics: [{ code, fault: "user", message: code, repair: { id: "fixture", params } }],
  },
});
type Prefix =
  | ReturnType<typeof refusal>
  | {
      kind: "prepared";
      confirmation?: { assessmentId: string; reasons: string[]; subjects?: unknown[] };
      /** What the prefix's shape assessment answers, given the call's answers; `unchanged` by default. */
      shape?:
        | SourceTargetPreviewShapeV1
        | ((given: unknown) => SourceTargetPreviewShapeV1 | Promise<SourceTargetPreviewShapeV1>);
      current?: boolean;
      /** Only this many type errors refused it (the adapter's `typeErrors`). */
      typeErrors?: number;
      /** How the preparation wrote each module. */
      modules?: readonly SourceTargetModuleChangeV1[];
    }
  | { kind: "throw" };
/** What the preview coordinator counts (`preview.held.<reason>`) while `run` runs. */
async function counted(run: () => Promise<void>): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const holder = globalThis as { __karstWorkSinkV1?: unknown };
  holder.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => void (counts[name] = (counts[name] ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  try {
    await run();
  } finally {
    delete holder.__karstWorkSinkV1;
  }
  return counts;
}
/**
 * The coordinator over a scripted target coordinator: `outcome(n)` is what the prefix of `n`
 * entries prepares to; `gate(n)` holds that preparation (the target's queue) until it resolves.
 */
function applicationHarness(
  outcome: (count: number) => Prefix = () => ({ kind: "prepared" }),
  gate?: (count: number) => Promise<void> | undefined,
  /** Whether the call's card can show a question (`ask`'s answer), or Helm's pending answer. */
  shown: boolean | (() => Promise<boolean>) = true,
) {
  const requests: Array<{ operations: number; basis?: unknown; draftOnly?: boolean }> = [];
  /** The prefix sizes whose shape was assessed, the answers and the memo each was handed. */
  const assessed: Array<{ operations: number; given: unknown; memo: unknown }> = [];
  const ask = vi.fn(
    (_call: SourceTargetPreviewCallRefV1, _question: SourceTargetPreviewQuestionV1) =>
      typeof shown === "boolean" ? Promise.resolve(shown) : shown(),
  );
  const resolved = vi.fn((_call: SourceTargetPreviewCallRefV1, _id: string) => undefined);
  const typeErrors = vi.fn((_call: SourceTargetPreviewCallRefV1, _count: number) => undefined);
  const deliver = vi.fn(
    async (_preview: SourceTargetPreviewDeliveryV1): Promise<"held" | undefined> => undefined,
  );
  const revert = vi.fn(
    async (_target: unknown, _epoch: string, _untilRelease: boolean) => undefined,
  );
  const diagnostic = vi.fn();
  const turn = { draftOnly: false };
  const coordinator = {
    async withPreparedCandidate(
      request: {
        applicationWrite: { operations: readonly unknown[] };
        basis?: unknown;
        draftOnly?: boolean;
      },
      consume: (value: unknown) => Promise<unknown>,
    ) {
      const count = request.applicationWrite.operations.length;
      requests.push({
        operations: count,
        ...(request.basis === undefined ? {} : { basis: request.basis }),
        ...(request.draftOnly === undefined ? {} : { draftOnly: request.draftOnly }),
      });
      await gate?.(count);
      const prefix = outcome(count);
      if (prefix.kind === "throw") throw new TypeError("project source basis is malformed");
      if (prefix.kind === "result") return consume(prefix);
      return consume({
        kind: "prepared",
        basis: projectBasis,
        draft: { generation: 0, dirty: false, invalidated: false },
        plan: { prefix: count },
        confirmation: prefix.confirmation ?? null,
        shape: async (given: unknown, memo: unknown) => {
          assessed.push({ operations: count, given, memo });
          return typeof prefix.shape === "function"
            ? prefix.shape(given)
            : (prefix.shape ?? { kind: "unchanged" });
        },
        isCurrent: async () => prefix.current ?? true,
        ...(prefix.modules === undefined ? {} : { modules: prefix.modules }),
        ...(prefix.typeErrors === undefined
          ? {}
          : {
              typeErrors: Array.from({ length: prefix.typeErrors }, () => ({
                code: "KST_TYPE_ERROR",
                fault: "user",
                message: "Type 'string' is not assignable to type 'number'.",
              })),
            }),
      });
    },
    get session() {
      return scripted(this.withPreparedCandidate);
    },
  };
  /** The invocations whose session's close released what it kept. */
  const { released, opened } = scriptedOf(coordinator.withPreparedCandidate);
  /** The call's session: its answers, and the save's arrival. */
  const session = (call: ToolInvocationContextV1) => opened.get(call.invocationId);
  const arrive = (call: ToolInvocationContextV1) =>
    coordinator.session(call.attachment!.key!, call.invocationId).arrive();
  const previews = createSourceTargetPreviewsV1({
    catalogRecords: () => NO_CATALOG_RECORDS_V1,
    owner: () => ({ adapter: {}, coordinator }) as never,
    deliver,
    revert,
    diagnostic,
    draftOnly: () => turn.draftOnly,
    ask,
    resolved,
    typeErrors,
  });
  const delivered = () => deliver.mock.calls.map(([preview]) => preview.preparedPlan);
  /** Starts `call` and sends `pieces`, waiting for the coordinator after each. */
  const stream = async (call: ToolInvocationContextV1, pieces: readonly string[]) => {
    await previews.event(call, { phase: "start", toolName: "application_write" });
    for (const delta of pieces) {
      await previews.event(call, { phase: "delta", delta });
      await previews.idle();
    }
  };
  /** The questions asked, in order. */
  const questions = () => ask.mock.calls.map(([, question]) => question);
  return {
    previews,
    requests,
    assessed,
    deliver,
    revert,
    diagnostic,
    turn,
    delivered,
    stream,
    ask,
    resolved,
    typeErrors,
    questions,
    released,
    session,
    arrive,
  };
}

describe("an application_write call previews entry by entry", () => {
  it("prepares only on a closed entry and only the newest prefix after the one preparing, delivers both in order, and delivers the plan without a candidate", async () => {
    const first = deferred();
    const h = applicationHarness(undefined, (count) => (count === 1 ? first.promise : undefined));
    const call = context(41);
    const [one, two, three, end] = entryPieces([heading(1), heading(2), heading(3)]);
    await h.previews.event(call, { phase: "start", toolName: "application_write" });
    // An entry still arriving starts nothing.
    await h.previews.event(call, { phase: "delta", delta: one!.slice(0, -4) });
    expect(h.requests).toEqual([]);
    await h.previews.event(call, { phase: "delta", delta: one!.slice(-4) });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.requests).toEqual([{ operations: 1 }]);
    // Two entries close while the first prefix holds the queue: only the last is prepared next.
    await h.previews.event(call, { phase: "delta", delta: two! });
    await h.previews.event(call, { phase: "delta", delta: three! });
    first.resolve();
    await h.previews.idle();
    expect(h.requests.map((row) => row.operations)).toEqual([1, 3]);
    // The first prefix delivers though newer entries closed while it prepared; the newest follows.
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    expect(h.deliver.mock.calls[1]![0]).toEqual({
      epoch: expect.any(String),
      callId: call.invocationId,
      target: { kind: "project" },
      basis: projectBasis,
      preparedPlan: { prefix: 3 },
      shape: { kind: "unchanged" },
    });
    // The prefixes after the first keep the basis it prepared at.
    expect(h.requests[1]!.basis).toEqual(projectBasis);
    await h.previews.event(call, { phase: "delta", delta: end! });
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.idle();
    expect(h.requests).toHaveLength(2);
    expect(h.revert).not.toHaveBeenCalled();
    // The save landed: the release replaces the preview, and the settlement after it ends nothing more.
    await h.previews.saved({ kind: "project" });
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert.mock.calls).toEqual([
      [{ kind: "project" }, h.deliver.mock.calls[0]![0].epoch, true],
    ]);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("paints prefix after prefix while entries close faster than one prepares", async () => {
    // Each prefix's preparation holds until the next entry closes, as on a stream whose entries
    // arrive faster than a prefix prepares.
    let streaming = true;
    const waiting: (() => void)[] = [];
    const h = applicationHarness(undefined, () =>
      streaming ? new Promise<void>((resume) => waiting.push(resume)) : undefined,
    );
    const call = context(49);
    const pieces = entryPieces([1, 2, 3, 4, 5].map(heading));
    await h.previews.event(call, { phase: "start", toolName: "application_write" });
    for (const [index, piece] of pieces.entries()) {
      if (index === pieces.length - 1) streaming = false;
      await h.previews.event(call, { phase: "delta", delta: piece });
      for (const resume of waiting.splice(0)) resume();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await h.previews.idle();
    // Every prefix that started painted, in order, before the call's arguments closed.
    expect(h.delivered()).toEqual([1, 2, 3, 4, 5].map((prefix) => ({ prefix })));
    expect(h.diagnostic).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "cancel" });
  });

  it("skips a refused prefix, keeping what painted, and a later prefix paints; an entry's stale address is such a refusal", async () => {
    const h = applicationHarness((count) =>
      count === 2
        ? refusal("KST_SOURCE_TARGET_NOT_FOUND", { reason: "missing-target", index: 1 })
        : count === 3
          ? refusal("KST_SOURCE_TARGET_STALE", { reason: "unknown-roster", index: 2 })
          : { kind: "prepared" },
    );
    const call = context(42);
    await h.stream(call, entryPieces([1, 2, 3, 4].map(heading)).slice(0, 4));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3, 4]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 4 }]);
    expect(h.revert).not.toHaveBeenCalled();
    // The call is refused: its settlement reverts what showed.
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert.mock.calls).toEqual([
      [{ kind: "project" }, h.deliver.mock.calls[0]![0].epoch, false],
    ]);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("reports the type errors of the prefix it last painted when the count changes, 0 once a clean one paints", async () => {
    const h = applicationHarness((count) =>
      count === 4
        ? refusal("KST_SOURCE_TARGET_NOT_FOUND", { reason: "missing-target", index: 3 })
        : { kind: "prepared", ...(count < 4 ? { typeErrors: count === 3 ? 1 : 2 } : {}) },
    );
    // Delivery holds the third: nothing new painted.
    h.deliver.mockImplementation(async (preview) =>
      (preview.preparedPlan as { prefix: number }).prefix === 3 ? "held" : undefined,
    );
    const call = { ...context(43), toolCallId: "call-43" };
    await h.stream(call, entryPieces([1, 2, 3, 4, 5].map(heading)).slice(0, 5));
    expect(h.delivered()).toEqual([1, 2, 3, 5].map((prefix) => ({ prefix })));
    const ref = {
      attachmentKey: "session-a",
      invocationId: call.invocationId,
      epoch: h.deliver.mock.calls[0]![0].epoch,
      toolCallId: "call-43",
    };
    expect(h.typeErrors.mock.calls).toEqual([
      [ref, 2],
      [ref, 0],
    ]);
    await h.previews.event(call, { phase: "cancel" });
    expect(h.typeErrors).toHaveBeenCalledTimes(2);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("a call that ends with a type-error paint showing reports 0, once", async () => {
    const h = applicationHarness(() => ({ kind: "prepared", typeErrors: 2 }));
    const call = { ...context(44), toolCallId: "call-44" };
    await h.stream(call, entryPieces([heading(1)]).slice(0, 1));
    await h.previews.event(call, { phase: "cancel" });
    await h.previews.event(call, { phase: "settled" });
    expect(h.typeErrors.mock.calls.map(([, count]) => count)).toEqual([2, 0]);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("ends the call's preview when the basis moved or a save is unsettled (KST_SOURCE_TARGET_STALE naming no entry)", async () => {
    const h = applicationHarness((count) =>
      count === 2
        ? refusal("KST_SOURCE_TARGET_STALE", { reason: "expected-hash" })
        : { kind: "prepared" },
    );
    const call = context(43);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.revert.mock.calls).toEqual([
      [{ kind: "project" }, h.deliver.mock.calls[0]![0].epoch, false],
    ]);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("holds from an entry whose save asks for confirmation no question settles: earlier entries stay painted and no later prefix prepares", async () => {
    // A reason with no subject (here, none listed) cannot be covered by a consent.
    const h = applicationHarness((count) =>
      count >= 2
        ? {
            kind: "prepared",
            confirmation: { assessmentId: `aa2_b3:${"1".repeat(32)}`, reasons: ["removes"] },
          }
        : { kind: "prepared" },
    );
    const call = context(44);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.ask).not.toHaveBeenCalled();
    // A cancelled call reverts what painted.
    await h.previews.event(call, { phase: "cancel" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("a prefix whose shape is held is not delivered, the earlier paint stays, and a later prefix still prepares", async () => {
    const misfit = { id: "misfit-1" } as never;
    const h = applicationHarness((count) =>
      count === 2
        ? {
            kind: "prepared",
            shape: { kind: "held", reason: "shape-misfit", renameQuestions: [], misfits: [misfit] },
          }
        : count === 3
          ? { kind: "prepared", shape: { kind: "previewable", renames: [], rowRules: [] } }
          : { kind: "prepared" },
    );
    const call = context(45);
    const counts = await counted(() => h.stream(call, entryPieces([1, 2, 3].map(heading))));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    // Delivery receives the verdict it applies; one memo serves the whole call.
    expect(h.deliver.mock.calls.map(([preview]) => preview.shape)).toEqual([
      { kind: "unchanged" },
      { kind: "previewable", renames: [], rowRules: [] },
    ]);
    expect(h.assessed.map((row) => row.operations)).toEqual([1, 2, 3]);
    expect(new Set(h.assessed.map((row) => row.memo)).size).toBe(1);
    expect(h.assessed[0]!.memo).toBeInstanceOf(Map);
    expect(counts["project-service.preview.held.shape-misfit"]).toBe(1);
    // A shape hold does not stop the call: the third prefix prepared.
    expect(h.revert).not.toHaveBeenCalled();
    expect(h.diagnostic).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "cancel" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("does not deliver a prefix that stopped being current, and ends the preview", async () => {
    const h = applicationHarness((count) =>
      count === 2 ? { kind: "prepared", current: false } : { kind: "prepared" },
    );
    const call = context(45);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    // The stale prefix ends the preview before it reads the shape.
    expect(h.assessed.map((row) => row.operations)).toEqual([1]);
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("marks the outcome of a step that ends the call's preview", async () => {
    const h = applicationHarness((count) =>
      count === 2 ? { kind: "prepared", current: false } : { kind: "prepared" },
    );
    const steps: unknown[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    holder.__karstWorkSinkV1 = {
      count: () => undefined,
      span: () => undefined,
      mark: (name: string, fields: unknown) => {
        if (name === "project-service.call-session.step") steps.push(fields);
      },
    };
    try {
      await h.stream(context(48), entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    } finally {
      delete holder.__karstWorkSinkV1;
    }
    // The stale prefix closed the call, and so its view, before its step returned.
    expect(steps).toEqual([
      { kind: "application", outcome: "painted" },
      { kind: "application", outcome: "not-current" },
    ]);
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("a delivery that ends the preview closes the call", async () => {
    const h = applicationHarness();
    h.deliver.mockImplementationOnce(async () => "ended" as never);
    const call = context(46);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    await h.previews.idle();
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    // Reverted once, as a cancel is, and no later entry prepares.
    expect(h.revert.mock.calls).toEqual([
      [{ kind: "project" }, h.deliver.mock.calls[0]![0].epoch, false],
    ]);
    expect(h.requests.map((row) => row.operations)).toEqual([1]);
  });

  it("a host-started end closes the call after its queue settles", async () => {
    const h = applicationHarness();
    const delivering = deferred();
    const resume = deferred();
    h.deliver.mockImplementation(async (preview) => {
      if (
        preview.preparedPlan !== null &&
        (preview.preparedPlan as { prefix: number }).prefix === 2
      ) {
        delivering.resolve();
        await resume.promise;
      }
      return undefined;
    });
    const call = context(47);
    const [one, two, three] = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, [one!]);
    const epoch = h.deliver.mock.calls[0]![0].epoch;
    await h.previews.event(call, { phase: "delta", delta: two! });
    await delivering.promise;
    // The host ended the server preview while the second prefix delivers.
    const ended = h.previews.endPreview(epoch);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.revert).not.toHaveBeenCalled();
    resume.resolve();
    await ended;
    expect(h.revert.mock.calls).toEqual([[{ kind: "project" }, epoch, false]]);
    await h.previews.event(call, { phase: "delta", delta: three! });
    await h.previews.idle();
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 2 }]);
    // An unknown epoch ends nothing.
    await h.previews.endPreview("unknown");
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("logs the fault a refused shape read carries, and still only skips that prefix", async () => {
    const fault = new TypeError("shape read broke");
    const h = applicationHarness((count) =>
      count === 2
        ? {
            kind: "prepared",
            shape: {
              kind: "held",
              reason: "shape-refused",
              renameQuestions: [],
              misfits: [],
              fault,
            },
          }
        : { kind: "prepared" },
    );
    const call = context(45);
    const counts = await counted(() => h.stream(call, entryPieces([1, 2, 3].map(heading))));
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    expect(counts["project-service.preview.held.shape-refused"]).toBe(1);
    expect(h.diagnostic.mock.calls).toEqual([[fault]]);
    await h.previews.event(call, { phase: "cancel" });
  });

  it.each([
    ["first", '{"dryRun":true,', []],
    ["last", null, [{ prefix: 1 }, { prefix: 2 }]],
  ] as const)("ends the preview of a dryRun sent %s without logging", async (_, head, painted) => {
    const h = applicationHarness();
    const call = context(46);
    const pieces = entryPieces(
      [heading(1), heading(2)],
      head ?? "{",
      head === null ? ',"dryRun":true' : "",
    );
    await h.stream(call, pieces);
    await h.previews.event(call, { phase: "arguments-end" });
    await h.previews.event(call, { phase: "settled" });
    await h.previews.idle();
    expect(h.delivered()).toEqual(painted);
    expect(h.revert).toHaveBeenCalledTimes(painted.length === 0 ? 0 : 1);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it.each([
    ["a draft-only turn", refusal("KST_DRAFT_TURN_WRITE_REFUSED", { tool: "application_write" })],
    ["a dirty draft", refusal("KST_WORKING_DRAFT_PENDING", { tool: "application_write" })],
    [
      "a program target",
      refusal("KST_SOURCE_REQUEST_INVALID", {
        component: "application_write",
        reason: "unsupported-operation",
        field: "target",
      }),
    ],
    [
      "a one-entry prefix the write routes",
      refusal("KST_SOURCE_REQUEST_INVALID", {
        component: "application_write",
        reason: "unsupported-operation",
        index: 0,
      }),
    ],
  ])("stops preparing a call refused as a whole: %s", async (name, refused) => {
    const h = applicationHarness(() => refused);
    h.turn.draftOnly = name === "a draft-only turn";
    const call = context(47);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)));
    expect(h.requests).toEqual([
      { operations: 1, ...(h.turn.draftOnly ? { draftOnly: true } : {}) },
    ]);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("skips an unsupported-operation refusal naming a later entry, like any refused prefix", async () => {
    const h = applicationHarness((count) =>
      count === 2
        ? refusal("KST_SOURCE_REQUEST_INVALID", {
            component: "application_write",
            reason: "unsupported-operation",
            index: 1,
          })
        : { kind: "prepared" },
    );
    const call = context(53);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    expect(h.revert).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "cancel" });
  });

  it.each(["cancel", "saved"] as const)(
    "publishes nothing from a preparation in flight when %s arrives, and reverts",
    async (end) => {
      const held = deferred();
      const h = applicationHarness(undefined, (count) => (count === 1 ? held.promise : undefined));
      const call = context(54);
      await h.previews.event(call, { phase: "start", toolName: "application_write" });
      await h.previews.event(call, { phase: "delta", delta: entryPieces([heading(1)])[0]! });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.requests).toEqual([{ operations: 1 }]);
      // The end waits for the preparation that holds the queue.
      const ending =
        end === "cancel"
          ? h.previews.event(call, { phase: "cancel" })
          : h.previews.saved({ kind: "project" });
      held.resolve();
      await ending;
      await h.previews.idle();
      expect(h.deliver).not.toHaveBeenCalled();
      expect(h.revert.mock.calls).toEqual([
        [{ kind: "project" }, expect.any(String), end === "saved"],
      ]);
      // A later event of the ended call starts nothing.
      await h.previews.event(call, { phase: "delta", delta: "," + JSON.stringify(heading(2)) });
      await h.previews.idle();
      expect(h.requests).toHaveLength(1);
    },
  );

  it("reverts at the settlement of a refused save while a prefix is queued, leaving nothing painted", async () => {
    const second = deferred();
    const h = applicationHarness(undefined, (count) => (count === 2 ? second.promise : undefined));
    const call = context(55);
    const [one, two, end] = entryPieces([heading(1), heading(2)]);
    await h.stream(call, [one!]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    await h.previews.event(call, { phase: "delta", delta: two! });
    await h.previews.event(call, { phase: "delta", delta: end! });
    await h.previews.event(call, { phase: "arguments-end" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    // The call's save refused (no `saved`), and it settles while prefix 2 still prepares.
    const settling = h.previews.event(call, { phase: "settled" });
    second.resolve();
    await settling;
    await h.previews.idle();
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.revert.mock.calls).toEqual([
      [{ kind: "project" }, h.deliver.mock.calls[0]![0].epoch, false],
    ]);
    expect(h.revert.mock.invocationCallOrder[0]!).toBeGreaterThan(
      h.deliver.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps a send-alone first entry's paint until the call ends: no later prefix decodes", async () => {
    const h = applicationHarness();
    const call = context(48);
    const rename = { kind: "rename", target: "decl:helper#value", name: "renamed" };
    await h.stream(call, entryPieces([rename, heading(2), heading(3)]));
    expect(h.requests.map((row) => row.operations)).toEqual([1]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.revert).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("closes on a fault and lets no rejection out of event", async () => {
    const h = applicationHarness((count) =>
      count === 2 ? { kind: "throw" } : { kind: "prepared" },
    );
    const call = context(49);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.diagnostic.mock.calls.map(([error]) => String(error))).toEqual([
      "TypeError: project source basis is malformed",
    ]);
    // Every port fails: each event still resolves, and each failure is logged once.
    const failing = createSourceTargetPreviewsV1({
      catalogRecords: () => NO_CATALOG_RECORDS_V1,
      owner: () => Promise.reject(new Error("owner failed")),
      deliver: () => Promise.reject(new Error("deliver failed")),
      revert: () => Promise.reject(new Error("revert failed")),
      diagnostic: h.diagnostic,
    });
    const other = context(50);
    await expect(
      (async () => {
        await failing.event(other, { phase: "start", toolName: "application_write" });
        for (const delta of entryPieces([heading(1), heading(2)]))
          await failing.event(other, { phase: "delta", delta });
        await failing.event(other, { phase: "settled" });
        // A tool the coordinator does not preview is ignored.
        await failing.event(context(51), { phase: "start", toolName: "bash" as never });
        await failing.event(context(51), { phase: "delta", delta: "{" });
        await failing.idle();
      })(),
    ).resolves.toBeUndefined();
    expect(h.diagnostic.mock.calls.slice(1).map(([error]) => String(error))).toEqual([
      "Error: owner failed",
      "Error: revert failed",
    ]);
  });
});

describe("an application_write call on a program", () => {
  it("prepares once: the form refuses a program target and the call stops", async () => {
    const h = await harness();
    const call = context(52);
    await h.previews.event(call, { phase: "start", toolName: "application_write" }, scope);
    for (const delta of entryPieces([1, 2, 3].map(heading))) {
      await h.previews.event(call, { phase: "delta", delta }, scope);
      await h.previews.idle();
    }
    // One prefix stepped: its refusal of the program target ends the call's preview.
    expect(h.revert).toHaveBeenCalledTimes(1);
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.diagnostic).not.toHaveBeenCalled();
    expect(await h.backing.read()).toBeNull();
  });
});

describe("a held prefix asks the person on the call's card and resumes on the answer", () => {
  /** Two removals the policy asks about, keyed as `admissionReasonSubjectsV1` keys them. */
  const subject = (name: string) => ({
    reason: "removes-authored-objects",
    key: `[2,"src/App.tsx","module","${name}"]`,
    label: { kind: "declaration" as const, path: "src/App.tsx", name },
  });
  const A = subject("A");
  const B = subject("B");
  const removing = (...subjects: unknown[]): Prefix => ({
    kind: "prepared",
    confirmation: {
      assessmentId: `aa2_b3:${"1".repeat(32)}`,
      reasons: ["removes-authored-objects"],
      subjects,
    },
  });
  const refused = (reason: string) =>
    expect.objectContaining({
      code: "KST_PREVIEW_ANSWER_NOT_RECORDED",
      repair: { id: "answer-current-preview-question", params: { reason } },
    });
  const status = {
    id: "enum/Todo/status/archived",
    kind: "enum",
    entity: "Todo",
    field: "status",
    value: "archived",
    rows: 2,
    options: [
      { action: "map-value", to: "done", rows: 2 },
      { action: "delete-rows", rows: 2 },
    ],
  };
  const code = {
    id: "unique/Todo/code",
    kind: "unique",
    entity: "Todo",
    field: "code",
    rows: 2,
    options: [{ action: "keep-one", keep: "lowest-id", rows: 1 }],
  };
  const misfitHold = (misfits: unknown[], selections: Record<string, string>) =>
    ({
      kind: "held",
      reason: "shape-misfit",
      renameQuestions: [],
      misfits,
      selections,
    }) as SourceTargetPreviewShapeV1;

  it("holds at the removal and asks; a later entry prepares and updates nothing; yes paints the newest prefix (design §3.6.1)", async () => {
    // [1] edits, [2] removes A, [3] edits: the answer arrives while [1,2,3] prepares.
    const third = deferred();
    let gated = false;
    const h = applicationHarness(
      (count) => (count >= 2 ? removing(A) : { kind: "prepared" }),
      (count) => {
        if (count !== 3 || gated) return undefined;
        gated = true;
        return third.promise;
      },
    );
    const call = context(80);
    const [one, two, three] = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, [one!, two!]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.questions()).toEqual([
      {
        questionId: `${h.deliver.mock.calls[0]![0].epoch}:1`,
        admission: {
          reasons: ["removes-authored-objects"],
          allowed: [],
          asked: [A.label],
          more: 0,
          total: 1,
        },
      },
    ]);
    expect(h.ask.mock.calls[0]![0]).toEqual({
      attachmentKey: "session-a",
      invocationId: call.invocationId,
      epoch: h.deliver.mock.calls[0]![0].epoch,
    });
    const question = h.questions()[0]!.questionId;
    await h.previews.event(call, { phase: "delta", delta: three! });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3]);
    // The answer records at once; the newest prefix prepares again behind the one in flight.
    expect(h.previews.answer("session-a", question, { consent: true })).toBeUndefined();
    expect(h.resolved.mock.calls).toEqual([[h.ask.mock.calls[0]![0], question]]);
    third.resolve();
    await h.previews.idle();
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3, 3]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    expect(h.ask).toHaveBeenCalledTimes(1);
    // The save takes the consent: A's subject at the call's basis.
    expect([...h.session(call)!.answers!.allowed]).toEqual([`${A.reason}\0${A.key}`]);
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("re-asks for a later removal with the earlier one allowed; a stale answer refuses `changed`; a newest prefix that needs nothing paints and closes the question", async () => {
    const h = applicationHarness((count) =>
      count === 2 ? removing(A) : count === 3 ? removing(A, B) : { kind: "prepared" },
    );
    const call = context(81);
    const [one, two, three, four] = entryPieces([1, 2, 3, 4].map(heading));
    await h.stream(call, [one!, two!]);
    const first = h.questions()[0]!.questionId;
    expect(h.previews.answer("session-a", first, { consent: true })).toBeUndefined();
    await h.previews.idle();
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 2 }]);
    await h.stream(call, [three!]);
    const epoch = h.deliver.mock.calls[0]![0].epoch;
    expect(h.questions()[1]).toEqual({
      questionId: `${epoch}:2`,
      admission: {
        reasons: ["removes-authored-objects"],
        allowed: [A.label],
        asked: [B.label],
        more: 0,
        total: 1,
      },
    });
    expect(h.previews.answer("session-a", first, { consent: true })).toEqual(refused("changed"));
    // Another conversation's key and an id never asked find no question.
    expect(h.previews.answer("session-b", `${epoch}:2`, { consent: true })).toEqual(
      refused("closed"),
    );
    expect(h.previews.answer("session-a", `${epoch}:9`, { consent: true })).toEqual(
      refused("closed"),
    );
    // Entry [4] keeps B (the scripted prefix asks nothing): it paints and the question closes.
    await h.stream(call, [four!]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 2 }, { prefix: 4 }]);
    expect(h.resolved.mock.calls.map(([, id]) => id)).toEqual([first, `${epoch}:2`]);
    expect(h.previews.answer("session-a", `${epoch}:2`, { consent: true })).toEqual(
      refused("closed"),
    );
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("no keeps the earlier paint, asks about admission no more, and a later prefix with no reason paints", async () => {
    const h = applicationHarness((count) =>
      count === 2 || count === 3 ? removing(A) : count === 4 ? removing(B) : { kind: "prepared" },
    );
    const call = context(82);
    const pieces = entryPieces([1, 2, 3, 4, 5].map(heading));
    await h.stream(call, pieces.slice(0, 2));
    const question = h.questions()[0]!.questionId;
    expect(h.previews.answer("session-a", question, { consent: false })).toBeUndefined();
    await h.previews.idle();
    await h.stream(call, pieces.slice(2, 4));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 2, 3, 4]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    // B is not A, but the person said no during this call: nothing more is asked.
    expect(h.ask).toHaveBeenCalledTimes(1);
    await h.stream(call, pieces.slice(4, 5));
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 5 }]);
    expect([...h.session(call)!.answers!.declined.values()]).toEqual([A]);
  });

  it("a question that cannot be shown stops the call as before questions; a shape hold only skips", async () => {
    const h = applicationHarness(
      (count) =>
        count === 2
          ? { kind: "prepared", shape: misfitHold([status], {}) }
          : count === 3
            ? removing(A)
            : { kind: "prepared" },
      undefined,
      false,
    );
    const call = context(84);
    await h.stream(call, entryPieces([1, 2, 3, 4].map(heading)));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.ask).toHaveBeenCalledTimes(2);
    expect(h.revert).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "settled" });
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("while Helm answers an ask the call's next prefix waits, and a close meanwhile resolves the question after the ask", async () => {
    // Helm is serving's: the ask is a request. The step that asks holds the call's session until
    // Helm answered, so no later prefix of the call settles against a question Helm has not shown.
    let answer!: (shows: boolean) => void;
    const h = applicationHarness(
      (count) => (count === 2 ? removing(A) : { kind: "prepared" }),
      undefined,
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const call = context(85);
    const [one, two, three] = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, [one!]);
    await h.previews.event(call, { phase: "delta", delta: two! });
    await vi.waitFor(() => expect(h.ask).toHaveBeenCalledTimes(1));
    const question = h.questions()[0]!.questionId;
    await h.previews.event(call, { phase: "delta", delta: three! });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    // The call ends before Helm answered: the question is resolved, posted after its ask; the
    // revert waits for the asking step.
    const cancelled = h.previews.event(call, { phase: "cancel" });
    await vi.waitFor(() =>
      expect(h.resolved.mock.calls).toEqual([[h.ask.mock.calls[0]![0], question]]),
    );
    expect(h.ask.mock.invocationCallOrder[0]).toBeLessThan(h.resolved.mock.invocationCallOrder[0]!);
    expect(h.revert).not.toHaveBeenCalled();
    answer(true);
    await cancelled;
    await h.previews.idle();
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.previews.answer("session-a", question, { consent: true })).toEqual(refused("closed"));
    expect(h.revert).toHaveBeenCalledTimes(1);
  });

  it("asks for an unanswered misfit with the earlier choice prefilled; an answered one holds without asking until it has a view", async () => {
    const h = applicationHarness((count) =>
      count >= 2
        ? { kind: "prepared", shape: misfitHold([status], { [status.id]: "where:equals" }) }
        : { kind: "prepared" },
    );
    const call = context(85);
    const pieces = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, pieces.slice(0, 2));
    const [question] = h.questions();
    expect(question).toEqual({
      questionId: expect.any(String),
      shape: { misfits: [status], prefilledChoices: {} },
    });
    // Every part must be answered with an offered option, and nothing the question does not ask.
    for (const invalid of [
      {},
      { consent: true, choices: { [status.id]: { action: "delete-rows" } } },
      { choices: { [status.id]: { action: "map-value", to: "gone" } } },
      { choices: { [status.id]: { action: "keep-one" } } },
      { choices: { [status.id]: { action: "delete-rows" }, [code.id]: { action: "keep-one" } } },
      {
        choices: { [status.id]: { action: "delete-rows" } },
        renames: { x: { action: "unrelated" } },
      },
    ])
      expect(h.previews.answer("session-a", question!.questionId, invalid as never)).toEqual(
        refused("invalid-answer"),
      );
    expect(
      h.previews.answer("session-a", question!.questionId, {
        choices: { [status.id]: { action: "delete-rows" } },
      }),
    ).toBeUndefined();
    await h.previews.idle();
    await h.stream(call, pieces.slice(2));
    // The scripted read holds the answered prefix and the next; the read gets the answer and the
    // selection it was asked under.
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.assessed.at(-1)!.given).toEqual({
      choices: { [status.id]: { action: "delete-rows" } },
      selections: { [status.id]: "where:equals" },
    });
    expect(h.session(call)!.answers).toMatchObject({
      choices: { [status.id]: { action: "delete-rows" } },
      selections: { [status.id]: "where:equals" },
    });
  });

  it("one question asks admission and misfits together; a changed delete selection asks again, prefilled", async () => {
    const digest = (n: string) => `kr1_${n.repeat(64)}`;
    let kept = digest("a");
    const h = applicationHarness((count) =>
      count >= 2
        ? {
            ...(removing(A) as Extract<Prefix, { kind: "prepared" }>),
            shape: misfitHold([code], { [code.id]: kept }),
          }
        : { kind: "prepared" },
    );
    const call = context(86);
    const pieces = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, pieces.slice(0, 2));
    const [question] = h.questions();
    expect(question).toMatchObject({
      admission: { asked: [A.label], total: 1 },
      shape: { misfits: [code], prefilledChoices: {} },
    });
    expect(
      h.previews.answer("session-a", question!.questionId, {
        choices: { [code.id]: { action: "keep-one" } },
      }),
    ).toEqual(refused("invalid-answer"));
    expect(
      h.previews.answer("session-a", question!.questionId, {
        consent: true,
        choices: { [code.id]: { action: "keep-one" } },
      }),
    ).toBeUndefined();
    await h.previews.idle();
    expect(h.ask).toHaveBeenCalledTimes(1);
    // A row added since sorts first in its group: the kept rows change, so the choice is asked again.
    kept = digest("b");
    await h.stream(call, pieces.slice(2));
    expect(h.questions()[1]).toEqual({
      questionId: expect.any(String),
      shape: { misfits: [code], prefilledChoices: { [code.id]: { action: "keep-one" } } },
    });
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    const taken = h.session(call)!.answers!;
    expect(taken.selections).toEqual({ [code.id]: digest("a") });
    expect([...taken.allowed]).toEqual([`${A.reason}\0${A.key}`]);
  });

  it("an answer recorded during a prefix's shape read does not ask again: the newest prefix prepares with it and paints once", async () => {
    const name = {
      id: "rename/field/Todo/name",
      kind: "field",
      entity: "Todo",
      from: "name",
      options: [{ action: "rename", to: "title" }, { action: "unrelated" }],
    };
    const inShape = deferred();
    const release = deferred();
    let gated = false;
    const answered = (given: unknown) => (given as { answers?: unknown }).answers !== undefined;
    // [2] adds a field the read asks to rename; [3]'s read is under way when the answer arrives.
    const h = applicationHarness((count) => ({
      kind: "prepared",
      shape: async (given) => {
        if (count === 3 && !gated) {
          gated = true;
          inShape.resolve();
          await release.promise;
        }
        return count < 2 || answered(given)
          ? { kind: "unchanged" }
          : ({
              kind: "held",
              reason: "shape-question",
              renameQuestions: [name],
              misfits: [],
            } as SourceTargetPreviewShapeV1);
      },
    }));
    const call = context(89);
    const pieces = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, pieces.slice(0, 2));
    expect(h.ask).toHaveBeenCalledTimes(1);
    const [question] = h.questions();
    await h.previews.event(call, { phase: "delta", delta: pieces[2]! });
    await inShape.promise;
    expect(
      h.previews.answer("session-a", question!.questionId, {
        renames: { [name.id]: { action: "rename", to: "title" } },
      }),
    ).toBeUndefined();
    release.resolve();
    await h.previews.idle();
    // The step in its shape read exits; the answer's step settles [1,2,3] with the answer.
    expect(h.ask).toHaveBeenCalledTimes(1);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 3 }]);
    expect(h.assessed.at(-1)!.given).toEqual({
      answers: { [name.id]: { action: "rename", to: "title" } },
    });
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("asks rename questions alone, refuses two answers taking one name, and passes the recorded answers to the shape read", async () => {
    const question = (from: string) => ({
      id: `rename/field/Todo/${from}`,
      kind: "field",
      entity: "Todo",
      from,
      options: [{ action: "rename", to: "title" }, { action: "unrelated" }],
    });
    const [name, label] = [question("name"), question("label")];
    // Answered, the scripted read lists no rename question, and the misfit after the renames.
    const h = applicationHarness((count) =>
      count >= 2
        ? {
            kind: "prepared",
            shape: (given) =>
              ({
                kind: "held",
                reason:
                  (given as { answers?: unknown }).answers === undefined
                    ? "shape-question"
                    : "shape-misfit",
                renameQuestions:
                  (given as { answers?: unknown }).answers === undefined ? [name, label] : [],
                misfits: [status],
              }) as SourceTargetPreviewShapeV1,
          }
        : { kind: "prepared" },
    );
    const call = context(88);
    const pieces = entryPieces([1, 2, 3].map(heading));
    await h.stream(call, pieces.slice(0, 2));
    const [asked] = h.questions();
    // While a rename question is open the misfits wait: the save asks them after the renames.
    expect(asked).toEqual({
      questionId: expect.any(String),
      shape: { renameQuestions: [name, label], renames: {} },
    });
    const rename = { action: "rename", to: "title" } as const;
    for (const invalid of [
      { renames: { [name.id]: rename, [label.id]: rename } },
      { renames: { [name.id]: rename } },
      { renames: { [name.id]: { action: "rename", to: "heading" }, [label.id]: rename } },
      { consent: true, renames: { [name.id]: rename, [label.id]: { action: "unrelated" } } },
    ])
      expect(h.previews.answer("session-a", asked!.questionId, invalid as never)).toEqual(
        refused("invalid-answer"),
      );
    const renames = { [name.id]: rename, [label.id]: { action: "unrelated" } } as const;
    expect(h.previews.answer("session-a", asked!.questionId, { renames })).toBeUndefined();
    await h.previews.idle();
    await h.stream(call, pieces.slice(2));
    expect(h.assessed.at(-1)!.given).toEqual({ answers: renames });
    expect(h.questions().slice(1)).toEqual([
      { questionId: expect.any(String), shape: { misfits: [status], prefilledChoices: {} } },
    ]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.session(call)!.answers!.renames).toEqual(renames);
  });

  it("states the full count beyond the labels shown, and a consent covers every subject asked", async () => {
    const many = Array.from({ length: 70 }, (_, index) => subject(`S${index}`));
    const h = applicationHarness((count) =>
      count === 2 ? removing(...many) : { kind: "prepared" },
    );
    const call = context(87);
    await h.stream(call, entryPieces([1, 2].map(heading)).slice(0, 2));
    const [question] = h.questions();
    expect(question!.admission).toMatchObject({ more: 6, total: 70 });
    expect(question!.admission!.asked).toHaveLength(64);
    expect(h.previews.answer("session-a", question!.questionId, { consent: true })).toBeUndefined();
    await h.previews.idle();
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 2 }]);
    expect(h.session(call)!.answers!.allowed.size).toBe(70);
  });

  it("answers and the open question end with the call: on settle, cancel, a save of its target and the conversation's cancel", async () => {
    const ends: Array<
      (h: ReturnType<typeof applicationHarness>, call: ToolInvocationContextV1) => Promise<void>
    > = [
      (h, call) => h.previews.event(call, { phase: "settled" }),
      (h, call) => h.previews.event(call, { phase: "cancel" }),
      (h) => h.previews.saved({ kind: "project" }),
      (h, call) => h.previews.cancelAttachment(call.attachment!.key!),
    ];
    for (const [index, end] of ends.entries()) {
      const h = applicationHarness((count) =>
        count === 2 ? removing(A) : count === 3 ? removing(A, B) : { kind: "prepared" },
      );
      const call = context(90 + index);
      const pieces = entryPieces([1, 2, 3].map(heading));
      await h.stream(call, pieces.slice(0, 2));
      const first = h.questions()[0]!.questionId;
      expect(h.previews.answer("session-a", first, { consent: true })).toBeUndefined();
      await h.previews.idle();
      await h.stream(call, pieces.slice(2, 3));
      const open = h.questions()[1]!.questionId;
      await end(h, call);
      await h.previews.idle();
      expect(h.resolved.mock.calls.map(([, id]) => id)).toEqual([first, open]);
      expect(h.previews.answer("session-a", open, { consent: true })).toEqual(refused("closed"));
      expect(h.session(call)!.state).toBe("closed");
      // Whatever ended it, a save of the target included, releases what the target kept for it.
      expect(h.released).toEqual([call.invocationId]);
    }
  });

  it("a preview ended by a decoder error releases its kept prefix; one that never prepared releases nothing", async () => {
    for (const ending of ['],"unexpected":true}', '],"dryRun":true}']) {
      const h = applicationHarness();
      const call = context(96);
      const [one] = entryPieces([heading(1), heading(2)]);
      await h.stream(call, [one!, ending]);
      expect(h.requests.map((row) => row.operations)).toEqual([1]);
      expect(h.revert).toHaveBeenCalledTimes(1);
      expect(h.released).toEqual([call.invocationId]);
      expect(h.diagnostic).not.toHaveBeenCalled();
    }
    const h = applicationHarness();
    const call = context(97);
    await h.stream(call, ['{"operations":[']);
    await h.previews.event(call, { phase: "cancel" });
    await h.previews.idle();
    expect(h.requests).toEqual([]);
    expect(h.released).toEqual([]);
  });

  it("a save's close releases after the call's prefix still preparing, which the target may keep", async () => {
    const held = deferred();
    const h = applicationHarness(undefined, (count) => (count === 1 ? held.promise : undefined));
    const call = context(98);
    const [one] = entryPieces([heading(1)]);
    await h.previews.event(call, { phase: "start", toolName: "application_write" });
    await h.previews.event(call, { phase: "delta", delta: one! });
    // The prefix is on the target; the save of its target closes the call meanwhile.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.requests.map((row) => row.operations)).toEqual([1]);
    const closing = h.previews.saved({ kind: "project" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(h.released).toEqual([]);
    held.resolve();
    await closing;
    await h.previews.idle();
    expect(h.released).toEqual([call.invocationId]);
    expect(h.delivered()).toEqual([]);
  });
});

describe("a save's arrival on its call's session", () => {
  const A = {
    reason: "removes-authored-objects",
    key: '[2,"src/App.tsx","module","A"]',
    label: { kind: "declaration" as const, path: "src/App.tsx", name: "A" },
  };
  const removing = (): Prefix => ({
    kind: "prepared",
    confirmation: {
      assessmentId: `aa2_b3:${"1".repeat(32)}`,
      reasons: ["removes-authored-objects"],
      subjects: [A],
    },
  });
  /** A gate per prefix size: the first prefix of `n` entries resolves `entered` and waits for `release`. */
  const gates = (...sizes: number[]) => {
    const held = new Map(
      sizes.map((n) => [n, { entered: deferred(), release: deferred(), used: false }]),
    );
    return {
      gate: (count: number) => {
        const one = held.get(count);
        if (one === undefined || one.used) return undefined;
        one.used = true;
        one.entered.resolve();
        return one.release.promise;
      },
      held,
    };
  };
  /** Streams `pieces` into `call` without waiting for the coordinator in between. */
  const send = async (
    h: ReturnType<typeof applicationHarness>,
    call: ToolInvocationContextV1,
    pieces: readonly string[],
  ) => {
    for (const delta of pieces) await h.previews.event(call, { phase: "delta", delta });
  };

  it("waits for a running prefix of another input, the newest decoded included, which paints nothing; no queued prefix prepares", async () => {
    // [1] prepares when [1,2] closes, and the save of [1,2] arrives: it waits for [1]. Then [1,2]
    // prepares when [1,2,3] closes, and the save of [1,2,3,4] arrives: it waits for [1,2] too.
    for (const [entries, saved] of [
      [2, 1],
      [3, 2],
    ] as const) {
      const g = gates(saved);
      const h = applicationHarness(undefined, g.gate);
      const call = context(100 + saved);
      const operations = [1, 2, 3, 4].map(heading);
      const pieces = entryPieces(operations.slice(0, entries));
      await h.previews.event(call, { phase: "start", toolName: "application_write" });
      // Each prefix before the held one prepares and paints first.
      for (const piece of pieces.slice(0, saved - 1)) {
        await send(h, call, [piece]);
        await h.previews.idle();
      }
      await send(h, call, [pieces[saved - 1]!]);
      await g.held.get(saved)!.entered.promise;
      await send(h, call, pieces.slice(saved));
      h.arrive(call);
      g.held.get(saved)!.release.resolve();
      await h.previews.idle();
      expect(h.requests.map((row) => row.operations)).toEqual(saved === 1 ? [1] : [1, 2]);
      expect(h.delivered()).toEqual(saved === 1 ? [] : [{ prefix: 1 }]);
      expect(h.diagnostic).not.toHaveBeenCalled();
      await h.previews.event(call, { phase: "settled" });
    }
  });

  it("waits for a running prefix of the save's input, one an answer queued again included: it prepares once and paints nothing", async () => {
    // [1] edits, [2] removes A and asks, [3] prepares when the person answers: the answer queues
    // [1,2,3] again behind it, the same input.
    const g = gates(3);
    const h = applicationHarness(
      (count) => (count >= 2 ? removing() : { kind: "prepared" }),
      g.gate,
    );
    const call = context(103);
    const operations = [1, 2, 3].map(heading);
    const [one, two, three, end] = entryPieces(operations);
    await h.stream(call, [one!, two!]);
    const question = h.questions()[0]!.questionId;
    await send(h, call, [three!]);
    await g.held.get(3)!.entered.promise;
    expect(h.previews.answer("session-a", question, { consent: true })).toBeUndefined();
    // Metadata closing after the last entry is no preparation input: no newer prefix.
    await send(h, call, [end!.slice(0, -1) + ',"metadata":{"title":"Titled"}}']);
    h.arrive(call);
    // The arrival closes the question and the answer intake.
    expect(h.resolved.mock.calls.map(([, id]) => id)).toEqual([question]);
    expect(h.previews.answer("session-a", question, { consent: true })).toEqual(
      expect.objectContaining({
        code: "KST_PREVIEW_ANSWER_NOT_RECORDED",
        repair: { id: "answer-current-preview-question", params: { reason: "closed" } },
      }),
    );
    g.held.get(3)!.release.resolve();
    await h.previews.idle();
    // [1,2,3] prepared once, for the save; the answer's repeat never started.
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2, 3]);
    expect(h.delivered()).toEqual([{ prefix: 1 }]);
    expect(h.session(call)!.answers?.allowed.size).toBe(1);
    // A second arrival of the same save changes nothing.
    h.arrive(call);
    expect(h.session(call)!.state).toBe("saving");
    await h.previews.event(call, { phase: "settled" });
  });

  it("another call's save leaves this call's session open: its later prefixes prepare and paint", async () => {
    const g = gates(1);
    const first = g.held.get(1)!;
    const h = applicationHarness(undefined, g.gate);
    const call = context(104);
    const [one, two, end] = entryPieces([1, 2].map(heading));
    await h.previews.event(call, { phase: "start", toolName: "application_write" });
    await send(h, call, [one!]);
    await first.entered.promise;
    await send(h, call, [two!, end!]);
    h.arrive(context(105));
    expect(h.session(call)!.state).toBe("open");
    first.release.resolve();
    await h.previews.idle();
    expect(h.requests.map((row) => row.operations)).toEqual([1, 2]);
    expect(h.delivered()).toEqual([{ prefix: 1 }, { prefix: 2 }]);
    await h.previews.event(call, { phase: "settled" });
  });

  it("waits for a partial projection or a complete candidate running at the save's arrival; neither paints", async () => {
    const source = (body: string) =>
      `export function Card() { return <main><h1>Tasks</h1>${body}</main>; }`;
    const prefix = (text: string) =>
      '{"files":[{"kind":"write","path":"src/a.tsx","source":' + JSON.stringify(text).slice(0, -1);
    // A projection running when the complete candidate is decoded: no save equals it.
    const projecting = deferred();
    const h = scriptedSourceHarness({ gate: projecting.promise, partialComponentPreviews: true });
    const call = context(106);
    await h.previews.event(call, { phase: "start", toolName: "source_edit" });
    await h.previews.event(call, { phase: "delta", delta: prefix(source("<p>")) });
    await h.entered;
    await h.previews.event(call, { phase: "delta", delta: '"}]}' });
    h.arrive(call);
    projecting.resolve();
    await h.previews.idle();
    expect(h.requests).toHaveLength(1);
    expect(h.deliver).not.toHaveBeenCalled();
    await h.previews.event(call, { phase: "settled" });

    // A complete candidate running at arrival finishes for the save.
    const completing = deferred();
    const c = scriptedSourceHarness({ gate: completing.promise });
    const whole = context(107);
    const complete = { files: [{ kind: "write", path: "src/a.tsx", source: "x" }] };
    await c.previews.event(whole, { phase: "start", toolName: "source_edit" });
    await c.previews.event(whole, { phase: "delta", delta: JSON.stringify(complete) });
    await c.entered;
    c.arrive(whole);
    completing.resolve();
    await c.previews.idle();
    // Prepared and kept, never delivered past the save.
    expect(c.requests).toHaveLength(1);
    expect(c.deliver).not.toHaveBeenCalled();
    await c.previews.event(whole, { phase: "settled" });
  });
});

describe("the file a step's newest bytes went to", () => {
  it("is a source_edit's last entry or a patch's last written header, none for a deletion", () => {
    expect(
      lastWrittenPathV1({
        files: [
          { kind: "write", path: "src/a.tsx", source: "" },
          { kind: "replace", path: "src/b.tsx" },
        ],
      }),
    ).toBe("src/b.tsx");
    expect(lastWrittenPathV1({ files: [{ kind: "delete", path: "src/a.tsx" }] })).toBeUndefined();
    const patch = (tail: string) =>
      `*** Begin Patch\n*** Add File: src/routes/x.tsx\n+x\n${tail}*** End Patch\n`;
    expect(lastWrittenPathV1({ patch: patch("") })).toBe("src/routes/x.tsx");
    expect(
      lastWrittenPathV1({
        patch: patch("*** Update File: src/a.tsx\n*** Move to: src/b.tsx\n@@\n"),
      }),
    ).toBe("src/b.tsx");
    expect(lastWrittenPathV1({ patch: patch("*** Delete File: src/a.tsx\n") })).toBeUndefined();
  });

  const created = (path: string, text: string): SourceTargetModuleChangeV1 => ({
    path,
    change: "created",
    lineCount: 1,
    utf8Bytes: text.length,
    text,
    shownLines: 1,
    continues: false,
  });
  const spliced = (path: string, diff: string): SourceTargetModuleChangeV1 => ({
    path,
    change: "spliced",
    lineCount: 3,
    changedLines: [[2, 2]],
    diff,
  });

  it("is, for an application_write prefix, each module it writes otherwise than the call's previous prefix, in report order", () => {
    const nav = spliced("src/app.tsx", "@@\n-<nav>\n+<nav><a>Team</a>\n");
    const team = created("src/routes/team.tsx", "export default function Team() {}\n");
    // The first prefix: every module it writes.
    expect(writtenSinceV1(undefined, [team, nav])).toEqual(["src/routes/team.tsx", "src/app.tsx"]);
    const before = new Map([team, nav].map((module) => [module.path, module]));
    // An entry that writes no module (a data operation) names none.
    expect(writtenSinceV1(before, [team, { ...nav }])).toEqual([]);
    // A module the newest entry changed again, a new one beside it; an equal one is left out.
    const card = created("src/team-card.tsx", "export function TeamCard() {}\n");
    expect(
      writtenSinceV1(before, [
        created("src/routes/team.tsx", "export default function Team() { return <p />; }\n"),
        nav,
        card,
      ]),
    ).toEqual(["src/routes/team.tsx", "src/team-card.tsx"]);
    // A module the batch now reprints counts as written though its line count is unchanged.
    expect(
      writtenSinceV1(before, [
        team,
        { ...nav, change: "reprinted", reason: "no-source" } as SourceTargetModuleChangeV1,
      ]),
    ).toEqual(["src/app.tsx"]);
  });

  it("delivers an application_write prefix with the files its newest entries wrote, else again the files the call last named; a type-error prefix names its own", async () => {
    const team = () => created("src/routes/team.tsx", "export default function Team() {}\n");
    const card = () => created("src/team-card.tsx", "export function TeamCard() {}\n");
    const nav = () => spliced("src/app.tsx", "@@\n-<nav>\n+<nav><a>Team</a>\n");
    // Each preparation reports a new array, equal to the last where nothing changed.
    const modules: Record<number, () => readonly SourceTargetModuleChangeV1[]> = {
      1: () => [team()],
      2: () => [team()],
      3: () => [team(), card()],
      4: () => [nav(), team(), card()],
    };
    const h = applicationHarness((count) => ({
      kind: "prepared",
      modules: modules[count]!(),
      ...(count === 3 ? { typeErrors: 1 } : {}),
    }));
    // Delivery holds the first prefix: its paint never reaches a page.
    h.deliver.mockImplementation(async (preview) =>
      (preview.preparedPlan as { prefix: number }).prefix === 1 ? "held" : undefined,
    );
    const call = context(51);
    await h.stream(call, entryPieces([1, 2, 3, 4].map(heading)).slice(0, 4));
    expect(h.deliver.mock.calls.map(([preview]) => preview.focusPaths)).toEqual([
      ["src/routes/team.tsx"],
      // A data operation: the page path is sent again.
      ["src/routes/team.tsx"],
      // Only type errors refused it: it still names what it wrote.
      ["src/team-card.tsx"],
      ["src/app.tsx"],
    ]);
    await h.previews.event(call, { phase: "cancel" });
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("names a held prefix's page again when its newest prefix paints after the person's answer", async () => {
    const A = {
      reason: "removes-authored-objects",
      key: '[2,"src/App.tsx","module","A"]',
      label: { kind: "declaration" as const, path: "src/App.tsx", name: "A" },
    };
    const confirmation = {
      assessmentId: `aa2_b3:${"1".repeat(32)}`,
      reasons: ["removes-authored-objects"],
      subjects: [A],
    };
    const removed = () => spliced("src/app.tsx", "@@\n-<A />\n+\n");
    const team = () => created("src/routes/team.tsx", "export default function Team() {}\n");
    // A removal that asks, a page create, a data operation: every prefix holds on one question.
    const modules: Record<number, () => readonly SourceTargetModuleChangeV1[]> = {
      1: () => [removed()],
      2: () => [removed(), team()],
      3: () => [removed(), team()],
    };
    const h = applicationHarness((count) => ({
      kind: "prepared",
      confirmation,
      modules: modules[count]!(),
    }));
    const call = context(52);
    await h.stream(call, entryPieces([1, 2, 3].map(heading)).slice(0, 3));
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.questions()).toHaveLength(1);
    const question = h.questions()[0]!.questionId;
    expect(h.previews.answer("session-a", question, { consent: true })).toBeUndefined();
    await h.previews.idle();
    expect(h.deliver.mock.calls.map(([preview]) => preview.focusPaths)).toEqual([
      ["src/routes/team.tsx"],
    ]);
    await h.previews.event(call, { phase: "cancel" });
    expect(h.diagnostic).not.toHaveBeenCalled();
  });

  it("names no focus in a project without file pages or a Router table, and reads no import graph for it", () => {
    const facts = {
      admissionConfiguration: {},
      // No server artifact with native data: no Router tree.
      ownerOutputs: { server: {} },
      derived: {
        files: [{ path: "src/card.tsx", module: { componentNodes: new Map([[0, {}]]) } }],
      },
    } as unknown as Parameters<typeof previewFocusOfV1>[0];
    const file = (path: string) => ({
      path,
      get imports(): never {
        throw new Error(`read ${path}'s imports`);
      },
    });
    const files = [file("src/card.tsx"), file("src/app.tsx")] as unknown as Parameters<
      typeof previewFocusOfV1
    >[1];
    expect(previewFocusOfV1(facts, files, "src/card.tsx")).toBeUndefined();
  });

  it("addresses a Router table's static leaf rows by the module declaring each row's component, never the table's own, and only rows the page admits as written", async () => {
    /** The table module's NF and its `createRouter` call, as the tree's assembly retains it. */
    const tableModule = async (options: string) => {
      const source =
        'import { createRouter } from "@solidjs/router";\n' +
        "export function Own() { return <p />; }\n" +
        `const Router = createRouter({ ${options}routes: [{ path: "/own", component: Own }] });\n` +
        "export default function App() { return <Router />; }\n";
      const project = await normalizeProjectModules([{ path: "src/app.tsx", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const { owner } = nativeRouteProjectionV1({
        view: nativeFactsViewV1({
          files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
        }),
        paths: ["src/app.tsx"],
        routing: undefined,
        inventory: undefined,
      });
      if (owner?.kind !== "declaration") throw new Error("no table owner");
      return { nf: project.files[0]!.nf, call: owner.call };
    };
    // createRouter({ routes: [{ path: "/crm", component: Shell, children: [
    //   { path: "/", component: Overview }, { path: "/contacts", component: Contacts },
    //   { path: "/deals", component: lazy(() => import("./deals")) },
    //   { component: Group, children: [{ path: "/notes", component: Notes }] },
    //   { path: "/people/:id", component: Person }, { path: "/*rest", component: Missing },
    //   { path: "/inline", component: () => ... }, { path: "/again", component: Contacts },
    //   { path: "/own", component: Own }, { path: "/topics/c#", component: Topic },
    //   { path: "/café", component: Cafe }, { path: "/a/../b", component: Dots } ] }])
    // in `src/app.tsx`, which declares `Own`.
    const rows = [
      [
        "crm",
        "/crm",
        [
          "index",
          "contacts",
          "deals",
          "group",
          "person",
          "rest",
          "inline",
          "again",
          "own",
          "hash",
          "cafe",
          "dots",
        ],
        "src/shell.tsx#Shell",
      ],
      ["index", "/", [], "src/overview.tsx#Overview"],
      ["contacts", "/contacts", [], "src/contacts.tsx#Contacts"],
      ["deals", "/deals", [], "src/deals.tsx#Deals"],
      ["group", "", ["notes"], "src/group.tsx#Group"],
      ["notes", "/notes", [], "src/notes.tsx#Notes"],
      ["person", "/people/:id", [], "src/person.tsx#Person"],
      ["rest", "/*rest", [], "src/missing.tsx#Missing"],
      ["inline", "/inline", [], null],
      ["again", "/again", [], "src/contacts.tsx#Contacts"],
      ["own", "/own", [], "src/app.tsx#Own"],
      ["hash", "/topics/c#", [], "src/topic.tsx#Topic"],
      ["cafe", "/café", [], "src/cafe.tsx#Cafe"],
      ["dots", "/a/../b", [], "src/dots.tsx#Dots"],
    ] as const;
    const plain = await tableModule("");
    const tableOf = (call: typeof plain.call) =>
      ({
        router: {
          rootRouteId: "crm",
          routes: rows.map(([routeId, pathContract, children]) => ({
            routeId,
            pathContract,
            children,
            preloadQueryUseSiteIds: [],
          })),
        },
        levels: new Map(
          rows.map(([routeId, , , slot]) => [
            routeId,
            {
              component: slot === null ? { kind: "unbound" } : { kind: "declaration", slot },
              declaresSearch: false,
              matchFilters: false,
              source: "src/app.tsx",
            },
          ]),
        ),
        call,
      }) as unknown as Parameters<typeof routeTablePagesV1>[0];
    const pages = routeTablePagesV1(tableOf(plain.call), () => plain.nf)!;
    expect([...pages.pages]).toEqual([
      ["src/overview.tsx", "/crm"],
      ["src/deals.tsx", "/crm/deals"],
      ["src/notes.tsx", "/crm/notes"],
    ]);
    // One module on rows of two addresses is no page: its focus names both, in table order.
    expect([...pages.routes]).toEqual([["src/contacts.tsx", ["/crm/contacts", "/crm/again"]]]);
    // The table's own module, which declares a row's component, gets no focus.
    expect([...pages.silent]).toEqual(["src/app.tsx"]);
    // Every address the delivery sends is one the page admits, unchanged.
    for (const [path, address] of pages.pages) {
      const focus = { kind: "route", address, path } as const;
      expect(ownPreviewFocusV1(JSON.parse(JSON.stringify(focus)))).toEqual(focus);
    }
    for (const [path, routes] of pages.routes) {
      const focus = { kind: "component", path, routes } as const;
      expect(ownPreviewFocusV1(JSON.parse(JSON.stringify(focus)))).toEqual(focus);
    }
    // A Router serving its rows elsewhere (`base`, `transformUrl`, `history`) has no pages.
    for (const options of ['base: "/app", ', "transformUrl(url: string) { return url; }, "]) {
      const moved = await tableModule(options);
      expect(
        routeTablePagesV1(tableOf(moved.call), () => moved.nf),
        options,
      ).toBeUndefined();
    }
  });

  it("carries, on a partial step of that file, the site its newest bytes render in, which the page admits whatever the component's name", () => {
    const path = "src/routes/index.tsx";
    const projection = (name: string) => {
      const projected = createPartialComponentProjectorV1({
        callId: "call-1",
        target: { kind: "project" },
        basis: { kind: "project" } as never,
        destination: `project:write:${path}`,
        workingSourceId: "working-source-1",
        draftGeneration: 1,
      }).project(`export default function ${name}() { return <main><h1>Ü</h1><p>Wei`);
      if (projected.kind !== "candidate") throw new Error(JSON.stringify(projected));
      const { source, manifest } = projected;
      // `<main>` (s0) holds `<h1>` (s1) and the unfinished `<p>` (s2), as the roster gives them.
      const container = {
        kind: "declaration",
        declaration: { scope: "module", modulePath: path, localName: name },
      };
      const row = (siteId: string, start: string, end: string, parent: string | null) => ({
        kind: "element",
        ref: { container, siteId },
        syntacticParent: parent === null ? null : { container, siteId: parent },
        span: { start: source.indexOf(start), end: source.indexOf(end) + end.length },
      });
      const rows = [
        row("s0", "<main>", "</main>", null),
        row("s1", "<h1>", "</h1>", "s0"),
        row("s2", "<p>", "</p>", "s0"),
      ] as unknown as AuthoredSiteRosterRow[];
      return { file: { path, source, manifest }, rows };
    };
    const fileFocus: PreviewFocusV1 = { kind: "route", address: "/", path };
    const { file, rows } = projection("Übersicht");
    const focus = previewStepFocusV1(fileFocus, file, () => rows);
    // As the page reads it from the preview answer.
    expect(ownPreviewFocusV1(JSON.parse(JSON.stringify(focus)))).toEqual({
      ...fileFocus,
      site: { component: "Übersicht", ids: ["s2", "s0"] },
    });
    // Another file's step, and a name the page would not admit, carry none.
    expect(previewStepFocusV1({ ...fileFocus, path: "src/a.tsx" }, file, () => rows)).toEqual({
      ...fileFocus,
      path: "src/a.tsx",
    });
    const long = projection(`C${"x".repeat(300)}`);
    expect(previewStepFocusV1(fileFocus, long.file, () => long.rows)).toBe(fileFocus);
  });

  it("the page admits a component focus with its chosen export, its empty props and a site", () => {
    const path = "src/board.tsx";
    const head =
      "export function Board(props: { deals: string[]; onMove: (deal: string) => void }) { return <main><h1>Board</h1><p>Wei";
    const projected = createPartialComponentProjectorV1({
      callId: "call-1",
      target: { kind: "project" },
      basis: { kind: "project" } as never,
      destination: `project:write:${path}`,
      workingSourceId: "working-source-1",
      draftGeneration: 1,
    }).project(head);
    if (projected.kind !== "candidate") throw new Error(JSON.stringify(projected));
    const { source, manifest } = projected;
    const container = {
      kind: "declaration",
      declaration: { scope: "module", modulePath: path, localName: "Board" },
    };
    const rows = [
      {
        kind: "element",
        ref: { container, siteId: "s0" },
        syntacticParent: null,
        span: { start: source.indexOf("<main>"), end: source.indexOf("</main>") + 7 },
      },
    ] as unknown as AuthoredSiteRosterRow[];
    // As delivery builds it: the file's focus, the step's site, then the lookup's props.
    const fileFocus: PreviewFocusV1 = {
      kind: "component",
      path,
      routes: [],
      slot: `${path}#Board`,
      name: "Board",
    };
    const props = previewEmptyPropsV1(
      normalizeProjectModulesSync([{ path, source: `${head}</p></main>; }\n` }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      }).files,
      undefined,
      path,
      "Board",
    );
    const sent = {
      ...previewStepFocusV1(fileFocus, { path, source, manifest }, () => rows),
      props,
    };
    expect(ownPreviewFocusV1(JSON.parse(JSON.stringify(sent)))).toEqual({
      ...fileFocus,
      props: { deals: [], onMove: { $karst: "fn" } },
      site: { component: "Board", ids: ["s0"] },
    });
  });
});

describe("a component focus's chosen export and empty props", () => {
  const component = (exported: boolean, defaultExport = false) => ({
    exported,
    nf: defaultExport ? { defaultExport: true } : {},
  });

  it("chooses the default export, else the first exported component, else none", () => {
    expect(
      previewComponentOfV1(
        new Map([
          ["Row", component(false)],
          ["Card", component(true)],
          ["Board", component(false, true)],
        ]),
      ),
    ).toBe("Board");
    expect(
      previewComponentOfV1(
        new Map([
          ["Row", component(false)],
          ["Card", component(true)],
          ["Board", component(true)],
        ]),
      ),
    ).toBe("Card");
    expect(previewComponentOfV1(new Map([["Row", component(false)]]))).toBeUndefined();
  });

  it("types a component's empty props from the candidate's module texts, within the bound", () => {
    const filesOf = (board: string) =>
      normalizeProjectModulesSync(
        [
          { path: "src/deals.ts", source: "export interface Deal { id: string }\n" },
          { path: "src/board.tsx", source: board },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
      ).files;
    const board = (props: string) =>
      `import type { Deal } from "./deals";\nexport function Board(props: ${props}) { return <p>{props.deals.length}</p>; }\n`;
    expect(
      previewEmptyPropsV1(
        filesOf(board('{ deals: Deal[]; stage: "lead" | "won"; onMove: (deal: Deal) => void }')),
        undefined,
        "src/board.tsx",
        "Board",
      ),
    ).toEqual({ deals: [], stage: "lead", onMove: PREVIEW_PROPS_FUNCTION_V1 });
    expect(
      previewEmptyPropsV1(
        filesOf(board("{ deals: Deal[]; raw: any }")),
        undefined,
        "src/board.tsx",
        "Board",
      ),
    ).toBeNull();
    // Over the bound as JSON: 300 required string props.
    const wide = `{ deals: Deal[]; ${Array.from({ length: 300 }, (_, index) => `field${String(index)}: "a long literal value"`).join("; ")} }`;
    expect(
      previewEmptyPropsV1(filesOf(board(wide)), undefined, "src/board.tsx", "Board"),
    ).toBeNull();
    // A module the candidate does not hold: the lookup throws, which the caller counts.
    expect(() =>
      previewEmptyPropsV1(filesOf(board("{ deals: Deal[] }")), undefined, "src/gone.tsx", "Board"),
    ).toThrow(TypeError);
  });

  it("looks a slot's props up once per parameter per call, in a task after the paint", () => {
    const tasks: (() => void)[] = [];
    const props = createPreviewFocusPropsV1((run) => tasks.push(run));
    const lookup = vi.fn(() => ({ deals: [] }) as Record<string, unknown> | null);
    const SLOT = "src/board.tsx#Board";
    // Nothing known before a paint asked; asking runs nothing in this task.
    expect(props.read("call-1", SLOT, "params-a")).toBeUndefined();
    props.after("call-1", SLOT, "params-a", lookup);
    props.after("call-1", SLOT, "params-a", lookup);
    expect(lookup).not.toHaveBeenCalled();
    expect(props.read("call-1", SLOT, "params-a")).toBeUndefined();
    expect(tasks).toHaveLength(1);
    tasks.shift()!();
    expect(props.read("call-1", SLOT, "params-a")).toEqual({ deals: [] });
    // Later paints of the same parameter look nothing up.
    props.after("call-1", SLOT, "params-a", lookup);
    expect(tasks).toHaveLength(0);
    // A changed parameter is looked up again; one with no empty value answers null and stays.
    expect(props.read("call-1", SLOT, "params-b")).toBeUndefined();
    lookup.mockReturnValueOnce(null);
    props.after("call-1", SLOT, "params-b", lookup);
    tasks.shift()!();
    expect(props.read("call-1", SLOT, "params-b")).toBeNull();
    props.after("call-1", SLOT, "params-b", lookup);
    expect(tasks).toHaveLength(0);
    // A lookup that throws shows no overlay.
    props.after("call-1", "src/list.tsx#List", "params-c", () => {
      throw new Error("lookup failed");
    });
    tasks.shift()!();
    expect(props.read("call-1", "src/list.tsx#List", "params-c")).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(2);
    // Another call, and the call's end, start over.
    expect(props.read("call-2", SLOT, "params-b")).toBeUndefined();
    props.end("call-1");
    expect(props.read("call-1", SLOT, "params-b")).toBeUndefined();
  });

  it("runs no lookup whose call ended, or whose parameter changed, before its timer fired", () => {
    const tasks: (() => void)[] = [];
    const props = createPreviewFocusPropsV1((run) => tasks.push(run));
    const lookup = vi.fn(() => ({ deals: [] }) as Record<string, unknown> | null);
    const SLOT = "src/board.tsx#Board";
    props.after("call-1", SLOT, "params-a", lookup);
    props.end("call-1");
    tasks.shift()!();
    expect(lookup).not.toHaveBeenCalled();
    // The parameter changed while the first lookup waited: only the newest runs.
    props.after("call-2", SLOT, "params-a", lookup);
    props.after("call-2", SLOT, "params-b", lookup);
    tasks.shift()!();
    expect(lookup).not.toHaveBeenCalled();
    tasks.shift()!();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(props.read("call-2", SLOT, "params-b")).toEqual({ deals: [] });
    // Another call took over before the timer.
    props.after("call-2", "src/list.tsx#List", "params-c", lookup);
    props.after("call-3", SLOT, "params-a", lookup);
    tasks.shift()!();
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
