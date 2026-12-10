// @vitest-environment jsdom
// The workspace's repairable codes and channel, and its auto-open of a program this tab saw saved.
import { createRoot, createSignal, flush } from "solid-js";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  initialHelmState,
  type HelmMessage,
  type HelmPart,
  type HelmToolPart,
} from "@karst/chat/state";
import {
  createWorkspaceChannel,
  WORKSPACE_VIEW_TIMEOUT_MS,
  type WorkspaceChannel,
  type WorkspaceResult,
} from "../src/panel/workspace-channel";
import { createHelmWorkspace, HELM_WORKSPACE_GLOBAL } from "../src/panel/workspace-model";
import { WORKSPACE_REPAIRABLE_CODES } from "../src/panel/workspace";
import { REPAIRABLE_STOP_CODES } from "../../client-runtime/src/image/program-host";
import { PROGRAM_WORKSPACE_CHANGED_EVENT } from "@karst/chat/program-changed-event";
import {
  ownProgramWorkspaceSourceV1,
  PROGRAM_WORKSPACE_GENERATION_PATHS_V1,
  PROGRAM_WORKSPACE_PATHS_V1,
  type ProgramWorkspaceSourceV1,
} from "../src/workspace-protocol";
import { PROGRAM_DOCUMENT_EVENT } from "../../browser-shell/src/program-protocol";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const REV_A = `mpr1_b3:${"a".repeat(32)}` as const;
const REV_B = `mpr1_b3:${"b".repeat(32)}` as const;

test("offers Repair for the served runtime's repairable stops plus a reverted update (KST_PROGRAM_CLIENT_UPDATE_FAILED)", () => {
  expect([...WORKSPACE_REPAIRABLE_CODES].sort()).toEqual(
    [...REPAIRABLE_STOP_CODES, "KST_PROGRAM_CLIENT_UPDATE_FAILED"].sort(),
  );
});

describe("helm workspace channel", () => {
  test("the document event the browser shell dispatches is the one the workspace hears", () => {
    expect(PROGRAM_WORKSPACE_CHANGED_EVENT).toBe(PROGRAM_DOCUMENT_EVENT);
  });

  test("posts with the client header and decodes list, history and a refused restore", async () => {
    const requests: Array<{ url: string; headers: Headers; body: unknown }> = [];
    const answers: Record<string, { status: number; body: unknown }> = {
      [PROGRAM_WORKSPACE_PATHS_V1.programs]: {
        status: 200,
        body: {
          revision: 1,
          kind: "programs",
          unreadable: [],
          programs: [
            {
              programId: "orders",
              head: REV_A,
              persistence: "ephemeral",
              generation: { reservation: null, run: null },
              creatingConversation: { sessionId: "s-create" },
              conversation: null,
            },
          ],
        },
      },
      [PROGRAM_WORKSPACE_PATHS_V1.history]: {
        status: 200,
        body: {
          kind: "history",
          programId: "orders",
          head: REV_B,
          revisions: [
            {
              revisionId: REV_B,
              baseRevisionId: REV_A,
              paths: ["karst-programs/orders/Main.tsx"],
            },
            {
              revisionId: REV_A,
              baseRevisionId: null,
              paths: ["karst-programs/orders/Main.tsx"],
            },
          ],
        },
      },
      [PROGRAM_WORKSPACE_PATHS_V1.restore]: {
        status: 409,
        body: {
          kind: "refused",
          programId: "orders",
          currentHead: REV_B,
          diagnostics: [
            {
              code: "KST_PROGRAM_HEAD_CONFLICT",
              fault: "user",
              message: "stale",
              repair: {
                id: "refresh-program-head",
                params: { reason: "stale-head", programId: "orders", currentHead: REV_B },
              },
            },
          ],
        },
      },
    };
    const workspace = createWorkspaceChannel({
      clientId: () => CLIENT,
      async fetch(url, init) {
        requests.push({
          url,
          headers: new Headers(init.headers),
          body: JSON.parse(init.body as string),
        });
        const answer = answers[url]!;
        return new Response(JSON.stringify(answer.body), { status: answer.status });
      },
    });
    const listed = await workspace.programs();
    expect(listed.ok && listed.value.programs[0]?.creatingConversation).toEqual({
      sessionId: "s-create",
    });
    expect(listed.ok && listed.value.programs[0]?.persistence).toBe("ephemeral");
    const history = await workspace.history("orders");
    expect(
      history.ok &&
        history.value.kind === "history" &&
        history.value.revisions.map((row) => row.revisionId),
    ).toEqual([REV_B, REV_A]);
    const restored = await workspace.restore({
      programId: "orders",
      revisionId: REV_A,
      expectedHead: REV_A,
    });
    expect(restored.ok && restored.value.kind === "refused" && restored.value.currentHead).toBe(
      REV_B,
    );
    expect(
      requests.map((row) => [row.url, row.headers.get("x-karst-project-client"), row.body]),
    ).toEqual([
      [PROGRAM_WORKSPACE_PATHS_V1.programs, CLIENT, { revision: 1 }],
      [PROGRAM_WORKSPACE_PATHS_V1.history, CLIENT, { revision: 1, programId: "orders" }],
      [
        PROGRAM_WORKSPACE_PATHS_V1.restore,
        CLIENT,
        { revision: 1, programId: "orders", revisionId: REV_A, expectedHead: REV_A },
      ],
    ]);

    const RUN = {
      runId: "mgr1_1",
      origin: "application",
      status: "running",
      submissions: 1,
      expectedHead: REV_A,
      startedAt: "2026-10-01T00:00:00.000Z",
      settledAt: null,
      settledRevisionId: null,
      diagnostics: [],
    };
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.generation] = {
      status: 200,
      body: {
        revision: 1,
        kind: "generation",
        programId: "orders",
        head: REV_A,
        persistence: "durable",
        settledHead: REV_A,
        savedHead: REV_A,
        reservation: null,
        run: RUN,
        asking: false,
      },
    };
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.cancel] = {
      status: 200,
      body: { revision: 1, kind: "cancelled", programId: "orders", runId: "mgr1_1", run: RUN },
    };
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.retry] = {
      status: 409,
      body: {
        revision: 1,
        kind: "refused",
        programId: "orders",
        diagnostic: {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          fault: "user",
          message: "stale",
          repair: {
            id: "refresh-program-head",
            params: { reason: "stale-head", programId: "orders", currentHead: REV_B },
          },
        },
        run: null,
      },
    };
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.repair] = {
      status: 200,
      body: { revision: 1, kind: "started", programId: "orders", runId: "mgr1_2" },
    };
    requests.length = 0;
    const status = await workspace.generation("orders");
    expect(status.ok && status.value.run?.runId).toBe("mgr1_1");
    const cancelled = await workspace.cancel({ programId: "orders", runId: "mgr1_1" });
    expect(cancelled.ok && cancelled.value.kind).toBe("cancelled");
    const retried = await workspace.retry({ programId: "orders", expectedHead: null });
    expect(retried.ok && retried.value.kind === "refused" && retried.value.diagnostic.code).toBe(
      "KST_PROGRAM_HEAD_CONFLICT",
    );
    const repaired = await workspace.repair({
      programId: "orders",
      expectedHead: REV_A,
      problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
    });
    expect(repaired.ok && repaired.value.kind === "started" && repaired.value.runId).toBe("mgr1_2");
    expect(requests.map((row) => [row.url, row.body])).toEqual([
      [PROGRAM_WORKSPACE_GENERATION_PATHS_V1.generation, { revision: 1, programId: "orders" }],
      [
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.cancel,
        { revision: 1, programId: "orders", runId: "mgr1_1" },
      ],
      [
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.retry,
        { revision: 1, programId: "orders", expectedHead: null },
      ],
      [
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.repair,
        {
          revision: 1,
          programId: "orders",
          expectedHead: REV_A,
          problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        },
      ],
    ]);
    // An answer for another program is not this request's answer.
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.repair] = {
      status: 200,
      body: { revision: 1, kind: "started", programId: "sales", runId: "mgr1_3" },
    };
    expect((await workspace.repair({ programId: "orders", expectedHead: REV_A })).ok).toBe(false);

    // Save posts the provider's save route; Discard the workspace's own.
    answers[PROGRAM_WORKSPACE_GENERATION_PATHS_V1.save] = {
      status: 200,
      body: { revision: 1, kind: "saved", programId: "orders", savedHead: REV_A },
    };
    answers[PROGRAM_WORKSPACE_PATHS_V1.discard] = {
      status: 409,
      body: {
        kind: "refused",
        programId: "orders",
        diagnostics: [
          {
            code: "KST_PROGRAM_ENDED",
            fault: "user",
            message: "ended",
            repair: {
              id: "generate-fresh-program",
              params: { reason: "released", programId: "orders" },
            },
          },
        ],
      },
    };
    requests.length = 0;
    const kept = await workspace.save({ programId: "orders", expectedHead: REV_A });
    expect(kept.ok && kept.value.kind === "saved" && kept.value.savedHead).toBe(REV_A);
    const discarded = await workspace.discard("orders");
    expect(
      discarded.ok && discarded.value.kind === "refused" && discarded.value.diagnostics[0].code,
    ).toBe("KST_PROGRAM_ENDED");
    expect(requests.map((row) => [row.url, row.body])).toEqual([
      [
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.save,
        { revision: 1, programId: "orders", expectedHead: REV_A },
      ],
      [PROGRAM_WORKSPACE_PATHS_V1.discard, { revision: 1, programId: "orders" }],
    ]);
    // Opening and closing a program's view posts the view route.
    answers[PROGRAM_WORKSPACE_PATHS_V1.view] = {
      status: 200,
      body: { kind: "view", programId: "orders", open: true },
    };
    requests.length = 0;
    expect(await workspace.view("orders", true)).toEqual({
      ok: true,
      value: { kind: "view", programId: "orders", open: true },
    });
    expect(requests.map((row) => [row.url, row.body])).toEqual([
      [PROGRAM_WORKSPACE_PATHS_V1.view, { revision: 1, programId: "orders", open: true }],
    ]);
    expect((await workspace.view("other", true)).ok).toBe(false);

    answers[PROGRAM_WORKSPACE_PATHS_V1.programs] = {
      status: 200,
      body: { revision: 1, kind: "programs", programs: [{}], unreadable: [] },
    };
    const malformed = await workspace.programs();
    expect(malformed.ok).toBe(false);
    answers[PROGRAM_WORKSPACE_PATHS_V1.programs] = {
      status: 404,
      body: "project-program-unavailable",
    };
    expect(await workspace.programs()).toEqual({
      ok: false,
      message: "Programs are not available in this project yet.",
    });
  });
});

const REFUSAL = {
  code: "KST_PROGRAM_HEAD_CONFLICT",
  fault: "user",
  message: "no such program",
  repair: { id: "refresh-program-head", params: { reason: "missing", programId: "orders" } },
} as const;

describe("program source decoder", () => {
  const body = {
    kind: "source",
    programId: "orders",
    revisionId: REV_B,
    isHead: true,
    files: [{ path: "karst-programs/orders/Main.tsx", source: "<script>alert(1)</script>\n" }],
  };

  test("decodes the head source with its text untouched", () => {
    expect(ownProgramWorkspaceSourceV1("orders", body)).toEqual(body);
  });

  test("decodes a refusal with its diagnostics", () => {
    const refused = ownProgramWorkspaceSourceV1("orders", {
      kind: "refused",
      programId: "orders",
      diagnostics: [REFUSAL],
    });
    expect(refused.kind === "refused" && refused.diagnostics[0].code).toBe(
      "KST_PROGRAM_HEAD_CONFLICT",
    );
  });

  test("rejects an answer that is not this request's", () => {
    expect(() => ownProgramWorkspaceSourceV1("sales", body)).toThrow(/another query/);
    expect(() =>
      ownProgramWorkspaceSourceV1("sales", {
        kind: "refused",
        programId: "orders",
        diagnostics: [REFUSAL],
      }),
    ).toThrow(/another program/);
    expect(() => ownProgramWorkspaceSourceV1("orders", { ...body, kind: "history" })).toThrow();
    expect(() => ownProgramWorkspaceSourceV1("orders", { ...body, isHead: "yes" })).toThrow();
    expect(() => ownProgramWorkspaceSourceV1("orders", { ...body, revisionId: "rev" })).toThrow();
    expect(() => ownProgramWorkspaceSourceV1("orders", { ...body, extra: 1 })).toThrow();
    expect(() =>
      ownProgramWorkspaceSourceV1("orders", { ...body, files: [{ path: "", source: "" }] }),
    ).toThrow();
    expect(() =>
      ownProgramWorkspaceSourceV1("orders", { ...body, files: [{ path: "a.tsx", source: 1 }] }),
    ).toThrow();
    expect(() =>
      ownProgramWorkspaceSourceV1("orders", {
        kind: "refused",
        programId: "orders",
        diagnostics: [],
      }),
    ).toThrow();
  });

  test("the channel posts the source route and decodes its answer", async () => {
    const requests: unknown[] = [];
    const channel = createWorkspaceChannel({
      clientId: () => CLIENT,
      async fetch(url, init) {
        requests.push([url, JSON.parse(init.body as string)]);
        return new Response(JSON.stringify(body), { status: 200 });
      },
    });
    const read = await channel.source("orders");
    expect(read.ok && read.value.kind === "source" && read.value.files[0]?.path).toBe(
      "karst-programs/orders/Main.tsx",
    );
    expect(requests).toEqual([
      [PROGRAM_WORKSPACE_PATHS_V1.source, { revision: 1, programId: "orders" }],
    ]);
  });
});

describe("workspace source view", () => {
  interface Pending {
    readonly programId: string;
    readonly settle: (result: WorkspaceResult<ProgramWorkspaceSourceV1>) => void;
  }
  const sourceOf = (programId: string, revisionId: `mpr1_b3:${string}`, source: string) =>
    ({
      ok: true,
      value: {
        kind: "source",
        programId,
        revisionId,
        isHead: true,
        files: [{ path: `karst-programs/${programId}/Main.tsx`, source }],
      },
    }) satisfies WorkspaceResult<ProgramWorkspaceSourceV1>;

  function harness() {
    const pending: Pending[] = [];
    const channel = {
      programs: async () => ({
        ok: true,
        value: { revision: 1, kind: "programs", programs: [], unreadable: [] },
      }),
      source: (programId: string) =>
        new Promise<WorkspaceResult<ProgramWorkspaceSourceV1>>((settle) =>
          pending.push({ programId, settle }),
        ),
      view: async () => ({ ok: false, message: "offline" }),
    } as unknown as WorkspaceChannel;
    let dispose = () => {};
    const workspace = createRoot((release) => {
      dispose = release;
      return createHelmWorkspace({
        state: () => initialHelmState,
        conversation: () => null,
        channel,
        listOpen: () => false,
      });
    });
    const settled = async () => {
      await Promise.resolve();
      flush();
    };
    return { workspace, pending, settled, dispose: () => dispose() };
  }

  beforeEach(() => {
    sessionStorage.clear();
    delete (globalThis as Record<PropertyKey, unknown>)[HELM_WORKSPACE_GLOBAL];
  });

  test("reads the selected program's source, and hiding closes it", async () => {
    const { workspace, pending, settled, dispose } = harness();
    workspace.showSource(true);
    flush();
    expect(workspace.source().kind).toBe("closed");
    expect(pending).toHaveLength(0);

    workspace.open("orders");
    workspace.showSource(true);
    flush();
    expect(workspace.source()).toEqual({ kind: "loading", programId: "orders" });
    pending[0]!.settle(sourceOf("orders", REV_A, "export default 1;"));
    await settled();
    expect(workspace.source()).toEqual({
      kind: "read",
      programId: "orders",
      revisionId: REV_A,
      isHead: true,
      files: [{ path: "karst-programs/orders/Main.tsx", source: "export default 1;" }],
    });
    workspace.showSource(false);
    flush();
    expect(workspace.source().kind).toBe("closed");
    dispose();
  });

  test("a refusal shows as its code and message; a transport failure as its message", async () => {
    const { workspace, pending, settled, dispose } = harness();
    workspace.open("orders");
    workspace.showSource(true);
    pending[0]!.settle({
      ok: true,
      value: { kind: "refused", programId: "orders", diagnostics: [REFUSAL] },
    });
    await settled();
    expect(workspace.source()).toEqual({
      kind: "failed",
      programId: "orders",
      message: "KST_PROGRAM_HEAD_CONFLICT: no such program",
    });
    workspace.showSource(false);
    workspace.showSource(true);
    pending[1]!.settle({ ok: false, message: "The program request failed: offline" });
    await settled();
    expect(workspace.source()).toEqual({
      kind: "failed",
      programId: "orders",
      message: "The program request failed: offline",
    });
    dispose();
  });

  test("the list shows with nothing selected; open tools stay open, closing the shown one shows the list", () => {
    const { workspace, dispose } = harness();
    workspace.open("orders");
    workspace.open("sales");
    flush();
    expect(workspace.selected()).toBe("sales");
    workspace.showList();
    flush();
    expect([workspace.selected(), workspace.openIds()]).toEqual([null, ["orders", "sales"]]);
    workspace.select("orders");
    workspace.close("orders");
    flush();
    expect([workspace.selected(), workspace.openIds()]).toEqual([null, ["sales"]]);
    dispose();
  });

  test("an answer for a program no longer selected does not show", async () => {
    const { workspace, pending, settled, dispose } = harness();
    workspace.open("orders");
    workspace.open("sales");
    workspace.select("orders");
    workspace.showSource(true);
    workspace.select("sales");
    flush();
    expect(workspace.source().kind).toBe("closed");
    pending[0]!.settle(sourceOf("orders", REV_A, "orders source"));
    await settled();
    expect(workspace.source().kind).toBe("closed");

    // Reads overtaken by a selection change settle late and leave the current one alone.
    workspace.showSource(true);
    workspace.select("orders");
    workspace.showSource(true);
    workspace.select("sales");
    workspace.showSource(true);
    expect(pending.map((row) => row.programId)).toEqual(["orders", "sales", "orders", "sales"]);
    pending[3]!.settle(sourceOf("sales", REV_B, "current sales source"));
    pending[2]!.settle(sourceOf("orders", REV_B, "late orders source"));
    pending[1]!.settle(sourceOf("sales", REV_A, "earlier sales source"));
    await settled();
    const view = workspace.source();
    expect(view.kind === "read" && [view.programId, view.files[0]?.source]).toEqual([
      "sales",
      "current sales source",
    ]);

    // Closing the selected program also drops its source.
    workspace.close("sales");
    flush();
    expect(workspace.source().kind).toBe("closed");
    dispose();
  });
});

// While Helm has a program open, its client holds the program (`/__karst/program/view`). The
// open-tools model posts it, not a tool's mount: two panel bundles share the model's memory, so a
// handover never closes a view the other panel still shows.
describe("Helm's program views", () => {
  beforeEach(() => {
    sessionStorage.clear();
    delete (globalThis as Record<PropertyKey, unknown>)[HELM_WORKSPACE_GLOBAL];
  });

  function viewing() {
    const views: Array<[string, boolean]> = [];
    const channel = {
      programs: async () => ({
        ok: true,
        value: { revision: 1, kind: "programs", programs: [], unreadable: [] },
      }),
      history: async () => ({ ok: false, message: "offline" }),
      source: async () => ({ ok: false, message: "offline" }),
      view: async (programId: string, open: boolean) => {
        views.push([programId, open]);
        return { ok: true, value: { kind: "view", programId, open } };
      },
    } as unknown as WorkspaceChannel;
    /** One panel bundle's model; `dispose` unmounts it. */
    const mount = () => {
      let dispose = () => {};
      const workspace = createRoot((release) => {
        dispose = release;
        return createHelmWorkspace({
          state: () => initialHelmState,
          conversation: () => null,
          channel,
          listOpen: () => false,
        });
      });
      return { workspace, dispose: () => dispose() };
    };
    return { views, mount };
  }

  test("opening posts the view open once; closing, or the oldest tool's eviction at the bound, posts it closed", () => {
    const { views, mount } = viewing();
    const { workspace, dispose } = mount();
    // The list alone holds nothing.
    expect(views).toEqual([]);
    workspace.open("orders");
    workspace.showList();
    workspace.open("orders");
    workspace.select("orders");
    expect(views).toEqual([["orders", true]]);
    for (let index = 1; index <= 15; index += 1) workspace.open(`tool-${String(index)}`);
    expect(views.filter(([, open]) => !open)).toEqual([]);
    // The seventeenth tool evicts the oldest.
    workspace.open("tool-16");
    expect(views.slice(-2)).toEqual([
      ["tool-16", true],
      ["orders", false],
    ]);
    workspace.close("tool-5");
    workspace.close("tool-5");
    expect(views.slice(-1)).toEqual([["tool-5", false]]);
    // Unmounting the panel posts nothing: the client's end releases what it held.
    const posted = views.length;
    dispose();
    expect(views).toHaveLength(posted);
  });

  test("a panel handover keeps the view: the next panel posts its restored tools open, the unmounted one posts nothing", () => {
    const { views, mount } = viewing();
    const standalone = mount();
    standalone.workspace.open("orders");
    // The embedded panel mounts and restores the open tools; the standalone one is unmounted.
    const embedded = mount();
    standalone.dispose();
    expect(views).toEqual([
      ["orders", true],
      ["orders", true],
    ]);
    embedded.workspace.close("orders");
    expect(views.slice(-1)).toEqual([["orders", false]]);
    embedded.dispose();
  });

  test("a feed (re)open posts every open tool's view again", () => {
    const { views, mount } = viewing();
    const { workspace, dispose } = mount();
    workspace.open("orders");
    workspace.open("refunds");
    views.length = 0;
    document.dispatchEvent(
      new CustomEvent(PROGRAM_WORKSPACE_CHANGED_EVENT, { detail: { kind: "feed-open" } }),
    );
    expect(views).toEqual([
      ["orders", true],
      ["refunds", true],
    ]);
    // A change event naming one program posts nothing.
    document.dispatchEvent(
      new CustomEvent(PROGRAM_WORKSPACE_CHANGED_EVENT, { detail: { programId: "orders" } }),
    );
    expect(views).toHaveLength(2);
    dispose();
  });

  // Each panel bundle has its own model; they share only the open-tools list.
  const sharedOpen = () =>
    (globalThis as Record<PropertyKey, unknown> & { [HELM_WORKSPACE_GLOBAL]?: { open: string[] } })[
      HELM_WORKSPACE_GLOBAL
    ]?.open;
  const feedOpen = () =>
    document.dispatchEvent(
      new CustomEvent(PROGRAM_WORKSPACE_CHANGED_EVENT, { detail: { kind: "feed-open" } }),
    );

  test("a hidden panel's feed (re)open does not reopen a tool the shown panel closed", () => {
    const { views, mount } = viewing();
    const standalone = mount();
    standalone.workspace.open("orders");
    standalone.workspace.open("refunds");
    // The embedded panel mounts while the standalone one stays mounted, hidden.
    const embedded = mount();
    embedded.workspace.close("orders");
    views.length = 0;
    feedOpen();
    expect(views).toEqual([
      ["refunds", true],
      ["refunds", true],
    ]);
    expect(sharedOpen()).toEqual(["refunds"]);
    standalone.dispose();
    embedded.dispose();
  });

  test("a hidden panel's open evicts from the shared list, not from its stale copy", () => {
    const { views, mount } = viewing();
    const standalone = mount();
    for (let index = 1; index <= 16; index += 1) standalone.workspace.open(`tool-${String(index)}`);
    const embedded = mount();
    embedded.workspace.close("tool-1");
    embedded.workspace.open("orders");
    views.length = 0;
    // The hidden panel opens a tool (its auto-open saw a save): the shared list is full.
    standalone.workspace.open("refunds");
    expect(views).toEqual([
      ["refunds", true],
      ["tool-2", false],
    ]);
    expect(sharedOpen()).toEqual([
      ...Array.from({ length: 14 }, (_, index) => `tool-${String(index + 3)}`),
      "orders",
      "refunds",
    ]);
    standalone.dispose();
    embedded.dispose();
  });

  test("a view post with no answer gives up after its bound, so later view posts still go", async () => {
    vi.useFakeTimers();
    try {
      const sent: unknown[] = [];
      const channel = createWorkspaceChannel({
        clientId: () => CLIENT,
        fetch: (_url, init) => {
          sent.push(JSON.parse(init.body as string));
          if (sent.length === 1)
            return new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
            });
          return Promise.resolve(
            new Response(JSON.stringify({ kind: "view", programId: "orders", open: true }), {
              status: 200,
            }),
          );
        },
      });
      const hung = channel.view("orders", false);
      const next = channel.view("orders", true);
      await vi.advanceTimersByTimeAsync(WORKSPACE_VIEW_TIMEOUT_MS - 1);
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect((await hung).ok).toBe(false);
      expect((await next).ok).toBe(true);
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the channel sends view posts one after another, so a close and a quick reopen keep their order", async () => {
    const sent: Array<{ body: unknown; answer: (response: Response) => void }> = [];
    const channel = createWorkspaceChannel({
      clientId: () => CLIENT,
      fetch: (_url, init) =>
        new Promise<Response>((answer) => {
          sent.push({ body: JSON.parse(init.body as string), answer });
        }),
    });
    const answer = (open: boolean) =>
      new Response(JSON.stringify({ kind: "view", programId: "orders", open }), { status: 200 });
    const closing = channel.view("orders", false);
    const reopening = channel.view("orders", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.map((row) => row.body)).toEqual([
      { revision: 1, programId: "orders", open: false },
    ]);
    sent[0]!.answer(answer(false));
    expect((await closing).ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.map((row) => row.body)).toEqual([
      { revision: 1, programId: "orders", open: false },
      { revision: 1, programId: "orders", open: true },
    ]);
    sent[1]!.answer(answer(true));
    expect((await reopening).ok).toBe(true);
  });
});

describe("auto-open of a program this tab saw saved", () => {
  beforeEach(() => {
    sessionStorage.clear();
    delete (globalThis as Record<PropertyKey, unknown>)[HELM_WORKSPACE_GLOBAL];
  });

  /** A `source_edit` call; completed, it saved its program's first revision `REV_A`. */
  const edit = (toolCallId: string, status: "running" | "completed", programId: string) => {
    const savedBasis = { kind: "program", intent: "update", head: REV_A };
    const text = JSON.stringify({
      revision: 1,
      target: { kind: "program", programId },
      status: "saved",
      basis: savedBasis,
      savedBasis,
      draft: { generation: 1, dirty: false, invalidated: false },
      diagnostics: [],
    });
    return Object.freeze({
      kind: "tool",
      key: `${toolCallId}:0`,
      toolCallId,
      toolName: "source_edit",
      status,
      argsText: "{}",
      ...(status === "completed"
        ? {
            result: {
              content: [{ type: "text", text }],
              details: { mcpTool: "source_edit", result: { content: [{ type: "text", text }] } },
            },
          }
        : {}),
    }) as HelmToolPart;
  };
  const text = (key: string, value: string): HelmPart =>
    Object.freeze({ kind: "text", key: `${key}:1`, text: value }) as HelmPart;
  /** Counts the reads of every assistant message's parts: the walk's work. */
  let partReads = 0;
  const assistant = (key: string, parts: readonly HelmPart[]): HelmMessage => {
    const message = { role: "assistant", key, timestamp: 0, provider: "p", model: "m" };
    Object.defineProperty(message, "stopReason", { enumerable: true, value: "toolUse" });
    Object.defineProperty(message, "parts", {
      enumerable: true,
      get: () => {
        partReads += 1;
        return parts;
      },
    });
    return Object.freeze(message) as HelmMessage;
  };
  const user = (key: string): HelmMessage =>
    Object.freeze({ role: "user", key, timestamp: 0, parts: [] }) as HelmMessage;

  function mounted() {
    const histories: string[] = [];
    const channel = {
      programs: async () => ({
        ok: true,
        value: { revision: 1, kind: "programs", programs: [], unreadable: [] },
      }),
      // Each program's history: its head is the save's revision, with no base (a creation).
      history: async (programId: string) => {
        histories.push(programId);
        return {
          ok: true,
          value: {
            kind: "history",
            programId,
            head: REV_A,
            revisions: [{ revisionId: REV_A, baseRevisionId: null }],
          },
        };
      },
      source: async () => ({ ok: false, message: "offline" }),
      view: async (programId: string, open: boolean) => ({
        ok: true,
        value: { kind: "view", programId, open },
      }),
    } as unknown as WorkspaceChannel;
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([]);
    const [conversation, setConversation] = createSignal<string | null>("c1");
    let dispose = () => {};
    const workspace = createRoot((release) => {
      dispose = release;
      return createHelmWorkspace({
        state: () => ({ ...initialHelmState, messages: messages() }),
        conversation,
        channel,
        listOpen: () => false,
      });
    });
    return {
      workspace,
      histories,
      show(next: readonly HelmMessage[]) {
        setMessages(next);
        flush();
      },
      select(id: string) {
        setConversation(id);
        flush();
      },
      async settled() {
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
        flush();
      },
      dispose: () => dispose(),
    };
  }

  test("a save this tab saw running opens its program once it completes; one first seen done does not", async () => {
    const page = mounted();
    page.show([user("u0"), assistant("m0", [edit("old", "completed", "ledger")])]);
    page.show([
      user("u0"),
      assistant("m0", [edit("old", "completed", "ledger")]),
      user("u1"),
      assistant("m1", [edit("e1", "running", "orders")]),
    ]);
    await page.settled();
    expect(page.histories).toEqual([]);
    page.show([
      user("u0"),
      assistant("m0", [edit("old", "completed", "ledger")]),
      user("u1"),
      assistant("m1", [edit("e1", "completed", "orders")]),
    ]);
    await page.settled();
    expect(page.histories).toEqual(["orders"]);
    expect(page.workspace.openIds()).toEqual(["orders"]);
    expect(page.workspace.selected()).toBe("orders");
    page.dispose();
  });

  test("a streamed delta's walk does not grow with the conversation", async () => {
    /** Parts reads per delta of a reply streaming after `earlier` finished saves. */
    const perDelta = async (earlier: number): Promise<number> => {
      const page = mounted();
      const before: HelmMessage[] = [];
      for (let index = 0; index < earlier; index += 1)
        before.push(
          user(`u${String(index)}`),
          assistant(`m${String(index)}`, [edit(`c${String(index)}`, "completed", "ledger")]),
        );
      page.show([...before, user("ask")]);
      const deltas = 20;
      partReads = 0;
      for (let delta = 1; delta <= deltas; delta += 1)
        page.show([
          ...before,
          user("ask"),
          assistant("live", [text("live", "x".repeat(delta)), edit("e1", "running", "orders")]),
        ]);
      const reads = partReads / deltas;
      page.show([
        ...before,
        user("ask"),
        assistant("live", [text("live", "done"), edit("e1", "completed", "orders")]),
      ]);
      await page.settled();
      expect(page.workspace.openIds()).toEqual(["orders"]);
      page.dispose();
      return reads;
    };
    const few = await perDelta(5);
    const many = await perDelta(100);
    expect({ few, many }).toEqual({ few: 1, many: 1 });
  });

  test("warm = cold: skipping the messages walked last time opens what walking every message opens", async () => {
    // Each shape the walk skips, then a cold run that copies every message at each step, so no
    // message is the one walked before.
    const u = user("u");
    const a1 = assistant("a1", [edit("e1", "running", "alpha")]);
    const a2 = assistant("a2", [edit("e2", "running", "beta")]);
    const a2Text = assistant("a2", [text("a2", "more"), edit("e2", "running", "beta")]);
    const a1Done = assistant("a1", [edit("e1", "completed", "alpha")]);
    const a2Done = assistant("a2", [text("a2", "more"), edit("e2", "completed", "beta")]);
    const inserted = user("inserted");
    const a3 = assistant("a3", [edit("e3", "running", "gamma")]);
    const a3Done = assistant("a3", [edit("e3", "completed", "gamma")]);
    const a4 = assistant("a4", [edit("e4", "running", "delta")]);
    const a4Done = assistant("a4", [edit("e4", "completed", "delta")]);
    const steps: readonly (readonly HelmMessage[] | string)[] = [
      [u, a1],
      // A delta to the open message.
      [u, a1, a2],
      [u, a1, a2Text],
      // An earlier message's call ends; the later one is the same object.
      [u, a1Done, a2Text],
      // A message inserted before the rest: every later message moves.
      [u, inserted, a1Done, a2Text],
      [u, inserted, a1Done, a2Done],
      // Another conversation shown with the same message objects: it walks them again, so its
      // running call is seen there and its save opens.
      [u, a3],
      "c2",
      [u, a3Done],
      "c1",
      // The messages start again.
      [],
      [a4],
      [a4Done],
    ];
    const copy = (message: HelmMessage): HelmMessage =>
      message.role === "assistant"
        ? assistant(message.key, [...message.parts])
        : (Object.freeze({ ...message }) as HelmMessage);
    const run = async (cold: boolean) => {
      const page = mounted();
      for (const step of steps) {
        if (typeof step === "string") page.select(step);
        else page.show(cold ? step.map(copy) : step);
        await page.settled();
      }
      const result = { histories: [...page.histories], open: page.workspace.openIds() };
      page.dispose();
      return result;
    };
    const warm = await run(false);
    expect(warm).toEqual(await run(true));
    expect(warm).toEqual({
      histories: ["alpha", "beta", "gamma", "delta"],
      open: ["alpha", "beta", "gamma", "delta"],
    });
  });
});
