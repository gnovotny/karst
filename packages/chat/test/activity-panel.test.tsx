// @vitest-environment jsdom
// "Steps" with Helm's side panel (`ActivityPanelContext`,
// `docs/specs/helm.md#panel-and-composer`): which host it picks, the selected card, and
// the panel's content: the group's rows, live, without consent controls, with the contexts it
// carries. Helm's side of the panel (owner, closes, Escape) is `packages/helm/test/activity-panel.test.ts`.
// Case list: EmDash Build's `test/build-details-ui.test.tsx` (port map section C, stage E).
import { render, type JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ActivityDialog } from "../src/activity-dialog";
import { panelHighlighter, PanelHighlighterContext } from "../src/markdown";
import { ProgramLinksContext } from "../src/program-links";
import type { HelmQuestion } from "../src/protocol";
import { QuestionsContext, type HelmQuestions } from "../src/questions";
import type {
  HelmAssistantMessage,
  HelmMessage,
  HelmPart,
  HelmToolPart,
  HelmUserMessage,
} from "../src/state";
import { ActivityPanelContext, Transcript, type ActivityPanel } from "../src/transcript";
import { UserMessageActionsContext } from "../src/user-message-actions";

afterEach(() => {
  document.body.replaceChildren();
});

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

let ordinal = 0;
const nextKey = (): string => `m${String((ordinal += 1))}`;

type PartSpec = (messageKey: string, index: number) => HelmPart;

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

function thinking(value: string): PartSpec {
  return (key, index) => ({
    kind: "thinking",
    key: `${key}:${index}`,
    text: value,
    redacted: false,
    final: true,
  });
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

function user(value: string): HelmUserMessage {
  const key = nextKey();
  return { role: "user", key, timestamp: 1000, parts: [text(value)(key, 0)] };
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

function edit(toolCallId: string, status: string, extra: Record<string, unknown> = {}): PartSpec {
  return tool(toolCallId, "apply_patch", {
    args: { patch: "*** Begin Patch\n*** Update File: src/app.tsx\n@@\n-a\n+b\n*** End Patch" },
    result: mcp("apply_patch", {
      revision: 1,
      target: { kind: "project" },
      basis,
      status,
      draft: { generation: 1, dirty: status !== "saved", invalidated: false },
      diagnostics: [],
      ...(status === "saved" ? { savedBasis: basis } : {}),
      ...extra,
    }),
  });
}

/** A saved program change: the row body offers "Open tool" where the view has program links. */
function programSave(toolCallId: string, programId: string): PartSpec {
  const head = { kind: "program", intent: "update", head: `mpr1_b3:${"b".repeat(32)}` };
  const value = {
    revision: 1,
    target: { kind: "program", programId },
    status: "saved",
    basis: head,
    savedBasis: head,
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
  };
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return tool(toolCallId, "apply_patch", {
    args: { patch: "*** Begin Patch\n*** Update File: src/a.tsx\n@@\n-a\n+b\n*** End Patch" },
    result: { content, details: { mcpTool: "apply_patch", result: { content } } } as never,
  });
}

/** A save held for a misfit answer: it never folds, and its body offers the misfit form. */
function heldForMisfits(toolCallId: string): PartSpec {
  return edit(toolCallId, "confirmation-required", {
    confirmation: {
      operationId: `ati1_b3:${"1".repeat(32)}`,
      assessmentId: `aa2_b3:${"2".repeat(32)}`,
      reasons: [],
      misfits: [
        {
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
        },
      ],
    },
  });
}

// ---------------------------------------------------------------------------------------------
// A side panel stand-in: it renders content in its own root outside `[data-helm]`, as Helm's does
// ---------------------------------------------------------------------------------------------

function fakePanel(room = true) {
  const [shown, setShown] = createSignal<string | null>(null, { ownedWrite: true });
  const views: string[] = [];
  const released: string[] = [];
  const host = document.createElement("div");
  host.setAttribute("data-helm-side", "");
  document.body.append(host);
  let dispose: (() => void) | undefined;
  let restore: (() => void) | undefined;
  const close = (): void => {
    dispose?.();
    dispose = undefined;
    setShown(null);
  };
  const panel: ActivityPanel = {
    sidebar: true,
    available: () => room,
    shown,
    view(key: string, content: () => JSX.Element, restoreFocus: () => void) {
      views.push(key);
      dispose?.();
      restore = restoreFocus;
      setShown(key);
      dispose = render(content as never, host);
    },
    release(key: string) {
      released.push(key);
      if (shown() === key) close();
    },
  };
  return { panel, views, released, host, close, restoreFocus: () => restore?.() };
}

type HighlighterHost = HTMLDivElement & { karstLoadHighlighter?: () => Promise<unknown> };

/** Mounts a transcript in a `[data-helm]` host whose highlighter marks its output. */
async function mount(element: () => unknown): Promise<HTMLElement> {
  const host: HighlighterHost = document.createElement("div");
  host.setAttribute("data-helm", "");
  host.karstLoadHighlighter = async () => ({
    highlightCode: async (source: string, language: string) =>
      `<pre class="shiki" data-language="${language}"><code><span>${source.replace(/</g, "&lt;")}</span></code></pre>`,
  });
  document.body.append(host);
  render(
    () => (
      <PanelHighlighterContext value={panelHighlighter}>
        {element() as JSX.Element}
      </PanelHighlighterContext>
    ),
    host,
  );
  await settled(host);
  return host;
}

async function settled(host: HTMLElement): Promise<void> {
  await vi.waitFor(() => {
    flush();
    expect(host.childElementCount).toBeGreaterThan(0);
    expect(
      host.querySelector("[data-markdown-state]:not([data-markdown-state='ready'])"),
    ).toBeNull();
  });
}

const visible = (element: Element): boolean => element.closest("[hidden]") === null;
const viewButtons = (host: ParentNode): HTMLButtonElement[] => [
  ...host.querySelectorAll<HTMLButtonElement>("[data-activity-view]"),
];

/** The icons in a button: what it says it opens. */
const iconsOf = (button: Element): (string | null)[] =>
  [...button.querySelectorAll("[data-activity-icon]")].map((icon) =>
    icon.getAttribute("data-activity-icon"),
  );

// ---------------------------------------------------------------------------------------------
// Choosing a host
// ---------------------------------------------------------------------------------------------

describe("choosing a host", () => {
  test("with the panel and room, Steps names the turn to the panel and does not expand in place", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([edit("r1", "saved"), edit("s1", "saved")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    const [button] = viewButtons(host);
    // It opens a panel, not a list in the chat.
    expect(button!.hasAttribute("aria-expanded")).toBe(false);
    expect(button!.hasAttribute("aria-controls")).toBe(false);
    expect(iconsOf(button!)).toEqual(["panel"]);
    button!.click();
    flush();
    expect(side.views).toEqual([messages[0]!.key]);
    expect(host.querySelector("[data-activity-list]")?.hasAttribute("data-rail")).toBe(false);
    expect(visible(host.querySelector("[data-tool-call-id='s1']")!)).toBe(false);
    expect(side.host.querySelector("[data-tool-call-id='s1']")).not.toBeNull();
  });

  test.each([
    ["without the panel", false],
    ["without room (a narrow width)", true],
  ])("%s, Steps expands in place", async (_name, provided) => {
    const messages: HelmMessage[] = [user("go"), assistant([edit("s1", "saved")])];
    const side = fakePanel(false);
    const host = await mount(() =>
      provided ? (
        <ActivityPanelContext value={side.panel}>
          <Transcript messages={messages} />
        </ActivityPanelContext>
      ) : (
        <Transcript messages={messages} />
      ),
    );
    const [button] = viewButtons(host);
    expect(button!.getAttribute("aria-expanded")).toBe("false");
    expect(iconsOf(button!)).toEqual(["caret"]);
    button!.click();
    flush();
    expect(side.views).toEqual([]);
    expect(button!.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector("[data-activity-list]")?.hasAttribute("data-rail")).toBe(true);
    expect(visible(host.querySelector("[data-tool-call-id='s1']")!)).toBe(true);
  });

  test("selects another turn without closing Activity when the selected action is clicked again", async () => {
    const first = [user("Build it"), assistant([edit("a1", "saved"), text("Built.")])];
    const second = [user("Update the gallery"), assistant([edit("b1", "saved")])];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={[...first, ...second]} />
      </ActivityPanelContext>
    ));
    const actions = viewButtons(host);
    actions[0]!.click();
    flush();
    expect(actions[0]!.getAttribute("aria-current")).toBe("true");
    expect(side.host.querySelector("[data-tool-call-id='a1']")).not.toBeNull();
    // The selected card's ring (`BuildDetails.tsx:828`).
    expect(host.querySelector(`[data-activity-card='${first[0]!.key}']`)?.className).toContain(
      "ring-ring/30",
    );

    actions[1]!.click();
    flush();
    expect(actions[0]!.hasAttribute("aria-current")).toBe(false);
    expect(actions[1]!.getAttribute("aria-current")).toBe("true");
    expect(side.host.querySelector("[data-tool-call-id='b1']")).not.toBeNull();
    expect(side.host.querySelector("[data-tool-call-id='a1']")).toBeNull();
    // Clicking the selected turn again is the panel's to ignore (Helm's `activityPanelAction`).
    actions[1]!.click();
    flush();
    expect(side.views).toEqual([first[0]!.key, second[0]!.key, second[0]!.key]);
    expect(actions[1]!.getAttribute("aria-current")).toBe("true");

    side.close();
    flush();
    expect(actions[1]!.hasAttribute("aria-current")).toBe(false);
  });

  test("the panel closing with the focus returns it to the turn's Steps", async () => {
    const messages: HelmMessage[] = [user("go"), assistant([edit("s1", "saved")])];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    const [button] = viewButtons(host);
    button!.click();
    flush();
    side.host.querySelector<HTMLButtonElement>("[data-tool-call-id='s1'] button")?.focus();
    side.close();
    side.restoreFocus();
    expect(document.activeElement).toBe(button);
  });

  test("a turn that leaves the transcript releases the panel", async () => {
    const first = [user("one"), assistant([edit("a1", "saved")])];
    const second = [user("two"), assistant([edit("b1", "saved")])];
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([...first, ...second]);
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages()} />
      </ActivityPanelContext>
    ));
    viewButtons(host)[1]!.click();
    flush();
    // `navigate_tree` to the first turn's branch.
    setMessages(first);
    flush();
    expect(side.released).toEqual([second[0]!.key]);
    expect(side.panel.shown()).toBeNull();
    expect(side.host.childElementCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// The panel's content
// ---------------------------------------------------------------------------------------------

describe("the panel's content", () => {
  test("shows working prose and the final response in the timeline; the chat keeps the response", async () => {
    const messages: HelmMessage[] = [
      user("Build it"),
      assistant(
        [edit("s0", "saved"), text("Writing the first page."), edit("s1", "saved")],
        "toolUse",
      ),
      assistant([text("Your site is ready.")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    const prose = [...host.querySelectorAll("[data-activity-entry='text']")];
    expect(prose.every((entry) => !visible(entry))).toBe(true);
    viewButtons(host)[0]!.click();
    await settled(side.host);
    expect(side.host.textContent).toContain("Writing the first page.");
    expect(side.host.querySelector("[data-tool-call-id='s1']")).not.toBeNull();
    // The final answer is the panel's last step, and the chat shows it too.
    const steps = [...side.host.querySelectorAll("[data-activity-entry]")];
    expect(steps.at(-1)?.getAttribute("data-activity-entry")).toBe("text");
    expect(steps.at(-1)?.textContent).toContain("Your site is ready.");
    expect(host.querySelector("[data-helm-final-answer]")?.textContent).toContain(
      "Your site is ready.",
    );
  });

  test("shows a provider error's retry line as a row of the turn's timeline, as the chat words it", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      {
        ...assistant([edit("s1", "saved")], "error"),
        errorMessage: "read ECONNRESET",
        retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 },
      },
      assistant([edit("s2", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    const chatLine = host.querySelector("[data-helm-stop-note]")!.textContent;
    viewButtons(host)[0]!.click();
    await settled(side.host);
    const row = side.host.querySelector("[data-activity-entry='stop']")!;
    expect(row.querySelector("[data-stop-note='recovered']")?.textContent).toBe(chatLine);
    expect(chatLine).toBe(
      "\u21bb Connection to the model provider dropped. Retried, attempt 1 of 3 worked.",
    );
    // In the timeline after the failed attempt's row, before the retry's.
    const order = [...side.host.querySelectorAll("[data-activity-entry]")].map(
      (entry) => entry.getAttribute("data-activity-entry") ?? "",
    );
    expect(order.indexOf("stop")).toBeGreaterThan(0);
    expect(row.compareDocumentPosition(side.host.querySelector("[data-tool-call-id='s2']")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  test("shows one timeline of every step with no view switcher", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([thinking("Planning"), edit("s1", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    viewButtons(host)[0]!.click();
    await settled(side.host);
    expect(side.host.querySelector("[role='tablist'], [role='tab']")).toBeNull();
    expect(side.host.querySelector("[data-activity-list]")?.hasAttribute("data-rail")).toBe(true);
    expect(side.host.querySelector("[data-activity-entry='thinking']")).not.toBeNull();
    expect(side.host.querySelector("[data-tool-call-id='s1']")).not.toBeNull();
  });

  test("shows the message that started the turn above the timeline and a steering message in it", async () => {
    const messages: HelmMessage[] = [
      user("Add a map"),
      assistant([edit("s1", "saved")], "toolUse"),
      user("Use a dark style"),
      assistant([edit("s2", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    viewButtons(host)[0]!.click();
    await settled(side.host);
    const list = side.host.querySelector("[data-activity-list]")!;
    const bubbles = [...side.host.querySelectorAll("[data-helm-message='user']")];
    expect(bubbles.map((bubble) => bubble.textContent?.trim())).toEqual([
      "Add a map",
      "Use a dark style",
    ]);
    // The first is outside the list, so off the rail; the steer is an entry between its steps.
    expect(list.contains(bubbles[0]!)).toBe(false);
    expect(bubbles[0]!.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      [...list.querySelectorAll(":scope > [data-activity-entry]")].map((entry) =>
        entry.getAttribute("data-activity-entry"),
      ),
    ).toEqual(["row", "bubble", "row", "text"]);
  });

  test("keeps the working card selected while its details are open", async () => {
    const messages: HelmMessage[] = [
      user("Add a map"),
      assistant([tool("r1", "bash", { status: "running" })], "toolUse"),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} running />
      </ActivityPanelContext>
    ));
    const [button] = viewButtons(host);
    button!.click();
    flush();
    expect(button!.getAttribute("aria-current")).toBe("true");
    expect(side.host.textContent).not.toContain("No steps recorded for this response.");
  });

  test("follows its turn while it runs, keeping the rows it shows", async () => {
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([
      user("go"),
      assistant([edit("s1", "saved")], "toolUse"),
    ]);
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages()} running />
      </ActivityPanelContext>
    ));
    viewButtons(host)[0]!.click();
    flush();
    const row = side.host.querySelector("[data-tool-call-id='s1']");
    expect(row).not.toBeNull();
    setMessages([...messages(), assistant([tool("r2", "bash", { status: "running" })], "toolUse")]);
    flush();
    expect(side.host.querySelector("[data-tool-call-id='s1']")).toBe(row);
    const running = side.host.querySelector("[data-tool-call-id='r2']");
    expect(running?.getAttribute("data-tool-state")).toBe("running");
  });

  test("renders no question card or misfit form; those stay in the chat", async () => {
    const messages: HelmMessage[] = [user("go"), assistant([heldForMisfits("c1")], "toolUse")];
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
    const side = fakePanel();
    const host = await mount(() => (
      <QuestionsContext value={questions}>
        <ActivityPanelContext value={side.panel}>
          <Transcript messages={messages} openQuestions={[question]} />
        </ActivityPanelContext>
      </QuestionsContext>
    ));
    expect(host.querySelector("[data-helm-misfit-confirmation]")).not.toBeNull();
    expect(host.querySelector("[data-question-card='q1']")).not.toBeNull();
    viewButtons(host)[0]!.click();
    await settled(side.host);
    const row = side.host.querySelector("[data-tool-call-id='c1']")!;
    expect(row.hasAttribute("data-expanded")).toBe(true);
    expect(row.querySelector("[data-helm-source-outcome]")).not.toBeNull();
    expect(side.host.querySelector("[data-helm-misfit-confirmation]")).toBeNull();
    expect(side.host.querySelector("[data-question-card]")).toBeNull();
  });

  test("highlights its code through the transcript's highlighter, outside [data-helm]", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([text("```ts\nconst a = 1;\n```"), edit("s1", "saved")], "toolUse"),
      assistant([text("Done.")]),
    ];
    const side = fakePanel();
    const host = await mount(() => (
      <ActivityPanelContext value={side.panel}>
        <Transcript messages={messages} />
      </ActivityPanelContext>
    ));
    viewButtons(host)[0]!.click();
    expect(side.host.closest("[data-helm]")).toBeNull();
    await vi.waitFor(() => {
      flush();
      expect(side.host.querySelector("pre.shiki[data-language='typescript']")).not.toBeNull();
    });
  });

  test("opens a saved program through the transcript's program links", async () => {
    const messages: HelmMessage[] = [user("go"), assistant([programSave("p1", "projects")])];
    const open = vi.fn<(programId: string) => void>();
    const side = fakePanel();
    const host = await mount(() => (
      <ProgramLinksContext value={{ open }}>
        <ActivityPanelContext value={side.panel}>
          <Transcript messages={messages} />
        </ActivityPanelContext>
      </ProgramLinksContext>
    ));
    viewButtons(host)[0]!.click();
    flush();
    side.host.querySelector<HTMLButtonElement>("[data-tool-call-id='p1'] button")!.click();
    flush();
    side.host
      .querySelector<HTMLButtonElement>("[data-helm-program-save='projects'] button")!
      .click();
    expect(open).toHaveBeenCalledWith("projects");
  });
});

// ---------------------------------------------------------------------------------------------
// An application chat's dialog
// ---------------------------------------------------------------------------------------------

describe("the application chat's activity dialog", () => {
  const dialog = (): HTMLElement | null =>
    document.querySelector<HTMLElement>("[data-activity-dialog]");

  test("Steps opens the turn's rows in a dialog; Escape closes it and focus returns to Steps", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([edit("r1", "saved"), edit("s1", "saved")]),
    ];
    const host = await mount(() => (
      <ActivityDialog>
        <Transcript messages={messages} />
      </ActivityDialog>
    ));
    const [button] = viewButtons(host);
    expect(button!.hasAttribute("aria-expanded")).toBe(false);
    expect(iconsOf(button!)).toEqual([]);
    button!.focus();
    button!.click();
    await vi.waitFor(() => {
      flush();
      expect(dialog()?.getAttribute("data-activity-dialog")).toBe(messages[0]!.key);
    });
    expect(dialog()!.getAttribute("role")).toBe("dialog");
    expect(dialog()!.querySelector("[data-tool-call-id='s1']")).not.toBeNull();
    expect(visible(host.querySelector("[data-tool-call-id='s1']")!)).toBe(false);

    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await vi.waitFor(() => {
      flush();
      expect(dialog()).toBeNull();
    });
    expect(document.activeElement).toBe(button);
  });

  test("a view's message actions show under the chat's messages, not under the dialog's copies", async () => {
    const messages: HelmMessage[] = [
      user("go"),
      assistant([edit("r1", "saved")], "toolUse"),
      user("and a title"),
      assistant([edit("s1", "saved")]),
    ];
    const host = await mount(() => (
      <UserMessageActionsContext value={() => <button data-test-action="" />}>
        <ActivityDialog>
          <Transcript messages={messages} />
        </ActivityDialog>
      </UserMessageActionsContext>
    ));
    viewButtons(host)[0]!.click();
    await vi.waitFor(() => {
      flush();
      expect(dialog()?.querySelectorAll("[data-helm-message='user']").length).toBe(2);
    });
    expect(host.querySelectorAll("[data-test-action]").length).toBe(2);
    expect(dialog()!.querySelector("[data-test-action]")).toBeNull();
  });

  test("a turn that leaves the transcript closes its dialog", async () => {
    const first = [user("one"), assistant([edit("a1", "saved")])];
    const second = [user("two"), assistant([edit("b1", "saved")])];
    const [messages, setMessages] = createSignal<readonly HelmMessage[]>([...first, ...second]);
    const host = await mount(() => (
      <ActivityDialog>
        <Transcript messages={messages()} />
      </ActivityDialog>
    ));
    viewButtons(host)[1]!.click();
    await vi.waitFor(() => {
      flush();
      expect(dialog()?.getAttribute("data-activity-dialog")).toBe(second[0]!.key);
    });
    setMessages(first);
    await vi.waitFor(() => {
      flush();
      expect(dialog()).toBeNull();
    });
  });
});
