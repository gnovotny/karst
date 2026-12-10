// Classifier routes: route resolution and the conversation projection a classifier turn receives.
import { describe, expect, it } from "vitest";

import type { HelmMessage } from "@karst/chat/state";
import { appendAttachmentsBlock, attachmentsBlock } from "@karst/chat/attachments-block";

import {
  CLASSIFIER_CONVERSATION_BUDGET_BYTES,
  newestClassifierRecord,
  projectClassifierConversation,
} from "../src/conversation.js";
import { effectiveClassifierRoute, resolveClassifierRoute } from "../src/route.js";
import type { Route, RouteSettings } from "../src/route-settings.js";

const settings = (
  route: Route | null,
  sessionRoutes: Record<string, Route> = {},
): RouteSettings => ({ route, sessionRoutes });

describe("route resolution", () => {
  const resolve = (input: {
    route: Route | null;
    override?: Route;
    key?: boolean;
    program?: boolean;
    mode?: "chat" | "generation";
    locked?: Route;
  }) => {
    let keyChecked = false;
    return resolveClassifierRoute({
      settings: settings(input.route, input.override === undefined ? {} : { s1: input.override }),
      hasKey: async () => {
        keyChecked = true;
        return input.key ?? true;
      },
      mode: input.mode ?? "chat",
      sessionId: "s1",
      programId: input.program === false ? undefined : "orders",
      ...(input.locked === undefined ? {} : { routeLocked: input.locked }),
    }).then((decision) => ({ decision, keyChecked }));
  };

  it("checks route, then key, then target", async () => {
    expect(await resolve({ route: "agent", key: false })).toEqual({
      decision: { kind: "pi", route: "agent" },
      keyChecked: false,
    });
    for (const route of ["classifier-only", "classifier-then-agent"] as const) {
      for (const program of [true, false]) {
        expect((await resolve({ route, key: false, program })).decision).toEqual({
          kind: "refused",
          route,
          reason: "missing-key",
        });
      }
      expect((await resolve({ route })).decision).toEqual({
        kind: "classifier",
        route,
        target: { kind: "program", programId: "orders" },
      });
    }
    expect((await resolve({ route: "classifier-only", program: false })).decision).toEqual({
      kind: "classifier",
      route: "classifier-only",
      target: { kind: "project" },
    });
    expect((await resolve({ route: "classifier-then-agent", program: false })).decision).toEqual({
      kind: "classifier",
      route: "classifier-then-agent",
      target: { kind: "project" },
    });
  });

  it("runs an unset project route as agent, with or without a classifier credential", async () => {
    for (const key of [true, false])
      for (const mode of ["chat", "generation"] as const)
        expect(await resolve({ route: null, key, mode })).toEqual({
          decision: { kind: "pi", route: "agent" },
          keyChecked: false,
        });
    // A session override still wins over the default.
    expect(
      (await resolve({ route: null, override: "classifier-only", key: false })).decision,
    ).toEqual({ kind: "refused", route: "classifier-only", reason: "missing-key" });
  });

  it("uses the session override for chat only", async () => {
    expect(
      effectiveClassifierRoute(settings("agent", { s1: "classifier-only" }), "chat", "s1"),
    ).toBe("classifier-only");
    expect(
      effectiveClassifierRoute(settings("agent", { s1: "classifier-only" }), "chat", "s2"),
    ).toBe("agent");
    expect(
      effectiveClassifierRoute(settings(null, { s1: "classifier-only" }), "chat", undefined),
    ).toBeNull();
    expect(
      effectiveClassifierRoute(
        settings("classifier-then-agent", { s1: "agent" }),
        "generation",
        "s1",
      ),
    ).toBe("classifier-then-agent");
    expect(
      (await resolve({ route: "classifier-only", override: "agent", mode: "generation" })).decision,
    ).toMatchObject({ kind: "classifier", route: "classifier-only" });
    expect((await resolve({ route: "classifier-only", override: "agent" })).decision).toEqual({
      kind: "pi",
      route: "agent",
    });
  });

  it("a route the application fixed beats the override in chat, is ignored for generation, and refuses without a key", async () => {
    expect(
      effectiveClassifierRoute(settings("agent", { s1: "agent" }), "chat", "s1", "classifier-only"),
    ).toBe("classifier-only");
    expect(
      effectiveClassifierRoute(
        settings("agent", { s1: "classifier-only" }),
        "generation",
        "s1",
        "classifier-then-agent",
      ),
    ).toBe("agent");
    expect(
      (
        await resolve({
          route: "agent",
          override: "agent",
          locked: "classifier-only",
          program: false,
        })
      ).decision,
    ).toEqual({ kind: "classifier", route: "classifier-only", target: { kind: "project" } });
    expect(await resolve({ route: "classifier-only", locked: "agent" })).toEqual({
      decision: { kind: "pi", route: "agent" },
      keyChecked: false,
    });
    expect(
      (await resolve({ route: "agent", locked: "classifier-only", mode: "generation" })).decision,
    ).toEqual({ kind: "pi", route: "agent" });
    for (const locked of ["classifier-only", "classifier-then-agent"] as const) {
      expect(
        (await resolve({ route: "agent", override: "agent", locked, key: false })).decision,
      ).toEqual({ kind: "refused", route: locked, reason: "missing-key" });
    }
  });
});

describe("conversation projection", () => {
  const text = (key: string, value: string) => ({
    kind: "text" as const,
    key: `${key}:0` as const,
    text: value,
    final: true,
  });
  const record = (turnId: string, request: string, summary: string) => ({
    format: 3,
    startedAt: 0,
    turnId,
    mode: "chat",
    route: "classifier-only",
    request,
    outcome: { next: "done", summary },
    trace: { large: "trace is not projected" },
  });
  const messages: HelmMessage[] = [
    { role: "user", key: "m0", timestamp: 1, parts: [text("m0", "list archived projects")] },
    {
      role: "assistant",
      key: "m1",
      timestamp: 2,
      provider: "p",
      model: "m",
      stopReason: "toolUse",
      parts: [
        { kind: "thinking", key: "m1:0", text: "secret plan", redacted: false, final: true },
        { kind: "text", key: "m1:1", text: "Reading the program.", final: true },
        {
          kind: "tool",
          key: "m1:2",
          toolCallId: "c1",
          toolName: "read",
          status: "completed",
          argsText: "{}",
          result: { rows: ["data"] },
        },
      ],
    },
    {
      role: "toolResult",
      key: "m2",
      timestamp: 3,
      toolCallId: "orphan",
      toolName: "read",
      isError: false,
      parts: [text("m2", "tool output")],
    },
    {
      role: "assistant",
      key: "m3",
      timestamp: 4,
      provider: "p",
      model: "m",
      stopReason: "toolUse",
      parts: [
        {
          kind: "tool",
          key: "m3:0",
          toolCallId: "c2",
          toolName: "write",
          status: "completed",
          argsText: "{}",
        },
      ],
    },
    {
      role: "custom",
      key: "m4",
      timestamp: 5,
      customType: "karst-classifier",
      display: true,
      parts: [text("m4", "Classifier request: …")],
      details: record("classifier_1", "newest first", "Saved a sort"),
    },
    {
      role: "custom",
      key: "m5",
      timestamp: 6,
      customType: "karst-classifier",
      display: true,
      parts: [],
      details: { malformed: true },
    },
    {
      role: "custom",
      key: "m6",
      timestamp: 7,
      customType: "other",
      display: true,
      parts: [text("m6", "other extension")],
    },
    { role: "summary", key: "m7", timestamp: 8, source: "compaction", summary: "earlier" },
  ];

  it("keeps user messages, Pi's text and classifier outcomes, never tool calls, results or thinking", () => {
    expect(projectClassifierConversation(messages)).toEqual({
      omitted: 0,
      entries: [
        { role: "user", text: "list archived projects" },
        { role: "assistant", text: "Reading the program." },
        { role: "classifier", request: "newest first", outcome: "Saved a sort" },
      ],
    });
    expect(JSON.stringify(projectClassifierConversation(messages))).not.toMatch(
      /secret plan|tool output|data|trace is not projected/,
    );
    expect(newestClassifierRecord(messages)?.turnId).toBe("classifier_1");
  });

  it("projects a user message's attachments as a line each, without the block or the image", () => {
    const sent = appendAttachmentsBlock(
      "make it look like this",
      attachmentsBlock({
        images: [{ id: "3f9a0c21b7d4", mimeType: "image/png", width: 4, height: 3 }],
        files: [{ id: "8e1d44a0c2f9", name: "brand.md", bytes: 12 }],
      }),
    );
    const message: HelmMessage = {
      role: "user",
      key: "m1",
      timestamp: 1,
      parts: [text("m1", sent), { kind: "image", key: "m1:1", mimeType: "image/png" }],
    };
    expect(projectClassifierConversation([message]).entries).toEqual([
      {
        role: "user",
        text: "make it look like this\n[Attached image: you cannot see it.]\n[Attached file brand.md: you cannot read it.]",
      },
    ]);
  });

  it("trims whole entries oldest first to the byte budget", () => {
    const long = Array.from({ length: 6 }, (_, index): HelmMessage => ({
      role: "user",
      key: `m${String(index)}`,
      timestamp: index,
      parts: [text(`m${String(index)}`, `${String(index)}${"x".repeat(99)}`)],
    }));
    const entry = JSON.stringify({ role: "user", text: `0${"x".repeat(99)}` }).length;
    const trimmed = projectClassifierConversation(long, entry * 2 + 1);
    expect(trimmed.omitted).toBe(4);
    expect(trimmed.entries.map((item) => (item as { text: string }).text[0])).toEqual(["4", "5"]);
    expect(projectClassifierConversation(long, entry - 1)).toEqual({ omitted: 6, entries: [] });
    expect(projectClassifierConversation(long).omitted).toBe(0);
    expect(CLASSIFIER_CONVERSATION_BUDGET_BYTES).toBeGreaterThan(entry * 6);
  });
});
