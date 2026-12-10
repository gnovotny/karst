// The `get_tree` and `get_entries` replies of Karst's copy of Pi's RPC loop (`pi-rpc-mode.js`)
// over a conversation whose session entries pass Helm's 32 MiB reply line: page and revision
// records, long tool output, thinking and summaries. Each reply stays small, and Helm's projection of it is
// the projection of Pi's untrimmed tree. The loop runs in-process over a real Pi
// `SessionManager`; the commands read nothing else of the session.

import { PassThrough } from "node:stream";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";

import { appendPageContextBlock, pageContextBlock } from "@karst/chat/page-context-block";
import { decodePiEntriesData, decodePiOutputLine, decodePiTreeData } from "@karst/chat/protocol";

import { treeImageTotals } from "../src/helm-conversation-images.js";
import { runRpcMode } from "../src/pi-rpc-mode.js";

/** A session entry as these replies carry it, as far as the assertions read it. */
interface RawEntry {
  readonly id: string;
  readonly type: string;
  readonly message?: {
    readonly role: string;
    readonly timestamp?: number;
    readonly content?: unknown;
  };
  readonly content?: unknown;
}

/** `HELM_PI_LINE_MAX_BYTES` (`helm-session.ts`). */
const LINE_MAX_BYTES = 32 * 1024 * 1024;

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** A conversation past the reply line: 70 rounds, each with a 480 KiB page record. */
function longConversation(): SessionManager {
  const manager = SessionManager.inMemory("/project");
  const page = {
    rows: Array.from({ length: 4_000 }, (_, row) => ({ row, text: "x".repeat(100) })),
  };
  let firstUser = "";
  for (let round = 0; round < 70; round += 1) {
    // As the service sends it: the revision record, the typed text, then the page block the panel splits off.
    manager.appendCustomEntry("karst-revision", {
      acceptedRevisionId: `apr2_b3:r${String(round)}`,
    });
    const typed = `Round ${String(round)}: make the header sticky.`;
    const user = manager.appendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: appendPageContextBlock(typed, pageContextBlock(["main > header: Site title"])),
        },
      ],
      timestamp: 1_700_000_000_000 + round,
    });
    firstUser ||= user;
    manager.appendCustomEntry("karst-page-context", page);
    manager.appendMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "t".repeat(20_000), thinkingSignature: "s".repeat(4_000) },
        // 511 characters, then a short part: the projection joins them with a space.
        { type: "text", text: "a".repeat(511) },
        { type: "text", text: "after" },
        {
          type: "toolCall",
          id: `call_${String(round)}`,
          name: "source_write",
          arguments: {
            path: "src/app.tsx",
            text: "w".repeat(30_000),
            nested: { a: { b: { c: [1] } } },
          },
        },
      ],
      api: "openai-responses",
      provider: "test",
      model: "test",
      usage,
      stopReason: "toolUse",
      timestamp: 1_700_000_000_500 + round,
    });
    // A web search record (`karst-web-search`): only its reply and sources' URL and title cross.
    manager.appendCustomEntry("karst-web-search", {
      v: 1,
      reply: 1_700_000_000_500 + round,
      sources: [
        { url: `https://example.com/${String(round)}`, title: "Example", text: "q".repeat(400) },
        { url: "javascript:alert(1)" },
        { url: `https://example.com/${"x".repeat(3_000)}` },
        { url: 5, title: { nested: true } },
      ],
      blocks: [{ type: "text", text: "b".repeat(100_000) }],
    });
    manager.appendMessage({
      role: "toolResult",
      toolCallId: `call_${String(round)}`,
      toolName: "source_write",
      content: [{ type: "text", text: `Wrote ü${"r".repeat(40_000)}` }],
      details: { diff: "d".repeat(60_000) },
      isError: false,
      timestamp: 1_700_000_000_700 + round,
    });
  }
  // A user message with images, one before its text, and a bash execution: a message without
  // `content`.
  manager.appendMessage({
    role: "user",
    content: [
      { type: "image", data: "j".repeat(150_000), mimeType: "image/jpeg" },
      { type: "text", text: "This screenshot" },
      { type: "image", data: "i".repeat(200_000), mimeType: "image/png" },
      { type: "text", text: "shows the overlap." },
    ],
    timestamp: 1_700_000_001_000,
  });
  manager.appendMessage({
    role: "bashExecution",
    command: "ls",
    output: "o".repeat(50_000),
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 1_700_000_001_100,
  } as never);
  manager.appendCustomMessageEntry(
    "karst-continuation",
    [{ type: "text", text: `Continue: ${"c".repeat(2_000)}` }],
    true,
    { plan: "p".repeat(10_000) },
  );
  manager.appendCompaction(`Summary ${"m".repeat(5_000)}`, firstUser, 1_000, { files: ["a"] });
  manager.appendSessionInfo("Long chat");
  manager.appendLabelChange(firstUser, "start");
  // An abandoned branch with its summary.
  manager.branchWithSummary(firstUser, `Branch ${"b".repeat(3_000)}`, { readFiles: ["b"] });
  manager.appendMessage({ role: "user", content: "a plain string message", timestamp: 1 });
  return manager;
}

/** The loop over `manager` and Pi's live `messages`, and each reply line by command id. */
async function rpcLoop(manager: SessionManager, messages: readonly unknown[] = []) {
  const input = new PassThrough();
  const lines: string[] = [];
  const session = {
    sessionManager: manager,
    messages,
    isIdle: true,
    subscribe: () => () => undefined,
    bindExtensions: async () => undefined,
  };
  const host = { session, setRebindSession: () => undefined, dispose: async () => undefined };
  const terminate = new AbortController();
  void runRpcMode(host as never, {
    input,
    output: (line) => lines.push(line),
    end: () => undefined,
    terminate: terminate.signal,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return {
    async ask(command: Record<string, unknown>): Promise<string> {
      input.write(`${JSON.stringify(command)}\n`);
      const tag = `"id":"${String(command.id)}"`;
      for (let wait = 0; wait < 100; wait += 1) {
        const line = lines.find((item) => item.includes(tag));
        if (line !== undefined) return line;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`no reply to ${String(command.id)}`);
    },
    close: () => terminate.abort(),
  };
}

it("answers get_tree and get_entries within the reply line, projecting as Pi's untrimmed tree", async () => {
  const manager = longConversation();
  const tree = { tree: manager.getTree(), leafId: manager.getLeafId() };
  const entries = { entries: manager.getEntries(), leafId: manager.getLeafId() };
  // The case is real: Pi's own reply would not fit the line.
  expect(Buffer.byteLength(JSON.stringify(tree))).toBeGreaterThan(LINE_MAX_BYTES);
  const loop = await rpcLoop(manager);
  try {
    const treeLine = await loop.ask({ id: "tree", type: "get_tree" });
    const entriesLine = await loop.ask({ id: "entries", type: "get_entries" });
    const since = manager.getEntries()[200]!.id;
    const sinceLine = await loop.ask({ id: "since", type: "get_entries", since });
    // About 290 entries: each keeps its envelope and at most a preview's text, and a user
    // message keeps its text.
    expect(Buffer.byteLength(treeLine)).toBeLessThan(256 * 1024);
    expect(Buffer.byteLength(entriesLine)).toBeLessThan(256 * 1024);

    const decoded = (line: string): unknown => {
      const output = decodePiOutputLine(line.replace(/\n$/u, ""));
      if (output.type !== "response" || !output.success) throw new Error(line.slice(0, 200));
      return output.data;
    };
    // The service's own decode of the line, against Pi's data without the line decode's depth bound.
    const untrimmed = JSON.parse(JSON.stringify(tree)) as unknown;
    expect(decodePiTreeData(decoded(treeLine))).toEqual(decodePiTreeData(untrimmed));
    const searched = decodePiTreeData(decoded(treeLine)).entries.filter(
      (entry) => entry.webSources !== undefined,
    );
    expect(searched).toHaveLength(70);
    expect(searched[0]).toMatchObject({
      webSourcesReply: 1_700_000_000_500,
      webSources: [{ url: "https://example.com/0", title: "Example" }],
    });
    expect(decodePiEntriesData(decoded(entriesLine))).toEqual(
      decodePiEntriesData(JSON.parse(JSON.stringify(entries))),
    );
    const sinceIndex = entries.entries.findIndex((entry) => entry.id === since);
    expect(decodePiEntriesData(decoded(sinceLine))).toEqual(
      decodePiEntriesData(
        JSON.parse(
          JSON.stringify({
            entries: entries.entries.slice(sinceIndex + 1),
            leafId: entries.leafId,
          }),
        ),
      ),
    );
    // The previews the projection reads survive: a user message without its page block, and a
    // reply's first 512 characters across its text parts.
    const projected = decodePiTreeData(decoded(treeLine)).entries;
    expect(projected.find((entry) => entry.role === "user")?.preview).toBe(
      "Round 0: make the header sticky.",
    );
    expect(projected.find((entry) => entry.role === "assistant")?.preview).toBe(
      `${"a".repeat(511)} `,
    );
    // Each revision record keeps the id Rewind and Fork restore.
    expect(projected.flatMap((entry) => entry.acceptedRevisionId ?? [])).toEqual(
      Array.from({ length: 70 }, (_, round) => `apr2_b3:r${String(round)}`),
    );
    // Bodies no reader of these replies reads stay with Pi.
    expect(treeLine).not.toContain("x".repeat(100));
    expect(treeLine).not.toContain("w".repeat(1_000));
    expect(treeLine).not.toContain("d".repeat(1_000));
    expect(treeLine).not.toContain("t".repeat(1_000));
    expect(treeLine).not.toContain("i".repeat(1_000));
    expect(treeLine).not.toContain("o".repeat(1_000));
    expect(treeLine).not.toContain("j".repeat(1_000));
    expect(projected.find((entry) => entry.preview?.startsWith("This screenshot"))?.preview).toBe(
      "This screenshot shows the overlap.",
    );
    // Its images stay as stubs at their content index, beside its whole text.
    const shot = (decoded(entriesLine) as { entries: RawEntry[] }).entries.find(
      (entry) => entry.message?.timestamp === 1_700_000_001_000,
    );
    expect(shot?.message?.content).toEqual([
      { type: "image", mimeType: "image/jpeg", data: "", dataLength: 150_000 },
      { type: "text", text: "This screenshot" },
      { type: "image", mimeType: "image/png", data: "", dataLength: 200_000 },
      { type: "text", text: "shows the overlap." },
    ]);
    const bash = projected.find((entry) => entry.role === "bashExecution");
    expect(bash).toMatchObject({ type: "message" });
    expect(bash?.preview).toBeUndefined();
  } finally {
    loop.close();
  }
});

it("keeps every image block as a stub at its content index, so the image cap counts the trimmed tree", async () => {
  const manager = SessionManager.inMemory("/project");
  const userContent = [
    { type: "image", data: "A".repeat(300), mimeType: "image/png" },
    { type: "text", text: "look" },
    { type: "image", data: "B".repeat(500), mimeType: "image/jpeg" },
    { type: "text", text: "and this" },
  ] as const;
  const first = manager.appendMessage({
    role: "user",
    content: [...userContent],
    timestamp: 1_700_000_002_000,
  });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "s".repeat(600) }],
    api: "openai-responses",
    provider: "test",
    model: "test",
    usage,
    stopReason: "stop",
    timestamp: 1_700_000_002_100,
  });
  // Images after the preview's 512 characters: a tool result and a custom message.
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call_shot",
    toolName: "screenshot",
    content: [
      { type: "text", text: "r".repeat(1_000) },
      { type: "image", data: "C".repeat(700), mimeType: "image/png" },
    ],
    isError: false,
    timestamp: 1_700_000_002_200,
  });
  manager.appendCustomMessageEntry(
    "karst-test",
    [
      { type: "text", text: "c".repeat(600) },
      { type: "image", data: "D".repeat(100), mimeType: "image/png" },
    ],
    true,
  );
  // An abandoned branch holding one more image.
  manager.appendMessage({
    role: "user",
    content: [
      { type: "image", data: "E".repeat(50), mimeType: "image/png" },
      { type: "text", text: "x" },
    ],
    timestamp: 1_700_000_002_300,
  });
  manager.branch(first);
  manager.appendMessage({ role: "user", content: "after", timestamp: 1_700_000_002_400 });
  const untrimmed = JSON.parse(
    JSON.stringify({ tree: manager.getTree(), leafId: manager.getLeafId() }),
  ) as unknown;
  const held = { images: 5, base64: 300 + 500 + 700 + 100 + 50 };
  expect(treeImageTotals(untrimmed)).toEqual(held);

  const loop = await rpcLoop(manager);
  try {
    const data = (line: string): unknown => {
      const output = decodePiOutputLine(line.replace(/\n$/u, ""));
      if (output.type !== "response" || !output.success) throw new Error(line.slice(0, 200));
      return output.data;
    };
    const tree = data(await loop.ask({ id: "tree", type: "get_tree" }));
    const entries = data(await loop.ask({ id: "entries", type: "get_entries" }));
    // The cap reads the trimmed replies as it would Pi's own.
    expect(treeImageTotals(tree)).toEqual(held);
    expect(treeImageTotals(entries)).toEqual(held);
    expect(JSON.stringify(tree)).not.toMatch(/AAAA|BBBB|CCCC|DDDD|EEEE/u);
    expect(decodePiTreeData(tree)).toEqual(decodePiTreeData(untrimmed));

    const listed = (entries as { entries: RawEntry[] }).entries;
    // A user message's parts keep the session file's content indices.
    expect(listed.find((entry) => entry.id === first)?.message?.content).toEqual(
      userContent.map((part) =>
        part.type === "image"
          ? { type: "image", mimeType: part.mimeType, data: "", dataLength: part.data.length }
          : part,
      ),
    );
    expect(listed.find((entry) => entry.message?.role === "toolResult")?.message?.content).toEqual([
      { type: "text", text: "r".repeat(512) },
      { type: "image", mimeType: "image/png", data: "", dataLength: 700 },
    ]);
    expect(listed.find((entry) => entry.type === "custom_message")?.content).toEqual([
      { type: "text", text: "c".repeat(512) },
      { type: "image", mimeType: "image/png", data: "", dataLength: 100 },
    ]);
  } finally {
    loop.close();
  }
});

it("stubs get_messages' image blocks and leaves an existing stub's dataLength unchanged", async () => {
  const stub = { type: "image", mimeType: "image/png", data: "", dataLength: 4_000 };
  const live = [
    {
      role: "user",
      content: [
        { type: "image", data: "F".repeat(800), mimeType: "image/jpeg" },
        { type: "text", text: "look" },
        stub,
      ],
      timestamp: 1_700_000_003_000,
    },
  ];
  const loop = await rpcLoop(SessionManager.inMemory("/project"), live);
  try {
    const line = await loop.ask({ id: "messages", type: "get_messages" });
    const output = decodePiOutputLine(line.replace(/\n$/u, ""));
    if (output.type !== "response" || !output.success) throw new Error(line.slice(0, 200));
    expect((output.data as { messages: { content: unknown }[] }).messages[0]!.content).toEqual([
      { type: "image", mimeType: "image/jpeg", data: "", dataLength: 800 },
      { type: "text", text: "look" },
      stub,
    ]);
    // Pi's live message keeps its bytes.
    expect(live[0]!.content[0]).toMatchObject({ data: "F".repeat(800) });
  } finally {
    loop.close();
  }
});
