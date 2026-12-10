/**
 * The project status's `conversations` (`project-status-route.ts`, design "Replays only"): over
 * hand-built Pi session files and index rows, against the replay served. A conversation is the
 * replay's when it has no session file yet, or every message entry on every branch is the replay's
 * output or one of its prompts (host blocks aside).
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendAttachmentsBlock, attachmentsBlock } from "@karst/chat/attachments-block";
import { appendPageContextBlock, pageContextBlock } from "@karst/chat/page-context-block";
import { afterEach, describe, expect, it } from "vitest";

import { ConversationIndex, conversationStoreDirectory } from "../src/conversation-store.js";
import { projectConversations } from "../src/project-status-route.js";
import type { ReplayFile } from "../src/replay-responses.js";
import { createProjectReplay, type ProjectReplay } from "../src/replay-route.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const FILE: ReplayFile = {
  scenario: {
    source: { model: "openai/gpt-6.1-terra" },
    start: { starter: "empty" },
    turns: [
      {
        prompt: "build a tracker",
        messages: [
          { calls: [{ id: "t1.s1", tool: "get_guidance", arguments: { topic: "data" } }] },
          { text: "done one" },
        ],
      },
      { prompt: "add a due date", messages: [{ text: "done two" }] },
    ],
  },
};

const timestamp = "2026-11-30T10:00:00.000Z";
type Entry = Record<string, unknown>;
const message = (id: string, parentId: string | null, body: Entry): Entry => ({
  type: "message",
  id,
  parentId,
  timestamp,
  message: { timestamp: Date.parse(timestamp), ...body },
});
const user = (id: string, parentId: string | null, text: string) =>
  message(id, parentId, { role: "user", content: [{ type: "text", text }] });
const replayReply = (id: string, parentId: string, text = "done one") =>
  message(id, parentId, {
    role: "assistant",
    provider: "karst-replay",
    model: "replay",
    api: "openai-responses",
    stopReason: "stop",
    content: [{ type: "text", text }],
  });
const replayCall = (id: string, parentId: string) =>
  message(id, parentId, {
    role: "assistant",
    provider: "karst-replay",
    model: "replay",
    api: "openai-responses",
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: "call_t1_m1_c1", name: "get_guidance", arguments: {} }],
  });
const toolResult = (id: string, parentId: string) =>
  message(id, parentId, {
    role: "toolResult",
    toolCallId: "call_t1_m1_c1",
    toolName: "get_guidance",
    content: [{ type: "text", text: "{}" }],
    isError: false,
  });
const visitorModelReply = (id: string, parentId: string) =>
  message(id, parentId, {
    role: "assistant",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    api: "anthropic-messages",
    stopReason: "stop",
    content: [{ type: "text", text: "Made it blue." }],
  });
const custom = (id: string, parentId: string, customType: string): Entry => ({
  type: "custom",
  id,
  parentId,
  timestamp,
  customType,
  data: {},
});
const customMessage = (id: string, parentId: string, customType: string, content: unknown) => ({
  type: "custom_message",
  id,
  parentId,
  timestamp,
  customType,
  content,
  display: false,
});

/** One whole replayed turn 1 as Karst writes it: records, the prompt with its page block, the run. */
const PAGE_BLOCK = pageContextBlock(['Route: "/"; title: ""; status: valid']);
const TURN_ONE: readonly Entry[] = [
  custom("r1", "", "karst-page-context"),
  custom("r2", "r1", "karst-revision"),
  message("s1", "r2", { role: "system", content: "You are the project authoring agent." }),
  user("u1", "s1", appendPageContextBlock("build a tracker", PAGE_BLOCK)),
  replayCall("a1", "u1"),
  toolResult("t1", "a1"),
  replayReply("a2", "t1"),
  customMessage("e1", "a2", "karst-turn-end", []),
].map((entry, at) => (at === 0 ? { ...entry, parentId: null } : entry));

interface Fixture {
  readonly root: string;
  readonly karstDirectory: string;
  readonly index: ConversationIndex;
  session(id: string, entries: readonly Entry[]): Promise<void>;
  read(replay?: ProjectReplay): Promise<string>;
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "karst-status-conversations-"));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  const store = conversationStoreDirectory(karstDirectory);
  await mkdir(store, { recursive: true });
  const index = await ConversationIndex.open(karstDirectory);
  return {
    root,
    karstDirectory,
    index,
    async session(id, entries) {
      const header = { type: "session", version: 3, id, timestamp, cwd: root };
      await writeFile(
        join(store, `${id}.jsonl`),
        `${[header, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      );
    },
    read: (replay) =>
      projectConversations({
        projectRoot: root,
        karstDirectory,
        conversations: index,
        replay: { current: () => replay },
      })(),
  };
}

const served = () => createProjectReplay(FILE, join(tmpdir(), "karst-status-unused.ndjson"));

describe("the status's conversations", () => {
  it("is none with no conversation, or only rows without a session file yet", async () => {
    const h = await fixture();
    expect(await h.read(served())).toBe("none");
    expect(await h.read()).toBe("none");
    // Helm's auto-created replay chat before its first turn.
    await h.index.register({ id: "c1", owner: "helm", instructionSet: [] });
    expect(await h.read(served())).toBe("none");
    expect(await h.read()).toBe("none");
  });

  it("is replay when every message is the replay's: its prompts with host blocks, its output, Karst's records and continuations", async () => {
    const h = await fixture();
    await h.index.register({ id: "c1", owner: "helm", instructionSet: [] });
    const attached = appendAttachmentsBlock(
      "add a due date",
      attachmentsBlock({ images: [], files: [{ id: "f1", name: "notes.txt", bytes: 4 }] }),
    );
    await h.session("c1", [
      ...TURN_ONE,
      // An automatic continuation is a custom message; the replay answers it.
      customMessage("k1", "e1", "karst-continuation", "Automatic continuation from Karst."),
      replayReply("a3", "k1", "Replay: the scenario holds no message for this request."),
      customMessage("e2", "a3", "karst-turn-end", []),
      user("u2", "e2", appendPageContextBlock(attached, PAGE_BLOCK)),
      replayReply("a4", "u2", "done two"),
    ]);
    expect(await h.read(served())).toBe("replay");
    // No replay served: any stored session file is the visitor's.
    expect(await h.read()).toBe("other");
  });

  it("is replay for a turn a reload cut off and Helm played again (D27): both branches are the replay's", async () => {
    const h = await fixture();
    await h.session("c1", [
      ...TURN_ONE.slice(0, 6),
      // Rewound to before the prompt; the prompt sent again on a new branch.
      user("u1b", "s1", appendPageContextBlock("build a tracker", PAGE_BLOCK)),
      replayCall("a1b", "u1b"),
      toolResult("t1b", "a1b"),
      replayReply("a2b", "t1b"),
    ]);
    expect(await h.read(served())).toBe("replay");
  });

  it("is other once the visitor typed a prompt after the end, even with the prompt text in a page block", async () => {
    const h = await fixture();
    await h.session("c1", [
      ...TURN_ONE,
      user("u2", "e1", "make it blue"),
      replayReply("a3", "u2", "Replay: the run stopped before this request."),
    ]);
    expect(await h.read(served())).toBe("other");
    const page = pageContextBlock(["Text: build a tracker"]);
    await h.session("c1", [
      ...TURN_ONE,
      user("u2", "e1", appendPageContextBlock("make it blue", page)),
    ]);
    expect(await h.read(served())).toBe("other");
  });

  it("is other for a turn on another model", async () => {
    const h = await fixture();
    await h.session("c1", [
      ...TURN_ONE,
      user("u2", "e1", "add a due date"),
      visitorModelReply("a3", "u2"),
    ]);
    expect(await h.read(served())).toBe("other");
  });

  it("is other for a visitor turn left on an abandoned branch after Rewind", async () => {
    const h = await fixture();
    await h.session("c1", [
      ...TURN_ONE,
      user("u2", "e1", "make it blue"),
      visitorModelReply("a3", "u2"),
      // Rewound to turn 1's end: the current branch is the replay's alone.
      user("u2b", "e1", "add a due date"),
      replayReply("a3b", "u2b", "done two"),
    ]);
    expect(await h.read(served())).toBe("other");
  });

  it("is other for a program or application row, with or without its file", async () => {
    for (const owner of ["program", "application"] as const) {
      const h = await fixture();
      await h.index.register({ id: "p1", owner });
      expect(await h.read(served())).toBe("other");
      await h.session("p1", TURN_ONE);
      expect(await h.read(served())).toBe("other");
    }
  });
});
