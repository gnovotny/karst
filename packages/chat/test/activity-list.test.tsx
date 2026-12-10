// @vitest-environment jsdom
// The in-chat activity group: the turn layout, the fold, rows that stay mounted, the row's
// attributes and body, consent, and the summary card's elapsed time
// (`docs/specs/helm.md#panel-and-composer`). Case list: EmDash Build's
// `test/chat-activity-ui.test.tsx`, `chat-hierarchy-ui.test.tsx` and `build-details-ui.test.tsx`
// (port map section C, stage D), with Karst's rows and words.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render } from "@solidjs/web";
import { clock } from "@solidjs/signals";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ShimmerText } from "@karst/catalog";

import {
  createElapsedTime,
  ActivityCard,
  ActivityList,
  finishedTurnTime,
  formatDurationSeconds,
  IDLE_ROW_DELAY_MS,
  PreviewTypeErrorsContext,
  previewTypeErrorsNote,
  ReasoningBlock,
  ReasoningTimesContext,
  ReplayNotesContext,
  TextDisclosure,
  ToolRow,
  toolFamily,
  turnTimeLine,
  type LiveLineTurn,
  type ReasoningTimes,
} from "../src/activity-list";
import {
  toolRowView,
  turnActivity,
  type ActivityRow,
  type ActivityTurn,
} from "../src/activity-model";
import type { HelmPreviewTypeErrorsV1, HelmQuestion } from "../src/protocol";
import type { ReplayNotePart } from "../src/replay";
import { QuestionsContext, type HelmQuestions } from "../src/questions";
import type {
  HelmAssistantMessage,
  HelmMessage,
  HelmPart,
  HelmThinkingPart,
  HelmToolPart,
  HelmUserMessage,
} from "../src/state";
import {
  PanelHighlighterContext,
  type LineColourer,
  type LineState,
  type PanelHighlighter,
} from "../src/markdown";
import { DependencyChangesContext, type DependencyChanges } from "../src/dependency-changes";
import { carryStreamedArgs, streamedArgs, type LineLog } from "../src/streamed-args";
import { Transcript } from "../src/transcript";
import { colourLog, KEPT_LINES } from "../src/writer-stream";

// jsdom has no layout; the Technical details tabs scroll the selected tab into view.
Element.prototype.scrollIntoView ??= () => {};

/** Each case's render roots: disposed after it, so no timer of theirs fires once jsdom is gone. */
const mounted: (() => void)[] = [];

afterEach(() => {
  for (const dispose of mounted.splice(0)) dispose();
  vi.useRealTimers();
  document.body.replaceChildren();
});

/**
 * jsdom has no layout or ResizeObserver: stubs one and returns the call that reports `target`'s
 * size to every observer watching it. The caller unstubs.
 */
function stubResizeObserver(): (target: Element, width: number, height: number) => void {
  const observers: { targets: Set<Element>; callback: ResizeObserverCallback }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly targets = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) {
        observers.push(this);
      }
      observe(target: Element): void {
        this.targets.add(target);
      }
      unobserve(target: Element): void {
        this.targets.delete(target);
      }
      disconnect(): void {
        this.targets.clear();
      }
    },
  );
  return (target, width, height) => {
    for (const observer of observers)
      if (observer.targets.has(target))
        observer.callback(
          [
            { target, borderBoxSize: [{ inlineSize: width, blockSize: height }] },
          ] as unknown as ResizeObserverEntry[],
          observer as unknown as ResizeObserver,
        );
  };
}

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

let ordinal = 0;
const nextKey = (): string => `m${String((ordinal += 1))}`;

type PartSpec = (messageKey: string, index: number) => HelmPart;

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

function tool(
  toolCallId: string,
  toolName: string,
  fields: Partial<Omit<HelmToolPart, "kind" | "key" | "toolCallId" | "toolName">> = {},
): PartSpec {
  return (key, index) => ({
    kind: "tool",
    key: `${key}:${index}`,
    toolCallId,
    toolName,
    status: "completed",
    argsText: fields.args === undefined ? "" : JSON.stringify(fields.args),
    ...fields,
  });
}

function user(value: string, timestamp = 1000): HelmUserMessage {
  const key = nextKey();
  return { role: "user", key, timestamp, parts: [text(value)(key, 0)] };
}

function assistant(
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "stop",
): HelmAssistantMessage {
  const key = nextKey();
  return {
    role: "assistant",
    key,
    timestamp: 2000,
    parts: parts.map((spec, index) => spec(key, index)),
    provider: "test",
    model: "test",
    stopReason,
  };
}

function mcp(toolName: string, value: Record<string, unknown>): HelmToolPart["result"] {
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return {
    content,
    details: { mcpTool: toolName, result: { content, structuredContent: value } },
  } as never;
}

const hex = "0".repeat(32);
const basis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
};

function targetResult(
  status: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    revision: 1,
    target: { kind: "project" },
    basis,
    status,
    draft: { generation: 1, dirty: status !== "saved", invalidated: false },
    diagnostics: [],
    ...(status === "saved" ? { savedBasis: basis } : {}),
    ...extra,
  };
}

function edit(toolCallId: string, status: string, extra: Record<string, unknown> = {}): PartSpec {
  return tool(toolCallId, "apply_patch", {
    args: { patch: "*** Begin Patch\n*** Update File: src/app.tsx\n@@\n-a\n+b\n*** End Patch" },
    result: mcp("apply_patch", targetResult(status, extra)),
  });
}

function read(toolCallId: string, path: string): PartSpec {
  return tool(toolCallId, "source_read", {
    args: { selections: [{ path }] },
    result: mcp("source_read", {
      revision: 1,
      outcome: "read",
      target: { kind: "project" },
      basis,
      draftBasis: basis,
      draft: { generation: 1, dirty: false, invalidated: false },
      diagnostics: [],
      nextCursor: null,
      rows: [
        {
          path,
          contentHash: "h",
          startLine: 1,
          lineCount: 1,
          totalLines: 1,
          continues: false,
          text: "x",
        },
      ],
    }),
  });
}

const refusal = {
  diagnostics: [{ code: "KST_TEST_A", fault: "user", message: "KST_TEST_A: problem" }],
};

const misfit = {
  id: "enum/todo/status/archived",
  kind: "enum",
  entity: "todo",
  field: "status",
  value: "archived",
  rows: 3,
  options: [
    { action: "map-value", to: "done", rows: 3 },
    { action: "delete-rows", rows: 3 },
  ],
};

/** A save held for a misfit answer: it never folds and never resolves. */
function heldForMisfits(toolCallId: string): PartSpec {
  return edit(toolCallId, "confirmation-required", {
    confirmation: {
      operationId: `ati1_b3:${"1".repeat(32)}`,
      assessmentId: `aa2_b3:${"2".repeat(32)}`,
      reasons: [],
      misfits: [misfit],
    },
  });
}

/** The text a person reads: the light's copy over live text (`LiveTextShine`) is `aria-hidden`. */
function shown(element: Element | null | undefined): string | undefined {
  if (element === null || element === undefined) return undefined;
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
  return copy.textContent ?? "";
}

/** Renders and waits for the tree, which holds while its Markdown loads. */
async function mount(element: () => unknown): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  mounted.push(render(element as never, host));
  await vi.waitFor(() => {
    flush();
    expect(host.childElementCount).toBeGreaterThan(0);
    expect(
      host.querySelector("[data-markdown-state]:not([data-markdown-state='ready'])"),
    ).toBeNull();
  });
  return host;
}

function rowOf(part: HelmToolPart, open = true): ActivityRow {
  return {
    toolCallId: part.toolCallId,
    part,
    view: toolRowView(part, { live: false }),
    open,
    stream: null,
    question: false,
    input: false,
    nested: [],
  };
}

function partOf(spec: PartSpec): HelmToolPart {
  return spec("m0", 0) as HelmToolPart;
}

function openTechnicalDetails(host: HTMLElement): void {
  [...host.querySelectorAll<HTMLButtonElement>("[data-helm-technical] button")]
    .find((button) => button.textContent === "Technical details")!
    .click();
  flush();
}

function shikiLike(source: string): string {
  const lines = source
    .split("\n")
    .map(
      (line) =>
        `<span class="line"><span data-token="" style="--shiki-light:#d73a49">${line}</span></span>`,
    );
  return `<pre class="shiki" style="--shiki-light:#111111"><code>${lines.join("\n")}</code></pre>`;
}

const visible = (element: Element): boolean => element.closest("[hidden]") === null;
/** The activity panel is the only scroller: no body, file or text block in a row scrolls itself. */
const SCROLLERS =
  "[class*='overflow-auto'], [class*='overflow-x-auto'], [class*='overflow-y-auto']";

/** jsdom lays nothing out: every element reports this content and box height until restored. */
function stubOverflow(scrollHeight: number, clientHeight: number): () => void {
  const proto = HTMLElement.prototype;
  const saved = ["scrollHeight", "clientHeight"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(proto, key)] as const,
  );
  Object.defineProperty(proto, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined) delete (proto as unknown as Record<string, unknown>)[key];
      else Object.defineProperty(proto, key, descriptor);
    }
  };
}

// ---------------------------------------------------------------------------------------------
// The turn
// ---------------------------------------------------------------------------------------------

describe("the in-chat group", () => {
  test("a turn reads: first bubble, card, open rows and continuing bubbles in order, then the answer", async () => {
    const messages: HelmMessage[] = [
      user("add a due date"),
      assistant([read("r1", "src/app.tsx"), edit("e1", "refused", refusal)], "toolUse"),
      user("and keep it short"),
      assistant([text("The Tasks page now has a due date.")]),
    ];
    const host = await mount(() => <Transcript messages={messages} />);
    const turn = host.querySelector("[data-activity-turn]")!;
    const shown = [
      ...turn.querySelectorAll(
        "[data-helm-message='user'], [data-activity-card], [data-helm-tool], [data-helm-final-answer]",
      ),
    ]
      .filter(visible)
      .map((element) =>
        element.hasAttribute("data-helm-tool")
          ? `row ${element.getAttribute("data-tool-call-id")}`
          : element.hasAttribute("data-activity-card")
            ? "card"
            : element.hasAttribute("data-helm-final-answer")
              ? `answer ${element.textContent?.trim()}`
              : `bubble ${element.textContent?.trim()}`,
      );
    expect(shown).toEqual([
      "bubble add a due date",
      "card",
      "row e1",
      "bubble and keep it short",
      "answer The Tasks page now has a due date.",
    ]);
    expect(turn.querySelector("[data-activity-card]")?.textContent).toContain(
      "Refused: KST_TEST_A, read 1 file",
    );
  });

  test("a turn of 80 tool rows mounts in a few reactive rounds (BUGS #1612)", async () => {
    // Each row's Collapsible.Content holds an onSettled; run one per round, 80 rows plus page
    // start passed the 100-round settling cap.
    const start = clock;
    await mount(() => (
      <Transcript
        messages={[
          user("go"),
          assistant(Array.from({ length: 80 }, (_, i) => read(`r${i}`, `src/f${i}.tsx`))),
        ]}
      />
    ));
    expect(clock - start).toBeLessThanOrEqual(5);
  });

  test("the fold hides only rows that are not open; Steps shows every row on the rail", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([read("r1", "src/a.tsx"), edit("e1", "refused", refusal), edit("s1", "saved")]),
    ];
    const host = await mount(() => <Transcript messages={messages} />);
    const row = (id: string) => host.querySelector(`[data-tool-call-id='${id}']`)!;
    expect([visible(row("r1")), visible(row("e1")), visible(row("s1"))]).toEqual([
      false,
      true,
      false,
    ]);
    expect(host.querySelector("[data-activity-list]")?.hasAttribute("data-rail")).toBe(false);
    // Only the always-mounted live line, hidden with the folded list, has a marker.
    expect(host.querySelector("[data-activity-entry] .build-details-marker")).toBeNull();

    const button = host.querySelector<HTMLButtonElement>("[data-activity-view]")!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    flush();
    expect([visible(row("r1")), visible(row("e1")), visible(row("s1"))]).toEqual([
      true,
      true,
      true,
    ]);
    expect(host.querySelector("[data-activity-list]")?.hasAttribute("data-rail")).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    // Markers by Karst's tool family (`t/bd:1438`).
    expect(
      [...host.querySelectorAll("[data-activity-entry] .build-details-marker")].map((marker) =>
        marker.getAttribute("data-activity-icon"),
      ),
    ).toEqual(["read", "edit", "edit"]);
  });

  test("a question's step has the asking icon, apart from the waiting question's mark", () => {
    expect(
      ["ask_questions", "await_program", "source_read", "unknown_tool"].map(toolFamily),
    ).toEqual(["ask", "ask", "read", "other"]);
  });

  test("a turn with nothing to title has no card, and folds nothing", async () => {
    const messages: HelmMessage[] = [user("hello"), assistant([text("Hi there.")])];
    const host = await mount(() => <Transcript messages={messages} />);
    expect(host.querySelector("[data-activity-card]")).toBeNull();
    expect(host.querySelector("[data-helm-final-answer]")?.textContent?.trim()).toBe("Hi there.");
  });

  test("a stop note follows the partial answer it cut", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([edit("s1", "saved"), text("Half an answer")], "aborted"),
    ];
    const host = await mount(() => <Transcript messages={messages} />);
    const answer = host.querySelector("[data-helm-final-answer]")!;
    const note = host.querySelector("[data-helm-stop-note='aborted']")!;
    expect(note.textContent).toBe("Stopped");
    expect(visible(note)).toBe(true);
    expect(answer.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("an empty chat shows the host's empty state, and none without one", async () => {
    const host = await mount(() => (
      <Transcript messages={[]} empty={() => <p>Say what to build.</p>} />
    ));
    expect(host.querySelector("[data-helm-empty-chat]")?.textContent).toBe("Say what to build.");
    const host2 = document.createElement("div");
    document.body.append(host2);
    mounted.push(render(() => <Transcript messages={[]} />, host2));
    flush();
    expect(host2.querySelector("[data-helm-empty-chat]")).toBeNull();
  });

  test("Steps controls the list it expands", async () => {
    const messages: HelmMessage[] = [user("go"), assistant([edit("s1", "saved")])];
    const host = await mount(() => <Transcript messages={messages} />);
    const controls = host.querySelector("[data-activity-view]")?.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(host.querySelector("[data-activity-list]")?.id).toBe(controls);
  });

  test("focus inside an entry that folds away moves to Steps", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([read("r1", "src/a.tsx"), edit("s1", "saved")]),
    ];
    const host = await mount(() => <Transcript messages={messages} />);
    const view = host.querySelector<HTMLButtonElement>("[data-activity-view]")!;
    view.click();
    flush();
    const trigger = host.querySelector<HTMLButtonElement>("[data-tool-call-id='r1'] button")!;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    // The list folds while the row's trigger holds the focus (the card's button is the host's way back).
    view.click();
    flush();
    expect(visible(trigger)).toBe(false);
    expect(document.activeElement).toBe(view);
  });

  // `t/ch:275`, `t/bd:2543`: identity and open state hold while rows arrive and earlier ones go.
  test("an expanded row keeps its element and open state while rows arrive and earlier entries go", async () => {
    const first = user("go", Date.now());
    const note = assistant([text("First note.")], "toolUse");
    const reads = assistant([read("r1", "src/a.tsx"), read("r2", "src/b.tsx")], "toolUse");
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([first, note, reads]);
    const host = await mount(() => <Transcript messages={messages()} running />);
    host.querySelector<HTMLButtonElement>("[data-activity-view]")!.click();
    flush();
    const row = host.querySelector("[data-tool-call-id='r2']")!;
    const trigger = row.querySelector<HTMLButtonElement>("button")!;
    trigger.click();
    flush();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    setMessages([first, note, reads, assistant([read("r3", "src/c.tsx")], "toolUse")]);
    flush();
    expect(host.querySelector("[data-tool-call-id='r2']")).toBe(row);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    // Technical details stay closed until asked for.
    expect(row.querySelector("[data-helm-detail='Input']")).toBeNull();
    expect(host.querySelector("[data-tool-call-id='r3']")).not.toBeNull();

    setMessages([first, reads, assistant([read("r3", "src/c.tsx")], "toolUse")]);
    flush();
    expect(host.querySelector("[data-tool-call-id='r2']")).toBe(row);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  test("an open row stays mounted, with its answer in progress, across agent_settled", async () => {
    const first = user("rename the status", Date.now());
    const held = assistant([heldForMisfits("c1")], "toolUse");
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([first, held]);
    const [running, setRunning] = createSignal(true);
    const host = await mount(() => <Transcript messages={messages()} running={running()} />);
    const row = host.querySelector("[data-tool-call-id='c1']")!;
    expect(row.hasAttribute("data-expanded")).toBe(true);
    expect(visible(row)).toBe(true);
    const choice = host.querySelector<HTMLInputElement>("[data-helm-misfit] input[type='radio']")!;
    choice.click();
    flush();
    expect(choice.checked).toBe(true);

    // The turn settles: a new state object, the same call.
    setMessages([first, { ...held }]);
    setRunning(false);
    flush();
    expect(host.querySelector("[data-tool-call-id='c1']")).toBe(row);
    expect(host.querySelector("[data-helm-misfit] input[type='radio']")).toBe(choice);
    expect(choice.checked).toBe(true);
    expect(row.hasAttribute("data-expanded")).toBe(true);
  });

  test("rows present when the list mounted do not fade in; later ones do", async () => {
    const first = user("go", Date.now());
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([
      first,
      assistant([edit("e1", "refused", refusal)], "toolUse"),
    ]);
    const host = await mount(() => <Transcript messages={messages()} running />);
    const step = (id: string) =>
      host.querySelector(`[data-tool-call-id='${id}']`)!.closest("[data-activity-entry]")!;
    expect(step("e1").classList.contains("timeline-row-in")).toBe(false);
    setMessages([...messages(), assistant([edit("b1", "refused", refusal)], "toolUse")]);
    flush();
    expect(step("b1").classList.contains("timeline-row-in")).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------------------------

describe("a tool row", () => {
  test("data-expanded is present only while expanded, and the trigger toggles it", async () => {
    const host = await mount(() => (
      <ToolRow row={rowOf(partOf(read("r1", "src/app.tsx")), false)} consent />
    ));
    const row = host.querySelector("[data-tool-state]")!;
    expect(row.hasAttribute("data-expanded")).toBe(false);
    expect(row.getAttribute("data-tool-state")).toBe("complete");
    host.querySelector<HTMLButtonElement>("button")!.click();
    flush();
    expect(row.hasAttribute("data-expanded")).toBe(true);
    expect(host.querySelector("[data-helm-observation='read']")).not.toBeNull();
  });

  test("a mounted row follows its call from running to done: state, status, label and expand", async () => {
    const done = partOf(read("r1", "src/app.tsx"));
    const running: HelmToolPart = { ...done, status: "running", result: undefined };
    const [row, setRow] = createSignal<ActivityRow>({
      ...rowOf(running, false),
      view: toolRowView(running, { live: true }),
    });
    const host = await mount(() => <ToolRow row={row()} consent />);
    const root = host.querySelector("[data-tool-state]")!;
    const shown = () => ({
      state: root.getAttribute("data-tool-state"),
      status: root.getAttribute("data-status"),
      label: host.querySelector("[data-tool-state] button")?.getAttribute("aria-label") ?? null,
    });
    const before = shown();
    expect(before.state).toBe("running");
    expect(before.status).toBe("running");
    setRow(rowOf(done, false));
    flush();
    const after = shown();
    expect(after).toEqual({
      state: "complete",
      status: "completed",
      label: expect.stringContaining("src/app.tsx"),
    });
    // The finished row opens to its result.
    host.querySelector<HTMLButtonElement>("[data-tool-state] button")!.click();
    flush();
    expect(root.hasAttribute("data-expanded")).toBe(true);
    expect(host.querySelector("[data-helm-observation='read']")).not.toBeNull();
  });

  // `t/ca:371`. Keyboard activation is the native button's: jsdom does not synthesize a click
  // from Enter, so this checks the trigger is a native button and toggles on each activation.
  test("the trigger is a native button that toggles the row repeatedly", async () => {
    const host = await mount(() => (
      <ToolRow row={rowOf(partOf(read("r1", "src/app.tsx")), false)} consent />
    ));
    const trigger = host.querySelector<HTMLButtonElement>("[data-tool-state] button")!;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.type).toBe("button");
    const states: (string | null)[] = [];
    for (let press = 0; press < 3; press += 1) {
      trigger.click();
      flush();
      states.push(trigger.getAttribute("aria-expanded"));
    }
    expect(states).toEqual(["true", "false", "true"]);
    expect(host.querySelector("[data-helm-technical]")).not.toBeNull();
  });

  test("an ended app_act lists its steps when opened", async () => {
    const acted = partOf(
      tool("a1", "app_act", {
        args: { snapshotId: "page_1", steps: [{ kind: "click", t: 7 }, { kind: "back" }] },
        result: mcp("app_act", {
          outcome: "ok",
          ended: "completed",
          from: "/tasks",
          page: { snapshotId: "page_2", route: "/tasks", title: "Tasks" },
          steps: [
            { kind: "click", target: "Save", outcome: "ok" },
            { kind: "back", outcome: "ok" },
          ],
        }),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(acted)} consent />);
    const items = [...host.querySelectorAll("[data-helm-app-steps] li")].map(
      (item) => item.textContent,
    );
    expect(items).toEqual(['Click "Save": done', "Back: done"]);
  });

  test("a held dependency change offers Review and watches its ending while mounted", async () => {
    const held = partOf(
      tool("d1", "dependency_add", {
        args: { name: "zod" },
        result: mcp("dependency_add", {
          revision: 2,
          outcome: "confirmation-required",
          changeId: "dep1_b3:1",
          origin: "add",
          dependencyIdentity: null,
          acceptedRevisionId: null,
          newPackages: [{ name: "zod", versions: ["3.23.8"], maintainers: [] }],
          changed: [],
          warnings: [],
          diagnostics: [],
        }),
      }),
    );
    const watched: string[] = [];
    const released: string[] = [];
    const reviewed: string[] = [];
    const changes: DependencyChanges = {
      endings: () => new Map(),
      watch: (changeId) => {
        watched.push(changeId);
        return () => released.push(changeId);
      },
      review: (changeId) => reviewed.push(changeId),
    };
    const [shown, setShown] = createSignal(true);
    const host = await mount(() => (
      <DependencyChangesContext value={changes}>
        {shown() ? <ToolRow row={rowOf(held)} consent /> : <p>gone</p>}
      </DependencyChangesContext>
    ));
    expect(host.querySelector("[data-helm-tool-label]")?.textContent).toBe(
      "Asked to confirm 1 new package",
    );
    host.querySelector<HTMLButtonElement>("[data-helm-action='review-dependency-change']")!.click();
    expect(reviewed).toEqual(["dep1_b3:1"]);
    expect(watched).toEqual(["dep1_b3:1"]);
    setShown(false);
    flush();
    expect(released).toEqual(["dep1_b3:1"]);
    // Without the context the step offers nothing.
    const bare = await mount(() => <ToolRow row={rowOf(held)} consent />);
    expect(bare.querySelector("[data-helm-action='review-dependency-change']")).toBeNull();
  });

  test("an open row with nothing to expand reads as not expanded", async () => {
    const bare = partOf(tool("x1", "resolve_target", { status: "running" }));
    const host = await mount(() => (
      <ToolRow row={{ ...rowOf(bare), view: toolRowView(bare) }} consent />
    ));
    expect(host.querySelector("[data-tool-state]")?.hasAttribute("data-expanded")).toBe(false);
    expect(host.querySelector("[data-tool-state] button")).toBeNull();
  });

  test("a result that does not decode opens its Technical details", async () => {
    const unreadable = partOf(
      tool("p1", "apply_patch", {
        args: { patch: "" },
        result: mcp("apply_patch", { outcome: "?" }),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(unreadable)} consent />);
    expect(host.querySelector("[data-helm-detail='Result']")?.textContent).toContain(
      '"outcome": "?"',
    );
    const decoded = await mount(() => <ToolRow row={rowOf(partOf(edit("s1", "saved")))} consent />);
    expect(decoded.querySelector("[data-helm-detail='Result']")).toBeNull();
  });

  test("a tool error Pi recorded with empty details shows its text as the result", async () => {
    const thrown = partOf(
      tool("t1", "resolve_target", {
        status: "error",
        result: {
          content: [{ type: "text", text: "pi-mcp-bridge: tool-call-failed: lost" }],
          details: {},
        },
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(thrown)} consent />);
    expect(host.querySelector("[data-helm-detail='Result']")?.textContent).toContain(
      "tool-call-failed: lost",
    );
  });

  // `t/ca:438`, `t/ca:518`: the recorded replacement, never an invented full-file diff; a file
  // type with no highlighter stays plain.
  test("a requested replacement shows its Before and After as recorded", async () => {
    const part = partOf(
      tool("e1", "source_edit", {
        args: {
          files: [
            {
              path: "src/card.unknown",
              kind: "replace",
              replacements: [{ oldText: "old value", newText: "new value" }],
            },
          ],
        },
        result: mcp("source_edit", targetResult("saved", { paths: ["src/card.unknown"] })),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const block = (label: string) =>
      [...host.querySelectorAll("[data-helm-request-replacement] [data-slot='code-block']")].find(
        (element) => element.textContent?.includes(label),
      )!;
    const rows = (label: string) =>
      [...block(label).querySelectorAll("code > span")].map(
        (row) => `${row.getAttribute("data-mark")} ${row.lastElementChild?.textContent ?? ""}`,
      );
    expect(rows("Before")).toEqual(["remove old value"]);
    expect(rows("After")).toEqual(["add new value"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.querySelector("pre.shiki")).toBeNull();
  });

  // `t/ca:465`, `t/ca:486`: a whole-file write is its content, not a diff, and markup is text.
  test("a whole-file write shows its file content unmarked, with markup as text", async () => {
    const part = partOf(
      tool("w1", "source_edit", {
        args: {
          files: [
            { path: "src/card.tsx", kind: "write", source: "export const C = () => <h1>Hi</h1>;" },
          ],
        },
        result: mcp("source_edit", targetResult("saved", { paths: ["src/card.tsx"] })),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const write = host.querySelector("[data-helm-request-replacement='src/card.tsx']")!;
    expect(write.textContent).toContain("File content");
    expect(write.textContent).not.toContain("Before");
    expect(write.querySelector("[data-mark]")).toBeNull();
    expect(write.querySelector("code")?.textContent).toContain("<h1>Hi</h1>");
    expect(host.querySelector("h1")).toBeNull();
  });

  test("a write that saved several files lists them closed; a file opens to its preview", async () => {
    const part = partOf(
      tool("w2", "source_edit", {
        args: {
          files: [
            { path: "src/a.ts", kind: "write", source: "a1\na2" },
            {
              path: "src/b.ts",
              kind: "replace",
              replacements: [
                { oldText: "x", newText: "y\nz" },
                { oldText: "p", newText: "q" },
              ],
            },
            { path: "src/c.ts", kind: "delete" },
          ],
        },
        result: mcp(
          "source_edit",
          targetResult("saved", {
            paths: ["src/a.ts", "src/b.ts", "src/c.ts"],
          }),
        ),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const items = [...host.querySelectorAll("[data-helm-file-list] > li")];
    expect(
      items.map((item) => [
        item.getAttribute("data-helm-file"),
        item.querySelector("[data-helm-file-summary]")?.textContent,
      ]),
    ).toEqual([
      ["src/a.ts", "Written · 2 lines"],
      ["src/b.ts", "Edited · +3 −2"],
      ["src/c.ts", "Deleted"],
    ]);
    expect(host.querySelector("[data-slot='code-block']")).toBeNull();
    const toggle = items[1]!.querySelector<HTMLButtonElement>("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    flush();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const blocks = [...items[1]!.querySelectorAll("[data-slot='code-block']")];
    // Before and After for each replacement; the row already names the path, so no header repeats it.
    expect(blocks).toHaveLength(4);
    expect(items[1]!.querySelector("[data-slot='code-block'] span[title]")).toBeNull();
    expect(items[0]!.querySelector("[data-slot='code-block']")).toBeNull();
  });

  test("saved module diffs for several files list them closed, with their change counts", async () => {
    const part = partOf(
      edit("s1", "saved", {
        paths: ["src/app.tsx", "src/new.tsx"],
        modules: [
          {
            path: "src/app.tsx",
            change: "spliced",
            lineCount: 3,
            changedLines: [[2, 2]],
            diff: "@@\n-old\n+new\n+more\n",
          },
          {
            path: "src/new.tsx",
            change: "created",
            lineCount: 1,
            text: "export {};\n",
          },
        ],
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const items = [...host.querySelectorAll("[data-helm-file-list] > li")];
    expect(
      items.map((item) => item.querySelector("[data-helm-file-summary]")?.textContent),
    ).toEqual(["Changed · +2 −1", "Created · 1 line"]);
    items[0]!.querySelector<HTMLButtonElement>("button")!.click();
    flush();
    const module = host.querySelector("[data-helm-module-change='src/app.tsx']")!;
    expect(module.querySelector("[data-mark='add']")?.textContent).toContain("new");
  });

  test("a long file previews its first lines and wraps, inside a row with no scroller of its own", async () => {
    const source = Array.from({ length: 40 }, (_, line) => `line ${line} ${"x".repeat(200)}`);
    const part = partOf(
      tool("w3", "source_edit", {
        args: {
          files: [{ path: "src/long.ts", kind: "write", source: source.join("\n") }],
        },
        result: mcp("source_edit", targetResult("saved", { paths: ["src/long.ts"] })),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const block = host.querySelector("[data-helm-request-replacement='src/long.ts']")!;
    expect(block.querySelectorAll("code > span")).toHaveLength(15);
    expect(block.querySelector("button[data-code-preview]")?.textContent).toBe("Show all 40 lines");
    expect(block.querySelector("pre")!.className).not.toContain("w-max");
    expect(host.querySelectorAll(SCROLLERS)).toHaveLength(0);
    expect(host.querySelectorAll("[class*='max-h-']")).toHaveLength(0);
  });

  test("an opened text disclosure clamps long text and grows in place, never scrolling", async () => {
    const short = await mount(() => <TextDisclosure label="Details" text="one line" />);
    short.querySelector<HTMLButtonElement>("button")!.click();
    flush();
    expect(short.querySelector("button[data-show-more]")).toBeNull();
    const restore = stubOverflow(400, 256);
    try {
      const host = await mount(() => <TextDisclosure label="Details" text={"line\n".repeat(80)} />);
      host.querySelector<HTMLButtonElement>("button")!.click();
      flush();
      expect(host.querySelectorAll(SCROLLERS)).toHaveLength(0);
      const more = host.querySelector<HTMLButtonElement>("button[data-show-more]")!;
      expect(more.getAttribute("aria-expanded")).toBe("false");
      more.click();
      flush();
      expect(more.getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector("[data-show-more-box]")!.className).not.toContain("max-h-");
    } finally {
      restore();
    }
  });

  describe("an app call's sentence", () => {
    const app = (toolName: string, route: string, intent?: string, ended = "completed") =>
      partOf(
        tool("o1", toolName, {
          args: intent === undefined ? {} : { intent },
          result: mcp(toolName, {
            outcome: "ok",
            ended,
            from: "/elsewhere",
            page: { route },
          }),
        }),
      );
    const row = async (part: HelmToolPart) => {
      const host = await mount(() => <ToolRow row={rowOf(part, false)} consent />);
      const label = host.querySelector("[data-helm-tool-label]")!;
      return { host, label, badge: host.querySelector("[data-helm-tool-badge]")! };
    };

    test("is the intent, then the route as a chip of its own", async () => {
      // The intent names a route too: the chip is the route the call ended on, the last one.
      const { label, badge } = await row(app("app_act", "/", "Open /settings and go back"));
      expect(label.textContent).toBe("Open /settings and go back");
      expect(badge.textContent).toBe("/");
      // The chip follows the sentence and is not cut with it.
      expect(label.contains(badge)).toBe(false);
      expect(label.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    });

    test("without an intent keeps its words; how it ended follows the chip", async () => {
      const { label, badge } = await row(app("app_observe", "/tasks"));
      expect(label.textContent).toBe("Observed route");
      expect(badge.textContent).toBe("/tasks");
      const replaced = await row(app("app_observe", "/tasks", "Check", "document-replaced"));
      expect(replaced.label.textContent).toBe("Check");
      expect(replaced.badge.nextElementSibling?.textContent).toBe("page replaced");
    });

    test("the chip links to the route and is not inside the row's trigger", async () => {
      const { host, badge } = await row(app("app_observe", "/tasks?done=1", "Check the list"));
      expect(badge.tagName).toBe("A");
      expect(badge.getAttribute("href")).toBe("/tasks?done=1");
      expect(badge.closest("button")).toBeNull();
      // The trigger still opens the row, named by the whole sentence.
      const trigger = host.querySelector<HTMLButtonElement>("button[aria-label]")!;
      expect(trigger.getAttribute("aria-label")).toBe("Check the list on /tasks?done=1");
      trigger.click();
      flush();
      expect(host.querySelector("[data-tool-state]")!.getAttribute("data-expanded")).not.toBeNull();
    });

    test("a plain click asks the app's Router; without one the browser follows the link", async () => {
      const { badge } = await row(app("app_observe", "/tasks", "Check the list"));
      const asked: string[] = [];
      const router = (event: Event) => {
        asked.push((event as CustomEvent<{ path: string }>).detail.path);
        event.preventDefault();
      };
      document.addEventListener("host:navigate", router);
      try {
        const taken = new MouseEvent("click", { bubbles: true, cancelable: true });
        badge.dispatchEvent(taken);
        expect(asked).toEqual(["/tasks"]);
        expect(taken.defaultPrevented).toBe(true);
        // A modified click is the browser's: a new tab.
        const modified = new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        });
        const seen = vi.fn((event: Event) => event.preventDefault());
        document.addEventListener("click", seen, { once: true });
        badge.dispatchEvent(modified);
        expect(asked).toEqual(["/tasks"]);
        expect(seen).toHaveBeenCalledOnce();
      } finally {
        document.removeEventListener("host:navigate", router);
      }
      // No Router: the chip leaves the click to the browser.
      const left = vi.fn((event: Event) => {
        expect(event.defaultPrevented).toBe(false);
        event.preventDefault();
      });
      document.addEventListener("click", left, { once: true });
      badge.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      expect(left).toHaveBeenCalledOnce();
    });

    test("a long route is cut in the chip and whole in its title and link", async () => {
      const long = `/search?q=${"a".repeat(120)}`;
      const { badge } = await row(app("app_observe", long, "Search"));
      expect(badge.textContent).toBe(`${long.slice(0, 79)}…`);
      expect(badge.getAttribute("title")).toBe(long);
      expect(badge.getAttribute("href")).toBe(long);
      expect(badge.className).toContain("max-w-");
    });

    test.each(["//evil.example/x", "/\\evil.example/x", "javascript:alert(1)"])(
      "a route that is not an app path is shown, never linked: %s",
      async (route) => {
        const { host, badge } = await row(app("app_observe", route, "Check"));
        expect(badge.tagName).toBe("SPAN");
        expect(host.querySelector("a")).toBeNull();
      },
    );
  });

  test("the trigger names the full path; a sentence without it carries a path chip", async () => {
    const saved = partOf(edit("s1", "saved", { paths: ["src/routes/app.tsx"] }));
    const host = await mount(() => <ToolRow row={rowOf(saved, false)} consent />);
    const trigger = host.querySelector("button")!;
    expect(trigger.getAttribute("aria-label")).toBe("Saved 1 file, src/routes/app.tsx");
    // The sentence counts the file, so no chip names it.
    expect(host.querySelector(".font-mono")).toBeNull();
    const refused = partOf(edit("e1", "refused", { ...refusal, paths: ["src/a.tsx"] }));
    const other = await mount(() => <ToolRow row={rowOf(refused)} consent />);
    const chip = other.querySelector("span[title='src/a.tsx']");
    expect(chip?.textContent).toBe("a.tsx");
    expect(other.querySelector("[data-tool-state]")?.getAttribute("data-tool-state")).toBe("error");
  });

  test("a running row opens to its input and partial result", async () => {
    const running = partOf(
      tool("b1", "bash", { status: "running", args: { script: "sleep 9" }, partialResult: "tick" }),
    );
    const row: ActivityRow = { ...rowOf(running, false), view: toolRowView(running) };
    const host = await mount(() => <ToolRow row={row} consent />);
    expect(host.querySelector("[data-tool-state]")?.getAttribute("data-tool-state")).toBe(
      "running",
    );
    expect(shown(host.querySelector("[data-shine]"))).toBe("Running a script\u2026");
    host.querySelector<HTMLButtonElement>("button")!.click();
    flush();
    host.querySelector<HTMLButtonElement>("[data-helm-technical] button")!.click();
    flush();
    // The dialog portals to the body: Input first, the partial result on its own tab.
    const dialog = document.querySelector("[data-helm-technical-dialog='b1']")!;
    expect(dialog.querySelector("[data-helm-detail='Input']")?.textContent).toContain("sleep 9");
    const output = [...dialog.querySelectorAll<HTMLElement>("[role='tab']")].find(
      (tab) => tab.textContent === "Partial result",
    )!;
    output.click();
    flush();
    expect(dialog.querySelector("[data-helm-detail='Partial result']")?.textContent).toContain(
      "tick",
    );
  });

  test("Technical details cut long text at 20,000 characters and say so", async () => {
    const long = partOf(tool("x1", "template_search", { args: { query: "q".repeat(50_000) } }));
    const host = await mount(() => <ToolRow row={rowOf(long)} consent />);
    host.querySelector<HTMLButtonElement>("[data-helm-technical] button")!.click();
    flush();
    const input = document.querySelector(
      "[data-helm-technical-dialog='x1'] [data-helm-detail='Input']",
    )!;
    expect(input.querySelector("code")?.textContent?.length).toBeLessThanOrEqual(20_000);
    expect(input.textContent).toContain("Showing the first 20,000 characters");
    // A long line wraps in the dialog; it does not scroll sideways.
    expect(input.querySelector("[class*='whitespace-pre-wrap']")).not.toBeNull();
    expect(input.querySelector("[class~='whitespace-pre']")).toBeNull();
  });

  test("the Technical details dialog keeps the largest size it has reached", async () => {
    const resize = stubResizeObserver();
    try {
      const part = partOf(tool("g1", "template_search", { args: { query: "q" } }));
      const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
      host.querySelector<HTMLButtonElement>("[data-helm-technical] button")!.click();
      flush();
      const dialog = document.querySelector<HTMLElement>("[data-helm-technical-dialog='g1']")!;
      const kept = (): string[] => [
        dialog.style.getPropertyValue("--chat-kept-width"),
        dialog.style.getPropertyValue("--chat-kept-height"),
      ];
      resize(dialog, 700, 300);
      expect(kept()).toEqual(["700px", "300px"]);
      // The other tab needs less: nothing shrinks.
      resize(dialog, 700, 300);
      resize(dialog, 680, 200);
      expect(kept()).toEqual(["700px", "300px"]);
      // Each side grows by itself.
      resize(dialog, 690, 520);
      expect(kept()).toEqual(["700px", "520px"]);
      expect(dialog.className).toContain("min-w-[min(100%,max(42rem,var(--chat-kept-width,0px)))]");
      expect(dialog.className).toContain(
        "min-h-[min(calc(100dvh-44px),var(--chat-kept-height,0px))]",
      );
      // A reopened dialog starts from its content, and the closed one is watched no more.
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      await vi.waitFor(() => {
        flush();
        expect(document.querySelector("[data-helm-technical-dialog='g1']")).toBeNull();
      });
      host.querySelector<HTMLButtonElement>("[data-helm-technical] button")!.click();
      flush();
      const reopened = document.querySelector<HTMLElement>("[data-helm-technical-dialog='g1']")!;
      expect(reopened).not.toBe(dialog);
      expect(reopened.style.getPropertyValue("--chat-kept-width")).toBe("");
      resize(dialog, 900, 900);
      expect(kept()).toEqual(["700px", "520px"]);
      resize(reopened, 672, 240);
      expect(reopened.style.getPropertyValue("--chat-kept-height")).toBe("240px");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // #1568: each turn update rebuilds every row; an open code block keeps its highlighted lines.
  test("a rebuilt row leaves its open code blocks' highlighted lines in place", async () => {
    const part = partOf(
      tool("e1", "source_edit", {
        args: {
          files: [
            {
              path: "src/card.tsx",
              kind: "replace",
              replacements: [{ oldText: "const a = 1;", newText: "const a = 2;" }],
            },
          ],
        },
        result: mcp("source_edit", { revision: 1, outcome: "?" }),
      }),
    );
    let highlights = 0;
    const highlighter: PanelHighlighter = async () => ({
      highlightCode: async (source: string) => {
        highlights += 1;
        return shikiLike(source);
      },
    });
    const [row, setRow] = createSignal(rowOf(part));
    const host = await mount(() => (
      <PanelHighlighterContext value={highlighter}>
        <ToolRow row={row()} consent />
      </PanelHighlighterContext>
    ));
    openTechnicalDetails(host);
    const dialog = document.querySelector("[data-helm-technical-dialog='e1']")!;
    const tokens = (): Element[] =>
      [host, dialog].flatMap((root) => [...root.querySelectorAll("pre.shiki [data-token]")]);
    // The Before and After blocks, the Result block and the dialog's Input block.
    await vi.waitFor(() => expect(host.querySelectorAll("pre.shiki")).toHaveLength(3));
    await vi.waitFor(() => expect(dialog.querySelectorAll("pre.shiki")).toHaveLength(1));
    expect(highlights).toBe(4);
    const before = tokens();
    setRow(rowOf(part));
    flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(highlights).toBe(4);
    expect(tokens().every((token, index) => token === before[index])).toBe(true);
  });

  test("streaming arguments show raw; complete arguments are pretty-printed", async () => {
    const streaming = partOf(
      tool("q1", "template_search", { status: "running", argsText: '{"query":"a"}' }),
    );
    const [row, setRow] = createSignal(rowOf(streaming));
    const host = await mount(() => <ToolRow row={row()} consent />);
    openTechnicalDetails(host);
    const input = () =>
      document.querySelector("[data-helm-technical-dialog='q1'] [data-helm-detail='Input'] code")
        ?.textContent;
    expect(input()).toBe('{"query":"a"}');
    setRow(rowOf({ ...streaming, args: { query: "a" } }));
    flush();
    expect(input()).toBe('{\n  "query": "a"\n}');
  });

  test("a streaming call notes its preview's type errors until its result or interruption; 0 notes nothing", async () => {
    const streaming = partOf(
      tool("w1", "source_edit", { status: "running", argsText: '{"files":[{"path":"src/a.tsx"' }),
    );
    const [row, setRow] = createSignal(rowOf(streaming, false));
    const [counts, setCounts] = createSignal<readonly HelmPreviewTypeErrorsV1[]>([
      { toolCallId: "w1", count: 2 },
    ]);
    const host = await mount(() => (
      <PreviewTypeErrorsContext value={counts}>
        <ToolRow row={row()} consent />
      </PreviewTypeErrorsContext>
    ));
    const note = () => host.querySelector("[data-helm-preview-type-errors]")?.textContent ?? null;
    expect(note()).toBe("Preview has 2 type errors");
    setCounts([{ toolCallId: "w1", count: 1 }]);
    flush();
    expect(note()).toBe("Preview has 1 type error");
    // Another call's count is not this row's.
    setCounts([{ toolCallId: "w2", count: 4 }]);
    flush();
    expect(note()).toBeNull();
    setCounts([{ toolCallId: "w1", count: 3 }]);
    flush();
    expect(note()).toBe("Preview has 3 type errors");
    // The call's result removes it.
    setRow(
      rowOf(
        { ...streaming, status: "completed", result: mcp("source_edit", { status: "saved" }) },
        false,
      ),
    );
    flush();
    expect(note()).toBeNull();
    // An interrupted call, which has no result, shows none either.
    setRow(rowOf(streaming, false));
    flush();
    expect(note()).toBe("Preview has 3 type errors");
    setRow(rowOf({ ...streaming, status: "error", interruption: "message-aborted" }, false));
    flush();
    expect(note()).toBeNull();
    expect(previewTypeErrorsNote(0)).toBeNull();
  });

  test("a replay note is muted; only a divergence, even beside a note, takes the warning colour", async () => {
    const part = partOf(
      tool("r1", "source_edit", { result: mcp("source_edit", { status: "saved" }) }),
    );
    const [notes, setNotes] = createSignal<ReadonlyMap<string, readonly ReplayNotePart[]>>(
      new Map([["r1", [{ kind: "note", text: "Rendered differently: shown → not-shown." }]]]),
    );
    const host = await mount(() => (
      <ReplayNotesContext value={notes}>
        <ToolRow row={rowOf(part, false)} consent />
      </ReplayNotesContext>
    ));
    const parts = () =>
      [...host.querySelectorAll<HTMLElement>("[data-helm-replay-note]")].map((element) => ({
        kind: element.dataset.helmReplayNote,
        warning: element.classList.contains("text-warning-foreground"),
        muted: element.classList.contains("text-muted-foreground"),
      }));
    expect(parts()).toEqual([{ kind: "note", warning: false, muted: true }]);
    setNotes(
      new Map([
        [
          "r1",
          [
            { kind: "divergence", text: "Differs from the recording: status" },
            { kind: "note", text: "; rendered differently: shown → not-shown." },
          ],
        ],
      ]),
    );
    flush();
    expect(parts()).toEqual([
      { kind: "divergence", warning: true, muted: false },
      { kind: "note", warning: false, muted: true },
    ]);
    // One sentence: the parts read on as one line.
    expect(host.querySelector("[data-helm-replay-note]")?.parentElement?.textContent).toBe(
      "Differs from the recording: status; rendered differently: shown → not-shown.",
    );
    // Another call's note is not this row's.
    setNotes(
      new Map([["r2", [{ kind: "divergence", text: "Differs from the recording: status." }]]]),
    );
    flush();
    expect(parts()).toEqual([]);
  });

  test("a diagnostic explanation shows its meaning and repair facts", async () => {
    const part = partOf(
      tool("x1", "explain_diagnostic", {
        args: { code: "KST_ACTION_TRANSFER_UNSUPPORTED" },
        result: mcp("explain_diagnostic", {
          revision: 1,
          outcome: "served",
          value: {
            code: "KST_ACTION_TRANSFER_UNSUPPORTED",
            meaning: "An action result moved out of its component.",
            fault: "user",
            repairId: "bind-action",
            topic: "server-operations",
            agentAction: "continue-authoring",
          },
        }),
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const card = host.querySelector("[data-helm-explanation='KST_ACTION_TRANSFER_UNSUPPORTED']")!;
    expect(card.textContent).toContain("An action result moved out of its component.");
    expect(card.textContent).toContain("bind-action");
    expect(card.textContent).toContain("continue authoring");
    expect(card.textContent).not.toContain('"meaning"');
  });

  test("a body that titles the row's paths drops the paths line; one that does not keeps it", async () => {
    // The requested patch titles src/app.tsx, so a save naming only it needs no paths line.
    const pathsLine = async (paths: readonly string[]) => {
      const saved = partOf(edit("s1", "saved", { paths }));
      const host = await mount(() => <ToolRow row={rowOf(saved)} consent />);
      const body = host.querySelector("[data-helm-tool-body]")!.parentElement!;
      return [...body.children].some((child) => child.textContent === paths.join(", "));
    };
    expect(await pathsLine(["src/app.tsx"])).toBe(false);
    expect(await pathsLine(["src/other.tsx"])).toBe(true);
  });

  test("a requested patch is labelled as one, and a saved change without module diffs says so", async () => {
    const host = await mount(() => <ToolRow row={rowOf(partOf(edit("s1", "saved")))} consent />);
    expect(host.querySelector("[data-helm-request-diff]")?.textContent).toContain(
      "Requested patch",
    );
    expect(host.textContent).toContain("Saved diff unavailable");
  });

  test("module diffs show when the result carries them", async () => {
    const part = partOf(
      edit("s1", "saved", {
        paths: ["src/app.tsx"],
        modules: [
          {
            path: "src/app.tsx",
            change: "spliced",
            lineCount: 3,
            changedLines: [[2, 2]],
            diff: "@@\n-old\n+new\n",
          },
        ],
      }),
    );
    const host = await mount(() => <ToolRow row={rowOf(part)} consent />);
    const module = host.querySelector("[data-helm-module-change='src/app.tsx']")!;
    expect(module.querySelector("[data-mark='add']")?.textContent).toContain("new");
    expect(module.querySelector("[data-mark='remove']")?.textContent).toContain("old");
    expect(host.textContent).not.toContain("Saved diff unavailable");
  });

  test("with consent false the body renders no misfit form and no question card", async () => {
    const part = partOf(heldForMisfits("c1"));
    const question = {
      questionId: "q1",
      toolCallId: "c1",
      placement: "dialog",
    } as unknown as HelmQuestion;
    const questions = {
      open: () => [question],
      applicationAccess: false,
      channel: {} as never,
      deferred: () => "Answer it in the dialog.",
    } satisfies HelmQuestions;
    const withConsent = (consent: boolean) =>
      mount(() => (
        <QuestionsContext value={questions}>
          <ToolRow row={rowOf(part)} consent={consent} />
        </QuestionsContext>
      ));
    const chat = await withConsent(true);
    expect(chat.querySelector("[data-helm-misfit-confirmation]")).not.toBeNull();
    expect(chat.querySelector("[data-question-card='q1']")).not.toBeNull();
    const panel = await withConsent(false);
    expect(panel.querySelector("[data-helm-source-outcome]")).not.toBeNull();
    expect(panel.querySelector("[data-helm-misfit-confirmation]")).toBeNull();
    expect(panel.querySelector("[data-question-card]")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// A streaming writer's row
// ---------------------------------------------------------------------------------------------

describe("a streaming writer's row", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * Animation frames run by hand: `run` calls the frames requested so far, with one frame's
   * timestamp, as a browser does.
   */
  function stubFrames(): { readonly run: () => void; readonly requested: () => number } {
    const queue = new Map<number, FrameRequestCallback>();
    let id = 0;
    let requested = 0;
    let time = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      requested += 1;
      id += 1;
      queue.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (frame: number) => queue.delete(frame));
    return {
      run: () => {
        const callbacks = [...queue.values()];
        queue.clear();
        time += 16;
        for (const callback of callbacks) callback(time);
        flush();
      },
      requested: () => requested,
    };
  }

  /**
   * The live row of a writer's call whose arguments read `text` so far, its scan carried from
   * `before` (the previous delta's part) when given, as the reducer carries it.
   */
  function streaming(
    toolName: string,
    text: string,
    before?: HelmToolPart,
    args?: HelmToolPart["args"],
  ): { readonly part: HelmToolPart; readonly row: ActivityRow } {
    const part: HelmToolPart = {
      kind: "tool",
      key: "s:0",
      toolCallId: "s1",
      toolName,
      status: args === undefined ? "pending" : "running",
      argsText: text,
      ...(args === undefined ? {} : { args }),
    };
    if (before !== undefined) carryStreamedArgs(before, part, text.slice(before.argsText.length));
    const [turn] = turnActivity({
      messages: [user("go"), assistant([() => part], "toolUse")],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: true,
    });
    return { part, row: turn!.rows[0]! };
  }

  const WRITE = `{"metadata": {"title": "Build the board"}, "files": [{"kind": "write", "path": "src/a.tsx", "source": "${Array.from({ length: 40 }, (_, line) => `const line${String(line)} = ${String(line)};`).join("\\n")}\\n"}, {"kind": "write", "path": "src/app.css", "source": ".board { display: grid; }\\n.square`;

  /** Deltas of `size` characters over `text`, each part carrying the scan of the one before. */
  function deltas(toolName: string, text: string, size: number) {
    const steps: { part: HelmToolPart; row: ActivityRow }[] = [];
    let before: HelmToolPart | undefined;
    for (let at = size; at < text.length + size; at += size) {
      const step = streaming(toolName, text.slice(0, at), before);
      steps.push(step);
      before = step.part;
    }
    return steps;
  }

  const expanded = (host: HTMLElement): boolean =>
    host.querySelector("[data-tool-call-id='s1']")!.hasAttribute("data-expanded");

  /** Each file line: closed or open, and its path and note as read. */
  const fileLines = (host: HTMLElement) =>
    [...host.querySelectorAll("[data-writer-file]")].map((line) => [
      line.getAttribute("data-writer-file"),
      [...line.children].map((part) => part.textContent).join(" "),
    ]);

  test("opens while its arguments stream, keeps a person's toggle, folds when they land", async () => {
    const frames = stubFrames();
    const quiet = streaming("source_edit", '{"files": [{"kind": "write", "pa');
    expect(quiet.row.stream).toBeNull();
    const [row, setRow] = createSignal(quiet.row);
    const host = await mount(() => <ToolRow row={row()} consent />);
    expect(expanded(host)).toBe(false);
    const first = streaming("source_edit", '{"files": [{"kind": "write", "path": "src/a.tsx", "so');
    setRow(first.row);
    flush();
    frames.run();
    expect(expanded(host)).toBe(true);
    expect(host.querySelector("[data-writer-stream='files']")).not.toBeNull();
    // The stream titles the file: the paths line under the label is not repeated.
    expect(host.querySelector("p.break-all")).toBeNull();
    expect(fileLines(host)).toEqual([["open", "src/a.tsx · 0 lines"]]);
    // A person's toggle holds while the stream goes on.
    host.querySelector<HTMLButtonElement>("[data-tool-state] button")!.click();
    flush();
    expect(expanded(host)).toBe(false);
    setRow(streaming("source_edit", `${first.part.argsText}urce": "x`, first.part).row);
    flush();
    expect(expanded(host)).toBe(false);
    host.querySelector<HTMLButtonElement>("[data-tool-state] button")!.click();
    flush();
    expect(expanded(host)).toBe(true);
    // The arguments land: the row folds to its sentence, "Saving…" until its result.
    const args = { files: [{ kind: "write", path: "src/a.tsx", source: "x" }] };
    setRow(streaming("source_edit", JSON.stringify(args), undefined, args).row);
    flush();
    expect(expanded(host)).toBe(false);
    expect(host.querySelector("[data-writer-stream]")).toBeNull();
  });

  test("a closed file collapses to one line; the open one streams its newest lines", async () => {
    const frames = stubFrames();
    const [row, setRow] = createSignal(deltas("source_edit", WRITE, 64).at(-1)!.row);
    const host = await mount(() => <ToolRow row={row()} consent />);
    frames.run();
    expect(fileLines(host)).toEqual([
      ["closed", "src/a.tsx · 40 lines"],
      ["open", "src/app.css · 2 lines"],
    ]);
    const lines = () =>
      [...host.querySelectorAll("[data-writer-line]")].map((line) => line.textContent);
    expect(lines()).toEqual([".board { display: grid; }", ".square"]);
    // The next file opens before its path arrives: no header until it does.
    setRow(
      deltas("source_edit", WRITE.slice(0, WRITE.indexOf('"path": "src/app.css"')), 64).at(-1)!.row,
    );
    flush();
    frames.run();
    expect(fileLines(host)).toEqual([["closed", "src/a.tsx · 40 lines"]]);
    // Within a file, only the newest lines and the open one are in the DOM.
    const steps = deltas("source_edit", WRITE.slice(0, WRITE.indexOf("const line30") + 5), 64);
    setRow(steps.at(-1)!.row);
    flush();
    frames.run();
    expect(lines()).toHaveLength(KEPT_LINES + 1);
    expect(lines()[0]).toBe("const line14 = 14;");
    expect(lines().at(-1)).toBe("const");
    setRow(
      streaming(
        "application_write",
        '{"operations": [{"kind": "app.update"}, {"kind": "x"}, {"kind": "y"}, ',
      ).row,
    );
    flush();
    frames.run();
    expect(lines()).toEqual(["Updating app settings", "Changing the application ×2"]);
  });

  test("many deltas between two frames draw once, at the frame", async () => {
    const frames = stubFrames();
    const steps = deltas("source_edit", WRITE, 7);
    const [row, setRow] = createSignal(steps[20]!.row);
    const host = await mount(() => <ToolRow row={row()} consent />);
    frames.run();
    const drawn = frames.requested();
    const lines = () =>
      [...host.querySelectorAll("[data-writer-line]")].map((line) => line.textContent);
    const before = lines();
    for (const step of steps.slice(21)) {
      setRow(step.row);
      flush();
    }
    // Every delta marked the view dirty; one frame was requested and nothing drawn yet.
    expect(frames.requested()).toBe(drawn + 1);
    expect(lines()).toEqual(before);
    frames.run();
    expect(lines()).toEqual([".board { display: grid; }", ".square"]);
    expect(frames.requested()).toBe(drawn + 1);
  });

  test("lines stay plain until the colourer loads, then colour from line 0; the open line stays plain", async () => {
    const frames = stubFrames();
    let resolve: (colourer: LineColourer) => void = () => {};
    const loaded = new Promise<LineColourer>((done) => {
      resolve = done;
    });
    const coloured: string[] = [];
    const colourer: LineColourer = (lines, _language, state) => {
      coloured.push(...lines);
      return {
        lines: lines.map((line) => [{ content: line, style: "--shiki-light:#111111;" }]),
        state,
      };
    };
    const highlighter: PanelHighlighter = async () => ({
      highlightCode: async (source: string) => shikiLike(source),
      lineColourer: () => loaded,
      pathLanguage: (path) => (path?.endsWith(".tsx") === true ? "tsx" : undefined),
    });
    const text = WRITE.slice(0, WRITE.indexOf("const line5 ") + 8);
    const host = await mount(() => (
      <PanelHighlighterContext value={highlighter}>
        <ToolRow row={streaming("source_edit", text).row} consent />
      </PanelHighlighterContext>
    ));
    frames.run();
    const spans = () => host.querySelectorAll("[data-writer-line] span[style]").length;
    expect(host.querySelectorAll("[data-writer-line]")).toHaveLength(6);
    expect(spans()).toBe(0);
    resolve(colourer);
    await vi.waitFor(() => {
      frames.run();
      expect(spans()).toBe(5);
    });
    expect(coloured).toEqual(
      [0, 1, 2, 3, 4].map((line) => `const line${String(line)} = ${String(line)};`),
    );
    expect(host.querySelector("[data-writer-line]:last-child")!.textContent).toBe("const li");
  });

  test("one frame's colouring keeps one budget across every view showing the row", async () => {
    const frames = stubFrames();
    // A line costs 1 ms on the clock the budget reads.
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    let coloured = 0;
    const colourer: LineColourer = (lines, _language, state) => {
      clock += lines.length;
      coloured += lines.length;
      return {
        lines: lines.map((line) => [{ content: line, style: "--shiki-light:#111111;" }]),
        state,
      };
    };
    const highlighter: PanelHighlighter = async () => ({
      highlightCode: async (source: string) => shikiLike(source),
      lineColourer: async () => colourer,
      pathLanguage: () => "tsx",
    });
    // 39 complete lines, the 40th typed.
    const row = streaming("source_edit", WRITE.slice(0, WRITE.indexOf("const line39 ") + 8)).row;
    try {
      // Two views of one row, as the transcript's hidden row and the side panel's.
      const host = await mount(() => (
        <PanelHighlighterContext value={highlighter}>
          <ToolRow row={row} consent />
          <ToolRow row={row} consent />
        </PanelHighlighterContext>
      ));
      const perFrame: number[] = [];
      await vi.waitFor(() => {
        const before = coloured;
        frames.run();
        if (coloured > before) perFrame.push(coloured - before);
        expect(coloured).toBe(39);
      });
      // Each frame stopped at the batch that spent the budget, whichever view drew first; the
      // other view drew from the same colouring.
      expect(perFrame).toEqual([8, 8, 8, 8, 7]);
      frames.run();
      const views = [...host.querySelectorAll(".writer-stream")].map(
        (view) => view.querySelectorAll("span[style]").length,
      );
      expect(views).toEqual([KEPT_LINES, KEPT_LINES]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("a stream's colouring", () => {
  /** A colourer whose colours depend on the state: the depth of the braces open before a line. */
  const colourer =
    (calls: string[][]): LineColourer =>
    (lines, _language, state) => {
      calls.push([...lines]);
      let depth = (state as unknown as { depth: number } | null)?.depth ?? 0;
      const tokens = lines.map((line) => {
        const style = `--depth:${String(depth)};`;
        depth += (line.match(/\{/gu)?.length ?? 0) - (line.match(/\}/gu)?.length ?? 0);
        return [{ content: line, style }];
      });
      return { lines: tokens, state: { depth } as unknown as LineState };
    };

  const SOURCE = Array.from({ length: 90 }, (_, line) =>
    line % 7 === 0
      ? `function f${String(line)}() {`
      : line % 7 === 6
        ? "}"
        : `  step(${String(line)});`,
  );
  const ARGS = JSON.stringify({
    files: [{ kind: "write", path: "a.ts", source: SOURCE.join("\n") }],
  });

  /** The text streamed in deltas of `size`, each part carrying the scan of the one before. */
  function streamed(text: string, size: number, each: (log: LineLog) => void) {
    let part = { argsText: "" };
    streamedArgs(part);
    const parts = [part];
    for (let at = 0; at < text.length; at += size) {
      const delta = text.slice(at, at + size);
      const next = { argsText: part.argsText + delta };
      carryStreamedArgs(part, next, delta);
      part = next;
      parts.push(part);
      const log = streamedArgs(part).open?.log;
      if (log != null) each(log);
    }
    return parts;
  }

  const lastTokens = (lines: readonly string[]) => {
    const cold = colourer([])(lines, "ts", null);
    const from = Math.max(0, lines.length - KEPT_LINES);
    return {
      tokens: new Map(cold.lines.slice(from).map((line, offset) => [from + offset, line])),
      state: cold.state,
    };
  };

  test("colouring carried across frames and views equals one cold colouring", () => {
    const calls: string[][] = [];
    const colour = colourer(calls);
    let clock = 0;
    // Each batch spends a frame's budget.
    const now = () => (clock += 5);
    let frame = 0;
    // Up to the last line's end: 89 complete lines, the 90th typed.
    const text = ARGS.slice(0, ARGS.indexOf("step(89)") + 3);
    let last: LineLog | undefined;
    streamed(text, 97, (log) => {
      // Two views draw each frame.
      frame += 1;
      colourLog(log, "ts", colour, frame, now);
      colourLog(log, "ts", colour, frame, now);
      last = log;
    });
    let colouring = colourLog(last!, "ts", colour, (frame += 1), now);
    while (colouring.coloured < last!.count)
      colouring = colourLog(last!, "ts", colour, (frame += 1), now);
    // Each line was coloured once, in order, from the state the lines before it left.
    expect(calls.flat()).toEqual(SOURCE.slice(0, 89));
    expect({ tokens: colouring.tokens, state: colouring.state }).toEqual(
      lastTokens(SOURCE.slice(0, 89)),
    );
  });

  test("a fork's lines are coloured from line 0, and the older lines keep their colours", () => {
    const calls: string[][] = [];
    const colour = colourer(calls);
    // Each call is a frame of its own, and the clock never moves: every line is coloured at once.
    let frame = 0;
    const all = (log: LineLog) => colourLog(log, "ts", colour, (frame += 1), () => 0);
    const text = ARGS.slice(0, ARGS.indexOf("step(40)"));
    const parts = streamed(text, 60, all);
    const newest = streamedArgs(parts.at(-1)!).open!.log!;
    const before = all(newest);
    const kept = new Map(before.tokens);
    // A part three deltas back continues with other lines.
    const older = parts.at(-4)!;
    const delta = "}\\nfunction g() {\\n  other();\\n";
    const fork = { argsText: older.argsText + delta };
    carryStreamedArgs(older, fork, delta);
    const forked = streamedArgs(fork).open!.log!;
    expect(forked.lines).not.toBe(newest.lines);
    calls.length = 0;
    const colouring = all(forked);
    const lines = forked.lines.slice(0, forked.count);
    expect(calls.flat()).toEqual(lines);
    expect({ tokens: colouring.tokens, state: colouring.state }).toEqual(lastTokens(lines));
    expect(all(newest).tokens).toEqual(kept);
  });
});

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------

describe("the summary card", () => {
  const turnWith = (live: boolean, startedAt: number | null): ActivityTurn => ({
    ...turnActivity({
      messages: [user("go", startedAt ?? 0), assistant([edit("s1", "saved")])],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    })[0]!,
    live,
    startedAt,
    ...(live ? { icon: "live" as const, endedAt: null } : {}),
  });

  test("formatDurationSeconds as theirs", async () => {
    expect([0, 59, 60, 65, 3599, 3600, 3725].map(formatDurationSeconds)).toEqual([
      "0s",
      "59s",
      "1m 0s",
      "1m 5s",
      "59m 59s",
      "1h 0m",
      "1h 2m",
    ]);
  });

  test("a finished turn's duration is worded by its outcome; no end or start, no duration", () => {
    const at = { startedAt: 10_000, endedAt: 52_400 };
    expect(finishedTurnTime({ ...at, icon: "done" })).toBe("Worked for 42s");
    expect(finishedTurnTime({ ...at, icon: "stopped" })).toBe("Stopped after 42s");
    expect(finishedTurnTime({ ...at, icon: "warning" })).toBe("Failed after 42s");
    expect(finishedTurnTime({ startedAt: 0, endedAt: 3_725_000, icon: "done" })).toBe(
      "Worked for 1h 2m",
    );
    expect(finishedTurnTime({ ...at, icon: "question" })).toBeNull();
    expect(finishedTurnTime({ ...at, icon: "live" })).toBeNull();
    expect(finishedTurnTime({ startedAt: null, endedAt: 52_400, icon: "done" })).toBeNull();
    expect(finishedTurnTime({ startedAt: 10_000, endedAt: null, icon: "done" })).toBeNull();
  });

  test("a finished turn without a card shows its duration on a line; one with a card never", () => {
    const at = { startedAt: 10_000, endedAt: 52_400, icon: "done" } as const;
    expect(turnTimeLine({ ...at, title: null, plan: null })).toBe("Worked for 42s");
    expect(turnTimeLine({ ...at, title: "Read 1 file", plan: null })).toBeNull();
    expect(turnTimeLine({ ...at, icon: "live", title: null, plan: null })).toBeNull();
    expect(turnTimeLine({ ...at, endedAt: null, title: null, plan: null })).toBeNull();
  });

  test("elapsed time shows only while live, counted from the turn's first message", async () => {
    vi.useFakeTimers({ now: 100_000 });
    const [turn, setTurn] = createSignal(turnWith(true, 35_000));
    // A mount after a reload counts from the stored start, not from zero.
    const host = await mount(() => <ActivityCard turn={turn()} onView={() => {}} />);
    const elapsed = () => host.querySelector("[data-activity-elapsed]");
    expect(elapsed()?.textContent).toBe("1m 5s");
    // The visible time is hidden from screen readers; the words beside it never announce.
    expect(elapsed()?.closest("[aria-hidden='true']")).not.toBeNull();
    const words = [...host.querySelectorAll(".sr-only")].find((item) =>
      item.textContent.startsWith("Elapsed time"),
    );
    expect(words?.textContent).toBe("Elapsed time 1m 5s");
    expect(words?.getAttribute("aria-live")).toBe("off");
    vi.advanceTimersByTime(2_000);
    flush();
    expect(elapsed()?.textContent).toBe("1m 7s");
    setTurn(turnWith(false, 35_000));
    flush();
    expect(elapsed()).toBeNull();
    // The same card takes the ended turn's duration and its words.
    expect(host.querySelector("[data-activity-duration]")).toBeNull();
    setTurn({ ...turnWith(false, 35_000), icon: "done", endedAt: 77_000 });
    flush();
    expect(host.querySelector("[data-activity-duration]")?.textContent).toBe("42s");
    expect(host.querySelector("[data-activity-duration]")?.getAttribute("title")).toBe(
      "Worked for 42s",
    );
    expect([...host.querySelectorAll(".sr-only")].map((item) => item.textContent)).toContain(
      "Worked for 42s",
    );
  });

  test("a live card keeps the widest width it has reached, a finished one fits", async () => {
    const resize = stubResizeObserver();
    try {
      const live = await mount(() => <ActivityCard turn={turnWith(true, 0)} onView={() => {}} />);
      const card = live.querySelector<HTMLElement>("[data-activity-card]")!;
      resize(card, 400, 60);
      resize(card, 350, 90);
      expect(card.style.getPropertyValue("--chat-kept-width")).toBe("400px");
      expect(card.style.getPropertyValue("--chat-kept-height")).toBe("");
      expect(card.className).toContain("min-w-[min(100%,max(320px,var(--chat-kept-width,0px)))]");
      const done = await mount(() => <ActivityCard turn={turnWith(false, 0)} onView={() => {}} />);
      const finished = done.querySelector<HTMLElement>("[data-activity-card]")!;
      resize(finished, 400, 60);
      expect(finished.style.getPropertyValue("--chat-kept-width")).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a live card's icon is its step's; a question's and a finished card's stay", async () => {
    const icon = async (turn: ActivityTurn): Promise<string | null | undefined> =>
      (await mount(() => <ActivityCard turn={turn} onView={() => {}} />))
        .querySelector("[data-activity-card] [data-activity-icon]")
        ?.getAttribute("data-activity-icon");
    const live = turnWith(true, 0);
    expect(await icon({ ...live, liveLead: { kind: "thinking" } })).toBe("reasoning");
    expect(await icon({ ...live, liveLead: { kind: "tool", toolName: "source_edit" } })).toBe(
      "edit",
    );
    expect(await icon({ ...live, liveLead: { kind: "starting" } })).toBe("starting");
    // A waiting question keeps its own icon over the step's.
    expect(await icon({ ...live, icon: "question" as const, liveLead: { kind: "thinking" } })).toBe(
      "question",
    );
    expect(await icon(turnWith(false, 0))).toBe("edit");
  });

  test("a start from another clock never reads negative, and no start shows no time", async () => {
    vi.useFakeTimers({ now: 100_000 });
    const ahead = await mount(() => (
      <ActivityCard turn={turnWith(true, 200_000)} onView={() => {}} />
    ));
    expect(ahead.querySelector("[data-activity-elapsed]")?.textContent).toBe("0s");
    const none = await mount(() => <ActivityCard turn={turnWith(true, null)} onView={() => {}} />);
    expect(none.querySelector("[data-activity-elapsed]")).toBeNull();
  });

  test("a planned card always shows its tasks, with the duration and no count in its header", async () => {
    const step = { id: "0", label: "Read the schema", state: "done" } as const;
    const plan = {
      key: "plan:p",
      title: "Schema",
      items: [step],
      done: 1,
      total: 1,
      carried: false,
    } as const;
    const turn = {
      ...turnWith(false, 10_000),
      endedAt: 64_000,
      plan: { ...plan, active: undefined },
    };
    const host = await mount(() => <ActivityCard turn={turn} onView={() => {}} />);
    const card = host.querySelector("[data-activity-card]")!;
    const duration = card.querySelector("[data-activity-duration]")!;
    expect(duration.parentElement?.textContent).toBe("54s");
    expect(duration.getAttribute("title")).toBe("Worked for 54s");
    const spoken = [...host.querySelectorAll(".sr-only")].map((item) => item.textContent);
    expect(spoken).toContain("Worked for 54s");
    expect(spoken.some((line) => line?.includes("tasks done"))).toBe(false);
    expect(card.querySelector("[data-task-list]")?.textContent).toContain("Read the schema");
    // The only button is the footer's Steps.
    expect([...card.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Steps",
    ]);
  });

  test("its icon and title follow the turn", async () => {
    const host = await mount(() => <ActivityCard turn={turnWith(false, 0)} onView={() => {}} />);
    expect(host.querySelector("[data-activity-card]")?.getAttribute("data-activity-state")).toBe(
      "done",
    );
    // Done, it shows the icon of the step its title names first: here a save's.
    expect(host.querySelector("[data-activity-icon='edit']")).not.toBeNull();
    expect(host.querySelector("[data-activity-icon='done']")).toBeNull();
    expect(host.textContent).toContain("Saved source");
    const live = await mount(() => <ActivityCard turn={turnWith(true, 0)} onView={() => {}} />);
    expect(live.querySelector("[data-shine]")).not.toBeNull();
    expect(live.querySelector("[data-activity-icon='live']")).not.toBeNull();
  });

  test("a done card takes its lead step's icon; a state that needs attention keeps its own", async () => {
    const turnOf = (parts: PartSpec[]) =>
      turnActivity({
        messages: [user("go"), assistant(parts)],
        openQuestions: [],
        classifierWaiting: null,
        classifierTurn: null,
        running: false,
      })[0]!;
    const iconOf = async (turn: ActivityTurn) => {
      const host = await mount(() => <ActivityCard turn={turn} onView={() => {}} />);
      return host
        .querySelector("[data-activity-card] [data-activity-icon]")
        ?.getAttribute("data-activity-icon");
    };
    expect(await iconOf(turnOf([read("r1", "src/a.tsx")]))).toBe("read");
    expect(await iconOf(turnOf([tool("a1", "app_act", { args: { intent: "Add a plant" } })]))).toBe(
      "act",
    );
    expect(await iconOf(turnOf([tool("o1", "app_observe", { args: { intent: "Look" } })]))).toBe(
      "observe",
    );
    // A tool of no family keeps the check.
    expect(await iconOf(turnOf([tool("t1", "template_search")]))).toBe("done");
    // A refused save keeps the warning.
    expect(await iconOf(turnOf([edit("e1", "refused", refusal)]))).toBe("warning");
  });
});

// ---------------------------------------------------------------------------------------------
// The live line (stage F)
// ---------------------------------------------------------------------------------------------

describe("the live line", () => {
  const liveRow = (host: Element) => host.querySelector<HTMLElement>("[data-live-row]")!;
  const between = (overrides: Partial<LiveLineTurn> = {}): LiveLineTurn => ({
    live: true,
    liveStep: "Thinking\u2026",
    liveLead: { kind: "thinking" },
    hasContent: true,
    visiblyInProgress: false,
    ...overrides,
  });

  test("before the first step the live line shows without a card or marker", async () => {
    const statuses: string[] = [];
    const host = await mount(() => (
      <Transcript
        messages={[user("go")]}
        running
        onLiveStatus={(status) => statuses.push(status)}
      />
    ));
    // It may still be a plain answer: no card yet, and the line sits where the reply will.
    expect(host.querySelector("[data-activity-card]")).toBeNull();
    const line = host.querySelector<HTMLElement>("[data-live-step]")!;
    expect(visible(line)).toBe(true);
    expect(shown(line.querySelector("[data-shine]"))).toBe("Starting\u2026");
    expect(line.querySelector(".build-details-marker")).toBeNull();
    expect(host.querySelector("[data-activity-live]")?.getAttribute("aria-live")).toBe("off");
    // The one status region is the host's, beside its log; the list holds none.
    expect(statuses.at(-1)).toBe("Starting\u2026");
    expect(host.querySelector("[role='status']")).toBeNull();
  });

  test("puts the live line on the same marker and label columns as timeline steps", async () => {
    const host = await mount(() => (
      <ActivityList
        entries={[]}
        rail
        folded={false}
        consent
        live
        liveLine={between({ hasContent: false, liveStep: "Starting\u2026" })}
      />
    ));
    const row = host.querySelector<HTMLElement>("[data-live-step]")!;
    expect(shown(row)).toBe("Starting\u2026");
    expect(row.classList.contains("build-details-step")).toBe(true);
    expect(row.querySelector(":scope > .build-details-marker")).not.toBeNull();
    const label = row.querySelector<HTMLElement>("[data-shine]")!;
    expect(shown(label)).toBe("Starting\u2026");
    // Mirrors a tool row: my-1, a 1px border, and px-4 py-1.5 around a min-h-7 line.
    const line = label.closest<HTMLElement>(".min-h-7")!;
    for (const name of ["my-1", "border", "border-transparent", "px-4", "py-1.5"])
      expect(line.parentElement!.classList).toContain(name);
    expect(line.classList).toContain("flex");
    expect(row.querySelector(".animate-spin")).toBeNull();
  });

  test("the live line's marker is its step's icon; only a starting turn's spins", async () => {
    const [turn, setTurn] = createSignal(between());
    const host = await mount(() => (
      <ActivityList entries={[]} rail folded={false} consent live liveLine={turn()} />
    ));
    const marker = (): Element =>
      host.querySelector("[data-live-step] > .build-details-marker[data-activity-icon]")!;
    expect(marker().getAttribute("data-activity-icon")).toBe("reasoning");
    expect(host.querySelector("[data-live-step] .animate-spin")).toBeNull();
    for (const [lead, icon] of [
      [{ kind: "writing" }, "writing"],
      [{ kind: "retrying" }, "retrying"],
      [{ kind: "compacting" }, "compacting"],
      [{ kind: "tool", toolName: "source_read" }, "read"],
      [{ kind: "tool", toolName: "no_such_tool" }, "other"],
      [{ kind: "starting" }, "starting"],
    ] as const) {
      setTurn(between({ liveLead: lead }));
      flush();
      expect(marker().getAttribute("data-activity-icon")).toBe(icon);
    }
    // Its arc turns inside the marker, which keeps its place; it stops under reduced motion.
    expect(marker().classList).toContain("[&>path]:animate-spin");
    expect(marker().classList).toContain("motion-reduce:[&>path]:animate-none");
    expect(marker().classList).not.toContain("animate-spin");
    // A folded line keeps its icon with its words, and the arc stops as the words' shine does.
    const paused = "[&>path]:[animation-play-state:paused]";
    expect(marker().classList).not.toContain(paused);
    setTurn(between({ liveLead: { kind: "tool", toolName: "bash" }, visiblyInProgress: true }));
    flush();
    expect(liveRow(host).hasAttribute("data-open")).toBe(false);
    expect(marker().getAttribute("data-activity-icon")).toBe("starting");
    expect(marker().classList).toContain(paused);
  });

  test("a turn gets its card at its first step; text before it stays where it was read", async () => {
    const [messages, setMessages] = createSignal<HelmMessage[]>([
      user("go"),
      assistant([text("I'll add a contacts table.")], "pending"),
    ]);
    const host = await mount(() => <Transcript messages={messages()} running />);
    expect(host.querySelector("[data-activity-card]")).toBeNull();
    const classifier = await mount(() => (
      <Transcript
        messages={[]}
        classifierTurn={{ turnId: "ct1", mode: "chat", stage: "running" }}
      />
    ));
    expect(classifier.querySelector("[data-activity-card]")).toBeNull();
    expect(shown(classifier.querySelector("[data-live-step] [data-shine]"))).toBe("Thinking\u2026");

    setMessages([
      user("go"),
      assistant(
        [
          text("I'll add a contacts table."),
          tool("r1", "source_read", { status: "running", args: { paths: ["src/app.tsx"] } }),
        ],
        "pending",
      ),
    ]);
    flush();
    const card = host.querySelector("[data-activity-card]")!;
    expect(card).not.toBeNull();
    // The text stays visible, plain, above the card; the folded list keeps its live line hidden.
    const said = host.querySelector<HTMLElement>("[data-activity-entry='text']")!;
    expect(visible(said)).toBe(true);
    expect(said.textContent).toContain("I'll add a contacts table.");
    expect(said.querySelector(".rounded-xl")).toBeNull();
    expect(said.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector("[data-activity-live]")?.hasAttribute("hidden")).toBe(true);
    // Inside a host's live log, the live title stays quiet; the status region announces.
    expect(
      host
        .querySelector("[data-activity-card] [data-shine]")
        ?.parentElement?.getAttribute("aria-live"),
    ).toBe("off");
  });

  test("keeps a working line between steps and folds it away while a step shows progress; rows never move", async () => {
    vi.useFakeTimers();
    const rows = turnActivity({
      messages: [user("go"), assistant([read("r1", "src/a.tsx"), read("r2", "src/b.tsx")])],
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    })[0]!.entries;
    const [turn, setTurn] = createSignal<LiveLineTurn>(between());
    const host = await mount(() => (
      <ActivityList entries={rows} rail folded={false} consent live liveLine={turn()} />
    ));
    const list = host.querySelector("[data-activity-list]")!;
    const order = () => [...list.children];
    const before = order();
    const live = liveRow(host);
    // Opened during a pause: the line is already there.
    expect(live.hasAttribute("data-open")).toBe(true);
    expect(shown(live)).toBe("Thinking\u2026");

    setTurn(between({ visiblyInProgress: true, liveStep: "Reading app.tsx\u2026" }));
    flush();
    expect(live.hasAttribute("data-open")).toBe(false);
    // The closing line keeps its last words, without the light, while it folds, and hides them
    // from assistive technology.
    expect(live.textContent).toBe("Thinking\u2026");
    expect(live.firstElementChild?.getAttribute("aria-hidden")).toBe("true");

    // A hand-over between steps does not blink the line open...
    setTurn(between());
    flush();
    expect(live.hasAttribute("data-open")).toBe(false);
    vi.advanceTimersByTime(200);
    flush();
    setTurn(between({ visiblyInProgress: true }));
    flush();
    vi.advanceTimersByTime(200);
    flush();
    expect(live.hasAttribute("data-open")).toBe(false);

    // ...but a pause that lasts does open it.
    setTurn(between());
    flush();
    vi.advanceTimersByTime(IDLE_ROW_DELAY_MS - 1);
    flush();
    expect(live.hasAttribute("data-open")).toBe(false);
    vi.advanceTimersByTime(1);
    flush();
    expect(live.hasAttribute("data-open")).toBe(true);
    expect(live.firstElementChild?.hasAttribute("aria-hidden")).toBe(false);

    setTurn(between({ live: false, liveStep: null }));
    flush();
    expect(live.hasAttribute("data-open")).toBe(false);
    // The rows and the line are the same elements, in the same places, throughout.
    expect(order()).toEqual(before);
    expect(liveRow(host)).toBe(live);
    expect(order().at(-1)?.contains(live)).toBe(true);
  });

  test("hands an open Starting\u2026 line over to Thinking\u2026 without folding it", async () => {
    vi.useFakeTimers();
    // Mounted before the turn went live, so nothing was shown for a pause yet.
    const [turn, setTurn] = createSignal<LiveLineTurn>(between({ live: false, liveStep: null }));
    const host = await mount(() => (
      <ActivityList entries={[]} rail folded={false} consent live liveLine={turn()} />
    ));
    expect(liveRow(host).hasAttribute("data-open")).toBe(false);
    setTurn(between({ hasContent: false, liveStep: "Starting\u2026" }));
    flush();
    expect(liveRow(host).hasAttribute("data-open")).toBe(true);
    expect(shown(liveRow(host))).toBe("Starting\u2026");
    setTurn(between());
    flush();
    expect(liveRow(host).hasAttribute("data-open")).toBe(true);
    expect(shown(liveRow(host))).toBe("Thinking\u2026");
  });

  test("reduced motion still distinguishes live text from finished text", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../helm/src/ui-style.gen.css"),
      "utf8",
    );
    // Finished rows are muted and live text is in the foreground, so with reduced motion, which
    // hides the light, live text still stands apart.
    expect(css).toMatch(/\.text-muted-foreground \{\s*color: var\(--color-muted-foreground\);/u);
    expect(css).toMatch(/\.text-foreground \{\s*color: var\(--color-foreground\);/u);
    // Reduced motion stops the light and paints the text in its own colour.
    expect(css).toMatch(
      /\.shimmer \{[^]*?@media \(prefers-reduced-motion: reduce\) \{\s*animation: none;\s*background-image: none;\s*-webkit-text-fill-color: currentColor;/u,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Reasoning (stage F)
// ---------------------------------------------------------------------------------------------

describe("the reasoning block", () => {
  const thought = (value: string, fields: Partial<HelmThinkingPart> = {}): HelmThinkingPart => ({
    kind: "thinking",
    key: "m0:0",
    text: value,
    redacted: false,
    final: true,
    ...fields,
  });
  const trigger = (host: Element) =>
    host.querySelector<HTMLButtonElement>("[data-reasoning-state] button")!;
  const block = (host: Element) => host.querySelector<HTMLElement>("[data-reasoning-state]")!;

  test("shines over active labels without duplicating accessible text", async () => {
    const host = await mount(() => <ShimmerText>Thinking</ShimmerText>);
    const label = host.querySelector("[data-shine]")!;
    expect(shown(label)).toBe("Thinking");
    expect(label.hasAttribute("data-text")).toBe(false);
    // The light paints the text itself: there is no second copy of it.
    expect(label.textContent).toBe("Thinking");
    expect(label.querySelector(".shimmer")?.textContent).toBe("Thinking");
  });

  test("uses the compact reasoning surface while thinking", async () => {
    const host = await mount(() => (
      <ReasoningBlock part={thought("Checking the current component structure.")} streaming />
    ));
    expect(shown(trigger(host))).toBe("Thinking");
    expect(trigger(host).getAttribute("aria-expanded")).toBe("true");
    expect(trigger(host).querySelectorAll("svg")).toHaveLength(1);
    expect(trigger(host).querySelector("svg")?.classList).toContain(
      "motion-reduce:transition-none",
    );
    expect(block(host).className).toContain("border-border");
    expect(shown(trigger(host).querySelector("[data-shine]"))).toBe("Thinking");
    expect(host.querySelector(".reasoning-stream")?.textContent).toContain(
      "Checking the current component structure",
    );
  });

  test("collapses automatically when thinking finishes, timed on the client", async () => {
    vi.useFakeTimers({ now: 10_000, toFake: ["Date"] });
    const [streaming, setStreaming] = createSignal(true);
    const host = await mount(() => (
      <ReasoningBlock
        part={thought("Live reasoning", { final: !streaming() })}
        streaming={streaming()}
      />
    ));
    expect(trigger(host).getAttribute("aria-expanded")).toBe("true");
    vi.setSystemTime(13_400);
    setStreaming(false);
    flush();
    expect(trigger(host).textContent).toBe("Thought for 3 seconds");
    expect(trigger(host).getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".reasoning-stream-viewport")).toBeNull();
    await vi.waitFor(() => {
      flush();
      expect(block(host).querySelector("[data-markdown-state='ready']")?.textContent?.trim()).toBe(
        "Live reasoning",
      );
    });
  });

  test("keeps finished thinking ready and its outer spacing stable across toggles", async () => {
    const [streaming, setStreaming] = createSignal(true);
    const host = await mount(() => (
      <ReasoningBlock
        part={thought("Live reasoning", { final: !streaming() })}
        streaming={streaming()}
      />
    ));
    setStreaming(false);
    flush();
    await vi.waitFor(() => {
      flush();
      expect(block(host).querySelector("[data-markdown-state='ready']")).not.toBeNull();
    });
    const root = block(host);
    const content = root.querySelector("[data-markdown-state]");
    expect(root.className.match(/\bpy-\S+/gu)).toEqual(["py-1.5"]);
    trigger(host).click();
    flush();
    expect(trigger(host).getAttribute("aria-expanded")).toBe("true");
    expect(root.querySelector("[data-markdown-state]")).toBe(content);
    expect(root.className.match(/\bpy-\S+/gu)).toEqual(["py-1.5"]);
    trigger(host).click();
    flush();
    expect(trigger(host).getAttribute("aria-expanded")).toBe("false");
    expect(root.className.match(/\bpy-\S+/gu)).toEqual(["py-1.5"]);
    expect(root.className).toContain("border-transparent");
    expect(host.querySelector(".reasoning-stream-viewport")).toBeNull();
  });

  test("moves the masked viewport to the newest reasoning", async () => {
    const [value, setValue] = createSignal("First line");
    const host = await mount(() => (
      <ReasoningBlock part={thought(value(), { final: false })} streaming />
    ));
    const viewport = host.querySelector<HTMLElement>(".reasoning-stream-viewport")!;
    const scroll = host.querySelector<HTMLElement>(".reasoning-stream-scroll")!;
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 48 });
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 120 });
    setValue("First line\nSecond line\nThird line\nFourth line\nFifth line");
    flush();
    expect(scroll.style.transform).toBe("translateY(-72px)");
    expect(scroll.style.transition).toContain("var(--reason-step)");
  });

  test("shows the full text without the moving viewport after completion; first seen final reads Thought", async () => {
    const host = await mount(() => (
      <ReasoningBlock part={thought("Finished reasoning")} streaming={false} />
    ));
    // Seen only once final, as after a reload: no client timing to show (ruling 11).
    expect(trigger(host).textContent).toBe("Thought");
    trigger(host).click();
    flush();
    expect(trigger(host).getAttribute("aria-expanded")).toBe("true");
    expect(block(host).textContent).toContain("Finished reasoning");
    expect(host.querySelector(".reasoning-stream-viewport")).toBeNull();
  });

  test("finished reasoning that overflows its clamp grows in place instead of scrolling", async () => {
    const restore = stubOverflow(400, 384);
    try {
      const host = await mount(() => (
        <ReasoningBlock part={thought("Long reasoning")} streaming={false} />
      ));
      trigger(host).click();
      flush();
      expect(host.querySelectorAll(SCROLLERS)).toHaveLength(0);
      const more = host.querySelector<HTMLButtonElement>("button[data-show-more]")!;
      expect(more.textContent).toBe("Show more");
      more.click();
      flush();
      expect(more.textContent).toBe("Show less");
      expect(host.querySelector("[data-show-more-box]")!.className).not.toContain("max-h-");
    } finally {
      restore();
    }
  });

  test("formats Markdown in live and reopened reasoning instead of showing raw markers", async () => {
    const value = "Reviewing the **user screenshot**.\n\nUse `src/styles.css`.";
    const [streaming, setStreaming] = createSignal(true);
    const host = await mount(() => (
      <ReasoningBlock part={thought(value, { final: !streaming() })} streaming={streaming()} />
    ));
    expect(host.querySelector(".reasoning-stream strong")?.textContent).toBe("user screenshot");
    expect(host.querySelector(".reasoning-stream code")?.textContent).toBe("src/styles.css");
    setStreaming(false);
    flush();
    trigger(host).click();
    await vi.waitFor(() => {
      flush();
      expect(block(host).querySelector("strong")?.textContent).toBe("user screenshot");
    });
    expect(block(host).querySelector("code")?.textContent).toBe("src/styles.css");
    expect(block(host).textContent).not.toContain("**user");
  });

  test("a thought of only headings reads as them, with nothing to open, live and finished", async () => {
    vi.useFakeTimers({ now: 10_000, toFake: ["Date"] });
    const [value, setValue] = createSignal("**Review");
    const [streaming, setStreaming] = createSignal(true);
    const host = await mount(() => (
      <ReasoningBlock part={thought(value(), { final: !streaming() })} streaming={streaming()} />
    ));
    // A heading still streaming names nothing yet and opens no box.
    expect(shown(block(host))).toBe("Thinking");
    expect(trigger(host)).toBeNull();
    setValue("**Reviewing labels**");
    flush();
    expect(shown(block(host).querySelector("[data-shine]"))).toBe("Reviewing labels");
    expect(host.querySelector(".reasoning-stream")).toBeNull();
    vi.setSystemTime(13_400);
    setValue("**Reviewing labels**\n\n**Reading `app.css`**");
    setStreaming(false);
    flush();
    expect(block(host).textContent).toBe("Reviewing labels, Reading app.css· 3s");
    expect(trigger(host)).toBeNull();
    expect(block(host).hasAttribute("data-expandable")).toBe(false);
  });

  test("a heading with text names the step and opens on the text; live, the box opens with the text", async () => {
    const [value, setValue] = createSignal("**Reviewing labels**");
    const [streaming, setStreaming] = createSignal(true);
    const host = await mount(() => (
      <ReasoningBlock part={thought(value(), { final: !streaming() })} streaming={streaming()} />
    ));
    expect(trigger(host)).toBeNull();
    setValue("**Reviewing labels**\n\nThe amounts are missing.");
    flush();
    expect(trigger(host).getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(".reasoning-stream")?.textContent).toContain("The amounts");
    setStreaming(false);
    flush();
    expect(trigger(host).getAttribute("aria-expanded")).toBe("false");
    expect(trigger(host).textContent).toMatch(/^Reviewing labels/u);
    expect(block(host).hasAttribute("data-expandable")).toBe(true);
    trigger(host).click();
    await vi.waitFor(() => {
      flush();
      expect(block(host).querySelector("[data-markdown-state='ready']")?.textContent?.trim()).toBe(
        "The amounts are missing.",
      );
    });
  });

  test("an empty thought has nothing to open", async () => {
    const host = await mount(() => <ReasoningBlock part={thought("")} streaming={false} />);
    expect(block(host).textContent).toBe("Thought");
    expect(trigger(host)).toBeNull();
  });

  test("a block mounted later for the same part shows the same duration", async () => {
    vi.useFakeTimers({ now: 10_000, toFake: ["Date"] });
    const times: ReasoningTimes = new Map();
    const [streaming, setStreaming] = createSignal(true);
    const part = () => thought("Live reasoning", { key: "m9:0", final: !streaming() });
    const first = await mount(() => (
      <ReasoningTimesContext value={times}>
        <ReasoningBlock part={part()} streaming={streaming()} />
      </ReasoningTimesContext>
    ));
    // A panel opened mid-thinking counts from when the page first saw the part, not from its mount.
    vi.setSystemTime(14_000);
    const midway = await mount(() => (
      <ReasoningTimesContext value={times}>
        <ReasoningBlock part={part()} streaming={streaming()} />
      </ReasoningTimesContext>
    ));
    vi.setSystemTime(15_200);
    setStreaming(false);
    flush();
    expect(trigger(first).textContent).toBe("Thought for 5 seconds");
    expect(trigger(midway).textContent).toBe("Thought for 5 seconds");
    // A panel opened after it ended reads the same, not "Thought".
    const later = await mount(() => (
      <ReasoningTimesContext value={times}>
        <ReasoningBlock part={part()} streaming={false} />
      </ReasoningTimesContext>
    ));
    expect(trigger(later).textContent).toBe("Thought for 5 seconds");
  });

  test("folded thinking mounts its content on first open, keeps it, and is inert while closed", async () => {
    const host = await mount(() => (
      <ReasoningBlock part={thought("Finished reasoning")} streaming={false} />
    ));
    expect(block(host).querySelector("[data-markdown-state]")).toBeNull();
    trigger(host).click();
    await vi.waitFor(() => {
      flush();
      expect(block(host).querySelector("[data-markdown-state='ready']")).not.toBeNull();
    });
    const content = block(host).querySelector("[data-markdown-state]");
    expect(content?.closest("[inert]")).toBeNull();
    trigger(host).click();
    flush();
    expect(block(host).querySelector("[data-markdown-state]")).toBe(content);
    expect(content?.closest("[inert]")).not.toBeNull();
  });

  test("a redacted part keeps Thinking (redacted)", async () => {
    const host = await mount(() => (
      <ReasoningBlock part={thought("", { redacted: true })} streaming={false} />
    ));
    expect(block(host).textContent).toBe("Thinking (redacted)");
    expect(trigger(host)).toBeNull();
  });

  test("in the list, thinking is live only while its turn runs and its part streams", async () => {
    const first = user("go");
    const reply = assistant([], "pending");
    const messages = (final: boolean): HelmMessage[] => [
      first,
      {
        ...reply,
        parts: [
          { kind: "thinking", key: `${reply.key}:0`, text: "Checking", redacted: false, final },
        ],
      },
    ];
    const [final, setFinal] = createSignal(false);
    const host = await mount(() => <Transcript messages={messages(final())} running />);
    // Before the first step: shown in place, no card.
    const entry = host.querySelector("[data-activity-entry='thinking']")!;
    expect(visible(entry)).toBe(true);
    expect(
      entry.querySelector("[data-reasoning-state]")?.getAttribute("data-reasoning-state"),
    ).toBe("active");
    setFinal(true);
    flush();
    expect(
      entry.querySelector("[data-reasoning-state]")?.getAttribute("data-reasoning-state"),
    ).toBe("complete");
    expect(entry.querySelector("[data-reasoning-state] button")?.textContent).toMatch(/^Thought/u);
  });
});

describe("a provider error's line", () => {
  const DROPPED = "Connection error.: EIO: i/o error (Error: Hyper: channel closed)";
  const failed = (retry?: HelmAssistantMessage["retry"]): HelmAssistantMessage => ({
    ...assistant([], "error"),
    errorMessage: DROPPED,
    ...(retry === undefined ? {} : { retry }),
  });
  const line = (host: ParentNode) => {
    const notes = [...host.querySelectorAll<HTMLElement>("[data-helm-stop-note]")];
    expect(notes).toHaveLength(1);
    return notes[0]!;
  };
  /** The raw text under the line's Details, opened. */
  const details = (host: ParentNode): string => {
    const disclosure = host.querySelector("[data-helm-disclosure='Details']")!;
    disclosure.querySelector<HTMLButtonElement>("button")!.click();
    flush();
    return disclosure.querySelector("pre")!.textContent!;
  };

  afterEach(() => sessionStorage.clear());

  test("a final failure is red, names the provider by its label, and keeps the raw text in Details", async () => {
    sessionStorage.setItem("karst.chat.provider-labels.v1", JSON.stringify({ test: "OpenAI" }));
    const host = await mount(() => <Transcript messages={[user("go"), failed()]} />);
    const note = line(host);
    expect(note.textContent).toBe("\u26a0\ufe0e Connection to OpenAI dropped.");
    expect(note.getAttribute("data-helm-stop-note")).toBe("error");
    expect(note.getAttribute("data-stop-note")).toBe("failed");
    expect(note.classList.contains("text-destructive")).toBe(true);
    // The mark is decoration; the Details control names the error it opens.
    expect(note.querySelector("[aria-hidden='true']")?.textContent).toBe("\u26a0\ufe0e");
    expect(
      host.querySelector("[data-helm-disclosure='Details'] button")?.getAttribute("aria-label"),
    ).toBe("Details: Connection to OpenAI dropped.");
    expect(details(host)).toBe(DROPPED);
    expect(host.querySelector("[data-activity-card]")?.getAttribute("data-activity-state")).toBe(
      "warning",
    );
  });

  test("a retry Pi scheduled is neutral while the turn runs", async () => {
    const retry = { attempt: 1, maxAttempts: 3, delayMs: 2000 };
    const host = await mount(() => <Transcript messages={[user("go"), failed(retry)]} running />);
    const note = line(host);
    expect(note.textContent).toBe(
      "\u21bb Connection to the model provider dropped. Retrying in 2 s (attempt 1 of 3)\u2026",
    );
    expect(note.getAttribute("data-stop-note")).toBe("retrying");
    expect(host.querySelector(".text-destructive")).toBeNull();
  });

  test("a retry that worked is one muted line, nothing red, and the turn reads done", async () => {
    sessionStorage.setItem("karst.chat.provider-labels.v1", JSON.stringify({ test: "OpenAI" }));
    const messages: HelmMessage[] = [
      user("go"),
      failed({ attempt: 1, maxAttempts: 3, delayMs: 2000 }),
      assistant([edit("s1", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ];
    const host = await mount(() => <Transcript messages={messages} />);
    const note = line(host);
    expect(note.textContent).toBe(
      "\u21bb Connection to OpenAI dropped. Retried, attempt 1 of 3 worked.",
    );
    expect(note.getAttribute("data-stop-note")).toBe("recovered");
    expect(note.classList.contains("text-muted-foreground")).toBe(true);
    expect(host.querySelector(".text-destructive")).toBeNull();
    expect(details(host)).toBe(DROPPED);
    expect(host.querySelector("[data-activity-card]")?.getAttribute("data-activity-state")).toBe(
      "done",
    );
  });

  test("a compact transcript shows the same line on the message", async () => {
    sessionStorage.setItem("karst.chat.provider-labels.v1", JSON.stringify({ test: "OpenAI" }));
    const messages: HelmMessage[] = [
      user("go"),
      failed({ attempt: 1, maxAttempts: 3, delayMs: 2000 }),
      assistant([text("Done.")]),
    ];
    const host = await mount(() => <Transcript messages={messages} compact />);
    expect(line(host).textContent).toBe(
      "\u21bb Connection to OpenAI dropped. Retried, attempt 1 of 3 worked.",
    );
    expect(details(host)).toBe(DROPPED);
  });
});

describe("compact mode", () => {
  test("keeps one line per tool call and no card", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([edit("e1", "refused", refusal), text("done")]),
    ];
    const host = await mount(() => <Transcript messages={messages} compact />);
    expect(host.querySelector("[data-conversation-tool='apply_patch']")).not.toBeNull();
    expect(host.querySelector("[data-activity-card]")).toBeNull();
    expect(host.querySelector("[data-helm-tool]")).toBeNull();
    expect(host.querySelector("li[data-helm-message='user']")).not.toBeNull();
  });
});

describe("a live turn's timer under a replay's Pause", () => {
  test("stops while paused and leaves the paused time out", () => {
    vi.useFakeTimers({ now: 100_000 });
    try {
      const [paused, setPaused] = createSignal(false, { ownedWrite: true });
      const { time, dispose } = createRoot((dispose) => ({
        time: createElapsedTime(
          () => true,
          () => 100_000,
          paused,
        ),
        dispose,
      }));
      flush();
      vi.advanceTimersByTime(5_000);
      flush();
      const playing = time();
      setPaused(true);
      flush();
      vi.advanceTimersByTime(60_000);
      flush();
      // Paused: the shown time stays.
      expect(time()).toBe(playing);
      setPaused(false);
      flush();
      vi.advanceTimersByTime(3_000);
      flush();
      // 5 s before the pause and 3 s after: the minute paused is not counted.
      expect(time()).toBe(formatDurationSeconds(8));
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
