import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import { TOOL_INPUT_LARK_META_KEY } from "@karst/authoring-surface/final-authoring-surface";
import {
  PiJsonWhitespaceStall,
  PI_JSON_WHITESPACE_STALL_LIMIT,
  piJsonWhitespaceStallDiagnostic,
} from "../src/project/pi-json-whitespace-stall.js";
import {
  piArgumentRepetitionDiagnostic,
  PiArgumentRepetition,
  PI_ARGUMENT_REPEATED_TOKEN_MAX,
  PI_ARGUMENT_BARE_VALUE_RUN_LIMIT,
  PI_ARGUMENT_REPETITION_LIMIT,
  piArgumentRepetitionLimit,
} from "../src/project/pi-argument-repetition.js";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  PI_TURN_END_CUSTOM_TYPE,
  type PiCustomMessage,
  type PiExtensionApi,
  type PiMcpBridgeToolSpec,
  type PiRegisteredTool,
} from "../src/project/pi-mcp-extension.js";

const spaces = " ".repeat(PI_JSON_WHITESPACE_STALL_LIMIT);

describe("JSON argument lexical progress", () => {
  it("stops the captured unsubmitted stream without retaining or repairing its body", async () => {
    const prefix = await readFile(
      new URL("./fixtures/pi-json-whitespace/captured-prefix.json.txt", import.meta.url),
      "utf8",
    );
    const detector = new PiJsonWhitespaceStall();
    expect(detector.push(prefix)).toBe(false);
    expect(detector.push(spaces.slice(1))).toBe(false);
    expect(detector.push("\n")).toBe(true);
    expect(detector.push("]}")).toBe(true);
  });

  it("ignores arbitrarily large source-string whitespace and escaped quotes across chunks", () => {
    const detector = new PiJsonWhitespaceStall();
    expect(detector.push('{"source":"const text = ' + String.fromCharCode(92))).toBe(false);
    expect(detector.push('"' + spaces.repeat(3))).toBe(false);
    expect(detector.push("\\")).toBe(false);
    expect(detector.push("\\" + spaces)).toBe(false);
    expect(detector.push('"}')).toBe(false);
    expect(detector.push(spaces)).toBe(true);
  });

  it("resets outside-string whitespace on actual JSON progress", () => {
    const detector = new PiJsonWhitespaceStall();
    expect(detector.push("[" + spaces.slice(1))).toBe(false);
    expect(detector.push("0," + spaces.slice(1))).toBe(false);
    expect(detector.push("1]")).toBe(false);
  });
});

/** A captured gpt-6-luna `source_edit` stream: its provider deltas before `]}` repeated `times`. */
async function lunaStream(): Promise<{ deltas: string[]; repeated: string; times: number }> {
  return JSON.parse(
    await readFile(
      new URL("./fixtures/pi-argument-repetition/luna-source-edit.json", import.meta.url),
      "utf8",
    ),
  ) as { deltas: string[]; repeated: string; times: number };
}

describe("repeated-token argument guard", () => {
  it("stops the captured degenerate stream once `]}` fills the limit", async () => {
    const stream = await lunaStream();
    const guard = new PiArgumentRepetition();
    for (const delta of stream.deltas) expect(guard.push(delta)).toBeUndefined();
    let sent = 0;
    let token: string | undefined;
    while (token === undefined && sent < stream.times) {
      token = guard.push(stream.repeated);
      sent += 1;
    }
    expect(token).toBe("]}");
    expect(sent).toBe(PI_ARGUMENT_REPETITION_LIMIT / 2);
    // It stays stopped, whatever follows.
    expect(guard.push("x")).toBe("]}");
  });

  it("stops the captured stream that repeated a 20-character token within 2 KB of the run", async () => {
    // hand-written.class-booking.1 (sweep8): one valid replacement, then `"metadata.title"  , `
    // about 13,800 times (277 KB over 29 minutes). The fixture keeps the first 5 KB of deltas.
    const { deltas } = JSON.parse(
      await readFile(
        new URL(
          "./fixtures/pi-argument-repetition/class-booking-source-edit.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as { deltas: string[] };
    const repeated = '"metadata.title"  , ';
    const runStart = deltas.join("").indexOf(repeated);
    const guard = new PiArgumentRepetition();
    let read = 0;
    let token: string | undefined;
    for (const delta of deltas) {
      token = guard.push(delta);
      read += delta.length;
      if (token !== undefined) break;
    }
    expect(token).toHaveLength(repeated.length);
    expect(repeated.repeat(2)).toContain(token);
    // 128 repeats of the 20-character token: 2,560 characters.
    expect(piArgumentRepetitionLimit(repeated.length)).toBe(2_560);
    expect(read - runStart).toBeGreaterThanOrEqual(2_560);
    expect(read - runStart).toBeLessThan(2_560 + 32);
  });

  it("reads tokens of one to 32 characters, coalesced or split across deltas", () => {
    // The token as found: the repeated one, read from wherever the run reached the limit.
    const rotation = (token: string, found: string | undefined) =>
      found?.length === token.length && (token + token).includes(found);
    const longest = "abcdefghijklmnopqrstuvwxyz012345";
    expect(longest).toHaveLength(PI_ARGUMENT_REPEATED_TOKEN_MAX);
    for (const token of ["x", "\\n", "abc", "0, 1", '"metadata.title"  , ', longest]) {
      const short = Math.floor((piArgumentRepetitionLimit(token.length) - 1) / token.length);
      const whole = new PiArgumentRepetition();
      expect(whole.push(`{"a":"${token.repeat(short)}`)).toBeUndefined();
      expect(rotation(token, whole.push(token.repeat(2)))).toBe(true);
      const split = new PiArgumentRepetition();
      const text = token.repeat(short + 2);
      let found: string | undefined;
      for (let at = 0; at < text.length && found === undefined; at += 7)
        found = split.push(text.slice(at, at + 7));
      expect(rotation(token, found)).toBe(true);
    }
  });

  it("passes a token of 33 characters, a broken run, whitespace and real source", async () => {
    const long = new PiArgumentRepetition();
    const token = "abcdefghijklmnopqrstuvwxyz0123456";
    expect(token).toHaveLength(PI_ARGUMENT_REPEATED_TOKEN_MAX + 1);
    expect(long.push(token.repeat(PI_ARGUMENT_REPETITION_LIMIT))).toBeUndefined();
    // A 32-character line repeated 100 times: under its 128 repeats.
    const line = new PiArgumentRepetition();
    const row = "| 2026-01-01 | open | 0 | 0 | \\n";
    expect(row).toHaveLength(PI_ARGUMENT_REPEATED_TOKEN_MAX);
    expect(piArgumentRepetitionLimit(row.length)).toBe(128 * row.length);
    expect(line.push(`{"source":"${row.repeat(100)}`)).toBeUndefined();
    expect(line.push(row.repeat(27))).toBeUndefined();
    expect(line.push(row)).toBe(row);
    const broken = new PiArgumentRepetition();
    const half = "]}".repeat(PI_ARGUMENT_REPETITION_LIMIT / 2 - 1);
    expect(broken.push(`${half}x${half}`)).toBeUndefined();
    const blank = new PiArgumentRepetition();
    expect(blank.push(" ".repeat(PI_JSON_WHITESPACE_STALL_LIMIT * 2))).toBeUndefined();
    expect(blank.push("\n\t".repeat(PI_JSON_WHITESPACE_STALL_LIMIT))).toBeUndefined();
    const source = await readFile(
      new URL("../src/project/pi-mcp-extension.ts", import.meta.url),
      "utf8",
    );
    const edit = new PiArgumentRepetition();
    const args = JSON.stringify({
      files: [{ kind: "write", path: "src/a.ts", source: `// ${"=".repeat(200)}\n${source}` }],
    });
    expect(edit.push(args)).toBeUndefined();
  });

  it("passes legitimate long arguments: repeated rows, similar JSON entries and base64", () => {
    const write = (path: string, source: string) =>
      JSON.stringify({ files: [{ kind: "write", path, source }] });
    // A 20-character CSV row (`\n` escaped in the JSON string) repeated 100 times: 2,000
    // characters, under the limit; the guard stops at 128 exact repeats.
    const row = "2026-01-01,open,10\n";
    const csv = `date,state,booked\n${row.repeat(100)}2026-01-02,open,3\n`;
    expect(JSON.stringify(row).slice(1, -1)).toHaveLength(20);
    // A Markdown table whose filler row repeats 60 times between real rows.
    const filler = "| - | - | - | - | - |\n";
    const markdown = `| a | b | c | d | e |\n${filler.repeat(60)}| 1 | 2 | 3 | 4 | 5 |\n${filler.repeat(60)}`;
    // Similar JSON entries: each differs from the last only in its id.
    const seed = Array.from({ length: 600 }, (_, id) => ({ id, title: "Untitled", done: false }));
    // Base64 of 64 KB of pseudo-random bytes.
    const random = Buffer.concat(
      Array.from({ length: 2048 }, (_, n) => createHash("sha256").update(String(n)).digest()),
    ).toString("base64");
    for (const args of [
      write("src/rows.csv", csv),
      write("src/rows.md", markdown),
      write("src/seed.json", JSON.stringify(seed, null, 2)),
      JSON.stringify({ operations: seed.map((entry) => ({ op: "insert", row: entry })) }),
      write("public/noise.b64", random),
    ]) {
      expect(new PiArgumentRepetition().push(args)).toBeUndefined();
      const split = new PiArgumentRepetition();
      for (let at = 0; at < args.length; at += 5)
        expect(split.push(args.slice(at, at + 5))).toBeUndefined();
    }
  });
});

describe("repeated-token argument guard on JSON arguments", () => {
  // The t2.s26 stream (Karst explainer run, gpt-6.1-terra, 2026-12-10): a `source_edit` whose
  // `files` array degenerated into `false`/`null`/`0` values, then 5,544 zeros, for 608 s until the
  // person stopped it. Its raw spacing was not recorded; zeros with constant spacing stop the raw
  // guard, so these are the shapes that passed it.
  const head = '{"files":[{"kind":"replace","path":"src/site.tsx","replacements":[]},';
  /** Deterministic spacing: 0 to 2 spaces, or a newline and 4 to 6 spaces, per value. */
  const spacing = (n: number) => (n % 5 === 0 ? `\n${" ".repeat(4 + (n % 3))}` : " ".repeat(n % 3));

  it("stops zeros whose spacing varies within about 2 KB of the run", () => {
    const guard = new PiArgumentRepetition({ json: true });
    expect(guard.push(head)).toBeUndefined();
    let values = 0;
    let token: string | undefined;
    while (token === undefined && values < 20_000) {
      token = guard.push(`0,${spacing(values)}`);
      values += 1;
    }
    // The run of bare values stops it first; without that rule, `0,` without its spacing fills
    // the 2,048-character limit at 1,024 repeats.
    expect(token).toBe("0");
    expect(values).toBe(PI_ARGUMENT_BARE_VALUE_RUN_LIMIT);
    expect(
      new PiArgumentRepetition().push(
        head + Array.from({ length: 6000 }, (_, n) => `0,${spacing(n)}`).join(""),
      ),
    ).toBeUndefined();
  });

  it("matches a repeated token across varying whitespace between JSON values", () => {
    // Strings, so the bare-value rule does not apply: only the repetition match can stop it.
    const piece = (n: number) => `"x",${spacing(n)}`;
    const raw = new PiArgumentRepetition();
    expect(
      raw.push(head + Array.from({ length: 4000 }, (_, n) => piece(n)).join("")),
    ).toBeUndefined();
    const guard = new PiArgumentRepetition({ json: true });
    expect(guard.push(head)).toBeUndefined();
    let sent = 0;
    let token: string | undefined;
    while (token === undefined && sent < 4000) {
      token = guard.push(piece(sent));
      sent += 1;
    }
    expect(token).toBeDefined();
    expect('"x","x",').toContain(token);
    // `"x",` without its spacing: 512 repeats fill the 2,048-character limit.
    expect(sent).toBeLessThanOrEqual(PI_ARGUMENT_REPETITION_LIMIT / 4 + 1);
  });

  it("stops a run of mixed bare values (numbers, true, false, null) in an array", () => {
    const guard = new PiArgumentRepetition({ json: true });
    expect(guard.push(head)).toBeUndefined();
    const values = ["false", "0", "null", "0", "false", "true", "0", "null", "0", "-1.5e3"];
    let sent = 0;
    let token: string | undefined;
    while (token === undefined && sent < 20_000) {
      token = guard.push(`${values[sent % values.length]!},${spacing(sent)}`);
      sent += 1;
    }
    expect(token).toBeDefined();
    expect(sent).toBe(PI_ARGUMENT_BARE_VALUE_RUN_LIMIT);
  });

  it("passes JSON arguments with bare values among strings or objects, and short value arrays", async () => {
    const write = (path: string, source: string) =>
      JSON.stringify({ files: [{ kind: "write", path, source }] });
    const seed = Array.from({ length: 600 }, (_, id) => ({ id, score: 0, done: false, tag: null }));
    const series = Array.from({ length: PI_ARGUMENT_BARE_VALUE_RUN_LIMIT - 1 }, (_, n) => n % 7);
    const source = await readFile(
      new URL("../src/project/pi-mcp-extension.ts", import.meta.url),
      "utf8",
    );
    for (const args of [
      JSON.stringify({ operations: seed.map((row) => ({ op: "insert", row })) }, null, 2),
      JSON.stringify({ rows: seed.map((row) => [row.id, row.score, row.done, row.tag, "x"]) }),
      JSON.stringify({ series }, null, 1),
      write("src/a.ts", `// ${"=".repeat(200)}\n${source}`),
    ]) {
      expect(new PiArgumentRepetition({ json: true }).push(args)).toBeUndefined();
      const split = new PiArgumentRepetition({ json: true });
      for (let at = 0; at < args.length; at += 5)
        expect(split.push(args.slice(at, at + 5))).toBeUndefined();
    }
  });

  it("still stops the captured `]}` stream", async () => {
    const stream = await lunaStream();
    const guard = new PiArgumentRepetition({ json: true });
    for (const delta of stream.deltas) expect(guard.push(delta)).toBeUndefined();
    let token: string | undefined;
    for (let sent = 0; token === undefined && sent < stream.times; sent += 1)
      token = guard.push(stream.repeated);
    expect(token).toBe("]}");
  });
});

type Handler = (event?: unknown, context?: unknown) => unknown;
async function harness(
  options: {
    rawGrammar?: boolean;
    preview?: boolean;
    alreadyAborted?: boolean;
    rawArguments?: boolean;
  } = {},
) {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, PiRegisteredTool>();
  const messages: { message: PiCustomMessage; options: unknown }[] = [];
  const calls: string[] = [];
  const previews: Record<string, unknown>[] = [];
  const content: { type: string; id: string; name: string; partialJson?: string }[] = [];
  let key = "conversation-a";
  let aborts = 0;
  const controller = new AbortController();
  if (options.alreadyAborted) controller.abort();
  const context = {
    sessionManager: { getSessionId: () => key },
    signal: controller.signal,
    abort() {
      aborts += 1;
      controller.abort();
    },
    ui: { notify() {} },
  };
  const specs: readonly PiMcpBridgeToolSpec[] = [...sourceTargetToolSpecsV1()]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((spec) =>
      options.rawGrammar && spec.name === "source_edit"
        ? { ...spec, privateBridgeMetadata: { [TOOL_INPUT_LARK_META_KEY]: "start: /.+/" } }
        : spec,
    );
  const pi = {
    registerTool(tool: PiRegisteredTool) {
      tools.set(tool.name, tool);
    },
    setActiveTools() {},
    registerCommand() {},
    registerMessageRenderer() {},
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
    sendMessage(message: PiCustomMessage, options: unknown) {
      // Every settle appends the run's end record (`pi-mcp-extension.test.ts` covers it).
      if (message.customType !== PI_TURN_END_CUSTOM_TYPE) messages.push({ message, options });
    },
  } as unknown as PiExtensionApi;
  createAgentPiMcpExtension({
    loadConfig: async () => ({
      schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
      server: { command: "unused", args: [], env: {} },
      expectedTools: specs,
    }),
    connect: async () => ({
      listTools: async () => ({ tools: listedToolSpecsV1(specs) }),
      close: async () => {},
      callTool: async (input) => {
        calls.push(input.name);
        return { content: [{ type: "text", text: "{}" }], structuredContent: {} };
      },
      ...(options.preview
        ? {
            notifySourcePreview: async (input: { event: Readonly<Record<string, unknown>> }) => {
              previews.push(input.event);
            },
          }
        : {}),
    }),
  })(pi);
  const emit = async (name: string, event: unknown = {}) =>
    await handlers.get(name)!(event, context);
  await emit("session_start");
  await emit("message_start", { message: { role: "assistant" } });
  const start = async (index: number, id: string, name = "source_edit", partialJson = "") => {
    content[index] = {
      type: "toolCall",
      id,
      name,
      ...(options.rawArguments === false ? {} : { partialJson }),
    };
    await emit("message_update", {
      assistantMessageEvent: { type: "toolcall_start", contentIndex: index, partial: { content } },
    });
  };
  const delta = async (index: number, text: string) => {
    if (typeof content[index]?.partialJson === "string") content[index]!.partialJson += text;
    await emit("message_update", {
      assistantMessageEvent: {
        type: "toolcall_delta",
        contentIndex: index,
        delta: text,
        partial: { content },
      },
    });
  };
  return {
    emit,
    start,
    delta,
    tools,
    messages,
    calls,
    previews,
    aborts: () => aborts,
    switchSession: async () => {
      key = "conversation-b";
      await emit("session_start");
    },
  };
}

describe("guard diagnostic text", () => {
  // Helm continues once from a stop record whose text starts with the code (`plan-continuation.ts`).
  it("starts with its code", () => {
    for (const diagnostic of [
      piJsonWhitespaceStallDiagnostic("source_edit"),
      piArgumentRepetitionDiagnostic("application_write", "]}"),
    ])
      expect(diagnostic.message.startsWith(`${diagnostic.code}:`)).toBe(true);
  });
});

describe("verified source tool generation stop", () => {
  it("aborts without preview support, fences both completion seams and reports only after settlement", async () => {
    const h = await harness();
    await h.start(0, "stalled");
    await h.delta(0, '{"files":[');
    await h.delta(0, spaces);
    expect(h.aborts()).toBe(1);
    expect(h.calls).toEqual([]);
    expect(h.messages).toEqual([]);
    await h.emit("message_update", {
      assistantMessageEvent: { type: "toolcall_end", contentIndex: 0 },
    });
    expect(
      await h.emit("tool_call", { toolName: "source_edit", toolCallId: "stalled", input: {} }),
    ).toMatchObject({ block: true, terminate: true });
    await expect(
      h.tools.get("source_edit")!.execute("stalled", {}, undefined),
    ).rejects.toMatchObject({ code: "KST_TOOL_ARGUMENT_WHITESPACE_STALL" });
    await h.emit("agent_end");
    await h.emit("agent_settled");
    await h.emit("agent_settled");
    expect(h.messages).toHaveLength(1);
    expect(h.messages[0]).toMatchObject({
      options: { triggerTurn: false },
      message: {
        display: true,
        details: {
          code: "KST_TOOL_ARGUMENT_WHITESPACE_STALL",
          fault: "system",
          repair: {
            id: "retry-agent-tool-generation",
            params: { reason: "json-whitespace-stall", toolName: "source_edit" },
          },
        },
      },
    });
    expect(h.calls).toEqual([]);
  });

  it("cancels the owned preview and permits an explicitly new complete call", async () => {
    const h = await harness({ preview: true });
    await h.start(0, "stalled");
    await h.delta(0, spaces);
    await h.emit("agent_settled");
    expect(h.previews.map((p) => p.phase)).toEqual(["start", "cancel"]);
    await h.emit("before_agent_start");
    await h.emit("message_start", { message: { role: "assistant" } });
    await h.start(0, "new-call", "source_read");
    await h.tools.get("source_read")!.execute("new-call", {}, undefined);
    expect(h.calls).toEqual(["source_read"]);
  });

  it("starts from the provider's raw prefix before its first delta", async () => {
    const h = await harness();
    await h.start(0, "open-string", "source_edit", '{"files":[{"source":"');
    await h.delta(0, spaces.repeat(2));
    expect(h.aborts()).toBe(0);
    await h.delta(0, '"}]}' + spaces);
    expect(h.aborts()).toBe(1);
    const initial = await harness();
    await initial.start(0, "already-stalled", "source_edit", "[" + spaces);
    expect(initial.aborts()).toBe(1);
  });

  it("keeps independent scanner state for interleaved calls and resets numeric indexes per response", async () => {
    const h = await harness();
    await h.start(0, "string");
    await h.delta(0, '{"source":"');
    await h.start(1, "stalled");
    await h.delta(0, spaces.repeat(2));
    expect(h.aborts()).toBe(0);
    await h.delta(1, spaces);
    expect(h.aborts()).toBe(1);
    expect(
      await h.emit("tool_call", { toolName: "source_edit", toolCallId: "string", input: {} }),
    ).toBeUndefined();
    await h.emit("message_start", { message: { role: "assistant" } });
    await h.start(0, "later");
    expect(
      await h.emit("tool_call", { toolName: "source_edit", toolCallId: "later", input: {} }),
    ).toBeUndefined();
    expect(
      await h.emit("tool_call", { toolName: "source_edit", toolCallId: "stalled", input: {} }),
    ).toMatchObject({ block: true });
  });

  it("scans mutable raw snapshots once even when they advance past queued deltas or disappear at completion", async () => {
    const h = await harness();
    const prefix = '{"source":"';
    const block: { type: string; id: string; name: string; partialJson?: string } = {
      type: "toolCall",
      id: "queued",
      name: "source_edit",
      partialJson: prefix + spaces,
    };
    const partial = { content: [block] };
    await h.emit("message_update", {
      assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial },
    });
    // The same mutable snapshot already includes both of these queued deltas.
    for (const delta of [prefix, spaces]) {
      await h.emit("message_update", {
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta, partial },
      });
    }
    block.partialJson += spaces;
    await h.emit("message_update", {
      assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: spaces, partial },
    });
    delete block.partialJson;
    for (const delta of ['"}', spaces]) {
      await h.emit("message_update", {
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta, partial },
      });
    }
    expect(h.aborts()).toBe(0);
    await h.emit("agent_settled");
    expect(h.messages).toEqual([]);
  });

  it("uses deltas when the provider exposes no raw snapshot at start", async () => {
    const h = await harness({ rawArguments: false });
    await h.start(0, "delta-only");
    await h.delta(0, '{"source":"');
    await h.delta(0, spaces.repeat(2));
    expect(h.aborts()).toBe(0);
    await h.delta(0, '"}' + spaces);
    expect(h.aborts()).toBe(1);
  });

  it("exempts raw grammar and non-source tools, and respects an already cancelled run", async () => {
    for (const options of [{ rawGrammar: true }, { alreadyAborted: true }]) {
      const h = await harness(options);
      await h.start(0, "call");
      await h.delta(0, spaces);
      expect(h.aborts()).toBe(0);
      await h.emit("agent_settled");
      expect(h.messages).toEqual([]);
    }
    const h = await harness();
    await h.start(0, "read", "source_read");
    await h.delta(0, spaces);
    expect(h.aborts()).toBe(0);
  });

  it("does not append the old conversation's diagnostic after switching or shutting down", async () => {
    for (const action of ["switch", "shutdown"] as const) {
      const h = await harness();
      await h.start(0, "stalled");
      await h.delta(0, spaces);
      if (action === "switch") await h.switchSession();
      else await h.emit("session_shutdown");
      await h.emit("agent_settled");
      expect(h.messages).toEqual([]);
    }
  });
});

describe("repeated-token generation stop", () => {
  const repeated = "]}".repeat(PI_ARGUMENT_REPETITION_LIMIT / 2);

  it.each([
    ["a JSON source tool", {}, "source_edit"],
    ["a raw grammar source tool", { rawGrammar: true }, "source_edit"],
    ["any other tool", {}, "source_read"],
  ])(
    "aborts %s, fences the call and tells the model after settlement",
    async (_label, options, tool) => {
      const h = await harness(options);
      await h.start(0, "degenerate", tool);
      for (const delta of (await lunaStream()).deltas) await h.delta(0, delta);
      expect(h.aborts()).toBe(0);
      await h.delta(0, repeated.slice(0, -2));
      expect(h.aborts()).toBe(0);
      await h.delta(0, "]}");
      expect(h.aborts()).toBe(1);
      await h.delta(0, "]}");
      expect(h.aborts()).toBe(1);
      expect(
        await h.emit("tool_call", { toolName: tool, toolCallId: "degenerate", input: {} }),
      ).toMatchObject({ block: true, terminate: true });
      await expect(h.tools.get(tool)!.execute("degenerate", {}, undefined)).rejects.toMatchObject({
        code: "KST_TOOL_ARGUMENT_REPEATED_TOKEN",
      });
      expect(h.messages).toEqual([]);
      await h.emit("agent_settled");
      expect(h.calls).toEqual([]);
      expect(h.messages).toHaveLength(1);
      expect(h.messages[0]).toMatchObject({
        options: { triggerTurn: false },
        message: {
          display: true,
          details: {
            code: "KST_TOOL_ARGUMENT_REPEATED_TOKEN",
            fault: "system",
            repair: {
              id: "retry-agent-tool-generation",
              params: { reason: "repeated-token", toolName: tool, token: "]}" },
            },
          },
        },
      });
      expect(h.messages[0]!.message.content).toBe(
        `KST_TOOL_ARGUMENT_REPEATED_TOKEN: your last ${tool} call's arguments degenerated into "]}" repeated over and over, so Karst stopped that call before it ran. Only that call is lost: calls that finished before it, and their changes, stand. Redo that call's work as several smaller ${tool} calls, for example one file or a few replacements or operations per call. Write long repeated text as code, for example with \`.repeat(n)\`.`,
      );
    },
  );

  it("reads a JSON tool's arguments as JSON and a raw grammar tool's raw", async () => {
    // Zeros with irregular spacing (no period under 32 characters), as a `files` array
    // degenerated in t2.s26.
    let seed = 1;
    const zeros = Array.from({ length: 2_000 }, () => {
      seed = (seed * 48_271) % 2_147_483_647;
      return `0,${" ".repeat(seed % 3)}`;
    });
    for (const [options, stopped] of [
      [{}, true],
      [{ rawGrammar: true }, false],
    ] as const) {
      const h = await harness(options);
      await h.start(0, "zeros", "source_edit", '{"files":[');
      for (const delta of zeros) await h.delta(0, delta);
      expect(h.aborts()).toBe(stopped ? 1 : 0);
    }
  });

  it("reads a raw snapshot that coalesced the deltas", async () => {
    const h = await harness();
    await h.start(0, "coalesced", "source_edit", '{"files":[');
    await h.delta(0, repeated);
    expect(h.aborts()).toBe(1);
  });
});
