// Which controls a conversation offers follows its policy's refused commands; fork and the project
// restore are also refused for a program-linked conversation.
// A version change (rewind, fork, switching versions, rename) waits for an idle conversation attached in this tab.
import { describe, expect, test } from "vitest";
import type { HelmConversationPolicyV1, HelmSessionRowV1 } from "@karst/chat/protocol";
import { initialHelmState } from "@karst/chat/state";
import {
  conversationControls,
  deleteBlock,
  selectedRow,
  transitionBlock,
} from "../src/panel/conversation-controls";

const DEFAULT: HelmConversationPolicyV1 = { refusedCommands: [] };
const REDUCED: HelmConversationPolicyV1 = {
  refusedCommands: ["fork", "set_session_name", "navigate_tree", "confirm_operation"],
};

function row(
  id: string,
  policy: HelmConversationPolicyV1,
  owner?: HelmSessionRowV1["owner"],
): HelmSessionRowV1 {
  return {
    id,
    preview: "",
    created: null,
    modified: null,
    active: false,
    persisted: true,
    policy,
    ...(owner === undefined ? {} : { owner }),
  };
}

describe("conversation controls", () => {
  test("a default-policy application chat offers what a Helm chat does; a reduced one offers none", () => {
    const all = {
      fork: true,
      rename: true,
      navigateTree: true,
      confirmOperation: true,
      remove: true,
      restoreProject: true,
    };
    // Only Helm's own chats take attachments (ruling 20): an application chat does not.
    expect(conversationControls(row("dev", DEFAULT))).toEqual({ ...all, attach: true });
    expect(conversationControls(row("app", DEFAULT, { kind: "application" }))).toEqual({
      ...all,
      attach: false,
    });
    expect(conversationControls(row("reduced", REDUCED, { kind: "application" }))).toEqual({
      fork: false,
      rename: false,
      navigateTree: false,
      confirmOperation: false,
      remove: true,
      attach: false,
      restoreProject: true,
    });
  });

  test("each refused command removes only its own control", () => {
    expect(conversationControls(row("a", { refusedCommands: ["set_session_name"] }))).toEqual({
      fork: true,
      rename: false,
      navigateTree: true,
      confirmOperation: true,
      remove: true,
      attach: true,
      restoreProject: true,
    });
    expect(
      conversationControls(
        row("b", { refusedCommands: ["confirm_operation", "classifier_route"] }),
      ),
    ).toEqual({
      fork: true,
      rename: true,
      navigateTree: true,
      confirmOperation: false,
      remove: true,
      attach: true,
      restoreProject: true,
    });
  });

  test("a program chat cannot fork or be deleted because of its binding, not its policy", () => {
    expect(
      conversationControls(
        row("p", { refusedCommands: [] }, { kind: "program", programId: "orders" }),
      ),
    ).toEqual({
      fork: false,
      rename: true,
      navigateTree: true,
      confirmOperation: true,
      remove: false,
      attach: false,
      // A program conversation's target is its program, not the project.
      restoreProject: false,
    });
  });

  test("a new chat or a row not listed yet offers every control", () => {
    expect(conversationControls(selectedRow([], null))).toEqual({
      fork: true,
      rename: true,
      navigateTree: true,
      confirmOperation: true,
      remove: true,
      attach: true,
      restoreProject: true,
    });
    expect(selectedRow([row("a", REDUCED)], "missing")).toBeUndefined();
    expect(selectedRow([row("a", REDUCED), row("b", DEFAULT)], "b")?.policy).toBe(DEFAULT);
  });
});

describe("transition block", () => {
  const idle = {
    ...initialHelmState,
    attachment: "browser" as const,
    contextReady: true,
  };
  test("an idle attached conversation can change versions", () => {
    expect(transitionBlock(idle)).toBe("");
  });
  test("each blocking state names its reason, the attachment first", () => {
    expect(transitionBlock({ ...idle, attachment: "terminal-held", connection: "running" })).toBe(
      "A terminal is using this chat.",
    );
    expect(transitionBlock({ ...idle, attachment: "terminal-held" })).toBe(
      "A terminal is using this chat.",
    );
    expect(transitionBlock({ ...idle, contextReady: false })).toBe(
      "The chat is unavailable. Reconnect first.",
    );
    expect(transitionBlock({ ...idle, queue: { steering: ["x"], followUp: [], host: [] } })).toBe(
      "Clear or finish queued messages first.",
    );
    expect(transitionBlock({ ...idle, connection: "running" })).toBe(
      "Unavailable while the agent is working.",
    );
  });
  test("an open editor request names whose text it is", () => {
    expect(transitionBlock({ ...idle, editorRequest: { id: "transition-1", text: "x" } })).toBe(
      "Insert or discard the restored text first.",
    );
    expect(transitionBlock({ ...idle, editorRequest: { id: "e1", text: "x" } })).toBe(
      "Insert or discard the requested editor text first.",
    );
  });
  test("a delete waits only for a terminal, a queue or a working agent", () => {
    expect(deleteBlock({ ...idle, attachment: "none" })).toBe("");
    expect(deleteBlock({ ...idle, connection: "ended" })).toBe("");
    expect(deleteBlock({ ...idle, contextReady: false, pendingUi: [{}] as never })).toBe("");
    expect(deleteBlock({ ...idle, attachment: "terminal-held" })).toBe(
      "A terminal is using this chat.",
    );
    expect(
      deleteBlock({ ...idle, queue: { steering: [], followUp: [], host: ["x"] as never } }),
    ).toBe("Clear or finish queued messages first.");
    expect(deleteBlock({ ...idle, connection: "starting" })).toBe(
      "Unavailable while the agent is working.",
    );
  });
  test("a chat shown without Pi, or whose Pi ended, can change: the command starts one", () => {
    expect(transitionBlock({ ...idle, attachment: "none" })).toBe("");
    expect(transitionBlock({ ...idle, connection: "ended", contextReady: false })).toBe("");
    expect(transitionBlock({ ...idle, connection: "ended", attachment: "terminal-held" })).toBe(
      "A terminal is using this chat.",
    );
    expect(transitionBlock({ ...idle, attachment: "none", connection: "running" })).toBe(
      "Unavailable while the agent is working.",
    );
  });
});
