// The activity model: turns, rows, sentences, open rows, resolution, the card's title and icon
// (`docs/specs/helm.md#panel-and-composer`). Messages are built by hand; no DOM.
// Case list: EmDash Build's `test/build-details-ui.test.tsx`, `chat-activity-ui.test.tsx` and
// `chat-hierarchy-ui.test.tsx` (port map section C, stage B), with Karst's proof and words.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";
import {
  APP_STALE_LIST_DETAIL,
  APP_STEP_UNSETTLED_FIRST_NAME_DETAIL,
  APP_STEP_UNSETTLED_NAME_DETAIL,
} from "@karst/authoring-surface/app-tools-contract";
import { SOURCE_MUTATION_STOPPED_V1 } from "@karst/authoring-surface/source-mutation-stopped";

import {
  liveStatusText,
  panelEntries,
  RUN_START_SLACK_MS,
  shownTurn,
  stopNoteText,
  toolRowView,
  turnActivity,
  turnCardText,
  type ActivityTurn,
  type TurnActivityInput,
} from "../src/activity-model";
import { appendPageContextBlock, pageContextBlock } from "../src/page-context-block";
import { streamedArgsScannedChars } from "../src/streamed-args";
import { pinnedTurn } from "../src/transcript-window";
import { continuationDetails, continuationRow } from "../src/plan";
import {
  HELM_CLASSIFIER_CUSTOM_TYPE,
  HELM_CONTINUATION_CUSTOM_TYPE,
  HELM_KARST_RETRY_CUSTOM_TYPE,
  HELM_RETRY_CUSTOM_TYPE,
  HELM_TURN_END_CUSTOM_TYPE,
  ownHelmContinuationDetailsV1,
  type HelmQuestion,
  type JsonValue,
} from "../src/protocol";
import {
  initialHelmState,
  PI_EXITED_MID_MESSAGE,
  reduceHelm,
  type HelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmNestedToolCall,
  type HelmPart,
  type HelmToolPart,
  type HelmUserMessage,
} from "../src/state";
import { piLineInput, readPiTranscriptFile } from "./helpers/pi-transcript";

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

let ordinal = 0;
function nextKey(): string {
  ordinal += 1;
  return `m${String(ordinal)}`;
}

type PartSpec = (messageKey: string, index: number) => HelmPart;

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

function thinking(value: string, redacted = false): PartSpec {
  return (key, index) => ({
    kind: "thinking",
    key: `${key}:${index}`,
    text: value,
    redacted,
    final: true,
  });
}

function unknownPart(rawType: string): PartSpec {
  return (key, index) => ({ kind: "unknown", key: `${key}:${index}`, rawType });
}

let callOrdinal = 0;
type ToolFields = Partial<Omit<HelmToolPart, "kind" | "key">>;

function callOf(toolName: string, fields: ToolFields = {}): Omit<HelmToolPart, "kind" | "key"> {
  callOrdinal += 1;
  return {
    toolCallId: `call-${String(callOrdinal)}`,
    toolName,
    status: "completed",
    argsText: fields.args === undefined ? "" : JSON.stringify(fields.args),
    ...fields,
  };
}

function tool(toolName: string, fields: ToolFields = {}): PartSpec {
  const call = callOf(toolName, fields);
  return (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...call });
}

function user(value: string): HelmUserMessage {
  const key = nextKey();
  return { role: "user", key, timestamp: ordinal * 1000, parts: [text(value)(key, 0)] };
}

function assistant(
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "stop",
  errorMessage?: string,
): HelmAssistantMessage {
  const key = nextKey();
  return {
    role: "assistant",
    key,
    timestamp: ordinal * 1000,
    parts: parts.map((spec, index) => spec(key, index)),
    provider: "test",
    model: "test",
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}

/** An MCP tool result as the Karst Pi extension hands it to Helm. */
function mcp(toolName: string, value: Record<string, unknown>): ToolFields["result"] {
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return {
    content,
    details: { mcpTool: toolName, result: { content, structuredContent: value } },
  } as never;
}

const hex = "0".repeat(32);
const projectBasis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
};

function diagnostic(code: string) {
  return { code, fault: "user", message: `${code}: problem` };
}

/** A source-target result (`SourceTargetResultV1`). */
function targetResult(
  status: string,
  extra: Record<string, unknown> = {},
  programId?: string,
): Record<string, unknown> {
  const target = programId === undefined ? { kind: "project" } : { kind: "program", programId };
  const basis =
    programId === undefined
      ? projectBasis
      : { kind: "program", intent: "update", head: `mpr1_b3:${hex}` };
  return {
    revision: 1,
    target,
    basis,
    status,
    draft: { generation: 1, dirty: status !== "saved", invalidated: false },
    diagnostics: [],
    ...(status === "saved" ? { savedBasis: basis } : {}),
    ...extra,
  };
}

function edit(
  toolName: string,
  status: string,
  extra: Record<string, unknown> = {},
  programId?: string,
): PartSpec {
  return tool(toolName, {
    args: toolName === "apply_patch" ? { patch: "*** Begin Patch" } : {},
    result: mcp(toolName, targetResult(status, extra, programId)),
  });
}

function readResult(paths: readonly string[]): Record<string, unknown> {
  return {
    revision: 1,
    outcome: "read",
    target: { kind: "project" },
    basis: projectBasis,
    draftBasis: projectBasis,
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
    nextCursor: null,
    rows: paths.map((path) => ({
      path,
      contentHash: "h",
      startLine: 1,
      lineCount: 1,
      totalLines: 1,
      continues: false,
      text: "x",
    })),
  };
}

function read(...paths: string[]): PartSpec {
  return tool("source_read", {
    args: { selections: paths.map((path) => ({ path })) },
    result: mcp("source_read", readResult(paths)),
  });
}

function bashEnvelope(row: Record<string, unknown>): Record<string, unknown> {
  return {
    revision: 1,
    target: { kind: "project" },
    basis: projectBasis,
    draftBasis: projectBasis,
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: { items: [], omittedCount: 0 },
    outcome: "ran",
    rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false, ...row }],
  };
}

function bash(row: Record<string, unknown>, args: Record<string, unknown> = {}): PartSpec {
  return tool("bash", {
    args: { script: "true", ...args },
    result: mcp("bash", bashEnvelope(row)),
  });
}

function cleanupDiagnostic() {
  return {
    code: "KST_DATA_CHANGE_REFUSED",
    fault: "user",
    message: "cleanup refused",
    repair: {
      id: "review-database-cleanup",
      params: {
        component: "project-database-cleanup",
        reason: "blocked",
        cleanupId: "c1",
        operationId: "op1",
      },
    },
  };
}

function cleanupResult(outcome: string): Record<string, unknown> {
  const success = ["confirmation-required", "waiting", "completed", "declined"].includes(outcome);
  return {
    revision: 1,
    outcome,
    operationId: success ? "op1" : null,
    preview: success
      ? {
          projectRoot: "/project",
          database: { kind: "pglite", identity: "db" },
          acceptedRevisionId: "r1",
          acceptedRecordId: "rr1",
          activeVersionId: "v1",
          activeManifestDigest: "d1",
          workspaceRevision: "w1",
          plan: {
            revision: 1,
            cleanupId: "c1",
            entity: "orders",
            scope: "columns",
            columns: [{ field: "old", physical: "old" }],
          },
          blockingRevisions: [],
          dataLossWarning: "Deletes data",
        }
      : null,
    diagnostics: success ? [] : [cleanupDiagnostic()],
  };
}

function cleanup(outcome: string): PartSpec {
  return tool("cleanup_database", {
    args: { cleanupId: "c1" },
    result: mcp("cleanup_database", cleanupResult(outcome)),
  });
}

function classifierMessage(
  turnId: string,
  extra: Record<string, unknown> = {},
): HelmMessage & { role: "custom" } {
  const key = nextKey();
  return {
    role: "custom",
    key,
    timestamp: ordinal * 1000,
    parts: [],
    customType: HELM_CLASSIFIER_CUSTOM_TYPE,
    display: true,
    details: {
      format: 3,
      turnId,
      // The host began the turn before its record landed.
      startedAt: ordinal * 1000 - 400,
      mode: "chat",
      route: "classifier-only",
      request: "make the title red",
      outcome: { next: "done", summary: "Done." },
      trace: null,
      ...extra,
    },
  };
}

function customRecord(
  details: Record<string, unknown>,
  customType: string,
): HelmMessage & { role: "custom" } {
  const key = nextKey();
  return {
    role: "custom",
    key,
    timestamp: ordinal * 1000,
    parts: [],
    customType,
    display: true,
    details: details as JsonValue,
  };
}

function question(toolCallId: string): HelmQuestion {
  return {
    kind: "program",
    questionId: `q-${toolCallId}`,
    toolCallId,
    sessionId: "s",
    programId: "p",
    propsEncoded: "{}",
    placement: "chat",
  };
}

function turns(messages: readonly HelmMessage[], input: Partial<TurnActivityInput> = {}) {
  return turnActivity({
    messages,
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running: false,
    ...input,
  });
}

/** The one turn the messages make. */
function only(messages: readonly HelmMessage[], input: Partial<TurnActivityInput> = {}) {
  const result = turns(messages, input);
  expect(result).toHaveLength(1);
  return result[0]!;
}

/** One assistant message's rows, in a finished turn. */
function rowsOf(parts: readonly PartSpec[], input: Partial<TurnActivityInput> = {}) {
  return only([user("go"), assistant(parts)], input).rows;
}

function row(spec: PartSpec, input: Partial<TurnActivityInput> = {}) {
  return rowsOf([spec], input)[0]!;
}

function labels(turn: ActivityTurn): string[] {
  return turn.rows.map((entry) => entry.view.label);
}

// ---------------------------------------------------------------------------------------------
// Sentences
// ---------------------------------------------------------------------------------------------

describe("sentences", () => {
  test("a saved result counts its paths", () => {
    const single = row(edit("source_edit", "saved", { paths: ["src/app.tsx"] }));
    expect(single.view).toEqual({
      label: "Saved 1 file",
      detail: "src/app.tsx",
      named: true,
      decoded: true,
      state: "complete",
    });
    const patch = row(edit("apply_patch", "saved", { paths: ["src/a.tsx", "src/lib/b.tsx"] }));
    expect(patch.view).toEqual({
      label: "Saved 2 files",
      detail: "src/a.tsx, src/lib/b.tsx",
      named: true,
      decoded: true,
      state: "complete",
    });
  });

  describe("a saved result's rendered", () => {
    const page = (route: string, shows: readonly string[], failures: readonly unknown[] = []) => ({
      route,
      update: "in-place",
      shows,
      failures,
    });
    const saved = (rendered: unknown, paths: readonly string[] = ["src/app.tsx"]) =>
      row(edit("source_edit", "saved", { paths, rendered }));

    test.each([
      ["shown", { outcome: "shown", pages: [page("/tasks/all", ["src/app.tsx"])] }],
      [
        "partly-shown",
        { outcome: "partly-shown", pages: [page("/", ["src/app.tsx"])], notShown: ["src/b.tsx"] },
      ],
      ["not-observed, no-page", { outcome: "not-observed", reason: "no-page" }],
      ["not-observed, superseded", { outcome: "not-observed", reason: "superseded" }],
      ["not-observed, no-component", { outcome: "not-observed", reason: "no-component" }],
      [
        "not-observed, timeout",
        { outcome: "not-observed", reason: "timeout", pages: [page("/", [])] },
      ],
    ])("%s reads as a plain save and is complete", (_name, rendered) => {
      const view = saved(rendered, ["src/app.tsx", "src/b.tsx"]);
      expect(view.view).toEqual({
        label: "Saved 2 files",
        detail: "src/app.tsx, src/b.tsx",
        named: true,
        decoded: true,
        state: "complete",
      });
      expect(view.open).toBe(false);
    });

    test("failed names the failing component, else the server entry, and stays open", () => {
      const failed = saved({
        outcome: "failed",
        pages: [
          page("/", [], [{ component: "src/app.tsx#Board", code: "KST_TEST_C", message: "boom" }]),
        ],
      });
      expect(failed.view).toMatchObject({
        label: "Saved 1 file, the page failed: src/app.tsx#Board",
        detail: "src/app.tsx",
        state: "error",
      });
      expect(failed.open).toBe(true);
      expect(
        saved({ outcome: "failed", serverFailures: [{ entry: "src/server/tasks.ts", text: "x" }] })
          .view.label,
      ).toBe("Saved 1 file, the server failed: src/server/tasks.ts");
      expect(saved({ outcome: "failed" }).view.label).toBe("Saved 1 file, the page failed");
    });

    test("a page without a route still counts: its failure is named", () => {
      const failure = { component: "src/app.tsx#Board", code: "KST_AUTHORED_CODE_FAILED" };
      // As the service answers it: no pathname, the failure kept, `shows` cut for it.
      const failed = saved({
        outcome: "failed",
        pages: [{ update: "kept-previous", shows: [], failures: [failure] }],
        serverFailures: [{ entry: "src/server/tasks.ts", text: "x" }],
        omitted: { shows: 1 },
      });
      expect(failed.view.label).toBe("Saved 1 file, the page failed: src/app.tsx#Board");
      expect(failed.open).toBe(true);
    });

    test("not-served names the hold's code, its message is the detail, and stays open", () => {
      const held = saved({
        outcome: "not-observed",
        reason: "not-served",
        held: {
          code: "KST_AUTHORING_STOPPED",
          message: "Delivery held: src/app.tsx did not compile.",
        },
      });
      expect(held.view).toEqual({
        label: "Saved 1 file, not served: KST_AUTHORING_STOPPED",
        detail: "Delivery held: src/app.tsx did not compile.",
        named: true,
        decoded: true,
        state: "error",
      });
      expect(held.open).toBe(true);
      expect(saved({ outcome: "not-observed", reason: "not-served" }).view).toMatchObject({
        label: "Saved 1 file, not served",
        detail: "src/app.tsx",
        state: "error",
      });
    });

    test("a rendered that does not decode reads as today's save; page text is clipped", () => {
      for (const rendered of [null, "shown", { outcome: "seen" }, { outcome: 1 }])
        expect(saved(rendered).view).toMatchObject({ label: "Saved 1 file", state: "complete" });
      // Control and format characters collapse to one space; a long name is cut.
      const long = saved({
        outcome: "failed",
        pages: [page("/", [], [{ component: `x\n\u0007\u202e${"c".repeat(500)}` }])],
      });
      expect(long.view.label).toBe(`Saved 1 file, the page failed: x ${"c".repeat(117)}…`);
    });
  });

  describe("a saved application_write", () => {
    const crud = { kind: "assembly.create", blueprint: "CRUD", params: { collection: "recipe" } };
    const app = { kind: "app.update", name: "Recipe Box" };
    const write = (operations: readonly unknown[], over: Record<string, unknown> = {}) =>
      tool("application_write", {
        args: { operations } as ToolFields["args"],
        result: mcp("application_write", targetResult("saved", over)),
      });

    test.each([
      [[crud, app], "Created recipe CRUD, updated app settings"],
      [
        [{ kind: "instance.create", template: { library: "RecordKanban" } }],
        "Created RecordKanban",
      ],
      [
        [{ kind: "collection.field.add", collection: "task", fields: [{ name: "due" }] }],
        "Added field due",
      ],
      [[{ kind: "jsx.remove" }, { kind: "jsx.move" }], "Edited elements"],
      [[{ kind: "recipe.expand", recipe: "linked-records" }], "Applied recipe linked-records"],
      // Too many to name, one with no short name, and arguments that name none.
      [[crud, app, { kind: "area.create", slug: "sales" }], "Changed the application"],
      [[crud, { kind: "instance.update", id: "i:k1" }], "Changed the application"],
      [[], "Changed the application"],
    ])("names its operations: case %#", (operations, label) => {
      expect(row(write(operations)).view).toMatchObject({ label, named: false, state: "complete" });
    });

    test("a draft names its operations and says it was not saved", () => {
      const drafted = tool("application_write", {
        args: { operations: [crud, app] } as ToolFields["args"],
        result: mcp("application_write", targetResult("drafted")),
      });
      expect(row(drafted).view.label).toBe(
        "Drafted: create recipe CRUD, update app settings, not saved",
      );
    });

    test("leaves out an operation that changed nothing", () => {
      const entries = [
        { index: 0, outcome: "changed" },
        { index: 1, outcome: "unchanged" },
      ];
      expect(row(write([crud, app], { entries })).view.label).toBe("Created recipe CRUD");
    });

    test("adds only what went wrong, and names the turn", () => {
      const shown = { outcome: "partly-shown", pages: [{ route: "/", shows: ["src/a.tsx"] }] };
      const turn = only([user("go"), assistant([write([crud, app], { rendered: shown })])]);
      expect(labels(turn)).toEqual(["Created recipe CRUD, updated app settings"]);
      expect(turn.title).toBe("Created recipe CRUD, updated app settings");
      const failed = row(write([crud], { rendered: { outcome: "failed" } }));
      expect(failed.view).toMatchObject({
        label: "Created recipe CRUD, the page failed",
        state: "error",
      });
      const several = only([user("go"), assistant([write([crud]), write([app])])]);
      expect(several.title).toBe("Changed the application");
    });
  });

  describe("a write's revision title", () => {
    const titled = (
      toolName: string,
      status: string,
      title: unknown,
      paths?: string[],
      extra: Record<string, unknown> = {},
    ) =>
      tool(toolName, {
        args: { operations: [], metadata: { title, ...extra } } as ToolFields["args"],
        result: mcp(toolName, targetResult(status, paths === undefined ? {} : { paths })),
      });
    const title = "Add nursery navigation and stock overview";

    test("names a saved row as written, for every writer, with what it did under it", () => {
      for (const toolName of ["application_write", "source_edit", "apply_patch", "accept_draft"])
        expect(row(titled(toolName, "saved", title, ["src/a.tsx"])).view).toMatchObject({
          label: title,
          description: "Saved 1 file",
        });
      const crud = { kind: "assembly.create", blueprint: "CRUD", params: { collection: "plants" } };
      const write = tool("application_write", {
        args: { operations: [crud], metadata: { title } } as ToolFields["args"],
        result: mcp("application_write", targetResult("saved")),
      });
      expect(row(write).view.description).toBe("Created plants CRUD");
    });

    test("the call's own description goes under the title in place of what it did", () => {
      const described = titled("source_edit", "saved", title, ["src/a.tsx"], {
        description: "Links Plant stock and Overview from a sidebar.",
      });
      expect(row(described).view.description).toBe(
        "Links Plant stock and Overview from a sidebar.",
      );
    });

    test("a description without a title goes under the row's own words", () => {
      const described = titled("source_edit", "saved", null, ["src/a.tsx"], {
        description: "Lists plants with search and filters",
      });
      expect(row(described).view).toMatchObject({
        label: "Saved 1 file",
        description: "Lists plants with search and filters",
      });
    });

    test("a running write reads as its save will, in the present", () => {
      const crud = { kind: "assembly.create", blueprint: "CRUD", params: { collection: "plants" } };
      const shell = { kind: "instance.create", template: { library: "AppShell" } };
      const running = (args: Record<string, unknown>, toolName = "application_write") =>
        toolRowView(callOf(toolName, { status: "running", args: args as ToolFields["args"] }));
      expect(running({ operations: [shell, crud], metadata: { title } })).toMatchObject({
        label: title,
        description: "Creating AppShell, creating plants CRUD",
        state: "running",
      });
      expect(running({ operations: [crud] })).toMatchObject({
        label: "Creating plants CRUD\u2026",
        state: "running",
      });
      expect(running({ operations: [crud] }).description).toBeUndefined();
      expect(
        running({ files: [{ path: "src/a.tsx" }], metadata: { title } }, "source_edit"),
      ).toMatchObject({ label: title, description: "Editing 1 file" });
    });

    test("a write whose arguments stream reads as its title and names its files as they arrive", () => {
      const streaming = (argsText: string, toolName = "source_edit") =>
        toolRowView(callOf(toolName, { status: "pending", argsText }));
      const start = '{"metadata": {"title": "Build the board"';
      const first = `${start}}, "files": [{"kind": "write", "path": "src/routes/index.tsx", "source": "import`;
      const second = `${first} x;\\n"}, {"kind": "write", "path": "src/app.css", "source": "body`;
      // Before the title closes, the tool's own words.
      expect(streaming('{"metadata": {"title": "Build the bo')).toMatchObject({
        label: "Editing source\u2026",
        state: "running",
      });
      expect(streaming(start)).toMatchObject({
        label: "Build the board",
        description: "Editing source",
        state: "running",
      });
      expect(streaming(first)).toMatchObject({
        label: "Build the board",
        description: "Editing 1 file",
        detail: "src/routes/index.tsx",
      });
      expect(streaming(second)).toMatchObject({
        description: "Editing 2 files",
        detail: "src/routes/index.tsx, src/app.css",
      });
      // An untitled edit counts its files.
      expect(
        streaming('{"files": [{"kind": "write", "path": "src/a.tsx", "source": "x'),
      ).toMatchObject({ label: "Editing 1 file\u2026", detail: "src/a.tsx" });
      // Another writer reads as its streamed title, then as the operations closed so far.
      expect(
        streaming('{"metadata": {"title": "Add plants"}, "operations": [', "application_write"),
      ).toMatchObject({ label: "Add plants", description: "Changing the application" });
      const crud =
        '{"kind": "assembly.create", "blueprint": "CRUD", "params": {"collection": "plants"}}';
      expect(
        streaming(`{"operations": [${crud}, {"kind": "app.upd`, "application_write"),
      ).toMatchObject({ label: "Creating plants CRUD…", state: "running" });
      // A patch names its files from its file lines.
      expect(
        streaming(
          '{"patch": "*** Begin Patch\\n*** Update File: src/a.tsx\\n@@\\n-x\\n*** Add File: src/b.css\\n+',
          "apply_patch",
        ),
      ).toMatchObject({ label: "Patching 2 files…", detail: "src/a.tsx, src/b.css" });
    });

    test("does not name a row that did not save, and a blank or missing title falls back", () => {
      const drafted = row(titled("source_edit", "drafted", title, ["src/a.tsx"])).view;
      expect(drafted.label).toBe("Drafted 1 file, not saved");
      expect(drafted.description).toBeUndefined();
      const blank = row(titled("source_edit", "saved", "  ", ["src/a.tsx"])).view;
      expect(blank.label).toBe("Saved 1 file");
      expect(blank.description).toBeUndefined();
      expect(row(titled("source_edit", "saved", 7, ["src/a.tsx"])).view.label).toBe("Saved 1 file");
    });

    test("names the turn by its save with the largest arguments, and counts the others", () => {
      const once = only([
        user("go"),
        assistant([titled("application_write", "saved", title), tool("source_read")]),
      ]);
      expect(once.title).toBe(`${title}, 1 other step`);
      // The chess turn: a small setup save, then the build itself.
      const big = { source: "x".repeat(400) };
      const twice = only([
        user("go"),
        assistant([
          titled("application_write", "saved", "Set up chess app", ["src/app.css"]),
          titled("source_edit", "saved", "Build the chess board", ["src/a.tsx"], big),
          titled("source_edit", "saved", "Polish it", ["src/b.tsx"]),
        ]),
      ]);
      expect(twice.title).toBe("Build the chess board, 2 other saves");
      // The largest save gave no title: the saves are counted.
      const untitled = only([
        user("go"),
        assistant([
          titled("source_edit", "saved", "Polish it", ["src/b.tsx"]),
          titled("source_edit", "saved", null, ["src/a.tsx"], big),
        ]),
      ]);
      expect(untitled.title).toBe("Saved 2 files");
    });
  });

  test("a refusal names no path in its sentence, so its paths are only in the detail", () => {
    const refused = row(edit("apply_patch", "refused", { paths: ["src/a.tsx"] }));
    expect(refused.view).toMatchObject({
      label: "Refused",
      detail: "src/a.tsx",
      named: false,
      decoded: true,
    });
  });

  test("a saved with no paths reads Saved source and names nothing", () => {
    const saved = row(edit("accept_draft", "saved"));
    expect(saved.view).toEqual({
      label: "Saved source",
      detail: null,
      named: false,
      decoded: true,
      state: "complete",
    });
    expect(saved.open).toBe(false);
  });

  test("labels a skipped mutation as nothing to save, not saved", () => {
    expect(row(edit("source_edit", "unchanged")).view.label).toBe("Nothing to save");
  });

  test("a draft without diagnostics says it was not saved", () => {
    const drafted = row(edit("apply_patch", "drafted", { paths: ["src/app.tsx"] }));
    expect(drafted.view).toMatchObject({ label: "Drafted 1 file, not saved", state: "complete" });
    expect(drafted.open).toBe(false);
  });

  test("a refusal names its codes, or reads Refused with none", () => {
    expect(
      row(
        edit("apply_patch", "refused", {
          diagnostics: [
            diagnostic("KST_TEST_A"),
            diagnostic("KST_TEST_B"),
            diagnostic("KST_TEST_A"),
          ],
        }),
      ).view,
    ).toMatchObject({ label: "Refused: KST_TEST_A, KST_TEST_B", state: "error" });
    expect(row(edit("apply_patch", "refused")).view.label).toBe("Refused");
    expect(
      row(edit("source_edit", "drafted", { diagnostics: [diagnostic("KST_PARSE_ERROR")] })).view
        .label,
    ).toBe("Refused: KST_PARSE_ERROR");
  });

  test("uncertain, discarded and confirmation-required results", () => {
    expect(row(edit("source_edit", "uncertain")).view).toMatchObject({
      label: "Outcome unknown when the call ended",
      state: "error",
    });
    expect(row(edit("discard_draft", "discarded")).view.label).toBe("Discarded the draft");
    const confirmation = {
      operationId: "op",
      assessmentId: `aa2_b3:${hex}`,
      reasons: ["drops a field"],
      renameQuestions: [{}],
      misfits: [{}],
    };
    expect(row(edit("accept_draft", "confirmation-required", { confirmation })).view.label).toBe(
      "Asked for confirmation: drops a field, fields or collections that may be renamed, rows that do not fit",
    );
  });

  test.each([
    ["previewed", "Previewed, nothing saved", "complete"],
    ["unchanged", "Preview: no change", "complete"],
    ["refused", "Preview refused", "failed"],
    ["ran", "Preview script failed", "failed"],
  ] as const)("a dry run %s reads %s and folds", (outcome, label, state) => {
    const preview = row(
      tool("apply_patch", {
        args: { patch: "", dryRun: true },
        result: mcp("apply_patch", { outcome, changed: { updated: ["src/app.tsx"] } }),
      }),
    );
    expect(preview.view).toMatchObject({ label, state });
    expect(preview.open).toBe(false);
  });

  test("source reads, lists and searches", () => {
    expect(row(read("src/app.tsx", "src/routes.tsx", "src/app.tsx")).view).toEqual({
      label: "Read 2 files",
      detail: "src/app.tsx, src/routes.tsx",
      named: true,
      decoded: true,
      state: "complete",
    });
    const observed = (toolName: string, outcome: string) =>
      tool(toolName, {
        args: {},
        result: mcp(toolName, { ...readResult([]), outcome, rows: [] }),
      });
    expect(row(observed("source_list", "listed")).view.label).toBe("Listed source");
    expect(row(observed("source_search", "searched")).view.label).toBe("Searched source");
  });

  test("a refused read folds with a failure colour (ruling 12)", () => {
    const refused = row(
      tool("source_read", {
        status: "error",
        args: { selections: [] },
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                revision: 1,
                outcome: "refused",
                diagnostics: [diagnostic("KST_TEST_D")],
              }),
            },
          ],
          details: {},
        },
      }),
    );
    expect(refused.view).toMatchObject({ label: "Could not read source", state: "failed" });
    expect(refused.open).toBe(false);
  });

  test("application reads", () => {
    const application = (value: Record<string, unknown>) =>
      tool("application_read", { args: {}, result: mcp("application_read", value) });
    expect(
      row(application({ revision: 1, outcome: "overview", diagnostics: [], nodes: [] })).view.label,
    ).toBe("Read the application");
    const refused = row(
      application({
        revision: 1,
        outcome: "refused",
        diagnostics: [diagnostic("KST_WORKING_DRAFT_PENDING")],
      }),
    );
    expect(refused.view).toMatchObject({
      label: "Could not read the application",
      state: "failed",
    });
    expect(refused.open).toBe(false);
  });

  test.each([
    ["template_search", {}, "Explored the templates", "Exploring the templates…", []],
    [
      "template_search",
      { query: "kanban" },
      "Searched the templates",
      "Searching the templates…",
      ["kanban"],
    ],
    [
      "template_read",
      { template: { blueprint: "CRUD" } },
      "Read blueprint",
      "Reading blueprint…",
      ["CRUD"],
    ],
    [
      "template_read",
      { template: { recipe: "Comments" } },
      "Read recipe",
      "Reading recipe…",
      ["Comments"],
    ],
    [
      "template_read",
      { template: { library: "Notes" } },
      "Read template",
      "Reading template…",
      ["Notes"],
    ],
    [
      "template_read",
      { template: { project: { path: "src/card.tsx", export: "Card" } } },
      "Read template",
      "Reading template…",
      ["Card"],
    ],
    [
      "template_instance_list",
      {},
      "Listed the project's templates",
      "Listing the project's templates…",
      [],
    ],
    [
      "assembly_read",
      { id: "a:k1" },
      "Read a template in the project",
      "Reading a template in the project…",
      [],
    ],
  ] as const)(
    "%s with %j names what it read, done and running",
    (toolName, given, done, running, subject) => {
      const args = given as ToolFields["args"];
      const outcome = toolName.endsWith("_read") ? "read" : "listed";
      const result = mcp(toolName, { revision: 1, outcome, diagnostics: [] });
      const view = row(tool(toolName, { args, result })).view;
      expect(view).toMatchObject({ label: done, state: "complete" });
      expect(view.subject ?? []).toEqual(subject);
      expect(toolRowView(callOf(toolName, { status: "running", args })).label).toBe(running);
    },
  );

  test("template reads, whose refusal folds", () => {
    const catalog = (toolName: string, value: Record<string, unknown>, status?: "error") =>
      tool(toolName, {
        ...(status === undefined ? {} : { status }),
        args: {},
        result: mcp(toolName, value),
      });
    expect(
      row(catalog("template_search", { revision: 1, outcome: "listed", diagnostics: [] })).view,
    ).toMatchObject({ label: "Explored the templates", state: "complete" });
    // The agent's argument mistake: the next call can read it, so the turn stays clean.
    const refused = row(
      catalog(
        "template_read",
        {
          revision: 1,
          outcome: "refused",
          diagnostics: [diagnostic("KST_SOURCE_REQUEST_INVALID")],
        },
        "error",
      ),
    );
    expect(refused.view).toMatchObject({ label: "Could not read a template", state: "failed" });
    expect(refused.open).toBe(false);
  });

  test("bash runs, exits, edits and refusals", () => {
    expect(row(bash({ stdout: "ok\n" })).view.label).toBe("Ran a script");
    const failed = row(bash({ exitCode: 2 }));
    expect(failed.view).toMatchObject({ label: "Script exited with code 2", state: "failed" });
    expect(failed.open).toBe(false);
    expect(row(bash({ edit: targetResult("saved", { paths: ["src/app.tsx"] }) })).view.label).toBe(
      "Ran a script, saved 1 file",
    );
    const refusal = (args: Record<string, unknown>) =>
      tool("bash", {
        args: { script: "true", ...args },
        result: mcp("bash", {
          ...bashEnvelope({}),
          outcome: "refused",
          rows: [],
          diagnostics: { items: [diagnostic("KST_SOURCE_TARGET_STALE")], omittedCount: 0 },
        }),
      });
    expect(row(refusal({})).view).toMatchObject({ label: "Script refused", state: "error" });
    expect(row(refusal({})).open).toBe(true);
    // A script with the accepted view only reads: its refusal folds.
    expect(row(refusal({ view: "accepted" })).view.state).toBe("failed");
    expect(row(refusal({ view: "accepted" })).open).toBe(false);
  });

  test("guidance and diagnostic explanations name what they read", () => {
    const served = (toolName: string, args: Record<string, unknown>, value: unknown) =>
      tool(toolName, {
        args: args as never,
        result: mcp(toolName, { revision: 1, outcome: "served", value }),
      });
    const guidance = row(
      served(
        "get_guidance",
        { topic: "programs", section: "Unsaved programs" },
        { text: "# Guide", version: "v" },
      ),
    );
    expect(guidance.view).toEqual({
      label: "Read guidance",
      detail: null,
      named: false,
      decoded: true,
      state: "complete",
      subject: ["programs", "Unsaved programs"],
    });
    const explained = row(
      served(
        "explain_diagnostic",
        { code: "KST_ACTION_TRANSFER_UNSUPPORTED" },
        { code: "KST_ACTION_TRANSFER_UNSUPPORTED" },
      ),
    );
    expect(explained.view.label).toBe("Read a diagnostic");
    expect(explained.view.subject).toEqual(["KST_ACTION_TRANSFER_UNSUPPORTED"]);
    // A topic with no section names only the topic.
    expect(
      row(served("get_guidance", { topic: "solid" }, { text: "x", version: "v" })).view.subject,
    ).toEqual(["solid"]);
  });

  test("load_tools reads what it loaded; template and tool calls name what they asked for", () => {
    const loaded = row(
      tool("load_tools", {
        args: { groups: ["data"] },
        result: {
          content: [{ type: "text", text: "{}" }],
          details: {
            revision: 1,
            outcome: "loaded",
            loaded: ["data_find", "data_count"],
            alreadyLoaded: [],
          },
        } as never,
      }),
    );
    expect(loaded.view.label).toBe("Loaded 2 tools");
    const unchanged = row(
      tool("load_tools", {
        args: { groups: ["data"] },
        result: {
          content: [{ type: "text", text: "{}" }],
          details: { revision: 1, outcome: "unchanged", loaded: [], alreadyLoaded: ["data_find"] },
        } as never,
      }),
    );
    expect(unchanged.view.label).toBe("Tools already loaded");
    // A refused load, as patched Pi records it (non-error, bridged shape) and as unpatched Pi does
    // (an error holding the same JSON); a refused call of a tool with no decoder names its codes.
    const envelope = {
      revision: 1,
      outcome: "refused",
      diagnostics: [{ code: "KST_TOOL_GROUP_NOT_GRANTED", fault: "user", message: "not granted" }],
    };
    const text = [{ type: "text", text: JSON.stringify(envelope) }];
    const carried = row(
      tool("load_tools", {
        args: { groups: ["admin"] },
        result: {
          content: text,
          details: {
            mcpTool: "load_tools",
            result: { content: text, structuredContent: envelope },
          },
        } as never,
      }),
    );
    expect(carried.view.label).toBe("Could not load tools: KST_TOOL_GROUP_NOT_GRANTED");
    expect(carried.view.state).toBe("failed");
    const errored = row(
      tool("load_tools", {
        status: "error",
        args: { groups: ["admin"] },
        result: { content: text, details: {} } as never,
      }),
    );
    expect(errored.view.label).toBe("Could not load tools: KST_TOOL_GROUP_NOT_GRANTED");
    const plan = row(
      tool("update_plan", {
        args: { todos: "x" } as never,
        result: {
          content: text,
          details: {
            mcpTool: "update_plan",
            result: {
              content: text,
              structuredContent: {
                ...envelope,
                diagnostics: [
                  { code: "KST_SOURCE_REQUEST_INVALID", fault: "user", message: "bad" },
                ],
              },
            },
          },
        } as never,
      }),
    );
    expect(plan.view.label).toBe("update_plan refused: KST_SOURCE_REQUEST_INVALID");
    expect(loaded.view.subject).toEqual(["data"]);
    const read = row(
      tool("template_read", {
        args: { template: { blueprint: "CRUD" } } as never,
        result: mcp("template_read", { revision: 1, outcome: "read" }),
      }),
    );
    expect(read.view.subject).toEqual(["CRUD"]);
    const search = row(
      tool("template_search", {
        args: { query: "table" },
        result: mcp("template_search", { revision: 1, outcome: "listed" }),
      }),
    );
    expect(search.view.subject).toEqual(["table"]);
  });

  test("a refused guidance read (a miss included) is a failed read naming its code", () => {
    const refused = row(
      tool("get_guidance", {
        args: { topic: "nope" },
        result: mcp("get_guidance", {
          revision: 1,
          outcome: "refused",
          diagnostics: [{ code: "KST_TEST_E", fault: "user", message: "bad" }],
        }),
      }),
    );
    expect(refused.view.label).toBe("Could not read guidance: KST_TEST_E");
    expect(refused.view.state).toBe("failed");
  });

  test.each([
    ["confirmation-required", "Asked to confirm a database cleanup", true],
    ["waiting", "Cleaning up the database", true],
    ["completed", "Cleaned up the database", false],
    ["unknown", "Outcome unknown when the call ended", true],
    ["stale", "Database changed, nothing removed", true],
    ["not-eligible", "Could not clean up: KST_DATA_CHANGE_REFUSED", true],
    ["refused", "Could not clean up: KST_DATA_CHANGE_REFUSED", true],
  ] as const)("cleanup_database %s reads %s", (outcome, label, open) => {
    const cleaned = row(cleanup(outcome));
    expect(cleaned.view.label).toBe(label);
    expect(cleaned.open).toBe(open);
  });

  test("a failed cleanup whose result carries a diagnosticGuide still reads as failed", () => {
    const guided = {
      ...cleanupResult("refused"),
      diagnosticGuide: { KST_DATA_CHANGE_REFUSED: { fix: "Review the cleanup." } },
    };
    const cleaned = row(
      tool("cleanup_database", {
        args: { cleanupId: "c1" },
        result: mcp("cleanup_database", guided),
      }),
    );
    expect(cleaned.view.label).toBe("Could not clean up: KST_DATA_CHANGE_REFUSED");
    expect(cleaned.view.state).toBe("error");
    expect(cleaned.open).toBe(true);
  });

  const dependencyResult = (outcome: string, extra: Record<string, unknown> = {}) => ({
    revision: 2,
    outcome,
    changeId: "dep1_b3:1",
    origin: "add",
    dependencyIdentity: "b3:1",
    acceptedRevisionId: outcome === "accepted" ? "apr2_b3:1" : null,
    changed: [],
    newPackages: [],
    warnings: [],
    diagnostics: ["refused", "declined", "superseded", "held"].includes(outcome)
      ? [{ code: "KST_DEPENDENCY_INSTALL_FAILED", fault: "user", message: "install failed" }]
      : [],
    ...extra,
  });
  const dependencyCall = (
    toolName: string,
    args: Record<string, unknown>,
    value: Record<string, unknown>,
  ) => row(tool(toolName, { args: args as never, result: mcp(toolName, value) }));
  const NEW_PACKAGES = [
    { name: "zod", versions: ["3.23.8"], maintainers: [] },
    { name: "tslib", versions: ["2.8.1"], maintainers: [] },
  ];
  const WARNING = { code: "KST_INSTALL_SCRIPT_SKIPPED", fault: "user", message: "skipped" };

  test.each([
    ["dependency_add", { name: "zod" }, dependencyResult("accepted"), "Added zod", null, false],
    [
      "dependency_add",
      { name: "zod", range: "^3.23", dev: true },
      dependencyResult("accepted", { warnings: [WARNING] }),
      "Added zod, 1 warning",
      "^3.23, dev",
      false,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("unchanged"),
      "No change: zod already added",
      null,
      false,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("confirmation-required", { newPackages: NEW_PACKAGES }),
      "Asked to confirm 2 new packages",
      null,
      true,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("refused"),
      "Could not add zod: KST_DEPENDENCY_INSTALL_FAILED",
      null,
      false,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("declined"),
      "You declined adding zod",
      null,
      false,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("superseded"),
      "Replaced by a newer change",
      null,
      false,
    ],
    [
      "dependency_add",
      { name: "zod" },
      dependencyResult("held"),
      "Adding zod held: KST_DEPENDENCY_INSTALL_FAILED",
      null,
      false,
    ],
    [
      "dependency_remove",
      { name: "zod" },
      dependencyResult("accepted", { origin: "remove" }),
      "Removed zod",
      null,
      false,
    ],
    [
      "dependency_update",
      {},
      dependencyResult("accepted", { origin: "update" }),
      "Updated packages",
      null,
      false,
    ],
    [
      "dependency_update",
      { name: "zod" },
      dependencyResult("unchanged", { origin: "update" }),
      "No change: zod already up to date",
      null,
      false,
    ],
    // A request refused before it ran (no changeId) reads as the tool's own refusal.
    [
      "dependency_remove",
      { name: "zod" },
      {
        revision: 1,
        outcome: "refused",
        diagnostics: [{ code: "KST_DEPENDENCY_REQUEST_INVALID", fault: "user", message: "no" }],
      },
      "Could not remove zod: KST_DEPENDENCY_REQUEST_INVALID",
      null,
      false,
    ],
  ] as const)("%s %o %o reads %s", (toolName, args, value, label, chip, open) => {
    const changed = dependencyCall(toolName, args, value);
    expect(changed.view).toMatchObject({ label, detail: chip, named: false, decoded: true });
    expect(changed.open).toBe(open);
  });

  test("an accepted dependency change names the versions it locked", () => {
    const accepted = (toolName: string, args: Record<string, unknown>, changed: unknown[]) =>
      dependencyCall(toolName, args, dependencyResult("accepted", { changed })).view.label;
    const LEFT_PAD = { name: "left-pad", from: null, to: "1.3.0" };
    const MS = { name: "ms", from: "2.1.2", to: "2.1.3" };
    const ZOD = { name: "zod", from: null, to: "3.23.8" };
    expect(accepted("dependency_add", { name: "zod" }, [ZOD])).toBe("Added zod 3.23.8");
    expect(accepted("dependency_add", { name: "zod" }, [])).toBe("Added zod");
    expect(accepted("dependency_update", { name: "ms" }, [MS])).toBe("Updated ms to 2.1.3");
    expect(
      accepted("dependency_remove", { name: "ms" }, [{ name: "ms", from: "2.1.2", to: null }]),
    ).toBe("Removed ms");
    // An update of every package names the direct packages that moved, two then a count.
    expect(accepted("dependency_update", {}, [MS])).toBe("Updated ms to 2.1.3");
    expect(accepted("dependency_update", {}, [LEFT_PAD, MS])).toBe("Updated left-pad and ms");
    expect(accepted("dependency_update", {}, [LEFT_PAD, MS, ZOD])).toBe(
      "Updated left-pad, ms and 1 more",
    );
  });

  test("a held dependency change reads as its ending once known, and offers review until then", () => {
    const heldResult = dependencyResult("confirmation-required", { newPackages: NEW_PACKAGES });
    const messages = [
      user("go"),
      assistant([
        tool("dependency_add", {
          args: { name: "zod" } as never,
          result: mcp("dependency_add", heldResult),
        }),
      ]),
    ];
    const input = {
      messages,
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    };
    const before = turnActivity(input);
    expect(before[0]!.rows[0]!.view).toMatchObject({
      label: "Asked to confirm 2 new packages",
      heldChange: "dep1_b3:1",
    });
    expect(before[0]!.rows[0]!.open).toBe(true);
    const ended = (outcome: string, extra: Record<string, unknown> = {}) => {
      const turns = turnActivity(
        {
          ...input,
          dependencyEndings: new Map([["dep1_b3:1", dependencyResult(outcome, extra) as never]]),
        },
        before,
      );
      // The finished turn is built again: its basis names the known endings.
      expect(turns[0]).not.toBe(before[0]);
      return turns[0]!.rows[0]!;
    };
    const confirmed = ended("accepted", { changed: [{ name: "zod", from: null, to: "3.23.8" }] });
    expect(confirmed.view.label).toBe("Added zod 3.23.8, you confirmed");
    expect(confirmed.view.heldChange).toBeUndefined();
    expect(confirmed.open).toBe(false);
    expect(ended("declined").view.label).toBe("You declined adding zod");
    expect(ended("superseded").view.label).toBe("Replaced by a newer change");
    const lost = turnActivity(
      { ...input, dependencyEndings: new Map([["dep1_b3:1", "lost" as const]]) },
      before,
    )[0]!.rows[0]!;
    expect(lost.view.label).toBe("Asked to confirm 2 new packages, no longer waiting");
    expect(lost.view.heldChange).toBeUndefined();
    expect(lost.open).toBe(false);
  });

  test("a dependency call running names its package once its arguments are complete", () => {
    const running = (toolName: string, args?: Record<string, unknown>) =>
      toolRowView(
        callOf(toolName, {
          status: "running",
          ...(args === undefined ? {} : { args: args as never }),
        }),
      ).label;
    expect(running("dependency_add")).toBe("Adding a package…");
    expect(running("dependency_add", { name: "zod" })).toBe("Adding zod…");
    expect(running("dependency_remove", { name: "zod" })).toBe("Removing zod…");
    expect(running("dependency_update", {})).toBe("Updating packages…");
    expect(running("dependency_update", { name: "zod" })).toBe("Updating zod…");
  });

  test("a dependency change names its turn before the reads", () => {
    const added = tool("dependency_add", {
      args: { name: "zod" } as never,
      result: mcp("dependency_add", dependencyResult("accepted")),
    });
    expect(only([user("go"), assistant([read("src/a.tsx"), added])]).title).toBe(
      "Added zod, read 1 file",
    );
  });

  const DATA_REFUSED = {
    revision: 1,
    outcome: "refused",
    diagnostics: [
      { code: "KST_COLLECTION_OPERATION_INVALID", fault: "user", message: "unknown collection" },
    ],
  };
  const dataCall = (
    toolName: string,
    value: Record<string, unknown>,
    args: Record<string, unknown> = { collection: "customers" },
    status: "completed" | "error" = "completed",
  ) => row(tool(toolName, { args: args as never, status, result: mcp(toolName, value) }));

  test.each([
    [
      "data_find",
      {
        collection: "customers",
        rowCount: 5,
        rows: [{}, {}],
        nextOffset: 2,
        omittedFields: [],
        cutCells: [],
      },
      {},
      "Read 2 of 5 rows in customers",
    ],
    [
      "data_find",
      {
        collection: "customers",
        rowCount: 1,
        rows: [{}],
        nextOffset: null,
        omittedFields: [],
        cutCells: [],
      },
      { wholeCells: true },
      "Read 1 row whole in customers",
    ],
    ["data_count", { collection: "customers", count: 3 }, {}, "Counted customers"],
    [
      "data_distinct",
      { collection: "orders", values: [] },
      { field: "status" },
      "Read values of status in orders",
    ],
    ["data_aggregate", { collection: "orders", rows: [] }, {}, "Summarized orders"],
  ] as const)("%s fetched reads its sentence and folds", (toolName, body, args, label) => {
    const read = dataCall(
      toolName,
      { revision: 1, outcome: "fetched", ...body },
      {
        collection: body.collection,
        ...args,
      },
    );
    expect(read.view).toMatchObject({ label, state: "complete" });
    expect(read.open).toBe(false);
  });

  test("a refused read or data_schema folds with a failure tone, also as a tool error", () => {
    for (const toolName of ["data_find", "data_count", "data_distinct", "data_aggregate"]) {
      const refused = dataCall(toolName, DATA_REFUSED, {}, "error");
      expect(refused.view).toMatchObject({
        label: "Could not read rows: KST_COLLECTION_OPERATION_INVALID",
        state: "failed",
      });
      expect(refused.open).toBe(false);
    }
    const schema = dataCall("data_schema", DATA_REFUSED, {}, "error");
    expect(schema.view).toMatchObject({
      label: "Could not read the schema: KST_COLLECTION_OPERATION_INVALID",
      state: "failed",
    });
    expect(schema.open).toBe(false);
    const fields = dataCall("data_schema", {
      revision: 1,
      outcome: "described",
      collection: "customers",
      fields: [],
    });
    expect(fields.view.label).toBe("Read the fields of customers");
    expect(
      dataCall("data_schema", { revision: 1, outcome: "described", collections: [] }, {}).view
        .label,
    ).toBe("Listed saved collections");
  });

  test.each([
    [
      { outcome: "created", collection: "customers", ids: ["a", "b"] },
      "Added 2 rows to customers",
      false,
    ],
    [DATA_REFUSED, "Could not add rows: KST_COLLECTION_OPERATION_INVALID", true],
    [
      {
        outcome: "uncertain",
        collection: "customers",
        diagnostics: [
          { code: "KST_DATA_CREATE_OUTCOME_UNKNOWN", fault: "system", message: "commit unproved" },
        ],
      },
      "Outcome unknown when the call ended",
      true,
    ],
  ] as const)("data_create %o reads %s; a failure stays open", (body, label, open) => {
    const created = dataCall("data_create", { revision: 1, ...body });
    expect(created.view.label).toBe(label);
    expect(created.open).toBe(open);
  });

  const removeResult = (outcome: string) => {
    const base = cleanupResult(outcome);
    const preview = base.preview as Record<string, unknown> | null;
    return {
      ...base,
      preview:
        preview === null
          ? null
          : {
              ...preview,
              plan: {
                revision: 1,
                cleanupId: "rows-1",
                entity: "orders",
                scope: "row-remove",
                columns: [],
                collection: "orders",
                rows: [
                  { id: "a", cells: {}, cut: [] },
                  { id: "b", cells: {}, cut: [] },
                ],
                labels: { fields: {}, references: {} },
                rowsDigest: "digest",
              },
            },
    };
  };

  test.each([
    ["confirmation-required", "Delete 2 rows in orders", true],
    ["waiting", "Deleting rows", true],
    ["completed", "Deleted 2 rows in orders", false],
    ["declined", "Declined deleting 2 rows in orders", false],
    ["unknown", "Outcome unknown when the call ended", true],
    ["stale", "Rows changed, not deleted", true],
    ["not-eligible", "Could not delete rows: KST_DATA_CHANGE_REFUSED", true],
    ["refused", "Could not delete rows: KST_DATA_CHANGE_REFUSED", true],
  ] as const)("data_remove %s reads %s", (outcome, label, open) => {
    const removed = dataCall("data_remove", removeResult(outcome), {
      collection: "orders",
      where: {},
    });
    expect(removed.view.label).toBe(label);
    expect(removed.open).toBe(open);
  });

  const updateResult = (outcome: string) => {
    const base = removeResult(outcome);
    const preview = base.preview as { plan: Record<string, unknown> } | null;
    return preview === null
      ? base
      : {
          ...base,
          preview: {
            ...preview,
            plan: {
              ...preview.plan,
              scope: "row-update",
              after: { status: "paid" },
              rows: [
                { id: "a", label: "A", before: { status: "open" }, stamped: {}, cut: [] },
                { id: "b", label: "B", before: { status: "open" }, stamped: {}, cut: [] },
              ],
              resultDigest: "result",
            },
          },
        };
  };

  test.each([
    ["confirmation-required", "Change 2 rows in orders", true],
    ["waiting", "Changing rows", true],
    ["completed", "Changed 2 rows in orders", false],
    ["declined", "Declined changing 2 rows in orders", false],
    ["unknown", "Outcome unknown when the call ended", true],
    ["stale", "Rows changed, nothing written", true],
    ["not-eligible", "Could not change rows: KST_DATA_CHANGE_REFUSED", true],
    ["refused", "Could not change rows: KST_DATA_CHANGE_REFUSED", true],
  ] as const)("data_update %s reads %s", (outcome, label, open) => {
    const changed = dataCall("data_update", updateResult(outcome), {
      collection: "orders",
      where: {},
      data: { status: "paid" },
    });
    expect(changed.view.label).toBe(label);
    expect(changed.open).toBe(open);
  });

  test("a held data change is a question, not a warning; declined and completed are done", () => {
    const icon = (toolName: string, outcome: string) =>
      only([
        user("go"),
        assistant([
          tool(toolName, {
            args: { collection: "orders", where: {} },
            result: mcp(
              toolName,
              (toolName === "data_remove" ? removeResult : updateResult)(outcome),
            ),
          }),
        ]),
      ]).icon;
    for (const toolName of ["data_remove", "data_update"]) {
      expect(icon(toolName, "confirmation-required")).toBe("question");
      expect(icon(toolName, "declined")).toBe("done");
      expect(icon(toolName, "completed")).toBe("done");
      expect(icon(toolName, "stale")).toBe("warning");
    }
  });

  test.each([
    ["data_update", "No rows matched in volunteers, nothing changed"],
    ["data_remove", "No rows matched in volunteers, nothing deleted"],
  ] as const)("a %s whose where matched no row reads %s and is done", (toolName, label) => {
    const unmatched = dataCall(
      toolName,
      {
        revision: 1,
        outcome: "completed",
        operationId: null,
        preview: null,
        diagnostics: [],
        matched: 0,
        notices: [
          {
            code: "KST_DATA_CHANGE_NO_MATCH",
            fault: "user",
            message: "No row of volunteers matched where {}; nothing was changed.",
            params: { tool: toolName, collection: "volunteers" },
          },
        ],
      },
      { collection: "volunteers", where: {} },
    );
    expect(unmatched.view).toMatchObject({ label, state: "complete" });
    expect(unmatched.open).toBe(false);
  });

  test("a data_update refused before the hold stays open; a running one says what it does", () => {
    const refused = dataCall("data_update", DATA_REFUSED, {}, "error");
    expect(refused.view).toMatchObject({
      label: "Could not change rows: KST_COLLECTION_OPERATION_INVALID",
      state: "error",
    });
    expect(refused.open).toBe(true);
    expect(toolRowView(callOf("data_update", { status: "running" })).label).toBe(
      "Asking to change rows…",
    );
  });

  test("a data_remove refused before the hold stays open; running data tools say what they do", () => {
    const refused = dataCall("data_remove", DATA_REFUSED, {}, "error");
    expect(refused.view).toMatchObject({
      label: "Could not delete rows: KST_COLLECTION_OPERATION_INVALID",
      state: "error",
    });
    expect(refused.open).toBe(true);
    expect(toolRowView(callOf("data_remove", { status: "running" })).label).toBe(
      "Asking to delete rows…",
    );
    expect(toolRowView(callOf("data_create", { status: "running" })).label).toBe("Adding rows…");
  });

  describe("app_observe and app_act", () => {
    const page = (route: string) => ({ snapshotId: "pcx_1", route, title: "Tasks" });
    const observed = (toolName: string, body: Record<string, unknown>) =>
      row(tool(toolName, { args: {}, result: mcp(toolName, body) }));
    const ok = (route: string, from: string, ended = "completed") => ({
      outcome: "ok",
      ended,
      from,
      page: page(route),
    });
    const refused = (reason: string, toolName = "app_observe") => ({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_APP_OBSERVATION_UNAVAILABLE",
          fault: "user",
          message: "KST_APP_OBSERVATION_UNAVAILABLE: refused",
          repair: { id: "follow-app-refusal", params: { reason, tool: toolName } },
        },
      ],
    });

    test("a running call reads Using the app, and an interrupted one says it stopped", () => {
      for (const toolName of ["app_observe", "app_act"]) {
        expect(toolRowView(callOf(toolName, { status: "running", args: {} }))).toMatchObject({
          label: "Using the app…",
          state: "running",
        });
        expect(toolRowView(callOf(toolName, { status: "unfinished" })).label).toBe(
          "Stopped using the app",
        );
      }
    });

    describe("the call's intent", () => {
      const intent = "Check that a new display name survives reload";
      const withIntent = (toolName: string, body: Record<string, unknown>, said = intent) =>
        row(
          tool(toolName, {
            args: { intent: said, snapshotId: "pcx_1", steps: [] },
            result: mcp(toolName, body),
          }),
        );

      test("a running call reads Using the app: {intent}; a stopped one keeps it", () => {
        for (const toolName of ["app_observe", "app_act"]) {
          expect(
            toolRowView(callOf(toolName, { status: "running", args: { intent } })),
          ).toMatchObject({ label: `Using the app: ${intent}`, state: "running" });
          expect(
            toolRowView(callOf(toolName, { status: "unfinished", args: { intent } })).label,
          ).toBe(`Stopped using the app: ${intent}`);
        }
        // An empty or non-string intent reads as none.
        for (const args of [{ intent: "  " }, { intent: 3 }])
          expect(toolRowView(callOf("app_act", { status: "running", args })).label).toBe(
            "Using the app…",
          );
        // Only the app tools read one.
        expect(toolRowView(callOf("bash", { status: "running", args: { intent } })).label).toBe(
          "Running a script…",
        );
      });

      test.each([
        ["app_observe", ok("/settings", "/settings"), `${intent} on /settings`, "/settings"],
        // Where the tab started is not said.
        ["app_act", ok("/tasks", "/settings"), `${intent} on /tasks`, "/tasks"],
        [
          "app_act",
          ok("/tasks", "/tasks", "interrupted-by-user"),
          `${intent} on /tasks, interrupted by user input`,
          "/tasks",
        ],
      ] as const)("%s ok starts its sentence with it: %s", (toolName, body, label, badge) => {
        expect(withIntent(toolName, body).view).toMatchObject({
          label,
          state: "complete",
          badge,
          intent,
        });
      });

      test("a refusal's sentence does not carry it", () => {
        expect(withIntent("app_act", refused("tab-busy", "app_act")).view.label).toBe(
          "Could not use the app: the tab was busy",
        );
      });

      test("an over-long one is cut to 100 code points, on one line", () => {
        const long = `${"😀".repeat(60)}\n${"b".repeat(60)}`;
        const label = withIntent("app_observe", ok("/tasks", "/tasks"), long).view.label;
        expect(label).toBe(`${"😀".repeat(60)} ${"b".repeat(38)}… on /tasks`);
        expect(Array.from(label.slice(0, -" on /tasks".length))).toHaveLength(100);
      });
    });

    test.each([
      ["app_observe", ok("/tasks", "/tasks"), "Observed route /tasks"],
      ["app_observe", ok("/settings", "/tasks"), "Observed route /settings"],
      [
        "app_observe",
        ok("/tasks", "/tasks", "document-replaced"),
        "Observed route /tasks, page replaced",
      ],
      ["app_act", ok("/done", "/tasks"), "Used the app on /done"],
      [
        "app_act",
        ok("/tasks", "/tasks", "interrupted-by-user"),
        "Used the app on /tasks, interrupted by user input",
      ],
    ] as const)("%s ok reads the route and how it ended: %s", (toolName, body, label) => {
      const done = observed(toolName, body);
      expect(done.view).toEqual({
        label,
        badge: body.page.route,
        route: body.page.route,
        detail: null,
        named: false,
        decoded: true,
        state: "complete",
      });
      expect(done.open).toBe(false);
    });

    test.each([
      ["app-use-off", "Could not use the app: turned off for this chat"],
      ["app-detached", "Could not use the app: no tab with the app"],
      ["tab-busy", "Could not use the app: the tab was busy"],
      ["app-timeout", "Could not use the app: the tab did not answer in time"],
      ["stopped-by-user", "Could not use the app: stopped on the tab"],
      [
        "interrupted-by-user",
        "Could not use the app: user input in the app ended an earlier request",
      ],
      ["arguments", "Could not use the app: invalid arguments"],
    ] as const)(
      "a refusal %s names its reason and folds with a failure colour",
      (reason, label) => {
        const done = observed("app_observe", refused(reason));
        expect(done.view).toMatchObject({ label, state: "failed", decoded: true });
        expect(done.open).toBe(false);
      },
    );

    test("an unknown reason or a route of the wrong type does not decode", () => {
      expect(observed("app_act", refused("tab-closed", "app_act")).view.decoded).toBe(false);
      expect(observed("app_observe", refused("no-such-reason")).view).toMatchObject({
        label: "app_observe completed",
        decoded: false,
      });
      expect(
        observed("app_observe", { ...ok("/tasks", "/tasks"), page: { route: 3 } }).view.decoded,
      ).toBe(false);
    });

    test("page-written routes are clipped to one line", () => {
      const long = `/search?q=${"a".repeat(120)}`;
      const label = observed("app_observe", ok(long, long)).view.label;
      expect(label).toBe(`Observed route ${long.slice(0, 79)}…`);
    });

    describe("an ended app_act lists its steps", () => {
      const acted = (args: JsonValue, body: Record<string, unknown>) =>
        row(tool("app_act", { args, result: mcp("app_act", body) }));
      const asked: JsonValue = {
        snapshotId: "page_1",
        steps: [
          { kind: "fill", t: 3, text: "Ada" },
          { kind: "click", t: 7 },
          { kind: "press", key: "Escape" },
          { kind: "navigate", route: "/settings" },
          { kind: "click", t: 9 },
        ],
      };

      test("each with its target's name, else what the call named, and its outcome", () => {
        const done = acted(asked, {
          ...ok("/settings", "/tasks"),
          steps: [
            { kind: "fill", target: "Display name", outcome: "ok" },
            { kind: "click", target: "Save", outcome: "ok", settled: false, pending: ["calls"] },
            { kind: "press", outcome: "ok" },
            { kind: "navigate", outcome: "ok" },
            {
              kind: "click",
              outcome: "target-covered",
              detail: 'covered by div.overlay "Saving…"',
            },
          ],
        });
        expect(done.view).toMatchObject({
          label: "Used the app on /settings",
          state: "complete",
          steps: [
            'Fill "Display name": done',
            'Click "Save": done, not settled (calls)',
            "Press Escape: done",
            "Open /settings: done",
            'Click target 9: target covered by div.overlay "Saving…"',
          ],
        });
      });

      test("a step named by name shows that name; one whose app showed no reaction says no change was seen", () => {
        const named: JsonValue = {
          steps: [
            { kind: "click", name: "Add plant", role: "button" },
            { kind: "click", name: "Delete" },
            { kind: "fill", name: "Name", text: "Fern" },
            { kind: "click", name: "Create" },
          ],
        };
        const done = acted(named, {
          ...ok("/plants", "/plants"),
          steps: [
            { kind: "click", target: "Add plant", outcome: "ok", reactionSeen: false },
            { kind: "click", outcome: "ok", reactionSeen: false },
          ],
        });
        expect(done.view.steps).toEqual([
          'Click "Add plant": done, no change seen',
          'Click "Delete": done, no change seen',
        ]);
        const refusedBy = (outcome: string) =>
          acted(named, {
            ...ok("/plants", "/plants"),
            steps: [{ kind: "click", outcome, detail: "x" }],
          }).view.steps;
        expect(refusedBy("target-not-found")).toEqual([
          'Click "Add plant": no target by that name',
        ]);
        expect(refusedBy("target-ambiguous")).toEqual([
          'Click "Add plant": several targets by that name',
        ]);
      });

      test("a list that ended before a name step says later steps did not run; a list refused whole says no step ran", () => {
        const opened = acted(
          {
            steps: [
              { kind: "navigate", route: "/plants/new" },
              { kind: "fill", name: "Species", text: "Fern" },
            ],
          },
          {
            ...ok("/plants/new", "/plants"),
            steps: [
              {
                kind: "navigate",
                outcome: "ok",
                settled: false,
                pending: ["route"],
                detail: APP_STEP_UNSETTLED_NAME_DETAIL,
              },
            ],
          },
        );
        expect(opened.view.steps).toEqual([
          "Open /plants/new: done, not settled (route); later steps did not run",
        ]);
        const stale = acted(
          { snapshotId: "page_1", steps: [{ kind: "click", name: "Add plant" }] },
          {
            ...ok("/plants", "/plants"),
            steps: [{ kind: "click", outcome: "target-stale", detail: APP_STALE_LIST_DETAIL }],
          },
        );
        expect(stale.view.steps).toEqual([
          'Click "Add plant": not run, the call named an older observation',
        ]);
        const loading = acted(
          { steps: [{ kind: "click", name: "Delete" }] },
          {
            ...ok("/plants/9", "/plants/9"),
            steps: [
              {
                kind: "click",
                outcome: "target-disabled",
                detail: APP_STEP_UNSETTLED_FIRST_NAME_DETAIL,
              },
            ],
          },
        );
        expect(loading.view.steps).toEqual(['Click "Delete": not run, the page was still loading']);
      });

      test("an act that ended during a step lists the steps that ran and that step, by what ended it", () => {
        const filled = [{ kind: "fill", target: "Display name", outcome: "ok" }];
        const gone = acted(asked, {
          ...refused("app-detached", "app_act"),
          steps: filled,
          stepRunning: 1,
        });
        expect(gone.view).toMatchObject({
          label: "Could not use the app: no tab with the app",
          steps: ['Fill "Display name": done', "Click target 7: the tab lost the app during it"],
        });
        const running = (body: Record<string, unknown>) =>
          acted(asked, { ...body, steps: filled, stepRunning: 1 }).view.steps?.[1];
        expect(running(ok("/tasks", "/tasks", "document-replaced"))).toBe(
          "Click target 7: the page reloaded during it",
        );
        expect(running(refused("stopped-by-user", "app_act"))).toBe(
          "Click target 7: stopped on the tab during it",
        );
        expect(running(refused("app-timeout", "app_act"))).toBe(
          "Click target 7: the request timed out or was cancelled during it",
        );
        const stale = acted(asked, {
          ...ok("/tasks", "/tasks"),
          steps: [{ kind: "fill", outcome: "target-stale" }],
        });
        expect(stale.view.steps).toEqual(["Fill target 3: target no longer on the page"]);
      });

      test("steps that do not decode, and an observation, list none", () => {
        expect(
          acted(asked, { ...ok("/tasks", "/tasks"), steps: [{ kind: "tap", outcome: "ok" }] }).view,
        ).not.toHaveProperty("steps");
        expect(
          observed("app_observe", { ...ok("/tasks", "/tasks"), steps: [] }).view,
        ).not.toHaveProperty("steps");
      });
    });
  });

  test("a tool with no decoder reads its name and status and folds", () => {
    const other = row(tool("resolve_target", { args: {}, result: { content: [] } }));
    expect(other.view).toEqual({
      label: "resolve_target completed",
      detail: null,
      named: false,
      decoded: false,
      state: "complete",
    });
    expect(other.open).toBe(false);
  });

  test("a question answered by typing shows the person's words without host blocks; other question results do not", () => {
    const typed = appendPageContextBlock("Make it warm", pageContextBlock(["route /orders"]));
    for (const toolName of ["ask_questions", "await_program"]) {
      const replied = row(
        tool(toolName, { result: mcp(toolName, { status: "replied", text: typed }) }),
      );
      expect(replied.view).toMatchObject({ label: "You replied: Make it warm", decoded: true });
      expect(replied.open).toBe(false);
    }
  });

  test("await_program asks with a program, and says how it ended", () => {
    const ended = (result: Record<string, unknown>) =>
      row(tool("await_program", { args: {}, result: mcp("await_program", result) }));
    expect(toolRowView(callOf("await_program", { status: "running", args: {} })).label).toBe(
      "Asking with a program\u2026",
    );
    expect(
      toolRowView(callOf("await_program", { status: "running", args: {} }), { live: false }).label,
    ).toBe("Stopped asking with a program");
    // The answer's value is the program's own: the row keeps the result on show.
    const answered = ended({ status: "answered", value: { colour: "warm" } });
    expect(answered.view).toMatchObject({
      label: "Asked with a program",
      state: "complete",
      decoded: false,
    });
    expect(answered.open).toBe(false);
    const cancelled = ended({ status: "cancelled", reason: "user" });
    expect(cancelled.view).toMatchObject({
      label: "Asked with a program, cancelled",
      state: "complete",
    });
    expect(cancelled.open).toBe(false);
    expect(ended({ status: "cancelled", reason: "aborted" }).view.label).toBe(
      "Asked with a program, cancelled",
    );
    // The form itself failed: nobody cancelled, so it reads as a refusal with the result's code.
    expect(
      ended({
        status: "cancelled",
        reason: "form-failed",
        diagnostic: { code: "KST_QUESTION_FORM_FAILED", fault: "system", message: "no form" },
      }).view,
    ).toMatchObject({
      label: "Could not ask with a program: KST_QUESTION_FORM_FAILED",
      state: "failed",
    });
    // Its template form was not created, or the bridge refused its arguments.
    const coded = [{ code: "KST_SOURCE_REQUEST_INVALID", fault: "user", message: "bad" }];
    for (const refusal of [
      { status: "refused", diagnostics: coded },
      { revision: 1, outcome: "refused", diagnostics: coded },
    ]) {
      const refused = ended(refusal);
      expect(refused.view).toMatchObject({
        label: "Could not ask with a program: KST_SOURCE_REQUEST_INVALID",
        state: "failed",
      });
      expect(refused.open).toBe(false);
    }
    // A result of no known shape stays open under the tool's name.
    const unknown = ended({ status: "x" });
    expect(unknown.view).toMatchObject({ label: "await_program completed", decoded: false });
    expect(unknown.open).toBe(true);
  });

  test("a question tool's coded error names its code", () => {
    // The handler refuses by throwing: an error whose one text block is the coded body.
    const body = JSON.stringify({
      reason: "KST_QUESTION_REQUEST_INVALID",
      fault: "agent",
      repair: "x",
      message: "This run cannot ask.",
    });
    const content = [{ type: "text", text: body }];
    for (const [toolName, lead] of [
      ["ask_questions", "Could not ask"],
      ["await_program", "Could not ask with a program"],
    ] as const) {
      for (const details of [{}, { mcpTool: toolName, result: { content, isError: true } }]) {
        const refused = row(
          tool(toolName, { status: "error", args: {}, result: { content, details } as never }),
        );
        expect(refused.view).toMatchObject({
          label: `${lead}: KST_QUESTION_REQUEST_INVALID`,
          state: "failed",
        });
        expect(refused.open).toBe(false);
      }
      // An error with no coded body stays the tool's own.
      const thrown = [{ type: "text", text: "boom" }];
      expect(
        row(tool(toolName, { status: "error", result: { content: thrown, details: {} } as never }))
          .view.label,
      ).toBe(`${toolName} error`);
    }
  });

  test("ask_questions says how many questions it asks, and how they ended", () => {
    const asks = (count: number) => ({
      questions: Array.from({ length: count }, (_, index) => ({ question: `Q${String(index)}?` })),
    });
    const label = (fields: Parameters<typeof callOf>[1]): string =>
      toolRowView(callOf("ask_questions", fields)).label;
    expect(label({ status: "running", args: asks(1) })).toBe("Asking a question\u2026");
    expect(label({ status: "running", args: asks(2) })).toBe("Asking 2 questions\u2026");
    // Arguments still streaming name no count.
    expect(label({ status: "pending", argsText: '{"questions":[{"que' })).toBe(
      "Asking a question\u2026",
    );
    const answers = [{ question: "Q0?", selected: ["Warm"], custom: "" }];
    const answered = row(
      tool("ask_questions", {
        args: asks(2),
        result: mcp("ask_questions", { status: "answered", answers: [...answers, ...answers] }),
      }),
    );
    expect(answered.view).toMatchObject({ label: "Asked 2 questions", decoded: true });
    expect(answered.open).toBe(false);
    expect(
      row(
        tool("ask_questions", {
          args: asks(1),
          result: mcp("ask_questions", { status: "answered", answers }),
        }),
      ).view.label,
    ).toBe("Asked a question");
    expect(
      row(
        tool("ask_questions", {
          args: asks(2),
          result: mcp("ask_questions", { status: "skipped" }),
        }),
      ).view.label,
    ).toBe("Asked 2 questions, skipped");
    // A result of no known shape stays undecoded under the tool's name, and open, as any decoded
    // tool's does.
    const unknown = row(
      tool("ask_questions", { args: asks(1), result: mcp("ask_questions", { status: "x" }) }),
    );
    expect(unknown.view).toMatchObject({ label: "ask_questions completed", decoded: false });
    expect(unknown.open).toBe(true);
    // Arguments the bridge refused name their codes and fold.
    const refused = row(
      tool("ask_questions", {
        args: asks(6),
        result: mcp("ask_questions", {
          revision: 1,
          outcome: "refused",
          diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", fault: "user", message: "bad" }],
        }),
      }),
    );
    expect(refused.view).toMatchObject({
      label: "Could not ask: KST_SOURCE_REQUEST_INVALID",
      state: "failed",
    });
    expect(refused.open).toBe(false);
    // Questions sent as JSON text: the answers give the count, and the row, which cannot show its
    // answer summary without the questions, keeps the result on show.
    expect(
      row(
        tool("ask_questions", {
          args: { questions: JSON.stringify(asks(2).questions) },
          result: mcp("ask_questions", { status: "answered", answers: [...answers, ...answers] }),
        }),
      ).view,
    ).toMatchObject({ label: "Asked 2 questions", decoded: false });
    // Stopped before an answer.
    expect(
      toolRowView(callOf("ask_questions", { status: "running", args: asks(2) }), { live: false })
        .label,
    ).toBe("Stopped asking 2 questions");
  });

  test("a running row says what was attempted, from complete arguments only", () => {
    const reading = callOf("source_read", {
      status: "running",
      args: { selections: [{ path: "src/app.tsx" }] },
    });
    expect(toolRowView(reading)).toEqual({
      label: "Reading 1 file…",
      detail: "src/app.tsx",
      named: true,
      decoded: true,
      state: "running",
    });
    // Keeps generic labels for incomplete targets: arguments still streaming name no path.
    expect(
      toolRowView(callOf("source_read", { status: "pending", argsText: '{"selections":[{"pa' }))
        .label,
    ).toBe("Reading source…");
    expect(
      toolRowView(
        callOf("apply_patch", {
          status: "running",
          args: { patch: "*** Begin Patch\n*** Update File: src/a.tsx\n@@\n*** Add File: b.ts\n" },
        }),
      ).label,
    ).toBe("Patching 2 files…");
    expect(toolRowView(callOf("resolve_target", { status: "running", args: {} })).label).toBe(
      "Running resolve target…",
    );
  });

  test("a running label counts its files", () => {
    expect(
      toolRowView(
        callOf("source_edit", {
          status: "running",
          args: { files: [{ path: "a.tsx" }, { path: "b.tsx" }, { path: "c.tsx" }] },
        }),
      ).label,
    ).toBe("Editing 3 files…");
  });

  test("a result whose paths are not strings does not decode", () => {
    const bad = row(edit("apply_patch", "saved", { paths: ["src/a.tsx", 1] }));
    expect(bad.view.label).toBe("apply_patch completed");
    expect(bad.open).toBe(true);
  });

  test("an interrupted call says it stopped", () => {
    const stopped = callOf("source_read", {
      status: "error",
      interruption: "message-aborted",
      args: { selections: [{ path: "src/app.tsx" }] },
    });
    expect(toolRowView(stopped)).toMatchObject({
      label: "Stopped reading 1 file",
      state: "interrupted",
    });
    expect(toolRowView(callOf("resolve_target", { status: "unfinished" })).label).toBe(
      "Stopped running resolve target",
    );
  });

  test("names failed steps in words", () => {
    const failed = rowsOf([
      edit("apply_patch", "refused", { diagnostics: [diagnostic("KST_TEST_A")] }),
      bash({ exitCode: 1 }),
      cleanup("stale"),
    ]);
    expect(failed.map((entry) => entry.view.label)).toEqual([
      "Refused: KST_TEST_A",
      "Script exited with code 1",
      "Database changed, nothing removed",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Open rows
// ---------------------------------------------------------------------------------------------

describe("pinned turns", () => {
  // Ruling 2026-11-15: only rows holding an input stay mounted outside the transcript's window.
  test("a finished turn stays mounted outside the window only while a row holds the person's input", () => {
    const confirmation = (misfits: readonly unknown[]) => ({
      confirmation: {
        operationId: "op",
        assessmentId: `aa2_b3:${hex}`,
        reasons: ["drops a field"],
        renameQuestions: [],
        misfits,
      },
    });
    const finished = (spec: PartSpec, input: Partial<TurnActivityInput> = {}) =>
      only([user("go"), assistant([spec])], input);

    const confirm = finished(edit("accept_draft", "confirmation-required", confirmation([{}])));
    expect(confirm.rows[0]!.input).toBe(true);
    expect(pinnedTurn(confirm)).toBe(true);
    // Open, but nothing to answer: a refusal, a confirmation with no form.
    const refused = finished(edit("apply_patch", "refused"));
    expect(refused.rows[0]!.open).toBe(true);
    expect(pinnedTurn(refused)).toBe(false);
    const bare = finished(edit("accept_draft", "confirmation-required", confirmation([])));
    expect(bare.rows[0]!.open).toBe(true);
    expect(pinnedTurn(bare)).toBe(false);
    // An open question; a running turn.
    const asked = callOf("ask_program");
    expect(
      pinnedTurn(
        finished((key, index) => ({ kind: "tool", key: `${key}:${index}`, ...asked }), {
          openQuestions: [question(asked.toolCallId)],
        }),
      ),
    ).toBe(true);
    expect(pinnedTurn(only([user("go")], { running: true }))).toBe(true);
  });
});

describe("open rows", () => {
  test("a call with an open question, nested calls included", () => {
    const asked = callOf("ask_program");
    const asking = rowsOf(
      [
        (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...asked }),
        tool("other_tool", { result: { content: [] } }),
      ],
      { openQuestions: [question(asked.toolCallId)] },
    );
    expect(asking.map((entry) => entry.open)).toEqual([true, false]);
    expect(asking[0]!.question).toBe(true);

    const child: HelmNestedToolCall = {
      ...callOf("ask_program"),
      parentToolCallId: "parent",
    };
    const parent = only(
      [user("go"), assistant([tool("codemode", { toolCallId: "parent", nestedCalls: [child] })])],
      { openQuestions: [question(child.toolCallId)] },
    );
    expect(parent.rows[0]!.open).toBe(true);
    expect(parent.rows[0]!.question).toBe(true);
    expect(parent.rows[0]!.nested[0]!).toMatchObject({ open: true, question: true });
    expect(parent.icon).toBe("question");
  });

  test("a write the bridge answered unsent under a stop folds as a failure saying so", () => {
    const stopped = row(
      tool("application_write", {
        status: "error",
        result: {
          content: [{ type: "text", text: "Source mutation stopped for authoritative review" }],
          details: { notSent: SOURCE_MUTATION_STOPPED_V1 },
        },
      }),
    );
    expect(stopped.view).toMatchObject({
      label: "Not sent: writes stopped after a system fault",
      state: "failed",
    });
    expect(stopped.open).toBe(false);
  });

  test("an undecoded error folds in the failure tone; an unfinished call stays open", () => {
    const thrown = row(
      tool("application_write", {
        status: "error",
        result: {
          content: [{ type: "text", text: "pi-mcp-bridge: tool-call-failed: x" }],
          details: {},
        },
      }),
    );
    expect(thrown.view).toMatchObject({ label: "application_write error", state: "failed" });
    expect(thrown.open).toBe(false);
    expect(row(tool("resolve_target", { status: "unfinished" })).open).toBe(true);
  });

  test("a reloaded pending call does not animate and stays open", () => {
    const reloaded = row(
      tool("source_read", { status: "pending", args: { selections: [{ path: "src/app.tsx" }] } }),
    );
    expect(reloaded.view).toMatchObject({ label: "Stopped reading 1 file", state: "interrupted" });
    expect(reloaded.open).toBe(true);
    const live = only(
      [user("go"), assistant([tool("source_read", { status: "running", args: {} })], "toolUse")],
      { running: true },
    ).rows[0]!;
    expect(live.view.state).toBe("running");
    expect(live.open).toBe(false);
  });

  test("a final result that does not decode, for a tool that has a decoder", () => {
    const unreadable = row(
      tool("apply_patch", { args: { patch: "" }, result: mcp("apply_patch", { outcome: "?" }) }),
    );
    expect(unreadable.view).toEqual({
      label: "apply_patch completed",
      detail: null,
      named: false,
      decoded: false,
      state: "complete",
    });
    expect(unreadable.open).toBe(true);
  });

  test.each([
    ["refused", edit("apply_patch", "refused")],
    ["uncertain", edit("source_edit", "uncertain")],
    ["confirmation-required", edit("accept_draft", "confirmation-required")],
    [
      "drafted with diagnostics",
      edit("apply_patch", "drafted", { diagnostics: [diagnostic("D")] }),
    ],
    ["cleanup unknown", cleanup("unknown")],
    ["cleanup not-eligible", cleanup("not-eligible")],
    ["cleanup stale", cleanup("stale")],
    ["cleanup waiting", cleanup("waiting")],
    [
      "bash stale on the draft",
      (key: string, index: number) => {
        const spec = tool("bash", {
          args: { script: "true" },
          result: mcp("bash", {
            ...bashEnvelope({}),
            outcome: "stale",
            rows: [],
            diagnostics: { items: [diagnostic("KST_SOURCE_TARGET_STALE")], omittedCount: 0 },
          }),
        });
        return spec(key, index);
      },
    ],
  ] as const)("a %s result in a finished turn", (_name, spec) => {
    expect(row(spec).open).toBe(true);
  });

  test("a non-zero bash exit stays open only when it lost writes", () => {
    const lost = row(bash({ exitCode: 1, discardedPaths: ["src/app.tsx"] }));
    expect(lost.view).toMatchObject({ label: "Script exited with code 1", state: "error" });
    expect(lost.open).toBe(true);
    expect(row(bash({ exitCode: 1 })).open).toBe(false);
  });

  test("any stop note on the assistant message", () => {
    for (const [stopReason, errorMessage] of [
      ["error", "provider failed"],
      ["aborted", undefined],
      ["length", undefined],
    ] as const) {
      const turn = only([user("go"), assistant([text("partial")], stopReason, errorMessage)]);
      const stop = turn.entries.find((entry) => entry.kind === "stop");
      expect(stop).toMatchObject({ fold: false });
    }
  });

  test("a failed attempt Pi retried and recovered is no failure of the turn", () => {
    const retried = {
      ...assistant([read("src/app.tsx")], "error", "socket hang up"),
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 },
    };
    const turn = only([
      user("go"),
      retried,
      assistant([edit("source_edit", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ]);
    expect(turn.entries.find((entry) => entry.kind === "stop")).toMatchObject({
      fold: false,
      note: { kind: "recovered", error: "connection", attempt: 1, maxAttempts: 3 },
    });
    expect(turn.icon).toBe("done");
    expect(turn.title).not.toContain("Stopped");
    const final = only([user("go"), assistant([read("src/app.tsx")], "error", "socket hang up")]);
    expect(final.icon).toBe("warning");
    expect(final.title).toMatch(/^Failed/);
    expect(final.title).not.toContain("Stopped");
  });

  test("a request re-run on the next Karst key is no failure of the turn, and its record shows nothing", () => {
    const exhausted = assistant([], "error", '403 {"error":{"message":"Key limit exceeded"}}');
    const retry = { ...customRecord({}, HELM_KARST_RETRY_CUSTOM_TYPE), display: false };
    const turn = only([user("go"), exhausted, retry, assistant([text("Done.")])]);
    expect(turn.entries.find((entry) => entry.kind === "stop")).toMatchObject({
      note: { kind: "recovered", attempt: null, maxAttempts: null },
    });
    expect(turn.entries.some((entry) => entry.kind === "message")).toBe(false);
    expect(turn.icon).toBe("done");
    expect(
      stopNoteText(
        {
          kind: "recovered",
          error: "other",
          provider: "karst",
          detail: null,
          attempt: null,
          maxAttempts: null,
        },
        "Karst",
      ).text,
    ).toBe("Karst returned an error. Retried with the next Karst key.");
    // While the re-run has not answered, the line says it retries.
    const running = only([user("go"), exhausted, retry], { running: true });
    expect(running.entries.find((entry) => entry.kind === "stop")).toMatchObject({
      note: { kind: "retrying", attempt: null },
    });
    // While the key switches, before the record lands, the exhausted reply already retries.
    const limited = {
      ...assistant(
        [],
        "error",
        '403: {"message":"Key limit exceeded","metadata":{"limit_source":"openrouter_key_limit"}}',
      ),
      provider: "karst",
    };
    expect(
      only([user("go"), limited], { running: true }).entries.find((entry) => entry.kind === "stop"),
    ).toMatchObject({ note: { kind: "retrying", attempt: null } });
    expect(only([user("go"), limited]).icon).toBe("warning");
    // A re-run that failed too ends the turn on its own line.
    const failed = only([user("go"), exhausted, retry, { ...exhausted, key: "again" }]);
    expect(failed.icon).toBe("warning");
    expect(failed.entries.filter((entry) => entry.kind === "stop")).toHaveLength(1);
  });

  test("a person's Retry re-runs a failed request in the same turn: the failed line reads Retried., the re-run counts afresh", () => {
    const failed = {
      ...assistant([read("src/app.tsx")], "error", "529 overloaded"),
      retry: { attempt: 3, maxAttempts: 3, delayMs: 2000 },
    };
    const exhausted = assistant([], "error", "529 overloaded");
    // The failed run's end record, then the person's Retry's record, after the turn settled.
    const ended = { ...customRecord({}, HELM_TURN_END_CUSTOM_TYPE), display: false };
    const retry = { ...customRecord({}, HELM_RETRY_CUSTOM_TYPE), display: false };
    const before = [user("go"), failed, exhausted, ended, retry];
    const lineOf = (turn: ReturnType<typeof only>, message: HelmMessage) =>
      turn.entries.find((entry) => entry.kind === "stop" && entry.message.key === message.key);

    const worked = only([...before, assistant([text("Done.")])]);
    const stop = lineOf(worked, exhausted);
    expect(stop).toMatchObject({ note: { kind: "recovered", person: true } });
    expect(stop?.kind === "stop" && stopNoteText(stop.note, "Anthropic").text).toBe(
      "Anthropic is overloaded. Retried.",
    );
    expect(worked.entries.some((entry) => entry.kind === "message")).toBe(false);
    expect(worked.icon).toBe("done");

    // Before the re-run answers, the failed line says it retries.
    expect(lineOf(only(before, { running: true }), exhausted)).toMatchObject({
      note: { kind: "retrying", attempt: null },
    });
    // A record with no re-run after it, the run over: the failure keeps its own line.
    expect(lineOf(only(before), exhausted)).toMatchObject({
      note: { kind: "failed", attempts: 2 },
    });

    // A re-run that failed too: the earlier failure reads Retried., the re-run's line ends the
    // turn, its attempts its own.
    const again = assistant([], "error", "529 overloaded");
    const failedAgain = only([...before, again]);
    expect(lineOf(failedAgain, exhausted)).toMatchObject({ note: { kind: "recovered" } });
    expect(lineOf(failedAgain, again)).toMatchObject({ note: { kind: "failed", attempts: 1 } });
    expect(failedAgain.icon).toBe("warning");
    expect(failedAgain.title).toMatch(/^Failed/);
    expect(failedAgain.title).not.toMatch(/Failed.*Failed/);
  });

  test("a person's Continue goes on from a Stop in the same turn: the stopped line reads Continued.", () => {
    const stopped = assistant([read("src/app.tsx"), text("Partial")], "aborted");
    const ended = { ...customRecord({}, HELM_TURN_END_CUSTOM_TYPE), display: false };
    const record = { ...customRecord({}, HELM_RETRY_CUSTOM_TYPE), display: false };
    const before = [user("go"), stopped, ended, record];
    const lineOf = (turn: ReturnType<typeof only>) =>
      turn.entries.find((entry) => entry.kind === "stop" && entry.message.key === stopped.key);
    const textOf = (turn: ReturnType<typeof only>) => {
      const stop = lineOf(turn);
      return stop?.kind === "stop" ? stopNoteText(stop.note, null).text : undefined;
    };

    // Stopped: the turn reads so until Continue.
    expect(only([user("go"), stopped, ended]).icon).toBe("stopped");
    expect(textOf(only(before, { running: true }))).toBe("Stopped. Continuing…");
    const went = only([...before, assistant([text("Done.")])]);
    expect(lineOf(went)).toMatchObject({ note: { kind: "continued", running: false } });
    expect(textOf(went)).toBe("Stopped. Continued.");
    // The re-run's outcome is the turn's: neither its icon nor its title says Stopped.
    expect(went.icon).toBe("done");
    expect(went.title).not.toMatch(/Stopped/);
    // A record with no re-run after it, the run over: the Stop keeps its own line.
    expect(lineOf(only(before))).toMatchObject({ note: { kind: "stopped" } });

    // A Stop during Pi's retry wait leaves a failed reply that reads Stopped: Continue's line too.
    const waited = {
      ...assistant([], "error", "529 overloaded"),
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, outcome: "cancelled" as const },
    };
    const continued = only([user("go"), waited, ended, record, assistant([text("Done.")])]);
    const line = continued.entries.find(
      (entry) => entry.kind === "stop" && entry.message.key === waited.key,
    );
    expect(line).toMatchObject({ note: { kind: "continued", running: false } });
  });

  test("a request re-run under a lower output cap says so, and retries before its record lands", () => {
    const unaffordable = {
      ...assistant(
        [],
        "error",
        `402: ${JSON.stringify({
          code: 402,
          message:
            "This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 9500.",
        })}`,
      ),
      provider: "karst",
    };
    const retry = { ...customRecord({}, HELM_KARST_RETRY_CUSTOM_TYPE), display: false };
    const turn = only([user("go"), unaffordable, retry, assistant([text("Done.")])]);
    const stop = turn.entries.find((entry) => entry.kind === "stop");
    expect(stop).toMatchObject({ note: { kind: "recovered", attempt: null } });
    expect(stop?.kind === "stop" && stopNoteText(stop.note, "Karst").text).toBe(
      "Karst returned an error. Retried with a lower output limit.",
    );
    expect(
      only([user("go"), unaffordable], { running: true }).entries.find(
        (entry) => entry.kind === "stop",
      ),
    ).toMatchObject({ note: { kind: "retrying", attempt: null } });
  });

  test("open rows stay outside the fold; folded rows do not", () => {
    const turn = only([
      user("go"),
      assistant([read("src/app.tsx"), edit("source_edit", "uncertain")]),
    ]);
    expect(turn.entries.filter((entry) => entry.kind === "row").map((entry) => entry.fold)).toEqual(
      [true, false],
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Resolved
// ---------------------------------------------------------------------------------------------

describe("resolved", () => {
  const refusedPatch = (paths: readonly string[]) =>
    edit("apply_patch", "refused", {
      diagnostics: [diagnostic("KST_TEST_A")],
      ...(paths.length === 0 ? {} : { paths }),
    });

  test("presents a drafted with diagnostics repaired by a later save as resolved", () => {
    const rows = rowsOf([
      edit("apply_patch", "drafted", {
        diagnostics: [diagnostic("KST_PARSE_ERROR")],
        paths: ["src/a.tsx"],
      }),
      edit("accept_draft", "saved"),
    ]);
    expect(rows[0]!.view).toMatchObject({ label: "Refused, later saved", state: "resolved" });
    expect(rows[0]!.open).toBe(false);
  });

  test("a refused accept_draft resolves on a later save on the same target", () => {
    const rows = rowsOf([edit("accept_draft", "refused"), edit("accept_draft", "saved")]);
    expect(rows[0]!.view.state).toBe("resolved");
  });

  test("a discard between, or a save on another target, does not resolve", () => {
    const drafted = edit("apply_patch", "drafted", {
      diagnostics: [diagnostic("KST_PARSE_ERROR")],
    });
    const discarded = rowsOf([
      drafted,
      edit("discard_draft", "discarded"),
      edit("accept_draft", "saved"),
    ]);
    expect(discarded[0]!.view.state).toBe("error");
    expect(discarded[0]!.open).toBe(true);
    const elsewhere = rowsOf([drafted, edit("accept_draft", "saved", {}, "prog")]);
    expect(elsewhere[0]!.view.state).toBe("error");
  });

  test("a drafted without diagnostics reads later saved after a save", () => {
    const rows = rowsOf([
      edit("apply_patch", "drafted", { paths: ["src/a.tsx"] }),
      edit("accept_draft", "saved"),
    ]);
    expect(rows[0]!.view).toMatchObject({
      label: "Drafted 1 file, later saved",
      state: "complete",
    });
  });

  test("a refused edit resolves when every one of its paths is saved later", () => {
    const rows = rowsOf([
      refusedPatch(["src/a.tsx", "src/b.tsx"]),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
      bash({ edit: targetResult("saved", { paths: ["src/b.tsx"] }) }),
    ]);
    expect(rows[0]!.view).toMatchObject({ label: "Refused, later saved", state: "resolved" });
  });

  test("a refused edit with a path not saved later, or with no paths, does not resolve", () => {
    const partial = rowsOf([
      refusedPatch(["src/a.tsx", "src/b.tsx"]),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ]);
    expect(partial[0]!.view.state).toBe("error");
    // An unparseable patch has no paths, and a save of the whole draft proves no path.
    const unparsed = rowsOf([
      refusedPatch([]),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ]);
    expect(unparsed[0]!.view.state).toBe("error");
    const whole = rowsOf([refusedPatch(["src/a.tsx"]), edit("accept_draft", "saved")]);
    expect(whole[0]!.view.state).toBe("error");
  });

  test("a refused bash edit resolves by its paths", () => {
    const rows = rowsOf([
      bash({
        edit: targetResult("refused", {
          paths: ["src/a.tsx"],
          diagnostics: [diagnostic("KST_TEST_A")],
        }),
        discardedPaths: ["src/a.tsx"],
      }),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ]);
    expect(rows[0]!.view).toMatchObject({
      label: "Ran a script, refused, later saved",
      state: "resolved",
    });
  });

  test("keeps ambiguous results terminal: uncertain and confirmation-required never resolve", () => {
    const rows = rowsOf([
      edit("source_edit", "uncertain", { paths: ["src/a.tsx"] }),
      edit("accept_draft", "confirmation-required"),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ]);
    expect(rows.slice(0, 2).map((entry) => entry.open)).toEqual([true, true]);
  });

  test("uses neutral copy while a correctable failure is still being repaired", () => {
    const live = only([user("go"), assistant([refusedPatch(["src/a.tsx"])], "toolUse")], {
      running: true,
    });
    expect(live.rows[0]!.view).toMatchObject({
      label: "Refused, still working",
      state: "recovering",
    });
    expect(live.rows[0]!.open).toBe(false);
    // A refusal that could not resolve keeps its sentence while the turn runs.
    const stuck = only([user("go"), assistant([refusedPatch([])], "toolUse")], { running: true });
    expect(stuck.rows[0]!.view.state).toBe("error");
  });

  test("keeps an unresolved failure terminal once the turn ends", () => {
    const ended = only([user("go"), assistant([refusedPatch(["src/a.tsx"])])]);
    expect(ended.rows[0]!.view).toMatchObject({ label: "Refused: KST_TEST_A", state: "error" });
    expect(ended.rows[0]!.open).toBe(true);
  });

  test("resolves only within one turn", () => {
    const [first] = turns([
      user("one"),
      assistant([refusedPatch(["src/a.tsx"])]),
      user("two"),
      assistant([edit("source_edit", "saved", { paths: ["src/a.tsx"] })]),
    ]);
    expect(first!.rows[0]!.view.state).toBe("error");
  });

  test("does not relabel a stopped attempt's failure as recovering", () => {
    const [stopped, next] = turns(
      [
        user("one"),
        assistant(
          [
            refusedPatch(["src/a.tsx"]),
            tool("bash", { status: "error", interruption: "message-aborted" }),
          ],
          "aborted",
        ),
        user("two"),
        assistant([], "pending"),
      ],
      { running: true },
    );
    expect(stopped!.live).toBe(false);
    expect(stopped!.rows[0]!.view.state).toBe("error");
    expect(stopped!.icon).toBe("stopped");
    expect(next!.live).toBe(true);
  });

  const writers = ["application_write", "apply_patch", "source_edit", "accept_draft"] as const;
  const KST_SOURCE_REQUEST_INVALID = {
    revision: 1,
    outcome: "refused",
    diagnostics: [diagnostic("KST_SOURCE_REQUEST_INVALID")],
  };
  /**
   * A writer's request refused before it reached a target: Pi's argument check (a tool error, the
   * body as text, empty `details`) or the tool's own refusal (the body in `details.result`).
   */
  const refusedRequest = (
    toolName: string,
    form: "argument-check" | "tool" = "argument-check",
    args: ToolFields["args"] = {},
  ) =>
    tool(
      toolName,
      form === "argument-check"
        ? {
            args,
            status: "error",
            result: {
              content: [{ type: "text", text: JSON.stringify(KST_SOURCE_REQUEST_INVALID) }],
              details: {},
            } as never,
          }
        : // The tool's own refusal is an ordinary result, not a tool error.
          { args, result: mcp(toolName, KST_SOURCE_REQUEST_INVALID) },
    );
  /** A row of `toolName` with `status` on the result's target, whose call has `args`. */
  const withArgs = (
    toolName: string,
    status: string,
    args: ToolFields["args"],
    programId?: string,
  ) => tool(toolName, { args, result: mcp(toolName, targetResult(status, {}, programId)) });
  const program = { target: { kind: "program", programId: "prog" } };

  test("a writer's refused request reads refused and holds until a save resolves it", () => {
    const [refused] = rowsOf([refusedRequest("application_write")]);
    expect(refused!.view).toMatchObject({
      label: "Refused: KST_SOURCE_REQUEST_INVALID",
      state: "error",
      decoded: true,
    });
    expect(refused!.open).toBe(true);
  });

  test.each(
    writers.flatMap((toolName) =>
      (["argument-check", "tool"] as const).map((form) => [toolName, form] as const),
    ),
  )(
    "a refused %s request (%s) resolves on a later save with an equal target argument",
    (toolName, form) => {
      const rows = rowsOf([
        refusedRequest(toolName, form),
        // Whatever tool saved: an absent `target` argument equals an absent one.
        withArgs("application_write", "saved", { operations: [] }),
      ]);
      expect(rows[0]!.view).toMatchObject({ label: "Refused, later saved", state: "resolved" });
      expect(rows[0]!.open).toBe(false);
      const onProgram = rowsOf([
        refusedRequest(toolName, form, program),
        withArgs("source_edit", "saved", program, "prog"),
      ]);
      expect(onProgram[0]!.view.state).toBe("resolved");
    },
  );

  test("a save with another target argument does not resolve a refused request", () => {
    const elsewhere = rowsOf([
      refusedRequest("application_write", "argument-check", program),
      withArgs("application_write", "saved", {}),
    ]);
    expect(elsewhere[0]!.view).toMatchObject({
      label: "Refused: KST_SOURCE_REQUEST_INVALID",
      state: "error",
    });
    expect(elsewhere[0]!.open).toBe(true);
    // As written: an explicit project target is not the absent one, whatever it defaults to.
    const explicit = rowsOf([
      refusedRequest("apply_patch"),
      withArgs("accept_draft", "saved", { target: { kind: "project" } }),
    ]);
    expect(explicit[0]!.view).toMatchObject({
      label: "Refused: KST_SOURCE_REQUEST_INVALID",
      state: "error",
    });
    expect(explicit[0]!.open).toBe(true);
  });

  test("a discard with the same target argument between leaves a refused request open", () => {
    const rows = rowsOf([
      refusedRequest("source_edit"),
      withArgs("discard_draft", "discarded", {}),
      withArgs("accept_draft", "saved", {}),
    ]);
    expect(rows[0]!.view).toMatchObject({
      label: "Refused: KST_SOURCE_REQUEST_INVALID",
      state: "error",
    });
    expect(rows[0]!.open).toBe(true);
    // A discard under another argument does not stand between.
    const other = rowsOf([
      refusedRequest("source_edit"),
      withArgs("discard_draft", "discarded", program, "prog"),
      withArgs("accept_draft", "saved", {}),
    ]);
    expect(other[0]!.view.state).toBe("resolved");
  });

  test("a refused request reads still working while the turn runs", () => {
    const live = only([user("go"), assistant([refusedRequest("accept_draft")], "toolUse")], {
      running: true,
    });
    expect(live.rows[0]!.view).toMatchObject({
      label: "Refused, still working",
      state: "recovering",
    });
    expect(live.rows[0]!.open).toBe(false);
  });

  test("a gate refusal of application_write resolves by its result's target", () => {
    const refused = edit("application_write", "refused", {
      diagnostics: [diagnostic("KST_TEST_A")],
    });
    const rows = rowsOf([refused, edit("accept_draft", "saved")]);
    expect(rows[0]!.view).toMatchObject({ label: "Refused, later saved", state: "resolved" });
    const elsewhere = rowsOf([refused, edit("accept_draft", "saved", {}, "prog")]);
    expect(elsewhere[0]!.view.state).toBe("error");
    expect(elsewhere[0]!.open).toBe(true);
  });

  const notServed = edit("source_edit", "saved", {
    paths: ["src/app.tsx"],
    rendered: {
      outcome: "not-observed",
      reason: "not-served",
      held: { code: "KST_AUTHORING_STOPPED", message: "Delivery held." },
    },
  });
  const servedSave = (outcome: string, path = "src/app.tsx") =>
    edit("source_edit", "saved", {
      paths: [path],
      rendered: {
        outcome,
        pages: [
          {
            route: "/",
            update: "in-place",
            shows: outcome === "failed" ? [] : [path],
            failures:
              outcome === "failed" ? [{ component: `${path}#Board`, code: "KST_TEST_C" }] : [],
          },
        ],
      },
    });

  test("a not-served save is open with the hold's code, and the settled turn warns", () => {
    const turn = only([user("go"), assistant([notServed])]);
    expect(turn.rows[0]!.view).toMatchObject({
      label: "Saved 1 file, not served: KST_AUTHORING_STOPPED",
      state: "error",
    });
    expect(turn.rows[0]!.open).toBe(true);
    expect(turn.icon).toBe("warning");
    expect(turn.saved).toBe(true);
  });

  test("a later served save of the project resolves a not-served save, of any paths", () => {
    const turn = only([user("go"), assistant([notServed, servedSave("shown", "src/b.tsx")])]);
    // Resolved, the row's detail is the paths its save wrote, not the hold's message.
    expect(turn.rows[0]!.view).toMatchObject({
      label: "Not served, later served",
      detail: "src/app.tsx",
      named: false,
      state: "resolved",
    });
    expect(turn.rows.map((entry) => entry.open)).toEqual([false, false]);
    expect(turn.icon).toBe("done");
    // The resolved save still counts as saved in the title.
    expect(turn.title).toBe("Saved 2 files");
    // Not the nearest only, and a save the page failed on was served too.
    const failed = rowsOf([notServed, edit("discard_draft", "discarded"), servedSave("failed")]);
    expect(failed[0]!.view.state).toBe("resolved");
    expect(failed[2]!.open).toBe(true);
  });

  test("a not-served save followed by another not-served save: both are open", () => {
    const rows = rowsOf([notServed, notServed]);
    expect(rows.map((entry) => [entry.view.state, entry.open])).toEqual([
      ["error", true],
      ["error", true],
    ]);
  });

  test("a not-served save followed only by a discard, or a save of a program, stays open", () => {
    expect(rowsOf([notServed, edit("discard_draft", "discarded")])[0]!.open).toBe(true);
    expect(rowsOf([notServed, edit("accept_draft", "saved", {}, "prog")])[0]!.open).toBe(true);
    // A save without the field proves nothing was served.
    expect(rowsOf([notServed, edit("accept_draft", "saved")])[0]!.open).toBe(true);
  });

  test("a not-served save alone reads still working while the turn runs", () => {
    const live = only([user("go"), assistant([notServed], "toolUse")], { running: true });
    expect(live.rows[0]!.view).toMatchObject({
      label: "Not served, still working",
      state: "recovering",
    });
    expect(live.rows[0]!.open).toBe(false);
  });

  test("a not-served or failed save is recovering while the turn runs", () => {
    const live = only([user("go"), assistant([notServed, servedSave("failed")], "toolUse")], {
      running: true,
    });
    expect(live.rows.map((entry) => entry.view.label)).toEqual([
      "Not served, later served",
      "Failed on the page, still working",
    ]);
    expect(live.rows.map((entry) => [entry.view.state, entry.open])).toEqual([
      ["resolved", false],
      ["recovering", false],
    ]);
  });

  test("a failed save resolves on a later served save without a failure", () => {
    const repaired = rowsOf([servedSave("failed"), servedSave("partly-shown", "src/b.tsx")]);
    expect(repaired[0]!.view).toMatchObject({
      label: "Failed on the page, later repaired",
      detail: "src/app.tsx",
      named: false,
      state: "resolved",
    });
    expect(repaired[0]!.open).toBe(false);
    // Not by another failure, nor by a save that was not served.
    for (const later of [servedSave("failed"), notServed]) {
      const rows = rowsOf([servedSave("failed"), later]);
      expect(rows[0]!.view.state).toBe("error");
      expect(rows[0]!.open).toBe(true);
    }
  });

  test("a save that failed on the server resolves as repaired on the server", () => {
    const server = edit("source_edit", "saved", {
      paths: ["src/app.tsx"],
      rendered: {
        outcome: "failed",
        serverFailures: [{ entry: "src/server/tasks.ts", text: "x" }],
      },
    });
    expect(rowsOf([server, servedSave("shown")])[0]!.view).toMatchObject({
      label: "Failed on the server, later repaired",
      state: "resolved",
    });
    const live = only([user("go"), assistant([server], "toolUse")], { running: true });
    expect(live.rows[0]!.view.label).toBe("Failed on the server, still working");
  });

  const unseen = (reason: string) =>
    edit("source_edit", "saved", {
      paths: ["src/app.tsx"],
      rendered: { outcome: "not-observed", reason },
    });

  test.each(["timeout", "no-page"])(
    "a failed save followed only by a %s save stays open: no page reported a repair",
    (reason) => {
      const settled = only([user("go"), assistant([servedSave("failed"), unseen(reason)])]);
      expect(settled.rows[0]!.view).toMatchObject({
        label: "Saved 1 file, the page failed: src/app.tsx#Board",
        state: "error",
      });
      expect(settled.rows[0]!.open).toBe(true);
      expect(settled.icon).toBe("warning");
      const live = only(
        [user("go"), assistant([servedSave("failed"), unseen(reason)], "toolUse")],
        { running: true },
      );
      expect(live.rows[0]!.view).toMatchObject({
        label: "Failed on the page, still working",
        state: "recovering",
      });
    },
  );

  test("a failed save resolves on a later not-shown save, or a timeout save then a shown one", () => {
    for (const later of [[unseen("not-shown")], [unseen("timeout"), servedSave("shown")]]) {
      const rows = rowsOf([servedSave("failed"), ...later]);
      expect(rows[0]!.view).toMatchObject({
        label: "Failed on the page, later repaired",
        state: "resolved",
      });
      expect(rows[0]!.open).toBe(false);
    }
  });

  test.each(["still-loading", "tracking-off", "no-component"])(
    "a failed save resolves on a later %s save",
    (reason) => {
      expect(rowsOf([servedSave("failed"), unseen(reason)])[0]!.view.state).toBe("resolved");
    },
  );

  test("a failed save stays open after a superseded save or a save without the field", () => {
    for (const later of [
      unseen("superseded"),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ])
      expect(rowsOf([servedSave("failed"), later])[0]!.open).toBe(true);
  });

  test("a superseded save does not resolve a not-served save: it was not served", () => {
    const rows = rowsOf([notServed, unseen("superseded")]);
    expect(rows[0]!.view.state).toBe("error");
    expect(rows[0]!.open).toBe(true);
  });

  const recovered = (rendered: Record<string, unknown>) =>
    tool("recover_write", {
      result: mcp("recover_write", {
        revision: 1,
        target: { kind: "project" },
        outcome: "recovered",
        result: targetResult("saved", { paths: ["src/app.tsx"], rendered }),
      }),
    });

  test("a recover_write reads as its recovered save: open when it failed, resolving when shown", () => {
    const failure = { component: "src/app.tsx#Board", code: "KST_TEST_C" };
    const failed = recovered({
      outcome: "failed",
      pages: [{ route: "/", update: "in-place", shows: [], failures: [failure] }],
    });
    const turn = only([user("go"), assistant([failed])]);
    expect(turn.rows[0]!.view).toMatchObject({
      label: "Saved 1 file, the page failed: src/app.tsx#Board",
      state: "error",
    });
    expect(turn.rows[0]!.open).toBe(true);
    expect(turn.icon).toBe("warning");
    const rows = rowsOf([servedSave("failed"), recovered({ outcome: "shown" })]);
    expect(rows[0]!.view).toMatchObject({
      label: "Failed on the page, later repaired",
      state: "resolved",
    });
  });

  test("a bash row's edit carries rendered: open, prefixed, and resolved by a later save", () => {
    const held = bash({
      edit: targetResult("saved", {
        paths: ["src/app.tsx"],
        rendered: {
          outcome: "not-observed",
          reason: "not-served",
          held: { code: "KST_AUTHORING_STOPPED", message: "Delivery held." },
        },
      }),
    });
    const alone = rowsOf([held]);
    expect(alone[0]!.view).toMatchObject({
      label: "Ran a script, saved 1 file, not served: KST_AUTHORING_STOPPED",
      detail: "Delivery held.",
      state: "error",
    });
    expect(alone[0]!.open).toBe(true);
    const later = rowsOf([held, servedSave("shown")]);
    expect(later[0]!.view).toMatchObject({
      label: "Ran a script, not served, later served",
      detail: "src/app.tsx",
      state: "resolved",
    });
    expect(later[0]!.open).toBe(false);
  });

  test("a refusal followed by a not-served save is resolved, and the save's own row is open", () => {
    const rows = rowsOf([refusedPatch(["src/app.tsx"]), notServed]);
    expect(rows[0]!.view).toMatchObject({ label: "Refused, later saved", state: "resolved" });
    expect(rows[1]!.view.state).toBe("error");
    expect(rows[1]!.open).toBe(true);
  });

  test("a not-served save is not resolved by a served save of a later turn", () => {
    const [first, second] = turns([
      user("one"),
      assistant([notServed]),
      user("two"),
      assistant([servedSave("shown")]),
    ]);
    expect(first!.rows[0]!.open).toBe(true);
    expect(first!.icon).toBe("warning");
    expect(second!.icon).toBe("done");
  });

  test("a resolved row still carries its diagnostics' result", () => {
    const rows = rowsOf([
      refusedPatch(["src/a.tsx"]),
      edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
    ]);
    expect(rows[0]!.view.state).toBe("resolved");
    expect(rows[0]!.part.result).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------------------------

describe("saved", () => {
  const dryRunPatch = () =>
    tool("apply_patch", {
      args: { patch: "", dryRun: true },
      result: mcp("apply_patch", { outcome: "previewed", changed: { updated: ["src/app.tsx"] } }),
    });

  test("a turn saved when any row, a nested or bash one included, saved", () => {
    expect(only([user("go"), assistant([edit("apply_patch", "saved")])]).saved).toBe(true);
    expect(
      only([
        user("go"),
        assistant([
          edit("apply_patch", "refused", { diagnostics: [diagnostic("KST_TEST_A")] }),
          bash({ edit: targetResult("saved", { paths: ["src/a.tsx"] }) }),
        ]),
      ]).saved,
    ).toBe(true);
    const child: HelmNestedToolCall = {
      ...callOf("apply_patch", {
        args: { patch: "*** Begin Patch" },
        result: mcp("apply_patch", targetResult("saved")),
      }),
      parentToolCallId: "parent",
    };
    expect(
      only([
        user("go"),
        assistant([tool("codemode", { toolCallId: "parent", nestedCalls: [child] })]),
      ]).saved,
    ).toBe(true);
  });

  test("a turn that only read, previewed, refused or drafted did not save", () => {
    expect(only([user("go"), assistant([read("src/app.tsx"), dryRunPatch()])]).saved).toBe(false);
    expect(
      only([
        user("go"),
        assistant([
          edit("apply_patch", "refused", { diagnostics: [diagnostic("KST_TEST_A")] }),
          edit("apply_patch", "drafted", { paths: ["src/a.tsx"] }),
        ]),
      ]).saved,
    ).toBe(false);
  });

  test("savedRevision is the last saved project write's revision, nested or bash rows included", () => {
    const basis = (digit: string) => ({
      ...projectBasis,
      snapshot: {
        ...projectBasis.snapshot,
        accepted: {
          acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
        },
      },
    });
    const child: HelmNestedToolCall = {
      ...callOf("apply_patch", {
        args: { patch: "*** Begin Patch" },
        result: mcp("apply_patch", targetResult("saved", { savedBasis: basis("2") })),
      }),
      parentToolCallId: "parent",
    };
    const turn = only([
      user("go"),
      assistant([
        edit("apply_patch", "saved", { savedBasis: basis("1") }),
        tool("codemode", { toolCallId: "parent", nestedCalls: [child] }),
        bash({ edit: targetResult("saved", { paths: ["src/a.tsx"], savedBasis: basis("3") }) }),
        // Neither a program's save nor a later refusal moves it.
        edit("apply_patch", "saved", {}, "notes"),
        edit("apply_patch", "refused", { diagnostics: [diagnostic("KST_TEST_A")] }),
      ]),
    ]);
    expect(turn.savedRevision).toBe(`apr2_b3:${"3".repeat(32)}`);
    expect(
      only([user("go"), assistant([edit("apply_patch", "saved", { savedBasis: basis("2") })])])
        .savedRevision,
    ).toBe(`apr2_b3:${"2".repeat(32)}`);
    expect(
      only([user("go"), assistant([edit("apply_patch", "saved", {}, "notes")])]).savedRevision,
    ).toBe(null);
    expect(only([user("go"), assistant([read("src/app.tsx")])]).savedRevision).toBe(null);
  });
});

describe("turns", () => {
  test("a steer across a repair continues the turn and the save resolves the refusal", () => {
    const steer = user("use the other file");
    const result = turns([
      user("add a due date"),
      assistant(
        [
          read("src/app.tsx"),
          edit("apply_patch", "refused", {
            paths: ["src/app.tsx"],
            diagnostics: [diagnostic("KST_TEST_A")],
          }),
        ],
        "toolUse",
      ),
      steer,
      assistant([edit("apply_patch", "saved", { paths: ["src/app.tsx"] }), text("Done.")]),
    ]);
    expect(result).toHaveLength(1);
    const turn = result[0]!;
    expect(labels(turn)).toEqual(["Read 1 file", "Refused, later saved", "Saved 1 file"]);
    expect(turn.entries.find((entry) => entry.kind === "bubble")).toMatchObject({
      fold: false,
      message: steer,
    });
    expect(turn.finalAnswer?.part.text).toBe("Done.");
  });

  test("a user message before any answer continues the turn", () => {
    const result = turns([user("one"), user("and also")]);
    expect(result).toHaveLength(1);
    expect(result[0]!.entries[0]!.kind).toBe("bubble");
  });

  test("a new prompt after Stop starts a new turn", () => {
    const result = turns([
      user("one"),
      assistant(
        [tool("bash", { status: "error", interruption: "message-aborted", args: {} })],
        "aborted",
      ),
      user("two"),
    ]);
    expect(result).toHaveLength(2);
    expect(result[1]!.firstBubble?.parts[0]).toMatchObject({ text: "two" });
  });

  test("a user message after a finished answer starts a new turn", () => {
    expect(turns([user("one"), assistant([text("hi")]), user("two")])).toHaveLength(2);
  });

  test("a running classifier turn after a turn with a refusal never marks that turn running", () => {
    const result = turns(
      [
        user("one"),
        assistant([
          edit("apply_patch", "refused", {
            paths: ["src/a.tsx"],
            diagnostics: [diagnostic("KST_TEST_A")],
          }),
        ]),
      ],
      {
        running: true,
        classifierTurn: { turnId: "ct1", mode: "chat", stage: "running" },
      },
    );
    expect(result).toHaveLength(2);
    expect(result[0]!).toMatchObject({ live: false, icon: "warning" });
    expect(result[0]!.rows[0]!.view.state).toBe("error");
    expect(result[1]!).toMatchObject({
      key: "classifier:ct1",
      live: true,
      startedAt: null,
      title: null,
      liveStep: "Thinking…",
      icon: "live",
      firstBubble: null,
      entries: [],
    });
  });

  test("a classifier record with no user message is its own turn and ends it", () => {
    const record = classifierMessage("ct1");
    const result = turns([
      user("one"),
      assistant([text("hi")]),
      record,
      assistant([text("later")]),
    ]);
    expect(result).toHaveLength(3);
    const turn = result[1]!;
    expect(turn).toMatchObject({
      key: "classifier:ct1",
      firstBubble: null,
      startedAt: record.timestamp - 400,
      endedAt: record.timestamp,
    });
    expect(turn.entries).toEqual([
      expect.objectContaining({ kind: "classifier", fold: false, open: false }),
    ]);
    // A finished classifier turn has no rows and no text: no card.
    expect(turn.title).toBeNull();
    // What follows a record starts a turn with no user message.
    expect(result[2]!.firstBubble).toBeNull();
  });

  test("a classifier turn's live step while it runs and once its record lands", () => {
    const record = classifierMessage("ct1");
    const running = turns([record], {
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "recording" },
    });
    expect(running).toHaveLength(1);
    // The key it had before the record landed (`t/bd:1732`).
    expect(running[0]!).toMatchObject({
      key: "classifier:ct1",
      live: true,
      // A record is not a step: no card, the live line says it.
      title: null,
      liveStep: "Thinking…",
      // The record's start, not its landing.
      startedAt: record.timestamp - 400,
      endedAt: null,
    });
  });

  test("a turn id seen in two records keys the second by its message, so keys stay unique", () => {
    const first = classifierMessage("ct1");
    const second = classifierMessage("ct1");
    expect(turns([first, second]).map((turn) => turn.key)).toEqual(["classifier:ct1", second.key]);
  });

  test("an open classifier form stays outside the fold and asks", () => {
    const record = classifierMessage("ct1", {
      outcome: { next: "pending", summary: "Which status?" },
      pending: {
        question: "Which status?",
        form: {
          kind: "pick",
          options: [
            { key: "archived", label: "Archived" },
            { key: "active", label: "Active" },
          ],
        },
        state: null,
      },
    });
    const turn = only([record]);
    expect(turn.entries).toEqual([
      expect.objectContaining({ kind: "classifier", fold: false, open: true }),
    ]);
    expect(turn.icon).toBe("question");
    // A later record closes the question.
    const later = turns([record, classifierMessage("ct2")]);
    expect(later[0]!.entries[0]).toMatchObject({ kind: "classifier", open: false });
    expect(later[0]!.icon).toBe("done");
  });

  test("a turn with no user message: a session head after a compaction", () => {
    const key = nextKey();
    const result = turns([
      { role: "summary", key, timestamp: 5, source: "compaction", summary: "Earlier work" },
      assistant([read("src/app.tsx"), text("Continuing.")]),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!).toMatchObject({
      key,
      firstBubble: null,
      startedAt: 5,
      title: "Read 1 file",
    });
    expect(result[0]!.entries[0]).toMatchObject({ kind: "message", fold: false });
  });

  test("shows every completed action separately across stream boundaries", () => {
    const turn = only([
      user("go"),
      assistant([read("src/a.tsx")], "toolUse"),
      assistant([read("src/b.tsx")], "toolUse"),
      assistant([text("Done.")]),
    ]);
    expect(labels(turn)).toEqual(["Read 1 file", "Read 1 file"]);
    expect(turn.finalAnswer?.part.text).toBe("Done.");
  });

  test("the final answer is the text after the last tool call; text before the first step stays above the card, thinking before it opens the card's steps", () => {
    const turn = only([
      user("go"),
      assistant([thinking("plan"), text("Reading first."), read("src/a.tsx")], "toolUse"),
      assistant([thinking("done"), text("Here it is.")]),
    ]);
    expect(turn.entries.map((entry) => [entry.kind, entry.fold])).toEqual([
      ["text", false],
      ["thinking", true],
      ["row", true],
      ["thinking", true],
    ]);
    expect(turn.cardIndex).toBe(1);
    // A thought and then a step, no text: nothing stays above the card.
    const thought = only([
      user("go"),
      assistant([thinking("**Checking existing source**"), read("src/a.tsx")], "toolUse"),
      assistant([text("Done.")]),
    ]);
    expect(thought.cardIndex).toBe(0);
    expect(thought.entries.map((entry) => [entry.kind, entry.fold])).toEqual([
      ["thinking", true],
      ["row", true],
    ]);
    // While live and before a step there is no card: the thought shows where it streams.
    const streaming = only([user("go"), assistant([thinking("plan")])], { running: true });
    expect(streaming.entries.map((entry) => [entry.kind, entry.fold])).toEqual([
      ["thinking", false],
    ]);
    expect(turn.finalAnswer).toMatchObject({ part: { text: "Here it is." } });
    // Text before the last call is not a final answer.
    const midway = only([user("go"), assistant([text("Let me look."), read("src/a.tsx")])]);
    expect(midway.finalAnswer).toBeNull();
  });

  test("the items outside the fold stay visible, in order", () => {
    const summaryKey = nextKey();
    const customKey = nextKey();
    const otherKey = nextKey();
    const resultKey = nextKey();
    const steer = user("steer");
    const turn = only([
      user("go"),
      assistant([read("src/a.tsx"), unknownPart("future_block")], "toolUse"),
      { role: "summary", key: summaryKey, timestamp: 1, source: "compaction", summary: "s" },
      {
        role: "custom",
        key: customKey,
        timestamp: 2,
        parts: [],
        customType: "note",
        display: true,
      },
      { role: "other", key: otherKey, rawRole: "mystery" },
      {
        role: "toolResult",
        key: resultKey,
        timestamp: 3,
        parts: [],
        toolCallId: "nowhere",
        toolName: "bash",
        isError: false,
      },
      steer,
      assistant([text("ok")]),
    ]);
    expect(turn.entries.filter((entry) => !entry.fold).map((entry) => entry.kind)).toEqual([
      "unknown",
      "message",
      "message",
      "message",
      "message",
      "bubble",
    ]);
  });

  test("the Steps panel's entries hold the final answer at its place, keyed as its text entry", () => {
    const turn = only([
      user("go"),
      assistant([read("src/a.tsx"), text("Partial answer")], "aborted"),
    ]);
    expect(panelEntries(turn).map((entry) => entry.kind)).toEqual(["row", "text", "stop"]);
    expect(panelEntries(turn)[1]).toMatchObject({
      key: turn.finalAnswer!.key,
      fold: false,
      part: { text: "Partial answer" },
    });
    // Once a tool call follows it, its text entry has the same key: the panel keeps the step.
    expect(turn.finalAnswer!.key).toBe(`part:${turn.finalAnswer!.part.key}`);
    const later = only([
      user("go"),
      assistant([read("src/a.tsx"), text("Partial answer"), read("src/b.tsx")]),
    ]);
    const said = later.entries.find((entry) => entry.kind === "text");
    expect(said?.key).toBe(`part:${said?.kind === "text" ? said.part.key : ""}`);
    const unanswered = only([user("go"), assistant([read("src/a.tsx")])]);
    expect(panelEntries(unanswered)).toBe(unanswered.entries);
  });

  test("entries after the final answer render below it", () => {
    const turn = only([
      user("go"),
      assistant([read("src/a.tsx"), text("Partial answer")], "aborted"),
    ]);
    expect(turn.finalAnswer?.part.text).toBe("Partial answer");
    expect(turn.entries.map((entry) => entry.kind)).toEqual(["row", "stop"]);
    expect(turn.answerIndex).toBe(1);
    const unanswered = only([user("go"), assistant([text("Let me look."), read("src/a.tsx")])]);
    expect(unanswered.answerIndex).toBe(unanswered.entries.length);
  });

  test("while Pi runs, the last turn is live only until it ended", () => {
    const live = (messages: readonly HelmMessage[]) =>
      turns(messages, { running: true }).map((turn) => turn.live);
    // Between agent_start and the new prompt's user message, the finished turn is still last.
    expect(live([user("one"), assistant([text("Done.")])])).toEqual([false]);
    expect(live([user("one"), assistant([text("part")], "aborted")])).toEqual([false]);
    expect(live([user("one"), assistant([text("part")], "length")])).toEqual([false]);
    // Pi retries after a provider error within the same run.
    expect(live([user("one"), assistant([], "error", "overloaded")])).toEqual([true]);
    expect(live([user("one"), assistant([read("a.tsx")], "toolUse")])).toEqual([true]);
    expect(live([user("one"), assistant([text("Wor")], "pending")])).toEqual([true]);
    expect(live([user("one")])).toEqual([true]);
    // A turn with no user message of its own and no answer is not the run's.
    expect(live([{ role: "other", key: nextKey(), rawRole: "system" }])).toEqual([false]);
  });

  test("the session head's system turn is never live in a recorded run", () => {
    const states = recordedStates("steer");
    for (const state of states) {
      const head = activityOf(state)[0];
      if (head !== undefined) expect(head).toMatchObject({ live: false, title: null });
    }
    expect(states.some((state) => activityOf(state)[1]?.live === true)).toBe(true);
  });

  test("a classifier handing off marks the Pi turn it handed to live", () => {
    const messages = [user("one"), assistant([text("hi")]), user("make it red")];
    const handed = turns(messages, {
      running: true,
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "handing-off" },
    });
    expect(handed.map((turn) => [turn.key.startsWith("classifier:"), turn.live])).toEqual([
      [false, false],
      [false, true],
      [true, true],
    ]);
    const selecting = turns(messages, {
      running: true,
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "running" },
    });
    expect(selecting.map((turn) => turn.live)).toEqual([false, false, true]);
  });

  test("does not let an empty reply hide the next turn's live step", () => {
    const result = turns([user("one"), assistant([text("")]), user("two")], { running: true });
    expect(result).toHaveLength(2);
    expect(result[0]!).toMatchObject({ live: false, title: null, finalAnswer: null });
    expect(result[1]!).toMatchObject({
      live: true,
      title: null,
      liveStep: "Starting…",
      icon: "live",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Summary and icon
// ---------------------------------------------------------------------------------------------

describe("summary", () => {
  test("section 1's trace: reads and saves counted, the refusal resolved", () => {
    const turn = only([
      user("add a due date"),
      assistant(
        [
          read("src/app.tsx"),
          read("src/routes.tsx"),
          read("src/tasks.tsx"),
          edit("apply_patch", "drafted", {
            paths: ["src/app.tsx"],
            diagnostics: [diagnostic("KST_PARSE_ERROR")],
          }),
          edit("apply_patch", "saved", { paths: ["src/app.tsx"] }),
        ],
        "toolUse",
      ),
      assistant([text("The Tasks page now has a due date.")]),
    ]);
    expect(labels(turn)).toEqual([
      "Read 1 file",
      "Read 1 file",
      "Read 1 file",
      "Refused, later saved",
      "Saved 1 file",
    ]);
    expect(turn.title).toBe("Saved 1 file, read 3 files");
    expect(turn.icon).toBe("done");
  });

  test("an open failure comes first with its paths", () => {
    const turn = only([
      user("go"),
      assistant([
        edit("source_edit", "saved", { paths: ["src/a.tsx"] }),
        edit("source_edit", "uncertain", { paths: ["src/b.tsx"] }),
      ]),
    ]);
    expect(turn.title).toBe("Outcome unknown when the call ended (b.tsx), saved 1 file");
    expect(turn.icon).toBe("warning");
  });

  test("a refusal names at most two paths; saves are counted", () => {
    const capped = only([
      user("go"),
      assistant([
        edit("apply_patch", "refused", {
          paths: ["src/a.tsx", "src/b.tsx", "src/c.tsx"],
          diagnostics: [diagnostic("KST_TEST_A")],
        }),
        edit("source_edit", "saved", { paths: ["src/d.tsx", "src/e.tsx"] }),
      ]),
    ]);
    expect(capped.title).toBe("Refused: KST_TEST_A (a.tsx, b.tsx and 1 more), saved 2 files");
    const saved = only([
      user("go"),
      assistant([edit("apply_patch", "saved", { paths: ["a.ts", "b.ts", "c.ts", "d.ts"] })]),
    ]);
    expect(saved.title).toBe("Saved 4 files");
  });

  test("resolved and recovering rows are not counted", () => {
    const recovering = only(
      [
        user("go"),
        assistant(
          [
            read("src/a.tsx"),
            edit("apply_patch", "refused", {
              paths: ["src/a.tsx"],
              diagnostics: [diagnostic("KST_TEST_A")],
            }),
          ],
          "toolUse",
        ),
      ],
      { running: true },
    );
    expect(recovering.rows[1]!.view.state).toBe("recovering");
    expect(recovering.title).toBe("Read 1 file");
    const drafted = only([
      user("go"),
      assistant([
        edit("apply_patch", "drafted", { paths: ["src/a.tsx"] }),
        edit("accept_draft", "saved"),
      ]),
    ]);
    expect(drafted.title).toBe("Saved source");
  });

  test("a saved with no paths reads saved source", () => {
    expect(only([user("go"), assistant([edit("accept_draft", "saved")])]).title).toBe(
      "Saved source",
    );
  });

  test("an attachment_save names the file it saved, running, saved and in the title", () => {
    const args = { attachment: "a1", path: "public/logo.png" };
    expect(toolRowView(callOf("attachment_save", { status: "running", args })).label).toBe(
      "Saving logo.png…",
    );
    const saved = tool("attachment_save", {
      args,
      result: mcp("attachment_save", { ...targetResult("saved"), path: "public/logo.png" }),
    });
    const turn = only([user("go"), assistant([saved, cleanup("completed")])]);
    expect(turn.rows[0]!.view).toMatchObject({
      label: "Saved logo.png",
      detail: "public/logo.png",
      state: "complete",
    });
    // A database cleanup changed data: it is named, not counted.
    expect(turn.title).toBe("Saved logo.png, cleaned up the database");
  });

  test("the last step that changed the app names a card of other steps, else the last step", () => {
    const app = (toolName: string, intent: string) =>
      tool(toolName, {
        args: { intent, snapshotId: "pcx_1", steps: [] },
        result: mcp(toolName, {
          outcome: "ok",
          ended: "completed",
          from: "/",
          page: { snapshotId: "pcx_1", route: "/", title: "Plants", components: [], text: [] },
        }),
      });
    const title = (...parts: PartSpec[]) => only([user("go"), assistant(parts)]).title;
    expect(
      title(
        app("app_observe", "Add an example plant"),
        app("app_act", "Open the add plant form"),
        app("app_act", "Create a plant entry"),
        app("app_observe", "Check the list"),
      ),
    ).toBe("Create a plant entry, 3 other steps");
    // Only lookups: the last one names the card.
    expect(title(app("app_observe", "Find the form"), app("app_observe", "Check the list"))).toBe(
      "Check the list, 1 other step",
    );
    // Reads already name it: a lookup is counted.
    expect(title(read("src/a.tsx"), app("app_observe", "Check the list"))).toBe(
      "Read 1 file, 1 other step",
    );
    // A change comes before the reads.
    expect(title(read("src/a.tsx"), app("app_act", "Create a plant entry"))).toBe(
      "Create a plant entry, read 1 file",
    );
    // The lead is the step the title names first: a save, else that step, else a read.
    const lead = (...parts: PartSpec[]) => only([user("go"), assistant(parts)]).lead;
    expect(lead(read("src/a.tsx"), app("app_act", "Create"))).toEqual({
      kind: "tool",
      toolName: "app_act",
    });
    expect(lead(app("app_act", "Create"), edit("source_edit", "saved"))).toEqual({
      kind: "tool",
      toolName: "source_edit",
    });
    expect(lead(read("src/a.tsx"))).toEqual({ kind: "tool", toolName: "source_read" });
    expect(only([user("go"), assistant([thinking("**Checking**"), text("Hi.")])]).lead).toEqual({
      kind: "thought",
    });
    expect(only([user("go"), assistant([text("Hi.")])]).lead).toBeNull();
  });

  test("one other step reads its own sentence", () => {
    expect(only([user("go"), assistant([cleanup("completed")])]).title).toBe(
      "Cleaned up the database",
    );
  });

  test("a live title with no final row; no card before the first step", () => {
    // It may still be a plain answer: the live line says the step, and no card shows yet.
    expect(only([user("go")], { running: true })).toMatchObject({
      title: null,
      liveStep: "Starting…",
    });
    // A steer before any chunk is the person's, not the turn's work.
    expect(only([user("go"), user("also this")], { running: true }).liveStep).toBe("Starting…");
    expect(
      only([user("go"), assistant([thinking("hm"), text("Sure")], "pending")], { running: true }),
    ).toMatchObject({ title: null, liveStep: "Thinking…", cardIndex: 1, answerIndex: 1 });
    const reading = only(
      [
        user("go"),
        assistant(
          [
            tool("source_read", {
              status: "running",
              args: { selections: [{ path: "src/app.tsx" }] },
            }),
          ],
          "pending",
        ),
      ],
      { running: true },
    );
    expect(reading).toMatchObject({ title: "Reading 1 file…", liveStep: "Reading 1 file…" });
    // Once a row is final the title is the summary, and the live step goes on.
    const after = only(
      [
        user("go"),
        assistant([read("src/a.tsx"), tool("bash", { status: "running", args: {} })], "pending"),
      ],
      { running: true },
    );
    expect(after).toMatchObject({ title: "Read 1 file", liveStep: "Running a script…" });
  });

  test("with no tool running the live step names what the model does", () => {
    const streaming = (kind: "text" | "thinking", value: string): PartSpec =>
      kind === "text"
        ? (key, index) => ({ kind, key: `${key}:${index}`, text: value, final: false })
        : (key, index) => ({
            kind,
            key: `${key}:${index}`,
            text: value,
            redacted: false,
            final: false,
          });
    const live = { running: true };
    const step = (messages: readonly HelmMessage[]): string | null => only(messages, live).liveStep;
    const lead = (messages: readonly HelmMessage[]) => only(messages, live).liveLead;
    // Sent, and the model service has not answered the turn's first request.
    expect(step([user("go")])).toBe("Starting…");
    // Each step says what it is, for its icon.
    expect(lead([user("go")])).toEqual({ kind: "starting" });
    expect(lead([user("go"), assistant([], "pending")])).toEqual({ kind: "thinking" });
    expect(lead([user("go"), assistant([streaming("text", "Now")], "pending")])).toEqual({
      kind: "writing",
    });
    expect(
      lead([user("go"), assistant([tool("bash", { status: "running", args: {} })], "pending")]),
    ).toEqual({ kind: "tool", toolName: "bash" });
    expect(only([user("go"), assistant([text("Done")])]).liveLead).toBeNull();
    // Pi opens the reply once the service accepted the request: nothing has arrived yet.
    expect(only([user("go"), assistant([], "pending")], live)).toMatchObject({
      hasContent: false,
      liveStep: "Thinking…",
    });
    // The status region says what the line says, not "Starting…" still.
    expect(liveStatusText(turns([user("go")], live))).toBe("Starting\u2026");
    expect(liveStatusText(turns([user("go"), assistant([], "pending")], live))).toBe(
      "Thinking\u2026",
    );
    // A thinking block, with words or without.
    expect(step([user("go"), assistant([streaming("thinking", "")], "pending")])).toBe("Thinking…");
    expect(step([user("go"), assistant([streaming("thinking", "Checking")], "pending")])).toBe(
      "Thinking…",
    );
    // Reply text arriving, before a step or as the answer; a part with no words yet is not writing.
    expect(
      step([
        user("go"),
        assistant([thinking("hm"), streaming("text", "Now the pages")], "pending"),
      ]),
    ).toBe("Writing…");
    expect(step([user("go"), assistant([streaming("text", " ")], "pending")])).toBe("Thinking…");
    // Between a finished step and the model's next reply.
    expect(step([user("go"), assistant([read("src/a.tsx")], "toolUse")])).toBe("Thinking…");
    // A running tool names the step itself.
    expect(
      step([
        user("go"),
        assistant(
          [streaming("text", "Reading"), tool("bash", { status: "running", args: {} })],
          "pending",
        ),
      ]),
    ).toBe("Running a script…");
    // A finished turn has no live step.
    expect(only([user("go"), assistant([text("Done")])]).liveStep).toBeNull();
  });

  test("an open question does not rename the live step", () => {
    const part = (call: ReturnType<typeof callOf>): PartSpec => {
      return (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...call });
    };
    // A running call that asks keeps its own sentence: its open row shows the question, and the
    // live line stays folded while it runs.
    const asked = callOf("ask_program", { status: "running", args: {} });
    const asking = only([user("go"), assistant([part(asked)], "pending")], {
      running: true,
      openQuestions: [question(asked.toolCallId)],
    });
    expect(asking).toMatchObject({
      icon: "question",
      liveLead: { kind: "tool", toolName: "ask_program" },
      visiblyInProgress: true,
    });
    // A call that returned gave the model its result: the model works, whatever still waits.
    const done = callOf("ask_program");
    expect(
      only([user("go"), assistant([part(done)], "toolUse")], {
        running: true,
        openQuestions: [question(done.toolCallId)],
      }),
    ).toMatchObject({ icon: "question", liveStep: "Thinking\u2026" });
  });

  test("the live step names a retry's wait and a compaction", () => {
    const live = { running: true };
    const failed = assistant([read("src/app.tsx")], "error", "socket hang up");
    // Pi said it will retry, then scheduled it: no request runs until the attempt opens.
    expect(only([user("go"), { ...failed, willRetry: true as const }], live).liveStep).toBe(
      "Retrying\u2026",
    );
    const waiting = { ...failed, retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 } };
    expect(only([user("go"), waiting], live)).toMatchObject({
      liveStep: "Retrying\u2026",
      liveLead: { kind: "retrying" },
    });
    // The attempt's reply opened: the model has the request again.
    expect(only([user("go"), waiting, assistant([], "pending")], live).liveStep).toBe(
      "Thinking\u2026",
    );
    // A failure nothing retries, in a run that goes on, is no retry.
    expect(only([user("go"), failed], live).liveStep).toBe("Thinking\u2026");
    // Pi compacts the context inside the run: before a retry (an overflow), or between steps.
    const compacting = { running: true, compacting: true };
    const stepped = assistant([read("src/a.tsx")], "toolUse");
    expect(only([user("go"), waiting], compacting).liveStep).toBe("Compacting\u2026");
    expect(only([user("go"), stepped], compacting)).toMatchObject({
      liveStep: "Compacting\u2026",
      liveLead: { kind: "compacting" },
    });
    // It names the wait over words that streamed before it; a running tool keeps its own line.
    const wrote = assistant(
      [(key, index) => ({ kind: "text", key: `${key}:${index}`, text: "Now", final: false })],
      "pending",
    );
    expect(only([user("go"), wrote], compacting).liveStep).toBe("Compacting\u2026");
    const tooling = assistant([tool("bash", { status: "running", args: {} })], "pending");
    expect(only([user("go"), tooling], compacting).liveLead).toEqual({
      kind: "tool",
      toolName: "bash",
    });
    // Not a classifier turn's, and not a turn's whose reply ended: that turn is not live.
    const classifier = turns([user("go"), assistant([text("Done.")])], {
      compacting: true,
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "running" },
    });
    expect(classifier.map((turn) => turn.liveStep)).toEqual([null, "Thinking\u2026"]);
    expect(only([user("go"), assistant([text("Done.")])], compacting).liveStep).toBeNull();
    // A turn the compaction's start re-labels is built again, its messages the same objects.
    const messages = [user("go"), stepped];
    const input = {
      messages,
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: true,
    };
    const before = turnActivity({ ...input, compacting: false });
    expect(before[0]!.liveStep).toBe("Thinking\u2026");
    const during = turnActivity({ ...input, compacting: true }, before);
    expect(during[0]!.liveStep).toBe("Compacting\u2026");
  });

  test("the live line's inputs: content, visible progress, and the one status text", () => {
    const streaming = (kind: "text" | "thinking", value: string): PartSpec =>
      kind === "text"
        ? (key, index) => ({ kind, key: `${key}:${index}`, text: value, final: false })
        : (key, index) => ({
            kind,
            key: `${key}:${index}`,
            text: value,
            redacted: false,
            final: false,
          });
    const live = { running: true };
    // Before the first chunk: nothing but bubbles, so the status region says "Starting…".
    const sent = turns([user("go"), user("also this")], live);
    expect(sent[0]).toMatchObject({ hasContent: false, visiblyInProgress: false });
    expect(liveStatusText(sent)).toBe("Starting…");
    // Words streaming, or a running row, already move; a part with no words yet does not.
    expect(
      only([user("go"), assistant([streaming("thinking", "Checking")], "pending")], live),
    ).toMatchObject({ hasContent: true, visiblyInProgress: true });
    expect(
      only([user("go"), assistant([streaming("text", "Now the pages")], "pending")], live),
    ).toMatchObject({ visiblyInProgress: true });
    expect(
      only(
        [user("go"), assistant([read("src/a.tsx"), streaming("thinking", "")], "pending")],
        live,
      ),
    ).toMatchObject({ hasContent: true, visiblyInProgress: false });
    expect(
      only(
        [user("go"), assistant([tool("bash", { status: "running", args: {} })], "pending")],
        live,
      ),
    ).toMatchObject({ visiblyInProgress: true });
    // Redacted thinking still streaming shimmers "Thinking" with no words.
    expect(
      only(
        [
          user("go"),
          assistant(
            [(key, index) => ({ ...streaming("thinking", "")(key, index), redacted: true })],
            "pending",
          ),
        ],
        live,
      ),
    ).toMatchObject({ visiblyInProgress: true });
    // A finished turn moves nothing and announces nothing.
    const done = turns([user("go"), assistant([streaming("text", "cut")], "aborted")]);
    expect(done[0]).toMatchObject({ live: false, visiblyInProgress: false });
    expect(liveStatusText(done)).toBe("");
    // A running classifier turn with no record yet is live with nothing in it.
    const classifier = turns([user("go"), assistant([text("Done.")])], {
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "running" },
    });
    expect(classifier.at(-1)).toMatchObject({
      live: true,
      hasContent: false,
      // The classifier is a model at work: nothing of Pi's is starting.
      liveStep: "Thinking…",
    });
    expect(shownTurn(classifier.at(-1)!)).toBe(true);
    expect(liveStatusText(classifier)).toBe("Thinking…");
  });

  test("a finished turn with no rows: its one titled thought, else no card", () => {
    // The thought's headings are all it shows, so they title the card, which offers no Steps.
    expect(
      only([user("go"), assistant([thinking("**Confirming fields**"), text("Hello.")])]),
    ).toMatchObject({ title: "Confirming fields", stepsInTitle: true });
    // Text under the headings: they still title the card, and Steps keeps the text reachable.
    expect(
      only([user("go"), assistant([thinking("**Checking**\n\nThe list has it."), text("Hello.")])]),
    ).toMatchObject({ title: "Checking", stepsInTitle: false });
    // An untitled thought or several texts: a plain answer, read where they streamed.
    for (const parts of [
      [thinking("hm"), text("Hello.")],
      [thinking("**Checking**"), text("Looking."), text("Hello.")],
    ]) {
      const turn = only([user("go"), assistant(parts)]);
      expect(turn).toMatchObject({ title: null, stepsInTitle: false });
      expect(turn.cardIndex).toBe(turn.answerIndex);
      expect(turn.entries.every((entry) => !entry.fold)).toBe(true);
    }
    expect(only([user("go"), assistant([text("Hello.")])]).title).toBeNull();
  });

  test("elapsed starts at the first message", () => {
    const first = user("go");
    expect(only([first, assistant([text("ok")])]).startedAt).toBe(first.timestamp);
  });
});

describe("state icon", () => {
  test("question, live, stopped, warning, done", () => {
    const asked = callOf("ask_program");
    const asking = only(
      [
        user("go"),
        assistant(
          [(key, index) => ({ kind: "tool", key: `${key}:${index}`, ...asked })],
          "pending",
        ),
      ],
      { running: true, openQuestions: [question(asked.toolCallId)] },
    );
    expect(asking.icon).toBe("question");
    expect(only([user("go")], { running: true }).icon).toBe("live");
    expect(only([user("go"), assistant([text("part")], "aborted")]).icon).toBe("stopped");
    // Pi exiting mid-message is a failure, not a person's Stop.
    expect(
      only([user("go"), assistant([text("part")], "aborted", PI_EXITED_MID_MESSAGE)]).icon,
    ).toBe("warning");
    expect(only([user("go"), assistant([text("part")], "length")]).icon).toBe("warning");
    expect(only([user("go"), assistant([edit("source_edit", "uncertain")])]).icon).toBe("warning");
    expect(only([user("go"), assistant([read("src/a.tsx"), text("ok")])]).icon).toBe("done");
  });
});

describe("turn end", () => {
  const at = <T extends HelmMessage>(message: T, timestamp: number): T => ({
    ...message,
    timestamp,
  });

  /**
   * The record Karst's Pi extension appends when Pi settles a run: the run's start and, for each
   * reply that did not stop `toolUse`, when it ended.
   */
  const settled = (
    runStartedAt: number,
    ends: readonly (readonly [reply: HelmMessage, endedAt: number])[],
    details: JsonValue = {
      v: 2,
      runStartedAt,
      ends: ends.map(([reply, endedAt]) => ({ reply: reply.timestamp!, endedAt })),
    },
  ): HelmMessage => ({
    role: "custom",
    key: nextKey(),
    timestamp: ends.at(-1)?.[1] ?? runStartedAt,
    parts: [],
    customType: HELM_TURN_END_CUSTOM_TYPE,
    display: false,
    details,
  });

  test("a finished turn ends when its last reply ended, whatever its outcome", () => {
    const reply = at(assistant([text("ok")]), 20_000);
    const done = only([
      at(user("go"), 10_000),
      at(assistant([read("src/a.tsx")], "toolUse"), 12_000),
      reply,
      settled(10_005, [[reply, 52_000]]),
    ]);
    expect(done).toMatchObject({ icon: "done", startedAt: 10_000, endedAt: 52_000 });
    const part = at(assistant([text("part")], "aborted"), 11_000);
    const stopped = only([at(user("go"), 10_000), part, settled(10_005, [[part, 22_000]])]);
    expect(stopped).toMatchObject({ icon: "stopped", endedAt: 22_000 });
    // Pi retried an error within the run: the retry's reply ends the turn.
    const failed = at(assistant([text("part")], "error", "overloaded"), 11_000);
    const retried = at(assistant([text("ok")]), 15_000);
    const recovered = only([
      at(user("go"), 10_000),
      failed,
      retried,
      settled(10_005, [
        [failed, 12_000],
        [retried, 18_000],
      ]),
    ]);
    expect(recovered).toMatchObject({ endedAt: 18_000 });
    const failing = at(assistant([text("part")], "error", "overloaded"), 11_000);
    expect(
      only([at(user("go"), 10_000), failing, settled(10_005, [[failing, 18_000]])]),
    ).toMatchObject({ icon: "warning", endedAt: 18_000 });
  });

  test("without a record naming its last reply, with a malformed one or an early end, no end", () => {
    const reply = at(assistant([text("ok")]), 20_000);
    expect(only([at(user("go"), 10_000), reply]).endedAt).toBeNull();
    const malformed = settled(10_005, [[reply, 30_000]], { v: 1, endedAt: 30_000 });
    expect(only([at(user("go"), 10_000), reply, malformed]).endedAt).toBeNull();
    const other = at(assistant([text("other")]), 21_000);
    expect(only([at(user("go"), 10_000), reply, settled(10_005, [[other, 30_000]])]).endedAt).toBe(
      null,
    );
    expect(
      only([at(user("go"), 10_000), reply, settled(10_005, [[reply, 9_000]])]).endedAt,
    ).toBeNull();
    // A turn whose last message is a tool round has no reply to end it.
    const round = at(assistant([read("src/a.tsx")], "toolUse"), 21_000);
    expect(
      only([at(user("go"), 10_000), reply, round, settled(10_005, [[reply, 20_500]])]).endedAt,
    ).toBeNull();
  });

  test("the record starts no turn, belongs to none and changes nothing else a turn reads", () => {
    const reply = assistant([thinking("hm"), read("src/a.tsx"), text("Done.")]);
    const messages = [at(user("go"), 10_000), reply];
    const { endedAt: none, ...plain } = only(messages);
    const record = settled(10_005, [[reply, 30_000]]);
    const { endedAt, ...recorded } = only([...messages, record]);
    expect([none, endedAt]).toEqual([null, 30_000]);
    expect(recorded).toEqual(plain);
    expect(turns([record])).toEqual([]);
    const classifier = classifierMessage("ct1");
    const afterRecord = turns([classifier, settled(90_000, [])]);
    expect(afterRecord).toHaveLength(1);
    expect(afterRecord[0]!).toMatchObject({
      entries: [{ kind: "classifier" }],
      endedAt: classifier.timestamp,
    });
  });

  test("a kept turn is finished again when its run's record lands", () => {
    const reply = assistant([text("ok")]);
    const messages = [at(user("go"), 10_000), reply];
    const input = { openQuestions: [], classifierWaiting: null, classifierTurn: null };
    const before = turnActivity({ ...input, messages, running: false });
    const after = turnActivity(
      { ...input, messages: [...messages, settled(10_005, [[reply, 40_000]])], running: false },
      before,
    );
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]!.endedAt).toBe(40_000);
  });

  test("a live turn and a turn waiting on a question have no end", () => {
    const pending = at(assistant([text("hm")], "pending"), 11_000);
    const live = only([at(user("go"), 10_000), pending, settled(10_005, [[pending, 20_000]])], {
      running: true,
    });
    expect(live).toMatchObject({ live: true, endedAt: null });
    const asked = callOf("ask_program");
    const asking = at(
      assistant([(key, index) => ({ kind: "tool", key: `${key}:${index}`, ...asked })]),
      11_000,
    );
    const waiting = only([at(user("go"), 10_000), asking, settled(10_005, [[asking, 20_000]])], {
      openQuestions: [question(asked.toolCallId)],
    });
    expect(waiting).toMatchObject({ icon: "question", endedAt: null });
  });

  test("a classifier turn runs from its record's start to the record, unless it asks or is live", () => {
    const record = classifierMessage("ct1");
    expect(only([record])).toMatchObject({
      icon: "done",
      title: null,
      startedAt: record.timestamp - 400,
      endedAt: record.timestamp,
    });
    const asking = classifierMessage("ct2", {
      outcome: { next: "pending", summary: "Which status?" },
      pending: {
        question: "Which status?",
        form: { kind: "pick", options: [{ key: "a", label: "A" }] },
        state: null,
      },
    });
    expect(only([asking])).toMatchObject({ icon: "question", endedAt: null });
    const recording = turns([record], {
      classifierTurn: { turnId: "ct1", mode: "chat", stage: "recording" },
    });
    expect(recording[0]).toMatchObject({ live: true, endedAt: null });
    // A record stamped before its own start (another clock) has no duration.
    const skewed = { ...record, timestamp: 1_000 };
    expect(only([skewed]).endedAt).toBeNull();
  });

  test("a follow-up taken within the run starts when the turn before it ended, not when queued", () => {
    // A runs 0-290 s; the person queues F at 60 s, which Pi stamps then; Pi takes F once A's reply
    // ended and settles at 420 s. One record for the run ends both turns.
    const built = at(assistant([text("Built.")]), 280_000);
    const added = at(assistant([text("Added.")]), 400_000);
    const result = turns([
      at(user("build the page"), 0),
      at(assistant([read("src/a.tsx")], "toolUse"), 2_000),
      built,
      at(user("also add a footer"), 60_000),
      added,
      settled(5, [
        [built, 290_000],
        [added, 420_000],
      ]),
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ startedAt: 0, endedAt: 290_000 });
    expect(result[1]).toMatchObject({ startedAt: 290_000, endedAt: 420_000 });
    // A turn of the next run is not moved by the run before it.
    const next = at(assistant([text("Next.")]), 431_000);
    const later = turns([
      at(user("build the page"), 0),
      built,
      settled(5, [[built, 290_000]]),
      at(user("next"), 430_000),
      next,
      settled(430_010, [[next, 440_000]]),
    ]);
    expect(later[1]).toMatchObject({ startedAt: 430_000, endedAt: 440_000 });
  });

  test("a steer between tool calls stays in its turn; one after a reply starts the next", () => {
    // Pi takes a steer after a tool round as a user message of the same turn: one end.
    const done = at(assistant([text("Done.")]), 20_000);
    const steered = only([
      at(user("go"), 10_000),
      at(assistant([read("src/a.tsx")], "toolUse"), 11_000),
      at(user("use the other file"), 12_000),
      done,
      settled(10_005, [[done, 25_000]]),
    ]);
    expect(steered).toMatchObject({ startedAt: 10_000, endedAt: 25_000 });
    // After a reply that stopped, a steer is a new turn, as a follow-up is.
    const first = at(assistant([text("Done.")]), 20_000);
    const second = at(assistant([text("Sure.")]), 24_000);
    const after = turns([
      at(user("go"), 10_000),
      first,
      at(user("one more thing"), 15_000),
      second,
      settled(10_005, [
        [first, 21_000],
        [second, 25_000],
      ]),
    ]);
    expect(after.map((turn) => [turn.startedAt, turn.endedAt])).toEqual([
      [10_000, 21_000],
      [21_000, 25_000],
    ]);
  });

  test("a reply's end comes from its own run's record, though another reply is stamped alike", () => {
    // Two runs stamp a reply alike (another clock, the same millisecond): each takes its own end.
    const first = at(assistant([text("One.")]), 20_000);
    const second = at(assistant([text("Two.")]), 20_000);
    const runs = turns([
      at(user("one"), 10_000),
      first,
      settled(10_005, [[first, 25_000]]),
      at(user("two"), 19_000),
      second,
      settled(19_005, [[second, 40_000]]),
    ]);
    expect(runs.map((turn) => [turn.startedAt, turn.endedAt])).toEqual([
      [10_000, 25_000],
      [19_000, 40_000],
    ]);
    // Within one run, replies stamped alike take the ends named so in order.
    const a = at(assistant([text("A.")]), 20_000);
    const b = at(assistant([text("B.")]), 20_000);
    const one = turns([
      at(user("go"), 10_000),
      a,
      at(user("more"), 15_000),
      b,
      settled(10_005, [
        [a, 21_000],
        [b, 23_000],
      ]),
    ]);
    expect(one.map((turn) => [turn.startedAt, turn.endedAt])).toEqual([
      [10_000, 21_000],
      [21_000, 23_000],
    ]);
    // A record before a reply is an earlier run's: it does not end that reply's turn.
    const late = at(assistant([text("Late.")]), 20_000);
    const stale = turns([settled(10_005, [[late, 25_000]]), at(user("go"), 19_000), late]);
    expect(stale[0]!.endedAt).toBeNull();
  });

  test("a turn Pi left without a record has no end, however late the next message", () => {
    // Pi exited mid-run (a crash, a Stop that killed it): no record. The next message an hour
    // later starts a turn; the earlier one is not given that message's time.
    const yes = at(assistant([text("Yes.")]), 3_615_000);
    const result = turns([
      at(user("build the page"), 10_000),
      at(assistant([text("Building")], "aborted"), 12_000),
      at(user("still there?"), 3_610_000),
      yes,
      settled(3_610_010, [[yes, 3_616_000]]),
    ]);
    expect(result).toHaveLength(2);
    expect(result[0]!.endedAt).toBeNull();
    expect(result[1]!.endedAt).toBe(3_616_000);
  });

  test("a turn that began before its run has no end", () => {
    // Pi exited after it stored U and before any reply; B a day later continues U's turn, and
    // B's run ends it. The prompt is stamped just before `agent_start`, within the slack.
    const reply = at(assistant([text("Done.")]), 86_420_000);
    const spanning = only([
      at(user("build the page"), 10_000),
      at(user("hello?"), 86_410_000),
      reply,
      settled(86_410_050, [[reply, 86_421_000]]),
    ]);
    expect(spanning.endedAt).toBeNull();
    const prompt = at(user("go"), 100_000 - RUN_START_SLACK_MS);
    const ok = at(assistant([text("ok")]), 101_000);
    expect(only([prompt, ok, settled(100_000, [[ok, 102_000]])]).endedAt).toBe(102_000);
    const early = at(user("go"), 100_000 - RUN_START_SLACK_MS - 1);
    expect(only([early, ok, settled(100_000, [[ok, 102_000]])]).endedAt).toBeNull();
  });

  test("a turn that begins at a compaction summary has no end", () => {
    // After a compaction cut a turn, `get_messages` starts with the summary, stamped when Pi
    // compacted: the turn's real start is gone.
    const reply = at(assistant([text("Done.")]), 600_500);
    const result = turns([
      { role: "summary", key: nextKey(), timestamp: 600_000, source: "compaction", summary: "…" },
      at(assistant([read("src/a.tsx")], "toolUse"), 600_100),
      reply,
      settled(0, [[reply, 601_000]]),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.endedAt).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Recorded scenarios (stage C): real Pi with the scripted provider
// ---------------------------------------------------------------------------------------------

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function recordedStates(scenario: string): HelmState[] {
  const states: HelmState[] = [];
  let state = initialHelmState;
  for (const input of readPiTranscriptFile(join(FIXTURES, `pi-rpc-${scenario}.jsonl`))) {
    state = reduceHelm(state, input);
    states.push(state);
  }
  return states;
}

function activityOf(state: HelmState): readonly ActivityTurn[] {
  return turnActivity({
    messages: state.messages,
    openQuestions: state.openQuestions,
    classifierWaiting: state.classifierWaiting,
    classifierTurn: state.classifierTurn,
    running: state.connection === "running",
  });
}

/** The recorded turn: the session head's system message is a turn of its own with no card. */
function recordedTurn(scenario: string): ActivityTurn {
  const result = activityOf(recordedStates(scenario).at(-1)!);
  expect(result).toHaveLength(2);
  expect(result[0]!).toMatchObject({ title: null, rows: [] });
  return result[1]!;
}

describe("recorded scenarios", () => {
  test("refused then saved: section 1's trace", () => {
    const turn = recordedTurn("refused-then-saved");
    expect(labels(turn)).toEqual([
      "Read 1 file",
      "Read 1 file",
      "Read 1 file",
      "Refused, later saved",
      "Saved 1 file",
    ]);
    expect(turn.rows[3]!.view.state).toBe("resolved");
    expect(turn.rows.some((entry) => entry.open)).toBe(false);
    expect(turn.title).toBe("Saved 1 file, read 3 files");
    expect(turn.icon).toBe("done");
    expect(turn.finalAnswer?.part.text).toBe("The Tasks page now has a due date.");
    expect(
      turn.entries.some((entry) => entry.kind === "text" && entry.part === turn.finalAnswer?.part),
    ).toBe(false);
    // What came before the first step stays above the card; everything after it folds.
    expect(turn.entries.every((entry, index) => entry.fold === index >= turn.cardIndex)).toBe(true);
  });

  test("refused then saved, while it ran: the drafted row was recovering, never an open error", () => {
    const states = recordedStates("refused-then-saved");
    const seen = new Set<string>();
    for (const state of states) {
      const turn = activityOf(state).at(-1);
      const drafted = turn?.rows[3];
      if (drafted !== undefined && drafted.part.status === "completed")
        seen.add(`${String(turn!.live)}:${drafted.view.state}`);
    }
    expect(seen).toEqual(new Set(["true:recovering", "true:resolved", "false:resolved"]));
  });

  test("drafted left dirty: the refusal stays open with its path", () => {
    const turn = recordedTurn("drafted");
    expect(turn.rows[0]!).toMatchObject({ open: true, view: { label: "Refused: KST_TYPE_ERROR" } });
    expect(turn.title).toBe("Refused: KST_TYPE_ERROR (tasks.tsx)");
    expect(turn.icon).toBe("warning");
  });

  test("saved", () => {
    const turn = recordedTurn("saved");
    expect(turn.title).toBe("Saved 1 file");
    expect(turn.finalAnswer?.part.text).toBe("The heading now reads My tasks.");
  });

  test("confirmation with misfits stays open and names its reason", () => {
    const turn = recordedTurn("confirmation");
    expect(turn.rows[0]!).toMatchObject({
      open: true,
      view: { label: "Asked for confirmation: rows that do not fit" },
    });
    expect(turn.icon).toBe("warning");
  });

  test("steer: one turn, the steer's bubble outside the fold, a two-file save", () => {
    const turn = recordedTurn("steer");
    expect(labels(turn)).toEqual(["Read 1 file", "Saved 2 files"]);
    // The text before the first read stays above the card.
    expect(turn.entries.filter((entry) => !entry.fold).map((entry) => entry.kind)).toEqual([
      "text",
      "bubble",
    ]);
    expect(turn.cardIndex).toBe(1);
    expect(turn.title).toBe("Saved 2 files, read 1 file");
  });
});

// ---------------------------------------------------------------------------------------------
// Stable turns
// ---------------------------------------------------------------------------------------------

describe("stable turns", () => {
  const usage = {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const pi = (event: Record<string, unknown>) => ({ kind: "pi", event }) as never;
  const reply = (content: unknown[], stopReason: string) => ({
    role: "assistant",
    content,
    provider: "f",
    model: "f",
    usage,
    stopReason,
    timestamp: 2,
  });
  const prompt = (text: string) => ({
    type: "message_end",
    message: { role: "user", content: [{ type: "text", text }], timestamp: 1 },
  });
  /** A finished turn as Pi streams it: a prompt, one `source_read` and an answer. */
  function finished(state: HelmState, turn: number): HelmState {
    const id = `call_${String(turn)}`;
    const args = { target: { kind: "project" }, selections: [{ path: "src/a.tsx" }] };
    const result = { content: [{ type: "text", text: "read" }] };
    for (const event of [
      { type: "agent_start" },
      prompt(`go ${String(turn)}`),
      {
        type: "message_end",
        message: reply([{ type: "toolCall", id, name: "source_read", arguments: args }], "toolUse"),
      },
      { type: "tool_execution_start", toolCallId: id, toolName: "source_read", args },
      {
        type: "tool_execution_end",
        toolCallId: id,
        toolName: "source_read",
        result,
        isError: false,
      },
      {
        type: "message_end",
        message: {
          role: "toolResult",
          toolCallId: id,
          toolName: "source_read",
          ...result,
          isError: false,
          timestamp: 3,
        },
      },
      { type: "message_end", message: reply([{ type: "text", text: "done" }], "stop") },
      { type: "agent_settled", aborted: false },
    ])
      state = reduceHelm(state, pi(event));
    return state;
  }
  const inputOf = (state: HelmState): TurnActivityInput => ({
    messages: state.messages,
    openQuestions: state.openQuestions,
    classifierWaiting: state.classifierWaiting,
    classifierTurn: state.classifierTurn,
    running: state.connection === "running",
  });
  /** `state`'s input with its messages as new objects: a build that reuses nothing. */
  const coldInputOf = (state: HelmState): TurnActivityInput => ({
    ...inputOf(state),
    messages: structuredClone(state.messages),
  });

  test("a delta re-creates only the streaming turn, and every result equals a fresh build", () => {
    let state = finished(finished(initialHelmState, 1), 2);
    for (const event of [
      { type: "agent_start" },
      prompt("go 3"),
      { type: "message_start", message: reply([], "pending") },
      { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } },
    ])
      state = reduceHelm(state, pi(event));
    let previous = turnActivity(inputOf(state));
    expect(previous).toHaveLength(3);
    for (const delta of ["The ", "answer ", "streams."]) {
      state = reduceHelm(
        state,
        pi({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta },
        }),
      );
      const next = turnActivity(inputOf(state), previous);
      expect(next[0]).toBe(previous[0]);
      expect(next[1]).toBe(previous[1]);
      expect(next[2]).not.toBe(previous[2]);
      expect(next).toEqual(turnActivity(coldInputOf(state)));
      previous = next;
    }
    expect(previous[2]!.finalAnswer?.part.text).toBe("The answer streams.");
  });

  test("a change of live, the open questions or other messages re-creates the turn", () => {
    const asked = tool("ask_questions", { status: "running" });
    const answer = assistant([asked], "toolUse");
    const messages = [user("go"), answer];
    const base = (running: boolean, openQuestions: readonly HelmQuestion[] = []) => ({
      messages,
      openQuestions,
      classifierWaiting: null,
      classifierTurn: null,
      running,
    });
    const first = turnActivity(base(true));
    expect(turnActivity(base(true), first)[0]).toBe(first[0]);
    const settled = turnActivity(base(false), first);
    expect(settled[0]).not.toBe(first[0]);
    expect(settled[0]!.live).toBe(false);
    const toolCallId = (answer.parts[0] as HelmToolPart).toolCallId;
    const asking = turnActivity(base(false, [question(toolCallId)]), settled);
    expect(asking[0]).not.toBe(settled[0]);
    expect(asking[0]!.icon).toBe("question");
    const other = turnActivity({ ...base(false), messages: [user("else"), answer] }, asking);
    expect(other[0]).not.toBe(asking[0]);
  });

  test("a re-created turn re-creates every turn after it, which may read it", () => {
    const later = [user("next"), assistant([text("Done.")])];
    const input = (first: readonly HelmMessage[]) => ({
      messages: [...first, ...later],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    });
    const go = user("go");
    const before = turnActivity(input([go, assistant([text("One.")])]));
    const changed = [go, assistant([text("Two.")])];
    const after = turnActivity(input(changed), before);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after).toEqual(turnActivity(input(changed)));
  });

  // Rows and entries kept within a re-created turn (`keptRow`).
  const update = (assistantMessageEvent: Record<string, unknown>) =>
    pi({ type: "message_update", assistantMessageEvent });
  const guidanceResult = mcp("get_guidance", {
    revision: 1,
    outcome: "served",
    value: { text: "x", version: "v" },
  });
  const editArgs = { target: { kind: "project" }, path: "src/a.tsx", edits: [] };
  const editResult = mcp("source_edit", targetResult("saved", { paths: ["src/a.tsx"] }));
  /** Pi's events for one call that runs and ends, after its message streamed. */
  const ran = (id: string, name: string, args: unknown, result: unknown) => [
    {
      type: "message_end",
      message: reply([{ type: "toolCall", id, name, arguments: args }], "toolUse"),
    },
    { type: "tool_execution_start", toolCallId: id, toolName: name, args },
    { type: "tool_execution_end", toolCallId: id, toolName: name, result, isError: false },
    {
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName: name,
        ...(result as object),
        isError: false,
        timestamp: 3,
      },
    },
  ];
  /** A live turn: a finished `get_guidance` read, then a `source_edit` whose arguments stream. */
  function streamingEdit(): HelmState {
    let state = initialHelmState;
    for (const event of [
      { type: "agent_start" },
      prompt("go"),
      ...ran("call_guide", "get_guidance", { topic: "solid" }, guidanceResult),
      { type: "message_start", message: reply([], "pending") },
    ])
      state = reduceHelm(state, pi(event));
    state = reduceHelm(
      state,
      update({ type: "toolcall_start", contentIndex: 0, id: "call_edit", toolName: "source_edit" }),
    );
    return reduceHelm(
      state,
      update({ type: "toolcall_delta", contentIndex: 0, delta: '{"target":' }),
    );
  }
  const rowEntry = (turn: ActivityTurn, id: string) =>
    turn.entries.find((entry) => entry.kind === "row" && entry.row.toolCallId === id);
  const handBuilt = (messages: readonly HelmMessage[], running: boolean) => ({
    messages,
    openQuestions: [],
    classifierWaiting: null,
    classifierTurn: null,
    running,
  });

  test("a streaming writer's row reads each argument character once across deltas", () => {
    let state = streamingEdit();
    const deltas = [
      ' "project", "metadata": {"title": "Build the board"}, ',
      '"files": [{"kind": "write", "path": "src/a.tsx", ',
      '"source": "export default () => <main />;\\n"}]}',
    ];
    const start = streamedArgsScannedChars();
    turnActivity(inputOf(state));
    for (const delta of deltas) {
      state = reduceHelm(state, update({ type: "toolcall_delta", contentIndex: 0, delta }));
      turnActivity(inputOf(state));
    }
    const text = '{"target":' + deltas.join("");
    expect(streamedArgsScannedChars() - start).toBe(text.length);
    expect(rowEntry(turnActivity(inputOf(state))[0]!, "call_edit")).toMatchObject({
      row: { view: { label: "Build the board", detail: "src/a.tsx" } },
    });
  });

  test("a streaming writer's row holds its stream from its first path until its arguments land", () => {
    let state = streamingEdit();
    const streamOf = (current: HelmState) =>
      turnActivity(inputOf(current))[0]!.rows.find((row) => row.toolCallId === "call_edit")!.stream;
    const delta = (text: string) =>
      (state = reduceHelm(state, update({ type: "toolcall_delta", contentIndex: 0, delta: text })));
    delta(' "project", "files": [{"kind": "write", "pa');
    expect(streamOf(state)).toBeNull();
    delta('th": "src/a.tsx", "source": "one\\ntw');
    const open = streamOf(state);
    expect(open).toMatchObject({
      kind: "files",
      sections: [],
      open: { kind: "write", path: "src/a.tsx", lines: 2, log: { count: 1, open: "tw" } },
    });
    // The same state gives the same stream: the row is kept.
    expect(streamOf(state)).toBe(open);
    delta('o\\n"}, {"kind": "delete", "path": "src/b.tsx"}');
    expect(streamOf(state)).toMatchObject({
      sections: [
        { kind: "write", path: "src/a.tsx", lines: 2, log: null },
        { kind: "delete", path: "src/b.tsx" },
      ],
      open: null,
    });
    const args = {
      target: "project",
      files: [
        { kind: "write", path: "src/a.tsx", source: "one\ntwo\n" },
        { kind: "delete", path: "src/b.tsx" },
      ],
    };
    state = reduceHelm(
      state,
      update({
        type: "toolcall_end",
        contentIndex: 0,
        toolCall: { type: "toolCall", id: "call_edit", name: "source_edit", arguments: args },
      }),
    );
    expect(streamOf(state)).toBeNull();
  });

  test("an application_write streams one sentence per closed operation, repeats merged", () => {
    const op = (value: unknown) => JSON.stringify(value);
    const crud = op({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "plants" },
    });
    const set = op({ kind: "jsx.content.set", value: "}" });
    const odd = op({ kind: "unknown.kind" });
    const streamOf = (argsText: string, running = true) =>
      only(
        [
          user("go"),
          assistant([tool("application_write", { status: "pending", argsText })], "toolUse"),
        ],
        { running },
      ).rows[0]!.stream;
    expect(streamOf('{"operations": [')).toBeNull();
    const text = `{"operations": [${crud}, ${odd}, ${odd}, ${odd}, ${set}, ${set}, {"kind": "app.`;
    expect(streamOf(text)).toEqual({
      kind: "operations",
      lines: ["Creating plants CRUD", "Changing the application ×3", "Editing elements ×2"],
    });
    // A settled turn's call streams nothing.
    expect(streamOf(text, false)).toBeNull();
  });

  test("a delta keeps the finished row and its entry and re-creates the streaming row", () => {
    let state = streamingEdit();
    const before = turnActivity(inputOf(state))[0]!;
    expect(before.rows.map((row) => row.view.state)).toEqual(["complete", "running"]);
    state = reduceHelm(state, update({ type: "toolcall_delta", contentIndex: 0, delta: "{}" }));
    const after = turnActivity(inputOf(state), [before])[0]!;
    expect(after).not.toBe(before);
    expect(after.rows[0]).toBe(before.rows[0]);
    expect(rowEntry(after, "call_guide")).toBe(rowEntry(before, "call_guide"));
    expect(after.rows[1]).not.toBe(before.rows[1]);
    expect(rowEntry(after, "call_edit")).not.toBe(rowEntry(before, "call_edit"));
    expect(rowEntry(after, "call_edit")).toMatchObject({ row: after.rows[1] });
  });

  test("a refused row that a later save resolves is a new row", () => {
    const go = user("go");
    const refused = assistant([edit("accept_draft", "refused")], "toolUse");
    const before = turnActivity(handBuilt([go, refused], true))[0]!;
    expect(before.rows[0]!.view.state).toBe("recovering");
    const messages = [go, refused, assistant([edit("accept_draft", "saved")], "toolUse")];
    const after = turnActivity(handBuilt(messages, true), [before]);
    const row = after[0]!.rows[0]!;
    expect(row.part).toBe(before.rows[0]!.part);
    expect(row).not.toBe(before.rows[0]);
    expect(row.view.state).toBe("resolved");
    expect(after[0]!.entries[0]).not.toBe(before.entries[0]);
    expect(after).toEqual(turnActivity(handBuilt(messages, true)));
  });

  test("a turn that finishes keeps the rows it leaves equal and re-creates the rest", () => {
    const guidance = tool("get_guidance", { args: { topic: "solid" }, result: guidanceResult });
    const messages = [
      user("go"),
      assistant([guidance, edit("accept_draft", "refused")], "toolUse"),
    ];
    const live = turnActivity(handBuilt(messages, true));
    const done = turnActivity(handBuilt(messages, false), live);
    expect(done[0]).not.toBe(live[0]);
    expect(done[0]!.live).toBe(false);
    expect(done[0]!.rows[0]).toBe(live[0]!.rows[0]);
    expect(done[0]!.entries[0]).toBe(live[0]!.entries[0]);
    expect(done[0]!.rows[1]).not.toBe(live[0]!.rows[1]);
    expect(live[0]!.rows[1]!.view.state).toBe("recovering");
    expect(done[0]!.rows[1]!.view.state).not.toBe("recovering");
    expect(done).toEqual(turnActivity(handBuilt(messages, false)));
  });

  test("a nested call that changes is a new row, and so is its parent; its sibling is kept", () => {
    const sibling: HelmNestedToolCall = { ...callOf("source_read"), parentToolCallId: "outer" };
    const changing: HelmNestedToolCall = {
      ...callOf("source_read"),
      status: "running",
      parentToolCallId: "outer",
    };
    const first = assistant(
      [
        tool("codemode", {
          toolCallId: "outer",
          status: "running",
          nestedCalls: [sibling, changing],
        }),
      ],
      "toolUse",
    );
    const go = user("go");
    const before = turnActivity(handBuilt([go, first], true))[0]!;
    const outer = first.parts[0] as HelmToolPart;
    const done = { ...changing, status: "completed" as const, result: { content: [] } };
    const second = { ...first, parts: [{ ...outer, nestedCalls: [sibling, done] }] };
    const after = turnActivity(handBuilt([go, second], true), [before]);
    const [was, row] = [before.rows[0]!, after[0]!.rows[0]!];
    expect(row).not.toBe(was);
    expect(row.nested[0]).toBe(was.nested[0]);
    expect(row.nested[1]).not.toBe(was.nested[1]);
    expect(was.nested[1]!.view.state).toBe("running");
    expect(row.nested[1]!.view.state).toBe("complete");
    expect(after).toEqual(turnActivity(handBuilt([go, second], true)));
  });

  test("warm = cold: every result built from the one before equals a fresh build", () => {
    let state = streamingEdit();
    let previous = turnActivity(inputOf(state));
    const guide = previous[0]!.rows[0]!;
    const events = [
      update({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(editArgs.target) }),
      update({ type: "toolcall_delta", contentIndex: 0, delta: ',"path":"src/a.tsx","edits":[]}' }),
      update({
        type: "toolcall_end",
        contentIndex: 0,
        toolCall: { type: "toolCall", id: "call_edit", name: "source_edit", arguments: editArgs },
      }),
      ...ran("call_edit", "source_edit", editArgs, editResult).map(pi),
      pi({ type: "message_start", message: reply([], "pending") }),
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "text_delta", contentIndex: 0, delta: "Done." }),
      pi({ type: "message_end", message: reply([{ type: "text", text: "Done." }], "stop") }),
      pi({ type: "agent_settled", aborted: false }),
    ];
    for (const event of events) {
      state = reduceHelm(state, event);
      const next = turnActivity(inputOf(state), previous);
      expect(next).toEqual(turnActivity(coldInputOf(state)));
      // The guidance row never changes, so every build keeps it.
      expect(next[0]!.rows[0]).toBe(guide);
      // Each row entry holds the very object `rows` holds.
      for (const row of next[0]!.rows) {
        const entry = rowEntry(next[0]!, row.toolCallId);
        expect(entry?.kind === "row" && entry.row).toBe(row);
      }
      previous = next;
    }
    expect(previous[0]!.live).toBe(false);
    expect(previous[0]!.rows[1]!.view.state).toBe("complete");
  });

  test("warm = cold: a delta to the open message's parts continues the turn before it", () => {
    // BUGS #6621: each delta finished the live turn again, walking every message of it. A delta
    // that only adds to a streaming part now continues the turn before it (`streamedTurn`); every
    // other change builds it again. Each shape it continues, and those it refuses, equal a cold
    // build, with and without an open question on a finished row.
    const partOf = (spec: PartSpec) => spec("m", 0) as HelmToolPart;
    const refused = partOf(edit("source_edit", "refused", { paths: ["src/a.tsx"] })).result;
    const saved = partOf(edit("source_edit", "saved", { paths: ["src/a.tsx"] })).result;
    const plan = partOf(planCall(["in_progress", "pending"]));
    const writeArgs = {
      target: { kind: "project" },
      metadata: { title: "Build the board" },
      files: [{ kind: "write", path: "src/a.tsx", source: "export default () => <main />;\n" }],
    };
    const operations = {
      operations: [
        { kind: "assembly.create", blueprint: "CRUD", params: { collection: "plants" } },
        { kind: "jsx.content.set", value: "}" },
      ],
    };
    /** A call's arguments streamed in 9-character deltas, then complete. */
    const streamCall = (index: number, id: string, name: string, args: unknown) => {
      const json = JSON.stringify(args);
      const events = [update({ type: "toolcall_start", contentIndex: index, id, toolName: name })];
      for (let at = 0; at < json.length; at += 9)
        events.push(
          update({ type: "toolcall_delta", contentIndex: index, delta: json.slice(at, at + 9) }),
        );
      events.push(
        update({
          type: "toolcall_end",
          contentIndex: index,
          toolCall: { type: "toolCall", id, name, arguments: args },
        }),
      );
      return events;
    };
    const execute = (id: string, name: string, args: unknown, result: unknown) => [
      pi({ type: "tool_execution_start", toolCallId: id, toolName: name, args }),
      pi({ type: "tool_execution_update", toolCallId: id, toolName: name, partialResult: "a" }),
      pi({ type: "tool_execution_update", toolCallId: id, toolName: name, partialResult: "ab" }),
      pi({ type: "tool_execution_end", toolCallId: id, toolName: name, result, isError: false }),
    ];
    const deltas = (index: number, kind: "text" | "thinking", words: readonly string[]) => [
      update({ type: `${kind}_start`, contentIndex: index }),
      ...words.map((delta) => update({ type: `${kind}_delta`, contentIndex: index, delta })),
    ];
    const events = [
      pi({ type: "message_start", message: reply([], "pending") }),
      ...deltas(0, "thinking", ["**Plan", "**\nI will", " edit."]),
      update({ type: "thinking_end", contentIndex: 0, content: "**Plan**\nI will edit." }),
      ...deltas(1, "text", [" ", "Now ", "the edit."]),
      ...streamCall(2, "call_edit", "source_edit", writeArgs),
      pi({
        type: "message_end",
        message: reply(
          [
            { type: "thinking", thinking: "**Plan**\nI will edit." },
            { type: "text", text: " Now the edit." },
            { type: "toolCall", id: "call_edit", name: "source_edit", arguments: writeArgs },
          ],
          "toolUse",
        ),
      }),
      ...execute("call_edit", "source_edit", writeArgs, saved),
      pi({ type: "message_start", message: reply([], "pending") }),
      ...streamCall(0, plan.toolCallId, "update_plan", plan.args),
      ...streamCall(1, "call_write", "application_write", operations),
      ...streamCall(2, "call_bash", "bash", { script: "ls src" }),
      ...deltas(3, "text", ["Done", ", the board ", "shows."]),
      pi({ type: "message_end", message: reply([{ type: "text", text: "Done." }], "stop") }),
      pi({ type: "agent_settled", aborted: false }),
    ];
    for (const openQuestions of [[], [question("call_guide")]]) {
      let state = initialHelmState;
      for (const event of [
        { type: "agent_start" },
        prompt("go"),
        ...ran("call_guide", "get_guidance", { topic: "solid" }, guidanceResult),
        ...ran("call_refused", "source_edit", editArgs, refused),
      ])
        state = reduceHelm(state, pi(event));
      const warm = (current: HelmState) => ({ ...inputOf(current), openQuestions });
      let previous = turnActivity(warm(state));
      for (const event of events) {
        state = reduceHelm(state, event);
        const next = turnActivity(warm(state), previous);
        expect(next).toEqual(turnActivity({ ...coldInputOf(state), openQuestions }));
        previous = next;
      }
      expect(previous[0]!.live).toBe(false);
      expect(previous[0]!.rows.find((row) => row.toolCallId === "call_refused")?.view.state).toBe(
        "resolved",
      );
    }
  });

  test("warm = cold: parts that end one at a time while others still stream", () => {
    const go = user("go");
    const open =
      (final: boolean): PartSpec =>
      (key, index) => ({
        kind: "thinking" as const,
        key: `${key}:${index}`,
        text: `thought ${String(index)}`,
        redacted: false,
        final,
      });
    const reply = assistant([tool("source_read"), open(false), open(false)], "pending");
    const ended = (count: number): HelmMessage => ({
      ...reply,
      parts: reply.parts.map((part, index) =>
        part.kind === "thinking" && index <= count ? { ...part, final: true } : part,
      ),
    });
    let previous = turnActivity(handBuilt([go, reply], true));
    expect(previous[0]!.visiblyInProgress).toBe(true);
    for (const count of [1, 2]) {
      const messages = [go, ended(count)];
      const next = turnActivity(handBuilt(messages, true), previous);
      expect(next).toEqual(turnActivity(handBuilt(structuredClone(messages), true)));
      previous = next;
    }
    expect(previous[0]!.visiblyInProgress).toBe(false);
  });

  test("a streamed delta decodes no finished call again; the warm build equals a cold one", () => {
    // BUGS #6618: every delta re-created the live turn and decoded each finished call's result,
    // so a long turn cost the page work in its call count per streamed word.
    let reads = 0;
    const counted = (value: unknown): JsonValue =>
      new Proxy(value as object, {
        get(target, name, receiver) {
          reads += 1;
          return Reflect.get(target, name, receiver) as unknown;
        },
      }) as JsonValue;
    const countedCall =
      (spec: PartSpec, fields: Partial<HelmToolPart> = {}): PartSpec =>
      (key, index) => {
        const part = spec(key, index) as HelmToolPart;
        return { ...part, ...fields, result: counted(part.result) };
      };
    // A save, a failed call and a finished call holding a finished nested call.
    const nested: HelmNestedToolCall = {
      ...callOf("source_read", { result: counted(mcp("source_read", readResult(["src/b.tsx"]))) }),
      parentToolCallId: "outer",
    };
    const calls = [
      countedCall(edit("source_edit", "saved", { paths: ["src/a.tsx"] })),
      countedCall(edit("source_edit", "refused"), { status: "error" }),
      tool("codemode", { toolCallId: "outer", nestedCalls: [nested], result: { content: [] } }),
    ];
    const go = user("go");
    const done = assistant(calls, "toolUse");
    const streaming = (words: string): HelmMessage => assistant([text(words)], "toolUse");
    let previous = turnActivity(handBuilt([go, done, streaming("A")], true));
    expect(reads).toBeGreaterThan(0);
    for (const words of ["A b", "A b c", "A b c d"]) {
      const messages = [go, done, streaming(words)];
      const before = reads;
      const next = turnActivity(handBuilt(messages, true), previous);
      expect(reads).toBe(before);
      // Cold: the same messages as new objects decode afresh to the same turns.
      const fresh = JSON.parse(JSON.stringify(messages)) as HelmMessage[];
      expect(next).toEqual(turnActivity(handBuilt(fresh, true)));
      previous = next;
    }
    expect(previous[0]!.rows[0]!.view.label).toBe("Saved 1 file");
  });

  test("views building turns from one state share one build, which equals a cold build", () => {
    // BUGS #6621: Helm's transcript and its dock each built the turns from the same state on every
    // streamed delta, finishing the live turn twice.
    let state = streamingEdit();
    state = reduceHelm(state, pi({ type: "message_start", message: reply([], "pending") }));
    const transcript = turnActivity(inputOf(state));
    const dock = turnActivity(inputOf(state), transcript.slice(1));
    expect(dock).toBe(transcript);
    // Another open question is another input: built again.
    const asked = turnActivity({ ...inputOf(state), openQuestions: [question("call_edit")] });
    expect(asked).not.toBe(transcript);
    expect(asked[0]!.icon).toBe("question");
    expect(transcript).toEqual(turnActivity(coldInputOf(state)));
  });
});

// ---------------------------------------------------------------------------------------------
// Plans and automatic continuations
// ---------------------------------------------------------------------------------------------

const CONTINUATION_DETAILS = { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 };

describe("automatic continuations", () => {
  test("a continuation record starts its own turn; one that fails its decode does not", () => {
    const record = customRecord(CONTINUATION_DETAILS, HELM_CONTINUATION_CUSTOM_TYPE);
    const result = turns([user("go"), assistant([text("a")]), record, assistant([text("b")])]);
    expect(result).toHaveLength(2);
    expect(result[1]!.key).toBe(record.key);
    expect(result[1]!.firstBubble).toBeNull();
    expect(result[1]!.entries[0]).toMatchObject({ kind: "message", fold: false });
    for (const details of [
      { ...CONTINUATION_DETAILS, count: 4 },
      { ...CONTINUATION_DETAILS, triggerTurn: false },
      { ...CONTINUATION_DETAILS, kind: "compaction" },
    ]) {
      const malformed = customRecord(details, HELM_CONTINUATION_CUSTOM_TYPE);
      expect(
        turns([user("go"), assistant([text("a")]), malformed, assistant([text("b")])]),
      ).toHaveLength(1);
    }
  });

  test("a continuation's save does not resolve the person's turn's refusal", () => {
    const record = customRecord(CONTINUATION_DETAILS, HELM_CONTINUATION_CUSTOM_TYPE);
    const [person, continued] = turns([
      user("add a page"),
      assistant([
        edit("apply_patch", "refused", {
          diagnostics: [diagnostic("KST_TEST_A")],
          paths: ["src/a.tsx"],
        }),
      ]),
      record,
      assistant([edit("apply_patch", "saved", { paths: ["src/a.tsx"] })]),
    ]);
    expect(person!.rows[0]!.view.state).toBe("error");
    expect(person!.saved).toBe(false);
    expect(continued!.saved).toBe(true);
    expect(continued!.startedAt).toBe(record.timestamp);
  });

  test("the transcript words a record from its details alone", () => {
    const record = customRecord(
      { ...CONTINUATION_DETAILS, kind: "next-step", count: 2, limit: 2 },
      HELM_CONTINUATION_CUSTOM_TYPE,
    );
    expect(continuationRow(continuationDetails(record)!)).toBe(
      "Automatic continuation, 2 of 2. The agent stopped before the next step it named.",
    );
    expect(continuationRow(ownHelmContinuationDetailsV1(CONTINUATION_DETAILS))).toBe(
      "Automatic continuation, 1 of 3. The plan still had open tasks.",
    );
    expect(
      continuationRow(ownHelmContinuationDetailsV1({ ...CONTINUATION_DETAILS, kind: "home-page" })),
    ).toBe("Automatic continuation, 1 of 3. / still showed the starter page.");
    expect(
      continuationRow(
        ownHelmContinuationDetailsV1({ ...CONTINUATION_DETAILS, kind: "unfinished", limit: 2 }),
      ),
    ).toBe("Automatic continuation, 1 of 2. The agent said the request was not finished.");
    expect(
      continuationRow(
        ownHelmContinuationDetailsV1({ ...CONTINUATION_DETAILS, kind: "stopped-call", count: 2 }),
      ),
    ).toBe("Automatic continuation, 2 of 3. Karst stopped a garbled tool call.");
  });
});

// ---------------------------------------------------------------------------------------------
// The plan (`update_plan`)
// ---------------------------------------------------------------------------------------------

type Status = "pending" | "in_progress" | "completed";
const TASK_TEXTS = ["Add the schema", "Build the list page", "Add the form", "Check the page"];
const PLAN_TITLE = "Todo app";

function planTasks(statuses: readonly Status[]) {
  return statuses.map((status, index) => ({
    id: String(index),
    text: TASK_TEXTS[index] ?? `Task ${String(index + 1)}`,
    ...(index === 1 ? { activeText: "Building the list page" } : {}),
    status,
  }));
}

/** A completed `update_plan` call that set `statuses`, as the extension returns it. */
function planCall(statuses: readonly Status[], fields: ToolFields = {}): PartSpec {
  const tasks = planTasks(statuses);
  return tool("update_plan", {
    args: {
      title: PLAN_TITLE,
      todos: tasks.map((task) => ({ content: task.text, status: task.status })),
    },
    result: {
      content: [{ type: "text", text: "Plan updated." }],
      details: { revision: 2, title: PLAN_TITLE, tasks },
    } as never,
    ...fields,
  });
}

function save(path: string): PartSpec {
  return edit("source_edit", "saved", { paths: [path] });
}

describe("the plan", () => {
  test("0 to 4 of 4 across calls: the list follows the last call, and plan calls are no rows", () => {
    const messages: HelmMessage[] = [
      user("build a todo app"),
      assistant([planCall(["in_progress", "pending", "pending", "pending"])], "toolUse"),
    ];
    const progress: (readonly [number, number, string | undefined])[] = [];
    const read = (running: boolean) => {
      const turn = only(messages, { running });
      expect(turn.rows.map((row) => row.part.toolName)).not.toContain("update_plan");
      expect(
        turn.entries.some(
          (entry) => entry.kind === "row" && entry.row.part.toolName === "update_plan",
        ),
      ).toBe(false);
      progress.push([turn.plan!.done, turn.plan!.total, turn.plan!.active?.id]);
      return turn;
    };
    read(true);
    const statuses: Status[][] = [
      ["completed", "in_progress", "pending", "pending"],
      ["completed", "completed", "in_progress", "pending"],
      ["completed", "completed", "completed", "in_progress"],
    ];
    for (const [index, next] of statuses.entries()) {
      messages.push(assistant([save(`src/step${String(index)}.tsx`), planCall(next)], "toolUse"));
      read(true);
    }
    messages.push(
      assistant([planCall(["completed", "completed", "completed", "completed"])], "toolUse"),
      assistant([text("The todo app is ready.")]),
    );
    const done = read(false);
    expect(progress).toEqual([
      [0, 4, "0"],
      [1, 4, "1"],
      [2, 4, "2"],
      [3, 4, "3"],
      [4, 4, undefined],
    ]);
    expect(done.plan).toMatchObject({ carried: false });
    expect(done.plan!.items.every((item) => item.state === "done")).toBe(true);
    // Only the saves are rows: the step summary and the icon come from them, not from the plan.
    expect(labels(done)).toEqual(["Saved 1 file", "Saved 1 file", "Saved 1 file"]);
    expect(done.title).toBe("Saved 3 files");
    expect(done.icon).toBe("done");
    // A finished plan heads the card with its title; the step summary moves under it.
    expect(turnCardText(done)).toEqual({ title: PLAN_TITLE, subline: "Saved 3 files" });
  });

  test("an active task heads a live card by its active text; the live step stays the rows'", () => {
    const messages = [
      user("build it"),
      assistant([planCall(["completed", "in_progress", "pending"])], "toolUse"),
    ];
    const turn = only(messages, { running: true });
    expect(turn.plan!.active).toEqual({
      id: "1",
      label: "Building the list page",
      state: "active",
    });
    expect(turn.liveStep).toBe("Thinking…");
    expect(turn.hasContent).toBe(true);
    expect(turnCardText(turn)).toEqual({ title: "Building the list page", subline: "Thinking…" });
    expect(turn.icon).toBe("live");
    // A running row names the line under the header.
    const running = only(
      [
        ...messages,
        assistant(
          [tool("source_read", { status: "running", args: { paths: ["src/app.tsx"] } })],
          "toolUse",
        ),
      ],
      { running: true },
    );
    expect(turnCardText(running)).toEqual({
      title: "Building the list page",
      subline: running.liveStep,
    });
    expect(running.liveStep).not.toBe("Thinking…");
  });

  test("a live card between tasks heads with the plan's title", () => {
    const turn = only(
      [user("build it"), assistant([planCall(["completed", "pending"])], "toolUse")],
      { running: true },
    );
    expect(turn.plan!.active).toBeUndefined();
    expect(turnCardText(turn)!.title).toBe(PLAN_TITLE);
  });

  test("a stopped turn leaves its task in progress pending, never running, and unticked tasks unticked", () => {
    const turn = only([
      user("build it"),
      assistant([planCall(["completed", "in_progress", "pending"])], "toolUse"),
      assistant([], "aborted"),
    ]);
    expect(turn.live).toBe(false);
    expect(turn.plan!.items.map((item) => item.state)).toEqual(["done", "pending", "pending"]);
    expect(turn.plan!.items[1]!.label).toBe("Build the list page");
    expect(turn.plan).toMatchObject({ active: undefined, done: 1, total: 3 });
    expect(turn.liveStep).toBeNull();
    // The icon says the turn stopped; the header is the plan's title.
    expect(turn.icon).toBe("stopped");
    expect(turnCardText(turn)).toEqual({ title: PLAN_TITLE, subline: "Stopped" });
  });

  test("the card text: no plan, no task done, carried tasks, a failed turn", () => {
    const [plain, noneDone] = turns([
      user("rename it"),
      assistant([save("src/app.tsx")], "toolUse"),
      assistant([text("Renamed.")]),
      user("plan it"),
      assistant([planCall(["pending", "pending"])], "toolUse"),
      assistant([text("Planned.")]),
    ]);
    // No plan: the step summary is the title, and a turn with no summary has no card.
    expect(turnCardText(plain!)).toEqual({ title: "Saved 1 file", subline: null });
    expect(turnCardText(only([user("hi"), assistant([text("Hello.")])]))).toBeNull();
    // A plan with no task done is titled by its title too; with no rows there is no summary under it.
    expect(turnCardText(noneDone!)).toEqual({ title: PLAN_TITLE, subline: null });
    const carried = turns([
      user("build it"),
      assistant([planCall(["completed", "in_progress"])], "toolUse"),
      assistant([text("Which page?")]),
      user("the list"),
      assistant([read("src/app.tsx")], "toolUse"),
      assistant([text("Read it.")]),
    ])[1]!;
    expect(turnCardText(carried)).toEqual({ title: "Carried over", subline: "Read 1 file" });
    // A failed turn: the warning icon, whatever the plan ticked.
    const failed = only([
      user("build it"),
      assistant([planCall(["completed", "in_progress"])], "toolUse"),
      assistant([text("Done for now.")], "error", "provider failed"),
    ]);
    expect(failed.icon).toBe("warning");
    expect(turnCardText(failed)!.title).toBe(PLAN_TITLE);
  });

  test("a ticked plan never hides a refused save: the icon is the rows'", () => {
    const turn = only([
      user("build it"),
      assistant([planCall(["in_progress"])], "toolUse"),
      assistant(
        [edit("source_edit", "drafted", { diagnostics: [diagnostic("KST_PARSE_ERROR")] })],
        "toolUse",
      ),
      assistant([planCall(["completed"])], "toolUse"),
      assistant([text("Done.")]),
    ]);
    expect(turn.plan).toMatchObject({ done: 1, total: 1 });
    expect(turn.icon).toBe("warning");
    expect(turnCardText(turn)!.title).toBe(PLAN_TITLE);
  });

  test("a plan call whose result fails the decode, or that failed, stays an ordinary row", () => {
    const undecoded = planCall(["in_progress", "in_progress"]);
    const failed = tool("update_plan", {
      status: "error",
      args: { todos: [] },
      result: { content: [{ type: "text", text: "Validation failed" }] } as never,
    });
    const turn = only([
      user("go"),
      assistant([undecoded, failed], "toolUse"),
      assistant([text("ok")]),
    ]);
    expect(turn.rows.map((row) => row.part.toolName)).toEqual(["update_plan", "update_plan"]);
    expect(turn.plan).toBeNull();
    // While it runs, a plan call is no row either: its list shows once its result lands.
    const running = only(
      [
        user("go"),
        assistant([tool("update_plan", { status: "running", args: { todos: [] } })], "toolUse"),
      ],
      { running: true },
    );
    expect(running.rows).toEqual([]);
    expect(running.plan).toBeNull();
  });

  test("text before a closing plan update is still the final answer", () => {
    const turn = only([
      user("go"),
      assistant([planCall(["in_progress"])], "toolUse"),
      assistant([save("src/app.tsx")], "toolUse"),
      assistant([text("Saved the page."), planCall(["completed"])], "toolUse"),
      assistant([]),
    ]);
    expect(turn.finalAnswer?.part.text).toBe("Saved the page.");
    expect(turn.entries.some((entry) => entry.kind === "text")).toBe(false);
  });

  test("open tasks carry one turn into a turn that set no plan; finished tasks drop", () => {
    const result = turns([
      user("build it"),
      assistant([planCall(["completed", "in_progress", "pending"])], "toolUse"),
      assistant([text("Which page first?")]),
      user("the list page"),
      assistant([text("On it.")]),
      user("thanks"),
      assistant([text("You are welcome.")]),
    ]);
    expect(result).toHaveLength(3);
    const carried = result[1]!.plan!;
    expect(carried).toMatchObject({ carried: true, done: 0, total: 2 });
    expect(carried.key).toBe(`carried:${result[0]!.plan!.key.slice("plan:".length)}`);
    // The step left in progress shows as pending: this turn did not take it up.
    expect(carried.items).toEqual([
      { id: "1", label: "Build the list page", state: "pending" },
      { id: "2", label: "Add the form", state: "pending" },
    ]);
    // One turn only: the turn after a carried list shows none.
    expect(result[2]!.plan).toBeNull();
  });

  test("a turn's own plan replaces the carried tasks, and a finished plan carries nothing", () => {
    const result = turns([
      user("build it"),
      assistant([planCall(["completed", "in_progress"])], "toolUse"),
      assistant([text("Stopping here.")]),
      user("go on"),
      assistant([planCall(["completed", "completed"])], "toolUse"),
      assistant([text("Done.")]),
      user("and now?"),
      assistant([text("Nothing left.")]),
    ]);
    expect(result[1]!.plan).toMatchObject({ carried: false, done: 2, total: 2 });
    expect(result[2]!.plan).toBeNull();
  });

  test("the same plan from hydrated messages as from live events", () => {
    const tasks = planTasks(["completed", "in_progress", "pending"]);
    const args = {
      title: PLAN_TITLE,
      todos: tasks.map((task) => ({ content: task.text, status: task.status })),
    };
    const details = { revision: 2, title: PLAN_TITLE, tasks };
    const call = { type: "toolCall", id: "plan-1", name: "update_plan", arguments: args };
    const usage = {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const base = { api: "openai-responses", provider: "fake", model: "fake", usage };
    const userMessage = {
      role: "user",
      content: [{ type: "text", text: "build it" }],
      timestamp: 1,
    };
    const planning = {
      role: "assistant",
      content: [call],
      ...base,
      stopReason: "toolUse",
      timestamp: 2,
    };
    const content = [{ type: "text", text: "Plan updated: 1 of 3 done." }];
    const toolResult = {
      role: "toolResult",
      toolCallId: "plan-1",
      toolName: "update_plan",
      content,
      details,
      isError: false,
      timestamp: 3,
    };
    const answer = {
      role: "assistant",
      content: [{ type: "text", text: "Which page first?" }],
      ...base,
      stopReason: "stop",
      timestamp: 4,
    };
    const lines = [
      { type: "agent_start" },
      { type: "message_start", message: userMessage },
      { type: "message_end", message: userMessage },
      { type: "message_start", message: { ...planning, content: [] } },
      { type: "message_end", message: planning },
      { type: "tool_execution_start", toolCallId: "plan-1", toolName: "update_plan", args },
      {
        type: "tool_execution_end",
        toolCallId: "plan-1",
        toolName: "update_plan",
        result: { content, details },
        isError: false,
      },
      { type: "message_start", message: toolResult },
      { type: "message_end", message: toolResult },
      { type: "message_start", message: { ...answer, content: [] } },
      { type: "message_end", message: answer },
      { type: "agent_end", messages: [] },
    ];
    let live = initialHelmState;
    for (const line of lines) {
      const input = piLineInput(JSON.stringify(line));
      if (input !== null) live = reduceHelm(live, input);
    }
    const hydrated = reduceHelm(initialHelmState, {
      kind: "action",
      action: {
        type: "hydrate-messages",
        messages: [userMessage, planning, toolResult, answer] as never,
      },
    });
    const view = (state: HelmState) => {
      const [turn] = turns(state.messages);
      return { plan: turn!.plan, rows: turn!.rows.length, answer: turn!.finalAnswer?.part.text };
    };
    expect(view(live)).toEqual(view(hydrated));
    expect(view(live)).toMatchObject({
      rows: 0,
      answer: "Which page first?",
      // The turn ended normally: a step left in progress is not "Stopped".
      plan: { done: 1, total: 3 },
    });
  });
});
