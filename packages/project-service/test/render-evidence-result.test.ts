/**
 * `rendered` on a conversation's write results (Render evidence, `helm.md`; plan S4): the grant's
 * surface asks once per saved project mutation and frames the result again; every other result
 * returns as the base surface framed it.
 */
import { describe, expect, it } from "vitest";
import { projectionFor } from "../../authoring-surface/src/serving";
import type { AppRequestResultV1 } from "@karst/authoring-surface/app-tools-contract";
import type { ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import type { SourceTargetRenderedV1 } from "@karst/authoring-surface/source-target-contract";
import { framedSourceTargetWriteResultV1 } from "@karst/authoring-surface/source-target-tools";
import type { ToolInvocationContextV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  compileConversationGrant,
  createProjectAgentCompositionMaterial,
  terminalAttachmentBinding,
  type ConversationGrantBindingV1,
  type ConversationGrantPortsV1,
  type ProjectAgentComposition,
} from "../src/agent-composition.js";
import { appRequestRefusedV1 } from "../src/app-request-result.js";
import { conversationPolicyV1 } from "../src/conversation-policy.js";
import { validateKarstConfiguration } from "../src/definition.js";
import {
  RENDERED_MAX_BYTES,
  withObserve,
  type RenderEvidenceRequestV1,
} from "../src/render-evidence.js";
import { observeRoutesV1, type ObserveRouteFactsV1 } from "../src/render-evidence-routes.js";
import { createServerFunctionFailures } from "../src/server-function-failures.js";

const RECORD = `aprr3_b3:${"2".repeat(32)}`;
const SNAPSHOT = Object.freeze({
  revision: 3,
  accepted: { acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`, acceptedRecordId: RECORD },
  head: { sessionId: "s", walEpoch: "e", seq: 4, projectId: `npr2_b3:${"3".repeat(32)}` },
  derivationContextId: `dc1_b3:${"4".repeat(32)}`,
});
const PROJECT = { kind: "project" } as const;
const BASIS = { kind: "project", snapshot: SNAPSHOT } as const;
const DRAFT = { generation: 1, dirty: false, invalidated: false };
const CONTEXT: ToolInvocationContextV1 = Object.freeze({
  revision: 1,
  invocationId: "ati1_b3:0123456789abcdef0123456789abcdef",
  transport: "mcp",
});
const SHOWN: SourceTargetRenderedV1 = {
  outcome: "shown",
  pages: [{ route: "/tasks", update: "in-place", shows: ["src/app.tsx"], failures: [] }],
};

const material = createProjectAgentCompositionMaterial({
  admissionRuntime: "native",
  configuration: validateKarstConfiguration({
    data: { database: { kind: "pglite" } },
    agent: { protocols: ["bash", "patch", "source-edit"] },
  }),
  configurationPath: "/project/karst.config.json",
  clientEnabled: true,
  servingProjection: projectionFor(undefined),
});

const saved = (fields: Record<string, unknown> = {}) => ({
  revision: 1,
  target: PROJECT,
  basis: BASIS,
  status: "saved",
  draft: DRAFT,
  savedBasis: BASIS,
  diagnostics: [],
  ...fields,
});
const ran = (edit: unknown) => ({
  revision: 1,
  target: PROJECT,
  basis: BASIS,
  draftBasis: BASIS,
  draft: DRAFT,
  diagnostics: [],
  outcome: "ran",
  rows: [{ stdout: "ok\n", stderr: "", exitCode: 0, truncated: false, edit }],
});
const recovered = (result: unknown) => ({
  revision: 1,
  target: PROJECT,
  outcome: "recovered",
  result,
});
const modules = [
  {
    path: "src/shell.tsx",
    change: "spliced",
    lineCount: 3,
    changedLines: [[1, 1]],
    diff: "@@\n-a\n+b\n",
  },
];

/** A base composition whose surface answers each tool with the framed domain `answers` holds. */
function baseAnswering(answers: Record<string, unknown>): ProjectAgentComposition {
  const surface: ToolSurface = {
    specs: material.manifest.tools,
    has: (name) => Object.hasOwn(answers, name),
    call: async (name) => answers[name],
  };
  return { ...material, surface };
}

interface Asked {
  readonly request: RenderEvidenceRequestV1;
  readonly signal: AbortSignal | undefined;
}

/** A conversation's grant over `answers`, its port answering `answer` and recording each question. */
function grant(
  answers: Record<string, unknown>,
  answer: (
    request: RenderEvidenceRequestV1,
  ) => Promise<SourceTargetRenderedV1 | undefined> = async () => SHOWN,
  binding: ConversationGrantBindingV1 = { policy: conversationPolicyV1("standard") },
  ported: Pick<ConversationGrantPortsV1, "observeRoutes" | "serverFailures"> = {},
) {
  const asked: Asked[] = [];
  let marks = 0;
  const surface = compileConversationGrant(baseAnswering(answers), binding, {
    ask: async () => undefined,
    askQuestions: async () => undefined,
    readPage: async () => undefined,
    readServerFailures: async () => undefined,
    appRequest: async () => undefined as never,
    renderEvidence: async (request, signal) => {
      asked.push({ request, signal });
      return answer(request);
    },
    serverFailures: { mark: () => (marks += 1), since: () => [] },
    ...ported,
  }).surface;
  return { surface, asked, marks: () => marks };
}

const framed = (value: Record<string, unknown>) => framedSourceTargetWriteResultV1(value);

describe("a saved project write in a conversation carries rendered", () => {
  it.each<[string, Record<string, unknown>, readonly string[], (rendered: unknown) => unknown]>([
    [
      "apply_patch",
      saved({ paths: ["src/app.tsx"] }),
      ["src/app.tsx"],
      (rendered) => saved({ paths: ["src/app.tsx"], rendered }),
    ],
    [
      "source_edit",
      saved({ paths: ["src/app.tsx", "src/b.ts"] }),
      ["src/app.tsx", "src/b.ts"],
      (rendered) => saved({ paths: ["src/app.tsx", "src/b.ts"], rendered }),
    ],
    [
      "application_write",
      saved({ modules, entries: [{ index: 0, outcome: "changed" }] }),
      ["src/shell.tsx"],
      (rendered) => saved({ modules, entries: [{ index: 0, outcome: "changed" }], rendered }),
    ],
    [
      "accept_draft",
      saved({ paths: ["src/app.tsx"] }),
      ["src/app.tsx"],
      (rendered) => saved({ paths: ["src/app.tsx"], rendered }),
    ],
    [
      "bash",
      ran(saved({ paths: ["src/app.tsx"] })),
      ["src/app.tsx"],
      (rendered) => ran(saved({ paths: ["src/app.tsx"], rendered })),
    ],
  ])(
    "%s asks once with its record and paths, and frames the field in",
    async (tool, domain, paths, expected) => {
      const { surface, asked, marks } = grant({ [tool]: framed(domain) });
      const result = await surface.call(tool, {}, CONTEXT);
      expect(asked).toEqual([{ request: { acceptedRecordId: RECORD, paths }, signal: undefined }]);
      expect(marks()).toBe(1);
      // The bytes the model reads are the base's fit of the same domain with the field.
      expect(result).toEqual(framed(expected(SHOWN) as Record<string, unknown>));
    },
  );

  it("a save on a dirty draft asks about the request's paths and the rest of the draft", async () => {
    // The tool surface names the request's path first, then the draft's other changed paths.
    const paths = ["src/b.tsx", "src/a.tsx"];
    const { surface, asked } = grant({ source_edit: framed(saved({ paths })) });
    await surface.call("source_edit", {}, CONTEXT);
    expect(asked.map((row) => row.request)).toEqual([{ acceptedRecordId: RECORD, paths }]);
  });

  it("a recovery asks without waiting, with the paths the commit point stored", async () => {
    const paths = ["src/a.tsx", "src/b.tsx"];
    const domain = recovered(saved({ paths }));
    const superseded: SourceTargetRenderedV1 = { outcome: "not-observed", reason: "superseded" };
    const { surface, asked } = grant({ recover_write: framed(domain) }, async () => superseded);
    const result = await surface.call("recover_write", {}, CONTEXT);
    expect(asked.map((row) => row.request)).toEqual([
      { acceptedRecordId: RECORD, paths, wait: false },
    ]);
    expect(result).toEqual(framed(recovered(saved({ paths, rendered: superseded }))));
  });

  it("an application and a program chat with the project target carry it too", async () => {
    for (const binding of [
      { policy: conversationPolicyV1("reduced") },
      { boundProgram: "orders", policy: conversationPolicyV1("program") },
    ]) {
      const { surface, asked } = grant(
        { source_edit: framed(saved({ paths: ["src/app.tsx"] })) },
        undefined,
        binding,
      );
      const result = (await surface.call("source_edit", {}, CONTEXT)) as {
        structuredContent: Record<string, unknown>;
      };
      expect(result.structuredContent.rendered, binding.policy.preset).toEqual(SHOWN);
      expect(asked, binding.policy.preset).toHaveLength(1);
    }
  });
});

describe("every other result returns as the base framed it", () => {
  const program = { kind: "program", programId: "orders" } as const;
  const programBasis = { kind: "program", intent: "update", head: `mpr1_b3:${"5".repeat(32)}` };
  const results: readonly (readonly [string, string, unknown])[] = [
    ["a refused write", "source_edit", framed(saved({ status: "refused", paths: ["src/a.tsx"] }))],
    ["a drafted write", "apply_patch", framed(saved({ status: "drafted", paths: ["src/a.tsx"] }))],
    [
      "a program save",
      "source_edit",
      framed(
        saved({
          target: program,
          basis: programBasis,
          savedBasis: programBasis,
          paths: ["karst-programs/orders/main.tsx"],
        }),
      ),
    ],
    [
      "a dry run",
      "application_write",
      framed({
        revision: 1,
        target: PROJECT,
        basis: BASIS,
        draft: DRAFT,
        diagnostics: [],
        outcome: "unchanged",
      }),
    ],
    [
      "a bash run that wrote nothing",
      "bash",
      framed({
        ...ran(undefined),
        rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false }],
      }),
    ],
    [
      "an unknown invocation",
      "recover_write",
      framed({ revision: 1, target: PROJECT, outcome: "unknown-invocation", result: null }),
    ],
    [
      "a refusal before any target",
      "accept_draft",
      framed({
        revision: 1,
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", fault: "user", message: "x" }],
      }),
    ],
    ["a read", "source_list", framed(saved())],
    // Rebuilt after a restart, or fitted to its material fields: no path, so no claim.
    ["a save that names no path", "source_edit", framed(saved())],
    ["a recovery that names no path", "recover_write", framed(recovered(saved()))],
  ];

  it.each(results)("%s", async (_, tool, result) => {
    const { surface, asked } = grant({ [tool]: result });
    expect(await surface.call(tool, {}, CONTEXT)).toBe(result);
    expect(asked).toEqual([]);
  });

  it("a terminal attachment's results are the base's own, and it never asks", async () => {
    const result = framed(saved({ paths: ["src/app.tsx"] }));
    for (const harness of [undefined, "claude"] as const) {
      const { surface, asked, marks } = grant(
        { source_edit: result },
        undefined,
        terminalAttachmentBinding(harness),
      );
      expect(await surface.call("source_edit", {}, CONTEXT), harness).toBe(result);
      expect(asked, harness).toEqual([]);
      expect(marks(), harness).toBe(0);
    }
  });

  it("a result the fit cannot frame again with the field is the base's: the save stands", async () => {
    const result = framed(saved({ paths: ["src/app.tsx"] }));
    // Material, so never shed: past the bound the fit throws KST_INTERNAL_FAULT.
    const huge: SourceTargetRenderedV1 = {
      outcome: "partly-shown",
      notShown: Array.from({ length: 2_000 }, (_, index) => `src/${"n".repeat(60)}${index}.tsx`),
    };
    expect(() => framed(saved({ paths: ["src/app.tsx"], rendered: huge }))).toThrow(
      expect.objectContaining({ code: "KST_INTERNAL_FAULT" }),
    );
    const { surface, asked } = grant({ source_edit: result }, async () => huge);
    expect(await surface.call("source_edit", {}, CONTEXT)).toBe(result);
    expect(asked).toHaveLength(1);
  });

  it("a conversation no child holds answers undefined, and the result is the base's", async () => {
    const result = framed(saved({ paths: ["src/app.tsx"] }));
    const { surface, asked } = grant({ source_edit: result }, async () => undefined);
    expect(await surface.call("source_edit", {}, CONTEXT)).toBe(result);
    expect(asked).toHaveLength(1);
  });
});

describe("the ports: server failures, abort and a failed request", () => {
  const failure = (entry: string, text: string) => ({ entry, text });
  /** A grant over serving's answer and a real failure ring, as the runtime binds them. */
  function ported(
    serving: (
      request: RenderEvidenceRequestV1,
      signal?: AbortSignal,
    ) => Promise<SourceTargetRenderedV1 | undefined>,
    binding: ConversationGrantBindingV1 = { policy: conversationPolicyV1("standard") },
    during?: (failures: ReturnType<typeof createServerFunctionFailures>) => void,
  ) {
    const failures = createServerFunctionFailures(() => {});
    failures.record(failure("src/server/old.ts#before", "recorded before the call"));
    const result = framed(saved({ paths: ["src/app.tsx"] }));
    const base = baseAnswering({ source_edit: result });
    // The save's delivery runs inside the base call: a failure recorded there is the call's.
    const surface = compileConversationGrant(
      {
        ...base,
        surface: {
          ...base.surface,
          call: async (name, args, context, signal) => {
            during?.(failures);
            return base.surface.call(name, args, context, signal);
          },
        },
      },
      binding,
      {
        ask: async () => undefined,
        askQuestions: async () => undefined,
        readPage: async () => undefined,
        readServerFailures: async () => undefined,
        appRequest: async () => undefined as never,
        renderEvidence: serving,
        serverFailures: failures,
      },
    ).surface;
    return { surface, failures, result };
  }
  const renderedOf = (result: unknown) =>
    (result as { structuredContent: { rendered?: unknown } }).structuredContent.rendered;

  it("the ring's rows from the call's start are added, cut to 240 characters, and fail the answer", async () => {
    const { surface } = ported(
      async () => SHOWN,
      undefined,
      (failures) => {
        failures.record(
          failure("src/server/tasks.ts#list", `no such table: tasks\n${"x".repeat(400)}`),
        );
      },
    );
    expect(renderedOf(await surface.call("source_edit", {}, CONTEXT))).toEqual({
      outcome: "failed",
      pages: SHOWN.pages,
      serverFailures: [
        { entry: "src/server/tasks.ts#list", text: `no such table: tasks ${"x".repeat(218)}…` },
      ],
    });
  });

  it("at most 4 rows, the rest counted; a not-served answer keeps its reason and hold", async () => {
    const held: SourceTargetRenderedV1 = {
      outcome: "not-observed",
      reason: "not-served",
      held: { code: "KST_AUTHORING_STOPPED", message: "delivery held" },
    };
    const { surface } = ported(
      async () => held,
      undefined,
      (failures) => {
        for (let index = 0; index < 6; index += 1)
          failures.record(failure(`src/s.ts#f${index}`, "x"));
      },
    );
    expect(renderedOf(await surface.call("source_edit", {}, CONTEXT))).toEqual({
      ...held,
      serverFailures: [0, 1, 2, 3].map((index) => failure(`src/s.ts#f${index}`, "x")),
      omitted: { serverFailures: 2 },
    });
  });

  it("without read_server_failures no rows are added", async () => {
    const binding = {
      boundProgram: "orders",
      policy: conversationPolicyV1("program", { projectTarget: false }),
    };
    const { surface } = ported(
      async () => SHOWN,
      binding,
      (failures) => {
        failures.record(failure("src/server/tasks.ts#list", "boom"));
      },
    );
    expect(renderedOf(await surface.call("source_edit", {}, CONTEXT))).toEqual(SHOWN);
  });

  it("the call's signal reaches the wait, which answers with what arrived when it aborts", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const timeout: SourceTargetRenderedV1 = { outcome: "not-observed", reason: "timeout" };
    const { surface } = ported(
      (_, signal) =>
        new Promise((resolve) => {
          seen = signal;
          signal?.addEventListener("abort", () => resolve(timeout), { once: true });
          controller.abort();
        }),
    );
    const result = await surface.call("source_edit", {}, CONTEXT, controller.signal);
    expect(seen).toBe(controller.signal);
    expect(renderedOf(result)).toEqual(timeout);
  });

  it("a rejected request answers not-observed, timeout", async () => {
    const { surface } = ported(async () => {
      throw new Error("the serving port failed");
    });
    expect(renderedOf(await surface.call("source_edit", {}, CONTEXT))).toEqual({
      outcome: "not-observed",
      reason: "timeout",
    });
  });
});

describe("an app request's log: the server failures recorded during it", () => {
  const OBSERVED: AppRequestResultV1 = {
    outcome: "ok",
    ended: "completed",
    from: "/tasks",
    page: { snapshotId: "page_1" } as never,
    log: { entries: [{ kind: "error", text: "TypeError: x is undefined" }] },
  };
  /** A grant whose tab answers `answer`, a server failure recorded while it does. */
  function observing(
    answer: AppRequestResultV1,
    binding: ConversationGrantBindingV1 = { policy: conversationPolicyV1("standard") },
    during: readonly { entry: string; text: string }[] = [
      { entry: "src/server/tasks.ts#list", text: `no such table: tasks\n${"x".repeat(400)}` },
    ],
  ) {
    const failures = createServerFunctionFailures(() => {});
    failures.record({ entry: "src/server/old.ts#before", text: "recorded before the call" });
    const asked: unknown[] = [];
    const surface = compileConversationGrant(baseAnswering({}), binding, {
      ask: async () => undefined,
      askQuestions: async () => undefined,
      readPage: async () => undefined,
      readServerFailures: async () => undefined,
      appRequest: async (request) => {
        asked.push(request);
        for (const row of during) failures.record(row);
        return answer;
      },
      renderEvidence: async () => undefined,
      serverFailures: failures,
    }).surface;
    return { surface, asked };
  }

  it("a chat with the project target reads them beside the page's entries, cleaned and cut to 240 characters", async () => {
    const { surface, asked } = observing(OBSERVED);
    expect(
      await surface.call("app_observe", { intent: "List tasks", route: "/tasks" }, CONTEXT),
    ).toEqual({
      ...OBSERVED,
      log: {
        ...OBSERVED.log,
        serverFailures: [
          { entry: "src/server/tasks.ts#list", text: `no such table: tasks ${"x".repeat(218)}…` },
        ],
      },
    });
    expect(asked).toEqual([{ kind: "observe", intent: "List tasks", route: "/tasks" }]);
  });

  it("a call after the chat's data tools wrote rows asks the tab to read its queries again, once", async () => {
    const { surface, asked } = observing(OBSERVED, undefined, []);
    await surface.call("data_create", { collection: "tickets", values: {} }, CONTEXT);
    await surface.call("app_observe", { intent: "Look" }, CONTEXT);
    await surface.call("app_observe", { intent: "Look again" }, CONTEXT);
    expect(asked).toEqual([
      { kind: "observe", intent: "Look", rowsWritten: true },
      { kind: "observe", intent: "Look again" },
    ]);
    // A refused call keeps the mark for the next one.
    const refusing = observing(appRequestRefusedV1("observe", "tab-busy"), undefined, []);
    await refusing.surface.call(
      "data_update",
      { collection: "tickets", where: {}, data: {} },
      CONTEXT,
    );
    await refusing.surface.call("app_observe", { intent: "  " }, CONTEXT);
    await refusing.surface.call("app_observe", { intent: "Look" }, CONTEXT);
    await refusing.surface.call("app_observe", { intent: "Look again" }, CONTEXT);
    expect(refusing.asked).toEqual([
      { kind: "observe", intent: "Look", rowsWritten: true },
      { kind: "observe", intent: "Look again", rowsWritten: true },
    ]);
  });

  it("a refusal with no log of its own carries them too; a request with none recorded is the tab's answer", async () => {
    const refused = appRequestRefusedV1("observe", "stopped-by-user");
    expect(refused).not.toHaveProperty("log");
    const { surface } = observing(refused);
    expect(await surface.call("app_observe", { intent: "Look" }, CONTEXT)).toEqual({
      ...refused,
      log: {
        entries: [],
        serverFailures: [
          { entry: "src/server/tasks.ts#list", text: `no such table: tasks ${"x".repeat(218)}…` },
        ],
      },
    });
    const quiet = observing(OBSERVED, undefined, []);
    expect(await quiet.surface.call("app_observe", { intent: "Look" }, CONTEXT)).toBe(OBSERVED);
  });

  it("a chat without the project target reads none: the server's errors are the author's", async () => {
    const binding = {
      boundProgram: "orders",
      policy: conversationPolicyV1("program", { projectTarget: false }),
    };
    const { surface } = observing(OBSERVED, binding);
    expect(surface.has("app_observe")).toBe(true);
    expect(surface.has("read_server_failures")).toBe(false);
    expect(await surface.call("app_observe", { intent: "Look" }, CONTEXT)).toBe(OBSERVED);
  });

  it("a call that is refused before it is sent asks nothing and reads no failure", async () => {
    const { surface, asked } = observing(OBSERVED);
    const result = (await surface.call(
      "app_observe",
      { intent: "Look", surplus: true },
      CONTEXT,
    )) as {
      outcome: string;
    };
    expect(result).toMatchObject({ outcome: "refused" });
    expect(result).not.toHaveProperty("log");
    expect(asked).toEqual([]);
  });
});

describe("observe: the routes a hinted answer names", () => {
  const SETTINGS = "src/routes/settings.tsx";
  const BOOK = "src/routes/books/[id].tsx";
  const HEADER = "src/components/header.tsx";
  const fileRoute = (file: string, fullPath: string, role: "page" | "layout" = "page") => ({
    routeId: `fr_${file}`,
    parentId: null,
    role,
    file,
    path: fullPath,
    fullPath,
    config: false,
  });
  /** The file-page structure a file-pages project's image binds. */
  const FILE_PAGES: NonNullable<ObserveRouteFactsV1["filePages"]> = {
    routes: [
      fileRoute("src/routes/books.tsx", "/books", "layout"),
      fileRoute(SETTINGS, "/settings"),
      fileRoute(BOOK, "/books/:id"),
      fileRoute("src/routes/docs/[[page]].tsx", "/docs/:page?"),
      fileRoute("src/routes/files/[...rest].tsx", "/files/*rest"),
    ],
  };
  /**
   * A projection: `/settings` renders Settings, which renders Header; `/tasks` renders Tasks, which
   * renders Card, which renders Header; `/about` renders About, which uses Header's TITLE;
   * `/books/:id` renders Book and the root layout renders Shell, both rendering Header.
   */
  const PROJECTION: NonNullable<ObserveRouteFactsV1["projection"]> = {
    modules: new Map([
      ["routes/settings", SETTINGS],
      ["routes/tasks", "src/routes/tasks.tsx"],
      ["routes/about", "src/routes/about.tsx"],
      ["routes/books/[id]", BOOK],
      ["components/header", HEADER],
      ["components/card", "src/components/card.tsx"],
      ["components/shell", "src/components/shell.tsx"],
    ]),
    edges: [
      { kind: "renders", from: "route:/settings", to: "decl:routes/settings#Settings" },
      { kind: "renders", from: "route:/tasks", to: "decl:routes/tasks#Tasks" },
      { kind: "renders", from: "route:/about", to: "decl:routes/about#About" },
      { kind: "renders", from: "route:/books/:id", to: "decl:routes/books/[id]#Book" },
      { kind: "renders", from: "route:/~layout", to: "decl:components/shell#Shell" },
      {
        kind: "renders",
        from: "decl:routes/settings#Settings",
        to: "decl:components/header#Header",
      },
      { kind: "renders", from: "decl:routes/tasks#Tasks", to: "decl:components/card#Card" },
      { kind: "renders", from: "decl:components/card#Card", to: "decl:components/header#Header" },
      {
        kind: "renders",
        from: "decl:routes/books/[id]#Book",
        to: "decl:components/header#Header",
      },
      { kind: "renders", from: "decl:components/shell#Shell", to: "decl:components/header#Header" },
      { kind: "uses", from: "decl:routes/about#About", to: "decl:components/header#TITLE" },
      { kind: "reads", from: "decl:routes/tasks#Tasks", to: "collection:tasks" },
    ],
  };
  const notShownOf = (notShown: readonly string[]): SourceTargetRenderedV1 => ({
    outcome: "not-observed",
    reason: "not-shown",
    pages: [{ route: "/tasks", update: "in-place", shows: [], failures: [] }],
    notShown,
  });
  /** Serving's answer when the turn's sender can run `app_observe`: `observe` with no route. */
  const hinted = (rendered: SourceTargetRenderedV1) => withObserve(rendered, []);

  /** A `source_edit` save answered `rendered`, its routes looked up in `facts`. */
  async function savedWith(
    rendered: SourceTargetRenderedV1,
    facts: ObserveRouteFactsV1 | "throws" | "unbound",
    failures: readonly { entry: string; text: string; at: string }[] = [],
  ) {
    const lookups: [string, readonly string[]][] = [];
    const paths = [...(rendered.notShown ?? []), "src/app.tsx"];
    const { surface } = grant(
      { source_edit: framed(saved({ paths })) },
      async () => rendered,
      undefined,
      {
        serverFailures: { mark: () => 0, since: () => failures },
        ...(facts === "unbound"
          ? {}
          : {
              observeRoutes: (record: string, notShown: readonly string[]) => {
                lookups.push([record, notShown]);
                if (facts === "throws") throw new TypeError("retained facts are unavailable");
                return observeRoutesV1(notShown, facts);
              },
            }),
      },
    );
    const result = (await surface.call("source_edit", {}, CONTEXT)) as {
      structuredContent: { rendered?: SourceTargetRenderedV1 };
    };
    return { rendered: result.structuredContent.rendered!, lookups };
  }

  it("a page file names its own route; a parameterised page and a layout are left out", async () => {
    const notShown = [BOOK, "src/routes/books.tsx", SETTINGS, "src/routes/files/[...rest].tsx"];
    const { rendered, lookups } = await savedWith(hinted(notShownOf(notShown)), {
      filePages: FILE_PAGES,
    });
    expect(lookups).toEqual([[RECORD, notShown]]);
    expect(rendered).toEqual({ ...notShownOf(notShown), observe: { routes: ["/settings"] } });
    // Only parameterised pages: the hint stands with no route.
    const params = [BOOK, "src/routes/docs/[[page]].tsx"];
    expect(
      (await savedWith(hinted(notShownOf(params)), { filePages: FILE_PAGES })).rendered,
    ).toEqual({ ...notShownOf(params), observe: { routes: [] } });
  });

  it("a shared component names the static pages that render or use it, nearest first, only from a projection held at the save", async () => {
    const answer = hinted(notShownOf([HEADER]));
    // Through Settings and About at two edges, through Card to Tasks at three; `/books/:id` has a
    // parameter and the layout opens no page.
    expect((await savedWith(answer, { projection: PROJECTION })).rendered.observe).toEqual({
      routes: ["/settings", "/about", "/tasks"],
    });
    // A source_edit derives no projection: the file pages alone name no route for a component.
    expect((await savedWith(answer, { filePages: FILE_PAGES })).rendered.observe).toEqual({
      routes: [],
    });
    // The projection names a page's own route too, as a Router table's page has no page file.
    const about = hinted(notShownOf(["src/routes/about.tsx"]));
    expect((await savedWith(about, { projection: PROJECTION })).rendered.observe).toEqual({
      routes: ["/about"],
    });
  });

  it("at most 4 routes, the page files' own first", async () => {
    const pages = Array.from({ length: 6 }, (_, index) => `/p${index}`);
    const projection: ObserveRouteFactsV1["projection"] = {
      modules: new Map([["components/header", HEADER]]),
      edges: pages.flatMap((route, index) => [
        {
          kind: "renders" as const,
          from: `route:${route}` as const,
          to: `decl:p#P${index}` as const,
        },
        {
          kind: "renders" as const,
          from: `decl:p#P${index}` as const,
          to: "decl:components/header#Header" as const,
        },
      ]),
    };
    const answer = hinted(notShownOf([HEADER, SETTINGS]));
    expect(
      (await savedWith(answer, { filePages: FILE_PAGES, projection })).rendered.observe,
    ).toEqual({ routes: ["/settings", "/p0", "/p1", "/p2"] });
  });

  it("a partly-shown answer names routes for the paths it did not show", async () => {
    const partly: SourceTargetRenderedV1 = {
      outcome: "partly-shown",
      pages: [{ route: "/tasks", update: "in-place", shows: ["src/app.tsx"], failures: [] }],
      notShown: [SETTINGS],
    };
    const { rendered, lookups } = await savedWith(hinted(partly), { filePages: FILE_PAGES });
    expect(lookups).toEqual([[RECORD, [SETTINGS]]]);
    expect(rendered).toEqual({ ...partly, observe: { routes: ["/settings"] } });
  });

  it("an answer serving did not mark carries no observe and looks up nothing", async () => {
    // The tools cannot run now (no sender, app use off, no app, no counted page of the tab), or
    // the outcome is not one that hints: serving answers without `observe`.
    const answers: readonly SourceTargetRenderedV1[] = [
      notShownOf([SETTINGS]),
      { outcome: "partly-shown", notShown: [SETTINGS] },
      SHOWN,
      { outcome: "not-observed", reason: "no-page" },
    ];
    for (const answer of answers) {
      const { rendered, lookups } = await savedWith(answer, { filePages: FILE_PAGES });
      expect(rendered, JSON.stringify(answer)).toEqual(answer);
      expect(lookups).toEqual([]);
    }
  });

  it("a server failure recorded during the call fails the answer, and the hint goes unasked", async () => {
    const failure = { entry: "src/server/tasks.ts#list", text: "no such table: tasks" };
    const { rendered, lookups } = await savedWith(
      hinted(notShownOf([SETTINGS])),
      { filePages: FILE_PAGES },
      [{ ...failure, at: "2026-11-21T10:00:00.000Z" }],
    );
    const { reason: _, ...failed } = notShownOf([SETTINGS]);
    expect(rendered).toEqual({ ...failed, outcome: "failed", serverFailures: [failure] });
    expect(lookups).toEqual([]);
  });

  it("a lookup that throws, or no lookup port, leaves the hint with no route", async () => {
    const answer = hinted(notShownOf([SETTINGS]));
    for (const facts of ["throws", "unbound"] as const)
      expect((await savedWith(answer, facts)).rendered, facts).toEqual(answer);
  });

  it("the routes fit the 2 KiB bound: they are cut first, and the hint and the evidence stay", async () => {
    const paths = Array.from(
      { length: 8 },
      (_, index) => `src/routes/${"p".repeat(200)}-${index}.tsx`,
    );
    const routes = Array.from({ length: 4 }, (_, index) => `/${"r".repeat(100)}${index}`);
    const { rendered } = await savedWith(hinted(notShownOf(paths)), {
      filePages: {
        routes: paths.slice(0, 4).map((path, index) => fileRoute(path, routes[index]!)),
      },
    });
    expect(new TextEncoder().encode(JSON.stringify(rendered)).byteLength).toBeLessThanOrEqual(
      RENDERED_MAX_BYTES,
    );
    const { observe, ...evidence } = rendered;
    expect(evidence).toEqual(notShownOf(paths));
    expect(observe!.routes.length).toBeGreaterThan(0);
    expect(observe!.routes.length).toBeLessThan(4);
    expect(observe!.routes).toEqual(routes.slice(0, observe!.routes.length));
  });
});
